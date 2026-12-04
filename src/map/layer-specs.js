// MapLibre layers for one stacked rumb layer, built from plain data so they can
// be tested without a map. Each rumb layer has its own GeoJSON source,
// `lyr-<id>`, and up to five MapLibre layers. They sit in three bands of the
// style, each closed by a hidden anchor layer:
//   areas  (fills, outlines, lines)   below the roads   → before "anchor-areas"
//   points (circles)                  above the roads   → before "anchor-points"
//   labels (text)                     above selections  → before "anchor-labels"
// A raster layer (a web map service's pictures) draws in the areas band, in
// stack order with the fills, or as a basemap over the backdrop's land and
// water, below its rivers and boundaries → before "anchor-basemap".
// Within a band, layers follow the stack order, bottom to top. So points always
// draw over polygons, and the stack order decides which polygons cover which.
//
// A tile layer's source is vector tiles (a PMTiles file) whose features carry
// only their id. Its colors, filter fading, hatching and selection are
// feature-state, set by id (map.js), instead of GeoJSON properties.

import { labelSpec } from "./labels.js";

export const ANCHORS = { basemap: "anchor-basemap", area: "anchor-areas", point: "anchor-points", label: "anchor-labels" };

/** The MapLibre source id for a rumb layer. */
export const sourceId = (id) => "lyr-" + id;

/** Geometry kinds: a catalog layer says what it holds; query layers may mix. */
export const KINDS = ["polygon", "point", "line", "mixed", "raster"];

/**
 * A layer's look. Stack entries store the reader's choices (core/stack.js);
 * these are the MapLibre-facing values, and the defaults reproduce the
 * reference layer's original look.
 */
export const DEFAULT_STYLE = {
  fillOpacity: 0.94,
  outlineOpacity: 0.68,
  outlineWidth: null, // null: thin, growing with zoom
  outlineColor: null, // null: the theme's outline color
  dash: "solid", // outlines and lines: "solid", "dash", "dot" or "dashdot" (DASHES)
  cap: "round", // line ends: "round", "butt" or "square"
  lineWidth: 3,
  pointRadius: 5,
  pointOpacity: 1,
  pointStrokeWidth: 1,
  pointStrokeColor: null, // null: the theme's point outline color
  shape: "circle",
  rotation: 0, // degrees clockwise, for shapes other than circles
  sized: false, // true: each feature's properties.__rumb_size sets its radius (map/proportional.js)
  label: null, // a field name to label features with
  labelStyle: null, // how labels look (map/labels.js)
  hatch: false, // true: hatch polygons whose estimate is unreliable (properties.__rumb_unreliable)
  faded: false, // true while a filter dims what it leaves out (data-driven opacity)
  minZoom: null, // the layer shows from this zoom (null: always)
  maxZoom: null, // and is hidden from this zoom on (null: never)
  render: "points", // a point layer drawn by deck.gl instead ("hexbin", "heatmap"), or a line layer as "arcs" (map/point-looks.js), has no MapLibre layers
};

/** Dash patterns, in multiples of the line width. Dots are short dashes with round caps. */
export const DASHES = {
  solid: null,
  dash: [4, 3],
  dot: [0.1, 2.5],
  dashdot: [4, 2.5, 0.1, 2.5],
};
export const DASH_NAMES = { solid: "Solid", dash: "Dashed", dot: "Dotted", dashdot: "Dash-dot" };
export const CAPS = ["round", "butt", "square"];
export const CAP_NAMES = { round: "Round", butt: "Flat", square: "Square" };

/**
 * The MapLibre look for a stack entry's choices, label and labelStyle. Choices:
 * opacity, size, shape, rotation, outline (width; a point's outline too),
 * outlineColor, outlineOpacity, dash, cap.
 */
