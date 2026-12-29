// Versioned bridge contract (window.rumb.bridge) for pairing rumb with DENR,
// scratchy and rumb-denr-bridge: what the map hands out and takes in, as
// JSON/GeoJSON or binary Parquet+WKB. The protocol between the tabs is in
// bridge-channel.js, which those apps share. Pure helpers have no DOM
// dependency so node --test covers the contract and codec.
import { featureId } from "./features.js";
import { fromWKB } from "../data/writers.js";
import { STORY_CAPABILITIES, receiveScene, storyList } from "../story/core/receive.js";
import {
  BRIDGE_MAX_FEATURES,
  BRIDGE_MAX_JSON_BYTES,
  BRIDGE_MAX_PARQUET_BYTES,
  BRIDGE_VERSION,
  checkedBytes,
  checkedRows,
} from "./bridge-channel.js";

export { BRIDGE_VERSION, guessJoinKey, isBridgeRoom } from "./bridge-channel.js";

const AUTO_PARQUET_THRESHOLD = 2 * 1024 * 1024;

/** What rumb tells a paired tab about itself; older peers ignore what they don't know. */
export const BRIDGE_CAPABILITIES = Object.freeze({
  version: BRIDGE_VERSION,
  app: "RUMB",
  actions: Object.freeze(["targets", "layer", "stories", "story.add"]),
  parquet: true,
  maxFeatures: BRIDGE_MAX_FEATURES,
  maxJsonBytes: BRIDGE_MAX_JSON_BYTES,
  maxParquetBytes: BRIDGE_MAX_PARQUET_BYTES,
  ...STORY_CAPABILITIES,
});

const GEOM_TYPES = new Set(["Point", "MultiPoint", "LineString", "MultiLineString", "Polygon", "MultiPolygon"]);

/** True when a rumb layer holds loaded vector features suitable for bridge transfer. */
export function isUsableLayer(layer) {
  return !!(layer?.collection?.features?.length && !layer.raster && !layer.web?.raster && !layer.meta?.tiled && !layer.tiled);
}

export function bridgeFields(features) {
  const fields = new Set();
  for (const f of features || []) {
    for (const k of Object.keys(f.properties || {})) if (!k.startsWith("__rumb_")) fields.add(k);
  }
  return [...fields];
}

export function uniqueLayerName(name, used) {
  if (!used.includes(name)) return name;
  let i = 2;
  while (used.includes(name + " (" + i + ")")) i++;
  return name + " (" + i + ")";
}

const keyStr = (v) => (v == null ? "" : String(v).trim());

/**
 * Joins plain row objects onto a target FeatureCollection by matching keys.
 * Fails loudly on blank, duplicate, or unmatched keys so silent drops never occur.
 */
export function joinBridgeTable(rows, sourceKey, target, targetKey) {
  if (!Array.isArray(rows)) throw new Error("Expected a table of rows.");
  checkedRows(rows.length);
  const index = new Map(),
    duplicates = new Set();
  for (const f of target.features) {
    const k = keyStr(targetKey === null ? featureId(f) : f.properties?.[targetKey]);
    if (!k) continue;
    if (index.has(k)) duplicates.add(k);
    index.set(k, f);
  }
  const seen = new Set(),
    missing = [],
    features = [];
  for (const row of rows) {
    const k = keyStr(row[sourceKey]);
    if (!k) throw new Error("The R table contains a blank join key.");
    if (seen.has(k)) throw new Error("Duplicate R join key " + k + ". Choose one row per geographic feature.");
    seen.add(k);
    if (duplicates.has(k)) throw new Error("Multiple map features match " + k + ". Choose a unique map key.");
    const match = index.get(k);
    if (!match) {
      missing.push(k);
      continue;
    }
    features.push({
      type: "Feature",
      id: featureId(match) ?? k,
      geometry: match.geometry,
      properties: { ...row },
    });
  }
  if (missing.length)
    throw new Error(
      missing.length + " unmatched join keys (" + missing.slice(0, 4).join(", ") + "). Check the map geography, key fields and leading zeros.",
    );
  return features;
}

/** Validates an incoming GeoJSON FeatureCollection and assigns unique feature IDs. */
export function validateBridgeGeometry(collection) {
  if (collection?.type !== "FeatureCollection" || !Array.isArray(collection.features))
    throw new Error("Expected an sf feature collection.");
  checkedRows(collection.features.length);
  const used = new Set();
  return collection.features.map((f, i) => {
    if (!GEOM_TYPES.has(f.geometry?.type) || !f.geometry.coordinates?.length)
      throw new Error("Row " + (i + 1) + " has empty or unsupported geometry. Use points, lines or polygons.");
    const candidate = f.properties?.GEOID ?? f.id;
    let id = candidate != null && String(candidate) !== "" ? String(candidate) : "row_" + (i + 1);
    if (used.has(id)) {
      id = "row_" + (i + 1);
      while (used.has(id)) id += "_";
    }
    used.add(id);
    return { ...f, id, properties: f.properties || {} };
  });
}

