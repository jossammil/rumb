// The reader's symbology choices: checking saved and shared values, legend
// number formats, class and category edits, and legend entries with labels.
import test from "node:test";
import assert from "node:assert/strict";
import {
  legendNumber,
  rangeStep,
  normalizeSymbology,
  setCategoryEdit,
  setClassEdit,
  SYMBOLOGY_DEFAULTS,
  SYMBOLOGY_KEYS,
} from "../src/map/symbology.js";
import { classItems } from "../src/map/legend.js";
import { LAYER_VIEW_KEYS } from "../src/core/state.js";
import { readShare } from "../src/core/share.js";

test("symbology keys are layer view keys with defaults", () => {
  for (const k of SYMBOLOGY_KEYS) assert.ok(LAYER_VIEW_KEYS.includes(k), k);
  assert.equal(SYMBOLOGY_DEFAULTS.reverse, false);
  assert.equal(SYMBOLOGY_DEFAULTS.classEdits, null);
});

test("saved and shared symbology keeps only what is in range", () => {
  assert.deepEqual(normalizeSymbology({}), {});
  assert.deepEqual(normalizeSymbology({ reverse: "yes", continuous: 1, customRamp: ["#000000"] }), {});
  assert.deepEqual(normalizeSymbology({ reverse: true, customRamp: ["#ABCDEF", "red", "#000000", "#111111", "#222222"] }), {
    reverse: true,
    customRamp: ["#abcdef", "#000000", "#111111"],
  });
  assert.deepEqual(
    normalizeSymbology({ classEdits: { colors: [null, "#ff0000", "nope"], labels: [3, "Low"], hidden: [false, true, "x"] } }),
    { classEdits: { colors: [null, "#ff0000", null], labels: [null, "Low"], hidden: [false, true, false] } },
  );
  assert.deepEqual(normalizeSymbology({ classEdits: { colors: [null], hidden: [false] } }), {});
  assert.deepEqual(
    normalizeSymbology({
      categoryStyle: { palette: "Nope", max: 99, colors: { a: "#00ff00", b: "blue" }, labels: { a: "A" }, hidden: ["a", 3, "a"], other: [] },
    }),
    { categoryStyle: { colors: { a: "#00ff00" }, labels: { a: "A" }, hidden: ["a"] } },
  );
  assert.deepEqual(normalizeSymbology({ categoryStyle: { palette: "Set2", max: 12 } }), { categoryStyle: { palette: "Set2", max: 12 } });
  assert.deepEqual(normalizeSymbology({ legendFormat: { decimals: 1, prefix: "$" } }), {
    legendFormat: { decimals: 1, separator: true, prefix: "$", suffix: "" },
  });
  // A format with nothing set is the default.
  assert.deepEqual(normalizeSymbology({ legendFormat: { decimals: 9 } }), {});
});

test("share links carry symbology edits and drop broken ones", () => {
  const data = {
    v: 1,
    r: "ms",
    a: "tracts",
    s: [{ i: "tracts" }],
    w: { palette: "Custom", customRamp: ["#000000", "#ffffff"], reverse: true, classEdits: { colors: ["#123456"] }, legendFormat: { suffix: "%" } },
  };
  const { state } = readShare(data, { known: () => true, palettes: ["Lagoon"], region: "ms" });
  assert.equal(state.palette, "Custom");
  assert.deepEqual(state.customRamp, ["#000000", "#ffffff"]);
  assert.equal(state.reverse, true);
  assert.deepEqual(state.classEdits, { colors: ["#123456"] });
  assert.equal(state.legendFormat.suffix, "%");
  const broken = readShare({ ...data, w: { classEdits: "x", reverse: 2 } }, { known: () => true, palettes: ["Lagoon"], region: "ms" });
  assert.equal(broken.state.classEdits, undefined);
  assert.equal(broken.state.reverse, undefined);
});

