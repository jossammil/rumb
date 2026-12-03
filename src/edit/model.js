// Editable layers, pure: their field types, the edit buffer (the features of
// an edit session, with its own undo and redo), the simple shapes the drawing
// library takes (one ring or part each) and back, snapping in screen pixels,
// and the SQL that checks and makes an editable layer's table. Used by
// edit/session.js and edit/layers.js; tested in tests/edit.test.js.

/** Field types an editable layer offers, with their DuckDB types. */
export const EDIT_TYPES = {
  text: { label: "Text", sql: "VARCHAR" },
  integer: { label: "Whole number", sql: "BIGINT" },
  decimal: { label: "Decimal number", sql: "DOUBLE" },
  date: { label: "Date (YYYY-MM-DD)", sql: "DATE" },
  boolean: { label: "Yes or no", sql: "BOOLEAN" },
};

/** Geometry kinds an editable layer can hold (the names layer-specs.js uses). */
export const GEOMETRIES = { polygon: "Areas (polygons)", line: "Lines", point: "Points" };

/** The key every editable feature carries, kept by rumb. */
export const FID = "fid";

const RESERVED = new Set([FID, "geometry", "geom"]);
const HIDDEN = /^__(rumb|atlas)_/;

/** Why a field name cannot be used (a sentence), or null when it can. */
export function fieldNameProblem(name, taken = []) {
  if (!name) return "Give the field a name.";
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return "Use letters, digits and underscores, starting with a letter.";
  if (RESERVED.has(name.toLowerCase())) return name + " is kept by rumb; choose another name.";
  if (taken.some((t) => t.toLowerCase() === name.toLowerCase())) return "There is already a field named " + name + ".";
  return null;
}

/**
 * The fields of an editable copy, from its features' values: [{ name, type,
 * from }], `from` being the property it copies (a property named fid or
 * geometry is renamed, since rumb keeps those names).
 */
export function inferFields(features) {
  const seen = new Map();
  for (const f of features)
    for (const [k, v] of Object.entries(f.properties || {})) {
      if (HIDDEN.test(k)) continue;
      if (!seen.has(k)) seen.set(k, []);
      if (v !== null && v !== undefined && v !== "") seen.get(k).push(v);
    }
  const out = [];
  const names = [];
  for (const [from, values] of seen) {
    let name = from.replace(/[^A-Za-z0-9_]/g, "_").replace(/^(?=[0-9])/, "_") || "field";
    if (RESERVED.has(name.toLowerCase())) name += "_source";
    while (names.some((n) => n.toLowerCase() === name.toLowerCase())) name += "_";
    names.push(name);
    out.push({ name, type: typeOfValues(values), from });
  }
  return out;
}

function typeOfValues(values) {
  if (!values.length) return "text";
  if (values.every((v) => typeof v === "boolean")) return "boolean";
  if (values.every((v) => typeof v === "number" && Number.isFinite(v)))
    return values.every((v) => Number.isSafeInteger(v)) ? "integer" : "decimal";
  return "text";
}

/**
 * A value as a field type holds it, or null when it cannot be one (with
 * `strict`, an error message instead of null, for the attribute form).
 */
export function coerce(value, type, strict = false) {
  if (value === null || value === undefined || value === "") return null;
  const bad = (what) => {
    if (strict) throw new Error(what);
    return null;
  };
  switch (type) {
    case "integer": {
      const n = typeof value === "number" ? value : Number(String(value).trim().replace(/,/g, ""));
      if (!Number.isFinite(n)) return bad("“" + value + "” is not a number.");
      if (!Number.isInteger(n)) return strict ? bad("Use a whole number.") : Math.round(n);
      return n;
    }
    case "decimal": {
      const n = typeof value === "number" ? value : Number(String(value).trim().replace(/,/g, ""));
      return Number.isFinite(n) ? n : bad("“" + value + "” is not a number.");
    }
    case "boolean": {
      if (typeof value === "boolean") return value;
      const t = String(value).trim().toLowerCase();
      if (["true", "yes", "y", "1"].includes(t)) return true;
      if (["false", "no", "n", "0"].includes(t)) return false;
      return bad("Use yes or no.");
    }
    case "date": {
      const t = String(value).trim();
      const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
      if (m) {
        const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
        if (d.getUTCMonth() === +m[2] - 1) return m[1] + "-" + m[2] + "-" + m[3];
      }
      return bad("Write the date as YYYY-MM-DD.");
    }
    default:
      return String(value);
  }
}

