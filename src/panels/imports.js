// Importing files: archives opened, files grouped into datasets (a
// Shapefile's sidecars travel with it), each dataset probed, then a layer
// chooser for files that hold several, a CRS prompt when a file does not say,
// and the result added to the map. Loaded the first time something is imported.
import { plural } from "../catalog/format.js";
import {
  ARCHIVES,
  baseName,
  extensionOf,
  fitsLonLat,
  groupFiles,
  keepEntry,
  kmzMain,
  MissingCRS,
  missingMessage,
  parseCRS,
  searchCRS,
  stemOf,
} from "../data/formats.js";
import { RASTER_EXTENSIONS } from "../raster/layers.js";
import { $, h } from "../ui/dom.js";

/** Opens zips and KMZs: their files, as Files named by their path in the drop. */
async function expand(files) {
  const out = [];
  let zip = null;
  for (const file of files) {
    const ext = extensionOf(file.name);
    if (!ARCHIVES[ext]) {
      out.push({ path: file.name, file });
      continue;
    }
    zip ||= await import("@zip.js/zip.js/lib/zip-core-native.js");
    const reader = new zip.ZipReader(new zip.BlobReader(file), { useWebWorkers: false });
    try {
      const entries = (await reader.getEntries()).filter((e) => !e.directory && keepEntry(e.filename));
      const read = async (e) => new File([await e.getData(new zip.BlobWriter(), { useWebWorkers: false })], baseName(e.filename));
      if (ext === "kmz") {
        // A KMZ is one KML (and its images): import the KML under the KMZ's name.
        const main = kmzMain(entries.map((e) => e.filename));
        if (!main) throw new Error(file.name + " holds no KML.");
        const kml = await read(entries.find((e) => e.filename === main));
        out.push({ path: stemOf(file.name) + ".kml", file: new File([kml], stemOf(file.name) + ".kml") });
      } else {
        for (const e of entries) out.push({ path: stemOf(file.name) + "/" + e.filename, file: await read(e) });
      }
    } finally {
      await reader.close();
    }
  }
  return out;
}

/** Shows a question in the dialog; resolves with what `build(done)` passes to done, or null if closed. */
export function ask(build) {
  const dialog = $("dialog");
  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      dialog.removeEventListener("close", closed);
      dialog.close();
      resolve(value);
    };
    const closed = () => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    };
    $("dialog-content").replaceChildren(build(done));
    dialog.addEventListener("close", closed);
    if (!dialog.open) dialog.showModal();
  });
}

/** Which layers of a file to import: all with features are ticked. */
function chooseLayers(file, layers) {
  return ask((done) => {
    const boxes = layers.map((l, i) =>
      h("input", { type: "checkbox", id: "import-layer-" + i, checked: l.count !== 0, value: l.name }),
    );
    const describe = (l) =>
      [l.geometry ? l.geometry.toLowerCase() : "table", l.count == null ? null : plural(l.count, "feature"), l.crs && !/^EPSG:4326$/.test(l.crs) ? l.crs : null]
        .filter(Boolean)
        .join(" · ");
    return h(
      "form",
      {
        class: "dialog-body import-layers",
        onsubmit: (ev) => {
          ev.preventDefault();
          done(layers.filter((_, i) => boxes[i].checked));
        },
      },
      h("h2", { text: "Layers in " + file }),
      h("p", { class: "subtle", text: "Each layer you pick becomes a table and, if it has geometry, a layer on the map." }),
      h(
        "ul",
        { class: "check-list", id: "import-layers" },
        ...layers.map((l, i) =>
          h(
            "li",
            null,
            boxes[i],
            h("label", { for: boxes[i].id }, h("span", { text: l.name }), h("span", { class: "subtle", text: describe(l) })),
          ),
        ),
      ),
      h("div", { class: "dialog-actions" }, h("button", { class: "primary", id: "import-layers-go", type: "submit", text: "Import" })),
    );
  });
}

/**
 * Asks for a CRS. `why` says what is unknown; `test(code)` checks a code by
 * reading the data with it, and returns an error message or null.
 */
