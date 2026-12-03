// The vector tools as DuckDB spatial SQL. Each builder takes its inputs as
// relations ({ rel, fields, name }): a view with the layer's fields, a
// `rumb_fid` text id and a `geom` in longitude and latitude, made by
// tools/run.js. It returns one SELECT whose `geom` is in longitude and
// latitude again. Distances, areas and simplification work in the region's
// projected system (metres), as the filters do (geo/filter-sql.js). Pure.
import { crsSQL } from "../geo/filter-sql.js";
import { ident, sqlString } from "../data/sql.js";

export const UNITS = {
  mi: { label: "miles", metres: 1609.344 },
  km: { label: "kilometres", metres: 1000 },
  m: { label: "metres", metres: 1 },
  ft: { label: "feet", metres: 0.3048 },
};
export const AREA_UNITS = {
  sqmi: { label: "square miles", sqm: 2589988.110336 },
  km2: { label: "square kilometres", sqm: 1e6 },
  acres: { label: "acres", sqm: 4046.8564224 },
  ha: { label: "hectares", sqm: 1e4 },
  m2: { label: "square metres", sqm: 1 },
};

/** A distance ({ value, unit }) in metres. */
export function metres(d) {
  const value = Number(d?.value),
    unit = UNITS[d?.unit];
  if (!unit || !Number.isFinite(value)) throw new Error("Enter a distance.");
  return value * unit.metres;
}
const num = (x) => {
  const n = Number(x);
  if (!Number.isFinite(n)) throw new Error("Not a number: " + x);
  return String(n);
};

/** Into and out of the region's projected system. */
export function projection(crs) {
  const target = crsSQL(crs);
  return {
    P: (expr) => `ST_Transform(${expr}, 'EPSG:4326', ${target}, always_xy := true)`,
    U: (expr) => `ST_Transform(${expr}, ${target}, 'EPSG:4326', always_xy := true)`,
  };
}

/** Every field of a relation but its id and geometry. */
const attrs = (alias) => `${alias}.* EXCLUDE (geom, rumb_fid)`;

/**
 * The second relation's fields, renamed when the first already has one by
 * that name (as name_2), so a join keeps both.
 */
export function joinedFields(alias, fields, taken, only = null) {
  const used = new Set(taken.map((f) => f.toLowerCase()));
  const out = [];
  for (const f of only || fields) {
    let name = f,
      n = 2;
    while (used.has(name.toLowerCase())) name = f + "_" + n++;
    used.add(name.toLowerCase());
    out.push(`${alias}.${ident(f)} AS ${ident(name)}`);
  }
  return out;
}

// Drops empty results (a clip that misses, a difference that removes all).
const nonEmpty = (sql) => `SELECT * FROM (${sql}) AS r WHERE geom IS NOT NULL AND NOT ST_IsEmpty(geom)`;

// ---- Geometry, one feature at a time --------------------------------------------

export function buffer({ layer, distance, dissolve = false, segments = 8 }, { crs }) {
  const { P, U } = projection(crs);
  const d = num(metres(distance));
  const segs = Math.max(1, Math.min(64, Math.round(Number(segments) || 8)));
  const shape = `ST_Buffer(${P("geom")}, ${d}, ${segs})`;
  if (dissolve) return `SELECT count(*) AS features, ${U(`ST_Union_Agg(${shape})`)} AS geom FROM ${layer.rel}`;
  return `SELECT ${attrs(layer.rel)}, ${U(shape)} AS geom FROM ${layer.rel}`;
}

export function centroids({ layer, inside = false }, { crs }) {
  const { P, U } = projection(crs);
  return `SELECT ${attrs(layer.rel)}, ${U(`${inside ? "ST_PointOnSurface" : "ST_Centroid"}(${P("geom")})`)} AS geom FROM ${layer.rel}`;
}

export function convexHull({ layer, whole = false }) {
  if (whole) return `SELECT count(*) AS features, ST_ConvexHull(ST_Collect(list(geom))) AS geom FROM ${layer.rel}`;
  return `SELECT ${attrs(layer.rel)}, ST_ConvexHull(geom) AS geom FROM ${layer.rel}`;
}

