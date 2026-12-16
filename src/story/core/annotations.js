// Scene annotations: clean vector callouts, arrows, highlight circles/boxes
// and text labels, with a deterministic hand-drawn ("sketch") stroke option.
// Anchored either in normalized stage coordinates (0..1) or on map coordinates
// ([lon, lat]) when projected by a map stage.
// Pure (no imports outside src/story/core): tests/story.test.js.

export const ANNOTATION_KINDS = {
  callout: "Callout",
  arrow: "Arrow",
  circle: "Highlight circle",
  box: "Highlight box",
  label: "Text label",
};

export const ANNOTATION_STYLES = {
  clean: "Clean",
  sketch: "Hand-drawn",
};

export const ANNOTATION_COLORS = [
  "#e63946",
  "#f4a261",
  "#2a9d8f",
  "#2f6fde",
  "#ffffff",
  "#1d1f23",
];

export const MAX_ANNOTATIONS = 30;
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const finite = (v) => typeof v === "number" && Number.isFinite(v);
const unit = (v, fallback) => (finite(v) ? +Math.min(1, Math.max(0, v)).toFixed(4) : fallback);

/** Normalizes a single annotation, or returns null when invalid. */
export function normalizeAnnotation(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = typeof raw.id === "string" && /^[\w-]{1,40}$/.test(raw.id) ? raw.id : null;
  const kind = ANNOTATION_KINDS[raw.kind] ? raw.kind : null;
  if (!id || !kind) return null;
  const style = ANNOTATION_STYLES[raw.style] ? raw.style : "clean";
  const color = typeof raw.color === "string" && HEX_COLOR.test(raw.color) ? raw.color : ANNOTATION_COLORS[0];
  const text = typeof raw.text === "string" ? raw.text.slice(0, 300) : "";
  const x = unit(raw.x, 0.5);
  const y = unit(raw.y, 0.5);
  const defaultX2 = kind === "callout" || kind === "arrow" ? Math.min(0.92, x + 0.14) : Math.min(0.95, x + 0.08);
  const defaultY2 = kind === "callout" || kind === "arrow" ? Math.max(0.08, y - 0.1) : Math.min(0.95, y + 0.08);
  const x2 = unit(raw.x2, defaultX2);
  const y2 = unit(raw.y2, defaultY2);

  let anchor = raw.anchor === "map" ? "map" : "stage";
  let lngLat = null;
  if (anchor === "map") {
    const ll = raw.lngLat;
    if (Array.isArray(ll) && finite(ll[0]) && finite(ll[1]) && Math.abs(ll[1]) <= 90) {
      lngLat = [+ll[0].toFixed(6), +ll[1].toFixed(6)];
    } else {
      anchor = "stage";
    }
  }
  const out = { id, kind, style, color, text, anchor, x, y, x2, y2 };
  if (lngLat) out.lngLat = lngLat;
  return out;
}

/** Normalizes an array of annotations, deduplicating ids and capping at MAX_ANNOTATIONS. */
export function normalizeAnnotations(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const ann = normalizeAnnotation(item);
    if (!ann || seen.has(ann.id)) continue;
    seen.add(ann.id);
    out.push(ann);
    if (out.length === MAX_ANNOTATIONS) break;
  }
  return out;
}

