// Styles: copying a layer's look and symbology, fitting it to another layer,
// and the project's saved styles.
import test from "node:test";
import assert from "node:assert/strict";
import { captureStyle, fitStyle, MAX_STYLES, normalizeStyle, normalizeStyles, saveStyle } from "../src/map/styles.js";

const entry = { id: "a", visible: true, style: { opacity: 0.5, shape: "star", sizeField: "pop", dash: "dot" }, label: "name", labelStyle: { size: 14 } };
const view = {
  measure: "rate",
  category: null,
  symbolRules: null,
  palette: "Viridis",
  classification: "jenks",
  count: 6,
  breaks: [],
  reverse: true,
  classEdits: { colors: { 0: "#ff0000" } },
  k: 9, // analysis settings stay behind
};

test("a style carries the look, labels and symbology, not analysis settings", () => {
  const s = captureStyle(entry, view);
  assert.deepEqual(s.look, entry.style);
  assert.equal(s.label, "name");
  assert.equal(s.view.palette, "Viridis");
  assert.equal(s.view.reverse, true);
  assert.equal(s.view.k, undefined);
  // A copy: later edits to the layer do not change it.
  entry.style.opacity = 0.9;
  assert.equal(s.look.opacity, 0.5);
  entry.style.opacity = 0.5;
});

test("pasting fits a style to the layer's fields", () => {
  const s = captureStyle(entry, view);
  const same = fitStyle(s, { numbers: ["rate", "pop"], categories: [], fields: ["rate", "pop", "name"] });
  assert.deepEqual(same.dropped, []);
  assert.equal(same.view.measure, "rate");
  assert.equal(same.look.sizeField, "pop");
  assert.equal(same.label, "name");
  const other = fitStyle(s, { numbers: ["income"], categories: ["type"], fields: ["income", "type"] });
  assert.deepEqual(other.dropped, ["size field pop", "color field rate", "labels by name"]);
  assert.equal(other.view.measure, "");
  assert.equal(other.view.classEdits, null);
  assert.equal(other.view.palette, "Viridis");
  assert.equal(other.look.sizeField, undefined);
  assert.equal(other.look.shape, "star");
  assert.equal(other.label, null);
  // Rules need every field they test.
  const rules = captureStyle({ style: {} }, { symbolRules: [{ field: "type", op: "filled", more: [{ field: "zone", op: "empty" }], color: "#111111" }] });
  assert.deepEqual(fitStyle(rules, { fields: ["type"] }).dropped, ["rules on zone"]);
  assert.equal(fitStyle(rules, { fields: ["type", "zone"] }).view.symbolRules.length, 1);
  // Categories need their field among the layer's categories.
  const cats = captureStyle({ style: {} }, { category: "type", categoryStyle: { max: 9 } });
  assert.equal(fitStyle(cats, { categories: ["type"] }).view.category, "type");
  assert.equal(fitStyle(cats, { categories: [] }).view.categoryStyle, null);
});

test("saved styles are checked, unique by name and capped", () => {
  assert.equal(normalizeStyle(null), null);
  const bad = normalizeStyle({ look: { shape: "blob", opacity: 4, color: "#00ff00" }, view: { palette: "Nope", classification: "magic", count: 99 } });
  assert.deepEqual(bad.look, { color: "#00ff00" });
  assert.equal(bad.view.palette, undefined);
  assert.equal(bad.view.classification, undefined);
  assert.equal(bad.view.count, undefined);
  const s = captureStyle(entry, view);
  let list = saveStyle([], "Rates", s);
  list = saveStyle(list, "  rates ", { ...s, look: { opacity: 0.2 } });
  assert.equal(list.length, 1);
  assert.equal(list[0].name, "rates");
  assert.equal(list[0].style.look.opacity, 0.2);
  assert.equal(saveStyle(list, "   ", s), list);
  const many = Array.from({ length: 40 }, (_, i) => ({ name: "S" + i, style: s }));
  assert.equal(normalizeStyles(many).length, MAX_STYLES);
  assert.deepEqual(normalizeStyles([{ name: "x" }, { style: s }, "nope"]), []);
});