export function boundingBoxes({ layer, whole = false }) {
  if (whole) return `SELECT count(*) AS features, ST_Envelope(ST_Collect(list(geom))) AS geom FROM ${layer.rel}`;
  return `SELECT ${attrs(layer.rel)}, ST_Envelope(geom) AS geom FROM ${layer.rel}`;
}

export function simplify({ layer, tolerance }, { crs }) {
  const { P, U } = projection(crs);
  return nonEmpty(`SELECT ${attrs(layer.rel)}, ${U(`ST_SimplifyPreserveTopology(${P("geom")}, ${num(metres(tolerance))})`)} AS geom FROM ${layer.rel}`);
}

export function singleparts({ layer }) {
  return `SELECT * EXCLUDE (geom, rumb_fid, part), part.geom AS geom FROM (SELECT *, unnest(ST_Dump(geom)) AS part FROM ${layer.rel}) AS parts`;
}

export function fixGeometries({ layer }) {
  return nonEmpty(`SELECT ${attrs(layer.rel)}, ST_MakeValid(geom) AS geom FROM ${layer.rel}`);
}

/** Area, perimeter or length, and x/y, in the units asked for. */
export function geometryFields({ layer, kind, areaUnit = "sqmi", lengthUnit = "mi" }, { crs }) {
  const { P } = projection(crs);
  const cols = [];
  if (kind === "polygon") {
    const a = AREA_UNITS[areaUnit] || AREA_UNITS.sqmi;
    cols.push(`ST_Area(${P("geom")}) / ${a.sqm} AS ${ident("area_" + areaUnit)}`);
    cols.push(`ST_Perimeter(${P("geom")}) / ${UNITS[lengthUnit].metres} AS ${ident("perimeter_" + lengthUnit)}`);
  } else if (kind === "line") cols.push(`ST_Length(${P("geom")}) / ${UNITS[lengthUnit].metres} AS ${ident("length_" + lengthUnit)}`);
  else cols.push("ST_X(ST_Centroid(geom)) AS lon", "ST_Y(ST_Centroid(geom)) AS lat", `ST_X(${P("ST_Centroid(geom)")}) AS x`, `ST_Y(${P("ST_Centroid(geom)")}) AS y`);
  return `SELECT ${attrs(layer.rel)}, ${cols.join(", ")}, geom FROM ${layer.rel}`;
}

// ---- Overlay -------------------------------------------------------------------

const unionOf = (rel) => `(SELECT ST_Union_Agg(geom) AS geom FROM ${rel})`;

export function dissolve({ layer, field = "" }) {
  if (!field) return `SELECT count(*) AS features, ST_Union_Agg(geom) AS geom FROM ${layer.rel}`;
  const f = ident(field);
  return `SELECT ${f}, count(*) AS features, ST_Union_Agg(geom) AS geom FROM ${layer.rel} GROUP BY ${f}`;
}

export function clip({ layer, overlay }) {
  return nonEmpty(
    `SELECT ${attrs("a")}, CASE WHEN ST_Within(a.geom, m.geom) THEN a.geom ELSE ST_Intersection(a.geom, m.geom) END AS geom FROM ${layer.rel} AS a, ${unionOf(overlay.rel)} AS m WHERE ST_Intersects(a.geom, m.geom)`,
  );
}

export function difference({ layer, overlay }) {
  return nonEmpty(
    `SELECT ${attrs("a")}, CASE WHEN m.geom IS NULL OR NOT ST_Intersects(a.geom, m.geom) THEN a.geom ELSE ST_Difference(a.geom, m.geom) END AS geom FROM ${layer.rel} AS a, ${unionOf(overlay.rel)} AS m`,
  );
}

