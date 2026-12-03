// ArcGIS REST services: what an address names (a services root, a folder, a
// MapServer, FeatureServer or ImageServer, or one layer), what its JSON
// lists, the image and tile URLs MapLibre draws from, and feature queries
// paged until the server has sent everything. Pure: network access is passed
// in (`get(url) → JSON`), so tests/web.test.js runs on saved responses.

import { bboxTemplate, withParams } from "./urls.js";

const SERVICE_TYPES = ["MapServer", "FeatureServer", "ImageServer"];
const TYPE_RE = /^(MapServer|FeatureServer|ImageServer|GPServer|GeocodeServer|GeometryServer|VectorTileServer|SceneServer|NAServer|GeoDataServer|GlobeServer|MobileServer|SchematicsServer|StreamServer)$/i;

/**
 * The parts of an ArcGIS REST address: { root (…/rest/services), folder,
 * name (with its folder, as the server names it), type, layer (a number or
 * null), service (the service URL), url (the address itself) }.
 */
export function arcgisParts(href) {
  const url = new URL(href);
  url.search = "";
  url.hash = "";
  const m = url.pathname.match(/^(.*?\/rest\/services)(\/.*)?$/i);
  if (!m) throw new Error("This is not an ArcGIS REST address (it has no /rest/services).");
  const root = url.origin + m[1];
  const segments = (m[2] || "").split("/").filter(Boolean).map(decodeURIComponent);
  const at = segments.findIndex((s) => TYPE_RE.test(s));
  if (at < 0) return { root, folder: segments.join("/") || null, name: null, type: null, layer: null, service: null, url: root + (segments.length ? "/" + segments.join("/") : "") };
  const name = segments.slice(0, at).join("/");
  const type = SERVICE_TYPES.find((t) => t.toLowerCase() === segments[at].toLowerCase()) || segments[at];
  const layer = /^\d+$/.test(segments[at + 1] || "") ? Number(segments[at + 1]) : null;
  const service = root + "/" + name + "/" + type;
  return { root, folder: segments.slice(0, at - 1).join("/") || null, name, type, layer, service, url: service + (layer != null ? "/" + layer : "") };
}

/** Throws the error an ArcGIS server reports inside a 200 response. */
export function checkError(json) {
  const e = json?.error;
  if (!e) return json;
  const details = (e.details || []).filter((d) => d && d !== e.message).join(" ");
  const error = new Error("The ArcGIS server said: " + (e.message || "error " + e.code) + (details ? " (" + details + ")" : ""));
  error.code = e.code;
  throw error;
}

/** rumb's geometry kind for an Esri geometry type. */
export function geometryKind(type) {
  if (/Point|Multipoint/i.test(type || "")) return "point";
  if (/Polyline/i.test(type || "")) return "line";
  if (/Polygon|Envelope/i.test(type || "")) return "polygon";
  return null;
}

const WEB_MERCATOR = new Set([3857, 102100, 102113, 900913]);
const isWebMercator = (sr) => WEB_MERCATOR.has(sr?.latestWkid) || WEB_MERCATOR.has(sr?.wkid);
/** Resolution of level 0 of the Web Mercator tile grid, in meters per pixel. */
const LEVEL0 = 156543.03392800014;

/**
 * Whether a cached service's tiles line up with MapLibre's: Web Mercator,
 * 256-pixel tiles from the standard origin, each level half the last.
 * Returns { minzoom, maxzoom } or null.
 */
export function webMercatorTiles(tileInfo) {
  if (!tileInfo || !isWebMercator(tileInfo.spatialReference)) return null;
  if (tileInfo.rows !== 256 || tileInfo.cols !== 256) return null;
  if (Math.abs((tileInfo.origin?.x ?? 0) + 20037508.342787) > 1 || Math.abs((tileInfo.origin?.y ?? 0) - 20037508.342787) > 1) return null;
  const lods = tileInfo.lods || [];
  if (!lods.length || lods.some((l) => Math.abs(l.resolution * 2 ** l.level - LEVEL0) / LEVEL0 > 1e-6)) return null;
  return { minzoom: Math.min(...lods.map((l) => l.level)), maxzoom: Math.max(...lods.map((l) => l.level)) };
}

/**
 * What an ArcGIS response describes, for the Browser panel:
 *   { kind: "folder", folders: [{ name, url }], services: [{ name, title, type, url }] }
 *   { kind: "service", type, title, cached, layers: [{ id, name, parent, group, geometry, url }], copyright }
 *   { kind: "image", title, bands, copyright }
 *   { kind: "layer", id, name, geometry, maxRecords, paging, geojson, fields, copyright }
 * Service types rumb cannot draw are left out of folders.
 */
