// Conditional-permutation counts on the GPU (stats/permute.js describes the
// job). One thread per (area, draw) makes the same picks as the CPU: the same
// Philox words and the same partial Fisher–Yates swaps, kept sparse in a
// small private array. The statistic is summed in f32, so a draw within an
// error band of the threshold is not decided here: its (area, draw) is
// written out and the worker recomputes it in f64 (simulateLocal), so the
// counts, and the p-values, equal the CPU's exactly. Areas with more than
// KMAX neighbors stay on the CPU.
import { LOCAL_WORDS, STREAMS } from "../random.js";
import { readBack, storage } from "./device.js";

/** The most neighbors an area may draw on the GPU (its swaps fit in 2 · KMAX slots). */
export const KMAX = 48;
/** Most near-ties recorded per dispatch; past it the job runs on the CPU. */
const TIE_CAP = 1 << 18;
const GROUP = 64;
const LOCAL_PAIRS = LOCAL_WORDS >>> 1;

const SHADER = /* wgsl */ `
const KMAX: u32 = ${KMAX}u;
const TIE_CAP: u32 = ${TIE_CAP}u;
const LOCAL_PAIRS: u32 = ${LOCAL_PAIRS}u;
const PURPOSE: u32 = ${STREAMS.local}u;

struct Params { n: u32, permutations: u32, seed: u32, firstArea: u32, weighted: u32, pad0: u32, pad1: u32, pad2: u32 }
struct Area { k: u32, offset: u32, shift: f32, scale: f32, divide: f32, expected: f32, threshold: f32, band: f32 }

@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read> values: array<f32>;
@group(0) @binding(2) var<storage, read> areas: array<Area>;
@group(0) @binding(3) var<storage, read> weights: array<f32>;
// out: extreme counts by area, then the tie count, then (area, draw) pairs.
@group(0) @binding(4) var<storage, read_write> out: array<atomic<u32>>;

var<workgroup> groupCount: atomic<u32>;

fn mulhi(a: u32, b: u32) -> u32 {
  let a0 = a & 0xffffu; let a1 = a >> 16u; let b0 = b & 0xffffu; let b1 = b >> 16u;
  let lo = a0 * b0; let m1 = a1 * b0; let m2 = a0 * b1;
  let carry = ((lo >> 16u) + (m1 & 0xffffu) + (m2 & 0xffffu)) >> 16u;
  return a1 * b1 + (m1 >> 16u) + (m2 >> 16u) + carry;
}

fn philox(key0: u32, c0: u32, c1: u32) -> vec2<u32> {
  var k = key0; var L = c0; var R = c1;
  for (var r = 0u; r < 10u; r++) {
    if (r > 0u) { k = k + 0x9e3779b9u; }
    let hi = mulhi(0xd256d193u, L);
    let lo = 0xd256d193u * L;
    L = hi ^ k ^ R;
    R = lo;
  }
  return vec2<u32>(L, R);
}

@compute @workgroup_size(${GROUP})
fn main(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_index) lane: u32) {
  if (lane == 0u) { atomicStore(&groupCount, 0u); }
  workgroupBarrier();
  let i = P.firstArea + group.y;
  let draw = group.x * ${GROUP}u + lane;
  let a = areas[i];
  if (draw < P.permutations && a.k <= KMAX && a.threshold > 0.0) {
    var keys: array<u32, ${2 * KMAX}>;
    var vals: array<u32, ${2 * KMAX}>;
    var used = 0u;
    let n = P.n;
    let c0 = (PURPOSE << 24u) | draw;
    let base = i * LOCAL_PAIRS;
    var words = vec2<u32>(0u, 0u);
    var sum = 0.0;
    for (var m = 0u; m < a.k; m++) {
      if ((m & 1u) == 0u) { words = philox(P.seed, c0, base + (m >> 1u)); }
      let word = select(words.x, words.y, (m & 1u) == 1u);
      let j = m + mulhi(word, n - 1u - m);
      var sj = -1; var sm = -1;
      for (var s = 0u; s < used; s++) {
        if (keys[s] == j) { sj = i32(s); }
        if (keys[s] == m) { sm = i32(s); }
      }
      var picked = select(j, n - 1u, j == i);
      if (sj >= 0) { picked = vals[sj]; }
      var moved = select(m, n - 1u, m == i);
      if (sm >= 0) { moved = vals[sm]; }
      if (sj < 0) { sj = i32(used); keys[used] = j; used++; }
      vals[sj] = moved;
      if (j != m) {
        if (sm < 0) { sm = i32(used); keys[used] = m; used++; }
        vals[sm] = picked;
      }
      let w = select(1.0, weights[a.offset + m], P.weighted == 1u);
      sum = sum + w * values[picked];
    }
    let simulated = a.shift + (a.scale * sum) / a.divide;
    let d = abs(simulated - a.expected) - a.threshold;
    if (abs(d) <= a.band) {
      let t = atomicAdd(&out[P.n], 1u);
      if (t < TIE_CAP) {
        atomicStore(&out[P.n + 1u + 2u * t], i);
        atomicStore(&out[P.n + 2u + 2u * t], draw);
      }
    } else if (d > 0.0) {
      atomicAdd(&groupCount, 1u);
    }
  }
  workgroupBarrier();
  if (lane == 0u) {
    let c = atomicLoad(&groupCount);
    if (c > 0u) { atomicAdd(&out[i], c); }
  }
}
`;

