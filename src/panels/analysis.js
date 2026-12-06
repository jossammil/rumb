// Spatial analysis: the method menu and its controls, running the chosen
// method in the statistics worker, and the statistics CSV. What each method's
// result means is in stats/methods.js.
import { featureId, groups, isPolygon } from "../core/features.js";
import { csvText } from "../data/csv.js";
import { projectedIndex } from "../geo/filter.js";
import { mapGeometry } from "../geo/spatial.js";
import { ellipseRing } from "../stats/points.js";
import { callStats } from "../stats/client.js";
import { METHOD_LIST, methodId, methodOf } from "../stats/methods.js";
import { poolOf } from "../stats/pool.js";
import { modelSpec } from "../core/derived.js";
import { COUNT_TYPES } from "../stats/models.js";
import { getSettings } from "../ui/themes.js";
import { centroid, DISTANCE_KINDS, distanceWeights, graphKey, summaryText } from "../stats/neighbors.js";
import { mapColors } from "../map/basemap-style.js";
import { neighborLinks } from "../map/flows.js";
import { rgb } from "../map/hexbin.js";
import { ANCHORS } from "../map/layer-specs.js";
import { number } from "../catalog/format.js";
import { $, icon, options, saveBlob } from "../ui/dom.js";


// Controls a method adds below the menu, each loaded the first time its
// method is chosen: id → () => import(...), whose module exports render(app, mount).
const PANELS = {
  gistar: () => import("./methods/gistar.js"),
  bilisa: () => import("./methods/bilisa.js"),
  eblisa: () => import("./methods/eblisa.js"),
  scan: () => import("./methods/scan.js"),
  model: () => import("./methods/model.js"),
  points: () => import("./methods/points.js"),
};

