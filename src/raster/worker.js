// The raster worker: opens GeoTIFFs (a local file read by range through its
// Blob, or a cloud-optimized GeoTIFF at a URL read by HTTP range requests),
// and turns them into map tiles: the overview that suits the zoom, warped to
// Web Mercator, coloured, and encoded as PNG. Also reads pixel values for
// Identify and the raster tools.
import { fromBlob, fromUrl } from "geotiff";
import proj4 from "proj4";
import { epsgOf, definition } from "./crs.js";
import { TILE, bandStats, controlGrid, gridWindow, paint, pickOverview, ramp, toMercator } from "./warp.js";

const STEPS = 8;
const rasters = new Map();

// `metres`: how many metres one unit of the system is (null for degrees).
function transformer(code) {
  const def = definition(code);
  if (def === "longlat") return { forward: (p) => p, inverse: (p) => p, metres: null };
  if (def === "mercator") return { forward: toMercator, inverse: (p) => proj4("EPSG:3857", "EPSG:4326", p), metres: 1 };
  if (!def) return null;
  const t = proj4("EPSG:4326", def);
  const metres = /us-ft|US survey foot|Foot_US/i.test(def) ? 1200 / 3937 : /\+units=ft|"foot"|Foot"/i.test(def) ? 0.3048 : 1;
  return { forward: (p) => t.forward(p), inverse: (p) => t.inverse(p), metres };
}

async function open({ id, file, url, code }) {
  const tiff = file ? await fromBlob(file) : await fromUrl(url, { allowFullFile: false });
  const count = await tiff.getImageCount();
  const images = [];
  for (let i = 0; i < count; i++) {
    const image = await tiff.getImage(i);
    // Masks (NewSubfileType bit 4) are not overviews.
    if (i > 0 && (image.fileDirectory.getValue("NewSubfileType") ?? 0) & 4) continue;
    images.push(image);
  }
  const full = images[0];
  const width = full.getWidth(),
    height = full.getHeight();
  const keys = full.getGeoKeys() || {};
  const epsg = code || epsgOf(keys);
  const t = epsg ? transformer(epsg) : null;
  if (!t) {
    const error = new Error(epsg ? `rumb does not know EPSG:${epsg}, the coordinate system of this raster.` : "This raster does not say which coordinate system it uses.");
    error.code = "crs";
    error.epsg = epsg || null;
    throw error;
  }
  const [ox, oy] = full.getOrigin(),
    [rx, ry] = full.getResolution();
  const toPixel = (lonlat) => {
    const p = t.forward(lonlat);
    return p && Number.isFinite(p[0]) ? [(p[0] - ox) / rx, (p[1] - oy) / ry] : null;
  };
  const toLonLat = (c, r) => t.inverse([ox + c * rx, oy + r * ry]);
  const bands = full.getSamplesPerPixel();
  const nodataText = full.getGDALNoData();
  const nodata = nodataText == null ? null : Number(nodataText);
  // Bounds in longitude/latitude from points along the edges.
  let w = Infinity,
    s = Infinity,
    e = -Infinity,
    n = -Infinity;
  for (let k = 0; k <= 16; k++)
    for (const [c, r] of [
      [(width * k) / 16, 0],
      [(width * k) / 16, height],
      [0, (height * k) / 16],
      [width, (height * k) / 16],
    ]) {
      const [lon, lat] = toLonLat(c, r);
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
      w = Math.min(w, lon);
      e = Math.max(e, lon);
      s = Math.min(s, lat);
      n = Math.max(n, lat);
    }
  // Statistics from the smallest overview (or the image, when it is small).
  const smallest = images.reduce((a, b) => (b.getWidth() < a.getWidth() ? b : a));
  const sample = await smallest.readRasters({ interleave: false, width: Math.min(smallest.getWidth(), 512), height: Math.min(smallest.getHeight(), 512) });
  const stats = Array.from(sample, (values) => bandStats(values, nodata));
  const format = full.getSampleFormat() ?? 1;
  const bits = full.getBitsPerSample() ?? 8;
  const dtype = (format === 3 ? "float" : format === 2 ? "int" : "uint") + bits;
  const photometric = full.fileDirectory.getValue("PhotometricInterpretation");
  // A cell's ground size in metres, for slopes (at the middle latitude for degrees).
  const midLat = (s + n) / 2;
  const cell = t.metres
    ? [Math.abs(rx) * t.metres, Math.abs(ry) * t.metres]
    : [Math.abs(rx) * 111320 * Math.cos((midLat * Math.PI) / 180), Math.abs(ry) * 110574];
  rasters.set(id, { tiff, images, width, height, toPixel, nodata, bands, dtype, cell, means: stats.map((x) => x.mean) });
  return {
    width,
    height,
    bands,
    dtype,
    epsg,
    nodata,
    bbox: [w, s, e, n],
    resolution: [Math.abs(rx), Math.abs(ry)],
    overviews: images.length - 1,
    rgb: photometric === 2 && bands >= 3,
    stats,
  };
}

