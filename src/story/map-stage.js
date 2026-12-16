// Standalone map stage for exported stories (.story.html and folder .zip).
// Initializes MapLibre with a blob worker and in-memory GeoJSON objects
// (decompressed lazily via media.js) so exported stories open directly from
// file:// in all browsers with zero web server required.
import * as maplibregl from "maplibre-gl";
import { Protocol } from "pmtiles";
import workerSource from "map-worker:source";
import { addShapeImages } from "../map/shapes.js";
import { legendSection, popupContent } from "../viewer/parts.js";
import { h } from "../ui/dom.js";

const HANDLERS = ["dragPan", "scrollZoom", "boxZoom", "doubleClickZoom", "touchZoomRotate", "keyboard"];

let initialized = false;
function initMapLibre() {
  if (initialized) return;
  initialized = true;
  maplibregl.setWorkerUrl(URL.createObjectURL(new Blob([workerSource], { type: "text/javascript" })));
  maplibregl.addProtocol("pmtiles", new Protocol().tile);
}

/**
 * Standalone MapLibre stage implementing the player stage contract:
 * { mount, show, interrupt, unmount, setInteractive, resetView, onUserMove, resize }.
 */
export function createMapStage(storyDoc, assets, { reduced = false } = {}) {
  let host = null,
    mapEl = null,
    legendEl = null,
    layersEl = null,
    map = null,
    attribCtrl = null,
    popup = null,
    currentScene = null,
    interactive = true,
    moving = false,
    userMoveCb = null,
    renderCb = null;

  const byMapLayer = new Map();
  const sourceCache = new Map();
  const onMapMove = () => renderCb?.();

  const notifyMove = () => {
    if (interactive && !moving) userMoveCb?.();
  };

  function applyInteractive(on) {
    interactive = !!on;
    if (map) {
      for (const name of HANDLERS) {
        if (!map[name]) continue;
        if (interactive) {
          map[name].enable?.();
          if (name === "touchZoomRotate") map.touchZoomRotate.disableRotation?.();
        } else map[name].disable?.();
      }
    }
    host?.classList.toggle("sp-locked", !interactive);
  }

  async function resolveSource(id) {
    if (sourceCache.has(id)) return sourceCache.get(id);
    const def = storyDoc.sources?.[id];
    if (!def) return null;
    const promise = (async () => {
      if (def.type === "geojson" && def.asset) {
        const { asset, ...rest } = def;
        const data = await assets.getJson(asset);
        return { ...rest, type: "geojson", data };
      }
      if (def.type === "image" && def.asset) {
        const { asset, ...rest } = def;
        const url = await assets.getBlobUrl(asset);
        return { ...rest, type: "image", url };
      }
      return { ...def };
    })();
    sourceCache.set(id, promise);
    return promise;
  }

  async function buildStyle(scene) {
    const ids = new Set(scene.stage.sourceRefs || []);
    for (const l of scene.stage.styleLayers || []) if (l.source) ids.add(l.source);
    const entries = await Promise.all([...ids].map(async (id) => [id, await resolveSource(id)]));
    const sources = {};
    for (const [id, src] of entries) if (src) sources[id] = src;
    return {
      version: 8,
      ...(storyDoc.styleBase || {}),
      sources,
      layers: scene.stage.styleLayers || [],
    };
  }

  function applyTileStates(scene) {
    if (!map) return;
    for (const l of scene.stage.layers || []) {
      if (!l.tiled) continue;
      for (const [id, state] of Object.entries(l.tiled.states || {})) {
        try {
          map.setFeatureState({ source: l.tiled.source, sourceLayer: l.tiled.sourceLayer, id }, state);
        } catch {
          // Source may not be ready yet; styledata handler retries.
        }
      }
    }
  }

  function updateOverlays(scene) {
    popup?.remove();
    byMapLayer.clear();
    const layers = scene.stage.layers || [];
    for (const l of layers) if (l.popup) for (const id of l.mapLayers || []) byMapLayer.set(id, l);

    const legend = scene.stage.legend || [];
    if (legend.length) {
      legendEl.replaceChildren(...legend.map(legendSection));
      legendEl.hidden = false;
    } else {
      legendEl.replaceChildren();
      legendEl.hidden = true;
    }

    if (layers.length > 1) {
      const list = h(
        "ul",
        null,
        layers.map((l) => {
          let vis = l.visible !== false;
          return h(
            "li",
            null,
            h(
              "label",
              null,
              h("input", {
                type: "checkbox",
                checked: vis,
                dataset: { layer: l.id },
                onchange: (e) => {
                  vis = e.target.checked;
                  for (const id of l.mapLayers || []) {
                    if (map?.getLayer(id)) map.setLayoutProperty(id, "visibility", vis ? "visible" : "none");
                  }
                  popup?.remove();
                },
              }),
              h("span", { text: l.name }),
            ),
          );
        }),
      );
      layersEl.replaceChildren(h("details", { open: false }, h("summary", { text: "Layers" }), list));
      layersEl.hidden = false;
    } else {
      layersEl.replaceChildren();
      layersEl.hidden = true;
    }

    if (map) {
      if (attribCtrl) {
        map.removeControl(attribCtrl);
        attribCtrl = null;
      }
      if (scene.stage.credits) {
        attribCtrl = new maplibregl.AttributionControl({ compact: true, customAttribution: scene.stage.credits });
        map.addControl(attribCtrl, "bottom-right");
      }
    }
  }

  function moveCamera(view, transition) {
    if (!map || !view) return Promise.resolve();
    const kind = transition?.kind || "fly";
    const ms = reduced || kind === "jump" || kind === "fade" ? 0 : Math.max(0, transition?.ms ?? 1200);
    const target = { center: view.center, zoom: view.zoom, bearing: view.bearing || 0, pitch: view.pitch || 0 };
    if (!ms) {
      map.jumpTo(target);
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        map.off("moveend", done);
        resolve();
      };
      const timer = setTimeout(done, ms + 1500);
      map.once("moveend", done);
      if (kind === "ease") map.easeTo({ ...target, duration: ms });
      else map.flyTo({ ...target, duration: ms, essential: true });
    });
  }

  return {
    mount(el) {
      host = el;
      mapEl = h("div", { class: "sm-canvas" });
      legendEl = h("div", { class: "sm-card sm-legend", hidden: true });
      layersEl = h("div", { class: "sm-card sm-layers", hidden: true });
      host.replaceChildren(mapEl, legendEl, layersEl);
      applyInteractive(interactive);
    },

    async show(scene, transition) {
      currentScene = scene;
      const style = await buildStyle(scene);
      const view = scene.stage.view;
      moving = true;
      try {
        if (!map) {
          initMapLibre();
          map = new maplibregl.Map({
            container: mapEl,
            style,
            center: view.center,
            zoom: view.zoom,
            bearing: view.bearing || 0,
            pitch: view.pitch || 0,
            attributionControl: false,
            dragRotate: false,
            pitchWithRotate: false,
          });
          map.touchZoomRotate.disableRotation();
          map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
          map.addControl(new maplibregl.ScaleControl({ maxWidth: 80, unit: "imperial" }), "bottom-right");
          map.on("styleimagemissing", () => addShapeImages(map));
          map.on("dragstart", notifyMove);
          map.on("movestart", (e) => e.originalEvent && notifyMove());
          map.on("move", onMapMove);
          map.on("wheel", notifyMove);
          map.on("touchstart", notifyMove);

          popup = new maplibregl.Popup({ maxWidth: "300px", focusAfterOpen: false });
          map.on("click", (e) => {
            if (!interactive) return;
            const ids = [...byMapLayer.keys()].filter((id) => map.getLayer(id));
            const hit = ids.length ? map.queryRenderedFeatures(e.point, { layers: ids })[0] : null;
            if (!hit) return popup.remove();
            const l = byMapLayer.get(hit.layer.id);
            popup.setLngLat(e.lngLat).setDOMContent(popupContent(l, hit.properties || {}, hit.id)).addTo(map);
          });
          map.on("mousemove", (e) => {
            if (!interactive) {
              map.getCanvas().style.cursor = "";
              return;
            }
            const ids = [...byMapLayer.keys()].filter((id) => map.getLayer(id));
            map.getCanvas().style.cursor = ids.length && map.queryRenderedFeatures(e.point, { layers: ids }).length ? "pointer" : "";
          });

          applyInteractive(interactive);
          await new Promise((resolve) => {
            if (map.loaded()) resolve();
            else map.once("load", resolve);
          });
          addShapeImages(map);
          applyTileStates(scene);
          updateOverlays(scene);
          renderCb?.();
          globalThis.__storyStage = { map, doc: storyDoc };
        } else {
          map.setStyle(style, { diff: true });
          addShapeImages(map);
          applyTileStates(scene);
          map.once("styledata", () => {
            addShapeImages(map);
            applyTileStates(scene);
          });
          updateOverlays(scene);
          await moveCamera(view, transition);
        }
      } finally {
        moving = false;
      }
    },

    setInteractive(on) {
      applyInteractive(on);
    },

    async resetView() {
      if (!currentScene || currentScene.stage.type !== "map") return;
      moving = true;
      try {
        await moveCamera(currentScene.stage.view, { kind: "ease", ms: 600 });
      } finally {
        moving = false;
      }
    },

    onUserMove(cb) {
      userMoveCb = cb;
    },

    onRender(cb) {
      renderCb = cb;
    },

    project(lngLat) {
      return map ? map.project(lngLat) : null;
    },

    resize() {
      map?.resize();
    },

    interrupt() {
      if (map?.isMoving()) map.stop();
    },

    unmount() {
      popup?.remove();
      map?.remove();
      map = null;
      assets.revokeAll?.();
      host?.replaceChildren();
      host = null;
    },
  };
}
