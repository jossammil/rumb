// The open workspace's data: the region catalog, its reference files (fetched
// once and kept as Blobs so a project can bundle them), imported files, the
// DuckDB connection and neighbor graphs. No DOM here beyond fetch, File and Blob.
import { loadLibrary, referenceLayer, validateTables } from "../catalog/catalog.js";
import { numericFields } from "./features.js";

export function createWorkspace(catalog, { status = () => {}, onDatabase = () => {}, onTiles = async () => {} } = {}) {
  const ref = referenceLayer(catalog);
  // Project-bundled Blobs (set only when opening a .rumb archive); region
  // assets are fetched on demand from the browser / service-worker cache so
  // large files like tracts.parquet are not pinned in JS memory.
  let blobs = {},
    display = null,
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
  // Attribute tables that join to the reference layer by id (ACS profile, CDC
  // PLACES) and centers of population, listed in tables/index.json and read on
  // first use. `merged` is the reference collection with the loaded tables'
  // columns added to its features' properties.
  let tableIndexPromise = null,
    tableIndex = null,
    merged = null;
  const tableColumns = new Map(),
    centerData = new Map();

  async function asset(name) {
    if (blobs[name]) return blobs[name];
    const res = await fetch(catalog.path + name);
    if (!res.ok) throw new Error("Unable to read " + name + " (" + res.status + ").");
    return res.blob();
  }
  async function json(name) {
    if (blobs[name]) return JSON.parse(await blobs[name].text());
    const res = await fetch(catalog.path + name);
    if (!res.ok) throw new Error("Unable to read " + name + " (" + res.status + ").");
    return res.json();
  }

  async function loadDisplay() {
    display = await json(ref.files.display);
    return display;
  }
  async function neighbors() {
    neighborData ??= await json(ref.files.neighbors);
    return neighborData;
  }

  /** What DuckDB needs to register the reference layer. */
  async function reference(files = blobs, geo = display) {
    const parquet = files[ref.files.parquet] || (await asset(ref.files.parquet));
    return {
      table: ref.id,
      file: new File([parquet], ref.files.parquet),
      display: geo,
      idField: ref.idField,
      labelField: ref.labelField,
      idText: catalog.region.name + " " + (ref.noun || "feature") + " " + ref.idField,
    };
  }
  async function openWith(files, geo, imports) {
    const { openDatabase } = await import("../data/database.js");
    const engine = await openDatabase({ reference: await reference(files, geo) });
    try {
      for (const [name, input] of imports) await engine.importSource(input, name);
    } catch (error) {
      await engine.close();
      throw error;
    }
    // Attribute tables join by id in SQL too. Without them (offline before they
    // were saved), the database still opens.
    try {
      for (const t of sqlTables(await tables())) {
        await loadTable(t.id);
        await engine.addTable(t.name, tableColumns.get(t.id), ref.idField);
      }
    } catch {}
    return engine;
  }
  function db() {
    if (!databasePromise) {
      status("Opening browser database…");
      onDatabase("loading");
      databasePromise = openWith(blobs, display, inputs).then(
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
  const sqlTables = (index) =>
    (index?.tables || []).map((t) => ({ id: t.id, name: (ref.noun || "feature") + "_" + t.id, title: t.name }));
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
  /** Reads a table's columns and adds them to the reference features. */
  async function loadTable(id) {
    const index = await tables();
    const table = index.tables.find((t) => t.id === id);
    if (!table) throw new Error("This region has no table called " + id + ".");
    if (!tableColumns.has(id)) {
      // The Parquet copy when the region has one (hyparquet, a lazy chunk), else JSON.
      const data = table.parquet
        ? await import("../data/parquet.js").then(async ({ readTable }) =>
            readTable(await (await asset(table.parquet)).arrayBuffer()),
          )
        : await json(table.file);
      if (!Array.isArray(data.ids) || !data.columns) throw new Error(table.name + " is not a table file.");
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
  async function centers(layerId) {
    const index = await tables();
    // The table index keys centers by layer id; the reference layer's is its id ("tracts").
    const entry = index.centers?.[layerId];
    if (!entry) return null;
    if (!centerData.has(layerId)) centerData.set(layerId, await json(entry.file));
    return centerData.get(layerId);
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
    optional: (state) => [
      ref.compare?.reference,
      ...(tableColumns.size ? [ref.tables, ...[...tableColumns.keys()].map((id) => tableIndex.tables.find((t) => t.id === id).file)] : []),
      ...(state?.stack || []).flatMap((e) => {
        const meta = libraryMeta(e.id, libraryNow);
        return meta ? [meta.file, meta.neighbors] : [];
      }),
    ].filter(Boolean),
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
      if (layer.library) return layer.meta.measures;
      return numericFields(layer.collection.features);
    },
    /**
     * Opens a project's files in a fresh database before anything is replaced,
     * so a bad archive leaves the open workspace as it was. Returns a commit().
     */
    async stage({ base, inputs: nextInputs }) {
      const geo = JSON.parse(await base[ref.files.display].text()),
        graph = JSON.parse(await base[ref.files.neighbors].text());
      if (!Array.isArray(geo.features) || !graph.queen || !graph.rook)
        throw new Error("Project contains invalid reference geography or weights.");
      const engine = nextInputs.size ? await openWith(base, geo, nextInputs) : null;
      return {
        display: geo,
        commit() {
          const previous = databasePromise;
          graphs.clear();
          layerData.clear();
          layerGraphs.clear();
          merged = null;
          blobs = { ...base };
          display = geo;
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