export function chooseCRS(file, why, test) {
  return ask((done) => {
    const search = h("input", { type: "search", id: "crs-search", placeholder: "Search: Mississippi, UTM 16N, 2254…", autocomplete: "off" });
    const list = h("ul", { class: "crs-list", id: "crs-list", role: "listbox", "aria-label": "Coordinate systems" });
    const error = h("p", { class: "field-error", id: "crs-error", role: "alert" });
    let chosen = null;
    const pick = async (code) => {
      chosen = code;
      error.textContent = "Checking " + code + "…";
      const problem = await test(code);
      if (chosen !== code) return;
      if (problem) error.textContent = problem;
      else done(code);
    };
    const fill = () => {
      list.replaceChildren(
        ...searchCRS(search.value)
          .slice(0, 40)
          .map((c) =>
            h(
              "li",
              null,
              h("button", { type: "button", class: "crs-item", "data-crs": c.code, onclick: () => pick(c.code) }, h("b", { text: c.code }), " ", c.name),
            ),
          ),
      );
    };
    search.oninput = fill;
    search.onkeydown = (ev) => {
      if (ev.key !== "Enter") return;
      ev.preventDefault();
      const code = parseCRS(search.value) || list.querySelector("[data-crs]")?.dataset.crs;
      if (code) pick(code);
    };
    fill();
    queueMicrotask(() => search.focus());
    return h(
      "div",
      { class: "dialog-body import-crs" },
      h("h2", { text: "Coordinate system of " + file }),
      h("p", { class: "subtle", text: why }),
      h("label", { for: "crs-search", text: "Coordinate system (EPSG code or name)" }),
      search,
      error,
      list,
    );
  });
}

/**
 * Imports files: opens archives, groups datasets, asks what it must, and adds
 * each spatial table to the map. Returns the table names imported.
 */
