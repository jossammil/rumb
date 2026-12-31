import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { createStore } from "../src/core/store.js";
import { defaults, normalizeState, LAYER_VIEW_KEYS } from "../src/core/state.js";
import { featureId, groups, numericFields } from "../src/core/features.js";
import { classify, classOf, ramp, palettes } from "../src/map/classify.js";
import { csvCell, csvText } from "../src/data/csv.js";
import { ident, queryTables, sqlString } from "../src/data/sql.js";
import { layerUses, withoutProjectLayer } from "../src/core/layer-uses.js";
import {
  fieldLabel,
  fieldInfo,
  starterSQL,
  validateCatalog,
  validateLibrary,
  referenceLayer,
  layerMeta,
} from "../src/catalog/catalog.js";
import { findFeatures } from "../src/panels/find.js";

const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url)));
const catalog = read("../public/data/ms/catalog.json");

test("query tables preserve the names in DuckDB CTE definitions and ignore CTE references", () => {
  const table = (table_name, schema_name = "") => ({ type: "BASE_TABLE", table_name, schema_name });
  const ast = {
    statements: [{ node: {
      cte_map: { map: [
        { key: "tracts", value: { query: { node: { from_table: table("county") } } } },
        { key: "sample", value: { query: { node: { from_table: table("TRACTS") } } } },
      ] },
      from_table: { type: "JOIN", left: table("sample"), right: table("TRACTS", "MAIN") },
    } }],
  };
  assert.deepEqual(queryTables(ast), ["county", "tracts"]);
  assert.deepEqual(queryTables({ ...ast.statements[0].node, from_table: table("Tracts") }), ["county"]);
});

test("the store merges patches and reports only keys that changed", () => {
  const store = createStore({ view: "map", count: 5 });
  const heard = [];
  store.subscribe((_, keys) => heard.push([...keys]));
  store.set({ view: "map", count: 6 });
  store.set({ view: "map" });
  store.touch("comparisons");
  store.replace({ view: "sql" });
  assert.deepEqual(heard, [["count"], ["comparisons"], ["view"]]);
  assert.equal(store.state.view, "sql");
});

test("saved states from Field Atlas projects come up to date", () => {
  const legacy = {
    measure: "child_poverty_pct",
    camera: { zoom: 7 },
    mapCamera: { zoom: 8 },
    layers: [{ id: "q", name: "Q", collection: { features: [] }, tracts: true, baseMeasures: false }],
  };
  const state = normalizeState(legacy, catalog);
  assert.equal(state.measure, "child_poverty_pct");
  assert.equal(state.camera, undefined);
  assert.equal(state.mapCamera, undefined);
  assert.equal(state.layers[0].reference, true);
  assert.equal(state.layers[0].referenceFields, false);
  assert.equal("tracts" in state.layers[0], false);
  assert.equal(state.palette, "Lagoon");
  for (const key of LAYER_VIEW_KEYS) assert.ok(key in defaults(catalog), key);
});

test("class breaks, class lookup and palette ramps", () => {
  const values = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, NaN, null];
  const q = classify(values, 5, "quantile");
  assert.deepEqual(q, [2.8, 4.6, 6.4, 8.2]);
  assert.deepEqual(classify(values, 4, "equal"), [3.25, 5.5, 7.75]);
  assert.deepEqual(classify([3, 3, 3], 5, "quantile"), []);
  assert.deepEqual([1, 2.8, 5, 10].map((v) => classOf(v, q)), [0, 1, 2, 4]);
  for (const name of Object.keys(palettes)) {
    assert.ok([7, 9, 11].includes(palettes[name].length), name);
    assert.ok(palettes[name].every((c) => /^#[0-9a-f]{6}$/.test(c)), name);
    assert.equal(ramp(name, 3).length, 3);
  }
  assert.deepEqual(ramp("Lagoon", 2), [palettes.Lagoon[0], palettes.Lagoon[6]]);
});

test("CSV and SQL quoting", () => {
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell("a,b"), '"a,b"');
  assert.equal(csvCell(null), "");
  assert.equal(csvText([["a", "b"], [1, "x\ny"]]), 'a,b\r\n1,"x\ny"');
  assert.equal(sqlString("O'Brien"), "'O''Brien'");
  assert.equal(ident('my "col"'), '"my ""col"""');
});

