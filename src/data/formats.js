// Files people import: which formats rumb reads, how dropped files group into
// datasets (a Shapefile's .shp, .shx, .dbf and .prj travel together), what a
// dataset is missing, how DuckDB reads it, and where a table keeps its
// coordinates (longitude and latitude columns, or WKT). Pure: tests/formats.test.js.

/**
 * Formats by the main file's extension. `reader`: "csv" (DuckDB read_csv),
 * "parquet", "xlsx" (DuckDB's excel extension) or "gdal" (DuckDB spatial's
 * ST_Read). `needs` are sidecars a dataset cannot be read without; `extra`
 * are sidecars read when present.
 */
export const FORMATS = {
  csv: { label: "CSV", reader: "csv" },
  tsv: { label: "TSV", reader: "csv" },
  txt: { label: "Delimited text", reader: "csv" },
  parquet: { label: "Parquet", reader: "parquet" },
  geoparquet: { label: "GeoParquet", reader: "parquet" },
  xlsx: { label: "Excel workbook", reader: "xlsx" },
  geojson: { label: "GeoJSON", reader: "gdal" },
  json: { label: "GeoJSON, Esri JSON or TopoJSON", reader: "gdal" },
  topojson: { label: "TopoJSON", reader: "gdal" },
  shp: { label: "Shapefile", reader: "gdal", needs: ["shx", "dbf"], extra: ["prj", "cpg", "qix", "sbn", "sbx", "shp.xml"] },
  gpkg: { label: "GeoPackage", reader: "gdal" },
  kml: { label: "KML", reader: "gdal" },
  gpx: { label: "GPX", reader: "gdal" },
  fgb: { label: "FlatGeobuf", reader: "gdal" },
  gml: { label: "GML", reader: "gdal", extra: ["xsd", "gfs"] },
  dxf: { label: "DXF", reader: "gdal" },
};

/** Archives opened before grouping: their files join the drop. */
export const ARCHIVES = { zip: "ZIP archive", kmz: "KMZ" };

/** Formats people ask for that the browser cannot read, and what to do instead. */
export const UNSUPPORTED = {
  tab: "MapInfo files cannot be read in the browser yet. Save the layer as a GeoPackage or Shapefile.",
  mif: "MapInfo files cannot be read in the browser yet. Save the layer as a GeoPackage or Shapefile.",
  gdb: "File geodatabases cannot be read in the browser yet. Export the feature class as a GeoPackage or Shapefile.",
  ods: "OpenDocument spreadsheets cannot be read yet. Save the sheet as XLSX or CSV.",
  xls: "Older Excel files (.xls) cannot be read. Save the sheet as XLSX or CSV.",
  rumb: "This is a rumb project: use Project ▸ Open.",
};

/** The file-picker `accept` list. */
export const ACCEPT = [...Object.keys(FORMATS), ...Object.keys(ARCHIVES), "shx", "dbf", "prj", "cpg", "xsd", "tif", "tiff"].map((e) => "." + e).join(",");

const SIDECARS = new Set(Object.values(FORMATS).flatMap((f) => [...(f.needs || []), ...(f.extra || [])]));

/** A path's last part. */
export const baseName = (path) => String(path).split(/[\\/]/).pop();

/**
 * A file name's extension, lower case; ".shp.xml" counts as one ("shp.xml").
 * "" when there is none.
 */
export function extensionOf(name) {
  const base = baseName(name).toLowerCase();
  if (base.endsWith(".shp.xml")) return "shp.xml";
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1) : "";
}

/** A name without its extension. */
export function stemOf(name) {
  const base = baseName(name),
    ext = extensionOf(base);
  return ext ? base.slice(0, base.length - ext.length - 1) : base;
}

// Inside a folder (a zip's), files group with others in the same folder.
const folderOf = (path) => {
  const parts = String(path).split(/[\\/]/);
  parts.pop();
  return parts.join("/");
};

