// Styles: a layer's look and symbology as one thing to copy, paste or keep.
// A style is { look, label, labelStyle, view }: the stack entry's look and
// labels, and the symbology settings of its layer view (the renderer, field,
// ramp, classes, rules). Pasting fits it to the layer it lands on: parts that
// name fields the layer lacks are left out and listed. Saved styles live in
// the project (state.styles), never in share links. Pure.

import { MAX_CLASSES, METHODS, palettes } from "./classify.js";
import { normalizeLabelStyle } from "./labels.js";
import { normalizeLook } from "./look.js";
import { conditionsOf, normalizeRules } from "./rules.js";
import { normalizeSymbology, SYMBOLOGY_KEYS } from "./symbology.js";

/** The layer view settings a style carries. */
export const STYLE_VIEW_KEYS = ["measure", "category", "symbolRules", "palette", "classification", "count", "breaks", ...SYMBOLOGY_KEYS];
export const MAX_STYLES = 30;

const copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

/** A layer's style from its stack entry and view. */
export function captureStyle(entry, view) {
  const out = { look: copy(entry?.style || {}), view: {} };
  if (entry?.label) out.label = entry.label;
  if (entry?.labelStyle) out.labelStyle = copy(entry.labelStyle);
  for (const k of STYLE_VIEW_KEYS) if (view?.[k] !== undefined) out.view[k] = copy(view[k]);
  return out;
}

/** A style made safe (from a project file or the clipboard), or null. */
export function normalizeStyle(raw) {
  if (!raw || typeof raw !== "object") return null;
  const v = raw.view && typeof raw.view === "object" ? raw.view : {};
  const text = (x) => (typeof x === "string" && x && x.length <= 120 ? x : null);
  const view = {
    measure: text(v.measure) ?? "",
    category: text(v.category),
    symbolRules: normalizeRules(v.symbolRules),
    ...((Object.hasOwn(palettes, v.palette) || v.palette === "Custom") && { palette: v.palette }),
    ...(Object.hasOwn(METHODS, v.classification) && { classification: v.classification }),
    ...(Number.isInteger(v.count) && v.count >= 2 && v.count <= MAX_CLASSES && { count: v.count }),
    breaks: Array.isArray(v.breaks) ? v.breaks.filter(Number.isFinite).slice(0, 12) : [],
    ...normalizeSymbology(v),
  };
  return {
    look: normalizeLook(raw.look),
    ...(text(raw.label) && { label: raw.label }),
    ...(normalizeLabelStyle(raw.labelStyle) && { labelStyle: normalizeLabelStyle(raw.labelStyle) }),
    view,
  };
}

/**
 * A style fitted to a layer with these fields: { numbers, categories, fields }
 * (lists of names). Returns { look, label, labelStyle, view, dropped } where
 * dropped names what was left out ("color field poverty_pct", …). A field the
 * layer lacks clears its part: a graded field falls back to one color, rules
 * to none, labels and sizes to none.
 */
export function fitStyle(style, { numbers = [], categories = [], fields = [] }) {
  const s = normalizeStyle(style);
  if (!s) return null;
  const has = (list, f) => list.includes(f);
  const dropped = [];
  const look = { ...s.look };
  const view = { ...s.view };
  if (look.sizeField && !has(numbers, look.sizeField)) {
    dropped.push("size field " + look.sizeField);
    delete look.sizeField;
  }
  if (view.measure && !has(numbers, view.measure)) {
    dropped.push("color field " + view.measure);
    view.measure = "";
    view.classEdits = null;
    view.breaks = [];
  }
  if (view.category && !has(categories, view.category)) {
    dropped.push("category field " + view.category);
    view.category = null;
    view.categoryStyle = null;
  }
  if (view.symbolRules) {
    const missing = [...new Set(view.symbolRules.flatMap(conditionsOf).map((c) => c.field))].filter((f) => !has(fields, f));
    if (missing.length) {
      dropped.push("rules on " + missing.join(", "));
      view.symbolRules = null;
    }
  }
  let label = s.label || null;
  if (label && !has(fields, label)) {
    dropped.push("labels by " + label);
    label = null;
  }
  let labelStyle = s.labelStyle ? { ...s.labelStyle } : null;
  if (labelStyle?.where) {
    const missing = [...new Set(conditionsOf(labelStyle.where).map((c) => c.field))].filter((f) => !has(fields, f));
    if (missing.length) {
      dropped.push("label filter on " + missing.join(", "));
      delete labelStyle.where;
      labelStyle = normalizeLabelStyle(labelStyle) || null;
    }
  }
  return { look, label, labelStyle, view, dropped };
}

/** The well-formed saved styles of a project: [{ name, style }], names unique. */
export function normalizeStyles(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [],
    seen = new Set();
  for (const x of raw) {
    const name = typeof x?.name === "string" ? x.name.trim().slice(0, 60) : "";
    const style = normalizeStyle(x?.style);
    if (!name || !style || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push({ name, style });
    if (out.length === MAX_STYLES) break;
  }
  return out;
}

/** The list with a style saved under a name, replacing one of that name, newest first. */
export function saveStyle(list, name, style) {
  const n = name.trim().slice(0, 60);
  if (!n) return list;
  return normalizeStyles([{ name: n, style }, ...list.filter((x) => x.name.toLowerCase() !== n.toLowerCase())]);
}
