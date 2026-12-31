// Print layouts with no DOM: a page and the items on it, all in millimetres
// from the page's top-left corner, y down. Items draw in list order (the
// last on top). Templates place their items from the page's size, so they
// fit any paper. The map frame's scale comes from geo/scale.js: a frame
// rendered at its size in CSS pixels (96 to the inch) at a zoom shows
// 1:scaleAt(zoom, lat), whatever the dpi. Pure: tests/print.test.js.
import { scaleAt, zoomForScale } from "../geo/scale.js";

export const MM_PER_INCH = 25.4;
/** CSS pixels per millimetre (a CSS pixel is 1/96 inch). */
export const PX_PER_MM = 96 / MM_PER_INCH;
/** PDF points per millimetre. */
export const PT_PER_MM = 72 / MM_PER_INCH;
export const DPIS = [150, 300, 600];

/** Paper sizes in millimetres, portrait. */
export const PAGE_SIZES = {
  letter: { label: "Letter", w: 215.9, h: 279.4 },
  legal: { label: "Legal", w: 215.9, h: 355.6 },
  tabloid: { label: "Tabloid", w: 279.4, h: 431.8 },
  a4: { label: "A4", w: 210, h: 297 },
  a3: { label: "A3", w: 297, h: 420 },
  custom: { label: "Custom", w: 200, h: 200 },
};

/** Units for scale bars: their label and length in metres. */
export const UNITS = {
  mi: { label: "mi", name: "Miles", metres: 1609.344 },
  km: { label: "km", name: "Kilometres", metres: 1000 },
  ft: { label: "ft", name: "Feet", metres: 0.3048 },
  m: { label: "m", name: "Metres", metres: 1 },
};

const clamp = (v, lo, hi, fallback) => (Number.isFinite(+v) && v !== null && v !== "" ? Math.min(hi, Math.max(lo, +v)) : fallback);
const round = (v, step = 0.1) => +(Math.round(v / step) * step).toFixed(6);

/** The page's width and height in mm, turned for its orientation (a custom page as typed). */
export function pageSize(page) {
  const base = PAGE_SIZES[page?.size] || PAGE_SIZES.letter;
  // A custom page is as wide and tall as typed.
  if (page?.size === "custom") return { w: clamp(page.w, 50, 1500, base.w), h: clamp(page.h, 50, 1500, base.h) };
  const { w, h } = base;
  const landscape = page?.orientation === "landscape";
  return { w: landscape ? Math.max(w, h) : Math.min(w, h), h: landscape ? Math.min(w, h) : Math.max(w, h) };
}

/** Each kind of item: its label, default size in mm, and its own settings. */
export const ITEM_TYPES = {
  map: { label: "Map", w: 150, h: 110, props: { name: "", scene: null, follow: true, view: null, scale: null, frame: true, printLabel: false } },
  inset: { label: "Locator map", w: 45, h: 35, props: { frame: true } },
  title: { label: "Title", w: 150, h: 12, props: { text: "Map title", size: 20, font: "sans", bold: true, align: "left", color: "#1d2125" } },
  subtitle: { label: "Subtitle", w: 150, h: 7, props: { text: "Subtitle", size: 11, font: "sans", bold: false, align: "left", color: "#3b4048" } },
  text: { label: "Text", w: 80, h: 30, props: { text: "Write about the map here.", size: 10, font: "serif", bold: false, align: "left", color: "#1d2125" } },
  legend: { label: "Legend", w: 70, h: 50, props: { title: "Legend", layers: null, mapId: null, size: 8, columns: 1 } },
  scalebar: { label: "Scale bar", w: 60, h: 10, props: { units: "mi", segments: 4, size: 7, mapId: null } },
  north: { label: "North arrow", w: 10, h: 14, props: { mapId: null } },
  image: { label: "Image", w: 30, h: 20, props: { src: null, name: "" } },
  credits: { label: "Credits", w: 100, h: 12, props: { text: null, size: 6.5, font: "sans", bold: false, align: "left", color: "#5b616a" } },
  date: { label: "Date", w: 40, h: 5, props: { text: null, size: 7, font: "sans", bold: false, align: "right", color: "#5b616a" } },
};
/** Items that hold text you type (credits and date write their own when empty). */
export const TEXT_TYPES = ["title", "subtitle", "text", "credits", "date"];
/** At most one locator map per layout; multiple map frames (up to MAX_MAPS) are allowed. */
export const SINGLE_TYPES = ["inset"];
export const MAX_MAPS = 6;