/**
 * Groups file names into datasets. Returns:
 * - `datasets`: [{ key, kind, label, reader, main, files, missing }], where
 *   `main` is the file to read, `files` all its files (main first) and
 *   `missing` the sidecar extensions it needs and lacks;
 * - `archives`: zip and KMZ files to open first;
 * - `skipped`: [{ name, reason }] for files rumb does not read (sidecars
 *   without their main file, unknown types, unsupported formats).
 */
export function groupFiles(names) {
  const datasets = [],
    archives = [],
    skipped = [];
  const byStem = new Map();
  for (const name of names) {
    const ext = extensionOf(name);
    const key = (folderOf(name) + "/" + stemOf(name)).toLowerCase();
    if (!byStem.has(key)) byStem.set(key, []);
    byStem.get(key).push({ name, ext });
  }
  const used = new Set();
  for (const name of names) {
    const ext = extensionOf(name);
    if (ARCHIVES[ext]) {
      archives.push(name);
      used.add(name);
      continue;
    }
    const format = FORMATS[ext];
    if (!format) continue;
    const key = (folderOf(name) + "/" + stemOf(name)).toLowerCase();
    const group = byStem.get(key);
    const wanted = new Set([...(format.needs || []), ...(format.extra || [])]);
    const sidecars = group.filter((f) => f.name !== name && wanted.has(f.ext));
    const have = new Set(sidecars.map((f) => f.ext));
    for (const f of sidecars) used.add(f.name);
    used.add(name);
    datasets.push({
      key,
      kind: ext,
      label: format.label,
      reader: format.reader,
      main: name,
      files: [name, ...sidecars.map((f) => f.name)],
      missing: (format.needs || []).filter((e) => !have.has(e)),
    });
  }
  for (const name of names) {
    if (used.has(name)) continue;
    const ext = extensionOf(name);
    const inGdb = /\.gdb[\\/]/i.test(name);
    let reason;
    if (inGdb) reason = UNSUPPORTED.gdb;
    else if (UNSUPPORTED[ext]) reason = UNSUPPORTED[ext];
    else if (SIDECARS.has(ext)) reason = "A ." + ext + " file is read with its main file (" + mainsFor(ext) + "), which is not here.";
    else reason = ext ? "rumb does not read ." + ext + " files." : "rumb does not know this file's type.";
    skipped.push({ name, reason });
  }
  // A file geodatabase is one message, not one per file inside it.
  const gdbs = new Map();
  const rest = [];
  for (const s of skipped) {
    const m = /^(.*?\.gdb)[\\/]/i.exec(s.name);
    if (m) gdbs.set(m[1], { name: m[1], reason: s.reason });
    else rest.push(s);
  }
  return { datasets, archives, skipped: [...rest, ...gdbs.values()] };
}

function mainsFor(ext) {
  return Object.entries(FORMATS)
    .filter(([, f]) => f.needs?.includes(ext) || f.extra?.includes(ext))
    .map(([e]) => "." + e)
    .join(" or ");
}

/** A message for a dataset that lacks sidecars, or null. */
export function missingMessage(dataset) {
  if (!dataset.missing.length) return null;
  const stem = stemOf(dataset.main);
  const names = dataset.missing.map((e) => stem + "." + e);
  return (
    baseName(dataset.main) +
    " needs " +
    names.join(" and ") +
    ". Add " +
    (names.length > 1 ? "them" : "it") +
    " with the ." +
    dataset.kind +
    " (choose or drop them together, or as one zip)."
  );
}

/** Whether a zip entry is worth reading: not a folder, macOS metadata or a hidden file. */
export const keepEntry = (path) => !/(^|\/)(__MACOSX\/|\.)/.test(path) && !path.endsWith("/");

/** The KML inside a KMZ: doc.kml, else the first .kml at the top, else any. */
export function kmzMain(paths) {
  const kml = paths.filter((p) => extensionOf(p) === "kml");
  return kml.find((p) => p.toLowerCase() === "doc.kml") || kml.find((p) => !p.includes("/")) || kml[0] || null;
}

