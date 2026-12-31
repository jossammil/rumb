// The Print layout panel: the page at screen scale with its items to drag,
// resize and set; a live map in the map frame (pan and zoom inside it, or
// let it follow the main map); the item's or the page's settings beside
// it, with what to check before printing; and Save as PDF or PNG. Layouts
// live in the project (state.layouts, print/layout.js); the page is drawn
// from print/compose.js on a canvas, as the PNG export draws it. Loaded the
// first time the panel shows.
import { drawnIds } from "../core/stack.js";
import { addShapeImages } from "../map/shapes.js";
import { compose, MAP_LABEL, MM_PER_PT } from "../print/compose.js";
import {
  addItem,
  createLayout,
  DPIS,
  duplicateLayout,
  frameScale,
  frameView,
  ITEM_TYPES,
  mapLabel,
  MAX_MAPS,
  moveItem,
  PAGE_SIZES,
  pageSize,
  printZoom,
  PX_PER_MM,
  removeItem,
  reorder,
  resizeRect,
  sceneLayerIds,
  screenZoom,
  setPage,
  SINGLE_TYPES,
  snapRect,
  snapTargets,
  TEMPLATES,
  TEXT_TYPES,
  UNITS,
  updateItem,
} from "../print/layout.js";
import { canvasMeasure, colorsFor, drawOps, frameInfo, insetBounds, loadImages, mainView, printEnv, renderFrame, savePNG } from "../print/render.js";
import { formatScale, parseScale } from "../geo/scale.js";
import { $, debounce, fill, h, icon, options, report, toast } from "../ui/dom.js";
import { openMenu } from "../ui/menu.js";

const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
const FONTS = [
  ["sans", "Sans serif (Helvetica)"],
  ["serif", "Serif (Times)"],
];
const ALIGN = [
  ["left", "Left"],
  ["center", "Centre"],
  ["right", "Right"],
];
/** Largest image kept in a layout (it travels in the project). */
const IMAGE_LIMIT = 3 * 1024 * 1024;

