// Data colors and class breaks. Palettes stay the same in every theme so a map
// reads the same in a saved image; each is checked against dark backgrounds.
// Methods: quantile, equal interval, Fisher's natural breaks (Jenks),
// standard deviations, pretty breaks, geometric intervals and manual breaks.

export const palettes = {
  Lagoon: ["#e3eccd", "#b7d7ad", "#7dbda0", "#439d8c", "#246f70", "#12494e", "#092e34"],
  Indigo: ["#f1ecf9", "#d9cfe9", "#b5addb", "#8e8cc7", "#6669ac", "#45478a", "#2b2a62"],
  Ember: ["#fff1d4", "#f6d598", "#edb56d", "#d98d49", "#b85e36", "#903a2e", "#602520"],
  Viridis: ["#440154", "#443a83", "#31688e", "#21908c", "#35b779", "#8fd744", "#fde725"],
  // Magma's near-black start is dropped so the lowest class stays visible on dark maps.
  Magma: ["#51127c", "#822681", "#b63679", "#e65164", "#fb8861", "#fec287", "#fcfdbf"],
  Cividis: ["#00204d", "#2a406c", "#575c6d", "#7c7b78", "#a69d75", "#d3c164", "#ffea46"],
  // The rest of the viridis family (viridisLite 0.4.2, begin = 0.15 for the same reason).
  Inferno: ["#2c0b57", "#68166e", "#a12a63", "#d54941", "#f67e14", "#fac228", "#fcffa4"],
  Plasma: ["#5601a4", "#8e0ba5", "#bb3488", "#dc5d67", "#f48948", "#febd2a", "#f0f921"],
  Mako: ["#30203e", "#413e7e", "#37679f", "#3490a8", "#41b8ad", "#8bdab2", "#def5e5"],
  Rocket: ["#381a40", "#721f57", "#af1759", "#e23442", "#f37852", "#f6b48f", "#faebdd"],
  // Diverging, from ColorBrewer (Cynthia Brewer, Mark Harrower and The
  // Pennsylvania State University; Apache-2.0): low, neutral middle, high.
  RdBu: ["#b2182b", "#ef8a62", "#fddbc7", "#f7f7f7", "#d1e5f0", "#67a9cf", "#2166ac"],
  PiYG: ["#c51b7d", "#e9a3c9", "#fde0ef", "#f7f7f7", "#e6f5d0", "#a1d76a", "#4d9221"],
  BrBG: ["#8c510a", "#d8b365", "#f6e8c3", "#f5f5f5", "#c7eae5", "#5ab4ac", "#01665e"],
  // The other ColorBrewer ramps (RColorBrewer 1.1-3): 11-class diverging, 9-class sequential.
  PuOr: ["#7f3b08", "#b35806", "#e08214", "#fdb863", "#fee0b6", "#f7f7f7", "#d8daeb", "#b2abd2", "#8073ac", "#542788", "#2d004b"],
  PRGn: ["#40004b", "#762a83", "#9970ab", "#c2a5cf", "#e7d4e8", "#f7f7f7", "#d9f0d3", "#a6dba0", "#5aae61", "#1b7837", "#00441b"],
  RdGy: ["#67001f", "#b2182b", "#d6604d", "#f4a582", "#fddbc7", "#ffffff", "#e0e0e0", "#bababa", "#878787", "#4d4d4d", "#1a1a1a"],
  RdYlBu: ["#a50026", "#d73027", "#f46d43", "#fdae61", "#fee090", "#ffffbf", "#e0f3f8", "#abd9e9", "#74add1", "#4575b4", "#313695"],
  RdYlGn: ["#a50026", "#d73027", "#f46d43", "#fdae61", "#fee08b", "#ffffbf", "#d9ef8b", "#a6d96a", "#66bd63", "#1a9850", "#006837"],
  Spectral: ["#9e0142", "#d53e4f", "#f46d43", "#fdae61", "#fee08b", "#ffffbf", "#e6f598", "#abdda4", "#66c2a5", "#3288bd", "#5e4fa2"],
  Blues: ["#f7fbff", "#deebf7", "#c6dbef", "#9ecae1", "#6baed6", "#4292c6", "#2171b5", "#08519c", "#08306b"],
  Greens: ["#f7fcf5", "#e5f5e0", "#c7e9c0", "#a1d99b", "#74c476", "#41ab5d", "#238b45", "#006d2c", "#00441b"],
  Greys: ["#ffffff", "#f0f0f0", "#d9d9d9", "#bdbdbd", "#969696", "#737373", "#525252", "#252525", "#000000"],
  Oranges: ["#fff5eb", "#fee6ce", "#fdd0a2", "#fdae6b", "#fd8d3c", "#f16913", "#d94801", "#a63603", "#7f2704"],
  Purples: ["#fcfbfd", "#efedf5", "#dadaeb", "#bcbddc", "#9e9ac8", "#807dba", "#6a51a3", "#54278f", "#3f007d"],
  Reds: ["#fff5f0", "#fee0d2", "#fcbba1", "#fc9272", "#fb6a4a", "#ef3b2c", "#cb181d", "#a50f15", "#67000d"],
  BuGn: ["#f7fcfd", "#e5f5f9", "#ccece6", "#99d8c9", "#66c2a4", "#41ae76", "#238b45", "#006d2c", "#00441b"],
  BuPu: ["#f7fcfd", "#e0ecf4", "#bfd3e6", "#9ebcda", "#8c96c6", "#8c6bb1", "#88419d", "#810f7c", "#4d004b"],
  GnBu: ["#f7fcf0", "#e0f3db", "#ccebc5", "#a8ddb5", "#7bccc4", "#4eb3d3", "#2b8cbe", "#0868ac", "#084081"],
  OrRd: ["#fff7ec", "#fee8c8", "#fdd49e", "#fdbb84", "#fc8d59", "#ef6548", "#d7301f", "#b30000", "#7f0000"],
  PuBu: ["#fff7fb", "#ece7f2", "#d0d1e6", "#a6bddb", "#74a9cf", "#3690c0", "#0570b0", "#045a8d", "#023858"],
  PuBuGn: ["#fff7fb", "#ece2f0", "#d0d1e6", "#a6bddb", "#67a9cf", "#3690c0", "#02818a", "#016c59", "#014636"],
  PuRd: ["#f7f4f9", "#e7e1ef", "#d4b9da", "#c994c7", "#df65b0", "#e7298a", "#ce1256", "#980043", "#67001f"],
  RdPu: ["#fff7f3", "#fde0dd", "#fcc5c0", "#fa9fb5", "#f768a1", "#dd3497", "#ae017e", "#7a0177", "#49006a"],
  YlGn: ["#ffffe5", "#f7fcb9", "#d9f0a3", "#addd8e", "#78c679", "#41ab5d", "#238443", "#006837", "#004529"],
  YlGnBu: ["#ffffd9", "#edf8b1", "#c7e9b4", "#7fcdbb", "#41b6c4", "#1d91c0", "#225ea8", "#253494", "#081d58"],
  YlOrBr: ["#ffffe5", "#fff7bc", "#fee391", "#fec44f", "#fe9929", "#ec7014", "#cc4c02", "#993404", "#662506"],
  YlOrRd: ["#ffffcc", "#ffeda0", "#fed976", "#feb24c", "#fd8d3c", "#fc4e2a", "#e31a1c", "#bd0026", "#800026"],
};