test("feature helpers", () => {
  const features = [
    { id: 7, properties: { a: 1, b: "x", county: "Hinds" } },
    { properties: { GEOID: "28", a: 2, c: Infinity, __rumb_color: 3, county: "Adams" } },
  ];
  assert.deepEqual(features.map(featureId), ["7", "28"]);
  assert.deepEqual(numericFields(features), ["a"]);
  assert.deepEqual(groups(features, "county"), ["Adams", "Hinds"]);
  assert.deepEqual(groups(features, null), []);
});

test("every committed region passes the region checks", async () => {
  const { checkRegion } = await import("../scripts/check-region.mjs");
  const index = read("../public/data/index.json");
  assert.ok(index.regions.length >= 2);
  for (const region of index.regions) {
    const dir = new URL("../public/data/" + region.path, import.meta.url).pathname;
    const { problems } = checkRegion(dir);
    assert.deepEqual(problems, [], region.id);
    assert.equal(read("../public/data/" + region.path + "catalog.json").region.id, region.id);
  }
});

test("the Mississippi catalog matches the data files it describes", () => {
  validateCatalog(catalog);
  const ref = referenceLayer(catalog);
  const index = read("../public/data/index.json");
  assert.ok(index.regions.some((r) => r.id === catalog.region.id));
  const display = read("../public/data/ms/" + ref.files.display);
  assert.equal(display.features.length, 878);
  const props = display.features[0].properties;
  for (const field of [ref.idField, ref.labelField, ref.groupField, ...ref.measures])
    assert.ok(field in props, field);
  for (const [field, info] of Object.entries(ref.fields)) {
    assert.ok(field in props, field);
    for (const key of ["moe", "count", "universe"]) if (info[key]) assert.ok(info[key] in props, info[key]);
  }
  const ids = new Set(display.features.map((f) => String(f.properties[ref.idField])));
  assert.equal(ids.size, 878);
  const neighbors = read("../public/data/ms/" + ref.files.neighbors);
  assert.ok(Object.keys(neighbors.queen).every((id) => ids.has(id)));
  const places = read("../public/data/ms/" + ref.compare.reference);
  for (const field of ref.compare.lead)
    assert.ok(ref.measures.includes(field) || field in places.measures, field);
  assert.equal(fieldLabel(catalog, "poverty_pct"), "Population below poverty");
  assert.equal(fieldLabel(catalog, "service_rate"), "service rate");
  assert.equal(
    starterSQL(ref),
    "SELECT GEOID, name, county, poverty_pct\nFROM tracts\nORDER BY poverty_pct DESC NULLS LAST",
  );
});

test("finding features by name, group or ID", () => {
  const features = read("../public/data/ms/tracts.geojson").features;
  const ref = referenceLayer(catalog);
  assert.equal(findFeatures(features, "28001000101", ref)[0].properties.GEOID, "28001000101");
  assert.ok(findFeatures(features, "adams county", ref).length > 1);
  assert.equal(findFeatures(features, "zzz", ref).length, 0);
  assert.equal(findFeatures(features, "", ref).length, 12);
});