export function describe(json, href) {
  checkError(json);
  const parts = arcgisParts(href);
  if (!parts.type) {
    const base = parts.root;
    return {
      kind: "folder",
      title: parts.folder || "Services",
      folders: (json.folders || []).map((f) => ({ name: f.split("/").pop(), url: base + "/" + f })),
      services: (json.services || [])
        .filter((s) => SERVICE_TYPES.includes(s.type))
        .map((s) => ({ name: s.name, title: s.name.split("/").pop().replaceAll("_", " "), type: s.type, url: base + "/" + s.name + "/" + s.type })),
    };
  }
  const copyright = (json.copyrightText || "").trim();
  if (parts.layer != null || json.type === "Feature Layer" || json.type === "Raster Layer" || json.type === "Group Layer" || json.type === "Table") {
    const queryFormats = String(json.supportedQueryFormats || "").toLowerCase();
    return {
      kind: "layer",
      id: json.id ?? parts.layer,
      name: json.name,
      type: json.type,
      geometry: geometryKind(json.geometryType),
      maxRecords: json.maxRecordCount || 1000,
      paging: !!json.advancedQueryCapabilities?.supportsPagination,
      geojson: queryFormats.includes("geojson"),
      fields: (json.fields || []).map((f) => ({ name: f.name, alias: f.alias || f.name, type: f.type })),
      copyright,
      url: parts.url,
    };
  }
  if (parts.type === "ImageServer")
    return { kind: "image", title: json.name || parts.name, bands: json.bandCount || 1, copyright, url: parts.service };
  const tiles = json.singleFusedMapCache ? webMercatorTiles(json.tileInfo) : null;
  const layers = (json.layers || []).map((l) => ({
    id: l.id,
    name: l.name,
    parent: l.parentLayerId ?? -1,
    group: !!l.subLayerIds?.length,
    geometry: geometryKind(l.geometryType),
    visible: l.defaultVisibility !== false,
    minScale: l.minScale || 0,
    maxScale: l.maxScale || 0,
    url: parts.service + "/" + l.id,
  }));
  return {
    kind: "service",
    type: parts.type,
    title: json.documentInfo?.Title || json.mapName || parts.name.split("/").pop().replaceAll("_", " "),
    name: parts.name,
    cached: tiles,
    layers,
    copyright,
    url: parts.service,
  };
}

/**
 * The raster source MapLibre draws a service with: a cached MapServer's own
 * tiles when they line up and the whole service is wanted, otherwise images
 * the server draws for each 512-pixel tile (`export`, or `exportImage` for an
 * ImageServer). `layers`: the MapServer layer ids to show (all when empty).
 */
export function rasterSource(info, { layers = [] } = {}) {
  const attribution = info.copyright || undefined;
  if (info.kind === "image")
    return {
      type: "raster",
      tileSize: 512,
      attribution,
      tiles: [
        bboxTemplate(
          withParams(info.url + "/exportImage", {
            bbox: "{bbox-epsg-3857}",
            bboxSR: 3857,
            imageSR: 3857,
            size: "512,512",
            format: "png",
            transparent: true,
            f: "image",
          }),
        ),
      ],
    };
  if (info.cached && !layers.length)
    return { type: "raster", tileSize: 256, attribution, minzoom: info.cached.minzoom, maxzoom: info.cached.maxzoom, tiles: [info.url + "/tile/{z}/{y}/{x}"] };
  return {
    type: "raster",
    tileSize: 512,
    attribution,
    tiles: [
      bboxTemplate(
        withParams(info.url + "/export", {
          bbox: "{bbox-epsg-3857}",
          bboxSR: 3857,
          imageSR: 3857,
          size: "512,512",
          dpi: 96,
          format: "png32",
          transparent: true,
          ...(layers.length && { layers: "show:" + layers.join(",") }),
          f: "image",
        }),
      ),
    ],
  };
}

/** The legend URL of a MapServer or ImageServer. */
export const legendURL = (serviceUrl) => withParams(serviceUrl + "/legend", { f: "json" });

/** Legend rows from a /legend response: [{ layer, layerName, label, src }], for some layer ids or all. */
export function legendItems(json, layerIds = []) {
  checkError(json);
  const want = new Set(layerIds.map(Number));
  const out = [];
  for (const l of json.layers || []) {
    if (want.size && !want.has(l.layerId)) continue;
    for (const item of l.legend || [])
      out.push({
        layer: l.layerId,
        layerName: l.layerName,
        label: item.label || l.layerName,
        src: item.imageData ? "data:" + (item.contentType || "image/png") + ";base64," + item.imageData : item.url,
      });
  }
  return out;
}

/**
 * A feature query URL. `bbox` [west, south, east, north] in degrees limits it
 * to a view; `offset`/`count` page; `ids` asks for some object ids.
 */
