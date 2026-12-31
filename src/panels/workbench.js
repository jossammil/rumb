// The Data and SQL panels: the table library, table previews, the join
// checker, the SQL editor, and adding a query result to the map.
import { number } from "../catalog/format.js";
import { featureId } from "../core/features.js";
import { queryLabelField, queryLayerMeta } from "../core/geo-layers.js";
import { fileName } from "../core/file-name.js";
import { isMeasureField, specLabel } from "../data/formats.js";
import { ident } from "../data/sql.js";
import { FID } from "../edit/model.js";
import { filterSQL } from "../geo/filter-sql.js";
import { uniqueName } from "../print/layout.js";
import { $, fill, h, icon, options, saveBlob } from "../ui/dom.js";

function grid(result) {
  const cell = (v) => (v == null ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v));
  return [
    h(
      "div",
      { class: "table-scroll" },
      h(
        "table",
        { class: "data-table" },
        h(
          "thead",
          null,
          h(
            "tr",
            null,
            result.columns.map((c) => h("th", null, c.name, h("span", { class: "field-tag", text: c.type }))),
          ),
        ),
        h(
          "tbody",
          null,
          result.rows.map((r) => h("tr", null, result.columns.map((c) => h("td", { text: cell(r[c.name]) })))),
        ),
      ),
    ),
    h("p", {
      class: "subtle",
      text: number(result.rows.length) + " rows shown" + (result.truncated ? " · Preview limited" : ""),
    }),
  ];
}
const card = (...children) => h("section", { class: "tool-card" }, ...children);
const header = (title, ...rest) => h("div", { class: "work-header" }, h("h1", { text: title }), ...rest);