/** Palettes as the ramp picker groups them. */
export const PALETTE_GROUPS = [
  { label: "rumb", names: ["Lagoon", "Indigo", "Ember"] },
  { label: "Viridis family", names: ["Viridis", "Magma", "Inferno", "Plasma", "Cividis", "Mako", "Rocket"] },
  { label: "Diverging", names: ["RdBu", "PiYG", "BrBG", "PuOr", "PRGn", "RdGy", "RdYlBu", "RdYlGn", "Spectral"] },
  {
    label: "ColorBrewer sequential",
    names: ["Blues", "Greens", "Greys", "Oranges", "Purples", "Reds", "BuGn", "BuPu", "GnBu", "OrRd", "PuBu", "PuBuGn", "PuRd", "RdPu", "YlGn", "YlGnBu", "YlOrBr", "YlOrRd"],
  },
];

/** Category palettes: Okabe and Ito's first (the default), then ColorBrewer's. */
export const QUALITATIVE_PALETTES = {
  OkabeIto: ["#e69f00", "#56b4e9", "#009e73", "#f0e442", "#0072b2", "#d55e00", "#cc79a7", "#b9b1a5"],
  Set2: ["#66c2a5", "#fc8d62", "#8da0cb", "#e78ac3", "#a6d854", "#ffd92f", "#e5c494", "#b3b3b3"],
  Dark2: ["#1b9e77", "#d95f02", "#7570b3", "#e7298a", "#66a61e", "#e6ab02", "#a6761d", "#666666"],
  Paired: ["#a6cee3", "#1f78b4", "#b2df8a", "#33a02c", "#fb9a99", "#e31a1c", "#fdbf6f", "#ff7f00", "#cab2d6", "#6a3d9a", "#ffff99", "#b15928"],
  Set3: ["#8dd3c7", "#ffffb3", "#bebada", "#fb8072", "#80b1d3", "#fdb462", "#b3de69", "#fccde5", "#d9d9d9", "#bc80bd", "#ccebc5", "#ffed6f"],
};
export const QUALITATIVE_NAMES = { OkabeIto: "Okabe–Ito", Set2: "Set 2", Dark2: "Dark 2", Paired: "Paired", Set3: "Set 3" };

