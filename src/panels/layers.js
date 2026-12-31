// The layer tree: the layers on the map, top first, in groups, each with a
// visibility box, its legend, a menu (also on right-click) and drag to
// reorder; query layers that are not on the map; and the library dialog for
// adding catalog layers (facilities, districts, health rankings).
import { number, plural } from "../catalog/format.js";
import { describeGeoLayer } from "../core/geo-layers.js";
import { layerUses, withoutProjectLayer } from "../core/layer-uses.js";
import { ident } from "../data/sql.js";
import { dropGroup, dropLayer, groupLayers, moveGroup, treeRows, ungroup, updateEntry, updateGroup } from "../core/stack.js";
import { openMenu } from "../ui/menu.js";
import { rankItems } from "../ui/palette.js";
import { $, h, icon } from "../ui/dom.js";

/** "1,043 points · 2020", "82 areas · 2025", "Counties · 2 variables", "878 census tracts". */
export function describeLayer(l, ref, gc = null) {
  const n = l.collection.features.length;
  if (l.geo) return describeGeoLayer(l, gc);
  if (l.web) return l.web.raster ? l.source : number(n) + " in view · " + l.source;
  if (l.raster) return "Raster " + number(l.raster.width) + " × " + number(l.raster.height) + " · " + plural(l.raster.bands, "band");
  if (l.meta) {
    const noun = l.meta.geometry === "point" ? "point" : l.meta.geometry === "line" ? "line" : "area";
    return [plural(n, noun), l.meta.vintage].filter(Boolean).join(" · ");
  }
  if (l.id === ref.id) return number(n) + " " + (ref.nouns || "features");
  if (l.flows) return plural(n, "flow");
  return number(n) + " features" + (l.source ? " · " + l.source : l.sql ? " · query" : "");
}

/** What a layer row's checkbox, name and menu act on, as store changes plus a redraw. */
function treeActions(app) {
  const { store } = app;
  const set = (patch) => {
    store.set(patch);
    app.renderAll();
  };
  const st = () => store.state;
  return {
    drop: (id, target, where) => set({ stack: dropLayer(st().stack, id, target, where) }),
    dropGroup: (id, target, where) => set({ stack: dropGroup(st().stack, id, target, where) }),
    moveGroup: (id, delta) => set({ stack: moveGroup(st().stack, id, delta) }),
    toggleGroup: (id) => {
      const g = st().groups.find((x) => x.id === id);
      set({ groups: updateGroup(st().groups, id, { visible: !g.visible }) });
    },
    openGroup: (id) => {
      const g = st().groups.find((x) => x.id === id);
      set({ groups: updateGroup(st().groups, id, { open: !g.open }) });
    },
    renameGroup: (id, name) => set({ groups: updateGroup(st().groups, id, { name }) }),
    newGroup(ids, name = "New group") {
      const out = groupLayers(st().stack, st().groups, ids, name);
      set({ stack: out.stack, groups: out.groups });
      return out.id;
    },
    ungroup(id) {
      const out = ungroup(st().stack, st().groups, id);
      set({ stack: out.stack, groups: out.groups });
    },
    leaveGroup(id) {
      const e = st().stack.find((x) => x.id === id);
      if (e?.group) set({ stack: dropLayer(st().stack, id, { beside: e.group }, "above") });
    },
    rename(id, name) {
      // Query layers own their name; catalog layers keep a name on their stack entry.
      if (st().layers.some((x) => x.id === id)) set({ layers: st().layers.map((x) => (x.id === id ? { ...x, name } : x)) });
      else set({ stack: updateEntry(st().stack, id, { name }) });
    },
    /** Deletes a layer that is off the map, after saying what still uses it. */
    remove(l) {
      const before = st();
      const uses = layerUses(before, l);
      const imported = [...app.ws.inputs.keys()].some((t) => l.sql === "SELECT * FROM " + ident(t));
      const lines = [
        "Delete “" + l.name + "” from this project?",
        uses.length > 0 && "Still used by " + uses.join(", ") + ".",
        imported && "Its imported table stays in the Data panel.",
      ];
      if (!confirm(lines.filter(Boolean).join("\n\n"))) return;
      set(withoutProjectLayer(before, l.id));
      app.notify("Deleted " + l.name + ".", {
        label: "Undo",
        action: () => {
          const now = st();
          if (now.layers.some((x) => x.id === l.id)) return;
          const back = (key) => ({ ...now[key], ...(before[key]?.[l.id] && { [l.id]: before[key][l.id] }) });
          set({ layers: [...now.layers, l], layerViews: back("layerViews"), comparisons: back("comparisons") });
        },
      });
    },
    flag: (id, key) => set({ stack: updateEntry(st().stack, id, { [key]: !st().stack.find((e) => e.id === id)?.[key] || undefined }) }),
    duplicate(id) {
      const l = st().layers.find((x) => x.id === id);
      if (!l) return;
      let n = 2;
      while (st().layers.some((x) => x.id === id + "_" + n)) n++;
      const copy = { ...l, id: id + "_" + n, name: l.name + " copy" };
      store.set({ layers: [...st().layers, copy] });
      app.focusLayer(copy.id);
    },
  };
}