const pipelines = new WeakMap();
function pipeline(device) {
  if (!pipelines.has(device)) {
    const module = device.createShaderModule({ code: SHADER });
    pipelines.set(device, device.createComputePipeline({ layout: "auto", compute: { module, entryPoint: "main" } }));
  }
  return pipelines.get(device);
}

/**
 * Area i's error band: how far the f32 result can be from the f64 one, with a
 * wide margin. Inputs are rounded to f32 (relative 2⁻²⁴ each) and the sum of
 * k products gathers at most k + 1 roundings of its largest terms.
 */
function bands(job, vmax) {
  const { k, offsets, weights, shift, scale, divide, expected, threshold } = job;
  const n = k.length,
    out = new Float32Array(n),
    eps = 2 ** -24;
  for (let i = 0; i < n; i++) {
    let wsum = 0;
    for (let m = 0; m < k[i]; m++) wsum += Math.abs(weights ? weights[offsets[i] + m] : 1);
    const magnitude = Math.abs(shift[i]) + Math.abs((scale[i] * wsum * vmax) / divide[i]) + Math.abs(expected[i]) + threshold[i];
    out[i] = 16 * (k[i] + 4) * eps * magnitude + 1e-30;
  }
  return out;
}

/**
 * Extreme counts on the GPU for the areas it can take, plus the near-ties it
 * left: { counts (Int32Array, 0 for areas it skipped), ties: [[area, draw]],
 * skipped: [areas] } or null when the ties overflow (run it on the CPU).
 */
export async function gpuConditionalCounts(gpu, job, permutations, seed) {
  const { device, limits } = gpu;
  const n = job.values.length;
  let vmax = 0;
  for (const v of job.values) vmax = Math.max(vmax, Math.abs(v));
  const band = bands(job, vmax);
  const areas = new ArrayBuffer(32 * n),
    u = new Uint32Array(areas),
    f = new Float32Array(areas);
  for (let i = 0; i < n; i++) {
    u[8 * i] = job.k[i];
    u[8 * i + 1] = job.offsets[i];
    f[8 * i + 2] = job.shift[i];
    f[8 * i + 3] = job.scale[i];
    f[8 * i + 4] = job.divide[i];
    f[8 * i + 5] = job.expected[i];
    f[8 * i + 6] = job.threshold[i];
    f[8 * i + 7] = band[i];
  }
  const buffers = [
    storage(device, Float32Array.from(job.values)),
    storage(device, u),
    storage(device, job.weights ? Float32Array.from(job.weights) : new Float32Array(4)),
    storage(device, new Uint32Array(n + 1 + 2 * TIE_CAP)),
  ];
  const params = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const pipe = pipeline(device);
  const bind = device.createBindGroup({
    layout: pipe.getBindGroupLayout(0),
    entries: [params, ...buffers].map((buffer, binding) => ({ binding, resource: { buffer } })),
  });
  const most = limits.maxComputeWorkgroupsPerDimension;
  const groupsX = Math.ceil(permutations / GROUP);
  if (groupsX > most) throw new Error("Too many permutations for one GPU dispatch.");
  try {
    // Areas go in slices of at most `most` workgroups along y, one submit each
    // so the uniform holds each slice's first area.
    for (let first = 0; first < n; first += most) {
      device.queue.writeBuffer(params, 0, new Uint32Array([n, permutations, seed >>> 0, first, job.weights ? 1 : 0, 0, 0, 0]));
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipe);
      pass.setBindGroup(0, bind);
      pass.dispatchWorkgroups(groupsX, Math.min(most, n - first));
      pass.end();
      device.queue.submit([encoder.finish()]);
      await device.queue.onSubmittedWorkDone();
    }
    const result = new Uint32Array(await readBack(device, buffers[3], 4 * (n + 1 + 2 * TIE_CAP)));
    const tieCount = result[n];
    if (tieCount > TIE_CAP) return null;
    const ties = [];
    for (let t = 0; t < tieCount; t++) ties.push([result[n + 1 + 2 * t], result[n + 2 + 2 * t]]);
    const skipped = [];
    for (let i = 0; i < n; i++) if (job.k[i] > KMAX && job.threshold[i] > 0) skipped.push(i);
    return { counts: Int32Array.from(result.subarray(0, n)), ties, skipped };
  } finally {
    for (const b of [...buffers, params]) b.destroy();
  }
}
