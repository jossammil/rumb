// Autosave, version history and undo for the open project, loaded after the
// first map. Changes are saved to this browser (data/idb.js) a moment after
// they happen; a version is kept before a layer is added or removed and at
// most every five minutes otherwise (core/projects.js). Undo steps are
// states: undoing applies the state before the change, as opening a project
// does. The project in use reopens on the next visit to the region.
import { specOf } from "../data/formats.js";
import { digest, openProjects, sampleDigest } from "../data/idb.js";
import {
  changedKeys,
  copyName,
  describeChange,
  onlySwitch,
  PASSING_KEYS,
  stableJSON,
  structural,
  UndoStack,
  untitled,
} from "./projects.js";
import { report } from "../ui/dom.js";
import { normalizeState } from "./state.js";

const SAVE_DELAY = 1000,
  STEP_DELAY = 400;
// Files larger than this are keyed by samples of their bytes (idb.sampleDigest).
const BIG_FILE = 64 * 2 ** 20;
const NO_FEATURES = Object.freeze({ type: "FeatureCollection", features: Object.freeze([]) });

/** A state to keep: its layers' features by reference, everything else copied. */
function snapshot(state) {
  const { layers, result, ...rest } = state;
  const copy = (v) => (typeof structuredClone === "function" ? structuredClone(v) : JSON.parse(JSON.stringify(v)));
  return { ...copy(rest), layers: (layers || []).map(({ collection, ...l }) => ({ ...copy(l), collection })) };
}

/**
 * Starts autosave. `fresh`: the app opened a shared link or a project file,
 * so it starts a new project instead of reopening the last one.
 */
