// rumb: wires the catalog, workspace, map and panels together. The pieces live
// in core/ (state, data, commands, keys), map/, panels/ (each part of the
// screen) and ui/ (DOM helpers, palette, themes, status bar).
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/shell.css";
import "./styles/map.css";
import "./styles/panels.css";
import "./styles/docks.css";
import "./styles/themes.css";
import "./styles/print.css";
import "./styles/layout-editor.css";
import "./styles/viewer.css";
import "./styles/story.css";
import "./styles/r-console.css";
import "./story/core/player.css";
import { fieldInfo, fieldLabel, loadCatalog } from "./catalog/catalog.js";
import { number, plural } from "./catalog/format.js";
import { featureTitle, popupRows } from "./catalog/popup.js";
import { bindCommands, COMMANDS, MENUS } from "./core/commands.js";
import { createBridge, isBridgeRoom } from "./core/bridge.js";
import { featureId } from "./core/features.js";
import { captureStyle, fitStyle, saveStyle } from "./map/styles.js";
import { groupLayers, isShown, moveLayer, setVisible, stackEntry, withLayer, withoutLayer } from "./core/stack.js";
import { isTyping, SHORTCUTS, shortcutFor } from "./core/keys.js";
import { overlaysHidden, THEMES, toggledOverlays } from "./core/settings.js";
import { defaults, LAYER_VIEW_KEYS, layerViewDefaults, stateFields } from "./core/state.js";
import { addVarsToGeoSpec, defaultCountySpec, geoLayerId, joinCredits, layerCredit, removeVarFromGeoSpec } from "./core/geo-layers.js";
import { callStats } from "./stats/client.js";
import { poolOf } from "./stats/pool.js";
import { RATE_METHODS, rateFields } from "./stats/rates.js";
import { accessFields, densityId, densitySpec, derivedSpec, modelFields } from "./core/derived.js";
import { mapGeometry } from "./geo/spatial.js";
import { accessMeasures } from "./stats/access.js";
import { createStore } from "./core/store.js";
import { cameraFromSearch, chooseRegion, listed, projectRegion, regionHref, unknownRegion } from "./core/regions.js";
import { commandAllowed, layerScope } from "./core/scope.js";
import { load as loadPref, save as savePref } from "./core/storage.js";
import { createWorkspace } from "./core/workspace.js";
import { createOffline } from "./data/offline.js";
import { exportMapImage } from "./map/export-png.js";
import { parseBreaks } from "./map/classify.js";
import { ANCHORS, entryStyle, kindOf } from "./map/layer-specs.js";
import { demSource, rasterSource } from "./raster/layers.js";
import { mapColors } from "./map/basemap-style.js";
import { accessLinkOpacity, accessLinks } from "./map/flows.js";
import { rgb } from "./map/hexbin.js";
import { initMap } from "./map/map.js";
import { readout, startReadouts } from "./ui/readouts.js";
import { createAnalysis } from "./panels/analysis.js";
import { basisOf, methodOf } from "./stats/methods.js";
import { createCompare } from "./panels/compare.js";
import { createFiles } from "./panels/files.js";
import { findFeatures, openFind } from "./panels/find.js";
import { openRegions } from "./panels/regions.js";
import { renderScope } from "./panels/scope.js";
import { createInspector } from "./panels/inspector.js";
import { createLog } from "./panels/log.js";
import { bookmarkView, goToBookmark, openBookmarks } from "./panels/bookmarks.js";
import { describeLayer, openLibrary, renderLayers } from "./panels/layers.js";
import { createProperties } from "./panels/properties.js";
import { createStyle } from "./panels/style.js";
import { createSymbology } from "./panels/symbology.js";
import { createTools } from "./panels/tools.js";
import { createFilter } from "./panels/filter.js";

import { parseCoordinate } from "./geo/coords.js";
import { countPoints } from "./geo/counts.js";
import { applyFilter, projectedIndex } from "./geo/filter.js";
import { formatPosition } from "./core/settings.js";
import { createWorkbench } from "./panels/workbench.js";
import { watchEditableTables } from "./edit/tables.js";
import { $, addIcons, h, on, report, toast } from "./ui/dom.js";
import { setupDrop } from "./ui/drop.js";
import { createFullscreen } from "./ui/fullscreen.js";
import { openHelp } from "./ui/help.js";
import { createPalette, rankItems } from "./ui/palette.js";
import { createStatusbar } from "./ui/statusbar.js";
import { createDocks } from "./ui/docks.js";
import { VIEWER_COMMANDS, viewerOptions } from "./core/viewer.js";
import { normalizeLayout, PANEL_IDS, PANELS, placed, PRESETS } from "./ui/layout-tree.js";
import { openMenu } from "./ui/menu.js";
import { createMenubar } from "./ui/menubar.js";
import { applySettings, cycleTheme, getSettings, onSettings, openAppearance, update } from "./ui/themes.js";

const VERSION = __RUMB_VERSION__;
/** The most features a selection holds (as many as a map layer). */
const SELECT_LIMIT = 50000;
/** Each panel's body in index.html, by panel id (ui/layout-tree.js). */
const PANEL_BODIES = {
  map: "canvas-area",
  layers: "sec-layers",
  browser: "browser-panel",
  data: "data-panel",
  style: "sec-style",
  toolbox: "toolbox-panel",
  analysis: "sec-analyze",
  filter: "sec-filter",
  identify: "inspect-panel",
  compare: "cmp-panel",
  table: "table-panel",
  sql: "sql-content",
  r: "r-panel",
  log: "log-panel",
  print: "print-panel",
  story: "story-panel",
};
const STATE_LABEL = { ready: "READY", loading: "LOAD", running: "RUN", error: "ERR" };
const timings = {};
let locked = false,
  ready = false,
  tableIndex = null;

function status(message, kind = "ready") {
  readout($("foot-status"), message);
  readout($("sb-state"), STATE_LABEL[kind] || "READY");
  document.documentElement.dataset.status = kind;
}

async function fetchJSON(path) {
  const res = await fetch(path);
  if (!res.ok) throw new Error("Unable to read " + path + " (" + res.status + ").");
  return res.json();
}

/** Reports a load stage to the boot screen (ui/boot.js), if it is showing. */
const bootLog = (stage, text) => dispatchEvent(new CustomEvent("rumb:boot", { detail: { stage, text } }));

