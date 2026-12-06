import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parquetReadObjects } from "hyparquet";
import {
  loadGeoCatalog,
  validateGeoCatalog,
  levelById,
  levelsByCategory,
  sourceById,
  variableById,
  availabilitiesFor,
  availabilityFor,
  yearsFor,
  variablesForLevel,
  topicsForLevel,
  searchCatalogVariables,
  companionColumns,
  resolveLayerColumns,
  fieldMetaFor,
  geoTableSQL,
  boundaryViewSQL,
  migrateLegacyLayer,
} from "../src/catalog/geo-catalog.js";

const readJSON = (rel) => JSON.parse(readFileSync(new URL(rel, import.meta.url), "utf8"));
const readBuf = (rel) => {
  const b = readFileSync(new URL(rel, import.meta.url));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
};

const msCat = readJSON("../public/data/ms/catalog.json");
const deCat = readJSON("../public/data/de/catalog.json");
const msGeo = readJSON("../public/data/ms/geo/catalog.json");
const deGeo = readJSON("../public/data/de/geo/catalog.json");

test("loadGeoCatalog and validateGeoCatalog accept committed ms and de geo-catalogs", async () => {
  const loaded = await loadGeoCatalog(async (p) => readJSON("../public/" + p), { ...msCat, path: "data/ms/" });
  assert.equal(loaded.region.id, "ms");
  assert.equal(loaded.levels.length, 12);
  assert.equal(Object.keys(loaded.sources).length, 5);
  assert.ok(loaded.variables.length >= 130);

  const loadedDe = await loadGeoCatalog(async (p) => readJSON("../public/" + p), { ...deCat, path: "data/de/" });
  assert.equal(loadedDe.region.id, "de");
  assert.equal(loadedDe.levels.length, 3);
  assert.equal(Object.keys(loadedDe.sources).length, 4);
  assert.ok(loadedDe.variables.length >= 115);

  // Catalog without geoCatalog returns null.
  assert.equal(await loadGeoCatalog(async () => {}, { region: { id: "x" } }), null);
});

test("validateGeoCatalog rejects malformed catalogs with clear errors", () => {
  assert.throws(() => validateGeoCatalog(null), /root object/);
  assert.throws(() => validateGeoCatalog({ ...msGeo, version: 2 }), /version 1/);
  assert.throws(() => validateGeoCatalog({ ...msGeo, levels: [] }), /levels/);
  assert.throws(
    () => validateGeoCatalog({ ...msGeo, levels: [msGeo.levels[0], msGeo.levels[0]] }),
    /unique level id/,
  );
  assert.throws(
    () =>
      validateGeoCatalog({
        ...msGeo,
        variables: [
          {
            var: "bad",
            label: "Bad",
            topic: "Test",
            source: "no_such_source",
            availability: [{ level: "county", year: 2024, file: "data/source=x/level=county/year=2024.parquet", column: "bad", boundary: "county2024" }],
          },
        ],
      }),
    /source/,
  );
  assert.throws(
    () =>
      validateGeoCatalog({
        ...msGeo,
        variables: [
          {
            var: "bad_path",
            label: "Bad path",
            topic: "Test",
            source: "chr",
            availability: [{ level: "county", year: 2025, file: "tables/flat.parquet", column: "x", boundary: "county2024" }],
          },
        ],
      }),
    /data file/,
  );
});

test("level, topic, source, and variable-first search queries work across ms and de", () => {
  const { admin, district } = levelsByCategory(msGeo);
  assert.deepEqual(admin.map((l) => l.id), ["state", "county", "tract"]);
  assert.equal(district.length, 9);
  assert.ok(district.some((l) => l.id === "school_district"));
  assert.equal(levelById(msGeo, "county").count, 82);
  assert.equal(sourceById(msGeo, "places").modelBased, true);

  // Topics and filtered variable listing on tracts.
  const tractTopics = topicsForLevel(msGeo, "tract");
  assert.ok(tractTopics.includes("Social & economic"));
  assert.ok(tractTopics.includes("Health outcomes"));
  const diabetes = variablesForLevel(msGeo, "tract", { query: "diabetes" });
  assert.equal(diabetes.length, 1);
  assert.equal(diabetes[0].variable.var, "places_diabetes");
  assert.deepEqual(diabetes[0].years, [2025]);

  // Multi-level availability: census_population is on both county and school_district in MS.
  const pop = variableById(msGeo, "census_population");
  assert.ok(pop);
  assert.deepEqual(
    availabilitiesFor(msGeo, "census_population").map((a) => a.level),
    ["county", "school_district"],
  );
  assert.deepEqual(yearsFor(msGeo, "census_population", "county"), [2020]);
  assert.equal(availabilityFor(msGeo, "census_population", "school_district").boundary, "school2020");

  // Variable-first search ranks label matches and includes level availability chips.
  const hits = searchCatalogVariables(msGeo, "Population (2020)");
  assert.equal(hits[0].variable.var, "census_population");
  assert.equal(hits[0].availabilities.length, 2);

  // Delaware has only admin levels (state, county, tract).
  assert.deepEqual(levelsByCategory(deGeo).admin.map((l) => l.id), ["state", "county", "tract"]);
  assert.equal(levelsByCategory(deGeo).district.length, 0);
});

