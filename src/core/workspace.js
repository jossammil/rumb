// The open workspace's data: the region catalog, its reference files (fetched
// once and kept as Blobs so a project can bundle them), imported files, the
// DuckDB connection and neighbor graphs. No DOM here beyond fetch, File and Blob.
import { loadLibrary, referenceLayer, validateTables } from "../catalog/catalog.js";
import { boundaryViewSQL, fieldMetaFor, levelById, loadGeoCatalog, resolveLayerColumns } from "../catalog/geo-catalog.js";
import { geoLayerCredit, normalizeGeoSpec } from "./geo-layers.js";
import { numericFields } from "./features.js";

export function createWorkspace(catalog, { status = () => {}, onDatabase = () => {}, onTiles = async () => {} } = {}) {
  const ref = referenceLayer(catalog);
  // Project-bundled Blobs (set only when opening a .rumb archive); region
  // assets are fetched on demand from the browser / service-worker cache so
  // large files like tracts.parquet are not pinned in JS memory.
  let blobs = {},
    display = null,
    displayPromise = null,
    neighborData = null,
    inputs = new Map(),
    databasePromise = null,
    refViewCache = null;
  // Contiguity computed for imported polygon layers, by `${layerId}-${rule}`.
  const graphs = new Map();
  // The layer library and the library layers read so far (parsed GeoJSON and neighbors).
  let libraryPromise = null;
  const layerData = new Map(),
    layerGraphs = new Map();
  // Geo-catalog (separated boundaries + Hive-partitioned wide Parquet data), read lazily on first use.
  let geoCatalogPromise = null,
    geoCatalogNow = null;
  const geoBaseCache = new Map(),
    geoGraphs = new Map(),
    geoDataCache = new Map(); // file -> { ids, columns: { col -> array } }
  let activeGeoLayers = [];
  // Attribute tables that join to the reference layer by id (ACS profile, CDC
  // PLACES) and centers of population, listed in tables/index.json and read on
  // first use. `merged` is the reference collection with the loaded tables'
  // columns added to its features' properties.
  let tableIndexPromise = null,
    tableIndex = null,
    merged = null;
  const tableColumns = new Map(),
    centerData = new Map();

  async function asset(name, files = blobs) {
    if (files[name]) return files[name];
    const res = await fetch(catalog.path + name);
    if (!res.ok) throw new Error("Unable to read " + name + " (" + res.status + ").");
    return res.blob();
  }
  async function json(name, files = blobs) {
    if (files[name]) return JSON.parse(await files[name].text());
    const res = await fetch(catalog.path + name);
    if (!res.ok) throw new Error("Unable to read " + name + " (" + res.status + ").");
    return res.json();
  }

  async function loadDisplay() {
    if (display) return display;
    if (!displayPromise) {
      const files = blobs;
      displayPromise = json(ref.files.display, files).then(
        (d) => {
          if (files === blobs) display = d;
          return d;
        },
        (err) => {
          if (files === blobs) displayPromise = null;
          throw err;
        },
      );
    }
    return displayPromise;
  }
  async function neighbors() {
    neighborData ??= await json(ref.files.neighbors);
    return neighborData;
  }

  /** What DuckDB needs to register the reference layer. */
  function reference(files = blobs, geo = display) {
    return {
      table: ref.id,
      loadFile: async () => new File([await asset(ref.files.parquet, files)], ref.files.parquet),
      loadDisplay: () => geo || (files === blobs ? loadDisplay() : json(ref.files.display, files)),
      idField: ref.idField,
      labelField: ref.labelField,
      idText: catalog.region.name + " " + (ref.noun || "feature") + " " + ref.idField,
      ...(ref.tables && {
        attributePrefix: referenceTablePrefix,
        async loadAttribute(name) {
          const index = files === blobs ? await tables() : validateTables(await json(ref.tables, files));
          const table = index.tables.find((t) => referenceTablePrefix + t.id === name);
          if (!table) return null;
          // A pending archive has its own files even before its state is applied.
          if (files !== blobs) return readAttribute(table, files);
          await loadTable(table.id);
          return tableColumns.get(table.id);
        },
      }),
    };
  }
  async function openWith(files, geo, imports, geoLayers) {
    const { openDatabase } = await import("../data/database.js");
    const engine = await openDatabase({ reference: reference(files, geo), geoCatalog: !!catalog.geoCatalog });
    try {
      for (const [name, input] of imports) await engine.importSource(input, name);
      if (geoLayers) await syncGeoViewsWith(engine, geoLayers);
    } catch (error) {
      await engine.close();
      throw error;
    }
    return engine;
  }
  function db() {
    if (!databasePromise) {
      status("Opening browser database…");
      onDatabase("loading");
      databasePromise = openWith(blobs, display, inputs, activeGeoLayers).then(
        (engine) => {
          onDatabase("ready");
          return engine;
        },
        (error) => {
          databasePromise = null;
          onDatabase("idle");
          throw error;
        },
      );
    }
    return databasePromise;
  }

  /** SQL view names for the attribute tables: tract_acs, tract_places. */
  const referenceTablePrefix = (ref.noun || "feature") + "_";
  const sqlTables = (index) =>
    (index?.tables || []).map((t) => ({ id: t.id, name: referenceTablePrefix + t.id, title: t.name }));
  /** The table index ({ tables, centers }), read once; empty when the region has none. */
  function tables() {
    tableIndexPromise ??= (ref.tables ? json(ref.tables) : Promise.resolve({ tables: [], centers: {} })).then(
      (index) => (tableIndex = validateTables(index)),
      (error) => {
        tableIndexPromise = null;
        throw error;
      },
    );
    return tableIndexPromise;
  }
  const tableOf = (field) =>
    tableIndex?.tables.find((t) => t.fields[field] || t.measures.includes(field));
  async function readAttribute(table, files) {
    const data = table.parquet && !files[table.file]
      ? await import("../data/parquet.js").then(async ({ readTable }) =>
          readTable(await (await asset(table.parquet, files)).arrayBuffer()),
        )
      : await json(table.file, files);
    if (!Array.isArray(data.ids) || !data.columns) throw new Error(table.name + " is not a table file.");
    return data;
  }
  /** Reads a table's columns and adds them to the reference features. */
  async function loadTable(id) {
    const index = await tables();
    const table = index.tables.find((t) => t.id === id);
    if (!table) throw new Error("This region has no table called " + id + ".");
    if (!tableColumns.has(id)) {
      const data = await readAttribute(table, blobs);
      tableColumns.set(id, data);
      merged = null;
    }
    return table;
  }
  /** Loads whatever tables the given fields come from. Unknown fields are left alone. */
  async function ensureFields(fields) {
    const wanted = [...new Set(fields.filter(Boolean))];
    if (wanted.length && tiledColumns.size) await loadTiledFields(wanted);
    if (!wanted.length || !ref.tables) return;
    await tables();
    for (const id of new Set(wanted.map((f) => tableOf(f)?.id).filter(Boolean))) await loadTable(id);
  }
  /** The reference features with every loaded table's columns as properties. */
  function referenceCollection() {
    if (!display || !tableColumns.size) return display;
    if (merged?.base === display && merged.count === tableColumns.size) return merged.collection;
    const extra = display.features.map(() => ({}));
    const position = new Map(display.features.map((f, i) => [String(f.properties?.[ref.idField] ?? f.id), i]));
    for (const data of tableColumns.values()) {
      const rows = data.ids.map((id) => position.get(String(id)));
      for (const [name, values] of Object.entries(data.columns))
        rows.forEach((i, k) => {
          if (i != null) extra[i][name] = values[k];
        });
    }
    const collection = {
      ...display,
      features: display.features.map((f, i) => ({ ...f, properties: { ...f.properties, ...extra[i] } })),
    };
    merged = { base: display, count: tableColumns.size, collection };
    return collection;
  }
  /** The region's outline (GeoJSON), for point patterns and density surfaces; read once. */
  let outlinePromise = null;
  function outline() {
    if (!catalog.region.outline) return Promise.reject(new Error("This region has no outline for point patterns."));
    outlinePromise ??= json(catalog.region.outline).catch((error) => {
      outlinePromise = null;
      throw error;
    });
    return outlinePromise;
  }
  /** Centers of population for a layer ({ ids, lon, lat, population }), or null when none ship. */
  async function centers(layerId, geoLevel = null) {
    if (geoLevel && geoCatalogNow) {
      const lvl = levelById(geoCatalogNow, geoLevel);
      if (lvl?.centers) {
        const key = "geo:" + geoLevel;
        if (!centerData.has(key)) centerData.set(key, await json(lvl.centers));
        return centerData.get(key);
      }
    }
    const index = await tables();
    // The table index keys centers by layer id; the reference layer's is its id ("tracts").
    const entry = index.centers?.[layerId];
    if (!entry) return null;
    if (!centerData.has(layerId)) centerData.set(layerId, await json(entry.file));
    return centerData.get(layerId);
  }

  // ---- Geo-catalog: boundaries + column-selective Parquet joins ----------------

  function geoCatalog() {
    geoCatalogPromise ??= loadGeoCatalog(async (file) => json(file.slice(catalog.path.length)), catalog).then(
      (gc) => (geoCatalogNow = gc),
      (error) => {
        geoCatalogPromise = null;
        throw error;
      },
    );
    return geoCatalogPromise;
  }

  async function loadGeoBase(levelId) {
    const gc = await geoCatalog();
    const level = levelById(gc, levelId);
    if (!level) throw new Error("Unknown boundary level: " + levelId);
    if (!geoBaseCache.has(levelId)) {
      const col = await json(level.files.display);
      if (!Array.isArray(col?.features)) throw new Error(level.name + " has no boundary features.");
      geoBaseCache.set(levelId, col);
    }
    return { level, collection: geoBaseCache.get(levelId) };
  }

  async function loadGeoNeighbors(levelId) {
    if (!geoGraphs.has(levelId)) {
      const gc = await geoCatalog();
      const level = levelById(gc, levelId);
      geoGraphs.set(levelId, level?.files?.neighbors ? await json(level.files.neighbors) : null);
    }
    return geoGraphs.get(levelId);
  }

  /** Reads only the missing columns from a Hive-partitioned Parquet file via hyparquet. */
  async function readGeoDataColumns(file, idField, wantedCols) {
    let cached = geoDataCache.get(file);
    const missing = wantedCols.filter((c) => !cached?.columns?.[c]);
    if (missing.length) {
      const { readTable } = await import("../data/parquet.js");
      const buf = await (await asset(file)).arrayBuffer();
      const data = await readTable(buf, { idColumn: idField, names: missing });
      if (!cached) cached = { ids: data.ids, columns: {} };
      Object.assign(cached.columns, data.columns);
      geoDataCache.set(file, cached);
    }
    return cached;
  }

  /**
   * Hydrates a `{ id, name, geo: { kind: "geo", level, vars } }` layer by loading its
   * boundary GeoJSON (cached per level) and joining only the requested variable + companion
   * columns from Hive-partitioned Snappy Parquet files.
   */
  async function hydrateGeoLayer(layer) {
    const gc = await geoCatalog();
    if (!gc) throw new Error("This region does not ship a geo-catalog.");
    const spec = normalizeGeoSpec(layer.geo);
    if (!spec) throw new Error("Invalid boundary layer specification.");
    const { level, collection: base } = await loadGeoBase(spec.level);
    const resolved = resolveLayerColumns(gc, spec.level, spec.vars);

    // Join requested columns from each referenced Parquet file in O(N).
    const extra = base.features.map(() => ({}));
    const position = new Map(base.features.map((f, i) => [String(f.properties?.[level.idField] ?? f.id), i]));
    for (const f of resolved.files) {
      const wantedCols = [...new Set(f.columns.map((c) => c.column))];
      const data = await readGeoDataColumns(f.file, level.idField, wantedCols);
      const rows = data.ids.map((id) => position.get(String(id)));
      for (const { column, alias } of f.columns) {
        const vals = data.columns[column];
        if (!vals) continue;
        rows.forEach((i, k) => {
          if (i != null) extra[i][alias] = vals[k];
        });
      }
    }

    const collection = {
      type: "FeatureCollection",
      features: base.features.map((f, i) => ({
        ...f,
        properties: { ...f.properties, ...extra[i] },
      })),
    };

    // Build rumb-compatible layer metadata (fields, measures, credit, popupFields, populationField).
    const fields = {
      [level.labelField]: { label: level.noun ? level.noun[0].toUpperCase() + level.noun.slice(1) : "Name", format: "text" },
    };
    if (level.groupField) fields[level.groupField] = { label: level.groupField[0].toUpperCase() + level.groupField.slice(1), format: "text" };
    const measures = [];
    for (const item of resolved.items) {
      measures.push(item.alias);
      Object.assign(fields, fieldMetaFor(gc, item));
    }

    const popVar = level.populationVar && measures.includes(level.populationVar) ? level.populationVar : undefined;
    const years = [...new Set(resolved.items.map((i) => i.year))].sort();
    const meta = {
      id: layer.id,
      name: layer.name || level.name,
      group: level.category === "district" ? "Districts" : "Boundaries",
      geometry: "polygon",
      count: base.features.length,
      bbox: level.bbox,
      idField: level.idField,
      labelField: level.labelField,
      ...(level.groupField && { groupField: level.groupField, placeField: level.groupField }),
      ...(popVar && { populationField: popVar }),
      ...(level.files.neighbors && { neighbors: level.files.neighbors }),
      ...(level.centers && { centers: level.centers }),
      ...(level.shoreline && { shoreline: true }),
      geoLevel: level.id,
      vintage: years.length ? years.join(", ") : level.vintage,
      credit: geoLayerCredit(gc, level.id, resolved.items),
      popupFields: [level.labelField, ...measures.slice(0, 6)],
      measures,
      fields,
    };

    const geoSql = boundaryViewSQL(gc, spec.level, spec.vars, { viewName: layer.id });
    return {
      ...layer,
      name: layer.name || level.name,
      geo: spec,
      collection,
      meta,
      geoSql,
      preferredMeasure: measures[0] || "",
    };
  }

  async function syncGeoViewsWith(engine, geoLayers = []) {
    const gc = catalog.geoCatalog ? await geoCatalog().catch(() => null) : null;
    if (!gc) return;
    await engine.registerCatalog(gc);
    for (const layer of geoLayers) {
      if (!layer?.geo) continue;
      const level = levelById(gc, layer.geo.level);
      if (!level) continue;
      await engine.registerGeoLevel(level.id, await (await asset(level.files.parquet)).arrayBuffer());
      const resolved = resolveLayerColumns(gc, level.id, layer.geo.vars);
      const virtualOf = new Map();
      for (const f of resolved.files) {
        const vpath = "rumb_data_" + f.file.replace(/[^a-z0-9_.=-]/gi, "_");
        await engine.registerParquetBuffer(vpath, await (await asset(f.file)).arrayBuffer());
        virtualOf.set(f.file, vpath);
      }
      const sql = boundaryViewSQL(gc, level.id, layer.geo.vars, {
        resolveFile: (file) => virtualOf.get(file),
        includeCompanions: true,
      });
      await engine.syncGeoView(layer.id, sql);
    }
  }

  /** Keeps DuckDB's geo_<level>, catalog, and joined boundary views in sync with state.layers. */
  async function syncGeoViews(layers = []) {
    activeGeoLayers = layers.filter((l) => l?.geo);
    if (!databasePromise || !activeGeoLayers.length) return;
    const engine = await databasePromise;
    await syncGeoViewsWith(engine, activeGeoLayers);
  }

  /** The library of add-on layers, read once on first use. */
  function library() {
    libraryPromise ??= loadLibrary(async (file) => json(file.slice(catalog.path.length)), catalog).catch((error) => {
      libraryPromise = null;
      throw error;
    });
    return libraryPromise;
  }
  /** A library layer's metadata (after library() has resolved), or undefined. */
  const libraryMeta = (id, lib) => lib?.layers.find((l) => l.id === id);
  /**
   * Reads a library layer's features; returns { meta, collection }. A tile
   * layer's features have no geometry (the map draws them from its tiles):
   * their ids, names and places come from its values file, and its other
   * columns as fields need them (ensureFields).
   */
  async function loadLayer(id) {
    // Remembered here too, so a layer added without opening the library has its metadata.
    const meta = libraryMeta(id, (libraryNow = await library()));
    if (!meta) throw new Error("This region has no layer called " + id + ".");
    if (!layerData.has(id)) {
      let collection;
      if (meta.tiled) {
        await onTiles();
        const names = [meta.labelField, meta.placeField].filter(Boolean);
        const { ids, columns } = await (await import("../data/parquet.js")).readColumns(valuesUrl(meta), names, { idColumn: meta.idField });
        collection = {
          type: "FeatureCollection",
          tiled: true,
          features: ids.map((fid, i) => ({
            type: "Feature",
            id: fid,
            geometry: null,
            properties: Object.fromEntries([[meta.idField, fid], ...names.map((n) => [n, columns[n][i]])]),
          })),
        };
        tiledColumns.set(id, new Set([meta.idField, ...names]));
      } else collection = await json(meta.file);
      if (!Array.isArray(collection.features)) throw new Error(meta.name + " has no features.");
      layerData.set(id, collection);
    }
    return { meta, collection: layerData.get(id) };
  }
  // Tile layers: the columns read so far, by layer id.
  const tiledColumns = new Map();
  const valuesUrl = (meta) => new URL(catalog.path + meta.values, globalThis.location?.href || "http://localhost/").href;
  /** A field and the fields its meaning rests on (margin of error, counts, limits, pooling). */
  const withRelated = (meta, field) => {
    const info = meta.fields?.[field];
    if (!info) return [];
    const pool = info.pool || {};
    return [field, info.moe, info.count, info.universe, info.lcl, info.ucl, pool.numerator, pool.denominator, pool.weight, pool.flag]
      .filter((f) => f && meta.fields[f]);
  };
  /** Tile layer fields named here that are not read yet, by layer id. */
  function tiledMissing(fields) {
    const out = new Map();
    for (const [id, have] of tiledColumns) {
      const meta = libraryMeta(id, libraryNow);
      const want = [...new Set(fields.filter(Boolean).flatMap((f) => withRelated(meta, f)))].filter((f) => !have.has(f));
      if (want.length) out.set(id, want);
    }
    return out;
  }
  /** Reads tile layer columns and adds them to that layer's features (a new collection). */
  async function loadTiledFields(fields) {
    for (const [id, want] of tiledMissing(fields)) {
      const meta = libraryMeta(id, libraryNow);
      const { ids, columns } = await (await import("../data/parquet.js")).readColumns(valuesUrl(meta), want, { idColumn: meta.idField });
      const before = layerData.get(id);
      if (ids.length !== before.features.length || ids.some((x, i) => x !== before.features[i].id))
        throw new Error(meta.name + "'s values do not line up with its features.");
      layerData.set(id, {
        ...before,
        features: before.features.map((f, i) => {
          const properties = { ...f.properties };
          for (const name of want) properties[name] = columns[name][i];
          return { ...f, properties };
        }),
      });
      for (const name of want) tiledColumns.get(id).add(name);
    }
  }
  /** Queen and rook neighbors of a library polygon layer, keyed by feature id. */
  async function loadLayerNeighbors(id) {
    if (!layerGraphs.has(id)) {
      const meta = libraryMeta(id, await library());
      layerGraphs.set(id, meta?.neighbors ? await json(meta.neighbors) : null);
    }
    return layerGraphs.get(id);
  }

  /**
   * The base/ files a project carries: the reference files always; Compare's
   * reference when used; and the files of library layers in the saved stack.
   * `optional` takes the saved state so a restore can find them.
   */
  const projectFiles = () => ({
    required: [ref.files.display, ref.files.parquet, ref.files.neighbors, ref.files.sources].filter(Boolean),
    optional: (state) => {
      const geoFiles = [];
      const hasGeo = (state?.layers || []).some((l) => l.geo);
      if (hasGeo && catalog.geoCatalog && geoCatalogNow) {
        geoFiles.push(catalog.geoCatalog);
        for (const l of state.layers) {
          if (!l.geo) continue;
          const lvl = levelById(geoCatalogNow, l.geo.level);
          if (lvl) geoFiles.push(lvl.files.display, lvl.files.parquet, lvl.files.neighbors);
          try {
            for (const f of resolveLayerColumns(geoCatalogNow, l.geo.level, l.geo.vars).files) geoFiles.push(f.file);
          } catch {}
        }
      }
      return [
        ref.compare?.reference,
        ...(tableColumns.size ? [ref.tables, ...[...tableColumns.keys()].map((id) => tableIndex.tables.find((t) => t.id === id).file)] : []),
        ...(state?.stack || []).flatMap((e) => {
          const meta = libraryMeta(e.id, libraryNow);
          return meta ? [meta.file, meta.neighbors] : [];
        }),
        ...new Set(geoFiles),
      ].filter(Boolean);
    },
  });
  let libraryNow = null;

  return {
    catalog,
    ref,
    /** Whether the database has been asked for (it opens on first use). */
    opened: () => !!databasePromise,
    asset,
    loadDisplay,
    neighbors,
    graphs,
    projectFiles,
    /** The library: a promise of { groups, layers }. */
    library: () => library().then((lib) => (libraryNow = lib)),
    geoCatalog,
    geoCatalogNow: () => geoCatalogNow,
    loadGeoBase,
    loadGeoNeighbors,
    geoNeighbors: (levelId) => geoGraphs.get(levelId) ?? undefined,
    hydrateGeoLayer,
    syncGeoViews,
    loadLayer,
    loadLayerNeighbors,
    /** The table index: a promise of { tables, centers }. */
    tables,
    /** The attribute tables' SQL views ({ id, name, title }), once the index is read. */
    sqlTables: () => sqlTables(tableIndex),
    loadTable,
    ensureFields,
    centers,
    outline,
    /** The table metadata a reference field comes from, once the index is read. */
    tableOf,
    /** A table field's metadata, or undefined. */
    tableField: (field) => tableOf(field)?.fields[field],
    /** Table fields named here whose values are not loaded yet. */
    missingFields: (fields) => {
      const tiled = new Set([...tiledMissing(fields).values()].flat());
      return fields.filter((f) => {
        const t = f && tableOf(f);
        return (t && !tableColumns.has(t.id)) || tiled.has(f);
      });
    },
    /** A library layer's neighbor graph ({ queen, rook }) once loaded, or undefined. */
    layerNeighbors: (id) => layerGraphs.get(id) ?? undefined,
    /** A loaded library layer's features, or undefined. */
    layerCollection: (id) => layerData.get(id),
    /** A library layer's metadata once the library is loaded, or undefined. */
    meta: (id) => libraryMeta(id, libraryNow),
    db,
    reference,
    get display() {
      return display;
    },
    get neighborData() {
      return neighborData;
    },
    get inputs() {
      return inputs;
    },
    get databaseOpen() {
      return !!databasePromise;
    },
    /** The reference layer as a map layer, memoized per collection version. */
    referenceView() {
      const collection = referenceCollection();
      if (refViewCache?.collection !== collection) {
        refViewCache = {
          id: ref.id,
          name: ref.name,
          collection,
          builtIn: true,
          reference: true,
          referenceFields: true,
        };
      }
      return refViewCache;
    },
    /** Fields that can color a layer. */
    fieldList(layer) {
      if (layer.id === ref.id) return [...ref.measures, ...(tableIndex?.tables.flatMap((t) => t.measures) || [])];
      if (layer.geo) return layer.meta?.measures || [];
      if (layer.library) return layer.meta.measures;
      return numericFields(layer.collection.features);
    },
    /**
     * Opens a project's files in a fresh database before anything is replaced,
     * so a bad archive leaves the open workspace as it was. Returns a commit().
     */
    async stage({ base, inputs: nextInputs }) {
      const files = { ...base };
      const geo = files[ref.files.display] ? JSON.parse(await files[ref.files.display].text()) : null,
        graph = files[ref.files.neighbors] ? JSON.parse(await files[ref.files.neighbors].text()) : null;
      if (base && (!Array.isArray(geo?.features) || !graph?.queen || !graph?.rook))
        throw new Error("Project contains invalid reference geography or weights.");
      const engine = nextInputs.size ? await openWith(files, geo, nextInputs) : null;
      return {
        display: geo,
        commit() {
          const previous = databasePromise;
          graphs.clear();
          layerData.clear();
          layerGraphs.clear();
          geoBaseCache.clear();
          geoGraphs.clear();
          geoDataCache.clear();
          tableIndexPromise = null;
          tableIndex = null;
          tableColumns.clear();
          centerData.clear();
          activeGeoLayers = [];
          merged = null;
          blobs = files;
          display = geo;
          displayPromise = geo ? Promise.resolve(geo) : null;
          neighborData = graph;
          inputs = nextInputs;
          databasePromise = engine ? Promise.resolve(engine) : null;
          onDatabase(engine ? "ready" : "idle");
          if (previous) previous.then((old) => old.close()).catch(() => {});
        },
      };
    },
  };
}
