// Layers drawn by deck.gl (map/deck.js) instead of MapLibre: point layers as
// hexagon bins (flat or 3D columns) or a heatmap, and line layers (flows) as
// arcs from each line's start to its end. Each look gives deck.gl
// descriptions and what the legend needs. Hexagon counts are classed and
// colored like any measure (map/classify.js), and arcs keep their features'
// colors, so the legend, popups and PNG export agree with the map. Pure.
import { classify, classOf, ramp } from "./classify.js";
import { HEX_MILES, hexbin, rgb } from "./hexbin.js";
import { ANCHORS } from "./layer-specs.js";

/** How a point layer can be drawn (the look's `render`). */
export const RENDERS = ["points", "hexbin", "heatmap"];
/** How a line layer can be drawn. */
export const LINE_RENDERS = ["lines", "arcs"];
export const HEAT_RADIUS = { min: 5, max: 100, default: 30 }; // screen pixels
export const COLUMN_HEIGHT = { min: 1, max: 10, default: 3 };

const METERS_PER_MILE = 1609.344;

/** The render a stack entry's look asks for, for a layer of `kind`: "points" or "lines" by default. */
export const renderOf = (look, kind) =>
  kind === "point" && RENDERS.includes(look?.render)
    ? look.render
    : kind === "line"
      ? LINE_RENDERS.includes(look?.render)
        ? look.render
        : "lines"
      : "points";

/** Whether a look draws 3D columns (and so wants the map tilted). */
export const isExtruded = (look, kind) => renderOf(look, kind) === "hexbin" && !!look?.extrude;

/**
 * deck.gl descriptions and a legend for a point layer's look, or null when
 * the layer draws as points. `features` carry __rumb_id (and __rumb_out for
 * what a filter dims, which is left out); `view` gives the palette,
 * classification and class count.
 */
export function pointLook(id, features, look = {}, view = {}) {
  const render = renderOf(look, "point");
  if (render === "points") return null;
  const points = [];
  for (const f of features)
    if (f.geometry?.type === "Point" && f.properties?.__rumb_out !== true)
      points.push({ id: String(f.properties?.__rumb_id), position: f.geometry.coordinates });
  if (render === "heatmap") {
    const colors = ramp(view.palette, 6);
    return {
      render,
      descriptions: [
        {
          kind: "heatmap",
          id: "deck-" + id + "-heat",
          beforeId: ANCHORS.area,
          data: points.map((p) => p.position),
          radius: clamp(look.heatRadius, HEAT_RADIUS),
          colors: colors.map(rgb),
        },
      ],
      legend: { render, colors, points: points.length },
    };
  }
  const miles = clamp(look.hexMiles, HEX_MILES);
  const { bins } = hexbin(points, miles);
  const counts = bins.map((b) => b.count);
  const method = !view.classification || view.classification === "manual" ? "quantile" : view.classification;
  const cuts = counts.length ? classify(counts, view.count || 5, method) : [];
  const colors = ramp(view.palette, cuts.length + 1);
  const max = counts.reduce((m, c) => Math.max(m, c), 0);
  const extruded = !!look.extrude;
  // The tallest column is `height` hexagon radii tall, twice over.
  const tallest = clamp(look.height, COLUMN_HEIGHT) * 2 * miles * METERS_PER_MILE;
  const data = bins.map((b) => ({
    polygon: b.polygon,
    color: rgb(colors[classOf(b.count, cuts)]),
    elevation: extruded && max ? (b.count / max) * tallest : 0,
    count: b.count,
    ids: b.ids,
    center: b.center,
  }));
  return {
    render,
    descriptions: [
      {
        kind: "hexagons",
        id: "deck-" + id + "-hex",
        // Columns draw over the roads, which would otherwise cut across their sides.
        beforeId: extruded ? ANCHORS.point : ANCHORS.area,
        data,
        extruded,
        opacity: look.opacity ?? 0.85,
      },
    ],
    legend: { render, cuts, colors, miles, extents: counts.length ? [Math.min(...counts), max] : null, bins: bins.length },
  };
}

function clamp(value, { min, max, default: fallback }) {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

/**
 * Arcs for a line layer drawn as arcs (flows): one per LineString, from its
 * first point to its last, in the feature's color (__rumb_color). They lie on
 * the ground as curves, so a flat map shows them whole and a flow each way
 * between two places bends apart, and they fade in toward the destination.
 * With a measure, width grows with the square root of the value, up to 8 px;
 * otherwise it is the look's size. A flow without a value is drawn thinnest. Returns { descriptions, legend } or null.
 */
export function lineLook(id, features, look = {}, view = {}) {
  if (renderOf(look, "line") !== "arcs") return null;
  const measure = view.category ? null : view.measure;
  const lines = features.filter((f) => f.geometry?.type === "LineString" && f.geometry.coordinates.length > 1 && f.properties?.__rumb_out !== true);
  const values = measure ? lines.map((f) => (f.properties?.[measure] == null || f.properties[measure] === "" ? NaN : Number(f.properties[measure]))) : [];
  const top = values.reduce((m, v) => (Number.isFinite(v) && v > m ? v : m), 0);
  const base = Number.isFinite(look.size) ? Math.min(15, Math.max(1, look.size)) / 2 : 1.5;
  const data = lines.map((f, i) => {
    const c = f.geometry.coordinates,
      v = values[i];
    const color = rgb(f.properties.__rumb_color);
    return {
      source: c[0],
      target: c[c.length - 1],
      color: [...color, 90],
      targetColor: [...color, 255],
      // Widths by a measure; a flow without a value is drawn thinnest.
      width: measure && top > 0 ? (Number.isFinite(v) ? 0.75 + 7.25 * Math.sqrt(Math.max(0, v) / top) : 0.75) : base,
      id: String(f.properties.__rumb_id),
    };
  });
  return {
    render: "arcs",
    descriptions: [{ kind: "arcs", id: "deck-" + id + "-arcs", beforeId: ANCHORS.point, data, height: 0.5, tilt: 90, opacity: look.opacity ?? 0.85 }],
    legend: { render: "arcs", count: data.length, widthBy: measure || null },
  };
}
