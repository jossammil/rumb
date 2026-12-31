// Drawing a layout in the browser. Each map frame is drawn by a second
// MapLibre map off screen, at the frame's size in CSS pixels (so its scale
// is exactly the layout's) with a pixel ratio of dpi / 96, in paper colours
// unless the layout asks for the theme's, with the same layers, rasters and
// deck.gl looks as the main map. A locator map shows the region around the
// main frame and outlines it. The page is then drawn from
// compose.js's operations: on a canvas here (PNG), or by print/pdf.js.
import { mapColors } from "../map/basemap-style.js";
import { addShapeImages } from "../map/shapes.js";
import { fileName as safeName } from "../core/file-name.js";
import { joinCredits, layerCredit } from "../core/geo-layers.js";
import { drawnIds } from "../core/stack.js";
import { saveBlob } from "../ui/dom.js";
import { compose, MM_PER_PT } from "./compose.js";
import { frameScale, frameView, mapLabel, MM_PER_INCH, pageSize, PX_PER_MM, sceneLayerIds } from "./layout.js";
import { PAPER_COLORS } from "./paper.js";

export { sceneLayerIds };

let limit = null;
/** The largest canvas side this device's WebGL draws, in device pixels. */
export function canvasLimit() {
  if (limit) return limit;
  const gl = document.createElement("canvas").getContext("webgl2");
  limit = gl ? Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), ...gl.getParameter(gl.MAX_VIEWPORT_DIMS)) : 4096;
  gl?.getExtension("WEBGL_lose_context")?.loseContext();
  return limit;
}

/** The map colours a layout prints in: paper's, or the theme's on screen. */
export const colorsFor = (layout) => (layout.paper === "theme" ? mapColors() : PAPER_COLORS);

// The main map's size when it was last on screen (a hidden map measures 0).
let lastPx = [1024, 700];
/** The main map's view: { center, zoom, bearing, pitch } and its size in CSS pixels. */
export function mainView(atlas) {
  const m = atlas.map,
    c = m.getCenter(),
    canvas = m.getCanvas();
  if (canvas.clientWidth > 0 && canvas.clientHeight > 0) lastPx = [canvas.clientWidth, canvas.clientHeight];
  return {
    view: { center: [c.lng, c.lat], zoom: m.getZoom(), bearing: m.getBearing(), pitch: m.getPitch() },
    px: lastPx,
  };
}

/** What each frame shows: { map: { view, scale, bearing } | null, maps: { [id]: { view, scale, bearing } } }. */
export function frameInfo(layout, atlas) {
  const mapItems = layout.items.filter((i) => i.type === "map");
  if (!mapItems.length) return { map: null, maps: {} };
  const { view, px } = mainView(atlas);
  const maps = {};
  for (const item of mapItems) {
    const v = frameView(item, view, px);
    maps[item.id] = { view: v, scale: frameScale(v), bearing: v.bearing };
  }
  return { map: maps[mapItems[0].id] || null, maps };
}

const wait = (m, ms) =>
  new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), ms);
    m.once("idle", () => {
      clearTimeout(t);
      resolve(true);
    });
    m.triggerRepaint();
  });

/**
 * Draws one frame off screen. view: { center, zoom, bearing, pitch } at the
 * frame's print size, or bounds to fit. outline: a polygon to draw over it
 * (the main frame on a locator map). backdrop: the base map only, without
 * the project's layers (a locator map). → { canvas, corners ([lng, lat] of the
 * frame's corners), errors, loaded, dpi (lower than asked when the GPU
 * cannot draw that large), imagery (whether rasters are shown) }.
 */
