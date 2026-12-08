// The MapLibre map: the region backdrop, the stack of data layers (one source
// each, see map/layer-specs.js), Compare's own source, the selection, click
// picking with layer identity, fitting, and repainting when the theme changes.
// Looks MapLibre has no layer for (hexagon bins, a heatmap, arcs) are drawn by
// deck.gl in the same WebGL context (map/deck.js), loaded the first time a
// layer asks for one.
import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { buildStyle, graticuleLines, mapColors, themedPaint } from "./basemap-style.js";
import { ANCHORS, layerSpecs, sourceId, specShape } from "./layer-specs.js";
import { addShapeImages } from "./shapes.js";
import { moveDuration } from "../ui/motion.js";
// MapLibre's tile worker as text (scripts/build.mjs says why it starts from a blob).
import workerSource from "map-worker:source";

let workerUrl;

function extent(collection) {
  const bounds = new maplibregl.LngLatBounds();
  function walk(coords) {
    if (typeof coords?.[0] === "number") bounds.extend([coords[0], coords[1]]);
    else if (Array.isArray(coords)) coords.forEach(walk);
  }
  function geometry(g) {
    if (g?.geometries) g.geometries.forEach(geometry);
    else walk(g?.coordinates);
  }
  collection.features.forEach((f) => geometry(f.geometry));
  return bounds;
}

const collection = (features) => ({ type: "FeatureCollection", features });

/**
 * initMap({ region, regionPath, onSelect({ layer, id, lngLat, additive }), onPointer(lngLat|null) })
 * → { map, ready, fit, addLayer, removeLayer, setData, setStyle, setVisible, syncStack,
 *     setCompare, select, visibleIds, camera, graticule, retheme }
 * `layer` in onSelect is a rumb layer id, or "cmp" while Compare is showing.
 */
