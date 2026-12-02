// The scan's replicates on the GPU (stats/scan.js). The CPU draws each
// replicate's multinomial cases from its keyed stream; the GPU walks every
// window for every (center, replicate) and keeps the largest likelihood ratio.
// In f32 that ratio is only known within a band, so the GPU returns a lower
// and an upper bound on each replicate's maximum. A replicate whose bounds
// straddle an observed cluster's ratio is recomputed on the CPU in f64, so
// every p-value equals the CPU's.
import { atLeast, cpuScan, replicateCases, replicateMaximum, scanResult, scanSetup } from "../scan.js";
import { gpuDevice, readBack, storage } from "./device.js";

const GROUP = 64;
/** Entry steps (window entries × replicates) per dispatch, to stay well inside GPU watchdogs. */
const STEPS_PER_DISPATCH = 2 ** 28;
/** Scans below this much work (entries × replicates; about half a second on the CPU) stay there. */
export const GPU_SCAN_MIN_WORK = 500_000_000;

const SHADER = /* wgsl */ `
struct Params { R: u32, high: u32, low: u32, pad: u32, C: f32, floor: f32, pad1: f32, pad2: f32 }

@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read> starts: array<u32>;
@group(0) @binding(2) var<storage, read> order: array<u32>;
@group(0) @binding(3) var<storage, read> eCum: array<f32>;
@group(0) @binding(4) var<storage, read> cases: array<u32>;
// out[2r] and out[2r + 1]: the bits of replicate r's lower and upper bounds
// (non-negative floats order like their bits, so atomicMax works on them).
@group(0) @binding(5) var<storage, read_write> out: array<atomic<u32>>;

@compute @workgroup_size(${GROUP})
fn main(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_index) lane: u32) {
  let r = group.x * ${GROUP}u + lane;
  if (r >= P.R) { return; }
  let center = group.y;
  let C = P.C;
  var c = 0u;
  var lo = 0.0;
  var hi = 0.0;
  for (var k = starts[center]; k < starts[center + 1u]; k++) {
    c = c + cases[order[k] * P.R + r];
    let e = eCum[k];
    let cf = f32(c);
    var take = false;
    if (cf > e) { take = P.high == 1u && cf >= P.floor; } else if (cf < e) { take = P.low == 1u; }
    if (take) {
      var inside = 0.0; var li = 0.0;
      if (c > 0u) { li = log(cf / e); inside = cf * li; }
      var outside = 0.0; var lo2 = 0.0;
      if (C - cf > 0.0) { lo2 = log((C - cf) / (C - e)); outside = (C - cf) * lo2; }
      let v = inside + outside;
      // f32 error: about C · 2⁻²⁰ · (1 + |ln|) for each term; this allows four times that.
      let band = C * exp2(-19.0) * (2.0 + abs(li) + abs(lo2));
      lo = max(lo, v - band);
      hi = max(hi, v + band);
    }
  }
  atomicMax(&out[2u * r], bitcast<u32>(max(lo, 0.0)));
  atomicMax(&out[2u * r + 1u], bitcast<u32>(hi + 1e-6));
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

/** Whether a set-up scan should go to the GPU. */
export const gpuWorthIt = (run, force) =>
  run.C < 2 ** 24 && (force || run.zones.order.length * run.replicates >= GPU_SCAN_MIN_WORK);

/**
 * Lower and upper bounds (Float32Arrays) on every replicate's largest LLR.
 * Centers go in slices that fit the storage limits and the per-dispatch
 * budget; replicates go in blocks whose cases fit.
 */
async function gpuBounds(gpu, run, onProgress) {
  const { device, limits } = gpu;
  const { n, zones, expectedPer, replicates, direction, minCases, C } = run;
  const { starts, order } = zones;
  const binding = limits.maxStorageBufferBindingSize;
  const most = limits.maxComputeWorkgroupsPerDimension;
  // Replicates per block: their cases fit one binding, and the block fits a dispatch.
  const block = Math.max(1, Math.min(replicates, Math.floor(binding / 4 / n), most * GROUP));
  // Center slices: entries fit a binding, and entries × block fit a dispatch.
  const slices = [];
  for (let a = 0; a < n; ) {
    let b = a + 1;
    const cap = Math.min(binding / 4, Math.max(starts[a + 1] - starts[a], STEPS_PER_DISPATCH / block));
    while (b < n && b - a < most && starts[b + 1] - starts[a] <= cap) b++;
    slices.push([a, b]);
    a = b;
  }
  // Each slice's window lists and cumulative expected counts (f64 sums in the
  // CPU's order, then rounded to f32).
  const pipe = pipeline(device);
  const sliceBuffers = slices.map(([a, b]) => {
    const first = starts[a],
      last = starts[b];
    const localStarts = Uint32Array.from({ length: b - a + 1 }, (_, i) => starts[a + i] - first);
    const localOrder = Uint32Array.from(order.subarray(first, last));
    const eCum = new Float32Array(last - first);
    for (let i = a; i < b; i++) {
      let e = 0;
      for (let k = starts[i]; k < starts[i + 1]; k++) {
        e += expectedPer[order[k]];
        eCum[k - first] = e;
      }
    }
    return { centers: b - a, starts: storage(device, localStarts), order: storage(device, localOrder), eCum: storage(device, eCum) };
  });
  const params = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const lower = new Float32Array(replicates),
    upper = new Float32Array(replicates);
  const floor = direction === "high" ? minCases : -1;
  let done = 0;
  try {
    for (let r0 = 0; r0 < replicates; r0 += block) {
      const R = Math.min(block, replicates - r0);
      // Cases by area, then replicate: neighboring threads read neighboring words.
      const cases = new Uint32Array(n * R);
      for (let r = 0; r < R; r++) {
        const simulated = replicateCases(run, r0 + r);
        for (let j = 0; j < n; j++) cases[j * R + r] = simulated[j];
      }
      const casesBuffer = storage(device, cases);
      const out = storage(device, new Uint32Array(2 * R));
      const head = new ArrayBuffer(32);
      new Uint32Array(head, 0, 4).set([R, direction !== "low" ? 1 : 0, direction !== "high" ? 1 : 0, 0]);
      new Float32Array(head, 16, 4).set([C, floor, 0, 0]);
      device.queue.writeBuffer(params, 0, head);
      for (const slice of sliceBuffers) {
        const bind = device.createBindGroup({
          layout: pipe.getBindGroupLayout(0),
          entries: [params, slice.starts, slice.order, slice.eCum, casesBuffer, out].map((buffer, binding) => ({ binding, resource: { buffer } })),
        });
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginComputePass();
        pass.setPipeline(pipe);
        pass.setBindGroup(0, bind);
        pass.dispatchWorkgroups(Math.ceil(R / GROUP), slice.centers);
        pass.end();
        device.queue.submit([encoder.finish()]);
        await device.queue.onSubmittedWorkDone();
        done += slice.centers * R;
        onProgress(Math.min(0.99, done / (n * replicates)));
      }
      const bits = new Float32Array(await readBack(device, out, 8 * R));
      for (let r = 0; r < R; r++) {
        lower[r0 + r] = bits[2 * r];
        upper[r0 + r] = bits[2 * r + 1];
      }
      casesBuffer.destroy();
      out.destroy();
    }
  } finally {
    params.destroy();
    for (const s of sliceBuffers) for (const b of [s.starts, s.order, s.eCum]) b.destroy();
  }
  return { lower, upper };
}

/**
 * The scan with its replicates on the GPU where that pays (gpu "auto": a
 * large scan and a hardware adapter; "always": any), else on the CPU: the
 * same result as scan() (stats/scan.js) either way, with computedOn saying
 * where. Replicates whose bounds straddle an observed cluster's LLR are
 * redone on the CPU.
 */
export async function scanOnDevice(options, gpu = "auto") {
  const run = scanSetup(options);
  if (run.advice) return run;
  if (gpu !== "off" && gpuWorthIt(run, gpu === "always")) {
    const device = await gpuDevice();
    if (device && (!device.fallback || gpu === "always")) {
      const bounds = await gpuBounds(device, run, run.onProgress).catch((error) => (console.warn("GPU scan:", error), null));
      if (bounds) return fromBounds(run, bounds, device);
    }
  }
  return cpuScan(run);
}

function fromBounds(run, { lower, upper }, gpu) {
  const R = run.replicates;
  const exact = new Map();
  for (const f of run.found) {
    const t = atLeast(f.llr);
    for (let r = 0; r < R; r++) if (lower[r] < t && upper[r] >= t && !exact.has(r)) exact.set(r, replicateMaximum(run, r));
  }
  // Each replicate's maximum: exact where redone, else the middle of its bounds.
  const maxima = Float64Array.from(lower, (l, r) => (exact.has(r) ? exact.get(r) : (l + upper[r]) / 2));
  const reaching = (v) => {
    const t = atLeast(v);
    let count = 0;
    for (let r = 0; r < R; r++) if (exact.has(r) ? exact.get(r) >= t : lower[r] >= t) count++;
    return count;
  };
  const result = scanResult(run, maxima, reaching);
  result.computedOn = { device: "gpu", name: gpu.name, rechecked: exact.size, unit: "replicate" };
  return result;
}