test("the layer library matches the files it describes", () => {
  const library = read("../public/data/ms/" + catalog.library);
  validateLibrary(library, catalog);
  const size = (p) => statSync(new URL("../public/data/ms/" + p, import.meta.url)).size;
  // The catalog is read before the first map; the library only when needed.
  assert.ok(size("catalog.json") <= 40 * 1024, "catalog.json stays small");
  assert.ok(size(catalog.library) <= 100 * 1024, "library.json stays small");
  assert.equal(catalog.layers.length, 1, "add-on layers live in the library, not the catalog");
  const [west, south, east, north] = catalog.region.bounds.flat();
  const types = { point: ["Point"], polygon: ["Polygon", "MultiPolygon"], line: ["LineString", "MultiLineString"] };
  for (const layer of library.layers) {
    assert.ok(library.groups.includes(layer.group), layer.id);
    assert.ok(layer.file.startsWith("layers/"), layer.id);
    const text = readFileSync(new URL("../public/data/ms/" + layer.file, import.meta.url));
    const sha = (buf) => createHash("sha256").update(buf).digest("hex");
    const file = layer.file.slice("layers/".length);
    assert.equal(sha(text), layer.source.output[file], layer.id + " output checksum");
    const geo = JSON.parse(text);
    assert.equal(geo.features.length, layer.count, layer.id);
    const ids = new Set(geo.features.map((f) => String(f.id)));
    assert.equal(ids.size, layer.count, layer.id + " ids are unique");
    assert.ok(geo.features.every((f) => types[layer.geometry].includes(f.geometry?.type)), layer.id);
    const keys = new Set(geo.features.flatMap((f) => Object.keys(f.properties)));
    for (const field of Object.keys(layer.fields)) assert.ok(keys.has(field), layer.id + "." + field);
    for (const field of layer.measures)
      assert.ok(geo.features.some((f) => Number.isFinite(f.properties[field])), layer.id + "." + field);
    for (const info of Object.values(layer.fields))
      for (const key of ["numerator", "denominator", "flag"])
        if (info.pool?.[key]) assert.ok(keys.has(info.pool[key]), layer.id + " pool " + info.pool[key]);
    const [x0, y0, x1, y1] = layer.bbox;
    assert.ok(x0 >= west - 0.5 && y0 >= south - 0.5 && x1 <= east + 0.5 && y1 <= north + 0.5, layer.id + " bbox");
    if (layer.geometry === "polygon") {
      assert.ok(layer.neighbors, layer.id + " neighbors");
      const graph = read("../public/data/ms/" + layer.neighbors);
      for (const rule of ["queen", "rook"])
        assert.deepEqual(new Set(Object.keys(graph[rule])), ids, layer.id + " " + rule);
    }
    assert.equal(layerMeta(catalog, library, layer.id), layer);
  }
  assert.equal(layerMeta(catalog, library, "tracts"), referenceLayer(catalog));
  const chr = layerMeta(catalog, library, "chr_counties_2025");
  assert.equal(chr.count, 82);
  assert.equal(fieldInfo(catalog, "v085_rawvalue", chr).unit, "%");
  assert.equal(fieldLabel(catalog, "v085_rawvalue", chr), "Uninsured");
  assert.equal(fieldInfo(catalog, "poverty_pct").label, "Population below poverty");
  assert.throws(() => validateLibrary({ layers: [{ id: "tracts", name: "x", geometry: "point", file: "f" }] }, catalog));
  assert.throws(() => validateLibrary({ layers: [{ id: "a", name: "A", geometry: "blob", file: "f" }] }));
});

test("the layer stack keeps order, visibility and its focus layer", async () => {
  const { withLayer, withoutLayer, moveLayer, setVisible, normalizeStack, drawnIds, stackEntry } = await import(
    "../src/core/stack.js"
  );
  let stack = [stackEntry("tracts")];
  stack = withLayer(withLayer(stack, "fire"), "chr");
  assert.deepEqual(drawnIds(stack), ["tracts", "fire", "chr"]);
  assert.equal(withLayer(stack, "fire"), stack);
  stack = moveLayer(stack, "chr", -1);
  assert.deepEqual(drawnIds(stack), ["tracts", "chr", "fire"]);
  assert.equal(moveLayer(stack, "tracts", -1), stack);
  stack = setVisible(stack, "chr", false);
  assert.deepEqual(drawnIds(stack), ["tracts", "fire"]);
  assert.deepEqual(drawnIds(withoutLayer(stack, "fire")), ["tracts"]);
  // Saved stacks: duplicates and unknown layers go; the current layer may stay hidden.
  const saved = [{ id: "a", visible: false }, "b", { id: "a" }, { id: "gone" }, { nope: 1 }];
  const fixed = normalizeStack(saved, "a", (id) => id !== "gone");
  assert.deepEqual(fixed, [{ id: "a", visible: false }, { id: "b", visible: true }]);
  assert.deepEqual(normalizeStack([], "c"), [{ id: "c", visible: true }]);
  assert.deepEqual(normalizeStack(undefined, "tracts"), [{ id: "tracts", visible: true }]);
  // Projects saved before stacking draw just their active layer.
  const old = normalizeState({ active: "q", layers: [{ id: "q", name: "Q", collection: { features: [] } }] }, catalog);
  assert.deepEqual(old.stack, [{ id: "q", visible: true }]);
  assert.deepEqual(normalizeState({}, catalog).stack, [{ id: "tracts", visible: true }]);
});

