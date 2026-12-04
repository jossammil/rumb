// Proportional symbols: a number field sets each point's size (and, for
// polygons, the size of a circle at each area's centre). Sizes follow QGIS's
// size assistant: from the smallest value at the minimum size to the largest at
// the maximum, along a power curve (0.5 for area, Flannery's 0.57, 1 for
// radius). Pure: no DOM, no map.

export const SIZE_SCALES = { area: 0.5, flannery: 0.57, radius: 1 };
export const SIZE_SCALE_NAMES = { area: "By area", flannery: "By area (Flannery)", radius: "By radius" };
/** Radii in pixels. */
export const SIZE_LIMITS = { min: 1, max: 40 };
export const SIZE_DEFAULTS = { sizeMin: 3, sizeMax: 18, sizeScale: "area" };

/** A look's size settings with defaults filled in, or null when nothing sizes the layer. */
export function sizeSettings(look) {
  if (!look?.sizeField) return null;
  const clamp = (v, d) => (Number.isFinite(v) ? Math.min(SIZE_LIMITS.max, Math.max(SIZE_LIMITS.min, v)) : d);
  const min = clamp(look.sizeMin, SIZE_DEFAULTS.sizeMin),
    max = Math.max(min, clamp(look.sizeMax, SIZE_DEFAULTS.sizeMax));
  return { field: look.sizeField, min, max, scale: Object.hasOwn(SIZE_SCALES, look.sizeScale) ? look.sizeScale : SIZE_DEFAULTS.sizeScale };
}

/**
 * A sizer for the values: { size(v), lo, hi, min, max, scale }, where size(v)
 * is a radius, or null for a value that is not a number. Null when no value is a number.
 */
export function sizer(values, { min = SIZE_DEFAULTS.sizeMin, max = SIZE_DEFAULTS.sizeMax, scale = "area" } = {}) {
  let lo = Infinity,
    hi = -Infinity;
  for (const v of values)
    if (Number.isFinite(v)) {
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  if (lo > hi) return null;
  const exp = SIZE_SCALES[scale] ?? 0.5;
  const size = (v) => {
    if (!Number.isFinite(v)) return null;
    if (hi === lo) return max;
    const t = Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
    return Math.round((min + (max - min) * t ** exp) * 100) / 100;
  };
  return { size, lo, hi, min, max, scale };
}

/** v rounded to two significant figures, toward the inside of [lo, hi]. */
function nice(v, lo, hi) {
  if (v === 0) return 0;
  const step = 10 ** (Math.floor(Math.log10(Math.abs(v))) - 1);
  const down = Math.floor(v / step) * step,
    up = Math.ceil(v / step) * step;
  const pick = down >= lo ? down : up <= hi ? up : v;
  return Number(pick.toPrecision(12));
}

/**
 * Three legend sizes, largest first: the largest value, then values about half
 * and a sixth of the way up, rounded. [{ value, radius }]
 */
export function sizeLegend(s) {
  if (!s) return [];
  if (s.hi === s.lo) return [{ value: s.hi, radius: s.size(s.hi) }];
  const values = [s.hi, nice(s.lo + (s.hi - s.lo) / 2, s.lo, s.hi), nice(s.lo + (s.hi - s.lo) / 6, s.lo, s.hi)];
  return values.filter((v, i) => values.indexOf(v) === i).map((value) => ({ value, radius: s.size(value) }));
}

/**
 * Nested circles for a size legend, sharing a bottom edge, with a leader from
 * each circle's top to its label: { width, height, circles: [{ cx, cy, r, y, x2 }] }.
 * y is the leader's height; it runs from the circle to x2, where the label starts.
 */
export function nestedCircles(items, gap = 6) {
  const R = Math.max(0, ...items.map((x) => x.radius));
  // Room above the largest circle for its label's ascenders.
  const bottom = 2 * R + 6;
  // Labels need room: leaders closer than a line apart spread out downwards.
  let last = -Infinity;
  const circles = items.map((x) => {
    const top = bottom - 2 * x.radius;
    const y = Math.max(top, last + 11);
    last = y;
    return { cx: R + 1, cy: bottom - x.radius, r: x.radius, top, y, x2: 2 * R + 2 + gap };
  });
  return { width: 2 * R + 2 + gap, height: Math.max(bottom + 1, last + 6), circles };
}

const ringArea = (ring) => {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  return a / 2;
};

/** A ring's centroid (lon/lat treated as planar; fine for placing a symbol). */
function ringCentroid(ring) {
  let a = 0,
    x = 0,
    y = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const c = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    a += c;
    x += (ring[j][0] + ring[i][0]) * c;
    y += (ring[j][1] + ring[i][1]) * c;
  }
  if (!a) return ring[0] ? [ring[0][0], ring[0][1]] : null;
  return [x / (3 * a), y / (3 * a)];
}

/** Where an area's symbol goes: the centroid of its largest part's outer ring, or null. */
export function symbolPoint(geometry) {
  if (!geometry) return null;
  if (geometry.type === "Point") return geometry.coordinates;
  const parts = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.type === "MultiPolygon" ? geometry.coordinates : [];
  let best = null,
    area = 0;
  for (const p of parts) {
    const a = Math.abs(ringArea(p[0] || []));
    if (a > area || !best) {
      area = a;
      best = p[0];
    }
  }
  return best?.length ? ringCentroid(best) : null;
}
