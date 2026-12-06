// Vector files written in JS, because the browser's GDAL cannot write them
// (PR 3's spike): Shapefile (.shp, .shx, .dbf, .prj, .cpg), KML, FlatGeobuf
// (through the flatgeobuf library) and the GeoPackage geometry blob (WKB with
// a GeoPackage header). Input is GeoJSON features, already in the target
// CRS. Pure: tests/writers.test.js.
import { serialize as fgbSerialize } from "flatgeobuf/lib/mjs/geojson.js";

// ---- Fields ------------------------------------------------------------------

/**
 * Field types over features: [{ name, type }] with type "integer", "real",
 * "boolean" or "text", in the order fields first appear. Mixed numbers and
 * text read as text; a field that is always empty is text.
 */
export function fieldTypes(features) {
  const types = new Map();
  for (const f of features)
    for (const [k, v] of Object.entries(f.properties || {})) {
      if (!types.has(k)) types.set(k, null);
      if (v == null || v === "") continue;
      const t =
        typeof v === "boolean" ? "boolean" : typeof v === "number" && Number.isFinite(v) ? (Number.isInteger(v) && Math.abs(v) < 2 ** 53 ? "integer" : "real") : "text";
      const was = types.get(k);
      types.set(k, was == null || was === t ? t : (was === "integer" && t === "real") || (was === "real" && t === "integer") ? "real" : "text");
    }
  return [...types].map(([name, type]) => ({ name, type: type || "text" }));
}

/** Text of any value, for text fields. */
const textOf = (v) => (v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));

// ---- Geometry helpers ----------------------------------------------------------

/** The geometry kinds a feature list holds: "point", "multipoint", "line", "polygon". */
export function shapeKind(geometry) {
  switch (geometry?.type) {
    case "Point":
      return "point";
    case "MultiPoint":
      return "multipoint";
    case "LineString":
    case "MultiLineString":
      return "line";
    case "Polygon":
    case "MultiPolygon":
      return "polygon";
    default:
      return null;
  }
}

/** Twice the signed area of a ring (positive when counter-clockwise). */
const ringArea = (ring) => {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] - ring[i][0]) * (ring[j][1] + ring[i][1]);
  return a;
};

function bboxOf(coords, box = [Infinity, Infinity, -Infinity, -Infinity]) {
  if (typeof coords[0] === "number") {
    if (coords[0] < box[0]) box[0] = coords[0];
    if (coords[1] < box[1]) box[1] = coords[1];
    if (coords[0] > box[2]) box[2] = coords[0];
    if (coords[1] > box[3]) box[3] = coords[1];
  } else for (const c of coords) bboxOf(c, box);
  return box;
}

// ---- Shapefile -------------------------------------------------------------------

const SHP_TYPE = { point: 1, line: 3, polygon: 5, multipoint: 8 };

/** Shapefile parts: point lists, with polygon rings oriented as the format wants (outer clockwise). */
function shpParts(geometry, kind) {
  const c = geometry.coordinates;
  if (kind === "line") return geometry.type === "LineString" ? [c] : c;
  const polys = geometry.type === "Polygon" ? [c] : c;
  const parts = [];
  for (const rings of polys)
    rings.forEach((ring, i) => {
      const clockwise = ringArea(ring) < 0;
      // Outer rings clockwise, holes counter-clockwise.
      parts.push(clockwise === (i === 0) ? ring : [...ring].reverse());
    });
  return parts;
}

/** DBF field names: ASCII, at most 10 characters, unique (case-insensitive). */
export function dbfNames(names) {
  const used = new Set();
  return names.map((name) => {
    let base =
      String(name)
        .normalize("NFKD")
        .replace(/[^\x20-\x7e]/g, "")
        .replace(/[^A-Za-z0-9_]+/g, "_")
        .replace(/^_+|_+$/g, "") || "field";
    if (/^[0-9]/.test(base)) base = "f" + base;
    base = base.slice(0, 10);
    let out = base,
      n = 1;
    while (used.has(out.toLowerCase())) {
      const suffix = "_" + n++;
      out = base.slice(0, 10 - suffix.length) + suffix;
    }
    used.add(out.toLowerCase());
    return out;
  });
}

const utf8 = new TextEncoder();
/** UTF-8 bytes of text cut to at most `max` bytes without splitting a character. */
function cutBytes(text, max) {
  let bytes = utf8.encode(text);
  if (bytes.length <= max) return bytes;
  let end = max;
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  return bytes.slice(0, end);
}