/** Readable names for palettes whose key is a ColorBrewer code. */
export const PALETTE_NAMES = {
  RdBu: "Red–blue",
  PiYG: "Pink–green",
  BrBG: "Brown–teal",
  PuOr: "Orange–purple",
  PRGn: "Purple–green",
  RdGy: "Red–grey",
  RdYlBu: "Red–yellow–blue",
  RdYlGn: "Red–yellow–green",
};
export const DIVERGING = new Set(PALETTE_GROUPS[2].names);
export const paletteKind = (name) => (DIVERGING.has(name) ? "diverging" : "sequential");

/** Classification methods offered in Properties ▸ Symbology. */
export const METHODS = {
  quantile: "Quantile",
  equal: "Equal interval",
  jenks: "Natural breaks (Jenks)",
  sd: "Standard deviation",
  pretty: "Pretty breaks",
  geometric: "Geometric interval",
  manual: "Manual breaks",
};
export const MAX_CLASSES = 12;

/**
 * Category colors: Okabe and Ito's eight colors, distinguishable with the
 * common color-vision deficiencies. Grey is kept for "Other".
 */
export const QUALITATIVE = QUALITATIVE_PALETTES.OkabeIto;
export const OTHER_COLOR = "#7d7d7d";

/** The most values Categorized lists one by one; the rest are "Other". */
export const MAX_CATEGORIES = 50;
export const CATEGORY_SHOWN = 7;
/** The key the reader's choices (colors, labels, hidden) use for the "Other" class. */
export const OTHER_KEY = "__other";

/**
 * A color for the i-th category: the palette's colors in order, then colors
 * spread around the hue circle by the golden angle (in OKLab, at a medium
 * lightness) so long lists never repeat one.
 */
export function categoryColor(i, palette = "OkabeIto") {
  const c = QUALITATIVE_PALETTES[palette] || QUALITATIVE;
  if (i < c.length) return c[i];
  const hue = ((i - c.length) * 137.508 + 30) * (Math.PI / 180);
  return hexOf([0.72, 0.12 * Math.cos(hue), 0.12 * Math.sin(hue)]);
}

/**
 * Colors for a field's values: the most frequent first, up to `max` (7 by
 * default, at most 50), then "Other". Numbers count as their text. Options:
 * `palette` (a QUALITATIVE_PALETTES name), `colors` ({ value: color }, the
 * reader's picks), `labels` ({ value: text }), `hidden` (values not drawn) and
 * `other` (values merged into Other). Returns
 * { items: [{ value, color, count, label, hidden?, other? }], colorOf(value), hiddenOf(value) }.
 */
