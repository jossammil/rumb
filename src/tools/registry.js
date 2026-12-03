// The processing toolbox: every tool by name, with the inputs its form asks
// for. A tool either builds SQL (tools/vector.js, run by tools/run.js into a
// new layer), runs in the page (`run`), or opens one of rumb's own panels and
// dialogs (`command`, or `method` for the spatial analyses). Pure: the panel
// (panels/toolbox.js) draws the forms and tools/run.js runs them.
import * as vector from "./vector.js";
import { METHODS } from "../stats/methods.js";

export const GROUPS = [
  "Vector overlay",
  "Vector geometry",
  "Vector selection and joins",
  "Vector creation",
  "Vector table",
  "Raster analysis",
  "Spatial statistics",
  "Rates, density and access",
  "Filters",
  "Import and export",
];

const DISTANCE_UNITS = Object.entries(vector.UNITS).map(([value, u]) => [value, u.label]);
const anyLayer = (name, label = "Input layer", geometry = null) => ({ name, kind: "layer", label, ...(geometry && { geometry }) });
const relation = (name, label) => ({
  name,
  kind: "enum",
  label,
  options: [
    ["intersects", "intersect"],
    ["within", "are within"],
    ["contains", "contain"],
    ["touches", "touch"],
    ["near", "are within a distance of"],
    ["disjoint", "do not intersect"],
  ],
  default: "intersects",
});
const SELECT_MODE = {
  name: "mode",
  kind: "enum",
  label: "Selection",
  options: [
    ["new", "Create a new selection"],
    ["add", "Add to the selection"],
    ["remove", "Remove from the selection"],
    ["within", "Select within the selection"],
  ],
  default: "new",
};
const nearDistance = { name: "distance", kind: "distance", label: "Distance", default: { value: 1, unit: "mi" }, when: (p) => p.predicate === "near" };

