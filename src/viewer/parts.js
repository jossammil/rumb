// Shared map-viewer DOM parts (popups and legend sections) used by both
// web map packages (src/viewer/viewer.js) and exported stories
// (src/story/map-stage.js).
import { featureTitle, popupRows } from "../catalog/popup.js";
import { sizeLegend } from "../map/legend.js";
import { h } from "../ui/dom.js";

/** A feature's popup body for a layer in a package or exported story. */
export function popupContent(layer, props, id) {
  const { labelField, subtitle, meta, config } = layer.popup;
  const rows = popupRows(meta, props, { skip: [labelField], config });
  return h(
    "div",
    { class: "popup" },
    h("h3", { text: featureTitle(props, props.__rumb_id ?? id, labelField) }),
    h("p", { class: "subtle", text: subtitle || layer.name }),
    rows.length > 0 &&
      h(
        "dl",
        null,
        rows.map((r) => [h("dt", { text: r.label }), h("dd", null, r.href ? h("a", { href: r.href, target: "_blank", rel: "noopener", text: r.text }) : r.text)]),
      ),
  );
}

/** A layer's legend as rumb's legend specs describe it (panels/style.js legendSpecs). */
export function legendSection(spec) {
  const swatch = (item) =>
    item.src
      ? h("img", { src: item.src, alt: "", width: 16, height: 16 })
      : h("span", { class: "swatch " + (spec.kind || "polygon"), style: { "--c": item.color } });
  return h(
    "section",
    { dataset: { legend: spec.id } },
    h("h2", { text: spec.name }),
    spec.title && h("p", { class: "subtle", text: spec.title }),
    spec.ramp && h("div", { class: "ramp", style: { background: "linear-gradient(to right, " + spec.ramp.join(", ") + ")" } }),
    spec.items?.length > 0 && h("ul", null, spec.items.map((item) => h("li", null, swatch(item), h("span", { text: item.text || "" })))),
    spec.more > 0 && h("p", { class: "subtle", text: "and " + spec.more + " more" }),
    spec.sizes?.items.length > 0 && sizeLegend(spec.sizes),
  );
}
