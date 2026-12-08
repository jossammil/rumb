// "Add flows…": an imported origin–destination table drawn as arcs. Each row
// joins two places, either areas of a polygon layer (placed at their centers
// of population, or centroids) or coordinate pairs, with an optional value
// that sets the arcs' width (map/flows.js). The flows become a line layer of
// their own, saved in projects with the table; share links leave it out, as
// they leave out every imported table.
import { ident } from "../data/sql.js";
import { MAX_FLOWS, idLookup, odFeatures } from "../map/flows.js";
import { $, h, options, report } from "../ui/dom.js";

// Column names that suggest each role.
const GUESS = {
  from: /^(o|orig|origin|from|source|src|home|start)(_?(id|geoid|fips|code|tract|county))?$|^(origin|from|home)/i,
  to: /^(d|dest|destination|to|target|dst|work|end)(_?(id|geoid|fips|code|tract|county))?$|^(dest|to_|work)/i,
  lon: /(lon|lng|long|longitude|^x)$/i,
  lat: /(lat|latitude|^y)$/i,
  value: /^(count|n|value|flow|flows|trips|total|workers|people|volume|weight|amount)$/i,
};
const NUMERIC = /^(TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT|FLOAT|DOUBLE|DECIMAL|REAL)/;

export async function openFlows(app) {
  const tables = [...app.ws.inputs.keys()];
  if (!tables.length) throw new Error("Import a table with origin and destination columns first (File, Import data files).");
  const engine = await app.ws.db();
  // Areas the ids can name: polygon layers on the map (the focus first), plus other loaded polygon layers.
  const polygons = [app.state.active, ...app.state.stack.map((e) => e.id), ...app.state.layers.map((l) => l.id)]
    .filter((id, i, all) => id && all.indexOf(id) === i)
    .map((id) => app.layerById(id))
    .filter((l) => l?.collection?.features?.length && app.kindOf(l) === "polygon");

  const table = h("select", { id: "flows-table" }, options(tables.map((t) => [t, t])));
  const mode = h(
    "select",
    { id: "flows-mode" },
    options([
      ...polygons.map((l) => ["areas:" + l.id, "Area ids of " + l.name]),
      ["points", "Longitude and latitude columns"],
    ]),
  );
  const pick = (id) => h("select", { id });
  const cols = {
    from: pick("flows-from"),
    to: pick("flows-to"),
    fromLon: pick("flows-from-lon"),
    fromLat: pick("flows-from-lat"),
    toLon: pick("flows-to-lon"),
    toLat: pick("flows-to-lat"),
    value: pick("flows-value"),
  };
  const field = (key, text) => h("div", null, h("label", { for: cols[key].id, text }), cols[key]);
  const areaFields = h("div", { class: "two-fields" }, field("from", "Origin"), field("to", "Destination"));
  const pointFields = h(
    "div",
    null,
    h("div", { class: "two-fields" }, field("fromLon", "Origin longitude"), field("fromLat", "Origin latitude")),
    h("div", { class: "two-fields" }, field("toLon", "Destination longitude"), field("toLat", "Destination latitude")),
  );

  let columns = [];
  async function readColumns() {
    columns = (await engine.query("SELECT * FROM " + ident(table.value), { limit: 1 })).columns;
    const names = columns.map((c) => c.name);
    const numeric = columns.filter((c) => NUMERIC.test(c.type)).map((c) => c.name);
    const guess = (re, list, not = []) => list.find((n) => re.test(n) && !not.includes(n)) || list.find((n) => !not.includes(n)) || "";
    const from = guess(GUESS.from, names);
    const to = guess(GUESS.to, names, [from]);
    const lonOf = (side) => names.find((n) => GUESS[side].test(n) && GUESS.lon.test(n)) || "";
    const latOf = (side) => names.find((n) => GUESS[side].test(n) && GUESS.lat.test(n)) || "";
    const set = (key, list, value) => cols[key].replaceChildren(...options(list, value));
    const all = names.map((n) => [n, n]);
    set("from", all, from);
    set("to", all, to);
    set("fromLon", all, lonOf("from") || guess(GUESS.lon, names));
    set("fromLat", all, latOf("from") || guess(GUESS.lat, names));
    set("toLon", all, lonOf("to") || names.filter((n) => GUESS.lon.test(n))[1] || "");
    set("toLat", all, latOf("to") || names.filter((n) => GUESS.lat.test(n))[1] || "");
    set(
      "value",
      [["", "None: every flow the same width"], ...numeric.map((n) => [n, n])],
      numeric.find((n) => GUESS.value.test(n)) || "",
    );
  }
  const showMode = () => {
    const areas = mode.value !== "points";
    areaFields.hidden = !areas;
    pointFields.hidden = areas;
  };
  table.onchange = () => readColumns().catch(report);
  mode.onchange = showMode;

  async function apply() {
    app.status("Reading flows…", "running");
    const spec =
      mode.value === "points"
        ? { mode: "points", fromLon: cols.fromLon.value, fromLat: cols.fromLat.value, toLon: cols.toLon.value, toLat: cols.toLat.value }
        : { mode: "areas", from: cols.from.value, to: cols.to.value };
    spec.value = cols.value.value || null;
    const { rows, truncated } = await engine.query("SELECT * FROM " + ident(table.value), { limit: MAX_FLOWS });
    let place = {};
    if (spec.mode === "areas") {
      const areas = app.layerById(mode.value.slice(6));
      const { points } = await app.analysis.locations(areas, areas.collection.features);
      const inverse = app.tools.projection.inverse;
      const ids = Object.keys(points);
      place = { lookup: idLookup(ids), positionOf: (id) => (points[id] ? inverse(points[id]) : null) };
    }
    const { features, unplaced, same } = odFeatures(rows, spec, place);
    if (!features.length)
      throw new Error(
        "None of the " + rows.length.toLocaleString() + " rows could be placed" +
          (spec.mode === "areas" ? ": check that the origin and destination columns hold ids of the areas." : ": check the coordinate columns."),
      );
    const layer = {
      id: "flows_" + table.value,
      name: "Flows: " + table.value,
      flows: table.value,
      collection: { type: "FeatureCollection", features },
      preferredMeasure: spec.value || "miles",
      extraFields: {
        miles: { label: "Straight-line miles", format: "number", unit: " mi" },
        ...(spec.value ? { [spec.value]: { label: spec.value, format: "number" } } : {}),
      },
    };
    $("dialog").close();
    app.showGenerated(layer, { render: "arcs" });
    const left = [
      unplaced && unplaced.toLocaleString() + " could not be placed",
      same && same.toLocaleString() + " start and end in the same place",
      truncated && "only the first " + MAX_FLOWS.toLocaleString() + " rows were read",
    ].filter(Boolean);
    app.notify("Added " + features.length.toLocaleString() + " flows" + (left.length ? " (" + left.join("; ") + ")." : "."));
  }

  $("dialog-content").replaceChildren(
    h(
      "div",
      { class: "dialog-body flows" },
      h("h2", { text: "Add flows" }),
      h("p", {
        class: "subtle",
        text: "Each row of an imported table becomes an arc from its origin to its destination: commutes, referrals, migration. Areas are placed at their centers of population (or centroids). Up to " + MAX_FLOWS.toLocaleString() + " rows.",
      }),
      h("label", { for: "flows-table", text: "Table" }),
      table,
      h("label", { for: "flows-mode", text: "Places" }),
      mode,
      areaFields,
      pointFields,
      h("label", { for: "flows-value", text: "Width by" }),
      cols.value,
      h("div", { class: "actions" }, h("button", { class: "primary", id: "flows-go", text: "Add flows", onclick: (ev) => app.perform(ev.currentTarget, apply) })),
    ),
  );
  await readColumns();
  showMode();
  $("dialog").showModal();
}
