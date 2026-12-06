// The geo-catalog separates boundary geometries (geo/<level>.{geojson,parquet,neighbors.json})
// from Hive-partitioned wide attribute tables (data/source=<src>/level=<level>/year=<yyyy>.parquet).
// A region's geo/catalog.json lists every boundary level, data source, variable and
// (level, year) availability, plus legacy layer mappings for saved projects and share links.
// Pure module: no DOM or Node-only dependencies, shared by the app, check-region and tests.
import { ident, sqlString } from "../data/sql.js";

export const LEVEL_CATEGORIES = ["admin", "district"];
const DATA_PATH_RE = /^data\/source=[^/]+\/level=[^/]+\/year=\d{4}\.parquet$/;

/**
 * Loads a region's geo/catalog.json if catalog.geoCatalog is set, else null.
 * `fetchJSON(path)` resolves parsed JSON.
 */
export async function loadGeoCatalog(fetchJSON, catalog) {
  if (!catalog?.geoCatalog) return null;
  const gc = await fetchJSON((catalog.path || "") + catalog.geoCatalog);
  return validateGeoCatalog(gc);
}

/** Throws with a readable message when a geo-catalog is missing what the app needs. */
export function validateGeoCatalog(gc) {
  const fail = (what) => {
    throw new Error("The geo-catalog is missing or invalid: " + what + ".");
  };
  if (!gc || typeof gc !== "object") fail("root object");
  if (gc.version !== 1) fail("version 1");
  if (!gc.region?.id || !gc.region?.name) fail("region id or name");
  if (!Array.isArray(gc.levels) || !gc.levels.length) fail("levels");

  const levelIds = new Set();
  for (const level of gc.levels) {
    if (!level?.id || !level.name) fail("a level's id or name");
    if (levelIds.has(level.id)) fail("unique level id " + level.id);
    levelIds.add(level.id);
    if (!LEVEL_CATEGORIES.includes(level.category)) fail(level.id + "'s category");
    if (!level.noun || !level.nouns) fail(level.id + "'s noun/nouns");
    if (!Number.isInteger(level.count) || level.count < 0) fail(level.id + "'s count");
    if (!level.idField || !level.labelField) fail(level.id + "'s idField or labelField");
    if (!level.vintage) fail(level.id + "'s vintage");
    if (!level.files?.display || !level.files?.parquet) fail(level.id + "'s display or parquet file");
  }

  if (!gc.sources || typeof gc.sources !== "object") fail("sources");
  const sourceIds = new Set();
  for (const [key, src] of Object.entries(gc.sources)) {
    if (!src || src.id !== key || !src.name || !src.credit) fail("source " + key);
    sourceIds.add(key);
  }

  if (!Array.isArray(gc.variables)) fail("variables list");
  const varMap = new Map();
  for (const v of gc.variables) {
    if (!v?.var || !v.label || !v.topic) fail("a variable's var, label or topic");
    if (varMap.has(v.var)) fail("unique variable id " + v.var);
    if (!sourceIds.has(v.source)) fail(v.var + "'s source " + v.source);
    if (!Array.isArray(v.availability) || !v.availability.length) fail(v.var + "'s availability");
    const seenAvail = new Set();
    for (const a of v.availability) {
      if (!levelIds.has(a.level)) fail(v.var + " unknown level " + a.level);
      if (!Number.isInteger(a.year) || a.year < 1900 || a.year > 2100) fail(v.var + " year " + a.year);
      if (!a.file || !DATA_PATH_RE.test(a.file)) fail(v.var + " data file " + a.file);
      if (!a.column) fail(v.var + " column");
      if (!a.boundary) fail(v.var + " boundary vintage");
      const key = `${a.level}:${a.year}`;
      if (seenAvail.has(key)) fail(v.var + " duplicate availability " + key);
      seenAvail.add(key);
    }
    varMap.set(v.var, v);
  }

  if (gc.legacyMap != null) {
    if (typeof gc.legacyMap !== "object") fail("legacyMap");
    for (const [legacyId, spec] of Object.entries(gc.legacyMap)) {
      if (!spec || !levelIds.has(spec.level)) fail("legacyMap " + legacyId + " level");
      if (spec.source && !sourceIds.has(spec.source)) fail("legacyMap " + legacyId + " source");
      if (spec.vars) {
        if (!Array.isArray(spec.vars)) fail("legacyMap " + legacyId + " vars");
        for (const item of spec.vars) {
          const v = varMap.get(item.var);
          if (!v || !v.availability.some((a) => a.level === spec.level && a.year === item.year))
            fail(`legacyMap ${legacyId} missing ${item.var}@${item.year} on ${spec.level}`);
        }
      }
    }
  }
  return gc;
}

