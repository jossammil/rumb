// Which coordinate system a GeoTIFF uses, and the proj4 definition that places
// it. Longitude/latitude (EPSG:4326, NAD83 4269, ETRS89 4258) and Web
// Mercator need none; UTM zones are written out; the other projections rumb
// knows come from the export list (data/crs-wkt.json). Pure:
// tests/raster.test.js.
import CRS_WKT from "../data/crs-wkt.json" with { type: "json" };

/** Codes drawn as plain longitude and latitude (datum shifts under a metre or two are ignored). */
export const GEOGRAPHIC = new Set([4326, 4269, 4258, 4283, 4617]);

/** The EPSG code from a GeoTIFF's geokeys, or null when it is user-defined or missing. */
export function epsgOf(keys = {}) {
  const projected = keys.ProjectedCSTypeGeoKey,
    geographic = keys.GeographicTypeGeoKey;
  if (keys.GTModelTypeGeoKey === 1 || (projected && projected !== 32767)) return projected && projected !== 32767 ? projected : null;
  if (geographic && geographic !== 32767) return geographic;
  return null;
}

/**
 * The proj4 definition for an EPSG code: "longlat" for the geographic
 * codes, "mercator" for 3857, a proj string or WKT for the rest, or null when
 * rumb does not know the code.
 */
export function definition(code) {
  code = Number(code);
  if (GEOGRAPHIC.has(code)) return "longlat";
  if (code === 3857 || code === 900913 || code === 102100) return "mercator";
  // UTM: WGS 84 north 326zz and south 327zz; NAD83 269zz (zones 1–23).
  if (code > 32600 && code <= 32660) return `+proj=utm +zone=${code - 32600} +datum=WGS84 +units=m +no_defs`;
  if (code > 32700 && code <= 32760) return `+proj=utm +zone=${code - 32700} +south +datum=WGS84 +units=m +no_defs`;
  if (code > 26900 && code <= 26923) return `+proj=utm +zone=${code - 26900} +datum=NAD83 +units=m +no_defs`;
  return CRS_WKT["EPSG:" + code]?.ogc || null;
}

/** A label for a code ("EPSG:26915 · NAD83 / UTM zone 15N" when the export list names it). */
export function crsLabel(code) {
  if (!code) return "unknown";
  const name = CRS_WKT["EPSG:" + code]?.name;
  return "EPSG:" + code + (name ? " · " + name : "");
}