function compile(style, r) {
  if (style.mode === "single") return { ...style, lut: style.lut || ramp(style.palette), nodata: style.nodata ?? r.nodata };
  return { ...style, nodata: style.nodata ?? r.nodata };
}

async function tile({ id, z, x, y, style }) {
  const r = rasters.get(id);
  if (!r) throw new Error("This raster is no longer open.");
  const grid = controlGrid(z, x, y, r.toPixel, STEPS);
  const window = gridWindow(grid, r.width, r.height);
  if (!window) return blank();
  // How many full-resolution pixels the tile spans across, at its middle row.
  const mid = (STEPS / 2) * (STEPS + 1) * 2;
  const span = Math.hypot(grid[mid + STEPS * 2] - grid[mid], grid[mid + STEPS * 2 + 1] - grid[mid + 1]);
  const scales = r.images.map((im) => im.getWidth() / r.width);
  const level = pickOverview(scales, span);
  const image = r.images[level],
    s = scales[level];
  const iw = image.getWidth(),
    ih = image.getHeight();
  const win = [Math.floor(window[0] * s), Math.floor(window[1] * s), Math.min(iw, Math.ceil(window[2] * s)), Math.min(ih, Math.ceil(window[3] * s))];
  if (win[2] <= win[0] || win[3] <= win[1]) return blank();
  if (style.mode === "hillshade") return encode(await hillshade(r, image, s, win, grid, style));
  const used = style.mode === "rgb" ? style.bands : [style.band];
  const samples = [...new Set(used)];
  const data = await image.readRasters({ window: win, samples, interleave: false });
  const ww = win[2] - win[0],
    wh = win[3] - win[1];
  const byBand = new Map(samples.map((b, i) => [b, data[i]]));
  // Pictures show their pixels (nearest); elevation is interpolated
  // (bilinear), held at the image's edge, and nodata inside it becomes the
  // band's mean, so the hillshade has no cliffs.
  const read =
    style.mode === "terrarium"
      ? (band, c, row) => {
          const values = byBand.get(band),
            fill = r.means[band];
          const x = Math.min(Math.max(c * s - 0.5, win[0]), win[2] - 1) - win[0],
            y = Math.min(Math.max(row * s - 0.5, win[1]), win[3] - 1) - win[1];
          const x0 = Math.floor(x),
            y0 = Math.floor(y),
            x1 = Math.min(x0 + 1, ww - 1),
            y1 = Math.min(y0 + 1, wh - 1),
            fx = x - x0,
            fy = y - y0;
          const at = (i, j) => {
            const v = values[j * ww + i];
            return v === r.nodata || !Number.isFinite(v) ? fill : v;
          };
          return (1 - fy) * ((1 - fx) * at(x0, y0) + fx * at(x1, y0)) + fy * ((1 - fx) * at(x0, y1) + fx * at(x1, y1));
        }
      : (band, c, row) => {
          const cc = Math.floor(c * s) - win[0],
            rr = Math.floor(row * s) - win[1];
          if (cc < 0 || rr < 0 || cc >= ww || rr >= wh) return NaN;
          return byBand.get(band)[rr * ww + cc];
        };
  return encode(paint(new Uint8ClampedArray(TILE * TILE * 4), grid, STEPS, read, compile(style, r)));
}

const GRAY = ramp(["#000000", "#ffffff"]);

/**
 * Shade (0 dark to 1 lit) for each pixel of a window, by Horn's method as
 * GDAL computes it: the window is read with a pixel of margin so slopes at
 * its edge see their neighbours; nodata pixels are NaN.
 */