/** Each pair of overlapping features, with the fields of both. */
export function intersection({ layer, overlay }) {
  const b = joinedFields("b", overlay.fields, layer.fields);
  return nonEmpty(
    `SELECT ${[attrs("a"), ...b].join(", ")}, ST_Intersection(a.geom, b.geom) AS geom FROM ${layer.rel} AS a JOIN ${overlay.rel} AS b ON ST_Intersects(a.geom, b.geom)`,
  );
}

/** Where they overlap (fields of both), and where each stands alone (its own fields). */
export function union({ layer, overlay }) {
  const b = joinedFields("b", overlay.fields, layer.fields);
  const both = `SELECT ${[attrs("a"), ...b].join(", ")}, ST_Intersection(a.geom, b.geom) AS geom FROM ${layer.rel} AS a JOIN ${overlay.rel} AS b ON ST_Intersects(a.geom, b.geom)`;
  const onlyA = difference({ layer, overlay });
  const onlyB = `SELECT ${b.join(", ")}${b.length ? ", " : ""}CASE WHEN m.geom IS NULL OR NOT ST_Intersects(b.geom, m.geom) THEN b.geom ELSE ST_Difference(b.geom, m.geom) END AS geom FROM ${overlay.rel} AS b, ${unionOf(layer.rel)} AS m`;
  return nonEmpty(`${both} UNION ALL BY NAME ${onlyA} UNION ALL BY NAME ${onlyB}`);
}

/** Layers stacked into one, with the name of the layer each feature came from. */
export function merge({ layers }) {
  if (!layers?.length || layers.length < 2) throw new Error("Choose at least two layers to merge.");
  return layers.map((l) => `SELECT ${attrs(l.rel)}, ${sqlString(l.name)} AS source_layer, geom FROM ${l.rel}`).join(" UNION ALL BY NAME ");
}

// ---- Joins and extraction -------------------------------------------------------

export const PREDICATES = {
  intersects: { label: "intersect", sql: (a, b) => `ST_Intersects(${a}, ${b})` },
  within: { label: "are within", sql: (a, b) => `ST_Within(${a}, ${b})` },
  contains: { label: "contain", sql: (a, b) => `ST_Contains(${a}, ${b})` },
  touches: { label: "touch", sql: (a, b) => `ST_Touches(${a}, ${b})` },
  disjoint: { label: "are apart from", sql: (a, b) => `NOT ST_Intersects(${a}, ${b})` },
};

function predicateSQL(predicate, distance, crs) {
  if (predicate === "near") {
    const { P } = projection(crs);
    return (a, b) => `ST_DWithin(${P(a)}, ${P(b)}, ${num(metres(distance))})`;
  }
  const p = PREDICATES[predicate];
  if (!p) throw new Error("Unknown spatial relation " + predicate);
  return p.sql;
}

export const SUMMARIES = ["count", "sum", "mean", "min", "max"];

/**
 * Spatial join: each target feature with the join layer's features that
 * meet it. "first" keeps one match's fields; a summary counts or totals a
 * field over all matches; "nearest" takes the closest feature and its
 * distance.
 */
