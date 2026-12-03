import test from "node:test";
import assert from "node:assert/strict";
import {
  assemble,
  createTableSQL,
  coerce,
  createBuffer,
  describeChanges,
  explode,
  fieldNameProblem,
  fitsKind,
  fromCollection,
  inferFields,
  invalidSQL,
  mercator,
  pathsOf,
  rounded,
  sameShape,
  shift,
  snapPoint,
  tableNameFor,
  tableRows,
  toCollection,
  translation,
  typedProperties,
  unmercator,
} from "../src/edit/model.js";

const square = (x, y, d) => [[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]];

test("field names: letters, digits and underscores, not rumb's own, not taken", () => {
  assert.equal(fieldNameProblem("name"), null);
  assert.match(fieldNameProblem(""), /name/);
  assert.match(fieldNameProblem("2nd"), /letters/);
  assert.match(fieldNameProblem("a b"), /letters/);
  assert.match(fieldNameProblem("FID"), /kept by rumb/);
  assert.match(fieldNameProblem("Geometry"), /kept by rumb/);
  assert.match(fieldNameProblem("Pop", ["pop"]), /already/);
});

test("inferFields types copies from their values and renames rumb's names", () => {
  const fields = inferFields([
    { properties: { name: "A", pop: 3, rate: 1.5, ok: true, fid: 9, "two words": "x", __rumb_id: "1", empty: null } },
    { properties: { name: null, pop: 4, rate: 2, ok: false, fid: 10 } },
  ]);
  assert.deepEqual(fields, [
    { name: "name", type: "text", from: "name" },
    { name: "pop", type: "integer", from: "pop" },
    { name: "rate", type: "decimal", from: "rate" },
    { name: "ok", type: "boolean", from: "ok" },
    { name: "fid_source", type: "integer", from: "fid" },
    { name: "two_words", type: "text", from: "two words" },
    { name: "empty", type: "text", from: "empty" },
  ]);
  // A mix of numbers and text is text.
  assert.equal(inferFields([{ properties: { a: 1 } }, { properties: { a: "x" } }])[0].type, "text");
});

test("coerce turns typed-in values into each field type", () => {
  assert.equal(coerce("1,204", "integer"), 1204);
  assert.equal(coerce(2.6, "integer"), 3);
  assert.throws(() => coerce("2.5", "integer", true), /whole number/);
  assert.throws(() => coerce("abc", "decimal", true), /not a number/);
  assert.equal(coerce("abc", "decimal"), null);
  assert.equal(coerce(" 3.25 ", "decimal"), 3.25);
  assert.equal(coerce("Yes", "boolean"), true);
  assert.equal(coerce("0", "boolean"), false);
  assert.equal(coerce("2026-02-28", "date"), "2026-02-28");
  assert.throws(() => coerce("2026-02-30", "date", true), /YYYY-MM-DD/);
  assert.equal(coerce(12, "text"), "12");
  assert.equal(coerce("", "integer"), null);
  assert.deepEqual(typedProperties({ pop: "7", extra: 1 }, [{ name: "pop", type: "integer" }, { name: "note", type: "text" }]), { pop: 7, note: null });
  // A copied field reads its source property.
  assert.deepEqual(typedProperties({ fid: 4 }, [{ name: "fid_source", type: "integer", from: "fid" }]), { fid_source: 4 });
});

test("the edit buffer adds, changes and deletes features, with undo and redo", () => {
  const b = createBuffer([
    { fid: 1, properties: { name: "A" }, geometry: { type: "Point", coordinates: [0, 0] } },
    { fid: 4, properties: { name: "B" }, geometry: { type: "Point", coordinates: [1, 1] } },
  ]);
  assert.equal(b.dirty, false);
  const [fid] = b.add([{ geometry: { type: "Point", coordinates: [2, 2] }, properties: { name: "C" } }]);
  assert.equal(fid, 5, "new fids follow the largest");
  b.update(1, { properties: { name: "A2" } });
  b.update(4, { geometry: { type: "Point", coordinates: [1, 2] } });
  b.remove([4]);
  assert.deepEqual(b.changes(), { added: 1, changed: 1, removed: 1 });
  assert.equal(describeChanges(b.changes()), "1 feature added, 1 feature changed, 1 feature deleted");
  assert.equal(b.undoLabel, "delete feature");
  assert.deepEqual(b.undo(), { label: "delete feature", fids: [4] });
  assert.deepEqual(b.get(4).geometry.coordinates, [1, 2]);
  b.undo();
  assert.deepEqual(b.get(4).geometry.coordinates, [1, 1]);
  assert.equal(b.redoLabel, "edit shape");
  b.redo();
  assert.deepEqual(b.get(4).geometry.coordinates, [1, 2]);
  // A new step clears what could be redone.
  b.update(5, { properties: { name: "C2" } });
  assert.equal(b.redoLabel, null);
  // A step that changes nothing is not a step.
  assert.deepEqual(b.update(5, { properties: { name: "C2" } }), []);
  assert.equal(b.undoLabel, "edit attributes");
  // The buffer hands out copies.
  b.get(1).properties.name = "changed outside";
  assert.equal(b.get(1).properties.name, "A2");
  assert.deepEqual(b.all().map((f) => f.fid), [1, 4, 5]);
  const touched = b.discard();
  assert.deepEqual(touched.sort(), [1, 4, 5]);
  assert.equal(b.dirty, false);
  assert.equal(b.size, 2);
  assert.equal(b.undo(), null);
  b.add([{ geometry: null, properties: {} }]);
  b.commit();
  assert.equal(b.dirty, false);
  assert.equal(b.size, 3);
});

