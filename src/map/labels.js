// Feature labels: what a label says (a field, or a template such as
// "{name} ({city})"), and how it is drawn — size, colors, halo, placement,
// zoom range, overlap and priority — as MapLibre layout and paint. A layer's
// choices live on its stack entry (label, labelStyle). Pure: tests/labels.test.js.

/** Label settings and their defaults. */
export const LABEL_DEFAULTS = {
  text: "", // a template with {field} parts; empty: the label field alone
  size: 11,
  color: null, // null: the theme's label color
  halo: null, // null: the theme's halo color
  haloWidth: 1.3,
  placement: "auto", // auto (by geometry), point (over each feature), line (along lines)
  minZoom: null, // null: the default for the geometry
  maxZoom: null,
  overlap: false, // true: draw every label even where they collide
  priority: "", // a number field: larger values win where labels collide
};

const HEX = /^#[0-9a-f]{6}$/i;
const PLACEMENTS = ["auto", "point", "line"];

/** Label settings made safe; undefined when they are all defaults. */
export function normalizeLabelStyle(raw) {
  if (!raw || typeof raw !== "object") return undefined;
  const num = (v, lo, hi) => (Number.isFinite(v) && v >= lo && v <= hi ? v : undefined);
  const out = {
    text: typeof raw.text === "string" && raw.text.trim() ? raw.text.trim().slice(0, 200) : undefined,
    size: num(raw.size, 6, 32),
    color: HEX.test(raw.color) ? raw.color : undefined,
    halo: HEX.test(raw.halo) ? raw.halo : undefined,
    haloWidth: num(raw.haloWidth, 0, 4),
    placement: PLACEMENTS.includes(raw.placement) && raw.placement !== "auto" ? raw.placement : undefined,
    minZoom: num(raw.minZoom, 0, 22),
    maxZoom: num(raw.maxZoom, 0, 22),
    overlap: raw.overlap === true ? true : undefined,
    priority: typeof raw.priority === "string" && raw.priority ? raw.priority.slice(0, 120) : undefined,
  };
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return Object.keys(out).length ? out : undefined;
}

/**
 * The parts of a template: text and {field} references, in order.
 * "{name} ({city})" → [{ field: "name" }, " (", { field: "city" }, ")"].
 * "{{" and "}}" stand for literal braces.
 */
export function templateParts(template) {
  const parts = [];
  let text = "";
  const re = /\{\{|\}\}|\{([^{}]+)\}/g;
  let at = 0,
    m;
  while ((m = re.exec(template))) {
    text += template.slice(at, m.index);
    at = re.lastIndex;
    if (m[0] === "{{") text += "{";
    else if (m[0] === "}}") text += "}";
    else {
      if (text) parts.push(text);
      text = "";
      parts.push({ field: m[1].trim() });
    }
  }
  text += template.slice(at);
  if (text) parts.push(text);
  return parts;
}

/** The fields a template names. */
export const templateFields = (template) => templateParts(template).filter((p) => typeof p === "object").map((p) => p.field);

/** A label's text as a MapLibre expression: the field, or the template's parts joined. */
export function labelText(field, template) {
  const value = (f) => ["to-string", ["coalesce", ["get", f], ""]];
  if (!template) return value(field);
  const parts = templateParts(template).map((p) => (typeof p === "string" ? p : value(p.field)));
  if (!parts.length) return "";
  return parts.length === 1 ? parts[0] : ["concat", ...parts];
}

/** A template filled in for one feature's properties (for previews and tests). */
export const fillTemplate = (template, props) =>
  templateParts(template)
    .map((p) => (typeof p === "string" ? p : String(props?.[p.field] ?? "")))
    .join("");

/**
 * The MapLibre label layer's spec parts for a layer of `kind`: { minzoom,
 * maxzoom, layout, paint }. `colors` are the theme's { label, halo };
 * `opacity` may be an expression (a filter's fading).
 */
export function labelSpec(field, raw = {}, kind, colors, opacity = 1) {
  const ls = { ...LABEL_DEFAULTS, ...raw };
  const along = ls.placement === "line" || (ls.placement === "auto" && kind === "line");
  const below = !along && kind === "point" && ls.placement !== "point";
  const minzoom = ls.minZoom ?? (kind === "point" ? 8 : 5);
  return {
    minzoom,
    ...(ls.maxZoom != null && { maxzoom: Math.max(ls.maxZoom, minzoom) }),
    layout: {
      "text-field": labelText(field, ls.text),
      "text-font": ["Arial"],
      "text-size": ls.size,
      "text-padding": 3,
      "text-max-width": 9,
      "text-optional": true,
      ...(along && { "symbol-placement": "line", "text-max-angle": 40 }),
      ...(below && { "text-offset": [0, 0.9], "text-anchor": "top" }),
      ...(ls.overlap && { "text-allow-overlap": true, "text-ignore-placement": true }),
      // MapLibre places lower sort keys first, so the larger value goes first.
      ...(ls.priority && { "symbol-sort-key": ["-", 0, ["to-number", ["get", ls.priority], 0]] }),
    },
    paint: {
      "text-color": ls.color || colors.label,
      "text-halo-color": ls.halo || colors.halo,
      "text-halo-width": ls.haloWidth,
      "text-opacity": opacity,
    },
  };
}
