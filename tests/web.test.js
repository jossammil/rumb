// Web services: addresses, ArcGIS REST, WMS, WMTS and OGC API – Features,
// on responses saved from public servers (tests/fixtures/web).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseXML, textAt, descendants } from "../src/web/xml.js";
import { classify, fetchFailure, toURL, withParams } from "../src/web/urls.js";
import * as arcgis from "../src/web/arcgis.js";
import * as wms from "../src/web/wms.js";
import * as wmts from "../src/web/wmts.js";
import * as ogc from "../src/web/ogcapi.js";

const fixture = (name) => readFileSync(new URL("./fixtures/web/" + name, import.meta.url), "utf8");
const json = (name) => JSON.parse(fixture(name));

test("xml: names without prefixes, attributes, CDATA, entities", () => {
  const doc = parseXML(`<?xml version="1.0"?><!-- c --><a:Root xmlns:a="x" v="1 &gt; 0"><Name><![CDATA[Topo & more]]></Name><b:Item k='q"'/><Item>2 &amp; 3</Item></a:Root>`);
  assert.equal(doc.name, "Root");
  assert.equal(doc.attrs.v, "1 > 0");
  assert.equal(textAt(doc, "Name"), "Topo & more");
  assert.deepEqual(descendants(doc, "Item").map((i) => i.attrs.k ?? i.text), ['q"', "2 & 3"]);
});

test("addresses are classified", () => {
  const kind = (s) => classify(s).kind;
  assert.equal(kind("https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer?f=json"), "arcgis");
  assert.equal(classify("basemap.nationalmap.gov/arcgis/rest/services/?f=pjson").url, "https://basemap.nationalmap.gov/arcgis/rest/services");
  assert.equal(kind("https://basemap.nationalmap.gov/arcgis/services/USGSTopo/MapServer/WMSServer?request=GetCapabilities&service=WMS"), "wms");
  assert.equal(kind("https://example.org/geoserver/ows?SERVICE=wms"), "wms");
  assert.equal(kind("https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/WMTS/1.0.0/WMTSCapabilities.xml"), "wmts");
  assert.equal(kind("https://tile.example.org/{z}/{x}/{y}.png"), "xyz");
  assert.equal(kind("https://api.waterdata.usgs.gov/ogcapi/v0/collections"), "ogcapi");
  assert.equal(kind("https://example.org/data/wells.geojson"), "file");
  assert.equal(kind("https://example.org/somewhere"), "unknown");
  assert.equal(kind("ftp://example.org/x"), "invalid");
  assert.equal(toURL("not a url with spaces"), null);
  assert.equal(withParams("https://x.org/a?F=pjson&b=1", { f: "json" }), "https://x.org/a?b=1&f=json");
  assert.match(fetchFailure(new TypeError("Failed to fetch"), "https://x.org/a"), /x\.org could not be reached.*CORS/);
});

test("arcgis: address parts", () => {
  const p = arcgis.arcgisParts("https://hydro.nationalmap.gov/arcgis/rest/services/nhd/MapServer/6/query?where=1%3D1");
  assert.deepEqual([p.root, p.name, p.type, p.layer, p.url], [
    "https://hydro.nationalmap.gov/arcgis/rest/services",
    "nhd",
    "MapServer",
    6,
    "https://hydro.nationalmap.gov/arcgis/rest/services/nhd/MapServer/6",
  ]);
  const img = arcgis.arcgisParts("https://mapservices.weather.noaa.gov/raster/rest/services/obs/mrms_qpe/ImageServer");
  assert.deepEqual([img.name, img.folder, img.type, img.layer], ["obs/mrms_qpe", "obs", "ImageServer", null]);
  const root = arcgis.arcgisParts("https://basemap.nationalmap.gov/arcgis/rest/services/");
  assert.deepEqual([root.type, root.folder], [null, null]);
  assert.throws(() => arcgis.arcgisParts("https://example.org/arcgis/x"), /rest\/services/);
});