export function createAnalysis(app) {
  let running = null;
  const button = $("analyze");
  const idle = () => button.replaceChildren(icon("cluster"), "Run");
  $("show-links").addEventListener("change", () => updateLinks());

  function cancel() {
    running?.abort();
    running = null;
    button.disabled = false;
    idle();
  }
  /** Settings that invalidate a result clear it; the selection stays inspectable. */
  function clearResults() {
    cancel();
    app.store.set({ result: null, mode: "value", inspector: !!app.state.selected });
    renderWeights();
  }

  /** Fills the study-area list and syncs the controls with the state. */
  function renderControls(fields) {
    const { state, ref } = app,
      l = app.layer(),
      records = app.records(),
      { groupField } = app.searchFields(l);
    $("study").replaceChildren(
      ...options([
        ["all", l.id === ref.id ? ref.studyAll || "Entire layer" : "Entire layer"],
        ["extent", "Current map extent on run"],
        ...groups(records, groupField).map((g) => [groupField + ":" + g, g]),
      ]),
    );
    $("method").replaceChildren(...options(METHOD_LIST.map((m) => [m.id, m.label])));
    $("method").value = methodId(state.method);
    renderMethodControls();
    for (const [id, value] of Object.entries({
      rule: state.rule,
      study: state.study,
      permutations: state.permutations,
      seed: state.seed,
    }))
      $(id).value = String(value);
    $("fdr").checked = state.fdr;
    $("use-gpu").checked = getSettings().gpu !== "off";
    renderWeights();
    // Contiguity needs polygons; distance weights work between any features.
    // A point pattern needs points and no measure.
    const byDistance = DISTANCE_KINDS.has(state.rule);
    const pattern = state.method === "points";
    button.disabled = pattern
      ? running != null || app.kindOf(l) !== "point" || records.length < 3
      : !fields.length || !state.measure || !!state.category || running != null || (!byDistance && !records.every(isPolygon));
    button.title = button.disabled
      ? pattern
        ? "Make a point layer the focus for a point pattern."
        : byDistance
          ? "Choose a numeric measure."
          : "Choose a polygon layer with a numeric measure, or distance-based neighbors."
      : "";
  }

  /** The chosen method's own controls, loaded on first use. */
  let panelToken = 0;
  function renderMethodControls() {
    const mount = $("method-controls"),
      load = PANELS[methodId(app.state.method)];
    if (!load) return mount.replaceChildren();
    const token = ++panelToken;
    load().then((panel) => token === panelToken && panel.render(app, mount), app.fail);
  }

  /** Whether layer `l` can leave out links across water for `rule`: the reference layer, where the region ships those graphs. */
  const shorelineFor = (l, rule) => !!(l?.reference && app.ref.shoreline && (rule === "queen" || rule === "rook"));

  /** The weights the controls describe, for layer `l`; `land` only where it applies. */
  function weightsOf(l) {
    const { state } = app;
    return {
      kind: state.rule,
      k: state.k,
      miles: state.band,
      power: state.power,
      symmetric: state.symmetric,
      ...(state.land && shorelineFor(l, state.rule) ? { land: true } : {}),
    };
  }

  /** The weights inputs for the chosen kind, and what the last run's weights were like. */
  function renderWeights() {
    const { state } = app,
      rule = state.rule,
      scanning = state.method === "scan";
    // A scan grows windows by distance and a point pattern compares with random points: neither uses neighbors.
    const free = scanning || state.method === "points";
    $("rule").disabled = free;
    $("weights-params").hidden = free || !DISTANCE_KINDS.has(rule);
    $("k-field").hidden = rule !== "knn";
    $("symmetric-field").hidden = rule !== "knn";
    $("land-field").hidden = free || !shorelineFor(app.layer(), rule);
    $("land").checked = state.land;
    $("band-field").hidden = rule !== "band" && rule !== "idw";
    $("power-field").hidden = rule !== "idw";
    $("k").value = String(state.k);
    $("band").value = state.band == null ? "" : String(state.band);
    $("power").value = String(state.power);
    $("symmetric").checked = state.symmetric;
    updateLinks();
    const w = state.result?.weights;
    $("weights-note").textContent = w
      ? w.label + " · " + summaryText(w.summary) + (w.from ? " · from " + w.from : "")
      : DISTANCE_KINDS.has(rule)
        ? "Distances run between centers of population where the data has them, otherwise area centroids, in the region's projection."
        : "";
  }

  /** A point pattern's centers, standard distance circle and ellipse, in longitude and latitude. */
  function patternShapes({ mean, median, standardDistance, ellipse }) {
    const inv = app.tools.projection.inverse;
    const ring = (pts) => ({ type: "Polygon", coordinates: [pts.map(inv)] });
    const circle = Array.from({ length: 73 }, (_, i) => {
      const t = (2 * Math.PI * (i % 72)) / 72;
      return [mean[0] + standardDistance * Math.cos(t), mean[1] + standardDistance * Math.sin(t)];
    });
    const feature = (role, geometry) => ({ type: "Feature", properties: { role }, geometry });
    return [
      feature("ellipse", ring(ellipseRing(ellipse))),
      feature("standard-distance", ring(circle)),
      feature("mean", { type: "Point", coordinates: inv(mean) }),
      feature("median", { type: "Point", coordinates: inv(median) }),
    ];
  }

  /** Each scan cluster's window as a circle around its center, in longitude and latitude. */
  function scanShapes(clusters, points) {
    const projection = app.tools.projection;
    return clusters.flatMap((k) => {
      const [x, y] = points[k.center],
        r = Math.max(k.radius, 300);
      const ring = Array.from({ length: 73 }, (_, i) => {
        const t = (2 * Math.PI * (i % 72)) / 72;
        return projection.inverse([x + r * Math.cos(t), y + r * Math.sin(t)]);
      });
      return [
        { type: "Feature", properties: { rank: k.rank }, geometry: { type: "Polygon", coordinates: [ring] } },
        { type: "Feature", properties: { rank: k.rank }, geometry: { type: "Point", coordinates: projection.inverse([x, y]) } },
      ];
    });
  }

  /**
   * Each feature's location in the region's projected plane: 2020 centers of
   * population for layers that ship them, otherwise area-weighted centroids.
   */
  async function locations(l, items) {
    const projection = app.tools.projection;
    const centers = l.reference || l.library || l.geo ? await app.ws.centers(l.id, l.geo?.level).catch(() => null) : null;
    const points = {};
    if (centers) centers.ids.forEach((id, i) => (points[id] = projection.forward([centers.lon[i], centers.lat[i]])));
    for (const f of projectedIndex(l.collection, projection, featureId))
      if (!points[f.id]) points[f.id] = centroid(f.geometry);
    return { points, from: centers ? "2020 centers of population" : "area centroids" };
  }

  /** A layer's contiguity graph ({ id: [ids] }) for `weights`: shipped with reference and library polygons, else computed once. */
  async function contiguity(l, items, weights, signal) {
    const cacheKey = l.id + "-" + weights.kind;
    let graph = l.reference
      ? (await app.ws.neighbors())[graphKey(weights)]
      : l.geo && l.meta?.neighbors
        ? (await app.ws.loadGeoNeighbors(l.geo.level))?.[weights.kind]
      : l.library && l.meta.neighbors
        ? (await app.ws.loadLayerNeighbors(l.id))[weights.kind]
        : app.ws.graphs.get(cacheKey);
    if (!graph) {
      graph = await callStats({ type: "weights", features: items, rule: weights.kind }, signal);
      app.ws.graphs.set(cacheKey, graph);
    }
    return graph;
  }

  // "Show the links on the map": the focus layer's weights as lines between
  // its centers, drawn by deck.gl, redrawn when the weights or layer change.
  let linksKey = "",
    linksToken = 0;
  async function updateLinks() {
    const { state } = app,
      l = app.layer();
    const free = state.method === "scan" || state.method === "points";
    const on = $("show-links").checked && !free && !!l;
    $("links-field").hidden = free;
    const weights = l && weightsOf(l);
    const items = on ? app.records() : [];
    const key = on ? [l.id, JSON.stringify(weights), items.length, mapColors().neighbor].join("|") : "";
    if (key === linksKey) return;
    linksKey = key;
    const token = ++linksToken;
    if (!on) {
      app.atlas.setDeck("links", null, null);
      $("links-note").hidden = true;
      return;
    }
    try {
      const { points, from } = await locations(l, items);
      const ids = items.map(featureId).filter((id) => points[id]);
      let neighbors;
      if (DISTANCE_KINDS.has(weights.kind)) {
        const { rows } = distanceWeights(weights, ids.map((id) => points[id]));
        neighbors = Object.fromEntries(ids.map((id, i) => [id, rows[i].map((j) => ids[j])]));
      } else {
        const graph = await contiguity(l, items, weights);
        const kept = new Set(ids);
        neighbors = Object.fromEntries(ids.map((id) => [id, (graph[id] || []).filter((j) => kept.has(j))]));
      }
      if (token !== linksToken) return;
      const projection = app.tools.projection;
      const positions = Object.fromEntries(ids.map((id) => [id, projection.inverse(points[id])]));
      const { links, pairs, truncated } = neighborLinks(neighbors, positions, { color: rgb(mapColors().neighbor) });
      app.atlas.setDeck("links", l.id, [
        { kind: "arcs", id: "deck-links", beforeId: ANCHORS.point, data: links, height: 0, opacity: 0.55, pickable: false },
      ]);
      $("links-note").hidden = false;
      $("links-note").textContent =
        number(pairs, 0) + " links between " + from + (truncated ? "; the first " + number(links.length, 0) + " are drawn" : "");
    } catch (err) {
      if (token !== linksToken) return;
      linksKey = "";
      $("show-links").checked = false;
      app.atlas.setDeck("links", null, null);
      app.fail(err);
    }
  }

  async function run() {
    if (running) return;
    const control = new AbortController();
    running = control;
    button.disabled = true;
    button.textContent = "Calculating…";
    app.status("Running spatial permutations…", "running");
    const started = performance.now();
    try {
      const { state, ref } = app,
        l = app.layer(),
        items = app.records();
      const weights = weightsOf(l);
      const ids = new Set(items.map(featureId));
      let neighbors, points, from;
      const scanning = state.method === "scan",
        pattern = state.method === "points";
      if (scanning || pattern || DISTANCE_KINDS.has(state.rule)) ({ points, from } = await locations(l, items));
      if (!pattern && !scanning && !DISTANCE_KINDS.has(state.rule)) {
        const graph = await contiguity(l, items, weights, control.signal);
        neighbors = Object.fromEntries(
          items.map((f) => [featureId(f), (graph[featureId(f)] || []).filter((id) => ids.has(id))]),
        );
      }
      const values = Object.fromEntries(items.map((f) => [featureId(f), f.properties[state.measure]]));
      let studyIds,
        studyName = $("study").selectedOptions[0].textContent;
      const { groupField } = app.searchFields(l);
      const group = groupField + ":";
      if (groupField && state.study.startsWith(group))
        studyIds = items
          .filter((f) => f.properties[groupField] === state.study.slice(group.length))
          .map(featureId);
      if (state.study === "extent") {
        studyIds = app.atlas.visibleIds(state.active);
        studyName = "Selected map extent";
      }
      // Rates with a zero denominator are excluded rather than read as zero.
      const universe = app.fieldMeta(l, state.measure)?.universe;
      const denominators = universe
        ? Object.fromEntries(items.map((f) => [featureId(f), f.properties[universe]]))
        : undefined;
      const byId = (field) => Object.fromEntries(app.records().map((f) => [featureId(f), f.properties[field]]));
      const extra = {};
      if (state.method === "bilisa") {
        if (!state.yField || state.yField === state.measure) throw new Error("Choose a second measure for bivariate clusters.");
        await app.ws.ensureFields([state.yField]);
        extra.second = byId(state.yField);
      }
      if (pattern) {
        const outline = await app.ws.outline();
        const projected = outline.features.map((f) => mapGeometry(f.geometry, app.tools.projection.forward));
        extra.polygons = projected.flatMap((g) => (g.type === "Polygon" ? [g.coordinates] : g.coordinates));
        if (state.pointWeight) extra.pointWeights = byId(state.pointWeight);
      }
      if (state.method === "model") {
        const xs = (state.model?.xs || []).filter((x) => x !== state.measure);
        if (!xs.length) throw new Error("Choose at least one covariate for the regression.");
        await app.ws.ensureFields(xs);
        Object.assign(extra, { modelType: state.model.type || "ols", covariates: Object.fromEntries(xs.map((x) => [x, byId(x)])) });
        // Count models explain the measure's numerator with log(denominator) as the offset.
        if (COUNT_TYPES.has(extra.modelType)) {
          const pool = poolOf(app.fieldMeta(l, state.measure));
          if (!pool?.denominator) throw new Error("Count models need a rate with counts: choose a measure with a numerator and a denominator.");
          Object.assign(extra, { events: byId(pool.numerator), base: byId(pool.denominator) });
        }
      }
      if (scanning) {
        const pool = poolOf(app.fieldMeta(l, state.measure));
        if (!pool?.denominator) throw new Error("A spatial scan needs a rate with counts: choose a measure with a numerator and a denominator.");
        Object.assign(extra, { cases: byId(pool.numerator), population: byId(pool.denominator), ...state.scan });
      }
      if (state.method === "eblisa") {
        const pool = poolOf(app.fieldMeta(l, state.measure));
        if (!pool?.denominator) throw new Error("EB-adjusted clusters need a rate with counts: choose a measure with a numerator and a denominator.");
        extra.events = byId(pool.numerator);
        extra.base = byId(pool.denominator);
      }
      const res = await callStats(
        {
          type: methodOf({ method: state.method }).request,
          values,
          neighbors,
          points,
          weights,
          inference: state.inference,
          ...extra,
          denominators,
          studyIds,
          permutations: state.permutations,
          seed: state.seed,
          fdr: state.fdr,
          gpu: getSettings().gpu,
        },
        control.signal,
        (f) => (button.textContent = "Scanning " + Math.round(f * 100) + "%"),
      );
      if (control.signal.aborted) return;
      // A scan past the work budget does not run; its panel offers a radius or fewer replicates.
      if (res.advice) {
        app.scanAdvice = { ...res.advice, layer: l.id, measure: state.measure, scan: JSON.stringify(state.scan ?? null) };
        renderMethodControls();
        throw new Error(res.advice.message);
      }
      app.timings.lastAnalysis = Math.round(performance.now() - started);
      app.timings.lastMethod = res.method === "gistar" ? "gi*" : res.method;
      app.statusbar?.timing();
      if (from && res.weights) res.weights.from = from;
      if (scanning) {
        res.from = from;
        res.circles = scanShapes(res.clusters, points);
      }
      if (pattern) res.circles = patternShapes(res.centers);
      if (state.method === "bilisa") res.secondLabel = app.label(state.yField);
      if (res.method === "model") {
        const name = (n) => (n === "(Intercept)" ? "Intercept" : app.label(n));
        res.coefficients.forEach((c) => (c.label = name(c.name)));
        res.impacts?.forEach((m) => (m.label = name(m.name)));
      }
      // Model-based estimates (CDC PLACES) borrow strength from covariates, so their patterns are partly the model's.
      const modeled = [state.measure, state.method === "bilisa" && state.yField]
        .filter(Boolean)
        .filter((f) => app.fieldMeta(l, f)?.modelBased);
      if (modeled.length)
        res.caution =
          "Model-based estimates (" + modeled.map((f) => app.label(f)).join(", ") + "): CDC's models use ACS and county covariates, so spatial patterns partly reflect the model.";
      app.store.set({ result: { ...res, studyName }, mode: "cluster", inspector: true });
      renderWeights();
      // On a phone the map comes back to show the clusters.
      if (app.docks.phone) app.docks.show("map");
      app.draw();
    } catch (err) {
      if (err.name !== "AbortError") app.fail(err);
    } finally {
      if (running === control) {
        running = null;
        app.idleStatus();
        idle();
        button.disabled = false;
      }
    }
  }

  function exportStats() {
    const { state } = app,
      a = state.result,
      method = methodOf(a);
    const rows = Object.entries(a.byId).map(([id, r]) => method.csvRow(id, r, a, state));
    saveBlob(
      new Blob([csvText([method.csvFields, ...rows])], { type: "text/csv;charset=utf-8" }),
      method.file,
    );
  }

  /** One of a method's further downloads: its summary tables as CSV. */
  function exportDetails(i) {
    const a = app.state.result,
      method = methodOf(a),
      x = method.exports[i];
    const rows = (method.details?.(a) || []).flatMap((t) => [[t.caption], t.head, ...t.rows, ...(t.note ? [[t.note]] : []), []]);
    saveBlob(new Blob([csvText(rows)], { type: "text/csv;charset=utf-8" }), x.file);
  }

  /** Keeps the current regression's predictions and residuals as fields of the layer. */
  async function saveModelFields() {
    const { state } = app;
    const spec = modelSpec({
      kind: "model",
      type: state.model?.type,
      y: state.measure,
      xs: state.model?.xs,
      weights: weightsOf(app.layer()),
    });
    if (!spec) throw new Error("Run a regression with at least one covariate first.");
    const others = (state.stack.find((e) => e.id === state.active)?.derived || []).filter((d) => !(d.kind === "model" && d.y === spec.y));
    app.store.set({ stack: state.stack.map((e) => (e.id === state.active ? { ...e, derived: [...others, spec] } : e)) });
    await app.ensureDerived();
    app.renderAll();
    app.notify("Added predictions and residuals of " + app.label(spec.y) + " as fields, under Derived.");
  }

  /**
   * The worker request for a model spec on a layer (for derived fields):
   * the outcome, covariates and weights over the whole layer.
   */
  async function modelRequest(l, spec) {
    await app.ws.ensureFields([spec.y, ...spec.xs]);
    const items = l.collection.features;
    const byId = (field) => Object.fromEntries(items.map((f) => [featureId(f), f.properties[field]]));
    const request = {
      type: "model",
      values: byId(spec.y),
      covariates: Object.fromEntries(spec.xs.map((x) => [x, byId(x)])),
      weights: spec.weights,
    };
    if (COUNT_TYPES.has(spec.type)) {
      const pool = poolOf(app.fieldMeta(l, spec.y));
      if (!pool?.denominator) throw new Error("Count models need a rate with counts.");
      await app.ws.ensureFields([pool.numerator, pool.denominator]);
      Object.assign(request, { events: byId(pool.numerator), base: byId(pool.denominator) });
    }
    const ids = new Set(items.map(featureId));
    if (DISTANCE_KINDS.has(spec.weights.kind)) request.points = (await locations(l, items)).points;
    else {
      const graphs = l.reference && (await app.ws.neighbors());
      const graph = l.reference
        ? graphs[graphKey(spec.weights)] || graphs[spec.weights.kind]
        : l.geo && l.meta?.neighbors
          ? (await app.ws.loadGeoNeighbors(l.geo.level))?.[spec.weights.kind]
        : l.library && l.meta.neighbors
          ? (await app.ws.loadLayerNeighbors(l.id))[spec.weights.kind]
          : app.ws.graphs.get(l.id + "-" + spec.weights.kind) ||
            (await callStats({ type: "weights", features: items, rule: spec.weights.kind }));
      request.neighbors = Object.fromEntries(items.map((f) => [featureId(f), (graph[featureId(f)] || []).filter((id) => ids.has(id))]));
    }
    return { ...request, modelType: spec.type };
  }

  return {
    run,
    cancel,
    exportDetails,
    saveModelFields,
    modelRequest,
    locations,
    clearResults,
    renderControls,
    exportStats,
    get running() {
      return running != null;
    },
  };
}

