// Layer Properties: the tabs over the current layer's settings (Symbology,
// Labels, Rendering, Fields, Source), the rule-based symbology editor, the
// zoom range a layer shows in, field aliases and which fields show, and what
// the layer is. Symbology's other controls are panels/style.js.
import { number, plural } from "../catalog/format.js";
import { sourceById, variableById } from "../catalog/geo-catalog.js";
import { QUALITATIVE } from "../map/classify.js";
import { normalizeFieldConfig } from "../core/fields.js";
import { specLabel } from "../data/formats.js";
import { mapColors } from "../map/basemap-style.js";
import { LABEL_DEFAULTS, matchesLabelWhere, normalizeLabelStyle, previewLabel, templateError, templateFields } from "../map/labels.js";
import { conditionsOf, describeRule, MAX_CONDITIONS, normalizeRules, OPS, RULE_SIZE } from "../map/rules.js";
import { $, h, options, report } from "../ui/dom.js";
import { hostOf, SERVICE_NAMES } from "../web/layers.js";

export function createProperties(app) {
  let tab = "symbology";
  const tabs = () => [...document.querySelectorAll("#sec-style [data-ptab]")].filter((b) => !b.hidden);
  // A raster layer (pictures from a server) has no features to color, label or
  // list; a GeoTIFF's Symbology is its own (panels/raster-style.js).
  const NOT_RASTER = ["symbology", "labels", "fields"];
  const offFor = (l, name) => NOT_RASTER.includes(name) && !(l.raster && name === "symbology");

  function select(name, { focus = false } = {}) {
    tab = name;
    for (const b of tabs()) {
      const on = b.dataset.ptab === name;
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
    }
    for (const el of document.querySelectorAll("#sec-style [data-prop-tab]")) el.hidden = el.dataset.propTab !== name;
    render();
  }
  for (const b of tabs()) b.addEventListener("click", () => select(b.dataset.ptab));
  $("sec-style").querySelector(".prop-tabs").addEventListener("keydown", (e) => {
    const list = tabs(),
      at = list.findIndex((b) => b.dataset.ptab === tab);
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (step) {
      e.preventDefault();
      select(list[(at + step + list.length) % list.length].dataset.ptab, { focus: true });
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      select(list[e.key === "Home" ? 0 : list.length - 1].dataset.ptab, { focus: true });
    }
  });

  const entry = () => app.state.stack.find((e) => e.id === app.state.active) || { id: app.state.active };
  const setEntry = (patch) => {
    const { stack, active } = app.state;
    app.store.set({ stack: stack.map((e) => (e.id === active ? { ...e, ...patch } : e)) });
    app.renderAll();
  };

  /** Fields of the current layer, from its first features. */
  function fieldsOf(l) {
    const seen = new Set();
    for (const f of l.collection.features.slice(0, 200)) for (const k of Object.keys(f.properties || {})) if (!k.startsWith("__")) seen.add(k);
    return [...seen];
  }
  const numeric = (l, field) => l.collection.features.slice(0, 200).some((f) => typeof f.properties?.[field] === "number");

  // ---- Rule-based symbology -------------------------------------------------

  /** Rules to start from: the first number field split at its median, or the first field filled. */
  function starterRules(l) {
    const fields = fieldsOf(l);
    const num = fields.find((f) => numeric(l, f));
    if (num) {
      const values = l.collection.features.map((f) => f.properties?.[num]).filter(Number.isFinite).sort((a, b) => a - b);
      const median = values.length ? Number(values[Math.floor(values.length / 2)].toPrecision(3)) : 0;
      return [
        { field: num, op: ">=", value: median, color: QUALITATIVE[0] },
        { op: "else", color: QUALITATIVE[1] },
      ];
    }
    return [
      { field: fields[0] || "name", op: "filled", color: QUALITATIVE[0] },
      { op: "else", color: QUALITATIVE[1] },
    ];
  }

  /** Turns rule-based symbology on for the current layer. */
  function useRules() {
    const l = app.layer();
    app.analysis.clearResults();
    app.store.set({ symbolRules: app.state.symbolRules || starterRules(l), category: null });
    app.renderAll();
  }

  function setRules(rules) {
    app.store.set({ symbolRules: normalizeRules(rules) || [{ op: "else", color: QUALITATIVE[0] }] });
    app.renderAll();
  }

  function renderRules() {
    const el = $("rules-editor");
    const rules = app.state.symbolRules;
    el.hidden = !rules;
    if (!rules) return el.replaceChildren();
    const l = app.layer();
    const fields = fieldsOf(l);
    // Rules can size points (and a mixed layer's points).
    const kind = app.kindOf(l),
      sizes = kind === "point" || kind === "mixed";
    const edit = (i, patch) => setRules(rules.map((r, k) => (k === i ? { ...r, ...patch } : r)));
    // Condition k of rule i: 0 is the rule's own test, then its added ones.
    const editCondition = (i, k, patch) => {
      const r = rules[i];
      if (k === 0) return edit(i, patch);
      edit(i, { more: r.more.map((c, j) => (j === k - 1 ? { ...c, ...patch } : c)) });
    };
    const removeCondition = (i, k) => {
      const r = rules[i],
        rest = conditionsOf(r).filter((_, j) => j !== k);
      const [first, ...more] = rest;
      setRules(rules.map((x, j) => (j === i ? { ...x, field: first.field, op: first.op, value: first.value, more } : x)));
    };
    const n = (i) => " for rule " + (i + 1);
    const conditionEditor = (r, i, c, k) => {
      const which = k ? " (condition " + (k + 1) + ")" : "";
      return h(
        "span",
        { class: "rule-test", dataset: { condition: k } },
        h(
          "select",
          { "aria-label": "Field" + n(i) + which, onchange: (e) => editCondition(i, k, { field: e.target.value }) },
          options(fields.map((f) => [f, app.label(f, l)]), c.field),
        ),
        h(
          "select",
          { "aria-label": "Test" + n(i) + which, onchange: (e) => editCondition(i, k, { op: e.target.value }) },
          options(
            Object.entries(OPS)
              .filter(([key]) => key !== "else")
              .map(([key, o]) => [key, o.label]),
            c.op,
          ),
        ),
        OPS[c.op].value &&
          h("input", {
            type: "text",
            value: String(c.value ?? ""),
            "aria-label": "Value" + n(i) + which,
            onchange: (e) => editCondition(i, k, { value: e.target.value }),
          }),
        r.more?.length > 0 &&
          h("button", {
            class: "iconbtn rule-drop",
            type: "button",
            "aria-label": "Remove condition " + (k + 1) + n(i),
            onclick: () => removeCondition(i, k),
            text: "×",
          }),
      );
    };
    const move = (i, d) => {
      const next = [...rules];
      [next[i], next[i + d]] = [next[i + d], next[i]];
      setRules(next);
    };
    const rows = rules.map((r, i) =>
      h(
        "div",
        { class: "rule-row", "data-rule": i },
        h("input", {
          type: "color",
          value: r.color,
          "aria-label": "Color for rule " + (i + 1),
          onchange: (e) => edit(i, { color: e.target.value }),
        }),
        r.op === "else"
          ? h("span", { class: "rule-else", text: "Everything else" })
          : h(
              "div",
              { class: "rule-conditions" },
              conditionsOf(r).map((c, k) => [
                // How the conditions join: chosen once, between the first two.
                k === 1 &&
                  h(
                    "select",
                    { class: "rule-join", "aria-label": "Join conditions" + n(i), onchange: (e) => edit(i, { join: e.target.value }) },
                    options([["and", "and (all of these)"], ["or", "or (any of these)"]], r.join || "and"),
                  ),
                k > 1 && h("span", { class: "rule-join-word", text: r.join === "or" ? "or" : "and" }),
                conditionEditor(r, i, c, k),
              ]),
              conditionsOf(r).length < MAX_CONDITIONS &&
                h("button", {
                  class: "plain-btn rule-more",
                  type: "button",
                  "aria-label": "Add a condition" + n(i),
                  text: "+ Condition",
                  onclick: () => edit(i, { more: [...(r.more || []), { field: r.field, op: "filled" }], join: r.join || "and" }),
                }),
            ),
        h(
          "div",
          { class: "rule-foot" },
          h("input", {
            type: "text",
            class: "rule-label",
            value: r.label || "",
            placeholder: describeRule({ ...r, label: undefined }, (f) => app.label(f, l)),
            "aria-label": "Legend label for rule " + (i + 1),
            onchange: (e) => edit(i, { label: e.target.value }),
          }),
          sizes &&
            h("input", {
              type: "number",
              class: "rule-size",
              min: RULE_SIZE.min,
              max: RULE_SIZE.max,
              step: 1,
              value: r.size ?? "",
              placeholder: "size",
              title: "Point size (radius in pixels); empty keeps the layer's size",
              "aria-label": "Point size" + n(i),
              onchange: (e) => edit(i, { size: e.target.value === "" ? undefined : Number(e.target.value) }),
            }),
        ),
        h(
          "span",
          { class: "rule-tools" },
          h("button", { class: "iconbtn", type: "button", "aria-label": "Move rule " + (i + 1) + " up", disabled: i === 0, onclick: () => move(i, -1), text: "↑" }),
          h("button", {
            class: "iconbtn",
            type: "button",
            "aria-label": "Remove rule " + (i + 1),
            disabled: rules.length < 2,
            onclick: () => setRules(rules.filter((_, k) => k !== i)),
            text: "×",
          }),
        ),
      ),
    );
    const hasElse = rules.some((r) => r.op === "else");
    el.replaceChildren(
      h("p", { class: "subtle", text: "Each feature takes the first rule it matches, top to bottom." }),
      ...rows,
      h(
        "div",
        { class: "rule-actions" },
        h("button", {
          class: "small-btn",
          type: "button",
          id: "add-rule",
          text: "Add rule",
          onclick: () => {
            const at = hasElse ? rules.findIndex((r) => r.op === "else") : rules.length;
            const rule = { field: fields[0], op: "filled", color: QUALITATIVE[rules.length % QUALITATIVE.length] };
            setRules([...rules.slice(0, at), rule, ...rules.slice(at)]);
          },
        }),
        !hasElse &&
          h("button", {
            class: "small-btn",
            type: "button",
            text: "Add “everything else”",
            onclick: () => setRules([...rules, { op: "else", color: "#999999" }]),
          }),
      ),
    );
  }

  // ---- Labels -------------------------------------------------------------------

  function renderLabels() {
    const l = app.layer(),
      kind = app.kindOf(l),
      e = entry();
    const ls = e.labelStyle || {};
    const on = !!(e.label || ls.text);
    const set = (patch) => setEntry({ labelStyle: normalizeLabelStyle({ ...ls, ...patch }) });
    const fields = fieldsOf(l);
    const field = (label, control) => [h("label", { for: control.id, text: label }), control];
    const numInput = (id, key, min, max, step, value, placeholder) =>
      h("input", {
        id,
        type: "number",
        min,
        max,
        step,
        value: value ?? "",
        placeholder: placeholder ?? "",
        onchange: (ev) => set({ [key]: ev.target.value === "" ? undefined : Number(ev.target.value) }),
      });
    const theme = mapColors();
    const where = ls.where || null;
    const starterWhere = () => {
      const targetField = e.label && fields.includes(e.label) ? e.label : fields.find((f) => numeric(l, f)) || fields[0] || "name";
      return numeric(l, targetField) ? { field: targetField, op: ">", value: 5 } : { field: targetField, op: "filled" };
    };
    const editWhereCond = (k, patch) => {
      if (!where) return;
      if (k === 0) return set({ where: { ...where, ...patch } });
      set({ where: { ...where, more: (where.more || []).map((c, j) => (j === k - 1 ? { ...c, ...patch } : c)) } });
    };
    const removeWhereCond = (k) => {
      if (!where) return;
      const rest = conditionsOf(where).filter((_, j) => j !== k);
      if (!rest.length) return set({ where: undefined });
      const [first, ...more] = rest;
      set({ where: { field: first.field, op: first.op, value: first.value, ...(more.length ? { more, join: where.join || "and" } : {}) } });
    };

    const allFeatures = l.collection.features;
    const matchingFeatures = where ? allFeatures.filter((f) => matchesLabelWhere(where, f.properties || {})) : allFeatures;
    const sampleFeature =
      matchingFeatures.find((f) => previewLabel(e.label, ls, f.properties || {}) !== "") ||
      matchingFeatures.find((f) => f.properties) ||
      null;
    const formulaErr = templateError(ls.text || "");

    $("label-options").replaceChildren(
      h(
        "div",
        { class: "look-grid" },
        ...field(
          "Text",
          h("input", {
            id: "label-text",
            type: "text",
            value: ls.text || "",
            placeholder: e.label ? "{" + e.label + "}" : "{round(value, 1)} or {if(value > 5, round(value, 1), \"\")}",
            title: "Fields or formulas in braces: {name}, {rate:.1f}, {round(rate, 1)}, {if(rate > 5, round(rate, 1), \"\")}",
            onchange: (ev) => set({ text: ev.target.value }),
          }),
        ),
        ...field(
          "Decimals",
          h(
            "select",
            {
              id: "label-decimals",
              title: "Round numeric label values to a fixed maximum number of decimal places",
              onchange: (ev) => set({ decimals: ev.target.value === "" ? undefined : Number(ev.target.value) }),
            },
            options(
              [
                ["", "As stored"],
                ["0", "0 (integer)"],
                ["1", "1"],
                ["2", "2"],
                ["3", "3"],
                ["4", "4"],
              ],
              ls.decimals == null ? "" : String(ls.decimals),
            ),
          ),
        ),
        ...field("Size", numInput("label-size", "size", 6, 32, 1, ls.size ?? LABEL_DEFAULTS.size)),
        ...field("Color", h("input", { id: "label-color", type: "color", value: ls.color || theme.label, onchange: (ev) => set({ color: ev.target.value }) })),
        ...field("Halo", h("input", { id: "label-halo", type: "color", value: ls.halo || theme.halo, onchange: (ev) => set({ halo: ev.target.value }) })),
        ...field("Halo width", numInput("label-halo-width", "haloWidth", 0, 4, 0.1, ls.haloWidth ?? LABEL_DEFAULTS.haloWidth)),
        ...field(
          "Placement",
          h(
            "select",
            { id: "label-placement", onchange: (ev) => set({ placement: ev.target.value }) },
            options(
              [
                ["auto", kind === "line" ? "Along the line" : kind === "point" ? "Below the point" : "Over the area"],
                ["point", "Over each feature"],
                ["line", "Along lines"],
              ],
              ls.placement || "auto",
            ),
          ),
        ),
        ...field("Show from zoom", numInput("label-minzoom", "minZoom", 0, 22, 1, ls.minZoom, kind === "point" ? "8" : "5")),
        ...field("Hide past zoom", numInput("label-maxzoom", "maxZoom", 0, 22, 1, ls.maxZoom, "any")),
        ...field(
          "Priority",
          h(
            "select",
            { id: "label-priority", title: "Where labels collide, larger values win", onchange: (ev) => set({ priority: ev.target.value }) },
            options([["", "None"], ...fields.filter((f) => numeric(l, f)).map((f) => [f, app.label(f, l)])], ls.priority || ""),
          ),
        ),
      ),
      h("p", {
        class: "subtle",
        text: "Tip: use {round(field, 1)} or {field:.1f} to round, and {if(field > 5, round(field, 1), \"\")} or the filter below for conditional labels.",
      }),
      fields.length > 0 &&
        h(
          "div",
          { class: "label-where-box", id: "label-where" },
          h(
            "label",
            { class: "checkbox" },
            h("input", {
              type: "checkbox",
              id: "label-where-on",
              checked: !!where,
              onchange: (ev) => set({ where: ev.target.checked ? starterWhere() : undefined }),
            }),
            "Only label features where…",
          ),
          where &&
            h(
              "div",
              { class: "rule-conditions" },
              conditionsOf(where).map((c, k) => [
                k === 1 &&
                  h(
                    "select",
                    { class: "rule-join", "aria-label": "Join label conditions", onchange: (ev) => set({ where: { ...where, join: ev.target.value } }) },
                    options([["and", "and (all of these)"], ["or", "or (any of these)"]], where.join || "and"),
                  ),
                k > 1 && h("span", { class: "rule-join-word", text: where.join === "or" ? "or" : "and" }),
                h(
                  "span",
                  { class: "rule-test", dataset: { labelCondition: k } },
                  h(
                    "select",
                    { "aria-label": "Label filter field " + (k + 1), onchange: (ev) => editWhereCond(k, { field: ev.target.value }) },
                    options(fields.map((f) => [f, app.label(f, l)]), c.field),
                  ),
                  h(
                    "select",
                    { "aria-label": "Label filter operator " + (k + 1), onchange: (ev) => editWhereCond(k, { op: ev.target.value }) },
                    options(
                      Object.entries(OPS)
                        .filter(([key]) => key !== "else")
                        .map(([key, o]) => [key, o.label]),
                      c.op,
                    ),
                  ),
                  OPS[c.op]?.value &&
                    h("input", {
                      type: "text",
                      value: String(c.value ?? ""),
                      "aria-label": "Label filter value " + (k + 1),
                      onchange: (ev) => editWhereCond(k, { value: ev.target.value }),
                    }),
                  conditionsOf(where).length > 1 &&
                    h("button", {
                      class: "iconbtn rule-drop",
                      type: "button",
                      "aria-label": "Remove label condition " + (k + 1),
                      onclick: () => removeWhereCond(k),
                      text: "×",
                    }),
                ),
              ]),
              conditionsOf(where).length < MAX_CONDITIONS &&
                h("button", {
                  class: "plain-btn rule-more",
                  type: "button",
                  id: "label-where-more",
                  text: "+ Condition",
                  onclick: () => set({ where: { ...where, more: [...(where.more || []), { field: where.field, op: "filled" }], join: where.join || "and" } }),
                }),
            ),
        ),
      h(
        "label",
        { class: "checkbox" },
        h("input", { type: "checkbox", id: "label-overlap", checked: !!ls.overlap, onchange: (ev) => set({ overlap: ev.target.checked }) }),
        "Draw every label, even where they overlap",
      ),
      on &&
        h("p", {
          class: "subtle",
          id: "label-preview",
          text: where
            ? matchingFeatures.length
              ? `Matches ${number(matchingFeatures.length)} of ${number(allFeatures.length)} · First: ${previewLabel(e.label, ls, sampleFeature?.properties || {})}`
              : `Matches 0 of ${number(allFeatures.length)} features.`
            : "First feature: " + previewLabel(e.label, ls, sampleFeature?.properties || {}),
        }),
      !on && h("p", { class: "subtle", text: "Pick a field above, or type a text with {fields} or {if(…)}, to label the features." }),
      (e.labelStyle || e.label) &&
        h("button", { class: "plain-btn", type: "button", text: "No labels", onclick: () => setEntry({ label: null, labelStyle: undefined }) }),
    );
    if (formulaErr) $("label-options").append(h("p", { class: "field-error", text: formulaErr }));
    // Unknown template fields get a warning.
    const missing = templateFields(ls.text || "").filter((f) => !fields.includes(f));
    if (missing.length) $("label-options").append(h("p", { class: "field-error", text: "Not a field of this layer: " + missing.join(", ") }));
  }

  // ---- Rendering: the zoom range ----------------------------------------------

  const zoomInput = (id, key) =>
    $(id).addEventListener("change", (e) => {
      const v = e.target.value === "" ? undefined : Math.max(0, Math.min(22, Number(e.target.value)));
      app.setLook({ style: { [key]: Number.isFinite(v) ? v : undefined } });
    });
  zoomInput("look-minzoom", "minZoom");
  zoomInput("look-maxzoom", "maxZoom");

  function renderRendering() {
    const look = entry().style || {};
    $("look-minzoom").value = look.minZoom ?? "";
    $("look-maxzoom").value = look.maxZoom ?? "";
    const z = app.atlas.map.getZoom();
    const hidden = (look.minZoom != null && z < look.minZoom) || (look.maxZoom != null && z >= look.maxZoom);
    $("zoom-note").textContent =
      "The map is at zoom " + z.toFixed(1) + (hidden ? ": this layer is out of its range and not drawn." : ".");
  }

  // ---- Fields: aliases, shown and popup fields ----------------------------------

  function renderFields() {
    const l = app.layer();
    const config = entry().fields || { alias: {}, hidden: [], popup: [] };
    const fields = fieldsOf(l);
    const set = (patch) => setEntry({ fields: normalizeFieldConfig({ ...config, ...patch }) });
    const toggle = (list, f, on) => (on ? [...list, f] : list.filter((x) => x !== f));
    const popup = config.popup?.length ? config.popup : l.meta?.popupFields || [];
    const gc = app.ws.geoCatalogNow?.();
    const geoVarsBlock = l.geo
      ? h(
          "div",
          { class: "fields-vars-box" },
          h(
            "div",
            { class: "fields-vars-head" },
            h("strong", { text: "Loaded variables (" + (l.geo.vars?.length || 0) + ")" }),
            h("button", {
              class: "plain-btn",
              type: "button",
              "data-fields-add-vars": l.id,
              text: "+ Add variables…",
              onclick: () => app.openAddData({ layerId: l.id }),
            }),
          ),
          l.geo.vars?.length
            ? h(
                "ul",
                { class: "fields-vars-list" },
                l.geo.vars.map((item) => {
                  const v = gc && variableById(gc, item.var);
                  const src = v && sourceById(gc, v.source);
                  return h(
                    "li",
                    { "data-geo-loaded-var": item.var },
                    h(
                      "span",
                      { class: "fields-var-info" },
                      h("span", { text: v?.label || item.var }),
                      h(
                        "small",
                        { class: "subtle" },
                        [src?.shortName || v?.source, item.year].filter(Boolean).join(" · "),
                      ),
                    ),
                    h("button", {
                      class: "iconbtn",
                      type: "button",
                      "data-remove-var": item.var,
                      "aria-label": "Remove " + (v?.label || item.var),
                      title: "Remove variable",
                      text: "×",
                      onclick: () => app.perform(null, () => app.removeGeoVariable(l.id, item.var, item.year)),
                    }),
                  );
                }),
              )
            : h("p", { class: "subtle", text: "No variables loaded on this boundary layer yet." }),
        )
      : null;
    $("fields-table").replaceChildren(
      ...[
        geoVarsBlock,
        h("p", {
          class: "subtle",
          text: "An alias renames a field in legends, popups and tables. Hidden fields leave the popup and the attribute table; popup fields choose what a click shows.",
        }),
      ].filter(Boolean),
      h(
        "table",
        { class: "fields-table" },
        h("thead", null, h("tr", null, h("th", { text: "Field" }), h("th", { text: "Alias" }), h("th", { text: "Show" }), h("th", { text: "Popup" }))),
        h(
          "tbody",
          null,
          fields.map((f) =>
            h(
              "tr",
              { "data-field": f },
              h("th", { scope: "row", text: f, title: numeric(l, f) ? "Number" : "Text" }),
              h(
                "td",
                null,
                h("input", {
                  type: "text",
                  value: config.alias?.[f] || "",
                  placeholder: app.label(f, { ...l, id: null }),
                  "aria-label": "Alias for " + f,
                  onchange: (e) => {
                    const alias = { ...config.alias };
                    if (e.target.value.trim()) alias[f] = e.target.value.trim();
                    else delete alias[f];
                    set({ alias });
                  },
                }),
              ),
              h(
                "td",
                null,
                h("input", {
                  type: "checkbox",
                  checked: !config.hidden?.includes(f),
                  "aria-label": "Show " + f,
                  onchange: (e) => set({ hidden: toggle(config.hidden || [], f, !e.target.checked) }),
                }),
              ),
              h(
                "td",
                null,
                h("input", {
                  type: "checkbox",
                  checked: popup.includes(f),
                  "aria-label": "Popup shows " + f,
                  onchange: (e) => set({ popup: toggle(popup, f, e.target.checked) }),
                }),
              ),
            ),
          ),
        ),
      ),
      (config.popup?.length || Object.keys(config.alias || {}).length || config.hidden?.length) &&
        h("button", { class: "plain-btn", type: "button", text: "Reset fields", onclick: () => setEntry({ fields: undefined }) }),
    );
  }

  // ---- Source: what the layer is ------------------------------------------------

  function extentOf(features) {
    let w = Infinity,
      s = Infinity,
      e = -Infinity,
      n = -Infinity;
    const walk = (c) => {
      if (typeof c[0] === "number") {
        w = Math.min(w, c[0]);
        e = Math.max(e, c[0]);
        s = Math.min(s, c[1]);
        n = Math.max(n, c[1]);
      } else for (const x of c) walk(x);
    };
    for (const f of features) if (f.geometry?.coordinates) walk(f.geometry.coordinates);
    return Number.isFinite(w) ? [w, s, e, n] : null;
  }

  function renderSource() {
    const l = app.layer();
    const kind = app.kindOf(l);
    const features = l.collection.features;
    const ext = extentOf(features);
    const meta = l.meta;
    const web = l.web;
    // A layer added by importing a file reads its table whole.
    const table = /^SELECT \* FROM "((?:[^"]|"")+)"$/.exec(l.sql || "")?.[1]?.replaceAll('""', '"');
    const input = table && app.ws.inputs.get(table);
    const spec = input && (input.files ? input : { main: input.name, label: "" });
    const rows = [
      ["Name", l.name],
      [
        "Kind",
        meta?.tiled
          ? "Vector tiles (PMTiles), drawn from the tile file"
          : l.raster
            ? l.raster.url
              ? "Cloud-optimized GeoTIFF, read from its server by range requests"
              : "GeoTIFF raster, read from the file on this device"
          : web
            ? SERVICE_NAMES[web.service] + (web.raster ? ": pictures the server draws" + (web.basemap ? ", as a basemap" : "") : ": features in the map's view, fetched as it moves")
          : spec
            ? "Imported file" + (spec.label ? " (" + spec.label + ")" : "")
            : l.geo
              ? "Boundary layer (geo-catalog)"
            : l.sql
            ? "Query layer (SQL)"
            : l.generated
              ? "Generated surface"
              : l.id === app.ref.id
                ? "Reference layer"
                : meta
                  ? "Catalog layer"
                  : "Imported layer",
      ],
      ["Geometry", kind],
      kind !== "raster" && ["Features", plural(features.length, "feature") + (web ? " in view" : "")],
      kind !== "raster" && ["Fields", String(fieldsOf(l).length)],
      web && ["Server", hostOf(web)],
      ...(l.raster ? rasterRows(l.raster) : []),
      web?.raster?.attribution && ["Source", web.raster.attribution],
      spec && ["File", specLabel(input) + (spec.files?.length > 1 ? " and " + plural(spec.files.length - 1, "sidecar file") : "")],
      l.geo && ["Boundary level", l.geo.level],
      l.geo && ["Variables", String(l.geo.vars?.length || 0)],
      l.geo && ["SQL view", l.id],
      spec && ["SQL table", table],
      !l.raster && ["CRS", web?.raster ? "EPSG:3857 (Web Mercator) pictures" : "EPSG:4326 (WGS 84) data, drawn in EPSG:3857"],
      spec?.choices?.crs && ["Source CRS", spec.choices.crs + ", reprojected on import"],
      spec?.choices?.coords && ["Coordinates", spec.choices.coords.wkt ? "WKT in " + spec.choices.coords.wkt : spec.choices.coords.x + ", " + spec.choices.coords.y],
      l.simplified && ["Display", "Shapes simplified for the map (about " + Math.round(l.simplified * 100000) + " m); SQL and exports use the full shapes"],
      ext && ["Extent", ext.map((v) => number(v, 4)).join(", ")],
      meta?.vintage && ["Vintage", String(meta.vintage)],
      (meta?.credit || (l.id === app.ref.id && app.ref.credit)) && [l.sql && !l.geo ? "Shapes and variables" : "Source", meta?.credit || app.ref.credit],
      meta?.source?.url && ["Link", meta.source.url],
      web && ["Link", web.query?.url || web.url],
    ].filter(Boolean);
    $("source-info").replaceChildren(
      h(
        "dl",
        { class: "source-list" },
        rows.flatMap(([k, v]) => [
          h("dt", { text: k }),
          h("dd", null, k === "Link" ? h("a", { href: v, target: "_blank", rel: "noopener", text: v }) : v),
        ]),
      ),
      sourceField(l),
      (l.sql || l.geoSql) && h("pre", { class: "source-sql", text: l.sql || l.geoSql }),
      (l.sql || l.geoSql) &&
        h("button", {
          class: "plain-btn",
          type: "button",
          text: "Open in the SQL editor",
          onclick: () => {
            app.store.set({ sql: l.sql || l.geoSql });
            app.setView("sql");
          },
        }),
      ext && h("button", { class: "plain-btn", type: "button", text: "Zoom to the extent", onclick: () => app.atlas.fit(l.collection) }),
      !ext && web?.bbox && h("button", { class: "plain-btn", type: "button", text: "Zoom to the service's extent", onclick: () => app.atlas.fitBounds(web.bbox) }),
      l.raster && h("button", { class: "plain-btn", type: "button", text: "Zoom to the raster", onclick: () => app.atlas.fitBounds(l.raster.bbox) }),
    );
  }

  /** Where the data of a layer made here came from: rumb cannot know, so its maker says. */
  function sourceField(l) {
    if (l.geo || l.web || l.raster || !app.state.layers.some((x) => x.id === l.id)) return null;
    const input = h("input", {
      type: "text",
      id: "data-source",
      maxlength: "300",
      placeholder: "Agency or dataset, year",
      value: l.dataSource || "",
      onchange: () => {
        const dataSource = input.value.trim();
        app.store.set({ layers: app.state.layers.map((x) => (x.id === l.id ? { ...x, dataSource } : x)) });
        app.renderAll();
      },
    });
    return h(
      "div",
      { class: "data-source" },
      h("label", { class: "work-label", for: "data-source", text: "Data source" }),
      input,
      h("p", { class: "subtle", text: "Added to the credits on the map, print layouts and exports." }),
    );
  }

  /** What a GeoTIFF holds, for the Source tab. */
  function rasterRows(r) {
    const code = r.crs || r.epsg;
    const degrees = r.bbox && Math.abs(r.resolution[0]) < 1 && !r.crs && [4326, 4269, 4258].includes(r.epsg);
    return [
      ["Pixels", number(r.width) + " × " + number(r.height) + ", " + plural(r.bands, "band") + " of " + r.dtype],
      ["Cell size", r.resolution.map((v) => number(v, degrees ? 7 : 2)).join(" × ") + (degrees ? " degrees" : " (map units)")],
      ["CRS", code ? "EPSG:" + code + (r.crs ? ", chosen at import" : "") + "; drawn in EPSG:3857" : "unknown"],
      r.nodata != null && ["Nodata", number(r.nodata)],
      ["Overviews", r.overviews ? plural(r.overviews, "level") : "none (zoomed-out views read the full image)"],
      r.file && ["File", r.file + (r.size ? " (" + number(r.size / 2 ** 20, 1) + " MB)" : "")],
      r.url && ["Link", r.url],
      ["Extent", r.bbox.map((v) => number(v, 4)).join(", ")],
    ].filter(Boolean);
  }

  function render() {
    const l = app.layer();
    if (!l) return;
    $("prop-layer").textContent = l.name;
    const raster = app.kindOf(l) === "raster";
    for (const b of document.querySelectorAll("#sec-style [data-ptab]")) if (NOT_RASTER.includes(b.dataset.ptab)) b.hidden = raster && offFor(l, b.dataset.ptab);
    if (raster && offFor(l, tab)) return select("rendering");
    const symbology = document.querySelector('#sec-style [data-prop-tab="symbology"]');
    symbology.toggleAttribute("data-raster", !!l.raster);
    $("raster-symbology").hidden = !l.raster;
    if (l.raster) {
      if (tab === "symbology") import("./raster-style.js").then((m) => app.layer() === l && m.renderRasterStyle(app, $("raster-symbology"), l), report);
      if (tab === "rendering") renderRendering();
      else if (tab === "source") renderSource();
      return;
    }
    renderRules();
    if (tab === "labels") renderLabels();
    else if (tab === "rendering") renderRendering();
    else if (tab === "fields") renderFields();
    else if (tab === "source") renderSource();
  }
  app.atlas.map.on("zoomend", () => tab === "rendering" && renderRendering());

  return { render, select, useRules, tab: () => tab };
}