test("layer groups keep their layers together and hide them", async () => {
  const { dropGroup, dropLayer, groupLayers, isShown, moveGroup, moveLayer, normalizeGroups, normalizeStack, drawnIds, treeRows, ungroup, updateGroup, stackEntry } =
    await import("../src/core/stack.js");
  const ids = (stack) => stack.map((e) => e.id + (e.group ? "@" + e.group : "")).join(" ");
  // Bottom to top: a b c d.
  let stack = ["a", "b", "c", "d"].map((id) => stackEntry(id));
  let groups = [];
  // Grouping b and d pulls b up next to d, the topmost.
  ({ stack, groups } = groupLayers(stack, groups, ["b", "d"], "Health"));
  assert.equal(ids(stack), "a c b@g1 d@g1");
  assert.deepEqual(groups, [{ id: "g1", name: "Health", open: true, visible: true }]);
  // The tree lists top first, the group with its layers.
  const rows = treeRows(stack, groups);
  assert.deepEqual(
    rows.map((r) => (r.kind === "group" ? r.group.name + "[" + r.layers.map((e) => e.id) + "]" : r.entry.id)),
    ["Health[d,b]", "c", "a"],
  );
  // A hidden group hides its layers, whatever their own boxes say.
  groups = updateGroup(groups, "g1", { visible: false });
  assert.deepEqual(drawnIds(stack, groups), ["a", "c"]);
  assert.equal(isShown(stack[2], groups), false);
  groups = updateGroup(groups, "g1", { visible: true });
  // Dragging c above d puts it in the group; below a takes it out to the bottom.
  stack = dropLayer(stack, "c", { id: "d" }, "above");
  assert.equal(ids(stack), "a b@g1 d@g1 c@g1");
  stack = dropLayer(stack, "c", { id: "a" }, "below");
  assert.equal(ids(stack), "c a b@g1 d@g1");
  // Dropped on the group itself, a layer goes to its top.
  stack = dropLayer(stack, "a", { group: "g1" });
  assert.equal(ids(stack), "c b@g1 d@g1 a@g1");
  assert.equal(dropLayer(stack, "a", { id: "a" }), stack);
  // Beside a group: next to the whole group, outside it.
  assert.equal(ids(dropLayer(stack, "a", { beside: "g1" }, "above")), "c b@g1 d@g1 a");
  assert.equal(ids(dropLayer(stack, "a", { beside: "g1" }, "below")), "c a b@g1 d@g1");
  // Moving: within the group it swaps; at the edge it steps out; outside it steps over the group.
  stack = moveLayer(stack, "d", 1);
  assert.equal(ids(stack), "c b@g1 a@g1 d@g1");
  stack = moveLayer(stack, "d", 1);
  assert.equal(ids(stack), "c b@g1 a@g1 d");
  stack = moveLayer(stack, "c", 1);
  assert.equal(ids(stack), "b@g1 a@g1 c d");
  stack = moveLayer(stack, "c", -1);
  assert.equal(ids(stack), "c b@g1 a@g1 d");
  // A group moves as a block, past the next row.
  stack = moveGroup(stack, "g1", 1);
  assert.equal(ids(stack), "c d b@g1 a@g1");
  stack = moveGroup(stack, "g1", -1);
  stack = moveGroup(stack, "g1", -1);
  assert.equal(ids(stack), "b@g1 a@g1 c d");
  assert.equal(moveGroup(stack, "g1", -1), stack);
  // Dragging a group: above a layer, or below another group's layer (the whole group).
  assert.equal(ids(dropGroup(stack, "g1", { id: "d" }, "above")), "c d b@g1 a@g1");
  assert.equal(ids(dropGroup(stack, "g1", { id: "c" }, "above")), "c b@g1 a@g1 d");
  const two = groupLayers(stack, groups, ["c", "d"], "Other");
  assert.equal(ids(two.stack), "b@g1 a@g1 c@g2 d@g2");
  assert.equal(ids(dropGroup(two.stack, "g1", { id: "c" }, "above")), "c@g2 d@g2 b@g1 a@g1");
  assert.equal(ids(dropGroup(two.stack, "g2", { group: "g1" }, "below")), "c@g2 d@g2 b@g1 a@g1");
  assert.equal(dropGroup(two.stack, "g1", { id: "a" }, "above"), two.stack);
  // Removing a group keeps its layers, ungrouped.
  const out = ungroup(stack, groups, "g1");
  assert.equal(ids(out.stack), "b a c d");
  assert.deepEqual(out.groups, []);
  // Saved groups and stacks made safe: missing groups dropped, members pulled together.
  assert.deepEqual(normalizeGroups([{ id: "g1", name: "A", open: false }, { id: "g1" }, null, { name: "x" }]), [
    { id: "g1", name: "A", open: false, visible: true },
  ]);
  const fixed = normalizeStack(
    [{ id: "a", group: "g1" }, { id: "b" }, { id: "c", group: "g1" }, { id: "d", group: "g9" }],
    "a",
    () => true,
    [{ id: "g1" }],
  );
  assert.equal(ids(fixed), "b a@g1 c@g1 d");
  // Empty groups list first.
  assert.deepEqual(treeRows([stackEntry("a")], [{ id: "g2", name: "Empty", open: true, visible: true }]).map((r) => r.kind), ["group", "layer"]);
});

