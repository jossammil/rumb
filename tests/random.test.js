// Keyed streams: Philox2x32-10 against Random123's known answers, the
// integer helpers the GPU repeats, and the sparse partial Fisher–Yates picks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { LOCAL_WORDS, STREAMS, boundedIndex, keyedStream, localWords, mulhi32, philox2x32 } from "../src/stats/random.js";
import { conditionalCounts, isExtreme, localPicks, makeJob, pickScratch, simulateLocal } from "../src/stats/permute.js";

test("Philox2x32-10 matches Random123's known-answer vectors", () => {
  const cases = [
    [0, 0, 0, 0xff1dae59, 0x6cd10df2],
    [0xffffffff, 0xffffffff, 0xffffffff, 0x2c3f628b, 0xab4fd7ad],
    [0x13198a2e, 0x243f6a88, 0x85a308d3, 0xdd7ce038, 0xf62a4c12],
  ];
  for (const [key, c0, c1, w0, w1] of cases) assert.deepEqual([...philox2x32(key, c0, c1, new Uint32Array(2))], [w0, w1]);
});

test("mulhi32 and boundedIndex are exact", () => {
  const edge = [0, 1, 2, 0xffff, 0x10000, 0x7fffffff, 0x80000000, 0xfffffffe, 0xffffffff, 0xd256d193];
  let s = 7;
  const pairs = edge.flatMap((a) => edge.map((b) => [a, b]));
  for (let i = 0; i < 20000; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const a = s;
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    pairs.push([a, s]);
  }
  for (const [a, b] of pairs) assert.equal(mulhi32(a, b), Number((BigInt(a) * BigInt(b)) >> 32n));
  for (const [a] of pairs.slice(0, 2000)) for (const range of [1, 2, 7, 9128, 131071])
    assert.equal(boundedIndex(a, range), mulhi32(a, range));
});

test("keyed streams repeat, and purposes and indexes do not share numbers", () => {
  const take = (r, n) => Array.from({ length: n }, r);
  assert.deepEqual(take(keyedStream(12345, STREAMS.scan, 3), 9), take(keyedStream(12345, STREAMS.scan, 3), 9));
  assert.notDeepEqual(take(keyedStream(12345, STREAMS.scan, 3), 4), take(keyedStream(12345, STREAMS.scan, 4), 4));
  assert.notDeepEqual(take(keyedStream(12345, STREAMS.scan, 3), 4), take(keyedStream(12345, STREAMS.points, 3), 4));
  assert.notDeepEqual(take(keyedStream(12345, STREAMS.scan, 3), 4), take(keyedStream(12346, STREAMS.scan, 3), 4));
  for (const v of take(keyedStream(1, STREAMS.local, 0), 1000)) assert.ok(v >= 0 && v < 1);
  // Area i's local words are its own: area 1 starts where area 0's 2^16 words end.
  const a0 = localWords(5, 2, 0, LOCAL_WORDS, new Uint32Array(LOCAL_WORDS));
  const a1 = localWords(5, 2, 1, 4, new Uint32Array(4));
  const next = keyedStream(5, STREAMS.local, 2, LOCAL_WORDS / 2);
  assert.deepEqual([...a1], [0, 0, 0, 0].map(() => Math.round(next() * 4294967296)));
  assert.notDeepEqual([...a0.slice(0, 4)], [...a1]);
  assert.throws(() => keyedStream(1, STREAMS.scan, 1 << 24), /Too many draws/);
});

// The dense version the CPU used before: the whole pool, i swapped out.
function densePicks(words, i, n, k) {
  const pool = Int32Array.from({ length: n }, (_, a) => a);
  pool[i] = n - 1;
  const picks = [];
  for (let m = 0; m < k; m++) {
    const j = m + boundedIndex(words[m], n - 1 - m);
    const picked = pool[j];
    pool[j] = pool[m];
    pool[m] = picked;
    picks.push(picked);
  }
  return picks;
}

test("sparse picks equal a dense partial Fisher–Yates shuffle, without i or repeats", () => {
  for (const [n, k] of [[3, 2], [10, 9], [50, 6], [400, 40], [9129, 8]]) {
    const scratch = pickScratch(k),
      picks = new Int32Array(k),
      words = new Uint32Array(Math.max(2, k));
    for (let draw = 0; draw < 40; draw++)
      for (const i of [0, 1, n >> 1, n - 2, n - 1]) {
        localPicks(99, draw, i, n, k, picks, scratch);
        localWords(99, draw, i, k, words);
        assert.deepEqual([...picks], densePicks(words, i, n, k));
        assert.equal(new Set(picks).size, k);
        assert.ok(![...picks].includes(i));
        assert.ok([...picks].every((j) => j >= 0 && j < n));
      }
  }
});

test("local picks are uniform over the other areas", () => {
  const n = 12,
    k = 3,
    draws = 24000,
    seen = new Float64Array(n),
    scratch = pickScratch(k),
    picks = new Int32Array(k);
  for (let draw = 0; draw < draws; draw++) {
    localPicks(2026, draw, 4, n, k, picks, scratch);
    for (const j of picks) seen[j]++;
  }
  assert.equal(seen[4], 0);
  const expected = (draws * k) / (n - 1);
  const chi = [...seen].reduce((s, o, j) => (j === 4 ? s : s + (o - expected) ** 2 / expected), 0);
  // 10 degrees of freedom: the 99.9th percentile is 29.6.
  assert.ok(chi < 29.6, "chi-square " + chi.toFixed(1));
});

test("counts for some areas equal those areas' counts in a full run", () => {
  const values = Array.from({ length: 30 }, (_, i) => Math.sin(i * 1.7) * 3 + i / 10);
  const rows = values.map((_, i) => [(i + 1) % 30, (i + 2) % 30, (i + 29) % 30]);
  const job = makeJob({
    values,
    rows,
    shift: () => 0,
    scale: (i) => values[i],
    divide: () => 3,
    expected: (i) => (-values[i] * values[i]) / 29,
    observed: values.map((v, i) => (v * rows[i].reduce((s, j) => s + values[j], 0)) / 3),
  });
  const all = conditionalCounts(job, 199, 7);
  const some = conditionalCounts(job, 199, 7, [3, 17, 29]);
  for (const i of [3, 17, 29]) assert.equal(some[i], all[i]);
  assert.equal(some[0], 0);
  assert.ok(all.some((c) => c > 0));
  // simulateLocal (the GPU's recheck, on sparse picks) makes the same calls.
  const scratch = pickScratch(3),
    picks = new Int32Array(3);
  for (let i = 0; i < 30; i++) {
    if (!(job.threshold[i] > 0)) continue;
    let c = 0;
    for (let d = 0; d < 199; d++) if (isExtreme(simulateLocal(job, 7, d, i, picks, scratch), job.expected[i], job.threshold[i])) c++;
    assert.equal(c, all[i]);
  }
});