test("companionColumns and fieldMetaFor preserve uncertainty and pooling metadata", () => {
  const pov = variableById(msGeo, "poverty_pct");
  assert.deepEqual(companionColumns(pov), ["poverty_moe", "poverty_count", "poverty_universe"]);

  const chrUninsured = variableById(msGeo, "v085_rawvalue");
  assert.deepEqual(companionColumns(chrUninsured), ["v085_numerator", "v085_denominator"]);

  const resolved = resolveLayerColumns(msGeo, "tract", [
    { var: "poverty_pct", year: 2024 },
    { var: "places_diabetes", year: 2025 },
  ]);
  assert.equal(resolved.files.length, 2);
  const povMeta = fieldMetaFor(msGeo, resolved.items[0]);
  assert.equal(povMeta.poverty_pct.moe, "poverty_moe");
  assert.equal(povMeta.poverty_pct.count, "poverty_count");
  assert.equal(povMeta.poverty_pct.vintage, "2024");
  assert.equal(povMeta.poverty_moe.role, "meta");

  const diabMeta = fieldMetaFor(msGeo, resolved.items[1]);
  assert.equal(diabMeta.places_diabetes.lcl, "places_diabetes_lcl");
  assert.equal(diabMeta.places_diabetes.modelBased, true);
  assert.equal(diabMeta.places_diabetes.pool.weight, "places_pop18");
});

test("geoTableSQL and boundaryViewSQL generate clean DuckDB joins with multi-year disambiguation", () => {
  assert.equal(
    geoTableSQL(msGeo, "county", { baseUrl: "data/ms/" }),
    `CREATE OR REPLACE VIEW "geo_county" AS SELECT * FROM read_parquet('data/ms/geo/county.parquet')`,
  );

  // Boundary-only layer (no variables).
  assert.equal(
    boundaryViewSQL(msGeo, "county", []),
    `SELECT g.*\nFROM "geo_county" AS g`,
  );

  // Single-year multi-source join on tracts.
  const sql = boundaryViewSQL(
    msGeo,
    "tract",
    [
      { var: "poverty_pct", year: 2024 },
      { var: "acs_median_income", year: 2024 },
      { var: "places_diabetes", year: 2025 },
    ],
    { viewName: "my_tracts", baseUrl: "data/ms/" },
  );
  assert.ok(sql.startsWith(`CREATE OR REPLACE VIEW "my_tracts" AS\n`));
  assert.ok(sql.includes(`d1."poverty_pct" AS "poverty_pct"`));
  assert.ok(sql.includes(`d2."acs_median_income" AS "acs_median_income"`));
  assert.ok(sql.includes(`d3."places_diabetes" AS "places_diabetes"`));
  assert.ok(sql.includes(`LEFT JOIN read_parquet('data/ms/data/source=acs_s1701/level=tract/year=2024.parquet') AS d1 USING ("GEOID")`));
  assert.ok(sql.includes(`LEFT JOIN read_parquet('data/ms/data/source=acs_dp/level=tract/year=2024.parquet') AS d2 USING ("GEOID")`));
  assert.ok(sql.includes(`LEFT JOIN read_parquet('data/ms/data/source=places/level=tract/year=2025.parquet') AS d3 USING ("GEOID")`));

  // Multi-year same variable: aliases get _<year> suffix, including companions!
  const multiYearCatalog = structuredClone(msGeo);
  const pov = multiYearCatalog.variables.find((v) => v.var === "poverty_pct");
  pov.availability.push({
    level: "tract",
    year: 2020,
    file: "data/source=acs_s1701/level=tract/year=2020.parquet",
    column: "poverty_pct",
    boundary: "tract2020",
  });
  validateGeoCatalog(multiYearCatalog);

  const multi = resolveLayerColumns(multiYearCatalog, "tract", [
    { var: "poverty_pct", year: 2020 },
    { var: "poverty_pct", year: 2024 },
  ]);
  assert.deepEqual(multi.items.map((i) => i.alias), ["poverty_pct_2020", "poverty_pct_2024"]);
  const m2020 = fieldMetaFor(multiYearCatalog, multi.items[0]);
  assert.equal(m2020.poverty_pct_2020.moe, "poverty_moe_2020");
  assert.equal(m2020.poverty_pct_2020.label, "Population below poverty (2020)");

  const multiSQL = boundaryViewSQL(
    multiYearCatalog,
    "tract",
    [
      { var: "poverty_pct", year: 2020 },
      { var: "poverty_pct", year: 2024 },
    ],
    { includeCompanions: true },
  );
  assert.ok(multiSQL.includes(`d1."poverty_pct" AS "poverty_pct_2020"`));
  assert.ok(multiSQL.includes(`d1."poverty_moe" AS "poverty_moe_2020"`));
  assert.ok(multiSQL.includes(`d2."poverty_pct" AS "poverty_pct_2024"`));
  assert.ok(multiSQL.includes(`d2."poverty_moe" AS "poverty_moe_2024"`));
});

