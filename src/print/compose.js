// A layout as drawing operations in mm (y down from the page's top-left),
// which the PNG writer (print/render.js) and the PDF writer (print/pdf.js)
// both draw, so the two agree. Each writer brings its own text measure and
// encoding: the PDF's standard fonts measure and encode differently from a
// canvas. Pure: tests/print.test.js.
//
// Operations:
//   { op: "rect", x, y, w, h, fill, stroke, width }
//   { op: "line", x1, y1, x2, y2, stroke, width }
//   { op: "poly", points: [[x, y]…], fill, stroke, width }
//   { op: "circle", x, y, r, fill, stroke, width }
//   { op: "text", x, y (baseline), text, font, bold, size (pt), color }
//   { op: "frame", id, x, y, w, h }   a map frame's picture (item id)
//   { op: "image", src, x, y, w, h }  a picture fitted inside the box
import { formatScale } from "../geo/scale.js";
import { northRotation, outsidePage, pageSize, PX_PER_MM, scaleBar, UNITS } from "./layout.js";
import { nestedCircles } from "../map/proportional.js";
import { INK } from "./paper.js";
import { wrapText } from "./text.js";

export const MM_PER_PT = 25.4 / 72;
/** Where the baseline sits below the top of a line, as a share of the font size. */
const BASELINE = 0.86;

/**
 * compose(layout, env) → { ops, warnings: [{ item, text }] }. env:
 *   measure(text, { font, bold, size }) → width in mm
 *   encode(text) → the text the writer can draw
 *   legends: [{ id, name, kind, title, items, ramp, more }] (panels/style.js legendSpecs)
 *   frames: { map: { scale, bearing } | null, inset: … | null }
 *   mapLabels: { [item id]: the name a map frame prints when its label is on }
 *   credits, date: text for credits and date items left empty
 */
export function compose(layout, env) {
  const ops = [];
  const warnings = [];
  const warn = (item, text) => warnings.push({ item: item.id, text });
  const page = pageSize(layout.page);
  ops.push({ op: "rect", x: 0, y: 0, w: page.w, h: page.h, fill: INK.paper });
  for (const item of outsidePage(layout)) warn(item, `${cap(label(item))} reaches past the edge of the page.`);
  for (const item of layout.items) {
    if (item.type === "map" || item.type === "inset") {
      ops.push({ op: "frame", id: item.id, x: item.x, y: item.y, w: item.w, h: item.h });
      if (item.frame) ops.push({ op: "rect", x: item.x, y: item.y, w: item.w, h: item.h, stroke: INK.ink, width: 0.3 });
      if (item.printLabel) mapLabelBox(ops, env, item);
    } else if (item.type === "legend") legend(ops, env, item, warn);
    else if (item.type === "scalebar") bar(ops, env, item, warn);
    else if (item.type === "north") north(ops, env, item);
    else if (item.type === "image") {
      if (item.src) ops.push({ op: "image", src: item.src, x: item.x, y: item.y, w: item.w, h: item.h });
      else warn(item, "An image item has no picture yet.");
    } else {
      const text = item.text ?? (item.type === "credits" ? env.credits : item.type === "date" ? env.date : "") ?? "";
      if (textBlock(ops, env, item, text, item)) warn(item, `The text in ${label(item)} does not fit its box.`);
    }
  }
  return { ops, warnings };
}

const cap = (t) => t[0].toUpperCase() + t.slice(1);
const label = (item) => {
  if (item.type === "map" && item.name) return item.name;
  const names = { map: "the map", inset: "the locator map", title: "the title", subtitle: "the subtitle", text: "a text box", legend: "the legend", scalebar: "the scale bar", north: "the north arrow", image: "an image", credits: "the credits", date: "the date" };
  return names[item.type] || item.type;
};

/** A map frame's label: bold text on paper in the frame's top-left corner. Sizes in points and mm. */
export const MAP_LABEL = { size: 9, padX: 1.5, padY: 0.7 };
function mapLabelBox(ops, env, item) {
  const st = { font: "sans", bold: true, size: MAP_LABEL.size };
  const text = fitText(env.encode(env.mapLabels?.[item.id] || item.name || "Map"), item.w - 2 * MAP_LABEL.padX, (t) => env.measure(t, st));
  if (!text) return;
  const pt = st.size * MM_PER_PT;
  const w = env.measure(text, st) + 2 * MAP_LABEL.padX,
    h = pt * 1.2 + 2 * MAP_LABEL.padY;
  ops.push({ op: "rect", x: item.x, y: item.y, w, h, fill: INK.paper, stroke: INK.ink, width: 0.2 });
  ops.push({ op: "text", x: item.x + MAP_LABEL.padX, y: item.y + MAP_LABEL.padY + pt * BASELINE, text, ...st, color: INK.ink });
}

