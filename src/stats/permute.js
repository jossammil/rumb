// Permutation tests on keyed streams (random.js), shared by local Moran,
// bivariate Moran and Gi*. Every draw is a pure function of the seed, the
// draw and the area, so the GPU (stats/gpu/) can make the same draws in any
// order and reach the same counts. Pure.
import { LOCAL_AREAS, LOCAL_WORDS, STREAMS, boundedIndex, keyedStream, localWords } from "./random.js";

/**
 * The distance from expectation a simulated statistic must reach to count as
 * extreme. Addition order changes at permutation time, so values equal to
 * the observed one up to rounding count as ties (and so as extreme).
 */
export function extremeThreshold(observed, expected) {
  const distance = Math.abs(observed - expected);
  return distance - 1e-12 * Math.max(1, distance);
}

/**
 * A conditional-permutation job: for each area i, its value stays and k[i]
 * neighbors are drawn without replacement from the other n − 1 areas; the
 * simulated statistic is
 *   shift[i] + scale[i] · Σ_m weight(i, m) · values[pick_m] / divide[i]
 * and counts as extreme when |simulated − expected[i]| ≥ threshold[i].
 * Weights are CSR (offsets, weights), or null for all ones. Areas with
 * threshold ≤ 0 are skipped (their count stays 0; callers set p = 1).
 * { values, k, offsets, weights, shift, scale, divide, expected, threshold }.
 */

/**
 * The neighbors area i draws in draw `draw`: a partial Fisher–Yates shuffle
 * of the other areas (position i holds n − 1, so i is never drawn), from
 * area i's words of stream (local, draw). Only the swapped positions are
 * stored, so the GPU can make the same picks in a small array. Writes the
 * picks to `picks` and returns it.
 */
export function localPicks(seed, draw, i, n, k, picks, scratch) {
  const { words, keys, vals } = scratch;
  localWords(seed, draw, i, k, words);
  let used = 0;
  for (let m = 0; m < k; m++) {
    const j = m + boundedIndex(words[m], n - 1 - m);
    // The values at positions j and m: a stored swap, else the starting pool.
    let sj = -1,
      sm = -1;
    for (let s = 0; s < used; s++) {
      if (keys[s] === j) sj = s;
      if (keys[s] === m) sm = s;
    }
    const picked = sj >= 0 ? vals[sj] : j === i ? n - 1 : j;
    const moved = sm >= 0 ? vals[sm] : m === i ? n - 1 : m;
    // Swap: position j takes m's value, position m takes the pick.
    if (sj < 0) {
      sj = used++;
      keys[sj] = j;
    }
    vals[sj] = moved;
    if (j !== m) {
      if (sm < 0) {
        sm = used++;
        keys[sm] = m;
      }
      vals[sm] = picked;
    }
    picks[m] = picked;
  }
  return picks;
}

/** Scratch arrays for localPicks, for areas drawing at most `k` neighbors. */
export const pickScratch = (k) => ({
  words: new Uint32Array(Math.max(2, k)),
  keys: new Int32Array(2 * k),
  vals: new Int32Array(2 * k),
});

/**
 * Builds a job from per-area functions: `rows[i]` lists area i's neighbors
 * (only its length is used: that many are drawn), `weights[i]` their weights
 * in order (or null for ones); shift, scale, divide and expected are
 * functions of i; `observed[i]` the observed statistic; skip(i) leaves an area
 * out (p = 1).
 */
export function makeJob({ values, rows, weights = null, shift, scale, divide, expected, observed, skip = () => false }) {
  const n = values.length;
  const k = Int32Array.from(rows, (row) => row.length);
  const offsets = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) offsets[i + 1] = offsets[i] + k[i];
  let flat = null;
  if (weights) {
    flat = new Float64Array(offsets[n]);
    for (let i = 0; i < n; i++) flat.set(weights[i].slice(0, k[i]), offsets[i]);
  }
  const job = {
    values: Float64Array.from(values),
    k,
    offsets,
    weights: flat,
    shift: new Float64Array(n),
    scale: new Float64Array(n),
    divide: new Float64Array(n),
    expected: new Float64Array(n),
    threshold: new Float64Array(n),
  };
  for (let i = 0; i < n; i++) {
    job.shift[i] = shift(i);
    job.scale[i] = scale(i);
    job.divide[i] = divide(i);
    job.expected[i] = expected(i);
    const t = extremeThreshold(observed[i], job.expected[i]);
    job.threshold[i] = skip(i) || !(t > 0) ? 0 : t;
  }
  return job;
}

/**
 * Jobs below this much work (areas × permutations) stay on the CPU, where
 * they finish before a GPU dispatch would pay off (scripts/benchmark-gpu.mjs).
 */
export const GPU_MIN_WORK = 2_000_000;

/**
 * Conditional-permutation pseudo p-values for a job: { p, computedOn }.
 * With gpu "auto", a large enough job runs on the GPU where there is one
 * (stats/gpu/conditional.js); near-ties it leaves are recomputed here in
 * f64 and areas it cannot take run here, so p equals the CPU's exactly.
 * computedOn is { device: "cpu" } or { device: "gpu", name, rechecked, cpuAreas }.
 */