/** A new item of a type at a place in mm, with its defaults. */
export function makeItem(type, rect = {}, props = {}) {
  const t = ITEM_TYPES[type];
  if (!t) throw new Error("Unknown layout item: " + type);
  return {
    id: rect.id || type,
    type,
    x: round(rect.x ?? 20),
    y: round(rect.y ?? 20),
    w: round(rect.w ?? t.w),
    h: round(rect.h ?? t.h),
    locked: false,
    ...structuredClone(t.props),
    ...props,
  };
}

/** Templates: a page, and items placed from that page's size and margin. */
export const TEMPLATES = {
  portrait: {
    label: "Portrait classic",
    page: { size: "letter", orientation: "portrait", margin: 12.7 },
    items({ x, y, w, h }) {
      const mapTop = y + 22,
        mapH = h - 22 - 44,
        foot = mapTop + mapH + 4,
        right = x + w * 0.6 + 4,
        rw = w * 0.4 - 4;
      return [
        makeItem("title", { x, y, w, h: 12 }),
        makeItem("subtitle", { x, y: y + 12, w, h: 7 }),
        makeItem("map", { x, y: mapTop, w, h: mapH }),
        makeItem("north", { x: x + w - 14, y: mapTop + 4, w: 10, h: 14 }),
        makeItem("legend", { x, y: foot, w: w * 0.6, h: 40 }, { columns: 2 }),
        makeItem("scalebar", { x: right, y: foot, w: rw, h: 10 }),
        makeItem("credits", { x: right, y: foot + 13, w: rw, h: 20 }),
        makeItem("date", { x: right, y: y + h - 5, w: rw, h: 5 }),
      ];
    },
  },
  landscape: {
    label: "Landscape, legend at the side",
    page: { size: "letter", orientation: "landscape", margin: 12.7 },
    items({ x, y, w, h }) {
      const side = Math.min(75, w * 0.32),
        sx = x + w - side,
        bottom = y + h;
      return [
        makeItem("map", { x, y, w: w - side - 6, h }),
        makeItem("title", { x: sx, y, w: side, h: 20 }, { size: 18 }),
        makeItem("subtitle", { x: sx, y: y + 21, w: side, h: 12 }),
        makeItem("legend", { x: sx, y: y + 36, w: side, h: h - 36 - 56 }),
        makeItem("north", { x: sx, y: bottom - 52, w: 10, h: 14 }),
        makeItem("scalebar", { x: sx + 14, y: bottom - 48, w: side - 14, h: 10 }),
        makeItem("credits", { x: sx, y: bottom - 33, w: side, h: 26 }),
        makeItem("date", { x: sx, y: bottom - 5, w: side, h: 5 }),
      ];
    },
  },
  twoMaps: {
    label: "Two maps side by side",
    page: { size: "letter", orientation: "landscape", margin: 12.7 },
    items({ x, y, w, h }) {
      const gap = 6,
        mapTop = y + 22,
        mapH = h - 22 - 42,
        mapW = Math.floor(((w - gap) / 2) * 10) / 10,
        foot = mapTop + mapH + 4,
        right = x + w * 0.6 + 4,
        rw = w * 0.4 - 4;
      return [
        makeItem("title", { x, y, w, h: 12 }),
        makeItem("subtitle", { x, y: y + 12, w, h: 7 }),
        makeItem("map", { id: "map", x, y: mapTop, w: mapW, h: mapH }, { name: "Map 1" }),
        makeItem("map", { id: "map-2", x: x + mapW + gap, y: mapTop, w: Math.floor((w - mapW - gap) * 10) / 10, h: mapH }, { name: "Map 2" }),
        makeItem("north", { x: x + w - 14, y: mapTop + 4, w: 10, h: 14 }),
        makeItem("legend", { x, y: foot, w: w * 0.6, h: 38 }, { columns: 2 }),
        makeItem("scalebar", { x: right, y: foot, w: rw, h: 10 }),
        makeItem("credits", { x: right, y: foot + 12, w: rw, h: 19 }),
        makeItem("date", { x: right, y: y + h - 5, w: rw, h: 5 }),
      ];
    },
  },
  poster: {
    label: "Poster",
    page: { size: "tabloid", orientation: "portrait", margin: 15 },
    items({ x, y, w, h }) {
      const mapTop = y + 34,
        mapH = h - 34 - 74,
        foot = mapTop + mapH + 6,
        half = w / 2;
      return [
        makeItem("title", { x, y, w, h: 18 }, { size: 36 }),
        makeItem("subtitle", { x, y: y + 19, w, h: 10 }, { size: 16 }),
        makeItem("map", { x, y: mapTop, w, h: mapH }),
        makeItem("north", { x: x + w - 18, y: mapTop + 6, w: 12, h: 17 }),
        makeItem("legend", { x, y: foot, w: half - 4, h: 66 }, { size: 10 }),
        makeItem("inset", { x: x + half + 4, y: foot, w: 60, h: 45 }),
        makeItem("scalebar", { x: x + half + 70, y: foot, w: half - 70, h: 12 }, { size: 9 }),
        makeItem("credits", { x: x + half + 70, y: foot + 16, w: half - 70, h: 34 }, { size: 8 }),
        makeItem("date", { x: x + half + 70, y: y + h - 6, w: half - 70, h: 6 }, { size: 8 }),
      ];
    },
  },
  report: {
    label: "Report page with text",
    page: { size: "letter", orientation: "portrait", margin: 19 },
    items({ x, y, w, h }) {
      const mapH = h * 0.45,
        below = y + 22 + mapH + 5,
        textW = w * 0.62;
      return [
        makeItem("title", { x, y, w, h: 12 }, { size: 18 }),
        makeItem("subtitle", { x, y: y + 12, w, h: 7 }),
        makeItem("map", { x, y: y + 22, w, h: mapH }),
        makeItem("north", { x: x + w - 13, y: y + 25, w: 9, h: 13 }),
        makeItem("scalebar", { x, y: below, w: 60, h: 10 }),
        makeItem("text", { x, y: below + 14, w: textW, h: y + h - below - 34 }, { text: "Write about the map here: what it shows, where the data come from and what to make of it." }),
        makeItem("legend", { x: x + textW + 6, y: below, w: w - textW - 6, h: y + h - below - 34 }),
        makeItem("credits", { x, y: y + h - 18, w: w * 0.75, h: 16 }),
        makeItem("date", { x: x + w * 0.75, y: y + h - 5, w: w * 0.25, h: 5 }),
      ];
    },
  },
};
export const DEFAULT_TEMPLATE = "portrait";

