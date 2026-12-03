// WMS (1.3.0, and 1.1.1 servers): the layers a GetCapabilities document
// lists, and the GetMap URL MapLibre fills in for each tile in Web Mercator.
// Pure (tests/web.test.js).

import { children, child, descendants, parseXML, path, textAt } from "./xml.js";
import { bboxTemplate, withParams } from "./urls.js";

/** The GetCapabilities URL for a WMS address. */
export const capabilitiesURL = (href) => withParams(href, { service: "WMS", request: "GetCapabilities" });

const MERCATOR = ["EPSG:3857", "EPSG:900913", "EPSG:102100", "EPSG:102113"];

/**
 * { version, title, getMap, formats, layers: [{ name, title, abstract,
 * mercator, legend, bbox, depth }] } from capabilities text. Layers inherit
 * their parents' coordinate systems, as the standard says; only named layers
 * can be drawn, and only those offering Web Mercator are marked `mercator`.
 */
export function parseCapabilities(text, href) {
  const doc = parseXML(text);
  if (doc.name === "ServiceExceptionReport") throw new Error("The WMS server said: " + textAt(doc, "ServiceException"));
  if (!/WMS_Capabilities|WMT_MS_Capabilities/.test(doc.name)) throw new Error("This is not a WMS capabilities document.");
  const version = doc.attrs.version || "1.3.0";
  const capability = child(doc, "Capability");
  const getMapEl = path(capability, "Request/GetMap");
  const resource = descendants(getMapEl, "OnlineResource")[0];
  const getMap = resource?.attrs.href || href;
  const formats = children(getMapEl, "Format").map((f) => f.text.trim());
  const layers = [];
  const walk = (el, inherited, depth) => {
    const crs = [...inherited, ...[...children(el, "CRS"), ...children(el, "SRS")].flatMap((c) => c.text.trim().split(/\s+/))];
    const name = textAt(el, "Name");
    const box = children(el, "EX_GeographicBoundingBox")[0];
    const latlon = children(el, "LatLonBoundingBox")[0];
    const bbox = box
      ? ["westBoundLongitude", "southBoundLatitude", "eastBoundLongitude", "northBoundLatitude"].map((k) => Number(textAt(box, k)))
      : latlon
        ? ["minx", "miny", "maxx", "maxy"].map((k) => Number(latlon.attrs[k]))
        : null;
    const legendEl = descendants(child(el, "Style"), "LegendURL")[0];
    layers.push({
      name: name || null,
      title: textAt(el, "Title") || name,
      abstract: textAt(el, "Abstract"),
      mercator: crs.some((c) => MERCATOR.includes(c.toUpperCase())),
      legend: legendEl ? descendants(legendEl, "OnlineResource")[0]?.attrs.href || null : null,
      bbox: bbox?.every(Number.isFinite) ? bbox : null,
      depth,
    });
    for (const c of children(el, "Layer")) walk(c, crs, depth + 1);
  };
  for (const top of children(capability, "Layer")) walk(top, [], 0);
  return { version, title: textAt(doc, "Service/Title") || "WMS", getMap, formats, layers };
}

/** The image format to ask for: PNG with transparency where offered. */
export function pickFormat(formats) {
  for (const f of ["image/png", "image/png32", "image/png24", "image/png8", "image/gif", "image/jpeg"]) if (formats.includes(f)) return f;
  return formats.find((f) => f.startsWith("image/")) || "image/png";
}

/** The raster source for some layers of a WMS service, in 256-pixel tiles. */
export function rasterSource(caps, layerNames, { format = pickFormat(caps.formats), attribution } = {}) {
  const v13 = caps.version.startsWith("1.3");
  // A GetMap address may already carry parameters (a map= of MapServer, say).
  const tiles = bboxTemplate(
    withParams(caps.getMap, {
      service: "WMS",
      request: "GetMap",
      version: caps.version,
      layers: layerNames.join(","),
      styles: "",
      format,
      transparent: "TRUE",
      [v13 ? "crs" : "srs"]: "EPSG:3857",
      bbox: "{bbox-epsg-3857}",
      width: 256,
      height: 256,
    }),
  );
  return { type: "raster", tileSize: 256, tiles: [tiles], ...(attribution && { attribution }) };
}

/** The GetLegendGraphic URL for a layer (when its style names none). */
export const legendGraphicURL = (caps, name) =>
  withParams(caps.getMap, { service: "WMS", request: "GetLegendGraphic", version: caps.version, layer: name, format: "image/png", sld_version: "1.1.0" });