/** A feature's properties as its layer's fields hold them (nothing else). */
export function typedProperties(properties, fields) {
  const out = {};
  for (const f of fields) out[f.name] = coerce(properties?.[f.from ?? f.name], f.type);
  return out;
}

/**
 * A free table name for an editable layer: its name in lowercase letters,
 * digits and underscores, not one of `taken`.
 */
export function tableNameFor(name, taken = []) {
  const base =
    String(name)
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .replace(/^(?=[0-9])/, "t_")
      .slice(0, 40) || "layer";
  const used = new Set(taken.map((t) => t.toLowerCase()));
  let out = base,
    n = 2;
  while (used.has(out)) out = base + "_" + n++;
  return out;
}

/** An editable layer's features ({ fid, properties, geometry }) as its map collection. */
export function toCollection(features) {
  return {
    type: "FeatureCollection",
    features: features.map((f) => ({ type: "Feature", id: String(f.fid), properties: { [FID]: f.fid, ...f.properties }, geometry: f.geometry })),
  };
}

/** An editable layer's map collection back as { fid, properties, geometry }. */
export function fromCollection(collection) {
  return (collection?.features || []).map((f) => {
    const { [FID]: fid, ...properties } = f.properties || {};
    return { fid: Number(fid ?? f.id), properties, geometry: f.geometry };
  });
}

// ---- The edit buffer ---------------------------------------------------------

const copy = (x) => (x == null ? x : structuredClone(x));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The features of an edit session: { fid, properties, geometry }, keyed by
 * fid, with undo and redo of each step (a step is any set of features added,
 * changed or removed together). Nothing is saved until the session saves;
 * `commit()` then makes the current features the saved ones.
 */
export function createBuffer(features = [], { limit = 200 } = {}) {
  let saved = new Map(features.map((f) => [f.fid, { properties: copy(f.properties), geometry: copy(f.geometry) }]));
  let now = new Map([...saved].map(([k, v]) => [k, copy(v)]));
  let next = Math.max(0, ...saved.keys()) + 1;
  let undos = [],
    redos = [];

  /** Applies { fid: entry or null } as one step called `label`. */
  function step(label, changes) {
    const before = new Map(),
      after = new Map();
    for (const [fid, entry] of changes) {
      before.set(fid, copy(now.get(fid) ?? null));
      after.set(fid, copy(entry));
    }
    if ([...after].every(([fid, e]) => same(e, before.get(fid)))) return [];
    write(after);
    undos.push({ label, before, after });
    if (undos.length > limit) undos.shift();
    redos = [];
    return [...changes.keys()];
  }
  function write(entries) {
    for (const [fid, e] of entries) {
      if (e) now.set(fid, copy(e));
      else now.delete(fid);
    }
  }
  const asFeature = (fid, e) => ({ fid, properties: copy(e.properties), geometry: copy(e.geometry) });

  return {
    /** A feature by fid, or null. */
    get: (fid) => (now.has(fid) ? asFeature(fid, now.get(fid)) : null),
    has: (fid) => now.has(fid),
    /** Every feature, in fid order. */
    all: () => [...now].sort((a, b) => a[0] - b[0]).map(([fid, e]) => asFeature(fid, e)),
    get size() {
      return now.size;
    },
    /** Adds features ({ geometry, properties }); returns their fids. */
    add(list, label = list.length === 1 ? "add feature" : "add " + list.length + " features") {
      const changes = new Map();
      for (const f of list) changes.set(next++, { properties: copy(f.properties || {}), geometry: copy(f.geometry) });
      step(label, changes);
      return [...changes.keys()];
    },
    /** Changes a feature's geometry and/or properties (merged). */
    update(fid, { geometry, properties }, label = geometry ? "edit shape" : "edit attributes") {
      const e = now.get(fid);
      if (!e) return [];
      return step(
        label,
        new Map([[fid, { geometry: geometry === undefined ? e.geometry : geometry, properties: properties ? { ...e.properties, ...properties } : e.properties }]]),
      );
    },
    /** Changes several features' geometries in one step ({ fid: geometry }). */
    reshape(geometries, label = "edit shapes") {
      const changes = new Map();
      for (const [fid, geometry] of geometries) if (now.has(fid)) changes.set(fid, { ...now.get(fid), geometry });
      return step(label, changes);
    },
    remove(fids, label = fids.length === 1 ? "delete feature" : "delete " + fids.length + " features") {
      return step(label, new Map(fids.filter((f) => now.has(f)).map((f) => [f, null])));
    },
    undo() {
      const s = undos.pop();
      if (!s) return null;
      write(s.before);
      redos.push(s);
      return { label: s.label, fids: [...s.before.keys()] };
    },
    redo() {
      const s = redos.pop();
      if (!s) return null;
      write(s.after);
      undos.push(s);
      return { label: s.label, fids: [...s.after.keys()] };
    },
    get undoLabel() {
      return undos.at(-1)?.label || null;
    },
    get redoLabel() {
      return redos.at(-1)?.label || null;
    },
    /** What changed since the last save: { added, changed, removed }. */
    changes() {
      let added = 0,
        changed = 0,
        removed = 0;
      for (const [fid, e] of now) {
        if (!saved.has(fid)) added++;
        else if (!same(e, saved.get(fid))) changed++;
      }
      for (const fid of saved.keys()) if (!now.has(fid)) removed++;
      return { added, changed, removed };
    },
    get dirty() {
      const c = this.changes();
      return c.added + c.changed + c.removed > 0;
    },
    /** Back to the saved features; returns the fids that differed. */
    discard() {
      const touched = new Set([...now.keys(), ...saved.keys()].filter((fid) => !same(now.get(fid), saved.get(fid))));
      now = new Map([...saved].map(([k, v]) => [k, copy(v)]));
      undos = [];
      redos = [];
      return [...touched];
    },
    /** The current features are now the saved ones. */
    commit() {
      saved = new Map([...now].map(([k, v]) => [k, copy(v)]));
      undos = [];
      redos = [];
    },
  };
}

