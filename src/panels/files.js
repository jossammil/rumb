// Files in and out: importing data, saving a .rumb project and opening one
// (including Field Atlas .bgis projects from before the rename).
import { fileName } from "../core/file-name.js";
import { normalizeState } from "../core/state.js";
import { migrateLegacyState } from "../core/geo-layers.js";
import { palettes } from "../map/classify.js";
import { saveBlob } from "../ui/dom.js";

export function createFiles(app) {
  async function importFiles(files) {
    if (!files?.length) return;
    const { importFiles: run } = await import("./imports.js");
    return run(app, files);
  }

  async function saveProject() {
    app.status("Packaging project…", "running");
    const { packProject } = await import("../data/project.js");
    const { required, optional } = app.ws.projectFiles();
    const files = {};
    for (const name of required) files[name] = await app.ws.asset(name);
    const { state, ref } = app;
    const comparing = state.comparisons[ref.id] || (state.view === "compare" && state.compareLayer === ref.id);
    const compareFile = ref.compare?.reference;
    for (const name of optional(state))
      if (name !== compareFile || comparing) files[name] = await app.ws.asset(name);
    const saved = { ...state, camera: app.atlas.camera() };
    const rasters = new Map([...app.rasterFiles].filter(([id]) => state.layers.some((l) => l.id === id)));
    const blob = await packProject(saved, app.ws.inputs, files, rasters);
    saveBlob(blob, fileName(app.autosave?.project?.name, "project") + ".rumb");
    app.statusbar.saved();
    app.notify("Project exported with its source data and settings.");
  }

  async function restoreProject(file) {
    if (!file) return;
    app.status("Opening project…", "running");
    const { unpackProject } = await import("../data/project.js");
    // Library layers in a saved stack need the library to find their files.
    await app.ws.library().catch(() => null);
    const next = await unpackProject(file, { table: app.ref.id, ...app.ws.projectFiles() });
    // A project from another region reopens the app there and restores itself.
    const region = app.projectRegion(next.state);
    if (region !== app.catalog.region.id) {
      if (!app.hasRegion(region)) throw new Error("This project is for a region (" + region + ") this version of rumb does not have.");
      if (!(await stashPending(file))) throw new Error("This project is for another region. Open that region first, then the project.");
      app.status("Switching region…", "running");
      app.openRegion(region, { extra: { restore: "1" } });
      return;
    }
    await openProject(next);
    app.statusbar.saved();
    // A project file opened here is kept on this device as a project of its own.
    app.autosave?.opened(String(file.name || "project").replace(/\.(rumb|bgis)$/i, ""));
    app.notify("Project restored.");
  }

  /**
   * Replaces the open project with `next` ({ state, inputs, base }): from a
   * project file, a project kept on this device or one of its versions.
   * `base` may be left out; the reference files then come from the app.
   */
  async function openProject(next) {
    let saved = next.state;
    await app.ws.library().catch(() => null);
    const gc = app.catalog.geoCatalog ? await app.ws.geoCatalog().catch(() => null) : null;
    if (
      !Array.isArray(saved.layers) ||
      saved.layers.some((l) => !l.geo && !Array.isArray(l.collection?.features)) ||
      !(saved.active === app.ref.id || saved.layers.some((l) => l.id === saved.active) || app.ws.meta(saved.active) || gc?.legacyMap?.[saved.active])
    )
      throw new Error("Project contains invalid layer or style definitions.");
    // Migrate legacy polygon layers whose files are not bundled in the archive into geo boundary layers.
    if (gc) {
      const skipIds = new Set([app.ref.id]);
      if (next.base) {
        for (const e of saved.stack || []) {
          const id = typeof e === "string" ? e : e?.id;
          const m = id && app.ws.meta(id);
          if (m?.file && next.base[m.file]) skipIds.add(id);
        }
      }
      const reservedIds = [
        ...(next.inputs?.keys() || []),
        ...saved.layers.flatMap((l) => l.editable ? [l.editable.table] : []),
      ];
      const res = migrateLegacyState(saved, gc, { skipIds, reservedIds });
      if (res.migrated.length) saved = res.state;
    }
    // A palette this version does not know falls back to the default.
    if (!palettes[saved.palette] && saved.palette !== "Custom") {
      app.notify("The project's color palette is not available here; using Lagoon.");
      saved.palette = "Lagoon";
    }
    // The reference geography and weights are only fetched up front when bundled or referenced.
    const usesRef =
      !!next.base ||
      saved.active === app.ref.id ||
      (saved.stack || []).some((e) => (typeof e === "string" ? e : e?.id) === app.ref.id);
    const { display, neighbors } = app.ref.files;
    const base =
      next.base ||
      (usesRef ? { [display]: await app.ws.asset(display), [neighbors]: await app.ws.asset(neighbors) } : null);
    // Imported tables open in a fresh database first, so a bad archive leaves
    // the open workspace untouched.
    const staged = await app.ws.stage({ ...next, base });
    app.analysis.cancel();
    staged.commit();
    // The project's GeoTIFFs replace the open ones (the worker forgets those).
    app.rasterFiles = next.rasterFiles || new Map();
    app.rasterClient?.then((m) => m.openIds().forEach(m.close));
    // Hydrate any geo-catalog boundary layers (either saved directly or migrated from legacy layers).
    const layers = [];
    for (const l of saved.layers || []) {
      layers.push(l.geo ? await app.ws.hydrateGeoLayer(l) : l);
    }
    const normalized = normalizeState({ ...saved, layers }, app.catalog, (id) => !!app.ws.meta(id));
    app.store.replace(normalized);
    await app.loadStack();
    await app.ws.syncGeoViews(normalized.layers);
    await app.ensureTables();
    await app.ensureDerived();
    app.filter.drawShape();
    app.bench.reset();
    app.renderAll();
    app.setView(app.state.view, true);
    if (saved.camera) app.atlas.map.jumpTo(saved.camera);
  }

  // A project waiting for its region: kept in Cache Storage across the reload.
  const PENDING = "rumb-pending",
    PENDING_KEY = "pending-project";
  async function stashPending(file) {
    if (!globalThis.caches) return false;
    const cache = await caches.open(PENDING);
    await cache.put(PENDING_KEY, new Response(file, { headers: { "x-name": encodeURIComponent(file.name || "project.rumb") } }));
    return true;
  }
  /** Restores the project a region switch left in the pending cache, then forgets it. */
  async function restorePending() {
    const url = new URL(location.href);
    url.searchParams.delete("restore");
    history.replaceState(null, "", url.pathname + url.search + url.hash);
    if (!globalThis.caches) return;
    const cache = await caches.open(PENDING);
    const res = await cache.match(PENDING_KEY);
    if (!res) return;
    await cache.delete(PENDING_KEY);
    const name = decodeURIComponent(res.headers.get("x-name") || "project.rumb");
    const file = new File([await res.blob()], name);
    await app.perform(null, () => restoreProject(file));
  }

  return { importFiles, saveProject, restoreProject, restorePending, openProject };
}