// Column names that hold coordinates, most likely first.
const X_NAMES = ["longitude", "lon", "long", "lng", "x", "point_x", "xcoord", "x_coord", "coord_x", "easting"];
const Y_NAMES = ["latitude", "lat", "y", "point_y", "ycoord", "y_coord", "coord_y", "northing"];
const WKT_NAMES = ["wkt", "geometry", "geom", "the_geom", "wkt_geom", "shape", "geometry_wkt"];
const NUMERIC = /^(DOUBLE|FLOAT|REAL|DECIMAL|INTEGER|BIGINT|SMALLINT|TINYINT|HUGEINT|UBIGINT|UINTEGER|NUMERIC)/i;
const TEXT = /^(VARCHAR|TEXT|STRING)/i;

/**
 * Where a table's coordinates are, from its columns ([{ name, type }]):
 * { x, y } for a pair of number columns, { wkt } for a text column of WKT,
 * or null. Pairs come before WKT, and longitude/latitude before x/y.
 */
export function detectXY(columns) {
  const find = (names, test) => {
    for (const n of names) {
      const c = columns.find((c) => c.name.toLowerCase() === n && test(c.type));
      if (c) return c.name;
    }
    return null;
  };
  const x = find(X_NAMES, (t) => NUMERIC.test(t)),
    y = find(Y_NAMES, (t) => NUMERIC.test(t));
  if (x && y && x !== y) return { x, y };
  const wkt = find(WKT_NAMES, (t) => TEXT.test(t));
  return wkt ? { wkt } : null;
}

/** Whether a WKT sample looks like geometry text. */
export const looksLikeWKT = (value) =>
  typeof value === "string" && /^\s*(SRID=\d+;\s*)?(POINT|LINESTRING|POLYGON|MULTIPOINT|MULTILINESTRING|MULTIPOLYGON|GEOMETRYCOLLECTION)\s*(Z|M|ZM)?\s*\(/i.test(value);

/**
 * Whether coordinates fit longitude and latitude: every x in [-180, 180] and
 * every y in [-90, 90]. Projected coordinates (feet, meters) do not.
 */
export const fitsLonLat = ({ minX, minY, maxX, maxY }) => minX >= -180 && maxX <= 180 && minY >= -90 && maxY <= 90;

/**
 * Coordinate reference systems offered when a file does not say: the common
 * ones in the US, searchable by code or name. More codes can be typed.
 */
export const COMMON_CRS = [
  ["EPSG:4326", "WGS 84: longitude and latitude (GPS)"],
  ["EPSG:4269", "NAD83: longitude and latitude"],
  ["EPSG:3857", "Web Mercator (web maps)"],
  ["EPSG:5070", "NAD83 / Conus Albers (USA, equal area)"],
  ["EPSG:2254", "NAD83 / Mississippi East (US feet)"],
  ["EPSG:2255", "NAD83 / Mississippi West (US feet)"],
  ["EPSG:3597", "NAD83(NSRS2007) / Mississippi East (meters)"],
  ["EPSG:3599", "NAD83(NSRS2007) / Mississippi West (meters)"],
  ["EPSG:3814", "NAD83 / Mississippi Transverse Mercator"],
  ["EPSG:26914", "NAD83 / UTM zone 14N"],
  ["EPSG:26915", "NAD83 / UTM zone 15N"],
  ["EPSG:26916", "NAD83 / UTM zone 16N"],
  ["EPSG:26917", "NAD83 / UTM zone 17N"],
  ["EPSG:26918", "NAD83 / UTM zone 18N"],
  ["EPSG:32615", "WGS 84 / UTM zone 15N"],
  ["EPSG:32616", "WGS 84 / UTM zone 16N"],
  ["EPSG:2276", "NAD83 / Texas North Central (US feet)"],
  ["EPSG:2278", "NAD83 / Texas South Central (US feet)"],
  ["EPSG:2236", "NAD83 / Florida East (US feet)"],
  ["EPSG:2240", "NAD83 / Georgia West (US feet)"],
  ["EPSG:2264", "NAD83 / North Carolina (US feet)"],
  ["EPSG:2229", "NAD83 / California zone 5 (US feet)"],
  ["EPSG:2263", "NAD83 / New York Long Island (US feet)"],
  ["EPSG:3435", "NAD83 / Illinois East (US feet)"],
  ["EPSG:2249", "NAD83 / Massachusetts Mainland (US feet)"],
  ["EPSG:6539", "NAD83(2011) / New York Long Island (US feet)"],
].map(([code, name]) => ({ code, name }));

/** A typed CRS made canonical: "2254", "epsg 2254" and "EPSG:2254" → "EPSG:2254"; null when it is not one. */
export function parseCRS(text) {
  const m = /^\s*(?:(epsg|esri)\s*[: ]?\s*)?(\d{4,6})\s*$/i.exec(String(text ?? ""));
  return m ? (m[1] ? m[1].toUpperCase() : "EPSG") + ":" + m[2] : null;
}

/** COMMON_CRS entries matching a search (code digits or words in the name), typed codes first. */
export function searchCRS(query, list = COMMON_CRS) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return list;
  const code = parseCRS(q);
  const words = q.split(/\s+/);
  const hits = list.filter((c) => (code && c.code === code) || words.every((w) => (c.code + " " + c.name).toLowerCase().includes(w)));
  if (code && !hits.some((c) => c.code === code)) hits.unshift({ code, name: "Typed code" });
  return hits;
}