// The name being typed now: { stale } once a redraw was asked for meanwhile.
let renaming = null;
/**
 * Turns a name into a text box until Enter or blur; Esc keeps the old name.
 * A name inside a button gives the whole button's place to the box: inside
 * it, a space or a click would press the button and close the box. Redraws
 * of the panel wait until the box closes.
 */
function renameInline(app, el, value, done) {
  const input = h("input", { class: "tree-rename", type: "text", value, "aria-label": "New name", maxlength: 80 });
  const button = el.closest("button");
  const shown = button || el;
  const box = button ? h("div", { class: "layer renaming" }, button.querySelector(".layer-swatch")?.cloneNode(true), input) : input;
  // Selecting text with the mouse must not drag the row.
  const row = el.closest("[draggable]");
  if (row) row.draggable = false;
  const mine = (renaming = { stale: false });
  const finish = (keep) => {
    if (renaming !== mine) return;
    renaming = null;
    const next = input.value.trim();
    if (!keep && next && next !== value) return done(next);
    box.replaceWith(shown);
    if (row) row.draggable = true;
    if (mine.stale) renderLayers(app);
  };
  input.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === "Enter") finish(false);
    else if (e.key === "Escape") finish(true);
  };
  input.onblur = () => finish(false);
  shown.replaceWith(box);
  input.focus();
  input.select();
}

/** Where a drag over a row would drop: above or below its middle. */
const halfOf = (event, row) => (event.clientY < row.getBoundingClientRect().top + row.offsetHeight / 2 ? "above" : "below");