export function spatialJoin({ layer, join, predicate = "intersects", how = "first", field = "", distance = null }, { crs }) {
  if (predicate === "nearest") {
    const { P } = projection(crs);
    const b = joinedFields("b", join.fields, layer.fields);
    const unit = UNITS[distance?.unit] || UNITS.mi;
    return `WITH a AS (SELECT *, ${P("geom")} AS pgeom FROM ${layer.rel}), b AS (SELECT *, ${P("geom")} AS pgeom FROM ${join.rel})
SELECT ${["a.* EXCLUDE (geom, rumb_fid, pgeom)", ...b].join(", ")}, ST_Distance(a.pgeom, b.pgeom) / ${unit.metres} AS ${ident("distance_" + (distance?.unit || "mi"))}, a.geom AS geom
FROM a CROSS JOIN b QUALIFY row_number() OVER (PARTITION BY a.rumb_fid ORDER BY ST_Distance(a.pgeom, b.pgeom), b.rumb_fid) = 1`;
  }
  const on = predicateSQL(predicate, distance, crs)("a.geom", "b.geom");
  if (how === "first") {
    const b = joinedFields("b", join.fields, layer.fields);
    return `SELECT ${[attrs("a"), ...b].join(", ")}, a.geom AS geom FROM ${layer.rel} AS a LEFT JOIN ${join.rel} AS b ON ${on} QUALIFY row_number() OVER (PARTITION BY a.rumb_fid ORDER BY b.rumb_fid) = 1`;
  }
  if (!SUMMARIES.includes(how)) throw new Error("Unknown summary " + how);
  if (how !== "count" && !field) throw new Error("Choose a field to " + (how === "mean" ? "average" : how === "sum" ? "total" : "summarize") + ".");
  const [out] = joinedFields("b", [how === "count" ? "count" : how + "_" + field], layer.fields).map((s) => s.split(" AS ")[1]);
  const agg = how === "count" ? "count(b.rumb_fid)" : `${how === "mean" ? "avg" : how}(TRY_CAST(b.${ident(field)} AS DOUBLE))`;
  return `SELECT ${attrs("a")}, s.v AS ${out}, a.geom AS geom FROM ${layer.rel} AS a LEFT JOIN (SELECT a.rumb_fid AS id, ${agg} AS v FROM ${layer.rel} AS a JOIN ${join.rel} AS b ON ${on} GROUP BY a.rumb_fid) AS s ON s.id = a.rumb_fid`.replace(
    `s.v AS ${out}`,
    how === "count" ? `coalesce(s.v, 0) AS ${out}` : `s.v AS ${out}`,
  );
}

/** Join by attribute: a field of the layer matched to a field of a table or layer (first match). */
export function attributeJoin({ layer, table, key, tableKey }) {
  const b = joinedFields("b", table.fields.filter((f) => f !== tableKey), layer.fields);
  const k = (alias, f) => `trim(CAST(${alias}.${ident(f)} AS VARCHAR))`;
  return `SELECT ${[attrs("a"), ...b].join(", ")}, a.geom AS geom FROM ${layer.rel} AS a LEFT JOIN ${table.rel} AS b ON ${k("a", key)} = ${k("b", tableKey)} QUALIFY row_number() OVER (PARTITION BY a.rumb_fid) = 1`;
}

/** A WHERE condition from a form: one, without semicolons. */
function condition(expression) {
  const where = String(expression || "").trim();
  if (!where) throw new Error("Enter a condition, such as population > 1000.");
  if (/;/.test(where)) throw new Error("Enter one condition, without semicolons.");
  return where;
}
/** Whether a feature (alias a) meets any feature of another layer. */
function meets(overlay, predicate, distance, crs) {
  const on = predicateSQL(predicate === "disjoint" ? "intersects" : predicate, distance, crs)("a.geom", "b.geom");
  const exists = `EXISTS (SELECT 1 FROM ${overlay.rel} AS b WHERE ${on})`;
  return predicate === "disjoint" ? "NOT " + exists : exists;
}

/** Features where a SQL condition holds (a DuckDB WHERE clause on the layer's fields). */
export function extractByExpression({ layer, expression }) {
  return `SELECT ${attrs(layer.rel)}, geom FROM ${layer.rel} WHERE (${condition(expression)})`;
}

/** Features that meet any feature of another layer. */
export function extractByLocation({ layer, overlay, predicate = "intersects", distance = null }, { crs }) {
  return `SELECT ${attrs("a")}, a.geom AS geom FROM ${layer.rel} AS a WHERE ${meets(overlay, predicate, distance, crs)}`;
}

/** The ids of features where a condition holds, to select them. */
export function selectByExpression({ layer, expression }) {
  return `SELECT rumb_fid FROM ${layer.rel} WHERE (${condition(expression)})`;
}

/** The ids of features that meet another layer, to select them. */
export function selectByLocation({ layer, overlay, predicate = "intersects", distance = null }, { crs }) {
  return `SELECT a.rumb_fid FROM ${layer.rel} AS a WHERE ${meets(overlay, predicate, distance, crs)}`;
}

