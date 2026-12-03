// The edit session on one editable layer: add features, move their vertices
// (drag a corner, drag a midpoint to add one, right-click one to delete it),
// move, delete, copy and paste whole features, snap to what the map shows,
// undo and redo, then Save edits (each shape checked by DuckDB's ST_IsValid
// first) or Discard. terra-draw (a lazy chunk with this module) draws and
// edits the shapes; the layer itself keeps drawing every other feature in
// its own style, from the session's edit buffer (edit/model.js), so the map
// shows the edits as they happen. Nothing reaches the project until Save.
import { TerraDraw, TerraDrawLineStringMode, TerraDrawPointMode, TerraDrawPolygonMode, TerraDrawSelectMode } from "terra-draw";
import { TerraDrawMapLibreGLAdapter } from "terra-draw-maplibre-gl-adapter";
import { plural } from "../catalog/format.js";
import { ask } from "../panels/imports.js";
import { h, icon } from "../ui/dom.js";
import { assemble, coerce, createBuffer, describeChanges, EDIT_TYPES, explode, fitsKind, fromCollection, pathsOf, rounded, sameShape, shift, snapPoint, toCollection, translation } from "./model.js";

/** terra-draw's mode for each layer kind. */
const MODE = { polygon: "polygon", line: "linestring", point: "point" };
const KIND_NOUN = { polygon: "area", line: "line", point: "point" };

/** Copied features, kept across sessions: { kind, features: [{ geometry, properties }] }. */
let clipboard = null;

/** A CSS color (a custom property's value) as #rrggbb, which terra-draw takes. */
function hexOf(color, fallback) {
  const ctx = document.createElement("canvas").getContext("2d");
  ctx.fillStyle = fallback;
  ctx.fillStyle = color || fallback;
  const v = ctx.fillStyle;
  if (v.startsWith("#")) return v;
  const [r, g, b] = v.match(/[\d.]+/g).map(Number);
  return "#" + [r, g, b].map((n) => Math.round(n).toString(16).padStart(2, "0")).join("");
}

function palette() {
  const css = getComputedStyle(document.documentElement);
  const v = (name, fallback) => hexOf(css.getPropertyValue(name).trim(), fallback);
  return { accent: v("--accent", "#e8a33d"), ink: v("--bg0", "#111111"), text: v("--text", "#ffffff") };
}

