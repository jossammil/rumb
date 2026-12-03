// Layers whose features follow the map view (web/layers.js, mode "view"):
// after the map stops moving, each shown one asks its server for the
// features in the view, up to a page or two, and is redrawn. Loaded when the
// first such layer is in the stack.
import { isShown } from "../core/stack.js";
import { queryAll } from "./arcgis.js";
import { itemsAll } from "./ogcapi.js";
import { isLive, withIds } from "./layers.js";
import { fetchFailure, hostOf } from "./urls.js";

/** The most features a layer in view holds; zoom in for the rest. */
export const VIEW_LIMIT = 4000;
const DELAY = 450;

async function getJSON(url, signal) {
  let response;
  try {
    response = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer", signal });
  } catch (error) {
    throw new Error(fetchFailure(error, url));
  }
  if (!response.ok) throw new Error(hostOf(url) + " answered " + response.status + ".");
  return response.json();
}

export function startLive(app) {
  const map = app.atlas.map;
  let timer = 0,
    controller = null;
  // What each layer object last fetched (its view and query), so a redraw
  // that moves nothing asks nothing; a layer added again, or put back by
  // undo, is a new object and fetches.
  const last = new WeakMap();
  const failed = new Set();

  async function refresh({ force = false } = {}) {
    clearTimeout(timer);
    const { stack, groups, layers } = app.state;
    const live = layers.filter((l) => isLive(l) && stack.some((e) => e.id === l.id && isShown(e, groups)));
    if (!live.length) return;
    const b = map.getBounds();
    const bbox = [b.getWest(), Math.max(-85, b.getSouth()), b.getEast(), Math.min(85, b.getNorth())].map((v) => +v.toFixed(5));
    controller?.abort();
    const ctl = (controller = new AbortController());
    const get = (url) => getJSON(url, ctl.signal);
    // A pixel of the view, in degrees: finer detail would not show.
    const pixel = (bbox[2] - bbox[0]) / Math.max(256, map.getCanvas().clientWidth);
    let changed = false;
    for (const l of live) {
      const key = JSON.stringify([bbox, l.web.query]);
      if (!force && last.get(l) === key) continue;
      try {
        const q = l.web.query;
        app.status("Fetching " + l.name + " in view…", "loading");
        const { features, truncated } =
          q.kind === "arcgis"
            ? await queryAll(get, q, { where: q.where, bbox, limit: VIEW_LIMIT, simplify: l.web.geometry === "point" ? null : pixel, signal: ctl.signal })
            : await itemsAll(get, q.items, { bbox, limit: VIEW_LIMIT, page: 1000, signal: ctl.signal });
        if (ctl.signal.aborted) return;
        // The layer object stays the same (undo and autosave hold it); its features are replaced.
        const current = app.state.layers.find((x) => x.id === l.id);
        if (!current) continue;
        current.collection = { type: "FeatureCollection", features: withIds(features.filter((f) => f.geometry)) };
        current.truncated = truncated;
        last.set(current, key);
        failed.delete(l.id);
        changed = true;
      } catch (error) {
        if (ctl.signal.aborted || error.name === "AbortError") return;
        // Say it once per layer, not on every move.
        if (!failed.has(l.id)) app.notify(l.name + ": " + error.message);
        failed.add(l.id);
      }
    }
    if (changed) {
      app.renderAll();
      const cut = live.filter((l) => l.truncated);
      if (cut.length) app.status(cut.map((l) => l.name).join(", ") + ": the first " + VIEW_LIMIT.toLocaleString() + " features in view. Zoom in for the rest.", "ready");
    } else app.idleStatus();
  }
  map.on("moveend", () => {
    clearTimeout(timer);
    timer = setTimeout(() => refresh().catch(() => {}), DELAY);
  });
  return { refresh };
}
