// Raster layers: tile maths and colours (raster/warp.js), coordinate systems
// (raster/crs.js), layer specs and styles (raster/layers.js), and GeoTIFF URLs.
import assert from "node:assert/strict";
import test from "node:test";
import proj4 from "proj4";
import { definition, epsgOf } from "../src/raster/crs.js";
import {
  defaultStyle,
  nativeZoom,
  normalizeRaster,
  normalizeStyle,
  rasterId,
  rasterLayer,
  rasterLegend,
  rasterSource,
  stretchRange,
  typeRange,
  workerStyle,
} from "../src/raster/layers.js";
import { bandStats, controlGrid, eachPixel, gridWindow, paint, pickOverview, ramp, terrarium, tileBounds, toLonLat, toMercator, TILE } from "../src/raster/warp.js";
import { classify } from "../src/web/urls.js";

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} is not within ${eps} of ${b}`);

// The DEM fixture (tests/fixtures/rasters/dem-jackson.tif) as the worker describes it.
const DEM = {
  width: 360,
  height: 270,
  bands: 1,
  dtype: "float32",
  epsg: 4269,
  nodata: -9999,
  bbox: [-90.3, 32.25, -90.1, 32.4],
  resolution: [0.000555556, 0.000555556],
  overviews: 2,
  rgb: false,
  stats: [{ count: 5958, min: 72.3, max: 138.8, mean: 95.6, p2: 77.5, p98: 121 }],
};
const RGB = { ...DEM, bands: 3, dtype: "uint8", epsg: 26915, nodata: 0, rgb: true, stats: [0, 1, 2].map(() => ({ count: 1, min: 57, max: 198, mean: 102, p2: 70, p98: 180 })) };

test("tile bounds cover the world and meet at their edges", () => {
  const world = tileBounds(0, 0, 0);
  close(world[0], -20037508.342789244, 1e-3);
  close(world[3], 20037508.342789244, 1e-3);
  const [a, b] = [tileBounds(3, 2, 5), tileBounds(3, 3, 5)];
  close(a[2], b[0], 1e-6);
  const [lon, lat] = toLonLat(toMercator([-90.2, 32.3]));
  close(lon, -90.2, 1e-9);
  close(lat, 32.3, 1e-9);
});

test("the control grid maps a tile onto source pixels, and its window is the pixels under it", () => {
  // A longitude/latitude raster of 0.01° cells with its top left at (-92, 34), 400 × 400.
  const toPixel = ([lon, lat]) => [(lon + 92) / 0.01, (34 - lat) / 0.01];
  const z = 8,
    x = 63,
    y = 103; // over Jackson, Mississippi
  const grid = controlGrid(z, x, y, toPixel, 8);
  assert.equal(grid.length, 81 * 2);
  const [x0, , , y1] = tileBounds(z, x, y);
  const [lon, lat] = toLonLat([x0, y1]);
  close(grid[0], (lon + 92) / 0.01, 1e-9);
  close(grid[1], (34 - lat) / 0.01, 1e-9);
  // Columns increase to the east, rows to the south.
  assert.ok(grid[2] > grid[0] && grid[18 + 1] > grid[1]);
  const win = gridWindow(grid, 400, 400);
  assert.ok(win[0] <= Math.floor(grid[0]) && win[2] >= Math.ceil(grid[16]), "window " + win);
  // A tile far away misses the image.
  assert.equal(gridWindow(controlGrid(8, 10, 10, toPixel, 8), 400, 400), null);
  // Interpolated pixel positions run from the first control point to the last.
  const seen = [];
  eachPixel(grid, 8, (o, c, r) => (o === 0 || o === TILE * TILE - 1) && seen.push([c, r]));
  assert.ok(seen[0][0] > grid[0] && seen[1][0] < grid[16]);
});

test("the overview is the coarsest one still as sharp as the tile", () => {
  const scales = [1, 0.5, 0.25];
  assert.equal(pickOverview(scales, 256), 0); // one source pixel a tile pixel: full resolution
  assert.equal(pickOverview(scales, 512), 1);
  assert.equal(pickOverview(scales, 1024), 2);
  assert.equal(pickOverview(scales, 4096), 2);
  assert.equal(pickOverview(scales, 100), 0);
});

test("band statistics skip nodata", () => {
  const st = bandStats(new Float32Array([1, 2, 3, 4, -9999, NaN, 5]), -9999);
  assert.equal(st.count, 5);
  assert.equal(st.min, 1);
  assert.equal(st.max, 5);
  assert.equal(st.mean, 3);
  close(st.p2, 1.08, 1e-9);
  assert.equal(bandStats([], null).count, 0);
});

test("terrarium encodes heights MapLibre decodes", () => {
  const out = new Uint8ClampedArray(4);
  for (const h of [0, 95.6, -12.25, 4321.5]) {
    terrarium(h, out, 0);
    close(out[0] * 256 + out[1] + out[2] / 256 - 32768, h, 1 / 256);
    assert.equal(out[3], 255);
  }
});

test("a tile is coloured by ramp, by bands, and transparent at nodata", () => {
  const grid = new Float64Array(81 * 2).fill(0);
  // Every pixel reads source (0, 0): one value through a two-colour ramp.
  const single = paint(new Uint8ClampedArray(TILE * TILE * 4), grid, 8, () => 75, { mode: "single", band: 0, min: 50, max: 100, lut: ramp(["#000000", "#ffffff"]), nodata: -9999 });
  // 75 is half way: the ramp's middle grey (127 or 128).
  assert.ok(Math.abs(single[0] - 127.5) < 1 && single[0] === single[2] && single[3] === 255, "grey " + single.slice(0, 4));
  const missing = paint(new Uint8ClampedArray(TILE * TILE * 4), grid, 8, () => -9999, { mode: "single", band: 0, min: 0, max: 1, lut: ramp(["#000000", "#ffffff"]), nodata: -9999 });
  assert.equal(missing[3], 0);
  const rgb = paint(new Uint8ClampedArray(TILE * TILE * 4), grid, 8, (b) => [255, 128, 0][b], { mode: "rgb", bands: [0, 1, 2], min: [0, 0, 0], max: [255, 255, 255], nodata: null });
  assert.deepEqual([...rgb.slice(0, 4)], [255, 128, 0, 255]);
});

test("coordinate systems come from geokeys and become proj4 definitions", () => {
  assert.equal(epsgOf({ GTModelTypeGeoKey: 2, GeographicTypeGeoKey: 4269 }), 4269);
  assert.equal(epsgOf({ GTModelTypeGeoKey: 1, ProjectedCSTypeGeoKey: 26915, GeographicTypeGeoKey: 4269 }), 26915);
  assert.equal(epsgOf({ GTModelTypeGeoKey: 1, ProjectedCSTypeGeoKey: 32767 }), null);
  assert.equal(epsgOf({}), null);
  assert.equal(definition(4326), "longlat");
  assert.equal(definition(3857), "mercator");
  assert.equal(definition(32616), "+proj=utm +zone=16 +datum=WGS84 +units=m +no_defs");
  assert.match(definition(32717), /\+south/);
  assert.equal(definition(123456), null);
  // UTM 15N and Mississippi East (US feet) place Jackson where they should.
  // Jackson is about 2.8° east of zone 15's central meridian (93° W).
  const [e, n] = proj4("EPSG:4326", definition(26915), [-90.1848, 32.2988]);
  assert.ok(e > 760000 && e < 770000 && n > 3570000 && n < 3580000, `UTM 15N ${e}, ${n}`);
  const [x, y] = proj4("EPSG:4326", definition(2254), [-90.1848, 32.2988]);
  // About 172.7 km east of the zone's false origin, in US survey feet (metres would be 172,700).
  assert.ok(x > 560000 && x < 575000 && y > 1010000 && y < 1030000, `MS East feet ${x}, ${y}`);
});

test("a raster's first look: a ramp for elevation, a colour picture for three bytes", () => {
  assert.deepEqual(defaultStyle(DEM), { mode: "single", band: 0, ramp: "terrain", stretch: "percent" });
  assert.deepEqual(defaultStyle(RGB), { mode: "rgb", bands: [0, 1, 2], stretch: "type" });
  assert.equal(defaultStyle({ ...DEM, dtype: "uint8" }).ramp, "gray");
  assert.deepEqual(typeRange("uint8"), [0, 255]);
  assert.deepEqual(typeRange("int16"), [-32768, 32767]);
  assert.equal(typeRange("float32"), null);
});

test("styles are checked against the file they draw", () => {
  assert.equal(normalizeStyle({ mode: "rgb" }, DEM).mode, "single"); // one band cannot be a colour picture
  assert.equal(normalizeStyle({ band: 7 }, DEM).band, 0);
  assert.equal(normalizeStyle({ ramp: "nope" }, DEM).ramp, "gray");
  assert.equal(normalizeStyle({ stretch: "custom", min: 5, max: 1 }, DEM).stretch, "percent");
  assert.deepEqual(normalizeStyle({ mode: "single", stretch: "custom", min: 80, max: 120 }, DEM), { mode: "single", stretch: "custom", band: 0, ramp: "gray", min: 80, max: 120 });
  const hs = normalizeStyle({ mode: "hillshade", altitude: 120 }, DEM);
  assert.deepEqual([hs.azimuth, hs.altitude, hs.exaggeration], [315, 90, 1]);
});

test("stretches and the worker's style", () => {
  const r = normalizeRaster({ ...DEM, file: "dem-jackson.tif", style: defaultStyle(DEM) });
  assert.deepEqual(stretchRange(r, 0, r.style), [77.5, 121]);
  assert.deepEqual(stretchRange(r, 0, { stretch: "minmax" }), [72.3, 138.8]);
  assert.deepEqual(stretchRange(r, 0, { stretch: "type" }), [77.5, 121]); // floats have no type range: the percentiles
  const ws = workerStyle(r);
  assert.equal(ws.mode, "single");
  assert.deepEqual([ws.min, ws.max], [77.5, 121]);
  assert.equal(ws.palette[0], "#276419");
  assert.equal(workerStyle({ ...r, style: { ...r.style, reverse: true } }).palette[0], "#f5f0e8");
  const c = normalizeRaster({ ...RGB, file: "rgb.tif", style: defaultStyle(RGB) });
  assert.deepEqual(workerStyle(c), { mode: "rgb", bands: [0, 1, 2], min: [0, 0, 0], max: [255, 255, 255] });
});

test("raster specs from links or projects are checked", () => {
  assert.equal(normalizeRaster(null), null);
  assert.equal(normalizeRaster({ ...DEM, bands: 0 }), null);
  assert.equal(normalizeRaster({ ...DEM, url: "javascript:alert(1)" }), null);
  const r = normalizeRaster({ ...DEM, url: "https://example.org/dem.tif", extra: "dropped" });
  assert.equal(r.url, "https://example.org/dem.tif");
  assert.equal(r.extra, undefined);
  assert.equal(r.file, undefined);
  assert.equal(normalizeRaster({ ...DEM, file: "a.tif", crs: 26915 }).crs, 26915);
});

test("a raster layer draws through cog:// tiles that change with its look", () => {
  const id = rasterId("dem-jackson.tif|352545|1");
  assert.match(id, /^raster-[a-z0-9]+$/);
  const l = rasterLayer("dem-jackson", { file: "dem-jackson.tif" }, { ...DEM, size: 352545 }, id);
  assert.equal(l.id, id);
  assert.equal(l.source, "GeoTIFF · dem-jackson.tif");
  assert.equal(l.collection.features.length, 0);
  const src = rasterSource(l.id, l.raster);
  assert.match(src.tiles[0], new RegExp("^cog://" + id + "/[a-z0-9]+/\\{z\\}/\\{x\\}/\\{y\\}$"));
  assert.deepEqual(src.bounds, DEM.bbox);
  // About 52 m cells at this latitude: zoom 12 is the native zoom.
  assert.equal(nativeZoom(l.raster), 12);
  assert.equal(src.maxzoom, 13);
  const other = rasterSource(l.id, { ...l.raster, style: { ...l.raster.style, ramp: "viridis" } });
  assert.notEqual(other.tiles[0], src.tiles[0]);
  const lg = rasterLegend(l.raster, l.name);
  assert.equal(lg.kind, "ramp");
  assert.deepEqual(lg.extents, [77.5, 121]);
  assert.match(rasterLegend({ ...l.raster, style: normalizeStyle({ mode: "hillshade" }, DEM) }, "x").note, /^Hillshade of band 1/);
});

test("GeoTIFF addresses are read by range, not downloaded", () => {
  assert.deepEqual(classify("https://example.org/data/dem.tif"), { kind: "geotiff", url: "https://example.org/data/dem.tif" });
  assert.equal(classify("https://example.org/data/DEM.TIFF").kind, "geotiff");
  assert.equal(classify("https://example.org/data/x.geojson").kind, "file");
});

test("raster tools: inputs, fields and the raster a form names", async () => {
  const { toolById, resolveParams, rasterFields, describeRun } = await import("../src/tools/registry.js");
  const zonal = toolById("zonal-stats"),
    sample = toolById("sample-raster");
  assert.equal(zonal.group, "Raster analysis");
  assert.deepEqual(rasterFields(zonal, "z_", 1), ["z_count", "z_sum", "z_mean", "z_min", "z_max", "z_std"]);
  assert.deepEqual(rasterFields(sample, "", 1), ["value"]);
  assert.deepEqual(rasterFields(sample, "s_", 3), ["s_band_1", "s_band_2", "s_band_3"]);
  const find = (id, kind) =>
    kind === "raster" ? (id === "raster-1" ? { id, name: "DEM", raster: { bands: 1 } } : null) : id === "tracts" ? { id, name: "Tracts", geometry: "polygon" } : null;
  const p = resolveParams(zonal, { raster: "raster-1", layer: { id: "tracts" }, band: 1, prefix: "z_" }, find);
  assert.equal(p.raster.name, "DEM");
  assert.equal(p.layer.name, "Tracts");
  assert.equal(zonal.name(p), "Tracts · DEM statistics");
  assert.throws(() => resolveParams(zonal, { raster: "", layer: { id: "tracts" }, band: 1 }, find), /Raster layer/);
  assert.throws(() => resolveParams(sample, { raster: "raster-1", layer: { id: "tracts" } }, find), /needs points/);
  const names = { "raster-1": "DEM", tracts: "Tracts" };
  assert.equal(describeRun(zonal, { raster: "raster-1", layer: { id: "tracts" }, band: 1, prefix: "z_" }, (id) => names[id]), "Zonal statistics · DEM, Tracts, 1, z_");
});