/** A number as DBF text in a field of `width`, `decimals` places. */
function dbfNumber(v, width, decimals) {
  if (v == null || v === "" || !Number.isFinite(Number(v))) return "";
  let s = Number(v).toFixed(decimals);
  if (s.length > width) s = Number(v).toPrecision(Math.max(1, width - 7));
  return s.slice(0, width);
}

function writeDbf(features, fields) {
  const names = dbfNames(fields.map((f) => f.name));
  const specs = fields.map((f, i) => {
    if (f.type === "integer") return { name: names[i], type: "N", width: 18, decimals: 0, field: f };
    if (f.type === "real") return { name: names[i], type: "N", width: 24, decimals: 15, field: f };
    if (f.type === "boolean") return { name: names[i], type: "L", width: 1, decimals: 0, field: f };
    let width = 1;
    for (const ft of features) width = Math.max(width, Math.min(254, utf8.encode(textOf(ft.properties?.[f.name])).length));
    return { name: names[i], type: "C", width, decimals: 0, field: f };
  });
  const recordLength = 1 + specs.reduce((s, f) => s + f.width, 0);
  const headerLength = 32 + 32 * specs.length + 1;
  const buf = new Uint8Array(headerLength + recordLength * features.length + 1);
  const view = new DataView(buf.buffer);
  const now = new Date();
  buf[0] = 0x03;
  buf[1] = now.getUTCFullYear() - 1900;
  buf[2] = now.getUTCMonth() + 1;
  buf[3] = now.getUTCDate();
  view.setUint32(4, features.length, true);
  view.setUint16(8, headerLength, true);
  view.setUint16(10, recordLength, true);
  specs.forEach((s, i) => {
    const at = 32 + i * 32;
    buf.set(utf8.encode(s.name), at);
    buf[at + 11] = s.type.charCodeAt(0);
    buf[at + 16] = s.width;
    buf[at + 17] = s.decimals;
  });
  buf[headerLength - 1] = 0x0d;
  let at = headerLength;
  for (const f of features) {
    buf[at++] = 0x20;
    for (const s of specs) {
      const v = f.properties?.[s.field.name];
      let bytes;
      if (s.type === "N") bytes = utf8.encode(dbfNumber(v, s.width, s.decimals).padStart(s.width, " "));
      else if (s.type === "L") bytes = utf8.encode(v === true ? "T" : v === false ? "F" : "?");
      else {
        const b = cutBytes(textOf(v), s.width);
        bytes = new Uint8Array(s.width).fill(0x20);
        bytes.set(b);
      }
      buf.set(bytes, at);
      at += s.width;
    }
  }
  buf[at] = 0x1a;
  return buf;
}

function writeShpShx(features, kind) {
  const type = SHP_TYPE[kind];
  const records = features.map((f) => {
    const g = f.geometry;
    if (!g) return new Uint8Array(4); // a null shape: type 0
    if (kind === "point") {
      const b = new DataView(new ArrayBuffer(20));
      b.setInt32(0, 1, true);
      b.setFloat64(4, g.coordinates[0], true);
      b.setFloat64(12, g.coordinates[1], true);
      return new Uint8Array(b.buffer);
    }
    const box = bboxOf(g.coordinates);
    if (kind === "multipoint") {
      const pts = g.coordinates;
      const b = new DataView(new ArrayBuffer(40 + 16 * pts.length));
      b.setInt32(0, 8, true);
      box.forEach((v, i) => b.setFloat64(4 + 8 * i, v, true));
      b.setInt32(36, pts.length, true);
      pts.forEach((p, i) => {
        b.setFloat64(40 + 16 * i, p[0], true);
        b.setFloat64(48 + 16 * i, p[1], true);
      });
      return new Uint8Array(b.buffer);
    }
    const parts = shpParts(g, kind);
    const count = parts.reduce((s, p) => s + p.length, 0);
    const b = new DataView(new ArrayBuffer(44 + 4 * parts.length + 16 * count));
    b.setInt32(0, type, true);
    box.forEach((v, i) => b.setFloat64(4 + 8 * i, v, true));
    b.setInt32(36, parts.length, true);
    b.setInt32(40, count, true);
    let start = 0;
    parts.forEach((p, i) => {
      b.setInt32(44 + 4 * i, start, true);
      start += p.length;
    });
    let at = 44 + 4 * parts.length;
    for (const p of parts)
      for (const [x, y] of p) {
        b.setFloat64(at, x, true);
        b.setFloat64(at + 8, y, true);
        at += 16;
      }
    return new Uint8Array(b.buffer);
  });
  const box = features.reduce((bx, f) => (f.geometry ? bboxOf(f.geometry.coordinates, bx) : bx), [Infinity, Infinity, -Infinity, -Infinity]);
  const shpLength = 100 + records.reduce((s, r) => s + 8 + r.length, 0);
  const header = (length) => {
    const h = new DataView(new ArrayBuffer(100));
    h.setInt32(0, 9994, false);
    h.setInt32(24, length / 2, false);
    h.setInt32(28, 1000, true);
    h.setInt32(32, type, true);
    (Number.isFinite(box[0]) ? box : [0, 0, 0, 0]).forEach((v, i) => h.setFloat64(36 + 8 * i, v, true));
    return new Uint8Array(h.buffer);
  };
  const shp = new Uint8Array(shpLength);
  const shx = new Uint8Array(100 + 8 * records.length);
  shp.set(header(shpLength));
  shx.set(header(shx.length));
  const sv = new DataView(shp.buffer),
    xv = new DataView(shx.buffer);
  let at = 100;
  records.forEach((r, i) => {
    xv.setInt32(100 + 8 * i, at / 2, false);
    xv.setInt32(104 + 8 * i, r.length / 2, false);
    sv.setInt32(at, i + 1, false);
    sv.setInt32(at + 4, r.length / 2, false);
    shp.set(r, at + 8);
    at += 8 + r.length;
  });
  return { shp, shx };
}