/** A short sentence for { added, changed, removed }. */
export function describeChanges({ added, changed, removed }) {
  const parts = [];
  const n = (k, w) => k + " " + w + (k === 1 ? "" : "s");
  if (added) parts.push(n(added, "feature") + " added");
  if (changed) parts.push(n(changed, "feature") + " changed");
  if (removed) parts.push(n(removed, "feature") + " deleted");
  return parts.length ? parts.join(", ") : "No changes";
}

// ---- Shapes for the drawing library ---------------------------------------

/**
 * A geometry as the simple shapes the drawing library edits: one Polygon per
 * ring, one LineString per line, one Point per point, each with its { part,
 * ring } (ring 0 is a polygon's outside, the rest its holes).
 */
export function explode(geometry) {
  if (!geometry) return [];
  const { type, coordinates: c } = geometry;
  const polygon = (rings, part) => rings.map((r, ring) => ({ part, ring, geometry: { type: "Polygon", coordinates: [r] } }));
  if (type === "Polygon") return polygon(c, 0);
  if (type === "MultiPolygon") return c.flatMap((rings, part) => polygon(rings, part));
  if (type === "LineString") return [{ part: 0, ring: 0, geometry: { type, coordinates: c } }];
  if (type === "MultiLineString") return c.map((line, part) => ({ part, ring: 0, geometry: { type: "LineString", coordinates: line } }));
  if (type === "Point") return [{ part: 0, ring: 0, geometry: { type, coordinates: c } }];
  if (type === "MultiPoint") return c.map((p, part) => ({ part, ring: 0, geometry: { type: "Point", coordinates: p } }));
  if (type === "GeometryCollection") return [];
  return [];
}

/**
 * Shapes ({ part, ring, geometry }) back into one geometry of a layer kind
 * (polygon, line or point): one part gives a Polygon, LineString or Point,
 * several give the Multi type. Null when nothing is left.
 */