// ---- Generators -----------------------------------------------------------------

/**
 * A grid of square or hexagonal cells over a layer's extent, `size` across
 * (a hexagon's flat-to-flat width), keeping the cells that touch the layer.
 */
export function grid({ layer, shape = "square", size, clip: keep = true }, { crs }) {
  const { P, U } = projection(crs);
  const s = metres(size);
  if (!(s > 0)) throw new Error("Enter a cell size above zero.");
  const box = `(SELECT ST_XMin(e) AS x0, ST_YMin(e) AS y0, ST_XMax(e) AS x1, ST_YMax(e) AS y1 FROM (SELECT ST_Envelope(ST_Collect(list(${P("geom")}))) AS e FROM ${layer.rel}))`;
  let cells;
  if (shape === "hexagon") {
    // Pointy-top hexagons: width s (flat to flat), rows 0.75 × height apart.
    const r = s / Math.sqrt(3);
    const dy = 1.5 * r;
    const corners = [30, 90, 150, 210, 270, 330, 30].map((deg) => [Math.cos((deg * Math.PI) / 180) * r, Math.sin((deg * Math.PI) / 180) * r]);
    const ring = corners.map(([dx, dy2]) => `(cx + ${dx.toFixed(6)})::VARCHAR || ' ' || (cy + ${dy2.toFixed(6)})::VARCHAR`).join(" || ', ' || ");
    cells = `SELECT row_number() OVER () AS cell, ST_GeomFromText('POLYGON((' || ${ring} || '))') AS pgeom FROM (
  SELECT b.x0 + i * ${s} + CASE WHEN j % 2 = 1 THEN ${s / 2} ELSE 0 END AS cx, b.y0 + j * ${dy} AS cy
  FROM ${box} AS b, range(0, CAST(ceil((b.x1 - b.x0) / ${s}) AS BIGINT) + 2) AS ti(i), range(0, CAST(ceil((b.y1 - b.y0) / ${dy}) AS BIGINT) + 2) AS tj(j))`;
  } else
    cells = `SELECT row_number() OVER () AS cell, ST_MakeEnvelope(b.x0 + i * ${s}, b.y0 + j * ${s}, b.x0 + (i + 1) * ${s}, b.y0 + (j + 1) * ${s}) AS pgeom
  FROM ${box} AS b, range(0, CAST(ceil((b.x1 - b.x0) / ${s}) AS BIGINT)) AS ti(i), range(0, CAST(ceil((b.y1 - b.y0) / ${s}) AS BIGINT)) AS tj(j)`;
  const kept = keep ? ` WHERE EXISTS (SELECT 1 FROM ${layer.rel} AS l WHERE ST_Intersects(${P("l.geom")}, c.pgeom))` : "";
  return `SELECT cell, ${U("c.pgeom")} AS geom FROM (${cells}) AS c${kept}`;
}

/**
 * Random points inside a polygon layer's area, repeatable from a seed.
 * `extent` is the area's projected box and how much of it the area fills
 * (tools/run.js measures it first: DuckDB's point generator takes a box,
 * not a query).
 */
export function randomPoints({ layer, count, seed = 1, extent }, { crs }) {
  const { P, U } = projection(crs);
  const n = Math.round(Number(count));
  if (!(n >= 1 && n <= 50000)) throw new Error("Enter between 1 and 50,000 points.");
  if (!extent || !(extent.fill > 0)) throw new Error("The layer has no area to put points in.");
  const s = Math.abs(Math.round(Number(seed) || 0));
  // Candidates over the box, in proportion to how little of it the area fills; the first n inside are kept.
  const candidates = Math.min(5000000, Math.ceil((n / extent.fill) * 1.3) + 100);
  const box = `{'min_x': ${num(extent.x0)}, 'min_y': ${num(extent.y0)}, 'max_x': ${num(extent.x1)}, 'max_y': ${num(extent.y1)}}::BOX_2D`;
  return `WITH area AS (SELECT ST_Union_Agg(${P("geom")}) AS g FROM ${layer.rel})
SELECT row_number() OVER () AS point, ${U("p.point::GEOMETRY")} AS geom FROM ST_GeneratePoints(${box}, ${candidates}, ${s}) AS p, area WHERE ST_Contains(area.g, p.point::GEOMETRY) LIMIT ${n}`;
}