export function queryURL(layerUrl, { where = "1=1", bbox = null, offset = null, count = null, ids = null, idsOnly = false, format = "geojson", outFields = "*", simplify = null } = {}) {
  return withParams(layerUrl + "/query", {
    where: ids ? null : where,
    objectIds: ids ? ids.join(",") : null,
    outFields: idsOnly ? null : outFields,
    returnGeometry: idsOnly ? false : true,
    returnIdsOnly: idsOnly || null,
    outSR: idsOnly ? null : 4326,
    ...(bbox && {
      geometry: bbox.map((v) => +v.toFixed(6)).join(","),
      geometryType: "esriGeometryEnvelope",
      inSR: 4326,
      spatialRel: "esriSpatialRelIntersects",
    }),
    // Shapes simplified to a pixel of the view (degrees), and coordinates to match.
    maxAllowableOffset: simplify && !idsOnly ? +simplify.toPrecision(2) : null,
    geometryPrecision: simplify && !idsOnly ? Math.min(8, Math.max(3, Math.ceil(-Math.log10(simplify)) + 1)) : null,
    resultOffset: offset,
    resultRecordCount: count,
    f: idsOnly ? "json" : format,
  });
}

/** Whether a query response stopped at the server's limit with more to send. */
export const moreToCome = (json) => !!(json?.exceededTransferLimit || json?.properties?.exceededTransferLimit);

// Esri JSON geometry → GeoJSON (for servers without f=geojson). Rings: Esri
// draws outer rings clockwise and holes counter-clockwise.
const signedArea = (ring) => {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[i][0] - ring[j][0]) * (ring[i][1] + ring[j][1]); // positive when clockwise
  return a / 2;
};
const inside = ([x, y], ring) => {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i],
      [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
};
const xy = (p) => [p[0], p[1]];
export function esriGeometry(g) {
  if (!g) return null;
  if (Number.isFinite(g.x) && Number.isFinite(g.y)) return { type: "Point", coordinates: [g.x, g.y] };
  if (g.points) return { type: "MultiPoint", coordinates: g.points.map(xy) };
  if (g.paths) return g.paths.length === 1 ? { type: "LineString", coordinates: g.paths[0].map(xy) } : { type: "MultiLineString", coordinates: g.paths.map((p) => p.map(xy)) };
  if (g.rings) {
    const outers = [],
      holes = [];
    for (const r of g.rings.map((r) => r.map(xy))) (signedArea(r) > 0 ? outers : holes).push(r);
    // GeoJSON wants outer rings counter-clockwise and holes clockwise (RFC 7946).
    const polys = outers.map((r) => [r.slice().reverse()]);
    for (const h of holes) {
      const home = polys.find((p) => inside(h[0], p[0]));
      if (home) home.push(h.slice().reverse());
      else polys.push([h]); // a counter-clockwise ring on its own is an outer ring drawn the other way
    }
    return polys.length === 1 ? { type: "Polygon", coordinates: polys[0] } : { type: "MultiPolygon", coordinates: polys };
  }
  return null;
}
/** An Esri JSON query response as GeoJSON features. */
export const esriFeatures = (json) =>
  (json.features || []).map((f) => ({ type: "Feature", properties: { ...f.attributes }, geometry: esriGeometry(f.geometry) }));

/**
 * Every feature a query matches, paged: by resultOffset where the layer
 * supports it, otherwise by object ids in batches. `get(url)` fetches JSON;
 * `limit` stops early (the result says so); `onPage(count)` reports progress.
 * Resolves to { features, truncated }.
 */
export async function queryAll(get, info, { where = "1=1", bbox = null, limit = 50000, simplify = null, onPage = () => {}, signal } = {}) {
  const count = Math.max(1, Math.min(info.maxRecords || 1000, 2000));
  const format = info.geojson ? "geojson" : "json";
  const read = (json) => (format === "geojson" ? json.features || [] : esriFeatures(json));
  const features = [];
  const stopped = () => signal?.aborted;
  if (info.paging) {
    for (let offset = 0; ; offset += count) {
      const json = checkError(await get(queryURL(info.url, { where, bbox, offset, count, format, simplify })));
      if (stopped()) break;
      const page = read(json);
      features.push(...page);
      onPage(features.length);
      if (features.length >= limit) return { features: features.slice(0, limit), truncated: true };
      if (!page.length || !moreToCome(json)) break;
    }
    return { features, truncated: false };
  }
  // No paging: ask for the ids, then the features a batch at a time.
  const first = checkError(await get(queryURL(info.url, { where, bbox, count, format, simplify })));
  if (!moreToCome(first)) return { features: read(first), truncated: false };
  const idsJson = checkError(await get(queryURL(info.url, { where, bbox, idsOnly: true })));
  const ids = (idsJson.objectIds || []).sort((a, b) => a - b);
  const truncated = ids.length > limit;
  for (let i = 0; i < Math.min(ids.length, limit) && !stopped(); i += count) {
    const json = checkError(await get(queryURL(info.url, { ids: ids.slice(i, Math.min(i + count, limit)), format, simplify })));
    features.push(...read(json));
    onPage(features.length);
  }
  return { features, truncated };
}