export function categories(values, opts = 7) {
  const { max = CATEGORY_SHOWN, palette = "OkabeIto", colors = {}, labels = {}, hidden = [], other: merged = [] } =
    typeof opts === "number" ? { max: opts } : opts || {};
  const cap = Math.min(MAX_CATEGORIES, Math.max(1, max));
  const merge = new Set((merged || []).map(String)),
    hide = new Set((hidden || []).map(String));
  const counts = new Map();
  for (const v of values) if (v != null && v !== "") counts.set(String(v), (counts.get(String(v)) || 0) + 1);
  const ranked = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], undefined, { numeric: true }));
  const listed = ranked.filter(([v]) => !merge.has(v));
  const kept = listed.length > cap + 1 ? listed.slice(0, cap) : listed.slice(0, cap + 1);
  const color = new Map(kept.map(([value], i) => [value, colors?.[value] || categoryColor(i, palette)]));
  const items = kept.map(([value, count]) => ({
    value,
    color: color.get(value),
    count,
    label: labels?.[value] || value,
    ...(hide.has(value) && { hidden: true }),
  }));
  const rest = ranked.filter(([v]) => !color.has(v)).reduce((n, [, c]) => n + c, 0);
  if (rest)
    items.push({
      value: "Other",
      color: colors?.[OTHER_KEY] || OTHER_COLOR,
      count: rest,
      // A field with its own value "Other" names the merged class apart from it.
      label: labels?.[OTHER_KEY] || (counts.has("Other") ? "Other values" : "Other"),
      other: true,
      ...(hide.has(OTHER_KEY) && { hidden: true }),
    });
  const otherColor = items.at(-1)?.other ? items.at(-1).color : OTHER_COLOR;
  const otherHidden = hide.has(OTHER_KEY);
  return {
    items,
    colorOf: (v) => (v == null || v === "" ? null : color.get(String(v)) || otherColor),
    hiddenOf: (v) => (v == null || v === "" ? false : color.has(String(v)) ? hide.has(String(v)) : otherHidden),
  };
}

/**
 * Fields to color by category: text fields with 2 to `limit` distinct values,
 * and whole-number fields with 2 to `limit` (codes, counts of a few kinds).
 */
export function categoryFields(features, limit = MAX_CATEGORIES) {
  const seen = new Map(),
    bad = new Set();
  for (const f of features)
    for (const [k, v] of Object.entries(f.properties || {})) {
      if (k.startsWith("__") || bad.has(k) || v == null || v === "") continue;
      if (typeof v !== "string" && !(typeof v === "number" && Number.isInteger(v))) {
        bad.add(k);
        continue;
      }
      const set = seen.get(k) || new Set();
      if (set.size <= limit) set.add(v);
      seen.set(k, set);
    }
  return [...seen].filter(([k, set]) => !bad.has(k) && set.size >= 2 && set.size <= limit).map(([k]) => k);
}

/** The single color of a layer with no measure. (Missing values and "not
 * significant" use theme colors: neutralColors() in basemap-style.js.) */
export const UNIFORM_COLOR = "#397d70";

/** LISA clusters and Compare quadrants share one high/low color language. */
export const quadrantColors = {
  HH: "#d0563f",
  LL: "#3a7fb0",
  HL: "#f0a57f",
  LH: "#9cc6dc",
};
export const clusters = {
  HH: ["High–high", quadrantColors.HH],
  LL: ["Low–low", quadrantColors.LL],
  HL: ["High–low", quadrantColors.HL],
  LH: ["Low–high", quadrantColors.LH],
  NS: ["Not significant", "#c9d0cc"],
  NA: ["Unavailable", "#8a918b"],
};

