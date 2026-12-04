// A layer's look, as a stack entry stores it (entry.style): the reader's
// choices for color, opacity, size, shape, outlines, sizes by a field, how
// points and lines draw, hatching and the zoom range. normalizeLook keeps the
// known keys in range, for share links (core/share.js) and saved styles
// (map/styles.js). Pure.

import { CAPS, DASHES } from "./layer-specs.js";
import { SIZE_LIMITS, SIZE_SCALES } from "./proportional.js";
import { SHAPES } from "./shapes.js";

export const LOOK_KEYS = [
  "color", "opacity", "size", "shape", "rotation", "outline", "outlineColor", "outlineOpacity", "dash", "cap", "hatch",
  "sizeField", "sizeMin", "sizeMax", "sizeScale",
  "render", "hexMiles", "extrude", "height", "heatRadius", "minZoom", "maxZoom",
];

const num = (v, lo, hi) => (Number.isFinite(v) && v >= lo && v <= hi ? v : undefined);
const str = (v, max = 120) => (typeof v === "string" && v && v.length <= max ? v : undefined);
const color = (v) => (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v : undefined);
const oneOf = (v, list, fallback) => (list.includes(v) && v !== fallback ? v : undefined);

/** A look with only known keys, each in range; defaults are left out. */
export function normalizeLook(st) {
  if (!st || typeof st !== "object") return {};
  const look = {
    color: color(st.color),
    opacity: num(st.opacity, 0.05, 1),
    size: num(st.size, 1, 15),
    shape: oneOf(st.shape, SHAPES),
    rotation: num(st.rotation, 0, 359),
    outline: num(st.outline, 0, 5),
    outlineColor: color(st.outlineColor),
    outlineOpacity: num(st.outlineOpacity, 0, 1),
    dash: oneOf(st.dash, Object.keys(DASHES), "solid"),
    cap: oneOf(st.cap, CAPS, "round"),
    sizeField: str(st.sizeField),
    sizeMin: num(st.sizeMin, SIZE_LIMITS.min, SIZE_LIMITS.max),
    sizeMax: num(st.sizeMax, SIZE_LIMITS.min, SIZE_LIMITS.max),
    sizeScale: oneOf(st.sizeScale, Object.keys(SIZE_SCALES), "area"),
    hatch: st.hatch === true ? true : undefined,
    render: oneOf(st.render, ["hexbin", "heatmap", "arcs"]),
    hexMiles: num(st.hexMiles, 0.5, 50),
    extrude: st.extrude === true ? true : undefined,
    height: num(st.height, 1, 10),
    heatRadius: num(st.heatRadius, 5, 100),
    minZoom: num(st.minZoom, 0, 22),
    maxZoom: num(st.maxZoom, 0, 22),
  };
  for (const k of Object.keys(look)) if (look[k] === undefined) delete look[k];
  return look;
}
