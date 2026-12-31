import assert from "node:assert/strict";
import test from "node:test";
import { fileName, packageBytes, packageMap, packageReadme, PACKAGE_FORMAT, PICTURE_MAX, pictureGrid } from "../src/publish/package.js";

const fc = (n) => ({ type: "FeatureCollection", features: Array.from({ length: n }, (_, i) => ({ type: "Feature", properties: { name: "f" + i, note: "x".repeat(40) }, geometry: { type: "Point", coordinates: [i, i] } })) });

const style = {
  version: 8,
  terrain: { source: "lyr-dem-terrain" },
  sources: {
    context: { type: "geojson", data: fc(200) },
    regionNames: { type: "geojson", data: fc(1) },
    graticule: { type: "geojson", data: fc(0) },
    cmp: { type: "geojson", data: fc(0) },
    selection: { type: "geojson", data: fc(0) },
    "lyr-tracts": { type: "geojson", data: fc(300) },
    "lyr-us": { type: "vector", url: "pmtiles://data/us/tracts.pmtiles", promoteId: "GEOID" },
    "lyr-dem": { type: "raster", tiles: ["cog://dem/{z}/{x}/{y}"], tileSize: 256 },
    "lyr-dem-terrain": { type: "raster-dem", tiles: ["cog://dem-terrain/{z}/{x}/{y}"] },
    "lyr-tif": { type: "raster", tiles: ["cog://tif/{z}/{x}/{y}"] },
    "lyr-wms": { type: "raster", tiles: ["https://example.org/wms?bbox={bbox-epsg-3857}"] },
  },
  layers: [
    { id: "ocean", type: "background" },
    { id: "land", type: "fill", source: "context" },
    { id: "graticule", type: "line", source: "graticule", layout: { visibility: "none" } },
    { id: "cmp-fill", type: "fill", source: "cmp", layout: { visibility: "none" } },
    { id: "lyr-tracts-fill", type: "fill", source: "lyr-tracts" },
    { id: "lyr-tracts-outline", type: "line", source: "lyr-tracts" },
    { id: "lyr-us-fill", type: "fill", source: "lyr-us", "source-layer": "tracts" },
    { id: "lyr-dem-raster", type: "raster", source: "lyr-dem" },
    { id: "lyr-tif-raster", type: "raster", source: "lyr-tif" },
    { id: "lyr-wms-raster", type: "raster", source: "lyr-wms" },
    { id: "state-names", type: "symbol", source: "regionNames" },
  ],
};

test("a package holds the drawn map: data in files, working marks and the camera out", () => {
  const { map, files, left } = packageMap({
    style,
    base: "https://x.org/rumb/",
    view: { center: [-90, 33], zoom: 6 },
    title: "Tracts",
    layers: [
      { id: "tracts", name: "Tracts", popup: { labelField: "name" } },
      { id: "us", name: "US tracts", tiled: { sourceLayer: "tracts", states: { 1: { color: "#123456" } } } },
      { id: "dem", name: "Elevation", visible: false },
      { id: "tif", name: "Photo" },
      { id: "wms", name: "Imagery" },
    ],
    images: { dem: { path: "images/dem.png", coordinates: [[0, 1], [1, 1], [1, 0], [0, 0]] } },
    legend: [{ id: "tracts" }, { id: "tif" }],
  });
  assert.equal(map.format, PACKAGE_FORMAT);
  assert.deepEqual(files.map((f) => f.path).sort(), ["data/basemap-context.geojson", "data/layer-tracts.geojson"]);
  assert.equal(JSON.parse(files.find((f) => f.path.endsWith("tracts.geojson")).text).features.length, 300);
  const s = map.style;
  assert.equal(s.sources["lyr-tracts"].data, "data/layer-tracts.geojson");
  assert.equal(typeof s.sources.regionNames.data, "object", "small data stays inline");
  // Gone: working marks, a hidden graticule, terrain, and rasters with no picture.
  for (const id of ["cmp", "selection", "graticule", "lyr-tif", "lyr-dem-terrain"]) assert.ok(!s.sources[id], id);
  assert.equal(s.terrain, undefined);
  assert.ok(!s.layers.some((l) => ["cmp-fill", "graticule", "lyr-tif-raster"].includes(l.id)));
  // Rasters with a picture become image sources; tiles by address become absolute.
  assert.deepEqual(s.sources["lyr-dem"], { type: "image", url: "images/dem.png", coordinates: [[0, 1], [1, 1], [1, 0], [0, 0]] });
  assert.equal(s.sources["lyr-us"].url, "pmtiles://https://x.org/rumb/data/us/tracts.pmtiles");
  assert.equal(s.sources["lyr-wms"].tiles[0], "https://example.org/wms?bbox={bbox-epsg-3857}");
  // Layers keep their order, their MapLibre layers, popups and tile colours.
  assert.deepEqual(map.layers.map((l) => l.id), ["tracts", "us", "dem", "wms"]);
  assert.deepEqual(map.layers[0].mapLayers, ["lyr-tracts-fill", "lyr-tracts-outline"]);
  assert.equal(map.layers[1].tiled.source, "lyr-us");
  assert.equal(map.layers[2].visible, false);
  assert.equal(map.layers[2].picture, true);
  assert.deepEqual(left, ["Photo"]);
  assert.deepEqual(map.legend, [{ id: "tracts" }]);
});

