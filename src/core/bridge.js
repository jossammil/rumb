// Versioned bridge contract (window.rumb.bridge) and same-origin
// BroadcastChannel transport for pairing rumb with DENR (and rumb-denr-bridge).
// Supports both JSON/GeoJSON and binary Parquet+WKB transfers. Pure helpers
// have no DOM dependency so node --test covers the contract and codec.
import { featureId } from "./features.js";
import { fromWKB } from "../data/writers.js";
import { HTML_MAX, IMAGE_MAX, addImageScene, addSourceScene } from "../story/core/model.js";
import { MAX_TABLE_COLS, MAX_TABLE_ROWS } from "../story/core/table.js";

export const BRIDGE_VERSION = 1;
export const BRIDGE_CHANNEL_PREFIX = "rumb-denr-v1-";
export const BRIDGE_MAX_FEATURES = 50000;
export const BRIDGE_MAX_JSON_BYTES = 32 * 1024 * 1024;
export const BRIDGE_MAX_PARQUET_BYTES = 128 * 1024 * 1024;
const AUTO_PARQUET_THRESHOLD = 2 * 1024 * 1024;

export const BRIDGE_CAPABILITIES = Object.freeze({
  version: BRIDGE_VERSION,
  parquet: true,
  maxFeatures: BRIDGE_MAX_FEATURES,
  maxJsonBytes: BRIDGE_MAX_JSON_BYTES,
  maxParquetBytes: BRIDGE_MAX_PARQUET_BYTES,
  // DENR can add scenes to a story ("stories", "story.add"); older peers ignore
  // this. storyTypes lists the kinds story.add takes; a rumb without the list
  // takes pictures only as far as its peer can tell. Sizes are in characters
  // of the data URL or HTML; a longer table is cut to the limits, not refused.
  story: true,
  storyTypes: Object.freeze(["image", "table", "sketch", "html"]),
  maxImageBytes: IMAGE_MAX,
  maxHtmlBytes: HTML_MAX,
  maxTableRows: MAX_TABLE_ROWS,
  maxTableCols: MAX_TABLE_COLS,
});

const GEOM_TYPES = new Set(["Point", "MultiPoint", "LineString", "MultiLineString", "Polygon", "MultiPolygon"]);

/** True when `room` is a valid lowercase UUID pairing key. */
export const isBridgeRoom = (room) => typeof room === "string" && /^[a-f0-9-]{36}$/.test(room);

/** True when a rumb layer holds loaded vector features suitable for bridge transfer. */
export function isUsableLayer(layer) {
  return !!(layer?.collection?.features?.length && !layer.raster && !layer.web?.raster && !layer.meta?.tiled && !layer.tiled);
}

export function checkedRows(n) {
  if (!n) throw new Error("There are no features or rows to transfer.");
  if (n > BRIDGE_MAX_FEATURES) throw new Error("Choose a subset of up to 50,000 rows.");
}

export function checkedBytes(n, parquet = false) {
  const limit = parquet ? BRIDGE_MAX_PARQUET_BYTES : BRIDGE_MAX_JSON_BYTES;
  if (n > limit)
    throw new Error(
      "Choose fewer features or fields. One " + (parquet ? "Parquet" : "JSON") + " transfer can carry up to " + Math.round(limit / 1048576) + " MiB.",
    );
}

export function bridgeFields(features) {
  const fields = new Set();
  for (const f of features || []) {
    for (const k of Object.keys(f.properties || {})) if (!k.startsWith("__rumb_")) fields.add(k);
  }
  return [...fields];
}