/** The SELECT that measures a layer's projected box and the share of it the layer covers. */
export function extentSQL(layer, { crs }) {
  const { P } = projection(crs);
  return `SELECT ST_XMin(e) AS x0, ST_YMin(e) AS y0, ST_XMax(e) AS x1, ST_YMax(e) AS y1, ST_Area(g) / greatest(ST_Area(e), 1) AS fill FROM (SELECT g, ST_Envelope(g) AS e FROM (SELECT ST_Union_Agg(${P("geom")}) AS g FROM ${layer.rel}) AS u) AS b`;
}

/** Voronoi cells around a point layer's points, clipped to their hull grown by a tenth. */
export function voronoi({ layer }, { crs }) {
  const { P, U } = projection(crs);
  return `WITH pts AS (SELECT ST_Collect(list(${P("geom")})) AS g FROM ${layer.rel}),
cells AS (SELECT unnest(ST_Dump(ST_VoronoiDiagram(g))).geom AS c FROM pts),
frame AS (SELECT ST_Buffer(ST_ConvexHull(g), greatest(sqrt(ST_Area(ST_Envelope(g))) * 0.1, 1)) AS f FROM pts)
SELECT ${attrs("a")}, ${U("ST_Intersection(cells.c, frame.f)")} AS geom FROM ${layer.rel} AS a JOIN cells ON ST_Intersects(cells.c, ${P("a.geom")}), frame QUALIFY row_number() OVER (PARTITION BY a.rumb_fid) = 1`;
}

/**
 * Delaunay triangles of points (projected x/y), by Bowyer–Watson: each
 * triangle as three point indexes. Points at the same place count once.
 */
export function delaunay(points) {
  const pts = points.map(([x, y]) => [x, y]);
  if (pts.length < 3) return [];
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const [x, y] of pts) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  const d = Math.max(maxX - minX, maxY - minY) || 1,
    mx = (minX + maxX) / 2,
    my = (minY + maxY) / 2;
  const n = pts.length;
  pts.push([mx - 20 * d, my - d], [mx, my + 20 * d], [mx + 20 * d, my - d]);
  const circum = (a, b, c) => {
    const [ax, ay] = pts[a],
      [bx, by] = pts[b],
      [cx, cy] = pts[c];
    const D = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
    if (Math.abs(D) < 1e-12) return { x: 0, y: 0, r2: Infinity };
    const a2 = ax * ax + ay * ay,
      b2 = bx * bx + by * by,
      c2 = cx * cx + cy * cy;
    const x = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / D;
    const y = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / D;
    return { x, y, r2: (ax - x) ** 2 + (ay - y) ** 2 };
  };
  let tris = [{ v: [n, n + 1, n + 2], ...circum(n, n + 1, n + 2) }];
  const seen = new Set();
  for (let i = 0; i < n; i++) {
    const [px, py] = pts[i];
    const key = px + "," + py;
    if (seen.has(key)) continue;
    seen.add(key);
    const bad = [],
      keep = [];
    for (const t of tris) ((px - t.x) ** 2 + (py - t.y) ** 2 < t.r2 * (1 + 1e-12) ? bad : keep).push(t);
    // The hole's edges: those of a bad triangle that no other bad triangle shares.
    const edges = new Map();
    for (const t of bad)
      for (const [a, b] of [[t.v[0], t.v[1]], [t.v[1], t.v[2]], [t.v[2], t.v[0]]]) {
        const k = a < b ? a + "-" + b : b + "-" + a;
        edges.set(k, edges.has(k) ? null : [a, b]);
      }
    tris = keep;
    for (const e of edges.values()) if (e) tris.push({ v: [e[0], e[1], i], ...circum(e[0], e[1], i) });
  }
  return tris.filter((t) => t.v.every((v) => v < n)).map((t) => t.v);
}

