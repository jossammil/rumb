// Projects kept on this device: the rules for version history, the undo
// stack and how a change is named ("remove Fire stations"). Pure; the
// IndexedDB side is data/idb.js and the wiring core/autosave.js.
// tests/projects.test.js.
import { LAYER_VIEW_KEYS } from "./state.js";
import { SYMBOLOGY_KEYS } from "../map/symbology.js";

/** Versions kept per project, the least time between automatic ones, and days in the trash. */
export const HISTORY_LIMIT = 50;
export const SNAPSHOT_INTERVAL = 5 * 60 * 1000;
export const TRASH_DAYS = 30;
export const UNDO_LIMIT = 100;
export const UNDO_BYTE_BUDGET = 150 * 1024 * 1024;

// Stable per-object token and cached byte estimate for GeoJSON collections so
// changedKeys() and UndoStack stay O(1) without stringifying megabytes of geometry.
const collectionIds = new WeakMap();
const collectionSizes = new WeakMap();
let nextCollectionId = 1;
function collectionToken(c) {
  if (!c || typeof c !== "object") return c;
  let id = collectionIds.get(c);
  if (!id) collectionIds.set(c, (id = nextCollectionId++));
  return id;
}
function coordBytes(coords) {
  if (!Array.isArray(coords)) return 0;
  if (typeof coords[0] === "number") return 24;
  let n = 0;
  for (let i = 0; i < coords.length; i++) n += coordBytes(coords[i]);
  return n;
}
function geomBytes(g) {
  if (!g) return 0;
  if (g.geometries) return g.geometries.reduce((s, x) => s + geomBytes(x), 0);
  return coordBytes(g.coordinates);
}
/** Fast, cached estimate of a FeatureCollection's in-memory byte footprint. */
export function estimateCollectionBytes(c) {
  if (!c || typeof c !== "object" || !Array.isArray(c.features)) return 0;
  const hit = collectionSizes.get(c);
  if (hit != null) return hit;
  let bytes = 64;
  for (const f of c.features) {
    const props = f?.properties ? Object.keys(f.properties).length * 48 : 0;
    bytes += 128 + props + geomBytes(f?.geometry);
  }
  collectionSizes.set(c, bytes);
  return bytes;
}

function normalizeLayersForDiff(layers) {
  if (!Array.isArray(layers)) return layers;
  return layers.map((l) => (l && typeof l === "object" && "collection" in l ? { ...l, collection: { __token: collectionToken(l.collection) } } : l));
}

/** State keys that change while looking around: not edits, not undo steps. */
export const PASSING_KEYS = new Set(["view", "inspector", "selected", "picks", "result", "sql"]);

const SYMBOLOGY = new Set(["measure", "category", "symbolRules", "palette", "classification", "count", "breaks", ...SYMBOLOGY_KEYS]);

/** JSON with object keys sorted, so equal states give equal text. */
export function stableJSON(value) {
  return JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v,
  );
}

/**
 * Whether a project's head (fingerprint `fingerprint`) becomes a new version
 * now. `versions` are { createdAt, fingerprint }. A forced version (before a
 * layer is added or removed, say) skips the interval, never a duplicate.
 */
export function shouldVersion(versions, fingerprint, now, { force = false } = {}) {
  const latest = versions.reduce((a, v) => (!a || v.createdAt > a.createdAt ? v : a), null);
  if (latest?.fingerprint === fingerprint) return false;
  return force || !latest || now - latest.createdAt >= SNAPSHOT_INTERVAL;
}

/** The versions past the limit, oldest first: the ones to delete. */
export function prunable(versions, limit = HISTORY_LIMIT) {
  return [...versions].sort((a, b) => b.createdAt - a.createdAt).slice(limit);
}

/** Trashed projects whose 30 days are up. */
export const expired = (projects, now) =>
  projects.filter((p) => p.deletedAt && now - p.deletedAt >= TRASH_DAYS * 24 * 60 * 60 * 1000);

/** A new project's name: "Untitled, Dec 3 10:42". */
export const untitled = (date = new Date()) =>
  "Untitled, " + date.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** A name for a copy that no other project has: "Name (copy)", "Name (copy 2)". */
export function copyName(name, taken) {
  const base = String(name).replace(/ \(copy(?: \d+)?\)$/, "");
  for (let n = 1; ; n++) {
    const next = base + (n === 1 ? " (copy)" : " (copy " + n + ")");
    if (!taken.includes(next)) return next;
  }
}

/** The layer ids a state draws or holds. */
const layerIds = (s) => new Set([...(s.layers || []).map((l) => l.id), ...(s.stack || []).map((e) => e.id)]);

/** An editable layer whose features were saved between two states (edit/session.js), or undefined. */
const editedLayer = (before, after) =>
  (after.layers || []).find((l) => l.editable && (before.layers || []).some((x) => x.id === l.id && x.collection !== l.collection));

/** Whether a change adds or removes a layer, or saves edits: worth a version of what came before. */
export function structural(before, after) {
  const a = layerIds(before),
    b = layerIds(after);
  return a.size !== b.size || [...a].some((id) => !b.has(id)) || !!editedLayer(before, after);
}