export async function renderFrame(atlas, { view, bounds, wMm, hMm, dpi, colors, outline = null, backdrop = false, layers = null, timeout = 90000 }) {
  const cssW = Math.max(1, Math.round(wMm * PX_PER_MM)),
    cssH = Math.max(1, Math.round(hMm * PX_PER_MM));
  const max = canvasLimit();
  let ratio = dpi / 96;
  if (Math.max(cssW, cssH) * ratio > max) ratio = max / Math.max(cssW, cssH);
  const box = document.createElement("div");
  box.className = "print-offscreen";
  box.style.cssText = `position:fixed;left:${-cssW - 200}px;top:0;width:${cssW}px;height:${cssH}px;visibility:hidden;pointer-events:none`;
  document.body.append(box);
  const style = atlas.printStyle(colors, { backdrop, layers });
  const errors = [];
  const MapClass = atlas.map.constructor;
  const m = new MapClass({
    container: box,
    style,
    ...(bounds ? { bounds, fitBoundsOptions: { padding: 6 } } : view),
    interactive: false,
    attributionControl: false,
    pixelRatio: ratio,
    maxCanvasSize: [max, max],
    canvasContextAttributes: { preserveDrawingBuffer: true },
    fadeDuration: 0,
  });
  m.on("styleimagemissing", () => addShapeImages(m));
  m.on("error", (e) => errors.push(e.error?.message || String(e.error || "error")));
  let deck = null;
  try {
    await new Promise((resolve, reject) => {
      m.once("load", resolve);
      setTimeout(() => reject(new Error("The map did not start.")), timeout);
    });
    addShapeImages(m);
    if (outline) {
      m.addSource("print-outline", { type: "geojson", data: outline });
      m.addLayer({ id: "print-outline-fill", type: "fill", source: "print-outline", paint: { "fill-color": "#d6336c", "fill-opacity": 0.15 } });
      m.addLayer({ id: "print-outline", type: "line", source: "print-outline", paint: { "line-color": "#d6336c", "line-width": 1.5 } });
    }
    const list = backdrop ? [] : atlas.deckList(layers);
    if (list.length) {
      const mod = await atlas.deckModule();
      deck = mod.createDeck(m);
      deck.setLayers(list);
    }
    const loaded = await wait(m, timeout);
    // deck.gl draws in the frame after its layers arrive.
    if (deck) await wait(m, 5000);
    const gl = m.getCanvas();
    const canvas = document.createElement("canvas");
    canvas.width = gl.width;
    canvas.height = gl.height;
    canvas.getContext("2d").drawImage(gl, 0, 0);
    const corners = [
      [0, 0],
      [cssW, 0],
      [cssW, cssH],
      [0, cssH],
    ].map((p) => m.unproject(p).toArray());
    const imagery = style.layers.some((l) => l.type === "raster" && l.layout?.visibility !== "none");
    return { canvas, corners, errors, loaded, dpi: Math.round(ratio * 96), imagery };
  } finally {
    deck?.remove();
    m.remove();
    box.remove();
  }
}

/**
 * What a locator map fits: the region and the main frame's corners, with a
 * margin, inside the backdrop's extent (past it there is no land drawn).
 * [[west, south], [east, north]].
 */
