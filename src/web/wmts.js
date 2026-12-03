// WMTS: the layers a capabilities document lists and, for those offered in
// a Web Mercator tile matrix set that lines up with MapLibre's (Google Maps
// compatible), a tile URL template. Other matrix sets cannot be drawn
// without reprojecting tiles, so they are listed as unavailable. Pure.

import { children, child, descendants, parseXML, textAt } from "./xml.js";
import { withParams } from "./urls.js";

/** The capabilities URL for a WMTS address (a REST WMTSCapabilities.xml is used as it is). */
export const capabilitiesURL = (href) =>
  /WMTSCapabilities\.xml$/i.test(new URL(href).pathname) ? href : withParams(href, { service: "WMTS", request: "GetCapabilities" });

const LEVEL0_SCALE = 559082264.0287178; // Google Maps compatible, zoom 0
const isMercatorCRS = (crs) => /[:/](3857|900913|102100)$/.test((crs || "").trim());

/** Whether a TileMatrixSet element is Web Mercator with 256-pixel tiles at the standard scales: { minzoom, maxzoom } or null. */
function mercatorSet(set) {
  const id = textAt(set, "Identifier");
  if (!isMercatorCRS(textAt(set, "SupportedCRS")) && !/GoogleMapsCompatible/i.test(textAt(set, "WellKnownScaleSet") + id)) return null;
  const levels = [];
  for (const m of children(set, "TileMatrix")) {
    const scale = Number(textAt(m, "ScaleDenominator"));
    const zoom = Math.round(Math.log2(LEVEL0_SCALE / scale));
    if (Math.abs(scale * 2 ** zoom - LEVEL0_SCALE) / LEVEL0_SCALE > 1e-3) return null;
    if (Number(textAt(m, "TileWidth")) !== 256 || Number(textAt(m, "TileHeight")) !== 256) return null;
    levels.push({ zoom, id: textAt(m, "Identifier") });
  }
  if (!levels.length) return null;
  // Each matrix's identifier must be its zoom, for a {z} template.
  if (levels.some((l) => String(l.zoom) !== l.id && !l.id.endsWith(":" + l.zoom))) return null;
  const wellKnown = /GoogleMapsCompatible/i.test(textAt(set, "WellKnownScaleSet") + id);
  return { id, wellKnown, minzoom: Math.min(...levels.map((l) => l.zoom)), maxzoom: Math.max(...levels.map((l) => l.zoom)), prefix: levels[0].id.includes(":") ? levels[0].id.slice(0, levels[0].id.lastIndexOf(":") + 1) : "" };
}

/**
 * { title, layers: [{ id, title, abstract, format, style, set (null when no
 * matrix set lines up), template, legend }] } from capabilities text.
 */
export function parseCapabilities(text, href) {
  const doc = parseXML(text);
  if (doc.name === "ExceptionReport") throw new Error("The WMTS server said: " + textAt(doc, "Exception/ExceptionText"));
  if (doc.name !== "Capabilities") throw new Error("This is not a WMTS capabilities document.");
  const contents = child(doc, "Contents");
  const sets = new Map(children(contents, "TileMatrixSet").map((s) => [textAt(s, "Identifier"), mercatorSet(s)]));
  // A KVP GetTile address, for servers without REST templates.
  const getOp = descendants(child(doc, "OperationsMetadata"), "Operation").find((o) => o.attrs.name === "GetTile");
  const getTile = getOp ? descendants(getOp, "Get")[0]?.attrs.href || null : null;
  const layers = children(contents, "Layer").map((l) => {
    const id = textAt(l, "Identifier");
    const formats = children(l, "Format").map((f) => f.text.trim());
    const styleEl = children(l, "Style").find((s) => s.attrs.isDefault === "true") || child(l, "Style");
    const style = textAt(styleEl, "Identifier") || "default";
    const linked = children(l, "TileMatrixSetLink").map((k) => textAt(k, "TileMatrixSet"));
    // The Google Maps compatible set first, when a layer links to several that line up.
    const setId = linked.filter((s) => sets.get(s)).sort((a, b) => sets.get(b).wellKnown - sets.get(a).wellKnown)[0];
    const set = setId ? sets.get(setId) : null;
    const resource = children(l, "ResourceURL").find((r) => r.attrs.resourceType === "tile");
    const format = resource?.attrs.format || formats.find((f) => /png/.test(f)) || formats[0] || "image/png";
    let template = null;
    if (set && resource)
      template = resource.attrs.template
        .replace(/\{Style\}/gi, style)
        .replace(/\{TileMatrixSet\}/gi, set.id)
        .replace(/\{TileMatrix\}/gi, set.prefix + "{z}")
        .replace(/\{TileRow\}/gi, "{y}")
        .replace(/\{TileCol\}/gi, "{x}");
    else if (set && getTile)
      template = withParams(getTile, {
        service: "WMTS",
        request: "GetTile",
        version: "1.0.0",
        layer: id,
        style,
        format,
        tileMatrixSet: set.id,
        tileMatrix: "__Z__",
        tileRow: "__Y__",
        tileCol: "__X__",
      })
        .replace("__Z__", set.prefix + "{z}")
        .replace("__Y__", "{y}")
        .replace("__X__", "{x}");
    const legend = descendants(styleEl, "LegendURL")[0]?.attrs.href || null;
    return { id, title: textAt(l, "Title") || id, abstract: textAt(l, "Abstract"), format, style, set, template, legend };
  });
  return { title: textAt(doc, "ServiceIdentification/Title") || "WMTS", layers, href };
}

/** The raster source for a WMTS layer that has a template. */
export function rasterSource(layer, { attribution } = {}) {
  if (!layer.template) throw new Error("This layer is not offered in Web Mercator tiles, so rumb cannot draw it.");
  return { type: "raster", tileSize: 256, minzoom: layer.set.minzoom, maxzoom: layer.set.maxzoom, tiles: [layer.template], ...(attribution && { attribution }) };
}