/**
 * Decodes binary Parquet bytes received over the bridge into either row objects
 * (`kind === "table"`) or a GeoJSON FeatureCollection (`kind === "geometry"`).
 */
export async function decodeBridgeParquet(bytes, kind, { readObjects, wkbDecode = fromWKB } = {}) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  checkedBytes(buf.byteLength, true);
  const reader = readObjects || (await import("../data/parquet.js")).readObjects;
  const rows = await reader(buf);
  if (kind === "table") return rows;
  if (kind !== "geometry") throw new Error("Unsupported transfer type.");
  checkedRows(rows.length);
  const sample = rows[0] || {};
  const geomCol =
    ["geometry", "geom", "wkb_geometry"].find((c) => c in sample) ||
    Object.keys(sample).find((c) => sample[c] instanceof Uint8Array);
  if (!geomCol) throw new Error("The Parquet file has no WKB geometry column.");
  const features = rows.map((row, i) => {
    const raw = row[geomCol];
    const geometry =
      raw && typeof raw === "object" && GEOM_TYPES.has(raw.type)
        ? raw
        : raw instanceof Uint8Array || ArrayBuffer.isView(raw)
          ? wkbDecode(raw)
          : null;
    if (!geometry) throw new Error("Row " + (i + 1) + " has empty or invalid WKB geometry.");
    const properties = { ...row };
    delete properties[geomCol];
    return { type: "Feature", id: properties.GEOID ?? properties.rumb_id ?? "row_" + (i + 1), geometry, properties };
  });
  return { type: "FeatureCollection", features };
}

/**
 * Creates the versioned `window.rumb.bridge` API backed by `app`.
 * Keeps external bridges (rumb-denr-bridge, DENR, scratchy) decoupled from app internals.
 */
