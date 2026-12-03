// Runs a toolbox tool (tools/registry.js): its layers become temporary DuckDB
// tables, its SQL runs, and the result is imported as a GeoJSON file, so the
// new layer is a table like any import: in Data and SQL, kept by autosave and
// project files, exported like the rest. Each run is logged with its SQL and
// kept in the project's tool history. Loaded with the Toolbox panel.
import { featureId } from "../core/features.js";
import { crsSQL } from "../geo/filter-sql.js";
import { activeInputs, combineSelection, describeRun, resolveParams } from "./registry.js";
import { delaunay, extentSQL } from "./vector.js";

/** The most features a tool's result holds (the map's cap). */
export const RESULT_LIMIT = 50000;
const HISTORY = 30;

const isGeo = (c) => /^(GEOMETRY|WKB_BLOB)/.test(c.type);

/** Every field a layer's features carry (not only the measures it maps), in first-seen order. */
export function layerFields(app, l) {
  const names = new Set();
  for (const f of l.collection.features.slice(0, 500)) for (const k of Object.keys(f.properties || {})) if (!/^__(rumb|atlas)_/.test(k)) names.add(k);
  for (const k of app.fieldList(l)) names.add(k);
  return [...names];
}

/**
 * What a tool can read of a layer, or of a table (`tables`, from the
 * database): { id, name, geometry, fields }.
 */
export function layerInfo(app, id, tables = []) {
  const l = app.layerById(id);
  if (!l || l.web?.raster || l.raster || !l.collection) {
    const table = !l && tables.find((t) => t.name === id);
    return table ? { id, name: table.name, geometry: null, fields: table.columns.filter((c) => !isGeo(c)).map((c) => c.name), table: true } : null;
  }
  return { id, name: l.name, geometry: app.kindOf(l), fields: layerFields(app, l), layer: l };
}

/** The layers a tool can take: those in the stack that have features. */
export function toolLayers(app) {
  const seen = new Set();
  const out = [];
  for (const e of [...app.state.stack].reverse()) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    const info = layerInfo(app, e.id);
    if (info && !info.table) out.push(info);
  }
  return out;
}

/** The selected feature ids of a layer, when it is the current layer. */
export function selectionOf(app, id) {
  if (app.state.active !== id) return [];
  const { selected, picks } = app.state;
  return [...new Set([selected, ...(picks || [])].filter(Boolean).map(String))];
}

async function relationOf(app, db, input, made) {
  if (input.table) {
    const t = db.tables().find((x) => x.name === input.id);
    return { ...input, rel: '"' + t.name.replaceAll('"', '""') + '"', fields: t.columns.filter((c) => !isGeo(c)).map((c) => c.name) };
  }
  const l = input.layer;
  // A map copy simplified for display: the tool reads the full shapes from its query.
  if (l.simplified && l.sql && !input.selected) {
    const r = await db.addQuery(l.sql);
    made.push(r.table);
    return { ...input, rel: r.rel, fields: r.fields };
  }
  let features = l.collection.features;
  if (input.selected) {
    const ids = new Set(selectionOf(app, input.id));
    features = features.filter((f) => ids.has(featureId(f)));
    if (!features.length) throw new Error("Nothing is selected in " + l.name + ".");
  }
  features = features.filter((f) => f.geometry);
  if (!features.length) throw new Error(l.name + " has no features to use.");
  const collection = {
    type: "FeatureCollection",
    features: features.map((f) => ({ type: "Feature", properties: { ...f.properties, rumb_fid: featureId(f) }, geometry: f.geometry })),
  };
  const r = await db.addFeatures(collection);
  made.push(r.table);
  return { ...input, rel: r.rel, fields: r.fields };
}

/** A file name for the result: letters, digits and underscores. */
const slug = (text) =>
  String(text)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40) || "result";

/**
 * Runs a tool with its form's values. Returns { layer name, features } after
 * adding the result to the map, or throws a message for the reader.
 */
