// The attribute table (bottom dock): one tab per opened layer, a grid of its
// features drawn a screenful at a time, sorting by column, Plank-style column
// filters with field statistics and value counts, a search over every field,
// "selected only" and "in view only", selection kept in step with the map
// both ways, zoom to a feature, ‹/› stepping that the Identify panel shares,
// and a CSV of what the table shows. Queries are table/query.js.
import { number } from "../catalog/format.js";
import { featureId } from "../core/features.js";
import { bboxOf, columnsOf, emptyFilter, fieldStats, filterRows, isActive, overlaps, sortRows, toCSV, valueCounts } from "../table/query.js";
import { $, h, icon, toast } from "../ui/dom.js";
import { toCollection } from "../edit/model.js";

const ROW = 26;
const OVERSCAN = 8;

export function createTable(app) {
  const root = $("table-panel");
  /** Opened layers, in tab order; empty: the current layer alone. */
  let tabs = [];
  let shownId = null;
  /** Per layer: { filters, sort, search, selectedOnly, inView, showHidden }. */
  const views = new Map();
  const view = (id) => {
    if (!views.has(id)) views.set(id, { filters: {}, sort: null, search: "", selectedOnly: false, inView: false, showHidden: false });
    return views.get(id);
  };
  // What the grid shows now.
  let layer = null,
    features = [],
    columns = [],
    rows = [],
    cursor = -1;
  const boxes = new WeakMap();
  const boxOf = (f) => {
    if (!boxes.has(f)) boxes.set(f, bboxOf(f));
    return boxes.get(f);
  };
  // Cached sorted row indices for (features, sortField, sortDir), so panning
  // with "In view" filters the sorted order in O(n) without re-sorting.
  let sortCache = { features: null, key: "", order: [] };
  function sortedOrder(list, sort) {
    const key = sort ? sort.field + ":" + sort.dir : "";
    if (sortCache.features === list && sortCache.key === key) return sortCache.order;
    const all = list.map((_, i) => i);
    const order = sort ? sortRows(all, list, sort) : all;
    sortCache = { features: list, key, order };
    return order;
  }

  const shownLayer = () => {
    const ids = tabs.filter((id) => app.layerById(id));
    if (!ids.includes(shownId)) shownId = ids[0] ?? app.state.active;
    return app.layerById(shownId) || app.layer();
  };
  const isCurrent = () => layer && layer.id === app.state.active;
  const selection = () => (isCurrent() ? new Set([app.state.selected, ...app.state.picks].filter(Boolean).map(String)) : new Set());
  const fieldConfig = (id) => app.state.stack.find((e) => e.id === id)?.fields || {};

  // ---- Building the rows ---------------------------------------------------------

  /** The edit session, when it edits the layer shown. */
  const session = () => (app.editing && layer && app.editing.layerId === layer.id ? app.editing : null);

  function compute() {
    layer = shownLayer();
    // A layer being edited shows the session's features, edits and all.
    features = session() ? toCollection(session().features()).features : layer?.collection.features || [];
    const v = view(layer.id);
    const hidden = v.showHidden ? [] : fieldConfig(layer.id).hidden || [];
    // An editable layer's columns are its fields (even with no features yet), fid first.
    columns = layer.editable
      ? [{ field: "fid", type: "number" }, ...layer.editable.fields.filter((f) => !hidden.includes(f.name)).map((f) => ({ field: f.name, type: f.type === "integer" || f.type === "decimal" ? "number" : "text", edit: f.type }))]
      : columnsOf(features, { hidden });
    // The label field leads and stays in view.
    const lead = app.searchFields(layer).labelField;
    const at = columns.findIndex((c) => c.field === lead);
    if (at > 0) columns.unshift(...columns.splice(at, 1));
    let ids = null;
    if (v.selectedOnly) ids = selection();
    if (v.inView) {
      const b = app.atlas.map.getBounds();
      const box = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
      const inside = new Set(features.filter((f) => overlaps(boxOf(f), box)).map(featureId));
      ids = ids ? new Set([...ids].filter((x) => inside.has(x))) : inside;
    }
    const kept = new Set(filterRows(features, columns, v.filters, { search: v.search, ids, idOf: featureId }));
    rows = sortedOrder(features, v.sort).filter((i) => kept.has(i));
  }

  // ---- Drawing -----------------------------------------------------------------------

  const widths = () =>
    columns.map((c) => {
      let chars = app.label(c.field, layer).length;
      for (const f of features.slice(0, 80)) chars = Math.max(chars, String(f.properties?.[c.field] ?? "").length);
      return Math.max(70, Math.min(c.type === "number" ? 130 : 260, chars * 7.2 + 26));
    });

  function format(v, type) {
    if (v == null || v === "" || (typeof v === "number" && !Number.isFinite(v))) return "";
    return type === "number" && typeof v === "number" ? number(v, Number.isInteger(v) ? 0 : 4) : String(v);
  }

  const resize = new ResizeObserver(() => drawRows());
  let scroller = null,
    body = null,
    windowEl = null,
    lastWindow = "";

  /**
   * Draws the rows in and near the view. When the same rows are on screen
   * only their selected and cursor marks change, so the elements stay (a
   * double-click needs both clicks on one element).
   */
  function drawRows() {
    if (!scroller) return;
    const top = scroller.scrollTop,
      height = scroller.clientHeight;
    const first = Math.max(0, Math.floor(top / ROW) - OVERSCAN);
    const last = Math.min(rows.length, Math.ceil((top + height) / ROW) + OVERSCAN);
    const picked = selection();
    const key = first + ":" + last;
    if (key === lastWindow) {
      for (const row of windowEl.children) {
        const on = picked.has(row.dataset.fid);
        row.classList.toggle("selected", on);
        row.classList.toggle("cursor", Number(row.dataset.k) === cursor);
        row.setAttribute("aria-selected", String(on));
      }
      return;
    }
    lastWindow = key;
    const resume = takeEdit();
    windowEl.style.transform = "translateY(" + first * ROW + "px)";
    const out = [];
    for (let k = first; k < last; k++) {
      const f = features[rows[k]],
        id = featureId(f);
      out.push(
        h(
          "div",
          {
            class: "grid-row" + (picked.has(id) ? " selected" : "") + (k === cursor ? " cursor" : ""),
            role: "row",
            "aria-rowindex": String(k + 2),
            "aria-selected": String(picked.has(id)),
            "data-fid": id,
            "data-k": String(k),
          },
          columns.map((c, j) =>
            h("div", {
              class: "grid-cell" + (c.type === "number" ? " num" : "") + (j === 0 ? " pin" : ""),
              role: "gridcell",
              "data-col": String(j),
              text: format(f.properties?.[c.field], c.type),
            }),
          ),
        ),
      );
    }
    windowEl.replaceChildren(...out);
    reopenEdit(resume);
  }

  function headCell(c, j) {
    const v = view(layer.id);
    const sorted = v.sort?.field === c.field ? v.sort.dir : 0;
    const spec = v.filters[c.field];
    const filtered = isActive(spec, c.type);
    const filterBtn = h(
      "button",
      {
        class: "iconbtn col-filter" + (filtered ? " on" : spec?.paused ? " paused" : ""),
        type: "button",
        "aria-label": "Filter and statistics for " + app.label(c.field, layer),
        title: filtered ? "Filtered" : "Filter and statistics",
        "aria-haspopup": "dialog",
      },
      icon("filter", 12),
    );
    filterBtn.onclick = (e) => {
      e.stopPropagation();
      openColumn(c, filterBtn);
    };
    return h(
      "div",
      {
        class: "grid-head-cell" + (c.type === "number" ? " num" : "") + (j === 0 ? " pin" : ""),
        role: "columnheader",
        "aria-sort": sorted === 1 ? "ascending" : sorted === -1 ? "descending" : "none",
        "data-col": c.field,
      },
      h(
        "button",
        {
          class: "col-sort",
          type: "button",
          title: c.field + " · " + c.type + " · click to sort",
          onclick: () => {
            v.sort = sorted === 0 ? { field: c.field, dir: 1 } : sorted === 1 ? { field: c.field, dir: -1 } : null;
            refresh();
          },
        },
        h("span", { text: app.label(c.field, layer) }),
        sorted !== 0 && h("span", { class: "sort-mark", text: sorted === 1 ? "▲" : "▼" }),
      ),
      filterBtn,
    );
  }

  /** "120 of 878 rows · 3 selected · 1 filter". */
  function countText() {
    const v = view(layer.id),
      picked = selection().size;
    const on = Object.entries(v.filters).filter(([f, spec]) => isActive(spec, columns.find((c) => c.field === f)?.type)).length;
    return (
      number(rows.length) +
      " of " +
      number(features.length) +
      " rows" +
      (picked ? " · " + number(picked) + " selected" : "") +
      (on ? " · " + on + " filter" + (on > 1 ? "s" : "") : "")
    );
  }

  /**
   * Redraws the table. A cell being edited survives it: the edit session
   * redraws on every change, and one can land while a cell's box is open.
   */
  function render() {
    const resume = takeEdit();
    drawTable();
    reopenEdit(resume);
  }

  function drawTable() {
    if (!app.docks?.isVisible("table")) return;
    const before = layer?.id,
      top = scroller?.scrollTop || 0;
    compute();
    const v = view(layer.id);
    const tabIds = tabs.length ? tabs : [layer.id];
    const search = h("input", {
      type: "search",
      id: "table-search",
      class: "table-search",
      placeholder: "Search every field",
      value: v.search,
      "aria-label": "Search the table",
    });
    let typing = null;
    search.oninput = () => {
      clearTimeout(typing);
      typing = setTimeout(() => {
        v.search = search.value;
        refresh({ keepFocus: "table-search" });
      }, 150);
    };
    const toggle = (id, label, key, title) =>
      h(
        "label",
        { class: "checkbox table-toggle", title },
        h("input", {
          type: "checkbox",
          id,
          checked: v[key],
          onchange: (e) => {
            v[key] = e.target.checked;
            refresh();
          },
        }),
        label,
      );
    const filtersOn = Object.entries(v.filters).filter(([f, s]) => isActive(s, columns.find((c) => c.field === f)?.type));
    const bar = h(
      "div",
      { class: "table-bar" },
      h(
        "div",
        { class: "table-tabs", role: "tablist", "aria-label": "Attribute tables" },
        tabIds.map((id) => {
          const l = app.layerById(id);
          if (!l) return null;
          return h(
            "span",
            { class: "table-tab" + (id === layer.id ? " on" : ""), role: "presentation" },
            h("button", {
              type: "button",
              role: "tab",
              "aria-selected": String(id === layer.id),
              "data-table-layer": id,
              text: l.name,
              onclick: () => {
                shownId = id;
                cursor = -1;
                render();
              },
            }),
            tabs.length > 0 &&
              h("button", { class: "iconbtn", type: "button", "aria-label": "Close the table of " + l.name, onclick: () => close(id) }, icon("close", 11)),
          );
        }),
      ),
      search,
      toggle("table-selected", "Selected", "selectedOnly", "Only the selected features"),
      toggle("table-in-view", "In view", "inView", "Only features in the map view"),
      h("span", { class: "table-count", id: "table-count", text: countText(), title: countText() }),
      h(
        "span",
        { class: "table-tools" },
        h("button", { class: "iconbtn", type: "button", "aria-label": "Previous feature", title: "Previous feature (↑)", onclick: () => step(-1) }, "‹"),
        h("button", { class: "iconbtn", type: "button", "aria-label": "Next feature", title: "Next feature (↓)", onclick: () => step(1) }, "›"),
        h(
          "button",
          {
            class: "iconbtn",
            type: "button",
            id: "table-select-shown",
            "aria-label": "Select the rows shown",
            title: "Select the rows shown (up to 50,000)",
            disabled: !rows.length,
            onclick: () => selectShown(),
          },
          icon("select", 14),
        ),
        h(
          "button",
          { class: "iconbtn", type: "button", "aria-label": "Zoom to the rows shown", title: "Zoom to the rows shown", disabled: !rows.length, onclick: () => zoomTo(rows) },
          icon("fit", 14),
        ),
        h(
          "button",
          {
            class: "iconbtn",
            type: "button",
            id: "table-clear",
            "aria-label": "Clear the filters and search",
            title: "Clear the filters and search",
            disabled: !filtersOn.length && !v.search && !v.selectedOnly && !v.inView,
            onclick: () => {
              Object.assign(v, { filters: {}, search: "", selectedOnly: false, inView: false });
              refresh();
            },
          },
          icon("close", 14),
        ),
        h(
          "button",
          { class: "iconbtn", type: "button", id: "table-export", "aria-label": "Export the rows shown as CSV", title: "Export the rows shown as CSV", onclick: exportCSV },
          icon("download", 14),
        ),
        (fieldConfig(layer.id).hidden?.length || v.showHidden) &&
          h(
            "label",
            { class: "checkbox table-toggle", title: "Fields hidden in Properties ▸ Fields" },
            h("input", {
              type: "checkbox",
              checked: v.showHidden,
              onchange: (e) => {
                v.showHidden = e.target.checked;
                refresh();
              },
            }),
            "Hidden fields",
          ),
      ),
    );
    const cols = widths().map((w) => w + "px").join(" ");
    windowEl = h("div", { class: "grid-window" });
    body = h("div", { class: "grid-body", style: { height: rows.length * ROW + "px" } }, windowEl);
    scroller = h(
      "div",
      {
        class: "grid",
        role: "grid",
        tabindex: "0",
        "aria-label": "Attribute table of " + layer.name,
        "aria-rowcount": String(rows.length + 1),
        "aria-colcount": String(columns.length),
        style: { "--cols": cols },
      },
      h("div", { class: "grid-head", role: "row", "aria-rowindex": "1" }, columns.map(headCell)),
      body,
      !rows.length && h("p", { class: "grid-empty", text: features.length ? "No rows match." : "This layer has no features." }),
    );
    scroller.addEventListener("scroll", () => drawRows());
    // The dock may still be opening: draw again once the grid has its height.
    resize.disconnect();
    resize.observe(scroller);
    scroller.addEventListener("click", onRowClick);
    scroller.addEventListener("dblclick", (e) => {
      const row = e.target.closest(".grid-row");
      if (!row) return;
      // While the layer is edited, a double-click changes a cell; otherwise it zooms.
      const cell = e.target.closest(".grid-cell");
      const c = cell && columns[Number(cell.dataset.col)];
      if (session() && c?.edit) return editCell(cell, row, c);
      zoomTo([rows[Number(row.dataset.k)]]);
    });
    scroller.addEventListener("keydown", onKey);
    lastWindow = "";
    root.replaceChildren(bar, scroller);
    if (before === layer.id) scroller.scrollTop = top;
    drawRows();
  }

  // The cell whose box is open: { fid, field, input, drop() }.
  let activeEdit = null;

  /** Takes the open cell box out of the table before a redraw: what was typed, and where. */
  function takeEdit() {
    if (!activeEdit) return null;
    const { fid, field, input, original, drop } = activeEdit;
    activeEdit = null;
    drop();
    return { fid, field, text: input.value, focused: document.activeElement === input, value: original };
  }

  /** Opens the box again in the redrawn cell; when its row is gone, keeps what was typed. */
  function reopenEdit(resume) {
    if (!resume) return;
    const j = columns.findIndex((c) => c.field === resume.field && c.edit);
    const row = j < 0 || !windowEl ? null : [...windowEl.children].find((r) => Number(features[rows[Number(r.dataset.k)]]?.properties.fid) === resume.fid);
    const cell = row?.querySelector(`.grid-cell[data-col="${j}"]`);
    if (cell && session()) return editCell(cell, row, columns[j], resume);
    if (resume.text !== resume.value)
      try {
        session()?.setValue(resume.fid, resume.field, resume.text);
      } catch (err) {
        toast(resume.field + ": " + err.message, { error: true });
      }
  }

  /** A cell as a text box: Enter (or leaving it) keeps the value, Esc puts it back. */
  function editCell(cell, row, c, resume = null) {
    const f = features[rows[Number(row.dataset.k)]];
    const fid = Number(f.properties.fid);
    const value = f.properties[c.field];
    const input = h("input", {
      class: "grid-input",
      type: "text",
      value: value == null ? "" : String(value),
      "aria-label": c.field + " of feature " + fid,
    });
    const original = value == null ? "" : String(value);
    if (resume) input.value = resume.text;
    let done = false;
    const edit = { fid, field: c.field, input, original, drop: () => (done = true) };
    const finish = (keep) => {
      if (done) return;
      // Setting the value redraws the table, which removes the box (a blur): it is closed first.
      done = true;
      if (activeEdit === edit) activeEdit = null;
      if (keep && input.value !== original) {
        try {
          session().setValue(fid, c.field, input.value);
        } catch (err) {
          toast(c.field + ": " + err.message, { error: true });
          done = false;
          activeEdit = edit;
          input.focus();
          return;
        }
      }
      lastWindow = "";
      drawRows();
      scroller.focus({ preventScroll: true });
    };
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") finish(true);
      else if (e.key === "Escape") finish(false);
    });
    input.addEventListener("blur", () => finish(true));
    cell.replaceChildren(input);
    activeEdit = edit;
    if (resume && !resume.focused) return;
    input.focus();
    if (!resume) input.select();
  }

  /** Redraws after a change of filters or sort, keeping focus where it was. */
  function refresh({ keepFocus } = {}) {
    const at = keepFocus && document.getElementById(keepFocus)?.selectionStart;
    cursor = -1;
    render();
    if (keepFocus) {
      const el = document.getElementById(keepFocus);
      el?.focus();
      if (at != null) el?.setSelectionRange(at, at);
    }
  }

  // ---- Selection and stepping --------------------------------------------------

  function selectRow(k, { additive = false, pan = false } = {}) {
    if (k < 0 || k >= rows.length) return;
    cursor = k;
    const f = features[rows[k]],
      id = featureId(f);
    if (!isCurrent()) app.focusLayer(layer.id);
    if (additive) app.togglePick(id);
    else app.selectFeature(id);
    if (pan) {
      const b = boxOf(f);
      if (b) app.atlas.map.easeTo({ center: [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2], duration: 300 });
    }
    scrollTo(k);
    drawRows();
  }

  function onRowClick(e) {
    const row = e.target.closest(".grid-row");
    if (!row) return;
    selectRow(Number(row.dataset.k), { additive: e.shiftKey || e.metaKey || e.ctrlKey });
  }

  function onKey(e) {
    if (e.target !== scroller) return;
    const page = Math.max(1, Math.floor(scroller.clientHeight / ROW) - 1);
    const to = { ArrowDown: cursor + 1, ArrowUp: cursor - 1, PageDown: cursor + page, PageUp: cursor - page, Home: 0, End: rows.length - 1 }[e.key];
    if (to != null) {
      e.preventDefault();
      selectRow(Math.max(0, Math.min(rows.length - 1, to)), { pan: true });
    } else if (e.key === "Enter" && cursor >= 0) {
      e.preventDefault();
      zoomTo([rows[cursor]]);
    }
  }

  function scrollTo(k) {
    if (!scroller) return;
    const top = k * ROW,
      head = ROW;
    if (top < scroller.scrollTop) scroller.scrollTop = top;
    else if (top + ROW > scroller.scrollTop + scroller.clientHeight - head) scroller.scrollTop = top + ROW - scroller.clientHeight + head;
  }

  /** The current layer's feature `id` in the table's order: { k, of } or null. */
  function placeOf(id) {
    if (!layer || !isCurrent() || id == null) return null;
    const k = rows.findIndex((i) => featureId(features[i]) === String(id));
    return k < 0 ? null : { k, of: rows.length };
  }

  /** Moves the selection to the next (+1) or previous (-1) row and pans to it. */
  function step(delta) {
    if (!layer || layer.collection !== shownLayer().collection) compute();
    if (!rows.length) return;
    const at = cursor >= 0 ? cursor : (placeOf(app.state.selected)?.k ?? (delta > 0 ? -1 : rows.length));
    selectRow(Math.max(0, Math.min(rows.length - 1, at + delta)), { pan: true });
  }

  function selectShown() {
    if (!isCurrent()) app.focusLayer(layer.id);
    app.selectMany(rows.map((i) => featureId(features[i])));
  }

  function zoomTo(list) {
    const shown = list.map((i) => features[i]).filter((f) => boxOf(f));
    if (!shown.length) return app.notify("These features have no shapes to zoom to here.");
    app.atlas.fit({ type: "FeatureCollection", features: shown });
  }

  function exportCSV() {
    const csv = toCSV(features, rows, columns, (f) => app.label(f, layer));
    const a = h("a", {
      href: URL.createObjectURL(new Blob([csv], { type: "text/csv" })),
      download: layer.name.replace(/[^\w.-]+/g, "_").replace(/^_|_$/g, "") + ".csv",
    });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    app.notify("Exported " + number(rows.length) + " rows of " + layer.name + " as CSV.");
  }

  // ---- A column's filter and statistics -----------------------------------------

  let popover = null;
  function closeColumn() {
    if (!popover) return;
    popover.el.remove();
    document.removeEventListener("pointerdown", popover.outside, true);
    document.removeEventListener("keydown", popover.key, true);
    popover.anchor.focus();
    popover = null;
  }

  function openColumn(c, anchor) {
    if (popover?.field === c.field) return closeColumn();
    closeColumn();
    const v = view(layer.id);
    const spec = { ...emptyFilter(), ...v.filters[c.field] };
    const apply = (patch) => {
      Object.assign(spec, patch);
      v.filters = { ...v.filters, [c.field]: { ...spec } };
      const field = c.field;
      refresh();
      // The popover stays open over the new grid.
      const next = document.querySelector(`.grid-head-cell[data-col="${CSS.escape(field)}"] .col-filter`);
      if (next && popover) {
        popover.anchor = next;
        stats.replaceChildren(...statsOf());
      }
    };
    const num = (key, label) =>
      h(
        "label",
        { class: "pop-field" },
        label,
        h("input", {
          type: "number",
          step: "any",
          value: spec[key] ?? "",
          "data-filter": key,
          onchange: (e) => apply({ [key]: e.target.value === "" ? null : Number(e.target.value) }),
        }),
      );
    const statsOf = () => {
      if (c.type === "number") {
        const s = fieldStats(features, c.field, rows);
        if (!s.count) return [h("p", { class: "subtle", text: "No numbers in the rows shown." })];
        const peak = Math.max(...s.bins.map((b) => b.n));
        return [
          h(
            "div",
            { class: "pop-hist", role: "img", "aria-label": "Histogram of " + c.field },
            s.bins.map((b) =>
              h("i", {
                title: number(b.from) + "–" + number(b.to) + ": " + number(b.n),
                style: { height: Math.max(2, (b.n / peak) * 100) + "%" },
                onclick: () => apply({ min: b.from, max: b.to }),
              }),
            ),
          ),
          h(
            "dl",
            { class: "pop-stats" },
            [
              ["Count", number(s.count)],
              ["Missing", number(s.nulls)],
              ["Min", number(s.min)],
              ["Max", number(s.max)],
              ["Mean", number(s.mean)],
              ["Median", number(s.median)],
            ].flatMap(([k, val]) => [h("dt", { text: k }), h("dd", { text: val })]),
          ),
        ];
      }
      const counts = valueCounts(features, c.field, rows, 8);
      const peak = counts.items[0]?.n || 1;
      return [
        h("p", { class: "subtle", text: number(counts.distinct) + " values · " + number(counts.nulls) + " missing" }),
        h(
          "div",
          { class: "pop-counts" },
          counts.items.map((x) =>
            h(
              "button",
              { type: "button", class: "pop-count", title: "Filter to " + x.value, onclick: () => apply({ contains: x.value }) },
              h("span", { class: "bar", style: { width: (x.n / peak) * 100 + "%" } }),
              h("span", { class: "value", text: x.value }),
              h("span", { class: "n", text: number(x.n) }),
            ),
          ),
          counts.other > 0 && h("p", { class: "subtle", text: number(counts.other) + " in other values" }),
        ),
      ];
    };
    const stats = h("div", { class: "pop-section" }, statsOf());
    const el = h(
      "div",
      { class: "menu col-pop", role: "dialog", "aria-label": "Filter " + app.label(c.field, layer) },
      h("div", { class: "pop-title", text: app.label(c.field, layer) + (app.label(c.field, layer) !== c.field ? " (" + c.field + ")" : "") }),
      c.type === "number"
        ? h("div", { class: "pop-row" }, num("min", "From"), num("max", "To"))
        : h(
            "label",
            { class: "pop-field" },
            "Contains",
            h("input", { type: "text", value: spec.contains, "data-filter": "contains", onchange: (e) => apply({ contains: e.target.value }) }),
          ),
      h(
        "div",
        { class: "pop-row" },
        h(
          "label",
          { class: "pop-field" },
          "Missing",
          h(
            "select",
            { "data-filter": "na", onchange: (e) => apply({ na: e.target.value }) },
            [
              ["any", "Keep"],
              ["exclude", "Drop"],
              ["only", "Only missing"],
            ].map(([value, text]) => h("option", { value, text, selected: spec.na === value })),
          ),
        ),
        h(
          "label",
          { class: "pop-field" },
          "Combine",
          h(
            "select",
            { "data-filter": "join", onchange: (e) => apply({ join: e.target.value }) },
            [
              ["and", "AND"],
              ["or", "OR"],
            ].map(([value, text]) => h("option", { value, text, selected: spec.join === value })),
          ),
        ),
      ),
      h(
        "div",
        { class: "pop-row" },
        h("label", { class: "checkbox" }, h("input", { type: "checkbox", checked: spec.paused, onchange: (e) => apply({ paused: e.target.checked }) }), "Pause"),
        h("button", {
          class: "small-btn",
          type: "button",
          text: "Clear",
          onclick: () => {
            const { [c.field]: _, ...rest } = v.filters;
            v.filters = rest;
            closeColumn();
            refresh();
          },
        }),
      ),
      stats,
    );
    document.body.append(el);
    const r = anchor.getBoundingClientRect();
    el.style.left = Math.max(8, Math.min(r.left, innerWidth - el.offsetWidth - 8)) + "px";
    const below = r.bottom + 4;
    el.style.top = (below + el.offsetHeight > innerHeight - 8 ? Math.max(8, r.top - el.offsetHeight - 4) : below) + "px";
    const outside = (e) => {
      if (!el.contains(e.target) && !e.target.closest?.(".col-filter")) closeColumn();
    };
    const key = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeColumn();
      }
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", key, true);
    popover = { el, anchor, outside, key, field: c.field };
    el.querySelector("input, select")?.focus();
  }

  // ---- Keeping in step -------------------------------------------------------------

  // The map's selection shows in the table, scrolled into view.
  app.store.subscribe((state, keys) => {
    if (!app.docks?.isVisible("table") || !layer) return;
    if (keys.has("stack") || keys.has("layers") || keys.has("active")) return; // renderAll redraws.
    if (keys.has("selected") || keys.has("picks")) {
      if (view(layer.id).selectedOnly) return render();
      const place = placeOf(state.selected);
      if (place && place.k !== cursor) {
        cursor = place.k;
        scrollTo(place.k);
      }
      drawRows();
      const count = document.getElementById("table-count");
      if (count) count.textContent = count.title = countText();
    }
  });
  let moveTimer = 0;
  app.atlas.map.on("moveend", () => {
    if (!layer || !view(layer.id).inView || !app.docks?.isVisible("table")) return;
    clearTimeout(moveTimer);
    moveTimer = setTimeout(() => {
      if (layer && view(layer.id).inView && app.docks?.isVisible("table")) render();
    }, 120);
  });

  function open(id = app.state.active) {
    if (!tabs.includes(id)) tabs = [...tabs, id];
    shownId = id;
    cursor = -1;
    app.docks.show("table");
    render();
  }
  function close(id) {
    tabs = tabs.filter((x) => x !== id);
    if (shownId === id) shownId = tabs[0] ?? null;
    render();
  }

  return {
    /** Redraws when the table shows (called from renderAll: data, fields or names may have changed). */
    render,
    open,
    step,
    placeOf: (id) => {
      if (!layer || layer.collection !== shownLayer()?.collection) compute();
      return placeOf(id);
    },
  };
}
