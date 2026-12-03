// Web services for the e2e checks, on a port of their own so the app sees
// another origin: an ArcGIS REST root with a FeatureServer (paged, two
// features a page), a cached MapServer (Web Mercator tiles) and a dynamic
// one (export), a WMS, XYZ tiles and an OGC API - Features collection
// (paged by "next" links), and cloud-optimized GeoTIFFs read by range
// (/cog/<fixture>). Everything answers with CORS headers, except /blocked/,
// which answers without them, as a server that does not let pages on other
// sites read it. Requests are recorded for the checks.
import { readFileSync } from "node:fs";
import http from "node:http";
import { crc32, deflateSync } from "node:zlib";

/** A solid PNG (RGBA), so raster layers draw and the map can be exported. */
export function png(width, height, [r, g, b, a]) {
  const row = Buffer.alloc(1 + width * 4);
  for (let x = 0; x < width; x++) row.set([r, g, b, a], 1 + x * 4);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

// Five wells in Mississippi; the FeatureServer sends them two at a time.
export const WELLS = [
  [-90.18, 32.3, "Jackson"],
  [-88.7, 34.26, "Tupelo"],
  [-89.29, 31.33, "Hattiesburg"],
  [-90.4, 34.2, "Clarksdale"],
  [-88.9, 30.4, "Biloxi"],
].map(([x, y, name], i) => ({ type: "Feature", id: i + 1, properties: { OBJECTID: i + 1, NAME: name, DEPTH: 100 + i * 25 }, geometry: { type: "Point", coordinates: [x, y] } }));

const MERCATOR_TILES = {
  rows: 256,
  cols: 256,
  origin: { x: -20037508.342787, y: 20037508.342787 },
  spatialReference: { wkid: 102100, latestWkid: 3857 },
  lods: Array.from({ length: 13 }, (_, level) => ({ level, resolution: 156543.03392800014 / 2 ** level, scale: 591657527.591555 / 2 ** level })),
};

const WMS_CAPS = (base) => `<?xml version="1.0" encoding="UTF-8"?>
<WMS_Capabilities version="1.3.0" xmlns="http://www.opengis.net/wms" xmlns:xlink="http://www.w3.org/1999/xlink">
  <Service><Name>WMS</Name><Title>Test WMS</Title></Service>
  <Capability>
    <Request><GetMap><Format>image/png</Format><Format>image/jpeg</Format>
      <DCPType><HTTP><Get><OnlineResource xlink:href="${base}/wms?"/></Get></HTTP></DCPType></GetMap></Request>
    <Layer><Title>Root</Title><CRS>EPSG:4326</CRS><CRS>EPSG:3857</CRS>
      <Layer queryable="1"><Name>floods</Name><Title>Flood zones</Title>
        <EX_GeographicBoundingBox><westBoundLongitude>-91.7</westBoundLongitude><eastBoundLongitude>-88.1</eastBoundLongitude><southBoundLatitude>30.1</southBoundLatitude><northBoundLatitude>35</northBoundLatitude></EX_GeographicBoundingBox>
      </Layer>
    </Layer>
  </Capability>
</WMS_Capabilities>`;

export function startServices(port) {
  const requests = [];
  const base = `http://127.0.0.1:${port}`;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, base);
    const p = url.pathname;
    requests.push(p + url.search);
    const cors = !p.startsWith("/blocked/");
    const send = (status, type, body) => {
      res.writeHead(status, { "Content-Type": type, ...(cors && { "Access-Control-Allow-Origin": "*" }), "Cache-Control": "no-store" });
      res.end(body);
    };
    const json = (obj) => send(200, "application/json", JSON.stringify(obj));
    // GeoTIFFs answer byte ranges (206) with their size, as a COG host does.
    const cog = /^(?:\/blocked)?\/cog\/([\w-]+\.tif)$/.exec(p);
    if (cog) {
      const headers = cors
        ? { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Range", "Access-Control-Expose-Headers": "Content-Range, Content-Length, Accept-Ranges" }
        : {};
      if (req.method === "OPTIONS") {
        res.writeHead(204, headers);
        return res.end();
      }
      let bytes;
      try {
        bytes = readFileSync(new URL("../fixtures/rasters/" + cog[1], import.meta.url));
      } catch {
        return send(404, "text/plain", "Not found");
      }
      const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || "");
      if (!range) {
        res.writeHead(200, { ...headers, "Content-Type": "image/tiff", "Content-Length": bytes.length, "Accept-Ranges": "bytes" });
        return res.end(bytes);
      }
      const start = Number(range[1]),
        end = Math.min(bytes.length - 1, range[2] ? Number(range[2]) : bytes.length - 1);
      res.writeHead(206, { ...headers, "Content-Type": "image/tiff", "Content-Range": `bytes ${start}-${end}/${bytes.length}`, "Content-Length": end - start + 1, "Accept-Ranges": "bytes" });
      return res.end(bytes.subarray(start, end + 1));
    }
    const image = () => send(200, "image/png", png(p.includes("/export") || p.includes("/wms") ? 512 : 256, p.includes("/export") || p.includes("/wms") ? 512 : 256, p.includes("/wms") ? [30, 120, 220, 140] : [200, 80, 40, 120]));
    const root = "/arcgis/rest/services";
    const q = (k) => url.searchParams.get(k);
    if (p === root || p === "/blocked" + root) return json({ currentVersion: 11.3, folders: [], services: [{ name: "Wells", type: "FeatureServer" }, { name: "Topo", type: "MapServer" }, { name: "Roads", type: "MapServer" }, { name: "Locator", type: "GeocodeServer" }] });
    if (p === root + "/Wells/FeatureServer")
      return json({ layers: [{ id: 0, name: "Water wells", parentLayerId: -1, geometryType: "esriGeometryPoint", type: "Feature Layer" }], copyrightText: "Test wells" });
    if (p === root + "/Wells/FeatureServer/0")
      return json({ id: 0, name: "Water wells", type: "Feature Layer", geometryType: "esriGeometryPoint", maxRecordCount: 2, supportedQueryFormats: "JSON, geoJSON", advancedQueryCapabilities: { supportsPagination: true }, fields: [{ name: "OBJECTID", type: "esriFieldTypeOID" }, { name: "NAME", type: "esriFieldTypeString" }, { name: "DEPTH", type: "esriFieldTypeInteger" }] });
    if (p === root + "/Wells/FeatureServer/0/query") {
      let rows = WELLS;
      const where = q("where") || "1=1";
      const m = /^DEPTH\s*>\s*(\d+)$/.exec(where);
      if (m) rows = rows.filter((f) => f.properties.DEPTH > Number(m[1]));
      if (q("geometry")) {
        const [w, s, e, n] = q("geometry").split(",").map(Number);
        rows = rows.filter(({ geometry: { coordinates: [x, y] } }) => x >= w && x <= e && y >= s && y <= n);
      }
      const offset = Number(q("resultOffset") || 0),
        count = Number(q("resultRecordCount") || 2);
      const page = rows.slice(offset, offset + Math.min(count, 2));
      return json({ type: "FeatureCollection", features: page, properties: { exceededTransferLimit: offset + page.length < rows.length } });
    }
    if (p === root + "/Topo/MapServer")
      return json({ mapName: "Test topo", singleFusedMapCache: true, tileInfo: MERCATOR_TILES, layers: [{ id: 0, name: "Topo", parentLayerId: -1 }], copyrightText: "Test topo tiles" });
    if (p === root + "/Roads/MapServer")
      return json({ mapName: "Test roads", singleFusedMapCache: false, layers: [{ id: 0, name: "Highways", parentLayerId: -1, geometryType: "esriGeometryPolyline", minScale: 0, maxScale: 0 }, { id: 1, name: "Streets", parentLayerId: -1, geometryType: "esriGeometryPolyline" }] });
    if (p === root + "/Roads/MapServer/legend") return json({ layers: [{ layerId: 0, layerName: "Highways", legend: [{ label: "Interstate", contentType: "image/png", imageData: png(4, 4, [200, 0, 0, 255]).toString("base64") }] }] });
    if (p.startsWith(root + "/Topo/MapServer/tile/") || p === root + "/Roads/MapServer/export" || p.startsWith("/xyz/")) return image();
    if (p === "/wms") return q("request") === "GetCapabilities" || q("REQUEST") === "GetCapabilities" ? send(200, "text/xml", WMS_CAPS(base)) : image();
    if (p === "/ogc/collections") return json({ collections: [{ id: "wells", title: "Wells (OGC)", itemType: "feature", links: [{ rel: "items", type: "application/geo+json", href: base + "/ogc/collections/wells/items" }] }] });
    if (p === "/ogc/collections/wells/items") {
      const start = Number(q("start") || 0);
      const page = WELLS.slice(start, start + 3);
      const next = start + 3 < WELLS.length ? [{ rel: "next", type: "application/geo+json", href: `${base}/ogc/collections/wells/items?f=json&start=${start + 3}` }] : [];
      return send(200, "application/geo+json", JSON.stringify({ type: "FeatureCollection", features: page, links: next }));
    }
    send(404, "text/plain", "not found");
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ origin: base, requests, close: () => server.close() })));
}
