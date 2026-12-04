// Class breaks against R: Fisher's natural breaks (classInt), standard
// deviations and pretty breaks, for real fields with 3 to 9 classes; geometric
// and manual breaks, ramps and category colors.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  categories,
  categoryColor,
  categoryFields,
  classify,
  classOf,
  continuousColor,
  DIVERGING,
  geometricCuts,
  jenks,
  MAX_CLASSES,
  methodNote,
  OTHER_COLOR,
  OTHER_KEY,
  PALETTE_GROUPS,
  pretty,
  QUALITATIVE_PALETTES,
  rampStops,
  parseBreaks,
  ramp,
  palettes,
  paletteKind,
  sample,
  sdCuts,
  withinSS,
} from "../src/map/classify.js";

const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url)));
const reference = read("./classify-reference.json");
const values = new Map();
function field(file, name) {
  const key = file + name;
  if (!values.has(key))
    values.set(
      key,
      read("../" + file).features.map((f) => f.properties[name]).filter(Number.isFinite),
    );
  return values.get(key);
}

test("natural breaks match R classInt's Fisher breaks and minimum within-class sum of squares", () => {
  assert.ok(reference.cases.length >= 40);
  for (const c of reference.cases) {
    const x = field(c.file, c.field);
    assert.equal(x.length, c.n, c.field);
    const cuts = classify(x, c.k, "jenks");
    const label = `${c.field} k=${c.k}`;
    // The same partition of every value, and therefore the same optimum.
    const ours = x.map((v) => classOf(v, cuts)),
      theirs = x.map((v) => classOf(v, c.fisher));
    assert.deepEqual(ours, theirs, label);
    assert.ok(Math.abs(withinSS(x, cuts) - c.ssd) <= 1e-6 * Math.max(1, c.ssd), label + " SSD");
    cuts.forEach((cut, i) => assert.ok(Math.abs(cut - c.fisher[i]) <= 1e-9 * Math.max(1, Math.abs(cut)), label));
  }
});

test("standard-deviation breaks match R and centre on the mean", () => {
  for (const c of reference.cases) {
    const x = field(c.file, c.field);
    const cuts = classify(x, c.k, "sd");
    assert.equal(cuts.length, c.sd.length, `${c.field} k=${c.k}`);
    cuts.forEach((cut, i) => assert.ok(Math.abs(cut - c.sd[i]) <= 1e-9 * Math.max(1, Math.abs(cut))));
  }
  // Odd counts put the mean in the middle class; even counts make it a break.
  const xs = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  assert.equal(sdCuts(xs, 4)[1], 5);
  assert.equal(classOf(5, sdCuts(xs, 3)), 1);
});

test("natural breaks keep ties together and handle few distinct values", () => {
  assert.deepEqual(jenks([1, 2, 2, 3, 10, 11, 12, 30], 3), [6.5, 21]);
  assert.deepEqual(jenks([5, 5, 5, 9, 9], 4), [7]);
  assert.deepEqual(jenks([4, 4, 4], 3), []);
  // Large inputs stay fast (divide and conquer over distinct values).
  const big = Array.from({ length: 10000 }, (_, i) => Math.sin(i) * 1000 + i / 10).sort((a, b) => a - b);
  const started = performance.now();
  assert.equal(jenks(big, 9).length, 8);
  assert.ok(performance.now() - started < 2000, "10,000 values in under 2 s");
});

test("manual breaks and long or diverging ramps", () => {
  assert.deepEqual(parseBreaks("10, 20;5  5"), [5, 10, 20]);
  assert.equal(parseBreaks("10, x"), null);
  assert.equal(parseBreaks("  "), null);
  assert.deepEqual(classify([1, 50], 5, "manual", { breaks: [30, 10, 10, NaN] }), [10, 30]);
  assert.equal(classify([1, 50], 5, "manual", { breaks: Array.from({ length: 14 }, (_, i) => i) }).length, MAX_CLASSES - 1);
  // Seven or fewer sequential classes take palette stops as before.
  assert.deepEqual(ramp("Lagoon", 7), palettes.Lagoon);
  assert.equal(new Set(ramp("Viridis", 9)).size, 9);
  assert.equal(ramp("Viridis", 9)[0], palettes.Viridis[0]);
  assert.equal(ramp("Viridis", 9)[8], palettes.Viridis[6]);
  // Diverging ramps keep their neutral middle in the middle.
  assert.equal(paletteKind("RdBu"), "diverging");
  assert.equal(paletteKind("Lagoon"), "sequential");
  for (const n of [3, 5, 7, 9]) assert.equal(ramp("RdBu", n)[(n - 1) / 2], palettes.RdBu[3], "RdBu " + n);
  assert.equal(sample(["#000000", "#ffffff"], 0), "#000000");
  assert.equal(sample(["#000000", "#ffffff"], 1), "#ffffff");
});

test("pretty breaks match base R's pretty() on real fields", () => {
  for (const c of reference.cases) {
    const x = field(c.file, c.field);
    assert.deepEqual(classify(x, c.k, "pretty"), c.pretty, `${c.field} k=${c.k}`);
  }
  // Known R results, ends included.
  assert.deepEqual(pretty(0.3, 47.2, 5), [0, 10, 20, 30, 40, 50]);
  assert.deepEqual(pretty(-3, 4, 4), [-4, -2, 0, 2, 4]);
  assert.deepEqual(pretty(0.012, 0.38, 7), [0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4]);
});