/**
 * A Shapefile set for features of one kind or several: [{ name, files }]
 * where files maps "<name>.shp" (and .shx, .dbf, .prj, .cpg) to bytes. A
 * Shapefile holds one kind of shape, so mixed features make one set per kind
 * (name_points, name_lines, name_polygons). `prj` is the CRS's ESRI WKT.
 */
export function writeShapefile(features, { name = "layer", prj = null } = {}) {
  const byKind = new Map();
  for (const f of features) {
    const kind = shapeKind(f.geometry);
    if (!kind) continue;
    if (!byKind.has(kind)) byKind.set(kind, []);
    byKind.get(kind).push(f);
  }
  const plural = { point: "points", multipoint: "multipoints", line: "lines", polygon: "polygons" };
  const sets = [];
  for (const [kind, list] of byKind) {
    const stem = byKind.size > 1 ? name + "_" + plural[kind] : name;
    const fields = fieldTypes(list);
    const { shp, shx } = writeShpShx(list, kind);
    const files = {
      [stem + ".shp"]: shp,
      [stem + ".shx"]: shx,
      [stem + ".dbf"]: writeDbf(list, fields),
      [stem + ".cpg"]: utf8.encode("UTF-8"),
    };
    if (prj) files[stem + ".prj"] = utf8.encode(prj);
    sets.push({ name: stem, kind, count: list.length, files });
  }
  return sets;
}

// ---- KML -------------------------------------------------------------------------------

const xml = (s) => textOf(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const coordText = (c) => c.map((p) => p[0] + "," + p[1]).join(" ");

function kmlGeometry(g) {
  switch (g.type) {
    case "Point":
      return "<Point><coordinates>" + g.coordinates[0] + "," + g.coordinates[1] + "</coordinates></Point>";
    case "LineString":
      return "<LineString><coordinates>" + coordText(g.coordinates) + "</coordinates></LineString>";
    case "Polygon":
      return (
        "<Polygon>" +
        g.coordinates
          .map((ring, i) => (i ? "<innerBoundaryIs>" : "<outerBoundaryIs>") + "<LinearRing><coordinates>" + coordText(ring) + "</coordinates></LinearRing>" + (i ? "</innerBoundaryIs>" : "</outerBoundaryIs>"))
          .join("") +
        "</Polygon>"
      );
    case "MultiPoint":
    case "MultiLineString":
    case "MultiPolygon": {
      const single = g.type.slice(5);
      return "<MultiGeometry>" + g.coordinates.map((c) => kmlGeometry({ type: single, coordinates: c })).join("") + "</MultiGeometry>";
    }
    case "GeometryCollection":
      return "<MultiGeometry>" + g.geometries.map(kmlGeometry).join("") + "</MultiGeometry>";
    default:
      return "";
  }
}

/** KML's color: aabbggrr from #rrggbb. */
export const kmlColor = (hex, alpha = "ff") => {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || "");
  return m ? (alpha + m[3] + m[2] + m[1]).toLowerCase() : null;
};