/** Wrapped text in a box; true when some of it did not fit. */
function textBlock(ops, env, box, text, style) {
  const s = { font: style.font || "sans", bold: !!style.bold, size: style.size };
  const pt = s.size * MM_PER_PT,
    lineH = pt * 1.2;
  const lines = wrapText(env.encode(text), box.w, (t) => env.measure(t, s));
  let top = box.y;
  for (let i = 0; i < lines.length; i++) {
    if (i > 0 && top + lineH > box.y + box.h + 0.01) return true;
    const line = lines[i];
    if (line) {
      const width = env.measure(line, s);
      const x = style.align === "center" ? box.x + (box.w - width) / 2 : style.align === "right" ? box.x + box.w - width : box.x;
      ops.push({ op: "text", x, y: top + pt * BASELINE, text: line, ...s, color: style.color || INK.ink });
    }
    top += lineH;
  }
  return false;
}

/** Text cut to a width, ending in "…" when it had to be cut. */
export function fitText(text, width, measure) {
  if (measure(text) <= width) return text;
  const chars = [...text];
  while (chars.length && measure(chars.join("") + "…") > width) chars.pop();
  return chars.length ? chars.join("") + "…" : "";
}

function swatch(ops, kind, color, x, y, w, h) {
  if (kind === "line") ops.push({ op: "line", x1: x, y1: y + h / 2, x2: x + w, y2: y + h / 2, stroke: color, width: Math.min(0.8, h * 0.35) });
  else if (kind === "point") ops.push({ op: "circle", x: x + w / 2, y: y + h / 2, r: h / 2, fill: color, stroke: INK.muted, width: 0.12 });
  else ops.push({ op: "rect", x, y, w, h, fill: color, stroke: INK.rule, width: 0.12 });
}

/** The legend: each shown layer's name and entries, in as many columns as the item has; true when cut off. */
function legend(ops, env, item, warn) {
  const frameIds = item.mapId && env.mapLayers?.[item.mapId] ? env.mapLayers[item.mapId] : null;
  const specs = (env.legends || []).filter((s) => (!frameIds || frameIds.includes(s.id)) && (!item.layers || item.layers.includes(s.id)));
  if (!specs.length) {
    warn(item, "The legend has no layers to show.");
    return;
  }
  const size = item.size,
    pt = size * MM_PER_PT;
  const lineH = pt * 1.45,
    sw = Math.max(3, pt * 1.7),
    sh = pt * 1.05;
  const rows = [];
  if (item.title) rows.push({ type: "heading", text: item.title, h: (size + 2) * MM_PER_PT * 1.5 });
  for (const spec of specs) {
    rows.push({ type: "layer", text: spec.name, h: lineH, gap: rows.length ? pt * 0.5 : 0 });
    if (spec.title) rows.push({ type: "sub", text: spec.title, h: lineH });
    if (spec.ramp) rows.push({ type: "ramp", colors: spec.ramp, h: sh + lineH });
    for (const x of spec.items) rows.push({ type: "entry", kind: spec.kind, ...x, h: lineH });
    if (spec.more > 0) rows.push({ type: "sub", text: "+ " + spec.more.toLocaleString("en-US") + " more", h: lineH });
    // Proportional symbols: nested circles at their size on the map (CSS pixels to millimetres).
    if (spec.sizes?.items.length) {
      rows.push({ type: "sub", text: "Size: " + spec.sizes.title, h: lineH });
      const nest = nestedCircles(spec.sizes.items, 8);
      rows.push({ type: "sizes", nest, texts: spec.sizes.items.map((x) => x.text), h: nest.height / PX_PER_MM + pt * 0.5 });
    }
  }
  const cols = Math.max(1, item.columns || 1),
    gap = 3;
  const colW = (item.w - gap * (cols - 1)) / cols;
  let col = 0,
    y = item.y;
  const style = (bold, s = size) => ({ font: "sans", bold, size: s });
  const put = (text, x, top, width, st, color = INK.ink) => {
    const t = fitText(env.encode(text), width, (u) => env.measure(u, st));
    if (t) ops.push({ op: "text", x, y: top + st.size * MM_PER_PT * BASELINE, text: t, ...st, color });
  };
  for (const row of rows) {
    const top = y + (row.gap || 0);
    if (top + row.h > item.y + item.h + 0.01 && y > item.y) {
      col++;
      y = item.y;
      if (col >= cols) {
        warn(item, "The legend does not fit its box: make it larger or give it more columns.");
        return;
      }
    }
    const x = item.x + col * (colW + gap);
    const at = y + (y > item.y ? row.gap || 0 : 0);
    if (row.type === "heading") put(row.text, x, at, colW, style(true, size + 2));
    else if (row.type === "layer") put(row.text, x, at, colW, style(true));
    else if (row.type === "sub") put(row.text, x, at, colW, style(false), INK.muted);
    else if (row.type === "sizes") {
      const k = 1 / PX_PER_MM;
      row.nest.circles.forEach((c, i) => {
        ops.push({ op: "circle", x: x + c.cx * k, y: at + c.cy * k, r: c.r * k, fill: null, stroke: INK.ink, width: 0.2 });
        ops.push({ op: "line", x1: x + c.cx * k, y1: at + c.top * k, x2: x + (c.x2 - 2) * k, y2: at + c.y * k, stroke: INK.muted, width: 0.12 });
        put(row.texts[i], x + c.x2 * k, at + c.y * k - pt * 0.45, colW - c.x2 * k, style(false, size - 1));
      });
    } else if (row.type === "ramp") {
      const n = row.colors.length,
        w = Math.min(colW, 40) / n;
      row.colors.forEach((c, i) => ops.push({ op: "rect", x: x + i * w, y: at, w: w + 0.02, h: sh, fill: c }));
      put("Fewer", x, at + sh + 0.4, colW / 2, style(false, size - 1), INK.muted);
      const more = env.encode("More"),
        mw = env.measure(more, style(false, size - 1));
      put("More", x + n * w - mw, at + sh + 0.4, mw + 0.1, style(false, size - 1), INK.muted);
    } else {
      const top = at + (lineH - sh) / 2 - pt * 0.15;
      if (row.src) ops.push({ op: "image", src: row.src, x, y: top - pt * 0.2, w: sw, h: sh + pt * 0.4 });
      else swatch(ops, row.kind, row.color, x, top, sw, sh);
      put(row.text, x + sw + 1.5, at, colW - sw - 1.5, style(false));
    }
    y = at + row.h;
  }
}