export function createWorkbench(app) {
  const ref = app.ref;
  const boundaryByTable = new Map();
  let selected = null,
    epoch = 0,
    lastPreview = null,
    boundaryQuery = null;
  const mount = $("work-content"),
    sqlMount = $("sql-content");
  const button = (id, cls, iconName, text, run) =>
    h(
      "button",
      { id, class: cls, onclick: (ev) => app.perform(ev.currentTarget, run) },
      iconName && icon(iconName, 16),
      text,
    );
  const refOnMap = () => app.state.stack.some((e) => e.id === ref.id);
  const geoLayers = () => app.state.layers.filter((l) => l.geo);
  // Active geo boundary views, imported tables, editable layers, and the reference layer when on the map.
  const attributeTables = () => (app.ws.databaseOpen && refOnMap() ? app.ws.sqlTables() : []);
  const editable = () => app.state.layers.filter((l) => l.editable);
  const tables = () => [
    ...geoLayers().map((l) => l.id),
    ...(refOnMap() ? [ref.id, ...attributeTables().map((t) => t.name)] : []),
    ...app.ws.inputs.keys(),
    ...editable().map((l) => l.editable.table),
    ...(!geoLayers().length && !refOnMap() ? [ref.id] : []),
  ];
  const tableTitle = (t) => {
    const geo = geoLayers().find((l) => l.id === t);
    if (geo) return app.catalog.region.name + " · " + geo.name;
    if (t === ref.id) return app.catalog.region.name + " " + (ref.nouns || "features");
    return (
      attributeTables().find((x) => x.name === t)?.title ||
      (app.ws.inputs.has(t)
        ? specLabel(app.ws.inputs.get(t))
        : editable().find((l) => l.editable.table === t)
          ? "Editable layer · " + editable().find((l) => l.editable.table === t).name
          : t)
    );
  };

  const referenceTarget = () => ({
    id: ref.id,
    name: ref.name,
    table: ref.id,
    idField: ref.idField,
    labelField: ref.labelField,
    noun: ref.noun || "feature",
    nouns: ref.nouns || "features",
    layer: app.ws.display ? app.ws.referenceView() : null,
  });

  const importedKeys = new WeakMap();
  function importedId(layer) {
    const collection = layer.collection;
    if (!importedKeys.has(collection)) {
      const features = collection.features;
      const keys = Object.keys(features[0]?.properties || {});
      const candidates = ["geoid", "fips", "county_id", "tract_id", "area_id", "id"];
      const key = candidates.map((name) => keys.find((k) => k.toLowerCase() === name)).find((field) => {
        if (!field) return false;
        const ids = new Set(features.map((f) => String(f.properties?.[field] ?? "").trim()));
        return ids.size === features.length && !ids.has("");
      });
      importedKeys.set(collection, key);
    }
    return importedKeys.get(collection);
  }

  /** SQL-backed polygon layers with stable feature IDs, focus layer first. */
  function joinTargets() {
    const out = new Map();
    const importQueries = new Map([...app.ws.inputs.keys()].map((table) => ["SELECT * FROM " + ident(table), table]));
    const push = (layer) => {
      if (!layer || out.has(layer.id) || app.kindOf(layer) !== "polygon") return;
      if (layer.id === ref.id) {
        out.set(layer.id, referenceTarget());
        return;
      }
      const table = layer.editable?.table || (layer.geo ? layer.id : importQueries.get(layer.sql));
      const idField = layer.editable ? FID : layer.meta?.idField || (table && importedId(layer));
      if (!table || !idField) return;
      const gc = app.ws.geoCatalogNow?.();
      const level = layer.geo && gc?.levels.find((x) => x.id === layer.geo.level);
      out.set(layer.id, {
        id: layer.id,
        name: layer.name,
        table,
        idField,
        labelField: layer.meta?.labelField,
        noun: level?.noun || "area",
        nouns: level?.nouns || "areas",
        layer,
      });
    };
    push(app.layer());
    for (const e of [...app.state.stack].reverse()) push(app.layerById(e.id));
    for (const l of geoLayers()) push(l);
    return [...out.values()];
  }

  const primaryTarget = () => joinTargets()[0] || referenceTarget();
  const idText = (t = primaryTarget()) => t.name + " " + t.idField;

  async function boundaryForQuery(columns, tables, explicit) {
    const hasKey = (target) => columns.some((c) => c.name.toLowerCase() === target.idField.toLowerCase());
    const primary = primaryTarget();
    let target = explicit && (explicit.id === ref.id ? referenceTarget() : joinTargets().find((t) => t.id === explicit.id));
    if (explicit && !target) throw new Error("The selected boundary layer is no longer available.");
    if (!target) {
      const targets = joinTargets().filter((t, i, all) => all.findIndex((x) => x.table === t.table) === i);
      if (!targets.some((t) => t.id === ref.id)) targets.push(referenceTarget());
      const names = new Set(tables);
      const named = targets.filter((t) => names.has(t.table.toLowerCase()));
      if (app.ws.sqlTables().some((t) => names.has(t.name)) && !named.some((t) => t.id === ref.id))
        named.push(referenceTarget());
      // A raw geo_<level> view shares its geometry with any loaded layer of that level.
      for (const table of tables) {
        if (!table.startsWith("geo_")) continue;
        const match = targets.find((t) => t.layer?.geo?.level === table.slice(4));
        if (match && !named.includes(match)) named.push(match);
      }
      const matches = named.filter(hasKey);
      if (matches.length > 1)
        throw new Error("The query matches more than one boundary layer. Include a geometry column to map it.");
      target = matches[0] || named[0] || primary;
    }
    if (!hasKey(target)) throw new Error("Include a geometry column or a " + idText(target) + " to map this query.");
    if (target.id === ref.id && !target.layer) {
      await app.ws.loadDisplay();
      return referenceTarget();
    }
    return target;
  }

  function showTables() {
    $("table-list").replaceChildren(
      ...tables().map((t) =>
        h(
          "button",
          {
            class: "layer" + (selected === t ? " active" : ""),
            "data-table": t,
            onclick: () => {
              selected = t;
              app.setView("data");
            },
          },
          h("span", { class: "layer-icon" }, icon(t === ref.id || geoLayers().some((l) => l.id === t) ? "map" : "data", 16)),
          h(
            "span",
            { class: "layer-text" },
            h("strong", { text: t }),
            h("small", { text: tableTitle(t) }),
          ),
        ),
      ),
    );
  }

  /** Runs SQL, then adds the result to the map as a new layer. */
  async function mapSQL(sql, name, opts = {}) {
    const engine = await app.ws.db();
    await app.ws.syncGeoViews(app.state.layers);
    app.status("Preparing map layer…", "running");
    const { columns, tables } = await engine.queryInfo(sql);
    const hasGeom = columns.some((c) => /^(GEOMETRY|WKB_BLOB)/.test(c.type));
    const matchedTarget = hasGeom ? null : await boundaryForQuery(columns, tables, opts.target);
    const mapOpts = matchedTarget ? {
      idColumn: matchedTarget.idField,
      lookup: new Map(matchedTarget.layer.collection.features.map((f) => [
        String(f.properties?.[matchedTarget.idField] ?? featureId(f)).trim(),
        f.geometry,
      ])),
      idLabel: idText(matchedTarget),
    } : {};
    let { collection, truncated, seen } = await engine.mapQuery(sql, mapOpts);
    // Too much geometry: simplify it for display (about 50 m, 250 m, or 1 km).
    // If the budget blew out early, skip straight past the finest step.
    let simplified = 0;
    const steps = truncated === "bytes" && seen < 150 ? [0.0025, 0.01] : [0.0005, 0.0025, 0.01];
    for (const tolerance of steps) {
      if (truncated !== "bytes") break;
      app.status("Simplifying the shapes for display…", "running");
      ({ collection, truncated, seen } = await engine.mapQuery(sql, { ...mapOpts, simplify: tolerance }));
      simplified = tolerance;
    }
    if (truncated)
      throw new Error(
        truncated === "rows"
          ? "The map shows up to 50,000 features. Filter or aggregate this in SQL, then add the result to the map."
          : "These shapes are too detailed for the map, even simplified. Filter them in SQL, then add the result to the map.",
      );
    if (!collection.features.length) throw new Error("There are no matching geometries to map.");
    if (matchedTarget) {
      const used = new Set();
      const tNoun = matchedTarget.noun || "area";
      const key = columns.find((c) => c.name.toLowerCase() === matchedTarget.idField.toLowerCase()).name;
      for (const f of collection.features) {
        const id = String(f.properties[key]).trim();
        if (used.has(id))
          throw new Error(
            "The query has multiple rows per " + tNoun + ". Group by " + matchedTarget.idField + " before mapping it.",
          );
        used.add(id);
        f.id = id;
      }
    }
    const layer = {
      id: crypto.randomUUID(),
      name,
      sql,
      collection,
      reference: matchedTarget?.id === ref.id,
      referenceFields: !!opts.referenceJoined,
      ...(matchedTarget?.layer?.geo
        ? { meta: queryLayerMeta(app.ws.geoCatalogNow?.(), matchedTarget.layer, { columns, sql, name, count: collection.features.length }) }
        : !opts.source && { labelField: queryLabelField(columns, matchedTarget || {}) }),
      ...(simplified && { simplified }),
    };
    const fields = app.fieldList(layer);
    // An imported file starts in one color unless a field is worth coloring by.
    if (opts.source) {
      layer.source = opts.source;
      layer.preferredMeasure = fields.find(isMeasureField) || "";
    } else
      layer.preferredMeasure =
        (opts.preferred || []).find((f) => fields.includes(f)) ||
        fields.find((f) => !Object.hasOwn(ref.fields || {}, f)) ||
        fields[0] ||
        "";
    app.addLayer(layer, sql);
    if (simplified) app.notify(name + ": shapes simplified for display (about " + Math.round(simplified * 100000) + " m). SQL and exports use the full shapes.");
  }

  /** A CSV's name: the query layer with the same SQL, else the open project, else "query-results". */
  function queryFileName(sql) {
    const same = app.state.layers.find((l) => l.sql === sql)?.name;
    const project = app.autosave?.project?.name;
    return fileName(same || (project ? project + " query results" : ""), "query-results") + ".csv";
  }

  function sqlView() {
    const state = app.state;
    const edit = h("textarea", { id: "sql-input", class: "scroll-sql", spellcheck: "false" });
    const results = h("div", { id: "query-grid" });
    const showPreview = (r) => results.replaceChildren(card(h("h2", { text: "Query result" }), grid(r)));
    edit.value = state.sql;
    edit.oninput = () => {
      app.store.set({ sql: edit.value });
      lastPreview = null;
      results.replaceChildren();
    };
    edit.onkeydown = (ev) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter") {
        ev.preventDefault();
        $("run-query").click();
      }
    };
    sqlMount.replaceChildren(
      header(
        "SQL editor",
        h("p", {
          class: "help",
          text: "Return geometry or a " + idText() + " to draw the result. Use aggregates to map large inputs.",
        }),
      ),
      card(
        h("div", { class: "preview-head" }, h("h2", null, icon("code"), "DuckDB query")),
        h("label", { class: "work-label", for: "sql-input", text: "SQL" }),
        edit,
        h(
          "div",
          { class: "actions" },
          button("run-query", "primary", "play", "Run query", async () => {
            const sql = edit.value;
            const started = performance.now();
            const db = await app.ws.db();
            await app.ws.syncGeoViews(app.state.layers);
            const r = await db.query(sql);
            app.timings.lastQuery = Math.round(performance.now() - started);
            app.statusbar?.timing();
            if (edit.isConnected && edit.value === sql) {
              lastPreview = { sql, result: r };
              showPreview(r);
            }
          }),
          button("map-query", "secondary", "map", "Add result to map", () => {
            const target = boundaryQuery?.sql === edit.value ? boundaryQuery.target : null;
            return mapSQL(edit.value, uniqueName("Query result", app.allLayers().map((l) => l.name)), { target });
          }),
          button("export-query", "secondary", "download", "Export CSV", async () => {
            const db = await app.ws.db();
            await app.ws.syncGeoViews(app.state.layers);
            saveBlob(await db.exportCSV(edit.value), queryFileName(edit.value));
          }),
        ),
        h("div", { id: "query-status", role: "status" }),
      ),
      results,
    );
    if (lastPreview?.sql === state.sql) showPreview(lastPreview.result);
  }

  async function dataView(token) {
    const table = selected;
    mount.replaceChildren(header(table, h("p", { text: "Opening table…" })));
    try {
      const db = await app.ws.db();
      await app.ws.syncGeoViews(app.state.layers);
      const info = await db.inspect(table);
      const sql = "SELECT * FROM " + ident(table);
      const result = await db.query(sql, { limit: 30 });
      if (token !== epoch) return;
      const builtInGeo = geoLayers().find((l) => l.id === table);
      const custom = table !== ref.id && !builtInGeo,
        keyed = info.columns.filter((c) => c.name !== info.geometry);
      const targetChoices = joinTargets().filter((t) => t.table !== table);
      let chosenTarget = targetChoices.find((t) => t.id === boundaryByTable.get(table)) || targetChoices[0] || referenceTarget();
      const guessKeyFor = (t) => {
        const exact = keyed.find((c) => c.name.toLowerCase() === t.idField.toLowerCase());
        return exact?.name || keyed.find((c) => /^(geoid|fips|county_id|tract_id|id)$/i.test(c.name))?.name || keyed[0]?.name;
      };
      const points =
        info.geometry && result.rows.some((r) => /^(MULTI)?POINT$/i.test(r[info.geometry]));
      const openSQL = (text, target = null) => {
        boundaryQuery = target ? { sql: text, target } : null;
        app.store.set({ sql: text });
        lastPreview = null;
        app.setView("sql");
      };
      const joinResult = h("div", { id: "join-result", "aria-live": "polite" });
      const joinHeading = h("h2", { text: "Join to " + chosenTarget.name });
      const joinKeyLabel = h("label", { for: "join-key", text: "Column containing " + chosenTarget.noun + " " + chosenTarget.idField + "s" });
      const joinKey = custom
        ? h("select", { id: "join-key", onchange: () => joinResult.replaceChildren() }, options(keyed.map((c) => c.name), guessKeyFor(chosenTarget)))
        : null;
      const countNote = h("p", { class: "subtle" });
      const countButton = points && button("count-source", "secondary", null, "Count points by " + chosenTarget.noun, () =>
        openSQL(db.pointCountSQL(table, chosenTarget), chosenTarget),
      );
      const updateCount = () => {
        if (!countButton) return;
        countButton.textContent = "Count points by " + chosenTarget.noun;
        countNote.textContent = "Point counts use " + chosenTarget.noun + " interiors. Points on a boundary are excluded.";
      };
      updateCount();
      const targetSelect =
        custom && targetChoices.length > 1
          ? h(
              "select",
              {
                id: "join-target",
                onchange: (ev) => {
                  chosenTarget = targetChoices.find((t) => t.id === ev.target.value);
                  boundaryByTable.set(table, chosenTarget.id);
                  joinHeading.textContent = "Join to " + chosenTarget.name;
                  joinKeyLabel.textContent = "Column containing " + chosenTarget.noun + " " + chosenTarget.idField + "s";
                  joinKey.value = guessKeyFor(chosenTarget) || joinKey.value;
                  joinResult.replaceChildren();
                  updateCount();
                },
              },
              options(targetChoices.map((t) => [t.id, t.name]), chosenTarget.id),
            )
          : null;
      const checkJoin = async () => {
        const k = joinKey.value,
          t = chosenTarget,
          r = await db.joinReport(table, k, t);
        if (token !== epoch || joinKey.value !== k || chosenTarget !== t) return;
        const join = db.joinSQL(table, k, t);
        fill(
          joinResult,
          h("p", {
            class: "message data-status",
            text:
              number(r.matched) +
              " matched rows · " +
              number(r.unmatched) +
              " unmatched rows · " +
              number(r.duplicateKeys) +
              " duplicate keys · " +
              number(r.missingReference) +
              " " +
              t.nouns +
              " without a match",
          }),
          h(
            "div",
            { class: "actions" },
            button("join-edit", "secondary", null, "Edit join SQL", () => openSQL(join, t)),
            !r.duplicateKeys &&
              r.matched > 0 &&
              button("join-map", "primary", null, "Map joined table", () =>
                mapSQL(join, table + " by " + t.noun, {
                  referenceJoined: t.id === ref.id,
                  target: t,
                  preferred: keyed.filter((c) => c.name !== k).map((c) => c.name),
                }),
              ),
          ),
          r.duplicateKeys > 0 &&
            h("p", {
              class: "subtle",
              text: "Aggregate duplicate keys in SQL to produce one row per " + t.noun + ".",
            }),
        );
      };
      fill(
        mount,
        header(
          table,
          h("p", {
            text:
              (custom || builtInGeo ? tableTitle(table) : ref.summary || ref.name) +
              " · " +
              number(info.rows, 0) +
              " rows · " +
              info.columns.length +
              " columns",
          }),
        ),
        card(
          h("h2", null, icon("layers"), "Use this table"),
          h(
            "div",
            { class: "actions" },
            button("edit-source", "secondary", "code", "Open in SQL", () => openSQL(sql)),
            info.geometry &&
              button("map-source", "secondary", "map", "Map layer", () =>
                builtInGeo ? app.showLayer(builtInGeo.id) : custom ? mapSQL(sql, table) : app.showLayer(ref.id),
              ),
            countButton,
            // The map's spatial filter as SQL, for tables too large to filter in the page.
            custom &&
              info.geometry &&
              app.filter.current() &&
              button("filter-source", "secondary", null, "Apply the map's filter", () => {
                const filter = app.filter.current();
                const layer = filter.kind === "buffer" ? app.layerById(filter.layer) : null;
                const ids = new Set(filter.ids || []);
                openSQL(
                  filterSQL(table, info.geometry, filter, {
                    crs: app.catalog.region.projection,
                    base: layer ? layer.collection.features.filter((f) => ids.has(featureId(f))).map((f) => f.geometry) : [],
                  }),
                );
              }),
          ),
          points && countNote,
        ),
        custom &&
          card(
            joinHeading,
            h(
              "div",
              { class: "form-row" },
              targetSelect && h("div", null, h("label", { for: "join-target", text: "Target boundary layer" }), targetSelect),
              h("div", null, joinKeyLabel, joinKey),
              button("check-join", "secondary", null, "Check join", checkJoin),
            ),
            joinResult,
          ),
        card(h("h2", { text: "Table preview" }), grid(result)),
      );
    } catch (error) {
      if (token === epoch)
        mount.replaceChildren(
          header(table, h("p", { class: "data-status error-text", text: error?.message || String(error) })),
        );
    }
  }

  return {
    render(view) {
      const list = tables();
      if (!selected || !list.includes(selected)) selected = list[0] || ref.id;
      if (view === "sql") return sqlView();
      if (view !== "data") return;
      // Only a newer Data render makes an older one stale: the SQL panel
      // can show beside it.
      const token = ++epoch;
      showTables();
      dataView(token);
    },
    select(table) {
      selected = table;
    },
    reset() {
      selected = null;
      boundaryByTable.clear();
      lastPreview = null;
      boundaryQuery = null;
      // Another project's tables: a panel already on screen lists them now.
      for (const view of ["data", "sql"]) if (app.docks?.isVisible(view)) this.render(view);
    },
    mapSQL,
  };
}