/**
 * Interior class breaks (cuts) for a method: "quantile", "equal", "jenks"
 * (Fisher's natural breaks), "sd" (standard deviations) or "manual" (the
 * `breaks` given). Breaks equal to the minimum or maximum, or repeated, are
 * dropped, so a legend can show fewer classes than asked for. A value v falls
 * in class classOf(v, cuts): the number of cuts at or below it.
 */
export function classify(values, count, method, { breaks } = {}) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return [];
  if (method === "manual")
    return [...new Set((breaks || []).filter(Number.isFinite))].sort((a, b) => a - b).slice(0, MAX_CLASSES - 1);
  if (method === "jenks") return jenks(sorted, count);
  if (method === "sd") return sdCuts(sorted, count);
  if (method === "pretty") return pretty(sorted[0], sorted.at(-1), count).filter((c) => c > sorted[0] && c < sorted.at(-1));
  // Geometric intervals need values above zero; otherwise they fall back to equal intervals.
  if (method === "geometric" && sorted[0] > 0) return geometricCuts(sorted[0], sorted.at(-1), count);
  const cuts = [];
  for (let i = 1; i < count; i++) {
    const pos = ((sorted.length - 1) * i) / count,
      lo = Math.floor(pos);
    const q = sorted[lo] + (sorted[Math.ceil(pos)] - sorted[lo]) * (pos - lo);
    const cut =
      method === "quantile" ? q : sorted[0] + ((sorted.at(-1) - sorted[0]) * i) / count;
    if (cut > sorted[0] && cut < sorted.at(-1) && cuts.at(-1) !== cut) cuts.push(cut);
  }
  return cuts;
}

/**
 * Fisher's natural breaks: the k classes of consecutive values with the least
 * total within-class sum of squares (the optimum, not a heuristic). Equal
 * values stay together: the dynamic program runs on distinct values weighted
 * by how often they occur, and a divide-and-conquer search over the monotone
 * split points keeps it O(k·n·log n). Cuts lie halfway between neighboring
 * classes, as R's classInt reports them. `sorted` must be ascending.
 */
export function jenks(sorted, k) {
  const xs = [],
    ws = [];
  for (const v of sorted)
    if (xs.length && xs.at(-1) === v) ws[ws.length - 1]++;
    else xs.push(v), ws.push(1);
  const n = xs.length;
  k = Math.min(k, n);
  if (k < 2) return [];
  // Prefix sums of weight, weighted value and weighted square, centred for precision.
  const shift = xs[n >> 1];
  const W = new Float64Array(n + 1),
    S = new Float64Array(n + 1),
    Q = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const x = xs[i] - shift;
    W[i + 1] = W[i] + ws[i];
    S[i + 1] = S[i] + ws[i] * x;
    Q[i + 1] = Q[i] + ws[i] * x * x;
  }
  /** Within-class sum of squares of distinct values j..i (inclusive). */
  const sse = (j, i) => {
    const w = W[i + 1] - W[j],
      s = S[i + 1] - S[j];
    return Math.max(0, Q[i + 1] - Q[j] - (s * s) / w);
  };
  let prev = new Float64Array(n);
  for (let i = 0; i < n; i++) prev[i] = sse(0, i);
  const starts = [];
  for (let c = 1; c < k; c++) {
    const cur = new Float64Array(n).fill(Infinity),
      from = new Int32Array(n);
    // cur[i] = min over j (c ≤ j ≤ i) of prev[j - 1] + sse(j, i); the best j never decreases with i.
    const solve = (lo, hi, jlo, jhi) => {
      if (lo > hi) return;
      const mid = (lo + hi) >> 1;
      let best = Infinity,
        arg = jlo;
      for (let j = jlo; j <= Math.min(mid, jhi); j++) {
        const cost = prev[j - 1] + sse(j, mid);
        if (cost < best) (best = cost), (arg = j);
      }
      cur[mid] = best;
      from[mid] = arg;
      solve(lo, mid - 1, jlo, arg);
      solve(mid + 1, hi, arg, jhi);
    };
    solve(c, n - 1, c, n - 1);
    starts.push(from);
    prev = cur;
  }
  // Walk back from the last value to find where each class starts.
  const cuts = [];
  let end = n - 1;
  for (let c = k - 1; c >= 1; c--) {
    const j = starts[c - 1][end];
    cuts.unshift((xs[j - 1] + xs[j]) / 2);
    end = j - 1;
  }
  return cuts;
}

