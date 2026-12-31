// Boundary layers backed by the geo-catalog: `{ kind: "geo", level, vars: [{ var, year }] }`.
// Pure helpers for normalizing geo layer specs, generating layer ids, updating variable lists,
// building compact subtitles, and migrating legacy polygon layers in saved projects / share links.
import { availabilityFor, levelById, migrateLegacyLayer, resolveLayerColumns, sourceById, variablesForLevel } from "../catalog/geo-catalog.js";
import { number, plural } from "../catalog/format.js";

export const MAX_GEO_VARS = 80;

const DEFAULT_COUNTY_LEADS = ["census_poverty_pct", "v024_rawvalue", "v085_rawvalue", "v063_rawvalue"];

/**
 * Builds the default startup County boundary layer spec (`id: "county"`) when a region's
 * geo-catalog defines a `"county"` level, pre-selecting a lead choropleth indicator plus
 * the level's population variable so rates, facility access, and Compare work immediately.
 */
export function defaultCountySpec(gc) {
  const level = levelById(gc, "county");
  if (!level) return null;
  const vars = [];
  const add = (varId) => {
    if (!varId) return;
    const avail = availabilityFor(gc, varId, "county");
    if (avail && !vars.some((v) => v.var === varId && v.year === avail.year)) {
      vars.push({ var: varId, year: avail.year });
    }
  };
  for (const lead of DEFAULT_COUNTY_LEADS) {
    add(lead);
    if (vars.length >= 1) break;
  }
  if (!vars.length) {
    const first = variablesForLevel(gc, "county")[0];
    if (first) vars.push({ var: first.variable.var, year: first.availability.year });
  }
  if (level.populationVar) add(level.populationVar);
  if (vars.length < 2) {
    for (const extra of DEFAULT_COUNTY_LEADS) {
      add(extra);
      if (vars.length >= 2) break;
    }
  }
  return {
    id: "county",
    name: level.name,
    geo: normalizeGeoSpec({ kind: "geo", level: "county", vars }),
    measure: vars[0]?.var || "",
  };
}

/**
 * Normalizes a geo layer spec `{ kind: "geo", level, vars }`, or returns null if invalid.
 * Deduplicates `(var, year)` pairs while preserving order.
 */
