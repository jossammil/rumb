// How a GeoTIFF becomes map tiles: a tile's extent in Web Mercator, the
// source pixels under it (found through a coarse grid of control points, so
// the coordinate transform runs a few hundred times a tile, not 65,536), the
// overview to read, and the colours a pixel gets. Pure: tests/raster.test.js.

export const TILE = 256;
const R = 6378137;
const HALF = Math.PI * R;

/** A tile's extent in Web Mercator metres: [minX, minY, maxX, maxY]. */
export function tileBounds(z, x, y) {
  const size = (2 * HALF) / 2 ** z;
  return [-HALF + x * size, HALF - (y + 1) * size, -HALF + (x + 1) * size, HALF - y * size];
}

/** Web Mercator metres to longitude and latitude. */
export const toLonLat = ([mx, my]) => [(mx / HALF) * 180, (360 / Math.PI) * Math.atan(Math.exp(my / R)) - 90];
/** Longitude and latitude to Web Mercator metres. */
export const toMercator = ([lon, lat]) => [(lon / 180) * HALF, R * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))];

/**
 * Source pixel positions (full resolution, fractional column and row) at
 * (steps + 1)² control points across a tile, row by row from its top left.
 * `toPixel([lon, lat])` gives [column, row] or null outside the projection.
 */
export function controlGrid(z, x, y, toPixel, steps = 8) {
  const [x0, y0, x1, y1] = tileBounds(z, x, y);
  const out = new Float64Array((steps + 1) ** 2 * 2);
  for (let j = 0; j <= steps; j++)
    for (let i = 0; i <= steps; i++) {
      const p = toPixel(toLonLat([x0 + ((x1 - x0) * i) / steps, y1 - ((y1 - y0) * j) / steps])) || [NaN, NaN];
      const k = (j * (steps + 1) + i) * 2;
      out[k] = p[0];
      out[k + 1] = p[1];
    }
  return out;
}

/** The pixel window a control grid covers, padded by one pixel: [c0, r0, c1, r1], or null when it misses the image. */
export function gridWindow(grid, width, height) {
  let c0 = Infinity,
    r0 = Infinity,
    c1 = -Infinity,
    r1 = -Infinity;
  for (let k = 0; k < grid.length; k += 2) {
    const c = grid[k],
      r = grid[k + 1];
    if (!Number.isFinite(c) || !Number.isFinite(r)) continue;
    c0 = Math.min(c0, c);
    c1 = Math.max(c1, c);
    r0 = Math.min(r0, r);
    r1 = Math.max(r1, r);
  }
  if (!(c1 >= 0 && r1 >= 0 && c0 <= width && r0 <= height)) return null;
  return [Math.max(0, Math.floor(c0) - 1), Math.max(0, Math.floor(r0) - 1), Math.min(width, Math.ceil(c1) + 1), Math.min(height, Math.ceil(r1) + 1)];
}

/**
 * The overview to read: the coarsest whose pixels are still no larger than a
 * tile pixel. `scales` are each image's size relative to the full image
 * (1, 0.5, 0.25, …); `span` is how many full-resolution pixels the tile
 * covers across.
 */
export function pickOverview(scales, span) {
  const needed = TILE / Math.max(span, 1e-9);
  let best = 0;
  scales.forEach((s, i) => {
    if (s >= needed * 0.999 && s < scales[best]) best = i;
  });
  return best;
}

/**
 * Fills `place(offset, col, row)` for each of a tile's 256 × 256 pixels with
 * its source position, interpolated between control points.
 */
export function eachPixel(grid, steps, place) {
  const n = steps + 1,
    cell = TILE / steps;
  for (let py = 0; py < TILE; py++) {
    const gy = (py + 0.5) / cell,
      j = Math.min(Math.floor(gy), steps - 1),
      v = gy - j;
    for (let px = 0; px < TILE; px++) {
      const gx = (px + 0.5) / cell,
        i = Math.min(Math.floor(gx), steps - 1),
        u = gx - i;
      const a = (j * n + i) * 2,
        b = a + 2,
        c = a + n * 2,
        d = c + 2;
      const col = (1 - v) * ((1 - u) * grid[a] + u * grid[b]) + v * ((1 - u) * grid[c] + u * grid[d]);
      const row = (1 - v) * ((1 - u) * grid[a + 1] + u * grid[b + 1]) + v * ((1 - u) * grid[c + 1] + u * grid[d + 1]);
      place(py * TILE + px, col, row);
    }
  }
}