test("tile layers read feature-state from their source layer and join the library", async () => {
  const { layerSpecs } = await import("../src/map/layer-specs.js");
  const { loadLibrary } = await import("../src/catalog/catalog.js");
  const colors = { outline: "#000", pointStroke: "#fff", selected: "#111", neighbor: "#222" };
  const tiled = { sourceLayer: "tracts" };
  const specs = layerSpecs("t", "polygon", colors, { label: "name" }, tiled);
  assert.deepEqual(specs.map((s) => [s.id, s.band, s.interactive]), [
    ["lyr-t-fill", "area", true], ["lyr-t-outline", "area", false],
    ["lyr-t-neighbor", "point", false], ["lyr-t-selected", "point", false],
  ]);
  assert.ok(specs.every((s) => s.spec["source-layer"] === "tracts"), "every layer reads the tiles' layer");
  assert.deepEqual(specs[0].spec.paint["fill-color"], ["coalesce", ["feature-state", "color"], "rgba(0,0,0,0)"]);
  const faded = layerSpecs("t", "polygon", colors, { fillOpacity: 0.5, faded: true }, tiled)[0].spec.paint;
  assert.deepEqual(faded["fill-opacity"], ["case", ["boolean", ["feature-state", "out"], false], 0.08, 0.5]);
  const hatch = layerSpecs("t", "polygon", colors, { hatch: true }, tiled).find((s) => s.id === "lyr-t-hatch");
  assert.ok(hatch && !hatch.spec.filter, "the hatch shows by feature-state, not a filter");
  // Delaware's catalog adds its tile layer to the library, hidden.
  const de = { ...read("../public/data/de/catalog.json"), path: "data/de/" };
  const files = { "data/de/layers/library.json": "../public/data/de/layers/library.json", "data/de/tiles/tiles.json": "../public/data/de/tiles/tiles.json" };
  const library = await loadLibrary(async (p) => read(files[p]), de);
  const meta = library.layers.find((l) => l.id === "tracts_tiles");
  assert.ok(meta.tiled && meta.hidden && meta.count === 262 && meta.fields[meta.labelField]);
  assert.equal(library.layers.filter((l) => l.id === "tracts_tiles").length, 1);
});

test("map layers for a stacked layer, by kind and band", async () => {
  const { layerSpecs, kindOf, orderMapLayers, sourceId } = await import("../src/map/layer-specs.js");
  const colors = { outline: "#000", pointStroke: "#fff" };
  const ids = (kind) => layerSpecs("x", kind, colors).map((s) => [s.id, s.band, s.interactive]);
  assert.deepEqual(ids("polygon"), [["lyr-x-fill", "area", true], ["lyr-x-outline", "area", false]]);
  assert.deepEqual(ids("point"), [["lyr-x-point", "point", true]]);
  assert.deepEqual(ids("line"), [["lyr-x-line", "area", true]]);
  assert.equal(ids("mixed").length, 4);
  assert.ok(layerSpecs("x", "mixed", colors).every((s) => s.spec.filter && s.spec.source === sourceId("x")));
  assert.ok(layerSpecs("x", "polygon", colors).every((s) => !s.spec.filter));
  const fill = layerSpecs("x", "polygon", colors, { fillOpacity: 0.5 })[0].spec.paint;
  assert.equal(fill["fill-opacity"], 0.5);
  // While a filter dims what it leaves out, opacity reads each feature.
  const faded = layerSpecs("x", "polygon", colors, { fillOpacity: 0.5, faded: true })[0].spec.paint;
  assert.deepEqual(faded["fill-opacity"], ["case", ["==", ["get", "__rumb_out"], true], 0.08, 0.5]);
  assert.equal(layerSpecs("x", "point", colors)[0].spec.paint["circle-stroke-color"], "#fff");
  const g = (type) => ({ geometry: { type } });
  assert.equal(kindOf([g("Polygon"), g("MultiPolygon")]), "polygon");
  assert.equal(kindOf([g("Point")]), "point");
  assert.equal(kindOf([g("Point"), g("Polygon")]), "mixed");
  assert.equal(kindOf([]), "mixed");
  const specs = { a: layerSpecs("a", "polygon", colors), b: layerSpecs("b", "point", colors), c: layerSpecs("c", "polygon", colors) };
  // Points draw above every polygon; polygons follow the stack.
  assert.deepEqual(orderMapLayers(["a", "b", "c"], (id) => specs[id]), [
    "lyr-a-fill", "lyr-a-outline", "lyr-c-fill", "lyr-c-outline", "lyr-b-point",
  ]);
});

