// What a pasted web address is: an ArcGIS REST endpoint, a WMS or WMTS
// service, an XYZ tile template, an OGC API, or a data file the import path
// reads. Pure (tests/web.test.js); the Browser panel asks the server only
// when the address alone cannot tell.

const FILE_TYPES = /\.(geojson|json|csv|tsv|parquet|geoparquet|fgb|pmtiles|kml|kmz|gpx|zip|gpkg|xlsx)$/i;

/** A URL object for text a person pasted (https:// added when the scheme is missing), or null. */
export function toURL(text) {
  const s = String(text || "").trim();
  if (!s) return null;
  try {
    const url = new URL(/^[a-z][\w+.-]*:\/\//i.test(s) ? s : "https://" + s);
    return /^https?:$/.test(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

/** A query parameter read without regard to case (WMS servers differ). */
export function param(url, name) {
  for (const [k, v] of url.searchParams) if (k.toLowerCase() === name.toLowerCase()) return v;
  return null;
}

/**
 * { kind, url } for an address: kind "arcgis", "wms", "wmts", "xyz",
 * "ogcapi", "geotiff" (read by range requests), "file" or "unknown" (the
 * panel then asks the server). `url` is
 * the address normalized for that kind (an ArcGIS URL without its query).
 */
export function classify(text) {
  const raw = String(text || "").trim();
  if (/\{z\}/i.test(raw) && /\{x\}/i.test(raw) && /\{-?y\}/i.test(raw)) return { kind: "xyz", url: raw };
  const url = toURL(raw);
  if (!url) return { kind: "invalid", url: null };
  const path = url.pathname;
  const service = (param(url, "service") || "").toUpperCase();
  if (/\/rest\/services(\/|$)/i.test(path) && !/\/WMTS(\/|$)/i.test(path)) {
    url.search = "";
    return { kind: "arcgis", url: url.href.replace(/\/+$/, "") };
  }
  if (service === "WMTS" || /WMTSCapabilities\.xml$/i.test(path) || /\/WMTS(\/|$)/i.test(path)) return { kind: "wmts", url: url.href };
  if (service === "WMS" || /\/WMSServer$/i.test(path) || /\/wms$/i.test(path)) return { kind: "wms", url: url.href };
  if (/\/collections(\/[^/]+)?\/?$/.test(path) || /\/ogcapi\//i.test(path)) return { kind: "ogcapi", url: url.href };
  if (/\.tiff?$/i.test(path)) return { kind: "geotiff", url: url.href };
  if (FILE_TYPES.test(path)) return { kind: "file", url: url.href };
  return { kind: "unknown", url: url.href };
}

/** The address with query parameters set (others kept; a name matched without case). */
export function withParams(href, params) {
  const url = new URL(href);
  for (const [name, value] of Object.entries(params)) {
    for (const key of [...url.searchParams.keys()]) if (key.toLowerCase() === name.toLowerCase()) url.searchParams.delete(key);
    if (value != null) url.searchParams.set(name, String(value));
  }
  return url.href;
}

/**
 * A URL that MapLibre fills in per tile: query parameters are encoded except
 * the `{bbox-epsg-3857}` placeholder, which must reach MapLibre as it is.
 */
export const bboxTemplate = (href) => href.replace(/%7Bbbox-epsg-3857%7D/gi, "{bbox-epsg-3857}");

/** The server's name for a person ("basemap.nationalmap.gov"). */
export const hostOf = (href) => {
  try {
    return new URL(href).host;
  } catch {
    return "";
  }
};

/**
 * What a failed request to another site most likely means. A browser hides
 * the reason a server refused (CORS), so a TypeError from fetch says the
 * server did not allow pages from other sites to read it, or could not be reached.
 */
export function fetchFailure(error, href) {
  const host = hostOf(href) || "the server";
  if (error?.name === "AbortError") return "The request to " + host + " was stopped.";
  if (error instanceof TypeError || /Failed to fetch|Load failed|NetworkError/i.test(error?.message || ""))
    return (
      host +
      " could not be reached from this page. Either it is offline, or it does not let web pages on other sites read its data (CORS). rumb has no server of its own to ask for you: download the data from the service's own site and import the file instead."
    );
  return error?.message || String(error);
}