/** Deterministic PRNG seeded from an annotation id so hand-drawn strokes never jitter. */
function seedFrom(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const f = (n) => Number(n).toFixed(1);

/** Hand-drawn double-stroke line path (inspired by rough.js). */
export function sketchLinePath(x1, y1, x2, y2, seed = 1) {
  const rand = rng(typeof seed === "string" ? seedFrom(seed) : seed);
  const len = Math.hypot(x2 - x1, y2 - y1) || 1;
  const maxOff = Math.min(3.2, Math.max(1.0, len * 0.018));
  const stroke = () => {
    const j = () => (rand() - 0.5) * 2 * maxOff;
    const mx = (x1 + x2) / 2 + j() * 1.4;
    const my = (y1 + y2) / 2 + j() * 1.4;
    return `M ${f(x1 + j() * 0.5)} ${f(y1 + j() * 0.5)} Q ${f(mx)} ${f(my)} ${f(x2 + j() * 0.5)} ${f(y2 + j() * 0.5)}`;
  };
  return stroke() + " " + stroke();
}

/** Hand-drawn rectangle path with subtle corner overshoot. */
export function sketchRectPath(x, y, w, h, seed = 1) {
  const s = typeof seed === "string" ? seedFrom(seed) : seed;
  const o = 2.5;
  return [
    sketchLinePath(x - o, y, x + w + o, y, s + 1),
    sketchLinePath(x + w, y - o, x + w, y + h + o, s + 2),
    sketchLinePath(x + w + o, y + h, x - o, y + h, s + 3),
    sketchLinePath(x, y + h + o, x, y - o, s + 4),
  ].join(" ");
}

/** Hand-drawn ellipse path (two slightly offset loops). */
export function sketchEllipsePath(cx, cy, rx, ry, seed = 1) {
  const rand = rng(typeof seed === "string" ? seedFrom(seed) : seed);
  const steps = 16;
  const loop = (scale) => {
    const pts = [];
    for (let i = 0; i <= steps + 1; i++) {
      const a = (i / steps) * Math.PI * 2;
      const rj = 1 + (rand() - 0.5) * 0.07;
      pts.push([cx + Math.cos(a) * rx * scale * rj, cy + Math.sin(a) * ry * scale * rj]);
    }
    let d = `M ${f(pts[0][0])} ${f(pts[0][1])}`;
    for (let i = 1; i < pts.length - 1; i++) {
      const xc = (pts[i][0] + pts[i + 1][0]) / 2;
      const yc = (pts[i][1] + pts[i + 1][1]) / 2;
      d += ` Q ${f(pts[i][0])} ${f(pts[i][1])} ${f(xc)} ${f(yc)}`;
    }
    return d;
  };
  return loop(1.0) + " " + loop(0.97);
}

/** Resolves an annotation's primary and secondary points in stage pixels. */
export function resolvePoints(ann, { width, height, project }) {
  let ax = ann.x * width;
  let ay = ann.y * height;
  if (ann.anchor === "map" && ann.lngLat) {
    if (typeof project !== "function") return null;
    const p = project(ann.lngLat);
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
    ax = p.x;
    ay = p.y;
  }
  // Secondary point: for map-anchored callouts/arrows, keep its relative offset from (x, y).
  let bx = ann.x2 * width;
  let by = ann.y2 * height;
  if (ann.anchor === "map") {
    bx = ax + (ann.x2 - ann.x) * width;
    by = ay + (ann.y2 - ann.y) * height;
  }
  return { ax, ay, bx, by };
}

function arrowHeadPath(x1, y1, x2, y2, size = 12) {
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const a1 = angle - Math.PI / 6;
  const a2 = angle + Math.PI / 6;
  return `M ${f(x2 - size * Math.cos(a1))} ${f(y2 - size * Math.sin(a1))} L ${f(x2)} ${f(y2)} L ${f(x2 - size * Math.cos(a2))} ${f(y2 - size * Math.sin(a2))}`;
}

function textPill(s, x, y, text, color, sketch, id) {
  if (!text) return null;
  const padX = 10;
  const padY = 6;
  const fontSize = 14;
  const approxW = Math.min(280, Math.max(48, text.length * 7.8 + padX * 2));
  const approxH = fontSize + padY * 2;
  const rx = x - approxW / 2;
  const ry = y - approxH / 2;
  const bg = s("rect", {
    x: f(rx),
    y: f(ry),
    width: f(approxW),
    height: f(approxH),
    rx: sketch ? "2" : "6",
    fill: "rgba(18, 20, 24, 0.9)",
    stroke: sketch ? "none" : color,
    "stroke-width": "2",
  });
  const border = sketch
    ? s("path", { d: sketchRectPath(rx, ry, approxW, approxH, id + "-box"), fill: "none", stroke: color, "stroke-width": "2", "stroke-linecap": "round" })
    : null;
  const label = s("text", {
    x: f(x),
    y: f(y + fontSize * 0.35),
    fill: "#f5f5f2",
    "font-size": String(fontSize),
    "font-weight": "600",
    "text-anchor": "middle",
    "font-family": "system-ui, -apple-system, sans-serif",
    text,
  });
  return s("g", { class: "sp-ann-label" }, bg, border, label);
}

/**
 * Renders `annotations` into an `<svg>` overlay using `s` (from ui/dom.js).
 */
export function renderAnnotations(svgEl, annotations, { width, height, project, s }) {
  if (!svgEl || !width || !height) return;
  svgEl.setAttribute("viewBox", `0 0 ${Math.round(width)} ${Math.round(height)}`);
  const nodes = [];

  for (const ann of annotations || []) {
    const pts = resolvePoints(ann, { width, height, project });
    if (!pts) continue;
    const { ax, ay, bx, by } = pts;
    const sketch = ann.style === "sketch";
    const strokeProps = {
      fill: "none",
      stroke: ann.color,
      "stroke-width": sketch ? "2.4" : "2.8",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    };

    if (ann.kind === "arrow") {
      const line = sketch
        ? s("path", { ...strokeProps, d: sketchLinePath(ax, ay, bx, by, ann.id) })
        : s("line", { ...strokeProps, x1: f(ax), y1: f(ay), x2: f(bx), y2: f(by) });
      const head = s("path", { ...strokeProps, d: arrowHeadPath(ax, ay, bx, by) });
      const pill = ann.text ? textPill(s, ax, ay - 22, ann.text, ann.color, sketch, ann.id) : null;
      nodes.push(s("g", { class: "sp-ann sp-ann-arrow", dataset: { ann: ann.id } }, line, head, pill));
    } else if (ann.kind === "callout") {
      const line = sketch
        ? s("path", { ...strokeProps, d: sketchLinePath(ax, ay, bx, by, ann.id) })
        : s("line", { ...strokeProps, x1: f(ax), y1: f(ay), x2: f(bx), y2: f(by) });
      const dot = s("circle", { cx: f(ax), cy: f(ay), r: "5.5", fill: ann.color, stroke: "#fff", "stroke-width": "2" });
      const pill = textPill(s, bx, by, ann.text || "Note", ann.color, sketch, ann.id);
      nodes.push(s("g", { class: "sp-ann sp-ann-callout", dataset: { ann: ann.id } }, line, dot, pill));
    } else if (ann.kind === "circle") {
      const rx = Math.max(20, Math.abs(bx - ax) || 56);
      const ry = Math.max(20, Math.abs(by - ay) || 56);
      const shape = sketch
        ? s("path", { ...strokeProps, d: sketchEllipsePath(ax, ay, rx, ry, ann.id) })
        : s("ellipse", { ...strokeProps, cx: f(ax), cy: f(ay), rx: f(rx), ry: f(ry) });
      const pill = ann.text ? textPill(s, ax, ay - ry - 18, ann.text, ann.color, sketch, ann.id) : null;
      nodes.push(s("g", { class: "sp-ann sp-ann-circle", dataset: { ann: ann.id } }, shape, pill));
    } else if (ann.kind === "box") {
      const x = Math.min(ax, bx);
      const y = Math.min(ay, by);
      const w = Math.max(28, Math.abs(bx - ax) || 120);
      const h = Math.max(24, Math.abs(by - ay) || 80);
      const shape = sketch
        ? s("path", { ...strokeProps, d: sketchRectPath(x, y, w, h, ann.id) })
        : s("rect", { ...strokeProps, x: f(x), y: f(y), width: f(w), height: f(h), rx: "4" });
      const pill = ann.text ? textPill(s, x + w / 2, y - 18, ann.text, ann.color, sketch, ann.id) : null;
      nodes.push(s("g", { class: "sp-ann sp-ann-box", dataset: { ann: ann.id } }, shape, pill));
    } else if (ann.kind === "label") {
      const pill = textPill(s, ax, ay, ann.text || "Label", ann.color, sketch, ann.id);
      nodes.push(s("g", { class: "sp-ann sp-ann-text", dataset: { ann: ann.id } }, pill));
    }
  }

  svgEl.replaceChildren(...nodes);
}