/** The total within-class sum of squares of a classification (for checking Jenks). */
export function withinSS(values, cuts) {
  const groups = new Map();
  for (const v of values.filter(Number.isFinite)) {
    const c = classOf(v, cuts),
      g = groups.get(c) || [];
    g.push(v);
    groups.set(c, g);
  }
  let total = 0;
  for (const g of groups.values()) {
    const mean = g.reduce((a, b) => a + b, 0) / g.length;
    for (const v of g) total += (v - mean) ** 2;
  }
  return total;
}

/**
 * Standard-deviation classes, one sample standard deviation wide and centred
 * on the mean: with an odd count the middle class is the mean ± 0.5 SD; with
 * an even count the mean is a break. Breaks beyond the data are dropped.
 */
export function sdCuts(sorted, count) {
  const n = sorted.length;
  if (n < 2) return [];
  const mean = sorted.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(sorted.reduce((a, v) => a + (v - mean) ** 2, 0) / (n - 1));
  if (!(sd > 0)) return [];
  const cuts = [];
  for (let k = 1; k < count; k++) {
    const cut = mean + sd * (k - count / 2);
    if (cut > sorted[0] && cut < sorted.at(-1)) cuts.push(cut);
  }
  return cuts;
}

/** Why a method could not be used as asked, or null: shown under the classes. */
export function methodNote(values, method) {
  if (method !== "geometric") return null;
  const lo = Math.min(...values.filter(Number.isFinite));
  return lo > 0 ? null : "Geometric intervals need values above zero, so these are equal intervals.";
}

/**
 * Geometric intervals: each class a constant multiple of the one before, so
 * the breaks are equal steps of log(value). Needs lo > 0.
 */
export function geometricCuts(lo, hi, count) {
  if (!(lo > 0) || !(hi > lo)) return [];
  const r = Math.log(hi / lo) / count,
    cuts = [];
  for (let i = 1; i < count; i++) {
    const cut = lo * Math.exp(r * i);
    if (cut > lo && cut < hi) cuts.push(cut);
  }
  return cuts;
}

/**
 * R's pretty(): about n + 1 round numbers (1, 2 or 5 times a power of ten
 * apart) covering lo to hi, the same as base R's pretty.default with its
 * default biases (high.u.bias 1.5, u5.bias 2.75, min.n n %/% 3). It returns
 * every break, ends included.
 */
export function pretty(lo, hi, n = 5) {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [];
  const h = 1.5,
    h5 = 0.5 + 1.5 * h,
    minN = Math.floor(n / 3),
    eps = 1e-10;
  const dx = hi - lo;
  let cell, small;
  if (dx === 0 && hi === 0) {
    cell = 1;
    small = true;
  } else {
    cell = Math.max(Math.abs(lo), Math.abs(hi));
    const U = (1 + (h5 >= 1.5 * h + 0.5 ? 1 / (1 + h) : 1.5 / (1 + h5))) * Math.max(1, n) * Number.EPSILON;
    small = dx < cell * U * 3;
  }
  if (small) {
    if (cell > 10) cell = 9 + cell / 10;
    cell *= 0.75;
    if (minN > 1) cell /= minN;
  } else {
    cell = dx;
    if (n > 1) cell /= n;
  }
  const base = 10 ** Math.floor(Math.log10(cell));
  let unit = base;
  if (2 * base - cell < h * (cell - unit)) {
    unit = 2 * base;
    if (5 * base - cell < h5 * (cell - unit)) {
      unit = 5 * base;
      if (10 * base - cell < h * (cell - unit)) unit = 10 * base;
    }
  }
  let ns = Math.floor(lo / unit + eps),
    nu = Math.ceil(hi / unit - eps);
  while (ns * unit > lo + eps * unit) ns--;
  while (nu * unit < hi - eps * unit) nu++;
  let k = Math.floor(0.5 + nu - ns);
  if (k < minN) {
    k = minN - k;
    if (ns >= 0) {
      nu += Math.floor(k / 2);
      ns -= Math.floor(k / 2) + (k % 2);
    } else {
      ns -= Math.floor(k / 2);
      nu += Math.floor(k / 2) + (k % 2);
    }
  }
  // Multiplying by a power of ten that is a whole number keeps 0.1 steps exact (0.30000000000000004 → 0.3).
  const digits = Math.max(0, -Math.floor(Math.log10(unit)) + 1);
  const out = [];
  for (let i = ns; i <= nu; i++) out.push(Number((i * unit).toFixed(Math.min(20, digits))));
  return out;
}