/** The page's printable box inside its margins. */
export function contentBox(page) {
  const { w, h } = pageSize(page);
  const m = clamp(page?.margin, 0, Math.min(w, h) / 3, 12.7);
  return { x: m, y: m, w: w - 2 * m, h: h - 2 * m };
}

/** Places a template's items on a page (the template's own page unless one is given). */
export function templateItems(key, page) {
  const t = TEMPLATES[key] || TEMPLATES[DEFAULT_TEMPLATE];
  return t.items(contentBox(page || t.page)).map((item) => ({ ...item, x: round(item.x), y: round(item.y), w: round(item.w), h: round(item.h) }));
}

/** A name not in names: "Map layout", "Map layout 2", … */
export function uniqueName(base, names) {
  const taken = new Set(names);
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(base + " " + n)) return base + " " + n;
}
const nextId = (prefix, ids) => {
  const taken = new Set(ids);
  for (let n = 1; ; n++) if (!taken.has(prefix + n)) return prefix + n;
};

/** A new layout from a template, named so it differs from the others. */
export function createLayout(templateKey, layouts = [], { name, page } = {}) {
  const key = TEMPLATES[templateKey] ? templateKey : DEFAULT_TEMPLATE;
  const p = { ...TEMPLATES[key].page, ...page };
  return {
    id: nextId("layout-", layouts.map((l) => l.id)),
    name: uniqueName(name || "Map layout", layouts.map((l) => l.name)),
    template: key,
    page: p,
    paper: "paper",
    dpi: 300,
    items: templateItems(key, p),
  };
}

