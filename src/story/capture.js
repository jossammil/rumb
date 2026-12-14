// Map scenes in rumb: what a scene keeps of the map (the layers in the
// stack with their looks, labels and groups, each layer's view settings,
// roads, places, the grid and the filter, and the camera), a thumbnail of
// it, and putting a scene back on the map the way opening a project does.
// The selection is left out: a scene shows the map, not a click. An
// analysis result is kept only while the map shows it (clusters).
// snapshotScene, scenePatch and missingLayers are pure: tests/story.test.js.
import { LAYER_VIEW_KEYS } from "../core/state.js";
import { normalizeGroups, normalizeStack } from "../core/stack.js";
import { moveDuration } from "../ui/motion.js";

const SKIP = new Set(["selected", "picks", "inspector"]);
/** The view keys a scene keeps for each layer. */
export const SCENE_VIEW_KEYS = LAYER_VIEW_KEYS.filter((k) => !SKIP.has(k));

const copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

function sceneView(view) {
  if (!view) return null;
  const out = {};
  for (const k of SCENE_VIEW_KEYS) if (view[k] !== undefined) out[k] = copy(view[k]);
  if (out.mode !== "cluster") delete out.result;
  return out;
}

/** What a scene keeps of the map in `state` (rumb's state). */
export function snapshotScene(state) {
  const views = {};
  for (const e of state.stack) {
    const v = sceneView(e.id === state.active ? state : state.layerViews?.[e.id]);
    if (v) views[e.id] = v;
  }
  return {
    active: state.active,
    stack: copy(state.stack),
    groups: copy(state.groups || []),
    views,
    roads: state.roads,
    places: state.places,
    graticule: !!state.graticule,
    filter: copy(state.filter ?? null),
    filterMode: state.filterMode,
  };
}

/** The scene's layers that this project can no longer draw. */
export function missingLayers(snapshot, isKnown) {
  return (snapshot?.stack || []).map((e) => e?.id).filter((id) => typeof id === "string" && !isKnown(id));
}

const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => obj[k] !== undefined).map((k) => [k, obj[k]]));

/**
 * The store patch that puts a scene's map back over `state`: its stack and
 * groups, its current layer with that layer's view, the other layers' views
 * in layerViews (the layer current now keeps its own, as switching layers
 * does), roads, places, the grid and the filter. Layers the project no
 * longer has are left out; null when none are left.
 */
export function scenePatch(state, snapshot, isKnown = () => true) {
  if (!snapshot || !Array.isArray(snapshot.stack)) return null;
  const entries = snapshot.stack.filter((e) => typeof e?.id === "string" && isKnown(e.id));
  if (!entries.length) return null;
  const active = entries.some((e) => e.id === snapshot.active) ? snapshot.active : entries.at(-1).id;
  const groups = Array.isArray(snapshot.groups) ? normalizeGroups(snapshot.groups) : state.groups;
  const stack = normalizeStack(copy(entries), active, isKnown, groups);
  const views = snapshot.views || {};
  const layerViews = { ...state.layerViews };
  if (state.active !== active) layerViews[state.active] = pick(state, LAYER_VIEW_KEYS);
  for (const e of stack) if (e.id !== active && views[e.id]) layerViews[e.id] = { ...layerViews[e.id], ...copy(views[e.id]) };
  delete layerViews[active];
  const own = copy(views[active] || {});
  const patch = {
    ...own,
    result: own.mode === "cluster" ? (own.result ?? null) : null,
    selected: null,
    picks: [],
    active,
    compareLayer: active,
    stack,
    groups,
    layerViews,
  };
  if (snapshot.roads === "above" || snapshot.roads === "below") patch.roads = snapshot.roads;
  if (["above", "below", "none"].includes(snapshot.places)) patch.places = snapshot.places;
  if (typeof snapshot.graticule === "boolean") patch.graticule = snapshot.graticule;
  if ("filter" in snapshot) {
    patch.filter = copy(snapshot.filter ?? null);
    if (snapshot.filterMode === "dim" || snapshot.filterMode === "hide") patch.filterMode = snapshot.filterMode;
  }
  return patch;
}

/** Whether rumb can draw a layer id: the reference, a project layer, or a library layer. */
export const knownLayer = (app) => (id) => id === app.ws.ref.id || app.state.layers.some((l) => l.id === id) || !!app.ws.meta(id);

/** The map's view now: { center, zoom, bearing, pitch }. */
export function currentView(map) {
  return { center: map.getCenter().toArray(), zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() };
}

/** A small JPEG of the map's canvas, cropped to fill w × h. */
export function thumbnail(canvas, w = 192, h = 120) {
  const out = document.createElement("canvas");
  out.width = w;
  out.height = h;
  const ctx = out.getContext("2d");
  const scale = Math.max(w / canvas.width, h / canvas.height);
  const dw = canvas.width * scale,
    dh = canvas.height * scale;
  try {
    ctx.drawImage(canvas, (w - dw) / 2, (h - dh) / 2, dw, dh);
    return out.toDataURL("image/jpeg", 0.72);
  } catch {
    return null;
  }
}

/** A map scene's stage and thumbnail from the map as it is now. */
export function captureScene(app) {
  const { map } = app.atlas;
  return {
    stage: { type: "map", view: currentView(map), snapshot: snapshotScene(app.state) },
    thumb: thumbnail(map.getCanvas()),
  };
}

/** Moves the camera to a view by a transition ({ kind, ms }); resolves when it arrives. */
export function moveCamera(map, view, { kind = "fly", ms = 0 } = {}) {
  const duration = kind === "jump" || kind === "fade" ? 0 : moveDuration(ms);
  const target = { center: view.center, zoom: view.zoom, bearing: view.bearing || 0, pitch: view.pitch || 0 };
  if (!duration) {
    map.jumpTo(target);
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      map.off("moveend", done);
      resolve();
    };
    // A move another one interrupts still ends; the timer covers one that never starts.
    const timer = setTimeout(done, duration + 1500);
    map.once("moveend", done);
    if (kind === "ease") map.easeTo({ ...target, duration });
    else map.flyTo({ ...target, duration, essential: true });
  });
}

/**
 * Puts a scene on the map: its layers and looks as a project restore does
 * (the layers it needs are read first), then the camera by the transition.
 * Returns the ids of layers it could not show.
 */
export async function applyScene(app, scene, transition = scene.transition) {
  const { stage } = scene;
  if (stage.type !== "map") return [];
  const isKnown = knownLayer(app);
  const missing = missingLayers(stage.snapshot, isKnown);
  const patch = scenePatch(app.state, stage.snapshot, isKnown);
  if (patch) {
    app.analysis.cancel();
    app.store.set(patch);
    await app.loadStack();
    await app.ensureTables();
    await app.ensureDerived();
    app.filter.drawShape();
    app.renderAll();
  }
  if (app.state.view !== "map") app.setView("map", true);
  await moveCamera(app.atlas.map, stage.view, transition);
  return missing;
}
