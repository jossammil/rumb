// deck.gl, drawn inside MapLibre's own WebGL context (interleaved), for the
// looks MapLibre has no layer for: hexagon bins (flat or as 3D columns), a
// point heatmap and flow arcs. This file is its own bundle,
// vendor/deck-<hash>/deck.js (scripts/build.mjs), loaded the first time a
// layer asks for one of these looks; nothing else imports deck.gl.
//
// The app hands it plain descriptions (map.js setDeck), already classed and
// colored, so the legend, popups and PNG export agree with what deck draws:
//   { kind: "hexagons", id, beforeId, data: [{ polygon, color, elevation }], extruded, opacity }
//   { kind: "heatmap",  id, beforeId, data: [[lon, lat]], radius (px), colors: [[r, g, b]] }
//   { kind: "arcs",     id, beforeId, data: [{ source, target, color, targetColor, width }], height, tilt, opacity, pickable }
// MapLibre 6 needs @deck.gl/maplibre's overlay: @deck.gl/mapbox's reads a
// map.transform that MapLibre 6 no longer has.
import { MapLibreOverlay } from "@deck.gl/maplibre";
import { ArcLayer, SolidPolygonLayer } from "@deck.gl/layers";
import { HeatmapLayer } from "@deck.gl/aggregation-layers";

function toLayer(d) {
  const common = { id: d.id, beforeId: d.beforeId, data: d.data };
  if (d.kind === "hexagons")
    return new SolidPolygonLayer({
      ...common,
      getPolygon: (x) => x.polygon,
      getFillColor: (x) => x.color,
      getElevation: (x) => x.elevation || 0,
      extruded: !!d.extruded,
      opacity: d.opacity ?? 0.85,
      material: d.extruded ? { ambient: 0.55, diffuse: 0.5, shininess: 8 } : false,
      pickable: true,
    });
  if (d.kind === "heatmap")
    return new HeatmapLayer({
      ...common,
      getPosition: (x) => x,
      getWeight: 1,
      radiusPixels: d.radius ?? 30,
      colorRange: d.colors,
      intensity: 1,
      threshold: 0.04,
      aggregation: "SUM",
    });
  if (d.kind === "arcs")
    return new ArcLayer({
      ...common,
      getSourcePosition: (x) => x.source,
      getTargetPosition: (x) => x.target,
      getSourceColor: (x) => x.color,
      getTargetColor: (x) => x.targetColor || x.color,
      getWidth: (x) => x.width ?? 1,
      // 0 draws straight lines on the ground (neighbor links); 1 is deck's arc.
      getHeight: d.height ?? 1,
      // 90 lays the arc on the ground as a curve (flows), bending to the right of its direction.
      getTilt: d.tilt ?? 0,
      widthUnits: "pixels",
      widthMinPixels: 0.5,
      opacity: d.opacity ?? 0.8,
      greatCircle: false,
      pickable: d.pickable !== false,
    });
  throw new Error("Unknown deck layer kind: " + d.kind);
}

/** createDeck(map) → { setLayers(descriptions), pick(x, y), remove() } */
export function createDeck(map) {
  const overlay = new MapLibreOverlay({ interleaved: true, layers: [] });
  map.addControl(overlay);
  return {
    setLayers(list) {
      overlay.setProps({ layers: list.map(toLayer) });
    },
    /** The object drawn at a screen point: { layer (deck id), object }, or null. */
    pick(x, y) {
      const info = overlay.pickObject({ x, y, radius: 2 });
      return info?.object ? { layer: info.layer.id, object: info.object } : null;
    },
    remove() {
      map.removeControl(overlay);
    },
  };
}
