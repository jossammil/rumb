// The viewer inside a web map package (src/publish/package.js): reads
// map.json beside it and draws the map with MapLibre, with its title,
// legend, a list of layers, popups and zoom. Built on its own by
// scripts/build.mjs into dist/package/ (MapLibre and PMTiles, nothing else of
// rumb's), and copied into each package. Every file it reads is in the
// package's folder, apart from tiles a layer names by address.
import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import "./viewer.css";
import { Protocol } from "pmtiles";
import workerSource from "map-worker:source";
import { featureTitle, popupRows } from "../catalog/popup.js";
import { addShapeImages } from "../map/shapes.js";
import { sizeLegend } from "../map/legend.js";
import { h } from "../ui/dom.js";

const FORMAT = "rumb-map",
  VERSION = 1;

/** A package file's address: relative to the page, made absolute for MapLibre's worker. */
const here = (path) => new URL(path, location.href).href;

function resolveStyle(style) {
  const sources = {};
  for (const [id, source] of Object.entries(style.sources)) {
    const s = { ...source };
    if (s.type === "geojson" && typeof s.data === "string") s.data = here(s.data);
    if (s.type === "image") s.url = here(s.url);
    sources[id] = s;
  }
  return { ...style, sources };
}

function fail(text) {
  document.getElementById("viewer-status").textContent = text;
  document.body.classList.add("failed");
}

async function start() {
  const response = await fetch("map.json").catch(() => null);
  if (!response?.ok) return fail("This map could not load map.json. Open it through a web server (see README.txt), not as a file.");
  const doc = await response.json();
  if (doc.format !== FORMAT || !(doc.version <= VERSION)) return fail("This map was made by a newer rumb than its viewer.");

  document.title = doc.title || "Map";
  const q = new URLSearchParams(location.search);
  const show = { legend: q.get("legend") !== "0", layers: q.get("layers") !== "0" };

  maplibregl.setWorkerUrl(URL.createObjectURL(new Blob([workerSource], { type: "text/javascript" })));
  maplibregl.addProtocol("pmtiles", new Protocol().tile);
  const view = doc.view || {};
  const map = new maplibregl.Map({
    container: "map",
    style: resolveStyle(doc.style),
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
  if (doc.credits) map.addControl(new maplibregl.AttributionControl({ compact: false, customAttribution: doc.credits }), "bottom-right");
  // The shapes point layers draw with (made on a canvas, as rumb does).
  map.on("styleimagemissing", () => addShapeImages(map));

  map.once("load", () => {
    addShapeImages(map);
    // National tiles take their colours from feature state, which a style cannot hold.
    for (const l of doc.layers)
      if (l.tiled)
        for (const [id, state] of Object.entries(l.tiled.states || {}))
          map.setFeatureState({ source: l.tiled.source, sourceLayer: l.tiled.sourceLayer, id }, state);
    document.body.classList.add("ready");
    window.__viewer = { map, doc };
  });

  // Title, legend and the layer list.
  const panel = document.getElementById("viewer-title");
  panel.replaceChildren(h("h1", { text: doc.title || "Map" }), doc.subtitle && h("p", { text: doc.subtitle }));
  if (show.legend && doc.legend?.length) document.getElementById("viewer-legend").replaceChildren(...doc.legend.map(legendSection));
  else document.getElementById("viewer-legend").remove();
  const box = document.getElementById("viewer-layers");
  if (show.layers && doc.layers.length > 1) {
    const list = h(
      "ul",
      null,
      doc.layers.map((l) =>
        h(
          "li",
          null,
          h(
            "label",
            null,
            h("input", {
              type: "checkbox",
              checked: l.visible,
              dataset: { layer: l.id },
              onchange: (e) => {
                l.visible = e.target.checked;
                for (const id of l.mapLayers) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", l.visible ? "visible" : "none");
                popup.remove();
              },
            }),
            h("span", { text: l.name }),
          ),
        ),
      ),
    );
    box.replaceChildren(h("details", { open: innerWidth >= 600 && innerHeight >= 420 }, h("summary", { text: "Layers" }), list));
  } else box.remove();

  // Popups: the topmost feature of a layer that has them.
  const popup = new maplibregl.Popup({ maxWidth: "300px", focusAfterOpen: false });
  const byMapLayer = new Map();
  for (const l of doc.layers) if (l.popup) for (const id of l.mapLayers) byMapLayer.set(id, l);
  map.on("click", (e) => {
    const layers = [...byMapLayer.keys()].filter((id) => map.getLayer(id));
    const hit = layers.length ? map.queryRenderedFeatures(e.point, { layers })[0] : null;
    if (!hit) return popup.remove();
    const l = byMapLayer.get(hit.layer.id);
    popup.setLngLat(e.lngLat).setDOMContent(popupContent(l, hit.properties || {}, hit.id)).addTo(map);
  });
  map.on("mousemove", (e) => {
    const layers = [...byMapLayer.keys()].filter((id) => map.getLayer(id));
    map.getCanvas().style.cursor = layers.length && map.queryRenderedFeatures(e.point, { layers }).length ? "pointer" : "";
  });
}

function popupContent(layer, props, id) {
  const { labelField, subtitle, meta, config } = layer.popup;
  const rows = popupRows(meta, props, { skip: [labelField], config });
  return h(
    "div",
    { class: "popup" },
    h("h3", { text: featureTitle(props, props.__rumb_id ?? id, labelField) }),
    h("p", { class: "subtle", text: subtitle || layer.name }),
    rows.length > 0 &&
      h(
        "dl",
        null,
        rows.map((r) => [h("dt", { text: r.label }), h("dd", null, r.href ? h("a", { href: r.href, target: "_blank", rel: "noopener", text: r.text }) : r.text)]),
      ),
  );
}

/** A layer's legend as rumb's legend specs describe it (panels/style.js legendSpecs). */
function legendSection(spec) {
  const swatch = (item) =>
    item.src
      ? h("img", { src: item.src, alt: "", width: 16, height: 16 })
      : h("span", { class: "swatch " + (spec.kind || "polygon"), style: { "--c": item.color } });
  return h(
    "section",
    { dataset: { legend: spec.id } },
    h("h2", { text: spec.name }),
    spec.title && h("p", { class: "subtle", text: spec.title }),
    spec.ramp && h("div", { class: "ramp", style: { background: "linear-gradient(to right, " + spec.ramp.join(", ") + ")" } }),
    spec.items?.length > 0 && h("ul", null, spec.items.map((item) => h("li", null, swatch(item), h("span", { text: item.text || "" })))),
    spec.more > 0 && h("p", { class: "subtle", text: "and " + spec.more + " more" }),
    spec.sizes?.items.length > 0 && sizeLegend(spec.sizes),
  );
}

start().catch((e) => fail("This map could not open: " + e.message));
