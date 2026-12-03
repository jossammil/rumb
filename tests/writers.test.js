// Vector writers: Shapefile, KML, FlatGeobuf, WKB and GeoPackage, read back.
import test from "node:test";
import assert from "node:assert/strict";
import initSqlJs from "sql.js";
import { deserialize } from "flatgeobuf/lib/mjs/geojson.js";
import { writeGeoPackage } from "../src/data/geopackage.js";
import { dbfNames, fieldTypes, gpkgGeometry, kmlColor, toWKB, writeFlatGeobuf, writeKML, writeShapefile } from "../src/data/writers.js";

const square = [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]]; // counter-clockwise, as GeoJSON has it
const hole = [[2, 2], [2, 4], [4, 4], [4, 2], [2, 2]]; // clockwise
const FEATURES = [
  { type: "Feature", properties: { name: "Café <A>", pop: 12, rate: 0.5, open: true }, geometry: { type: "Point", coordinates: [-90.1, 32.3] } },
  { type: "Feature", properties: { name: "B", pop: 7, rate: 2, open: false, note: "x" }, geometry: { type: "Point", coordinates: [-89.5, 31.9] } },
  { type: "Feature", properties: { name: "Park", pop: null, rate: 1.25 }, geometry: { type: "Polygon", coordinates: [square[0], hole] } },
];

test("field types", () => {
  assert.deepEqual(fieldTypes(FEATURES), [
    { name: "name", type: "text" },
    { name: "pop", type: "integer" },
    { name: "rate", type: "real" },
    { name: "open", type: "boolean" },
    { name: "note", type: "text" },
  ]);
  assert.equal(fieldTypes([{ properties: { a: 1 } }, { properties: { a: "x" } }])[0].type, "text");
});

test("DBF field names: ASCII, ten characters, unique", () => {
  assert.deepEqual(dbfNames(["population_2020", "population_2021", "Ñame", "2020", "a b", ""]), ["population", "populati_1", "Name", "f2020", "a_b", "field"]);
});

test("Shapefile: one set per kind of shape, with headers, index, rings and fields", () => {
  const sets = writeShapefile(FEATURES, { name: "sites", prj: "GEOGCS[]" });
  assert.deepEqual(sets.map((s) => [s.name, s.kind, s.count]), [["sites_points", "point", 2], ["sites_polygons", "polygon", 1]]);
  const { files } = sets[1];
  assert.deepEqual(Object.keys(files).sort(), ["sites_polygons.cpg", "sites_polygons.dbf", "sites_polygons.prj", "sites_polygons.shp", "sites_polygons.shx"]);
  const shp = new DataView(files["sites_polygons.shp"].buffer);
  assert.equal(shp.getInt32(0, false), 9994);
  assert.equal(shp.getInt32(24, false) * 2, files["sites_polygons.shp"].length);
  assert.equal(shp.getInt32(32, true), 5);
  // The record: 2 parts, 10 points; the outer ring now runs clockwise, the hole counter-clockwise.
  assert.equal(shp.getInt32(100 + 8 + 36, true), 2);
  assert.equal(shp.getInt32(100 + 8 + 40, true), 10);
  const pt = (k) => {
    const at = 100 + 8 + 44 + 8 + 16 * k;
    return [shp.getFloat64(at, true), shp.getFloat64(at + 8, true)];
  };
  const area = (ring) => ring.reduce((s, p, i) => s + (ring[(i + 1) % ring.length][0] - p[0]) * (ring[(i + 1) % ring.length][1] + p[1]), 0);
  assert.ok(area([0, 1, 2, 3, 4].map(pt)) > 0, "outer ring clockwise");
  assert.ok(area([5, 6, 7, 8, 9].map(pt)) < 0, "hole counter-clockwise");
  const shx = new DataView(files["sites_polygons.shx"].buffer);
  assert.equal(shx.getInt32(24, false) * 2, 108);
  assert.equal(shx.getInt32(100, false), 50);
  // DBF: 2 records of the point set, fields typed, text padded, booleans T/F.
  const dbf = sets[0].files["sites_points.dbf"];
  const dv = new DataView(dbf.buffer);
  assert.equal(dv.getUint32(4, true), 2);
  const nFields = (dv.getUint16(8, true) - 33) / 32;
  const fields = Array.from({ length: nFields }, (_, i) => {
    const at = 32 + 32 * i;
    return new TextDecoder().decode(dbf.slice(at, at + 11)).replace(/\0+$/, "") + ":" + String.fromCharCode(dbf[at + 11]) + dbf[at + 16];
  });
  assert.deepEqual(fields, ["name:C9", "pop:N18", "rate:N24", "open:L1", "note:C1"]);
  const record = new TextDecoder().decode(dbf.slice(dv.getUint16(8, true), dv.getUint16(8, true) + dv.getUint16(10, true)));
  assert.match(record, /^ Café <A>\s+12\s+0\.500000000000000T $/);
  assert.equal(new TextDecoder().decode(sets[0].files["sites_points.cpg"]), "UTF-8");
});

