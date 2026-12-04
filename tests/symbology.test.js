// The reader's symbology choices: checking saved and shared values, legend
// number formats, class and category edits, and legend entries with labels.
import test from "node:test";
import assert from "node:assert/strict";
import {
  legendNumber,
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
