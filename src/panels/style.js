// Map style: the measure, classification and palette controls, and drawing
// every stacked layer's colors (each from its own view settings) and the focus
// layer's legend.
import { number } from "../catalog/format.js";
import { gapNotes } from "../catalog/gaps.js";
import { featureId } from "../core/features.js";
import { layerCredit } from "../core/geo-layers.js";
import { layerViewDefaults } from "../core/state.js";
import { isShown } from "../core/stack.js";
import { neutralColors } from "../map/basemap-style.js";
import { CAP_NAMES, CAPS, DASH_NAMES } from "../map/layer-specs.js";
import { SHAPE_NAMES, SHAPES } from "../map/shapes.js";
import {
  categories,
  CATEGORY_SHOWN,
  categoryFields,
  classify,
  classOf,
  continuousColor,
  MAX_CLASSES,
  methodNote,
  METHODS,
  ramp,
  UNIFORM_COLOR,
} from "../map/classify.js";
import { legendNumber, rangeStep } from "../map/symbology.js";
import { SIZE_DEFAULTS, SIZE_SCALE_NAMES, sizeLegend as sizeSteps, sizer, sizeSettings, symbolPoint } from "../map/proportional.js";
import { mapColors } from "../map/basemap-style.js";
import { classItems, renderLegend, renderOthers, sizeLegend } from "../map/legend.js";
import { HEX_MILES } from "../map/hexbin.js";
import { describeRule, ruleOf } from "../map/rules.js";
import { fillLegends } from "./layers.js";
import { COLUMN_HEIGHT, HEAT_RADIUS, isExtruded, lineLook, pointLook, renderOf } from "../map/point-looks.js";
import { methodOf } from "../stats/methods.js";
import { poolOf } from "../stats/pool.js";
import { acsReliability, UNSTABLE_EVENTS } from "../stats/rates.js";
import { $, fill, h, options } from "../ui/dom.js";
import { rasterLegend } from "../raster/layers.js";

