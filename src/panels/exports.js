// "Export layer data…" (W): one layer on the map, all its features or the
// ones the filter keeps or the selection, as CSV, GeoJSON, GeoParquet,
// GeoPackage, a zipped Shapefile, KML or FlatGeobuf. The last four, and any
// export in a projected coordinate system, load data/write-vector.js.
import { plural } from "../catalog/format.js";
import { featureId } from "../core/features.js";
import { exportFeatures, exportName, featuresCSV, featuresGeoJSON } from "../data/export.js";
import { COMMON_CRS } from "../data/formats.js";
import { $, h, options, saveBlob } from "../ui/dom.js";

/** Export formats: label, and whether they can be in another coordinate system. */
const FORMATS = [
  ["gpkg", "GeoPackage (.gpkg)", true],
  ["shp", "Shapefile (zipped .shp, .dbf, .prj)", true],
  ["geojson", "GeoJSON (.geojson)", false],
  ["kml", "KML for Google Earth (.kml)", false],
  ["fgb", "FlatGeobuf (.fgb)", true],
  ["parquet", "GeoParquet (.parquet; loads the SQL engine)", false],
  ["csv", "CSV (a table; points keep their coordinates)", true],
];
const VECTOR = new Set(["gpkg", "shp", "fgb", "kml"]);
const GEOGRAPHIC = new Set(["EPSG:4326", "EPSG:4269"]);

export function openExport(app, id = app.state.active) {
  const { state } = app;
  const layers = [...state.stack].reverse().map((e) => app.layerById(e.id)).filter(Boolean);
  const layerSelect = h("select", { id: "export-layer" }, options(layers.map((l) => [l.id, l.name]), id));
  const scope = h("select", { id: "export-scope" });
  const format = h("select", { id: "export-format" }, options(FORMATS.map(([v, label]) => [v, label]), "gpkg"));
  const crs = h("select", { id: "export-crs" }, options(COMMON_CRS.map((c) => [c.code, c.code + " · " + c.name]), "EPSG:4326"));
  const crsNote = h("p", { class: "subtle", id: "export-crs-note" });
  const note = h("p", { class: "subtle" });
  /** The ids a scope keeps, or null for all. */
  function idsFor(l, which) {
    if (which === "filtered") return new Set(app.filter.keptFor(l)?.keys() || []);
    if (which === "selected") return new Set([...(state.picks || []), state.selected].filter(Boolean).map(String));
    return null;
  }
  function refresh() {
    const l = app.layerById(layerSelect.value);
    const choices = [["all", "All " + plural(l.collection.features.length, "feature")]];
    const kept = app.filter.keptFor(l);
    if (kept) choices.push(["filtered", "Kept by the filter (" + kept.size + ")"]);
    const sel = idsFor(l, "selected");
    if (l.id === state.active && sel.size) choices.push(["selected", "Selected (" + sel.size + ")"]);
    const was = scope.value;
    scope.replaceChildren(...options(choices, choices.some(([v]) => v === was) ? was : kept ? "filtered" : "all"));
    const projectable = FORMATS.find(([v]) => v === format.value)[2];
    crs.disabled = !projectable;
    crsNote.textContent = projectable
      ? format.value === "csv"
        ? "Points get x and y columns in a projected system, lon and lat otherwise."
        : "Reprojected from longitude and latitude (EPSG:4326)."
      : "This format is always longitude and latitude (EPSG:4326).";
    note.textContent =
      "Columns: every field, style_color and style_class as drawn" + (kept ? ", and distance_mi from the filter" : "") + ".";
  }
  layerSelect.onchange = refresh;
  format.onchange = refresh;
  async function run() {
    const l = app.layerById(layerSelect.value);
    const which = scope.value;
    const kind = format.value;
    const code = crs.disabled ? "EPSG:4326" : crs.value;
    const distances = app.filter.current()?.kind !== "polygon" ? app.filter.keptFor(l) : null;
    let source = l.collection.features;
    // Shapes simplified for the map: exports read the full ones again.
    if (l.simplified && l.sql) {
      app.status("Reading the full shapes…", "running");
      const full = await (await app.ws.db()).mapQuery(l.sql, { maxBytes: Infinity });
      if (full.collection.features.length === source.length)
        source = source.map((f, i) => ({ ...f, geometry: full.collection.features[i].geometry }));
    }
    const features = exportFeatures(source, {
      ids: idsFor(l, which),
      drawn: app.style.drawn(l.id),
      distances,
      idOf: featureId,
    });
    if (!features.length) throw new Error("There are no features to export.");
    // Layers a user added have generated ids: their files take the layer's name.
    const stem = exportName(/^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(l.id) ? l.name : l.id, which);
    let extra = null;
    if (VECTOR.has(kind)) {
      app.status("Writing " + FORMATS.find(([v]) => v === kind)[1].replace(/ \(.*/, "") + "…", "running");
      const { writeVector } = await import("../data/write-vector.js");
      const out = await writeVector(kind, features, { name: stem, code, getEngine: () => app.ws.db() });
      saveBlob(out.blob, out.name);
      extra = out.note;
    } else if (kind === "csv") {
      let list = features;
      if (code !== "EPSG:4326") {
        app.status("Reprojecting…", "running");
        const { inCRS } = await import("../data/write-vector.js");
        list = await inCRS(features, code, await app.ws.db());
      }
      const names = GEOGRAPHIC.has(code) ? {} : { x: "x", y: "y" };
      saveBlob(new Blob([featuresCSV(list, names)], { type: "text/csv;charset=utf-8" }), stem + ".csv");
    } else if (kind === "geojson")
      saveBlob(new Blob([featuresGeoJSON(features)], { type: "application/geo+json" }), stem + ".geojson");
    else {
      const engine = await app.ws.db();
      app.status("Writing GeoParquet…", "running");
      saveBlob(await engine.exportGeoParquet(featuresGeoJSON(features)), stem + ".parquet");
    }
    $("dialog").close();
    app.notify("Exported " + plural(features.length, "feature") + " of " + l.name + (code !== "EPSG:4326" ? " in " + code : "") + "." + (extra ? " " + extra : ""));
  }
  $("dialog-content").replaceChildren(
    h(
      "div",
      { class: "dialog-body export" },
      h("h2", { text: "Export layer data" }),
      h("label", { for: "export-layer", text: "Layer" }),
      layerSelect,
      h("label", { for: "export-scope", text: "Features" }),
      scope,
      h("label", { for: "export-format", text: "Format" }),
      format,
      h("label", { for: "export-crs", text: "Coordinate system" }),
      crs,
      crsNote,
      note,
      h("button", { class: "primary", id: "export-go", text: "Export", onclick: (ev) => app.perform(ev.currentTarget, run) }),
    ),
  );
  refresh();
  $("dialog").showModal();
}