export function entryStyle(entry, kind) {
  const look = entry?.style || {},
    out = { label: entry?.label || null };
  if (entry?.labelStyle) out.labelStyle = entry.labelStyle;
  if (look.opacity != null) {
    out.fillOpacity = look.opacity;
    out.pointOpacity = look.opacity;
  }
  if (look.size != null) {
    out.pointRadius = look.size;
    if (kind === "line") out.lineWidth = look.size;
  }
  if (look.shape) out.shape = look.shape;
  if (Number.isFinite(look.rotation) && look.rotation % 360) out.rotation = look.rotation % 360;
  // A point's outline is its stroke; a mixed layer's outline choices apply to both.
  if (look.outline != null) {
    if (kind !== "point") out.outlineWidth = look.outline;
    if (kind === "point" || kind === "mixed") out.pointStrokeWidth = look.outline;
  }
  if (look.outlineColor) {
    if (kind !== "point") out.outlineColor = look.outlineColor;
    if (kind === "point" || kind === "mixed") out.pointStrokeColor = look.outlineColor;
  }
  if (Number.isFinite(look.outlineOpacity)) out.outlineOpacity = look.outlineOpacity;
  if (Object.hasOwn(DASHES, look.dash) && look.dash !== "solid") out.dash = look.dash;
  if (CAPS.includes(look.cap) && look.cap !== "round") out.cap = look.cap;
  // Sizes by a field: points, and circles at the centre of each area.
  if (look.sizeField && (kind === "point" || kind === "polygon" || kind === "mixed")) out.sized = true;
  if (Number.isFinite(look.minZoom)) out.minZoom = look.minZoom;
  if (Number.isFinite(look.maxZoom)) out.maxZoom = look.maxZoom;
  if (look.hatch && (kind === "polygon" || kind === "mixed")) out.hatch = true;
  if (kind === "point" && (look.render === "hexbin" || look.render === "heatmap")) out.render = look.render;
  if (kind === "line" && look.render === "arcs") out.render = "arcs";
  return out;
}

const zoomed = (stops) => ["interpolate", ["linear"], ["zoom"], ...stops];
/** An opacity that fades for features a filter leaves out (properties.__rumb_out). */
const fadeOut = (value, by = 0.16) => ["case", ["==", ["get", "__rumb_out"], true], value * by, value];
const is = (type) => ["==", ["geometry-type"], type];
/** Shape images are 24 px with a half-size of 8 (map/shapes.js). */
const SHAPE_HALF = 8;

/** A feature-state flag as a boolean expression (unset is false). */
const state = (key) => ["boolean", ["feature-state", key], false];

/**
 * [{ id, band, interactive, spec }] for a rumb layer of a given kind, with
 * theme colors { outline, pointStroke, label, halo, selected, neighbor } and a
 * style (DEFAULT_STYLE keys). `tiled` ({ sourceLayer }) makes them read a tile
 * layer's feature-state; tile layers are polygons and carry no labels.
 */
