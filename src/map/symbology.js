// The reader's symbology choices beyond the measure, method and palette:
// reversed and custom ramps, unclassed color, edits to single classes and
// categories, and how legend numbers read. Each layer view keeps them
// (core/state.js LAYER_VIEW_KEYS); share links and projects pass them through
// normalizeSymbology. Pure: no DOM.
import { MAX_CATEGORIES, MAX_CLASSES, QUALITATIVE_PALETTES } from "./classify.js";

/** View keys this module owns, with their defaults. */
export const SYMBOLOGY_DEFAULTS = {
  // Ramp colors run high to low.
  reverse: false,
  // Two or three colors for the "Custom" palette.
  customRamp: null,
  // Unclassed: each value its own color along the ramp.
  continuous: false,
  // Edits to graduated classes, by class: { colors: [hex|null], labels: [text|null], hidden: [bool] }.
  classEdits: null,
  // Categorized: { palette, max, colors: { value: hex }, labels: { value: text }, hidden: [value], other: [value] }.
  categoryStyle: null,
  // Legend numbers: { decimals: 0–6 | null (automatic), separator: bool, prefix, suffix }.
  legendFormat: null,
};
export const SYMBOLOGY_KEYS = Object.keys(SYMBOLOGY_DEFAULTS);

const HEX = /^#[0-9a-f]{6}$/i;
const hex = (v) => (typeof v === "string" && HEX.test(v) ? v.toLowerCase() : null);
const text = (v, max = 80) => (typeof v === "string" && v.length <= max ? v : null);
const MAX_VALUE = 120;

/** A list of at most n entries, each kept by `keep` (null where it is not). */
function list(v, n, keep) {
  if (!Array.isArray(v)) return null;
  const out = v.slice(0, n).map(keep);
  return out.some((x) => x != null && x !== false) ? out : null;
}

/** A { key: value } map of at most n entries whose values `keep` accepts. */
function map(v, n, keep) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const out = {};
  for (const [k, x] of Object.entries(v).slice(0, n)) {
    const kept = keep(x);
    if (k.length <= MAX_VALUE && kept != null) out[k] = kept;
  }
  return Object.keys(out).length ? out : null;
}

const values = (v, n) =>
  Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === "string" && x.length <= MAX_VALUE))].slice(0, n) : [];

/**
 * The symbology keys of a view from saved or shared data, each in range or
 * left out (undefined), so the defaults apply.
 */
export function normalizeSymbology(w = {}) {
  const out = {};
  if (typeof w.reverse === "boolean") out.reverse = w.reverse;
  if (typeof w.continuous === "boolean") out.continuous = w.continuous;
  if (Array.isArray(w.customRamp)) {
    const stops = w.customRamp.map(hex).filter(Boolean).slice(0, 3);
    if (stops.length >= 2) out.customRamp = stops;
  }
  if (w.classEdits && typeof w.classEdits === "object") {
    const e = w.classEdits;
    const edits = {
      colors: list(e.colors, MAX_CLASSES, hex),
      labels: list(e.labels, MAX_CLASSES, (x) => text(x)),
      hidden: list(e.hidden, MAX_CLASSES, (x) => x === true),
    };
    for (const k of Object.keys(edits)) if (!edits[k]) delete edits[k];
    if (Object.keys(edits).length) out.classEdits = edits;
  }
  if (w.categoryStyle && typeof w.categoryStyle === "object") {
    const c = w.categoryStyle;
    const style = {
      palette: QUALITATIVE_PALETTES[c.palette] ? c.palette : undefined,
      max: Number.isInteger(c.max) && c.max >= 1 && c.max <= MAX_CATEGORIES ? c.max : undefined,
      colors: map(c.colors, MAX_CATEGORIES + 1, hex) || undefined,
      labels: map(c.labels, MAX_CATEGORIES + 1, (x) => text(x)) || undefined,
      hidden: values(c.hidden, MAX_CATEGORIES + 1),
      other: values(c.other, 500),
    };
    if (!style.hidden.length) delete style.hidden;
    if (!style.other.length) delete style.other;
    for (const k of Object.keys(style)) if (style[k] === undefined) delete style[k];
    if (Object.keys(style).length) out.categoryStyle = style;
  }
  if (w.legendFormat && typeof w.legendFormat === "object") {
    const f = w.legendFormat;
    const fmt = {
      decimals: Number.isInteger(f.decimals) && f.decimals >= 0 && f.decimals <= 6 ? f.decimals : null,
      separator: f.separator !== false,
      prefix: text(f.prefix, 12) || "",
      suffix: text(f.suffix, 12) || "",
      ...(f.ranges === true && { ranges: true }),
    };
    if (fmt.decimals != null || !fmt.separator || fmt.prefix || fmt.suffix || fmt.ranges) out.legendFormat = fmt;
  }
  return out;
}