export function initMap({ region, regionPath, onSelect, onPoint = () => false, onBox = () => {}, onLasso = () => {}, onPointer = () => {} }) {
  workerUrl ??= URL.createObjectURL(new Blob([workerSource], { type: "text/javascript" }));
  maplibregl.setWorkerUrl(workerUrl);
  const map = new maplibregl.Map({
    container: "map",
    bounds: region.bounds,
    fitBoundsOptions: { padding: { top: 38, bottom: 38, left: 40, right: 40 } },
    attributionControl: false,
    canvasContextAttributes: { preserveDrawingBuffer: true },
    dragRotate: false,
    pitchWithRotate: false,
    style: buildStyle(region, regionPath),
    // Past a tiled source's maxzoom, draw from its last tiles as they are
    // (MapLibre 5's behaviour), so source queries see whole tract features.
    zoomLevelsToOverscale: undefined,
  });
  map.touchZoomRotate.disableRotation();

  // The world outline loads only once the view leaves the regional backdrop.
  const [west, south, east, north] = region.backdrop?.extent || [-180, -90, 180, 90];
  let worldLoaded = !region.backdrop?.world;
  map.on("moveend", () => {
    const b = map.getBounds();
    if (
      !worldLoaded &&
      map.getSource("world") &&
      (b.getWest() < west || b.getEast() > east || b.getSouth() < south || b.getNorth() > north)
    ) {
      worldLoaded = true;
      map.getSource("world").setData(regionPath + region.backdrop.world);
    }
  });
  map.addControl(new maplibregl.ScaleControl({ maxWidth: 80, unit: "imperial" }), "bottom-right");

  let gridLoaded = false;
  // Roads wait until the first map has drawn, so they never delay it.
  map.once("idle", () => {
    if (region.backdrop?.roads && map.getSource("roads"))
      map.getSource("roads").setData(regionPath + region.backdrop.roads);
  });

  const ready = new Promise((resolve, reject) => {
    map.once("load", () => {
      addShapeImages(map);
      resolve();
    });
    const fail = (e) => {
      if (/WebGL.*(fail|support)/i.test(String(e.error))) reject(e.error);
    };
    map.on("error", fail);
    map.once("load", () => map.off("error", fail));
  });

  // Stacked layers: id → { kind, style, specs, byId, visible, gen }; order bottom → top.
  const layers = new Map();
  let nextGen = 0;
  let order = [];
  let comparing = false;
  let popupNow = null;
  let terrainKey = "";
  let orderKey = "",
    roadsAt = "above",
    placesAt = "above";
  const cmpById = new Map();
  /** MapLibre layer id → rumb layer id, for the layers a click can pick. */
  const pickable = new Map([["cmp-fill", "cmp"]]);
  /** MapLibre layer id → band ("area", "point", "label"), so clicks can put deck's hits between them. */
  const bandOf = new Map();
  // deck.gl looks: descriptions (map/deck.js) under a key ("look:<id>",
  // "links:<id>", …), each owned by a rumb layer and drawn in stack order
  // while it shows; `deckOwner` maps deck ids to rumb ids.
  const decked = new Map(),
    deckOwner = new Map();
  const deckedLayer = (id) => [...decked.values()].some((d) => d.layer === id && d.key.startsWith("look:"));
  let deck = null,
    deckLoading = null;
  function pushDeck() {
    const list = [];
    deckOwner.clear();
    for (const id of order) {
      const l = layers.get(id);
      if (!l?.visible || comparing) continue;
      for (const entry of decked.values())
        if (entry.layer === id)
          for (const d of entry.descriptions) {
            list.push(d);
            deckOwner.set(d.id, id);
          }
    }
    if (deck) deck.setLayers(list);
    else if (list.length) loadDeck();
  }
  function loadDeck() {
    // A computed URL, so the bundler leaves this import to the browser.
    deckLoading ??= import(new URL(__DECK_URL__, document.baseURI).href).then(
      (m) => {
        deck = m.createDeck(map);
        pushDeck();
      },
      (e) => {
        deckLoading = null;
        throw e;
      },
    );
    return deckLoading;
  }
  /** The deck object under a screen point, as { layer (rumb id), object }, or null. */
  const deckHit = (point) => {
    if (!deck || !deckOwner.size) return null;
    const hit = deck.pick(point.x, point.y);
    return hit && deckOwner.has(hit.layer) ? { layer: deckOwner.get(hit.layer), object: hit.object } : null;
  };

  const specsFor = (id) => {
    const l = layers.get(id);
    return layerSpecs(id, l.kind, mapColors(), l.style, l.tiled);
  };
  /** A tile layer's feature-state target for one feature id. */
  const tileFeature = (id, l, featureId) => ({ source: sourceId(id), sourceLayer: l.tiled.sourceLayer, id: featureId });
  /** A picked feature's rumb id: its property, or a tile feature's promoted id. */
  const pickedId = (f) => String(f.properties.__rumb_id ?? f.id);
  // Visibility is set only where it changes: every style change costs a redraw.
  const shown = new Map();
  const show = (id, on) => {
    const value = on ? "visible" : "none";
    if (shown.get(id) === value) return;
    shown.set(id, value);
    map.setLayoutProperty(id, "visibility", value);
  };
  function applyVisibility() {
    for (const [, l] of layers) for (const s of l.specs) show(s.id, l.visible && !comparing);
    for (const id of ["cmp-fill", "cmp-outline"]) show(id, comparing);
    if (decked.size) pushDeck();
  }
  function interactiveLayers() {
    if (comparing) return ["cmp-fill"];
    return [...layers.entries()]
      .filter(([, l]) => l.visible)
      .flatMap(([, l]) => l.specs.filter((s) => s.interactive).map((s) => s.id));
  }
  const hits = (point) => {
    const ids = interactiveLayers().filter((id) => map.getLayer(id));
    return ids.length ? map.queryRenderedFeatures(point, { layers: ids }) : [];
  };
  // A tool (measuring, drawing, placing) can take the map's clicks and moves.
  let captured = null;
  // A standing taker (the edit session) that has the map while no tool does.
  let base = null;
  const taker = () => captured || base;
  // The map tool: "identify" (a click opens a feature), "select" (clicks add
  // to the selection, a drag draws a box), "lasso" (clicks add, a drag draws
  // a freehand shape) or "pan" (clicks pick nothing).
  let mode = "identify";
  const selecting = () => mode === "select" || mode === "lasso";
  map.on("click", (e) => {
    if (taker()) return taker().click?.(e.lngLat.toArray(), e);
    if (mode === "pan") return;
    // Every layer hit at the point, top first, one feature per layer; deck's
    // looks draw above the areas and below MapLibre's points.
    const seen = new Set();
    const found = [];
    const all = hits(e.point);
    const atop = all.filter((f) => bandOf.get(f.layer.id) !== "area");
    const hex = deckHit(e.point);
    for (const f of atop) {
      const layer = pickable.get(f.layer.id);
      if (seen.has(layer)) continue;
      seen.add(layer);
      found.push({ layer, id: pickedId(f) });
    }
    if (!found.length && hex) return onSelect({ layer: hex.layer, deck: hex.object, hits: [], lngLat: e.lngLat, additive: false });
    for (const f of all) {
      const layer = pickable.get(f.layer.id);
      if (seen.has(layer)) continue;
      seen.add(layer);
      found.push({ layer, id: pickedId(f) });
    }
    // A click the app reads itself (pixel values of rasters) opens no feature.
    if (mode === "identify" && onPoint({ lngLat: e.lngLat, found })) return;
    if (found.length)
      onSelect({ ...found[0], hits: found, lngLat: e.lngLat, additive: e.originalEvent?.shiftKey || selecting() });
  });

  // The select tool's box: a drag on the map selects the features it covers.
  const container = map.getCanvasContainer();
  let box = null;
  const local = (e) => {
    const r = container.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  container.addEventListener("pointerdown", (e) => {
    if (!selecting() || taker() || e.button > 0) return;
    box = { from: local(e), to: null, el: null, pointer: e.pointerId, additive: e.shiftKey, path: mode === "lasso" ? [local(e)] : null };
  });
  addEventListener("pointermove", (e) => {
    if (!box || e.pointerId !== box.pointer) return;
    const [x, y] = local(e);
    if (!box.el && Math.hypot(x - box.from[0], y - box.from[1]) < 5) return;
    if (box.path) {
      // A freehand lasso: the path drawn as an SVG outline over the map.
      if (!box.el) {
        box.el = container.appendChild(document.createElementNS("http://www.w3.org/2000/svg", "svg"));
        box.el.setAttribute("class", "select-lasso");
        box.el.append(document.createElementNS("http://www.w3.org/2000/svg", "polygon"));
      }
      const last = box.path.at(-1);
      if (Math.hypot(x - last[0], y - last[1]) >= 3) box.path.push([x, y]);
      box.el.firstChild.setAttribute("points", box.path.map((p) => p.join(",")).join(" "));
      return;
    }
    box.el ||= container.appendChild(Object.assign(document.createElement("div"), { className: "select-box" }));
    box.to = [x, y];
    Object.assign(box.el.style, {
      left: Math.min(x, box.from[0]) + "px",
      top: Math.min(y, box.from[1]) + "px",
      width: Math.abs(x - box.from[0]) + "px",
      height: Math.abs(y - box.from[1]) + "px",
    });
  });
  addEventListener("pointerup", (e) => {
    if (!box || e.pointerId !== box.pointer) return;
    const done = box;
    box = null;
    if (!done.el) return;
    done.el.remove();
    if (done.path) {
      if (done.path.length >= 3) onLasso({ ring: done.path.map((p) => map.unproject(p).toArray()), additive: done.additive });
      return;
    }
    const { from, to } = done;
    const ids = interactiveLayers().filter((id) => map.getLayer(id));
    const features = ids.length
      ? map.queryRenderedFeatures(
          [
            [Math.min(from[0], to[0]), Math.min(from[1], to[1])],
            [Math.max(from[0], to[0]), Math.max(from[1], to[1])],
          ],
          { layers: ids },
        )
      : [];
    const seen = new Set(),
      hits = [];
    for (const f of features) {
      const layer = pickable.get(f.layer.id),
        id = pickedId(f);
      if (seen.has(layer + "\u0000" + id)) continue;
      seen.add(layer + "\u0000" + id);
      hits.push({ layer, id });
    }
    onBox({ hits, additive: done.additive });
  });
  map.on("mousemove", (e) => {
    if (taker()) {
      taker().move?.(e.lngLat.toArray());
      onPointer(e.lngLat);
      return;
    }
    map.getCanvas().style.cursor =
      mode === "pan" ? "" : hits(e.point).length || deckHit(e.point) ? "pointer" : selecting() ? "crosshair" : "";
    onPointer(e.lngLat);
  });
  map.getCanvasContainer().addEventListener("mouseleave", () => onPointer(null));

  function fit(data, duration = 400) {
    const b = extent(data);
    if (!b.isEmpty())
      map.fitBounds(b, {
        padding: { top: 65, bottom: 55, left: 45, right: 45 },
        maxZoom: 13,
        duration: moveDuration(duration),
      });
  }

  const api = {
    map,
    ready,
    fit,
    /** Fits the view to [west, south, east, north] in degrees. */
    fitBounds(bbox, duration = 400) {
      const [w, s, e, n] = bbox.map((v, i) => Math.max(i % 2 ? -85 : -180, Math.min(i % 2 ? 85 : 180, v)));
      map.fitBounds([[w, s], [e, n]], { padding: 40, maxZoom: 13, duration: moveDuration(duration) });
    },
    /** Registers a URL scheme MapLibre can load sources from (map/tiles.js). */
    addProtocol: (name, load) => maplibregl.addProtocol(name, load),
    /** Hands clicks and moves to a tool ({ click(lonlat), move(lonlat) }), or back with null. */
    capture(handlers) {
      captured = handlers;
      map.getCanvas().style.cursor = handlers ? "crosshair" : "";
      if (handlers) map.doubleClickZoom.disable();
      else map.doubleClickZoom.enable();
    },
    /**
     * A standing taker of clicks and moves (the edit session) while no tool
     * has them; it sets its own cursor. Null hands them back.
     */
    setBaseCapture(handlers) {
      base = handlers;
    },
    /**
     * The features drawn within `pad` pixels of a screen point, top first, one
     * per layer and id: [{ layer, id }]; `only` keeps those layers.
     */
    idsAt([x, y], { pad = 0, only = null } = {}) {
      const ids = interactiveLayers().filter((id) => map.getLayer(id) && (!only || only.includes(pickable.get(id))));
      if (!ids.length) return [];
      const seen = new Set(),
        out = [];
      for (const f of map.queryRenderedFeatures([[x - pad, y - pad], [x + pad, y + pad]], { layers: ids })) {
        const layer = pickable.get(f.layer.id),
          id = pickedId(f);
        if (seen.has(layer + "\u0000" + id)) continue;
        seen.add(layer + "\u0000" + id);
        out.push({ layer, id });
      }
      return out;
    },
    /** Sets the map tool: "identify", "select", "lasso" or "pan". */
    setMode(next) {
      mode = next;
      box?.el?.remove();
      box = null;
      for (const handler of [map.dragPan, map.boxZoom]) selecting() ? handler.disable() : handler.enable();
      map.getCanvas().style.cursor = selecting() ? "crosshair" : "";
    },
    get mode() {
      return mode;
    },
    /** Draws the spatial filter's outline: GeoJSON features. */
    setFilterShape(features) {
      map.getSource("filter").setData(collection(features || []));
    },
    /** Draws an analysis's shapes (a scan's windows and centers), or clears them. */
    setAnalysisShapes(features) {
      map.getSource("analysis")?.setData(collection(features || []));
    },
    /** Draws a tool's shape: GeoJSON features (points, a line, a polygon). */
    setSketch(features) {
      map.getSource("sketch").setData(collection(features || []));
    },
    /** Marks positions: features with properties.kind "me" (with an accuracy polygon) or "place". */
    setLocate(features) {
      map.getSource("locate").setData(collection(features || []));
    },
    /** Flies to a [lon, lat] at a zoom (never zooming out). */
    flyTo(lonlat, zoom = 12) {
      map.flyTo({ center: lonlat, zoom: Math.max(map.getZoom(), zoom), duration: moveDuration(700) });
    },
    /** Tilts the map 45° for 3D columns, or lays it flat. */
    tilt(on) {
      const pitch = on ? 45 : 0;
      if (Math.abs(map.getPitch() - pitch) < 0.5) return;
      map.easeTo({ pitch, duration: moveDuration(500) });
    },
    tilted: () => map.getPitch() > 0.5,
    /** Opens a popup holding `content` (an element) at a position; closes any other. */
    popup(lngLat, content) {
      popupNow?.remove();
      popupNow = new maplibregl.Popup({ closeButton: true, maxWidth: "300px", className: "rumb-popup" })
        .setLngLat(lngLat)
        .setDOMContent(content)
        .addTo(map);
      return popupNow;
    },
    closePopup() {
      popupNow?.remove();
      popupNow = null;
    },
    /**
     * Adds a layer's source and MapLibre layers (once); kind from layer-specs
     * KINDS. `source` for a tile layer ({ url, sourceLayer, idField, minzoom,
     * maxzoom }) makes it vector tiles, with features identified by idField;
     * for a "raster" layer it is the raster source ({ tiles, tileSize, … }).
     */
    addLayer(id, kind, style = {}, source = null) {
      if (layers.has(id)) return;
      const raster = kind === "raster" ? source : null,
        tiled = raster ? null : source;
      map.addSource(
        sourceId(id),
        raster
          ? { ...raster, type: "raster" }
          : tiled
            ? { type: "vector", url: tiled.url, promoteId: tiled.idField, minzoom: tiled.minzoom, maxzoom: tiled.maxzoom }
            : { type: "geojson", data: collection([]) },
      );
      const l = { kind, style, specs: [], byId: new Map(), visible: true, tiled, raster, picked: { selected: [], neighbor: [] }, gen: ++nextGen };
      layers.set(id, l);
      l.specs = specsFor(id);
      for (const s of l.specs) {
        map.addLayer(s.spec, ANCHORS[s.band]);
        bandOf.set(s.id, s.band);
        if (s.interactive) pickable.set(s.id, id);
      }
      order.push(id);
      orderKey = "";
      applyVisibility();
    },
    removeLayer(id) {
      const l = layers.get(id);
      if (!l) return;
      for (const s of l.specs) {
        if (map.getLayer(s.id)) map.removeLayer(s.id);
        pickable.delete(s.id);
        shown.delete(s.id);
      }
      map.removeSource(sourceId(id));
      layers.delete(id);
      order = order.filter((x) => x !== id);
      orderKey = "";
      let had = false;
      for (const [key, d] of decked) if (d.layer === id) had = decked.delete(key);
      if (had) pushDeck();
    },
    has: (id) => layers.has(id),
    /** Monotonic id of the currently registered MapLibre source for a layer (0 if absent). */
    generation: (id) => layers.get(id)?.gen || 0,
    /** The raster source a layer was added with (null for other layers). */
    rasterOf: (id) => layers.get(id)?.raster || null,
    /**
     * Lifts the map on an elevation raster ({ id, source, exaggeration }), or
     * lays it flat again with null. One terrain at a time.
     */
    setTerrain(terrain) {
      const key = terrain ? terrain.id + "|" + terrain.source.tiles[0] + "|" + terrain.exaggeration : "";
      if (key === terrainKey) return;
      terrainKey = key;
      map.setTerrain(null);
      for (const id of Object.keys(map.getStyle().sources)) if (id.startsWith("dem-")) map.removeSource(id);
      if (!terrain) return;
      map.addSource("dem-" + terrain.id, terrain.source);
      map.setTerrain({ source: "dem-" + terrain.id, exaggeration: terrain.exaggeration });
    },
    /** The raster lifting the map, or null. */
    terrain: () => map.getTerrain()?.source?.replace(/^dem-/, "") || null,
    /** Points a raster layer at new tiles (a GeoTIFF whose look changed). */
    setRasterTiles(id, raster) {
      const l = layers.get(id);
      if (!l?.raster) return;
      l.raster = raster;
      map.getSource(sourceId(id))?.setTiles(raster.tiles);
    },
    /**
     * Features must carry properties.__rumb_id and __rumb_color. A tile layer
     * takes them as feature-state (color, out, unreliable), replacing every
     * earlier state, then puts its selection back.
     */
    setData(id, features) {
      const l = layers.get(id);
      if (!l) return;
      if (l.raster) return; // pictures from a server: no features
      // A sized polygon's centre point shares its id; the area is the feature.
      l.byId = new Map(features.filter((f) => !f.properties.__rumb_centroid).map((f) => [String(f.properties.__rumb_id), f]));
      if (!l.tiled) return map.getSource(sourceId(id)).setData(collection(features));
      map.removeFeatureState({ source: sourceId(id), sourceLayer: l.tiled.sourceLayer });
      for (const f of features) {
        const p = f.properties;
        map.setFeatureState(tileFeature(id, l, String(p.__rumb_id)), {
          color: p.__rumb_color,
          out: p.__rumb_out === true,
          unreliable: p.__rumb_unreliable === true,
        });
      }
      for (const role of ["selected", "neighbor"]) for (const fid of l.picked[role]) map.setFeatureState(tileFeature(id, l, fid), { [role]: true });
    },
    /** Changes a layer's look (DEFAULT_STYLE keys); layers are rebuilt when a shape or label comes or goes. */
    setStyle(id, style) {
      const l = layers.get(id);
      if (!l) return;
      const before = specShape(l.specs),
        prev = new Map(l.specs.map((s) => [s.id, s.spec]));
      l.style = style;
      l.specs = specsFor(id);
      if (specShape(l.specs) !== before) {
        for (const layer of map.getStyle().layers)
          if (layer.source === sourceId(id)) {
            map.removeLayer(layer.id);
            shown.delete(layer.id);
          }
        for (const s of l.specs) {
          map.addLayer(s.spec, ANCHORS[s.band]);
          bandOf.set(s.id, s.band);
          if (s.interactive) pickable.set(s.id, id);
        }
        orderKey = "";
        api.syncStack(order);
        applyVisibility();
        return;
      }
      for (const s of l.specs) {
        const old = prev.get(s.id) || {};
        // Properties the new look leaves out go back to MapLibre's defaults.
        for (const prop of Object.keys(old.paint || {})) if (!(prop in (s.spec.paint || {}))) map.setPaintProperty(s.id, prop, undefined);
        for (const prop of Object.keys(old.layout || {})) if (!(prop in (s.spec.layout || {}))) map.setLayoutProperty(s.id, prop, undefined);
        for (const [prop, value] of Object.entries(s.spec.paint || {})) map.setPaintProperty(s.id, prop, value);
        for (const [prop, value] of Object.entries(s.spec.layout || {})) if (prop !== "visibility") map.setLayoutProperty(s.id, prop, value);
        if (old.minzoom !== s.spec.minzoom || old.maxzoom !== s.spec.maxzoom) map.setLayerZoomRange(s.id, s.spec.minzoom ?? 0, s.spec.maxzoom ?? 24);
        if (JSON.stringify(old.filter ?? null) !== JSON.stringify(s.spec.filter ?? null))
          map.setFilter(s.id, s.spec.filter ?? null);
      }
    },
    /**
     * Draws deck.gl descriptions (as map/deck.js takes them, with ids of their
     * own) under `key` for rumb layer `layer`, or stops with null: a point
     * layer's look is "look:<id>". deck.gl loads on first use.
     */
    setDeck(key, layer, descriptions) {
      if (descriptions?.length) decked.set(key, { key, layer, descriptions });
      else if (!decked.delete(key)) return;
      pushDeck();
    },
    /** The deck object at a screen point ({ x, y }): { layer (rumb id), object }, or null. */
    deckAt: (point) => deckHit(point),
    /** Resolves once deck.gl has loaded (at once when nothing asked for it). */
    deckReady: () => deckLoading || Promise.resolve(),
    /** The style a layer was last given. */
    styleOf: (id) => layers.get(id)?.style,
    setVisible(id, visible) {
      const l = layers.get(id);
      if (!l) return;
      l.visible = visible;
      applyVisibility();
    },
    /** Puts layers in stack order (bottom → top) within each band; nothing moves when the order holds. */
    syncStack(ids) {
      const next = ids.filter((id) => layers.has(id));
      const key = next.map((id) => specShape(layers.get(id).specs)).join("|");
      if (key === orderKey) return;
      orderKey = key;
      order = next;
      for (const id of order) for (const s of layers.get(id).specs) map.moveLayer(s.id, ANCHORS[s.band]);
      if (decked.size) pushDeck();
    },
    /** Shows Compare's areas (features with __rumb_id and __rumb_color) instead of the stack, or null to leave. */
    setCompare(features) {
      comparing = !!features;
      cmpById.clear();
      for (const f of features || []) cmpById.set(String(f.properties.__rumb_id), f);
      map.getSource("cmp").setData(collection(features || []));
      if (!comparing) map.getSource("selection").setData(collection([]));
      applyVisibility();
    },
    /** Outlines features of one layer (an id or a list) and dashes their neighbors. */
    select({ layer, ids = [], neighbors = [] } = {}) {
      const byId = layer === "cmp" ? cmpById : layers.get(layer)?.byId;
      const list = (Array.isArray(ids) ? ids : [ids]).filter((x) => x != null).map(String);
      // Tile layers mark their selection in feature-state (their features have no geometry here).
      for (const [lid, l] of layers) {
        if (!l.tiled) continue;
        const next = lid === layer ? { selected: list, neighbor: (neighbors || []).map(String) } : { selected: [], neighbor: [] };
        for (const role of ["selected", "neighbor"]) {
          for (const fid of l.picked[role]) map.setFeatureState(tileFeature(lid, l, fid), { [role]: false });
          for (const fid of next[role]) map.setFeatureState(tileFeature(lid, l, fid), { [role]: true });
        }
        l.picked = next;
      }
      const features = [];
      const add = (id, role) => {
        const f = byId?.get(String(id));
        if (f) features.push({ type: "Feature", geometry: f.geometry, properties: { role, id: String(id) } });
      };
      for (const id of neighbors || []) add(id, "neighbor");
      for (const id of list) add(id, "selected");
      map.getSource("selection").setData(collection(features));
    },
    /** IDs of a layer's features drawn in the current view. */
    visibleIds(id) {
      const l = layers.get(id);
      const shown = (l?.specs || []).filter((s) => s.interactive && map.getLayer(s.id)).map((s) => s.id);
      // Points drawn by deck.gl (hexagons, a heatmap): the ones inside the view.
      if (!shown.length && deckedLayer(id)) {
        const b = map.getBounds();
        return [...l.byId].filter(([, f]) => f.geometry?.type === "Point" && b.contains(f.geometry.coordinates)).map(([fid]) => fid);
      }
      if (!shown.length) return [];
      return [...new Set(map.queryRenderedFeatures({ layers: shown }).map(pickedId))];
    },
    /** True once a layer has features drawn in the view (the first-map mark). */
    drawn: (id) => api.visibleIds(id).length > 0,
    camera() {
      return { center: map.getCenter().toArray(), zoom: map.getZoom() };
    },
    /** Draws the roads above area fills ("above") or below them ("below"). */
    setRoads(position) {
      if (position === roadsAt) return;
      roadsAt = position;
      for (const id of ["roads-secondary", "roads-primary"])
        if (map.getLayer(id)) map.moveLayer(id, position === "below" ? "cmp-fill" : "graticule");
    },
    /** Draws city names above area fills ("above"), below them ("below"), or hides them ("none"). */
    setPlaces(mode = "above") {
      const next = mode === "below" || mode === "none" ? mode : "above";
      if (next === placesAt) return;
      placesAt = next;
      const vis = next === "none" ? "none" : "visible";
      for (const id of ["town-dots", "towns"]) {
        if (!map.getLayer(id)) continue;
        map.setLayoutProperty(id, "visibility", vis);
        if (next !== "none") map.moveLayer(id, next === "below" ? "cmp-fill" : "anchor-places");
      }
    },
    /** Shows or hides the 1° grid over the region's backdrop. */
    graticule(on) {
      if (!map.getLayer("graticule")) return;
      if (on && !gridLoaded) {
        gridLoaded = true;
        map.getSource("graticule").setData(graticuleLines(region.backdrop?.extent || [-180, -85, 180, 85]));
      }
      map.setLayoutProperty("graticule", "visibility", on ? "visible" : "none");
    },
    /**
     * The style as drawn now, for a second map (print/render.js): in other
     * map colors when given (print on paper), and without the selection,
     * sketches, the location dot or an edit session's handles.
     */
    printStyle(colors = null, { backdrop = false, layers: onlyIds = null } = {}) {
      // Without the style's own camera: a new map could jump to it once the style loads.
      const { center, zoom, bearing, pitch, ...style } = map.getStyle();
      const themed = colors ? themedPaint(colors) : {};
      const only = onlyIds ? new Set(onlyIds) : null;
      const specs = new Map(),
        ownerOf = new Map();
      for (const [id, l] of layers) {
        for (const s of l.specs) ownerOf.set(s.id, id);
        if (colors) for (const s of layerSpecs(id, l.kind, colors, l.style, l.tiled)) specs.set(s.id, s.spec);
      }
      style.layers = style.layers
        .filter((layer) => !/^(sel-|sketch-|locate-|td-)/.test(layer.id))
        // A locator map keeps the backdrop only: no layers, analysis, comparison or filter.
        .filter((layer) => !backdrop || !/^(lyr-|analysis$|cmp$|filter$)/.test(layer.source || ""))
        // A scene frame shows its chosen layers even when the workspace is in Compare mode.
        .filter((layer) => !only || layer.source !== "cmp")
        .map((layer) => {
          const owner = ownerOf.get(layer.id) ?? (layer.source?.startsWith("lyr-") ? layer.source.slice(4) : null);
          const vis = only && owner !== null ? (only.has(owner) ? "visible" : "none") : (layer.layout?.visibility ?? "visible");
          const spec = specs.get(layer.id);
          if (spec) return { ...layer, paint: { ...spec.paint }, layout: { ...spec.layout, visibility: vis } };
          if (only && owner !== null) return { ...layer, layout: { ...layer.layout, visibility: vis } };
          return themed[layer.id] ? { ...layer, paint: { ...layer.paint, ...themed[layer.id] } } : layer;
        });
      return style;
    },
    /**
     * A tiled layer's colours as feature state (a style cannot hold them), for
     * a web map package: { sourceLayer, states: { featureId: { color, out, unreliable } } }, or null.
     */
    tileStates(id) {
      const l = layers.get(id);
      if (!l?.tiled) return null;
      const states = {};
      for (const [fid, f] of l.byId) {
        const p = f.properties;
        states[fid] = { color: p.__rumb_color, out: p.__rumb_out === true, unreliable: p.__rumb_unreliable === true };
      }
      return { sourceLayer: l.tiled.sourceLayer, states };
    },
    /** What deck.gl draws now, in stack order (descriptions as map/deck.js takes them). */
    deckList(onlyIds = null) {
      const only = onlyIds ? new Set(onlyIds) : null;
      const list = [];
      for (const id of order) {
        const l = layers.get(id);
        if (only ? !only.has(id) : !l?.visible || comparing) continue;
        for (const entry of decked.values()) if (entry.layer === id) list.push(...entry.descriptions);
      }
      return list;
    },
    /** map/deck.js, loaded on first use: { createDeck(map) }. */
    deckModule: () => import(new URL(__DECK_URL__, document.baseURI).href),
    /** Re-reads the theme's map tokens and repaints the backdrop and every stacked layer. */
    retheme() {
      for (const [layer, paint] of Object.entries(themedPaint(mapColors())))
        if (map.getLayer(layer))
          for (const [prop, value] of Object.entries(paint)) map.setPaintProperty(layer, prop, value);
      for (const [id, l] of layers) api.setStyle(id, l.style);
    },
  };
  return api;
}