test("popups list a layer's catalog fields, formatted", async () => {
  const { popupRows, formatValue, featureTitle } = await import("../src/catalog/popup.js");
  const meta = {
    labelField: "name",
    popupFields: ["name", "rate", "income", "beds", "site", "phone", "empty"],
    fields: {
      name: { label: "Name" },
      rate: { label: "Uninsured", format: "percent", unit: "%" },
      income: { label: "Income", format: "currency" },
      beds: { label: "Beds", format: "integer" },
      site: { label: "Website", format: "url" },
      phone: { label: "Phone", format: "phone" },
      empty: { label: "Empty" },
    },
  };
  const props = { name: "A", rate: 15.4056, income: 44385, beds: 120, site: "http://x.org", phone: "(601) 555-1234", empty: null };
  const rows = popupRows(meta, props, { skip: ["name"] });
  assert.deepEqual(
    rows.map((r) => [r.label, r.text, r.href]),
    [
      ["Uninsured", "15.4%", null],
      ["Income", "$44,385", null],
      ["Beds", "120", null],
      ["Website", "http://x.org", "http://x.org"],
      ["Phone", "(601) 555-1234", "tel:6015551234"],
    ],
  );
  // Layers without popup fields list their first fields, skipping bookkeeping.
  assert.deepEqual(
    popupRows(null, { __rumb_id: "1", a_b: 2, c: "x" }).map((r) => r.label),
    ["a b", "c"],
  );
  assert.equal(formatValue(NaN), null);
  assert.equal(featureTitle({ NAME: "B" }, "7", "name"), "B");
  assert.equal(featureTitle({}, "7", "name"), "Feature 7");
});

test("category colors and the fields that can carry them", async () => {
  const { categories, categoryFields, OTHER_COLOR, QUALITATIVE } = await import("../src/map/classify.js");
  const c = categories(["b", "a", "b", "c", null, "b", "a"]);
  assert.deepEqual(c.items.map((x) => [x.value, x.count]), [["b", 3], ["a", 2], ["c", 1]]);
  assert.equal(c.colorOf("b"), QUALITATIVE[0]);
  assert.equal(c.colorOf(null), null);
  const many = categories("abcdefghij".split(""));
  assert.equal(many.items.length, 8);
  assert.deepEqual(many.items.at(-1), { value: "Other", color: OTHER_COLOR, count: 3, label: "Other", other: true });
  assert.equal(many.colorOf("j"), OTHER_COLOR);
  const features = [
    { properties: { type: "x", name: "1", n: 1 } },
    { properties: { type: "y", name: "2", n: 2 } },
    { properties: { type: "x", name: "3", n: 3 } },
  ];
  assert.deepEqual(categoryFields(features, 2), ["type"]);
});

test("point shapes are distance fields centred in their image", async () => {
  const { shapeDistance, shapeImage, SHAPES, SIZE } = await import("../src/map/shapes.js");
  for (const shape of SHAPES) {
    assert.ok(shapeDistance(shape, 0, 0) < 0, shape + " centre is inside");
    for (const [x, y] of [[11, 0], [-11, 0], [0, 11], [0, -11]])
      assert.ok(shapeDistance(shape, x, y) > 0, `${shape} (${x}, ${y}) is outside`);
    const img = shapeImage(shape);
    assert.equal(img.data.length, (SIZE * 2) ** 2 * 4);
    const alpha = (col, row) => img.data[(row * SIZE * 2 + col) * 4 + 3];
    assert.ok(alpha(SIZE, SIZE) > 191 && alpha(0, 0) < 191, shape);
  }
});

test("a layer's look becomes MapLibre paint, shapes and labels", async () => {
  const { entryStyle, layerSpecs, specShape } = await import("../src/map/layer-specs.js");
  const colors = { outline: "#000", pointStroke: "#fff", label: "#ccc", halo: "#111" };
  const entry = { id: "x", style: { opacity: 0.5, size: 9, shape: "triangle", outline: 2 }, label: "name" };
  const points = layerSpecs("x", "point", colors, entryStyle(entry, "point"));
  assert.deepEqual(points.map((s) => s.id + ":" + s.spec.type), ["lyr-x-shape:symbol", "lyr-x-label:symbol"]);
  assert.equal(points[0].spec.layout["icon-size"], 9 / 8);
  assert.equal(points[0].spec.paint["icon-opacity"], 0.5);
  assert.equal(points[1].band, "label");
  const areas = layerSpecs("x", "polygon", colors, entryStyle(entry, "polygon"));
  assert.equal(areas[0].spec.paint["fill-opacity"], 0.5);
  assert.equal(areas[1].spec.paint["line-width"], 2);
  // Changing only a number keeps the layers; a shape or label rebuilds them.
  const plain = layerSpecs("x", "point", colors, entryStyle({ style: { size: 4 } }, "point"));
  assert.equal(specShape(plain), specShape(layerSpecs("x", "point", colors)));
  assert.notEqual(specShape(plain), specShape(points));
});