async function hillshade(r, image, s, win, grid, style) {
  const iw = image.getWidth(),
    ih = image.getHeight();
  const pad = [Math.max(0, win[0] - 1), Math.max(0, win[1] - 1), Math.min(iw, win[2] + 1), Math.min(ih, win[3] + 1)];
  const [z] = await image.readRasters({ window: pad, samples: [style.band], interleave: false });
  const pw = pad[2] - pad[0],
    ph = pad[3] - pad[1];
  const dx = r.cell[0] / s,
    dy = r.cell[1] / s;
  const alt = (style.altitude * Math.PI) / 180,
    az = (style.azimuth * Math.PI) / 180,
    zf = style.exaggeration;
  const shade = new Float32Array(pw * ph).fill(NaN);
  const at = (x, y) => {
    const v = z[Math.min(ph - 1, Math.max(0, y)) * pw + Math.min(pw - 1, Math.max(0, x))];
    return v === r.nodata || !Number.isFinite(v) ? NaN : v;
  };
  for (let y = 0; y < ph; y++)
    for (let x = 0; x < pw; x++) {
      const e = at(x, y);
      if (Number.isNaN(e)) continue;
      // Missing neighbours take the centre's height.
      const v = (i, j) => {
        const w = at(x + i, y + j);
        return Number.isNaN(w) ? e : w;
      };
      const a = v(-1, -1),
        b = v(0, -1),
        c = v(1, -1),
        d = v(-1, 0),
        f = v(1, 0),
        g = v(-1, 1),
        h = v(0, 1),
        i = v(1, 1);
      const gx = (c + 2 * f + i - (a + 2 * d + g)) / (8 * dx),
        gy = (g + 2 * h + i - (a + 2 * b + c)) / (8 * dy);
      const slope = Math.atan(zf * Math.hypot(gx, gy)),
        aspect = Math.atan2(gy, -gx);
      shade[y * pw + x] = Math.max(0, Math.sin(alt) * Math.cos(slope) + Math.cos(alt) * Math.sin(slope) * Math.cos(az - Math.PI / 2 - aspect));
    }
  const read = (band, c, row) => {
    const cc = Math.floor(c * s) - pad[0],
      rr = Math.floor(row * s) - pad[1];
    if (cc < 0 || rr < 0 || cc >= pw || rr >= ph) return NaN;
    return shade[rr * pw + cc];
  };
  return paint(new Uint8ClampedArray(TILE * TILE * 4), grid, STEPS, read, { mode: "single", band: 0, min: 0, max: 1, lut: GRAY, nodata: null });
}