/** Starts editing a layer (the current one). Returns the session. */
export function startSession(app, layerId) {
  const atlas = app.atlas,
    map = atlas.map;
  let layer = app.layerById(layerId);
  const kind = layer.editable.geometry,
    fields = layer.editable.fields;
  const buffer = createBuffer(fromCollection(layer.collection));
  const colors = palette();
  // The features open in terra-draw: its ids to { fid, part, ring }.
  const open = new Map();
  let tool = "edit",
    selected = null, // the terra-draw shape selected for vertex editing
    quiet = false, // true while the session itself adds or removes shapes
    snapping = true,
    // Pixels: how near snapping reaches, and how near a corner or midpoint takes a drag.
    tolerance = matchMedia("(pointer: coarse)").matches ? 24 : 12,
    ended = false;
  const pending = new Set(); // fids whose shapes changed since they were last read back

  // ---- Snapping: the vertices and edges of what the map draws near the pointer.
  function snapTarget(x, y) {
    if (!snapping) return undefined;
    const paths = [];
    for (const hit of atlas.idsAt([x, y], { pad: tolerance })) {
      if (hit.layer === layerId) {
        const f = buffer.get(Number(hit.id));
        if (f && !openFids().has(f.fid)) paths.push(...pathsOf(f.geometry));
      } else {
        const f = app.featureOf?.(hit.layer, hit.id);
        if (f) paths.push(...pathsOf(f.geometry));
      }
    }
    // The other rings and parts of the features being edited (not the shape
    // being changed: its own vertex would hold the pointer where it is).
    for (const id of open.keys()) if (id !== selected) paths.push(...pathsOf(draw.getSnapshotFeature(id)?.geometry));
    const project = (p) => {
      const q = map.project(p);
      return [q.x, q.y];
    };
    const unproject = ([px, py]) => map.unproject([px, py]).toArray();
    return snapPoint([x, y], paths, project, unproject, tolerance)?.at;
  }
  const snap = { toCustom: (event) => snapTarget(event.containerX, event.containerY), showSnappingPoint: true };

  const outline = { outlineColor: colors.accent, outlineWidth: 2, fillColor: colors.accent, fillOpacity: 0.18 };
  const vertex = { coordinatePointColor: colors.accent, coordinatePointOutlineColor: colors.ink, coordinatePointWidth: 4, coordinatePointOutlineWidth: 1 };
  const snapStyle = { snappingPointColor: colors.text, snappingPointOutlineColor: colors.accent, snappingPointWidth: 5, snappingPointOutlineWidth: 2 };
  const editFlags = {
    feature: {
      draggable: true,
      coordinates: { draggable: true, deletable: true, midpoints: { draggable: true }, snappable: snap },
    },
  };
  const draw = new TerraDraw({
    adapter: new TerraDrawMapLibreGLAdapter({ map, prefixId: "rumb-edit" }),
    modes: [
      new TerraDrawPolygonMode({ snapping: snap, pointerDistance: tolerance, styles: { ...outline, ...vertex, ...snapStyle, closingPointColor: colors.accent, closingPointOutlineColor: colors.ink } }),
      new TerraDrawLineStringMode({ snapping: snap, pointerDistance: tolerance, styles: { lineStringColor: colors.accent, lineStringWidth: 3, ...vertex, ...snapStyle, closingPointColor: colors.accent } }),
      new TerraDrawPointMode({ snapping: snap, pointerDistance: tolerance, styles: { pointColor: colors.accent, pointOutlineColor: colors.ink, pointWidth: 6, pointOutlineWidth: 2, ...snapStyle } }),
      new TerraDrawSelectMode({
        // terra-draw's 40 px would take most drags inside a small area as a corner's.
        pointerDistance: tolerance,
        flags: { polygon: editFlags, linestring: editFlags, point: { feature: { draggable: true } } },
        // Deleting is the session's (whole features); Escape closes the feature.
        keyEvents: { deselect: null, delete: null, rotate: null, scale: null },
        styles: {
          selectedPolygonColor: colors.accent,
          selectedPolygonFillOpacity: 0.28,
          selectedPolygonOutlineColor: colors.accent,
          selectedPolygonOutlineWidth: 3,
          selectedLineStringColor: colors.accent,
          selectedLineStringWidth: 4,
          selectedPointColor: colors.accent,
          selectedPointWidth: 8,
          selectedPointOutlineColor: colors.text,
          selectedPointOutlineWidth: 2,
          selectionPointColor: colors.text,
          selectionPointOutlineColor: colors.ink,
          selectionPointWidth: 5,
          selectionPointOutlineWidth: 2,
          midPointColor: colors.accent,
          midPointOutlineColor: colors.ink,
          midPointWidth: 3,
          midPointOutlineWidth: 1,
        },
      }),
    ],
  });
  draw.start();
  draw.setMode("select");

  const openFids = () => new Set([...open.values()].map((o) => o.fid));
  /** The ids of the open features' layers (the edited layer's hits on the map). */
  const layerHit = (point) => atlas.idsAt(point, { pad: 4, only: [layerId] }).map((x) => Number(x.id));

  // ---- Opening features in terra-draw, and reading them back.
  /** Closes the open features, first reading their changes back (unless `sync` is false: an undo replaced them). */
  function closeAll({ sync = true } = {}) {
    if (sync) syncPending();
    // Removing a selected shape makes terra-draw deselect (and restyle) it:
    // not edits, and its shape may be one an undo just replaced.
    quietly(() => {
      for (const id of open.keys()) if (draw.hasFeature(id)) draw.removeFeatures([id]);
    });
    open.clear();
    pending.clear();
  }
  /** Runs fn with terra-draw's events ignored (the session's own changes). */
  function quietly(fn) {
    quiet = true;
    try {
      return fn();
    } finally {
      quiet = false;
    }
  }
  /** Opens features (fids) for editing: each ring or part a shape; the first is selected. */
  function openFeatures(fids, { select = true } = {}) {
    closeAll();
    let first = null;
    for (const fid of fids) {
      const f = buffer.get(fid);
      if (!f?.geometry) continue;
      for (const s of explode(f.geometry)) {
        const [result] = quietly(() => draw.addFeatures([{ type: "Feature", geometry: rounded(s.geometry), properties: { mode: MODE[kind] } }]));
        if (!result?.valid) continue;
        open.set(result.id, { fid, part: s.part, ring: s.ring });
        first ??= result.id;
      }
    }
    if (select && first != null && tool === "edit") quietly(() => draw.selectFeature(first));
    pending.clear();
    refresh();
  }
  /** Reads a feature's shapes back from terra-draw into the buffer. */
  function syncFid(fid, label) {
    const shapes = [...open].filter(([, o]) => o.fid === fid).map(([id, o]) => ({ ...o, geometry: draw.getSnapshotFeature(id)?.geometry })).filter((s) => s.geometry);
    const geometry = assemble(kind, shapes);
    // terra-draw rounds coordinates: a shape only opened is not an edit.
    if (geometry && !sameShape(geometry, buffer.get(fid)?.geometry)) buffer.update(fid, { geometry }, label);
  }
  function syncPending() {
    for (const fid of pending) syncFid(fid);
    pending.clear();
  }

  draw.on("change", (ids, type) => {
    if (quiet || type !== "update" || draw.getMode() !== "select") return;
    for (const id of ids) if (open.has(id)) pending.add(open.get(id).fid);
  });
  draw.on("finish", (id, ctx) => {
    if (quiet) return;
    if (ctx.mode === "select") {
      const o = open.get(id);
      if (!o) return;
      // A whole shape dragged: its feature's other rings and parts go with it.
      if (ctx.action === "dragFeature") {
        const before = explode(buffer.get(o.fid).geometry).find((s) => s.part === o.part && s.ring === o.ring)?.geometry;
        const moved = before && translation(before, draw.getSnapshotFeature(id).geometry);
        if (moved) for (const [other, x] of open) if (other !== id && x.fid === o.fid) draw.updateFeatureGeometry(other, rounded(shift(draw.getSnapshotFeature(other).geometry, moved)));
        pending.delete(o.fid);
        syncFid(o.fid, "move feature");
      } else {
        pending.delete(o.fid);
        syncFid(o.fid);
      }
      refresh();
      return;
    }
    // A new shape drawn: a feature of the layer, then its attributes.
    const shape = draw.getSnapshotFeature(id);
    quietly(() => draw.removeFeatures([id]));
    if (!shape) return;
    const geometry = assemble(kind, [{ part: 0, ring: 0, geometry: shape.geometry }]);
    const [fid] = buffer.add([{ geometry, properties: Object.fromEntries(fields.map((f) => [f.name, null])) }]);
    refresh();
    if (fields.length) editAttributes(fid, { created: true });
  });
  draw.on("select", (id) => {
    selected = id;
  });
  draw.on("deselect", () => {
    selected = null;
    if (!quiet) syncPending();
  });

  // ---- The map: clicks open features (Shift adds), and nothing else picks.
  atlas.setBaseCapture({
    click: (lonlat, e) => {
      if (tool !== "edit") return;
      if (draw.getFeaturesAtPointerEvent(e.originalEvent).some((f) => open.has(f.id))) return;
      const hits = layerHit([e.point.x, e.point.y]);
      if (!hits.length) return closeAll(), refresh();
      const keep = e.originalEvent.shiftKey ? [...openFids()] : [];
      openFeatures([...new Set([...keep, hits[0]])]);
    },
  });

  // ---- The edit bar over the map.
  const bar = h("div", { class: "edit-bar floating", id: "edit-bar", role: "toolbar", "aria-label": "Editing " + layer.name });
  const status = h("span", { class: "edit-status", id: "edit-status", "aria-live": "polite" });
  const button = (id, label, iconName, onclick, extra = {}) =>
    h("button", { type: "button", id: "edit-" + id, class: "iconbtn", title: label, "aria-label": label, onclick, ...extra }, icon(iconName, 16));
  const tools = {
    edit: button("tool-edit", "Edit features: click one to edit its vertices, drag it to move it (Shift adds)", "pointer", () => setTool("edit"), { "aria-pressed": "true" }),
    add: button("tool-add", "Add " + KIND_NOUN[kind] + "s: " + (kind === "point" ? "click to place" : "click the corners, then click the last one again (or the first, for an area)"), kind === "point" ? "plus" : kind === "line" ? "ruler" : "polygon", () => setTool("add"), { "aria-pressed": "false" }),
  };
  const snapButton = button("snap", "Snap to vertices and edges of what the map shows", "magnet", () => setSnapping(!snapping), { "aria-pressed": "true" });
  const undoButton = button("undo", "Undo", "undo", () => session.undo());
  const redoButton = button("redo", "Redo", "redo", () => session.redo());
  const deleteButton = button("delete", "Delete the open features (Delete)", "trash", () => session.remove());
  const attrsButton = button("attributes", "Edit the open feature's attributes", "table", () => {
    const [fid] = openFids();
    if (fid != null) editAttributes(fid);
  });
  const copyButton = button("copy", "Copy the open features", "copy", () => session.copy());
  const pasteButton = button("paste", "Paste copied features here", "paste", () => session.paste());
  const saveButton = h("button", { type: "button", id: "edit-save", class: "primary", text: "Save edits", onclick: () => session.save() });
  const discardButton = h("button", { type: "button", id: "edit-discard", class: "secondary", text: "Discard", onclick: () => session.discard() });
  const stopButton = button("stop", "Stop editing", "close", () => session.stop());
  bar.append(
    h("strong", { class: "edit-title", text: layer.name }),
    h("span", { class: "edit-group" }, tools.edit, tools.add),
    h("span", { class: "edit-group" }, snapButton, undoButton, redoButton),
    h("span", { class: "edit-group" }, attrsButton, copyButton, pasteButton, deleteButton),
    status,
    h("span", { class: "edit-group" }, saveButton, discardButton, stopButton),
  );
  document.getElementById("canvas-area").append(bar);

  function setTool(next) {
    closeAll();
    tool = next;
    draw.setMode(next === "add" ? MODE[kind] : "select");
    for (const [k, b] of Object.entries(tools)) b.setAttribute("aria-pressed", String(k === next));
    refresh();
  }
  function setSnapping(on) {
    snapping = on;
    snapButton.setAttribute("aria-pressed", String(on));
  }

  /** Redraws the layer from the buffer, and the bar's state. */
  function refresh() {
    if (ended) return;
    const changes = buffer.changes();
    const dirty = changes.added + changes.changed + changes.removed > 0;
    status.textContent = dirty ? describeChanges(changes) + ", not saved" : plural(buffer.size, "feature") + ", no changes";
    saveButton.disabled = !dirty;
    discardButton.disabled = !dirty;
    undoButton.disabled = !buffer.undoLabel;
    redoButton.disabled = !buffer.redoLabel;
    undoButton.title = buffer.undoLabel ? "Undo " + buffer.undoLabel : "Undo";
    redoButton.title = buffer.redoLabel ? "Redo " + buffer.redoLabel : "Redo";
    const some = open.size > 0;
    deleteButton.disabled = !some;
    copyButton.disabled = !some;
    attrsButton.disabled = openFids().size !== 1 || !fields.length;
    pasteButton.disabled = !clipboard || clipboard.kind !== kind;
    app.draw();
    app.table?.render();
    app.onEdit?.();
  }

  /** The attribute form: each field, typed and checked; Save or Cancel. */
  async function editAttributes(fid, { created = false } = {}) {
    const f = buffer.get(fid);
    if (!f) return;
    const values = await ask((done) => {
      const inputs = fields.map((field) => {
        const v = f.properties[field.name];
        const id = "edit-field-" + field.name;
        if (field.type === "boolean")
          return h("select", { id, "data-field": field.name }, h("option", { value: "", text: "—", selected: v == null }), h("option", { value: "true", text: "Yes", selected: v === true }), h("option", { value: "false", text: "No", selected: v === false }));
        return h("input", {
          id,
          "data-field": field.name,
          type: field.type === "date" ? "date" : "text",
          inputmode: field.type === "integer" || field.type === "decimal" ? "decimal" : null,
          value: v == null ? "" : String(v),
          autocomplete: "off",
        });
      });
      const error = h("p", { class: "form-error", role: "alert" });
      return h(
        "form",
        {
          class: "dialog-body edit-attributes",
          onsubmit: (ev) => {
            ev.preventDefault();
            const out = {};
            for (const [i, field] of fields.entries()) {
              try {
                out[field.name] = coerce(inputs[i].value, field.type, true);
              } catch (err) {
                inputs[i].focus();
                return (error.textContent = field.name + ": " + err.message);
              }
            }
            done(out);
          },
        },
        h("h2", { text: (created ? "New " + KIND_NOUN[kind] : "Feature " + fid) + " · " + layer.name }),
        h(
          "div",
          { class: "attribute-grid" },
          ...fields.flatMap((field, i) => [
            h("label", { for: inputs[i].id }, h("span", { text: field.name }), h("small", { class: "subtle", text: EDIT_TYPES[field.type].label })),
            inputs[i],
          ]),
        ),
        error,
        h("div", { class: "dialog-actions" }, h("button", { type: "button", class: "secondary", text: created ? "Skip" : "Cancel", onclick: () => done(null) }), h("button", { class: "primary", id: "edit-attributes-save", type: "submit", text: "Save" })),
      );
    });
    if (values) {
      buffer.update(fid, { properties: values }, created ? "add feature attributes" : "edit attributes");
      refresh();
    }
  }

  function reopenAfter(fids) {
    const wasOpen = [...openFids()];
    closeAll({ sync: false });
    const again = wasOpen.filter((fid) => buffer.has(fid));
    if (again.length) openFeatures(again);
    else refresh();
    return fids;
  }

  const session = {
    layerId,
    get layer() {
      return layer;
    },
    get dirty() {
      syncPending();
      return buffer.dirty;
    },
    get undoLabel() {
      return buffer.undoLabel;
    },
    get redoLabel() {
      return buffer.redoLabel;
    },
    /** The layer as the map draws it while editing: the buffer, less the features open in terra-draw. */
    shown(l) {
      if (l.id !== layerId) return null;
      const hide = openFids();
      return { ...l, collection: toCollection(buffer.all().filter((f) => !hide.has(f.fid) && f.geometry)) };
    },
    /** The buffer's features (for the attribute table): { fid, properties, geometry }. */
    features: () => buffer.all(),
    /** Changes one attribute of one feature (the attribute table's cells). */
    setValue(fid, field, raw) {
      const def = fields.find((f) => f.name === field);
      const value = coerce(raw, def.type, true);
      buffer.update(fid, { properties: { [field]: value } });
      refresh();
    },
    open: (fids) => openFeatures(fids),
    editAttributes: (fid) => editAttributes(fid),
    get openFids() {
      return [...openFids()];
    },
    setTool,
    setSnapping,
    /** Features to act on: the open ones, else the layer's selected ones. */
    targets() {
      const fids = [...openFids()];
      if (fids.length) return fids;
      if (app.state.active !== layerId) return [];
      return app.selection().map(Number).filter((fid) => buffer.has(fid));
    },
    remove() {
      const fids = session.targets();
      if (!fids.length) return app.notify("Click a feature first, then delete it.");
      closeAll();
      buffer.remove(fids);
      if (app.state.active === layerId && app.state.selected) app.store.set({ selected: null, picks: [] });
      refresh();
    },
    copy() {
      syncPending();
      const fids = session.targets();
      if (!fids.length) return app.notify("Click a feature first, then copy it.");
      clipboard = { kind, features: fids.map((fid) => buffer.get(fid)).map((f) => ({ geometry: f.geometry, properties: f.properties })) };
      app.notify("Copied " + plural(fids.length, "feature") + ".");
      refresh();
    },
    /** Pastes copied features where they were (drag them to move them). */
    paste() {
      if (!clipboard) return app.notify("Copy a feature first.");
      if (clipboard.kind !== kind) return app.notify("The copied features are " + KIND_NOUN[clipboard.kind] + "s; this layer holds " + KIND_NOUN[kind] + "s.");
      closeAll();
      const fids = buffer.add(
        clipboard.features.filter((f) => fitsKind(f.geometry, kind)).map((f) => ({ geometry: f.geometry, properties: Object.fromEntries(fields.map((d) => [d.name, coerce(f.properties?.[d.name], d.type)])) })),
        "paste " + plural(clipboard.features.length, "feature"),
      );
      setTool("edit");
      openFeatures(fids);
      app.notify("Pasted " + plural(fids.length, "feature") + ": drag to move.");
    },
    undo() {
      syncPending();
      const done = buffer.undo();
      if (done) reopenAfter(done.fids);
      return done;
    },
    redo() {
      syncPending();
      const done = buffer.redo();
      if (done) reopenAfter(done.fids);
      return done;
    },
    /** Saves the edits to the layer (one step of the project's undo), after checking every shape. */
    async save() {
      syncPending();
      if (!buffer.dirty) return true;
      const db = await app.ws.db();
      const features = buffer.all();
      app.status("Checking the shapes…", "running");
      const invalid = await db.invalidShapes(features, fields);
      app.idleStatus();
      if (invalid.length) {
        openFeatures([invalid[0]]);
        const shown = invalid.slice(0, 5).join(", ") + (invalid.length > 5 ? "…" : "");
        app.notify(
          plural(invalid.length, "feature") + " " + (invalid.length === 1 ? "has a shape" : "have shapes") + " that is not valid (fid " + shown + "): edges that cross, or a hole outside its area. Fix " + (invalid.length === 1 ? "it" : "them") + ", or Discard.",
        );
        return false;
      }
      const changes = buffer.changes();
      const wasOpen = [...openFids()];
      closeAll();
      // The save is a project undo step of its own ("Undo save edits to …").
      app.autosave?.checkpoint();
      app.store.set({
        layers: app.state.layers.map((l) => (l.id === layerId ? (layer = { ...l, collection: toCollection(features) }) : l)),
      });
      app.autosave?.checkpoint();
      buffer.commit();
      if (wasOpen.length) openFeatures(wasOpen.filter((fid) => buffer.has(fid)));
      refresh();
      app.renderAll();
      app.notify("Saved edits to " + layer.name + ": " + describeChanges(changes).toLowerCase() + ".");
      return true;
    },
    discard() {
      closeAll();
      buffer.discard();
      refresh();
      app.notify("Discarded the edits to " + layer.name + ".");
    },
    /** Ends the session: asks to save or discard unsaved edits first. Returns false when cancelled. */
    async stop({ ask: asking = true } = {}) {
      if (ended) return true;
      if (asking && session.dirty) {
        const choice = await ask((done) =>
          h(
            "div",
            { class: "dialog-body" },
            h("h2", { text: "Unsaved edits" }),
            h("p", { text: layer.name + ": " + describeChanges(buffer.changes()).toLowerCase() + "." }),
            h(
              "div",
              { class: "dialog-actions" },
              h("button", { type: "button", class: "secondary", id: "edit-stop-cancel", text: "Keep editing", onclick: () => done("cancel") }),
              h("button", { type: "button", class: "secondary", id: "edit-stop-discard", text: "Discard", onclick: () => done("discard") }),
              h("button", { type: "button", class: "primary", id: "edit-stop-save", text: "Save edits", onclick: () => done("save") }),
            ),
          ),
        );
        if (!choice || choice === "cancel") return false;
        if (choice === "save" && !(await session.save())) return false;
      }
      ended = true;
      open.clear();
      draw.stop();
      atlas.setBaseCapture(null);
      bar.remove();
      app.editing = null;
      app.draw();
      app.table?.render();
      app.onEdit?.();
      return true;
    },
    /** Keys while editing: Delete, Escape, and Ctrl/⌘ C, V, Z. True when handled. */
    key(e) {
      const mod = e.metaKey || e.ctrlKey;
      if (e.key === "Delete" || e.key === "Backspace") {
        if (!open.size) return false;
        session.remove();
        return true;
      }
      if (e.key === "Escape") {
        if (tool === "add" && draw.getModeState() === "drawing") return false;
        if (open.size) {
          closeAll();
          refresh();
          return true;
        }
        return false;
      }
      if (mod && e.key.toLowerCase() === "c" && open.size) return session.copy(), true;
      if (mod && e.key.toLowerCase() === "v" && clipboard) return session.paste(), true;
      return false;
    },
  };
  app.editing = session;
  refresh();
  return session;
}
