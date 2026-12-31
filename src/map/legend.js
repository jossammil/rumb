// The map legend, used by the map view and by Compare: either a ramp with its
// extents and class breaks, or a list of categories.
import { number } from "../catalog/format.js";
import { h, s } from "../ui/dom.js";
import { nestedCircles } from "./proportional.js";

/**
 * Class i's text: "< 10", "10–<20", "≥ 40". With `step` (symbology.js
 * rangeStep), each class ends one step below the next one's start instead:
 * "Under 10", "10 to 19.9", "40 or more".
 */
export function classText(i, cuts, fmt, step = null) {
  if (!cuts.length) return "All values";
  const last = i === cuts.length;
  if (step == null) return i === 0 ? "< " + fmt(cuts[0]) : last ? "≥ " + fmt(cuts.at(-1)) : fmt(cuts[i - 1]) + "–<" + fmt(cuts[i]);
  if (i === 0) return "Under " + fmt(cuts[0]);
  if (last) return fmt(cuts.at(-1)) + " or more";
  const from = fmt(cuts[i - 1]);
  // Rounded first, so a break of 14.94 shown as 14.9 ends the class before it at 14.8.
  const end = Math.round(cuts[i] / step) * step - step;
  return end > cuts[i - 1] ? from + " to " + fmt(Number(end.toPrecision(12))) : from;
}

/**
 * Legend entries for classed colors: "< 10", "10–<20", …, "≥ 40", then
 * Unavailable. Options: `format` (a number formatter, symbology.js
 * legendNumber), `step` (classText), `labels` (the reader's text by class)
 * and `hidden` (classes not drawn, marked hidden: true).
 */
export function classItems(colors, cuts, na, { format, step, labels, hidden } = {}) {
  const fmt = format || ((v) => number(v, 2));
  return colors
    .map((color, i) => ({
      color,
      text: labels?.[i] || (colors.length === 1 ? "All values" : classText(i, cuts, fmt, step)),
      ...(hidden?.[i] && { hidden: true }),
    }))
    .concat({ color: na, text: "Unavailable", missing: true });
}

const chip = (color) => h("i", { class: "chip", style: { background: color } });

/**
 * Renders into el. kind "ramp": { title, items, extents: [lo, hi] | null, unit,
 * missing: count | null, note (a line under it), breaks (false: no class breaks) }.
 * kind "categories": { title, items }.
 * `action` adds a button under the legend: { label, run }.
 */
export function renderLegend(el, { kind, title, items, extents, unit = "", missing, missingNote, hatched, note, breaks = true, gradient, format, action }) {
  const shown = items.filter((x) => !x.missing);
  const parts = [h("div", { class: "legend-title", text: title })];
  if (kind === "categories") {
    parts.push(
      h(
        "div",
        { class: "legend-cats" },
        items.map((x) => h("span", null, chip(x.color), x.text)),
      ),
    );
  } else {
    // Unclassed colors draw as one gradient; classes as blocks.
    parts.push(
      gradient
        ? h("div", { class: "legend-bar gradient", style: { background: "linear-gradient(to right, " + gradient.join(", ") + ")" } })
        : h(
            "div",
            { class: "legend-bar" },
            shown.map((x) => h("i", { title: x.text, style: { background: x.color } })),
          ),
    );
    const end = (v) => (format ? format(v) : number(v) + unit);
    if (extents)
      parts.push(
        h(
          "div",
          { class: "legend-extents" },
          h("span", { text: end(extents[0]) }),
          h("span", { text: end(extents[1]) }),
        ),
      );
    const na = items.find((x) => x.missing);
    if (missing != null && na)
      parts.push(
        h(
          "div",
          { class: "legend-note" },
          chip(na.color),
          number(missing) + " unavailable" + (missingNote ? " (" + missingNote + ")" : ""),
        ),
      );
    // Hatched features: estimates too uncertain to read closely.
    if (hatched)
      parts.push(
        h(
          "div",
          { class: "legend-note", "data-hatched": hatched.count },
          h("span", { class: "legend-hatch" }),
          number(hatched.count) + " hatched: " + hatched.note,
        ),
      );
    if (note) parts.push(h("div", { class: "legend-note", text: note }));
    if (breaks && !gradient && shown.length > 1)
      parts.push(
        h(
          "details",
          { class: "breaks" },
          h("summary", { text: "Class breaks" }),
          shown.map((x) => h("div", null, chip(x.color), x.text)),
        ),
      );
  }
  if (action)
    parts.push(h("button", { class: "plain-btn", text: action.label, onclick: action.run }));
  el.replaceChildren(...parts);
}

/**
 * Proportional symbols' legend: nested circles with their values,
 * { title, color, items: [{ radius, text }] } (map/proportional.js).
 */
export function sizeLegend({ title, color, items }) {
  const { width, height, circles } = nestedCircles(items);
  const w = width + 8 + 7 * Math.max(...items.map((x) => x.text.length));
  return h(
    "div",
    { class: "legend-sizes", dataset: { sizes: items.length } },
    title && h("div", { class: "legend-note", text: "Size: " + title }),
    s(
      "svg",
      { width: w, height, viewBox: `0 0 ${w} ${height}`, role: "img", "aria-label": "Sizes: " + items.map((x) => x.text).join(", ") },
      circles.map((c, i) => [
        s("circle", { cx: c.cx, cy: c.cy, r: c.r, fill: color || "none", "fill-opacity": 0.3, stroke: "currentColor", "stroke-width": 1 }),
        s("polyline", { points: `${c.cx},${c.top} ${c.cx + 4},${c.y} ${c.x2 - 2},${c.y}`, fill: "none", stroke: "currentColor", "stroke-opacity": 0.5 }),
        s("text", { x: c.x2, y: c.y + 4, "font-size": 11, fill: "currentColor", text: items[i].text }),
      ]),
    ),
  );
}

/** A small symbol for a layer kind: a dot, a bar or a square in the given colors. */
export function kindSymbol(kind, colors) {
  return h(
    "span",
    { class: "legend-symbol " + kind },
    colors.slice(0, 5).map((c) => h("i", { style: { background: c } })),
  );
}

/**
 * Adds the other shown layers under a legend, one compact row each:
 * [{ name, kind, colors, note }], top of the stack first.
 */
export function renderOthers(el, sections) {
  if (!sections.length) return;
  el.append(
    h(
      "div",
      { class: "legend-others" },
      sections.map((x) =>
        h(
          "div",
          { class: "legend-other" },
          kindSymbol(x.kind, x.colors),
          h("span", { text: x.name }),
          x.note && h("small", { text: x.note }),
        ),
      ),
    ),
  );
}