/** Boundary level metadata by id, or undefined. */
export const levelById = (gc, levelId) => gc?.levels?.find((l) => l.id === levelId);

/** Boundary levels grouped into `{ admin, district }`, preserving catalog order. */
export function levelsByCategory(gc) {
  const admin = [];
  const district = [];
  for (const l of gc?.levels || []) (l.category === "district" ? district : admin).push(l);
  return { admin, district };
}

/** Source metadata by id, or undefined. */
export const sourceById = (gc, sourceId) => gc?.sources?.[sourceId];

/** Variable metadata by var id, or undefined. */
export const variableById = (gc, varId) => gc?.variables?.find((v) => v.var === varId);

/** All availability records for `(varId, levelId)`, sorted newest year first. */
export function availabilitiesFor(gc, varId, levelId) {
  const v = typeof varId === "string" ? variableById(gc, varId) : varId;
  if (!v) return [];
  return v.availability
    .filter((a) => !levelId || a.level === levelId)
    .slice()
    .sort((a, b) => b.year - a.year);
}

/** One availability record for `(varId, levelId, year)`. When year is omitted, picks the latest year. */
export function availabilityFor(gc, varId, levelId, year) {
  const list = availabilitiesFor(gc, varId, levelId);
  if (!list.length) return undefined;
  return year == null ? list[0] : list.find((a) => a.year === Number(year));
}

/** Available years for `(varId, levelId)`, sorted newest first. */
export function yearsFor(gc, varId, levelId) {
  return availabilitiesFor(gc, varId, levelId).map((a) => a.year);
}

function matchScore(gc, variable, q) {
  if (!q) return 1;
  const needle = q.trim().toLowerCase();
  if (!needle) return 1;
  const label = variable.label.toLowerCase();
  const id = variable.var.toLowerCase();
  const topic = (variable.topic || "").toLowerCase();
  const src = sourceById(gc, variable.source);
  const srcText = `${src?.name || ""} ${src?.shortName || ""} ${variable.source}`.toLowerCase();
  if (label === needle || id === needle) return 100;
  if (label.startsWith(needle)) return 80;
  if (label.includes(needle)) return 60;
  if (id.includes(needle)) return 50;
  if (topic.includes(needle)) return 35;
  if (srcText.includes(needle)) return 20;
  const tokens = needle.split(/\s+/).filter(Boolean);
  if (tokens.length > 1) {
    const haystack = `${label} ${id} ${topic} ${srcText}`;
    if (tokens.every((t) => haystack.includes(t))) return 30;
  }
  return 0;
}

/**
 * Variables available at `levelId`, optionally filtered by search query, topic, source, or year.
 * Returns `[{ variable, availability, years }]`.
 */
export function variablesForLevel(gc, levelId, { query = "", topic = "", source = "", year = null } = {}) {
  const out = [];
  for (const variable of gc?.variables || []) {
    if (topic && variable.topic !== topic) continue;
    if (source && variable.source !== source) continue;
    const list = availabilitiesFor(gc, variable, levelId);
    if (!list.length) continue;
    const avail = year == null ? list[0] : list.find((a) => a.year === Number(year));
    if (!avail) continue;
    const score = matchScore(gc, variable, query);
    if (!score) continue;
    out.push({ variable, availability: avail, years: list.map((a) => a.year), score });
  }
  if (query && query.trim()) out.sort((a, b) => b.score - a.score || a.variable.label.localeCompare(b.variable.label));
  return out.map(({ variable, availability, years }) => ({ variable, availability, years }));
}

/** Distinct topic names available at `levelId`, in catalog order. */
export function topicsForLevel(gc, levelId) {
  const seen = new Set();
  const topics = [];
  for (const v of gc?.variables || []) {
    if (!v.availability.some((a) => a.level === levelId)) continue;
    if (!seen.has(v.topic)) {
      seen.add(v.topic);
      topics.push(v.topic);
    }
  }
  return topics;
}

/**
 * Variable-first search across the whole catalog.
 * Returns `[{ variable, availabilities }]` ranked by relevance, with availability chips
 * ordered by level order in `gc.levels` and newest year first.
 */
export function searchCatalogVariables(gc, query = "", { level = "", topic = "", source = "" } = {}) {
  const levelRank = new Map((gc?.levels || []).map((l, i) => [l.id, i]));
  const scored = [];
  for (const variable of gc?.variables || []) {
    if (topic && variable.topic !== topic) continue;
    if (source && variable.source !== source) continue;
    const availabilities = variable.availability
      .filter((a) => !level || a.level === level)
      .slice()
      .sort((a, b) => (levelRank.get(a.level) ?? 99) - (levelRank.get(b.level) ?? 99) || b.year - a.year);
    if (!availabilities.length) continue;
    const score = matchScore(gc, variable, query);
    if (!score) continue;
    scored.push({ variable, availabilities, score });
  }
  if (query && query.trim()) scored.sort((a, b) => b.score - a.score || a.variable.label.localeCompare(b.variable.label));
  return scored.map(({ variable, availabilities }) => ({ variable, availabilities }));
}