/** A SQL table name for a dataset's layer: lower case, safe, "nc" or "nc_counties". */
export function layerTableName(file, layer, many) {
  const raw = stemOf(file) + (many && layer ? "_" + layer : "");
  const simple = raw
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  return /^[a-z_]/.test(simple) ? simple : "layer_" + (simple || "data");
}

/**
 * An import spec: { files, main, reader, label, choices? }. `files` are File
 * objects (a dataset's main file and its sidecars), `main` the name of the
 * one to read, and `choices` what the person picked ({ layer, crs, coords }).
 * One File (as older projects saved them) becomes a spec of its own.
 */
export function specOf(input) {
  if (input?.files) return input;
  const ext = extensionOf(input.name);
  const format = FORMATS[ext];
  if (!format) throw new Error("Choose a file rumb reads: " + Object.values(FORMATS).map((f) => f.label).join(", ") + ".");
  return { files: [input], main: input.name, reader: format.reader, label: format.label };
}

/** A short description of an import, for lists: "nc.gpkg ▸ counties". */
export const specLabel = (input) => {
  const spec = input?.files ? input : { main: input?.name || "" };
  return baseName(spec.main) + (spec.choices?.layer ? " ▸ " + spec.choices.layer : "");
};

/** Thrown when a dataset does not say its CRS; the import then asks for one. */
export class MissingCRS extends Error {
  constructor(file) {
    super(file + " does not say which coordinate system it uses. Choose one to import it.");
    this.name = "MissingCRS";
    this.file = file;
  }
}

// Coordinates and ids are numbers, but coloring a layer by them says nothing.
const NOT_MEASURE = new RegExp(
  "^(" + [...X_NAMES, ...Y_NAMES].join("|") + "|z|ele|elevation|fid|ogc_fid|objectid|object_id|oid|id|gid|track_fid|track_seg_id|track_seg_point_id|route_fid|route_point_id|shape_leng|shape_length|shape_area|zip|zipcode|zip_code|fips|geoid|.*_id|id_.*)$",
  "i",
);
/** Whether a numeric field is worth coloring an imported layer by. */
export const isMeasureField = (name) => !NOT_MEASURE.test(name);