export function createStyle(app) {
  let items = [],
    others = [],
    focusSizes = null,
    lastCuts = [],
    lookTitle = null,
    wasTall = false;
  /** Each layer's features as last drawn (with __rumb_color and __rumb_class), for exports. */
  const lastDrawn = new Map();
  /** Per-layer draw cache: skips colorize/setData/deck when nothing affecting this layer changed. */
  const drawCache = new Map();
  let valuesCollection = null;
  let lastNeutralKey = "";
  const viewKeyOf = (v) =>
    JSON.stringify([
      v.measure,
      v.category,
      v.symbolRules,
      v.palette,
      v.classification,
      v.count,
      v.breaks,
      v.reverse,
      v.customRamp,
      v.continuous,
      v.classEdits,
      v.categoryStyle,
      v.legendFormat,
      v.mode,
    ]);
  /** Each stacked layer's legend as last drawn (rowLegend), by id. */
  let rowLegends = new Map();
  /** Features of the active layer by ID, as last drawn. */
  const values = new Map();

  /** Text fields to color by: the catalog's type and place fields first. */
  function categoryChoices(l) {
    const found = categoryFields(l.collection.features);
    const first = [l.meta?.typeField, l.meta?.placeField].filter((f) => f && found.includes(f));
    return [...first, ...found.filter((f) => !first.includes(f))];
  }
  /** Fields a layer can be labeled with: its popup fields, else its text and number fields. */
  function labelChoices(l) {
    if (l.meta?.popupFields) return [l.meta.labelField, ...l.meta.popupFields].filter((f, i, a) => f && a.indexOf(f) === i);
    const props = l.collection.features[0]?.properties || {};
    return Object.keys(props).filter((k) => !k.startsWith("__") && ["string", "number"].includes(typeof props[k]));
  }

  /**
   * The renderer a view uses: single, categorized, graduated, proportional or
   * rules (QGIS's names). Proportional is a single color sized by a field (look.sizeField).
   */
  const rendererOf = (view, look = null) =>
    view.symbolRules ? "rules" : view.category ? "categorized" : view.measure ? "graduated" : look?.sizeField ? "proportional" : "single";
  /** Layers whose features can be sized by a field: points and areas drawn from GeoJSON. */
  const sizable = (l, kind) => !l.meta?.tiled && (kind === "polygon" || kind === "mixed" || (kind === "point" && renderOf(app.state.stack.find((e) => e.id === l.id)?.style || {}, kind) === "points"));

  function renderControls(fields) {
    const { state } = app;
    const l = app.layer(),
      kind = app.kindOf(l);
    const cats = categoryChoices(l);
    const look = state.stack.find((e) => e.id === l.id)?.style;
    const renderer = rendererOf(state, look);
    const rendererSelect = $("renderer");
    rendererSelect.value = renderer;
    for (const o of rendererSelect.options)
      o.disabled =
        (o.value === "graduated" && !fields.length) ||
        (o.value === "categorized" && !cats.length) ||
        (o.value === "proportional" && (!fields.length || !sizable(l, kind)));
    rendererSelect.options[0].textContent = fields.length || cats.length ? "Single symbol" : "Uniform style";
    // The value select lists what the renderer can use: numbers to grade, fields to categorize.
    const measure = $("measure");
    if (renderer === "graduated")
      measure.replaceChildren(
        ...app.fieldGroups(l).map((g) => h("optgroup", { label: g.label }, options(g.fields.map((f) => [f, app.label(f)])))),
      );
    else if (renderer === "categorized")
      measure.replaceChildren(...options(cats.map((f) => ["category:" + f, app.label(f)])));
    else if (renderer === "proportional") measure.replaceChildren(...options(fields.map((f) => ["size:" + f, app.label(f)])));
    else measure.replaceChildren();
    measure.value =
      renderer === "categorized" ? "category:" + state.category : renderer === "graduated" ? state.measure : renderer === "proportional" ? "size:" + look.sizeField : "";
    $("field-row").hidden = renderer === "single" || renderer === "rules";
    const addVarBtn = $("style-add-var");
    if (addVarBtn) addVarBtn.hidden = !l?.geo;
    // Polygon layers can count the map's point layers in each area.
    const entry = state.stack.find((e) => e.id === l.id);
    const pointsShown = state.stack.some((e) => isShown(e, state.groups) && e.id !== l.id && app.kindOf(app.layerById(e.id)) === "point");
    $("count-points").hidden = kind === "point" || (!pointsShown && !entry?.counts?.length);
    $("count-points").textContent = entry?.counts?.length
      ? "Stop counting " + (l.countedFrom || []).join(", ")
      : "Count points in each area";
    const classed = renderer === "graduated";
    $("classes-row").hidden = $("palette-row").hidden = !classed;
    // Rates with counts can be smoothed; polygons can hatch unreliable estimates.
    $("smooth-rate").hidden = !app.fieldList(l).some((f) => poolOf(app.fieldMeta(l, f))?.denominator);
    $("hatch-row").hidden = kind !== "polygon" && kind !== "mixed";
    $("access-tool").hidden = kind !== "polygon";
    $("density-tool").hidden = kind !== "point";
    // Flows come from an imported origin–destination table.
    $("flows-tool").hidden = !app.ws.inputs.size;
    $("look-hatch").checked = !!entry?.style?.hatch;
    renderLook(l, kind);
    renderStyles();
    $("classification").replaceChildren(...options(Object.entries(METHODS), state.classification));
    $("class-count").replaceChildren(
      ...options(Array.from({ length: MAX_CLASSES - 1 }, (_, i) => [String(i + 2), String(i + 2)]), String(state.count)),
    );
    // Manual breaks and unclassed colors set the classes themselves.
    $("class-count").disabled = state.classification === "manual" || !!state.continuous;
    $("classification").disabled = !!state.continuous;
    $("manual-row").hidden = !classed || state.classification !== "manual" || !!state.continuous;
    if (document.activeElement !== $("manual-breaks")) $("manual-breaks").value = (state.breaks || []).join(", ");
  }

  /** The project's saved styles, each to apply or delete; paste waits for a copy. */
  function renderStyles() {
    const { state } = app;
    $("style-paste").disabled = !app.styleClipboard;
    const list = state.styles || [];
    fill(
      $("style-list"),
      list.length
        ? list.map((x) =>
            h(
              "li",
              { dataset: { style: x.name } },
              h("button", { class: "plain-btn", type: "button", text: x.name, title: "Style the current layer like this", onclick: () => app.applyStyle(x.style) }),
              h("button", {
                class: "iconbtn",
                type: "button",
                text: "×",
                "aria-label": "Delete the saved style " + x.name,
                onclick: () => {
                  app.store.set({ styles: list.filter((y) => y !== x) });
                  app.renderAll();
                },
              }),
            ),
          )
        : h("li", { class: "subtle", text: "No saved styles yet. Saved styles stay with the project." }),
    );
  }

  /** The look controls, filled from the focus layer's stack entry. */
  function renderLook(l, kind) {
    const { state } = app;
    const entry = state.stack.find((e) => e.id === l.id) || {},
      look = entry.style || {};
    const single = !state.measure && !state.category && !state.symbolRules;
    const render = renderOf(look, kind);
    // "dots": drawn as points (a point layer's own look, or a mixed layer's points).
    const binned = render === "hexbin" || render === "heatmap";
    const shows = (w) =>
      w === "single"
        ? single && !binned
        : w === "dots"
          ? kind === "mixed" || (kind === "point" && render === "points")
          : w === "render"
            ? kind === "point" || kind === "line"
            : w === "hexbin" || w === "heatmap"
              ? render === w
              : w === "columns"
                ? render === "hexbin" && !!look.extrude
                : w === "rotate"
                  ? shows("dots") && !!look.shape && look.shape !== "circle"
                  : w === "sizeby" || w === "sized"
                  ? sizable(l, kind) && app.fieldList(l).length > 0 && (w === "sizeby" || !!look.sizeField)
                  : w === "lines"
                    ? kind === "mixed" || (kind === "line" && render !== "arcs")
                    : w === kind || (kind === "mixed" && w !== "point");
    for (const el of document.querySelectorAll("#sec-style [data-look]")) el.hidden = !el.dataset.look.split(" ").some(shows);
    // Points can be hexagons or a heatmap; lines (flows) can be arcs.
    $("look-render").replaceChildren(
      ...options(
        kind === "line"
          ? [["lines", "Lines"], ["arcs", "Arcs"]]
          : [["points", "Points"], ["hexbin", "Hexagons"], ["heatmap", "Heatmap"]],
        render,
      ),
    );
    $("look-hex").value = String(look.hexMiles ?? HEX_MILES.default);
    $("look-extrude").checked = !!look.extrude;
    $("look-height").value = String(look.height ?? COLUMN_HEIGHT.default);
    $("look-heat").value = String(look.heatRadius ?? HEAT_RADIUS.default);
    $("look-color").value = uniformOf(l);
    $("look-opacity").value = String(look.opacity ?? (kind === "point" || kind === "raster" ? 1 : 0.94));
    $("look-size").value = String(look.size ?? (kind === "line" ? 3 : 5));
    $("look-shape").replaceChildren(...options(SHAPES.map((s) => [s, SHAPE_NAMES[s]]), look.shape || "circle"));
    $("look-rotation").value = String(look.rotation ?? 0);
    $("look-outline").value = String(look.outline ?? (kind === "point" ? 1 : 0.75));
    $("look-outline-color").value = look.outlineColor || (kind === "point" ? mapColors().pointStroke : mapColors().outline);
    $("look-outline-opacity").value = String(look.outlineOpacity ?? (look.outline == null ? 0.68 : 0.9));
    $("look-dash").replaceChildren(...options(Object.entries(DASH_NAMES), look.dash || "solid"));
    $("look-cap").replaceChildren(...options(CAPS.map((c) => [c, CAP_NAMES[c]]), look.cap || "round"));
    $("look-size-field").replaceChildren(
      ...options([["", "Nothing (one size)"], ...app.fieldList(l).map((f) => [f, app.label(f, l)])], look.sizeField || ""),
    );
    $("look-size-min").value = String(look.sizeMin ?? SIZE_DEFAULTS.sizeMin);
    $("look-size-max").value = String(look.sizeMax ?? SIZE_DEFAULTS.sizeMax);
    $("look-size-scale").replaceChildren(...options(Object.entries(SIZE_SCALE_NAMES), look.sizeScale || SIZE_DEFAULTS.sizeScale));
    $("look-label").replaceChildren(
      ...options([["", "No labels"], ...labelChoices(l).map((f) => [f, app.label(f)])], entry.label || ""),
    );
  }

  /** A layer's view settings: the state for the focus layer, else what it remembered. */
  function viewOf(l) {
    const { state } = app;
    if (l.id === state.active) return state;
    return (
      state.layerViews[l.id] ||
      layerViewDefaults(app.catalog, l.preferredMeasure || app.fieldList(l)[0] || "")
    );
  }

  /** A layer's single color: the reader's choice, else the catalog's, else the default. */
  const uniformOf = (l) =>
    app.state.stack.find((e) => e.id === l.id)?.style?.color || l.meta?.style?.color || UNIFORM_COLOR;

  /**
   * Whether a feature's estimate of a measure is unreliable, or null when
   * the measure has no rule: an ACS estimate whose coefficient of variation is
   * over 40%, a count rate on fewer than 20 events (NCHS), or a value its
   * source flags as unreliable. Model-based and smoothed values have none.
   */
  function reliabilityRule(l, measure) {
    const info = app.fieldMeta(l, measure);
    if (!info || info.modelBased || info.smoothed) return null;
    if (info.moe) {
      const level = info.confidence || app.ref.moeLevel || 90;
      return { note: "ACS margin of error over 40% of the estimate", test: (p) => acsReliability(p[measure], p[info.moe], level) === "low" };
    }
    const pool = poolOf(info);
    if (pool?.kind !== "ratio" || !pool.denominator) return null;
    return {
      note: "fewer than " + UNSTABLE_EVENTS + " events" + (pool.flag ? ", or flagged by the source" : ""),
      test: (p) =>
        (pool.flag && p[pool.flag] === 1) || (Number.isFinite(p[pool.numerator]) && p[pool.numerator] < UNSTABLE_EVENTS),
    };
  }

  /** One layer's features with __rumb_id and __rumb_color, and how they were classed. */
  function colorize(l, view) {
    const features = l.collection.features,
      rules = view.symbolRules?.length ? view.symbolRules : null,
      category = rules ? null : view.category,
      measure = category || rules ? "" : view.measure;
    // Values a source suppressed (flag 2) read as unavailable, and the legend says so.
    const flag = measure ? poolOf(app.fieldMeta(l, measure))?.flag : null;
    const isSuppressed = (f) => !!flag && f.properties?.[flag] === 2;
    const data = features.map((f) => (isSuppressed(f) ? null : f.properties?.[measure]));
    const suppressed = flag ? features.filter(isSuppressed).length : 0;
    const gaps = measure ? gapNotes(l.meta, features, data) : [];
    const rampOpts = { reverse: !!view.reverse, custom: view.customRamp };
    const valid = measure ? data.filter(Number.isFinite) : [];
    const extents = valid.length ? valid.reduce(([lo, hi], v) => [Math.min(lo, v), Math.max(hi, v)], [Infinity, -Infinity]) : null;
    // Unclassed: every value its own color along the ramp, so there are no breaks.
    const continuous = !!view.continuous && !!measure && !!extents;
    const cuts = measure && !continuous ? classify(data, view.count, view.classification, { breaks: view.breaks }) : [];
    const edits = view.classEdits;
    const colors = ramp(view.palette, cuts.length + 1, rampOpts).map((c, i) => edits?.colors?.[i] || c);
    const colorAt = continuous ? continuousColor(view.palette, extents[0], extents[1], rampOpts) : null;
    const gradient = continuous ? ramp(view.palette, 12, rampOpts) : null;
    const format = legendNumber(view.legendFormat);
    const cs = view.categoryStyle || {};
    const cats = category
      ? categories(
          features.map((f) => f.properties?.[category]),
          { max: cs.max ?? CATEGORY_SHOWN, palette: cs.palette, colors: cs.colors, labels: cs.labels, hidden: cs.hidden, other: cs.other },
        )
      : null;
    const clustered = view.mode === "cluster" && view.result;
    const method = methodOf(view.result),
      classes = method.classes(view.result);
    const { na, ns } = neutralColors();
    const clusterColor = (key) => (key === "NS" ? ns : key === "NA" ? na : classes[key]?.[1] ?? na);
    const uniform = uniformOf(l);
    const look = app.state.stack.find((e) => e.id === l.id)?.style;
    const hatching = !!look?.hatch && !!measure;
    // Proportional symbols: a number field sets each feature's size.
    const sizing = sizeSettings(look);
    const sizeData = sizing ? features.map((f) => f.properties?.[sizing.field]) : null;
    const sizes = sizing ? sizer(sizeData, sizing) : null;
    const rule = hatching ? reliabilityRule(l, measure) : null;
    let unreliable = 0;
    const annotated = features.map((f, i) => {
      const id = featureId(f),
        v = data[i];
      const hit = rules ? ruleOf(rules, f.properties) : -1;
      const cls = clustered
        ? method.classOf(view.result.byId[id])
        : rules
          ? (hit < 0 ? null : hit)
          : cats
          ? f.properties?.[category] ?? null
          : measure && Number.isFinite(v)
            ? classOf(v, cuts) + 1
            : null;
      let color = rules
        ? hit < 0
          ? na
          : rules[hit].color
        : cats
        ? cats.colorOf(f.properties?.[category]) || na
        : !measure
          ? uniform
          : !Number.isFinite(v)
            ? na
            : continuous
              ? colorAt(v)
              : colors[classOf(v, cuts)];
      if (clustered) color = clusterColor(method.classOf(view.result.byId[id]));
      // Classes and categories the reader unticked are not drawn.
      const hidden =
        !clustered &&
        !rules &&
        (cats ? cats.hiddenOf(f.properties?.[category]) : !!measure && !continuous && Number.isFinite(v) && !!edits?.hidden?.[classOf(v, cuts)]);
      const flagged = !!rule && Number.isFinite(v) && rule.test(f.properties || {});
      // A rule's own size wins over a size field.
      const size = (rules && hit >= 0 ? rules[hit].size : undefined) ?? (sizes ? sizes.size(sizeData[i]) : null);
      if (flagged) unreliable++;
      return {
        ...f,
        properties: {
          ...f.properties,
          __rumb_id: id,
          __rumb_color: color,
          __rumb_class: cls,
          __rumb_unreliable: flagged,
          ...(hidden && { __rumb_hidden: true }),
          ...(size != null && { __rumb_size: size }),
        },
      };
    });
    return {
      annotated,
      rules,
      unmatched: rules ? annotated.filter((f) => f.properties.__rumb_class == null).length : 0,
      category,
      data,
      cuts,
      colors,
      cats,
      measure,
      continuous,
      gradient,
      extents,
      format,
      step: view.legendFormat?.ranges ? rangeStep(cuts.concat(valid), view.legendFormat) : null,
      edits,
      note: measure && !continuous ? methodNote(data, view.classification) : null,
      clustered,
      clusterColor,
      method,
      classes,
      uniform,
      na,
      suppressed,
      gaps,
      hatched: rule ? { count: unreliable, note: rule.note } : null,
      sized: sizes
        ? {
            title: app.label(sizing.field, l),
            color: !measure && !category && !rules && !clustered ? uniform : null,
            items: sizeSteps(sizes).map((x) => ({ ...x, text: number(x.value) })),
          }
        : null,
    };
  }

  /** Where each area's circle goes, kept with its geometry. */
  const symbolPoints = new WeakMap();
  /** Centre points for a sized polygon layer's features, carrying their color, size and fading. */
  function centrePoints(features) {
    const out = [];
    for (const f of features) {
      const p = f.properties;
      if (p.__rumb_size == null || !f.geometry) continue;
      if (!symbolPoints.has(f.geometry)) symbolPoints.set(f.geometry, symbolPoint(f.geometry));
      const at = symbolPoints.get(f.geometry);
      if (!at) continue;
      out.push({
        type: "Feature",
        geometry: { type: "Point", coordinates: at },
        properties: {
          __rumb_id: p.__rumb_id,
          __rumb_color: p.__rumb_color,
          __rumb_size: p.__rumb_size,
          __rumb_centroid: true,
          ...(p.__rumb_out && { __rumb_out: true }),
        },
      });
    }
    return out;
  }

  /** Legend entries for rule-based colors, with "No rule" when some features match none. */
  const ruleItems = (l, drawn) =>
    drawn.rules
      .map((r) => ({ color: r.color, text: describeRule(r, (f) => app.label(f, l)) }))
      .concat(drawn.unmatched ? [{ color: drawn.na, text: "No rule (" + number(drawn.unmatched) + ")" }] : []);

  /** A graduated layer's legend entries, with the reader's labels and number format. */
  const graduatedItems = (drawn) =>
    classItems(drawn.colors, drawn.cuts, drawn.na, { format: drawn.format, step: drawn.step, labels: drawn.edits?.labels, hidden: drawn.edits?.hidden });

  /** A compact legend entry for a shown layer that is not the focus. */
  function otherSection(l, drawn) {
    const kind = app.kindOf(l);
    if (drawn.clustered)
      return { name: l.name, kind, colors: drawn.method.swatches.map(drawn.clusterColor), note: drawn.method.short };
    if (drawn.rules) return { name: l.name, kind, colors: drawn.rules.map((r) => r.color), note: "by rules" };
    if (drawn.cats) return { name: l.name, kind, colors: drawn.cats.items.filter((x) => !x.hidden).map((x) => x.color), note: "by category" };
    if (drawn.measure) return { name: l.name, kind, colors: drawn.gradient || drawn.colors, note: app.label(drawn.measure, l) };
    return { name: l.name, kind, colors: [drawn.uniform] };
  }

  /**
   * A layer's legend for its row in the Layers panel: { title, items, colors, more }.
   * One color has no items: the row's swatch shows it.
   */
  function rowLegend(l, drawn, look) {
    const CAP = 12;
    if (look && look.render !== "arcs") {
      const lg = look.legend;
      return { colors: lg.colors, title: look.render === "hexbin" ? "Points per hexagon" : "Point density", items: [] };
    }
    if (drawn.clustered) {
      const items = Object.entries(drawn.classes).map(([key, [text]]) => ({ text, color: drawn.clusterColor(key) }));
      return { colors: items.map((x) => x.color), title: drawn.method.short, items };
    }
    if (drawn.rules) {
      const items = ruleItems(l, drawn);
      return { colors: items.map((x) => x.color), title: "Rules", items };
    }
    if (drawn.cats) {
      const items = drawn.cats.items.filter((x) => !x.hidden).map((x) => ({ color: x.color, text: String(x.label) }));
      return { colors: items.map((x) => x.color), title: app.label(drawn.category, l), items: items.slice(0, CAP), more: Math.max(0, items.length - CAP) };
    }
    if (drawn.measure && drawn.continuous) {
      const [lo, hi] = drawn.extents;
      const items = [
        { color: drawn.gradient[0], text: drawn.format(lo) },
        { color: drawn.gradient.at(-1), text: drawn.format(hi) },
      ];
      return { colors: drawn.gradient, title: app.label(drawn.measure, l), items, gradient: drawn.gradient };
    }
    if (drawn.measure) {
      const items = graduatedItems(drawn).filter((x) => !x.missing && !x.hidden);
      return { colors: items.map((x) => x.color), title: app.label(drawn.measure, l), items };
    }
    return { colors: [drawn.uniform], items: [] };
  }

  /** Colors every stacked layer that changed, redraws the map and the legend, then the inspector. */
  function draw() {
    const { state } = app;
    if (state.view === "compare") return;
    let focus = null,
      focusLook = null;
    others = [];
    const legends = new Map();
    const hide = state.filterMode === "hide";
    const neutrals = neutralColors();
    const neutralKey = neutrals.na + "|" + neutrals.ns;
    const inStack = new Set(state.stack.map((e) => e.id));
    for (const id of drawCache.keys()) if (!inStack.has(id)) drawCache.delete(id);
    for (const id of lastDrawn.keys()) if (!inStack.has(id)) lastDrawn.delete(id);
    for (const e of state.stack) {
      const l = app.layerById(e.id);
      if (!l || !app.atlas.has(e.id)) continue;
      // Pictures from a server: their legend is the server's.
      if (l.web?.raster) {
        legends.set(e.id, { colors: [], title: null, items: (l.web.legend || []).map((x) => ({ src: x.src, text: x.label })) });
        continue;
      }
      // A GeoTIFF: its ramp and the values at its ends.
      if (l.raster) {
        const lg = rasterLegend(l.raster, l.name);
        const mode = l.raster.style.mode;
        const colors = mode === "single" ? lg.items.map((x) => x.color) : mode === "rgb" ? ["#d55e00", "#009e73", "#0072b2"] : ["#222222", "#eeeeee"];
        legends.set(e.id, {
          colors,
          title: null,
          items: lg.extents ? [{ color: colors[0], text: number(lg.extents[0]) }, { color: colors.at(-1), text: number(lg.extents[1]) }] : [],
        });
        continue;
      }
      // A layer being edited draws from the edit session.
      const shown = app.editing?.shown(l) || l;
      const view = viewOf(l);
      const kept = app.filter?.keptFor(l) || null;
      const gen = app.atlas.generation?.(e.id) || 0;
      const vKey = viewKeyOf(view);
      const sKey = JSON.stringify(e.style || null);
      const hit = drawCache.get(e.id);
      let drawn, look, row;
      if (
        hit &&
        hit.gen === gen &&
        hit.collection === shown.collection &&
        hit.name === l.name &&
        hit.vKey === vKey &&
        hit.sKey === sKey &&
        hit.result === view.result &&
        hit.kept === kept &&
        hit.hide === hide &&
        hit.neutralKey === neutralKey
      ) {
        ({ drawn, look, row } = hit);
      } else {
        drawn = colorize(shown, view);
        lastDrawn.set(e.id, drawn.annotated);
        // The spatial filter dims (or hides) what it leaves out.
        let features = drawn.annotated;
        if (features.some((f) => f.properties.__rumb_hidden)) features = features.filter((f) => !f.properties.__rumb_hidden);
        if (kept)
          features = hide
            ? features.filter((f) => kept.has(f.properties.__rumb_id))
            : features.map((f) =>
                kept.has(f.properties.__rumb_id) ? f : { ...f, properties: { ...f.properties, __rumb_out: true } },
              );
        // A point layer may be drawn as hexagons or a heatmap (deck.gl) instead.
        const kind = app.kindOf(l);
        app.atlas.setData(e.id, drawn.sized && kind === "polygon" ? features.concat(centrePoints(features)) : features);
        look =
          kind === "point" ? pointLook(e.id, features, e.style, view) : kind === "line" ? lineLook(e.id, features, e.style, view) : null;
        app.atlas.setDeck("look:" + e.id, e.id, look?.descriptions || null);
        row = rowLegend(l, drawn, look);
        if (drawn.sized && !look) row.sizes = drawn.sized;
        // Print lists a hexagon look's classes (the Layers panel shows its ramp).
        if (look?.render === "hexbin") row.classes = classItems(look.legend.colors, look.legend.cuts, null).filter((x) => !x.missing);
        drawCache.set(e.id, {
          gen,
          collection: shown.collection,
          name: l.name,
          vKey,
          sKey,
          result: view.result,
          kept,
          hide,
          neutralKey,
          drawn,
          look,
          row,
        });
      }
      // Access links an access spec asks for (main.js accessDecks).
      app.atlas.setDeck("access:" + e.id, e.id, app.accessDecks(e));
      legends.set(e.id, row);
      if (e.id === state.active) {
        focus = drawn;
        focusLook = look;
      } else if (isShown(e, state.groups))
        others.unshift({
          ...(look && look.render !== "arcs"
            ? { name: l.name, kind: "polygon", colors: look.legend.colors, note: look.render === "hexbin" ? "points per hexagon" : "point density" }
            : otherSection(l, drawn)),
          credit: layerCredit(l),
        });
    }
    // 3D columns offer the tilt button; without any, the map lies flat again.
    const tall = state.stack.some((e) => {
      const x = app.layerById(e.id);
      return isShown(e, state.groups) && x && isExtruded(e.style, app.kindOf(x));
    });
    // It tilts once when columns appear (from the panel, a project or a link); V flattens it after.
    $("tilt").hidden = !tall;
    if (tall !== wasTall) app.atlas.tilt(tall);
    wasTall = tall;
    const l = app.layer();
    if (valuesCollection !== l.collection) {
      valuesCollection = l.collection;
      values.clear();
      for (const f of l.collection.features) values.set(featureId(f), f);
    }
    lastNeutralKey = neutralKey;
    const drawnFocus = focus || colorize(l, state);
    const { data, cuts, colors, cats, clustered, clusterColor, method, classes, uniform, na, suppressed, gaps, hatched } =
      drawnFocus;
    lastCuts = cuts;
    app.symbology?.render(drawnFocus);

    const legend = $("legend");
    const action = state.result
      ? {
          label: "View analysis",
          run: () => {
            app.store.set({ inspector: true });
            app.renderInspector();
          },
        }
      : null;
    lookTitle = null;
    if (l.web?.raster) {
      items = [];
      renderLegend(legend, { kind: "categories", title: l.name, items, note: "Drawn by " + (l.web.raster.attribution || l.source), action });
    } else if (l.raster) {
      const lg = rasterLegend(l.raster, l.name);
      items = lg.items;
      renderLegend(legend, { ...lg, action });
    } else if (focusLook?.render === "hexbin") {
      const lg = focusLook.legend;
      lookTitle = "Points per hexagon (" + number(lg.miles, 1) + " mi)";
      items = classItems(lg.colors, lg.cuts, null).filter((x) => !x.missing);
      renderLegend(legend, {
        kind: "ramp",
        title: "Points per hexagon",
        items,
        extents: lg.extents,
        note: number(lg.bins) + " hexagons, " + number(lg.miles, 1) + " mi center to corner",
        action,
      });
    } else if (focusLook?.render === "heatmap") {
      const lg = focusLook.legend;
      lookTitle = "Point density, relative to the view";
      items = lg.colors.map((color, i) => ({ color, text: i === 0 ? "Fewer points" : i === lg.colors.length - 1 ? "More points" : "" }));
      renderLegend(legend, {
        kind: "ramp",
        title: "Point density, relative to the view",
        items,
        note: "A screen heatmap of " + number(lg.points) + " points. Density (Map style) makes a surface in points per square mile.",
        breaks: false,
        action,
      });
    } else if (clustered) {
      items = Object.entries(classes).map(([key, [text]]) => ({ text, color: clusterColor(key) }));
      renderLegend(legend, { kind: "categories", title: method.legendTitle, items, action });
    } else if (drawnFocus.rules) {
      items = ruleItems(l, drawnFocus);
      renderLegend(legend, { kind: "categories", title: l.name, items, action });
    } else if (cats) {
      items = cats.items.filter((x) => !x.hidden).map((x) => ({ color: x.color, text: x.label }));
      renderLegend(legend, { kind: "categories", title: app.label(state.category), items, action });
    } else if (!state.measure) {
      const title = l.meta ? l.name : "Features";
      items = [{ color: uniform, text: title }];
      renderLegend(legend, { kind: l.meta ? "categories" : "ramp", title, items, action });
    } else {
      items = drawnFocus.continuous
        ? [{ color: drawnFocus.gradient[0], text: drawnFocus.format(drawnFocus.extents[0]) }, { color: drawnFocus.gradient.at(-1), text: drawnFocus.format(drawnFocus.extents[1]) }, { color: na, text: "Unavailable", missing: true }]
        : graduatedItems(drawnFocus).filter((x) => !x.hidden);
      const valid = data.filter(Number.isFinite);
      const unit = app.fieldMeta(l, state.measure)?.unit || "";
      renderLegend(legend, {
        kind: "ramp",
        title: app.label(state.measure),
        items,
        unit,
        // The reader's number format, when they set one, also writes the extents.
        format: state.legendFormat ? drawnFocus.format : null,
        gradient: drawnFocus.gradient,
        extents: drawnFocus.extents,
        missing: data.length - valid.length,
        missingNote: [suppressed ? suppressed + " suppressed by the source" : "", ...gaps].filter(Boolean).join("; "),
        hatched,
        note: drawnFocus.note,
        action,
      });
    }
    // Proportional symbols add their sizes, above any action.
    focusSizes = drawnFocus.sized && !focusLook ? drawnFocus.sized : null;
    if (focusSizes) {
      const sizes = sizeLegend(focusSizes),
        button = legend.querySelector(":scope > button");
      if (button) button.before(sizes);
      else legend.append(sizes);
    }
    renderOthers(legend, others);
    rowLegends = legends;
    fillLegends(app, legends);
    // A scan's windows, or a point pattern's centers and ellipse, draw over the map while the result shows.
    app.atlas.setAnalysisShapes(clustered && state.result.circles ? state.result.circles : null);
    app.filter?.renderSummary();
    app.renderInspector();
  }

  /**
   * The shown layers' legends as data, top of the stack first, for print:
   * [{ id, name, kind, title, items: [{ color, text } | { src, text }],
   * ramp (colors with no classes: hexagons, heatmaps), more, credit }].
   * ids limits it to those layers.
   */
  function legendSpecs(ids = null, { includeHidden = false } = {}) {
    const { state } = app;
    return [...state.stack]
      .reverse()
      .filter((e) => (includeHidden || isShown(e, state.groups)) && rowLegends.has(e.id) && (!ids || ids.includes(e.id)))
      .map((e) => {
        const l = app.layerById(e.id),
          lg = rowLegends.get(e.id);
        // Hexagons are areas, whatever the layer is.
        const kind = lg.classes ? "polygon" : app.kindOf(l);
        let items = lg.classes || lg.items || [],
          ramp = null;
        // Unclassed colors: a gradient with its two ends.
        if (lg.gradient) ramp = lg.gradient;
        else if (!items.length && lg.colors?.length > 1) ramp = lg.colors;
        else if (!items.length && lg.colors?.length === 1) items = [{ color: lg.colors[0], text: l.name }];
        return {
          id: e.id,
          name: l.name,
          kind,
          title: lg.title && lg.title !== l.name ? lg.title : null,
          items,
          ramp,
          more: lg.more || 0,
          ...(lg.sizes && { sizes: lg.sizes }),
          credit: layerCredit(l) || null,
        };
      });
  }

  return {
    renderControls,
    rendererOf,
    categoryChoices,
    draw,
    values,
    /** Legend entries as drawn, for the PNG export. */
    legendItems: () => items,
    /** Proportional symbol size steps as drawn, for the PNG export (or null). */
    legendSizes: () => focusSizes,
    /** The other shown layers' legend entries, top first: { name, kind, colors, note, credit }. */
    legendOthers: () => others,
    legendSpecs,
    drawn: (id) => lastDrawn.get(id) || [],
    /** What the focus layer's colors show when it is drawn as hexagons or a heatmap, else null. */
    lookTitle: () => lookTitle,
    /** The focus layer's class breaks as last drawn. */
    cuts: () => lastCuts,
  };
}
