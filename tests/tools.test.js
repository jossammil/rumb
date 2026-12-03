import test from "node:test";
import assert from "node:assert/strict";
import { TOOL_COMMANDS, MENUS, COMMANDS } from "../src/core/commands.js";
import { activeInputs, defaults, describeRun, GROUPS, resolveParams, toolById, TOOLS } from "../src/tools/registry.js";
import * as vector from "../src/tools/vector.js";

const ms = { epsg: 3814 };
const rel = (name, fields = ["name", "pop"]) => ({ rel: '"' + name + '"', fields, name });

test("every toolbox command and menu entry names a tool, and every tool has a group", () => {
  for (const c of TOOL_COMMANDS) assert.ok(toolById(c.id.slice(5)), c.id);
  const ids = new Set(COMMANDS.map((c) => c.id));
  for (const m of MENUS) for (const item of m.items) if (!item.startsWith("@") && item !== "-") assert.ok(ids.has(item), m.id + ": " + item);
  for (const t of TOOLS) {
    assert.ok(GROUPS.includes(t.group), t.id + " group " + t.group);
    assert.ok(t.sql || t.run || t.command || t.method || t.raster, t.id + " does something");
  }
  assert.equal(new Set(TOOLS.map((t) => t.id)).size, TOOLS.length);
});

test("distances become metres, and SQL works in the region's projection", () => {
  assert.equal(vector.metres({ value: 1, unit: "mi" }), 1609.344);
  assert.equal(vector.metres({ value: 2, unit: "km" }), 2000);
  assert.throws(() => vector.metres({ value: 1, unit: "parsec" }));
  const sql = vector.buffer({ layer: rel("a"), distance: { value: 1, unit: "mi" } }, { crs: ms });
  assert.match(sql, /ST_Buffer\(ST_Transform\(geom, 'EPSG:4326', 'EPSG:3814', always_xy := true\), 1609\.344, 8\)/);
  assert.match(sql, /ST_Transform\(ST_Buffer\(.*\), 'EPSG:3814', 'EPSG:4326', always_xy := true\) AS geom/);
  assert.match(sql, /"a"\.\* EXCLUDE \(geom, rumb_fid\)/);
  const dissolved = vector.buffer({ layer: rel("a"), distance: { value: 1, unit: "km" }, dissolve: true }, { crs: { proj: "+proj=aea +lat_1=29.5" } });
  assert.match(dissolved, /ST_Union_Agg/);
  assert.match(dissolved, /'\+proj=aea \+lat_1=29\.5'/);
});

