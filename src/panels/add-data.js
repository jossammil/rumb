// Unified Add data dialog:
//   1. By boundary  — pick State / Counties / Tracts / Districts, then multi-select variables
//                     (topic-grouped, source badges, year chips, MOE/CI markers) and add or update a layer.
//   2. By variable  — search across the whole catalog and click level·year availability chips.
//   3. Reference    — add point/line/tile reference layers from layers/library.json.
//   4. Import       — import a local file or connect a web service / COG URL.
import {
  levelById,
  levelsByCategory,
  searchCatalogVariables,
  sourceById,
  topicsForLevel,
  variablesForLevel,
} from "../catalog/geo-catalog.js";
import { number, plural } from "../catalog/format.js";
import { rankItems } from "../ui/palette.js";
import { $, h, icon } from "../ui/dom.js";

function uncertaintyTag(variable, src) {
  if (variable.moe) return "± MOE";
  if (variable.lcl && variable.ucl) return (variable.ci || 95) + "% CI";
  if (variable.modelBased || src?.modelBased) return "modeled";
  return null;
}

/**
 * Opens the unified Add data dialog.
 * Options:
 *   - tab: "boundary" | "variable" | "reference" | "import"
 *   - level: pre-selected boundary level id
 *   - layerId: existing geo boundary layer id to add/remove variables on
 */