export function normalizeGeoSpec(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (raw.kind && raw.kind !== "geo") return null;
  const level = typeof raw.level === "string" ? raw.level.trim() : "";
  if (!level || level.length > 80) return null;
  const vars = [];
  const seen = new Set();
  for (const item of Array.isArray(raw.vars) ? raw.vars : []) {
    const varId = typeof item === "string" ? item : typeof item?.var === "string" ? item.var.trim() : "";
    const year = typeof item === "object" && item?.year != null ? Number(item.year) : null;
    if (!varId || varId.length > 120) continue;
    if (year != null && (!Number.isInteger(year) || year < 1900 || year > 2100)) continue;
    const key = `${varId}:${year ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    vars.push(year != null ? { var: varId, year } : { var: varId });
    if (vars.length >= MAX_GEO_VARS) break;
  }
  return { kind: "geo", level, vars };
}

/** Stable, unique layer id for a new boundary layer at `levelId` (avoids colliding with `geo_<level>` / `catalog`). */
export function geoLayerId(levelId, existingIds = []) {
  const taken = new Set([...existingIds, "geo_" + levelId, "catalog"]);
  if (!taken.has(levelId)) return levelId;
  let n = 2;
  while (taken.has(levelId + "_" + n)) n++;
  return levelId + "_" + n;
}

/** Returns a new geo spec with `added` variables appended (deduplicated). */
export function addVarsToGeoSpec(spec, added = []) {
  const base = normalizeGeoSpec(spec);
  if (!base) return null;
  return normalizeGeoSpec({ ...base, vars: [...base.vars, ...added] });
}

/** Returns a new geo spec with `(varId, year)` removed. If `year` is omitted, removes all years of `varId`. */
export function removeVarFromGeoSpec(spec, varId, year = null) {
  const base = normalizeGeoSpec(spec);
  if (!base) return null;
  return {
    ...base,
    vars: base.vars.filter((v) => !(v.var === varId && (year == null || v.year === Number(year)))),
  };
}

/** Human-readable subtitle for a boundary layer row: `"Counties · 2 variables"` or `"Counties · 82 areas"`. */
export function describeGeoLayer(layer, gc) {
  const level = levelById(gc, layer?.geo?.level);
  const levelName = level?.name || layer?.geo?.level || "Boundaries";
  const varCount = layer?.geo?.vars?.length || 0;
  if (varCount > 0) return `${levelName} · ${plural(varCount, "variable")}`;
  const n = layer?.collection?.features?.length ?? level?.count ?? 0;
  return `${levelName} · ${number(n)} ${level?.nouns || "areas"}`;
}

/** Credits as one line, each agency once: sources often name the same one ("MARIS · U.S. Census Bureau"). */
export const joinCredits = (credits) => [...new Set(credits.filter(Boolean).flatMap((c) => c.split(" · ")))].join(" · ");

/** Compact attribution string combining the boundary credit and every loaded variable's source credit. */
export function geoLayerCredit(gc, levelId, resolvedItems = []) {
  const level = levelById(gc, levelId);
  const parts = [];
  const add = (text) => parts.push(text);
  for (const item of resolvedItems) {
    const src = sourceById(gc, item.variable.source);
    add(src?.credit || src?.name);
  }
  add(level?.credit);
  return joinCredits(parts);
}

// Columns that identify a place rather than name it.
const ID_COLUMN = /^(geoid|fips|id|ogc_fid|fid)$|_(geoid|fips|id)$/i;
const sameName = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/**
 * The column that names a query's features: the boundary's label when the
 * result has it, else its first text column that isn't an ID, else null.
 * `columns` is [{ name, type }] as DuckDB describes the result.
 */
export function queryLabelField(columns, { labelField, idField } = {}) {
  const own = columns.find((c) => sameName(c.name, labelField));
  if (own) return own.name;
  return columns.find((c) => /^(VARCHAR|ENUM)(\(|$)/i.test(c.type) && !sameName(c.name, idField) && !ID_COLUMN.test(c.name))?.name ?? null;
}

/**
 * Metadata for a query result drawn on a boundary layer's shapes. It keeps
 * what the result still has: the label, the listed fields, and a credit for
 * the boundary plus each of its variables the query returns or names. The
 * boundary's years are left out, because they say nothing about the query.
 */
export function queryLayerMeta(gc, boundary, { columns, sql = "", name, count }) {
  const { id, vintage, bbox, groupField, placeField, populationField, ...meta } = boundary.meta;
  const has = new Set(columns.map((c) => c.name));
  const words = new Set(String(sql).match(/\w+/g) || []);
  const items = gc ? resolveLayerColumns(gc, boundary.geo.level, boundary.geo.vars).items : [];
  const labelField = queryLabelField(columns, meta);
  // The query's own columns come first: they are why the layer was made.
  const known = Object.keys(meta.fields || {});
  const shown = columns.filter((c) => !/^(GEOMETRY|WKB_BLOB|BLOB)/i.test(c.type) && !sameName(c.name, meta.idField) && c.name !== labelField).map((c) => c.name);
  const own = shown.filter((c) => !known.includes(c));
  const kept = (meta.popupFields || []).filter((f) => shown.includes(f));
  return {
    ...meta,
    name,
    count,
    labelField,
    ...(has.has(groupField) && { groupField }),
    ...(has.has(placeField) && { placeField }),
    ...(has.has(populationField) && { populationField }),
    credit: geoLayerCredit(gc, boundary.geo.level, items.filter((i) => has.has(i.alias) || words.has(i.alias))),
    popupFields: [...own, ...kept].slice(0, 8),
    measures: (meta.measures || []).filter((f) => has.has(f)),
    fields: Object.fromEntries(Object.entries(meta.fields || {}).filter(([f]) => has.has(f))),
  };
}

/** Where a layer's data came from: the source its maker entered, then its catalog credit. */
export const layerCredit = (l) => joinCredits([l?.dataSource, l?.meta?.credit]);

/**
 * Migrates legacy polygon library layer IDs in a saved project or share state into
 * `{ kind: "geo", level, vars }` boundary layers using `gc.legacyMap`.
 *
 * - `skipIds`: Set of IDs to leave untouched (e.g. reference layer `"tracts"`, or legacy layers
 *   whose files are already bundled inside a `.rumb` project archive).
 * - `reservedIds`: SQL table names already taken by imports or editable layers.
 * - Preserves stack order, visibility, styles, labels, groups, layerViews, active focus, and
 *   remaps `measure` / `yField` through each legacy entry's `fieldMap`.
 * Returns `{ state, migrated: [{ from, to, level }] }`.
 */
export function migrateLegacyState(saved, gc, { skipIds = new Set(), reservedIds = [] } = {}) {
  if (!saved || !gc?.legacyMap) return { state: saved, migrated: [] };

  const existingIds = new Set([
    ...reservedIds,
    ...(saved.layers || []).map((l) => l.id),
    ...(saved.stack || []).map((e) => (typeof e === "string" ? e : e?.id)).filter(Boolean),
  ]);

  const stackEntries = Array.isArray(saved.stack) ? saved.stack : [];
  const candidateIds = new Set();
  for (const e of stackEntries) {
    const id = typeof e === "string" ? e : e?.id;
    if (id && !skipIds.has(id) && gc.legacyMap[id]) candidateIds.add(id);
  }
  if (saved.active && !skipIds.has(saved.active) && gc.legacyMap[saved.active]) candidateIds.add(saved.active);

  if (!candidateIds.size) return { state: saved, migrated: [] };

  const idMap = new Map(); // legacyId -> new geoLayerId
  const fieldMaps = new Map(); // legacyId -> fieldMap
  const addedLayers = [];
  const migrated = [];

  for (const legacyId of candidateIds) {
    const view = legacyId === saved.active ? saved : saved.layerViews?.[legacyId] || {};
    const extraFields = [view?.yField, ...(view?.model?.xs || [])].filter(Boolean);
    const mig = migrateLegacyLayer(gc, legacyId, { measure: view?.measure, fields: extraFields });
    if (!mig) continue;

    const newId = geoLayerId(mig.level, existingIds);
    existingIds.add(newId);
    idMap.set(legacyId, newId);
    fieldMaps.set(legacyId, gc.legacyMap[legacyId]?.fieldMap || {});

    const level = levelById(gc, mig.level);
    addedLayers.push({
      id: newId,
      name: level?.name || mig.level,
      geo: { kind: "geo", level: mig.level, vars: mig.vars },
      collection: { type: "FeatureCollection", features: [] },
    });
    migrated.push({ from: legacyId, to: newId, level: mig.level, measure: mig.measure });
  }

  if (!idMap.size) return { state: saved, migrated: [] };

  const remapId = (id) => idMap.get(id) || id;
  const remapView = (v, legacyId) => {
    if (!v || typeof v !== "object") return v;
    const fmap = fieldMaps.get(legacyId) || {};
    const mig = migrated.find((m) => m.from === legacyId);
    const next = { ...v };
    if (next.measure && fmap[next.measure]) next.measure = fmap[next.measure];
    else if (!next.measure && mig?.measure) next.measure = mig.measure;
    if (next.yField && fmap[next.yField]) next.yField = fmap[next.yField];
    if (next.model?.xs) next.model = { ...next.model, xs: next.model.xs.map((x) => fmap[x] || x) };
    return next;
  };

  let next = {
    ...saved,
    layers: [...(saved.layers || []), ...addedLayers],
    stack: stackEntries.map((e) => {
      if (typeof e === "string") return remapId(e);
      const mapped = remapId(e.id);
      const counts = Array.isArray(e.counts) ? e.counts.map(remapId) : e.counts;
      return mapped !== e.id || counts !== e.counts ? { ...e, id: mapped, ...(counts ? { counts } : {}) } : e;
    }),
  };

  if (saved.active && idMap.has(saved.active)) {
    next = { ...remapView(next, saved.active), active: idMap.get(saved.active) };
  }
  if (saved.compareLayer && idMap.has(saved.compareLayer)) {
    next.compareLayer = idMap.get(saved.compareLayer);
  }
  if (saved.layerViews && typeof saved.layerViews === "object") {
    const layerViews = {};
    for (const [id, v] of Object.entries(saved.layerViews)) {
      if (idMap.has(id)) layerViews[idMap.get(id)] = remapView(v, id);
      else layerViews[id] = v;
    }
    next.layerViews = layerViews;
  }
  if (saved.filter?.kind === "buffer" && idMap.has(saved.filter.layer)) {
    next.filter = { ...saved.filter, layer: idMap.get(saved.filter.layer) };
  }

  return { state: next, migrated };
}