export function layerSpecs(id, kind, colors, style = {}, tiled = null) {
  const st = { ...DEFAULT_STYLE, ...style };
  // Opacity reads each feature's __rumb_out only while a filter is on; plain
  // numbers otherwise keep drawing cheap.
  const fade = (value, by = 0.16) =>
    !st.faded ? value : tiled ? ["case", state("out"), value * by, value] : fadeOut(value, by);
  const source = sourceId(id);
  // Before a tile layer is first colored its features are transparent.
  const color = tiled ? ["coalesce", ["feature-state", "color"], "rgba(0,0,0,0)"] : ["get", "__rumb_color"];
  const mixed = kind === "mixed";
  const out = [];
  const layerOf = tiled ? { "source-layer": tiled.sourceLayer } : {};
  // Outlines: the reader's opacity, else faint while they grow with zoom and firmer once given a width.
  const outlineOpacity = style.outlineOpacity ?? (st.outlineWidth == null ? st.outlineOpacity : 0.9);
  const dashed = DASHES[st.dash] ? { "line-dasharray": DASHES[st.dash] } : {};
  // Dots need round caps; plain outlines keep MapLibre's default (butt).
  const outlineLayout = st.dash === "dot" || st.dash === "dashdot" ? { layout: { "line-cap": "round" } } : {};
  const pointStroke = st.pointStrokeColor || colors.pointStroke;
  // Sized symbols: each feature's own radius; the largest draw first, so small ones stay on top.
  const sizeOf = ["coalesce", ["get", "__rumb_size"], st.pointRadius];
  const radius = st.sized ? sizeOf : st.pointRadius;
  const sortKey = st.sized ? ["-", 0, ["coalesce", ["get", "__rumb_size"], 0]] : null;
  // A sized polygon layer adds a point at each area's centre (properties.__rumb_centroid).
  const centroid = ["==", ["get", "__rumb_centroid"], true];
  const bubbles = st.sized && kind === "polygon" && !tiled;
  // The zoom range applies to every MapLibre layer of the rumb layer (labels keep their own floor).
  const range = (spec) => {
    const min = Math.max(spec.minzoom ?? 0, st.minZoom ?? 0),
      max = Math.min(spec.maxzoom ?? 24, st.maxZoom ?? 24);
    return { ...(min > 0 && { minzoom: min }), ...(max < 24 && { maxzoom: Math.max(max, min) }) };
  };
  const add = (suffix, band, interactive, spec) =>
    out.push({ id: source + "-" + suffix, band, interactive, spec: { id: source + "-" + suffix, source, ...layerOf, ...spec, ...range(spec) } });
  if (kind === "raster") {
    // Opacity is the reader's own (fully opaque by default), not the fills' default.
    add("raster", style.basemap ? "basemap" : "area", false, {
      type: "raster",
      paint: { "raster-opacity": style.fillOpacity ?? 1, "raster-fade-duration": 0 },
    });
    return out;
  }
  if (tiled) {
    add("fill", "area", true, { type: "fill", paint: { "fill-color": color, "fill-opacity": fade(st.fillOpacity) } });
    add("outline", "area", false, {
      type: "line",
      ...outlineLayout,
      paint: {
        "line-color": st.outlineColor || colors.outline,
        "line-opacity": fade(outlineOpacity, 0.3),
        "line-width": st.outlineWidth == null ? zoomed([5, 0.2, 8, 0.6, 11, 1.2]) : st.outlineWidth,
        ...dashed,
      },
    });
    // Filters cannot read feature-state, so the hatch shows where the state says.
    if (st.hatch)
      add("hatch", "area", false, {
        type: "fill",
        paint: { "fill-pattern": "rumb-hatch", "fill-opacity": ["case", state("unreliable"), fade(0.9), 0] },
      });
    // The selection, drawn from the tiles (the features have no geometry of their own).
    add("neighbor", "point", false, {
      type: "line",
      paint: { "line-color": colors.neighbor, "line-width": 2, "line-dasharray": [2, 1], "line-opacity": ["case", state("neighbor"), 1, 0] },
    });
    add("selected", "point", false, {
      type: "line",
      paint: { "line-color": colors.selected, "line-width": 3.3, "line-opacity": ["case", state("selected"), 1, 0] },
    });
    return out;
  }
  if (kind === "polygon" || mixed) {
    add("fill", "area", true, {
      type: "fill",
      ...(mixed && { filter: is("Polygon") }),
      // Under sized circles the areas fade, so the circles read.
      paint: { "fill-color": color, "fill-opacity": fade(bubbles ? st.fillOpacity * 0.3 : st.fillOpacity) },
    });
    add("outline", "area", false, {
      type: "line",
      ...(mixed && { filter: is("Polygon") }),
      ...outlineLayout,
      paint: {
        "line-color": st.outlineColor || colors.outline,
        "line-opacity": fade(outlineOpacity, 0.3),
        "line-width": st.outlineWidth == null ? zoomed([4, 0.35, 7, 0.75, 11, 1.4]) : st.outlineWidth,
        ...dashed,
      },
    });
  }
  if ((kind === "polygon" || mixed) && st.hatch)
    add("hatch", "area", false, {
      type: "fill",
      filter: ["all", is("Polygon"), ["==", ["get", "__rumb_unreliable"], true]],
      paint: { "fill-pattern": "rumb-hatch", "fill-opacity": fade(0.9) },
    });
  if (bubbles)
    add("bubble", "point", false, {
      type: "circle",
      filter: centroid,
      layout: { "circle-sort-key": sortKey },
      paint: {
        "circle-radius": sizeOf,
        "circle-color": color,
        "circle-opacity": fade(st.pointOpacity * 0.9),
        "circle-stroke-color": pointStroke,
        "circle-stroke-width": st.pointStrokeWidth,
        "circle-stroke-opacity": fade(st.pointOpacity),
      },
    });
  // Lines drawn as arcs (flows) are deck.gl's too.
  if (kind === "line" && st.render === "arcs") return out;
  if (kind === "line" || mixed)
    add("line", "area", true, {
      type: "line",
      ...(mixed && { filter: is("LineString") }),
      layout: { "line-join": "round", "line-cap": st.dash === "dot" || st.dash === "dashdot" ? "round" : st.cap },
      paint: { "line-color": color, "line-width": st.lineWidth, "line-opacity": fade(st.pointOpacity), ...dashed },
    });
  // Hexagons and heatmaps are drawn by deck.gl (map/point-looks.js); the points themselves are not.
  if (kind === "point" && st.render !== "points") return out;
  if (kind === "point" || mixed) {
    const filter = mixed ? { filter: is("Point") } : {};
    if (st.shape === "circle" || !st.shape)
      add("point", "point", true, {
        type: "circle",
        ...filter,
        ...(sortKey && { layout: { "circle-sort-key": sortKey } }),
        paint: {
          "circle-radius": radius,
          "circle-color": color,
          "circle-opacity": fade(st.pointOpacity),
          "circle-stroke-color": pointStroke,
          "circle-stroke-width": st.pointStrokeWidth,
          "circle-stroke-opacity": fade(st.pointOpacity),
        },
      });
    else
      // A different id from the circle layer: MapLibre keeps per-id symbol state,
      // so a layer id must never change type.
      add("shape", "point", true, {
        type: "symbol",
        ...filter,
        layout: {
          "icon-image": "rumb-shape-" + st.shape,
          "icon-size": st.sized ? ["/", sizeOf, SHAPE_HALF] : st.pointRadius / SHAPE_HALF,
          ...(sortKey && { "symbol-sort-key": sortKey }),
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
          ...(st.rotation && { "icon-rotate": st.rotation }),
        },
        paint: {
          "icon-color": color,
          "icon-opacity": fade(st.pointOpacity),
          "icon-halo-color": pointStroke,
          "icon-halo-width": st.pointStrokeWidth,
        },
      });
  }
  if (st.label || st.labelStyle?.text) {
    const label = labelSpec(st.label, st.labelStyle || {}, kind, colors, fade(1, 0.3));
    // Areas are labelled once, not again at their circles.
    if (bubbles) label.filter = label.filter ? ["all", label.filter, ["!", centroid]] : ["!", centroid];
    add("label", "label", false, { type: "symbol", ...label });
  }
  return out;
}

/** A signature of a layer's MapLibre layers: ids and types; when it changes they are rebuilt. */
export const specShape = (specs) => specs.map((s) => s.id + ":" + s.spec.type).join(",");

/** The kind a GeoJSON feature collection needs: one geometry family, or "mixed". */
export function kindOf(features) {
  const kinds = new Set();
  for (const f of features) {
    const t = f.geometry?.type || "";
    kinds.add(t.includes("Polygon") ? "polygon" : t.includes("Line") ? "line" : t.includes("Point") ? "point" : "mixed");
    if (kinds.size > 1) return "mixed";
  }
  return [...kinds][0] || "mixed";
}

/**
 * MapLibre layer ids in draw order for a stack (bottom to top), band by band.
 * specsOf(id) returns that layer's specs.
 */
export function orderMapLayers(ids, specsOf) {
  const bands = { basemap: [], area: [], point: [], label: [] };
  for (const id of ids) for (const s of specsOf(id)) bands[s.band].push(s.id);
  return [...bands.basemap, ...bands.area, ...bands.point, ...bands.label];
}