test("legend numbers: automatic or fixed decimals, separators, prefix and suffix", () => {
  assert.equal(legendNumber()(12345.678), "12,345.68");
  assert.equal(legendNumber({ decimals: 0 })(12345.678), "12,346");
  assert.equal(legendNumber({ decimals: 1, separator: false })(12345.6), "12345.6");
  assert.equal(legendNumber({ decimals: 2, prefix: "$", suffix: " k" })(3), "$3.00 k");
  assert.equal(legendNumber({ suffix: "%" })(NaN), "Unavailable");
});

test("class and category edits set, clear and tidy up", () => {
  let e = setClassEdit(null, "colors", 2, "#ff0000");
  assert.deepEqual(e, { colors: [null, null, "#ff0000"] });
  e = setClassEdit(e, "hidden", 0, true);
  assert.deepEqual(e.hidden, [true]);
  e = setClassEdit(e, "colors", 2, null);
  e = setClassEdit(e, "hidden", 0, false);
  assert.equal(e, null);
  let c = setCategoryEdit(null, "colors", "Hinds", "#00ff00");
  assert.deepEqual(c, { colors: { Hinds: "#00ff00" } });
  c = setCategoryEdit(c, "hidden", "Hinds", true);
  c = setCategoryEdit(c, "other", "Rankin", true);
  assert.deepEqual(c, { colors: { Hinds: "#00ff00" }, hidden: ["Hinds"], other: ["Rankin"] });
  c = setCategoryEdit(c, "colors", "Hinds", null);
  c = setCategoryEdit(c, "hidden", "Hinds", false);
  c = setCategoryEdit(c, "other", "Rankin", false);
  assert.equal(c, null);
});

test("class legend entries take the reader's labels, number format and hidden classes", () => {
  const colors = ["#111111", "#222222", "#333333"];
  const plain = classItems(colors, [10, 20], "#999999");
  assert.deepEqual(plain.map((x) => x.text), ["< 10", "10–<20", "≥ 20", "Unavailable"]);
  const edited = classItems(colors, [1000, 2000.5], "#999999", {
    format: legendNumber({ decimals: 0, suffix: " people" }),
    labels: [null, "Middle"],
    hidden: [false, false, true],
  });
  assert.deepEqual(edited.map((x) => x.text), ["< 1,000 people", "Middle", "≥ 2,001 people", "Unavailable"]);
  assert.equal(edited[2].hidden, true);
  assert.equal(edited[0].hidden, undefined);
});

test("proportional symbols size from the smallest value to the largest", async () => {
  const { sizer, sizeLegend, sizeSettings, nestedCircles, symbolPoint } = await import("../src/map/proportional.js");
  assert.equal(sizeSettings({}), null);
  assert.deepEqual(sizeSettings({ sizeField: "n", sizeMin: 30, sizeMax: 10, sizeScale: "nope" }), { field: "n", min: 30, max: 30, scale: "area" });
  const area = sizer([0, 25, 100, null, "x"], { min: 2, max: 12, scale: "area" });
  assert.equal(area.size(0), 2);
  assert.equal(area.size(100), 12);
  assert.equal(area.size(25), 7); // 2 + 10 × 0.25^0.5
  assert.equal(area.size(null), null);
  const radius = sizer([0, 100], { min: 2, max: 12, scale: "radius" });
  assert.equal(radius.size(25), 4.5);
  assert.equal(sizer([5, 5], { max: 9 }).size(5), 9);
  assert.equal(sizer([null, NaN]), null);
  // Legend: the largest value, then rounded values inside the range.
  const steps = sizeLegend(sizer([3, 1234]));
  assert.deepEqual(steps.map((x) => x.value), [1234, 610, 200]);
  assert.ok(steps[0].radius > steps[1].radius && steps[1].radius > steps[2].radius);
  // Nested circles share a bottom edge; labels at least a line apart.
  const nest = nestedCircles([{ radius: 10 }, { radius: 9.5 }, { radius: 4 }]);
  assert.ok(nest.circles.every((c) => Math.abs(c.cy + c.r - 26) < 1e-9));
  assert.ok(nest.circles[1].y - nest.circles[0].y >= 11);
  // Areas: the centre of their largest part.
  const square = (x, y, s) => [[[x, y], [x + s, y], [x + s, y + s], [x, y + s], [x, y]]];
  assert.deepEqual(symbolPoint({ type: "Polygon", coordinates: square(0, 0, 2) }), [1, 1]);
  assert.deepEqual(symbolPoint({ type: "MultiPolygon", coordinates: [square(10, 10, 1), square(0, 0, 4)] }), [2, 2]);
  assert.equal(symbolPoint(null), null);
});