/**
 * Companion metadata columns (MOE, CI bounds, count, universe, pooling inputs, flag)
 * needed alongside `variable` for uncertainty, summaries, and pooling.
 */
export function companionColumns(variable) {
  const cols = [];
  const add = (col) => {
    if (col && col !== variable.var && !cols.includes(col)) cols.push(col);
  };
  for (const key of ["moe", "lcl", "ucl", "count", "universe", "flag"]) add(variable?.[key]);
  if (variable?.pool) {
    for (const key of ["numerator", "denominator", "weight", "flag"]) add(variable.pool[key]);
  }
  return cols;
}

/**
 * Resolves a boundary layer's `vars: [{ var, year }]` into unambiguous column aliases and
 * grouped Parquet file joins. When the same variable is loaded for 2+ years, aliases take
 * the `<var>_<year>` form; otherwise they keep `<var>`.
 */
export function resolveLayerColumns(gc, levelId, vars = []) {
  const level = levelById(gc, levelId);
  if (!level) throw new Error("Unknown boundary level: " + levelId);

  const normalized = [];
  const seenKey = new Set();
  for (const spec of vars) {
    const varId = typeof spec === "string" ? spec : spec?.var;
    const variable = variableById(gc, varId);
    if (!variable) throw new Error("Unknown variable: " + varId);
    const availability = availabilityFor(gc, variable, levelId, typeof spec === "string" ? null : spec?.year);
    if (!availability) throw new Error(`Variable ${varId} is not available for ${levelId}${spec?.year ? " (" + spec.year + ")" : ""}.`);
    const dedup = `${variable.var}:${availability.year}`;
    if (seenKey.has(dedup)) continue;
    seenKey.add(dedup);
    normalized.push({ variable, availability });
  }

  const varCounts = new Map();
  for (const { variable } of normalized) varCounts.set(variable.var, (varCounts.get(variable.var) || 0) + 1);

  const byFile = new Map();
  const addFileCol = (file, column, alias) => {
    let entry = byFile.get(file);
    if (!entry) {
      entry = { file, alias: "d" + (byFile.size + 1), columns: [], seen: new Set() };
      byFile.set(file, entry);
    }
    const pair = `${column}\0${alias}`;
    if (!entry.seen.has(pair)) {
      entry.seen.add(pair);
      entry.columns.push({ column, alias });
    }
    return entry;
  };

  const items = [];
  for (const { variable, availability } of normalized) {
    const multiYear = varCounts.get(variable.var) > 1;
    const suffix = multiYear ? "_" + availability.year : "";
    const alias = variable.var + suffix;
    addFileCol(availability.file, availability.column, alias);

    const companions = [];
    for (const col of companionColumns(variable)) {
      const compAlias = col + suffix;
      addFileCol(availability.file, col, compAlias);
      companions.push({ column: col, alias: compAlias });
    }

    items.push({
      var: variable.var,
      year: availability.year,
      alias,
      column: availability.column,
      file: availability.file,
      multiYear,
      suffix,
      companions,
      availability,
      variable,
    });
  }

  const files = [...byFile.values()].map(({ file, alias, columns }) => ({ file, alias, columns }));
  return { level, items, files };
}

/**
 * Builds rumb field metadata entries (`fields[alias]` plus companion meta entries) for a
 * resolved boundary layer item, compatible with `fieldInfo`, `formatValue`, uncertainty & pooling.
 */
export function fieldMetaFor(gc, item) {
  const { variable, availability, alias, suffix, multiYear } = item;
  const src = sourceById(gc, variable.source);
  const rename = (col) => (col ? (col === variable.var ? alias : col + suffix) : undefined);
  const meta = {
    label: multiYear ? `${variable.label} (${availability.year})` : variable.label,
    group: variable.topic,
    source: src?.name || variable.source,
    vintage: String(availability.year),
    var: variable.var,
    year: availability.year,
    boundary: availability.boundary,
  };
  for (const key of ["format", "unit", "ci", "countLabel", "universeLabel", "ageAdjusted", "modelBased"])
    if (variable[key] !== undefined) meta[key] = variable[key];
  if (src?.modelBased && meta.modelBased === undefined) meta.modelBased = true;
  for (const key of ["moe", "lcl", "ucl", "count", "universe", "flag"])
    if (variable[key]) meta[key] = rename(variable[key]);
  if (variable.pool) {
    meta.pool = { ...variable.pool };
    for (const key of ["numerator", "denominator", "weight", "flag"])
      if (meta.pool[key]) meta.pool[key] = rename(meta.pool[key]);
  }
  const fields = { [alias]: meta };
  for (const c of item.companions) {
    fields[c.alias] = {
      label: c.column.replaceAll("_", " "),
      role: "meta",
    };
  }
  return fields;
}

