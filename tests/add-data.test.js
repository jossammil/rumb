import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  addVarsToGeoSpec,
  defaultCountySpec,
  describeGeoLayer,
  geoLayerCredit,
  layerCredit,
  queryLabelField,
  queryLayerMeta,
  geoLayerId,
  migrateLegacyState,
  normalizeGeoSpec,
  removeVarFromGeoSpec,
} from "../src/core/geo-layers.js";
import { resolveLayerColumns } from "../src/catalog/geo-catalog.js";
import { defaults, normalizeState } from "../src/core/state.js";
import { decodeShare, encodeShare, geoLayersOf, readShare, shareState } from "../src/core/share.js";
import { palettes } from "../src/map/classify.js";

const readJSON = (rel) => JSON.parse(readFileSync(new URL(rel, import.meta.url), "utf8"));
const msCatalog = readJSON("../public/data/ms/catalog.json");
const msGeo = readJSON("../public/data/ms/geo/catalog.json");

test("normalizeGeoSpec validates, deduplicates, and rejects invalid boundary specs", () => {
  assert.equal(normalizeGeoSpec(null), null);
  assert.equal(normalizeGeoSpec({ kind: "other", level: "county" }), null);
  assert.equal(normalizeGeoSpec({ kind: "geo", level: "" }), null);

  const spec = normalizeGeoSpec({
    kind: "geo",
    level: "county",
    vars: [
      { var: "v085_rawvalue", year: 2025 },
      { var: "v085_rawvalue", year: 2025 }, // duplicate
      { var: "census_density", year: 2020 },
      { var: "bad_year", year: 9999 }, // dropped
    ],
  });
  assert.deepEqual(spec, {
    kind: "geo",
    level: "county",
    vars: [
      { var: "v085_rawvalue", year: 2025 },
      { var: "census_density", year: 2020 },
    ],
  });
});

test("geoLayerId, variable updates, subtitle, and attribution work cleanly", () => {
  assert.equal(geoLayerId("county", ["tracts"]), "county");
  assert.equal(geoLayerId("county", ["tracts", "county"]), "county_2");
  assert.equal(geoLayerId("county", ["tracts", "county", "county_2"]), "county_3");

  const start = { kind: "geo", level: "county", vars: [{ var: "v085_rawvalue", year: 2025 }] };
  const added = addVarsToGeoSpec(start, [
    { var: "v085_rawvalue", year: 2025 },
    { var: "census_density", year: 2020 },
  ]);
  assert.equal(added.vars.length, 2);

  const removed = removeVarFromGeoSpec(added, "v085_rawvalue", 2025);
  assert.deepEqual(removed.vars, [{ var: "census_density", year: 2020 }]);

  assert.equal(
    describeGeoLayer({ geo: added, collection: { features: new Array(82) } }, msGeo),
    "Counties · 2 variables",
  );
  assert.equal(
    describeGeoLayer({ geo: { kind: "geo", level: "county", vars: [] }, collection: { features: new Array(82) } }, msGeo),
    "Counties · 82 counties",
  );

  const resolved = resolveLayerColumns(msGeo, "county", added.vars);
  const credit = geoLayerCredit(msGeo, "county", resolved.items);
  assert.ok(credit.includes("County Health Rankings"));
  assert.ok(credit.includes("MARIS"));
});

test("migrateLegacyState upgrades legacy county and district layers while keeping points and bundled archives", () => {
  const legacySaved = {
    ...defaults(msCatalog),
    active: "census_county_poverty_2020",
    measure: "poverty_pct",
    stack: [
      { id: "tracts", visible: true },
      { id: "fire_stations_2020", visible: true },
      { id: "census_county_poverty_2020", visible: true, style: { opacity: 0.8 } },
      { id: "chancery_court_districts_2005", visible: false },
    ],
    layerViews: {
      tracts: { measure: "poverty_pct" },
    },
    filter: { kind: "buffer", layer: "census_county_poverty_2020", ids: ["28049"], miles: 10 },
  };

  const { state, migrated } = migrateLegacyState(legacySaved, msGeo, { skipIds: new Set(["tracts"]) });
  assert.equal(migrated.length, 2);
  assert.equal(state.active, "county");
  assert.equal(state.measure, "census_poverty_pct");
  assert.equal(state.filter.layer, "county");

  const stackIds = state.stack.map((e) => e.id);
  assert.deepEqual(stackIds, ["tracts", "fire_stations_2020", "county", "chancery_court"]);
  assert.equal(state.stack[2].style.opacity, 0.8);
  assert.equal(state.stack[3].visible, false);

  const countyLayer = state.layers.find((l) => l.id === "county");
  assert.equal(countyLayer.geo.kind, "geo");
  assert.equal(countyLayer.geo.level, "county");
  assert.ok(countyLayer.geo.vars.some((v) => v.var === "census_poverty_pct" && v.year === 2020));

  const chanceryLayer = state.layers.find((l) => l.id === "chancery_court");
  assert.equal(chanceryLayer.geo.level, "chancery_court");
  assert.deepEqual(chanceryLayer.geo.vars, []);

  // Skipping bundled legacy IDs leaves them untouched.
  const kept = migrateLegacyState(
    { ...defaults(msCatalog), active: "chr_counties_2025", stack: [{ id: "tracts", visible: true }, { id: "chr_counties_2025", visible: true }] },
    msGeo,
    { skipIds: new Set(["tracts", "chr_counties_2025"]) },
  );
  assert.equal(kept.migrated.length, 0);
  assert.equal(kept.state.active, "chr_counties_2025");
});

