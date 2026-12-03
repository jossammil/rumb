// Layer Properties ▸ Symbology for a GeoTIFF layer: one band through a colour
// ramp, three bands as a colour picture, or a hillshade of an elevation band;
// how values stretch over the ramp; and whether it draws under the areas.
// Loaded the first time a raster's symbology shows.
import { number } from "../catalog/format.js";
import { normalizeStyle, RAMPS, STRETCHES, stretchRange } from "../raster/layers.js";
import { h, options } from "../ui/dom.js";

const MODE_LABELS = { single: "One band, coloured", rgb: "Colour picture (three bands)", hillshade: "Hillshade (elevation)" };

/** Draws the controls for layer `l` into `el`. */
export function renderRasterStyle(app, el, l) {
  const r = l.raster,
    style = r.style;
  const set = (patch) => {
    const layers = app.state.layers.map((x) =>
      x.id === l.id ? { ...x, raster: { ...x.raster, style: normalizeStyle({ ...x.raster.style, ...patch }, x.raster) } } : x,
    );
    app.store.set({ layers });
    app.renderAll();
  };
  const bandNames = Array.from({ length: r.bands }, (_, i) => [String(i), "Band " + (i + 1)]);
  const select = (id, label, list, value, onchange) => [
    h("label", { for: id, text: label }),
    h("select", { id, onchange: (e) => onchange(e.target.value) }, options(list, String(value))),
  ];
  const rows = [];
  const modes = Object.entries(MODE_LABELS)
    .filter(([m]) => m !== "rgb" || r.bands >= 3)
    .map(([m, label]) => [m, label]);
  rows.push(...select("raster-mode", "Draw as", modes, style.mode, (mode) => set({ mode })));
  if (style.mode === "rgb")
    ["Red", "Green", "Blue"].forEach((c, i) =>
      rows.push(
        ...select("raster-band-" + "rgb"[i], c, bandNames, style.bands[i], (v) => set({ bands: style.bands.map((b, j) => (j === i ? Number(v) : b)) })),
      ),
    );
  else rows.push(...select("raster-band", "Band", bandNames, style.band, (v) => set({ band: Number(v) })));
  if (style.mode === "single") {
    rows.push(
      h("label", { text: "Colours" }),
      h(
        "div",
        { class: "raster-ramps", role: "group", "aria-label": "Colour ramp" },
        Object.entries(RAMPS).map(([key, ramp]) =>
          h("button", {
            type: "button",
            class: "raster-ramp",
            title: ramp.label,
            "aria-label": ramp.label,
            "aria-pressed": String(style.ramp === key),
            "data-ramp": key,
            style: { background: `linear-gradient(90deg, ${(style.reverse ? [...ramp.stops].reverse() : ramp.stops).join(", ")})` },
            onclick: () => set({ ramp: key }),
          }),
        ),
      ),
      h("label", { for: "raster-reverse", text: "Reverse" }),
      h("input", { type: "checkbox", id: "raster-reverse", checked: !!style.reverse, onchange: (e) => set({ reverse: e.target.checked }) }),
    );
  }
  if (style.mode !== "hillshade") {
    const stretches = Object.entries(STRETCHES)
      .filter(([k]) => k !== "type" || /int/.test(r.dtype))
      .map(([k, label]) => [k, label]);
    rows.push(
      ...select("raster-stretch", "Stretch", stretches, style.stretch, (stretch) => {
        if (stretch !== "custom") return set({ stretch });
        const [min, max] = stretchRange(r, style.mode === "rgb" ? style.bands[0] : style.band, style);
        set({ stretch, min, max });
      }),
    );
    if (style.stretch === "custom") {
      const bound = (id, label, key) => [
        h("label", { for: id, text: label }),
        h("input", {
          type: "number",
          id,
          step: "any",
          value: String(style[key]),
          onchange: (e) => Number.isFinite(Number(e.target.value)) && e.target.value !== "" && set({ [key]: Number(e.target.value) }),
        }),
      ];
      rows.push(...bound("raster-min", "Low", "min"), ...bound("raster-max", "High", "max"));
    }
  } else {
    const range = (id, label, key, min, max, step) => [
      h("label", { for: id, text: label }),
      h("input", { type: "range", id, min, max, step, value: String(style[key]), onchange: (e) => set({ [key]: Number(e.target.value) }) }),
    ];
    rows.push(
      ...range("raster-azimuth", "Sun direction", "azimuth", 0, 360, 15),
      ...range("raster-altitude", "Sun height", "altitude", 5, 85, 5),
      ...range("raster-exaggeration", "Exaggeration", "exaggeration", 0.5, 10, 0.5),
    );
  }
  rows.push(
    h("label", { for: "raster-basemap", text: "Under the areas" }),
    h("input", { type: "checkbox", id: "raster-basemap", checked: !!style.basemap, onchange: (e) => set({ basemap: e.target.checked }) }),
  );
  // Heights in metres can lift the map (seen when it is tilted).
  if (style.mode !== "rgb") {
    rows.push(
      h("label", { for: "raster-terrain", text: "3D terrain" }),
      h("input", {
        type: "checkbox",
        id: "raster-terrain",
        checked: !!style.terrain,
        title: "Lift the map on this band's heights (metres); tilt the map to see it",
        onchange: (e) => {
          set({ terrain: e.target.checked });
          if (e.target.checked && !app.atlas.tilted()) app.runCommand("tilt");
        },
      }),
    );
    if (style.terrain)
      rows.push(
        h("label", { for: "raster-terrain-scale", text: "Height ×" }),
        h("input", { type: "range", id: "raster-terrain-scale", min: 0.5, max: 10, step: 0.5, value: String(style.terrainScale), onchange: (e) => set({ terrainScale: Number(e.target.value) }) }),
      );
  }
  const band = style.mode === "rgb" ? style.bands[0] : style.band;
  const st = r.stats[band] || {};
  const [lo, hi] = style.mode === "hillshade" ? [st.min, st.max] : stretchRange(r, band, style);
  el.replaceChildren(
    h("div", { class: "look-grid raster-style" }, rows),
    h("p", {
      class: "subtle",
      id: "raster-stats",
      text:
        "Band " + (band + 1) + ": " + number(st.min) + " to " + number(st.max) + ", mean " + number(st.mean) +
        (style.mode === "hillshade" ? "." : "; drawn from " + number(lo) + " to " + number(hi) + ".") +
        " From an overview of " + number(st.count) + " pixels.",
    }),
  );
}