test("reshape changes several shapes in one step", () => {
  const b = createBuffer([
    { fid: 1, properties: {}, geometry: { type: "Point", coordinates: [0, 0] } },
    { fid: 2, properties: {}, geometry: { type: "Point", coordinates: [1, 1] } },
  ]);
  b.reshape(new Map([[1, { type: "Point", coordinates: [5, 5] }], [2, { type: "Point", coordinates: [6, 6] }], [9, null]]));
  assert.deepEqual(b.changes(), { added: 0, changed: 2, removed: 0 });
  b.undo();
  assert.equal(b.dirty, false);
});

test("explode and assemble round-trip polygons with holes, multipart lines and points", () => {
  const poly = { type: "Polygon", coordinates: [square(0, 0, 10), square(2, 2, 1)] };
  const shapes = explode(poly);
  assert.equal(shapes.length, 2);
  assert.deepEqual(shapes.map((s) => [s.part, s.ring, s.geometry.type]), [[0, 0, "Polygon"], [0, 1, "Polygon"]]);
  assert.deepEqual(assemble("polygon", shapes), poly);
  const multi = { type: "MultiPolygon", coordinates: [[square(0, 0, 1)], [square(5, 5, 1), square(5.2, 5.2, 0.1)]] };
  assert.deepEqual(assemble("polygon", explode(multi).reverse()), multi);
  // Without its outside ring, a part's holes go too.
  assert.deepEqual(assemble("polygon", explode(multi).filter((s) => !(s.part === 1 && s.ring === 0))), { type: "Polygon", coordinates: [square(0, 0, 1)] });
  assert.equal(assemble("polygon", []), null);
  const lines = { type: "MultiLineString", coordinates: [[[0, 0], [1, 1]], [[2, 2], [3, 3]]] };
  assert.deepEqual(assemble("line", explode(lines)), lines);
  assert.deepEqual(assemble("line", explode(lines).slice(1)), { type: "LineString", coordinates: [[2, 2], [3, 3]] });
  const points = { type: "MultiPoint", coordinates: [[0, 0], [1, 1]] };
  assert.deepEqual(assemble("point", explode(points)), points);
  assert.deepEqual(assemble("point", explode({ type: "Point", coordinates: [3, 4] })), { type: "Point", coordinates: [3, 4] });
  assert.equal(fitsKind(multi, "polygon"), true);
  assert.equal(fitsKind(lines, "polygon"), false);
  assert.equal(fitsKind(points, "point"), true);
});

test("translation tells a whole-shape drag from a vertex edit", () => {
  const a = { type: "Polygon", coordinates: [square(-90, 32, 0.1)] };
  // terra-draw drags on the screen: the same metres in Mercator, not the same degrees.
  const moved = shift(a, [500, -250]);
  assert.deepEqual(translation(a, moved).map((v) => +v.toFixed(6)), [500, -250]);
  const dLat = moved.coordinates[0].map((q, i) => q[1] - a.coordinates[0][i][1]);
  assert.ok(Math.abs(dLat[0] - dLat[2]) > 1e-6, "Mercator moves are not even in latitude");
  // Rounded to terra-draw's nine decimals, still a move.
  assert.ok(translation(a, rounded(moved)));
  assert.deepEqual(mercator(unmercator([1234.5, -6789.25])).map((v) => +v.toFixed(6)), [1234.5, -6789.25]);
  const edited = structuredClone(a);
  edited.coordinates[0][1] = [-89.88, 32];
  assert.equal(translation(a, edited), null);
  assert.equal(translation(a, a), null);
  assert.equal(translation(a, { type: "Polygon", coordinates: [square(-90, 32, 0.1).slice(1)] }), null);
});