async function start() {
  // ?viewer=1: only the map, its legend, layers and popups (Project ▸ Publish).
  const viewer = viewerOptions(location.search);
  document.documentElement.classList.toggle("viewer", !!viewer);
  applySettings();
  addIcons();
  status("Opening map…", "loading");
  bootLog("app");
  const catalog = await loadCatalog(fetchJSON, (index) =>
    chooseRegion(index, { search: location.search, stored: loadPref("region") }),
  );
  bootLog("catalog", catalog.region.name + " · " + catalog.layers.length + (catalog.layers.length === 1 ? " layer" : " layers"));
  if (!viewer) savePref("region", catalog.region.id);
  $("brand-region").textContent = catalog.region.id.toUpperCase();
  $("brand-region").setAttribute("aria-label", catalog.region.name + ": change state");
  const ws = createWorkspace(catalog, {
    status: (m) => status(m, "loading"),
    onDatabase: (s) => {
      app.statusbar?.database(s);
      if (s === "ready") app.syncEditable?.();
    },
    // Tile layers need the PMTiles reader, a lazy chunk.
    onTiles: () => import("./map/tiles.js").then((m) => m.registerTiles(app.atlas.addProtocol)),
  });
  const store = createStore(defaults(catalog));

  const featureIndex = new WeakMap();
  const app = {
    version: VERSION,
    /** The viewer's options ({ legend, layers }) on a ?viewer=1 page, else null. */
    viewer,
    store,
    ws,
    catalog,
    ref: ws.ref,
    timings,
    get state() {
      return store.state;
    },
    // A viewer keeps quiet unless something went wrong.
    notify: (message, options = {}) =>
      (!viewer || options === true || options.error) && toast(message, options === true ? { error: true } : options),
    /** Whether the data index lists a region. */
    hasRegion: (id) => listed(catalog.index, id),
    /** Reloads the app in another region, with an optional #fragment and query additions. */
    openRegion(id, { hash = "", extra } = {}) {
      if (!viewer) savePref("region", id);
      location.assign(regionHref(location.href, id, { index: catalog.index, hash, extra }));
    },
    projectRegion,
    fail: report,
    status,
    /** A field's label on the focus layer (or another layer). */
    label: (field, l = app.layer()) =>
      (l?.id && store.state.stack.find((e) => e.id === l.id)?.fields?.alias?.[field]) ||
      l?.extraFields?.[field]?.label ||
      (l?.referenceFields && ws.tableField(field)?.label) ||
      fieldLabel(catalog, field, l?.meta),
    /** Catalog metadata for a field of a layer: library fields, or the reference's own. */
    fieldMeta(l, field) {
      if (l?.extraFields?.[field]) return l.extraFields[field];
      if (l?.meta) return l.meta.fields?.[field];
      return l?.referenceFields ? fieldInfo(catalog, field) || ws.tableField(field) : undefined;
    },
    /**
     * A layer's fields in the measure picker's groups: its own (and point
     * counts) under "Measure", then one group per attribute table.
     */
    fieldGroups(l) {
      if (l?.geo && l.meta?.measures) {
        const byGroup = new Map();
        for (const f of l.meta.measures) {
          const g = l.meta.fields?.[f]?.group || "Variables";
          if (!byGroup.has(g)) byGroup.set(g, []);
          byGroup.get(g).push(f);
        }
        const groups = [...byGroup.entries()].map(([label, fields]) => ({ label, fields }));
        if (l.countFields?.length) groups.push({ label: "Point counts", fields: l.countFields });
        if (l.derivedFields?.length) groups.push({ label: "Derived", fields: l.derivedFields });
        return groups.filter((g) => g.fields.length);
      }
      const own = [...(l.id === ws.ref.id ? ws.ref.measures : ws.fieldList(l)), ...(l?.countFields || [])];
      const groups = [{ label: "Measure", fields: own }];
      if (l.id === ws.ref.id)
        for (const t of app.tableList()) groups.push({ label: t.group || t.name, fields: t.measures });
      groups.push({ label: "Derived", fields: l?.derivedFields || [] });
      return groups.filter((g) => g.fields.length);
    },
    /** The reference layer's attribute tables, once their index is read. */
    tableList: () => tableIndex?.tables || [],
    /** Loads the tables any field in the state comes from (after a restore or a shared link). */
    async ensureTables(state = store.state) {
      if (!ws.ref.tables) return;
      const ids = new Set(state.stack.map((e) => e.id));
      if (!ids.has(ws.ref.id) && !state.layers.some((l) => ids.has(l.id) && l.referenceFields)) return;
      tableIndex = await ws.tables().catch(() => null);
      await ws.ensureFields(stateFields(state));
    },
    /** Fields that name, group and identify a layer's features (search, inspector, study areas). */
    searchFields(l) {
      if (l?.geo && l.meta) return { labelField: l.meta.labelField, groupField: l.meta.groupField || null, idField: l.meta.idField };
      if (l?.meta) return { labelField: l.meta.labelField, groupField: l.meta.placeField, idField: null };
      return { labelField: l?.labelField ?? ws.ref.labelField, groupField: ws.ref.groupField, idField: ws.ref.idField };
    },
    fieldList: (l) => [...ws.fieldList(l), ...(l?.countFields || []), ...(l?.derivedFields || [])],
    allLayers: () => {
      const list = [];
      const seen = new Set();
      const add = (l) => {
        if (l && !seen.has(l.id)) {
          seen.add(l.id);
          list.push(l);
        }
      };
      if (ws.display && store.state.stack.some((e) => e.id === ws.ref.id)) add(ws.referenceView());
      for (const l of store.state.layers) add(l);
      for (const e of store.state.stack) {
        const l = sourceLayer(e.id);
        if (l?.library) add(l);
      }
      return list;
    },
    /**
     * A layer by id: the reference layer, a query layer or a loaded library
     * layer, with point counts added when its stack entry asks for them.
     */
    layerById(id) {
      const counted = countedLayer(id),
        derived = store.state.stack.find((e) => e.id === id)?.derived;
      return counted && derived?.length ? withDerived(counted, derived) : counted;
    },
    /**
     * Builds a density surface (a generated layer of square cells inside the
     * region's outline) from a spec; quartic kernel in the worker.
     */
    async generateDensity(raw) {
      const spec = densitySpec(raw);
      if (!spec) throw new Error("That is not a density surface.");
      const source = app.layerById(spec.source) || (await ws.loadLayer(spec.source).then(() => baseLayer(spec.source)));
      if (!source || app.kindOf(source) !== "point") throw new Error("A density surface needs a point layer.");
      const projection = app.tools.projection;
      const outline = await ws.outline();
      const polygons = outline.features
        .map((f) => mapGeometry(f.geometry, projection.forward))
        .flatMap((g) => (g.type === "Polygon" ? [g.coordinates] : g.coordinates));
      const points = source.collection.features.filter((f) => f.geometry?.type === "Point");
      const grid = await callStats({
        type: "density",
        xy: points.map((f) => projection.forward(f.geometry.coordinates)),
        weights: spec.weight ? points.map((f) => Math.max(0, Number(f.properties?.[spec.weight]) || 0)) : null,
        polygons,
        bandwidth: spec.bandwidth ? spec.bandwidth * 1609.344 : null,
        cell: spec.cell ? spec.cell * 1609.344 : null,
      });
      const half = grid.cell / 2;
      const features = grid.cells.map(([x, y, v], i) => ({
        type: "Feature",
        id: "c" + i,
        properties: { cell: "c" + i, density: v },
        geometry: {
          type: "Polygon",
          coordinates: [
            [[x - half, y - half], [x + half, y - half], [x + half, y + half], [x - half, y + half], [x - half, y - half]].map(projection.inverse),
          ],
        },
      }));
      const by = spec.weight ? " (" + app.label(spec.weight, source).toLowerCase() + ")" : "";
      return {
        id: densityId(spec),
        name: "Density of " + source.name.toLowerCase(),
        collection: { type: "FeatureCollection", features },
        generated: spec,
        preferredMeasure: "density",
        extraFields: {
          density: {
            label: source.name + by + " per sq mi (quartic kernel, " + (grid.bandwidth / 1609.344).toFixed(1) + " mi)",
            format: "number",
          },
        },
      };
    },
    /**
     * Puts a generated layer on the map (replacing one with its id), focuses
     * it and gives it a look: by default no outlines, since a surface reads as
     * one field of color.
     */
    showGenerated(layer, style = { outline: 0 }) {
      store.set({ layers: [...store.state.layers.filter((l) => l.id !== layer.id), layer] });
      focusLayer(layer.id, { fit: true });
      app.setLook({ style });
    },
    /**
     * Computes the derived rate fields the stack asks for that are not ready
     * yet (they may need a table or the neighbor graph), then redraws.
     */
    async ensureDerived() {
      let changed = false;
      for (const e of store.state.stack)
        for (const raw of e.derived || []) {
          const spec = derivedSpec(raw);
          if (!spec) continue;
          if (spec.kind === "model" || spec.kind === "access") {
            const key = e.id + JSON.stringify(spec);
            if (failedDerived.has(key)) continue;
            try {
              changed = (await (spec.kind === "model" ? deriveModel : deriveAccess)(e.id, spec)) || changed;
            } catch (error) {
              failedDerived.add(key);
              throw error;
            }
            continue;
          }
          await ws.ensureFields([spec.measure]);
          const view = countedLayer(e.id);
          if (!view || derivedOf(view, spec)) continue;
          const info = app.fieldMeta(view, spec.measure),
            pool = poolOf(info);
          if (!pool?.denominator) continue;
          await ws.ensureFields([pool.numerator, pool.denominator]);
          const fresh = countedLayer(e.id);
          const spatial = spec.methods.some((m) => RATE_METHODS[m].spatial) && app.kindOf(fresh) !== "point";
          const rows = spatial ? await contiguityRows(fresh) : null;
          derivedStore(fresh.collection).set(JSON.stringify(spec), rateFields(fresh.collection.features, spec, {
            info,
            pool,
            label: app.label(spec.measure, fresh),
            rows,
          }));
          changed = true;
        }
      if (changed && ready) renderAll();
    },
    /** The current layer: the one Properties, the inspector and analysis act on. */
    layer: () => app.layerById(store.state.active),
    /**
     * A layer's kind: "polygon", "point", "line", "mixed" or "raster"; null for
     * a layer not loaded yet (a link's stack can name one before it arrives).
     */
    kindOf: (l) =>
      !l ? null : l.web?.raster || l.raster ? "raster" : l.editable?.geometry || l.meta?.geometry || l.web?.geometry || (l.id === ws.ref.id ? "polygon" : kindOf(l.collection.features)),
    /** Changes the focus layer's stack entry (its look or label) and redraws. */
    setLook(patch) {
      const { stack, active } = store.state;
      store.set({
        stack: stack.map((e) =>
          e.id === active
            ? { ...e, ...("label" in patch ? { label: patch.label } : {}), style: { ...e.style, ...patch.style } }
            : e,
        ),
      });
      renderAll();
    },
    /** Makes the map's layers match state.stack (sources, order, visibility). */
    syncMap() {
      const { stack } = store.state;
      for (const id of app.mapped) if (!stack.some((e) => e.id === id)) app.atlas.removeLayer(id);
      app.mapped = new Set();
      for (const e of stack) {
        const l = app.layerById(e.id);
        if (!l) continue;
        const kind = app.kindOf(l),
          style = { ...entryStyle(e, kind), faded: !!store.state.filter && store.state.filterMode !== "hide", ...((l.web?.basemap || l.raster?.style.basemap) && { basemap: true }) };
        // Rules that size their points read each feature's size too.
        const view = e.id === store.state.active ? store.state : store.state.layerViews[e.id];
        if ((kind === "point" || kind === "mixed") && view?.symbolRules?.some((r) => r.size)) style.sized = true;
        if (!app.atlas.has(e.id)) app.atlas.addLayer(e.id, kind, style, tileSource(l));
        else if (JSON.stringify(app.atlas.styleOf(e.id)) !== JSON.stringify(style)) app.atlas.setStyle(e.id, style);
        // A GeoTIFF whose look changed draws new tiles.
        if (l.raster && app.atlas.rasterOf(e.id)?.tiles[0] !== tileSource(l).tiles[0]) app.atlas.setRasterTiles(e.id, tileSource(l));
        app.atlas.setVisible(e.id, isShown(e, store.state.groups));
        app.mapped.add(e.id);
      }
      app.atlas.syncStack(stack.map((e) => e.id));
      app.atlas.setRoads(store.state.roads);
      app.atlas.setPlaces(store.state.places);
      // The top shown elevation raster with 3D terrain on lifts the map.
      const lift = [...stack].reverse().map((e) => isShown(e, store.state.groups) && app.layerById(e.id)).find((l) => l?.raster?.style.terrain);
      app.atlas.setTerrain(lift ? { id: lift.id, source: demSource(lift.id, lift.raster), exaggeration: lift.raster.style.terrainScale } : null);
      // Layers whose features follow the view (web/live.js) fetch for the new view.
      if (store.state.layers.some((l) => l.web?.mode === "view"))
        (app.live ||= import("./web/live.js").then((m) => m.startLive(app))).then((live) => live.refresh()).catch(report);
    },
    mapped: new Set(),
    /** Reads the library and geo layers a stack needs (after a restore); drops any that are gone. */
    async loadStack() {
      if (store.state.stack.some((e) => e.id === ws.ref.id) || store.state.active === ws.ref.id) {
        await ws.loadDisplay();
      }
      // Hydrate any unhydrated geo boundary layers in state.layers.
      if (store.state.layers.some((l) => l.geo && !l.collection?.features?.length)) {
        const nextLayers = [];
        for (const l of store.state.layers) {
          nextLayers.push(l.geo && !l.collection?.features?.length ? await ws.hydrateGeoLayer(l) : l);
        }
        store.set({ layers: nextLayers });
      }
      const missing = [];
      for (const e of store.state.stack)
        if (!app.layerById(e.id))
          await ws.loadLayer(e.id).catch(() => missing.push(e.id));
      if (missing.length) {
        let { stack, active } = store.state;
        for (const id of missing) stack = withoutLayer(stack, id);
        const fallbackId = stack[0]?.id || store.state.layers[0]?.id || ws.ref.id;
        if (fallbackId === ws.ref.id && !ws.display) await ws.loadDisplay();
        if (missing.includes(active)) active = fallbackId;
        store.set({ stack: stack.length ? stack : [stackEntry(fallbackId)], active });
        app.notify("Some layers in this project are not available: " + missing.join(", ") + ".");
      }
    },
    /** Opens the unified Add data dialog (By boundary, By variable, Reference layers, Import). */
    async openAddData(opts = {}) {
      const { openAddData } = await import("./panels/add-data.js");
      return openAddData(app, opts);
    },
    /** Adds a new geo-catalog boundary layer (`{ kind: "geo", level, vars }`) and focuses it. */
    async addGeoLayer({ level, vars = [], name = "" } = {}) {
      const taken = [
        ws.ref.id,
        ...ws.inputs.keys(),
        ...store.state.layers.flatMap((l) => l.editable ? [l.editable.table] : []),
        ...store.state.layers.map((l) => l.id),
        ...store.state.stack.map((e) => e.id),
      ];
      const id = geoLayerId(level, taken);
      const hydrated = await ws.hydrateGeoLayer({ id, name: name || undefined, geo: { kind: "geo", level, vars } });
      const nextLayers = [...store.state.layers, hydrated];
      store.set({ layers: nextLayers });
      await ws.syncGeoViews(nextLayers);
      focusLayer(hydrated.id);
      const suffix = hydrated.geo.vars.length ? " (" + plural(hydrated.geo.vars.length, "variable") + ")" : "";
      app.notify("Added " + hydrated.name + suffix + " to the map.");
      return hydrated;
    },
    /** Updates the variable list of an existing geo boundary layer, re-joining only needed Parquet columns. */
    async updateGeoLayerVars(layerId, nextVars, { selectMeasure = null } = {}) {
      const current = store.state.layers.find((l) => l.id === layerId && l.geo);
      if (!current) throw new Error("Boundary layer not found: " + layerId);
      const hydrated = await ws.hydrateGeoLayer({ ...current, geo: { ...current.geo, vars: nextVars } });
      const nextLayers = store.state.layers.map((l) => (l.id === layerId ? hydrated : l));
      const measures = hydrated.meta.measures || [];
      const pickMeasure = (cur) => {
        if (selectMeasure && measures.includes(selectMeasure)) return selectMeasure;
        if (cur && measures.includes(cur)) return cur;
        return measures[0] || "";
      };
      if (store.state.active === layerId) {
        const nextMeasure = pickMeasure(store.state.measure);
        store.set({ layers: nextLayers, measure: nextMeasure, ...(nextMeasure ? { category: null, symbolRules: null } : {}) });
      } else {
        const prevView = store.state.layerViews?.[layerId] || layerViewDefaults(catalog, "");
        const nextMeasure = pickMeasure(prevView.measure);
        store.set({
          layers: nextLayers,
          layerViews: { ...store.state.layerViews, [layerId]: { ...prevView, measure: nextMeasure } },
        });
      }
      await ws.syncGeoViews(nextLayers);
      renderAll();
      app.notify("Updated " + hydrated.name + " (" + plural(hydrated.geo.vars.length, "variable") + ").");
      return hydrated;
    },
    /** Variable-first action: adds `(var, year)` to an existing boundary layer at `level`, or creates one. */
    async addGeoVariable({ var: varId, level, year }) {
      const existing = store.state.layers.find(
        (l) => l.geo?.level === level && store.state.stack.some((e) => e.id === l.id),
      );
      if (existing) {
        const nextSpec = addVarsToGeoSpec(existing.geo, [{ var: varId, year }]);
        const updated = await app.updateGeoLayerVars(existing.id, nextSpec.vars, { selectMeasure: varId });
        const alias = updated.meta.measures.find((m) => m === varId || m === `${varId}_${year}`) || varId;
        if (store.state.active !== existing.id) focusLayer(existing.id);
        if (alias && store.state.measure !== alias) {
          store.set({ measure: alias, category: null, symbolRules: null });
          renderAll();
        }
        return updated;
      }
      return app.addGeoLayer({ level, vars: [{ var: varId, year }] });
    },
    /** Removes a variable from a geo boundary layer. */
    async removeGeoVariable(layerId, varId, year = null) {
      const current = store.state.layers.find((l) => l.id === layerId && l.geo);
      if (!current) return;
      const nextSpec = removeVarFromGeoSpec(current.geo, varId, year);
      return app.updateGeoLayerVars(layerId, nextSpec.vars);
    },
    /** Reads a library layer, puts it on top of the map and makes it the focus. */
    async addLibraryLayer(id) {
      const { meta } = await ws.loadLayer(id);
      focusLayer(id);
      app.notify("Added " + meta.name + " to the map.");
    },
    /** Takes a layer off the map. The focus moves to the layer below, or above. */
    removeFromStack(id) {
      const { stack, active } = store.state;
      if (stack.length < 2) return app.notify("The map needs at least one layer.");
      const i = stack.findIndex((e) => e.id === id);
      const next = withoutLayer(stack, id);
      if (id === active) {
        store.set({ stack: next });
        focusLayer(next[Math.max(0, i - 1)].id);
      } else {
        store.set({ stack: next });
        renderAll();
      }
    },
    moveInStack(id, delta) {
      store.set({ stack: moveLayer(store.state.stack, id, delta) });
      renderAll();
    },
    toggleLayer(id) {
      const e = store.state.stack.find((x) => x.id === id);
      if (!e) return;
      store.set({ stack: setVisible(store.state.stack, id, !e.visible) });
      renderAll();
    },
    records: () => app.layer().collection.features,
    idleStatus() {
      if (store.state.view === "compare") status($("cmp-count").textContent);
      else status(number(app.records().length, 0) + " features · " + app.layer().name);
    },
    /** Whether a file or query operation is running. */
    busy: () => locked,
    /** Runs one file or query operation at a time, reporting its error. */
    async perform(button, operation) {
      if (locked) {
        app.notify("Another file or query operation is still running.");
        return;
      }
      locked = true;
      if (button) button.disabled = true;
      try {
        await operation();
      } catch (error) {
        status(error.message || String(error), "error");
        report(error);
        return;
      } finally {
        locked = false;
        if (button) button.disabled = false;
      }
      if (ready && !app.analysis.running) app.idleStatus();
    },
    setTitles({ title, subtitle, credit, context }) {
      if (title != null) $("map-title").textContent = title;
      if (subtitle != null) $("map-subtitle").textContent = subtitle;
      if (credit != null) $("map-credit").textContent = credit;
      if (context != null) {
        $("foot-context").textContent = context;
        $("foot-context").title = context;
      }
    },
    renderAll,
    draw: () => app.style.draw(),
    renderInspector: () => app.inspector.render(),
    setView,
    focusLayer,
    showLayer: (id) => focusLayer(id, { fit: true }),
    /** Makes a layer current and shows its properties. */
    showProperties(id) {
      if (id !== store.state.active) focusLayer(id);
      app.docks.show("style");
    },
    selectFeature(id) {
      if (!app.values.has(String(id))) return;
      store.set({ selected: String(id), picks: [], inspector: true });
      app.renderInspector();
      app.filter?.render();
    },
    /** Adds a feature to the selection, or takes it out (Shift-click). */
    togglePick(id) {
      id = String(id);
      if (!app.values.has(id)) return;
      const { selected, picks } = store.state;
      const all = [...new Set([selected, ...picks].filter(Boolean))];
      const next = all.includes(id) ? all.filter((x) => x !== id) : [...all, id];
      store.set({ selected: next.at(-1) || null, picks: next, inspector: true });
      app.renderInspector();
      app.filter?.render();
      if (store.state.filter?.kind === "radius" && store.state.filter.orSelection) app.draw();
    },
    /** Selects many features of the focus layer at once (those a filter keeps, say). */
    selectMany(ids) {
      const all = [...new Set([...ids].map(String))].filter((id) => app.values.has(id));
      const list = all.slice(0, SELECT_LIMIT);
      store.set({ selected: list[0] || null, picks: list, inspector: true });
      app.renderInspector();
      app.filter?.render();
      if (store.state.filter?.kind === "radius" && store.state.filter.orSelection) app.draw();
      if (all.length > SELECT_LIMIT) app.notify("Selected the first " + number(SELECT_LIMIT, 0) + " of " + number(all.length, 0) + " features.");
      return list.length;
    },
    /** The current layer's selected ids. */
    selection() {
      const { selected, picks } = store.state;
      return [...new Set([selected, ...(picks || [])].filter(Boolean).map(String))];
    },
    /**
     * Selects the current layer's features inside a drawn shape (a polygon
     * filter's ring, or a radius around a center), adding to the selection
     * with Shift.
     */
    selectInShape(filter, additive = false) {
      const l = app.layer();
      if (!l?.collection) return app.notify("This layer has no features to select on the map.");
      const index = projectedIndex(l.collection, app.tools.projection, featureId);
      const kept = applyFilter(filter, index, { projection: app.tools.projection });
      app.atlas.closePopup();
      const n = app.selectMany([...(additive ? app.selection() : []), ...kept.keys()]);
      app.notify(n ? "Selected " + number(n, 0) + " " + (n === 1 ? "feature" : "features") + " of " + l.name + "." : "Nothing of " + l.name + " is in that shape.");
    },
    /** Maps a field, first reading the table it comes from when needed. */
    /** A copied style (Layer ▸ Copy style), kept for this session only. */
    styleClipboard: null,
    /** A layer's style: its look, labels and symbology (map/styles.js). */
    styleOf(id = store.state.active) {
      const { state } = store;
      const entry = state.stack.find((e) => e.id === id);
      const l = app.layerById(id);
      if (!entry || !l) return null;
      const view = id === state.active ? state : state.layerViews[id] || layerViewDefaults(catalog, l.preferredMeasure ?? (app.fieldList(l)[0] || ""));
      return captureStyle(entry, view);
    },
    copyStyle(id = store.state.active) {
      const style = app.styleOf(id);
      if (!style) return;
      app.styleClipboard = style;
      app.notify("Copied the style of " + app.layerById(id).name + ". Layer ▸ Paste style puts it on another layer.");
    },
    /**
     * Puts a style on a layer (the current one unless named, which becomes
     * current), fitted to its fields; says what was left out.
     */
    async applyStyle(style, id = store.state.active) {
      if (!style) return app.notify("Copy a layer's style first: Layer ▸ Copy style.");
      if (id !== store.state.active) focusLayer(id);
      const l = app.layer();
      const kinds = new Set();
      for (const f of l.collection.features.slice(0, 200)) for (const k of Object.keys(f.properties || {})) if (!k.startsWith("__")) kinds.add(k);
      const numbers = app.fieldList(l);
      const fit = fitStyle(style, { numbers, categories: app.style.categoryChoices(l), fields: [...new Set([...kinds, ...numbers])] });
      if (!fit) return;
      const need = [fit.view.measure, fit.look.sizeField].filter(Boolean);
      if (ws.missingFields(need).length) {
        status("Reading " + (l.name || "values") + "…", "loading");
        await ws.ensureFields(need).catch(report);
        app.idleStatus();
      }
      app.analysis.clearResults();
      store.set({
        ...fit.view,
        // The entry keeps its name, fields, counts and group; its look and labels are the style's.
        stack: store.state.stack.map(({ label, labelStyle, ...e }) =>
          e.id === l.id
            ? { ...e, style: fit.look, ...(fit.label && { label: fit.label }), ...(fit.labelStyle && { labelStyle: fit.labelStyle }) }
            : { ...e, ...(label && { label }), ...(labelStyle && { labelStyle }) },
        ),
      });
      renderAll();
      app.notify("Applied the style to " + l.name + (fit.dropped.length ? ", leaving out the " + fit.dropped.join(", ") + ": this layer has no such field." : "."));
    },
    /** Sizes the focus layer's symbols by a field (proportional symbols), or by nothing. */
    async sizeBy(field) {
      if (field && ws.missingFields([field]).length) {
        status("Reading " + (ws.tableOf(field)?.name || app.layer()?.name || "values") + "…", "loading");
        await ws.ensureFields([field]).catch(report);
        app.idleStatus();
      }
      app.setLook({ style: { sizeField: field || undefined } });
    },
    async setMeasure(field) {
      if (ws.missingFields([field]).length) {
        status("Reading " + (ws.tableOf(field)?.name || app.layer()?.name || "values") + "…", "loading");
        await ws.ensureFields([field]).catch(report);
      }
      app.analysis.clearResults();
      store.set({ measure: field });
      renderAll();
    },
    /**
     * Starts editing a layer (edit/session.js, a lazy chunk with terra-draw),
     * ending any other session first. Returns the session, or null.
     */
    async startEditing(id) {
      const l = app.layerById(id);
      if (app.editing) {
        if (app.editing.layerId === id) return app.editing;
        if (!(await app.editing.stop())) return null;
      }
      if (!l?.editable) {
        app.notify((l ? l.name + " is not editable" : "Choose a layer") + ". Layer ▸ Make an editable copy gives one you can edit, or Layer ▸ New layer an empty one.");
        return null;
      }
      if (store.state.active !== id) focusLayer(id);
      if (store.state.view === "compare") setView("map");
      status("Loading the editing tools…", "loading");
      const { startSession } = await import("./edit/session.js");
      app.idleStatus();
      return startSession(app, id);
    },
    /** A layer's feature by its rumb id (for snapping to it), or null. */
    featureOf(layerId, id) {
      const l = app.layerById(layerId);
      if (!l?.collection) return null;
      let index = featureIndex.get(l.collection);
      if (!index) featureIndex.set(l.collection, (index = new Map(l.collection.features.map((f) => [featureId(f), f]))));
      return index.get(String(id)) || null;
    },
    /** Adds a mapped query result and shows it. */
    addLayer(layer, sql) {
      store.set({ layers: [...store.state.layers, layer], sql });
      focusLayer(layer.id, { fit: true });
      app.notify("Added " + layer.name + " to the map.");
    },
  };

  function renderAll() {
    const l = app.layer(),
      fields = app.fieldList(l);
    // A table field picked before its table was read (a layer's saved view, say).
    if (ws.missingFields([store.state.measure]).length)
      ws.ensureFields([store.state.measure]).then(renderAll, report);
    // Derived rates the stack names that are not computed yet.
    if (store.state.stack.some((e) => (e.derived || []).some((d) => derivedSpec(d) && !derivedOf(countedLayer(e.id) || {}, derivedSpec(d)))))
      app.ensureDerived().catch(report);
    renderLayers(app);
    app.style.renderControls(fields);
    app.properties?.render();
    app.table?.render();
    app.filter.render();
    app.analysis.renderControls(fields);
    renderScope(app);
    const ref = ws.ref;
    app.syncMap();
    app.setTitles(
      l.id === ref.id
        ? { title: ref.title, subtitle: ref.subtitle, credit: ref.credit, context: ref.context || ref.subtitle }
        : l.web
          ? { title: l.name, subtitle: describeLayer(l, ref), credit: shortCredit(l.web.raster?.attribution) || l.source, context: l.source }
        : l.raster
          ? { title: l.name, subtitle: describeLayer(l, ref) + " · " + l.source, credit: l.source, context: l.source }
        : l.geo && l.meta
          ? {
              title: l.name,
              subtitle: describeLayer(l, ref, ws.geoCatalogNow()),
              credit: layerCredit(l),
              context: layerCredit(l),
            }
        : l.meta
          ? {
              title: l.name,
              subtitle: describeLayer(l, ref) + " · " + l.meta.group,
              credit: layerCredit(l),
              context: layerCredit(l),
            }
          : {
            title: l.name,
            subtitle:
              number(l.collection.features.length) +
              (l.generated
                ? " cells · kernel density surface"
                : l.flows
                  ? " flows · from the imported table " + l.flows
                  : " features · " + (l.reference ? ref.name : l.editable ? "editable layer" : l.source ? (l.source.startsWith("Toolbox: ") ? "Made by " + l.source.slice(9) : "Imported " + l.source) : "Local query layer")),
            credit: l.dataSource || l.name,
            context: l.dataSource || l.name,
          },
    );
    app.idleStatus();
    app.draw();
  }

  /**
   * Goes to a part of the workspace: "map", "compare" (the Compare panel,
   * which colors the map by its scores while it shows), or the "data" and
   * "sql" panels. state.view is "compare" while Compare shows, else "map".
   */
  function setView(view, restoring = false) {
    if (!ready) return;
    if (view === "data" || view === "sql") {
      app.docks.show(view);
      return app.bench.render(view);
    }
    if (view === "compare") {
      // Compare needs the whole layer in memory; a tile layer is for viewing.
      if (!commandAllowed("view-compare", app.layer())) return app.notify(layerScope(app.layer()).reason);
      if (store.state.view === "compare" && restoring) return enterCompare(true);
      app.docks.show("compare");
      if (store.state.view !== "compare") enterCompare(restoring);
      return;
    }
    if (app.docks.isVisible("compare")) app.docks.hide("compare");
    // Back on the plain map, everything redraws for the focus layer (leaving
    // Compare does that itself).
    if (store.state.view === "compare") leaveCompare(restoring);
    else renderAll();
    app.docks.show("map");
  }

  function enterCompare(restoring = false) {
    const { state } = app;
    if (state.view === "map") app.mapCamera = app.atlas.camera();
    store.set({ view: "compare" });
    document.documentElement.dataset.comparing = "";
    const id = state.compareLayer || state.active;
    app.compare.open(id, !restoring && id !== state.active);
    app.renderInspector();
  }

  function leaveCompare(restoring = false) {
    app.compare.leave();
    store.set({ view: "map" });
    delete document.documentElement.dataset.comparing;
    app.atlas.setCompare(null);
    renderAll();
    if (app.mapCamera && !restoring) app.atlas.map.jumpTo(app.mapCamera);
    app.mapCamera = null;
  }

  /**
   * Keeps modes in step with the panels on screen: Compare is on while its
   * panel shows; the Data and SQL panels draw when they first appear.
   */
  function panelsShown(visible, added) {
    if (!ready) return;
    if (visible.has("compare") && store.state.view !== "compare") {
      if (commandAllowed("view-compare", app.layer())) enterCompare();
      else {
        app.notify(layerScope(app.layer()).reason);
        app.docks.hide("compare");
      }
    } else if (!visible.has("compare") && store.state.view === "compare" && !(app.docks.phone && placed(app.docks.tree).includes("compare")))
      // On a phone one panel shows at a time: Compare stays on, coloring the
      // map, while its panel is in the layout.
      leaveCompare();
    for (const id of added) if (id === "data" || id === "sql") app.bench.render(id);
    if (added.includes("table")) loadTable().then((t) => t.render(), report);
    if (added.includes("browser")) loadBrowser().catch(report);
    if (added.includes("toolbox")) app.toolbox.load().catch(report);
    if (added.includes("print")) app.loadPrint().then((p) => p.render(), report);
    if (added.includes("story")) app.story.load().then((p) => p.render(), report);
    if (added.includes("r")) app.rConsole.load().then((p) => p.render(), report);
    if (visible.has("log")) app.statusbar.seen();
  }

  /**
   * Makes a layer the focus (adding it on top of the stack if needed),
   * remembering each layer's own view settings.
   */
  function focusLayer(id, { fit = false } = {}) {
    app.analysis.cancel();
    const { state } = app;
    const layerViews = { ...state.layerViews };
    if (id !== state.active)
      layerViews[state.active] = Object.fromEntries(LAYER_VIEW_KEYS.map((key) => [key, state[key]]));
    const l = app.layerById(id);
    const saved =
      id === state.active
        ? {}
        : layerViews[id] || layerViewDefaults(catalog, l.preferredMeasure ?? (app.fieldList(l)[0] || ""));
    delete layerViews[id];
    store.set({ active: id, compareLayer: id, stack: withLayer(state.stack, id), ...saved, layerViews });
    setView("map");
    if (fit && l.web?.bbox && !l.collection.features.length) app.atlas.fitBounds(l.web.bbox);
    else if (fit) app.atlas.fit(l.collection);
  }
  const libraryViews = new Map();
  /** A layer with its point counts, without derived rates. */
  function countedLayer(id) {
    const base = baseLayer(id),
      counts = store.state.stack.find((e) => e.id === id)?.counts;
    return base && counts?.length ? withCounts(base, counts) : base;
  }
  // Derived rate fields (stats/rates.js) by collection and spec; computed by
  // ensureDerived, read here synchronously.
  const derivedValues = new WeakMap(),
    derivedViews = new Map(),
    failedDerived = new Set();
  const derivedStore = (collection) => {
    if (!derivedValues.has(collection)) derivedValues.set(collection, new Map());
    return derivedValues.get(collection);
  };
  // An access spec's `links` / `nearestOnly` only change drawing, so its fields are stored without them.
  const storeKey = (spec) => JSON.stringify(spec.kind === "access" ? { ...spec, links: undefined, nearestOnly: undefined } : spec);
  const derivedOf = (view, spec) => derivedValues.get(view.collection)?.get(storeKey(spec));
  /** A layer with the derived fields its stack entry asks for, once computed. */
  function withDerived(view, specs) {
    const parts = specs.map(derivedSpec).filter(Boolean).map((s) => derivedOf(view, s)).filter(Boolean);
    if (!parts.length) return view;
    const key = JSON.stringify(specs),
      hit = derivedViews.get(view.id);
    if (hit && hit.base === view.collection && hit.key === key && hit.parts.every((p, i) => p === parts[i])) return hit.view;
    const fields = parts.flatMap((p) => p.fields);
    const collection = {
      type: "FeatureCollection",
      features: view.collection.features.map((f, i) => ({
        ...f,
        properties: { ...f.properties, ...Object.fromEntries(parts.flatMap((p) => p.fields.map((n) => [n, p.values[n][i]]))) },
      })),
    };
    const extraFields = Object.assign({}, view.extraFields, ...parts.map((p) => p.extraFields));
    const derived = { ...view, collection, extraFields, derivedFields: fields };
    derivedViews.set(view.id, { base: view.collection, key, parts, view: derived });
    return derived;
  }
  /** Fits a model spec in the worker and keeps its predictions and residuals as fields. */
  async function deriveModel(id, spec) {
    const view = countedLayer(id);
    if (!view || derivedOf(view, spec)) return false;
    const request = await app.analysis.modelRequest(view, spec);
    const fresh = countedLayer(id);
    const result = await callStats(request);
    const [fit, res, sres] = modelFields(spec);
    const info = app.fieldMeta(fresh, spec.y) || {},
      label = app.label(spec.y, fresh);
    const values = (key) => fresh.collection.features.map((f) => result.byId[featureId(f)]?.[key] ?? null);
    derivedStore(fresh.collection).set(JSON.stringify(spec), {
      fields: [fit, res, sres],
      extraFields: {
        [fit]: { label: label + ": predicted by the regression", format: info.format, unit: info.unit, smoothed: true },
        [res]: { label: label + ": regression residual", format: "number", smoothed: true },
        [sres]: { label: label + ": standardized residual", format: "number", smoothed: true },
      },
      values: { [fit]: values("fitted"), [res]: values("residual"), [sres]: values("standardized") },
    });
    return true;
  }
  /** Measures access from each area's center to a point layer's facilities, as fields. */
  async function deriveAccess(id, spec) {
    const view = countedLayer(id);
    if (!view || derivedOf(view, spec)) return false;
    await ws.ensureFields([spec.population]);
    const facilities = app.layerById(spec.layer) || (await ws.loadLayer(spec.layer).then(() => baseLayer(spec.layer)));
    if (!facilities) throw new Error("The facility layer " + spec.layer + " is not available.");
    const fresh = countedLayer(id);
    const { points } = await app.analysis.locations(fresh, fresh.collection.features);
    const projection = app.tools.projection;
    const supply = facilities.collection.features.filter((f) => f.geometry?.type === "Point");
    const ids = fresh.collection.features.map(featureId);
    const out = accessMeasures(
      { xy: ids.map((i) => points[i] || null), population: fresh.collection.features.map((f) => f.properties?.[spec.population]) },
      {
        xy: supply.map((f) => projection.forward(f.geometry.coordinates)),
        size: supply.map((f) => (spec.size ? Number(f.properties?.[spec.size]) || 0 : 1)),
      },
      { within: spec.within, catchment: spec.catchment, kind: spec.decay },
    );
    const [near, within, ratio] = accessFields(spec);
    const name = facilities.name || spec.layer,
      unit = spec.size ? app.label(spec.size, facilities).toLowerCase() : name.toLowerCase();
    derivedStore(fresh.collection).set(storeKey(spec), {
      // What access links draw (map/flows.js), positions in [lon, lat].
      links: {
        pairs: out.pairs,
        nearestIndex: out.nearestIndex,
        demand: ids.map((i) => (points[i] ? projection.inverse(points[i]) : null)),
        supply: supply.map((f) => f.geometry.coordinates),
        name,
      },
      fields: [near, within, ratio],
      extraFields: {
        [near]: { label: "Miles to the nearest of " + name, format: "number", unit: " mi", smoothed: true },
        [within]: { label: name + " within " + spec.within + " miles", format: "integer", smoothed: true },
        [ratio]: {
          label: name + " access (E2SFCA, " + unit + " per 10,000 people)",
          format: "number",
          smoothed: true,
        },
      },
      values: { [near]: out.nearest, [within]: out.count, [ratio]: out.ratio },
    });
    return true;
  }
  /**
   * deck.gl arcs for a stack entry's access specs that ask for links, from
   * each area to the facilities in its catchment (map/flows.js), or null.
   */
  const accessArcs = new WeakMap();
  app.accessDecks = (entry) => {
    const specs = (entry.derived || []).map(derivedSpec).filter((d) => d?.kind === "access" && d.links);
    const view = specs.length && countedLayer(entry.id);
    if (!view) return null;
    const { selected, neighbor } = mapColors();
    const zoom = app.atlas.map.getZoom();
    const out = [];
    for (const spec of specs) {
      const stored = derivedOf(view, spec);
      if (!stored?.links) continue;
      const key = selected + neighbor + (spec.nearestOnly ? ":near" : "");
      let made = accessArcs.get(stored);
      if (made?.key !== key) {
        const drawn = accessLinks(stored.links, stored.links.demand, stored.links.supply, {
          color: rgb(neighbor),
          targetColor: rgb(selected),
          nearestOnly: !!spec.nearestOnly,
        });
        made = { key, drawn };
        accessArcs.set(stored, made);
        if (!spec.nearestOnly && drawn.nearestOnly)
          app.notify(
            "Access links to " + stored.links.name + ": " + number(drawn.pairs, 0) + " area–facility pairs are too many to draw, so each area shows its nearest facility.",
          );
      }
      out.push({
        kind: "arcs",
        id: "deck-access-" + entry.id + "-" + spec.layer,
        beforeId: ANCHORS.point,
        data: made.drawn.links,
        height: 0.35,
        opacity: accessLinkOpacity(zoom, made.drawn.nearestOnly),
        pickable: false,
      });
    }
    return out.length ? out : null;
  };
  /** Queen contiguity as neighbor indices by feature, for spatial smoothing. */
  async function contiguityRows(view) {
    const graph = view.reference
      ? (await ws.neighbors()).queen
      : view.geo && view.meta?.neighbors
        ? (await ws.loadGeoNeighbors(view.geo.level))?.queen
      : view.library && view.meta?.neighbors
        ? (await ws.loadLayerNeighbors(view.id)).queen
        : ws.graphs.get(view.id + "-queen") ||
          (await callStats({ type: "weights", features: view.collection.features, rule: "queen" }).then((g) => {
            ws.graphs.set(view.id + "-queen", g);
            return g;
          }));
    const index = new Map(view.collection.features.map((f, i) => [featureId(f), i]));
    return view.collection.features.map((f) =>
      (graph[featureId(f)] || []).filter((id) => index.has(id)).map((id) => index.get(id)),
    );
  }
  /** A service's attribution cut to its first clause for the map's corner (Properties ▸ Source has all of it). */
  const shortCredit = (text) => {
    const t = (text || "").split(/[:;]/)[0].trim();
    return t.length > 90 ? t.slice(0, 88) + "…" : t;
  };
  /** Where a tile layer's tiles are, for the map; null for other layers. */
  function tileSource(l) {
    if (l?.web?.raster) return l.web.raster;
    if (l?.raster) return rasterSource(l.id, l.raster);
    const meta = l?.meta;
    if (!meta?.tiled) return null;
    return {
      url: "pmtiles://" + new URL(catalog.path + meta.tiles, location.href).href,
      sourceLayer: meta.sourceLayer,
      idField: meta.idField,
      minzoom: meta.minzoom,
      maxzoom: meta.maxzoom,
    };
  }
  /** A layer without point counts. */
  /** A layer with the name its stack entry gives it (a renamed catalog layer). */
  const renamed = new Map();
  function baseLayer(id) {
    const view = sourceLayer(id),
      name = store.state.stack.find((e) => e.id === id)?.name;
    if (!view || !name || name === view.name) return view;
    const hit = renamed.get(id);
    if (hit?.view === view && hit.name === name) return hit.out;
    const out = { ...view, name };
    renamed.set(id, { view, name, out });
    return out;
  }
  function sourceLayer(id) {
    if (id === ws.ref.id) return ws.referenceView();
    const query = store.state.layers.find((l) => l.id === id);
    if (query) return query;
    const meta = ws.meta(id),
      collection = ws.layerCollection(id);
    if (!meta || !collection) return undefined;
    if (libraryViews.get(id)?.collection !== collection)
      libraryViews.set(id, { id, name: meta.name, collection, library: true, meta });
    return libraryViews.get(id);
  }
  /**
   * A polygon layer with fields counting the points of other layers inside
   * each area (count_<layer>), and rates per 10,000 people when the layer has
   * a population field (rate_<layer>). Cached until the inputs change.
   */
  const countViews = new Map();
  function withCounts(view, pointIds) {
    const points = pointIds.map(baseLayer).filter((p) => p && app.kindOf(p) === "point");
    if (!points.length || app.kindOf(view) === "point") return view;
    const hit = countViews.get(view.id);
    if (hit && hit.base === view.collection && hit.points.length === points.length && hit.points.every((p, i) => p === points[i].collection))
      return hit.view;
    const index = (c) => projectedIndex(c, app.tools.projection, featureId);
    const population = view.meta?.populationField;
    const extraFields = {},
      countFields = [],
      perArea = view.collection.features.map(() => ({}));
    const ids = view.collection.features.map(featureId);
    for (const p of points) {
      const counts = countPoints(index(view.collection), index(p.collection));
      const field = "count_" + p.id;
      extraFields[field] = { label: p.name + " (count)", format: "integer", pool: { kind: "count", numerator: field } };
      countFields.push(field);
      ids.forEach((id, i) => (perArea[i][field] = counts.get(id) ?? 0));
      if (population) {
        const rate = "rate_" + p.id;
        extraFields[rate] = {
          label: p.name + " per 10,000 people",
          format: "rate",
          pool: { kind: "ratio", numerator: field, denominator: population, scale: 10000 },
        };
        countFields.push(rate);
        view.collection.features.forEach((f, i) => {
          const pop = f.properties?.[population];
          perArea[i][rate] = pop > 0 ? (perArea[i][field] / pop) * 10000 : null;
        });
      }
    }
    if (points.length > 1) {
      extraFields.count_points = { label: "All counted points", format: "integer", pool: { kind: "count", numerator: "count_points" } };
      countFields.push("count_points");
      perArea.forEach((x) => (x.count_points = points.reduce((n, p) => n + x["count_" + p.id], 0)));
    }
    const collection = {
      type: "FeatureCollection",
      features: view.collection.features.map((f, i) => ({ ...f, properties: { ...f.properties, ...perArea[i] } })),
    };
    const counted = { ...view, collection, extraFields, countFields, countedFrom: points.map((p) => p.name) };
    countViews.set(view.id, { base: view.collection, points: points.map((p) => p.collection), view: counted });
    return counted;
  }

  /** A popup with the band values of rasters at a point, top layer first. */
  async function identifyPixels(point, layers) {
    const client = await app.rasters();
    const values = await Promise.all(layers.map((l) => client.values(l.id, [point], app.rasterLookup).then((v) => v[0], () => undefined)));
    app.atlas.popup(
      point,
      h(
        "div",
        { class: "map-popup", "data-popup": "raster" },
        h("h3", { text: number(point[1], 5) + ", " + number(point[0], 5) }),
        layers.map((l, i) =>
          h(
            "section",
            { "data-pixel": l.id },
            h("p", { class: "subtle", text: l.name }),
            values[i] === undefined
              ? h("p", { text: "Could not read this raster." })
              : !values[i]
                ? h("p", { text: "Outside the raster." })
                : h(
                    "dl",
                    null,
                    values[i].map((v, b) => [h("dt", { text: "Band " + (b + 1) }), h("dd", { text: v == null ? "no data" : number(v, Math.abs(v) < 100 ? 3 : 2) })]),
                  ),
          ),
        ),
      ),
    );
  }

  /** A popup for a feature of a layer that is not the focus, with a way to focus it. */
  function showPopup(layerId, id, lngLat) {
    const l = app.layerById(layerId);
    const f = l?.collection.features.find((x) => featureId(x) === id);
    if (!f) return;
    const fields = app.searchFields(l),
      props = f.properties || {};
    const meta = l.meta || (l.id === ws.ref.id || l.referenceFields ? ws.ref : null);
    const rows = popupRows(meta, props, { skip: [fields.labelField], config: store.state.stack.find((e) => e.id === layerId)?.fields });
    app.atlas.popup(
      lngLat,
      h(
        "div",
        { class: "map-popup", "data-popup": layerId },
        h("h3", { text: featureTitle(props, id, fields.labelField) }),
        h("p", { class: "subtle", text: [l.name, l.meta?.vintage].filter(Boolean).join(" · ") }),
        rows.length > 0 &&
          h(
            "dl",
            null,
            rows.map((r) => [
              h("dt", { text: r.label }),
              h("dd", null, r.href ? h("a", { href: r.href, target: "_blank", rel: "noopener", text: r.text }) : r.text),
            ]),
          ),
        // A viewer has no layers to focus: its popups only show.
        !viewer &&
          h("button", {
            class: "plain-btn",
            text: "Focus this layer",
            onclick: () => {
              app.atlas.closePopup();
              focusLayer(layerId);
              app.selectFeature(id);
            },
          }),
      ),
    );
  }

  /** A popup for one hexagon of a point layer drawn as hexagons: its points, and a way to zoom to them. */
  function showBinPopup(layerId, bin, lngLat) {
    const l = app.layerById(layerId);
    if (!l) return;
    const fields = app.searchFields(l);
    const wanted = new Set(bin.ids);
    const members = l.collection.features.filter((f) => wanted.has(featureId(f)));
    const title = (f) => featureTitle(f.properties || {}, featureId(f), fields.labelField);
    app.atlas.popup(
      lngLat,
      h(
        "div",
        { class: "map-popup", "data-popup": layerId, "data-bin": String(bin.count) },
        h("h3", { text: plural(bin.count, "point") }),
        h("p", { class: "subtle", text: l.name + " · one hexagon" }),
        h(
          "ul",
          { class: "bin-list" },
          members.slice(0, 6).map((f) => h("li", { text: title(f) })),
          members.length > 6 && h("li", { class: "subtle", text: "and " + number(members.length - 6, 0) + " more" }),
        ),
        h("button", {
          class: "plain-btn",
          text: "Zoom to these",
          onclick: () => {
            app.atlas.closePopup();
            app.atlas.fit({ type: "FeatureCollection", features: members });
          },
        }),
      ),
    );
  }

  // The docks go up before the map, whose container needs a size.
  app.docks = createDocks({
    root: $("workspace"),
    store: $("panel-store"),
    switcher: $("switcher"),
    panels: Object.fromEntries(Object.entries(PANEL_BODIES).map(([id, body]) => [id, { body: $(body) }])),
    tree: viewer ? PRESETS.minimal.tree() : normalizeLayout(loadPref("layout")).tree,
    // A viewer's layout is the map alone, and the visitor's own layout is left as it was.
    onTree: (tree) => !viewer && savePref("layout", { tree, known: PANEL_IDS }),
    onShow: (visible, added) => panelsShown(visible, added),
    phone: matchMedia(viewer ? "not all" : "(max-width: 760px)"),
  });
  app.docks.render();
  app.atlas = initMap({
    region: catalog.region,
    regionPath: catalog.path,
    onSelect: ({ layer, id, lngLat, additive, deck }) => {
      if (layer === "cmp") return app.compare.toggle(id);
      // deck.gl's objects: a hexagon of points, or an arc that stands for a line feature.
      if (deck?.ids) return showBinPopup(layer, deck, lngLat);
      if (deck) {
        if (deck.id == null) return;
        ({ id } = deck);
      }
      // The topmost feature wins: the focus layer's opens the inspector; any other a popup.
      app.atlas.closePopup();
      if (viewer || layer !== store.state.active) showPopup(layer, id, lngLat);
      else if (additive) app.togglePick(id);
      else app.selectFeature(id);
    },
    // The select tool's box: the focus layer's features in it (Shift adds to the selection).
    onBox: ({ hits, additive }) => {
      const { active, selected, picks, view } = store.state;
      if (view === "compare") return app.notify("Pick areas for Compare one at a time, by clicking them.");
      const before = additive ? [selected, ...picks].filter(Boolean) : [];
      const ids = new Set([...before, ...hits.filter((h) => h.layer === active).map((h) => h.id)]);
      app.atlas.closePopup();
      app.selectMany(ids);
    },
    // Rasters answer a click with their pixel values: always when one is the
    // current layer, and where no feature is hit while one is shown.
    onPoint: ({ lngLat, found }) => {
      const shown = [...store.state.stack].reverse().filter((e) => isShown(e, store.state.groups)).map((e) => app.layerById(e.id)).filter((l) => l?.raster);
      const current = app.layer();
      if (!current?.raster && (found.length || !shown.length)) return false;
      const layers = current?.raster ? [current, ...shown.filter((l) => l !== current)] : shown;
      identifyPixels(lngLat.toArray(), layers).catch(report);
      return true;
    },
    // The lasso: a freehand shape drawn with the select tool.
    onLasso: ({ ring, additive }) => app.selectInShape({ kind: "polygon", ring }, additive),
    onPointer: (lngLat) => app.statusbar?.position(lngLat),
  });
  // GeoTIFF layers draw through cog:// tiles from the raster worker; its
  // client loads with the first tile, so nothing of it is in the first map.
  app.rasterFiles = new Map();
  app.rasterLookup = (id) => {
    const l = app.layerById(id);
    return l?.raster ? { raster: l.raster, file: app.rasterFiles.get(id) } : null;
  };
  app.rasters = () => (app.rasterClient ??= import("./raster/client.js"));
  app.atlas.addProtocol("cog", (params, abort) => app.rasters().then((m) => m.tile(params, abort, app.rasterLookup)));
  async function starterState() {
    // A per-browser preference: "tracts" starts with the classic Census tract map instead of counties.
    if (catalog.geoCatalog && loadPref("start", "counties") !== "tracts") {
      const gc = await ws.geoCatalog().catch(() => null);
      const spec = gc && defaultCountySpec(gc);
      const county = spec && await ws.hydrateGeoLayer(spec).catch(() => null);
      if (county) {
        const measure = county.preferredMeasure || spec.measure || "";
        const cols = [county.meta?.idField, county.meta?.labelField, measure].filter(Boolean).join(", ");
        const sql = measure
          ? `SELECT ${cols}\nFROM ${county.id}\nORDER BY ${measure} DESC NULLS LAST`
          : `SELECT *\nFROM ${county.id}`;
        return {
          ...defaults(catalog),
          active: county.id,
          measure,
          sql,
          layers: [county],
          stack: [stackEntry(county.id)],
        };
      }
    }
    await ws.loadDisplay();
    return defaults(catalog);
  }
  app.starterState = starterState;

  await Promise.all([
    app.atlas.ready.then(() => bootLog("engine", "map engine ready")),
    starterState().then(async (initial) => {
      store.replace(initial);
      await ws.syncGeoViews(initial.layers);
      const activeLayer = initial.layers.find((l) => l.id === initial.active) || ws.referenceView();
      bootLog("display", number(activeLayer.collection.features.length, 0) + " " + activeLayer.name);
    }),
  ]);
  app.style = createStyle(app);
  app.symbology = createSymbology(app);
  app.properties = createProperties(app);
  // The attribute table loads the first time it shows (panels/table.js).
  let table = null,
    tableLoading = null;
  // Each lazy panel keeps its loading promise, so two callers at once (showing the panel and a command) share one panel.
  const loadTable = () => (tableLoading ||= import("./panels/table.js").then((m) => (table = m.createTable(app))));
  // The Browser (library and web services) loads the first time it shows.
  let browser = null;
  const loadBrowser = () => (browser ||= import("./panels/browser.js").then((m) => m.createBrowser(app)));
  app.browser = { load: loadBrowser };
  // The Toolbox (tools/*) loads the first time it shows, or a tool is asked for.
  let toolbox = null;
  // The print layout editor loads the first time its panel shows.
  let printPanel = null;
  app.loadPrint = () => (printPanel ||= import("./panels/print.js").then((m) => m.createPrint(app)));
  // The Story panel (stories of scenes from the map) loads the first time it shows.
  let storyPanel = null;
  let rConsolePanel = null;
  app.rConsole = {
    load: () => (rConsolePanel ||= import("./panels/r-console.js").then((m) => m.createRConsolePanel(app))),
  };
  app.story = {
    load: () => (storyPanel ||= import("./panels/story.js").then((m) => m.createStoryPanel(app))),
    /** The player while a story is presented. */
    player: null,
    /** Presents a story (the panel's, by default, from its start) as a tour on the live map. */
    async present(storyId, sceneId) {
      const { stories } = app.state;
      const story = stories.find((s) => s.id === storyId) || (storyPanel && (await storyPanel).current().story) || stories[0];
      if (!story?.scenes.length) return app.notify("A story needs a scene first: Project ▸ Add scene to story.");
      const { presentStory } = await import("./story/rumb-stage.js");
      return presentStory(app, story, sceneId);
    },
  };
  app.toolbox = {
    load: () => (toolbox ||= import("./panels/toolbox.js").then((m) => m.createToolbox(app))),
    /** Shows the Toolbox on a tool's form (`values` fills it, as History does). */
    open: (id, values) => {
      app.docks.show("toolbox");
      return app.toolbox.load().then((t) => t.open(id, values), report);
    },
  };
  app.table = {
    open: (id) => loadTable().then((t) => t.open(id), report),
    render: () => table?.render(),
    step: (delta) => loadTable().then((t) => t.step(delta), report),
    /** The feature's place in the table's rows, once the table has loaded: { k, of } or null. */
    placeOf: (id) => table?.placeOf(id) ?? null,
  };
  app.values = app.style.values;
  app.inspector = createInspector(app);
  app.analysis = createAnalysis(app);
  app.bench = createWorkbench(app);
  app.syncEditable = watchEditableTables(app);
  // The edit session ends (without its unsaved edits) when its layer goes, or another project opens.
  store.subscribe((state, keys) => {
    if (keys.has("layers") && app.editing && !state.layers.some((l) => l.id === app.editing.layerId)) app.editing.stop({ ask: false });
    // A removed GeoTIFF closes in the raster worker (undo opens it again from its file).
    if (keys.has("layers") && app.rasterClient)
      app.rasterClient.then((m) => {
        for (const id of m.openIds()) if (!state.layers.some((l) => l.id === id)) m.close(id);
      });
  });
  app.compare = createCompare(app);
  app.files = createFiles(app);
  app.statusbar = createStatusbar(app);
  app.log = createLog(app);
  app.tools = createTools(app);
  app.filter = createFilter(app);
  // Sharing loads when used, or when the address holds a shared map.
  const share = () => import("./panels/share.js").then((m) => (app.share ??= m.createShare(app)));
  if (/^#state=/.test(location.hash)) share();
  window.addEventListener("hashchange", () => /^#state=/.test(location.hash) && share().then((s) => s.fromAddress()));
  app.loadShare = share;
  // Project ▸ Publish (a viewer link and embed code) loads on first use.
  app.loadPublish = () => import("./panels/publish.js").then((m) => (app.publish ??= m.createPublish(app)));
  const offline = createOffline({
    region: catalog.region.id,
    status,
    notify: app.notify,
    onState: (state) =>
      app.statusbar.network({ partial: "cached", ready: "offline ready" }[state] || "online", state === "ready"),
  });
  if (offline.supported) app.offline = offline;
  offline.register(__RUMB_DEV__);
  onSettings(() => {
    app.atlas.retheme();
    if (store.state.view === "compare") app.setView("compare", true);
    else if (store.state.view === "map") app.draw();
  });
  ready = true;
  store.subscribe((state, keys) => {
    if (keys.has("graticule")) app.atlas.graticule(state.graticule);
  });
  renderAll();
  // The viewer's layer list and its way into rumb (a lazy chunk, viewers only).
  if (viewer) import("./panels/viewer.js").then((m) => (app.viewerControls = m.createViewer(app)), report);
  // Panels the saved layout shows at load (Compare, SQL) start now that the app is ready.
  const shown = new Set(PANEL_IDS.filter(app.docks.isVisible));
  panelsShown(shown, [...shown]);
  const firstMap = () => {
    if (!store.state.stack.some((e) => isShown(e, store.state.groups) && app.atlas.drawn(e.id))) return false;
    performance.mark("rumb-first-map");
    timings.firstMap = Math.round(performance.now());
    return true;
  };
  app.atlas.map.once("idle", () => {
    // The map can settle once before its layer is drawn (an embedded viewer
    // often does): the time is then taken at the idle that has it.
    if (!firstMap()) {
      const again = () => firstMap() && app.atlas.map.off("idle", again);
      app.atlas.map.on("idle", again);
    }
    bootLog("first-map", timings.firstMap ? "drawn at " + number(timings.firstMap, 0) + " ms" : "ready");
    // The Symbology panel's class table and histogram wait for the first map.
    app.symbology.ready();
    // Autosave (a lazy chunk) follows the first map, reopening the project in
    // use here unless a shared link or a project file brought one.
    startAutosave();
    // Animated readouts (GSAP, a lazy chunk) load after the first map, if motion is allowed.
    startReadouts();
    // The reference table index follows the first map only when the reference layer is on the map.
    if (ws.ref.tables && store.state.stack.some((e) => e.id === ws.ref.id))
      ws.tables().then((index) => {
        tableIndex = index;
        if (store.state.view === "map" && app.layer()?.id === ws.ref.id) app.style.renderControls(app.fieldList(app.layer()));
      }, () => {});
  });
  wire(app);
  // The map follows its pane's size (docks resized, folded or moved).
  new ResizeObserver(() => app.atlas.map.resize()).observe($("map"));
  const missing = unknownRegion(catalog.index, location.search);
  if (missing) app.notify("No data for the region “" + missing + "” here; opened " + catalog.region.name + ".");
  // A link with #state= opens its shared map once the first map is up, and a
  // project opened in another region waits in the pending cache for this one.
  const shared = /^#state=/.test(location.hash),
    pending = new URLSearchParams(location.search).has("restore");
  const loaded = Promise.all([
    shared && app.loadShare().then((s) => s.fromAddress()),
    pending && app.files.restorePending().catch(report),
  ]).catch(() => {});
  // Autosave's API once it has started (null where the browser keeps nothing).
  let autosaveStarted = false,
    autosaveIs;
  app.autosaveReady = new Promise((resolve) => (autosaveIs = resolve));
  function startAutosave() {
    if (autosaveStarted) return;
    autosaveStarted = true;
    // A viewer shows a map without keeping it: nothing is saved in the visitor's browser.
    if (viewer) return autosaveIs(null);
    loaded
      .then(() => import("./core/autosave.js"))
      .then((m) => m.startAutosave(app, { fresh: shared || pending }))
      .then(
        (a) => autosaveIs((app.autosave = a)),
        (e) => {
          report(e);
          autosaveIs(null);
        },
      );
  }
  // ?at=lon,lat,zoom (the national tract map's "Open <state>") keeps the place
  // on the map; it is dropped from the address once used.
  const at = cameraFromSearch(location.search);
  if (at) {
    app.atlas.map.jumpTo(at);
    const url = new URL(location.href);
    url.searchParams.delete("at");
    history.replaceState(history.state, "", url.pathname + url.search + url.hash);
  }

  // For debugging in the console, the e2e checks and scripts/benchmark-browser.mjs.
  window.rumb = {
    version: VERSION,
    timings,
    app,
    bridge: (app.bridge = createBridge(app)),
    map: app.atlas.map,
    runCommand: app.runCommand,
    /** The print modules, loaded on first use (the e2e checks). */
    print: () =>
      Promise.all([import("./print/layout.js"), import("./print/compose.js"), import("./print/render.js"), import("./print/pdf.js")]).then(([layout, compose, render, pdf]) => ({ ...layout, ...compose, ...render, ...pdf })),
    /**
     * Shows the panel that holds the first element matching a CSS selector,
     * as a click on its tab would (the e2e checks, scripts/screens.mjs).
     * Returns the panel id, or null when the element is in no panel.
     */
    reveal(selector) {
      let el = null;
      try {
        el = document.querySelector(selector);
      } catch {
        return null;
      }
      const body = el?.closest("#panel-store > *, .pane-body > *");
      const id = body ? Object.keys(PANEL_BODIES).find((k) => PANEL_BODIES[k] === body.id) || null : null;
      if (id && !app.docks.isVisible(id)) app.docks.show(id);
      // A control on a hidden Properties tab: show that tab.
      const tab = el?.closest("[data-prop-tab]");
      if (tab?.hidden) app.properties.select(tab.dataset.propTab);
      return id;
    },
    /** Appearance settings: rumb.appearance({ theme: "hud" }). */
    appearance: update,
    get state() {
      return store.state;
    },
    /** A separate DuckDB with the reference layer registered (for benchmarks). */
    openDatabase: async (options) => {
      const { openDatabase } = await import("./data/database.js");
      return openDatabase(options || { reference: await ws.reference() });
    },
  };
  // Auto-pair with DENR when opened with ?bridge=<uuid> (never in read-only viewer).
  if (!app.viewer) {
    const room = new URLSearchParams(location.search).get("bridge");
    if (isBridgeRoom(room)) {
      import("./panels/bridge.js")
        .then((m) => m.connectBridge(app, room))
        .catch(report);
    }
  }
}

/** Counts the map's shown point layers in each area of the focus layer, or stops counting. */
function toggleCounts(app) {
  const { state } = app,
    entry = state.stack.find((e) => e.id === state.active);
  if (app.kindOf(app.layer()) === "point") throw new Error("Make a polygon layer the focus to count points in its areas.");
  if (entry?.counts?.length) {
    app.store.set({ stack: state.stack.map((e) => (e.id === state.active ? { ...e, counts: [] } : e)) });
    if (/^(count|rate)_/.test(state.measure)) app.store.set({ measure: app.fieldList(app.layer())[0] || "" });
    return app.renderAll();
  }
  const points = state.stack.filter((e) => isShown(e, state.groups) && e.id !== state.active && app.kindOf(app.layerById(e.id)) === "point");
  if (!points.length) throw new Error("Add a point layer to the map first (N), then count its points here.");
  app.store.set({ stack: state.stack.map((e) => (e.id === state.active ? { ...e, counts: points.map((p) => p.id) } : e)) });
  app.setMeasure("count_" + points.at(-1).id);
  app.notify("Counted " + points.map((p) => app.layerById(p.id).name).join(", ") + " in each area.");
}

/** Moves the focus to the next shown layer below (-1) or above (+1) in the stack. */
function stepFocus(app, delta) {
  const shown = app.state.stack.filter((e) => isShown(e, app.state.groups));
  const i = shown.findIndex((e) => e.id === app.state.active);
  const next = shown[i + delta];
  if (next) app.focusLayer(next.id);
}

/** Which panel each old sidebar section became. */
const SECTION_PANELS = { layers: "layers", style: "style", analyze: "analysis", filter: "filter" };

/** Shows a panel (layers, style, analyze, filter) and focuses its first control. */
function focusSection(app, name) {
  const panel = SECTION_PANELS[name] || name;
  app.docks.show(panel);
  $(PANEL_BODIES[panel])?.querySelector("select, button, input")?.focus();
}

function wire(app) {
  const { store } = app;
  const inMap = () => app.state.view === "map" || app.state.view === "compare";

  /** Picks the map tool: "pan", "identify", "select", "lasso", "select-polygon", "select-radius" or "measure". */
  function setMode(mode) {
    if (mode === "measure") return runCommand("measure");
    if (mode === "select-polygon" || mode === "select-radius") return runCommand("tool-" + mode);
    if (app.tools.active) app.tools.stop();
    app.atlas.setMode(mode);
    refreshTools();
  }
  // The drawing a select-by-shape tool started, while it lasts.
  let shapeTool = null;
  /** Selects in a polygon drawn by its corners, or a circle (center, then edge). */
  function selectByShape(kind) {
    const done = (filter) => {
      shapeTool = null;
      if (filter) app.selectInShape(filter);
      refreshTools();
    };
    if (kind === "polygon") app.tools.drawArea((ring) => done(ring.length >= 3 ? { kind: "polygon", ring } : null), "Select in a polygon");
    else app.tools.drawCircle("Select within a radius", ({ center, miles }) => done({ kind: "radius", center, miles }));
    shapeTool = "select-" + kind;
    refreshTools();
  }
  /** The toolbar shows the map tool in use (measuring and drawing a selection count as one). */
  function refreshTools() {
    if (!app.tools.active) shapeTool = null;
    const tool = app.tools.active === "measure" ? "measure" : shapeTool || app.atlas.mode;
    for (const b of document.querySelectorAll("#toolbar [data-mode]")) b.setAttribute("aria-pressed", String(b.dataset.mode === tool));
  }
  const fullscreen = createFullscreen({
    buttons: [$("fullscreen-btn"), $("viewer-fullscreen")],
    onNotify: app.notify,
    onChange: () => requestAnimationFrame(() => app.atlas.map.resize()),
  });
  const keysOf = Object.fromEntries(SHORTCUTS.map(([id, keys]) => [id, keys.split("  or  ")[0]]));
  /** Which menu items show a check, and whether it is on. */
  let savedOverlays = null;
  const toggleOverlay = (key) => {
    const cur = getSettings().overlays;
    update({ overlays: { ...cur, [key]: !cur[key] } });
  };
  const checks = {
    "tool-pan": () => app.tools.active !== "measure" && app.atlas.mode === "pan",
    "tool-identify": () => app.tools.active !== "measure" && app.atlas.mode === "identify",
    "tool-select": () => app.tools.active !== "measure" && !shapeTool && app.atlas.mode === "select",
    "tool-select-freehand": () => app.tools.active !== "measure" && !shapeTool && app.atlas.mode === "lasso",
    "tool-select-polygon": () => shapeTool === "select-polygon",
    "tool-select-radius": () => shapeTool === "select-radius",
    "toggle-editing": () => !!app.editing,
    measure: () => app.tools.active === "measure",
    graticule: () => !!app.state.graticule,
    tilt: () => app.atlas.tilted(),
    "view-compare": () => app.state.view === "compare",
    fullscreen: () => fullscreen.active,
    "toggle-overlays": () => overlaysHidden(getSettings().overlays),
    "overlay-title": () => getSettings().overlays.title,
    "overlay-legend": () => getSettings().overlays.legend,
    "overlay-controls": () => getSettings().overlays.controls,
    "overlay-attribution": () => getSettings().overlays.attribution,
  };
  /** A menu's items for ui/menu.js, from command ids, "-" and "@panels" / "@layouts". */
  function menuItems(list) {
    return list.flatMap((item) => {
      if (item === "-") return [{ separator: true }];
      if (item === "@panels")
        return [
          { heading: "Panels" },
          ...PANEL_IDS.filter((id) => id !== "map").map((id) => ({
            label: PANELS[id].label,
            checked: app.docks.isVisible(id),
            action: () => (app.docks.isVisible(id) ? app.docks.hide(id) : app.docks.show(id)),
          })),
        ];
      if (item === "@bookmarks")
        return [
          { heading: "Bookmarks" },
          ...app.state.bookmarks.map((b) => ({ label: b.name, icon: "bookmark", action: () => goToBookmark(app, b) })),
          { label: "Bookmark this view", command: "bookmark-add", icon: "plus", action: () => runCommand("bookmark-add") },
          { label: "Manage bookmarks…", command: "bookmarks", action: () => runCommand("bookmarks") },
        ];
      if (item === "@layouts")
        return [
          { heading: "Layouts" },
          ...Object.entries(PRESETS).map(([key, p]) => ({
            label: p.label,
            icon: "layout",
            keys: keysOf["layout-" + key],
            action: () => app.docks.applyPreset(key),
          })),
        ];
      const c = COMMANDS.find((x) => x.id === item);
      // Undo and redo name their step ("Undo remove Fire stations").
      // While editing, they step through the edit session.
      const steps = app.editing || app.autosave;
      const step = c.id === "undo" ? steps?.undoLabel ?? null : c.id === "redo" ? steps?.redoLabel ?? null : null;
      return [
        {
          label: step ? c.label + " " + step : c.short || c.label,
          command: c.id,
          keys: keysOf[c.id],
          checked: checks[c.id]?.(),
          disabled: !commandAllowed(c.id, app.layer()) || (step !== null && !step),
          action: () => Promise.resolve().then(() => runCommand(c.id)).catch(report),
        },
      ];
    });
  }

  const commands = bindCommands({
    palette: () => {
      // The library loads in the background so its layers can be offered.
      app.ws.library().then((lib) => (library = lib), () => {});
      palette.open();
    },
    "view-map": () => app.setView("map"),
    "view-compare": () => app.setView("compare"),
    "view-data": () => app.setView("data"),
    "view-sql": () => app.setView("sql"),
    "layout-workstation": () => app.docks.applyPreset("workstation"),
    "layout-compare": () => app.docks.applyPreset("compare"),
    "layout-data": () => app.docks.applyPreset("data"),
    "layout-minimal": () => app.docks.applyPreset("minimal"),
    "layout-print": () => app.docks.applyPreset("print"),
    fullscreen: () => fullscreen.toggle(),
    "toggle-overlays": () => {
      const cur = getSettings().overlays;
      if (!overlaysHidden(cur)) savedOverlays = cur;
      const next = toggledOverlays(cur, savedOverlays);
      update({ overlays: next });
      app.notify(overlaysHidden(next) ? "Hid map overlays (Ctrl+Alt+O to restore)." : "Restored map overlays.");
    },
    "overlay-title": () => toggleOverlay("title"),
    "overlay-legend": () => toggleOverlay("legend"),
    "overlay-controls": () => toggleOverlay("controls"),
    "overlay-attribution": () => toggleOverlay("attribution"),
    "next-pane": () => app.docks.cyclePane(1),
    "prev-pane": () => app.docks.cyclePane(-1),
    "next-tab": () => app.docks.cycleTab(1),
    "prev-tab": () => app.docks.cycleTab(-1),
    inspector: () => focusSection(app, "inspector"),
    "print-layout": () => app.docks.show("print"),
    story: () => app.docks.show("story"),
    "story-add-scene": () => {
      app.docks.show("story");
      app.story.load().then((p) => p.addFromMap(), report);
    },
    "story-present": () => app.story.present().catch(report),
    "story-export": () => {
      app.docks.show("story");
      app.story.load().then((p) => p.openExportDialog(), report);
    },
    "story-handout-pdf": () => {
      app.docks.show("story");
      app.story.load().then((p) => p.openExportDialog(), report);
    },
    "tool-pan": () => setMode("pan"),
    "tool-identify": () => setMode("identify"),
    "tool-select": () => setMode("select"),
    "tool-select-freehand": () => setMode("lasso"),
    "tool-select-polygon": () => selectByShape("polygon"),
    "tool-select-radius": () => selectByShape("radius"),
    "select-expression": () => app.toolbox.open("select-expression"),
    "select-location": () => app.toolbox.open("select-location"),
    "invert-selection": () => {
      const chosen = new Set(app.selection());
      const rest = [...app.values.keys()].map(String).filter((id) => !chosen.has(id));
      app.atlas.closePopup();
      if (!rest.length) {
        app.selectMany([]);
        return app.notify("Every feature was selected; now none is.");
      }
      app.selectMany(rest);
      app.notify("Selected the other " + number(Math.min(rest.length, SELECT_LIMIT), 0) + " features.");
    },
    "zoom-full": () => inMap() && app.atlas.map.fitBounds(app.catalog.region.bounds, { padding: 30 }),
    "select-all": () => {
      app.selectMany(app.values.keys());
    },
    "zoom-selection": () => {
      const { selected, picks } = app.state;
      const features = [...new Set([selected, ...picks])].filter(Boolean).map((id) => app.values.get(id)).filter(Boolean);
      if (!features.length) return app.notify("Select features first: click them, or drag a box with the Select tool.");
      app.atlas.fit({ features });
    },
    menubar: () => app.menubar.focus(),
    "bookmark-add": () => {
      if (app.state.view !== "map" && app.state.view !== "compare") app.setView("map");
      const b = bookmarkView(app);
      app.notify("Bookmarked this view as “" + b.name + "”.", { action: () => openBookmarks(app), label: "Rename" });
    },
    bookmarks: () => openBookmarks(app),
    layers: () => focusSection(app, "layers"),
    style: () => focusSection(app, "style"),
    analyze: () => focusSection(app, "analyze"),
    "attribute-table": () => app.table.open(),
    find: () => {
      if (app.state.view !== "map") app.setView("map");
      openFind(app);
    },
    regions: () => openRegions(app),
    fit: () => inMap() && $("fit").click(),
    "zoom-in": () => inMap() && app.atlas.map.zoomIn(),
    "zoom-out": () => inMap() && app.atlas.map.zoomOut(),
    "clear-selection": () => {
      store.set({ selected: null, picks: [], inspector: !!app.state.result });
      app.renderInspector();
      app.filter?.render();
      if (store.state.filter?.kind === "radius" && store.state.filter.orSelection) app.draw();
    },
    "run-analysis": () => {
      if (app.state.view !== "map") app.setView("map");
      if (!$("analyze").disabled) app.analysis.run();
    },
    density: () => {
      if (app.state.view !== "map") app.setView("map");
      import("./panels/density.js").then((m) => m.openDensity(app), report);
    },
    flows: () => {
      if (app.state.view !== "map") app.setView("map");
      import("./panels/flows.js").then((m) => m.openFlows(app), report);
    },
    access: () => {
      if (app.state.view !== "map") app.setView("map");
      import("./panels/access.js").then((m) => m.openAccess(app), report);
    },
    "r-console": () => app.docks.show("r"),
    "connect-denr": () => import("./panels/bridge.js").then((m) => m.openBridge(app), report),
    "smooth-rate": () => {
      if (app.state.view !== "map") app.setView("map");
      import("./panels/smooth.js").then((m) => m.openSmooth(app), report);
    },
    "hot-spots": () => {
      if (app.state.view !== "map") app.setView("map");
      if (app.state.method !== "gistar") {
        app.analysis.clearResults();
        store.set({ method: "gistar" });
        app.renderAll();
      }
      if (!$("analyze").disabled) app.analysis.run();
    },
    "export-stats": () => app.state.result && app.analysis.exportStats(),
    import: () => $("file-picker").click(),
    "new-project": () => app.autosaveReady.then((a) => a && app.perform(null, () => a.newProject())),
    projects: () => import("./panels/projects.js").then((m) => m.openProjects(app)),
    versions: () => import("./panels/projects.js").then((m) => m.openVersions(app)),
    // A change made just now is a step of its own before it is undone.
    undo: () => (app.editing ? app.editing.undo() : app.autosaveReady.then((a) => (a?.checkpoint(), a?.undoLabel && app.perform(null, () => a.undo())))),
    redo: () => (app.editing ? app.editing.redo() : app.autosaveReady.then((a) => a?.redoLabel && app.perform(null, () => a.redo()))),
    "toggle-editing": () => (app.editing ? app.editing.stop() : app.startEditing(store.state.active)),
    "save-edits": () => (app.editing ? app.editing.save() : app.notify("Nothing is being edited.")),
    "discard-edits": () => (app.editing ? app.editing.discard() : app.notify("Nothing is being edited.")),
    "add-features": async () => (await app.startEditing(store.state.active))?.setTool("add"),
    "edit-attributes": () => {
      const [fid] = app.editing?.openFids || [];
      if (fid == null) return app.notify(app.editing ? "Click a feature first." : "Start editing a layer first.");
      return app.editing.editAttributes(fid);
    },
    "copy-features": () => (app.editing ? app.editing.copy() : app.notify("Start editing a layer first.")),
    "paste-features": () => (app.editing ? app.editing.paste() : app.notify("Start editing a layer first.")),
    "delete-features": () => (app.editing ? app.editing.remove() : app.notify("Start editing a layer first.")),
    open: () => $("project-picker").click(),
    save: () => app.perform($("save-project"), app.files.saveProject),
    export: () => inMap() && $("export-map").click(),
    offline: () => app.offline && app.perform(null, app.offline.download),
    reset: () => import("./panels/reset.js").then((m) => m.openReset(app)),
    "theme-next": () => {
      const s = cycleTheme();
      app.notify("Theme: " + THEMES.find((t) => t.id === s.theme).name);
    },
    appearance: openAppearance,
    coords: () => update({ coords: getSettings().coords === "dms" ? "dd" : "dms" }),
    help: () => openHelp(app.version),
    graticule: () => store.set({ graticule: !app.state.graticule }),
    "add-layer": () => app.openAddData(),
    browser: () => app.docks.show("browser"),
    toolbox: () => {
      app.docks.show("toolbox");
      return app.toolbox.load().then((t) => t.focus(), report);
    },
    "tool-history": () => {
      app.docks.show("toolbox");
      return app.toolbox.load().then((t) => t.history(), report);
    },
    ...Object.fromEntries(COMMANDS.filter((c) => c.id.startsWith("tool:")).map((c) => [c.id, () => app.toolbox.open(c.id.slice(5))])),
    "new-layer": () => import("./edit/layers.js").then((m) => m.newLayer(app)),
    "editable-copy": () => import("./edit/layers.js").then((m) => m.editableCopy(app, app.layer())),
    "add-service": () => {
      app.docks.show("browser");
      return app.browser.load().then((b) => b.focus(), report);
    },
    "add-raster": () => $("file-picker").click(),
    "add-raster-url": () => {
      app.docks.show("browser");
      return app.browser.load().then((b) => b.focus(), report);
    },
    "roads-position": () => {
      store.set({ roads: app.state.roads === "below" ? "above" : "below" });
      app.renderAll();
    },
    "places-position": () => {
      const order = ["above", "below", "none"];
      const next = order[(order.indexOf(app.state.places || "above") + 1) % order.length];
      store.set({ places: next });
      app.renderAll();
      const labels = { above: "City names: above areas.", below: "City names: below areas.", none: "City names hidden." };
      app.notify(labels[next]);
    },
    measure: () => {
      if (app.state.view !== "map" && app.state.view !== "compare") app.setView("map");
      app.tools.measure();
    },
    locate: () => {
      if (app.state.view !== "map") app.setView("map");
      return app.tools.locate();
    },
    "filter-radius": () => {
      focusSection(app, "filter");
      app.filter.pickCenter();
    },
    "filter-buffer": () => {
      focusSection(app, "filter");
      return app.perform(null, async () => app.filter.bufferSelection());
    },
    "filter-draw": () => {
      focusSection(app, "filter");
      app.filter.drawArea();
    },
    "filter-clear": () => app.filter.clear(),
    "count-points": () => toggleCounts(app),
    share: () => app.perform(null, async () => (await app.loadShare()).copyLink()),
    publish: () => app.perform(null, async () => (await app.loadPublish()).open()),
    "export-data": () => import("./panels/exports.js").then((m) => m.openExport(app)),
    report: () =>
      app.perform(null, async () => {
        if (app.state.view !== "map") app.setView("map");
        const { openReport } = await import("./report/report.js");
        openReport(app);
      }),
    tilt: () => {
      if (app.state.view !== "map") app.setView("map");
      app.atlas.tilt(!app.atlas.tilted());
    },
    "layer-down": () => stepFocus(app, -1),
    "copy-style": () => app.copyStyle(),
    "paste-style": () => app.applyStyle(app.styleClipboard),
    "save-style": () => {
      focusSection(app, "style");
      $("styles-box").open = true;
      $("style-name").focus();
    },
    "layer-up": () => stepFocus(app, 1),
  });
  // A tile layer turns off the commands that need its shapes (core/scope.js).
  const runCommand = (id) =>
    commandAllowed(id, app.layer()) ? commands(id) : app.notify(layerScope(app.layer()).reason);
  app.runCommand = runCommand;

  // The palette lists commands, then layers, measures and themes; places
  // matching the query come last.
  const available = {
    "filter-clear": () => !!app.state.filter,
    "filter-buffer": () => !!app.state.selected,
    "export-stats": () => !!app.state.result,
    "clear-selection": () => !!app.state.selected,
    offline: () => !!app.offline,
  };
  let library = null;
  const palette = createPalette((query) => {
    const { state } = app;
    const items = COMMANDS.filter(
      (c) => c.id !== "palette" && (available[c.id]?.() ?? true) && commandAllowed(c.id, app.layer()),
    ).map((c) => ({
      group: c.group,
      label: c.label,
      keys: keysOf[c.id],
      run: () => runCommand(c.id),
    }));
    for (const l of app.allLayers())
      items.push({
        group: "Layer",
        label: l.name,
        hint: l.id === state.active ? "showing" : "",
        run: () => (l.id === app.state.active ? app.setView("map") : app.showLayer(l.id)),
      });
    for (const f of app.fieldList(app.layer()))
      items.push({
        group: "Measure",
        label: app.label(f),
        hint: f === state.measure ? "showing" : "",
        run: () => {
          if (app.state.view !== "map") app.setView("map");
          app.setMeasure(f);
        },
      });
    for (const b of state.bookmarks) items.push({ group: "Bookmark", label: b.name, run: () => goToBookmark(app, b) });
    for (const t of THEMES)
      items.push({ group: "Theme", label: t.name, hint: t.note, run: () => update({ theme: t.id }) });
    for (const meta of library?.layers || [])
      if (!state.stack.some((e) => e.id === meta.id))
        items.push({
          group: "Add layer",
          label: meta.name,
          hint: meta.group,
          run: () => app.perform(null, () => app.addLibraryLayer(meta.id)),
        });
    const ranked = rankItems(items, query, 40);
    // A typed coordinate offers to go there.
    const at = parseCoordinate(query);
    if (at)
      ranked.unshift({
        group: "Go to",
        label: formatPosition(at[1], at[0], getSettings().coords),
        run: () => {
          if (app.state.view !== "map") app.setView("map");
          app.tools.goto(at);
        },
      });
    if (query.trim().length < 2) return ranked;
    const fields = app.searchFields(app.layer());
    const places = findFeatures(app.records(), query, fields, 8).map((f) => {
      const id = featureId(f),
        p = f.properties || {};
      return {
        group: "Place",
        label: String(p[fields.labelField] || id),
        hint: [p[fields.groupField], id].filter(Boolean).join(" · "),
        run: () => {
          if (app.state.view !== "map") app.setView("map");
          app.selectFeature(id);
          app.atlas.fit({ features: [app.values.get(id)] });
        },
      };
    });
    return [...ranked, ...places];
  });

  // The toolbar: commands, and the map tool (pan, identify, select, measure).
  on("toolbar", "click", (e) => {
    const b = e.target.closest("[data-command], [data-mode]");
    if (!b) return;
    Promise.resolve()
      .then(() => (b.dataset.mode ? setMode(b.dataset.mode) : runCommand(b.dataset.command)))
      .catch(report);
  });
  on("bookmark-menu", "click", () => openMenu($("bookmark-menu"), menuItems(["@bookmarks"]), { align: "start", label: "Bookmarks" }));
  on("layout-menu", "click", () => openMenu($("layout-menu"), menuItems(["@panels", "-", "@layouts"]), { label: "Panels and layouts" }));
  app.menubar = createMenubar({
    root: $("menubar"),
    menus: MENUS,
    items: (id) => menuItems(MENUS.find((m) => m.id === id).items),
  });
  app.onTool = refreshTools;
  app.onEdit = () => $("edit-toggle")?.setAttribute("aria-pressed", String(!!app.editing));
  // The compass shows once the map is tilted or turned, and sets it straight.
  const compass = $("compass");
  const turned = () => {
    const m = app.atlas.map;
    compass.hidden = m.getPitch() < 0.5 && Math.abs(m.getBearing()) < 0.5;
    compass.firstElementChild?.style.setProperty("transform", "rotate(" + -m.getBearing() + "deg)");
  };
  app.atlas.map.on("rotate", turned);
  app.atlas.map.on("pitch", turned);
  // Access links soften at state zoom and firm up when zoomed in.
  app.atlas.map.on("zoomend", () => {
    for (const e of app.state.stack) {
      if ((e.derived || []).some((d) => d?.kind === "access" && d.links)) app.atlas.setDeck("access:" + e.id, e.id, app.accessDecks(e));
    }
  });
  on(compass, "click", () => app.atlas.map.resetNorthPitch());
  for (const id of ["open-palette", "sb-palette"]) on(id, "click", () => runCommand("palette"));
  for (const id of ["add-data", "import-data"]) on(id, "click", () => $("file-picker").click());
  on("add-layer", "click", () => app.openAddData());
  on("style-add-var", "click", () => {
    const l = app.layer();
    if (l?.geo) app.openAddData({ layerId: l.id });
  });
  on("roads-above", "change", (ev) => {
    store.set({ roads: ev.target.checked ? "above" : "below" });
    app.renderAll();
  });
  on("places-mode", "change", (ev) => {
    store.set({ places: ev.target.value });
    app.renderAll();
  });
  on("find-feature", "click", () => openFind(app));
  on("brand-region", "click", () => openRegions(app));
  on("file-picker", "change", (event) => {
    const files = [...event.target.files];
    event.target.value = "";
    app.perform(null, () => app.files.importFiles(files));
  });
  on("open-project", "click", () => $("project-picker").click());
  on("project-picker", "change", (event) => {
    const file = event.target.files[0];
    event.target.value = "";
    app.perform($("open-project"), () => app.files.restoreProject(file));
  });
  on("save-project", "click", () => app.perform($("save-project"), app.files.saveProject));
  on("analyze", "click", () => app.analysis.run());
  // A new field starts its classes and categories afresh (their ramp and palette stay).
  const freshCategories = () => {
    const { palette, max } = store.state.categoryStyle || {};
    return palette || max ? { ...(palette && { palette }), ...(max && { max }) } : null;
  };
  // The field each layer last graded, to come back to from another renderer.
  const lastMeasure = new Map();
  /** The renderer select: QGIS's single symbol, categorized, graduated and rule-based. */
  on("renderer", "change", async (ev) => {
    const value = ev.target.value,
      l = app.layer();
    if (store.state.measure) lastMeasure.set(l.id, store.state.measure);
    const sizeField = store.state.stack.find((e) => e.id === l.id)?.style?.sizeField;
    // Proportional symbols: one color, sized by a number field.
    if (value === "proportional") {
      const fields = app.fieldList(l);
      store.set({ symbolRules: null, category: null, classEdits: null });
      await app.sizeBy(fields.includes(sizeField) ? sizeField : fields.includes(lastMeasure.get(l.id)) ? lastMeasure.get(l.id) : fields[0]);
      return app.setMeasure("");
    }
    // Leaving them (or choosing one symbol) drops the sizes; Layer look ▸ Size by combines them with colors.
    if (sizeField && (value === "single" || app.style.rendererOf(store.state, { sizeField }) === "proportional"))
      app.setLook({ style: { sizeField: undefined } });
    if (value === "rules") return app.properties.useRules();
    store.set({ symbolRules: null });
    if (value === "categorized") {
      const field = app.style.categoryChoices(l)[0];
      app.analysis.clearResults();
      store.set({ category: field || null, categoryStyle: freshCategories() });
      return app.renderAll();
    }
    store.set({ category: null, classEdits: null });
    if (value === "single") return app.setMeasure("");
    const fields = app.fieldList(l);
    app.setMeasure(fields.includes(lastMeasure.get(l.id)) ? lastMeasure.get(l.id) : l.preferredMeasure && fields.includes(l.preferredMeasure) ? l.preferredMeasure : fields[0]);
  });
  /** The value select: the field the renderer grades or categorizes. */
  on("measure", "change", (ev) => {
    const value = ev.target.value;
    if (value === "rules") return app.properties.useRules();
    if (value.startsWith("size:")) return app.sizeBy(value.slice("size:".length));
    store.set({ symbolRules: null });
    if (value.startsWith("category:")) {
      app.analysis.clearResults();
      store.set({ category: value.slice("category:".length), categoryStyle: freshCategories() });
      app.renderAll();
    } else {
      store.set({ category: null, classEdits: null });
      if (value) lastMeasure.set(app.state.active, value);
      app.setMeasure(value);
    }
  });
  // The focus layer's look; a color applies to single-color layers.
  const look = (id, key, cast = (v) => v) =>
    on(id, "change", (ev) => app.setLook({ style: { [key]: cast(ev.target.value) } }));
  look("look-color", "color");
  look("look-opacity", "opacity", Number);
  look("look-size", "size", Number);
  look("look-shape", "shape");
  look("look-outline", "outline", Number);
  look("look-outline-color", "outlineColor");
  look("look-outline-opacity", "outlineOpacity", Number);
  look("look-dash", "dash", (v) => (v === "solid" ? undefined : v));
  look("look-cap", "cap", (v) => (v === "round" ? undefined : v));
  look("look-rotation", "rotation", (v) => Number(v) || undefined);
  on("look-size-field", "change", (ev) => app.sizeBy(ev.target.value));
  // Styles: copy, paste and the project's saved list (filled by panels/style.js).
  on("style-copy", "click", () => runCommand("copy-style"));
  on("style-paste", "click", () => runCommand("paste-style"));
  const saveNamed = () => {
    const name = $("style-name").value.trim() || app.layer().name;
    store.set({ styles: saveStyle(store.state.styles, name, app.styleOf()) });
    $("style-name").value = "";
    app.renderAll();
    app.notify("Saved the style “" + name.slice(0, 60) + "” with the project.");
  };
  on("style-save", "click", saveNamed);
  on("style-name", "keydown", (ev) => ev.key === "Enter" && saveNamed());
  look("look-size-min", "sizeMin", Number);
  look("look-size-max", "sizeMax", Number);
  look("look-size-scale", "sizeScale", (v) => (v === "area" ? undefined : v));
  on("look-label", "change", (ev) => app.setLook({ label: ev.target.value || null }));
  // Point layers drawn as hexagons or a heatmap (map/point-looks.js).
  look("look-render", "render", (v) => (v === "points" || v === "lines" ? undefined : v));
  look("look-hex", "hexMiles", Number);
  look("look-height", "height", Number);
  look("look-heat", "heatRadius", Number);
  on("look-extrude", "change", (ev) => app.setLook({ style: { extrude: ev.target.checked || undefined } }));
  on("tilt", "click", () => runCommand("tilt"));
  on("filter-hide", "change", (ev) => {
    store.set({ filterMode: ev.target.checked ? "hide" : "dim" });
    app.renderAll();
  });
  on("filter-clear", "click", () => app.filter.clear());
  on("count-points", "click", () => runCommand("count-points"));
  on("smooth-rate", "click", () => runCommand("smooth-rate"));
  on("access-tool", "click", () => runCommand("access"));
  on("density-tool", "click", () => runCommand("density"));
  on("flows-tool", "click", () => runCommand("flows"));
  on("look-hatch", "change", (ev) => app.setLook({ style: { hatch: ev.target.checked || undefined } }));
  on("share-map", "click", () => runCommand("share"));
  on("look-reset", "click", () => {
    const { stack, active } = store.state;
    store.set({ stack: stack.map((e) => (e.id === active ? { id: e.id, visible: e.visible } : e)) });
    app.renderAll();
  });
  const controls = [
    ["classification", "classification", String],
    ["class-count", "count", Number],
    ["method", "method", String],
    ["rule", "rule", String],
    ["k", "k", (v) => Math.min(30, Math.max(1, Math.round(Number(v) || 6)))],
    ["band", "band", (v) => (Number(v) >= 0.1 ? Math.min(200, Number(v)) : null)],
    ["power", "power", Number],
    ["study", "study", String],
    ["permutations", "permutations", Number],
    ["seed", "seed", Number],
  ];
  for (const [id, key, cast] of controls)
    on(id, "change", (ev) => {
      // Read the control first: clearing a result redraws the analysis controls.
      const value = cast(ev.target.value);
      // Classes only restyle the map; analysis settings invalidate a result.
      if (key !== "classification" && key !== "count") app.analysis.clearResults();
      // New classes drop the reader's edits to the old ones (manual breaks start from the same classes).
      else if (!(key === "classification" && value === "manual")) store.set({ classEdits: null });
      // Manual breaks start from the breaks on the map, rounded.
      if (key === "classification" && ev.target.value === "manual" && !app.state.breaks?.length)
        store.set({ breaks: app.style.cuts().map((c) => Number(c.toPrecision(3))) });
      store.set({ [key]: value });
      app.renderAll();
    });
  on("manual-breaks", "change", (ev) => {
    const breaks = parseBreaks(ev.target.value);
    if (!breaks) throw new Error("Type the class breaks as numbers separated by commas, such as 10, 20, 30.");
    store.set({ breaks });
    app.renderAll();
  });
  // A device preference, not part of the analysis: results are the same either way.
  on("use-gpu", "change", (ev) => update({ gpu: ev.target.checked ? (getSettings().gpu === "always" ? "always" : "auto") : "off" }));
  on("fdr", "change", (ev) => {
    const fdr = ev.target.checked;
    app.analysis.clearResults();
    store.set({ fdr });
    app.renderAll();
  });
  on("symmetric", "change", (ev) => {
    const symmetric = ev.target.checked;
    app.analysis.clearResults();
    store.set({ symmetric });
    app.renderAll();
  });
  on("land", "change", (ev) => {
    const land = ev.target.checked;
    app.analysis.clearResults();
    store.set({ land });
    app.renderAll();
  });
  on("add-group", "click", () => {
    const { stack, groups } = groupLayers(app.state.stack, app.state.groups, [], "New group");
    app.store.set({ stack, groups });
    app.renderAll();
  });
  on("zoom-in", "click", () => app.atlas.map.zoomIn());
  on("zoom-out", "click", () => app.atlas.map.zoomOut());
  on("viewer-fullscreen", "click", () => runCommand("fullscreen"));
  on("fit", "click", () =>
    app.atlas.fit((app.state.view === "compare" && app.compare.collection()) || app.layer().collection),
  );
  on("export-map", "click", () =>
    app.perform($("export-map"), () => {
      const { state } = app;
      if (state.view === "compare") return app.compare.image();
      const clustered = state.result && state.mode === "cluster",
        method = methodOf(state.result);
      return exportMapImage(app.atlas.map, {
        title: $("map-title").textContent,
        subtitle:
          (clustered ? method.legendTitle + " · " : "") +
          (app.style.lookTitle() ||
            (state.category ? app.label(state.category) : state.measure ? app.label(state.measure) : app.layer().name)) +
          " · " +
          $("map-subtitle").textContent,
        legend: app.style.legendItems(),
        sizes: app.style.legendSizes(),
        others: app.style.legendOthers(),
        notes:
          (clustered
            ? state.result.studyName + " · " + basisOf(state.result, state.rule) + " · " + method.rule(state.result) + " · "
            : "") +
          joinCredits([layerCredit(app.layer()), ...app.style.legendOthers().map((o) => o.credit), app.catalog.region.credit]),
      });
    }),
  );
  // A closed dialog keeps no focus, so single-letter keys work right away.
  $("dialog").addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    document.activeElement?.blur();
    $("dialog").close();
  });
  $("dialog").addEventListener("close", () => {
    // A late close event must not blur a dialog that has opened again.
    if ($("dialog").open) return;
    if ($("dialog").contains(document.activeElement)) document.activeElement.blur();
  });
  // A viewer takes no files.
  if (!app.viewer)
    setupDrop((files) =>
      app.perform(null, () =>
        files.length === 1 && /\.(rumb|bgis)$/i.test(files[0].name)
          ? app.files.restoreProject(files[0])
          : app.files.importFiles(files),
      ),
    );
  document.addEventListener("keydown", (e) => {
    // A drawing tool takes Enter, Backspace and Esc first, then the edit session.
    if (!$("dialog").open && !palette.isOpen && !isTyping(e.target) && (app.tools.key(e) || app.editing?.key(e))) {
      e.preventDefault();
      return;
    }
    if (e.key === "Escape") {
      // Dialogs close themselves; otherwise leave any text box.
      if ($("dialog").open || palette.isOpen) return;
      if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
      return;
    }
    if ($("dialog").open || palette.isOpen) return;
    const id = shortcutFor(e);
    if (!id || (app.viewer && !VIEWER_COMMANDS.has(id))) return;
    e.preventDefault();
    Promise.resolve()
      .then(() => runCommand(id))
      .catch(report);
  });
}

start().catch((err) => {
  bootLog("error", err.message);
  status("Map could not open", "error");
  toast("Unable to open the map. " + err.message, { error: true });
  console.error(err);
});