/** A copy of a layout with its own id and name. */
export function duplicateLayout(layout, layouts) {
  return {
    ...structuredClone(layout),
    id: nextId("layout-", layouts.map((l) => l.id)),
    name: uniqueName(layout.name + " copy", layouts.map((l) => l.name)),
  };
}

/** The layout with its page changed; a template's items are placed again only when asked. */
export function setPage(layout, patch, { refit = false } = {}) {
  const page = { ...layout.page, ...patch };
  if (refit) return { ...layout, page, items: mergeRefit(layout.items, templateItems(layout.template, page)) };
  return { ...layout, page };
}
// Re-placing a template keeps each item's settings (text, units…) and takes the new rectangle.
function mergeRefit(items, placed) {
  const byId = new Map(items.map((i) => [i.id, i]));
  const kept = placed.map((p) => (byId.has(p.id) ? { ...byId.get(p.id), x: p.x, y: p.y, w: p.w, h: p.h } : p));
  return [...kept, ...items.filter((i) => !placed.some((p) => p.id === i.id))];
}

/** Adds an item of a type, centred on the page; null when the layout already has its limit of that type. */
export function addItem(layout, type, props = {}) {
  if (SINGLE_TYPES.includes(type) && layout.items.some((i) => i.type === type)) return null;
  if (type === "map" && layout.items.filter((i) => i.type === "map").length >= MAX_MAPS) return null;
  const t = ITEM_TYPES[type];
  const { w, h } = pageSize(layout.page);
  const iw = Math.min(t.w, w - 20),
    ih = Math.min(t.h, h - 20);
  const ids = layout.items.map((i) => i.id);
  const id = SINGLE_TYPES.includes(type) || (type === "map" && !ids.includes("map")) ? type : nextId(type + "-", ids);
  // A locator map goes in the map frame's lower-right corner; anything else in the page's middle.
  const map = layout.items.find((i) => i.type === "map");
  const at =
    type === "inset" && map && map.w > iw + 6 && map.h > ih + 6
      ? { x: round(map.x + map.w - iw - 3), y: round(map.y + map.h - ih - 3) }
      : { x: round((w - iw) / 2), y: round((h - ih) / 2) };
  const item = makeItem(type, { id, ...at, w: iw, h: ih }, props);
  return { ...layout, items: [...layout.items, item] };
}

export function updateItem(layout, id, patch) {
  return { ...layout, items: layout.items.map((i) => (i.id === id ? { ...i, ...patch } : i)) };
}
export function removeItem(layout, id) {
  return { ...layout, items: layout.items.filter((i) => i.id !== id) };
}

/** Moves an item in the drawing order: "front", "back", "up" or "down". */
export function reorder(layout, id, where) {
  const items = [...layout.items];
  const at = items.findIndex((i) => i.id === id);
  if (at < 0) return layout;
  const [item] = items.splice(at, 1);
  const to = where === "front" ? items.length : where === "back" ? 0 : where === "up" ? Math.min(items.length, at + 1) : Math.max(0, at - 1);
  items.splice(to, 0, item);
  return { ...layout, items };
}

/** Moves an item by dx, dy mm (a locked item stays put). */
export function moveItem(layout, id, dx, dy) {
  return {
    ...layout,
    items: layout.items.map((i) => (i.id === id && !i.locked ? { ...i, x: round(i.x + dx), y: round(i.y + dy) } : i)),
  };
}

/**
 * Lines items snap to, in mm: the page's edges, margins and centre lines, and
 * the other items' edges and centres. { x: [{ at, from }], y: […] }.
 */
export function snapTargets(layout, exceptId) {
  const { w, h } = pageSize(layout.page);
  const box = contentBox(layout.page);
  const x = [0, box.x, w / 2, box.x + box.w, w].map((at) => ({ at, from: "page" }));
  const y = [0, box.y, h / 2, box.y + box.h, h].map((at) => ({ at, from: "page" }));
  for (const i of layout.items) {
    if (i.id === exceptId) continue;
    x.push({ at: i.x, from: i.id }, { at: i.x + i.w / 2, from: i.id }, { at: i.x + i.w, from: i.id });
    y.push({ at: i.y, from: i.id }, { at: i.y + i.h / 2, from: i.id }, { at: i.y + i.h, from: i.id });
  }
  return { x, y };
}

