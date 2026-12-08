// DuckDB-Wasm in a worker: registers the reference layer and imported files as
// views, checks that SQL is one SELECT, and streams results to the map or CSV.
import {
  AsyncDuckDB,
  ConsoleLogger,
  DuckDBDataProtocol,
  LogLevel,
} from "@duckdb/duckdb-wasm";
import { baseName, detectXY, layerTableName, MissingCRS, specOf, stemOf } from "./formats.js";
import { ident, queryTables, sqlString } from "./sql.js";
import { createTableSQL, invalidSQL, tableRows } from "../edit/model.js";

const appURL = (path) => new URL(path, document.baseURI).href;
const geoTypes = new Set(["GEOMETRY", "WKB_BLOB"]);
const isGeo = (type) => geoTypes.has(type) || type.startsWith("GEOMETRY(");
const keyNames =
  /^(geo_?id(?:fq)?|geoid\d{2}|statefp|countyfp|tractce|fips|zip(?:code)?|zcta5ce\d{2})$/i;
const geometryLimit = 32 * 1024 * 1024;

function safeLimit(value, max) {
  if (!Number.isInteger(value) || value < 1 || value > max)
    throw new Error("The result limit must be between 1 and " + max + ".");
  return value;
}
function plain(value) {
  if (typeof value === "bigint")
    return Number.isSafeInteger(Number(value))
      ? Number(value)
      : value.toString();
  if (value instanceof Uint8Array)
    return "[binary, " + value.length + " bytes]";
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value.toJSON === "function") return plain(value.toJSON());
  if (Array.isArray(value) || ArrayBuffer.isView(value))
    return Array.from(value, plain);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, plain(v)]),
    );
  return value;
}
function convertRows(table) {
  return Array.from(table, (row) => plain(row.toJSON()));
}
function columnList(table) {
  return convertRows(table).map((row) => ({
    name: row.column_name,
    type: row.column_type,
  }));
}

// The build copies DuckDB into a folder named for its version (scripts/build.mjs).
const DUCKDB = __DUCKDB_FOLDER__;
async function startRuntime() {
  const worker = new Worker(
    appURL(DUCKDB + "/duckdb-browser-eh.worker.js"),
  );
  const engine = new AsyncDuckDB(new ConsoleLogger(LogLevel.WARNING), worker);
  try {
    await engine.instantiate(appURL(DUCKDB + "/duckdb-eh.wasm"));
    await engine.open({
      maximumThreads: 1,
      query: { castDecimalToDouble: true },
    });
    const conn = await engine.connect();
    const repo = appURL(DUCKDB + "/extensions");
    await conn.query("SET custom_extension_repository = " + sqlString(repo));
    await conn.query("LOAD parquet; LOAD json; LOAD spatial");
    return { engine, conn };
  } catch (error) {
    await engine.terminate();
    throw error;
  }
}

/**
 * Opens DuckDB. The reference descriptor can supply a GeoParquet File and
 * display collection directly, or load them only when a query needs them.
 */
