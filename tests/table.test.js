// The attribute table's queries: columns, filters (AND, OR, missing values,
// paused), search, sorting, statistics, counts and CSV.
import test from "node:test";
import assert from "node:assert/strict";
import { bboxOf, columnsOf, emptyFilter, fieldStats, filterRows, overlaps, sortRows, toCSV, valueCounts } from "../src/table/query.js";

const pt = (x, y, properties) => ({ type: "Feature", geometry: { type: "Point", coordinates: [x, y] }, properties });
const FEATURES = [
  pt(0, 0, { id: "a", name: "Alpha", pop: 120, type: "Fire", __rumb_color: "#000" }),
  pt(1, 1, { id: "b", name: "beta", pop: 8, type: "EMS" }),
  pt(2, 2, { id: "c", name: "Gamma 10", pop: null, type: "Fire" }),
  pt(3, 3, { id: "d", name: "Gamma 9", pop: 45, type: "" }),
  pt(4, 4, { id: "e", name: "Delta, Inc", pop: 45, type: "Police" }),
];
const COLS = columnsOf(FEATURES);
const f = (patch) => ({ ...emptyFilter(), ...patch });

test("columns and their types, internal and hidden fields left out", () => {
  assert.deepEqual(COLS, [
    { field: "id", type: "text" },
    { field: "name", type: "text" },
    { field: "pop", type: "number" },
    { field: "type", type: "text" },
  ]);
  assert.deepEqual(columnsOf(FEATURES, { hidden: ["pop", "id"] }).map((c) => c.field), ["name", "type"]);
  // Mixed numbers and text read as text.
  assert.equal(columnsOf([pt(0, 0, { x: 1 }), pt(0, 0, { x: "n/a" })])[0].type, "text");
});

test("filters keep, drop or isolate rows", () => {
  const ids = (rows) => rows.map((i) => FEATURES[i].properties.id).join("");
  assert.equal(ids(filterRows(FEATURES, COLS)), "abcde");
  assert.equal(ids(filterRows(FEATURES, COLS, { pop: f({ min: 40 }) })), "ade");
  assert.equal(ids(filterRows(FEATURES, COLS, { pop: f({ min: 40, max: 100 }) })), "de");
  assert.equal(ids(filterRows(FEATURES, COLS, { pop: f({ na: "only" }) })), "c");
  assert.equal(ids(filterRows(FEATURES, COLS, { type: f({ na: "exclude" }) })), "abce");
  assert.equal(ids(filterRows(FEATURES, COLS, { type: f({ contains: "fi" }) })), "ac");
  // AND across columns; OR filters need one of them.
  assert.equal(ids(filterRows(FEATURES, COLS, { type: f({ contains: "fire" }), pop: f({ min: 100 }) })), "a");
  assert.equal(ids(filterRows(FEATURES, COLS, { type: f({ contains: "police", join: "or" }), pop: f({ max: 10, join: "or" }) })), "be");
  // A paused filter does nothing; filters on unknown columns are ignored.
  assert.equal(ids(filterRows(FEATURES, COLS, { pop: f({ min: 1000, paused: true }), gone: f({ contains: "x" }) })), "abcde");
  // Search looks in every column; ids keep only those features.
  assert.equal(ids(filterRows(FEATURES, COLS, {}, { search: "gamma" })), "cd");
  assert.equal(ids(filterRows(FEATURES, COLS, {}, { search: "45" })), "de");
  assert.equal(ids(filterRows(FEATURES, COLS, {}, { ids: new Set(["b", "e"]), idOf: (x) => x.properties.id })), "be");
});

test("sorting is natural, stable, missing values last", () => {
  const all = FEATURES.map((_, i) => i);
  const ids = (rows) => rows.map((i) => FEATURES[i].properties.id).join("");
  assert.equal(ids(sortRows(all, FEATURES, { field: "pop", dir: 1 })), "bdeac");
  assert.equal(ids(sortRows(all, FEATURES, { field: "pop", dir: -1 })), "adebc");
  // "Gamma 9" before "Gamma 10"; case does not matter.
  assert.equal(ids(sortRows(all, FEATURES, { field: "name", dir: 1 })), "abedc");
  assert.equal(sortRows(all, FEATURES, null), all);
});

test("field statistics, value counts and CSV", () => {
  const s = fieldStats(FEATURES, "pop");
  assert.deepEqual([s.count, s.nulls, s.min, s.max, s.median], [4, 1, 8, 120, 45]);
  assert.equal(s.mean, (120 + 8 + 45 + 45) / 4);
  assert.equal(s.bins.reduce((n, b) => n + b.n, 0), 4);
  assert.equal(s.bins.length, 12);
  assert.equal(fieldStats(FEATURES, "pop", [3, 4]).bins.length, 1);
  assert.deepEqual(fieldStats(FEATURES, "name").count, 0);
  const c = valueCounts(FEATURES, "type", null, 1);
  assert.deepEqual(c, { items: [{ value: "Fire", n: 2 }], other: 2, distinct: 3, nulls: 1 });
  assert.equal(
    toCSV(FEATURES, [4, 2], COLS.slice(1, 3), (x) => x.toUpperCase()),
    'NAME,POP\r\n"Delta, Inc",45\r\nGamma 10,\r\n',
  );
});

test("feature boxes", () => {
  const poly = { geometry: { type: "Polygon", coordinates: [[[0, 0], [2, 0], [2, 3], [0, 0]]] } };
  assert.deepEqual(bboxOf(poly), [0, 0, 2, 3]);
  assert.equal(bboxOf({ geometry: null }), null);
  assert.ok(overlaps([0, 0, 2, 3], [1, 1, 5, 5]));
  assert.ok(!overlaps([0, 0, 2, 3], [3, 1, 5, 5]));
});