// The closest target to any of the edges, within tol: { delta, at } or null.
function closest(edges, targets, tol) {
  let best = null;
  for (const e of edges)
    for (const t of targets) {
      const d = t.at - e;
      if (Math.abs(d) <= tol && (!best || Math.abs(d) < Math.abs(best.delta))) best = { delta: d, at: t.at };
    }
  return best;
}

/**
 * Snaps a rectangle being moved (handle null) or resized from a handle
 * ("n", "se", "w"…) to the targets within tol mm. Returns the rectangle and
 * the guides to draw: { rect, guides: [{ axis: "x" | "y", at }] }.
 */
export function snapRect(rect, targets, tol, handle = null) {
  const r = { ...rect };
  const guides = [];
  const MIN = 3;
  if (!handle) {
    const sx = closest([r.x, r.x + r.w / 2, r.x + r.w], targets.x, tol);
    if (sx) (r.x += sx.delta), guides.push({ axis: "x", at: sx.at });
    const sy = closest([r.y, r.y + r.h / 2, r.y + r.h], targets.y, tol);
    if (sy) (r.y += sy.delta), guides.push({ axis: "y", at: sy.at });
    return { rect: r, guides };
  }
  if (handle.includes("e")) {
    const s = closest([r.x + r.w], targets.x, tol);
    if (s && r.w + s.delta >= MIN) (r.w += s.delta), guides.push({ axis: "x", at: s.at });
  } else if (handle.includes("w")) {
    const s = closest([r.x], targets.x, tol);
    if (s && r.w - s.delta >= MIN) (r.x += s.delta), (r.w -= s.delta), guides.push({ axis: "x", at: s.at });
  }
  if (handle.includes("s")) {
    const s = closest([r.y + r.h], targets.y, tol);
    if (s && r.h + s.delta >= MIN) (r.h += s.delta), guides.push({ axis: "y", at: s.at });
  } else if (handle.includes("n")) {
    const s = closest([r.y], targets.y, tol);
    if (s && r.h - s.delta >= MIN) (r.y += s.delta), (r.h -= s.delta), guides.push({ axis: "y", at: s.at });
  }
  return { rect: r, guides };
}

/** A rectangle resized from a handle by dx, dy mm, at least min mm each way. */
export function resizeRect(rect, handle, dx, dy, min = 3) {
  const r = { ...rect };
  if (handle.includes("e")) r.w = Math.max(min, r.w + dx);
  if (handle.includes("w")) {
    const w = Math.max(min, r.w - dx);
    r.x += r.w - w;
    r.w = w;
  }
  if (handle.includes("s")) r.h = Math.max(min, r.h + dy);
  if (handle.includes("n")) {
    const h = Math.max(min, r.h - dy);
    r.y += r.h - h;
    r.h = h;
  }
  return r;
}

/** Items that reach past the page's edge (more than 0.05 mm). */
export function outsidePage(layout) {
  const { w, h } = pageSize(layout.page);
  const e = 0.05;
  return layout.items.filter((i) => i.x < -e || i.y < -e || i.x + i.w > w + e || i.y + i.h > h + e);
}

/** The zoom at which a frame of frameMm [w, h] shows what a view of viewPx [w, h] at viewZoom shows (all of it). */
export function fitZoom(viewZoom, viewPx, frameMm) {
  const fw = frameMm[0] * PX_PER_MM,
    fh = frameMm[1] * PX_PER_MM;
  return viewZoom + Math.log2(Math.min(fw / Math.max(1, viewPx[0]), fh / Math.max(1, viewPx[1])));
}

/**
 * What a map frame shows: { center, zoom, bearing, pitch }, zoom being the
 * frame's print zoom (at its size in CSS pixels). A frame that follows the
 * main map fits the main map's view; a locked one keeps its own view; a
 * typed scale sets the zoom either way.
 */
export function frameView(item, main, viewPx) {
  const v =
    item.follow || !item.view
      ? { center: main.center, bearing: main.bearing || 0, pitch: main.pitch || 0, zoom: fitZoom(main.zoom, viewPx, [item.w, item.h]) }
      : { ...item.view };
  if (item.scale > 0) v.zoom = zoomForScale(item.scale, v.center[1]);
  return v;
}