test("strokes, dashes, caps and rotation reach MapLibre", async () => {
  const { entryStyle, layerSpecs, DASHES } = await import("../src/map/layer-specs.js");
  const colors = { outline: "#000", pointStroke: "#fff", label: "#ccc", halo: "#111" };
  const spec = (kind, style, suffix) => layerSpecs("x", kind, colors, entryStyle({ style }, kind)).find((s) => s.id === "lyr-x-" + suffix).spec;
  // Polygon outlines: opacity, dash and round caps for dots.
  const outline = spec("polygon", { outlineOpacity: 0.4, dash: "dot", outline: 1.5 }, "outline");
  assert.equal(outline.paint["line-opacity"], 0.4);
  assert.deepEqual(outline.paint["line-dasharray"], DASHES.dot);
  assert.equal(outline.layout["line-cap"], "round");
  const plain = spec("polygon", {}, "outline");
  assert.equal(plain.paint["line-opacity"], 0.68);
  assert.equal(plain.layout, undefined);
  assert.equal(plain.paint["line-dasharray"], undefined);
  assert.equal(spec("polygon", { outline: 2 }, "outline").paint["line-opacity"], 0.9);
  // Lines: dash and cap.
  const line = spec("line", { dash: "dash", cap: "butt" }, "line");
  assert.deepEqual(line.paint["line-dasharray"], DASHES.dash);
  assert.equal(line.layout["line-cap"], "butt");
  assert.equal(spec("line", { dash: "dashdot", cap: "butt" }, "line").layout["line-cap"], "round");
  // Points: the outline is the stroke; shapes rotate.
  const circle = spec("point", { outline: 2.5, outlineColor: "#ff0000" }, "point");
  assert.equal(circle.paint["circle-stroke-width"], 2.5);
  assert.equal(circle.paint["circle-stroke-color"], "#ff0000");
  const star = spec("point", { shape: "star", rotation: 45, outline: 0 }, "shape");
  assert.equal(star.layout["icon-image"], "rumb-shape-star");
  assert.equal(star.layout["icon-rotate"], 45);
  assert.equal(star.paint["icon-halo-width"], 0);
  assert.equal(spec("point", { shape: "star" }, "shape").layout["icon-rotate"], undefined);
  // Unknown values are ignored.
  assert.equal(entryStyle({ style: { dash: "constructor", cap: "toString" } }, "line").dash, undefined);
});

test("exported features carry their fields, look and distance", async () => {
  const { exportFeatures, featuresCSV, featuresGeoJSON, exportName } = await import("../src/data/export.js");
  const features = [
    { type: "Feature", id: "1", properties: { name: "A, Inc", n: 2, __rumb_color: "#000" }, geometry: { type: "Point", coordinates: [-90.1, 32.2] } },
    { type: "Feature", id: "2", properties: { name: "B", n: 5 }, geometry: { type: "Point", coordinates: [-90.3, 32.4] } },
  ];
  const drawn = [{ properties: { __rumb_id: "1", __rumb_color: "#ff0000", __rumb_class: 2 } }];
  const out = exportFeatures(features, { ids: new Set(["1"]), drawn, distances: new Map([["1", 3.14159]]), idOf: (f) => String(f.id) });
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].properties, { name: "A, Inc", n: 2, style_color: "#ff0000", style_class: 2, distance_mi: 3.142 });
  assert.equal(featuresCSV(out), 'id,name,n,style_color,style_class,distance_mi,lon,lat\r\n1,"A, Inc",2,#ff0000,2,3.142,-90.1,32.2');
  assert.equal(JSON.parse(featuresGeoJSON(out)).features[0].id, "1");
  assert.equal(exportFeatures(features, { idOf: (f) => String(f.id) }).length, 2);
  assert.equal(exportName("fire stations/2020", "filtered"), "fire_stations_2020-filtered");
});

