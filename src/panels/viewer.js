// The viewer's own controls over the map (core/viewer.js): the layers with a
// box each to show or hide them, and a way into rumb with the same map.
// Loaded only on a ?viewer=1 page.
import { appUrl } from "../core/viewer.js";
import { $, h } from "../ui/dom.js";

export function createViewer(app) {
  const { store } = app;
  const options = app.viewer;
  document.documentElement.classList.toggle("viewer-no-legend", !options.legend);
  const list = h("ul", { class: "viewer-layer-list" });
  const open = h("a", { class: "viewer-open", href: appUrl(location.href), target: "_blank", rel: "noopener", text: "Open in rumb ↗" });
  // The link carries the map as it is now (layers shown or hidden here included).
  open.addEventListener("click", async (e) => {
    e.preventDefault();
    const href = await link().catch(() => appUrl(location.href));
    window.open(href, "_blank", "noopener");
  });
  const box = h(
    "div",
    { id: "viewer-box", class: "viewer-box" },
    // Folded in a small frame, so the map keeps its room.
    options.layers && h("details", { class: "viewer-layers", open: innerWidth >= 600 && innerHeight >= 420 }, h("summary", { text: "Layers" }), list),
    open,
  );
  $("canvas-area").append(box);

  async function link() {
    const share = await app.loadShare();
    const text = await share.currentText();
    // The app's own address (the region kept) with this map in place of the old one.
    return appUrl(location.href).replace(/#.*$/, "") + "#state=" + text;
  }

  const nameOf = (id) => app.layerById(id)?.name || id;
  function render() {
    if (!options.layers) return;
    // Top of the map first, as rumb's Layers panel lists them.
    const entries = [...store.state.stack].reverse();
    list.replaceChildren(
      ...entries.map((e) =>
        h(
          "li",
          null,
          h(
            "label",
            null,
            h("input", { type: "checkbox", checked: e.visible !== false, dataset: { viewerLayer: e.id }, onchange: () => app.toggleLayer(e.id) }),
            h("span", { text: nameOf(e.id) }),
          ),
        ),
      ),
    );
  }
  store.subscribe((state, keys) => (keys.has("stack") || keys.has("layers")) && render());
  render();
  return { render, link };
}