export function guessJoinKey(fields) {
  return (
    fields.find((k) => /^(geoid|fips)$/i.test(k)) ||
    fields.find((k) => /^(id|tract_id|county_id)$/i.test(k)) ||
    fields[0] ||
    null
  );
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
 * Same-origin BroadcastChannel pairing compatible with rumb-denr-bridge
 * (`rumb-denr-v1-<room>`). Exchanges optional capabilities in hello/ack so
 * upgraded peers automatically negotiate binary Parquet+WKB transfers.
 */
export function openBridgeChannel(room, side, receive, onChange = () => {}, { Channel = globalThis.BroadcastChannel } = {}) {
  if (!isBridgeRoom(room)) throw new Error("Invalid bridge session id.");
  if (typeof Channel !== "function") throw new Error("This browser does not support BroadcastChannel.");
  const ch = new Channel(BRIDGE_CHANNEL_PREFIX + room);
  const id = crypto.randomUUID();
  let peer = null,
    peerCaps = {},
    lastSeen = 0,
    working = false;
  const pending = new Map();
  const post = (type, rest = {}) => ch.postMessage({ type, side, id, ...rest });
  function disconnect() {
    const was = !!peer;
    peer = null;
    peerCaps = {};
    for (const wait of pending.values()) wait.reject(new Error("The other tab disconnected. Check the destination before resending."));
    pending.clear();
    if (was) onChange(false, peerCaps);
  }
  function hello() {
    if (peer && Date.now() - lastSeen > 150000 && !pending.size && !working) disconnect();
    post("hello", { to: peer, capabilities: BRIDGE_CAPABILITIES });
  }
  ch.onmessage = async ({ data: m }) => {
    if (!m || m.side !== (side === "map" ? "denr" : "map") || (m.to && m.to !== id) || (peer && peer !== m.id)) return;
    if (m.type === "hello" || m.type === "ack") {
      lastSeen = Date.now();
      if (m.capabilities && typeof m.capabilities === "object") peerCaps = m.capabilities;
      if (!peer) {
        peer = m.id;
        onChange(true, peerCaps);
      }
      if (m.type === "hello") post("ack", { to: peer, capabilities: BRIDGE_CAPABILITIES });
      return;
    }
    if (!peer) return;
    lastSeen = Date.now();
    if (m.type === "bye") return disconnect();
    if (m.type === "reply") {
      const wait = pending.get(m.req);
      if (wait) {
        pending.delete(m.req);
        m.error ? wait.reject(new Error(m.error)) : wait.resolve(m.value);
      }
      return;
    }
    if (m.type !== "request") return;
    const reply = (rest) => post("reply", { to: m.id, req: m.req, ...rest });
    if (working) return reply({ error: "Another transfer is running. Try again when it finishes." });
    working = true;
    try {
      reply({ value: await receive(m.action, m.value) });
    } catch (e) {
      reply({ error: e.message || String(e) });
    } finally {
      working = false;
    }
  };
  const timer = setInterval(hello, 7000);
  const onHide = () => close();
  function close() {
    clearInterval(timer);
    try {
      post("bye", { to: peer });
      ch.close();
    } catch {}
    disconnect();
    globalThis.removeEventListener?.("pagehide", onHide);
  }
  globalThis.addEventListener?.("pagehide", onHide);
  hello();
  return {
    room,
    close,
    get connected() {
      return !!peer;
    },
    get peerCapabilities() {
      return peerCaps;
    },
    request(action, value) {
      if (!peer) return Promise.reject(new Error("DENR is disconnected. Open both tabs and connect them."));
      const req = crypto.randomUUID();
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          pending.delete(req);
          reject(new Error("The transfer timed out. Check the destination before sending again."));
        }, 150000);
        pending.set(req, {
          resolve: (v) => (clearTimeout(timeout), resolve(v)),
          reject: (e) => (clearTimeout(timeout), reject(e)),
        });
        try {
          post("request", { to: peer, req, action, value });
        } catch (e) {
          clearTimeout(timeout);
          pending.delete(req);
          reject(e);
        }
      });
    },
  };
}

/**
 * Creates the versioned `window.rumb.bridge` API backed by `app`.
 * Keeps external bridges (rumb-denr-bridge, DENR) decoupled from app internals.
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
    /** The project's stories, so DENR can choose where a picture goes. */
    stories() {
      return {
        list: (app.state.stories || []).map((s) => ({ id: s.id, title: s.title, scenes: s.scenes.length })),
        capabilities: BRIDGE_CAPABILITIES,
      };
    },
    /**
     * Adds a scene from DENR or a paired tool (plot image, table, sketch, or HTML output)
     * as the last scene of story `p.story`, or of a new story titled `p.storyTitle`. One undo step.
     */
    addStoryScene(p = {}) {
      const type = p.type || "image";
      const result =
        type === "image"
          ? addImageScene(app.state.stories || [], p.story || "", {
              title: p.title,
              narrative: p.narrative,
              src: p.src,
              alt: p.alt,
              source: p.source || "DENR",
              storyTitle: p.storyTitle || "From DENR",
            })
          : addSourceScene(app.state.stories || [], p.story || "", {
              title: p.title,
              narrative: p.narrative,
              storyTitle: p.storyTitle || "From " + (p.source || "DENR"),
              stage:
                type === "table"
                  ? { type: "table", columns: p.columns, rows: p.rows, objects: p.objects, csv: p.csv, caption: p.caption || p.title || "", source: p.source || "DENR" }
                  : type === "sketch"
                    ? { type: "sketch", src: p.src, alt: p.alt, source: p.source || "Scratchy" }
                    : type === "html"
                      ? { type: "html", html: p.html, alt: p.alt, source: p.source || "DENR" }
                      : null,
            });
      const { stories, story, scene } = result;
      app.autosave?.checkpoint();
      app.store.set({ stories });
      const at = story.scenes.length;
      const noun = type === "table" ? "a table" : type === "sketch" ? "a sketch" : type === "html" ? "an output" : "a picture";
      const message = "Added " + (scene.title ? "“" + scene.title + "”" : noun) + " to “" + story.title + "” as scene " + at + ".";
      return { story: story.id, scene: scene.id, index: at - 1, message };
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  return api;
}