/** `name(p)` names the new layer; `p` holds the form's values (layers by name). */
const VECTOR_TOOLS = [
  {
    id: "buffer",
    label: "Buffer",
    group: "Vector geometry",
    help: "Areas within a distance of each feature, measured in the region's projection. Dissolve merges overlapping buffers into one.",
    inputs: [
      anyLayer("layer"),
      { name: "distance", kind: "distance", label: "Distance", default: { value: 1, unit: "mi" } },
      { name: "segments", kind: "number", label: "Segments per quarter circle", default: 8, min: 1, max: 64, step: 1 },
      { name: "dissolve", kind: "boolean", label: "Dissolve the result into one area", default: false },
    ],
    name: (p) => p.layer.name + " buffer " + p.distance.value + " " + p.distance.unit,
    sql: vector.buffer,
  },
  {
    id: "clip",
    label: "Clip",
    group: "Vector overlay",
    help: "The parts of the input's features inside the overlay layer's areas, with the input's fields.",
    inputs: [anyLayer("layer"), anyLayer("overlay", "Overlay (clip to)", ["polygon"])],
    name: (p) => p.layer.name + " clipped to " + p.overlay.name,
    sql: vector.clip,
  },
  {
    id: "intersection",
    label: "Intersection",
    group: "Vector overlay",
    help: "Where features of the two layers overlap, one piece for each overlapping pair, with the fields of both.",
    inputs: [anyLayer("layer"), anyLayer("overlay", "Overlay layer")],
    name: (p) => p.layer.name + " ∩ " + p.overlay.name,
    sql: vector.intersection,
  },
  {
    id: "difference",
    label: "Difference",
    group: "Vector overlay",
    help: "The parts of the input's features outside the overlay layer's areas.",
    inputs: [anyLayer("layer"), anyLayer("overlay", "Overlay (remove)", ["polygon"])],
    name: (p) => p.layer.name + " minus " + p.overlay.name,
    sql: vector.difference,
  },
  {
    id: "union",
    label: "Union",
    group: "Vector overlay",
    help: "Both layers cut into pieces: where they overlap (fields of both) and where each stands alone (its own fields).",
    inputs: [anyLayer("layer", "Input layer", ["polygon"]), anyLayer("overlay", "Overlay layer", ["polygon"])],
    name: (p) => p.layer.name + " ∪ " + p.overlay.name,
    sql: vector.union,
  },
  {
    id: "dissolve",
    label: "Dissolve",
    group: "Vector overlay",
    help: "Merges features into one, or into one per value of a field, with a count of the features merged.",
    inputs: [anyLayer("layer"), { name: "field", kind: "field", of: "layer", label: "Dissolve by field", optional: true }],
    name: (p) => p.layer.name + " dissolved" + (p.field ? " by " + p.field : ""),
    sql: vector.dissolve,
  },
  {
    id: "merge",
    label: "Merge layers",
    group: "Vector overlay",
    help: "Several layers stacked into one, with each feature's layer in source_layer. Fields with the same name share a column.",
    inputs: [{ name: "layers", kind: "layers", label: "Layers to merge" }],
    name: (p) => "Merged: " + p.layers.map((l) => l.name).join(", "),
    sql: vector.merge,
  },
  {
    id: "centroids",
    label: "Centroids",
    group: "Vector geometry",
    help: "A point at each feature's center. A point on surface is always inside its polygon, which a centroid of a curved shape may not be.",
    inputs: [anyLayer("layer"), { name: "inside", kind: "boolean", label: "Point on surface (always inside)", default: false }],
    name: (p) => p.layer.name + (p.inside ? " points on surface" : " centroids"),
    sql: vector.centroids,
  },
  {
    id: "convex-hull",
    label: "Convex hull",
    group: "Vector geometry",
    help: "The smallest convex shape around each feature, or around the whole layer.",
    inputs: [anyLayer("layer"), { name: "whole", kind: "boolean", label: "One hull around the whole layer", default: false }],
    name: (p) => p.layer.name + " convex hull",
    sql: vector.convexHull,
  },
  {
    id: "bounding-boxes",
    label: "Bounding boxes",
    group: "Vector geometry",
    help: "The longitude–latitude box around each feature, or around the whole layer.",
    inputs: [anyLayer("layer"), { name: "whole", kind: "boolean", label: "One box around the whole layer", default: false }],
    name: (p) => p.layer.name + " bounding boxes",
    sql: vector.boundingBoxes,
  },
  {
    id: "simplify",
    label: "Simplify",
    group: "Vector geometry",
    help: "Fewer vertices, keeping shapes within the tolerance of the original and polygons valid.",
    inputs: [anyLayer("layer", "Input layer", ["polygon", "line"]), { name: "tolerance", kind: "distance", label: "Tolerance", default: { value: 100, unit: "m" } }],
    name: (p) => p.layer.name + " simplified",
    sql: vector.simplify,
  },
  {
    id: "singleparts",
    label: "Multipart to singleparts",
    group: "Vector geometry",
    help: "Each part of a multipart feature becomes a feature of its own, with the same fields.",
    inputs: [anyLayer("layer")],
    name: (p) => p.layer.name + " singleparts",
    sql: vector.singleparts,
  },
  {
    id: "fix-geometries",
    label: "Fix geometries",
    group: "Vector geometry",
    help: "Repairs invalid shapes (self-intersections, bad rings) with GEOS's make-valid.",
    inputs: [anyLayer("layer")],
    name: (p) => p.layer.name + " fixed",
    sql: vector.fixGeometries,
  },
  {
    id: "spatial-join",
    label: "Join attributes by location",
    group: "Vector selection and joins",
    help: "Adds the fields of features in another layer that meet each feature: the first match, a count or total over all matches, or the nearest feature and its distance.",
    inputs: [
      anyLayer("layer", "Join to (target)"),
      anyLayer("join", "Join from"),
      {
        name: "predicate",
        kind: "enum",
        label: "Where features",
        options: [
          ["intersects", "intersect"],
          ["within", "are within"],
          ["contains", "contain"],
          ["near", "are within a distance of"],
          ["nearest", "nearest (one each)"],
        ],
        default: "intersects",
      },
      { name: "distance", kind: "distance", label: "Distance", default: { value: 1, unit: "mi" }, when: (p) => p.predicate === "near" || p.predicate === "nearest" },
      {
        name: "how",
        kind: "enum",
        label: "Keep",
        options: [
          ["first", "the first match's fields"],
          ["count", "a count of matches"],
          ["sum", "the sum of a field"],
          ["mean", "the mean of a field"],
          ["min", "the minimum of a field"],
          ["max", "the maximum of a field"],
        ],
        default: "first",
        when: (p) => p.predicate !== "nearest",
      },
      { name: "field", kind: "field", of: "join", numeric: true, label: "Field", when: (p) => p.predicate !== "nearest" && !["first", "count"].includes(p.how) },
    ],
    name: (p) => p.layer.name + " joined with " + p.join.name,
    sql: vector.spatialJoin,
  },
  {
    id: "attribute-join",
    label: "Join attributes by field value",
    group: "Vector selection and joins",
    help: "Adds a table's or layer's fields where a key field matches (the first match for each feature). Keys match as trimmed text.",
    inputs: [
      anyLayer("layer", "Join to (target)"),
      { name: "key", kind: "field", of: "layer", label: "Key field" },
      { name: "table", kind: "table", label: "Table or layer to join" },
      { name: "tableKey", kind: "field", of: "table", label: "Its key field" },
    ],
    name: (p) => p.layer.name + " joined with " + p.table.name,
    sql: vector.attributeJoin,
  },
  {
    id: "extract-expression",
    label: "Extract by expression",
    group: "Vector selection and joins",
    help: 'Features where a condition holds, written as a SQL WHERE clause on the layer\'s fields, such as "population" > 1000 AND "county" = \'Hinds\'.',
    inputs: [anyLayer("layer"), { name: "expression", kind: "expression", of: "layer", label: "Condition" }],
    name: (p) => p.layer.name + " where " + p.expression,
    sql: vector.extractByExpression,
  },
  {
    id: "extract-location",
    label: "Extract by location",
    group: "Vector selection and joins",
    help: "Features that meet (or do not meet) any feature of another layer.",
    inputs: [anyLayer("layer", "Extract from"), relation("predicate", "Where features"), nearDistance, anyLayer("overlay", "Features of")],
    name: (p) => p.layer.name + " by location",
    sql: vector.extractByLocation,
  },
  {
    id: "select-expression",
    label: "Select by expression",
    group: "Vector selection and joins",
    help: 'Selects the features where a condition holds, written as a SQL WHERE clause, such as "poverty_pct" > 30. The layer becomes the current layer.',
    inputs: [{ ...anyLayer("layer", "Select from"), whole: true }, { name: "expression", kind: "expression", of: "layer", label: "Condition" }, SELECT_MODE],
    select: true,
    sql: vector.selectByExpression,
  },
  {
    id: "select-location",
    label: "Select by location",
    group: "Vector selection and joins",
    help: "Selects the features that meet (or do not meet) any feature of another layer. The layer becomes the current layer.",
    inputs: [{ ...anyLayer("layer", "Select from"), whole: true }, relation("predicate", "Where features"), nearDistance, anyLayer("overlay", "Features of"), SELECT_MODE],
    select: true,
    sql: vector.selectByLocation,
  },
  {
    id: "grid",
    label: "Create grid",
    group: "Vector creation",
    help: "Square or hexagonal cells over a layer's extent, kept where they touch it. Size is a square's side or a hexagon's width.",
    inputs: [
      anyLayer("layer", "Cover the extent of"),
      { name: "shape", kind: "enum", label: "Cell shape", options: [["square", "Squares"], ["hexagon", "Hexagons"]], default: "hexagon" },
      { name: "size", kind: "distance", label: "Cell size", default: { value: 5, unit: "mi" } },
      { name: "clip", kind: "boolean", label: "Only cells that touch the layer", default: true },
    ],
    name: (p) => p.size.value + " " + p.size.unit + " " + (p.shape === "hexagon" ? "hexagons" : "squares") + " over " + p.layer.name,
    sql: vector.grid,
  },
  {
    id: "random-points",
    label: "Random points in polygons",
    group: "Vector creation",
    help: "Points scattered evenly over a polygon layer's area. The same seed gives the same points.",
    inputs: [
      anyLayer("layer", "Inside", ["polygon"]),
      { name: "count", kind: "number", label: "Number of points", default: 100, min: 1, max: 50000, step: 1 },
      { name: "seed", kind: "number", label: "Seed", default: 1, min: 0, step: 1 },
    ],
    name: (p) => p.count + " random points in " + p.layer.name,
    prepare: "extent",
    sql: vector.randomPoints,
  },
  {
    id: "voronoi",
    label: "Voronoi polygons",
    group: "Vector creation",
    help: "The area closer to each point than to any other, with the point's fields, inside the points' hull grown by a tenth.",
    inputs: [anyLayer("layer", "Points", ["point"])],
    name: (p) => p.layer.name + " Voronoi",
    sql: vector.voronoi,
  },
  {
    id: "delaunay",
    label: "Delaunay triangulation",
    group: "Vector creation",
    help: "Triangles joining the points, none with another point inside its circle.",
    inputs: [anyLayer("layer", "Points", ["point"])],
    name: (p) => p.layer.name + " Delaunay",
    run: "delaunay",
  },
  {
    id: "field-calculator",
    label: "Field calculator",
    group: "Vector table",
    help: "A new field, or an existing one recomputed, from a DuckDB expression over the layer's fields. $area_sqmi, $length_mi, $x, $y and the like measure each feature in the region's projection. The result is a new layer; the original stays as it was.",
    inputs: [
      anyLayer("layer"),
      { name: "field", kind: "text", label: "Field name (new, or one to replace)" },
      { name: "type", kind: "enum", label: "Type", options: Object.entries(vector.FIELD_TYPES).map(([v, t]) => [v, t.label]), default: "auto" },
      { name: "expression", kind: "expression", of: "layer", label: "Expression", helpers: true },
    ],
    name: (p) => p.layer.name + " with " + p.field,
    sql: vector.fieldCalculator,
  },
  {
    id: "geometry-fields",
    label: "Add geometry fields",
    group: "Vector table",
    help: "Area and perimeter of polygons, length of lines, or the coordinates of points (longitude and latitude, and x and y in the region's projection).",
    inputs: [
      anyLayer("layer"),
      { name: "areaUnit", kind: "enum", label: "Area in", options: Object.entries(vector.AREA_UNITS).map(([v, u]) => [v, u.label]), default: "sqmi" },
      { name: "lengthUnit", kind: "enum", label: "Length in", options: DISTANCE_UNITS, default: "mi" },
    ],
    name: (p) => p.layer.name + " with geometry fields",
    sql: (p, ctx) => vector.geometryFields({ ...p, kind: p.layer.geometry }, ctx),
  },
];

