// Projects on this device: version policy, names, change labels, undo.
import test from "node:test";
import assert from "node:assert/strict";
import {
  changedKeys,
  copyName,
  describeChange,
  estimateCollectionBytes,
  expired,
  onlySwitch,
  prunable,
  shouldVersion,
  SNAPSHOT_INTERVAL,
  stableJSON,
  structural,
  UndoStack,
} from "../src/core/projects.js";
import { clearPrefs } from "../src/core/storage.js";
import { clearBrowserData, scopeDir } from "../src/panels/reset.js";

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

test("browser reset clears only rumb's storage, preserving sibling apps on the same host", async () => {
  const map = new Map([
    ["rumb.settings", '{"theme":"hud"}'],
    ["rumb.region", '"de"'],
    ["rumb.layout", '{"tree":{}}'],
    ["plank.theme", '"starship"'],
    ["pocketr.settings", '{"theme":"dark"}'],
  ]);
  const storage = {
    get length() {
      return map.size;
    },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    removeItem: (k) => map.delete(k),
  };
  assert.equal(clearPrefs(storage), 3);
  assert.deepEqual([...map.keys()], ["plank.theme", "pocketr.settings"]);

  // Full clearBrowserData: default preserves offline caches & other apps' caches/workers.
  map.set("rumb.region", '"tx"');
  const cacheNames = new Set(["rumb-pending", "rumb-shell-v1", "rumb-data-ms-abc", "rumb-vendor-v1", "denr-shell-v1"]);
  const cachesApi = {
    keys: async () => [...cacheNames],
    delete: async (k) => cacheNames.delete(k),
  };
  let autosaveReset = 0,
    deletedDb = null;
  const unreg = [];
  const serviceWorker = {
    getRegistrations: async () => [
      { scope: "https://jossammil.github.io/rumb/", unregister: async () => (unreg.push("rumb"), true) },
      { scope: "https://jossammil.github.io/denr/", unregister: async () => (unreg.push("denr"), true) },
    ],
  };
  const first = await clearBrowserData({
    autosave: { reset: async () => autosaveReset++ },
    storage,
    cachesApi,
    serviceWorker,
    deleteDB: async (name) => (deletedDb = name),
    includeOffline: false,
    scopePath: "/rumb/index.html",
  });
  assert.equal(scopeDir("/rumb/index.html"), "/rumb/");
  assert.equal(autosaveReset, 1);
  assert.equal(deletedDb, "rumb-projects");
  assert.equal(first.clearedPrefs, 1);
  assert.deepEqual(first.deletedCaches, ["rumb-pending"]);
  assert.equal(first.unregisteredWorkers, 0);
  assert.deepEqual([...cacheNames], ["rumb-shell-v1", "rumb-data-ms-abc", "rumb-vendor-v1", "denr-shell-v1"]);

  // With includeOffline: true, rumb's offline caches and worker go; denr stays untouched.
  const second = await clearBrowserData({
    storage,
    cachesApi,
    serviceWorker,
    deleteDB: async () => {},
    includeOffline: true,
    scopePath: "/rumb/",
  });
  assert.deepEqual(second.deletedCaches.sort(), ["rumb-data-ms-abc", "rumb-shell-v1", "rumb-vendor-v1"]);
  assert.equal(second.unregisteredWorkers, 1);
  assert.deepEqual(unreg, ["rumb"]);
  assert.deepEqual([...cacheNames], ["denr-shell-v1"]);
});

test("UndoStack drops oldest steps past its byte budget and changedKeys diffs collections by identity", () => {
  const makeCollection = (n) => ({
    type: "FeatureCollection",
    features: Array.from({ length: n }, (_, i) => ({
      type: "Feature",
      id: "f" + i,
      properties: { a: i, b: "x" },
      geometry: { type: "Point", coordinates: [i, i] },
    })),
  });
  const c1 = makeCollection(10);
  const c2 = makeCollection(10);
  const c3 = makeCollection(10);
  const oneSize = estimateCollectionBytes(c1);
  assert.ok(oneSize > 1000, "collection estimate scales with features");
  assert.deepEqual(
    changedKeys({ layers: [{ id: "a", collection: c1 }] }, { layers: [{ id: "a", collection: c1 }] }),
    [],
    "identical collection reference reports no change",
  );
  assert.deepEqual(
    changedKeys({ layers: [{ id: "a", collection: c1 }] }, { layers: [{ id: "a", collection: c2 }] }),
    ["layers"],
    "replaced collection reference reports layers changed",
  );
  const stack = new UndoStack({ maxBytes: Math.round(oneSize * 2.5) });
  stack.push({ label: "s1", before: { layers: [] }, after: { layers: [{ id: "a", collection: c1 }] } });
  stack.push({ label: "s2", before: { layers: [{ id: "a", collection: c1 }] }, after: { layers: [{ id: "a", collection: c2 }] } });
  stack.push({ label: "s3", before: { layers: [{ id: "a", collection: c2 }] }, after: { layers: [{ id: "a", collection: c3 }] } });
  assert.equal(stack.done.length, 1, "drops oldest steps until unique collections fit within byte budget");
  assert.equal(stack.done[0].label, "s3");
  assert.equal(stack.bytes, oneSize * 2);
});
