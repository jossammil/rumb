// Properties ▸ Symbology, QGIS-style: the color ramp picker (grouped ramps,
// reverse, unclassed, a custom ramp), the class table (each class's color,
// upper break, label, whether it is drawn and how many features it holds), a
// histogram with breaks to drag, the category table and legend number
// formats. The renderer and field selects are panels/style.js; colors are
// computed there (colorize) from the view settings this panel writes.
import { number } from "../catalog/format.js";
import {
  CATEGORY_SHOWN,
  MAX_CATEGORIES,
  OTHER_KEY,
  PALETTE_GROUPS,
  PALETTE_NAMES,
  paletteKind,
  QUALITATIVE_NAMES,
  QUALITATIVE_PALETTES,
  rampStops,
} from "../map/classify.js";
import { classText } from "../map/legend.js";
import { classCounts, histogramBins, roundBreak, setCategoryEdit, setClassEdit } from "../map/symbology.js";
import { $, fill, h, options, s } from "../ui/dom.js";

const BINS = 40;
const W = 300,
  H = 64;

export function createSymbology(app) {
  const set = (patch) => {
    app.store.set(patch);
    app.renderAll();
  };
  const state = () => app.state;

  // ---- Color ramps ----------------------------------------------------------

  /**
   * The ramp buttons, grouped, each previewing its colors (reversed when
   * Reverse is on). Built only while the picker is open: 37 ramps are a few
   * hundred elements no first map should wait for.
   */
  function renderButtons() {
    const st = state(),
      reverse = !!st.reverse;
    if (!$("ramp-picker").open) return $("palettes").replaceChildren();
    $("palettes").replaceChildren(
      ...PALETTE_GROUPS.map((g) =>
        h(
          "div",
          { class: "ramp-group" },
          h("small", { text: g.label }),
          h(
            "div",
            { class: "ramp-buttons" },
            g.names.map((name) =>
              h(
                "button",
                {
                  "aria-label": (PALETTE_NAMES[name] || name) + " palette",
                  title: (PALETTE_NAMES[name] || name) + (paletteKind(name) === "diverging" ? " (diverging)" : ""),
                  class: paletteKind(name),
                  "aria-pressed": String(st.palette === name),
                  "data-palette": name,
                  onclick: () => {
                    $("ramp-picker").open = false;
                    set({ palette: name, classEdits: withoutColors(st.classEdits) });
                  },
                },
                rampStops(name, { reverse }).map((c) => h("span", { style: { background: c } })),
              ),
            ),
          ),
        ),
      ),
    );
  }

  /** The picker's face and the ramp options; the buttons when the picker is open. */
  function renderRamps() {
    const st = state(),
      reverse = !!st.reverse;
    renderButtons();
    // The picker's face: the ramp in use, as the map draws it.
    const name = st.palette === "Custom" ? "Custom" : PALETTE_NAMES[st.palette] || st.palette;
    $("ramp-current").replaceChildren(
      h(
        "span",
        { class: "ramp-face", "aria-hidden": "true" },
        rampStops(st.palette, { custom: st.customRamp, reverse }).map((c) => h("span", { style: { background: c } })),
      ),
      h("span", { text: name + (reverse ? " (reversed)" : "") }),
    );
    $("ramp-current").setAttribute("aria-label", "Color ramp: " + name + (reverse ? ", reversed" : "") + ". Choose another");
    $("ramp-reverse").checked = reverse;
    $("ramp-continuous").checked = !!st.continuous;
    const custom = st.customRamp || [];
    if (custom.length >= 2) {
      $("custom-low").value = custom[0];
      $("custom-high").value = custom.at(-1);
      $("custom-use-mid").checked = custom.length === 3;
      if (custom.length === 3) $("custom-mid").value = custom[1];
    }
    $("custom-mid").disabled = !$("custom-use-mid").checked;
    $("custom-apply").setAttribute("aria-pressed", String(st.palette === "Custom"));
  }

  /** Class edits without their colors: a new ramp recolors every class. */
  function withoutColors(edits) {
    if (!edits) return null;
    const { colors, ...rest } = edits;
    return Object.keys(rest).length ? rest : null;
  }

  // ---- Class table ------------------------------------------------------------

  /** One graduated class row: drawn?, color, range (upper break editable), label, count. */
  function classRow(drawn, i, counts, items) {
    const st = state(),
      { cuts, colors } = drawn,
      n = colors.length;
    const upper = i < cuts.length ? cuts[i] : null;
    const lower = i > 0 ? cuts[i - 1] : null;
    const edits = st.classEdits;
    const edit = (key, value) => set({ classEdits: setClassEdit(state().classEdits, key, i, value) });
    const fmt = drawn.format;
    // An end class the data never reaches says so, rather than "35 – 31.7".
    const [min, max] = drawn.extents || [];
    const noneBelow = lower == null && upper != null && min >= upper,
      noneAbove = upper == null && lower != null && max < lower;
    const from = noneBelow ? "none below" : lower == null ? (drawn.extents ? fmt(min) : "") : fmt(lower);
    return h(
      "div",
      { class: "class-row", "data-class": i },
      h("input", {
        type: "checkbox",
        checked: !edits?.hidden?.[i],
        "aria-label": "Draw class " + (i + 1),
        onchange: (e) => edit("hidden", !e.target.checked),
      }),
      h("input", {
        type: "color",
        value: colors[i],
        "aria-label": "Color for class " + (i + 1),
        onchange: (e) => edit("colors", e.target.value),
      }),
      h(
        "span",
        { class: "class-range" },
        h("span", { text: noneAbove ? from + " or more (none)" : from }),
        !noneBelow && !noneAbove && "–",
        upper == null
          ? !noneAbove && h("span", { text: drawn.extents ? fmt(max) : "" })
          : h("input", {
              type: "text",
              inputmode: "decimal",
              value: String(Number(upper.toPrecision(6))),
              "aria-label": "Upper break of class " + (i + 1),
              onchange: (e) => {
                const v = Number(e.target.value);
                if (!Number.isFinite(v)) throw new Error("Type the break as a number, such as 25.");
                moveBreak(cuts, i, v);
              },
            }),
      ),
      h("input", {
        type: "text",
        class: "class-label",
        value: edits?.labels?.[i] || "",
        placeholder: items[i]?.auto || "",
        maxlength: 80,
        "aria-label": "Legend label for class " + (i + 1),
        onchange: (e) => edit("labels", e.target.value.trim() || null),
      }),
      h("small", { class: "class-count", text: number(counts[i] || 0, 0), title: (counts[i] || 0) + " of " + n + " classes' features" }),
    );
  }

  /** Breaks after moving break i to v: manual, sorted, class edits kept. */
  function moveBreak(cuts, i, v) {
    // The other breaks keep their place, without floating-point noise (14.939999999999998 → 14.94).
    const breaks = cuts.map((c) => Number(c.toPrecision(12)));
    breaks[i] = v;
    set({ classification: "manual", breaks: [...new Set(breaks)].sort((a, b) => a - b) });
  }

  function renderGraduated(drawn) {
    const el = $("class-table");
    if (drawn.continuous) {
      const [lo, hi] = drawn.extents;
      el.replaceChildren(
        h("p", { class: "subtle", text: "Unclassed: each value takes its own color from " + drawn.format(lo) + " to " + drawn.format(hi) + "." }),
      );
      return;
    }
    const counts = classCounts(drawn.data, drawn.cuts);
    // The text a label replaces, shown as its placeholder.
    const auto = drawn.colors.map((_, i) => (drawn.colors.length === 1 ? "All values" : classText(i, drawn.cuts, drawn.format, drawn.step)));
    const items = auto.map((a) => ({ auto: a }));
    fill(
      el,
      h(
        "div",
        { class: "class-head", "aria-hidden": "true" },
        h("span", { text: "" }),
        h("span", { text: "" }),
        h("span", { text: "Values" }),
        h("span", { text: "Legend" }),
        h("span", { text: "Count" }),
      ),
      ...drawn.colors.map((_, i) => classRow(drawn, i, counts, items)),
      state().classEdits &&
        h("button", { class: "plain-btn", id: "class-reset", text: "Reset class edits", onclick: () => set({ classEdits: null }) }),
    );
  }

  // ---- Histogram -------------------------------------------------------------

  function renderHistogram(drawn) {
    const el = $("histogram");
    const values = drawn.data.filter(Number.isFinite);
    el.hidden = !values.length || !drawn.extents;
    if (el.hidden) return el.replaceChildren();
    const [lo, hi] = drawn.extents,
      span = hi - lo || 1;
    const bins = histogramBins(values, BINS, lo, hi),
      top = Math.max(...bins, 1);
    const x = (v) => ((v - lo) / span) * W;
    const colorAt = (v) => {
      if (drawn.continuous) return null;
      let k = 0;
      while (k < drawn.cuts.length && v >= drawn.cuts[k]) k++;
      return drawn.colors[k];
    };
    const svg = s(
      "svg",
      { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: "none", role: "img", "aria-label": "Histogram of " + app.label(drawn.measure) },
      bins.map((c, i) => {
        const v0 = lo + (span * i) / BINS,
          mid = v0 + span / BINS / 2;
        const bh = (c / top) * (H - 6);
        return s("rect", {
          x: (i * W) / BINS + 0.5,
          y: H - bh,
          width: W / BINS - 1,
          height: bh,
          fill: colorAt(mid) || "var(--text2)",
          class: "bar",
        });
      }),
    );
    const handles = drawn.continuous
      ? []
      : drawn.cuts.map((cut, i) => {
          const line = s("line", { x1: x(cut), x2: x(cut), y1: 0, y2: H, class: "break" });
          const hit = s("rect", {
            x: x(cut) - 5,
            y: 0,
            width: 10,
            height: H,
            class: "break-hit",
            tabindex: "0",
            role: "slider",
            "aria-label": "Break " + (i + 1),
            "aria-valuemin": String(lo),
            "aria-valuemax": String(hi),
            "aria-valuenow": String(cut),
            "data-break": String(i),
          });
          let dragging = null;
          const valueAt = (e) => {
            const box = svg.getBoundingClientRect();
            const t = Math.min(1, Math.max(0, (e.clientX - box.left) / (box.width || 1)));
            return lo + t * span;
          };
          const show = (v) => {
            for (const a of [line, hit]) {
              a.setAttribute(a === line ? "x1" : "x", String(a === line ? x(v) : x(v) - 5));
              if (a === line) a.setAttribute("x2", String(x(v)));
            }
            tip.textContent = drawn.format(roundBreak(v, lo, hi));
          };
          hit.addEventListener("pointerdown", (e) => {
            e.preventDefault();
            hit.setPointerCapture(e.pointerId);
            dragging = cut;
          });
          hit.addEventListener("pointermove", (e) => {
            if (dragging == null) return;
            dragging = valueAt(e);
            show(dragging);
          });
          const end = (e) => {
            if (dragging == null) return;
            const v = roundBreak(dragging, lo, hi);
            dragging = null;
            hit.releasePointerCapture?.(e.pointerId);
            if (v !== cut) moveBreak(drawn.cuts, i, v);
          };
          hit.addEventListener("pointerup", end);
          hit.addEventListener("pointercancel", end);
          // Arrow keys move a break by a hundredth of the range (Shift: a tenth).
          hit.addEventListener("keydown", (e) => {
            const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
            if (!d) return;
            e.preventDefault();
            moveBreak(drawn.cuts, i, roundBreak(cut + (d * span) / (e.shiftKey ? 10 : 100), lo, hi));
          });
          return [line, hit];
        });
    svg.append(...handles.flat());
    const tip = h("span", { class: "histogram-tip" });
    el.replaceChildren(
      svg,
      h("div", { class: "legend-extents" }, h("span", { text: drawn.format(lo) }), tip, h("span", { text: drawn.format(hi) })),
    );
  }

  // ---- Categories --------------------------------------------------------------

  function renderCategories(drawn) {
    const st = state(),
      style = st.categoryStyle || {};
    $("category-palette").replaceChildren(...options(Object.keys(QUALITATIVE_PALETTES).map((k) => [k, QUALITATIVE_NAMES[k]]), style.palette || "OkabeIto"));
    const maxes = [CATEGORY_SHOWN, 12, 24, MAX_CATEGORIES];
    $("category-max").replaceChildren(
      ...options(maxes.map((m) => [String(m), m === MAX_CATEGORIES ? "Up to " + m : String(m)]), String(style.max || CATEGORY_SHOWN)),
    );
    const edit = (key, value, x) => set({ categoryStyle: setCategoryEdit(st.categoryStyle, key, value, x) });
    const rows = drawn.cats.items.map((it) => {
      const key = it.other ? OTHER_KEY : it.value;
      return h(
        "div",
        { class: "class-row category", "data-category": key },
        h("input", {
          type: "checkbox",
          checked: !it.hidden,
          "aria-label": "Draw " + it.value,
          onchange: (e) => edit("hidden", key, !e.target.checked),
        }),
        h("input", { type: "color", value: it.color, "aria-label": "Color for " + it.value, onchange: (e) => edit("colors", key, e.target.value) }),
        h("span", { class: "class-range", text: it.other ? "Other values" : it.value, title: it.value }),
        h("input", {
          type: "text",
          class: "class-label",
          value: style.labels?.[key] || "",
          placeholder: it.value,
          maxlength: 80,
          "aria-label": "Legend label for " + it.value,
          onchange: (e) => edit("labels", key, e.target.value.trim() || null),
        }),
        h(
          "span",
          { class: "class-tools" },
          h("small", { class: "class-count", text: number(it.count, 0) }),
          !it.other &&
            h("button", {
              class: "icon-btn",
              text: "→ Other",
              title: "Merge " + it.value + " into Other",
              "aria-label": "Merge " + it.value + " into Other",
              onclick: () => edit("other", key, true),
            }),
        ),
      );
    });
    const merged = style.other || [];
    fill(
      $("class-table"),
      ...rows,
      merged.length
        ? h(
            "p",
            { class: "subtle" },
            "In Other by choice: " + merged.join(", ") + " ",
            h("button", { class: "plain-btn", text: "Restore", onclick: () => set({ categoryStyle: { ...style, other: [] } }) }),
          )
        : null,
      (style.colors || style.labels || style.hidden?.length) &&
        h("button", {
          class: "plain-btn",
          id: "class-reset",
          text: "Reset category edits",
          onclick: () => set({ categoryStyle: { ...(style.palette && { palette: style.palette }), ...(style.max && { max: style.max }), ...(merged.length && { other: merged }) } }),
        }),
    );
  }

  // ---- Legend numbers -----------------------------------------------------------

  function renderFormat() {
    const f = state().legendFormat || {};
    $("format-decimals").value = f.decimals == null ? "" : String(f.decimals);
    $("format-separator").checked = f.separator !== false;
    $("format-ranges").checked = !!f.ranges;
    for (const k of ["prefix", "suffix"]) if (document.activeElement !== $("format-" + k)) $("format-" + k).value = f[k] || "";
  }
  const setFormat = (patch) => {
    const f = { decimals: null, separator: true, prefix: "", suffix: "", ...(state().legendFormat || {}), ...patch };
    const plain = f.decimals == null && f.separator && !f.prefix && !f.suffix && !f.ranges;
    set({ legendFormat: plain ? null : f });
  };

  // ---- Events ---------------------------------------------------------------------

  $("ramp-picker").addEventListener("toggle", renderButtons);
  $("ramp-reverse").addEventListener("change", (e) => set({ reverse: e.target.checked, classEdits: withoutColors(state().classEdits) }));
  $("ramp-continuous").addEventListener("change", (e) => set({ continuous: e.target.checked }));
  $("custom-use-mid").addEventListener("change", (e) => ($("custom-mid").disabled = !e.target.checked));
  $("custom-apply").addEventListener("click", () => {
    const stops = [$("custom-low").value, ...($("custom-use-mid").checked ? [$("custom-mid").value] : []), $("custom-high").value];
    set({ palette: "Custom", customRamp: stops, classEdits: withoutColors(state().classEdits) });
  });
  $("category-palette").addEventListener("change", (e) => {
    const { colors, ...rest } = state().categoryStyle || {};
    set({ categoryStyle: { ...rest, palette: e.target.value } });
  });
  $("category-max").addEventListener("change", (e) => set({ categoryStyle: { ...(state().categoryStyle || {}), max: Number(e.target.value) } }));
  $("format-decimals").addEventListener("change", (e) => setFormat({ decimals: e.target.value === "" ? null : Number(e.target.value) }));
  $("format-separator").addEventListener("change", (e) => setFormat({ separator: e.target.checked }));
  $("format-ranges").addEventListener("change", (e) => setFormat({ ranges: e.target.checked }));
  for (const k of ["prefix", "suffix"]) $("format-" + k).addEventListener("change", (e) => setFormat({ [k]: e.target.value }));

  /**
   * Fills the panel for the focus layer as just drawn (style.js colorize):
   * the class or category table, the histogram and the format. It runs after
   * the next paint, once for several draws, so the map is never kept waiting.
   */
  let pending = null,
    held = true,
    scheduled = false;
  function schedule() {
    if (scheduled || held || !pending) return;
    scheduled = true;
    // After the next paint: the frame that draws the map stays free of panel work.
    requestAnimationFrame(() =>
      setTimeout(() => {
        scheduled = false;
        const d = pending;
        pending = null;
        if (d) fillPanel(d);
      }, 0),
    );
  }
  function render(drawn) {
    pending = drawn;
    schedule();
  }
  /** The first map is drawn (main.js): the panel can fill from now on. */
  function ready() {
    held = false;
    schedule();
  }

  function fillPanel(drawn) {
    // Keep the keyboard where it was: a redraw rebuilds the rows.
    const active = document.activeElement;
    const within = active && ($("class-table").contains(active) || $("histogram").contains(active));
    const label = within ? active.getAttribute("aria-label") : null;
    const graduated = !!drawn.measure && !drawn.clustered && !drawn.rules && !drawn.cats;
    const categorized = !!drawn.cats && !drawn.clustered;
    renderRamps();
    renderFormat();
    $("category-row").hidden = !categorized;
    $("legend-format").hidden = !graduated;
    $("method-note").hidden = !(graduated && drawn.note);
    $("method-note").textContent = drawn.note || "";
    if (graduated) {
      renderGraduated(drawn);
      renderHistogram(drawn);
    } else {
      $("histogram").hidden = true;
      if (categorized) renderCategories(drawn);
      else $("class-table").replaceChildren();
    }
    if (label) document.querySelector(`#class-table [aria-label="${CSS.escape(label)}"], #histogram [aria-label="${CSS.escape(label)}"]`)?.focus();
  }

  return { render, ready };
}