/** Imports files; `label` names where they came from (a web service) instead of their format. */
export async function importFiles(app, files, { label, name, quiet = false } = {}) {
  // GeoTIFFs become raster layers, read by the raster worker, not DuckDB.
  const rasters = [...files].filter((f) => RASTER_EXTENSIONS.includes(extensionOf(f.name)));
  let rasterErrors = [];
  if (rasters.length) {
    const { importRasters } = await import("../raster/import.js");
    rasterErrors = (await importRasters(app, rasters, { chooseCRS })).errors;
    files = [...files].filter((f) => !rasters.includes(f));
    if (!files.length) {
      if (rasterErrors.length) throw new Error(rasterErrors.join("\n"));
      return [];
    }
  }
  const engine = await app.ws.db();
  app.status("Reading " + plural(files.length, "file") + "…", "running");
  const entries = await expand(files);
  const byPath = new Map(entries.map((e) => [e.path, e.file]));
  const { datasets, skipped } = groupFiles(entries.map((e) => e.path));
  const errors = [...rasterErrors, ...skipped.map((s) => baseName(s.name) + ": " + s.reason)];
  const imported = [];
  for (const d of datasets) {
    const file = baseName(d.main);
    try {
      const missing = missingMessage(d);
      if (missing) throw new Error(missing);
      const spec = {
        files: d.files.map((p) => {
          const f = byPath.get(p);
          return f.name === baseName(p) ? f : new File([f], baseName(p));
        }),
        main: file,
        reader: d.reader,
        label: d.label,
      };
      app.status("Reading " + file + "…", "running");
      const info = await engine.probe(spec);
      // A .json file is GeoJSON, Esri JSON or TopoJSON: GDAL says which.
      if (info.driver && DRIVERS[info.driver]) spec.label = DRIVERS[info.driver];
      if (label) spec.label = label;
      const jobs = [];
      if (info.layers) {
        let layers = info.layers;
        const many = layers.length > 1;
        if (many) {
          // Empty layers (a GPX's routes when it has only waypoints) are not offered.
          const offered = layers.filter((l) => l.count !== 0);
          layers = offered.length > 1 ? await chooseLayers(file, offered) : offered;
          if (!layers) continue;
        }
        for (const l of layers) jobs.push({ layer: many ? l.name : undefined, many, info: l });
      } else if (info.coords) {
        const lonLat = fitsLonLat(info.extent);
        jobs.push({ coords: info.coords, needsCRS: !lonLat, rows: info.rows });
      } else jobs.push({});
      let crs = null;
      for (const job of jobs) {
        const choices = { layer: job.layer, many: job.many, coords: job.coords };
        if (job.needsCRS || (job.info?.geometry && !job.info.crs)) {
          crs ||= await chooseCRS(
            file,
            job.needsCRS
              ? "Its " + (job.coords.wkt ? job.coords.wkt : job.coords.x + " and " + job.coords.y) + " values are not longitude and latitude, so they are in a projected system (feet or meters)."
              : "The file has no projection information (a Shapefile without its .prj, or a drawing).",
            (code) => checkCRS(engine, spec, { ...choices, crs: code }),
          );
          if (!crs) break;
          choices.crs = crs;
        }
        app.status("Importing " + file + (job.layer ? " ▸ " + job.layer : "") + "…", "running");
        const saved = { ...spec, choices: { layer: choices.layer, coords: choices.coords, crs: choices.crs } };
        const table = await engine.importSource(saved, undefined, choices);
        app.ws.inputs.set(table.name, saved);
        imported.push(table);
      }
    } catch (err) {
      errors.push(file + ": " + err.message);
    }
  }
  // Spatial tables go on the map; plain tables open in Data.
  let mapped = 0;
  for (const t of imported) {
    if (!t.geometry) continue;
    try {
      await app.bench.mapSQL("SELECT * FROM " + quote(t.name), name || labelOf(t.name, app), { source: app.ws.inputs.get(t.name).label });
      mapped++;
    } catch (err) {
      errors.push(t.name + ": " + err.message);
    }
  }
  // Data shows the last table imported; plain tables open it.
  const tables = imported.filter((t) => !t.geometry);
  if (imported.length) {
    app.bench.select((tables.at(-1) || imported.at(-1)).name);
    if (tables.length) app.setView("data");
    else if (app.docks.isVisible("data")) app.bench.render("data");
  }
  // Tools that need an imported table (Flows from a table…) show now.
  if (imported.length) app.style.renderControls(app.fieldList(app.layer()));
  if (imported.length && !quiet)
    app.notify(
      "Imported " +
        plural(imported.length, "table") +
        (mapped ? ", " + mapped + " on the map" : "") +
        ". They stay on this device.",
    );
  if (errors.length) throw new Error(errors.join("\n"));
  return imported.map((t) => t.name);
}

const DRIVERS = { GeoJSON: "GeoJSON", ESRIJSON: "Esri JSON", TopoJSON: "TopoJSON" };
const quote = (name) => '"' + name.replaceAll('"', '""') + '"';
// A layer's name: its file, and its layer for files that hold several.
function labelOf(table, app) {
  const spec = app.ws.inputs.get(table);
  return spec.choices?.layer ? spec.choices.layer : stemOf(spec.main);
}

// Reads a dataset with a CRS to see that it works: an error message, or null.
async function checkCRS(engine, spec, choices) {
  try {
    const probe = await engine.importSource(spec, "crs_check_" + Math.random().toString(36).slice(2, 8), choices);
    const extent = await engine.extentOf(probe.name).finally(() => engine.dropTable(probe.name));
    // A wrong system usually puts the data off the globe, or in another hemisphere's numbers.
    if (extent && !fitsLonLat(extent))
      return "With " + choices.crs + " these coordinates land off the map. Try another system.";
    return null;
  } catch (err) {
    if (err instanceof MissingCRS) return err.message;
    return /transform|crs|projection|proj|srs/i.test(err.message)
      ? "rumb could not use " + choices.crs + ": " + err.message.split("\n")[0]
      : err.message.split("\n")[0];
  }
}
