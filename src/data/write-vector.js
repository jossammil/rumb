// Export files for the formats the browser's GDAL cannot write: features
// reprojected by DuckDB (PROJ) when the target CRS is not longitude and
// latitude, then written in JS (data/writers.js, data/geopackage.js).
// Loaded the first time one of these formats is exported.
import { BlobReader, BlobWriter, ZipWriter } from "@zip.js/zip.js/lib/zip-core-native.js";
import { writeGeoPackage } from "./geopackage.js";
import { writeFlatGeobuf, writeKML, writeShapefile } from "./writers.js";
import CRS_WKT from "./crs-wkt.json";

/** Formats written here, and whether they can be in a projected CRS. */
export const VECTOR_FORMATS = {
  gpkg: { label: "GeoPackage", ext: "gpkg", type: "application/geopackage+sqlite3", projected: true },
  shp: { label: "Shapefile (zipped)", ext: "zip", type: "application/zip", projected: true },
  fgb: { label: "FlatGeobuf", ext: "fgb", type: "application/octet-stream", projected: true },
  kml: { label: "KML (Google Earth)", ext: "kml", type: "application/vnd.google-earth.kml+xml", projected: false },
};


let sql = null;
async function sqlite() {
  if (!sql) {
    const { default: initSqlJs } = await import("sql.js");
    sql = initSqlJs({ locateFile: () => new URL(__SQLJS_WASM__, document.baseURI).href }).catch((e) => {
      sql = null;
      throw e;
    });
  }
  return sql;
}

/** Features with their geometry in `code` (reprojected by the engine unless it is EPSG:4326). */
export async function inCRS(features, code, engine) {
  if (code === "EPSG:4326") return features;
  const geometries = await engine.reproject(
    features.map((f) => f.geometry),
    code,
  );
  return features.map((f, i) => ({ ...f, geometry: geometries[i] }));
}

/**
 * A file of features (GeoJSON, in longitude and latitude) as `format`, in
 * CRS `code`: { blob, name, note }. `getEngine` opens the SQL engine when
 * reprojection needs it.
 */
export async function writeVector(format, features, { name, code = "EPSG:4326", getEngine }) {
  const spec = VECTOR_FORMATS[format];
  if (!spec) throw new Error("Unknown export format " + format + ".");
  if (!spec.projected) code = "EPSG:4326";
  const def = CRS_WKT[code];
  if (!def) throw new Error("rumb has no definition for " + code + ".");
  const list = code === "EPSG:4326" ? features : await inCRS(features, code, await getEngine());
  const epsg = Number(code.split(":")[1]);
  if (format === "kml") return { blob: new Blob([writeKML(list, { name })], { type: spec.type }), name: name + ".kml" };
  if (format === "fgb") return { blob: new Blob([writeFlatGeobuf(list, { epsg })], { type: spec.type }), name: name + ".fgb" };
  if (format === "gpkg") {
    const SQL = await sqlite();
    const bytes = writeGeoPackage(SQL, list, {
      name,
      srs: { id: epsg, name: def.name, organization: "EPSG", wkt: def.ogc },
      wgs84: CRS_WKT["EPSG:4326"].ogc,
    });
    return { blob: new Blob([bytes], { type: spec.type }), name: name + ".gpkg" };
  }
  // A Shapefile is several files, and one per kind of shape: one zip holds them.
  const sets = writeShapefile(list, { name, prj: def.esri });
  if (!sets.length) throw new Error("There are no shapes to write as a Shapefile.");
  const zip = new ZipWriter(new BlobWriter("application/zip"), { useWebWorkers: false });
  for (const set of sets) for (const [file, bytes] of Object.entries(set.files)) await zip.add(file, new BlobReader(new Blob([bytes])));
  return {
    blob: await zip.close(),
    name: name + ".zip",
    note: sets.length > 1 ? "A Shapefile holds one kind of shape, so the zip has " + sets.map((s) => s.name).join(", ") + "." : null,
  };
}