/** The frame's scale denominator N (1:N) at its centre. */
export const frameScale = (view) => scaleAt(view.zoom, view.center[1]);

/** The zoom for a frame drawn px wide on screen, from its print zoom (and back). */
export const screenZoom = (printZoom, frameWidthMm, screenPx) => printZoom + Math.log2(screenPx / (frameWidthMm * PX_PER_MM));
export const printZoom = (screenZoomValue, frameWidthMm, screenPx) => screenZoomValue - Math.log2(screenPx / (frameWidthMm * PX_PER_MM));

/** The largest 1, 2 or 5 × 10^k not over max (max > 0). */
export function niceLength(max) {
  const k = Math.floor(Math.log10(max));
  for (const m of [5, 2, 1]) if (m * 10 ** k <= max * (1 + 1e-9)) return m * 10 ** k;
  return 10 ** k;
}

const trim = (v) => String(+v.toFixed(3));

/**
 * A scale bar at 1:denominator no longer than maxMm: its length in units,
 * that length on paper in mm, and the ticks between its segments, each
 * { mm, label }.
 */
export function scaleBar(denominator, maxMm, units = "mi", segments = 4) {
  const u = UNITS[units] || UNITS.mi;
  const n = Math.max(1, Math.min(10, Math.round(segments) || 1));
  const maxGround = ((maxMm / 1000) * denominator) / u.metres;
  const length = niceLength(maxGround);
  const mm = ((length * u.metres) / denominator) * 1000;
  const ticks = Array.from({ length: n + 1 }, (_, i) => ({ mm: (mm * i) / n, label: trim((length * i) / n) }));
  return { length, units: u.label, mm, ticks };
}

/** A north arrow's turn on the page, in degrees clockwise: against the map's bearing. */
export const northRotation = (bearing) => -(bearing || 0);

/** Checks a map frame's scene spec: null (follow main map), a layer group, or a list of layer ids. */
export function normalizeScene(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (raw.kind === "group" && typeof raw.group === "string" && raw.group.trim()) {
    return { kind: "group", group: raw.group.trim().slice(0, 120) };
  }
  if (raw.kind === "layers" && Array.isArray(raw.layers)) {
    return { kind: "layers", layers: [...new Set(raw.layers.filter((x) => typeof x === "string" && x).slice(0, 100))] };
  }
  return null;
}

/** What a map frame is called: the name typed for it, its layer group's, or "Map 2". */
export function mapLabel(layout, item, groups = []) {
  if (item.name) return item.name;
  const group = item.scene?.kind === "group" && groups.find((g) => g.id === item.scene.group);
  if (group?.name) return group.name;
  const maps = layout.items.filter((i) => i.type === "map");
  return maps.length > 1 ? "Map " + (maps.findIndex((i) => i.id === item.id) + 1) : "Map";
}

/**
 * Resolves which layer IDs a map frame draws (bottom → top stack order), or
 * null when the frame mirrors whatever is shown on the main map. A group scene
 * renders its enabled layers even when the group itself is hidden on the main map.
 */
export function sceneLayerIds(state, mapItem) {
  const scene = mapItem?.scene;
  if (!scene) return null;
  const stack = state?.stack || [];
  if (scene.kind === "group") {
    return stack.filter((e) => e.group === scene.group && e.visible !== false).map((e) => e.id);
  }
  if (scene.kind === "layers") {
    const pick = new Set(scene.layers || []);
    return stack.filter((e) => pick.has(e.id)).map((e) => e.id);
  }
  return null;
}