test("KML: placemarks named, escaped, colored", () => {
  const kml = writeKML([{ ...FEATURES[0], properties: { ...FEATURES[0].properties, style_color: "#ff8000" } }, FEATURES[2]], { name: "Sites" });
  assert.equal((kml.match(/<Placemark>/g) || []).length, 2);
  assert.match(kml, /<name>Café &lt;A&gt;<\/name>/);
  assert.match(kml, /<color>ff0080ff<\/color>/);
  assert.match(kml, /<innerBoundaryIs><LinearRing><coordinates>2,2 2,4/);
  assert.equal(kmlColor("#123456", "99"), "99563412");
});

test("FlatGeobuf reads back with every field", async () => {
  const bytes = writeFlatGeobuf(FEATURES, { epsg: 4326 });
  const back = [];
  for await (const f of deserialize(bytes)) back.push(f);
  assert.equal(back.length, 3);
  assert.equal(back[0].properties.name, "Café <A>");
  assert.equal(back[1].properties.note, "x");
  assert.equal(back[2].geometry.type, "Polygon");
  assert.equal(back[2].geometry.coordinates[1].length, 5);
});

test("WKB and the GeoPackage geometry blob", () => {
  const wkb = toWKB({ type: "Point", coordinates: [1, 2] });
  assert.deepEqual([...wkb.slice(0, 5)], [1, 1, 0, 0, 0]);
  assert.equal(new DataView(wkb.buffer).getFloat64(13, true), 2);
  assert.equal(toWKB({ type: "MultiPolygon", coordinates: [square, square] }).length, 9 + 2 * (9 + 4 + 16 * 5));
  const blob = gpkgGeometry(FEATURES[2].geometry, 2254);
  const v = new DataView(blob.buffer);
  assert.equal(String.fromCharCode(blob[0], blob[1]), "GP");
  assert.equal(v.getInt32(4, true), 2254);
  assert.deepEqual([8, 16, 24, 32].map((at) => v.getFloat64(at, true)), [0, 10, 0, 10]);
});

test("GeoPackage: required tables, the layer, its SRS and extent", async () => {
  const SQL = await initSqlJs();
  const bytes = writeGeoPackage(SQL, FEATURES, {
    name: "sites",
    srs: { id: 2254, name: "NAD83 / Mississippi East (ftUS)", wkt: 'PROJCS["NAD83 / Mississippi East (ftUS)"]' },
    wgs84: 'GEOGCS["WGS 84"]',
  });
  const db = new SQL.Database(bytes);
  const one = (sql) => db.exec(sql)[0].values;
  assert.deepEqual(one("PRAGMA application_id"), [[1196444487]]);
  assert.deepEqual(one("SELECT srs_id FROM gpkg_spatial_ref_sys ORDER BY srs_id").flat(), [-1, 0, 2254, 4326]);
  assert.deepEqual(one("SELECT table_name, data_type, min_x, max_y, srs_id FROM gpkg_contents"), [["sites", "features", -90.1, 32.3, 2254]]);
  assert.deepEqual(one("SELECT geometry_type_name FROM gpkg_geometry_columns"), [["GEOMETRY"]]);
  assert.deepEqual(one('SELECT name, pop, rate, open, note FROM "sites" ORDER BY fid'), [
    ["Café <A>", 12, 0.5, 1, null],
    ["B", 7, 2, 0, "x"],
    ["Park", null, 1.25, null, null],
  ]);
  const geom = one('SELECT geom FROM "sites" WHERE fid = 3')[0][0];
  assert.equal(String.fromCharCode(geom[0], geom[1]), "GP");
  db.close();
});