export async function openAddData(app, options = {}) {
  const dialog = $("dialog");
  const [gc, library] = await Promise.all([
    app.catalog.geoCatalog ? app.ws.geoCatalog().catch(() => null) : Promise.resolve(null),
    app.ws.library().catch(() => ({ groups: [], layers: [] })),
  ]);

  const targetLayer = options.layerId ? app.state.layers.find((l) => l.id === options.layerId && l.geo) : null;
  let activeTab = options.tab || (gc ? "boundary" : "reference");
  if (!gc && (activeTab === "boundary" || activeTab === "variable")) activeTab = "reference";

  const { admin, district } = gc ? levelsByCategory(gc) : { admin: [], district: [] };
  const defaultLevel =
    targetLayer?.geo?.level ||
    options.level ||
    (gc && (levelById(gc, "county")?.id || levelById(gc, "tract")?.id || gc.levels[0]?.id)) ||
    null;

  let chosenLevel = defaultLevel;
  let varTopic = "";
  let varQuery = "";
  let globalQuery = "";
  let globalSource = "";

  // Selected (var, year) pairs for the By boundary tab, keyed by `${var}:${year}`.
  const selected = new Map();
  const keyOf = (varId, year) => `${varId}:${year}`;
  if (targetLayer?.geo?.vars) {
    for (const item of targetLayer.geo.vars) {
      selected.set(keyOf(item.var, item.year), { var: item.var, year: item.year });
    }
  }

  const body = h("div", { class: "add-data-body" });
  const tabsBar = h("div", { class: "add-data-tabs", role: "tablist", "aria-label": "Add data mode" });

  const tabDefs = [
    ...(gc
      ? [
          { id: "boundary", label: "By boundary" },
          { id: "variable", label: "By variable" },
        ]
      : []),
    { id: "reference", label: "Reference layers" },
    { id: "import", label: "Import" },
  ];

  function renderTabs() {
    tabsBar.replaceChildren(
      ...tabDefs.map((t) =>
        h("button", {
          type: "button",
          class: "add-data-tab" + (activeTab === t.id ? " active" : ""),
          role: "tab",
          "aria-selected": String(activeTab === t.id),
          "data-add-tab": t.id,
          text: t.label,
          onclick: () => {
            if (activeTab === t.id) return;
            activeTab = t.id;
            renderTabs();
            renderBody();
          },
        }),
      ),
    );
  }

  // ---- Tab 1: By boundary ----------------------------------------------------
  function renderBoundaryTab() {
    const level = levelById(gc, chosenLevel);
    const levelBtn = (lvl) =>
      h(
        "button",
        {
          type: "button",
          class: "ad-level" + (lvl.id === chosenLevel ? " active" : ""),
          "data-geo-level": lvl.id,
          disabled: !!targetLayer && lvl.id !== targetLayer.geo.level,
          onclick: () => {
            if (lvl.id === chosenLevel) return;
            chosenLevel = lvl.id;
            varTopic = "";
            selected.clear();
            renderBoundaryTab();
          },
        },
        h("strong", { text: lvl.name }),
        h("small", { text: number(lvl.count) + " " + lvl.nouns }),
      );

    const rail = h(
      "div",
      { class: "ad-levels", role: "listbox", "aria-label": "Boundary level" },
      admin.length > 0 && h("h3", { class: "ad-section-title", text: "Administrative" }),
      ...admin.map(levelBtn),
      district.length > 0 && h("h3", { class: "ad-section-title", text: "Districts" }),
      ...district.map(levelBtn),
    );

    const topics = level ? topicsForLevel(gc, level.id) : [];
    const searchInput = h("input", {
      id: "add-data-var-search",
      type: "search",
      autocomplete: "off",
      value: varQuery,
      placeholder: "Filter " + (level?.name?.toLowerCase() || "") + " variables…",
    });

    const listEl = h("div", { class: "ad-var-list" });
    const countEl = h("span", { class: "ad-selected-count" });
    const submitBtn = h("button", {
      id: "add-data-submit",
      type: "button",
      class: "small-btn primary",
      onclick: () => {
        const vars = [...selected.values()];
        dialog.close();
        if (targetLayer) {
          app.perform(null, () => app.updateGeoLayerVars(targetLayer.id, vars));
        } else {
          app.perform(null, () => app.addGeoLayer({ level: chosenLevel, vars }));
        }
      },
    });

    function updateFooter() {
      const n = selected.size;
      countEl.textContent = n ? plural(n, "variable") + " selected" : "Boundaries only (0 variables)";
      submitBtn.textContent = targetLayer
        ? "Update " + targetLayer.name
        : n
          ? "Add layer (" + n + ")"
          : "Add boundaries";
    }

    function renderVarList() {
      if (!level) return listEl.replaceChildren();
      const rows = variablesForLevel(gc, level.id, { query: varQuery, topic: varTopic });
      if (!rows.length) {
        const allForLevel = variablesForLevel(gc, level.id);
        listEl.replaceChildren(
          h("p", {
            class: "subtle ad-empty",
            text: allForLevel.length
              ? "No variables match your filter."
              : "No built-in indicator tables ship for " + level.name.toLowerCase() + " yet. Add the boundaries to inspect them, count points, or join your own table.",
          }),
        );
        return;
      }

      // Group rows by topic in catalog order.
      const byTopic = new Map();
      for (const r of rows) {
        const t = r.variable.topic;
        if (!byTopic.has(t)) byTopic.set(t, []);
        byTopic.get(t).push(r);
      }

      const nodes = [];
      for (const [topicName, items] of byTopic) {
        nodes.push(h("h4", { class: "library-group", text: topicName }));
        for (const { variable, availability, years } of items) {
          const src = sourceById(gc, variable.source);
          const unc = uncertaintyTag(variable, src);
          // If the variable is selected with a specific year, keep that year; else default to latest.
          let pickedYear = availability.year;
          for (const yr of years) {
            if (selected.has(keyOf(variable.var, yr))) {
              pickedYear = yr;
              break;
            }
          }
          const checked = selected.has(keyOf(variable.var, pickedYear));
          const cb = h("input", {
            type: "checkbox",
            checked,
            "data-geo-var": variable.var,
            onchange: () => {
              const k = keyOf(variable.var, pickedYear);
              if (cb.checked) selected.set(k, { var: variable.var, year: pickedYear });
              else selected.delete(k);
              updateFooter();
            },
          });
          const yearEl =
            years.length > 1
              ? h(
                  "select",
                  {
                    class: "ad-year-select",
                    "aria-label": "Year for " + variable.label,
                    onchange: (e) => {
                      const prev = keyOf(variable.var, pickedYear);
                      pickedYear = Number(e.target.value);
                      if (selected.has(prev)) {
                        selected.delete(prev);
                        selected.set(keyOf(variable.var, pickedYear), { var: variable.var, year: pickedYear });
                      }
                    },
                  },
                  years.map((y) => h("option", { value: String(y), text: String(y), selected: y === pickedYear })),
                )
              : h("span", { class: "ad-chip ad-year", text: String(pickedYear) });

          nodes.push(
            h(
              "label",
              { class: "ad-var-row" },
              cb,
              h(
                "span",
                { class: "ad-var-main" },
                h("span", { class: "ad-var-label", text: variable.label }),
                h(
                  "span",
                  { class: "ad-var-badges" },
                  h("span", { class: "ad-chip ad-source", text: src?.shortName || variable.source }),
                  unc && h("span", { class: "ad-chip ad-unc", text: unc }),
                ),
              ),
              yearEl,
            ),
          );
        }
      }
      listEl.replaceChildren(...nodes);
    }

    const topicRow =
      topics.length > 1
        ? h(
            "div",
            { class: "ad-topic-pills" },
            h("button", {
              type: "button",
              class: "ad-pill" + (!varTopic ? " active" : ""),
              text: "All",
              onclick: () => {
                varTopic = "";
                renderBoundaryTab();
              },
            }),
            ...topics.map((t) =>
              h("button", {
                type: "button",
                class: "ad-pill" + (varTopic === t ? " active" : ""),
                text: t,
                onclick: () => {
                  varTopic = varTopic === t ? "" : t;
                  renderBoundaryTab();
                },
              }),
            ),
          )
        : null;

    searchInput.oninput = () => {
      varQuery = searchInput.value;
      renderVarList();
    };

    const main = h(
      "div",
      { class: "ad-vars" },
      h("label", { for: "add-data-var-search", class: "visually-hidden", text: "Filter variables" }),
      searchInput,
      topicRow,
      listEl,
    );

    const footer = h(
      "div",
      { class: "ad-footer" },
      countEl,
      h(
        "div",
        { class: "ad-footer-actions" },
        h("button", {
          type: "button",
          class: "plain-btn",
          text: "Clear",
          onclick: () => {
            selected.clear();
            renderVarList();
            updateFooter();
          },
        }),
        submitBtn,
      ),
    );

    renderVarList();
    updateFooter();
    body.replaceChildren(h("div", { class: "ad-split" }, rail, main), footer);
  }

  // ---- Tab 2: By variable ----------------------------------------------------
  function renderVariableTab() {
    const searchInput = h("input", {
      id: "add-data-search",
      type: "search",
      autocomplete: "off",
      value: globalQuery,
      placeholder: "Search all variables (diabetes, uninsured, poverty, population…)",
    });

    const srcIds = Object.keys(gc.sources || {});
    const srcRow =
      srcIds.length > 1
        ? h(
            "div",
            { class: "ad-topic-pills" },
            h("button", {
              type: "button",
              class: "ad-pill" + (!globalSource ? " active" : ""),
              text: "All sources",
              onclick: () => {
                globalSource = "";
                renderVariableTab();
              },
            }),
            ...srcIds.map((sid) => {
              const s = sourceById(gc, sid);
              return h("button", {
                type: "button",
                class: "ad-pill" + (globalSource === sid ? " active" : ""),
                text: s.shortName || s.name,
                onclick: () => {
                  globalSource = globalSource === sid ? "" : sid;
                  renderVariableTab();
                },
              });
            }),
          )
        : null;

    const resultsEl = h("div", { class: "ad-var-list ad-global-list" });

    function renderResults() {
      const hits = searchCatalogVariables(gc, globalQuery, { source: globalSource }).slice(0, 60);
      if (!hits.length) {
        resultsEl.replaceChildren(h("p", { class: "subtle ad-empty", text: "No variables match." }));
        return;
      }
      resultsEl.replaceChildren(
        ...hits.map(({ variable, availabilities }) => {
          const src = sourceById(gc, variable.source);
          const unc = uncertaintyTag(variable, src);
          return h(
            "div",
            { class: "ad-global-row", "data-search-var": variable.var },
            h(
              "div",
              { class: "ad-global-head" },
              h("strong", { text: variable.label }),
              h(
                "span",
                { class: "ad-var-badges" },
                h("span", { class: "ad-chip ad-source", text: src?.shortName || variable.source }),
                h("span", { class: "ad-chip", text: variable.topic }),
                unc && h("span", { class: "ad-chip ad-unc", text: unc }),
              ),
            ),
            h(
              "div",
              { class: "ad-avail-chips" },
              ...availabilities.map((a) => {
                const lvl = levelById(gc, a.level);
                const existing = app.state.layers.find((l) => l.geo?.level === a.level);
                const already = existing?.geo?.vars?.some((v) => v.var === variable.var && v.year === a.year);
                return h("button", {
                  type: "button",
                  class: "ad-avail-btn" + (already ? " loaded" : ""),
                  "data-avail-var": variable.var,
                  "data-avail-level": a.level,
                  "data-avail-year": String(a.year),
                  title: already
                    ? "Already on " + existing.name + " — click to color by it"
                    : existing
                      ? "Add to " + existing.name
                      : "Add " + (lvl?.name || a.level) + " layer with this variable",
                  text: (already ? "✓ " : "+ ") + (lvl?.name || a.level) + " · " + a.year,
                  onclick: () => {
                    dialog.close();
                    app.perform(null, () => app.addGeoVariable({ var: variable.var, level: a.level, year: a.year }));
                  },
                });
              }),
            ),
          );
        }),
      );
    }

    searchInput.oninput = () => {
      globalQuery = searchInput.value;
      renderResults();
    };

    renderResults();
    body.replaceChildren(
      h("label", { for: "add-data-search", class: "visually-hidden", text: "Search catalog variables" }),
      searchInput,
      srcRow,
      resultsEl,
    );
    searchInput.focus();
  }

  // ---- Tab 3: Reference layers (library.json) --------------------------------
  function renderReferenceTab() {
    const listed = (library.layers || []).filter((m) => !m.hidden);
    const input = h("input", {
      id: "library-term",
      type: "search",
      autocomplete: "off",
      placeholder: "Fire stations, schools, health…",
    });
    const results = h("div", { id: "library-results" });
    const onMap = new Set(app.state.stack.map((e) => e.id));
    const item = (meta) =>
      h(
        "button",
        {
          class: "layer",
          type: "button",
          "data-library": meta.id,
          disabled: onMap.has(meta.id),
          onclick: () => {
            dialog.close();
            app.perform(null, () => app.addLibraryLayer(meta.id));
          },
        },
        h("span", { class: "layer-swatch " + meta.geometry, style: { "--swatch": meta.style?.color || "var(--accent)" } }),
        h(
          "span",
          { class: "layer-text" },
          h("strong", { text: meta.name }),
          h("small", {
            text: [plural(meta.count, meta.geometry === "point" ? "point" : "area"), meta.vintage, meta.credit]
              .filter(Boolean)
              .join(" · "),
          }),
        ),
        onMap.has(meta.id) && h("span", { class: "tick", title: "On the map" }, icon("check")),
      );

    function show() {
      const q = input.value.trim();
      if (q) {
        const ranked = rankItems(
          listed.map((meta) => ({ label: meta.name, group: meta.group, hint: meta.credit, meta })),
          q,
          40,
        );
        results.replaceChildren(...(ranked.length ? ranked.map((r) => item(r.meta)) : [h("p", { text: "No layers match." })]));
        return;
      }
      results.replaceChildren(
        ...(library.groups || []).flatMap((group) => {
          const layers = listed.filter((m) => m.group === group);
          return layers.length ? [h("h3", { class: "library-group", text: group }), ...layers.map(item)] : [];
        }),
      );
    }

    input.oninput = show;
    show();
    body.replaceChildren(
      h("label", { for: "library-term", class: "visually-hidden", text: "Search reference layers" }),
      input,
      results,
    );
    input.focus();
  }

  // ---- Tab 4: Import ---------------------------------------------------------
  function renderImportTab() {
    body.replaceChildren(
      h(
        "div",
        { class: "ad-import-grid" },
        h(
          "button",
          {
            type: "button",
            id: "add-data-import-file",
            class: "ad-import-card",
            onclick: () => {
              dialog.close();
              $("file-picker").click();
            },
          },
          h("strong", { text: "Import local file…" }),
          h("small", { text: "GeoJSON, Shapefile (.zip), GeoPackage, GeoParquet, CSV with coordinates or IDs, KML, FlatGeobuf, or GeoTIFF raster." }),
        ),
        h(
          "button",
          {
            type: "button",
            id: "add-data-import-web",
            class: "ad-import-card",
            onclick: () => {
              dialog.close();
              app.runCommand("add-service");
            },
          },
          h("strong", { text: "Connect web service or COG URL…" }),
          h("small", { text: "ArcGIS MapServer / FeatureServer / ImageServer, WMS, WMTS, OGC API Features, or Cloud-Optimized GeoTIFF." }),
        ),
      ),
    );
  }

  function renderBody() {
    if (activeTab === "boundary" && gc) renderBoundaryTab();
    else if (activeTab === "variable" && gc) renderVariableTab();
    else if (activeTab === "import") renderImportTab();
    else renderReferenceTab();
  }

  const title = targetLayer ? "Variables for " + targetLayer.name : "Add data";
  const subtitle = targetLayer
    ? "Choose variables from " + app.catalog.region.name + "'s catalog to join onto " + targetLayer.name + "."
    : "Choose boundaries and variables for " + app.catalog.region.name + ", add reference layers, or import your own files.";

  $("dialog-content").replaceChildren(
    h(
      "div",
      { class: "dialog-body add-data" },
      h("h2", { text: title }),
      h("p", { class: "subtle", text: subtitle }),
      tabsBar,
      body,
    ),
  );
  renderTabs();
  renderBody();
  dialog.showModal();
  if (activeTab === "boundary") $("add-data-var-search")?.focus();
}
