// The attribute table's data side: a layer's columns and their types, the
// rows a search and per-column filters keep, their sort, field statistics
// and value counts, and CSV of what the table shows. The filter spec follows
// Plank's (filters.js): each column's test, missing values kept, dropped or
// alone, AND or OR, and a pause switch. Pure: tests/table.test.js.

/** A column filter with nothing set. */
export const emptyFilter = () => ({ min: null, max: null, contains: "", na: "any", join: "and", paused: false });

const NOT_SHOWN = /^(__|ogc_fid$|fid$)/i;
const missing = (v) => v == null || v === "" || (typeof v === "number" && !Number.isFinite(v));

/**
 * Columns of a feature list: [{ field, type: "number" | "text" }], in the
 * order the properties first appear. `hidden` fields are left out.
 */
export function columnsOf(features, { hidden = [], sample = 500 } = {}) {
  const skip = new Set(hidden);
  const types = new Map();
  for (const f of features.slice(0, sample))
    for (const [k, v] of Object.entries(f.properties || {})) {
      if (NOT_SHOWN.test(k) || skip.has(k)) continue;
      if (!types.has(k)) types.set(k, null);
      if (missing(v)) continue;
      const t = typeof v === "number" ? "number" : "text";
      if (types.get(k) == null) types.set(k, t);
      else if (types.get(k) !== t) types.set(k, "text");
    }
  return [...types].map(([field, type]) => ({ field, type: type || "text" }));
}

/** Whether a filter tests values (beyond missing ones). */
export const hasTest = (spec, type) => (type === "number" ? spec.min != null || spec.max != null : !!spec.contains);
/** Whether a filter does anything. */
export const isActive = (spec, type) => !!spec && !spec.paused && (hasTest(spec, type) || spec.na !== "any");

/** Whether one value passes one column's filter. */
export function passes(value, spec, type) {
  if (missing(value)) return spec.na !== "exclude" && (spec.na === "only" || !hasTest(spec, type));
  if (spec.na === "only") return false;
  if (type === "number") {
    const n = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(n)) return false;
    return (spec.min == null || n >= spec.min) && (spec.max == null || n <= spec.max);
  }
  return !spec.contains || String(value).toLowerCase().includes(spec.contains.toLowerCase());
}

/**
 * Row indices a search and the column filters keep. AND filters must all
 * pass; when any OR filter is on, at least one of them must pass too.
 * `ids` (a Set of feature ids, with `idOf`) keeps only those rows.
 */
export function filterRows(features, columns, filters = {}, { search = "", ids = null, idOf = null } = {}) {
  const typeOf = new Map(columns.map((c) => [c.field, c.type]));
  const on = Object.entries(filters).filter(([field, spec]) => typeOf.has(field) && isActive(spec, typeOf.get(field)));
  const and = on.filter(([, s]) => s.join !== "or"),
    or = on.filter(([, s]) => s.join === "or");
  const q = search.trim().toLowerCase();
  const fields = columns.map((c) => c.field);
  const out = [];
  for (let i = 0; i < features.length; i++) {
    const p = features[i].properties || {};
    if (ids && !ids.has(idOf(features[i]))) continue;
    if (and.some(([field, spec]) => !passes(p[field], spec, typeOf.get(field)))) continue;
    if (or.length && !or.some(([field, spec]) => passes(p[field], spec, typeOf.get(field)))) continue;
    if (q && !fields.some((f) => !missing(p[f]) && String(p[f]).toLowerCase().includes(q))) continue;
    out.push(i);
  }
  return out;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Rows sorted by a column ({ field, dir: 1 | -1 }); missing values last either way. Stable. */
export function sortRows(rows, features, sort) {
  if (!sort?.field) return rows;
  const { field, dir } = sort;
  const value = (i) => features[i].properties?.[field];
  return [...rows].sort((a, b) => {
    const x = value(a),
      y = value(b);
    const mx = missing(x),
      my = missing(y);
    if (mx || my) return mx === my ? a - b : mx ? 1 : -1;
    const c = typeof x === "number" && typeof y === "number" ? x - y : collator.compare(String(x), String(y));
    return c ? c * dir : a - b;
  });
}

/** Numbers of a field over some rows: count, missing, min, max, mean, median, and histogram bins. */
export function fieldStats(features, field, rows = null, bins = 12) {
  const values = [];
  let nulls = 0;
  const list = rows || features.map((_, i) => i);
  for (const i of list) {
    const v = features[i].properties?.[field];
    const n = typeof v === "number" ? v : missing(v) ? NaN : Number(v);
    if (Number.isFinite(n)) values.push(n);
    else nulls++;
  }
  if (!values.length) return { count: 0, nulls, min: null, max: null, mean: null, median: null, bins: [] };
  values.sort((a, b) => a - b);
  const min = values[0],
    max = values.at(-1);
  const mid = values.length >> 1;
  const median = values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  const width = (max - min) / bins || 1;
  const counts = new Array(max === min ? 1 : bins).fill(0);
  for (const v of values) counts[Math.min(counts.length - 1, Math.floor((v - min) / width))]++;
  return {
    count: values.length,
    nulls,
    min,
    max,
    mean,
    median,
    bins: counts.map((n, k) => ({ from: min + k * width, to: max === min ? max : min + (k + 1) * width, n })),
  };
}

/** The most common values of a field over some rows: [{ value, n }], then the rest as one count. */
export function valueCounts(features, field, rows = null, top = 10) {
  const counts = new Map();
  let nulls = 0;
  for (const i of rows || features.map((_, k) => k)) {
    const v = features[i].properties?.[field];
    if (missing(v)) nulls++;
    else counts.set(String(v), (counts.get(String(v)) || 0) + 1);
  }
  const ranked = [...counts].sort((a, b) => b[1] - a[1] || collator.compare(a[0], b[0]));
  return {
    items: ranked.slice(0, top).map(([value, n]) => ({ value, n })),
    other: ranked.slice(top).reduce((s, [, n]) => s + n, 0),
    distinct: counts.size,
    nulls,
  };
}

const cell = (v) => {
  if (missing(v)) return "";
  const s = String(v);
  return /[",\n\r]/.test(s) || /^\s|\s$/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
};

/** CSV of the rows and columns the table shows, with a header of the given labels. */
export function toCSV(features, rows, columns, label = (f) => f) {
  const lines = [columns.map((c) => cell(label(c.field))).join(",")];
  for (const i of rows) lines.push(columns.map((c) => cell(features[i].properties?.[c.field])).join(","));
  return lines.join("\r\n") + "\r\n";
}

/** A feature's bounding box [w, s, e, n], or null without coordinates. */
export function bboxOf(feature) {
  let w = Infinity,
    s = Infinity,
    e = -Infinity,
    n = -Infinity;
  const walk = (c) => {
    if (typeof c[0] === "number") {
      if (c[0] < w) w = c[0];
      if (c[0] > e) e = c[0];
      if (c[1] < s) s = c[1];
      if (c[1] > n) n = c[1];
    } else for (const x of c) walk(x);
  };
  const g = feature.geometry;
  if (g?.type === "GeometryCollection") for (const x of g.geometries) x.coordinates && walk(x.coordinates);
  else if (g?.coordinates) walk(g.coordinates);
  return Number.isFinite(w) ? [w, s, e, n] : null;
}

/** Whether two boxes overlap. */
export const overlaps = (a, b) => !!a && !!b && a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