test("snapPoint prefers a vertex, then the nearest point on a segment, within the tolerance", () => {
  // Screen = 100 px per degree, y down.
  const project = ([lon, lat]) => [lon * 100, -lat * 100];
  const unproject = ([x, y]) => [x / 100, -y / 100];
  const paths = pathsOf({ type: "Polygon", coordinates: [square(0, 0, 1)] });
  assert.deepEqual(snapPoint([104, -3], paths, project, unproject, 10), { at: [1, 0], vertex: true });
  const edge = snapPoint([50, -4], paths, project, unproject, 10);
  assert.equal(edge.vertex, false);
  assert.deepEqual(edge.at.map((v) => +v.toFixed(6)), [0.5, 0]);
  assert.equal(snapPoint([50, -50], paths, project, unproject, 10), null);
  assert.deepEqual(pathsOf({ type: "MultiPoint", coordinates: [[0, 0], [1, 1]] }), [[[0, 0]], [[1, 1]]]);
  assert.deepEqual(pathsOf({ type: "Point", coordinates: [0, 0] }), [[[0, 0]]]);
});

test("the table SQL states each column's type and reads geometry from GeoJSON", () => {
  const fields = [
    { name: "name", type: "text" },
    { name: "it's", type: "integer" },
  ];
  const sql = createTableSQL("my layer", fields, "edit_1.json");
  assert.equal(
    sql,
    `CREATE OR REPLACE TEMP TABLE "my layer" AS SELECT "fid", "name", "it's", ST_GeomFromGeoJSON(geometry) AS geometry FROM read_json('edit_1.json', format = 'array', columns = {'fid': 'BIGINT', 'name': 'VARCHAR', 'it''s': 'BIGINT', 'geometry': 'VARCHAR'}) ORDER BY "fid"`,
  );
  assert.match(invalidSQL(fields, "x.json"), /NOT ST_IsValid\(ST_GeomFromGeoJSON\(geometry\)\)/);
  assert.deepEqual(tableRows([{ fid: 3, properties: { name: 5, "it's": "7" }, geometry: { type: "Point", coordinates: [1, 2] } }], fields), [
    { fid: 3, name: "5", "it's": 7, geometry: '{"type":"Point","coordinates":[1,2]}' },
  ]);
});

test("table names and collections of editable layers", () => {
  assert.equal(tableNameFor("Fire stations (editable)"), "fire_stations_editable");
  assert.equal(tableNameFor("Fire stations", ["fire_stations", "Fire_Stations_2"]), "fire_stations_3");
  assert.equal(tableNameFor("2020 roads"), "t_2020_roads");
  assert.equal(tableNameFor("—"), "layer");
  const features = [{ fid: 3, properties: { name: "A" }, geometry: { type: "Point", coordinates: [1, 2] } }];
  const c = toCollection(features);
  assert.deepEqual(c.features[0], { type: "Feature", id: "3", properties: { fid: 3, name: "A" }, geometry: { type: "Point", coordinates: [1, 2] } });
  assert.deepEqual(fromCollection(c), features);
});

test("sameShape ignores rounding but not moves or new vertices", () => {
  const a = { type: "Polygon", coordinates: [square(0, 0, 1)] };
  const rounded = { type: "Polygon", coordinates: [square(0, 0, 1).map(([x, y]) => [x + 1e-10, y])] };
  assert.equal(sameShape(a, rounded), true);
  assert.equal(sameShape(a, shift(a, [1, 0])), false);
  assert.equal(sameShape(a, { type: "Polygon", coordinates: [[...square(0, 0, 1).slice(0, 4), [0, 0.5], [0, 0]]] }), false);
  assert.equal(sameShape(a, { type: "MultiPolygon", coordinates: [[square(0, 0, 1)]] }), false);
  assert.equal(sameShape(null, null), true);
});

test("rounded keeps nine decimals for terra-draw", () => {
  assert.deepEqual(rounded({ type: "LineString", coordinates: [[-90.18887241654573, 32.30894425235073, 7], [1, 2]] }), {
    type: "LineString",
    coordinates: [[-90.188872417, 32.308944252], [1, 2]],
  });
});