/** rumb's own tools, opened from the toolbox. */
// Raster tools run in the raster worker (raster/worker.js), not DuckDB: `raster`
// names which, and tools/run.js adds the results to the zones or points.
const rasterInput = { name: "raster", kind: "raster", label: "Raster layer" };
const RASTER_TOOLS = [
  {
    id: "zonal-stats",
    label: "Zonal statistics",
    group: "Raster analysis",
    help: "For each area, the count, sum, mean, minimum, maximum and standard deviation of a raster band over the cells whose centres fall inside it (nodata cells left out).",
    inputs: [
      rasterInput,
      anyLayer("layer", "Zones", ["polygon"]),
      { name: "band", kind: "number", label: "Band", default: 1, min: 1, step: 1 },
      { name: "prefix", kind: "text", label: "Field name prefix", default: "z_", optional: true },
    ],
    name: (p) => p.layer.name + " · " + p.raster.name + " statistics",
    raster: "zonal",
  },
  {
    id: "sample-raster",
    label: "Sample raster values at points",
    group: "Raster analysis",
    help: "Adds each band's value at every point (the cell the point falls in; empty off the raster or at nodata).",
    inputs: [rasterInput, anyLayer("layer", "Points", ["point"]), { name: "prefix", kind: "text", label: "Field name prefix", default: "", optional: true }],
    name: (p) => p.layer.name + " · " + p.raster.name + " values",
    raster: "sample",
  },
];