export function insetBounds(region, corners) {
  const pts = [...region.bounds, ...(corners || [])];
  let [w, s, e, n] = [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
  const dx = (e - w) * 0.15,
    dy = (n - s) * 0.15;
  const [bw, bs, be, bn] = region.backdrop?.extent || [-180, -85, 180, 85];
  return [
    [Math.max(bw, w - dx), Math.max(bs, s - dy)],
    [Math.min(be, e + dx), Math.min(bn, n + dy)],
  ];
}

/**
 * Draws every map frame in a layout at a dpi: { frames: Map(id →
 * { canvas, imagery }), info (frameInfo), warnings: [{ item, text }] }.
 */
export async function renderFrames(app, layout, dpi, { onProgress = () => {} } = {}) {
  const frames = new Map(),
    warnings = [];
  const info = frameInfo(layout, app.atlas);
  const colors = colorsFor(layout);
  const report = (item, r) => {
    if (!r.loaded) warnings.push({ item: item.id, text: "The map was still loading after 90 seconds; it may be missing tiles." });
    for (const e of [...new Set(r.errors)].slice(0, 3)) warnings.push({ item: item.id, text: "The map could not load everything: " + e });
    if (r.dpi < dpi) warnings.push({ item: item.id, text: `This device's graphics draw this frame at ${r.dpi} dpi at most.` });
  };
  const rings = [],
    allCorners = [];
  const mapItems = layout.items.filter((i) => i.type === "map");
  for (let idx = 0; idx < mapItems.length; idx++) {
    const item = mapItems[idx];
    onProgress(mapItems.length > 1 ? `Drawing map ${idx + 1} of ${mapItems.length}…` : "Drawing the map…");
    const layers = sceneLayerIds(app.state, item);
    const r = await renderFrame(app.atlas, { view: info.maps[item.id].view, wMm: item.w, hMm: item.h, dpi, colors, layers });
    frames.set(item.id, r);
    report(item, r);
    rings.push([...r.corners, r.corners[0]]);
    allCorners.push(...r.corners);
  }
  const footprint = rings.length
    ? {
        type: "Feature",
        properties: {},
        geometry: rings.length === 1 ? { type: "Polygon", coordinates: rings } : { type: "MultiPolygon", coordinates: rings.map((ring) => [ring]) },
      }
    : null;
  const inset = layout.items.find((i) => i.type === "inset");
  if (inset) {
    onProgress("Drawing the locator map…");
    const r = await renderFrame(app.atlas, { bounds: insetBounds(app.catalog.region, allCorners.length ? allCorners : null), wMm: inset.w, hMm: inset.h, dpi, colors, outline: footprint, backdrop: true });
    frames.set(inset.id, r);
    report(inset, r);
  }
  return { frames, info, warnings };
}

/** The credits line for a layout: each shown layer's source and the region's, once each. */
export function creditsText(app, legends, ids = drawnIds(app.state.stack, app.state.groups)) {
  const credits = new Set(legends.map((s) => s.credit));
  for (const id of ids) {
    const l = app.layerById(id);
    credits.add(layerCredit(l));
    if (l?.web || l?.raster) credits.add(l.web?.raster?.attribution || l.source);
  }
  credits.add(app.catalog.region.credit);
  return joinCredits([...credits]);
}

/** Today's date as a layout prints it: "December 3, 2026". */
export const printDate = (d = new Date()) => d.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });

/** What compose needs from the app, apart from the writer's measure and encoding. */
export function printEnv(app, layout, info) {
  const mapItems = (layout?.items || []).filter((i) => i.type === "map");
  const shownMain = drawnIds(app.state.stack, app.state.groups);
  const mapLayers = Object.fromEntries(mapItems.map((m) => [m.id, sceneLayerIds(app.state, m) ?? shownMain]));
  const ids = [...new Set(Object.values(mapLayers).flat())];
  const legends = app.style.legendSpecs(ids, { includeHidden: true });
  const mapLabels = Object.fromEntries(mapItems.map((m) => [m.id, mapLabel(layout, m, app.state.groups)]));
  return { legends, mapLayers, mapLabels, frames: info, credits: creditsText(app, legends, ids), date: printDate() };
}

export const CANVAS_FONTS = { sans: "Helvetica, Arial, sans-serif", serif: '"Times New Roman", Times, serif' };
const canvasFont = (st, px) => `${st.bold ? "bold " : ""}${px}px ${CANVAS_FONTS[st.font] || CANVAS_FONTS.sans}`;

/** A text measure in mm for compose, from a canvas. */
export function canvasMeasure(ctx = document.createElement("canvas").getContext("2d")) {
  return (text, st) => {
    ctx.font = canvasFont(st, st.size);
    return ctx.measureText(text).width * MM_PER_PT;
  };
}

/** Loads the pictures operations name (logos, legend images); ones that fail are left out. */
export async function loadImages(ops) {
  const images = new Map();
  const srcs = [...new Set(ops.filter((o) => o.op === "image").map((o) => o.src))];
  await Promise.all(
    srcs.map(async (src) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.referrerPolicy = "no-referrer";
      img.src = src;
      try {
        await img.decode();
        images.set(src, img);
      } catch {
        // Left out: pre-flight lists it.
      }
    }),
  );
  return images;
}

/** Fits a picture of iw × ih inside a box, centred: [x, y, w, h]. */
export function contain(iw, ih, x, y, w, h) {
  const k = Math.min(w / iw, h / ih);
  return [x + (w - iw * k) / 2, y + (h - ih * k) / 2, iw * k, ih * k];
}