/** Manual breaks typed as "10, 20; 30" (commas, semicolons or spaces): sorted, distinct; null if unreadable. */
export function parseBreaks(text) {
  const parts = String(text ?? "")
    .split(/[,;\s]+/)
    .filter(Boolean);
  if (!parts.length) return null;
  const values = parts.map(Number);
  if (values.some((v) => !Number.isFinite(v))) return null;
  return [...new Set(values)].sort((a, b) => a - b);
}

/** The class index of a value: how many breaks it reaches (binary search). */
export function classOf(value, cuts) {
  let lo = 0,
    hi = cuts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (value >= cuts[mid]) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * n colors across a palette. Sequential palettes with up to 7 classes take
 * stops directly (so existing maps keep their colors); longer ramps, and every
 * diverging ramp (so its middle stays in the middle), are sampled in OKLab.
 */
export function ramp(name, n, { reverse = false, custom = null } = {}) {
  const c = rampStops(name, { custom });
  const out =
    n <= c.length && !DIVERGING.has(name) && !isCustom(name, custom)
      ? Array.from({ length: n }, (_, i) => c[Math.round((i * (c.length - 1)) / Math.max(1, n - 1))])
      : Array.from({ length: n }, (_, i) => sample(c, n === 1 ? 0.5 : i / (n - 1)));
  return reverse ? out.reverse() : out;
}

const HEX = /^#[0-9a-f]{6}$/i;
const isCustom = (name, custom) => name === "Custom" && Array.isArray(custom) && custom.length >= 2 && custom.every((c) => HEX.test(c));
/** A palette's stops, low to high: a named palette, or "Custom" with 2 or 3 colors of the reader's. */
export function rampStops(name, { custom = null, reverse = false } = {}) {
  const c = isCustom(name, custom) ? custom.slice(0, 3) : palettes[name] || palettes.Lagoon;
  return reverse ? [...c].reverse() : c;
}

/**
 * Unclassed colors: a function from a value to its color, at its position
 * between lo and hi along the whole ramp (mixed in OKLab).
 */
export function continuousColor(name, lo, hi, opts = {}) {
  const stops = rampStops(name, opts),
    span = hi - lo;
  return (v) => sample(stops, span > 0 ? (v - lo) / span : 0.5);
}

// OKLab (Björn Ottosson, 2020): perceptually even color mixing.
const toLinear = (u) => (u <= 0.04045 ? u / 12.92 : ((u + 0.055) / 1.055) ** 2.4);
const toGamma = (u) => (u <= 0.0031308 ? 12.92 * u : 1.055 * u ** (1 / 2.4) - 0.055);
function oklab(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => toLinear(parseInt(hex.slice(i, i + 2), 16) / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
function hexOf([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return "#" + rgb.map((u) => Math.round(Math.min(1, Math.max(0, toGamma(u))) * 255).toString(16).padStart(2, "0")).join("");
}
/** The color at position t (0 to 1) along a list of stops, mixed in OKLab. */
export function sample(stops, t) {
  const x = Math.min(1, Math.max(0, t)) * (stops.length - 1),
    i = Math.min(stops.length - 2, Math.floor(x)),
    f = x - i;
  const a = oklab(stops[i]),
    b = oklab(stops[i + 1]);
  return hexOf(a.map((v, k) => v + (b[k] - v) * f));
}
