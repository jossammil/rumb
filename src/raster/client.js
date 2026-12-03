// Talks to the raster worker (raster/worker.js): opens a layer's GeoTIFF the
// first time its tiles or values are asked for, and answers MapLibre's
// cog:// tile requests. Loaded with the first raster.
import { workerStyle } from "./layers.js";

let worker = null,
  nextCall = 0;
const pending = new Map();
// Layer id → the promise of its open file's description in the worker.
const opened = new Map();

function ensureWorker() {
  if (worker) return worker;
  worker = new Worker(new URL("raster-worker.js", document.baseURI), { type: "module" });
  worker.onmessage = ({ data }) => {
    const call = pending.get(data.id);
    if (!call) return;
    pending.delete(data.id);
    if (data.ok) call.resolve(data.result);
    else call.reject(Object.assign(new Error(data.error), { code: data.code, epsg: data.epsg }));
  };
  worker.onerror = (event) => {
    const error = new Error(event.message || "The raster worker failed to load.");
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
    opened.clear();
    worker = null;
  };
  return worker;
}

function ask(message, transfer = []) {
  return new Promise((resolve, reject) => {
    const call = ++nextCall;
    pending.set(call, { resolve, reject });
    ensureWorker().postMessage({ ...message, call }, transfer);
  });
}

/**
 * Opens a GeoTIFF under an id: { file } or { url }, and `crs` (an EPSG code)
 * when the file does not say. Resolves to what it holds: { width, height,
 * bands, dtype, epsg, nodata, bbox, resolution, overviews, rgb, stats }.
 */
export function open(id, { file, url, crs }) {
  const p = ask({ type: "open", id, file, url, code: crs || null });
  opened.set(id, p);
  p.catch(() => opened.delete(id));
  return p;
}

/** Forgets an open raster (its layer was removed). */
export function close(id) {
  if (!opened.has(id)) return;
  opened.delete(id);
  ask({ type: "close", id }).catch(() => {});
}

/** Whether a layer's raster is open in the worker. */
export const isOpen = (id) => opened.has(id);
/** The ids of the rasters open in the worker. */
export const openIds = () => [...opened.keys()];

/**
 * The cog:// protocol for MapLibre: cog://<layer>/<style key>/<z>/<x>/<y>.
 * `lookup(id)` gives { raster, file } for a layer, opened on first use.
 */
export async function tile(params, abort, lookup) {
  const m = /^cog:\/\/([^/]+)\/([^/]+)\/(\d+)\/(\d+)\/(\d+)/.exec(params.url);
  if (!m) throw new Error("Not a raster tile: " + params.url);
  const [, id, key, z, x, y] = m;
  await ensure(id, lookup);
  if (abort?.signal?.aborted) throw new DOMException("Tile canceled", "AbortError");
  // "dem-<band>": heights as terrarium RGB for 3D terrain; otherwise the layer's look.
  const dem = /^dem-(\d+)$/.exec(key);
  const style = dem ? { mode: "terrarium", band: Number(dem[1]) } : workerStyle(lookup(id).raster);
  const data = await ask({ type: "tile", id, z: Number(z), x: Number(x), y: Number(y), style });
  return { data };
}

async function ensure(id, lookup) {
  if (opened.has(id)) return opened.get(id);
  const l = lookup(id);
  if (!l?.raster) throw new Error("No raster layer " + id + ".");
  if (!l.raster.url && !l.file) throw new Error("The file for " + id + " is not on this device.");
  return open(id, { file: l.file, url: l.raster.url, crs: l.raster.crs });
}

/** Band values at [lon, lat] points (null off the raster or at nodata). */
export async function values(id, points, lookup) {
  await ensure(id, lookup);
  return ask({ type: "values", id, points });
}

/** Statistics of a band inside each zone (GeoJSON polygon geometries): [{ count, sum, mean, min, max, std }]. */
export async function zonal(id, band, zones, lookup) {
  await ensure(id, lookup);
  return ask({ type: "zonal", id, band, zones });
}

/** Every band's value at each [lon, lat] point (null off the raster; null bands at nodata). */
export async function sample(id, points, lookup) {
  await ensure(id, lookup);
  return ask({ type: "sample", id, points });
}