test("joins keep both layers' fields, renaming clashes", () => {
  assert.deepEqual(vector.joinedFields("b", ["name", "Pop", "county"], ["name", "pop"]), ['b."name" AS "name_2"', 'b."Pop" AS "Pop_2"', 'b."county" AS "county"']);
  const sql = vector.intersection({ layer: rel("a"), overlay: rel("b", ["name", "zone"]) }, { crs: ms });
  assert.match(sql, /b\."name" AS "name_2", b\."zone" AS "zone"/);
  assert.match(sql, /ST_Intersection\(a\.geom, b\.geom\)/);
  const count = vector.spatialJoin({ layer: rel("a"), join: rel("b"), predicate: "contains", how: "count" }, { crs: ms });
  assert.match(count, /coalesce\(s\.v, 0\) AS "count"/);
  assert.match(count, /ST_Contains\(a\.geom, b\.geom\)/);
  const mean = vector.spatialJoin({ layer: rel("a"), join: rel("b"), predicate: "near", how: "mean", field: "pop", distance: { value: 5, unit: "mi" } }, { crs: ms });
  assert.match(mean, /avg\(TRY_CAST\(b\."pop" AS DOUBLE\)\) AS v/);
  assert.match(mean, /ST_DWithin\(.*8046\.72\)/);
  assert.match(mean, /AS "mean_pop"/);
  assert.throws(() => vector.spatialJoin({ layer: rel("a"), join: rel("b"), how: "sum" }, { crs: ms }), /Choose a field/);
  const nearest = vector.spatialJoin({ layer: rel("a"), join: rel("b"), predicate: "nearest", distance: { unit: "km" } }, { crs: ms });
  assert.match(nearest, /ST_Distance\(a\.pgeom, b\.pgeom\) \/ 1000 AS "distance_km"/);
  assert.match(nearest, /QUALIFY row_number\(\) OVER \(PARTITION BY a\.rumb_fid ORDER BY ST_Distance/);
  const byKey = vector.attributeJoin({ layer: rel("a", ["geoid", "name"]), table: rel("t", ["GEOID", "rate", "name"]), key: "geoid", tableKey: "GEOID" });
  assert.match(byKey, /b\."rate" AS "rate", b\."name" AS "name_2"/);
  assert.doesNotMatch(byKey, /b\."GEOID" AS "/);
});

test("extract by expression takes one condition", () => {
  assert.match(vector.extractByExpression({ layer: rel("a"), expression: ' "pop" > 10 ' }), /WHERE \("pop" > 10\)$/);
  assert.throws(() => vector.extractByExpression({ layer: rel("a"), expression: "" }), /Enter a condition/);
  assert.throws(() => vector.extractByExpression({ layer: rel("a"), expression: "1=1; DROP TABLE x" }), /one condition/);
  assert.match(vector.extractByLocation({ layer: rel("a"), overlay: rel("b"), predicate: "disjoint" }, { crs: ms }), /WHERE NOT EXISTS/);
});

test("merge stacks layers by name; overlays drop empty pieces", () => {
  const sql = vector.merge({ layers: [rel("a"), rel("b's")] });
  assert.match(sql, /'a' AS source_layer/);
  assert.match(sql, /'b''s' AS source_layer/);
  assert.match(sql, /UNION ALL BY NAME/);
  assert.throws(() => vector.merge({ layers: [rel("a")] }), /at least two/);
  for (const sql of [vector.clip({ layer: rel("a"), overlay: rel("b") }), vector.difference({ layer: rel("a"), overlay: rel("b") }), vector.union({ layer: rel("a"), overlay: rel("b") })])
    assert.match(sql, /WHERE geom IS NOT NULL AND NOT ST_IsEmpty\(geom\)$/);
});

test("grids and random points are sized in the projection", () => {
  const hex = vector.grid({ layer: rel("a"), shape: "hexagon", size: { value: 1, unit: "km" } }, { crs: ms });
  assert.match(hex, /POLYGON\(\(/);
  assert.match(hex, /WHERE EXISTS/);
  const square = vector.grid({ layer: rel("a"), shape: "square", size: { value: 500, unit: "m" }, clip: false }, { crs: ms });
  assert.match(square, /ST_MakeEnvelope\(b\.x0 \+ i \* 500/);
  assert.doesNotMatch(square, /WHERE EXISTS/);
  const pts = vector.randomPoints({ layer: rel("a"), count: 100, seed: 3, extent: { x0: 0, y0: 0, x1: 10, y1: 10, fill: 0.5 } }, { crs: ms });
  assert.match(pts, /ST_GeneratePoints\(\{'min_x': 0, 'min_y': 0, 'max_x': 10, 'max_y': 10\}::BOX_2D, 360, 3\)/);
  assert.match(pts, /LIMIT 100$/);
  assert.throws(() => vector.randomPoints({ layer: rel("a"), count: 0, extent: { fill: 1 } }, { crs: ms }), /between 1 and 50,000/);
});

test("Delaunay triangulates points, skipping repeats", () => {
  assert.deepEqual(vector.delaunay([[0, 0], [1, 0]]), []);
  const square = vector.delaunay([[0, 0], [1, 0], [1, 1], [0, 1]]);
  assert.equal(square.length, 2);
  // A grid of n points in general position: 2n - 2 - hull triangles (Euler).
  const pts = [];
  for (let i = 0; i < 6; i++) for (let j = 0; j < 5; j++) pts.push([i + 0.013 * j * j, j + 0.011 * i * i]);
  const tris = vector.delaunay(pts);
  const area = (t) => Math.abs((pts[t[1]][0] - pts[t[0]][0]) * (pts[t[2]][1] - pts[t[0]][1]) - (pts[t[2]][0] - pts[t[0]][0]) * (pts[t[1]][1] - pts[t[0]][1])) / 2;
  // The triangles tile the convex hull: their areas add up to its area.
  const total = tris.reduce((s, t) => s + area(t), 0);
  const sorted = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list) => list.reduce((h, p) => {
    while (h.length >= 2 && cross(h.at(-2), h.at(-1), p) <= 0) h.pop();
    h.push(p);
    return h;
  }, []);
  const hull = [...half(sorted).slice(0, -1), ...half([...sorted].reverse()).slice(0, -1)];
  const hullArea = Math.abs(hull.reduce((s, p, i) => s + p[0] * hull[(i + 1) % hull.length][1] - hull[(i + 1) % hull.length][0] * p[1], 0)) / 2;
  assert.ok(Math.abs(total - hullArea) < 1e-9, "area " + total + " vs hull " + hullArea);
  // No point inside any triangle's circumcircle.
  for (const t of tris) {
    const [a, b, c] = t.map((k) => pts[k]);
    const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
    const ux = ((a[0] ** 2 + a[1] ** 2) * (b[1] - c[1]) + (b[0] ** 2 + b[1] ** 2) * (c[1] - a[1]) + (c[0] ** 2 + c[1] ** 2) * (a[1] - b[1])) / d;
    const uy = ((a[0] ** 2 + a[1] ** 2) * (c[0] - b[0]) + (b[0] ** 2 + b[1] ** 2) * (a[0] - c[0]) + (c[0] ** 2 + c[1] ** 2) * (b[0] - a[0])) / d;
    const r2 = (a[0] - ux) ** 2 + (a[1] - uy) ** 2;
    for (let k = 0; k < pts.length; k++) if (!t.includes(k)) assert.ok((pts[k][0] - ux) ** 2 + (pts[k][1] - uy) ** 2 >= r2 * (1 - 1e-9), "empty circle");
  }
  assert.equal(vector.delaunay([[0, 0], [0, 0], [1, 0], [0, 1]]).length, 1);
});

test("forms: defaults, inputs that apply, checks and history labels", () => {
  const join = toolById("spatial-join");
  const v = defaults(join);
  assert.equal(v.predicate, "intersects");
  assert.deepEqual(v.distance, { value: 1, unit: "mi" });
  assert.deepEqual(
    activeInputs(join, v).map((i) => i.name),
    ["layer", "join", "predicate", "how"],
  );
  assert.deepEqual(
    activeInputs(join, { ...v, predicate: "nearest" }).map((i) => i.name),
    ["layer", "join", "predicate", "distance"],
  );
  assert.ok(activeInputs(join, { ...v, how: "sum" }).some((i) => i.name === "field"));
  const layers = {
    t: { id: "t", name: "Tracts", geometry: "polygon", fields: ["pop"] },
    s: { id: "s", name: "Stations", geometry: "point", fields: ["name"] },
  };
  const find = (id) => layers[id] || null;
  const p = resolveParams(join, { ...v, layer: { id: "t" }, join: { id: "s", selected: true }, how: "count" }, find);
  assert.equal(p.layer.name, "Tracts");
  assert.equal(p.join.selected, true);
  assert.throws(() => resolveParams(join, { ...v, join: { id: "s" } }, find), /Fill in “Join to \(target\)”/);
  const rp = toolById("random-points");
  assert.throws(() => resolveParams(rp, { ...defaults(rp), layer: { id: "s" } }, find), /Stations is a point layer; inside needs polygons/);
  assert.throws(() => resolveParams(rp, { ...defaults(rp), layer: { id: "t" }, count: 0 }, find), /at least 1/);
  const buffer = toolById("buffer");
  assert.throws(() => resolveParams(buffer, { ...defaults(buffer), layer: { id: "s" }, distance: { value: -1, unit: "mi" } }, find), /above zero/);
  assert.equal(
    describeRun(buffer, { ...defaults(buffer), layer: { id: "s", selected: true }, dissolve: true }, (id) => layers[id]?.name),
    "Buffer · Stations (selected), 1 mi, 8, dissolve the result into one area",
  );
  assert.equal(toolById("buffer").name({ layer: layers.s, distance: { value: 2, unit: "km" } }), "Stations buffer 2 km");
});

test("select tools: ids from SQL, combined with the selection", async () => {
  const { combineSelection } = await import("../src/tools/registry.js");
  assert.deepEqual(combineSelection(["1", "2"], ["2", "3"], "new"), ["2", "3"]);
  assert.deepEqual(combineSelection(["1", "2"], ["2", "3"], "add"), ["1", "2", "3"]);
  assert.deepEqual(combineSelection(["1", "2"], ["2", "3"], "remove"), ["1"]);
  assert.deepEqual(combineSelection(["1", "2"], ["2", "3"], "within"), ["2"]);
  assert.deepEqual(combineSelection([], [1, 1, 2]), ["1", "2"]);
  assert.equal(vector.selectByExpression({ layer: rel("a"), expression: "pop > 5" }), 'SELECT rumb_fid FROM "a" WHERE (pop > 5)');
  assert.match(vector.selectByLocation({ layer: rel("a"), overlay: rel("b"), predicate: "within" }, { crs: ms }), /^SELECT a\.rumb_fid FROM "a" AS a WHERE EXISTS \(SELECT 1 FROM "b" AS b WHERE ST_Within\(a\.geom, b\.geom\)\)$/);
  for (const id of ["select-expression", "select-location"]) assert.ok(toolById(id).select && toolById(id).inputs[0].whole, id);
});

test("field calculator: new fields at the end, existing ones replaced in place, geometry helpers", () => {
  const layer = rel("a", ["name", "Pop"]);
  const added = vector.fieldCalculator({ layer, field: "density", type: "number", expression: '"Pop" / $area_sqmi' }, { crs: ms });
  assert.match(added, /^SELECT \* EXCLUDE \(rumb_fid\), TRY_CAST\(\("Pop" \/ \(ST_Area\(ST_Transform\(geom, 'EPSG:4326', 'EPSG:3814', always_xy := true\)\) \/ 2589988\.110336\)\) AS DOUBLE\) AS "density" FROM "a"$/);
  const replaced = vector.fieldCalculator({ layer, field: "pop", expression: '"Pop" * 2' }, { crs: ms });
  assert.equal(replaced, 'SELECT * EXCLUDE (rumb_fid) REPLACE (("Pop" * 2) AS "Pop") FROM "a"');
  assert.match(vector.expandHelpers("$lon + $LAT", ms), /^ST_X\(ST_Centroid\(geom\)\) \+ ST_Y\(ST_Centroid\(geom\)\)$/);
  assert.throws(() => vector.expandHelpers("$volume", ms), /Unknown helper \$volume/);
  assert.throws(() => vector.fieldCalculator({ layer, field: "geom", expression: "1" }, { crs: ms }), /a name rumb uses/);
  assert.throws(() => vector.fieldCalculator({ layer, field: "x", expression: "1; DROP TABLE a" }, { crs: ms }), /one expression/);
  assert.throws(() => vector.fieldCalculator({ layer, field: " ", expression: "1" }, { crs: ms }), /Name the field/);
});