/**
 * Generates DuckDB SQL defining the boundary geometry view `geo_<level>` from GeoParquet.
 */
export function geoTableSQL(gc, levelId, { baseUrl = "", resolveFile } = {}) {
  const level = levelById(gc, levelId);
  if (!level) throw new Error("Unknown boundary level: " + levelId);
  const target = resolveFile ? resolveFile(level.files.parquet) : baseUrl + level.files.parquet;
  return `CREATE OR REPLACE VIEW ${ident("geo_" + level.id)} AS SELECT * FROM read_parquet(${sqlString(target)})`;
}

/**
 * Generates a DuckDB SQL SELECT (or CREATE OR REPLACE VIEW) joining `geo_<level>` with every
 * source Parquet table required by `vars`. Multiple years of the same variable are aliased as
 * `<var>_<year>` to avoid column collisions.
 */
export function boundaryViewSQL(
  gc,
  levelId,
  vars = [],
  { viewName = "", baseUrl = "", resolveFile, includeCompanions = false } = {},
) {
  const { level, items, files } = resolveLayerColumns(gc, levelId, vars);
  const geoName = ident("geo_" + level.id);
  const idCol = ident(level.idField);

  const fileAliasByPath = new Map(files.map((f) => [f.file, f.alias]));
  const projections = ["g.*"];
  const seenAlias = new Set([level.idField, level.labelField, level.groupField, "geometry"].filter(Boolean));

  for (const item of items) {
    const fa = fileAliasByPath.get(item.file);
    if (!seenAlias.has(item.alias)) {
      seenAlias.add(item.alias);
      projections.push(`${fa}.${ident(item.column)} AS ${ident(item.alias)}`);
    }
    if (includeCompanions) {
      for (const comp of item.companions) {
        if (!seenAlias.has(comp.alias)) {
          seenAlias.add(comp.alias);
          projections.push(`${fa}.${ident(comp.column)} AS ${ident(comp.alias)}`);
        }
      }
    }
  }

  const joins = files.map((f) => {
    const target = resolveFile ? resolveFile(f.file) : baseUrl + f.file;
    return `LEFT JOIN read_parquet(${sqlString(target)}) AS ${f.alias} USING (${idCol})`;
  });

  const select = [
    `SELECT ${projections.join(", ")}`,
    `FROM ${geoName} AS g`,
    ...joins,
  ].join("\n");

  return viewName ? `CREATE OR REPLACE VIEW ${ident(viewName)} AS\n${select}` : select;
}

/**
 * Migrates a legacy layer id (from old saved projects or `#state=` share links) into a
 * `{ kind: "geo", level, vars, measure }` specification, or null if not in `legacyMap`
 * (e.g. point reference layers that remain in library.json).
 */
export function migrateLegacyLayer(gc, legacyId, { measure = null, fields = [] } = {}) {
  const entry = gc?.legacyMap?.[legacyId];
  if (!entry) return null;
  const fieldMap = entry.fieldMap || {};
  const mapField = (f) => (f ? fieldMap[f] || f : null);

  const vars = [];
  const seen = new Set();
  const addVar = (varId, year) => {
    const avail = availabilityFor(gc, varId, entry.level, year);
    if (!avail) return;
    const key = `${varId}:${avail.year}`;
    if (seen.has(key)) return;
    seen.add(key);
    vars.push({ var: varId, year: avail.year });
  };

  if (entry.vars) {
    for (const v of entry.vars) addVar(v.var, v.year);
  } else if (entry.defaultVar) {
    addVar(entry.defaultVar, entry.year);
  }

  const mappedMeasure = mapField(measure);
  if (mappedMeasure) addVar(mappedMeasure, entry.year);
  for (const f of fields || []) {
    const mapped = mapField(f);
    if (mapped) addVar(mapped, entry.year);
  }

  const resolvedMeasure =
    (mappedMeasure && vars.some((v) => v.var === mappedMeasure) && mappedMeasure) ||
    (entry.defaultVar && vars.some((v) => v.var === entry.defaultVar) && entry.defaultVar) ||
    vars[0]?.var ||
    null;

  return {
    kind: "geo",
    level: entry.level,
    vars,
    measure: resolvedMeasure,
    legacyId,
  };
}