test("arcgis: a services root lists folders and drawable services", () => {
  const d = arcgis.describe(json("arcgis-root.json"), "https://basemap.nationalmap.gov/arcgis/rest/services");
  assert.equal(d.kind, "folder");
  assert.deepEqual(d.folders, [{ name: "Utilities", url: "https://basemap.nationalmap.gov/arcgis/rest/services/Utilities" }]);
  assert.deepEqual(d.services.map((s) => s.name), ["USGSHydroCached", "USGSImageryOnly", "USGSShadedReliefOnly", "USGSTopo"]);
  assert.equal(d.services[3].url, "https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer");
});

test("arcgis: a cached MapServer draws from its own tiles", () => {
  const url = "https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer";
  const d = arcgis.describe(json("arcgis-usgstopo.json"), url);
  assert.equal(d.kind, "service");
  assert.ok(d.cached && d.cached.minzoom === 0 && d.cached.maxzoom >= 16, JSON.stringify(d.cached));
  const src = arcgis.rasterSource(d);
  assert.deepEqual(src.tiles, [url + "/tile/{z}/{y}/{x}"]);
  assert.equal(src.tileSize, 256);
  assert.match(src.attribution, /USGS/);
  // Some of its layers: the server draws them.
  const some = arcgis.rasterSource(d, { layers: [1, 2] });
  assert.match(some.tiles[0], /\/export\?bbox=\{bbox-epsg-3857\}&bboxSR=3857&.*layers=show%3A1%2C2&f=image$/);
});

test("arcgis: a dynamic MapServer lists its layers and draws through export", () => {
  const url = "https://hydro.nationalmap.gov/arcgis/rest/services/nhd/MapServer";
  const d = arcgis.describe(json("arcgis-nhd.json"), url);
  assert.equal(d.cached, null);
  assert.equal(d.layers.find((l) => l.id === 6).name, "Flowline - Large Scale");
  assert.equal(d.layers.find((l) => l.id === 6).url, url + "/6");
  assert.match(arcgis.rasterSource(d).tiles[0], /^https:\/\/hydro\.nationalmap\.gov\/.*\/export\?bbox=\{bbox-epsg-3857\}/);
});

test("arcgis: a layer's query, paging and formats", () => {
  const url = "https://hydro.nationalmap.gov/arcgis/rest/services/nhd/MapServer/6";
  const l = arcgis.describe(json("arcgis-nhd-layer6.json"), url);
  assert.deepEqual([l.kind, l.geometry, l.maxRecords, l.paging, l.geojson], ["layer", "line", 2000, true, true]);
  const q = new URL(arcgis.queryURL(url, { bbox: [-91, 32, -90, 33], offset: 2000, count: 2000 }));
  assert.equal(q.pathname, "/arcgis/rest/services/nhd/MapServer/6/query");
  assert.equal(q.searchParams.get("geometry"), "-91,32,-90,33");
  assert.equal(q.searchParams.get("outSR"), "4326");
  assert.equal(q.searchParams.get("resultOffset"), "2000");
  assert.equal(q.searchParams.get("f"), "geojson");
  const county = arcgis.describe(json("arcgis-tiger-county.json"), "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/State_County/MapServer/1");
  assert.equal(county.geometry, "polygon");
  const fs = arcgis.describe(json("arcgis-counties-fs.json"), "https://services.arcgis.com/P3ePLMYs2RVChkJx/arcgis/rest/services/USA_Counties_Generalized_Boundaries/FeatureServer");
  assert.equal(fs.layers[0].geometry, "polygon");
});

test("arcgis: an ImageServer draws through exportImage", () => {
  const url = "https://mapservices.weather.noaa.gov/raster/rest/services/obs/mrms_qpe/ImageServer";
  const d = arcgis.describe(json("arcgis-mrms-image.json"), url);
  assert.equal(d.kind, "image");
  assert.match(arcgis.rasterSource(d).tiles[0], /ImageServer\/exportImage\?bbox=\{bbox-epsg-3857\}/);
});

