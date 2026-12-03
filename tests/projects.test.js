// Projects on this device: version policy, names, change labels, undo.
import test from "node:test";
import assert from "node:assert/strict";
import {
  copyName,
  describeChange,
  expired,
  onlySwitch,
  prunable,
  shouldVersion,
  SNAPSHOT_INTERVAL,
  stableJSON,
  structural,
  UndoStack,
} from "../src/core/projects.js";

const T = 1_000_000_000;

test("stable JSON ignores key order", () => {
  assert.equal(stableJSON({ b: 1, a: { d: 2, c: [3, { f: 1, e: 0 }] } }), stableJSON({ a: { c: [3, { e: 0, f: 1 }], d: 2 }, b: 1 }));
});

test("versions: the first, then one per interval, forced ones anytime, never a duplicate", () => {
  assert.equal(shouldVersion([], "a", T), true);
  const versions = [{ createdAt: T, fingerprint: "a" }];
  assert.equal(shouldVersion(versions, "a", T + SNAPSHOT_INTERVAL * 2), false, "same content");
  assert.equal(shouldVersion(versions, "b", T + 1000), false, "too soon");
  assert.equal(shouldVersion(versions, "b", T + SNAPSHOT_INTERVAL), true);
  assert.equal(shouldVersion(versions, "b", T + 1000, { force: true }), true);
  assert.equal(shouldVersion(versions, "a", T + 1000, { force: true }), false, "forced duplicate");
});

test("pruning keeps the newest", () => {
  const versions = Array.from({ length: 53 }, (_, i) => ({ id: i, createdAt: T + i }));
  assert.deepEqual(prunable(versions, 50).map((v) => v.id), [2, 1, 0]);
  assert.deepEqual(prunable(versions.slice(0, 10), 50), []);
});

test("trash empties after 30 days", () => {
  const day = 24 * 60 * 60 * 1000;
  const projects = [{ id: 1 }, { id: 2, deletedAt: T }, { id: 3, deletedAt: T + 10 * day }];
  assert.deepEqual(expired(projects, T + 30 * day).map((p) => p.id), [2]);
});

test("copy names", () => {
  assert.equal(copyName("Wells", []), "Wells (copy)");
  assert.equal(copyName("Wells", ["Wells (copy)"]), "Wells (copy 2)");
  assert.equal(copyName("Wells (copy)", ["Wells (copy)"]), "Wells (copy 2)");
});

const base = {
  view: "map",
  active: "tracts",
  measure: "poverty",
  palette: "Lagoon",
  layers: [],
  layerViews: {},
  stack: [{ id: "tracts", visible: true }],
  groups: [],
  filter: null,
  bookmarks: [],
};
const names = { tracts: "Mississippi tracts", fire: "Fire stations", wells: "Wells" };
const nameOf = (id) => names[id] || id;

test("changes are named", () => {
  const added = { ...base, stack: [...base.stack, { id: "fire", visible: true }] };
  assert.equal(describeChange(base, added, nameOf), "add Fire stations");
  assert.equal(describeChange(added, base, nameOf), "remove Fire stations");
  assert.ok(structural(base, added) && !structural(base, { ...base, palette: "Ember" }));
  const imported = { ...base, layers: [{ id: "wells", name: "Wells" }], stack: [...base.stack, { id: "wells", visible: true }] };
  assert.equal(describeChange(base, imported, nameOf), "add Wells");
  assert.equal(describeChange(imported, { ...imported, layers: [{ id: "wells", name: "Water wells" }] }, nameOf), "rename Water wells");
  // Saved edits to an editable layer: a new collection, named and kept as a version.
  const sketch = { ...base, layers: [{ id: "s", name: "Sketch", editable: { geometry: "point" }, collection: { features: [] } }], stack: [...base.stack, { id: "s", visible: true }] };
  const saved = { ...sketch, layers: [{ ...sketch.layers[0], collection: { features: [{}] } }] };
  assert.equal(describeChange(sketch, saved, nameOf), "save edits to Sketch");
  assert.ok(structural(sketch, saved));
  assert.ok(!structural(sketch, { ...sketch, layers: [{ ...sketch.layers[0] }] }));
  const two = { ...added, stack: [{ id: "fire", visible: true }, { id: "tracts", visible: true }] };
  assert.equal(describeChange(added, two, nameOf), "move a layer");
  assert.equal(describeChange(added, { ...added, stack: [base.stack[0], { id: "fire", visible: false }] }, nameOf), "hide Fire stations");
  assert.equal(describeChange(added, { ...added, stack: [base.stack[0], { id: "fire", visible: true, look: { opacity: 0.5 } }] }, nameOf), "change Fire stations");
  assert.equal(describeChange(base, { ...base, palette: "Ember" }), "change symbology");
  assert.equal(describeChange(base, { ...base, layouts: [{ id: "layout-1" }] }), "change print layouts");
  assert.equal(describeChange(base, { ...base, filter: { kind: "radius" } }), "set the filter");
  assert.equal(describeChange(base, { ...base, view: "sql", rule: "rook" }), "change analysis settings");
});

test("switching the current layer is not an edit", () => {
  const added = { ...base, stack: [...base.stack, { id: "fire", visible: true }] };
  const switched = { ...added, active: "fire", measure: "count", layerViews: { tracts: { measure: "poverty" } } };
  assert.equal(onlySwitch(added, switched), true);
  assert.equal(onlySwitch(added, { ...switched, palette: "Ember", filter: { kind: "radius" } }), false);
  assert.equal(onlySwitch(base, { ...base, palette: "Ember" }), false);
});

test("undo stack: labels, redo cleared by a new step, limit", () => {
  const changes = [];
  const stack = new UndoStack({ max: 3, onChange: () => changes.push(1) });
  assert.equal(stack.canUndo, false);
  for (const label of ["a", "b", "c", "d"]) stack.push({ label, before: label + "0", after: label + "1" });
  assert.equal(stack.done.length, 3);
  assert.equal(stack.undoLabel, "d");
  assert.equal(stack.undo().before, "d0");
  assert.equal(stack.redoLabel, "d");
  assert.equal(stack.redo().after, "d1");
  stack.undo();
  stack.push({ label: "e" });
  assert.equal(stack.canRedo, false);
  assert.equal(changes.length, 8);
});
