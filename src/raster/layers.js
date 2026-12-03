// Raster layers from GeoTIFF files and cloud-optimized GeoTIFF URLs, as the
// project keeps them: a layer whose `raster` says where the pixels are, what
// the file holds (size, bands, CRS, extent, band statistics) and how it is
// drawn (`style`). The file itself travels beside the state (app.rasterFiles,
// autosave and .rumb projects); a URL is read by range requests. Pure:
// tests/raster.test.js.

/** Extensions read as rasters. */
export const RASTER_EXTENSIONS = ["tif", "tiff"];

/** Colour ramps for single-band rasters, low to high. */
export const RAMPS = {
  gray: { label: "Grays", stops: ["#000000", "#ffffff"] },
  terrain: { label: "Terrain", stops: ["#276419", "#7fbc41", "#e6dca0", "#b08550", "#f5f0e8"] },
  viridis: { label: "Viridis", stops: ["#440154", "#3b528b", "#21918c", "#5ec962", "#fde725"] },
  magma: { label: "Magma", stops: ["#000004", "#51127c", "#b73779", "#fc8961", "#fcfdbf"] },
  blues: { label: "Blues", stops: ["#f7fbff", "#c6dbef", "#6baed6", "#2171b5", "#08306b"] },
  diverging: { label: "Blue–red", stops: ["#2c7bb6", "#abd9e9", "#ffffbf", "#fdae61", "#d7191c"] },
};

/** How values map to the ramp's ends: the 2nd–98th percentiles, the full range, the data type's range, or the reader's own. */
export const STRETCHES = {
  percent: "2nd to 98th percentile",
  minmax: "Minimum to maximum",
  type: "Full range of the data type",
  custom: "Custom",
};