/** Draws operations on a 2D canvas at s pixels per mm. */
export function drawOps(ctx, ops, s, { frames = new Map(), images = new Map() } = {}) {
  ctx.lineJoin = "miter";
  for (const o of ops) {
    if (o.op === "rect") {
      if (o.fill) {
        ctx.fillStyle = o.fill;
        ctx.fillRect(o.x * s, o.y * s, o.w * s, o.h * s);
      }
      if (o.stroke) {
        ctx.strokeStyle = o.stroke;
        ctx.lineWidth = o.width * s;
        ctx.strokeRect(o.x * s, o.y * s, o.w * s, o.h * s);
      }
    } else if (o.op === "line") {
      ctx.strokeStyle = o.stroke;
      ctx.lineWidth = o.width * s;
      ctx.beginPath();
      ctx.moveTo(o.x1 * s, o.y1 * s);
      ctx.lineTo(o.x2 * s, o.y2 * s);
      ctx.stroke();
    } else if (o.op === "poly" || o.op === "circle") {
      ctx.beginPath();
      if (o.op === "circle") ctx.arc(o.x * s, o.y * s, o.r * s, 0, Math.PI * 2);
      else {
        o.points.forEach(([x, y], i) => (i ? ctx.lineTo(x * s, y * s) : ctx.moveTo(x * s, y * s)));
        ctx.closePath();
      }
      if (o.fill) {
        ctx.fillStyle = o.fill;
        ctx.fill();
      }
      if (o.stroke) {
        ctx.strokeStyle = o.stroke;
        ctx.lineWidth = o.width * s;
        ctx.stroke();
      }
    } else if (o.op === "text") {
      ctx.font = canvasFont(o, o.size * MM_PER_PT * s);
      ctx.fillStyle = o.color;
      ctx.textBaseline = "alphabetic";
      ctx.fillText(o.text, o.x * s, o.y * s);
    } else if (o.op === "frame") {
      const f = frames.get(o.id);
      if (f) ctx.drawImage(f.canvas, o.x * s, o.y * s, o.w * s, o.h * s);
    } else if (o.op === "image") {
      const img = images.get(o.src);
      if (img) ctx.drawImage(img, ...contain(img.naturalWidth, img.naturalHeight, o.x * s, o.y * s, o.w * s, o.h * s));
    }
  }
}

/** Pictures named in the operations that could not be loaded, as warnings. */
export function missingImages(ops, images) {
  return ops
    .filter((o) => o.op === "image" && !images.has(o.src))
    .filter((o, i, all) => all.findIndex((x) => x.src === o.src) === i)
    .map((o) => ({ item: null, text: "A picture could not be drawn: " + (o.src.startsWith("data:") ? "the image file" : new URL(o.src).host) + " did not load or does not allow it." }));
}

/** The whole page as a PNG at a dpi. → { blob, warnings } */
export async function renderPNG(app, layout, dpi, { onProgress } = {}) {
  const { frames, info, warnings } = await renderFrames(app, layout, dpi, { onProgress });
  const { ops, warnings: placed } = compose(layout, { ...printEnv(app, layout, info), measure: canvasMeasure(), encode: (t) => String(t ?? "") });
  const images = await loadImages(ops);
  const page = pageSize(layout.page);
  const s = dpi / MM_PER_INCH;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(page.w * s);
  canvas.height = Math.round(page.h * s);
  onProgress?.("Drawing the page…");
  drawOps(canvas.getContext("2d"), ops, s, { frames, images });
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error(`This browser could not make a ${canvas.width} × ${canvas.height} image; try a lower dpi.`);
  return { blob, warnings: [...placed, ...warnings, ...missingImages(ops, images)] };
}

/** Saves a layout as a PNG; returns its warnings. */
export async function savePNG(app, layout, dpi, options) {
  const { blob, warnings } = await renderPNG(app, layout, dpi, options);
  saveBlob(blob, fileName(layout, "png"));
  return warnings;
}

/** A file name from a layout's name: "map-layout.pdf". */
export const fileName = (layout, ext) =>
  safeName((layout.name || "layout").toLowerCase(), "layout") + "." + ext;