async function encode(rgba) {
  const canvas = new OffscreenCanvas(TILE, TILE);
  canvas.getContext("2d").putImageData(new ImageData(rgba, TILE, TILE), 0, 0);
  return (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer();
}

// A transparent tile for the parts of the map the raster does not cover.
let empty = null;
async function blank() {
  empty ??= encode(new Uint8ClampedArray(TILE * TILE * 4));
  return (await empty).slice(0);
}

/** Band values at longitude/latitude points (full resolution, nearest pixel); null off the image or at nodata. */
async function values({ id, points }) {
  const r = rasters.get(id);
  if (!r) throw new Error("This raster is no longer open.");
  const out = [];
  for (const p of points) {
    const px = r.toPixel(p);
    const c = px && Math.floor(px[0]),
      row = px && Math.floor(px[1]);
    if (!px || c < 0 || row < 0 || c >= r.width || row >= r.height) {
      out.push(null);
      continue;
    }
    const data = await r.images[0].readRasters({ window: [c, row, c + 1, row + 1], interleave: false });
    out.push(Array.from(data, (band) => (band[0] === r.nodata || !Number.isFinite(band[0]) ? null : band[0])));
  }
  return out;
}

/**
 * The cells of the full image whose centres fall inside a polygon or
 * multipolygon (even-odd, so holes and separate parts count right), by rows:
 * { r0, rows: [[c0, c1, c0, c1, …], …] } of half-open column spans, clipped
 * to the image; null when it misses the image.
 */
function cellsInside(r, geometry) {
  const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.type === "MultiPolygon" ? geometry.coordinates : [];
  const edges = [];
  let rMin = Infinity,
    rMax = -Infinity;
  for (const poly of polygons)
    for (const ring of poly) {
      const px = ring.map((p) => r.toPixel(p));
      if (px.some((q) => !q)) continue;
      for (let i = 0; i < px.length - 1; i++) {
        const [a, b] = [px[i], px[i + 1]];
        if (a[1] === b[1]) continue;
        edges.push(a[1] < b[1] ? [a[0], a[1], b[0], b[1]] : [b[0], b[1], a[0], a[1]]);
        rMin = Math.min(rMin, a[1], b[1]);
        rMax = Math.max(rMax, a[1], b[1]);
      }
    }
  const r0 = Math.max(0, Math.floor(rMin)),
    r1 = Math.min(r.height, Math.ceil(rMax));
  if (!edges.length || r1 <= r0) return null;
  const rows = [];
  let c0 = Infinity,
    c1 = -Infinity;
  for (let row = r0; row < r1; row++) {
    const y = row + 0.5;
    const xs = [];
    for (const [ax, ay, bx, by] of edges) if (y >= ay && y < by) xs.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
    xs.sort((m, n) => m - n);
    const spans = [];
    for (let k = 0; k + 1 < xs.length; k += 2) {
      // Cells whose centre (c + 0.5) is in [xs[k], xs[k + 1]).
      const from = Math.max(0, Math.ceil(xs[k] - 0.5)),
        to = Math.min(r.width, Math.ceil(xs[k + 1] - 0.5));
      if (to > from) {
        spans.push(from, to);
        c0 = Math.min(c0, from);
        c1 = Math.max(c1, to);
      }
    }
    rows.push(spans);
  }
  return c1 > c0 ? { r0, c0, c1, rows } : null;
}

const MAX_WINDOW = 64e6;

/** Statistics of one band inside each zone: { count, sum, mean, min, max, std } (count 0 and nulls when none). */
async function zonal({ id, band, zones }) {
  const r = rasters.get(id);
  if (!r) throw new Error("This raster is no longer open.");
  const out = [];
  for (const geometry of zones) {
    const cells = geometry && cellsInside(r, geometry);
    let count = 0,
      sum = 0,
      sq = 0,
      min = Infinity,
      max = -Infinity;
    if (cells) {
      const { r0, c0, c1, rows } = cells;
      const w = c1 - c0;
      if (w * rows.length > MAX_WINDOW) throw new Error("A zone covers more than 64 million cells of this raster.");
      const [values] = await r.images[0].readRasters({ window: [c0, r0, c1, r0 + rows.length], samples: [band], interleave: false });
      rows.forEach((spans, j) => {
        for (let k = 0; k < spans.length; k += 2)
          for (let c = spans[k]; c < spans[k + 1]; c++) {
            const v = values[j * w + (c - c0)];
            if (v === r.nodata || !Number.isFinite(v)) continue;
            count++;
            sum += v;
            sq += v * v;
            if (v < min) min = v;
            if (v > max) max = v;
          }
      });
    }
    const mean = count ? sum / count : null;
    out.push({
      count,
      sum: count ? sum : null,
      mean,
      min: count ? min : null,
      max: count ? max : null,
      // The population standard deviation, as terra's and QGIS's zonal statistics give it.
      std: count ? Math.sqrt(Math.max(0, sq / count - mean * mean)) : null,
    });
  }
  return out;
}

/** Every band's value at each point (null off the raster or at nodata), read in one pass for rasters that fit. */
async function sample({ id, points }) {
  const r = rasters.get(id);
  if (!r) throw new Error("This raster is no longer open.");
  if (r.width * r.height * r.bands > MAX_WINDOW) return values({ id, points });
  const bands = await r.images[0].readRasters({ interleave: false });
  return points.map((p) => {
    const px = r.toPixel(p);
    const c = px && Math.floor(px[0]),
      row = px && Math.floor(px[1]);
    if (!px || c < 0 || row < 0 || c >= r.width || row >= r.height) return null;
    return Array.from(bands, (band) => {
      const v = band[row * r.width + c];
      return v === r.nodata || !Number.isFinite(v) ? null : v;
    });
  });
}

self.onmessage = async ({ data }) => {
  const { id, type } = data;
  try {
    let result,
      transfer = [];
    if (type === "open") result = await open(data);
    else if (type === "tile") {
      result = await tile(data);
      if (result) transfer = [result];
    } else if (type === "values") result = await values(data);
    else if (type === "zonal") result = await zonal(data);
    else if (type === "sample") result = await sample(data);
    else if (type === "close") result = rasters.delete(id);
    else throw new Error("Unknown raster request.");
    self.postMessage({ id: data.call, ok: true, result }, transfer);
  } catch (error) {
    self.postMessage({ id: data.call, ok: false, error: error.message, code: error.code, epsg: error.epsg });
  }
};