/** The keys whose values differ, ignoring PASSING_KEYS. */
export function changedKeys(before, after) {
  const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
  return [...keys].filter((k) => {
    if (PASSING_KEYS.has(k)) return false;
    const a = k === "layers" ? normalizeLayersForDiff(before?.[k]) : before?.[k];
    const b = k === "layers" ? normalizeLayersForDiff(after?.[k]) : after?.[k];
    return stableJSON(a) !== stableJSON(b);
  });
}

/**
 * Whether going from `before` to `after` is only a switch of the current
 * layer (which brings that layer's own view settings along): not an edit.
 */
export function onlySwitch(before, after) {
  if (before.active === after.active) return false;
  const free = new Set(["active", "layerViews", ...LAYER_VIEW_KEYS]);
  return changedKeys(before, after).every((k) => free.has(k));
}

/** A short name for a change, for "Undo …": "remove Fire stations", "change symbology". */
export function describeChange(before, after, nameOf = (id) => id) {
  const a = layerIds(before),
    b = layerIds(after);
  const added = [...b].filter((id) => !a.has(id)),
    removed = [...a].filter((id) => !b.has(id));
  if (added.length === 1 && !removed.length) return "add " + nameOf(added[0], after);
  if (removed.length === 1 && !added.length) return "remove " + nameOf(removed[0], before);
  if (added.length || removed.length) return "change layers";
  const keys = changedKeys(before, after);
  const renamed = (after.layers || []).find((l) => (before.layers || []).some((x) => x.id === l.id && x.name !== l.name));
  if (renamed) return "rename " + renamed.name;
  const edited = editedLayer(before, after);
  if (edited) return "save edits to " + edited.name;
  if (keys.includes("stack")) {
    const order = (s) => s.stack.map((e) => e.id).join();
    if (order(before) !== order(after)) return "move a layer";
    const shown = after.stack.find((e) => before.stack.some((x) => x.id === e.id && x.visible !== e.visible));
    if (shown) return (shown.visible ? "show " : "hide ") + nameOf(shown.id, after);
    const changed = after.stack.find((e) => before.stack.some((x) => x.id === e.id && stableJSON(x) !== stableJSON(e)));
    if (changed) return "change " + nameOf(changed.id, after);
  }
  if (keys.includes("groups")) return "change groups";
  if (keys.includes("filter")) return after.filter ? "set the filter" : "clear the filter";
  if (keys.includes("bookmarks")) return "change bookmarks";
  if (keys.includes("layouts")) return "change print layouts";
  if (keys.includes("styles")) return "change saved styles";
  if (keys.includes("stories")) return "change the story";
  if (keys.some((k) => SYMBOLOGY.has(k))) return "change symbology";
  if (keys.some((k) => LAYER_VIEW_KEYS.includes(k))) return "change analysis settings";
  if (keys.includes("comparisons") || keys.includes("compareLayer")) return "change Compare";
  if (keys.includes("active")) return "switch layer";
  return "change settings";
}

/**
 * Undo and redo of labelled steps, each { label, before, after }: the app
 * applies `before` to undo and `after` to redo. At most `max` steps and
 * `maxBytes` of unique retained layer collections are kept.
 * (Pocket R's UndoStack, holding states rather than functions.)
 */
export class UndoStack {
  constructor({ max = UNDO_LIMIT, maxBytes = UNDO_BYTE_BUDGET, onChange } = {}) {
    this.max = max;
    this.maxBytes = maxBytes;
    this.onChange = onChange;
    this.done = [];
    this.undone = [];
  }
  /** Estimated bytes of unique layer collections held across undo and redo. */
  get bytes() {
    const seen = new Set();
    let total = 0;
    const scan = (state) => {
      for (const l of state?.layers || []) {
        const c = l?.collection;
        if (c && !seen.has(c)) {
          seen.add(c);
          total += estimateCollectionBytes(c);
        }
      }
    };
    for (const s of this.done) {
      scan(s.before);
      scan(s.after);
    }
    for (const s of this.undone) {
      scan(s.before);
      scan(s.after);
    }
    return total;
  }
  /** Records a step that has just happened. */
  push(step) {
    this.done.push(step);
    this.undone = [];
    while (this.done.length > this.max) this.done.shift();
    while (this.done.length > 1 && this.maxBytes > 0 && this.bytes > this.maxBytes) this.done.shift();
    this.onChange?.(this);
  }
  get canUndo() {
    return this.done.length > 0;
  }
  get canRedo() {
    return this.undone.length > 0;
  }
  get undoLabel() {
    return this.done.at(-1)?.label || "";
  }
  get redoLabel() {
    return this.undone.at(-1)?.label || "";
  }
  /** The step to undo (its `before` is what to apply), or null. */
  undo() {
    const step = this.done.pop();
    if (!step) return null;
    this.undone.push(step);
    this.onChange?.(this);
    return step;
  }
  /** The step to redo (its `after` is what to apply), or null. */
  redo() {
    const step = this.undone.pop();
    if (!step) return null;
    this.done.push(step);
    this.onChange?.(this);
    return step;
  }
  clear() {
    this.done = [];
    this.undone = [];
    this.onChange?.(this);
  }
}