test("sized layers draw each feature's radius, and areas a circle at their centre", async () => {
  const { entryStyle, layerSpecs } = await import("../src/map/layer-specs.js");
  const colors = { outline: "#000", pointStroke: "#fff", label: "#ccc", halo: "#111" };
  const sized = { style: { sizeField: "n" }, label: "name" };
  const points = layerSpecs("x", "point", colors, entryStyle(sized, "point"));
  assert.deepEqual(points[0].spec.paint["circle-radius"], ["coalesce", ["get", "__rumb_size"], 5]);
  assert.ok(points[0].spec.layout["circle-sort-key"]);
  const areas = layerSpecs("x", "polygon", colors, entryStyle(sized, "polygon"));
  const bubble = areas.find((s) => s.id === "lyr-x-bubble");
  assert.equal(bubble.band, "point");
  assert.deepEqual(bubble.spec.filter, ["==", ["get", "__rumb_centroid"], true]);
  assert.ok(areas.find((s) => s.id === "lyr-x-fill").spec.paint["fill-opacity"] < 0.5);
  assert.deepEqual(areas.find((s) => s.id === "lyr-x-label").spec.filter, ["!", ["==", ["get", "__rumb_centroid"], true]]);
  // Tile layers and lines are not sized.
  assert.ok(!layerSpecs("x", "polygon", colors, entryStyle(sized, "polygon"), { sourceLayer: "t" }).some((s) => s.id === "lyr-x-bubble"));
  assert.equal(entryStyle(sized, "line").sized, undefined);
});

test("classes can be written as ranges that do not overlap", () => {
  const colors = ["#1", "#2", "#3", "#4"];
  const text = (cuts, step, format) => classItems(colors, cuts, "#9", { step, format }).slice(0, 4).map((x) => x.text);
  assert.deepEqual(text([20, 25, 30], 0.1), ["Under 20", "20 to 24.9", "25 to 29.9", "30 or more"]);
  assert.deepEqual(text([20, 25, 30], 1), ["Under 20", "20 to 24", "25 to 29", "30 or more"]);
  // A break shown rounded ends the class before it one step lower.
  assert.deepEqual(text([10, 14.94, 20], 0.1, legendNumber({ decimals: 1 })), ["Under 10.0", "10.0 to 14.8", "14.9 to 19.9", "20.0 or more"]);
  // A class one step wide is that value, not "5 to 5".
  assert.deepEqual(text([5, 6, 8], 1), ["Under 5", "5", "6 to 7", "8 or more"]);
  assert.equal(rangeStep([20, 25, 31.7]), 0.1);
  assert.equal(rangeStep([1, 2, 3]), 1);
  assert.equal(rangeStep([1.234, null, NaN]), 0.01);
  assert.equal(rangeStep([1.234], { decimals: 0 }), 1);
  assert.deepEqual(normalizeSymbology({ legendFormat: { ranges: true } }).legendFormat, { decimals: null, separator: true, prefix: "", suffix: "", ranges: true });
  assert.equal(normalizeSymbology({ legendFormat: { ranges: "yes" } }).legendFormat, undefined);
});
