// Making editable layers: a new, empty one (its geometry kind and fields
// chosen here), or an editable copy of a layer with features. An editable
// layer is a layer like the rest (its features in the project, a table in
// Data and SQL, made by edit/tables.js) that the edit session can change.
// Loaded on first use.
import { plural } from "../catalog/format.js";
import { layerScope } from "../core/scope.js";
import { ask } from "../panels/imports.js";
import { h } from "../ui/dom.js";
import { EDIT_TYPES, fieldNameProblem, fitsKind, GEOMETRIES, inferFields, tableNameFor, toCollection, typedProperties } from "./model.js";

/** Table names already in use: the database's and other editable layers'. */
async function takenNames(app) {
  const db = await app.ws.db();
  return {
    used: [...db.tables().map((t) => t.name), ...app.state.layers.filter((l) => l.editable).map((l) => l.editable.table)],
    reserved: db.tableNameTaken,
  };
}

function addEditable(app, { name, kind, fields, features, preferredMeasure = "" }, { used, reserved }) {
  const initial = tableNameFor(name, used);
  const table = reserved(initial) ? tableNameFor("editable " + name, used) : initial;
  const layer = {
    id: crypto.randomUUID(),
    name,
    sql: 'SELECT * FROM "' + table + '"',
    collection: toCollection(features),
    source: "editable",
    editable: { table, geometry: kind, fields: fields.map(({ name, type }) => ({ name, type })) },
    preferredMeasure,
  };
  app.addLayer(layer, layer.sql);
  return layer;
}

/** The New layer dialog: a name, points, lines or areas, and fields. */
export async function newLayer(app) {
  const taken = await takenNames(app);
  const made = await ask((done) => {
    const name = h("input", { id: "new-layer-name", type: "text", value: "New layer", required: true, autocomplete: "off" });
    const kinds = Object.entries(GEOMETRIES).map(([k, label], i) =>
      h("label", { class: "choice" }, h("input", { type: "radio", name: "new-layer-kind", value: k, id: "new-layer-kind-" + k, checked: i === 0 }), h("span", { text: label })),
    );
    const rows = h("ul", { class: "field-rows", id: "new-layer-fields" });
    const error = h("p", { class: "form-error", role: "alert" });
    const typeSelect = (value) =>
      h("select", { "aria-label": "Field type" }, ...Object.entries(EDIT_TYPES).map(([k, t]) => h("option", { value: k, text: t.label, selected: k === value })));
    function addRow(field = "", type = "text") {
      const input = h("input", { type: "text", value: field, "aria-label": "Field name", placeholder: "field_name", autocomplete: "off" });
      const row = h(
        "li",
        null,
        input,
        typeSelect(type),
        h("button", { type: "button", class: "iconbtn", "aria-label": "Remove this field", title: "Remove this field", text: "×", onclick: () => row.remove() }),
      );
      rows.append(row);
      return input;
    }
    addRow("name", "text");
    return h(
      "form",
      {
        class: "dialog-body new-layer",
        onsubmit: (ev) => {
          ev.preventDefault();
          const fields = [];
          for (const li of rows.children) {
            const fname = li.querySelector("input").value.trim();
            if (!fname) continue;
            const problem = fieldNameProblem(fname, fields.map((f) => f.name));
            if (problem) return (error.textContent = problem);
            fields.push({ name: fname, type: li.querySelector("select").value });
          }
          const label = name.value.trim();
          if (!label) return (error.textContent = "Give the layer a name.");
          done({ name: label, kind: new FormData(ev.target).get("new-layer-kind"), fields });
        },
      },
      h("h2", { text: "New layer" }),
      h("p", { class: "subtle", text: "An empty layer to draw features in. It is kept with the project, and its table shows in Data and SQL." }),
      h("label", { class: "stack", for: "new-layer-name" }, h("span", { text: "Name" })),
      name,
      h("h3", { text: "Features" }),
      h("div", { class: "choices" }, ...kinds),
      h("h3", { text: "Fields" }),
      rows,
      h("button", { type: "button", class: "secondary", id: "new-layer-add-field", text: "Add a field", onclick: () => addRow().focus() }),
      error,
      h("div", { class: "dialog-actions" }, h("button", { class: "primary", id: "new-layer-create", type: "submit", text: "Create and start editing" })),
    );
  });
  if (!made) return null;
  const layer = addEditable(app, { ...made, features: [] }, taken);
  await app.startEditing?.(layer.id);
  return layer;
}

/** Why a layer cannot be copied for editing, or null. */
export function copyProblem(app, l) {
  if (!l) return "Choose a layer first.";
  const scope = layerScope(l);
  if (scope.viewOnly) return scope.reason;
  if (!l.collection?.features?.length) return l.name + " has no features to copy.";
  if (l.generated || l.flows) return l.name + " is drawn from other layers; copy the layers it is made from instead.";
  const kind = app.kindOf(l);
  if (!GEOMETRIES[kind]) return l.name + " mixes points, lines and areas. Extract one kind first (Vector ▸ Extract by expression), then copy that.";
  return null;
}

/** Makes an editable copy of a layer, after asking its name. */
export async function editableCopy(app, l) {
  const problem = copyProblem(app, l);
  if (problem) return app.notify(problem);
  const kind = app.kindOf(l);
  let source = l.collection.features;
  // A map copy simplified for display: the copy takes the full shapes.
  if (l.simplified && l.sql) source = (await (await app.ws.db()).mapQuery(l.sql, { maxBytes: Infinity })).collection.features;
  source = source.filter((f) => fitsKind(f.geometry, kind));
  const fields = inferFields(source);
  const taken = await takenNames(app);
  const name = await ask((done) => {
    const input = h("input", { id: "copy-layer-name", type: "text", value: l.name + " (editable)", required: true, autocomplete: "off" });
    return h(
      "form",
      {
        class: "dialog-body",
        onsubmit: (ev) => {
          ev.preventDefault();
          if (input.value.trim()) done(input.value.trim());
        },
      },
      h("h2", { text: "Make an editable copy" }),
      h("p", {
        class: "subtle",
        text:
          "Copies " + plural(source.length, "feature") + " and " + plural(fields.length, "field") + " of " + l.name + " into a new layer you can edit. " +
          (l.meta ? "The library layer itself stays as it is." : "The original layer stays as it is."),
      }),
      h("label", { class: "stack", for: "copy-layer-name" }, h("span", { text: "Name" })),
      input,
      h("div", { class: "dialog-actions" }, h("button", { class: "primary", id: "copy-layer-go", type: "submit", text: "Make the copy" })),
    );
  });
  if (!name) return null;
  const features = source.map((f, i) => ({ fid: i + 1, properties: typedProperties(f.properties, fields), geometry: f.geometry }));
  const measure = fields.find((f) => f.from === l.preferredMeasure);
  return addEditable(app, { name, kind, fields, features, preferredMeasure: measure?.name || "" }, taken);
}