/** Value at the given fractions of a sorted array (percentiles), ignoring nothing. */
export function quantiles(sorted, ps) {
  return ps.map((p) => {
    if (!sorted.length) return NaN;
    const h = (sorted.length - 1) * p,
      lo = Math.floor(h);
    return sorted[lo] + (h - lo) * ((sorted[Math.min(lo + 1, sorted.length - 1)] ?? sorted[lo]) - sorted[lo]);
  });
}

/**
 * A band's statistics from a sample of its values: min, max, mean, and the
 * 2nd and 98th percentiles (the default stretch). Nodata and NaN are skipped.
 */
export function bandStats(values, nodata) {
  const kept = [];
  for (const v of values) if (Number.isFinite(v) && v !== nodata) kept.push(v);
  kept.sort((a, b) => a - b);
  if (!kept.length) return { count: 0, min: NaN, max: NaN, mean: NaN, p2: NaN, p98: NaN };
  let sum = 0;
  for (const v of kept) sum += v;
  const [p2, p98] = quantiles(kept, [0.02, 0.98]);
  return { count: kept.length, min: kept[0], max: kept[kept.length - 1], mean: sum / kept.length, p2, p98 };
}

/** "#rrggbb" to [r, g, b]. */
export const hexRGB = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** A 256-entry RGB lookup table from evenly spaced "#rrggbb" stops. */
export function ramp(stops) {
  const rgb = stops.map(hexRGB),
    out = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = (i / 255) * (rgb.length - 1),
      k = Math.min(Math.floor(t), rgb.length - 2),
      f = t - k;
    for (let c = 0; c < 3; c++) out[i * 3 + c] = Math.round(rgb[k][c] + f * (rgb[k + 1][c] - rgb[k][c]));
  }
  return out;
}

/** Elevation in metres as Mapbox's terrarium RGB, for MapLibre's raster-dem sources. */
export function terrarium(h, out, o) {
  const v = Math.max(0, Math.min(65535.996, h + 32768));
  out[o] = Math.floor(v / 256);
  out[o + 1] = Math.floor(v) % 256;
  out[o + 2] = Math.floor((v - Math.floor(v)) * 256);
  out[o + 3] = 255;
}

/**
 * Colours one tile into `rgba` (Uint8ClampedArray, 256 × 256 × 4).
 * `read(band, col, row)` gives a band's value at a source pixel, or NaN off
 * the image. `style`:
 *   { mode: "single", band, min, max, lut (Uint8Array 768), nodata }
 *   { mode: "rgb", bands: [r, g, b], min: [..], max: [..], nodata }
 *   { mode: "terrarium", band, nodata }
 */
export function paint(rgba, grid, steps, read, style) {
  const nodata = style.nodata;
  const missing = (v) => !Number.isFinite(v) || v === nodata;
  if (style.mode === "terrarium")
    eachPixel(grid, steps, (o, c, r) => {
      const v = read(style.band, c, r);
      if (missing(v)) rgba.fill(0, o * 4, o * 4 + 4);
      else terrarium(v, rgba, o * 4);
    });
  else if (style.mode === "rgb") {
    const [br, bg, bb] = style.bands;
    const scale = style.min.map((lo, i) => 255 / ((style.max[i] - lo) || 1));
    eachPixel(grid, steps, (o, c, r) => {
      const vr = read(br, c, r),
        vg = read(bg, c, r),
        vb = read(bb, c, r);
      const k = o * 4;
      if ((missing(vr) && missing(vg) && missing(vb)) || (vr === 0 && vg === 0 && vb === 0 && nodata === 0)) rgba.fill(0, k, k + 4);
      else {
        rgba[k] = (vr - style.min[0]) * scale[0];
        rgba[k + 1] = (vg - style.min[1]) * scale[1];
        rgba[k + 2] = (vb - style.min[2]) * scale[2];
        rgba[k + 3] = 255;
      }
    });
  } else {
    const lut = style.lut,
      lo = style.min,
      span = 255 / ((style.max - lo) || 1);
    eachPixel(grid, steps, (o, c, r) => {
      const v = read(style.band, c, r),
        k = o * 4;
      if (missing(v)) rgba.fill(0, k, k + 4);
      else {
        const i = Math.max(0, Math.min(255, Math.round((v - lo) * span))) * 3;
        rgba[k] = lut[i];
        rgba[k + 1] = lut[i + 1];
        rgba[k + 2] = lut[i + 2];
        rgba[k + 3] = 255;
      }
    });
  }
  return rgba;
}