const TYPE_KEYS = Object.keys(ITEM_TYPES);
const color = (v, fallback) => (typeof v === "string" && /^#[0-9a-f]{3,8}$/i.test(v) ? v : fallback);

/** An item from a saved project, with its settings checked; null when it cannot be one. */
function normalizeItem(raw) {
  if (!raw || !TYPE_KEYS.includes(raw.type)) return null;
  const t = ITEM_TYPES[raw.type];
  const item = makeItem(raw.type, {
    id: typeof raw.id === "string" && raw.id ? raw.id : raw.type,
    x: clamp(raw.x, -500, 2000, 20),
    y: clamp(raw.y, -500, 2000, 20),
    w: clamp(raw.w, 1, 2000, t.w),
    h: clamp(raw.h, 1, 2000, t.h),
  });
  item.locked = !!raw.locked;
  if ("text" in t.props) item.text = typeof raw.text === "string" ? raw.text.slice(0, 4000) : t.props.text;
  if ("size" in t.props) item.size = clamp(raw.size, 3, 144, t.props.size);
  if ("font" in t.props) item.font = raw.font === "serif" ? "serif" : "sans";
  if ("bold" in t.props) item.bold = typeof raw.bold === "boolean" ? raw.bold : t.props.bold;
  if ("align" in t.props) item.align = ["left", "center", "right"].includes(raw.align) ? raw.align : t.props.align;
  if ("color" in t.props) item.color = color(raw.color, t.props.color);
  if (raw.type === "map") {
    item.name = typeof raw.name === "string" ? raw.name.slice(0, 120) : "";
    item.scene = normalizeScene(raw.scene);
    item.follow = raw.follow !== false;
    const v = raw.view;
    item.view =
      v && Array.isArray(v.center) && v.center.length === 2 && v.center.every(Number.isFinite) && Number.isFinite(v.zoom)
        ? { center: [...v.center], zoom: v.zoom, bearing: +v.bearing || 0, pitch: +v.pitch || 0 }
        : null;
    item.scale = raw.scale > 0 ? +raw.scale : null;
    item.printLabel = raw.printLabel === true;
  }
  if ("frame" in t.props) item.frame = raw.frame !== false;
  if ("mapId" in t.props) item.mapId = typeof raw.mapId === "string" && raw.mapId ? raw.mapId.slice(0, 120) : null;
  if (raw.type === "legend") {
    item.title = typeof raw.title === "string" ? raw.title.slice(0, 200) : t.props.title;
    item.layers = Array.isArray(raw.layers) ? raw.layers.filter((x) => typeof x === "string") : null;
    item.columns = clamp(raw.columns, 1, 4, 1);
  }
  if (raw.type === "scalebar") {
    item.units = UNITS[raw.units] ? raw.units : "mi";
    item.segments = clamp(raw.segments, 1, 10, 4);
  }
  if (raw.type === "image") {
    item.src = typeof raw.src === "string" && raw.src.startsWith("data:image/") ? raw.src : null;
    item.name = typeof raw.name === "string" ? raw.name.slice(0, 200) : "";
  }
  return item;
}

/** A saved layout with its page and items checked; null when it cannot be one. */
export function normalizeLayout(raw) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.items)) return null;
  const p = raw.page || {};
  const page = {
    size: PAGE_SIZES[p.size] ? p.size : "letter",
    orientation: p.orientation === "landscape" ? "landscape" : "portrait",
    margin: clamp(p.margin, 0, 100, 12.7),
    ...(p.size === "custom" && { w: clamp(p.w, 50, 1500, 200), h: clamp(p.h, 50, 1500, 200) }),
  };
  const seen = new Set(),
    single = new Set();
  let mapCount = 0;
  const items = [];
  for (const r of raw.items) {
    const item = normalizeItem(r);
    if (!item || seen.has(item.id)) continue;
    if (SINGLE_TYPES.includes(item.type)) {
      if (single.has(item.type)) continue;
      single.add(item.type);
    }
    if (item.type === "map") {
      if (mapCount >= MAX_MAPS) continue;
      mapCount++;
    }
    seen.add(item.id);
    items.push(item);
  }
  return {
    id: typeof raw.id === "string" && raw.id ? raw.id : "layout-1",
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 120) : "Map layout",
    template: TEMPLATES[raw.template] ? raw.template : DEFAULT_TEMPLATE,
    page,
    paper: raw.paper === "theme" ? "theme" : "paper",
    dpi: DPIS.includes(raw.dpi) ? raw.dpi : 300,
    items,
  };
}

/** A project's layouts, checked, with unique ids. */
export function normalizeLayouts(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const raw of list.slice(0, 50)) {
    const l = normalizeLayout(raw);
    if (!l) continue;
    if (out.some((x) => x.id === l.id)) l.id = nextId("layout-", out.map((x) => x.id));
    out.push(l);
  }
  return out;
}