export function renderLayers(app) {
  if (renaming) {
    renaming.stale = true;
    return;
  }
  const { state } = app;
  const act = treeActions(app);
  const groups = state.groups || [];
  const kinds = new Set();

  function layerMenu(entry, l, anchor) {
    const grouped = !!entry.group;
    const query = state.layers.some((x) => x.id === entry.id);
    openMenu(
      anchor,
      [
        { label: "Zoom to layer", icon: "fit", action: () => app.atlas.fit(l.collection) },
        ...(l.geo ? [{ label: "Add or remove variables…", icon: "plus", action: () => app.openAddData({ layerId: entry.id }) }] : []),
        { label: "Properties", icon: "sliders", action: () => app.showProperties(entry.id) },
        { label: "Open attribute table", icon: "table", action: () => app.table.open(entry.id) },
        { separator: true },
        { label: "Rename", action: () => renameInline(app, document.querySelector(`[data-row="${CSS.escape(entry.id)}"] .layer strong`), l.name, (n) => act.rename(entry.id, n)) },
        { label: "Duplicate", disabled: !query, hint: query ? null : "query layers only", action: () => act.duplicate(entry.id) },
        { label: "Export data…", icon: "download", action: () => import("./exports.js").then((m) => m.openExport(app, entry.id)) },
        { label: "Show feature count", checked: !!entry.count, action: () => act.flag(entry.id, "count") },
        { separator: true },
        { label: "Copy style", action: () => app.copyStyle(entry.id) },
        { label: "Paste style", disabled: !app.styleClipboard, hint: app.styleClipboard ? null : "copy one first", action: () => app.applyStyle(app.styleClipboard, entry.id) },
        { separator: true },
        { label: "Move up", icon: "up", action: () => app.moveInStack(entry.id, 1) },
        { label: "Move down", icon: "down", action: () => app.moveInStack(entry.id, -1) },
        grouped
          ? { label: "Move out of the group", action: () => act.leaveGroup(entry.id) }
          : { label: "Put in a new group", icon: "folder", action: () => act.newGroup([entry.id]) },
        { separator: true },
        { label: "Remove from map", icon: "close", disabled: state.stack.length < 2, action: () => app.removeFromStack(entry.id) },
      ],
      { label: l.name, align: "start" },
    );
  }

  function groupMenu(g, members, anchor) {
    openMenu(
      anchor,
      [
        { label: "Rename", action: () => renameInline(app, document.querySelector(`[data-group="${CSS.escape(g.id)}"] .group-name`), g.name, (n) => act.renameGroup(g.id, n)) },
        { label: "Move up", icon: "up", action: () => act.moveGroup(g.id, 1) },
        { label: "Move down", icon: "down", action: () => act.moveGroup(g.id, -1) },
        { separator: true },
        { label: "Ungroup", hint: members.length ? "the layers stay" : null, action: () => act.ungroup(g.id) },
      ],
      { label: g.name, align: "start" },
    );
  }

  /** Drag handlers for a row: what it carries, and where a drop lands. */
  function draggable(row, payload, onDrop) {
    row.draggable = true;
    row.addEventListener("dragstart", (e) => {
      e.stopPropagation();
      e.dataTransfer.setData("text/x-rumb-" + payload.type, payload.id);
      e.dataTransfer.effectAllowed = "move";
      row.classList.add("dragging");
    });
    row.addEventListener("dragend", () => row.classList.remove("dragging"));
    row.addEventListener("dragover", (e) => {
      const types = e.dataTransfer.types;
      if (!types.includes("text/x-rumb-layer") && !types.includes("text/x-rumb-group")) return;
      e.preventDefault();
      e.stopPropagation();
      const where = halfOf(e, row);
      row.classList.toggle("drop-above", where === "above");
      row.classList.toggle("drop-below", where === "below");
    });
    row.addEventListener("dragleave", () => row.classList.remove("drop-above", "drop-below"));
    row.addEventListener("drop", (e) => {
      e.preventDefault();
      e.stopPropagation();
      row.classList.remove("drop-above", "drop-below");
      const layer = e.dataTransfer.getData("text/x-rumb-layer"),
        group = e.dataTransfer.getData("text/x-rumb-group");
      onDrop(layer ? { layer } : { group }, halfOf(e, row));
    });
  }

  function layerRow(entry) {
    const l = app.layerById(entry.id);
    if (!l) return null;
    const kind = app.kindOf(l);
    kinds.add(kind === "point" ? "point" : "area");
    const focus = entry.id === state.active;
    const hiddenByGroup = !!entry.group && groups.find((g) => g.id === entry.group)?.visible === false;
    const more = h(
      "button",
      { class: "iconbtn row-more", type: "button", "aria-label": "Layer options for " + l.name, title: "Layer options", "aria-haspopup": "menu" },
      icon("more", 14),
    );
    more.onclick = () => layerMenu(entry, l, more);
    const row = h(
      "div",
      {
        class: "stack-row tree-row" + (focus ? " active" : "") + (entry.visible ? "" : " hidden-layer") + (hiddenByGroup ? " group-hidden" : ""),
        "data-row": entry.id,
        role: "treeitem",
        "aria-selected": String(focus),
        "aria-level": entry.group ? "2" : "1",
      },
      h("input", {
        type: "checkbox",
        class: "eye",
        checked: entry.visible,
        "aria-label": (entry.visible ? "Hide " : "Show ") + l.name,
        title: hiddenByGroup ? "Its group is hidden" : entry.visible ? "Hide" : "Show",
        onchange: () => app.toggleLayer(entry.id),
      }),
      h(
        "button",
        {
          class: "layer" + (focus ? " active" : ""),
          "data-layer": entry.id,
          title: (focus ? "Current layer: the inspector and analysis act on it" : "Make this the current layer") + "; double-click for its properties",
          onclick: () => {
            if (!focus) app.focusLayer(entry.id);
          },
          ondblclick: () => app.showProperties(entry.id),
        },
        h("span", {
          class: "layer-swatch " + (l.meta?.geometry || (l.id === app.ref.id ? "polygon" : kind)),
          "data-swatch": entry.id,
          style: { "--swatch": entry.style?.color || l.meta?.style?.color || "var(--accent)" },
        }),
        h(
          "span",
          { class: "layer-text" },
          h("strong", { text: l.name + (entry.count ? " [" + number(l.collection.features.length) + "]" : "") }),
          h("small", { text: describeLayer(l, app.ref, app.ws.geoCatalogNow?.()) }),
        ),
      ),
      l.geo &&
        h("button", {
          class: "plain-btn geo-vars-btn",
          type: "button",
          "data-add-vars": entry.id,
          title: "Add or remove variables on " + l.name,
          text: "+ Variables",
          onclick: (e) => {
            e.stopPropagation();
            app.openAddData({ layerId: entry.id });
          },
        }),
      more,
      h("div", { class: "row-legend", "data-legend-for": entry.id, hidden: !!entry.fold }),
    );
    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      layerMenu(entry, l, { x: e.clientX, y: e.clientY });
    });
    row.addEventListener("keydown", (e) => {
      if (e.target.tagName === "INPUT") return;
      if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        e.preventDefault();
        app.moveInStack(entry.id, e.key === "ArrowUp" ? 1 : -1);
        document.querySelector(`[data-layer="${CSS.escape(entry.id)}"]`)?.focus();
      } else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
        e.preventDefault();
        layerMenu(entry, l, more);
      } else if (e.key === "F2") {
        e.preventDefault();
        renameInline(row.querySelector(".layer strong"), l.name, (n) => act.rename(entry.id, n));
      }
    });
    draggable(row, { type: "layer", id: entry.id }, (what, where) =>
      what.layer ? act.drop(what.layer, { id: entry.id }, where) : act.dropGroup(what.group, { id: entry.id }, where),
    );
    return row;
  }

  function groupRow({ group: g, layers }) {
    const more = h(
      "button",
      { class: "iconbtn row-more", type: "button", "aria-label": "Group options for " + g.name, title: "Group options", "aria-haspopup": "menu" },
      icon("more", 14),
    );
    more.onclick = () => groupMenu(g, layers, more);
    const head = h(
      "div",
      { class: "tree-row group-row" + (g.visible ? "" : " hidden-layer") },
      h(
        "button",
        { class: "iconbtn group-caret", type: "button", "aria-label": (g.open ? "Collapse " : "Expand ") + g.name, onclick: () => act.openGroup(g.id) },
        icon(g.open ? "chevron-down" : "chevron-right", 14),
      ),
      h("input", {
        type: "checkbox",
        class: "eye",
        checked: g.visible,
        "aria-label": (g.visible ? "Hide group " : "Show group ") + g.name,
        onchange: () => act.toggleGroup(g.id),
      }),
      h(
        "span",
        { class: "group-label", title: "Double-click to rename the group", ondblclick: (e) => renameInline(app, e.currentTarget.querySelector(".group-name"), g.name, (n) => act.renameGroup(g.id, n)) },
        icon("folder", 15),
        h("strong", { class: "group-name", text: g.name }),
        h("small", { text: String(layers.length) }),
      ),
      more,
    );
    head.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      groupMenu(g, layers, { x: e.clientX, y: e.clientY });
    });
    draggable(head, { type: "group", id: g.id }, (what, where) =>
      what.layer
        ? act.drop(what.layer, where === "below" || !layers.length ? { group: g.id } : { beside: g.id }, where)
        : act.dropGroup(what.group, { group: g.id }, where),
    );
    return h(
      "div",
      { class: "tree-group", "data-group": g.id, role: "treeitem", "aria-expanded": String(g.open), "aria-level": "1" },
      head,
      g.open && h("div", { class: "tree-children", role: "group" }, layers.map(layerRow)),
    );
  }

  /** A layer the project keeps off the map: a click adds it, its menu can delete it. */
  function offMapRow(x) {
    const more = h("button", { class: "iconbtn row-more", type: "button", "aria-label": "Layer options for " + x.name, title: "Layer options", "aria-haspopup": "menu" }, icon("more", 14));
    const menu = (anchor) =>
      openMenu(
        anchor,
        [
          { label: "Add to the map", icon: "plus", action: () => app.focusLayer(x.id) },
          { separator: true },
          { label: "Delete from project…", icon: "close", action: () => act.remove(x) },
        ],
        { label: x.name, align: "start" },
      );
    more.onclick = () => menu(more);
    const row = h(
      "div",
      { class: "stack-row tree-row off-map-row", "data-off-map": x.id },
      h(
        "button",
        { class: "layer off-map", "data-layer": x.id, title: "Add to the map", onclick: () => app.focusLayer(x.id) },
        h("span", { class: "layer-icon" }, icon("plus", 16)),
        h("span", { class: "layer-text" }, h("strong", { text: x.name }), h("small", { text: describeLayer(x, app.ref) })),
      ),
      more,
    );
    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      menu({ x: e.clientX, y: e.clientY });
    });
    return row;
  }

  const rows = treeRows(state.stack, groups).map((r) => (r.kind === "group" ? groupRow(r) : layerRow(r.entry)));
  const offMap = state.layers.filter((l) => !state.stack.some((e) => e.id === l.id));
  const l = app.layer();
  const list = [
    h("div", { class: "layer-tree", role: "tree", "aria-label": "Layers on the map, top first" }, rows),
    kinds.size > 1 && h("p", { class: "tree-note", text: "Points draw above areas whatever the order; the order decides which areas cover which." }),
    offMap.length > 0 && h("p", { class: "stack-note", text: "In the project, not on the map" }),
    ...offMap.map(offMapRow),
    (l?.sql || l?.geoSql) &&
      h("button", {
        class: "plain-btn",
        text: "Inspect layer SQL",
        onclick: () => {
          app.store.set({ sql: l.sql || l.geoSql });
          app.setView("sql");
        },
      }),
  ];
  $("layer-list").replaceChildren(...list.filter(Boolean));
  $("roads-above").checked = state.roads !== "below";
  if ($("places-mode")) $("places-mode").value = state.places || "above";
  if (lastLegends) fillLegends(app, lastLegends);
}