/** The fields a raster tool adds: zonal statistics, or one per band when sampling. */
export function rasterFields(tool, prefix, bands) {
  prefix = String(prefix || "");
  if (tool.raster === "zonal") return ["count", "sum", "mean", "min", "max", "std"].map((k) => prefix + k);
  return Array.from({ length: bands }, (_, i) => prefix + (bands === 1 ? "value" : "band_" + (i + 1)));
}

const OWN_TOOLS = [
  ...Object.values(METHODS).map((m) => ({
    id: "method-" + m.id,
    label: m.label,
    group: "Spatial statistics",
    help: "Opens the Analysis panel with this method chosen.",
    method: m.id,
  })),
  { id: "smooth-rate", label: "Smooth a rate", group: "Rates, density and access", help: "Empirical Bayes, spatial EB and window rates, excess risk and exact Poisson limits.", command: "smooth-rate" },
  { id: "density", label: "Density surface (kernel density)", group: "Rates, density and access", help: "A point layer as a smooth surface of cells.", command: "density" },
  { id: "access", label: "Access to facilities", group: "Rates, density and access", help: "Nearest facility, facilities within a distance, and E2SFCA ratios.", command: "access" },
  { id: "flows", label: "Flows from an origin–destination table", group: "Rates, density and access", help: "Curved arcs from origins to destinations.", command: "flows" },
  { id: "count-points", label: "Count points in polygons", group: "Rates, density and access", help: "Counts the map's point layers in each area of the current layer.", command: "count-points" },
  { id: "filter-radius", label: "Filter by distance from a point", group: "Filters", help: "Keeps the current layer's features within a radius of a point you click.", command: "filter-radius" },
  { id: "filter-buffer", label: "Filter by distance from the selection", group: "Filters", help: "Keeps the features within a distance of the selected ones.", command: "filter-buffer" },
  { id: "filter-draw", label: "Filter by a drawn area", group: "Filters", help: "Keeps the features inside an area you draw.", command: "filter-draw" },
  { id: "export-data", label: "Export or reproject a layer", group: "Import and export", help: "Writes a layer as GeoPackage, Shapefile, KML, FlatGeobuf, GeoJSON, CSV or GeoParquet, in another coordinate system if you like.", command: "export-data" },
  { id: "import", label: "Import data files", group: "Import and export", help: "Adds files from this device as tables and layers.", command: "import" },
];

