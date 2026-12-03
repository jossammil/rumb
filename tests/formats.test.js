// Import formats: grouping dropped files into datasets, sidecars, archives,
// coordinate columns and CRS search.
import test from "node:test";
import assert from "node:assert/strict";
import {
  detectXY,
  extensionOf,
  fitsLonLat,
  groupFiles,
  keepEntry,
  kmzMain,
  layerTableName,
  looksLikeWKT,
  missingMessage,
  parseCRS,
  searchCRS,
  stemOf,
} from "../src/data/formats.js";

test("extensions and stems", () => {
  assert.equal(extensionOf("Roads.SHP"), "shp");
  assert.equal(extensionOf("roads.shp.xml"), "shp.xml");
  assert.equal(extensionOf("data/roads.dbf"), "dbf");
  assert.equal(extensionOf("README"), "");
  assert.equal(stemOf("data/Roads.shp.xml"), "Roads");
  assert.equal(stemOf("a.b.geojson"), "a.b");
});

test("a Shapefile's files travel together, in any case", () => {
  const { datasets, skipped, archives } = groupFiles(["Roads.SHP", "roads.shx", "Roads.dbf", "roads.prj", "roads.shp.xml", "notes.txt.bak"]);
  assert.equal(datasets.length, 1);
  const [d] = datasets;
  assert.equal(d.kind, "shp");
  assert.equal(d.main, "Roads.SHP");
  assert.deepEqual(d.files, ["Roads.SHP", "roads.shx", "Roads.dbf", "roads.prj", "roads.shp.xml"]);
  assert.deepEqual(d.missing, []);
  assert.deepEqual(archives, []);
  assert.deepEqual(skipped.map((s) => s.name), ["notes.txt.bak"]);
});

test("missing sidecars are named", () => {
  const { datasets } = groupFiles(["parcels.shp", "parcels.prj"]);
  assert.deepEqual(datasets[0].missing, ["shx", "dbf"]);
  assert.match(missingMessage(datasets[0]), /parcels\.shp needs parcels\.shx and parcels\.dbf/);
  assert.equal(missingMessage(groupFiles(["a.gpkg"]).datasets[0]), null);
});

test("folders keep same-named files apart; sidecars alone are skipped", () => {
  const { datasets, skipped } = groupFiles(["a/x.shp", "a/x.shx", "a/x.dbf", "b/x.shp", "b/x.shx", "b/x.dbf", "c/y.dbf"]);
  assert.deepEqual(datasets.map((d) => d.files.length), [3, 3]);
  assert.equal(skipped.length, 1);
  assert.match(skipped[0].reason, /main file \(\.shp\)/);
});

test("several formats at once, archives, and formats the browser cannot read", () => {
  const { datasets, archives, skipped } = groupFiles(["trails.gpx", "parks.gpkg", "sites.kml", "pts.csv", "data.zip", "places.kmz", "old.tab", "f.gdb/a00000001.gdbtable", "f.gdb/gdb"]);
  assert.deepEqual(datasets.map((d) => d.kind), ["gpx", "gpkg", "kml", "csv"]);
  assert.deepEqual(datasets.map((d) => d.reader), ["gdal", "gdal", "gdal", "csv"]);
  assert.deepEqual(archives, ["data.zip", "places.kmz"]);
  assert.deepEqual(skipped.map((s) => s.name), ["old.tab", "f.gdb"]);
  assert.match(skipped[1].reason, /geodatabase/);
});

test("zip entries and KMZ contents", () => {
  assert.ok(keepEntry("data/roads.shp"));
  assert.ok(!keepEntry("__MACOSX/data/._roads.shp"));
  assert.ok(!keepEntry("data/"));
  assert.ok(!keepEntry(".DS_Store"));
  assert.equal(kmzMain(["files/icon.png", "doc.kml"]), "doc.kml");
  assert.equal(kmzMain(["sub/b.kml", "a.kml"]), "a.kml");
  assert.equal(kmzMain(["icon.png"]), null);
});

test("coordinate columns: longitude and latitude, x and y, or WKT", () => {
  const cols = (...pairs) => pairs.map(([name, type]) => ({ name, type }));
  assert.deepEqual(detectXY(cols(["name", "VARCHAR"], ["Latitude", "DOUBLE"], ["Longitude", "DOUBLE"])), { x: "Longitude", y: "Latitude" });
  assert.deepEqual(detectXY(cols(["X", "DOUBLE"], ["Y", "BIGINT"])), { x: "X", y: "Y" });
  // Text coordinates are not numbers; a WKT column is used instead.
  assert.deepEqual(detectXY(cols(["lat", "VARCHAR"], ["lon", "VARCHAR"], ["WKT", "VARCHAR"])), { wkt: "WKT" });
  assert.equal(detectXY(cols(["name", "VARCHAR"], ["pop", "BIGINT"])), null);
  assert.ok(looksLikeWKT("POINT (1 2)"));
  assert.ok(looksLikeWKT("SRID=4326;MULTIPOLYGON Z (((0 0 0, 1 0 0, 1 1 0, 0 0 0)))"));
  assert.ok(!looksLikeWKT("Point of interest"));
  assert.ok(fitsLonLat({ minX: -91, minY: 30, maxX: -88, maxY: 35 }));
  assert.ok(!fitsLonLat({ minX: 1800000, minY: 300000, maxX: 2100000, maxY: 1600000 }));
});

test("CRS codes typed and searched", () => {
  assert.equal(parseCRS("2254"), "EPSG:2254");
  assert.equal(parseCRS(" epsg: 26916 "), "EPSG:26916");
  assert.equal(parseCRS("ESRI:102003"), "ESRI:102003");
  assert.equal(parseCRS("mississippi"), null);
  assert.deepEqual(searchCRS("mississippi east").map((c) => c.code), ["EPSG:2254", "EPSG:3597"]);
  assert.equal(searchCRS("utm 16n")[0].code, "EPSG:26916");
  assert.deepEqual(searchCRS("3814").map((c) => c.code), ["EPSG:3814"]);
  // A code not in the list is offered as typed.
  assert.deepEqual(searchCRS("EPSG:6588")[0], { code: "EPSG:6588", name: "Typed code" });
  assert.ok(searchCRS("").length > 20);
});

test("table names for datasets and their layers", () => {
  assert.equal(layerTableName("Road Centerlines.shp"), "road_centerlines");
  assert.equal(layerTableName("parks.gpkg", "Parks & Trails", true), "parks_parks_trails");
  assert.equal(layerTableName("parks.gpkg", "parks", false), "parks");
  assert.equal(layerTableName("2024 sites.csv"), "layer_2024_sites");
  assert.equal(layerTableName("Café.kml"), "cafe");
});