/**
 * A KML document of features in longitude and latitude. Each placemark is
 * named by `nameField` and keeps every property as ExtendedData; a
 * `style_color` property (how the map drew it) colors it.
 */
export function writeKML(features, { name = "layer", nameField = null } = {}) {
  const field = nameField || fieldTypes(features).find((f) => /^(name|title|label)$/i.test(f.name))?.name;
  const placemarks = features
    .filter((f) => f.geometry)
    .map((f) => {
      const p = f.properties || {};
      const color = kmlColor(p.style_color);
      const style = color
        ? "<Style><IconStyle><color>" + color + "</color></IconStyle><LineStyle><color>" + color + "</color><width>2</width></LineStyle><PolyStyle><color>" + kmlColor(p.style_color, "99") + "</color></PolyStyle></Style>"
        : "";
      const data = Object.entries(p)
        .filter(([, v]) => v != null && v !== "")
        .map(([k, v]) => '<Data name="' + xml(k) + '"><value>' + xml(v) + "</value></Data>")
        .join("");
      return (
        "<Placemark>" +
        (field && p[field] != null ? "<name>" + xml(p[field]) + "</name>" : "") +
        style +
        (data ? "<ExtendedData>" + data + "</ExtendedData>" : "") +
        kmlGeometry(f.geometry) +
        "</Placemark>"
      );
    });
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>' +
    xml(name) +
    "</name>\n" +
    placemarks.join("\n") +
    "\n</Document></kml>\n"
  );
}

// ---- FlatGeobuf ----------------------------------------------------------------------

/**
 * A FlatGeobuf file. Properties are made consistent first (FlatGeobuf takes
 * its columns from the first feature, so every feature carries every field).
 * `epsg` is the CRS's EPSG number.
 */
export function writeFlatGeobuf(features, { epsg = 4326 } = {}) {
  const fields = fieldTypes(features);
  const list = features
    .filter((f) => f.geometry)
    .map((f) => ({
      type: "Feature",
      geometry: f.geometry,
      properties: Object.fromEntries(
        fields.map(({ name, type }) => {
          const v = f.properties?.[name];
          // Columns keep one type: text fields hold text, empty numbers are null.
          return [name, type === "text" ? textOf(v) : v == null || v === "" ? null : v];
        }),
      ),
    }));
  return fgbSerialize({ type: "FeatureCollection", features: list }, epsg);
}

// ---- WKB and the GeoPackage geometry blob -------------------------------------------

const WKB_TYPE = { Point: 1, LineString: 2, Polygon: 3, MultiPoint: 4, MultiLineString: 5, MultiPolygon: 6, GeometryCollection: 7 };

function wkbSize(g) {
  switch (g.type) {
    case "Point":
      return 21;
    case "LineString":
      return 9 + 16 * g.coordinates.length;
    case "Polygon":
      return 9 + g.coordinates.reduce((s, r) => s + 4 + 16 * r.length, 0);
    case "MultiPoint":
    case "MultiLineString":
    case "MultiPolygon":
      return 9 + g.coordinates.reduce((s, c) => s + wkbSize({ type: g.type.slice(5), coordinates: c }), 0);
    case "GeometryCollection":
      return 9 + g.geometries.reduce((s, x) => s + wkbSize(x), 0);
    default:
      throw new Error("Unknown geometry type " + g.type);
  }
}

function wkbWrite(g, view, at) {
  view.setUint8(at, 1);
  view.setUint32(at + 1, WKB_TYPE[g.type], true);
  at += 5;
  const points = (list) => {
    view.setUint32(at, list.length, true);
    at += 4;
    for (const p of list) {
      view.setFloat64(at, p[0], true);
      view.setFloat64(at + 8, p[1], true);
      at += 16;
    }
  };
  switch (g.type) {
    case "Point":
      view.setFloat64(at, g.coordinates[0], true);
      view.setFloat64(at + 8, g.coordinates[1], true);
      return at + 16;
    case "LineString":
      points(g.coordinates);
      return at;
    case "Polygon":
      view.setUint32(at, g.coordinates.length, true);
      at += 4;
      for (const r of g.coordinates) points(r);
      return at;
    case "GeometryCollection":
      view.setUint32(at, g.geometries.length, true);
      at += 4;
      for (const x of g.geometries) at = wkbWrite(x, view, at);
      return at;
    default:
      view.setUint32(at, g.coordinates.length, true);
      at += 4;
      for (const c of g.coordinates) at = wkbWrite({ type: g.type.slice(5), coordinates: c }, view, at);
      return at;
  }
}