/**
 * A number formatter for legends: automatic decimals (at most 2) or a fixed
 * count, with or without thousands separators, and a prefix and suffix.
 */
export function legendNumber(format) {
  const { decimals = null, separator = true, prefix = "", suffix = "" } = format || {};
  const opts =
    decimals == null
      ? { maximumFractionDigits: 2 }
      : { minimumFractionDigits: decimals, maximumFractionDigits: decimals };
  return (v) =>
    !Number.isFinite(v)
      ? "Unavailable"
      : prefix + v.toLocaleString("en-US", { ...opts, useGrouping: separator }) + suffix;
}

/**
 * The smallest step between values as the legend shows them, for classes
 * written "20 to 24.9" (legendFormat.ranges): 1 for whole numbers, 0.1 or
 * 0.01 for the decimals the data has, or the count of decimals the reader set.
 */
export function rangeStep(values, format) {
  if (format?.decimals != null) return 10 ** -format.decimals;
  let decimals = 0;
  for (const v of values) {
    if (!Number.isFinite(v)) continue;
    while (decimals < 2 && Math.abs(v * 10 ** decimals - Math.round(v * 10 ** decimals)) > 1e-6) decimals++;
    if (decimals === 2) break;
  }
  return 10 ** -decimals;
}

/** One class edit: what the reader set for class i, or null. */
export const classEdit = (edits, key, i) => edits?.[key]?.[i] ?? null;

/**
 * Class edits after the reader changes one class: { colors, labels, hidden }
 * with entry i of `key` set to value (null clears it), or null when nothing is left.
 */
export function setClassEdit(edits, key, i, value) {
  const next = { colors: [...(edits?.colors || [])], labels: [...(edits?.labels || [])], hidden: [...(edits?.hidden || [])] };
  while (next[key].length <= i) next[key].push(key === "hidden" ? false : null);
  next[key][i] = value;
  return normalizeSymbology({ classEdits: next }).classEdits || null;
}

/**
 * Category choices after the reader changes one value's `key` ("colors",
 * "labels": value → x or null to clear; "hidden", "other": add when x is true,
 * else remove).
 */
export function setCategoryEdit(style, key, value, x) {
  const next = { ...(style || {}) };
  if (key === "colors" || key === "labels") {
    const m = { ...(next[key] || {}) };
    if (x == null || x === "") delete m[value];
    else m[value] = x;
    next[key] = m;
  } else {
    const set = new Set(next[key] || []);
    if (x) set.add(value);
    else set.delete(value);
    next[key] = [...set];
  }
  return normalizeSymbology({ categoryStyle: next }).categoryStyle || null;
}

/** How many finite values fall in each class (classOf over the cuts). */
export function classCounts(values, cuts) {
  const counts = new Array(cuts.length + 1).fill(0);
  for (const v of values) {
    if (!Number.isFinite(v)) continue;
    let k = 0;
    while (k < cuts.length && v >= cuts[k]) k++;
    counts[k]++;
  }
  return counts;
}

/** Counts of finite values in n equal bins from lo to hi (the last bin includes hi). */
export function histogramBins(values, n, lo, hi) {
  const counts = new Array(n).fill(0),
    span = hi - lo;
  for (const v of values) {
    if (!Number.isFinite(v) || v < lo || v > hi) continue;
    counts[span > 0 ? Math.min(n - 1, Math.floor(((v - lo) / span) * n)) : 0]++;
  }
  return counts;
}

/**
 * A break the reader dragged or typed, rounded to a few significant digits
 * of the data's range so it reads cleanly (12.3456 in a 0–100 range → 12.3).
 */
export function roundBreak(v, lo, hi) {
  const span = Math.abs(hi - lo) || Math.abs(v) || 1;
  const step = 10 ** (Math.floor(Math.log10(span)) - 3);
  return Number((Math.round(v / step) * step).toFixed(Math.max(0, -Math.floor(Math.log10(step)))));
}