test("arcgis: errors, legends and Esri JSON geometry", () => {
  assert.throws(() => arcgis.checkError({ error: { code: 400, message: "Invalid URL", details: ["Bad layer"] } }), /Invalid URL \(Bad layer\)/);
  const items = arcgis.legendItems(json("arcgis-tiger-legend.json"));
  assert.ok(items.length > 0 && items[0].src.startsWith("data:image/png;base64,"));
  // A square with a hole: Esri outer rings run clockwise.
  const g = arcgis.esriGeometry({
    rings: [
      [[0, 0], [0, 10], [10, 10], [10, 0], [0, 0]],
      [[2, 2], [8, 2], [8, 8], [2, 8], [2, 2]],
    ],
  });
  assert.equal(g.type, "Polygon");
  assert.equal(g.coordinates.length, 2);
  assert.deepEqual(g.coordinates[0][1], [10, 0], "outer ring turned counter-clockwise");
  assert.deepEqual(arcgis.esriGeometry({ x: 1, y: 2 }), { type: "Point", coordinates: [1, 2] });
  assert.equal(arcgis.esriGeometry({ paths: [[[0, 0], [1, 1]], [[2, 2], [3, 3]]] }).type, "MultiLineString");
});

test("arcgis: queries page by offset, or by ids without paging", async () => {
  const feature = (i) => ({ type: "Feature", properties: { i }, geometry: { type: "Point", coordinates: [i, 0] } });
  const asked = [];
  const paged = { url: "https://x.org/rest/services/a/FeatureServer/0", maxRecords: 2, paging: true, geojson: true };
  const r = await arcgis.queryAll(async (u) => {
    asked.push(u);
    const offset = Number(new URL(u).searchParams.get("resultOffset"));
    const features = [0, 1].map((k) => offset + k).filter((i) => i < 5).map(feature);
    return { type: "FeatureCollection", features, properties: { exceededTransferLimit: offset + 2 < 5 } };
  }, paged);
  assert.deepEqual(r.features.map((f) => f.properties.i), [0, 1, 2, 3, 4]);
  assert.equal(asked.length, 3);
  const capped = await arcgis.queryAll(async (u) => {
    const offset = Number(new URL(u).searchParams.get("resultOffset"));
    return { features: [feature(offset), feature(offset + 1)], exceededTransferLimit: true };
  }, paged, { limit: 3 });
  assert.deepEqual([capped.features.length, capped.truncated], [3, true]);
  // No paging, Esri JSON: the ids, then batches.
  const old = { url: "https://x.org/rest/services/a/MapServer/0", maxRecords: 2, paging: false, geojson: false };
  const byIds = await arcgis.queryAll(async (u) => {
    const q = new URL(u).searchParams;
    if (q.get("returnIdsOnly")) return { objectIds: [5, 3, 4, 1, 2] };
    if (q.get("objectIds")) return { features: q.get("objectIds").split(",").map((i) => ({ attributes: { i: +i }, geometry: { x: +i, y: 0 } })) };
    return { features: [{ attributes: { i: 1 }, geometry: { x: 1, y: 0 } }], exceededTransferLimit: true };
  }, old);
  assert.deepEqual(byIds.features.map((f) => f.properties.i), [1, 2, 3, 4, 5]);
});

test("wms: layers, Web Mercator and the GetMap template", () => {
  const caps = wms.parseCapabilities(fixture("wms-usgstopo.xml"), "https://basemap.nationalmap.gov/arcgis/services/USGSTopo/MapServer/WMSServer");
  assert.equal(caps.version, "1.3.0");
  const named = caps.layers.filter((l) => l.name);
  assert.ok(named.length >= 1 && named.every((l) => l.mercator));
  assert.equal(wms.pickFormat(caps.formats), "image/png");
  const src = wms.rasterSource(caps, [named[0].name]);
  const tile = src.tiles[0];
  assert.match(tile, /request=GetMap/);
  assert.match(tile, /crs=EPSG%3A3857/);
  assert.match(tile, /bbox=\{bbox-epsg-3857\}/);
  assert.match(tile, /width=256&height=256$/);
  assert.match(wms.capabilitiesURL("https://x.org/wms?map=a"), /map=a&service=WMS&request=GetCapabilities/);
  assert.throws(() => wms.parseCapabilities("<ServiceExceptionReport><ServiceException>nope</ServiceException></ServiceExceptionReport>"), /nope/);
  // 1.1.1 uses SRS and LatLonBoundingBox.
  const old = wms.parseCapabilities(
    `<WMT_MS_Capabilities version="1.1.1"><Service><Title>Old</Title></Service><Capability><Request><GetMap><Format>image/png</Format><DCPType><HTTP><Get><OnlineResource href="https://old.org/wms?"/></Get></HTTP></DCPType></GetMap></Request><Layer><SRS>EPSG:4326 EPSG:900913</SRS><Layer><Name>roads</Name><Title>Roads</Title><LatLonBoundingBox minx="-91" miny="30" maxx="-88" maxy="35"/></Layer></Layer></Capability></WMT_MS_Capabilities>`,
    "https://old.org/wms",
  );
  assert.deepEqual(old.layers[1], { name: "roads", title: "Roads", abstract: "", mercator: true, legend: null, bbox: [-91, 30, -88, 35], depth: 1 });
  assert.match(wms.rasterSource(old, ["roads"]).tiles[0], /^https:\/\/old\.org\/wms\?service=WMS.*srs=EPSG%3A3857/);
});