test("the tract tables join to every tract and describe each field", async () => {
  const { validateTables } = await import("../src/catalog/catalog.js");
  const ref = referenceLayer(catalog);
  const index = validateTables(read("../public/data/ms/" + ref.tables));
  const tracts = read("../public/data/ms/tracts.geojson").features.map((f) => f.properties.GEOID);
  const sha = (buf) => createHash("sha256").update(buf).digest("hex");
  for (const table of index.tables) {
    assert.ok(table.file.startsWith("tables/"), table.id);
    const text = readFileSync(new URL("../public/data/ms/" + table.file, import.meta.url));
    assert.equal(sha(text), index.assets[table.file.slice("tables/".length)].sha256, table.id + " checksum");
    const data = JSON.parse(text);
    assert.deepEqual(data.ids, tracts, table.id + " rows follow the tracts");
    for (const [name, values] of Object.entries(data.columns)) {
      assert.equal(values.length, tracts.length, name);
      assert.ok(table.fields[name], table.id + " describes " + name);
      assert.ok(values.every((v) => v === null || Number.isFinite(v)), name + " is numeric");
    }
    for (const measure of table.measures) {
      const info = table.fields[measure];
      for (const key of ["moe", "count", "universe", "lcl", "ucl"])
        if (info[key]) assert.ok(data.columns[info[key]], measure + "." + key);
      if (info.pool) assert.ok(data.columns[info.pool.weight], measure + " pools by a weight it ships");
      // Table fields never shadow the reference layer's own.
      assert.ok(!ref.fields[measure], measure);
    }
  }
  const places = index.tables.find((t) => t.id === "places");
  assert.ok(places.modelBased, "PLACES estimates are marked model-based");
  assert.equal(read("../public/data/ms/" + places.file).columns.places_diabetes.filter((v) => v === null).length, 8);
  const [west, south, east, north] = catalog.region.bounds.flat();
  for (const [layer, entry] of Object.entries(index.centers)) {
    const c = read("../public/data/ms/" + entry.file);
    assert.equal(c.ids.length, layer === "tracts" ? 878 : 82, layer);
    c.lon.forEach((x, i) => assert.ok(x > west && x < east && c.lat[i] > south && c.lat[i] < north, layer + " " + c.ids[i]));
  }
});

test("a state names the fields its views and comparisons use", async () => {
  const { stateFields } = await import("../src/core/state.js");
  const state = {
    measure: "acs_uninsured_pct",
    layerViews: { chr: { measure: "v138_rawvalue" }, other: { measure: "" } },
    comparisons: { tracts: { components: [{ field: "places_diabetes" }, { field: "poverty_pct" }] } },
  };
  assert.deepEqual(stateFields(state), ["acs_uninsured_pct", "v138_rawvalue", "places_diabetes", "poverty_pct"]);
});

test("deleting a layer names what uses it and takes its settings along", () => {
  const scene = (...ids) => ({ stage: { type: "map", snapshot: { stack: ids.map((id) => ({ id })) } } });
  const state = {
    layers: [
      { id: "q1", name: "Clinics", sql: "SELECT 1" },
      { id: "county", name: "Counties", geo: { level: "county" } },
      { id: "q2", name: "Joined", sql: 'SELECT * FROM "county" JOIN t USING (GEOID)' },
      { id: "q3", name: "Not it", sql: "SELECT * FROM county_2" },
    ],
    stories: [{ title: "Access", scenes: [scene("q1", "tracts"), scene("q1"), { stage: { type: "text" } }] }, { title: "Other", scenes: [scene("tracts")] }],
    layouts: [
      { name: "Handout", items: [{ type: "legend", layers: ["q1"] }] },
      { name: "Poster", items: [{ type: "map", scene: { kind: "layers", layers: ["q3"] } }] },
    ],
    layerViews: { q1: { measure: "a" }, q2: { measure: "b" } },
    comparisons: { q1: {} },
  };
  assert.deepEqual(layerUses(state, state.layers[0]), ["2 scenes in the story “Access”", "the print layout “Handout”"]);
  assert.deepEqual(layerUses(state, state.layers[1]), ["the layer “Joined”"]);
  assert.deepEqual(layerUses(state, state.layers[2]), []);
  assert.deepEqual(layerUses({}, { id: "x" }), []);
  const patch = withoutProjectLayer(state, "q1");
  assert.deepEqual(patch.layers.map((l) => l.id), ["county", "q2", "q3"]);
  assert.deepEqual(patch.layerViews, { q2: { measure: "b" } });
  assert.deepEqual(patch.comparisons, {});
});
