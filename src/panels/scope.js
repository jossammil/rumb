// Marks the panels a view-only layer (core/scope.js) turns off: the
// filter and the spatial analysis are made inert, under a note that says why
// and offers the counties, or the state at the map's center.
import { stateOf } from "../core/regions.js";
import { defaultCountySpec } from "../core/geo-layers.js";
import { layerScope } from "../core/scope.js";
import { $, h } from "../ui/dom.js";

const SECTIONS = ["sec-filter", "sec-analyze"];

export function renderScope(app) {
  const l = app.layer(),
    { viewOnly, reason, raster } = layerScope(l);
  const fallback =
    [...app.state.stack]
      .reverse()
      .map((e) => app.layerById(e.id))
      .find((x) => x && !layerScope(x).viewOnly && app.kindOf(x) === "polygon") || null;
  for (const id of SECTIONS) {
    const section = $(id);
    if (!section) continue;
    section.classList.toggle("view-only", viewOnly);
    section.querySelector(".scope-note")?.remove();
    for (const child of section.children) child.inert = viewOnly;
    if (!viewOnly) continue;
    section.prepend(
      h(
        "div",
        { class: "scope-note", "data-scope": id },
        h("p", { class: "subtle", text: reason }),
        h("button", {
          class: "plain-btn",
          "data-scope-action": "counties",
          text: fallback ? "Use " + fallback.name : app.catalog.geoCatalog ? "Add Counties" : "Use " + app.ref.name,
          onclick: () => {
            if (fallback) return app.focusLayer(fallback.id);
            return app.perform(null, async () => {
              const spec = app.catalog.geoCatalog && defaultCountySpec(await app.ws.geoCatalog().catch(() => null));
              if (spec) return app.addGeoLayer({ level: spec.geo.level, vars: spec.geo.vars });
              await app.ws.loadDisplay();
              app.focusLayer(app.ref.id);
            });
          },
        }),
        !raster && h("button", {
          class: "plain-btn",
          "data-scope-action": "state",
          text: "Open the state at the map's center",
          onclick: () => openStateAtCenter(app, l),
        }),
      ),
    );
  }
}

/** Reopens the app in the state under the map's center, at the same place. */
function openStateAtCenter(app, l) {
  const map = app.atlas.map;
  const hit = map.queryRenderedFeatures(map.project(map.getCenter()), { layers: ["lyr-" + l.id + "-fill"] })[0];
  const state = hit && stateOf(l.meta, hit.id);
  if (!state) return app.notify("Zoom in until tracts show at the map's center, then try again.");
  if (!app.hasRegion(state.id)) return app.notify(state.name + " is not available here.");
  const { center, zoom } = app.atlas.camera();
  app.openRegion(state.id, { extra: { at: [center[0].toFixed(5), center[1].toFixed(5), zoom.toFixed(2)].join(",") } });
}