/** Well-known binary (little endian, 2D) of a GeoJSON geometry. */
export function toWKB(geometry) {
  const buf = new ArrayBuffer(wkbSize(geometry));
  wkbWrite(geometry, new DataView(buf), 0);
  return new Uint8Array(buf);
}

/** Decodes standard WKB / EWKB bytes (2D/Z/M/SRID, LE or BE) into a GeoJSON geometry. */
export function fromWKB(input) {
  if (!input) return null;
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input.buffer || input, input.byteOffset || 0, input.byteLength || input.length || 0);
  if (bytes.byteLength < 5) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  const read = () => {
    const le = view.getUint8(at) === 1;
    at += 1;
    let raw = view.getUint32(at, le);
    at += 4;
    const hasZ = !!(raw & 0x80000000) || (raw >= 1000 && raw < 2000) || (raw >= 3000 && raw < 4000);
    const hasM = !!(raw & 0x40000000) || (raw >= 2000 && raw < 4000);
    const hasSrid = !!(raw & 0x20000000);
    if (hasSrid) at += 4;
    const type = (raw & 0x0fffffff) % 1000;
    const stride = 2 + (hasZ ? 1 : 0) + (hasM ? 1 : 0);
    const point = () => {
      const x = view.getFloat64(at, le);
      const y = view.getFloat64(at + 8, le);
      at += stride * 8;
      return [x, y];
    };
    const ring = () => {
      const n = view.getUint32(at, le);
      at += 4;
      const out = new Array(n);
      for (let i = 0; i < n; i++) out[i] = point();
      return out;
    };
    if (type === 1) {
      const p = point();
      return Number.isNaN(p[0]) || Number.isNaN(p[1]) ? null : { type: "Point", coordinates: p };
    }
    if (type === 2) return { type: "LineString", coordinates: ring() };
    if (type === 3) {
      const n = view.getUint32(at, le);
      at += 4;
      const rings = new Array(n);
      for (let i = 0; i < n; i++) rings[i] = ring();
      return { type: "Polygon", coordinates: rings };
    }
    if (type === 4 || type === 5 || type === 6) {
      const n = view.getUint32(at, le);
      at += 4;
      const parts = new Array(n);
      for (let i = 0; i < n; i++) parts[i] = read()?.coordinates || [];
      return { type: type === 4 ? "MultiPoint" : type === 5 ? "MultiLineString" : "MultiPolygon", coordinates: parts };
    }
    if (type === 7) {
      const n = view.getUint32(at, le);
      at += 4;
      const geometries = [];
      for (let i = 0; i < n; i++) {
        const g = read();
        if (g) geometries.push(g);
      }
      return { type: "GeometryCollection", geometries };
    }
    throw new Error("Unsupported WKB geometry type: " + type);
  };
  return read();
}

/**
 * A GeoPackage geometry blob: the "GP" header (version 0, little endian, an
 * xy envelope, the SRS id), then WKB.
 */
export function gpkgGeometry(geometry, srsId) {
  const wkb = toWKB(geometry);
  const box = bboxOf(geometry.type === "GeometryCollection" ? geometry.geometries.map((g) => g.coordinates) : geometry.coordinates);
  const out = new Uint8Array(8 + 32 + wkb.length);
  const v = new DataView(out.buffer);
  out[0] = 0x47; // G
  out[1] = 0x50; // P
  out[2] = 0;
  out[3] = (1 << 1) | 1; // envelope [minx, maxx, miny, maxy]; little endian
  v.setInt32(4, srsId, true);
  [box[0], box[2], box[1], box[3]].forEach((n, i) => v.setFloat64(8 + 8 * i, n, true));
  out.set(wkb, 40);
  return out;
}

/** A GeoPackage geometry type name for features: POINT, MULTIPOLYGON… or GEOMETRY when mixed. */
export function gpkgGeometryType(features) {
  const types = new Set(features.filter((f) => f.geometry).map((f) => f.geometry.type.toUpperCase()));
  return types.size === 1 ? [...types][0] : "GEOMETRY";
}
