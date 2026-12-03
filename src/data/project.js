// Project files (.rumb): a stored ZIP with project.json (the state), the
// imported files under imports/ and the reference files under base/.
// Version 2 keeps each import's files together (imports/<n>/<file>) with
// what was chosen at import (layer, CRS, coordinate columns); version 1
// projects, one file per import, still open. GeoTIFFs for raster layers are
// under rasters/<n> (a project without them still opens).
import {
  BlobReader,
  BlobWriter,
  TextReader,
  TextWriter,
  ZipReader,
  ZipWriter,
} from "@zip.js/zip.js/lib/zip-core-native.js";
import { parseCRS, specOf } from "./formats.js";

const options = { useWebWorkers: false, level: 0 };
// "field-atlas" is the format name written before the app was renamed rumb.
const FORMATS = ["rumb", "field-atlas"];
export async function packProject(state, inputs, baseFiles, rasterFiles = new Map()) {
  const zip = new ZipWriter(new BlobWriter("application/zip"), options);
  const items = [...inputs].map(([table, input], i) => {
    const spec = specOf(input);
    return {
      table,
      main: spec.main,
      reader: spec.reader,
      label: spec.label,
      ...(spec.choices && { choices: spec.choices }),
      files: spec.files.map((file, j) => ({ name: file.name, path: "imports/" + i + "/" + j, size: file.size, blob: file })),
    };
  });
  const files = items.map(({ files, ...item }) => ({ ...item, files: files.map(({ blob, ...f }) => f) }));
  const rasters = [...rasterFiles].map(([id, file], i) => ({ id, name: file.name, path: "rasters/" + i, size: file.size, blob: file }));
  const manifest = { format: "rumb", version: 2, state, files, ...(rasters.length && { rasters: rasters.map(({ blob, ...r }) => r) }) };
  await zip.add("project.json", new TextReader(JSON.stringify(manifest)));
  for (const item of items) for (const f of item.files) await zip.add(f.path, new BlobReader(f.blob));
  for (const r of rasters) await zip.add(r.path, new BlobReader(r.blob));
  for (const [name, blob] of Object.entries(baseFiles)) await zip.add("base/" + name, new BlobReader(blob));
  return zip.close();
}
/**
 * Reads a project. `reference` names the reference table (no import may use it)
 * and the base/ files it must contain (`required`) or may contain (`optional`,
 * a list or a function of the saved state).
 */
export async function unpackProject(file, reference) {
  const zip = new ZipReader(new BlobReader(file), options);
  try {
    const entries = new Map(
      (await zip.getEntries()).map((e) => [e.filename, e]),
    );
    const read = (path, writer) => {
      const e = entries.get(path);
      if (!e || e.directory)
        throw new Error("Project is missing " + path + ".");
      return e.getData(writer, { checkSignature: true, useWebWorkers: false });
    };
    const m = JSON.parse(await read("project.json", new TextWriter()));
    if (
      !FORMATS.includes(m.format) ||
      (m.version !== 1 && m.version !== 2) ||
      !m.state ||
      !Array.isArray(m.files)
    )
      throw new Error(
        "Choose a rumb project (.rumb) or a Field Atlas project (.bgis).",
      );
    const inputs = new Map();
    for (const f of m.files) {
      if (
        !/^[a-z_][a-z0-9_]*$/.test(f.table) ||
        f.table === reference.table ||
        inputs.has(f.table)
      )
        throw new Error("Project contains an invalid table name.");
      if (m.version === 1) {
        const blob = await read(f.path, new BlobWriter());
        if (blob.size !== f.size) throw new Error("Imported file size mismatch for " + f.name);
        inputs.set(f.table, new File([blob], f.name));
        continue;
      }
      if (!Array.isArray(f.files) || !f.files.length || !f.files.some((x) => x.name === f.main))
        throw new Error("Project lists an import without its files.");
      const files = [];
      for (const x of f.files) {
        if (typeof x.name !== "string" || /[\\/]/.test(x.name)) throw new Error("Project contains an invalid file name.");
        const blob = await read(x.path, new BlobWriter());
        if (blob.size !== x.size) throw new Error("Imported file size mismatch for " + x.name);
        files.push(new File([blob], x.name));
      }
      const spec = specOf(files.find((x) => x.name === f.main));
      inputs.set(f.table, { ...spec, files, main: f.main, ...(f.choices && { choices: normalizeChoices(f.choices) }) });
    }
    const rasterFiles = new Map();
    for (const r of Array.isArray(m.rasters) ? m.rasters : []) {
      if (typeof r.id !== "string" || !/^raster-[a-z0-9]+$/.test(r.id) || typeof r.name !== "string" || /[\\/]/.test(r.name))
        throw new Error("Project contains an invalid raster.");
      const blob = await read(r.path, new BlobWriter());
      if (blob.size !== r.size) throw new Error("Raster file size mismatch for " + r.name);
      rasterFiles.set(r.id, new File([blob], r.name, { type: "image/tiff" }));
    }
    const base = {};
    for (const name of reference.required)
      base[name] = await read("base/" + name, new BlobWriter());
    const optional =
      typeof reference.optional === "function" ? reference.optional(m.state) : reference.optional || [];
    for (const name of optional)
      if (entries.has("base/" + name))
        base[name] = await read("base/" + name, new BlobWriter());
    return { state: m.state, inputs, base, rasterFiles };
  } finally {
    await zip.close();
  }
}

// What was chosen at import, as a saved project may carry it.
function normalizeChoices(raw) {
  const text = (v) => (typeof v === "string" && v.length < 200 ? v : undefined);
  const out = {};
  if (text(raw.layer)) out.layer = raw.layer;
  if (text(raw.crs) && (parseCRS(raw.crs) || raw.crs.startsWith("EPSG:"))) out.crs = raw.crs;
  const c = raw.coords;
  if (c && text(c.wkt)) out.coords = { wkt: c.wkt };
  else if (c && text(c.x) && text(c.y)) out.coords = { x: c.x, y: c.y };
  return out;
}