export function assemble(kind, shapes) {
  const parts = new Map();
  for (const s of [...shapes].sort((a, b) => a.part - b.part || a.ring - b.ring)) {
    if (!parts.has(s.part)) parts.set(s.part, []);
    parts.get(s.part).push(s);
  }
  const list = [...parts.values()];
  if (kind === "polygon") {
    // A part whose outside ring went keeps its holes as nothing: they had no shell.
    const polys = list.filter((p) => p[0].ring === 0).map((p) => p.map((s) => s.geometry.coordinates[0]));
    if (!polys.length) return null;
    return polys.length === 1 ? { type: "Polygon", coordinates: polys[0] } : { type: "MultiPolygon", coordinates: polys };
  }
  const coords = list.map((p) => p[0].geometry.coordinates);
  if (!coords.length) return null;
  if (kind === "line") return coords.length === 1 ? { type: "LineString", coordinates: coords[0] } : { type: "MultiLineString", coordinates: coords };
  return coords.length === 1 ? { type: "Point", coordinates: coords[0] } : { type: "MultiPoint", coordinates: coords };
}

/** The geometry type a new feature of a layer kind is drawn as. */
export const drawType = (kind) => ({ polygon: "Polygon", line: "LineString", point: "Point" })[kind];

/** Whether a geometry belongs in a layer of `kind`. */
export function fitsKind(geometry, kind) {
  const t = geometry?.type || "";
  return kind === "polygon" ? t.includes("Polygon") : kind === "line" ? t.includes("LineString") : kind === "point" ? t.includes("Point") : false;
}

/** Every position of a geometry, flat. */
export function positions(geometry) {
  const out = [];
  const walk = (c) => (typeof c[0] === "number" ? out.push(c) : c.forEach(walk));
  if (geometry?.coordinates) walk(geometry.coordinates);
  return out;
}

/**
 * How far `after` is `before` moved, as [dx, dy] in Web Mercator metres, when
 * every position moved by the same amount (a drag of the whole shape, which
 * terra-draw makes on the screen, so in Mercator); null otherwise. `epsilon`
 * is in metres.
 */
export function translation(before, after, epsilon = 0.01) {
  const a = positions(before).map(mercator),
    b = positions(after).map(mercator);
  if (!a.length || a.length !== b.length) return null;
  const dx = b[0][0] - a[0][0],
    dy = b[0][1] - a[0][1];
  if (Math.abs(dx) < epsilon && Math.abs(dy) < epsilon) return null;
  for (let i = 1; i < a.length; i++) if (Math.abs(b[i][0] - a[i][0] - dx) > epsilon || Math.abs(b[i][1] - a[i][1] - dy) > epsilon) return null;
  return [dx, dy];
}

/** Whether two geometries have the same type and positions, within `epsilon` degrees. */
export function sameShape(a, b, epsilon = 1e-8) {
  if (!a || !b) return a === b;
  if (a.type !== b.type) return false;
  const p = positions(a),
    q = positions(b);
  if (p.length !== q.length) return false;
  const nest = (g) => JSON.stringify(g.coordinates).replace(/-?[\d.e+-]+/g, "0");
  if (nest(a) !== nest(b)) return false;
  return p.every((x, i) => Math.abs(x[0] - q[i][0]) <= epsilon && Math.abs(x[1] - q[i][1]) <= epsilon);
}

/** A geometry moved by [dx, dy] Web Mercator metres. */
export function shift(geometry, [dx, dy]) {
  const move = (c) => {
    if (typeof c[0] !== "number") return c.map(move);
    const [x, y] = mercator(c);
    return [...unmercator([x + dx, y + dy]), ...c.slice(2)];
  };
  return { ...geometry, coordinates: move(geometry.coordinates) };
}

const R = 6378137;
/** [lon, lat] in Web Mercator metres, and back. */
export const mercator = ([lon, lat]) => [(lon * Math.PI * R) / 180, R * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))];
export const unmercator = ([x, y]) => [(x * 180) / (Math.PI * R), (360 / Math.PI) * Math.atan(Math.exp(y / R)) - 90];

/** A geometry with x and y rounded to `digits` decimals (terra-draw refuses finer ones). */
export function rounded(geometry, digits = 9) {
  const k = 10 ** digits;
  const round = (c) => (typeof c[0] === "number" ? [Math.round(c[0] * k) / k, Math.round(c[1] * k) / k] : c.map(round));
  return { ...geometry, coordinates: round(geometry.coordinates) };
}