export async function openDatabase({ reference, geoCatalog = false }) {
  if (!reference?.file && !reference?.loadFile) throw new Error("The reference layer's GeoParquet file is missing.");
  const { table: refTable, idField, labelField, display, idText } = reference;
  const { engine, conn } = await startRuntime();
  const sources = new Map();
  let nextFile = 0;
  const execute = async (sql) => convertRows(await conn.query(sql));
  const describe = async (sql) =>
    columnList(await conn.query("DESCRIBE " + sql));
  const count = async (name) =>
    Number((await execute("SELECT count(*) AS n FROM " + ident(name)))[0].n);
  let displayIndex;
  const checkSource = (name) => {
    if (!sources.has(name)) throw new Error("Unknown source " + name);
    return sources.get(name);
  };
  const reservedPrefix = (name) =>
    (reference.attributePrefix && name.startsWith(reference.attributePrefix)) ||
    (geoCatalog && name.startsWith("geo_"));
  const reservedName = (name) => name === refTable || (geoCatalog && name === "catalog") || reservedPrefix(name);

  async function ensureSource(name) {
    if (sources.has(name)) return;
    if (name === refTable) {
      const file = reference.file || await reference.loadFile();
      await addSource({ files: [file], main: file.name, reader: "parquet" }, name, { materialize: true });
    } else if (reference.attributePrefix && name.startsWith(reference.attributePrefix)) {
      const data = await reference.loadAttribute(name);
      if (data) await addTable(name, data, idField);
    }
  }

  // Parsing through DuckDB accepts its SQL dialect, including CTEs, while ensuring
  // that previews, exports and map layers all run one SELECT.
  async function selectStatement(input) {
    const sql = input.trim().replace(/;+\s*$/, "");
    if (!sql) throw new Error("Enter a SELECT query.");
    const [{ parsed }] = await execute(
      "SELECT json_serialize_sql(" + sqlString(sql) + ")::VARCHAR AS parsed",
    );
    const ast = JSON.parse(parsed);
    if (ast.error)
      throw new Error(ast.error_message || "Enter one SELECT query.");
    if (ast.statements?.length !== 1)
      throw new Error("Use one SELECT query at a time.");
    const tables = queryTables(ast);
    for (const name of tables) await ensureSource(name);
    return { sql, tables };
  }
  async function queryInfo(input) {
    const { sql, tables } = await selectStatement(input);
    return { tables, columns: await describe("SELECT * FROM (" + sql + ") AS described") };
  }
  async function inspect(name) {
    const info = checkSource(name);
    return {
      name,
      columns: info.columns.map((c) => ({ ...c })),
      geometry: info.geometry,
      rows: info.rows,
    };
  }

  async function parquetInfo(file) {
    const rows = await execute(
      "SELECT decode(value) AS metadata FROM parquet_kv_metadata(" +
        sqlString(file) +
        ") WHERE key = 'geo'::BLOB",
    );
    if (!rows.length) return null;
    const metadata = JSON.parse(rows[0].metadata);
    const column = metadata.primary_column;
    const spec = metadata.columns?.[column];
    if (!column || !spec)
      throw new Error(
        "GeoParquet metadata is missing its primary geometry definition.",
      );
    if ("crs" in spec && !spec.crs)
      throw new Error(
        "This GeoParquet file declares an unknown CRS. Assign its CRS before import.",
      );
    const crs = spec.crs;
    let sourceCRS = "OGC:CRS84";
    if (crs) {
      sourceCRS =
        crs.id?.authority && crs.id?.code
          ? crs.id.authority + ":" + crs.id.code
          : typeof crs === "string"
            ? crs
            : JSON.stringify(crs);
    }
    return { column, sourceCRS };
  }
  const crsOf = (crs) =>
    crs?.auth_name && crs?.auth_code ? crs.auth_name + ":" + crs.auth_code : crs?.wkt || null;
  let excel = null;
  const loadExcel = () => (excel ||= conn.query("LOAD excel").catch((e) => {
    excel = null;
    throw e;
  }));

  /** Registers a dataset's files together in a folder of their own. */
  async function register(spec) {
    const dir = "source_" + ++nextFile;
    const paths = [];
    try {
      for (const file of spec.files) {
        const path = dir + "/" + baseName(file.name);
        await engine.registerFileHandle(path, file, DuckDBDataProtocol.BROWSER_FILEREADER, true);
        paths.push(path);
      }
    } catch (error) {
      for (const p of paths) await engine.dropFile(p).catch(() => {});
      throw error;
    }
    return { paths, main: dir + "/" + baseName(spec.main) };
  }
  const unregister = async ({ paths }) => {
    for (const p of paths) await engine.dropFile(p).catch(() => {});
  };

  /** A GDAL dataset's layers: [{ name, count, geometry, column, crs }]. */
  async function gdalLayers(path) {
    const [row] = await execute(
      "SELECT driver_short_name AS driver, layers FROM ST_Read_Meta(" + sqlString(path) + ")",
    );
    if (!row?.layers?.length)
      throw new Error("rumb could not read " + baseName(path) + ". The file may be damaged, or in a form the browser cannot read.");
    return {
      driver: row.driver,
      layers: row.layers.map((l) => {
        const field = l.geometry_fields?.[0];
        return {
          name: l.name,
          count: Number.isFinite(l.feature_count) && l.feature_count >= 0 ? l.feature_count : null,
          geometry: field?.type || null,
          column: field ? field.name || "geom" : null,
          crs: field ? crsOf(field.crs) : null,
        };
      }),
    };
  }

  /** The table expression of a delimited text file or a workbook. */
  async function tableReader(path, reader) {
    if (reader === "xlsx") {
      await loadExcel();
      return "read_xlsx(" + sqlString(path) + ", header=true)";
    }
    let read = "read_csv(" + sqlString(path) + ", header=true, sample_size=20480";
    const columns = await describe("SELECT * FROM " + read + ", all_varchar=true)");
    const ids = columns.filter((c) => keyNames.test(c.name));
    if (ids.length) read += ", types={" + ids.map((c) => sqlString(c.name) + ": 'VARCHAR'").join(", ") + "}";
    return read + ")";
  }

  // Coordinates from columns: a point from x and y, or geometry from WKT.
  const coordsExpr = (coords) =>
    coords.wkt
      ? "TRY(ST_GeomFromText(" + ident(coords.wkt) + "))"
      : "ST_Point(TRY_CAST(" + ident(coords.x) + " AS DOUBLE), TRY_CAST(" + ident(coords.y) + " AS DOUBLE))";

  /**
   * What a dataset holds, before it is imported: its GDAL layers (name, count,
   * geometry type, CRS), or a table's columns, the coordinates it seems to
   * have ({ x, y } or { wkt }) and their extent.
   */
  async function probe(input) {
    const spec = specOf(input);
    const reg = await register(spec);
    try {
      if (spec.reader === "gdal") return { reader: "gdal", ...(await gdalLayers(reg.main)) };
      if (spec.reader === "parquet") {
        const spatial = await parquetInfo(reg.main);
        return { reader: "parquet", layers: [{ name: stemOf(spec.main), geometry: spatial ? "Geometry" : null, crs: spatial?.sourceCRS || null }] };
      }
      const from = await tableReader(reg.main, spec.reader);
      const columns = await describe("SELECT * FROM " + from);
      const coords = detectXY(columns);
      let extent = null;
      if (coords) {
        const g = coordsExpr(coords);
        const [e] = await execute(
          "SELECT min(ST_XMin(g)) AS minX, min(ST_YMin(g)) AS minY, max(ST_XMax(g)) AS maxX, max(ST_YMax(g)) AS maxY, count(g) AS n, count(*) AS total FROM (SELECT " +
            g +
            " AS g FROM " +
            from +
            ")",
        );
        if (e?.n) extent = e;
      }
      const [{ n }] = await execute("SELECT count(*) AS n FROM " + from);
      return { reader: spec.reader, columns, coords: extent ? coords : null, extent, rows: n };
    } finally {
      await unregister(reg);
    }
  }

  /**
   * The SQL a dataset reads from, and where its geometry is:
   * { from, spatial: { column | expr, sourceCRS } }.
   */
  async function readerFor(spec, main, { layer, crs, coords } = {}) {
    if (spec.reader === "parquet") return { from: "read_parquet(" + sqlString(main) + ")", spatial: await parquetInfo(main) };
    if (spec.reader === "gdal") {
      const { layers } = await gdalLayers(main);
      const chosen = layer == null ? layers[0] : layers.find((l) => l.name === layer);
      if (!chosen) throw new Error(baseName(spec.main) + " has no layer named " + layer + ".");
      const from = "ST_Read(" + sqlString(main) + (layers.length > 1 ? ", layer=" + sqlString(chosen.name) : "") + ")";
      if (!chosen.geometry) return { from };
      const sourceCRS = crs || chosen.crs;
      if (!sourceCRS) throw new MissingCRS(baseName(spec.main));
      return { from, spatial: { column: chosen.column, sourceCRS } };
    }
    const from = await tableReader(main, spec.reader);
    if (!coords) return { from };
    return {
      from,
      spatial: {
        expr: coordsExpr(coords),
        replace: coords.wkt || null,
        sourceCRS: crs || "EPSG:4326",
      },
    };
  }

  async function addSource(input, name, choices = {}) {
    if (sources.has(name)) throw new Error("A layer named " + name + " already exists.");
    const spec = specOf(input);
    const reg = await register(spec);
    try {
      const { from, spatial } = await readerFor(spec, reg.main, choices);
      const fields = await describe("SELECT * FROM " + from);
      let select = "SELECT * FROM " + from;
      if (spatial) {
        let expr, drop;
        if (spatial.expr) {
          expr = spatial.expr;
          drop = spatial.replace;
        } else {
          const field = fields.find((c) => c.name === spatial.column) || fields.find((c) => isGeo(c.type));
          if (!field) throw new Error("Could not find the primary geometry field in " + name + ".");
          drop = field.name;
          expr = field.type === "BLOB" || field.type === "WKB_BLOB" ? "ST_GeomFromWKB(" + ident(field.name) + ")" : ident(field.name);
        }
        // Keep every attribute; a pre-existing ordinary column named geometry would be ambiguous.
        if (drop !== "geometry" && fields.some((c) => c.name.toLowerCase() === "geometry"))
          throw new Error("Rename the non-spatial geometry attribute before import.");
        if (!/^(EPSG:4326|OGC:CRS84|OGC:CRS84H)$/i.test(spatial.sourceCRS))
          expr = "ST_Transform(" + expr + ", " + sqlString(spatial.sourceCRS) + ", 'EPSG:4326', always_xy:=true)";
        select = "SELECT * " + (drop ? "EXCLUDE (" + ident(drop) + ")" : "") + ", " + expr + " AS geometry FROM " + from;
      }
      if (choices.materialize) {
        await conn.query("CREATE TEMP TABLE " + ident(name) + " AS " + select);
      } else {
        await conn.query("CREATE TEMP VIEW " + ident(name) + " AS " + select);
      }
      const columns = await describe("SELECT * FROM " + ident(name));
      const geometry = columns.find((c) => isGeo(c.type))?.name || null;
      const rows = await count(name);
      // Validate the transform before registering the view. Unknown CRS errors then surface at import.
      if (geometry)
        await conn.query(
          "SELECT ST_AsText(ST_Centroid(" + ident(geometry) + ")) FROM " + ident(name) + " WHERE " + ident(geometry) + " IS NOT NULL LIMIT 1",
        );
      // A materialized temp table holds its own decoded copy, so drop the raw input buffer.
      if (choices.materialize) await unregister(reg);
      sources.set(name, { paths: choices.materialize ? [] : reg.paths, columns, geometry, rows });
      return inspect(name);
    } catch (error) {
      await conn.query((choices.materialize ? "DROP TABLE IF EXISTS " : "DROP VIEW IF EXISTS ") + ident(name)).catch(() => {});
      await unregister(reg);
      throw error;
    }
  }
  /**
   * Registers a columnar attribute table ({ ids, columns }) as a view, keyed
   * by idName, so SQL can join it to the reference layer.
   */
  async function addTable(name, data, idName) {
    if (sources.has(name)) return inspect(name);
    const names = Object.keys(data.columns);
    const lines = [[idName, ...names].join(",")];
    data.ids.forEach((id, i) => lines.push([id, ...names.map((n) => data.columns[n][i] ?? "")].join(",")));
    const path = "table_" + ++nextFile + ".csv";
    await engine.registerFileBuffer(path, new TextEncoder().encode(lines.join("\n")));
    const from =
      "read_csv(" + sqlString(path) + ", header=true, sample_size=-1, types={" + sqlString(idName) + ": 'VARCHAR'})";
    await conn.query("CREATE TEMP VIEW " + ident(name) + " AS SELECT * FROM " + from);
    const columns = await describe("SELECT * FROM " + ident(name));
    sources.set(name, { paths: [path], columns, geometry: null, rows: data.ids.length });
    return inspect(name);
  }
  // Virtual Parquet buffers registered for geo-catalog boundary/data views (keyed by virtual path).
  const geoBuffers = new Set();
  async function registerParquetBuffer(virtualPath, buffer) {
    if (geoBuffers.has(virtualPath)) return virtualPath;
    await engine.registerFileBuffer(virtualPath, new Uint8Array(buffer));
    geoBuffers.add(virtualPath);
    return virtualPath;
  }
  /** Registers a geo-catalog boundary level (`geo_<level>`) from its GeoParquet bytes. */
  async function registerGeoLevel(levelId, buffer) {
    const viewName = "geo_" + levelId;
    if (sources.has(viewName)) return inspect(viewName);
    const virtualPath = "rumb_geo_" + levelId + ".parquet";
    await registerParquetBuffer(virtualPath, buffer);
    const fields = await describe("SELECT * FROM read_parquet(" + sqlString(virtualPath) + ")");
    const gField = fields.find((c) => c.name === "geometry") || fields.find((c) => isGeo(c.type));
    const gExpr = gField && (gField.type === "BLOB" || gField.type === "WKB_BLOB")
      ? "ST_GeomFromWKB(" + ident(gField.name) + ")"
      : gField ? ident(gField.name) : null;
    const select = gField
      ? "SELECT * EXCLUDE (" + ident(gField.name) + "), " + gExpr + " AS geometry FROM read_parquet(" + sqlString(virtualPath) + ")"
      : "SELECT * FROM read_parquet(" + sqlString(virtualPath) + ")";
    await conn.query("CREATE OR REPLACE TEMP VIEW " + ident(viewName) + " AS " + select);
    const columns = await describe("SELECT * FROM " + ident(viewName));
    const geometry = columns.find((c) => isGeo(c.type))?.name || null;
    const rows = await count(viewName);
    sources.set(viewName, { paths: [], columns, geometry, rows, geoView: true });
    return inspect(viewName);
  }
  /** Registers the long-form `catalog` table from geo/catalog.json so SQL can browse available variables. */
  async function registerCatalog(gc) {
    if (!gc?.variables || sources.has("catalog")) return sources.has("catalog") ? inspect("catalog") : null;
    const rows = [];
    for (const v of gc.variables) {
      for (const a of v.availability) {
        rows.push({
          var: v.var,
          label: v.label,
          topic: v.topic,
          source: v.source,
          level: a.level,
          year: a.year,
          file: a.file,
          column: a.column,
          boundary: a.boundary,
        });
      }
    }
    const vpath = "rumb_geo_catalog.json";
    await engine.registerFileBuffer(vpath, new TextEncoder().encode(JSON.stringify(rows)));
    await conn.query("CREATE OR REPLACE TEMP TABLE catalog AS SELECT * FROM read_json_auto(" + sqlString(vpath) + ")");
    await engine.dropFile(vpath).catch(() => {});
    const columns = await describe("SELECT * FROM catalog");
    sources.set("catalog", { paths: [], columns, geometry: null, rows: rows.length });
    return inspect("catalog");
  }
  /** Creates or replaces a joined boundary layer view in DuckDB from a SELECT query. */
  async function syncGeoView(viewName, selectSQL) {
    if (sources.has(viewName) && !sources.get(viewName).geoView)
      throw new Error("A table named " + viewName + " is already in use. Choose a different boundary layer.");
    await conn.query("CREATE OR REPLACE TEMP VIEW " + ident(viewName) + " AS " + selectSQL);
    const columns = await describe("SELECT * FROM " + ident(viewName));
    const geometry = columns.find((c) => isGeo(c.type))?.name || null;
    const rows = await count(viewName);
    sources.set(viewName, { paths: [], columns, geometry, rows, geoView: true });
    return inspect(viewName);
  }
  /** A free table name: the preferred one, or base, base_2, base_3… */
  function freeName(base) {
    if (reservedPrefix(base)) base = "import_" + base;
    let name = base, n = 2;
    while (sources.has(name) || reservedName(name)) name = base + "_" + n++;
    return name;
  }
  /**
   * Imports a dataset (an import spec, or one File) as a view. A saved
   * project passes its table name; otherwise the name comes from the file
   * (and the layer, for files that hold several).
   */
  async function importSource(input, preferredName, choices = {}) {
    if (preferredName && !/^[a-z_][a-z0-9_]*$/.test(preferredName)) throw new Error("Invalid saved SQL table name.");
    if (preferredName === refTable) throw new Error("That name is used by the reference table.");
    const spec = specOf(input);
    const name = preferredName || freeName(layerTableName(spec.main, choices.layer, choices.many));
    return addSource(spec, name, { ...spec.choices, ...choices });
  }
  const importFile = (file, preferredName) => importSource(file, preferredName);
  /**
   * GeoJSON geometries in longitude and latitude, reprojected to a CRS by
   * PROJ, in the same order (null stays null).
   */
  async function reproject(geometries, code) {
    const path = "rumb_reproject_" + crypto.randomUUID() + ".geojson";
    const collection = {
      type: "FeatureCollection",
      features: geometries.map((geometry, i) => ({ type: "Feature", properties: { rumb_i: i }, geometry })),
    };
    await engine.registerFileBuffer(path, new TextEncoder().encode(JSON.stringify(collection)));
    try {
      const rows = await execute(
        "SELECT rumb_i, ST_AsGeoJSON(ST_Transform(geom, 'EPSG:4326', " + sqlString(code) + ", always_xy:=true))::VARCHAR AS g FROM ST_Read(" + sqlString(path) + ")",
      );
      const out = new Array(geometries.length).fill(null);
      for (const r of rows) out[r.rumb_i] = r.g ? JSON.parse(r.g) : null;
      return out;
    } finally {
      await engine.dropFile(path).catch(() => {});
    }
  }
  /** Drops an imported table and its files. */
  async function dropTable(name) {
    const info = sources.get(name);
    if (!info || name === refTable) return;
    await conn.query((info.editable ? "DROP TABLE IF EXISTS " : "DROP VIEW IF EXISTS ") + ident(name));
    for (const p of info.paths) await engine.dropFile(p).catch(() => {});
    sources.delete(name);
  }
  /** A table's geometry extent in longitude and latitude: { minX, minY, maxX, maxY }, or null. */
  async function extentOf(name) {
    await ensureSource(name);
    const info = checkSource(name);
    if (!info.geometry) return null;
    const g = ident(info.geometry);
    const [e] = await execute(
      "SELECT min(ST_XMin(" + g + ")) AS minX, min(ST_YMin(" + g + ")) AS minY, max(ST_XMax(" + g + ")) AS maxX, max(ST_YMax(" + g + ")) AS maxY FROM " + ident(name),
    );
    return e && e.minX != null ? e : null;
  }
  async function query(input, { limit = 100 } = {}) {
    safeLimit(limit, 10000);
    const { sql } = await selectStatement(input);
    const columns = await describe("SELECT * FROM (" + sql + ") AS described");
    const projection = columns
      .map((c) =>
        isGeo(c.type)
          ? "ST_GeometryType(" +
            ident(c.name) +
            ")::VARCHAR AS " +
            ident(c.name)
          : ident(c.name),
      )
      .join(", ");
    const rows = await execute(
      "SELECT " +
        projection +
        " FROM (" +
        sql +
        ") AS source LIMIT " +
        (limit + 1),
    );
    const truncated = rows.length > limit;
    return { columns, rows: rows.slice(0, limit), truncated };
  }
  /**
   * Streams a query's rows as GeoJSON features, up to `limit` rows and the
   * geometry budget (`maxBytes`). `simplify` (degrees) simplifies geometry
   * for display. `truncated` is false, "rows" or "bytes".
   */
  async function mapQuery(input, { idColumn = idField, lookup = null, idLabel = idText, limit = 50000, simplify = 0, maxBytes = geometryLimit } = {}) {
    safeLimit(limit, 50000);
    const { sql } = await selectStatement(input);
    const columns = await describe("SELECT * FROM (" + sql + ") AS described");
    const id = columns.find(
      (c) => c.name.toLowerCase() === idColumn.toLowerCase(),
    )?.name;
    let geom = columns.find((c) => isGeo(c.type))?.name;
    const from = "(" + sql + ") AS q";
    let geomLookup = lookup;
    if (!geom) {
      if (!id)
        throw new Error(
          "Include a geometry column or a " + idLabel + " to map this query.",
        );
      if (!geomLookup && !displayIndex) {
        const referenceDisplay = display || await reference.loadDisplay?.();
        if (!referenceDisplay) throw new Error("Reference geography is unavailable.");
        displayIndex = new Map(referenceDisplay.features.map((f) => [String(f.properties[idField]).trim(), f.geometry]));
      }
      geomLookup ||= displayIndex;
    }
    const attrs = columns
      .filter((c) => !isGeo(c.type))
      .map((c) => ident(c.name));
    let gname = "__rumb_geometry";
    while (columns.some((c) => c.name === gname)) gname += "_";
    const select = [...attrs];
    if (geom)
      select.push(
        "ST_AsGeoJSON(" + (simplify > 0 ? "ST_SimplifyPreserveTopology(" + ident(geom) + ", " + Number(simplify) + ")" : ident(geom)) + ")::VARCHAR AS " + ident(gname),
      );
    const sub =
      "SELECT " +
      select.join(", ") +
      " FROM " +
      from +
      (geom ? " WHERE " + ident(geom) + " IS NOT NULL" : "") +
      " LIMIT " +
      (limit + 1);
    const stream = await conn.send(
      "SELECT * FROM (" + sub + ") AS result",
      true,
    );
    const features = [];
    let bytes = 0,
      seen = 0,
      truncated = false;
    for await (const batch of stream) {
      const fields = batch.schema.fields;
      const colCount = fields.length;
      const names = fields.map((f) => f.name);
      const vectors = fields.map((_, c) => batch.getChildAt(c));
      const gCol = geom ? names.indexOf(gname) : -1;
      for (let r = 0; r < batch.numRows; r++) {
        const raw = gCol >= 0 ? vectors[gCol].get(r) : null;
        bytes += raw?.length || 0;
        if (++seen > limit || bytes > maxBytes) {
          truncated = seen > limit ? "rows" : "bytes";
          break;
        }
        const row = {};
        for (let c = 0; c < colCount; c++) {
          if (c === gCol) continue;
          const v = vectors[c].get(r);
          row[names[c]] = v == null || typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? v : plain(v);
        }
        const geometry = geom
          ? JSON.parse(raw)
          : geomLookup.get(String(row[id]).trim());
        if (!geometry) continue;
        features.push({
          type: "Feature",
          properties: row,
          geometry,
          id: id && row[id] != null ? String(row[id]) : null,
        });
      }
      if (truncated) {
        await conn.cancelSent();
        break;
      }
    }
    // GeoJSON attribute IDs can be absent or duplicated after a join. Assign unique
    // feature IDs without modifying source columns or colliding with genuine IDs.
    const ids = new Set(features.map((f) => f.id).filter((id) => id !== null));
    const used = new Set();
    for (const [i, feature] of features.entries()) {
      if (feature.id === null || used.has(feature.id)) {
        feature.id = "row_" + i;
        while (ids.has(feature.id) || used.has(feature.id)) feature.id += "_";
      }
      used.add(feature.id);
    }
    return { collection: { type: "FeatureCollection", features }, truncated, seen };
  }
  function joinSQL(name, key, target = null) {
    const tTable = target?.table || refTable;
    const tId = target?.idField || idField;
    const source = checkSource(name);
    if (!source.columns.some((c) => c.name === key))
      throw new Error("Choose a join column.");
    const taken = new Set(
      checkSource(tTable).columns.map((c) => c.name.toLowerCase()),
    );
    const attrs = source.columns
      .filter((c) => c.name !== key && !isGeo(c.type))
      .map((c) => {
        let alias = c.name;
        while (taken.has(alias.toLowerCase())) alias = name + "_" + alias;
        taken.add(alias.toLowerCase());
        return (
          "s." + ident(c.name) + (alias === c.name ? "" : " AS " + ident(alias))
        );
      });
    return (
      "SELECT t.* EXCLUDE (geometry)" +
      (attrs.length ? ",\n       " + attrs.join(",\n       ") : "") +
      "\nFROM " +
      ident(tTable) +
      " AS t\nLEFT JOIN " +
      ident(name) +
      " AS s\n  ON CAST(t." +
      ident(tId) +
      " AS VARCHAR) = trim(CAST(s." +
      ident(key) +
      " AS VARCHAR))"
    );
  }
  async function joinReport(name, key, target = null) {
    const tTable = target?.table || refTable;
    const tId = target?.idField || idField;
    await ensureSource(tTable);
    joinSQL(name, key, target);
    const column = ident(key),
      key2 = ident(tId);
    const rows = await execute(
      "WITH groups AS (SELECT trim(CAST(" +
        column +
        " AS VARCHAR)) AS id, count(*) AS n FROM " +
        ident(name) +
        " GROUP BY 1) SELECT " +
        "coalesce(sum(n) FILTER (WHERE t." + key2 + " IS NOT NULL), 0) AS matched, " +
        "coalesce(sum(n) FILTER (WHERE t." + key2 + " IS NULL), 0) AS unmatched, " +
        "count(*) FILTER (WHERE n > 1 AND id IS NOT NULL AND id <> '') AS \"duplicateKeys\", " +
        "(SELECT count(*) FROM " + ident(tTable) + ") - count(t." + key2 + ') AS "missingReference" FROM groups LEFT JOIN ' +
        ident(tTable) + " AS t ON id = CAST(t." + key2 + " AS VARCHAR)",
    );
    return rows[0];
  }
  function pointCountSQL(name, target = null) {
    const tTable = target?.table || refTable;
    const tId = target?.idField || idField;
    const tLabel = target ? target.labelField : labelField;
    const { geometry } = checkSource(name);
    if (!geometry) throw new Error("Choose an imported point layer.");
    // ST_Within excludes boundary points, avoiding double-counting shared edges.
    const keys = [tId, tLabel].filter(Boolean).map((c) => "t." + ident(c));
    return (
      "SELECT " +
      keys.join(", ") +
      ", count(p." +
      ident(geometry) +
      ") AS point_count\nFROM " +
      ident(tTable) +
      " AS t\nLEFT JOIN " +
      ident(name) +
      " AS p\n  ON ST_Within(p." +
      ident(geometry) +
      ", t.geometry)\nGROUP BY " +
      keys.join(", ")
    );
  }
  async function exportCSV(input) {
    const { sql } = await selectStatement(input);
    const file = "rumb_export_" + crypto.randomUUID() + ".csv";
    // Prefer on-disk staging for large exports, including Safari's worker-accessible OPFS.
    let directory, handle;
    try {
      directory = await navigator.storage.getDirectory();
      handle = await directory.getFileHandle(file, { create: true });
    } catch {
      /* A virtual file still works when persistent site storage is unavailable. */
    }
    if (handle) {
      try {
        await engine.registerFileHandle(
          "opfs://" + file,
          handle,
          DuckDBDataProtocol.BROWSER_FSACCESS,
          true,
        );
        await conn.query(
          "COPY (" +
            sql +
            ") TO " +
            sqlString("opfs://" + file) +
            " (FORMAT CSV, HEADER, USE_TMP_FILE false)",
        );
        await engine.dropFile("opfs://" + file);
        // A detached browser Blob remains readable after the temporary OPFS entry is removed.
        const copy = await new Response((await handle.getFile()).stream(), {
          headers: { "Content-Type": "text/csv;charset=utf-8" },
        }).blob();
        await directory.removeEntry(file);
        return copy;
      } catch (e) {
        await engine.dropFile("opfs://" + file).catch(() => {});
        await directory.removeEntry(file).catch(() => {});
        throw e;
      }
    }
    try {
      await conn.query(
        "COPY (" +
          sql +
          ") TO " +
          sqlString(file) +
          " (FORMAT CSV, HEADER, USE_TMP_FILE false)",
      );
      return new Blob([await engine.copyFileToBuffer(file)], {
        type: "text/csv;charset=utf-8",
      });
    } finally {
      await engine.dropFile(file).catch(() => {});
    }
  }
  /**
   * A GeoParquet file of a GeoJSON FeatureCollection (text), written by DuckDB
   * spatial, which adds the GeoParquet metadata for the geometry column.
   */
  async function exportGeoParquet(geojson) {
    const stem = "rumb_export_" + crypto.randomUUID();
    const source = stem + ".geojson",
      file = stem + ".parquet";
    await engine.registerFileBuffer(source, new TextEncoder().encode(geojson));
    try {
      await conn.query(
        "COPY (SELECT * FROM ST_Read(" + sqlString(source) + ")) TO " + sqlString(file) + " (FORMAT PARQUET)",
      );
      return new Blob([await engine.copyFileToBuffer(file)], { type: "application/vnd.apache.parquet" });
    } finally {
      await engine.dropFile(source).catch(() => {});
      await engine.dropFile(file).catch(() => {});
    }
  }
  /** Parquet with an explicit standard WKB BLOB column (`geometry`), for bridge transfer to R/hyparquet. */
  async function exportGeoParquetBytes(geojson) {
    const stem = "rumb_export_" + crypto.randomUUID();
    const source = stem + ".geojson",
      file = stem + ".parquet";
    await engine.registerFileBuffer(source, new TextEncoder().encode(geojson));
    try {
      await conn.query(
        "COPY (SELECT * EXCLUDE (geom), CAST(ST_AsWKB(geom) AS BLOB) AS geometry FROM ST_Read(" + sqlString(source) + ")) TO " + sqlString(file) + " (FORMAT PARQUET, COMPRESSION SNAPPY)",
      );
      return new Uint8Array(await engine.copyFileToBuffer(file));
    } finally {
      await engine.dropFile(source).catch(() => {});
      await engine.dropFile(file).catch(() => {});
    }
  }
  /** Writes a JSON array of row objects as Parquet bytes (Uint8Array). */
  async function exportParquetRows(jsonText) {
    const stem = "rumb_export_" + crypto.randomUUID();
    const source = stem + ".json",
      file = stem + ".parquet";
    await engine.registerFileBuffer(source, new TextEncoder().encode(jsonText));
    try {
      await conn.query(
        "COPY (SELECT * FROM read_json_auto(" + sqlString(source) + ")) TO " + sqlString(file) + " (FORMAT PARQUET, COMPRESSION SNAPPY)",
      );
      return new Uint8Array(await engine.copyFileToBuffer(file));
    } finally {
      await engine.dropFile(source).catch(() => {});
      await engine.dropFile(file).catch(() => {});
    }
  }
  // ---- Editable layers (edit/tables.js) --------------------------------------
  /** Runs fn(path) with features written as a rows file for the editable-table SQL. */
  async function withRows(features, fields, fn) {
    const path = "rumb_edit_" + crypto.randomUUID() + ".json";
    await engine.registerFileBuffer(path, new TextEncoder().encode(JSON.stringify(tableRows(features, fields))));
    try {
      return await fn(path);
    } finally {
      await engine.dropFile(path).catch(() => {});
    }
  }
  /** The fids of features ({ fid, properties, geometry }) whose shapes are not valid. */
  async function invalidShapes(features, fields) {
    return withRows(features, fields, async (path) => (await execute(invalidSQL(fields, path))).map((r) => Number(r.fid)));
  }
  /**
   * An editable layer's table, made again from its features: a table of its
   * own (not a view over a file), with each field's type, fid and geometry.
   */
  async function setEditable(name, features, fields) {
    if (name === refTable || sources.has(name) && !sources.get(name).editable) throw new Error("That name is taken.");
    await withRows(features, fields, (path) => conn.query(createTableSQL(name, fields, path)));
    const columns = await describe("SELECT * FROM " + ident(name));
    sources.set(name, { paths: [], columns, geometry: "geometry", rows: features.length, editable: true });
    return inspect(name);
  }
  // ---- The toolbox (tools/run.js) ----------------------------------------------
  /**
   * A layer's features (a GeoJSON collection in longitude and latitude, each
   * with a rumb_fid property) as a temporary table: its fields, rumb_fid
   * and geom. Returns { rel, fields }.
   */
  async function addFeatures(collection) {
    const name = "rumb_tool_" + ++nextFile;
    const path = name + ".geojson";
    await engine.registerFileBuffer(path, new TextEncoder().encode(JSON.stringify(collection)));
    try {
      await conn.query("CREATE TEMP TABLE " + ident(name) + " AS SELECT * FROM ST_Read(" + sqlString(path) + ")");
    } finally {
      await engine.dropFile(path).catch(() => {});
    }
    const columns = await describe("SELECT * FROM " + ident(name));
    return { rel: ident(name), table: name, fields: columns.map((c) => c.name).filter((n) => n !== "geom" && n !== "rumb_fid") };
  }
  /**
   * A query's rows as a temporary table in the same shape (its geometry
   * column as geom, row numbers as rumb_fid), for layers whose map copy is
   * simplified: tools then use the full shapes.
   */
  async function addQuery(input) {
    const { sql } = await selectStatement(input);
    const columns = await describe("SELECT * FROM (" + sql + ") AS described");
    const geom = columns.find((c) => isGeo(c.type))?.name;
    if (!geom) throw new Error("This layer's query has no geometry column.");
    const name = "rumb_tool_" + ++nextFile;
    const keep = columns.filter((c) => c.name !== geom && c.name !== "rumb_fid" && c.name !== "geom").map((c) => ident(c.name));
    await conn.query(
      "CREATE TEMP TABLE " + ident(name) + " AS SELECT " + [...keep, "CAST(row_number() OVER () AS VARCHAR) AS rumb_fid", ident(geom) + " AS geom"].join(", ") + " FROM (" + sql + ") AS q",
    );
    return { rel: ident(name), table: name, fields: keep.map((k) => k.slice(1, -1).replaceAll('""', '"')) };
  }
  async function dropTemp(name) {
    await conn.query("DROP TABLE IF EXISTS " + ident(name));
  }
  /** Every table: { name, geometry, rows, columns }, for the toolbox's table inputs. */
  function tables() {
    return [...sources.keys()].map((name) => ({ name, ...sources.get(name), columns: sources.get(name).columns.map((c) => ({ ...c })) }));
  }
  /**
   * A tool's SELECT (with a geom column in longitude and latitude) as GeoJSON
   * features, up to `limit`. `truncated` says there were more.
   */
  async function toolFeatures(sql, { limit = 50000 } = {}) {
    safeLimit(limit, 50000);
    let g = "__rumb_geometry";
    const rows = await execute(
      "SELECT * EXCLUDE (geom), ST_AsGeoJSON(geom)::VARCHAR AS " + ident(g) + " FROM (" + sql + ") AS tool WHERE geom IS NOT NULL AND NOT ST_IsEmpty(geom) LIMIT " + (limit + 1),
    );
    const truncated = rows.length > limit;
    const features = rows.slice(0, limit).map((r) => {
      const geometry = JSON.parse(r[g]);
      delete r[g];
      return { type: "Feature", properties: r, geometry };
    });
    return { features, truncated };
  }

  async function close() {
    await conn.close();
    await engine.terminate();
  }
  try {
    if (reference.file) await ensureSource(refTable);
    // A streaming result owns the connection until its last batch. Queue concurrent
    // UI calls so a new preview cannot overwrite an in-flight export or map stream.
    let queue = Promise.resolve();
    const serial =
      (fn) =>
      (...args) => {
        const next = queue.then(() => fn(...args));
        queue = next.catch(() => {});
        return next;
      };
    return {
      inspect: serial(async (name) => {
        await ensureSource(name);
        return inspect(name);
      }),
      importFile: serial(importFile),
      importSource: serial(importSource),
      probe: serial(probe),
      dropTable: serial(dropTable),
      tableNameTaken: (name) => sources.has(name) || reservedName(name),
      extentOf: serial(extentOf),
      reproject: serial(reproject),
      addTable: serial(addTable),
      registerParquetBuffer: serial(registerParquetBuffer),
      registerGeoLevel: serial(registerGeoLevel),
      registerCatalog: serial(registerCatalog),
      syncGeoView: serial(syncGeoView),
      describeQuery: serial(async (input) => (await queryInfo(input)).columns),
      queryInfo: serial(queryInfo),
      query: serial(query),
      mapQuery: serial(mapQuery),
      joinSQL,
      joinReport: serial(joinReport),
      pointCountSQL,
      exportCSV: serial(exportCSV),
      exportGeoParquet: serial(exportGeoParquet),
      exportGeoParquetBytes: serial(exportGeoParquetBytes),
      exportParquetRows: serial(exportParquetRows),
      addFeatures: serial(addFeatures),
      addQuery: serial(addQuery),
      dropTemp: serial(dropTemp),
      invalidShapes: serial(invalidShapes),
      setEditable: serial(setEditable),
      tables,
      toolFeatures: serial(toolFeatures),
      /** A select tool's ids (its SELECT's rumb_fid column), as text. */
      toolIds: serial(async (sql) => (await execute("SELECT CAST(rumb_fid AS VARCHAR) AS id FROM (" + sql + ") AS ids")).map((r) => r.id)),
      /** Projected x/y of a relation's points (tools/run.js: Delaunay). */
      projectedPoints: serial(async (rel, target) =>
        execute("SELECT rumb_fid, ST_X(p) AS x, ST_Y(p) AS y FROM (SELECT rumb_fid, ST_Transform(ST_Centroid(geom), 'EPSG:4326', " + target + ", always_xy := true) AS p FROM " + rel + ") AS t"),
      ),
      close: serial(close),
    };
  } catch (error) {
    await close();
    throw error;
  }
}