test("migrateLegacyLayer upgrades legacy polygon layers and leaves point layers alone", () => {
  const tr = migrateLegacyLayer(msGeo, "tracts", { measure: "child_poverty_pct" });
  assert.equal(tr.kind, "geo");
  assert.equal(tr.level, "tract");
  assert.equal(tr.measure, "child_poverty_pct");
  assert.deepEqual(tr.vars, [
    { var: "poverty_pct", year: 2024 },
    { var: "child_poverty_pct", year: 2024 },
  ]);

  const chr = migrateLegacyLayer(msGeo, "chr_counties_2025", { measure: "v063_rawvalue" });
  assert.equal(chr.level, "county");
  assert.equal(chr.measure, "v063_rawvalue");
  assert.ok(chr.vars.some((v) => v.var === "v063_rawvalue" && v.year === 2025));

  const cpov = migrateLegacyLayer(msGeo, "census_county_poverty_2020", { measure: "poverty_pct" });
  assert.equal(cpov.level, "county");
  assert.equal(cpov.measure, "census_poverty_pct");
  assert.ok(cpov.vars.some((v) => v.var === "census_poverty_pct" && v.year === 2020));

  const bnd = migrateLegacyLayer(msGeo, "county_boundaries_2015");
  assert.equal(bnd.level, "county");
  assert.deepEqual(bnd.vars, []);

  const chancery = migrateLegacyLayer(msGeo, "chancery_court_districts_2005");
  assert.equal(chancery.level, "chancery_court");
  assert.deepEqual(chancery.vars, []);

  // Point layers stay in library.json and do not migrate.
  assert.equal(migrateLegacyLayer(msGeo, "fire_stations_2020"), null);
});

test("every generated Hive-partitioned Parquet file reads in hyparquet and matches legacy data", async () => {
  for (const [regionId, gc] of [
    ["ms", msGeo],
    ["de", deGeo],
  ]) {
    const base = `../public/data/${regionId}/`;
    const checked = new Map();
    for (const v of gc.variables) {
      for (const a of v.availability) {
        if (!checked.has(a.file)) {
          const rows = await parquetReadObjects({ file: readBuf(base + a.file) });
          checked.set(a.file, { level: a.level, rows });
        }
        const { rows } = checked.get(a.file);
        assert.ok(rows.length > 0, `${regionId} ${a.file} has rows`);
        assert.ok(a.column in rows[0], `${regionId} ${a.file} has column ${a.column}`);
        for (const comp of companionColumns(v)) {
          assert.ok(comp in rows[0], `${regionId} ${a.file} has companion ${comp}`);
        }
      }
    }

    // Verify exact row order against boundary GeoJSON for every data file.
    for (const [file, { level, rows }] of checked.entries()) {
      const lvl = levelById(gc, level);
      const gj = readJSON(base + lvl.files.display);
      const geoIds = gj.features.map((f) => String(f.id));
      const pqIds = rows.map((r) => String(r[lvl.idField]));
      assert.deepEqual(pqIds, geoIds, `${regionId} ${file} GEOIDs match geo/${level}.geojson`);
    }

    // Exact numeric parity spot-checks against legacy files.
    const tracts = readJSON(base + "tracts.geojson");
    const s1701Rows = checked.get("data/source=acs_s1701/level=tract/year=2024.parquet").rows;
    for (let i = 0; i < tracts.features.length; i++) {
      const want = tracts.features[i].properties.poverty_pct ?? null;
      const got = s1701Rows[i].poverty_pct ?? null;
      assert.equal(got, want, `${regionId} poverty_pct row ${i}`);
    }

    const chr = readJSON(base + "layers/chr_counties_2025.geojson");
    const chrRows = checked.get("data/source=chr/level=county/year=2025.parquet").rows;
    for (let i = 0; i < chr.features.length; i++) {
      const want = chr.features[i].properties.v085_rawvalue ?? null;
      const got = chrRows[i].v085_rawvalue ?? null;
      assert.equal(got, want, `${regionId} CHR v085_rawvalue row ${i}`);
    }
  }
});