export async function runTool(app, tool, values) {
  const db = await app.ws.db();
  const find = (id) => layerInfo(app, id, db.tables());
  const params = resolveParams(tool, values, find);
  const ctx = { crs: app.catalog.region.projection };
  const made = [];
  const name = tool.select ? null : tool.name(params);
  let sql = "";
  try {
    for (const i of activeInputs(tool, values)) {
      if (i.kind === "layer" || i.kind === "table") params[i.name] = await relationOf(app, db, params[i.name], made);
      else if (i.kind === "layers") params[i.name] = await Promise.all(params[i.name].map((l) => relationOf(app, db, l, made)));
    }
    app.status(tool.label + ": working…", "running");
    if (tool.select) {
      sql = tool.sql(params, ctx);
      const ids = await db.toolIds(sql);
      const l = params.layer;
      if (app.state.active !== l.id) app.focusLayer(l.id);
      const before = app.selection();
      app.atlas.closePopup();
      const n = app.selectMany(combineSelection(before, ids, values.mode));
      record(app, tool, values, null);
      app.log?.add(tool.label + " SQL:\n" + sql);
      app.notify(n ? "Selected " + n.toLocaleString("en-US") + " " + (n === 1 ? "feature" : "features") + " of " + l.name + "." : "No feature of " + l.name + " is selected.");
      return { selected: n, sql };
    }
    if (tool.prepare === "extent") params.extent = (await db.query(extentSQL(params.layer, ctx), { limit: 1 })).rows[0];
    if (tool.run === "delaunay") sql = await delaunaySQL(db, params.layer, ctx, made);
    else sql = tool.sql(params, ctx);
    const { features, truncated } = await db.toolFeatures(sql, { limit: RESULT_LIMIT });
    if (truncated) throw new Error("The result has more than " + RESULT_LIMIT.toLocaleString("en-US") + " features. Narrow the input (a selection, or Extract by expression) and run it again.");
    if (!features.length) throw new Error(tool.label + " found nothing: the result is empty.");
    const file = new File([JSON.stringify({ type: "FeatureCollection", features })], slug(name) + ".geojson", { type: "application/geo+json" });
    const { importFiles } = await import("../panels/imports.js");
    await importFiles(app, [file], { label: "Toolbox: " + tool.label, name, quiet: true });
    record(app, tool, values, name);
    app.log?.add(tool.label + " SQL:\n" + sql);
    return { name, features: features.length, sql };
  } catch (error) {
    if (sql) app.log?.add(tool.label + " SQL:\n" + sql, true);
    throw new Error(readable(error));
  } finally {
    for (const t of made) await db.dropTemp(t).catch(() => {});
  }
}

/**
 * An error for the reader: DuckDB's first line (its caret diagram names
 * rumb's temporary tables), the full SQL being in the Log.
 */
function readable(error) {
  const text = String(error?.message || error);
  const first = text.split(/\n\s*\n|\nLINE \d+:/)[0].trim();
  return /Error:/.test(first) ? first + " (the SQL is in the Log)" : first;
}

/** Delaunay triangles, worked out in the page in the region's projection. */
async function delaunaySQL(db, layer, ctx, made) {
  const target = crsSQL(ctx.crs);
  const rows = await db.projectedPoints(layer.rel, target);
  if (rows.length > 20000) throw new Error("Delaunay takes up to 20,000 points.");
  const tris = delaunay(rows.map((r) => [r.x, r.y]));
  if (!tris.length) throw new Error("Delaunay needs at least three points that are not in a line.");
  const r = await db.addFeatures({
    type: "FeatureCollection",
    features: tris.map((t, i) => ({
      type: "Feature",
      properties: { triangle: i + 1, rumb_fid: String(i + 1) },
      geometry: { type: "Polygon", coordinates: [[...t, t[0]].map((k) => [rows[k].x, rows[k].y])] },
    })),
  });
  made.push(r.table);
  return `SELECT triangle, ST_Transform(geom, ${target}, 'EPSG:4326', always_xy := true) AS geom FROM ${r.rel}`;
}

/** Keeps the run in the project's history, newest first. */
function record(app, tool, values, layerName) {
  const nameOf = (id) => app.layerById(id)?.name || id;
  const run = { tool: tool.id, values: structuredClone(values), at: Date.now(), label: describeRun(tool, values, nameOf), layer: layerName };
  app.store.set({ toolRuns: [run, ...(app.state.toolRuns || [])].slice(0, HISTORY) });
}