// ---- Field calculator ------------------------------------------------------------

/** Names an expression can use for a feature's geometry, measured in the region's projection. */
export const GEOMETRY_HELPERS = {
  $area_sqmi: { help: "area in square miles", sql: (P) => `(ST_Area(${P("geom")}) / ${AREA_UNITS.sqmi.sqm})` },
  $area_km2: { help: "area in square kilometres", sql: (P) => `(ST_Area(${P("geom")}) / 1e6)` },
  $area_acres: { help: "area in acres", sql: (P) => `(ST_Area(${P("geom")}) / ${AREA_UNITS.acres.sqm})` },
  $length_mi: { help: "length (or perimeter) in miles", sql: (P) => `(CASE WHEN ST_Dimension(geom) = 2 THEN ST_Perimeter(${P("geom")}) ELSE ST_Length(${P("geom")}) END / ${UNITS.mi.metres})` },
  $length_km: { help: "length (or perimeter) in kilometres", sql: (P) => `(CASE WHEN ST_Dimension(geom) = 2 THEN ST_Perimeter(${P("geom")}) ELSE ST_Length(${P("geom")}) END / 1000)` },
  $x: { help: "x of the center, in the projection's metres", sql: (P) => `ST_X(${P("ST_Centroid(geom)")})` },
  $y: { help: "y of the center, in the projection's metres", sql: (P) => `ST_Y(${P("ST_Centroid(geom)")})` },
  $lon: { help: "longitude of the center", sql: () => "ST_X(ST_Centroid(geom))" },
  $lat: { help: "latitude of the center", sql: () => "ST_Y(ST_Centroid(geom))" },
};
export const FIELD_TYPES = {
  auto: { label: "As the expression gives", sql: null },
  number: { label: "Decimal number", sql: "DOUBLE" },
  integer: { label: "Whole number", sql: "BIGINT" },
  text: { label: "Text", sql: "VARCHAR" },
  date: { label: "Date", sql: "DATE" },
};

/** An expression with its geometry helpers ($area_sqmi…) written out as SQL. */
export function expandHelpers(expression, crs) {
  const { P } = projection(crs);
  return String(expression).replace(/\$[a-z0-9_]+\b/gi, (name) => {
    const helper = GEOMETRY_HELPERS[name.toLowerCase()];
    if (!helper) throw new Error("Unknown helper " + name + ". Use one of " + Object.keys(GEOMETRY_HELPERS).join(", ") + ".");
    return helper.sql(P);
  });
}

/**
 * A field computed for every feature: a new one at the end, or an existing
 * one replaced where it stands. `type` casts the result (TRY_CAST, so a value
 * that does not convert is empty).
 */
export function fieldCalculator({ layer, field, type = "auto", expression }, { crs }) {
  const name = String(field || "").trim();
  if (!name) throw new Error("Name the field.");
  if (/^(geom|rumb_fid)$/i.test(name)) throw new Error(name + " is a name rumb uses; choose another.");
  const raw = String(expression || "").trim();
  if (!raw) throw new Error("Enter an expression, such as round(\"pop\" / $area_sqmi, 1).");
  if (/;/.test(raw)) throw new Error("Enter one expression, without semicolons.");
  const t = FIELD_TYPES[type] || FIELD_TYPES.auto;
  const value = t.sql ? `TRY_CAST((${expandHelpers(raw, crs)}) AS ${t.sql})` : `(${expandHelpers(raw, crs)})`;
  const existing = layer.fields.find((f) => f.toLowerCase() === name.toLowerCase());
  if (existing) return `SELECT * EXCLUDE (rumb_fid) REPLACE (${value} AS ${ident(existing)}) FROM ${layer.rel}`;
  return `SELECT * EXCLUDE (rumb_fid), ${value} AS ${ident(name)} FROM ${layer.rel}`;
}