test("wmts: the Google Maps compatible set becomes a {z}/{y}/{x} template", () => {
  const caps = wmts.parseCapabilities(fixture("wmts-usgstopo.xml"), "https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/WMTS/1.0.0/WMTSCapabilities.xml");
  const l = caps.layers[0];
  assert.equal(l.id, "USGSTopo");
  assert.equal(l.set.id, "GoogleMapsCompatible");
  assert.equal(l.template, "https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/WMTS/tile/1.0.0/USGSTopo/default/GoogleMapsCompatible/{z}/{y}/{x}");
  const src = wmts.rasterSource(l);
  assert.equal(src.minzoom, 0);
  assert.ok(src.maxzoom >= 15);
});

test("ogc api: collections, items and next links", async () => {
  const base = "https://api.waterdata.usgs.gov/ogcapi/v0";
  assert.equal(ogc.collectionsURL(base + "/collections/monitoring-locations"), base + "/collections");
  assert.equal(ogc.collectionsURL(base + "/", json("ogc-waterdata-landing.json")).replace("/v1/", "/v0/").replace(/\?.*$/, ""), base + "/collections");
  const list = ogc.collections(json("ogc-waterdata-collections.json"), base + "/collections");
  assert.ok(list.some((c) => c.id === "monitoring-locations"));
  assert.ok(!list.some((c) => c.id === "edr/daily"), "only feature collections");
  assert.match(list.find((c) => c.id === "monitoring-locations").items, /collections\/monitoring-locations\/items\?f=json$/);
  const pages = [
    { type: "FeatureCollection", features: [1, 2].map((i) => ({ type: "Feature", properties: { i }, geometry: null })), links: [{ rel: "next", type: "application/geo+json", href: "https://x.org/items?page=2" }] },
    { type: "FeatureCollection", features: [3].map((i) => ({ type: "Feature", properties: { i }, geometry: null })), links: [] },
  ];
  const asked = [];
  const r = await ogc.itemsAll(async (u) => (asked.push(u), pages[asked.length - 1]), "https://x.org/items?f=json", { bbox: [-91, 32, -90, 33] });
  assert.deepEqual(r.features.map((f) => f.properties.i), [1, 2, 3]);
  assert.match(asked[0], /bbox=-91%2C32%2C-90%2C33/);
});

test("raster layers: one raster layer, in the areas band or as a basemap", async () => {
  const { layerSpecs, orderMapLayers } = await import("../src/map/layer-specs.js");
  const overlay = layerSpecs("w1", "raster", {}, { fillOpacity: 0.6, minZoom: 5 });
  assert.equal(overlay.length, 1);
  assert.deepEqual([overlay[0].band, overlay[0].spec.type, overlay[0].spec.paint["raster-opacity"], overlay[0].spec.minzoom], ["area", "raster", 0.6, 5]);
  const base = layerSpecs("w2", "raster", {}, { basemap: true });
  assert.deepEqual([base[0].band, base[0].spec.paint["raster-opacity"]], ["basemap", 1]);
  const specs = { w1: overlay, w2: base, p: layerSpecs("p", "point", { pointStroke: "#fff" }) };
  assert.deepEqual(orderMapLayers(["w1", "w2", "p"], (id) => specs[id]), ["lyr-w2-raster", "lyr-w1-raster", "lyr-p-point"]);
});