export function createBridge(app) {
  const listeners = new Set();
  const notify = () => {
    const snapshot = api.info();
    for (const fn of listeners) {
      try {
        fn(snapshot);
      } catch {}
    }
  };
  app.store.subscribe((_state, changed) => {
    if (["active", "selected", "picks", "stack", "layers"].some((k) => changed.has(k))) notify();
  });

  const api = {
    version: BRIDGE_VERSION,
    capabilities: BRIDGE_CAPABILITIES,
    /** Snapshot of the active map state for paired tools. */
    info() {
      const l = app.layer();
      return {
        version: BRIDGE_VERSION,
        region: app.catalog.region.id,
        regionName: app.catalog.region.name,
        activeLayerId: l?.id || null,
        activeLayerName: l?.name || null,
        usable: isUsableLayer(l),
        editing: !!app.editing,
        selectionCount: app.selection().length,
        featureCount: l?.collection?.features?.length || 0,
      };
    },
    /** Loaded vector layers that can receive a joined table from R. */
    targets() {
      const ids = new Set([app.state.active, ...app.state.stack.map((e) => e.id), ...(app.ws.display ? [app.ref.id] : [])].filter(Boolean));
      const list = [];
      for (const id of ids) {
        const layer = app.layerById(id);
        if (!isUsableLayer(layer)) continue;
        const fields = bridgeFields(layer.collection.features);
        list.push({
          id,
          name: layer.name,
          kind: app.kindOf(layer),
          isReference: id === app.ref.id || !!layer.reference,
          fields,
          defaultKey: fields.find((f) => /^(geoid|fips)$/i.test(f)) ?? null,
        });
      }
      const active = app.layer();
      return {
        list,
        region: app.catalog.region.id,
        preferred: active?.denrBridge?.target || active?.id || list[0]?.id || app.ref.id,
        capabilities: BRIDGE_CAPABILITIES,
      };
    },
    /**
     * Exports the active (or named) vector layer as JSON/GeoJSON or binary
     * Parquet+WKB (`transport: "parquet" | "json" | "auto"`).
     */
    async exportLayer({ layerId, selected = false, format = "table", transport = "json", peerParquet = false } = {}) {
      const layer = layerId ? app.layerById(layerId) : app.layer();
      if (!isUsableLayer(layer)) throw new Error("Choose a vector layer with loaded features.");
      const geometry = format === "geometry";
      const ids = selected && layer.id === app.state.active ? new Set(app.selection().map(String)) : null;
      let source = layer.collection.features;
      const keep = (f) => !ids || ids.has(String(featureId(f)));
      const keptCount = source.filter(keep).length;
      checkedRows(keptCount);
      if (geometry && layer.simplified && layer.sql) {
        const full = await (await app.ws.db()).mapQuery(layer.sql, { maxBytes: Infinity });
        if (full.truncated || full.collection.features.length !== source.length)
          throw new Error("RUMB could not recover the full shapes for this layer.");
        source = source.map((f, i) => ({ ...f, geometry: full.collection.features[i].geometry }));
      }
      const items = source.filter(keep).map((f) => {
        const properties = {};
        for (const [k, v] of Object.entries(f.properties || {})) if (!k.startsWith("__rumb_")) properties[k] = v;
        if (!Object.hasOwn(properties, "rumb_id") && featureId(f) != null) properties.rumb_id = String(featureId(f));
        return geometry ? { type: "Feature", geometry: f.geometry, properties } : properties;
      });
      const data = geometry ? { type: "FeatureCollection", features: items } : items;
      const text = JSON.stringify(data);
      const textBytes = new TextEncoder().encode(text).byteLength;
      const wantParquet =
        transport === "parquet" ||
        (transport === "auto" && peerParquet && (app.ws.databaseOpen || textBytes > AUTO_PARQUET_THRESHOLD));
      if (wantParquet) {
        const db = await app.ws.db();
        const parquet = geometry ? await db.exportGeoParquetBytes(text) : await db.exportParquetRows(text);
        checkedBytes(parquet.byteLength, true);
        return { kind: geometry ? "geometry" : "table", format: "parquet", parquet, count: items.length };
      }
      checkedBytes(textBytes, false);
      return { kind: geometry ? "geometry" : "table", format: "json", text, count: items.length };
    },
    /**
     * Adds or updates a layer received from DENR (JSON/GeoJSON or binary
     * Parquet+WKB `Uint8Array`).
     */
    async putLayer(p) {
      if (app.editing) throw new Error("Finish the current RUMB edit session before sending a layer.");
      if (p.region && p.region !== app.catalog.region.id) throw new Error("The RUMB region changed. Reopen Send to RUMB.");
      const base = p.target && app.layerById(p.target);
      const decoded = p.parquet ? await decodeBridgeParquet(p.parquet, p.kind) : p.data;
      let features,
        reference = false;
      if (p.kind === "table") {
        if (!isUsableLayer(base)) throw new Error("The target layer is unavailable. Choose a loaded boundary layer.");
        features = joinBridgeTable(decoded, p.key, base.collection, p.mapKey);
        reference = base.id === app.ref.id || !!base.reference;
        if (reference) for (const f of features) f.properties[app.ref.idField] = String(f.id);
      } else if (p.kind === "geometry") {
        features = validateBridgeGeometry(decoded);
      } else {
        throw new Error("Unsupported transfer type.");
      }
      const name = String(p.name || "").trim();
      if (!name) throw new Error("Enter a layer name.");
      const previous =
        p.mode === "update" &&
        app.state.layers.find((l) => l.denrBridge?.object === p.object && (l.denrBridge.requestedName ?? l.name) === name);
      const displayName = previous
        ? previous.name
        : uniqueLayerName(
            name,
            app.state.stack.map((e) => app.layerById(e.id)?.name).concat(app.state.layers.map((l) => l.name)),
          );
      const collection = { type: "FeatureCollection", features };
      const layer = {
        id: previous?.id ?? crypto.randomUUID(),
        name: displayName,
        collection,
        reference,
        preferredMeasure: p.numeric ? p.field : "",
        source: "DENR",
        denrBridge: {
          object: p.object,
          requestedName: name,
          target: p.target || null,
        },
      };
      if (previous) {
        app.analysis.cancel();
        app.ws.graphs.delete(previous.id + "-queen");
        app.ws.graphs.delete(previous.id + "-rook");
        app.atlas.removeLayer(previous.id);
        app.store.set({ layers: app.state.layers.map((l) => (l.id === previous.id ? layer : l)) });
        app.focusLayer(layer.id);
        app.store.set({ selected: null, picks: [] });
      } else {
        app.addLayer(layer, app.state.sql);
      }
      app.store.set({
        category: (!p.numeric && p.field) || null,
        categoryStyle: null,
        symbolRules: null,
        classEdits: null,
      });
      await app.setMeasure(p.numeric ? p.field : "");
      const message = (previous ? "Updated " : "Added ") + displayName + " · " + features.length.toLocaleString() + " features";
      return { id: layer.id, name: displayName, count: features.length, updated: !!previous, message };
    },
    /** The project's stories, so a paired tab can choose where a scene goes. */
    stories() {
      return { list: storyList(app.state.stories || []), capabilities: BRIDGE_CAPABILITIES };
    },
    /** Adds a scene from a paired tab (receiveScene has the fields). One undo step. */
    addStoryScene(p = {}) {
      const { stories, story, scene, index, message } = receiveScene(app.state.stories || [], p);
      app.autosave?.checkpoint();
      app.store.set({ stories });
      return { story: story.id, scene: scene.id, index, message };
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  return api;
}