const MODES = ["single", "rgb", "hillshade"];
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const text = (s, max = 300) => (typeof s === "string" ? s.slice(0, max) : "");
const httpURL = (s) => typeof s === "string" && s.length < 4000 && /^https?:\/\/[^\s"'<>]+$/i.test(s);

/** The range of an integer data type ("uint8" → [0, 255]); null for floats. */
export function typeRange(dtype) {
  const m = /^(u?int)(8|16|32)$/.exec(dtype || "");
  if (!m) return null;
  const bits = Number(m[2]);
  return m[1] === "uint" ? [0, 2 ** bits - 1] : [-(2 ** (bits - 1)), 2 ** (bits - 1) - 1];
}

/** Whether a raster looks like elevation: one floating-point or 16-bit band. */
export const looksLikeElevation = (info) => info.bands === 1 && /^(float|int16|int32)/.test(info.dtype || "");

/** The first look for a newly added raster. */
export function defaultStyle(info) {
  if (info.bands >= 3 && (info.rgb || info.dtype === "uint8"))
    return { mode: "rgb", bands: [0, 1, 2], stretch: info.dtype === "uint8" ? "type" : "percent" };
  return { mode: "single", band: 0, ramp: looksLikeElevation(info) ? "terrain" : "gray", stretch: "percent" };
}

/** A style made safe for the file it draws. */
export function normalizeStyle(style, info) {
  const s = style && typeof style === "object" ? style : {};
  const band = (b) => (Number.isInteger(b) && b >= 0 && b < info.bands ? b : 0);
  const mode = MODES.includes(s.mode) && !(s.mode === "rgb" && info.bands < 3) ? s.mode : defaultStyle(info).mode;
  const out = { mode, stretch: STRETCHES[s.stretch] ? s.stretch : "percent" };
  if (mode === "rgb") out.bands = [0, 1, 2].map((i) => band(s.bands?.[i] ?? i));
  else out.band = band(s.band);
  if (mode === "single") out.ramp = RAMPS[s.ramp] ? s.ramp : "gray";
  if (mode === "single" && s.reverse) out.reverse = true;
  if (mode === "hillshade") {
    out.azimuth = num(s.azimuth) ?? 315;
    out.altitude = Math.min(90, Math.max(0, num(s.altitude) ?? 45));
    out.exaggeration = Math.min(100, Math.max(0.1, num(s.exaggeration) ?? 1));
  }
  if (out.stretch === "custom") {
    const lo = num(s.min),
      hi = num(s.max);
    if (lo === undefined || hi === undefined || hi <= lo) out.stretch = "percent";
    else Object.assign(out, { min: lo, max: hi });
  }
  if (s.basemap) out.basemap = true;
  // 3D terrain from a single band of elevation in metres.
  if (s.terrain && mode !== "rgb") {
    out.terrain = true;
    out.terrainScale = Math.min(10, Math.max(0.5, num(s.terrainScale) ?? 1.5));
  }
  return out;
}

/** A band's [low, high] under a stretch. */
export function stretchRange(raster, band, style) {
  const st = raster.stats?.[band] || {};
  if (style.stretch === "custom") return [style.min, style.max];
  if (style.stretch === "type") {
    const r = typeRange(raster.dtype);
    if (r) return r;
  }
  if (style.stretch === "minmax" || !(st.p98 > st.p2)) return [st.min ?? 0, st.max ?? 1];
  return [st.p2, st.p98];
}

/** What the raster worker draws a layer's tiles with. */
export function workerStyle(raster) {
  const style = raster.style;
  if (style.mode === "rgb") {
    const ranges = style.bands.map((b) => stretchRange(raster, b, style));
    return { mode: "rgb", bands: style.bands, min: ranges.map((r) => r[0]), max: ranges.map((r) => r[1]) };
  }
  if (style.mode === "hillshade")
    return { mode: "hillshade", band: style.band, azimuth: style.azimuth, altitude: style.altitude, exaggeration: style.exaggeration };
  const [min, max] = stretchRange(raster, style.band, style);
  const stops = RAMPS[style.ramp].stops;
  return { mode: "single", band: style.band, min, max, palette: style.reverse ? [...stops].reverse() : stops };
}

/** A short key for a style, so a changed look loads new tiles. */
export function styleKey(value) {
  let h = 2166136261;
  for (const c of JSON.stringify(value)) h = Math.imul(h ^ c.codePointAt(0), 16777619);
  return (h >>> 0).toString(36);
}

/** The zoom at which one tile pixel is about one raster cell (for the source's maxzoom). */
export function nativeZoom(raster) {
  const [w, s, e, n] = raster.bbox;
  const lat = (s + n) / 2;
  // Cell size in metres along the ground, from the extent and the pixel count.
  const metres = (((e - w) * Math.PI) / 180) * 6378137 * Math.cos((lat * Math.PI) / 180);
  const cell = metres / raster.width;
  const z = Math.log2((156543.03 * Math.cos((lat * Math.PI) / 180)) / Math.max(cell, 0.01));
  return Math.max(0, Math.min(24, Math.ceil(z)));
}

/** The MapLibre raster source for a layer: tiles from the cog:// protocol. */
export function rasterSource(id, raster) {
  const key = styleKey(workerStyle(raster));
  const [w, s, e, n] = raster.bbox;
  return {
    type: "raster",
    tiles: ["cog://" + id + "/" + key + "/{z}/{x}/{y}"],
    tileSize: 256,
    bounds: [Math.max(-180, w), Math.max(-85.05, s), Math.min(180, e), Math.min(85.05, n)],
    maxzoom: Math.min(22, nativeZoom(raster) + 1),
  };
}

/** The raster-dem source a layer's elevation band lifts the map with (terrarium tiles from cog://). */
export function demSource(id, raster) {
  const [w, s, e, n] = raster.bbox;
  return {
    type: "raster-dem",
    encoding: "terrarium",
    tiles: ["cog://" + id + "/dem-" + (raster.style.band ?? 0) + "/{z}/{x}/{y}"],
    tileSize: 256,
    bounds: [Math.max(-180, w), Math.max(-85.05, s), Math.min(180, e), Math.min(85.05, n)],
    maxzoom: Math.min(15, nativeZoom(raster)),
  };
}

/** The legend: a ramp from low to high, or a note for colour pictures. */
export function rasterLegend(raster, name) {
  const style = raster.style;
  if (style.mode === "rgb")
    return { kind: "ramp", title: name, items: [], breaks: false, note: "Colour picture: " + style.bands.map((b, i) => ["red", "green", "blue"][i] + " from band " + (b + 1)).join(", ") };
  if (style.mode === "hillshade")
    return {
      kind: "ramp",
      title: name,
      items: [{ color: "#000000", text: "" }, { color: "#ffffff", text: "" }],
      breaks: false,
      note: "Hillshade of band " + (style.band + 1) + ", sun from " + style.azimuth + "° at " + style.altitude + "° above the horizon",
    };
  const ws = workerStyle(raster);
  return {
    kind: "ramp",
    title: name,
    items: ws.palette.map((color) => ({ color, text: "" })),
    extents: [ws.min, ws.max],
    note: "Band " + (style.band + 1) + ", " + STRETCHES[style.stretch].toLowerCase(),
    breaks: false,
  };
}

/** A raster spec made safe (known fields; http(s) addresses only), or null. */
export function normalizeRaster(r) {
  if (!r || typeof r !== "object") return null;
  if (r.url !== undefined && !httpURL(r.url)) return null;
  const bands = Number.isInteger(r.bands) && r.bands > 0 && r.bands <= 64 ? r.bands : null;
  const bbox = Array.isArray(r.bbox) && r.bbox.length === 4 && r.bbox.every((v) => Number.isFinite(v)) ? r.bbox.slice() : null;
  if (!bands || !bbox || !(r.width > 0) || !(r.height > 0)) return null;
  const info = {
    ...(r.url ? { url: r.url } : { file: text(r.file, 255) }),
    size: num(r.size) ?? 0,
    width: r.width,
    height: r.height,
    bands,
    dtype: text(r.dtype, 12),
    epsg: Number.isInteger(r.epsg) ? r.epsg : null,
    nodata: num(r.nodata) ?? null,
    bbox,
    resolution: Array.isArray(r.resolution) ? r.resolution.slice(0, 2).map((v) => num(v) ?? 0) : [0, 0],
    overviews: Number.isInteger(r.overviews) ? r.overviews : 0,
    rgb: !!r.rgb,
    stats: (Array.isArray(r.stats) ? r.stats : []).slice(0, bands).map((s) => ({
      count: num(s?.count) ?? 0,
      min: num(s?.min) ?? NaN,
      max: num(s?.max) ?? NaN,
      mean: num(s?.mean) ?? NaN,
      p2: num(s?.p2) ?? NaN,
      p98: num(s?.p98) ?? NaN,
    })),
  };
  if (Number.isInteger(r.crs)) info.crs = r.crs;
  info.style = normalizeStyle(r.style, info);
  return info;
}

/** A short stable id for a raster from where it comes from. */
export function rasterId(key) {
  let h = 2166136261;
  for (const c of String(key)) h = Math.imul(h ^ c.codePointAt(0), 16777619);
  return "raster-" + (h >>> 0).toString(36);
}

/** A project layer for a raster. `source` is { file: name } or { url }; `id` as rasterId gave it. */
export function rasterLayer(name, source, info, id) {
  const raster = normalizeRaster({ ...info, ...source, style: info.style || defaultStyle(info) });
  if (!raster) throw new Error("rumb cannot draw this raster.");
  return {
    id,
    name: text(name, 120) || "Raster",
    collection: { type: "FeatureCollection", features: [] },
    raster,
    source: "GeoTIFF · " + (source.url ? new URL(source.url).host : source.file),
  };
}

/** Whether a layer is a GeoTIFF raster (a file or a URL). */
export const isGeoTIFF = (l) => !!l?.raster;