test("web layers: checked specs, stable ids, ids for fetched features", async () => {
  const { normalizeWeb, webLayer, withIds, hostOf } = await import("../src/web/layers.js");
  const raster = { service: "arcgis-map", url: "https://x.org/rest/services/a/MapServer", raster: { tiles: ["https://x.org/rest/services/a/MapServer/tile/{z}/{y}/{x}"], tileSize: 256, maxzoom: 16 }, legend: [{ label: "A", src: "data:image/png;base64,AAAA" }, { label: "B", src: "javascript:alert(1)" }] };
  const spec = normalizeWeb(raster);
  assert.deepEqual(spec.legend.map((x) => x.label), ["A"], "only image data and http legends");
  assert.equal(normalizeWeb({ ...raster, url: "javascript:alert(1)" }), null);
  assert.equal(normalizeWeb({ ...raster, raster: { tiles: ["file:///etc/passwd"] } }), null);
  assert.equal(normalizeWeb({ service: "nope", url: "https://x.org" }), null);
  assert.equal(normalizeWeb({ service: "arcgis-feature", url: "https://x.org/a/0", mode: "view", query: { kind: "arcgis", url: "data:text/plain,x" } }), null);
  const a = webLayer("Topo", raster),
    b = webLayer("Topo again", raster);
  assert.equal(a.id, b.id, "the same service is the same layer");
  assert.match(a.source, /ArcGIS MapServer · x\.org/);
  assert.equal(hostOf(spec), "x.org");
  const live = webLayer("Wells", { service: "arcgis-feature", url: "https://x.org/a/0", mode: "view", geometry: "point", query: { kind: "arcgis", url: "https://x.org/a/0", maxRecords: 2000, paging: true, geojson: true } });
  assert.equal(live.web.query.where, "1=1");
  assert.deepEqual(withIds([{ properties: { OBJECTID: 7 } }, { id: 3, properties: {} }, { properties: {} }]).map((f) => f.id), ["7", "3", "f2"]);
});

test("web layers travel in share links by address, without legends", async () => {
  const { shareState, webLayersOf, readShare } = await import("../src/core/share.js");
  const { webLayer } = await import("../src/web/layers.js");
  const layer = webLayer("Topo", { service: "xyz", url: "https://t.org/0/0/0.png", raster: { tiles: ["https://t.org/{z}/{x}/{y}.png"] }, legend: [{ label: "x", src: "data:image/png;base64,AAAA" }] });
  const state = { region: "ms", active: "tracts", stack: [{ id: "tracts", visible: true }, { id: layer.id, visible: true, style: { opacity: 0.5 } }], layers: [layer], groups: [] };
  const data = shareState(state, { camera: null, isShared: (id) => id === "tracts" || id === layer.id, reference: "tracts" });
  assert.equal(data.web.length, 1);
  assert.equal(data.web[0].w.legend, undefined);
  const back = webLayersOf(JSON.parse(JSON.stringify(data)));
  assert.equal(back[0].id, layer.id);
  const { state: patch } = readShare(data, { known: (id) => id === "tracts" || id === layer.id, palettes: [], region: "ms" });
  assert.deepEqual(patch.stack.map((e) => e.id), ["tracts", layer.id]);
  assert.deepEqual(webLayersOf({ web: [{ n: "bad", w: { service: "xyz", url: "javascript:x", raster: { tiles: ["javascript:x"] } } }] }), []);
});

test("arcgis: view queries ask for shapes simplified to a pixel", () => {
  const q = new URL(arcgis.queryURL("https://x.org/rest/services/a/MapServer/1", { bbox: [-92, 30, -88, 35], simplify: 0.0031234 }));
  assert.equal(q.searchParams.get("maxAllowableOffset"), "0.0031");
  assert.equal(q.searchParams.get("geometryPrecision"), "4");
  assert.equal(new URL(arcgis.queryURL("https://x.org/a/1", {})).searchParams.get("maxAllowableOffset"), null);
});