let lastLegends = null;
/**
 * Each layer's legend under its row, as last drawn (panels/style.js):
 * legends is a Map of id → { items: [{ color, text }], colors, note }.
 */
export function fillLegends(app, legends) {
  lastLegends = legends;
  for (const el of document.querySelectorAll("#layer-list [data-legend-for]")) {
    const lg = legends.get(el.dataset.legendFor);
    const swatch = document.querySelector(`#layer-list [data-swatch="${CSS.escape(el.dataset.legendFor)}"]`);
    if (swatch && lg?.colors?.length) swatch.style.setProperty("--swatch", lg.colors.length > 1 ? `linear-gradient(90deg, ${lg.colors.join(", ")})` : lg.colors[0]);
    if (!lg?.items?.length) {
      el.replaceChildren();
      continue;
    }
    el.replaceChildren(
      ...[
        lg.title && h("div", { class: "row-legend-title", text: lg.title }),
        ...lg.items.map((x) =>
          h(
            "div",
            { class: "row-legend-item" },
            x.src ? h("img", { src: x.src, alt: "", loading: "lazy", referrerpolicy: "no-referrer" }) : h("i", { style: { background: x.color } }),
            h("span", { text: x.text }),
          ),
        ),
        lg.more > 0 && h("div", { class: "row-legend-item more", text: "+ " + number(lg.more) + " more" }),
      ].filter(Boolean),
    );
  }
}