export const TOOLS = [...VECTOR_TOOLS, ...RASTER_TOOLS, ...OWN_TOOLS];
export const toolById = (id) => TOOLS.find((t) => t.id === id) || null;

/** A selection after a select tool found `found`: new, add, remove or within. */
export function combineSelection(current, found, mode = "new") {
  const now = new Set(current.map(String));
  const hits = found.map(String);
  if (mode === "add") return [...new Set([...now, ...hits])];
  if (mode === "remove") {
    const drop = new Set(hits);
    return [...now].filter((id) => !drop.has(id));
  }
  if (mode === "within") return hits.filter((id) => now.has(id));
  return [...new Set(hits)];
}

/** A tool's inputs that apply, given the form's values so far. */
export const activeInputs = (tool, values = {}) => (tool.inputs || []).filter((i) => !i.when || i.when(values));

/** Starting values for a tool's form. */
export function defaults(tool) {
  const out = {};
  for (const i of tool.inputs || []) {
    if (i.default !== undefined) out[i.name] = structuredClone(i.default);
    else if (i.kind === "boolean") out[i.name] = false;
    else if (i.kind === "layers") out[i.name] = [];
    else out[i.name] = "";
  }
  return out;
}

/**
 * Checks a form's values and resolves layer inputs with `find(id)` (which
 * returns { id, name, geometry, fields } or null). Returns the parameters a
 * builder takes, or throws a message for the reader.
 */
