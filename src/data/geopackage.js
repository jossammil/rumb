// A GeoPackage (OGC 12-128r18, version 1.4) written with sql.js: the required
// tables (gpkg_spatial_ref_sys, gpkg_contents, gpkg_geometry_columns) and one
// feature table, its geometry as GeoPackage blobs. `SQL` is an initialized
// sql.js module, so the browser loads it lazily and the tests use Node's copy.
// tests/writers.test.js.
import { fieldTypes, gpkgGeometry, gpkgGeometryType } from "./writers.js";

const q = (name) => '"' + String(name).replaceAll('"', '""') + '"';
const SQL_TYPE = { integer: "INTEGER", real: "REAL", boolean: "BOOLEAN", text: "TEXT" };

/**
 * GeoPackage bytes for features already in the CRS `srs` ({ id, name,
 * organization, wkt }). `wgs84` is the OGC WKT of EPSG:4326, which every
 * GeoPackage lists.
 */
export function writeGeoPackage(SQL, features, { name = "layer", srs, wgs84 }) {
  const db = new SQL.Database();
  try {
    db.run("PRAGMA application_id = 1196444487"); // "GPKG"
    db.run("PRAGMA user_version = 10400");
    db.run(`CREATE TABLE gpkg_spatial_ref_sys (
      srs_name TEXT NOT NULL, srs_id INTEGER NOT NULL PRIMARY KEY, organization TEXT NOT NULL,
      organization_coordsys_id INTEGER NOT NULL, definition TEXT NOT NULL, description TEXT)`);
    const srsRow = db.prepare("INSERT INTO gpkg_spatial_ref_sys VALUES (?, ?, ?, ?, ?, ?)");
    srsRow.run(["Undefined cartesian SRS", -1, "NONE", -1, "undefined", "undefined cartesian coordinate reference system"]);
    srsRow.run(["Undefined geographic SRS", 0, "NONE", 0, "undefined", "undefined geographic coordinate reference system"]);
    srsRow.run(["WGS 84 geodetic", 4326, "EPSG", 4326, wgs84, "longitude/latitude coordinates in decimal degrees on the WGS 84 spheroid"]);
    if (srs.id !== 4326) srsRow.run([srs.name, srs.id, srs.organization || "EPSG", srs.id, srs.wkt, null]);
    srsRow.free();
    db.run(`CREATE TABLE gpkg_contents (
      table_name TEXT NOT NULL PRIMARY KEY, data_type TEXT NOT NULL, identifier TEXT UNIQUE,
      description TEXT DEFAULT '', last_change DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      min_x DOUBLE, min_y DOUBLE, max_x DOUBLE, max_y DOUBLE, srs_id INTEGER,
      CONSTRAINT fk_gc_r_srs_id FOREIGN KEY (srs_id) REFERENCES gpkg_spatial_ref_sys(srs_id))`);
    db.run(`CREATE TABLE gpkg_geometry_columns (
      table_name TEXT NOT NULL, column_name TEXT NOT NULL, geometry_type_name TEXT NOT NULL,
      srs_id INTEGER NOT NULL, z TINYINT NOT NULL, m TINYINT NOT NULL,
      CONSTRAINT pk_geom_cols PRIMARY KEY (table_name, column_name),
      CONSTRAINT fk_gc_tn FOREIGN KEY (table_name) REFERENCES gpkg_contents(table_name),
      CONSTRAINT fk_gc_srs FOREIGN KEY (srs_id) REFERENCES gpkg_spatial_ref_sys (srs_id))`);

    // Field names stay as they are, apart from the two the table needs.
    const fields = fieldTypes(features).filter((f) => !/^(fid|geom)$/i.test(f.name));
    const geomType = gpkgGeometryType(features);
    db.run(
      "CREATE TABLE " +
        q(name) +
        " (fid INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, geom " +
        geomType +
        fields.map((f) => ", " + q(f.name) + " " + SQL_TYPE[f.type]).join("") +
        ")",
    );
    const insert = db.prepare(
      "INSERT INTO " + q(name) + " (geom" + fields.map((f) => ", " + q(f.name)).join("") + ") VALUES (?" + ", ?".repeat(fields.length) + ")",
    );
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    db.run("BEGIN");
    for (const f of features) {
      const blob = f.geometry ? gpkgGeometry(f.geometry, srs.id) : null;
      if (blob) {
        const v = new DataView(blob.buffer);
        box[0] = Math.min(box[0], v.getFloat64(8, true));
        box[2] = Math.max(box[2], v.getFloat64(16, true));
        box[1] = Math.min(box[1], v.getFloat64(24, true));
        box[3] = Math.max(box[3], v.getFloat64(32, true));
      }
      insert.run([
        blob,
        ...fields.map(({ name, type }) => {
          const v = f.properties?.[name];
          if (v == null || v === "") return null;
          if (type === "boolean") return v ? 1 : 0;
          if (type === "text") return typeof v === "object" ? JSON.stringify(v) : String(v);
          return v;
        }),
      ]);
    }
    db.run("COMMIT");
    insert.free();
    const has = Number.isFinite(box[0]);
    db.run("INSERT INTO gpkg_contents (table_name, data_type, identifier, min_x, min_y, max_x, max_y, srs_id) VALUES (?, 'features', ?, ?, ?, ?, ?, ?)", [
      name,
      name,
      has ? box[0] : null,
      has ? box[1] : null,
      has ? box[2] : null,
      has ? box[3] : null,
      srs.id,
    ]);
    db.run("INSERT INTO gpkg_geometry_columns VALUES (?, 'geom', ?, ?, 0, 0)", [name, geomType, srs.id]);
    // GDAL's feature count table: with it, GDAL reads the layer without the
    // background thread the browser cannot start.
    db.run("CREATE TABLE gpkg_ogr_contents (table_name TEXT NOT NULL PRIMARY KEY, feature_count INTEGER DEFAULT NULL)");
    db.run("INSERT INTO gpkg_ogr_contents VALUES (?, ?)", [name, features.length]);
    return db.export();
  } finally {
    db.close();
  }
}
