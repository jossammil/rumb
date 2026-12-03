// Layers from web services, as the project keeps them: a query layer
// (state.layers) whose `web` says where its pictures or features come from.
//   raster: { service, url, title, raster: { tiles, tileSize, minzoom,
//             maxzoom, attribution }, legend, bbox, basemap }
//   vector, following the view: { service, url, title, mode: "view",
//             query: { kind: "arcgis", url, maxRecords, paging, geojson, where }
//                  | { kind: "ogcapi", items }, geometry, bbox }
// A downloaded layer is an ordinary import. Specs that arrive in a link or a
// project are checked here before the map asks any server for anything.
// Pure (tests/web.test.js).

/** How each kind of service is named for a person. */
export const SERVICE_NAMES = {
  "arcgis-map": "ArcGIS MapServer",
  "arcgis-image": "ArcGIS ImageServer",
  "arcgis-feature": "ArcGIS feature layer",
  wms: "WMS",
  wmts: "WMTS",
  xyz: "XYZ tiles",
  ogcapi: "OGC API – Features",
};

const httpURL = (s) => typeof s === "string" && s.length < 4000 && /^https?:\/\/[^\s"'<>]+$/i.test(s);
const tileURL = (s) => httpURL(s.replace(/\{(z|x|y|-y|bbox-epsg-3857)\}/g, "0"));
const num = (v, lo, hi) => (Number.isFinite(v) && v >= lo && v <= hi ? v : undefined);
const text = (s, max = 300) => (typeof s === "string" ? s.slice(0, max) : "");

/** A short stable id for a web layer, from what it draws. */
export function webLayerId(key) {
  let h = 2166136261;
  for (const c of String(key)) h = Math.imul(h ^ c.codePointAt(0), 16777619);
  return "web-" + (h >>> 0).toString(36);
}

/** The host a layer's requests go to ("basemap.nationalmap.gov"). */
export function hostOf(web) {
  try {
    return new URL(web.raster?.tiles?.[0]?.replace(/\{[^}]+\}/g, "0") || web.url).host;
  } catch {
    return "";
  }
}

/** A web spec made safe (http(s) addresses only, known fields), or null. */
export function normalizeWeb(web) {
  if (!web || typeof web !== "object" || !SERVICE_NAMES[web.service] || !httpURL(web.url)) return null;
  const out = { service: web.service, url: web.url, title: text(web.title) };
  if (Array.isArray(web.bbox) && web.bbox.length === 4 && web.bbox.every((v) => Number.isFinite(v))) out.bbox = web.bbox.slice();
  if (web.raster) {
    const r = web.raster;
    const tiles = (Array.isArray(r.tiles) ? r.tiles : []).filter((t) => typeof t === "string" && tileURL(t)).slice(0, 4);
    if (!tiles.length) return null;
    out.raster = { tiles, tileSize: r.tileSize === 512 ? 512 : 256 };
    const minzoom = num(r.minzoom, 0, 24),
      maxzoom = num(r.maxzoom, 0, 24);
    if (minzoom !== undefined) out.raster.minzoom = minzoom;
    if (maxzoom !== undefined) out.raster.maxzoom = maxzoom;
    if (r.attribution) out.raster.attribution = text(r.attribution, 500);
    if (Array.isArray(web.legend))
      out.legend = web.legend
        .filter((x) => x && (typeof x.src !== "string" || /^data:image\/(png|gif|jpeg|svg\+xml);base64,[\w+/=]+$/.test(x.src) || httpURL(x.src)))
        .slice(0, 60)
        .map((x) => ({ label: text(x.label, 120), ...(typeof x.src === "string" && { src: x.src }) }));
    if (web.basemap) out.basemap = true;
    return out;
  }
  if (web.mode !== "view" || !web.query) return null;
  const q = web.query;
  if (q.kind === "arcgis" && httpURL(q.url))
    out.query = {
      kind: "arcgis",
      url: q.url,
      maxRecords: num(q.maxRecords, 1, 100000) ?? 1000,
      paging: !!q.paging,
      geojson: !!q.geojson,
      where: text(q.where, 2000) || "1=1",
    };
  else if (q.kind === "ogcapi" && httpURL(q.items)) out.query = { kind: "ogcapi", items: q.items };
  else return null;
  out.mode = "view";
  out.geometry = ["point", "line", "polygon"].includes(web.geometry) ? web.geometry : null;
  return out;
}

/** A project layer for a web service (its features, if any, arrive later). */
export function webLayer(name, web) {
  const spec = normalizeWeb(web);
  if (!spec) throw new Error("rumb cannot use this service's address.");
  const key = spec.raster ? spec.raster.tiles[0] : spec.query.url || spec.query.items + (spec.query.where || "");
  return {
    id: webLayerId(key),
    name: text(name, 120) || spec.title || SERVICE_NAMES[spec.service],
    collection: { type: "FeatureCollection", features: [] },
    web: spec,
    source: SERVICE_NAMES[spec.service] + " · " + hostOf(spec),
  };
}

/** Whether a layer is pictures from a server (no features of its own). */
export const isRaster = (l) => !!l?.web?.raster;
/** Whether a layer's features follow the map view. */
export const isLive = (l) => l?.web?.mode === "view";

/**
 * Feature ids for features from a server: its own id or object id, so a
 * feature keeps its id when the view moves and it is fetched again.
 */
export function withIds(features) {
  const used = new Set();
  return features.map((f, i) => {
    const p = f.properties || {};
    let id = f.id ?? p.OBJECTID ?? p.objectid ?? p.FID ?? p.fid ?? p.id ?? "f" + i;
    id = String(id);
    if (used.has(id)) id += "~" + i;
    used.add(id);
    return { ...f, id, properties: { ...p } };
  });
}

/**
 * Public services offered in the Browser panel. Nothing is asked of them
 * until a person opens one.
 */
export const PRESETS = [
  {
    group: "USGS National Map",
    items: [
      { name: "USGS Topo", url: "https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer", basemap: true },
      { name: "USGS Imagery", url: "https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer", basemap: true },
      { name: "USGS Shaded Relief", url: "https://basemap.nationalmap.gov/arcgis/rest/services/USGSShadedReliefOnly/MapServer", basemap: true },
      { name: "USGS Hydrography", url: "https://basemap.nationalmap.gov/arcgis/rest/services/USGSHydroCached/MapServer" },
      { name: "National Hydrography Dataset", url: "https://hydro.nationalmap.gov/arcgis/rest/services/nhd/MapServer" },
    ],
  },
  {
    group: "Census Bureau",
    items: [
      { name: "TIGERweb: states and counties", url: "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/State_County/MapServer" },
      { name: "TIGERweb: tracts and block groups", url: "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Tracts_Blocks/MapServer" },
      { name: "TIGERweb: places", url: "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Places_CouSub_ConCity_SubMCD/MapServer" },
    ],
  },
  {
    group: "NOAA",
    items: [
      { name: "Weather watches, warnings and advisories", url: "https://mapservices.weather.noaa.gov/eventdriven/rest/services/WWA/watch_warn_adv/MapServer" },
      { name: "Radar rainfall estimates (MRMS)", url: "https://mapservices.weather.noaa.gov/raster/rest/services/obs/mrms_qpe/ImageServer" },
      { name: "nowCOAST (WMS)", url: "https://nowcoast.noaa.gov/geoserver/ows?service=WMS&request=GetCapabilities" },
    ],
  },
  {
    group: "USGS Water Data",
    items: [{ name: "Water Data (OGC API)", url: "https://api.waterdata.usgs.gov/ogcapi/v0/collections" }],
  },
];