export async function startAutosave(app, { fresh = false } = {}) {
  const region = app.catalog.region.id;
  const currentKey = "current:" + region;
  const listeners = new Set();
  let project = null, // { id, name, revision }
    stale = false,
    suspended = false;
  const store = await openProjects({
    onRemote(m) {
      if (m.type === "reset") {
        suspended = true;
        again = false;
        clearTimeout(timer);
        clearTimeout(stepTimer);
        store?.close();
      } else if (m.type === "saved" && m.id === project?.id && m.revision !== project.revision) stale = true;
      for (const fn of listeners) fn(m);
    },
  });
  if (!store) return null;
  store.purge().catch(() => {});

  // Layer features and imported files become blobs named by their hash,
  // computed once per object; a blob already stored is not made again.
  const keys = new WeakMap(),
    stored = new Set();
  async function blobFor(value, make) {
    let key = keys.get(value);
    if (key && stored.has(key)) return { key };
    const blob = make();
    if (!key) {
      // Big files (rasters) are keyed by samples, not read whole.
      key = blob.size > BIG_FILE ? await sampleDigest(blob) : await digest(new Uint8Array(await blob.arrayBuffer()));
      keys.set(value, key);
    }
    return { key, blob };
  }

  /** The open project as a head ({ state, camera, inputs }), its blobs and fingerprint. */
  async function capture() {
    const { state } = app;
    const blobs = [];
    const layers = [];
    for (const { truncated, ...l } of state.layers) {
      // Features that follow the view are fetched again on opening, not kept.
      const collection = l.web?.mode === "view" ? NO_FEATURES : l.collection;
      const b = await blobFor(collection, () => new Blob([JSON.stringify(collection)], { type: "application/geo+json" }));
      blobs.push(b);
      layers.push({ ...l, collection: { blob: b.key } });
    }
    const inputs = [];
    for (const [table, input] of app.ws.inputs) {
      const spec = specOf(input);
      const files = [];
      for (const file of spec.files) {
        const b = await blobFor(file, () => file);
        blobs.push(b);
        files.push({ name: file.name, size: file.size, type: file.type, key: b.key });
      }
      inputs.push({ table, main: spec.main, reader: spec.reader, label: spec.label, ...(spec.choices && { choices: spec.choices }), files });
    }
    // GeoTIFF files, for the raster layers the project has.
    const rasters = [];
    for (const [id, file] of app.rasterFiles || []) {
      if (!state.layers.some((l) => l.id === id)) continue;
      const b = await blobFor(file, () => file);
      blobs.push(b);
      rasters.push({ id, name: file.name, size: file.size, type: file.type, key: b.key });
    }
    const { result, ...rest } = state;
    const head = { state: { ...rest, result, layers }, camera: app.atlas.camera(), inputs, ...(rasters.length && { rasters }) };
    const kept = Object.fromEntries(Object.entries(head.state).filter(([k]) => !PASSING_KEYS.has(k)));
    return { head, blobs, fingerprint: await digest(stableJSON({ state: kept, inputs, rasters })) };
  }

  /** A head back as { state, inputs } for files.openProject. */
  async function expand(head) {
    const blob = async (key) => {
      const b = await store.getBlob(key);
      if (!b) throw new Error("Part of this project is missing from this device.");
      return b;
    };
    const layers = [];
    for (const l of head.state.layers || []) layers.push({ ...l, collection: JSON.parse(await (await blob(l.collection.blob)).text()) });
    const inputs = new Map();
    for (const input of head.inputs || []) {
      const files = [];
      for (const f of input.files) files.push(new File([await blob(f.key)], f.name, { type: f.type || "" }));
      const { table, main, reader, label, choices } = input;
      inputs.set(table, { ...specOf(files.find((f) => f.name === main)), main, reader, label, ...(choices && { choices }), files });
    }
    const rasterFiles = new Map();
    for (const r of head.rasters || []) rasterFiles.set(r.id, new File([await blob(r.key)], r.name, { type: r.type || "image/tiff" }));
    return { state: { ...head.state, layers, camera: head.camera }, inputs, rasterFiles };
  }

  // What was last saved: the version kept before a structural change is it.
  let last = null; // { head, fingerprint, state }
  let saving = null,
    again = false,
    timer = 0,
    pendingName = null;
  function schedule(delay = SAVE_DELAY) {
    if (suspended) return;
    clearTimeout(timer);
    timer = setTimeout(() => save().catch(report), delay);
  }
  /** Saves now (after any save under way). `versionLabel` forces a version of what was last saved. */
  async function save({ versionLabel } = {}) {
    if (suspended) return null;
    clearTimeout(timer);
    if (saving) {
      again = true;
      return saving;
    }
    saving = (async () => {
      const { head, blobs, fingerprint } = await capture();
      await store.putBlobs(blobs.filter((b) => b.blob));
      for (const b of blobs) stored.add(b.key);
      const now = snapshot(app.state);
      if (!project) {
        const p = await store.create({ name: pendingName || untitled(), region, head, fingerprint, version: "Started" });
        pendingName = null;
        project = { id: p.id, name: p.name, revision: p.revision };
        stale = false;
        await store.setKV(currentKey, p.id);
      } else {
        const before = last && (versionLabel || structural(last.state, now));
        const version = before
          ? { head: last.head, fingerprint: last.fingerprint, label: versionLabel || "Before: " + describeChange(last.state, now, nameOf), force: true }
          : { head, fingerprint, label: undo.undoLabel || "Autosave" };
        const out = await store.save(project.id, project.revision, { head, fingerprint, version });
        if (out.conflict) {
          // Another window wrote this project (or deleted it): keep this
          // window's work as a copy rather than write over theirs.
          const names = (await store.list()).map((p) => p.name);
          const p = await store.create({ name: copyName(project.name, names), region, head, fingerprint });
          project = { id: p.id, name: p.name, revision: p.revision };
          stale = false;
          await store.setKV(currentKey, p.id);
          app.notify("This project changed in another window, so this window's work is saved as “" + p.name + "”.");
        } else project.revision = out.revision;
      }
      last = { head, fingerprint, state: now };
      app.statusbar.saved();
      for (const fn of listeners) fn({ type: "local" });
    })().finally(() => {
      saving = null;
      if (again) {
        again = false;
        schedule(0);
      }
    });
    return saving;
  }

  const nameOf = (id, state) => state?.layers?.find((l) => l.id === id)?.name || app.layerById(id)?.name || app.ws.meta(id)?.name || "a layer";

  // Undo: a step is committed once changes pause.
  const undo = new UndoStack();
  let baseline = snapshot(app.state),
    stepTimer = 0,
    applying = false,
    // Presenting a story changes the map scene by scene and puts it back after: no saves, no undo steps.
    held = 0;
  function commitStep() {
    clearTimeout(stepTimer);
    const after = snapshot(app.state);
    if (!changedKeys(baseline, after).length) return;
    if (!onlySwitch(baseline, after)) undo.push({ label: describeChange(baseline, after, nameOf), before: baseline, after });
    baseline = after;
  }
  app.store.subscribe((state, changed) => {
    if (suspended || applying || held || [...changed].every((k) => PASSING_KEYS.has(k))) return;
    clearTimeout(stepTimer);
    stepTimer = setTimeout(commitStep, STEP_DELAY);
    schedule();
  });
  app.atlas.map.on("moveend", () => project && !applying && !held && !suspended && schedule(SAVE_DELAY * 2));

  /** Opens `next` ({ state, inputs }) in place, as a project file opens. */
  async function apply(next) {
    applying = true;
    clearTimeout(stepTimer);
    try {
      await app.files.openProject(next);
    } finally {
      applying = false;
    }
    baseline = snapshot(app.state);
  }
  /** Applies an undo or redo state, keeping what is on screen (view, SQL) and the features as they are. */
  async function step(target, word, label) {
    const { view, inspector, sql, result, active } = app.state;
    const state = { ...target, view, inspector, sql, result: target.active === active ? result : null };
    applying = true;
    try {
      app.analysis.cancel();
      app.store.replace(normalizeState(snapshot(state), app.catalog, (id) => !!app.ws.meta(id)));
      await app.loadStack();
      await app.ws.syncGeoViews(app.state.layers);
      await app.ensureTables();
      await app.ensureDerived();
      app.filter.drawShape();
      app.renderAll();
      app.setView(app.state.view, true);
    } finally {
      applying = false;
    }
    baseline = snapshot(app.state);
    schedule();
    app.notify(word + " " + label + ".");
  }

  // Reopen the project in use here, unless a link or file brought its own.
  if (!fresh) {
    const id = await store.getKV(currentKey);
    const p = id && (await store.get(id));
    if (p && !p.deletedAt && p.region === region) {
      await app.perform(null, async () => {
        app.status("Reopening " + p.name + "…", "running");
        await apply(await expand(p.head));
        project = { id: p.id, name: p.name, revision: p.revision };
        last = { head: p.head, fingerprint: p.fingerprint, state: snapshot(app.state) };
        app.statusbar.saved();
        app.notify("Reopened " + p.name + ".");
      });
    }
  } else if (app.state.layers.length || app.state.stack.length > 1) schedule(0);

  const api = {
    store,
    get project() {
      return project;
    },
    get undoLabel() {
      return undo.canUndo ? undo.undoLabel : "";
    },
    get redoLabel() {
      return undo.canRedo ? undo.redoLabel : "";
    },
    /** Hears { type } when a project is saved here ("local") or changed elsewhere. */
    listen(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    save,
    /** Ends the undo step under way now, rather than when changes pause (a save of edits is a step of its own). */
    checkpoint: commitStep,
    /**
     * Stops saving and undo steps until the returned function is called (a
     * story being presented); changes already made become a step first.
     */
    hold() {
      commitStep();
      clearTimeout(stepTimer);
      held++;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        held = Math.max(0, held - 1);
        if (!held) {
          baseline = snapshot(app.state);
          schedule();
        }
      };
    },
    async undo() {
      commitStep();
      const s = undo.undo();
      if (s) await step(s.before, "Undid", s.label);
    },
    async redo() {
      commitStep();
      const s = undo.redo();
      if (s) await step(s.after, "Redid", s.label);
    },
    /** A project file was opened: it becomes a new project here. */
    opened(name) {
      project = null;
      last = null;
      pendingName = name;
      undo.clear();
      baseline = snapshot(app.state);
      schedule(0);
    },
    /** Starts an empty project (saved once something changes). */
    async newProject() {
      if (project) await save();
      const starter = app.starterState ? await app.starterState() : normalizeState({}, app.catalog);
      await apply({ state: starter, inputs: new Map() });
      project = null;
      last = null;
      undo.clear();
      await store.setKV(currentKey, null);
      app.statusbar.saved();
      app.notify("New project. It is kept on this device once you change something.");
    },
    /** Opens a project kept on this device (in its own region, if it is another's). */
    async open(id) {
      const p = await store.get(id);
      if (!p || p.deletedAt) throw new Error("That project is not on this device any more.");
      if (p.id === project?.id) return;
      if (project) await save();
      if (p.region !== region) {
        await store.setKV("current:" + p.region, p.id);
        app.openRegion(p.region);
        return;
      }
      app.status("Opening " + p.name + "…", "running");
      await apply(await expand(p.head));
      project = { id: p.id, name: p.name, revision: p.revision };
      last = { head: p.head, fingerprint: p.fingerprint, state: snapshot(app.state) };
      undo.clear();
      await store.setKV(currentKey, p.id);
      app.statusbar.saved();
      app.notify("Opened " + p.name + ".");
    },
    /** Restores one of the open project's versions, keeping a version of what is there now. */
    async restoreVersion(versionId) {
      const v = await store.version(versionId);
      if (!v || v.projectId !== project?.id) throw new Error("That version is not part of this project.");
      await save({ versionLabel: "Before restoring a version" });
      app.status("Restoring a version…", "running");
      await apply(await expand(v.head));
      undo.clear();
      await save();
      app.notify("Restored the version of " + new Date(v.createdAt).toLocaleString() + ".");
    },
    /** Renames a project; the open one keeps its new name here too. */
    async rename(id, name) {
      await store.rename(id, name);
      if (id === project?.id) project = { ...project, name };
    },
    /** Whether another window saved the open project since this one did. */
    get stale() {
      return stale;
    },
    /** Stops autosaving, empties every store in this browser and closes the database. */
    async reset() {
      suspended = true;
      again = false;
      clearTimeout(timer);
      clearTimeout(stepTimer);
      if (saving) await saving.catch(() => {});
      project = null;
      last = null;
      undo.clear();
      await store.clearAll();
      store.close();
    },
  };
  return api;
}
