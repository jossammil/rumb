// Share links in the app: "Copy a share link" (U) packs the map into the
// link (core/share.js); opening a link with #state= puts that map on screen.
// The link carries only built-in data, never imported files or SQL.
import { decodeShare, encodeShare, generatedOf, geoLayersOf, readShare, shareFromHash, shareState, shareUrl, webLayersOf } from "../core/share.js";
import { migrateLegacyState } from "../core/geo-layers.js";
import { hostOf } from "../web/layers.js";
import { densityId } from "../core/derived.js";
import { defaults, normalizeState } from "../core/state.js";
import { palettes } from "../map/classify.js";
import { $, h } from "../ui/dom.js";

export function createShare(app) {
  const { store, ws, catalog } = app;
  // The reference layer, library layers, geo boundary layers, and generated/web layers can travel.
  const isShared = (id) => id === ws.ref.id || !!ws.meta(id) || store.state.layers.some((l) => l.id === id && (l.generated || l.web || l.geo));

  /** The current map as share text: { text, trimmed (what was cut to fit), local (whether some of it cannot travel) }. */
  async function current() {
    await ws.library().catch(() => null);
    const { state } = app;
    const data = shareState(state, { camera: app.atlas.camera(), isShared, reference: ws.ref.id });
    const { text, trimmed } = await encodeShare(data);
    const local = state.layers.some((l) => !l.generated && !l.web && !l.geo) || state.stack.some((e) => !isShared(e.id)) || !isShared(state.active);
    return { text, trimmed, local };
  }

  /** Makes a link for the current map and shows it, copying it when the browser allows. */
  async function copyLink() {
    const { state } = app;
    const { text, trimmed, local } = await current();
    const region = catalog.region.id === catalog.index.default ? undefined : catalog.region.id;
    const url = shareUrl(location, text, region);
    const me = app.tools.located?.lonlat;
    const fromMe =
      me && state.filter?.kind === "radius" && Math.abs(state.filter.center[0] - me[0]) < 1e-9 && Math.abs(state.filter.center[1] - me[1]) < 1e-9;
    const input = h("input", { id: "share-link", type: "text", readonly: true, value: url, "aria-label": "Share link" });
    let copied = false;
    try {
      await navigator.clipboard.writeText(url);
      copied = true;
    } catch {
      // No clipboard here (an insecure page, or permission refused): the dialog still shows the link.
    }
    $("dialog-content").replaceChildren(
      h(
        "div",
        { class: "dialog-body share" },
        h("h2", { text: "Share this map" }),
        h("p", {
          text: copied ? "The link is copied. Anyone who opens it sees this map." : "Copy this link. Anyone who opens it sees this map.",
        }),
        input,
        h("button", {
          class: "small-btn",
          id: "share-copy",
          text: "Copy",
          onclick: async () => {
            input.select();
            try {
              await navigator.clipboard.writeText(url);
              app.notify("Link copied.");
            } catch {
              document.execCommand?.("copy");
            }
          },
        }),
        h("p", {
          class: "subtle",
          text: "The link holds the view, the catalog layers and their looks, classes, the filter and the selection. Nothing is uploaded: the map travels in the part of the link after #, which browsers never send to a server.",
        }),
        local &&
          h("p", { class: "subtle", text: "Imported files, SQL and query layers stay on this device and are not in the link; save a project to pass them on." }),
        trimmed.length > 0 && h("p", { class: "subtle", text: "Shortened to fit: part of the " + trimmed.join(" and ") + " was left out." }),
        fromMe && h("p", { class: "warn", text: "The filter is centered on your location, so the link shows where you are." }),
      ),
    );
    $("dialog").showModal();
    input.select();
    if (copied) app.notify("Share link copied.");
  }

  /** Puts a shared map on screen; keeps this device's imported data and query layers. */
  async function open(text) {
    const data = await decodeShare(text);
    // A link for another region this build has reopens the app there.
    if (data.r && data.r !== catalog.region.id && app.hasRegion(data.r)) {
      app.openRegion(data.r, { hash: "state=" + text });
      return;
    }
    await ws.library().catch(() => null);
    const gc = catalog.geoCatalog ? await ws.geoCatalog().catch(() => null) : null;
    // Density surfaces in the link are rebuilt here from their specs.
    const specs = generatedOf(data),
      generatedIds = specs.map(densityId);
    // Web service layers come back from their addresses.
    const web = webLayersOf(data),
      webIds = web.map((l) => l.id);
    // Geo-catalog boundary layers come back from their level + variable specs.
    const geoSpecs = geoLayersOf(data),
      geoIds = geoSpecs.map((l) => l.id);
    const { state: rawPatch, camera, dropped } = readShare(data, {
      known: (id) => isShared(id) || generatedIds.includes(id) || webIds.includes(id) || geoIds.includes(id) || !!gc?.legacyMap?.[id],
      palettes: Object.keys(palettes),
      region: catalog.region.id,
    });
    // Legacy polygon ids in share links migrate cleanly to geo boundary layers when not in library.
    const skipIds = new Set([ws.ref.id, ...((await ws.library().catch(() => null))?.layers?.map((l) => l.id) || [])]);
    const reservedIds = [...ws.inputs.keys(), ...store.state.layers.flatMap((l) => l.editable ? [l.editable.table] : [])];
    const { state: patch } = migrateLegacyState(rawPatch, gc, { skipIds, reservedIds });
    const { comparisons: shared, layers: migratedLayers = [], ...rest } = patch;
    const now = store.state;
    const generated = [];
    for (const spec of specs) generated.push(await app.generateDensity(spec));
    const hydratedGeo = [];
    for (const gl of [...geoSpecs, ...migratedLayers.filter((l) => l.geo)]) {
      hydratedGeo.push(await ws.hydrateGeoLayer(gl));
    }
    const hydratedGeoIds = hydratedGeo.map((l) => l.id);
    const next = normalizeState(
      {
        ...defaults(catalog),
        layers: [
          ...now.layers.filter((l) => !generatedIds.includes(l.id) && !webIds.includes(l.id) && !hydratedGeoIds.includes(l.id)),
          ...generated,
          ...web,
          ...hydratedGeo,
        ],
        sql: now.sql,
        comparisons: { ...now.comparisons, ...(shared && { [ws.ref.id]: shared.__reference }) },
        ...rest,
      },
      catalog,
      (id) => !!ws.meta(id),
    );
    app.analysis.cancel();
    store.replace(next);
    await app.loadStack();
    await ws.syncGeoViews(next.layers);
    await app.ensureTables();
    await app.ensureDerived();
    // A measure the layer does not have falls back to its first one.
    const fields = app.fieldList(app.layer());
    if (store.state.measure && !fields.includes(store.state.measure)) store.set({ measure: fields[0] || "" });
    app.filter.drawShape();
    app.renderAll();
    app.setView(store.state.view, true);
    if (camera) app.atlas.map.jumpTo(camera);
    // The app takes the map out of its address once open; a viewer keeps it, so a reload shows the same map.
    if (!app.viewer) history.replaceState(null, "", location.pathname + location.search);
    const hosts = [...new Set(web.map((l) => hostOf(l.web)))];
    app.notify(
      "Opened a shared map." +
        (hosts.length ? " It shows layers from " + hosts.join(", ") + ", which this browser asks for directly." : "") +
        (dropped.length ? " Not available here: " + dropped.join(", ") + "." : ""),
    );
  }

  /** Opens the map in the page's address, if there is one. */
  async function fromAddress() {
    const text = shareFromHash(location.hash);
    if (text) await app.perform(null, () => open(text));
  }
  return { copyLink, open, fromAddress, current, currentText: async () => (await current()).text };
}