test("geo boundary layers round-trip cleanly in normalizeState and compact #state= share links", async () => {
  const geoLayer = {
    id: "county",
    name: "Counties",
    geo: {
      kind: "geo",
      level: "county",
      vars: [
        { var: "v085_rawvalue", year: 2025 },
        { var: "census_density", year: 2020 },
      ],
    },
    collection: { type: "FeatureCollection", features: [] },
  };
  const state = normalizeState(
    {
      active: "county",
      measure: "v085_rawvalue",
      layers: [geoLayer, { id: "bad_geo", name: "Bad", geo: { kind: "geo", level: "" }, collection: { features: [] } }],
      stack: [
        { id: "tracts", visible: true },
        { id: "county", visible: true },
      ],
    },
    msCatalog,
  );
  assert.equal(state.layers.length, 1);
  assert.equal(state.layers[0].id, "county");
  assert.equal(state.stack.length, 2);

  const shared = shareState(state, {
    camera: { center: [-89.75, 32.5], zoom: 7 },
    isShared: (id) => id === "tracts" || id === "county",
    reference: "tracts",
  });
  assert.equal(shared.geo.length, 1);
  assert.deepEqual(shared.geo[0], {
    i: "county",
    n: "Counties",
    l: "county",
    v: [
      ["v085_rawvalue", 2025],
      ["census_density", 2020],
    ],
  });

  const { text } = await encodeShare(shared);
  assert.ok(text.length < 500, "compact share link without geometry bytes");
  const decoded = await decodeShare(text);
  const backGeo = geoLayersOf(decoded);
  assert.equal(backGeo.length, 1);
  assert.deepEqual(backGeo[0].geo, geoLayer.geo);

  const { state: patch } = readShare(decoded, {
    known: (id) => id === "tracts" || backGeo.some((l) => l.id === id),
    palettes: Object.keys(palettes),
    region: "ms",
  });
  assert.equal(patch.active, "county");
  assert.equal(patch.measure, "v085_rawvalue");
});

test("defaultCountySpec picks a default county choropleth indicator and population for each region", () => {
  const deGeo = readJSON("../public/data/de/geo/catalog.json");
  for (const gc of [msGeo, deGeo]) {
    const starter = defaultCountySpec(gc);
    assert.ok(starter);
    assert.equal(starter.id, "county");
    assert.equal(starter.geo.level, "county");
    assert.ok(starter.geo.vars.length >= 2);
    assert.ok(starter.measure);
    assert.ok(starter.geo.vars.some((v) => v.var === starter.measure));
  }
});

test("a query layer keeps only what its result has from the boundary it is drawn on", () => {
  const vars = [
    { var: "v085_rawvalue", year: 2025 },
    { var: "census_density", year: 2020 },
  ];
  const boundary = {
    geo: { kind: "geo", level: "county", vars },
    meta: {
      id: "county",
      name: "Counties",
      geometry: "polygon",
      idField: "geoid",
      labelField: "name",
      groupField: "region",
      populationField: "census_total_population",
      vintage: "2020, 2025",
      credit: "everything",
      bbox: [0, 0, 1, 1],
      popupFields: ["name", "v085_rawvalue", "census_density"],
      measures: ["v085_rawvalue", "census_density"],
      fields: { name: { label: "County" }, v085_rawvalue: { label: "Uninsured" }, census_density: { label: "Density" } },
    },
  };
  const col = (name, type = "DOUBLE") => ({ name, type });

  // Only the ID and the reader's own columns: nothing of the boundary's data is claimed.
  const own = queryLayerMeta(msGeo, boundary, {
    columns: [col("geoid", "VARCHAR"), col("clinic", "VARCHAR"), col("visits", "BIGINT")],
    sql: "SELECT geoid, clinic, visits FROM mine",
    name: "Visits",
    count: 3,
  });
  assert.equal(own.labelField, "clinic");
  assert.deepEqual(own.popupFields, ["visits"]);
  assert.deepEqual(own.measures, []);
  assert.deepEqual(own.fields, {});
  assert.equal(own.count, 3);
  assert.equal(own.name, "Visits");
  for (const gone of ["vintage", "bbox", "id", "groupField", "populationField"]) assert.ok(!(gone in own), gone);
  assert.ok(own.credit.includes("U.S. Census Bureau"), "the boundary keeps its credit");
  assert.ok(!own.credit.includes("County Health Rankings"), "a source the query never read is not credited");

  // A variable the query returns, or only computes from, is credited.
  for (const [columns, sql] of [
    [[col("geoid", "VARCHAR"), col("name", "VARCHAR"), col("v085_rawvalue")], "SELECT * FROM county"],
    [[col("geoid", "VARCHAR"), col("name", "VARCHAR"), col("pct")], "SELECT geoid, name, v085_rawvalue * 100 AS pct FROM county"],
  ]) {
    const kept = queryLayerMeta(msGeo, boundary, { columns, sql, name: "Q", count: 82 });
    assert.equal(kept.labelField, "name");
    assert.ok(kept.credit.includes("County Health Rankings"));
  }

  assert.equal(queryLabelField([col("GEOID", "VARCHAR"), col("county_fips", "VARCHAR"), col("n", "BIGINT")], { idField: "geoid" }), null);
  assert.equal(layerCredit({ dataSource: "MSDH 2024", meta: { credit: "MARIS" } }), "MSDH 2024 · MARIS");
  assert.equal(layerCredit({ dataSource: "", meta: null }), "");
});
