// Seeded random numbers for permutation tests and Monte Carlo replicates.
// A uint32 seed determines every draw, so results repeat across browsers.
// Permutation tests, scan replicates and point-pattern envelopes draw from
// keyed streams (Philox, below), so each draw is a pure function of the
// seed and its place and can run in any order or on the GPU (stats/gpu/)
// with the same result. Mulberry32 remains for the model diagnostics.
// Pure.

import { lgamma } from "./dist.js";

/** Mulberry32: a function returning uniform numbers in [0, 1). */
export function randomGenerator(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let x = Math.imul(state ^ (state >>> 15), 1 | state);
    x ^= x + Math.imul(x ^ (x >>> 7), 61 | x);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- Keyed streams ------------------------------------------------------------
// Philox2x32-10 (Salmon, Moraes, Dror & Shaw 2011, "Parallel random numbers:
// as easy as 1, 2, 3"): a 32-bit key and a 64-bit counter give two 32-bit
// words. Only integer operations, so WGSL repeats it bit for bit.

const PHILOX_M = 0xd256d193,
  PHILOX_W = 0x9e3779b9;

/** The high 32 bits of the 64-bit product of two uint32s, in 16-bit limbs (as WGSL does it). */
export function mulhi32(a, b) {
  const a0 = a & 0xffff,
    a1 = a >>> 16,
    b0 = b & 0xffff,
    b1 = b >>> 16;
  const lo = a0 * b0,
    m1 = a1 * b0,
    m2 = a0 * b1;
  const carry = ((lo >>> 16) + (m1 & 0xffff) + (m2 & 0xffff)) >>> 16;
  return (a1 * b1 + (m1 >>> 16) + (m2 >>> 16) + carry) >>> 0;
}

const pair = new Uint32Array(2);
/** Philox2x32-10 of counter (c0, c1) under `key`; writes the two words to `out` and returns it. */
export function philox2x32(key, c0, c1, out = pair) {
  let k = key >>> 0,
    L = c0 >>> 0,
    R = c1 >>> 0;
  for (let round = 0; round < 10; round++) {
    if (round) k = (k + PHILOX_W) >>> 0;
    const hi = mulhi32(PHILOX_M, L);
    const lo = Math.imul(PHILOX_M, L) >>> 0;
    L = (hi ^ k ^ R) >>> 0;
    R = lo;
  }
  out[0] = L;
  out[1] = R;
  return out;
}

/**
 * Each kind of draw has its own streams, so no two kinds share numbers:
 * the first counter word is purpose · 2^24 + index (a draw or replicate,
 * below 2^24).
 */
export const STREAMS = { local: 1, globalI: 2, globalG: 3, globalC: 4, scan: 5, points: 6 };
const MAX_INDEX = 1 << 24;
const streamWord = (purpose, index) => {
  if (!(index >= 0 && index < MAX_INDEX)) throw new Error("Too many draws for a keyed stream.");
  return ((purpose << 24) | index) >>> 0;
};

/**
 * Uniform numbers in [0, 1) from stream (purpose, index) under `seed`,
 * starting at word pair `start`: words are used in counter order, two per
 * Philox call.
 */
export function keyedStream(seed, purpose, index, start = 0) {
  const c0 = streamWord(purpose, index),
    out = new Uint32Array(2);
  let next = start >>> 0,
    half = 2;
  return () => {
    if (half === 2) {
      philox2x32(seed, c0, next, out);
      next = (next + 1) >>> 0;
      half = 0;
    }
    return out[half++] / 4294967296;
  };
}

/**
 * Local (conditional) permutations: area i's draw `draw` uses stream
 * (local, draw) from word pair i · 2^15, so each (area, draw) has 2^16 words
 * of its own. Areas must number below 2^17, and an area may draw at most
 * 2^16 neighbors.
 */
export const LOCAL_AREAS = 1 << 17;
export const LOCAL_WORDS = 1 << 16;

/**
 * Fills `words` (a Uint32Array of at least k) with area i's first k words for
 * conditional-permutation draw `draw`.
 */
export function localWords(seed, draw, i, k, words) {
  const c0 = streamWord(STREAMS.local, draw),
    base = i * (LOCAL_WORDS >>> 1);
  for (let m = 0; m < k; m += 2) {
    philox2x32(seed, c0, base + (m >>> 1), pair);
    words[m] = pair[0];
    if (m + 1 < k) words[m + 1] = pair[1];
  }
  return words;
}

/** floor(word · range / 2^32): a uniform index below `range` from a 32-bit word (WGSL: mulhi). */
export const boundedIndex = (word, range) => Math.floor((word * range) / 4294967296);

/** Shuffles an array in place (Fisher–Yates) and returns it. */
export function shuffle(values, random) {
  for (let i = values.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const tmp = values[i];
    values[i] = values[j];
    values[j] = tmp;
  }
  return values;
}

// Inversion (Kachitvichyanukul & Schmeiser's BINV): walk the distribution
// function from zero. Used while n·p is small, so the walk is short.
function binomialInversion(n, p, random) {
  const q = 1 - p,
    s = p / q,
    a = (n + 1) * s;
  for (;;) {
    let r = q ** n,
      u = random(),
      x = 0;
    while (u > r) {
      u -= r;
      x++;
      if (x > n) break;
      r *= a / x - s;
    }
    if (x <= n) return x;
  }
}

// Transformed rejection with squeeze (Hörmann 1993, "BTRS"), for n·p ≥ 10.
function binomialRejection(n, p, random) {
  const q = 1 - p,
    spq = Math.sqrt(n * p * q),
    b = 1.15 + 2.53 * spq,
    a = -0.0873 + 0.0248 * b + 0.01 * p,
    c = n * p + 0.5,
    vr = 0.92 - 4.2 / b,
    alpha = (2.83 + 5.1 / b) * spq,
    lpq = Math.log(p / q),
    m = Math.floor((n + 1) * p),
    h = lgamma(m + 1) + lgamma(n - m + 1);
  for (;;) {
    const u = random() - 0.5,
      us = 0.5 - Math.abs(u);
    let v = random();
    const k = Math.floor(((2 * a) / us + b) * u + c);
    if (k < 0 || k > n) continue;
    if (us >= 0.07 && v <= vr) return k;
    v = Math.log((v * alpha) / (a / (us * us) + b));
    if (v <= h - lgamma(k + 1) - lgamma(n - k + 1) + (k - m) * lpq) return k;
  }
}

/** A binomial draw: successes in n trials with probability p. */
export function binomial(n, p, random) {
  if (n <= 0 || p <= 0) return 0;
  if (p >= 1) return n;
  // Draw the rarer outcome, so the samplers see p ≤ ½.
  if (p > 0.5) return n - binomial(n, 1 - p, random);
  return n * p < 10 ? binomialInversion(n, p, random) : binomialRejection(n, p, random);
}

/**
 * A multinomial draw of n items over categories with the given weights
 * (any non-negative scale), by sequential conditional binomials. Returns an
 * Int32Array of counts. `tail` may pass precomputed suffix sums of the weights.
 */
export function multinomial(n, weights, random, tail = suffixSums(weights)) {
  const counts = new Int32Array(weights.length);
  let left = n;
  for (let i = 0; i < weights.length && left > 0; i++) {
    if (tail[i] <= 0) break;
    const k = i === weights.length - 1 ? left : binomial(left, Math.min(1, weights[i] / tail[i]), random);
    counts[i] = k;
    left -= k;
  }
  return counts;
}

/** Suffix sums: tail[i] = weights[i] + … + weights[last]. */
export function suffixSums(weights) {
  const tail = new Float64Array(weights.length);
  let sum = 0;
  for (let i = weights.length - 1; i >= 0; i--) tail[i] = sum += weights[i];
  return tail;
}