/** The library dialog: catalog layers by group, searchable; choosing one adds it to the map. */
export async function openLibrary(app) {
  const dialog = $("dialog");
  const library = await app.ws.library();
  // Hidden layers (Delaware's tile fixture) can be added, but are not listed.
  const listed = library.layers.filter((m) => !m.hidden);
  const input = h("input", { id: "library-term", type: "search", autocomplete: "off", placeholder: "Fire stations, schools, health…" });
  const results = h("div", { id: "library-results" });
  const onMap = new Set(app.state.stack.map((e) => e.id));
  const item = (meta) =>
    h(
      "button",
      {
        class: "layer",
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
      ...library.groups.flatMap((group) => {
        const layers = listed.filter((m) => m.group === group);
        return layers.length ? [h("h3", { class: "library-group", text: group }), ...layers.map(item)] : [];
      }),
    );
  }
  input.oninput = show;
  $("dialog-content").replaceChildren(
    h(
      "div",
      { class: "dialog-body library" },
      h("h2", { text: "Add a layer" }),
      h("p", {
        class: "subtle",
        text: "Public layers for " + app.catalog.region.name + ". Each loads when you add it and is saved with the project.",
      }),
      h("label", { for: "library-term", class: "visually-hidden", text: "Search layers" }),
      input,
      results,
    ),
  );
  show();
  dialog.showModal();
  input.focus();
}