export function resolveParams(tool, values, find) {
  const out = {};
  const inputs = activeInputs(tool, values);
  for (const i of inputs) {
    const v = values[i.name];
    const missing = () => new Error("Fill in “" + i.label + "”.");
    switch (i.kind) {
      case "layer":
      case "table": {
        const l = v && find(v.id ?? v);
        if (!l) throw missing();
        if (i.geometry && !i.geometry.includes(l.geometry))
          throw new Error(l.name + " is a " + (l.geometry || "table") + " layer; " + i.label.toLowerCase() + " needs " + i.geometry.map((g) => g + "s").join(" or ") + ".");
        out[i.name] = { ...l, selected: !!v?.selected };
        break;
      }
      case "raster": {
        const l = v && find(v, "raster");
        if (!l) throw missing();
        out[i.name] = l;
        break;
      }
      case "layers": {
        const list = (Array.isArray(v) ? v : []).map((id) => find(id)).filter(Boolean);
        out[i.name] = list;
        break;
      }
      case "field":
        if (!v && !i.optional) throw missing();
        out[i.name] = v || "";
        break;
      case "number": {
        const n = Number(v);
        if (v === "" || !Number.isFinite(n)) throw new Error("Enter a number for " + i.label.toLowerCase() + ".");
        if (i.min != null && n < i.min) throw new Error(i.label + " is at least " + i.min + ".");
        if (i.max != null && n > i.max) throw new Error(i.label + " is at most " + i.max.toLocaleString("en-US") + ".");
        out[i.name] = n;
        break;
      }
      case "distance": {
        const n = Number(v?.value);
        if (!Number.isFinite(n) || n <= 0) throw new Error("Enter a distance above zero for " + i.label.toLowerCase() + ".");
        if (!vector.UNITS[v.unit]) throw new Error("Choose a unit for " + i.label.toLowerCase() + ".");
        out[i.name] = { value: n, unit: v.unit };
        break;
      }
      case "enum":
        if (!i.options.some(([o]) => o === v)) throw missing();
        out[i.name] = v;
        break;
      case "boolean":
        out[i.name] = !!v;
        break;
      default:
        if (!String(v ?? "").trim() && !i.optional) throw missing();
        out[i.name] = String(v ?? "").trim();
    }
  }
  return out;
}

/** What a run's form values say, for the history list: "Buffer · Fire stations, 1 mi". */
export function describeRun(tool, values, nameOf) {
  const parts = [];
  for (const i of activeInputs(tool, values)) {
    const v = values[i.name];
    if (i.kind === "layer" || i.kind === "table") parts.push((nameOf(v?.id ?? v) || "?") + (v?.selected ? " (selected)" : ""));
    else if (i.kind === "raster") parts.push(nameOf(v) || "?");
    else if (i.kind === "layers") parts.push((v || []).map(nameOf).join(" + "));
    else if (i.kind === "distance") parts.push(v.value + " " + v.unit);
    else if (i.kind === "boolean") v && parts.push(i.label.toLowerCase());
    else if (i.kind === "enum") parts.push(i.options.find(([o]) => o === v)?.[1] || v);
    else if (v !== "" && v != null) parts.push(String(v));
  }
  return tool.label + " · " + parts.filter(Boolean).join(", ");
}