// ---- Snapping ----------------------------------------------------------------

/** A geometry's vertices as paths: each ring and line, and each point alone. */
export function pathsOf(geometry) {
  if (!geometry) return [];
  const { type, coordinates: c } = geometry;
  if (type === "Point") return [[c]];
  if (type === "LineString") return [c];
  if (type === "MultiPoint") return c.map((p) => [p]);
  if (type === "MultiLineString" || type === "Polygon") return c;
  if (type === "MultiPolygon") return c.flat();
  if (type === "GeometryCollection") return geometry.geometries.flatMap(pathsOf);
  return [];
}

/**
 * Where a pointer at screen [x, y] snaps: the nearest vertex of `paths`
 * within `tolerance` pixels, else the nearest point on one of their
 * segments within it, else null. project([lon, lat]) gives screen [x, y];
 * unproject goes back. Returns { at: [lon, lat], vertex } or null.
 */
export function snapPoint([x, y], paths, project, unproject, tolerance) {
  let best = null,
    bestD = tolerance;
  const screens = paths.map((p) => p.map(project));
  for (let i = 0; i < paths.length; i++)
    for (let j = 0; j < paths[i].length; j++) {
      const [px, py] = screens[i][j];
      const d = Math.hypot(px - x, py - y);
      if (d <= bestD) {
        bestD = d;
        best = { at: paths[i][j].slice(0, 2), vertex: true };
      }
    }
  if (best) return best;
  for (let i = 0; i < paths.length; i++)
    for (let j = 1; j < paths[i].length; j++) {
      const [ax, ay] = screens[i][j - 1],
        [bx, by] = screens[i][j];
      const len2 = (bx - ax) ** 2 + (by - ay) ** 2;
      if (!len2) continue;
      const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / len2));
      const qx = ax + t * (bx - ax),
        qy = ay + t * (by - ay);
      const d = Math.hypot(qx - x, qy - y);
      if (d <= bestD) {
        bestD = d;
        best = { at: unproject([qx, qy]), vertex: false };
      }
    }
  return best;
}

// ---- The editable table -----------------------------------------------------

const ident = (name) => '"' + String(name).replaceAll('"', '""') + '"';
const sqlString = (s) => "'" + String(s).replaceAll("'", "''") + "'";

/** Rows for the table file: fid, each field (typed) and the geometry as GeoJSON text. */
export function tableRows(features, fields) {
  return features.map((f) => {
    const row = { [FID]: f.fid };
    for (const field of fields) row[field.name] = coerce(f.properties?.[field.name], field.type);
    row.geometry = f.geometry ? JSON.stringify(f.geometry) : null;
    return row;
  });
}

/** read_json over a rows file with each column's type stated (an empty file reads as no rows). */
function rowsFrom(fields, jsonPath) {
  const columns = [[FID, "BIGINT"], ...fields.map((f) => [f.name, EDIT_TYPES[f.type].sql]), ["geometry", "VARCHAR"]];
  return "read_json(" + sqlString(jsonPath) + ", format = 'array', columns = {" + columns.map(([n, t]) => sqlString(n) + ": " + sqlString(t)).join(", ") + "})";
}

/** SQL making (or remaking) an editable layer's table from a rows file (tableRows as JSON). */
export function createTableSQL(name, fields, jsonPath) {
  const cols = [ident(FID), ...fields.map((f) => ident(f.name)), "ST_GeomFromGeoJSON(geometry) AS geometry"];
  return "CREATE OR REPLACE TEMP TABLE " + ident(name) + " AS SELECT " + cols.join(", ") + " FROM " + rowsFrom(fields, jsonPath) + " ORDER BY " + ident(FID);
}

/** SQL listing the fids whose shapes are not valid (self-crossing rings, holes outside their shell…). */
export function invalidSQL(fields, jsonPath) {
  return (
    "SELECT " + ident(FID) + " AS fid FROM " + rowsFrom(fields, jsonPath) +
    " WHERE geometry IS NOT NULL AND NOT ST_IsValid(ST_GeomFromGeoJSON(geometry)) ORDER BY " + ident(FID)
  );
}