test("file names are safe and unique", () => {
  assert.equal(fileName("../a b/c?"), "a-b-c");
  assert.equal(fileName(""), "layer");
  assert.equal(fileName("Río: north / south"), "Rio-north-south");
  assert.equal(fileName("???", "project"), "project");
  assert.equal(fileName(null, "project"), "project");
  assert.equal(fileName("x".repeat(59) + " end"), "x".repeat(59), "a cut name does not end in a dash");
  const { files } = packageMap({
    style: { version: 8, sources: { "lyr-a b": { type: "geojson", data: fc(100) }, "lyr-a-b": { type: "geojson", data: fc(100) } }, layers: [{ id: "x", source: "lyr-a b" }, { id: "y", source: "lyr-a-b" }] },
    layers: [],
  });
  assert.deepEqual(files.map((f) => f.path), ["data/layer-a-b.geojson", "data/layer-a-b-2.geojson"]);
});

test("the readme and size", () => {
  const text = packageReadme({ title: "Fire stations", layers: ["Stations"], links: ["https://x.org/rumb/data/us/tracts.pmtiles"], left: ["Photo"] });
  assert.match(text, /^Fire stations\n=============\n/);
  assert.match(text, /title="Fire stations"/);
  assert.match(text, /Left out .*Photo\./);
  assert.equal(packageBytes(["ab", "é"], [new Uint8Array(5)]), 2 + 2 + 5);
});

test("a raster's picture: the deepest zoom that fits, its tiles and corners", () => {
  // 0.3° square in Mississippi is 3,495 × 4,157 px at zoom 14 (too tall) and half that at 13.
  const g = pictureGrid([-90.6, 32.6, -90.3, 32.9]);
  assert.equal(g.z, 13);
  assert.ok(Math.max(g.width, g.height) <= PICTURE_MAX);
  assert.ok(Math.max(g.width, g.height) > PICTURE_MAX / 2, "one zoom deeper would not fit");
  // The tiles cover the picture exactly.
  const xs = g.tiles.map((t) => t.x),
    ys = g.tiles.map((t) => t.y);
  assert.ok(Math.min(...xs) * 256 <= g.x0 && (Math.max(...xs) + 1) * 256 >= g.x0 + g.width);
  assert.ok(Math.min(...ys) * 256 <= g.y0 && (Math.max(...ys) + 1) * 256 >= g.y0 + g.height);
  assert.equal(g.tiles.length, (Math.max(...xs) - Math.min(...xs) + 1) * (Math.max(...ys) - Math.min(...ys) + 1));
  // Corners on whole pixels, within a pixel of the extent.
  const [[l, t], , [r, b]] = g.coordinates;
  const px = 360 / (256 * 2 ** g.z);
  assert.ok(l <= -90.6 && l > -90.6 - px && r >= -90.3 && r < -90.3 + px);
  assert.ok(t >= 32.9 && b <= 32.6);
  // A source's own maximum zoom caps it, and a small size lowers it.
  assert.equal(pictureGrid([-90.6, 32.6, -90.3, 32.9], { maxZoom: 11 }).z, 11);
  assert.equal(pictureGrid([-90.6, 32.6, -90.3, 32.9], { maxPx: 500 }).z, 10);
});