/** A scale bar for the main map frame: alternate segments, their lengths above, the scale below when there is room. */
function bar(ops, env, item, warn) {
  const f = (item.mapId && env.frames?.maps?.[item.mapId]) || env.frames?.map;
  if (!f) {
    warn(item, "The scale bar has no map frame to measure.");
    return;
  }
  const st = { font: "sans", bold: false, size: item.size };
  const pt = item.size * MM_PER_PT;
  const m = (t) => env.measure(env.encode(t), st);
  const units = " " + UNITS[item.units].label;
  const x0 = item.x + m("0") / 2;
  // Shrink until the last length and its units fit inside the item.
  let max = item.w - m("0") / 2 - m(units) - m("00") / 2 - 0.5,
    b = null;
  for (let i = 0; i < 4 && max > 1; i++) {
    b = scaleBar(f.scale, max, item.units, item.segments);
    const over = x0 + b.mm + m(b.ticks.at(-1).label) / 2 + m(units) - (item.x + item.w);
    if (over <= 0.01) break;
    max -= over + 0.1;
  }
  if (!b || max <= 1) {
    warn(item, "The scale bar is too narrow to draw.");
    return;
  }
  const barH = Math.min(2.2, Math.max(1, (item.h - pt * 1.3) * 0.5));
  const barY = item.y + pt * 1.3;
  const n = b.ticks.length - 1;
  for (let i = 0; i < n; i++) {
    const a = b.ticks[i].mm,
      c = b.ticks[i + 1].mm;
    ops.push({ op: "rect", x: x0 + a, y: barY, w: c - a, h: barH, fill: i % 2 ? INK.paper : INK.ink, stroke: INK.ink, width: 0.15 });
  }
  b.ticks.forEach((t, i) => {
    const text = env.encode(t.label);
    const w = env.measure(text, st);
    ops.push({ op: "text", x: x0 + t.mm - w / 2, y: item.y + pt * BASELINE, text, ...st, color: INK.ink });
    if (i === n) ops.push({ op: "text", x: x0 + t.mm + w / 2, y: item.y + pt * BASELINE, text: env.encode(units), ...st, color: INK.ink });
  });
  const below = barY + barH + pt * 0.3;
  if (below + pt * 1.1 <= item.y + item.h + 0.01)
    ops.push({ op: "text", x: item.x, y: below + pt * BASELINE, text: env.encode("1:" + formatScale(f.scale)), ...st, color: INK.muted });
}

/** A north arrow turned against the map's bearing, with an upright N at its tip. */
function north(ops, env, item) {
  const f = (item.mapId && env.frames?.maps?.[item.mapId]) || env.frames?.map;
  const bearing = f?.bearing || 0;
  const turn = (northRotation(bearing) * Math.PI) / 180;
  const letter = Math.min(item.w * 0.6, item.h * 0.28);
  const H = item.h - letter * 1.25,
    W = Math.min(item.w, H * 0.6);
  const cx = item.x + item.w / 2,
    cy = item.y + letter * 1.25 + H / 2;
  const rot = ([x, y]) => [cx + x * Math.cos(turn) - y * Math.sin(turn), cy + x * Math.sin(turn) + y * Math.cos(turn)];
  const tip = [0, -H / 2],
    notch = [0, H / 4],
    left = [-W / 2, H / 2],
    right = [W / 2, H / 2];
  ops.push({ op: "poly", points: [tip, notch, left].map(rot), fill: INK.ink, stroke: INK.ink, width: 0.15 });
  ops.push({ op: "poly", points: [tip, right, notch].map(rot), fill: INK.paper, stroke: INK.ink, width: 0.15 });
  const size = letter / MM_PER_PT;
  const st = { font: "sans", bold: true, size };
  const [nx, ny] = rot([0, -H / 2 - letter * 0.7]);
  const w = env.measure("N", st);
  ops.push({ op: "text", x: nx - w / 2, y: ny + (letter * 0.72) / 2, text: "N", ...st, color: INK.ink });
}