test("geometric intervals are equal steps of the logarithm, and need positive values", () => {
  const cuts = geometricCuts(1, 1000, 3);
  assert.equal(cuts.length, 2);
  assert.ok(Math.abs(cuts[0] - 10) < 1e-9 && Math.abs(cuts[1] - 100) < 1e-9);
  assert.deepEqual(classify([1, 5, 50, 1000], 3, "geometric").map((c) => Math.round(c)), [10, 100]);
  // Zero or negative values fall back to equal intervals, and say so.
  assert.deepEqual(classify([0, 10, 20, 30], 3, "geometric"), classify([0, 10, 20, 30], 3, "equal"));
  assert.match(methodNote([0, 10], "geometric"), /above zero/);
  assert.equal(methodNote([1, 10], "geometric"), null);
  assert.equal(methodNote([0, 10], "quantile"), null);
  assert.equal(MAX_CLASSES, 12);
  assert.equal(classify(Array.from({ length: 100 }, (_, i) => i), 12, "equal").length, 11);
});

test("ramps reverse, take the reader's own colors and run unclassed", () => {
  // Every palette is in exactly one picker group.
  const grouped = PALETTE_GROUPS.flatMap((g) => g.names);
  assert.deepEqual([...grouped].sort(), Object.keys(palettes).sort());
  for (const name of PALETTE_GROUPS[2].names) assert.ok(DIVERGING.has(name), name);
  // 11-stop diverging ramps keep their middle in the middle.
  for (const n of [3, 5, 9]) assert.equal(ramp("Spectral", n)[(n - 1) / 2], palettes.Spectral[5], "Spectral " + n);
  assert.deepEqual(ramp("Lagoon", 5, { reverse: true }), ramp("Lagoon", 5).reverse());
  assert.deepEqual(ramp("Custom", 3, { custom: ["#000000", "#ffffff"] }), ["#000000", "#636363", "#ffffff"]);
  // A broken custom ramp falls back to Lagoon.
  assert.deepEqual(ramp("Custom", 3, { custom: ["red"] }), ramp("Lagoon", 3));
  assert.deepEqual(rampStops("Custom", { custom: ["#111111", "#222222", "#333333", "#444444"] }), ["#111111", "#222222", "#333333"]);
  const at = continuousColor("Custom", 10, 20, { custom: ["#000000", "#ffffff"] });
  assert.equal(at(10), "#000000");
  assert.equal(at(20), "#ffffff");
  assert.equal(at(5), "#000000");
  assert.equal(continuousColor("Lagoon", 10, 20, { reverse: true })(10), palettes.Lagoon[6]);
  assert.equal(continuousColor("Lagoon", 3, 3)(3), sample(palettes.Lagoon, 0.5));
});

test("categories list up to 50 values with the reader's colors, labels, hidden and merged values", () => {
  const values = Array.from({ length: 60 }, (_, i) => "v" + (i % 55));
  // Fifty distinct colors, never repeated.
  assert.equal(new Set(Array.from({ length: 50 }, (_, i) => categoryColor(i))).size, 50);
  assert.equal(categoryColor(0, "Set2"), QUALITATIVE_PALETTES.Set2[0]);
  const all = categories(values, { max: 50 });
  assert.equal(all.items.length, 51);
  assert.equal(all.items.at(-1).count, 5);
  const c = categories(["a", "a", "b", "c", 3, 3, 3], {
    colors: { a: "#123456", [OTHER_KEY]: "#000000" },
    labels: { a: "Apples" },
    hidden: ["b"],
    other: ["c"],
  });
  assert.deepEqual(
    c.items.map((x) => [x.value, x.color, x.label, !!x.hidden, !!x.other, x.count]),
    [
      ["3", QUALITATIVE_PALETTES.OkabeIto[0], "3", false, false, 3],
      ["a", "#123456", "Apples", false, false, 2],
      ["b", QUALITATIVE_PALETTES.OkabeIto[2], "b", true, false, 1],
      ["Other", "#000000", "Other", false, true, 1],
    ],
  );
  assert.equal(c.colorOf(3), QUALITATIVE_PALETTES.OkabeIto[0]);
  assert.equal(c.colorOf("c"), "#000000");
  assert.equal(c.hiddenOf("b"), true);
  assert.equal(c.hiddenOf("a"), false);
  assert.equal(categories(["x", "y"], { hidden: [OTHER_KEY], max: 1 }).items.length, 2);
  assert.equal(categories(["x", "y", "z"], { hidden: [OTHER_KEY], max: 1 }).hiddenOf("z"), true);
  assert.equal(categories(["x", "y", "z"], { max: 1 }).colorOf("z"), OTHER_COLOR);
  // A real value "Other" keeps its name; the merged class is "Other values".
  assert.deepEqual(categories(["Other", "Other", "y", "z"], { max: 1 }).items.map((x) => x.label), ["Other", "Other values"]);
  // Whole numbers with few values can be categories; decimals cannot.
  const features = [
    { properties: { code: 1, share: 0.5, kind: "a" } },
    { properties: { code: 2, share: 1.5, kind: "b" } },
    { properties: { code: 1, share: 2, kind: "a" } },
  ];
  assert.deepEqual(categoryFields(features), ["code", "kind"]);
});