export function createPrint(app) {
  const mount = $("print-panel");
  const measure = canvasMeasure();
  const images = new Map();
  let currentId = null,
    selected = null,
    draft = null,
    guides = [],
    scale = 1,
    busy = false,
    lastWarnings = [],
    insetKey = "";
  const frameMaps = new Map();

  const bar = h("div", { class: "print-bar" });
  const stage = h("div", { id: "print-stage", class: "print-stage" });
  const page = h("div", { id: "print-page", class: "print-page" });
  const sheet = h("canvas", { id: "print-sheet", class: "print-sheet", "aria-hidden": "true" });
  const mapsEl = h("div", { id: "print-maps", class: "print-maps" });
  const insetEl = h("img", { id: "print-inset", class: "print-inset", alt: "", hidden: true });
  const itemsEl = h("div", { id: "print-items", class: "print-items" });
  const guidesEl = h("div", { class: "print-guides", "aria-hidden": "true" });
  const side = h("aside", { id: "print-props", class: "print-props", "aria-label": "Layout settings" });
  const emptyEl = h("div", { id: "print-empty", class: "print-empty", hidden: true });
  page.append(sheet, mapsEl, insetEl, itemsEl, guidesEl);
  stage.append(page, emptyEl);
  mount.replaceChildren(bar, h("div", { class: "print-body" }, stage, side));

  // Pressing a button leaves the field being typed in, which saves the field and
  // draws the panel again. Drawing the pressed part then would swap the button
  // before its release, and the click would be lost: it waits for the release.
  let pressed = null;
  const late = new Set();
  for (const part of [bar, side]) part.addEventListener("pointerdown", () => (pressed = part), true);
  const released = () => {
    if (!pressed) return;
    // The click comes right after the release, in the same task.
    setTimeout(() => {
      pressed = null;
      const parts = [...late];
      late.clear();
      const l = layout();
      if (!l || !visible()) return;
      if (parts.includes(bar)) renderBar(l);
      if (parts.includes(side)) drawSide(l, drawSheet(l), true);
    });
  };
  window.addEventListener("pointerup", released, true);
  window.addEventListener("pointercancel", released, true);

  // ---- The layout in the project ----------------------------------------------------
  const layouts = () => app.state.layouts || [];
  const stored = () => layouts().find((l) => l.id === currentId) || layouts()[0] || null;
  /** The layout as shown: the one being dragged, else the project's. */
  const layout = () => draft || stored();
  const itemOf = (id, l = layout()) => l?.items.find((i) => i.id === id) || null;

  function commit(next, { keepFocus = false } = {}) {
    // Each drag, key move or setting is an undo step of its own.
    app.autosave?.checkpoint();
    draft = null;
    currentId = next.id;
    const list = layouts();
    app.store.set({ layouts: list.some((l) => l.id === next.id) ? list.map((l) => (l.id === next.id ? next : l)) : [...list, next] });
    render({ keepFocus });
  }

  /** The map's title and what it shows, for a new layout's title and subtitle. */
  function mapTitles() {
    const { state } = app;
    const what = app.style.lookTitle() || (state.category ? app.label(state.category) : state.measure ? app.label(state.measure) : app.layer().name);
    const place = $("map-subtitle")?.textContent || "";
    return { title: $("map-title")?.textContent || app.layer().name, subtitle: [what, place].filter(Boolean).join(" · ") };
  }

  function newLayout(template) {
    let l = createLayout(template, layouts());
    const { title, subtitle } = mapTitles();
    l = updateItem(updateItem(l, "title", { text: title }), "subtitle", { text: subtitle });
    selected = null;
    commit(l);
    return l;
  }

  // ---- The bar ----------------------------------------------------------------------
  function renderBar(l) {
    if (pressed === bar) return void late.add(bar);
    const add = h("button", { class: "small-btn", id: "print-add", type: "button", "aria-haspopup": "menu", title: "Add an item to the page" }, icon("plus", 16), "Add");
    add.onclick = () =>
      openMenu(
        add,
        Object.entries(ITEM_TYPES).map(([type, t]) => ({
          label: t.label,
          disabled:
            (SINGLE_TYPES.includes(type) && l.items.some((i) => i.type === type)) ||
            (type === "map" && l.items.filter((i) => i.type === "map").length >= MAX_MAPS),
          action: () => {
            const next = addItem(l, type);
            if (!next) return;
            selected = next.items.at(-1).id;
            commit(next);
          },
        })),
        { align: "start", label: "Add an item" },
      );
    const more = h("button", { class: "iconbtn", id: "print-more", type: "button", "aria-haspopup": "menu", title: "Layouts", "aria-label": "Layouts" }, icon("more", 16));
    more.onclick = () =>
      openMenu(
        more,
        [
          { heading: "New layout" },
          ...Object.entries(TEMPLATES).map(([key, t]) => ({ label: t.label, action: () => newLayout(key) })),
          { separator: true },
          { label: "Duplicate this layout", action: () => commit(duplicateLayout(l, layouts())) },
          {
            label: "Delete this layout",
            action: () => {
              const before = layouts();
              app.store.set({ layouts: before.filter((x) => x.id !== l.id) });
              currentId = null;
              selected = null;
              render();
              toast("Deleted " + l.name, { action: () => app.store.set({ layouts: before }), label: "Undo" });
            },
          },
        ],
        { label: "Layouts" },
      );
    const pick = h("select", { id: "print-layouts", "aria-label": "Layout" }, options(layouts().map((x) => [x.id, x.name]), l.id));
    pick.onchange = () => {
      currentId = pick.value;
      selected = null;
      render();
    };
    const dpi = h("select", { id: "print-dpi", "aria-label": "Resolution", title: "Resolution of the map in the PDF or PNG" }, options(DPIS.map((d) => [String(d), d + " dpi"]), String(l.dpi)));
    dpi.onchange = () => commit({ ...l, dpi: +dpi.value });
    const pdf = h("button", { class: "primary", id: "print-pdf", type: "button", disabled: busy }, icon("download", 16), "PDF");
    const png = h("button", { class: "small-btn", id: "print-png", type: "button", disabled: busy }, "PNG");
    pdf.onclick = () => exportAs("pdf");
    png.onclick = () => exportAs("png");
    bar.replaceChildren(pick, more, h("span", { class: "print-bar-gap" }), add, h("span", { class: "print-bar-gap" }), dpi, pdf, png);
  }

  async function exportAs(kind) {
    const l = stored();
    if (!l || busy) return;
    busy = true;
    renderBar(l);
    const progress = (m) => app.status(m, "running");
    await app.perform(null, async () => {
      try {
        const warnings =
          kind === "pdf"
            ? await import("../print/pdf.js").then((m) => m.savePDF(app, l, l.dpi, { onProgress: progress }))
            : await savePNG(app, l, l.dpi, { onProgress: progress });
        lastWarnings = warnings;
        toast(`Saved ${l.name} as ${kind.toUpperCase()}` + (warnings.length ? ` · ${warnings.length} thing${warnings.length > 1 ? "s" : ""} to check` : ""));
      } finally {
        busy = false;
        render();
      }
    });
  }

  // ---- The page ---------------------------------------------------------------------
  function fit(l) {
    const { w, h: ph } = pageSize(l.page);
    const sw = Math.max(200, stage.clientWidth - 40),
      sh = Math.max(200, stage.clientHeight - 40);
    scale = Math.min(sw / w, sh / ph);
    page.style.width = w * scale + "px";
    page.style.height = ph * scale + "px";
  }

  const env = (l) => ({ ...printEnv(app, l, frameInfoFor(l)), measure, encode: (t) => String(t ?? "") });
  const frameInfoFor = (l) => frameInfo(l, app.atlas);

  const mapTitle = (l, item) => mapLabel(l, item, app.state.groups);
  /** A map frame's grip: its name, or the label as it prints when that is on. */
  function gripFor(l, item) {
    const grip = h("span", { class: "print-grip" + (item.printLabel ? " printed" : ""), title: "Drag to move the map frame", text: mapTitle(l, item) });
    if (item.printLabel) Object.assign(grip.style, { fontSize: px(MAP_LABEL.size * MM_PER_PT), padding: px(MAP_LABEL.padY) + " " + px(MAP_LABEL.padX) });
    return grip;
  }

  /** Draws everything but the map frames on the sheet; returns compose's warnings. */
  function drawSheet(l) {
    const { ops, warnings } = compose(l, env(l));
    const ratio = window.devicePixelRatio || 1;
    const { w, h: ph } = pageSize(l.page);
    sheet.width = Math.round(w * scale * ratio);
    sheet.height = Math.round(ph * scale * ratio);
    sheet.style.width = w * scale + "px";
    sheet.style.height = ph * scale + "px";
    const ctx = sheet.getContext("2d");
    ctx.clearRect(0, 0, sheet.width, sheet.height);
    drawOps(ctx, ops, scale * ratio, { images });
    // Pictures load once; the sheet draws again when they arrive.
    const missing = ops.filter((o) => o.op === "image" && !images.has(o.src));
    if (missing.length)
      loadImages(missing).then((got) => {
        if (!got.size) return;
        for (const [src, img] of got) images.set(src, img);
        drawSheet(layout());
      });
    return warnings;
  }

  const px = (mm) => mm * scale + "px";
  const place = (el, r) => Object.assign(el.style, { left: px(r.x), top: px(r.y), width: px(r.w), height: px(r.h) });

  function renderItems(l) {
    itemsEl.replaceChildren(
      ...l.items.map((item) => {
        const box = h("div", {
          class: "print-item" + (item.id === selected ? " selected" : "") + (item.type === "map" ? " is-map" : "") + (item.locked ? " locked" : ""),
          tabindex: "0",
          role: "button",
          "aria-label": ITEM_TYPES[item.type].label + (item.locked ? " (locked)" : ""),
          "aria-pressed": String(item.id === selected),
          dataset: { item: item.id },
        });
        place(box, item);
        if (item.type === "map") box.append(gripFor(l, item));
        if (item.id === selected && !item.locked) box.append(...HANDLES.map((handle) => h("span", { class: "print-handle h-" + handle, dataset: { handle } })));
        return box;
      }),
    );
    guidesEl.replaceChildren(...guides.map((g) => h("i", { class: "print-guide " + g.axis, style: g.axis === "x" ? { left: px(g.at) } : { top: px(g.at) } })));
  }

  // ---- The live map frames ------------------------------------------------------------
  const frameLayersFor = (item) => sceneLayerIds(app.state, item);
  const styleKeyFor = (l, layers) => l.paper + "|" + (layers ? layers.join(",") : "*");

  function clearFrames() {
    for (const entry of frameMaps.values()) {
      entry.deck?.remove();
      entry.map.remove();
      entry.el.remove();
    }
    frameMaps.clear();
  }

  async function refreshDeckFor(entry, layers) {
    if (!entry?.map || !frameMaps.has(entry.id)) return;
    const list = app.atlas.deckList(layers);
    if (!list.length && !entry.deck) return;
    if (!entry.deck) {
      const mod = await app.atlas.deckModule();
      if (!frameMaps.has(entry.id)) return;
      entry.deck = mod.createDeck(entry.map);
    }
    entry.deck.setLayers(list);
  }

  /** Keeps a frame's map still while a pointer is down on it, then catches up. */
  function holdFrame(entry) {
    entry.pressed = true;
    const release = () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
      entry.pressed = false;
      // The map applies a pan on its next frame, which a quick one ends before: look
      // after that. A pan's own moveend draws the frames again.
      requestAnimationFrame(() =>
        setTimeout(() => {
          if (!entry.stale || entry.pressed || entry.userMove || !frameMaps.has(entry.id)) return;
          const l = layout();
          if (l && visible()) placeFrames(l);
        }),
      );
    };
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
  }

  function placeFrames(l) {
    const mapItems = l.items.filter((i) => i.type === "map");
    const keepIds = new Set(mapItems.map((i) => i.id));
    for (const [id, entry] of frameMaps) {
      if (!keepIds.has(id)) {
        entry.deck?.remove();
        entry.map.remove();
        entry.el.remove();
        frameMaps.delete(id);
      }
    }
    if (!mapItems.length) return;
    const infos = frameInfoFor(l).maps;
    const primaryId = mapItems.some((i) => i.id === "map") ? "map" : mapItems[0].id;
    for (const item of mapItems) {
      const info = infos[item.id];
      if (!info) continue;
      const zoom = screenZoom(info.view.zoom, item.w, item.w * scale);
      const camera = { center: info.view.center, zoom, bearing: info.view.bearing, pitch: info.view.pitch };
      const layers = frameLayersFor(item);
      const sKey = styleKeyFor(l, layers);
      let entry = frameMaps.get(item.id);
      const elId = item.id === primaryId ? "print-map" : "print-map-" + item.id;
      if (!entry) {
        const el = h("div", { id: elId, class: "print-map", dataset: { mapId: item.id } });
        place(el, item);
        el.classList.toggle("framed", item.frame);
        mapsEl.append(el);
        const m = new app.atlas.map.constructor({
          container: el,
          style: app.atlas.printStyle(colorsFor(l), { layers }),
          ...camera,
          attributionControl: false,
          dragRotate: false,
          pitchWithRotate: false,
          fadeDuration: 0,
        });
        entry = { id: item.id, el, map: m, deck: null, pressed: false, stale: false, userMove: false, styleKey: sKey };
        frameMaps.set(item.id, entry);
        m.touchZoomRotate.disableRotation();
        m.on("styleimagemissing", () => addShapeImages(m));
        m.on("load", () => {
          addShapeImages(m);
          refreshDeckFor(entry, frameLayersFor(itemOf(item.id, layout()) || item));
        });
        // Panning or zooming inside the frame fixes its view; the main map stays where it is.
        m.on("movestart", (e) => e.originalEvent && (entry.userMove = true));
        m.on("moveend", (e) => {
          if (!entry.userMove && !e.originalEvent) return;
          entry.userMove = false;
          const cur = stored(),
            curItem = itemOf(entry.id, cur);
          if (!curItem) return;
          const c = m.getCenter();
          const view = { center: [c.lng, c.lat], zoom: printZoom(m.getZoom(), curItem.w, el.clientWidth), bearing: m.getBearing(), pitch: m.getPitch() };
          commit(updateItem(cur, entry.id, { follow: false, view }));
        });
        m.getCanvasContainer().addEventListener("pointerdown", () => {
          holdFrame(entry);
          select(entry.id);
        });
      } else {
        if (entry.el.id !== elId) entry.el.id = elId;
        if (entry.el.nextElementSibling || mapsEl.lastElementChild !== entry.el) mapsEl.append(entry.el);
        place(entry.el, item);
        entry.el.classList.toggle("framed", item.frame);
        if (entry.styleKey !== sKey) {
          entry.styleKey = sKey;
          entry.map.setStyle(app.atlas.printStyle(colorsFor(l), { layers }), { diff: true });
          refreshDeckFor(entry, layers);
        }
        // Resizing or moving the map resets MapLibre's gestures: a redraw between a
        // press and its first move would lose the pan. It waits for the release.
        if (entry.pressed || entry.userMove) entry.stale = true;
        else {
          entry.stale = false;
          entry.map.resize();
          entry.map.jumpTo(camera);
        }
      }
      const free = !(item.scale > 0);
      for (const handler of ["scrollZoom", "doubleClickZoom", "touchZoomRotate", "boxZoom", "keyboard"]) entry.map[handler][free ? "enable" : "disable"]();
      if (!free) entry.map.touchZoomRotate.disableRotation();
    }
  }

  // Every frame follows changes to the main map's layers and looks.
  const restyle = debounce(() => {
    const l = layout();
    if (!l || !mount.isConnected) return;
    for (const [id, entry] of frameMaps) {
      const item = itemOf(id, l);
      if (!item) continue;
      const layers = frameLayersFor(item);
      entry.styleKey = styleKeyFor(l, layers);
      entry.map.setStyle(app.atlas.printStyle(colorsFor(l), { layers }), { diff: true });
      refreshDeckFor(entry, layers);
    }
    drawSheet(l);
  }, 400);
  const main = app.atlas.map;
  main.on("styledata", restyle);
  main.on("sourcedata", (e) => !e.tile && e.sourceDataType === "content" && restyle());
  // Frames that follow the main map move with it.
  let moving = 0;
  main.on("move", () => {
    if (moving || !visible()) return;
    moving = requestAnimationFrame(() => {
      moving = 0;
      const l = layout();
      if (l && l.items.some((i) => i.type === "map" && i.follow)) placeFrames(l);
    });
  });
  main.on("moveend", () => visible() && layout() && update());

  // A locator map is a picture, drawn again when what it shows changes.
  const drawInset = debounce(async () => {
    const l = layout(),
      item = l && itemOf("inset", l);
    if (!item) return;
    const rings = [],
      allCorners = [];
    for (const mItem of l.items.filter((i) => i.type === "map")) {
      const c = cornersOf(mItem.id);
      if (c) {
        rings.push([...c, c[0]]);
        allCorners.push(...c);
      }
    }
    const key = JSON.stringify([item.w, item.h, rings, l.paper]);
    if (key === insetKey) return;
    insetKey = key;
    try {
      const outline = rings.length
        ? {
            type: "Feature",
            properties: {},
            geometry: rings.length === 1 ? { type: "Polygon", coordinates: rings } : { type: "MultiPolygon", coordinates: rings.map((r) => [r]) },
          }
        : null;
      const r = await renderFrame(app.atlas, {
        bounds: insetBounds(app.catalog.region, allCorners.length ? allCorners : null),
        wMm: item.w,
        hMm: item.h,
        dpi: 96 * Math.min(2, window.devicePixelRatio || 1),
        colors: colorsFor(l),
        outline,
        backdrop: true,
        timeout: 20000,
      });
      insetEl.src = r.canvas.toDataURL("image/png");
    } catch (e) {
      insetKey = "";
      report(e);
    }
  }, 600);
  /** A live frame's corners as [lng, lat]. */
  function cornersOf(id) {
    const entry = frameMaps.get(id);
    if (!entry) return null;
    const w = entry.el.clientWidth,
      hh = entry.el.clientHeight;
    if (!w || !hh) return null;
    return [
      [0, 0],
      [w, 0],
      [w, hh],
      [0, hh],
    ].map((p) => entry.map.unproject(p).toArray().map((v) => +v.toFixed(5)));
  }
  function placeInset(l) {
    const item = itemOf("inset", l);
    insetEl.hidden = !item;
    if (!item) return;
    place(insetEl, item);
    insetEl.classList.toggle("framed", item.frame);
    drawInset();
  }

  // ---- Dragging and resizing ------------------------------------------------------------
  itemsEl.addEventListener("pointerdown", (e) => {
    const box = e.target.closest(".print-item");
    if (!box) return;
    const id = box.dataset.item;
    const handle = e.target.dataset.handle || null;
    select(id);
    const l = stored(),
      item = itemOf(id, l);
    if (!item) return;
    if (item.locked || e.button !== 0) {
      focusItem(id);
      return;
    }
    e.preventDefault();
    const x0 = e.clientX,
      y0 = e.clientY,
      start = { x: item.x, y: item.y, w: item.w, h: item.h };
    const targets = snapTargets(l, id);
    // Selecting draws the boxes again, so the drag follows the window, not the box pressed.
    let frame = 0;
    const move = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      const dx = (ev.clientX - x0) / scale,
        dy = (ev.clientY - y0) / scale;
      let rect = handle ? resizeRect(start, handle, dx, dy) : { ...start, x: start.x + dx, y: start.y + dy };
      guides = [];
      if (!ev.altKey) ({ rect, guides } = snapRect(rect, targets, Math.max(0.5, 5 / scale), handle));
      const r = (v) => Math.round(v * 10) / 10;
      draft = updateItem(l, id, { x: r(rect.x), y: r(rect.y), w: r(rect.w), h: r(rect.h) });
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          if (!draft) return;
          drawSheet(draft);
          renderItems(draft);
          if (item.type === "map") placeFrames(draft);
          if (item.type === "inset") place(insetEl, itemOf("inset", draft));
        });
    };
    const up = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      guides = [];
      if (draft) commit(draft);
      else render();
      focusItem(id);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  });
  // Pressing an item does not focus it (the press is the drag's), and selecting draws the boxes again.
  const focusItem = (id) => itemsEl.querySelector(`[data-item="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
  // Double-clicking a text item on the page jumps straight to its text box.
  itemsEl.addEventListener("dblclick", (e) => {
    const box = e.target.closest(".print-item");
    if (!box) return;
    const id = box.dataset.item,
      item = itemOf(id, stored());
    if (!item || !TEXT_TYPES.includes(item.type)) return;
    e.preventDefault();
    select(id);
    const ta = $("print-text");
    if (ta) {
      ta.focus();
      ta.select();
    }
  });
  // The keyboard: arrows move the item 1 mm (Shift: 5), Delete removes it, Escape lets it go.
  itemsEl.addEventListener("keydown", (e) => {
    const box = e.target.closest(".print-item");
    if (!box) return;
    const id = box.dataset.item,
      l = stored(),
      item = itemOf(id, l);
    const step = e.shiftKey ? 5 : 1;
    const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (moves[e.key]) {
      e.preventDefault();
      e.stopPropagation();
      commit(moveItem(l, id, ...moves[e.key]));
      focusItem(id);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      e.stopPropagation();
      selected = null;
      commit(removeItem(l, id));
    } else if (e.key === "Escape") {
      e.stopPropagation();
      select(null);
    } else if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      select(id);
      if (item && TEXT_TYPES.includes(item.type)) {
        const ta = $("print-text");
        ta?.focus();
        ta?.select();
      }
    } else if (e.key === " " && selected !== id) {
      e.preventDefault();
      e.stopPropagation();
      select(id);
    } else if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.length === 1) {
      // Never let typing on a focused layout item trigger single-key map/layout shortcuts.
      e.stopPropagation();
      if (item && TEXT_TYPES.includes(item.type)) {
        e.preventDefault();
        select(id);
        const ta = $("print-text");
        if (ta) {
          ta.focus();
          const pos = ta.value.length;
          ta.value += e.key;
          ta.setSelectionRange(pos + 1, pos + 1);
          ta.dispatchEvent(new Event("input", { bubbles: true }));
        }
      }
    }
  });
  // Enter applies a field without dropping focus to document.body (WebKit fires no change on Enter).
  side.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.matches('input:not([type="checkbox"]):not([type="color"]):not([type="file"])')) {
      e.preventDefault();
      e.stopPropagation();
      e.target.dispatchEvent(new Event("change", { bubbles: true }));
    }
  });
  stage.addEventListener("pointerdown", (e) => {
    if (e.target === stage || e.target === itemsEl || e.target === sheet) select(null);
  });

  function select(id) {
    // Text still being typed is saved before its field goes.
    if (side.contains(document.activeElement)) document.activeElement.blur();
    if (selected === id) return;
    selected = id;
    const l = layout();
    if (!l) return;
    renderItems(l);
    renderSide(l, drawSheet(l));
  }

  // ---- Settings beside the page ---------------------------------------------------------
  const field = (label, control, hint) => h("label", { class: "print-field" }, h("span", { text: label }), control, hint && h("small", { text: hint }));
  const num = (value, onchange, { min = 0, max = 2000, step = 0.1, id } = {}) => {
    const input = h("input", { type: "number", value: String(Math.round(value * 10) / 10), min: String(min), max: String(max), step: String(step), id });
    input.onchange = () => Number.isFinite(+input.value) && input.value !== "" && onchange(+input.value);
    return input;
  };
  const check = (checked, onchange, id) => {
    const input = h("input", { type: "checkbox", checked, id });
    input.onchange = () => onchange(input.checked);
    return input;
  };
  const choose = (items, value, onchange, id) => {
    const sel = h("select", { id }, options(items, value));
    sel.onchange = () => onchange(sel.value);
    return sel;
  };

  function pageSettings(l) {
    const set = (patch, refit = false, keepFocus = !refit) => {
      const cur = stored();
      if (cur) commit(setPage(cur, patch, { refit }), { keepFocus });
    };
    const size = l.page.size;
    const dims = pageSize(l.page);
    return [
      h("h3", { text: "Page" }),
      field("Name", (() => {
        const input = h("input", { id: "print-name", type: "text", value: l.name, maxlength: "120" });
        input.onchange = () => {
          const cur = stored();
          if (cur && input.value.trim()) commit({ ...cur, name: input.value.trim() }, { keepFocus: true });
        };
        return input;
      })()),
      field("Paper", choose(Object.entries(PAGE_SIZES).map(([k, p]) => [k, p.label + (k === "custom" ? "" : ` (${p.w} × ${p.h} mm)`)]), size, (v) => set({ size: v, ...(v === "custom" && { w: dims.w, h: dims.h }) }, true, false), "print-size")),
      size === "custom"
        ? h("div", { class: "print-row" }, field("Width, mm", num(dims.w, (v) => set({ w: v }), { min: 50, max: 1500 })), field("Height, mm", num(dims.h, (v) => set({ h: v }), { min: 50, max: 1500 })))
        : field("Orientation", choose([["portrait", "Portrait"], ["landscape", "Landscape"]], l.page.orientation, (v) => set({ orientation: v }, true, true), "print-orientation")),
      field("Margin, mm", num(l.page.margin, (v) => set({ margin: v }), { max: 100 })),
      field("Map colours", choose([["paper", "Paper (light, for printing)"], ["theme", "As on screen (the theme's)"]], l.paper, (v) => {
        const cur = stored();
        if (!cur) return;
        const next = { ...cur, paper: v };
        commit(next, { keepFocus: true });
        for (const [id, entry] of frameMaps) {
          const mItem = itemOf(id, next);
          if (!mItem) continue;
          const layers = frameLayersFor(mItem);
          entry.styleKey = styleKeyFor(next, layers);
          entry.map.setStyle(app.atlas.printStyle(colorsFor(next), { layers }), { diff: true });
        }
      }, "print-paper")),
      h("p", { class: "print-note", text: "A new paper size or orientation places the template's items again. Click an item on the page to set it; drag it to move it, or its handles to resize it (Alt: no snapping)." }),
    ];
  }

  function itemSettings(l, item) {
    const set = (patch, keepFocus = true) => {
      const cur = stored();
      if (cur) commit(updateItem(cur, item.id, patch), { keepFocus });
    };
    const parts = [h("h3", { text: ITEM_TYPES[item.type].label })];
    if (TEXT_TYPES.includes(item.type)) {
      const auto = item.type === "credits" ? "Automatic: each shown layer's source" : item.type === "date" ? "Automatic: today's date" : "";
      const text = h("textarea", { id: "print-text", rows: item.type === "text" ? "6" : "2", placeholder: auto });
      text.value = item.text ?? "";
      // Saved shortly after the last key, or at once on leaving the box: a drag starts from the saved layout.
      let typing = 0;
      const save = () => {
        clearTimeout(typing);
        typing = 0;
        set({ text: text.value === "" && auto ? null : text.value }, true);
      };
      text.oninput = () => {
        clearTimeout(typing);
        typing = setTimeout(save, 300);
      };
      text.onblur = () => typing && save();
      parts.push(
        field("Text", text),
        h("div", { class: "print-row" }, field("Size, pt", num(item.size, (v) => set({ size: v }), { min: 3, max: 144, step: 0.5, id: "print-text-size" })), field("Colour", (() => {
          const c = h("input", { type: "color", value: item.color });
          c.onchange = () => set({ color: c.value });
          return c;
        })())),
        h("div", { class: "print-row" }, field("Font", choose(FONTS, item.font, (v) => set({ font: v }))), field("Align", choose(ALIGN, item.align, (v) => set({ align: v })))),
        h("label", { class: "print-check" }, check(item.bold, (v) => set({ bold: v })), "Bold"),
      );
    }
    const mapItems = l.items.filter((i) => i.type === "map");
    if (item.type === "map") {
      const infos = frameInfoFor(l);
      const info = infos.maps[item.id] || infos.map;
      const nameInput = h("input", {
        id: "print-map-name",
        type: "text",
        value: item.name || "",
        maxlength: "120",
        placeholder: mapTitle(l, { ...item, name: "" }),
      });
      nameInput.onchange = () => set({ name: nameInput.value.trim() }, true);

      const groups = app.state.groups || [];
      const sceneChoices = [
        ["", "Main map (shown layers)"],
        ...groups.map((g) => ["group:" + g.id, "Group: " + g.name + (g.visible === false ? " (hidden on map)" : "")]),
      ];
      if (item.scene?.kind === "group" && !groups.some((g) => g.id === item.scene.group)) {
        sceneChoices.push(["group:" + item.scene.group, "Group: (removed)"]);
      }
      sceneChoices.push(["layers", "Selected layers…"]);
      const sceneVal = !item.scene ? "" : item.scene.kind === "group" ? "group:" + item.scene.group : "layers";
      const onScene = (v) => {
        if (!v) return set({ scene: null }, false);
        if (v.startsWith("group:")) return set({ scene: { kind: "group", group: v.slice(6) } }, false);
        const curItem = itemOf(item.id, stored()) || item;
        const startIds = frameLayersFor(curItem) ?? drawnIds(app.state.stack, app.state.groups);
        set({ scene: { kind: "layers", layers: startIds } }, false);
      };

      const scaleInput = h("input", { id: "print-scale", type: "text", inputmode: "numeric", value: item.scale ? "1:" + formatScale(item.scale) : "", placeholder: "1:" + formatScale(info.scale) });
      scaleInput.onchange = () => {
        const cur = stored() || l,
          curItem = itemOf(item.id, cur) || item,
          curInfo = frameInfoFor(cur).maps[item.id] || frameInfoFor(cur).map;
        const n = scaleInput.value.trim() ? parseScale(scaleInput.value) : null;
        if (scaleInput.value.trim() && !n) return toast("Type a scale such as 1:24,000 or 250k.", { error: true });
        set({ scale: n, ...(n && curItem.follow && curInfo && { follow: false, view: { ...curInfo.view } }) }, true);
      };
      parts.push(
        field("Label", nameInput),
        field("Scene (layers)", choose(sceneChoices, sceneVal, onScene, "print-scene"), "Assign a layer group or layer list so each map frame shows its own scene without locking layers."),
        item.scene?.kind === "layers" &&
          h(
            "div",
            { class: "print-layers", id: "print-scene-layers" },
            [...app.state.stack].reverse().map((e) => {
              const lyr = app.layerById(e.id);
              return h(
                "label",
                { class: "print-check" },
                check((item.scene.layers || []).includes(e.id), (on) => {
                  const curScene = itemOf(item.id, stored())?.scene;
                  const curIds = curScene?.kind === "layers" ? curScene.layers : item.scene.layers || [];
                  const nextIds = on ? [...new Set([...curIds, e.id])] : curIds.filter((x) => x !== e.id);
                  set({ scene: { kind: "layers", layers: nextIds } }, true);
                }),
                lyr?.name || e.id,
              );
            }),
          ),
        h("label", { class: "print-check" }, check(item.follow, (v) => {
          const cur = stored() || l,
            curInfo = frameInfoFor(cur).maps[item.id] || frameInfoFor(cur).map;
          set({ follow: v, ...(!v && curInfo && { view: { ...curInfo.view } }) }, false);
        }, "print-follow"), "Follow the main map"),
        field("Scale", scaleInput, item.scale ? "Fixed: the frame zooms no further." : "Now 1:" + formatScale(info.scale) + ". Type one to fix it."),
        h(
          "div",
          { class: "print-buttons" },
          h("button", { class: "small-btn", type: "button", id: "print-set-view", text: "Set to map view", onclick: () => {
            const curItem = itemOf(item.id, stored()) || item;
            set({ follow: false, scale: null, view: frameView({ ...curItem, follow: true, scale: null }, mainView(app.atlas).view, mainView(app.atlas).px) }, false);
          } }),
          h("button", { class: "small-btn", type: "button", id: "print-zoom-main", text: "Zoom map to frame", onclick: () => zoomMainToFrame(stored() || l, itemOf(item.id, stored()) || item) }),
        ),
        h("label", { class: "print-check" }, check(item.frame, (v) => set({ frame: v })), "Frame line"),
        h("label", { class: "print-check" }, check(item.printLabel, (v) => set({ printLabel: v }), "print-map-label"), "Print this label"),
      );
    }
    if (item.type === "inset") parts.push(h("p", { class: "print-note", text: "The base map of the region around the map frame, with the frame outlined." }), h("label", { class: "print-check" }, check(item.frame, (v) => set({ frame: v })), "Frame line"));
    if (item.type === "legend") {
      const title = h("input", { type: "text", value: item.title || "", placeholder: "No title" });
      title.onchange = () => set({ title: title.value });
      const envNow = printEnv(app, l, frameInfoFor(l));
      const frameIds = item.mapId && envNow.mapLayers?.[item.mapId] ? envNow.mapLayers[item.mapId] : null;
      const shown = (envNow.legends || []).filter((s) => !frameIds || frameIds.includes(s.id));
      const all = !item.layers;
      parts.push(
        field("Title", title),
        mapItems.length > 1 &&
          field(
            "Map frame",
            choose([["", "All maps on page"], ...mapItems.map((m) => [m.id, mapTitle(l, m)])], item.mapId || "", (v) => set({ mapId: v || null, layers: null }, false), "print-legend-map"),
          ),
        h("div", { class: "print-row" }, field("Size, pt", num(item.size, (v) => set({ size: v }), { min: 4, max: 36, step: 0.5 })), field("Columns", num(item.columns, (v) => set({ columns: Math.round(v) }), { min: 1, max: 4, step: 1, id: "print-columns" }))),
        h("label", { class: "print-check" }, check(all, (v) => set({ layers: v ? null : shown.map((s) => s.id) }, false)), item.mapId ? "Every layer in that map frame" : "Every layer shown on the page"),
        !all &&
          h(
            "div",
            { class: "print-layers" },
            shown.map((s) =>
              h("label", { class: "print-check" }, check(item.layers.includes(s.id), (v) => {
                const curLayers = itemOf(item.id, stored())?.layers || [];
                set({ layers: v ? [...curLayers, s.id] : curLayers.filter((x) => x !== s.id) });
              }), s.name),
            ),
          ),
      );
    }
    if (item.type === "scalebar")
      parts.push(
        mapItems.length > 1 &&
          field(
            "Map frame",
            choose(mapItems.map((m) => [m.id, mapTitle(l, m)]), item.mapId && mapItems.some((m) => m.id === item.mapId) ? item.mapId : mapItems[0].id, (v) => set({ mapId: v }, true), "print-target-map"),
          ),
        h("div", { class: "print-row" }, field("Units", choose(Object.entries(UNITS).map(([k, u]) => [k, u.name]), item.units, (v) => set({ units: v }), "print-units")), field("Segments", num(item.segments, (v) => set({ segments: Math.round(v) }), { min: 1, max: 10, step: 1 }))),
        field("Size, pt", num(item.size, (v) => set({ size: v }), { min: 4, max: 36, step: 0.5 })),
      );
    if (item.type === "north" && mapItems.length > 1)
      parts.push(
        field(
          "Map frame",
          choose(mapItems.map((m) => [m.id, mapTitle(l, m)]), item.mapId && mapItems.some((m) => m.id === item.mapId) ? item.mapId : mapItems[0].id, (v) => set({ mapId: v }, true), "print-target-map"),
        ),
      );
    if (item.type === "image") {
      const file = h("input", { type: "file", accept: "image/png,image/jpeg,image/svg+xml,image/webp", id: "print-image-file" });
      file.onchange = async () => {
        const f = file.files[0];
        if (!f) return;
        if (f.size > IMAGE_LIMIT) return toast("Pick an image under 3 MB: it is kept in the project.", { error: true });
        const src = await new Promise((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(r.result);
          r.onerror = () => reject(r.error);
          r.readAsDataURL(f);
        });
        set({ src, name: f.name }, false);
      };
      parts.push(field(item.name ? "Image: " + item.name : "Image", file, "PNG, JPEG, SVG or WebP, kept in the project."));
    }
    parts.push(
      h("h3", { text: "Place, mm" }),
      h("div", { class: "print-row" }, field("X", num(item.x, (v) => set({ x: v }), { min: -500, id: "print-x" })), field("Y", num(item.y, (v) => set({ y: v }), { min: -500, id: "print-y" }))),
      h("div", { class: "print-row" }, field("Width", num(item.w, (v) => set({ w: Math.max(1, v) }), { min: 1, id: "print-w" })), field("Height", num(item.h, (v) => set({ h: Math.max(1, v) }), { min: 1, id: "print-h" }))),
      h("label", { class: "print-check" }, check(item.locked, (v) => set({ locked: v }), "print-locked"), "Locked"),
      h(
        "div",
        { class: "print-buttons" },
        ...[
          ["front", "To front"],
          ["up", "Forward"],
          ["down", "Backward"],
          ["back", "To back"],
        ].map(([where, text]) => h("button", { class: "small-btn", type: "button", text, onclick: () => {
          const cur = stored();
          if (cur) commit(reorder(cur, item.id, where));
        } })),
        h("button", { class: "small-btn danger", type: "button", id: "print-remove", text: "Remove", onclick: () => {
          const cur = stored();
          selected = null;
          if (cur) commit(removeItem(cur, item.id));
        } }),
      ),
    );
    return parts;
  }

  /** Moves the main map so it shows what the frame shows. */
  function zoomMainToFrame(l, item) {
    const infos = frameInfoFor(l);
    const info = infos.maps[item.id] || infos.map;
    if (!info) return;
    const { px: [vw, vh] } = mainView(app.atlas);
    const fw = item.w * PX_PER_MM,
      fh = item.h * PX_PER_MM;
    const zoom = info.view.zoom - Math.log2(Math.min(fw / vw, fh / vh));
    app.atlas.map.jumpTo({ center: info.view.center, zoom, bearing: info.view.bearing, pitch: info.view.pitch });
  }

  function preflightSection(l, warnings) {
    const all = [...warnings, ...lastWarnings.filter((w) => !warnings.some((x) => x.text === w.text))];
    return h(
      "section",
      { class: "print-check-list", id: "print-preflight", "aria-live": "polite" },
      h("h3", { text: all.length ? "Check before printing" : "Ready to print" }),
      all.length
        ? h(
            "ul",
            null,
            all.map((w) => {
              const target = w.item && itemOf(w.item, l);
              const btnLabel = target ? (target.type === "map" ? mapTitle(l, target) : ITEM_TYPES[target.type]?.label || "Item") : null;
              return h("li", null, btnLabel ? h("button", { class: "plain-btn", type: "button", text: btnLabel, onclick: () => select(w.item) }) : null, " " + w.text);
            }),
          )
        : h("p", { class: "print-note", text: "Nothing reaches past the page, every text fits and the legend has layers." }),
    );
  }

  function renderPreflight(l, warnings) {
    const el = side.querySelector("#print-preflight");
    if (el) el.replaceWith(preflightSection(l, warnings));
  }

  function renderSide(l, warnings) {
    const item = selected && itemOf(selected, l);
    // Not replaceChildren: it would write a conditional part that is off as "false".
    fill(
      side,
      ...(item ? itemSettings(l, item) : pageSettings(l)),
      preflightSection(l, warnings),
    );
  }

  // ---- Drawing it all ---------------------------------------------------------------------
  const visible = () => mount.isConnected && mount.offsetParent !== null;

  function renderEmpty() {
    bar.replaceChildren(h("strong", { text: "Print layout" }));
    page.hidden = true;
    side.hidden = true;
    emptyEl.hidden = false;
    // Built once: a redraw (the panel resized) between a button's press and
    // release would otherwise swap the button, and the click would be lost.
    if (emptyEl.childElementCount) return;
    emptyEl.replaceChildren(
      h("h3", { text: "Start a layout" }),
      h("p", { class: "print-note", text: "Pick a template. You can move and resize everything on it, and save it as a PDF or PNG." }),
      h(
        "div",
        { class: "print-templates" },
        Object.entries(TEMPLATES).map(([key, t]) => h("button", { class: "small-btn", type: "button", dataset: { template: key }, text: t.label, onclick: () => newLayout(key) })),
      ),
    );
  }

  function update() {
    const l = layout();
    if (!l) return;
    const warnings = drawSheet(l);
    placeFrames(l);
    placeInset(l);
    // Not while a field is being typed in: drawing the settings again would lose it.
    if (!side.contains(document.activeElement)) drawSide(l, warnings);
  }

  /** Draws the panel again; keepFocus leaves the settings alone while a field in them has focus. */
  function render({ keepFocus = false } = {}) {
    const l = layout();
    if (!l) {
      clearFrames();
      renderEmpty();
      return;
    }
    currentId = l.id;
    page.hidden = false;
    side.hidden = false;
    emptyEl.hidden = true;
    renderBar(l);
    fit(l);
    const warnings = drawSheet(l);
    renderItems(l);
    placeFrames(l);
    placeInset(l);
    if (selected && !itemOf(selected, l)) selected = null;
    drawSide(l, warnings, keepFocus);
  }

  /** Draws the settings, or only what to check while a field in them keeps the focus. */
  function drawSide(l, warnings, keepFocus) {
    if (pressed === side) late.add(side);
    else if (keepFocus && side.contains(document.activeElement)) renderPreflight(l, warnings);
    else renderSide(l, warnings);
  }

  new ResizeObserver(debounce(() => visible() && render({ keepFocus: true }), 100)).observe(stage);
  // Undo, redo and opened projects bring other layouts.
  app.store.subscribe((state, keys) => {
    if (!keys.has("layouts") || draft) return;
    if (visible()) render({ keepFocus: true });
  });
  // Layers shown, hidden or restyled change the legend and credits.
  app.store.subscribe((state, keys) => {
    if (keys.has("layouts") || !visible()) return;
    if (["stack", "groups", "measure", "category", "palette", "classification", "count", "breaks", "symbolRules", "active"].some((k) => keys.has(k))) restyle();
  });

  return {
    render,
    /** The layout on show (the e2e checks). */
    layout: () => layout(),
    newLayout,
    select,
    exportAs,
    frameMap: (id) => (id ? frameMaps.get(id)?.map : frameMaps.get("map")?.map || [...frameMaps.values()][0]?.map) || null,
  };
}
