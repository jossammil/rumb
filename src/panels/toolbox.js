// The Toolbox panel: tools by group or by search, a form for the chosen
// tool built from its inputs (tools/registry.js), and the project's runs to
// open again. Vector tools run through tools/run.js; rumb's own tools open
// their panel or dialog. Loaded the first time it shows.
import { numericFields } from "../core/features.js";
import { rankItems } from "../ui/palette.js";
import { $, h, icon } from "../ui/dom.js";
import { activeInputs, defaults, GROUPS, toolById, TOOLS } from "../tools/registry.js";
import { layerFields, rasterLayers, RESULT_LIMIT, runTool, selectionOf, toolLayers } from "../tools/run.js";
import { GEOMETRY_HELPERS, UNITS } from "../tools/vector.js";

// Functions the field calculator offers to insert (DuckDB's own; any other works too).
// [what is inserted, its button, what it does]
const FUNCTIONS = [
  ["round( , 1)", "round()", "round(x, 1): to one decimal"],
  ["coalesce( , 0)", "coalesce()", "coalesce(x, 0): 0 where x is empty"],
  ["nullif( , 0)", "nullif()", "nullif(x, 0): empty where x is 0, to divide by it"],
  ["CASE WHEN  THEN  ELSE  END", "CASE WHEN…", "a value by condition"],
  ["concat( , ' ', )", "concat()", "text joined together"],
  ["upper( )", "upper()", "text in capitals"],
  ["substr( , 1, 5)", "substr()", "part of a text"],
];