export async function conditionalP(job, permutations, seed, { gpu = "off", minWork = GPU_MIN_WORK } = {}) {
  checkJob(job);
  const n = job.values.length;
  // "always" (for tests) uses any adapter on any job; "auto" skips small jobs
  // and software adapters, which are slower than the CPU.
  if (gpu === "always" || (gpu === "auto" && n * permutations >= minWork)) {
    const [{ gpuDevice }, { gpuConditionalCounts }] = await Promise.all([import("./gpu/device.js"), import("./gpu/conditional.js")]);
    let device = await gpuDevice();
    if (device?.fallback && gpu !== "always") device = null;
    const run = device && (await gpuConditionalCounts(device, job, permutations, seed).catch((error) => (console.warn("GPU permutations:", error), null)));
    if (run) {
      const { counts, ties, skipped } = run;
      let most = 0;
      for (const [i] of ties) most = Math.max(most, job.k[i]);
      const picks = new Int32Array(Math.max(1, most)),
        scratch = pickScratch(most);
      for (const [i, draw] of ties)
        if (isExtreme(simulateLocal(job, seed, draw, i, picks, scratch), job.expected[i], job.threshold[i])) counts[i]++;
      if (skipped.length) {
        const rest = conditionalCounts(job, permutations, seed, skipped);
        for (const i of skipped) counts[i] = rest[i];
      }
      return {
        p: countsToP(job, counts, permutations),
        computedOn: { device: "gpu", name: device.name, rechecked: ties.length, cpuAreas: skipped.length },
      };
    }
  }
  return { p: countsToP(job, conditionalCounts(job, permutations, seed), permutations), computedOn: { device: "cpu" } };
}

/** Checks that a job fits the keyed streams. */
export function checkJob({ values, k }) {
  const n = values.length;
  if (n >= LOCAL_AREAS) throw new Error("Conditional permutations take at most " + (LOCAL_AREAS - 1).toLocaleString() + " areas.");
  for (let i = 0; i < n; i++)
    if (k[i] > LOCAL_WORDS || k[i] > n - 1) throw new Error("An area has more neighbors than the permutation test can draw.");
}

/** Area i's simulated statistic in draw `draw` (f64), and the picks used. */
export function simulateLocal(job, seed, draw, i, picks, scratch) {
  const { values, k, offsets, weights, shift, scale, divide } = job;
  const n = values.length;
  localPicks(seed, draw, i, n, k[i], picks, scratch);
  let sum = 0;
  const base = offsets ? offsets[i] : 0;
  for (let m = 0; m < k[i]; m++) sum += (weights ? weights[base + m] : 1) * values[picks[m]];
  return shift[i] + (scale[i] * sum) / divide[i];
}

/** Whether a simulated value is at least as far from expected as the observed one. */
export const isExtreme = (simulated, expected, threshold) => Math.abs(simulated - expected) >= threshold;

/**
 * Extreme counts for every area over `permutations` draws, on the CPU.
 * `areas` limits the work to some areas (the rest stay 0).
 */
export function conditionalCounts(job, permutations, seed, areas = null) {
  checkJob(job);
  const { values, k, offsets, weights, shift, scale, divide, expected, threshold } = job;
  const n = values.length;
  const counts = new Int32Array(n);
  let most = 0;
  for (let i = 0; i < n; i++) most = Math.max(most, k[i]);
  // The whole pool, as localPicks's sparse swaps would leave it: the same
  // picks (tests/random.test.js), without searching the stored swaps.
  const pool = Int32Array.from({ length: n }, (_, a) => a),
    swaps = new Int32Array(Math.max(1, most)),
    words = new Uint32Array(Math.max(2, most));
  for (const i of areas ?? Array.from({ length: n }, (_, a) => a)) {
    if (!(threshold[i] > 0)) continue;
    const ki = k[i],
      base = offsets[i];
    pool[i] = n - 1;
    let extreme = 0;
    for (let draw = 0; draw < permutations; draw++) {
      localWords(seed, draw, i, ki, words);
      let sum = 0;
      for (let m = 0; m < ki; m++) {
        const j = m + boundedIndex(words[m], n - 1 - m);
        swaps[m] = j;
        const picked = pool[j];
        pool[j] = pool[m];
        pool[m] = picked;
        sum += (weights ? weights[base + m] : 1) * values[picked];
      }
      if (isExtreme(shift[i] + (scale[i] * sum) / divide[i], expected[i], threshold[i])) extreme++;
      for (let m = ki - 1; m >= 0; m--) {
        const j = swaps[m];
        const tmp = pool[m];
        pool[m] = pool[j];
        pool[j] = tmp;
      }
    }
    pool[i] = i;
    counts[i] = extreme;
  }
  return counts;
}

/** Pseudo p-values from extreme counts: (count + 1) / (permutations + 1), and 1 where skipped. */
export const countsToP = (job, counts, permutations) =>
  Array.from(counts, (c, i) => (job.threshold[i] > 0 ? (c + 1) / (permutations + 1) : 1));

/**
 * A global statistic's permutation p-value: each draw shuffles the values
 * from their original order with its own stream (purpose, draw), and counts
 * when the statistic is at least as far from its expectation as observed.
 */
export function globalPermutationP(x, statistic, threshold, expected, permutations, seed, purpose) {
  if (!Object.values(STREAMS).includes(purpose)) throw new Error("Unknown stream.");
  const shuffled = Array.from(x);
  let extreme = 0;
  for (let draw = 0; draw < permutations; draw++) {
    for (let i = 0; i < x.length; i++) shuffled[i] = x[i];
    const random = keyedStream(seed, purpose, draw);
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      const tmp = shuffled[i];
      shuffled[i] = shuffled[j];
      shuffled[j] = tmp;
    }
    if (Math.abs(statistic(shuffled) - expected) >= threshold) extreme++;
  }
  return (extreme + 1) / (permutations + 1);
}