export function createToolbox(app) {
  const mount = $("toolbox-panel");
  const search = h("input", { id: "toolbox-search", type: "search", placeholder: "Search tools (buffer, join, grid…)", "aria-label": "Search tools", autocomplete: "off" });
  const list = h("div", { id: "toolbox-tools", class: "toolbox-tools" });
  const form = h("form", { id: "toolbox-form", class: "toolbox-form", hidden: true, novalidate: true });
  const runs = h("ul", { id: "toolbox-history", class: "toolbox-history" });
  mount.replaceChildren(
    h("div", { class: "toolbox-search" }, search),
    list,
    form,
    h("details", { class: "toolbox-runs", id: "toolbox-runs" }, h("summary", { text: "History" }), runs),
  );
  let tool = null,
    values = {},
    tables = [];

  // ---- The list -------------------------------------------------------------------

  const toolButton = (t) =>
    h(
      "li",
      null,
      h("button", { type: "button", class: "toolbox-tool", "data-tool": t.id, title: t.help, onclick: () => open(t.id) }, h("span", { text: t.label }), t.command || t.method ? h("small", { text: "opens a panel" }) : null),
    );
  function renderList() {
    const q = search.value.trim();
    if (q) {
      const found = rankItems(TOOLS, q, 40);
      list.replaceChildren(found.length ? h("ul", { class: "toolbox-found" }, found.map(toolButton)) : h("p", { class: "subtle", text: "No tool matches “" + q + "”." }));
      return;
    }
    list.replaceChildren(
      ...GROUPS.map((g) =>
        h("details", { class: "toolbox-group", "data-group": g, open: g.startsWith("Vector") }, h("summary", { text: g }), h("ul", null, TOOLS.filter((t) => t.group === g).map(toolButton))),
      ),
    );
  }
  search.addEventListener("input", renderList);
  search.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      list.querySelector("[data-tool]")?.click();
    }
  });

  // ---- The form -------------------------------------------------------------------

  /** Opens a tool: its form, or (for rumb's own tools) its panel or dialog. */
  async function open(id, saved = null) {
    const t = toolById(id);
    if (!t) return;
    if (t.command) return app.runCommand(t.command);
    if (t.method) {
      app.docks.show("analysis");
      const select = $("method");
      select.value = t.method;
      select.dispatchEvent(new Event("change", { bubbles: true }));
      return;
    }
    tool = t;
    values = { ...defaults(t), ...(saved ? structuredClone(saved) : {}) };
    // Layer inputs start on the current layer when it fits, else the first that does.
    const layers = toolLayers(app);
    for (const i of t.inputs)
      if (i.kind === "layer" && !values[i.name]) {
        const fits = layers.filter((l) => !i.geometry || i.geometry.includes(l.geometry));
        const pick = fits.find((l) => l.id === app.state.active) || fits[0];
        if (pick) values[i.name] = { id: pick.id, selected: false };
      }
    for (const i of t.inputs)
      if (i.kind === "raster" && !app.layerById(values[i.name])?.raster) {
        const rasters = rasterLayers(app);
        values[i.name] = (rasters.find((l) => l.id === app.state.active) || rasters[0])?.id || "";
      }
    if (t.inputs.some((i) => i.kind === "table")) {
      const db = await app.ws.db();
      const onMap = app.state.stack.some((e) => e.id === app.ref.id);
      if (app.ref.tables && (onMap || saved)) {
        await app.ws.tables().catch(() => null);
        const used = new Set(t.inputs.filter((i) => i.kind === "table").map((i) => values[i.name]?.id));
        await Promise.allSettled(app.ws.sqlTables()
          .filter((table) => onMap || used.has(table.name))
          .map((table) => db.inspect(table.name)));
      }
      tables = db.tables().filter((x) => !x.geometry);
    }
    list.hidden = true;
    search.parentElement.hidden = true;
    form.hidden = false;
    renderForm();
    form.querySelector("select, input, textarea")?.focus();
  }
  function close() {
    tool = null;
    form.hidden = true;
    list.hidden = false;
    search.parentElement.hidden = false;
    search.focus();
  }

  const inputId = (name) => "tool-" + name;
  function fieldsOf(inputName, numeric) {
    const v = values[inputName];
    const id = v?.id ?? v;
    const l = app.layerById(id);
    if (l?.collection) {
      const names = layerFields(app, l);
      if (!numeric) return names;
      const nums = new Set(numericFields(l.collection.features));
      return names.filter((n) => nums.has(n));
    }
    const t = tables.find((x) => x.name === id);
    return t ? t.columns.filter((c) => !numeric || /INT|DOUBLE|FLOAT|DECIMAL|REAL|NUMERIC/.test(c.type)).map((c) => c.name) : [];
  }
  const options = (pairs, value) => pairs.map(([v, label]) => h("option", { value: v, text: label, selected: v === value }));

  function control(i) {
    const id = inputId(i.name);
    const v = values[i.name];
    const set = (next, rerender = true) => {
      values[i.name] = next;
      if (rerender) renderForm(id);
    };
    switch (i.kind) {
      case "layer": {
        const layers = toolLayers(app).filter((l) => !i.geometry || i.geometry.includes(l.geometry));
        if (!layers.length) return h("p", { class: "subtle", text: "No " + (i.geometry ? i.geometry.join(" or ") + " " : "") + "layer is on the map." });
        const selectedCount = v?.id && !i.whole ? selectionOf(app, v.id).length : 0;
        return h(
          "div",
          { class: "tool-layer" },
          h(
            "select",
            { id, name: i.name, onchange: (e) => set({ id: e.target.value, selected: false }) },
            options(
              layers.map((l) => [l.id, l.name + " · " + l.geometry + "s"]),
              v?.id,
            ),
          ),
          selectedCount
            ? h(
                "label",
                { class: "check" },
                h("input", { type: "checkbox", name: i.name + "-selected", checked: !!v.selected, onchange: (e) => set({ ...v, selected: e.target.checked }, false) }),
                " Selected features only (" + selectedCount.toLocaleString("en-US") + ")",
              )
            : null,
        );
      }
      case "raster": {
        const rasters = rasterLayers(app);
        if (!rasters.length) return h("p", { class: "subtle", text: "No raster layer is on the map. Raster ▸ Add a GeoTIFF file." });
        return h(
          "select",
          { id, name: i.name, onchange: (e) => set(e.target.value) },
          options(
            rasters.map((l) => [l.id, l.name + " · " + l.raster.bands + (l.raster.bands === 1 ? " band" : " bands")]),
            v,
          ),
        );
      }
      case "table": {
        const layers = toolLayers(app);
        return h(
          "select",
          { id, name: i.name, onchange: (e) => set(e.target.value ? { id: e.target.value } : "") },
          h("option", { value: "", text: "Choose…" }),
          layers.length ? h("optgroup", { label: "Layers" }, options(layers.map((l) => [l.id, l.name]), v?.id)) : null,
          tables.length ? h("optgroup", { label: "Tables" }, options(tables.map((t) => [t.name, t.name]), v?.id)) : null,
        );
      }
      case "layers": {
        const chosen = new Set(v || []);
        return h(
          "div",
          { id, class: "tool-layers", role: "group" },
          toolLayers(app).map((l) =>
            h(
              "label",
              { class: "check" },
              h("input", {
                type: "checkbox",
                value: l.id,
                checked: chosen.has(l.id),
                onchange: (e) => {
                  e.target.checked ? chosen.add(l.id) : chosen.delete(l.id);
                  set([...chosen], false);
                },
              }),
              " " + l.name,
            ),
          ),
        );
      }
      case "field": {
        const fields = fieldsOf(i.of, i.numeric);
        if (v && !fields.includes(v)) values[i.name] = "";
        return h(
          "select",
          { id, name: i.name, onchange: (e) => set(e.target.value, false) },
          h("option", { value: "", text: i.optional ? "(none: all together)" : "Choose a field…" }),
          options(
            fields.map((f) => [f, f]),
            values[i.name],
          ),
        );
      }
      case "number":
        return h("input", { id, name: i.name, type: "number", value: v, min: i.min, max: i.max, step: i.step ?? "any", oninput: (e) => set(e.target.value, false) });
      case "distance":
        return h(
          "div",
          { class: "tool-distance" },
          h("input", { id, name: i.name, type: "number", min: 0, step: "any", value: v?.value, oninput: (e) => set({ ...values[i.name], value: e.target.value }, false) }),
          h(
            "select",
            { name: i.name + "-unit", "aria-label": i.label + " unit", onchange: (e) => set({ ...values[i.name], unit: e.target.value }, false) },
            options(
              Object.entries(UNITS).map(([u, d]) => [u, d.label]),
              v?.unit,
            ),
          ),
        );
      case "enum":
        return h("select", { id, name: i.name, onchange: (e) => set(e.target.value) }, options(i.options, v));
      case "boolean":
        return h("label", { class: "check" }, h("input", { id, type: "checkbox", name: i.name, checked: !!v, onchange: (e) => set(e.target.checked) }), " " + i.label);
      case "expression": {
        const area = h("textarea", {
          id,
          name: i.name,
          rows: 3,
          spellcheck: false,
          placeholder: i.helpers ? 'round("pop" / $area_sqmi, 1)' : '"population" > 1000',
          text: v || "",
          oninput: (e) => set(e.target.value, false),
        });
        const insert = (text) => {
          const at = area.selectionStart ?? area.value.length;
          area.value = area.value.slice(0, at) + text + area.value.slice(area.selectionEnd ?? at);
          area.focus();
          area.selectionStart = area.selectionEnd = at + text.length;
          set(area.value, false);
        };
        // A field's values, to insert after it: a sample of up to 12, sorted.
        const samples = h("div", { class: "tool-fields tool-values", "aria-label": "Values: click to insert", hidden: true });
        const showValues = (field) => {
          const l = app.layerById(values[i.of]?.id ?? values[i.of]);
          const seen = new Set();
          for (const f of l?.collection?.features || []) {
            const x = f.properties?.[field];
            if (x != null && x !== "") seen.add(x);
            if (seen.size >= 200) break;
          }
          const list = [...seen].sort((a, b) => (typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b)))).slice(0, 12);
          const literal = (x) => (typeof x === "number" ? String(x) : "'" + String(x).replaceAll("'", "''") + "'");
          samples.hidden = !list.length;
          samples.replaceChildren(...list.map((x) => h("button", { type: "button", class: "tool-field", text: literal(x), onclick: () => insert(literal(x)) })));
        };
        return h(
          "div",
          { class: "tool-expression" },
          area,
          h(
            "div",
            { class: "tool-fields", "aria-label": "Fields: click to insert" },
            fieldsOf(i.of).map((f) =>
              h("button", {
                type: "button",
                class: "tool-field",
                text: f,
                onclick: () => {
                  insert('"' + f.replaceAll('"', '""') + '"');
                  showValues(f);
                },
              }),
            ),
          ),
          samples,
          i.helpers &&
            h(
              "div",
              { class: "tool-fields tool-helpers", "aria-label": "Geometry and functions: click to insert" },
              Object.entries(GEOMETRY_HELPERS).map(([name, x]) => h("button", { type: "button", class: "tool-field", text: name, title: x.help, onclick: () => insert(name) })),
              FUNCTIONS.map(([text, label, help]) => h("button", { type: "button", class: "tool-field", text: label, title: help, onclick: () => insert(text) })),
            ),
        );
      }
      default:
        return h("input", { id, name: i.name, type: "text", value: v || "", oninput: (e) => set(e.target.value, false) });
    }
  }

  function renderForm(focusId) {
    if (!tool) return;
    const rows = activeInputs(tool, values).map((i) =>
      h("div", { class: "tool-input", "data-input": i.name }, i.kind === "boolean" ? null : h("label", { for: inputId(i.name), text: i.label }), control(i)),
    );
    const run = h("button", { type: "submit", id: "toolbox-run", class: "primary", text: "Run" });
    form.replaceChildren(
      h(
        "div",
        { class: "toolbox-head" },
        h("button", { type: "button", class: "iconbtn", "aria-label": "Back to the tools", title: "Back to the tools", onclick: close }, icon("up", 14)),
        h("h3", { text: tool.label }),
      ),
      h("p", { class: "subtle toolbox-help", text: tool.help }),
      ...rows,
      h("p", { class: "subtle", text: tool.select ? "The layer's features are selected; the Table and Identify show them." : "The result is a new layer and table (up to " + RESULT_LIMIT.toLocaleString("en-US") + " features)." }),
      h("div", { class: "toolbox-actions" }, run),
    );
    form.onsubmit = (e) => {
      e.preventDefault();
      const t = tool,
        v = structuredClone(values);
      app.perform(run, async () => {
        await runTool(app, t, v);
        renderHistory();
      });
    };
    if (focusId) $(focusId)?.focus();
  }

  // ---- History --------------------------------------------------------------------

  function renderHistory() {
    const list = app.state.toolRuns || [];
    runs.replaceChildren(
      ...(list.length
        ? list.map((r, n) =>
            h(
              "li",
              { "data-run": n },
              h("span", { class: "toolbox-run-label", text: r.label || r.tool }),
              h("time", { datetime: new Date(r.at).toISOString(), text: new Date(r.at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) }),
              h("button", { type: "button", class: "plain-btn", text: "Open", title: "Open this run's form, to change it and run it again", onclick: () => open(r.tool, r.values) }),
            ),
          )
        : [h("li", { class: "subtle", text: "Tools you run in this project are listed here, to run again." })]),
    );
  }

  renderList();
  renderHistory();
  app.store.subscribe((state, changed) => {
    if (changed.has("toolRuns")) renderHistory();
    // Layers added or removed change what a form offers.
    if (tool && (changed.has("layers") || changed.has("stack") || changed.has("picks") || changed.has("active"))) renderForm();
  });
  return {
    focus: () => (tool ? form.querySelector("select, input, textarea")?.focus() : search.focus()),
    open: (id, saved) => open(id, saved),
    history() {
      $("toolbox-runs").open = true;
      $("toolbox-runs").scrollIntoView({ block: "nearest" });
    },
  };
}
