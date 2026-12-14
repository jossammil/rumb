# Reproducing rumb

rumb was called Field Atlas until November 2026; the data, methods and expected results below are unchanged by the rename. Use the committed data to run rumb or repeat an analysis. Rebuild the data from the original sources when auditing a release or updating its inputs. Both paths use the same browser application. GitHub Pages serves static files, MapLibre draws the map, and DuckDB-Wasm runs queries on the visitor’s device.

The baseline below is the first release with **Compare areas**, Field Atlas commit `4cbfc4a9bdfff33b6f831f5ded8b74edbaf2ae44`. Later commits restructure the application and rename it, but reproduce the same data files and statistics; the unit tests check this on every build. Keep the commit ID alongside any exported analysis. The [README](README.md) describes the workspace controls and performance measurements.

## 1. Run the baseline

Use a terminal with Git, Node.js and npm. CI uses Node 24. The clean-checkout verification also passed with Node 26.12.0 and npm 11.20.0. Run these commands in a fresh directory. The detached checkout fixes the application, data and dependency lockfile to the baseline.

```sh
git clone https://github.com/jossammil/rumb.git
cd rumb
npm ci
npm test
npm run build
npm run serve
```

Open `http://127.0.0.1:4180/rumb/` (the same subpath GitHub Pages uses) and leave the server running while testing. Run subsequent commands from the repository root in a second terminal. To edit the application with automatic rebuilds, use `npm run dev` instead.

To run the Field Atlas baseline commit itself, check it out with `git switch --detach 4cbfc4a9bdfff33b6f831f5ded8b74edbaf2ae44`, then use `npm ci`, `npm test`, `npm run build` and `npm run preview -- --port 4180 --strictPort` (that version built with Vite) and open `http://127.0.0.1:4180/`.

The first install and build need network access for npm packages and three DuckDB extensions. The build copies the worker and Wasm runtime from the locked npm package, checks the extension files against their SHA-256 pins, and puts the complete site in `dist/`. A valid extension cache under `.cache/vendor/duckdb-<version>/` is reused on later builds. Serve the whole directory over HTTP. R, Python, database credentials and an external GIS service are unnecessary for this path. [Vendor script](scripts/vendor-db.mjs) · [Dependency lockfile](package-lock.json)

## 2. Repeat two analyses with known results

| Analysis | Procedure | Expected result at the baseline |
| --- | --- | --- |
| Statewide clustering | On **Map**, choose **Population below poverty**, all Mississippi tracts, queen neighbors, 999 permutations, seed 12345 and FDR off. Choose **Find clusters**. Repeat with rook neighbors. | 878 mapped polygons, 872 eligible areas. Global Moran’s I is 0.2767762722 for queen and 0.2845724122 for rook. Compare to the displayed precision. |
| Default comparison | Open **Compare** on Mississippi tracts. Select poverty on X and transportation barriers on Y. Use higher values for both, with 50% weight each. Apply and sort by ascending rank. | 870 ranked, 8 unranked. The medians are 17.9% and 11.6%. Tract `28121020500` ranks first with a score of 100.0, high on both axes. |

For clustering, **Export statistics** records the settings, eligible neighbors, observed statistics, permutation results and exclusions. A county or captured map extent changes the study population. An all-ages result should have 872 eligible tracts even though the comparison ranks 870. The comparison requires both estimates. The ACS child poverty measure has 868 available estimates before pairing with another indicator.

The comparison uses all areas with finite values for every enabled indicator. For each field, the percentile is the number of strictly lower values divided by `n − 1`. Constant fields, including a single eligible observation, receive 0.5. Each field contributes its percentile times its percentage weight. A lower-values direction uses one minus the percentile. The app rounds the sum to one decimal before ranking, and tied scores share a rank. Quadrants use the first two raw values and count equality with a median as high. Panning, selection and sorting preserve the reference population. The eight default exclusions appear under **Unranked only** and in the CSV.

ACS poverty uses the population for whom poverty status is determined. Its 90% margin of error is in percentage points. The PLACES indicators are modeled adult prevalence estimates with 95% intervals. PLACES models can use county poverty as a predictor, so poverty and a PLACES measure can carry overlapping information. The score uses the published point estimates. [ACS variables](https://api.census.gov/data/2024/acs/acs5/subject/groups/S1701.html) · [CDC methodology](https://www.cdc.gov/places/methodology/index.html)

### Hand off a custom analysis

1. Use **Add data** to import local files. For a tract join, retain the 11-character GEOID as text. Review duplicate, matched and unmatched keys before mapping. To compare other areas, map a polygon layer with at least two numeric fields.
2. Apply the desired indicators, directions and weights, or run the cluster analysis with the desired study area, neighbor rule, seed and permutation count. Export the results CSV for inspection.
3. Choose **Save**. Keep the resulting `.rumb` file, CSV and application commit ID together. For a statewide baseline check, open the archive in a fresh tab, confirm the settings and compare the exported rows by tract ID.

A version 1 `.rumb` project is a ZIP (Field Atlas wrote the same layout as `.bgis`, which rumb still opens). `project.json` holds the manifest and workspace state, including layer SQL and applied settings. `imports/` contains the original user-supplied files. `base/` contains the tract display, full GeoParquet, neighbor graph and Census manifest, plus the PLACES snapshot when the built-in tract comparison has been used. Reopening reconstructs the imported tables. Share the archive only with recipients who can receive its underlying data. For disconnected use, choose **Download for offline** once while online, or serve a previously built `dist/` locally, and open the archive there. [Archive implementation](src/data/project.js)

## 3. Rebuild the data from public sources

Use a separate checkout for these steps. Preparation scripts write into `public/data/ms/` and `tests/` (at the baseline commit itself, `public/data/`). Put raw downloads in a directory outside the checkout and retain them if exact byte reproduction matters.

```sh
input_dir="$(mktemp -d)"
```

Use Python 3 (standard library only) and R. To install the required R packages at their currently available versions, run the command below. For exact baseline reproduction, use the versions in the table.

```sh
Rscript -e 'install.packages(c("sf", "spdep", "arrow", "rmapshaper", "geojsonsf", "jsonlite", "digest", "httr2", "classInt", "smerc"), repos="https://cloud.r-project.org")'
```

A source installation of `sf` needs GDAL, GEOS and PROJ. The repository locks JavaScript dependencies. R and native library versions are recorded here as a reference environment.

| Component | Versions used to verify the baseline |
| --- | --- |
| R and geospatial libraries | R 4.5.0, GDAL 3.8.5, GEOS 3.13.0, PROJ 9.5.1 |
| R data and geometry packages | sf 1.0-21, spdep 1.4-2, arrow 22.0.0.1, rmapshaper 0.6.1 |
| Other R packages | jsonlite 2.0.0, digest 0.6.37, httr2 1.2.1 |

### Options shared by the data scripts

`prepare-data.R`, `prepare-tables.R`, `prepare-outline.R`, `prepare-basemap.R` and `prepare-geo-catalog.R` build one state at a time and take the same options ([`scripts/lib/region.R`](scripts/lib/region.R)):

| Option | Default | Meaning |
| --- | --- | --- |
| `--state MS` | `MS` | A state's abbreviation, FIPS code or data id, from [`scripts/regions.json`](scripts/regions.json) (the 50 states and DC) |
| `--out DIR` | `public/data/<id>` | Where the region's files are written |
| `--cache DIR` | `$RUMB_SOURCE_CACHE`, else `.cache/sources` | Downloads, national files under `us/` and the state's under its FIPS code; files already there are reused |
| `--pin` | off | Record each download's SHA-256 and counts instead of checking them |

Every download is pinned in `scripts/sources/<id>.json` ([Mississippi's](scripts/sources/ms.json)): its URL, SHA-256 and the counts read from it, such as the number of tracts and counties in the TIGER file. A data.census.gov export is pinned by the SHA-256 of its data CSV, because the ZIP around it changes between exports. Without `--pin`, a script stops when a download no longer matches its pin, so a changed source is reviewed (and re-pinned) before it reaches the app. `prepare-places.py` takes `--state` and `--out` too.

[`scripts/compare-region.R`](scripts/compare-region.R) compares a fresh build with the committed folder by meaning: every JSON value, the GeoParquet columns and geometries, and `reference.json` to 1e-12. Package versions and output checksums are reported, not compared. Coordinates may be given a tolerance (`--geometry`): CI on Linux, with Ubuntu's GDAL and GEOS, rounds some simplified road vertices one unit of the fourth decimal apart from macOS, so its verify job allows 2e-4° (about 20 m). Linux's GEOS also repairs and simplifies some old MARIS polygons with a vertex more or less, so a display shape beyond that tolerance is compared as a shape: a polygon passes when its symmetric difference is at most 1% of its area, a line when it lies within 250 m. Values, ids, neighbors, tables and the analytical GeoParquet geometry must still match exactly; the sizes and checksums `library.json` records are not compared. On November 23, 2026, rebuilding Mississippi into a scratch folder reproduced every committed file byte for byte except `sources.json`, which records spdep 1.4-3 instead of 1.4-2.

```sh
out=$(mktemp -d)
mkdir -p "$out/layers" && cp public/data/ms/layers/chr_counties_2025.geojson "$out/layers/"
Rscript scripts/prepare-data.R --out "$out"
Rscript scripts/prepare-tables.R --out "$out"
Rscript scripts/prepare-outline.R --out "$out"
Rscript scripts/prepare-basemap.R --out "$out"
python3 scripts/prepare-places.py .cache/sources/us/PLACES_tract_GIS_2025.csv --out "$out"
Rscript scripts/prepare-geo-catalog.R --out "$out"
Rscript scripts/compare-region.R public/data/ms "$out"
```

### Boundaries and variables (the geo catalog)

[`scripts/prepare-geo-catalog.R`](scripts/prepare-geo-catalog.R) runs last, after the data, layers and tables scripts, and splits a built region into boundaries and variables:

- `geo/<level>.geojson` (display), `geo/<level>.parquet` (GeoParquet 1.1 for DuckDB) and `geo/<level>.neighbors.json` (queen and rook contiguity) for each boundary level: the state outline, counties, tracts and, where the library has them, districts (school, chancery court, PSC, community college, mental health, highway patrol, PSAP, tribal lands). Boundary files carry only an id, a name and a group field.
- `data/source=<source>/level=<level>/year=<yyyy>.parquet`: one wide, Snappy-compressed table per source, level and year (ACS S1701 and DP profiles, CDC PLACES, County Health Rankings, 2020 Census), keyed by the level's id.
- `geo/catalog.json`: the levels, the sources with their credits, and a long-form list of variables, each with its label, topic, format, companion columns (margin of error, count, universe) and every `(level, year, boundary vintage)` where it is available. `legacyMap` maps the old polygon library ids (`chr_counties_2025`, `census_county_*_2020`, district layers) to a level and its variables, so older projects and links still open.

Mississippi had shipped county geometry five times, once per indicator layer; it now ships once in `geo/county.*`. The region's `catalog.json` points at the file with `"geoCatalog": "geo/catalog.json"`. `compare-region.R` compares `geo/` and `data/` like the other files.

### Building states

[`scripts/build-regions.mjs`](scripts/build-regions.mjs) runs the scripts in order for each state (data, layers, tables, outline, backdrop, the geo catalog, the PLACES comparison file), writes its `catalog.json` ([`scripts/region-catalog.mjs`](scripts/region-catalog.mjs)) and checks the folder ([`scripts/check-region.mjs`](scripts/check-region.mjs)). The check runs the app's own catalog, library and table validators, confirms that every named file exists and that ids agree across files, that neighbors are symmetric, and that no file exceeds 100 MB. For the geo catalog it also checks that each boundary file has the catalog's feature count, unique ids and no attributes beyond its id, name and group fields, and that every variable's Parquet file exists.

```sh
node scripts/build-regions.mjs de                # one state into .cache/data/de
node scripts/build-regions.mjs --all --jobs 3    # every state and DC
node scripts/check-region.mjs public/data/ms public/data/de
```

A new state's catalog copies Mississippi's reference-layer fields, takes its bounds from the tracts (padded by 1% and rounded outward to 0.01°) and its backdrop from `prepare-basemap.R`. Its projection is a transverse Mercator centred on the state, with the scale factor chosen so the scale error is split evenly between the centre and the east and west edges (at most ±0.26%, in Texas). Alaska uses the Alaska Albers system (EPSG:3338). The GeoParquet copy outside Mississippi is simplified with shared arcs at a 10 m interval: Delaware's falls from 1.1 MB to 366 KB. Mississippi keeps its full-resolution file and its hand-edited catalog.

Building every state on November 23, 2026 (419 MB in all; California is the largest at 34 MB, and no file exceeds 25 MB) needed these allowances, each recorded in the state's manifests:

- **Tracts without ACS rows.** New York's 2024 TIGER file has 14 Suffolk County tracts the ACS table does not. They stay on the map with missing estimates and are listed in `sources.json` as `tracts_without_acs`. More than 5 tracts, or 1% of the state, stops the build.
- **Tracts without 2020 centers.** A tract added since 2020 has no published center of population. A point inside it, with no population, takes its place, listed in `tables/index.json` under `tracts_without_centers`.
- **PLACES coverage.** A few populated special-use tracts (bases, parks, airports) have no PLACES row, such as two in Arizona and three in California. They are listed as `populated_tracts_without_estimates`. Beyond 5 tracts, or 1%, the build stops.
- **Connecticut.** In 2022 Connecticut replaced its eight counties with nine planning regions. Tract codes stayed, but county codes changed, so 2020-based files (centers, PLACES) whose ids do not match are matched by their tract code when that code is unique. County Health Rankings 2025 lists both: the former counties carry the health measures, the planning regions only population and a few newer measures. Connecticut's County Health Rankings layer therefore uses the former counties, on the 2020 cartographic boundary file (`cb_2020_us_county_500k.zip`), with contiguity from that file and the 2020 county centers. The planning-region rows are listed in the library as `rowsLeftOut`, and that layer has no population figure.
- **Alaska.** The Aleutians cross 180°, so every longitude east of it moves west by 360°. Alaska's files are written without GDAL's RFC 7946 mode, which would wrap them back. Its bounds run from 188.2°W to 129.4°W.
- **Hawaii and Alaska backdrops** have no other state in view, so they are labelled with their seas only.

`public/data/de/` (Delaware: 262 tracts, 3 counties, 1.3 MB) is committed as the second, small region, built by this pipeline. CI rebuilds both committed regions and compares them by meaning.

### The national region and the national tract map

`--state US` builds the national region (`us`, "United States (counties)") with the same scripts: every county of the 50 states and DC (3,144, with Connecticut's nine planning regions) is a reference area, and `node scripts/build-regions.mjs us` builds it in about a minute. Its sources are pinned in `scripts/sources/national.json`:

- **Shapes:** the 2024 cartographic boundary counties (`cb_2024_us_county_500k.zip`), shoreline-clipped, simplified to 12% of their removable vertices for display (1.1 MB gzipped) and at a 50 m interval for SQL. **Contiguity:** 2024 TIGER/Line counties (`tl_2024_us_county.zip`), whose boundaries run through water, so neighbors cross state lines, lakes and bays (1,306 queen links cross a state line). `neighbors.json` also has `queenShore` and `rookShore`, TIGER's graphs without the 163 links that meet only across water (`shoreline()` in `scripts/lib/region.R`; the rule is in [METHODS.md](METHODS.md)), and the catalog marks the region with `shoreline: true`.
- **Measures:** the S1701 and DP02–DP05 exports for every county (`g=010XX00US$0500000`; Puerto Rico's municipios are dropped), and CDC PLACES 2025 county estimates ([`i46a-9kgh`](https://data.cdc.gov/d/i46a-9kgh), the v3 export, pinned in `scripts/tables.json` as `placesCounties`; its `FOODSTAMP_Crude95ci` heading is read as `…95CI`). Loving County, Texas, has no PLACES row. County Health Rankings 2025 is a library layer on the same counties; its eight rows for Connecticut's former counties are left out (`rowsLeftOut`). Its rows for Connecticut's nine planning regions lack 17 of the 61 measures in every region (among them life expectancy, premature death and unemployment) and one more in some; the layer lists those regions in `gaps` (from `nationalGaps` in `scripts/layers.json`), and the legend counts them among the unavailable areas and says to open Connecticut, whose County Health Rankings layer is drawn on the eight former counties.
- **Centers of population:** the national 2020 county file. Connecticut's planning regions get the population-weighted mean of their 2020 tract centers (latitude weighted by population, longitude by population × cos latitude), each tract placed by its 2024 TIGER tract code, or, where a code repeats, by the tract holding its center. They sum to Connecticut's 3,605,944 people.
- **Projection:** EPSG:5070 (CONUS Albers). The backdrop has Natural Earth and the interstates (`tl_2024_us_primaryroads.zip`, simplified to 500 m).

The national tract map is a tile layer of the national region, built from the states' own folders after they are built:

```sh
brew install tippecanoe   # 2.79.0 (CI builds the same version from its pinned source tarball)
node scripts/build-tiles.mjs --out .cache/data/us public/data/ms public/data/de .cache/data/al …   # every state and DC
node scripts/check-tiles.mjs .cache/data/us
```

[`scripts/build-tiles.mjs`](scripts/build-tiles.mjs) runs tippecanoe on every state's display `tracts.geojson` (GEOID only; zooms 5–11; `--detect-shared-borders --no-feature-limit --no-tile-size-limit --no-tiny-polygon-reduction`) into `us/tiles/tracts.pmtiles` (36.7 MB, largest tile 550 KB), and [`scripts/prepare-tract-values.R`](scripts/prepare-tract-values.R) writes every state's display fields and table columns into `us/tiles/tracts-values.parquet` (19.5 MB, one row group, states in FIPS order), so the numbers are the states' own. Tracts start at zoom 5 because at zoom 4 a dozen small city tracts vanish even with tiny polygons kept, and the largest tile passes 800 KB. [`scripts/check-tiles.mjs`](scripts/check-tiles.mjs) decodes every tile at zooms 5 and 11 and requires every tract of the values file at both, no tile over 1 MB and a file under 150 MB. Delaware's tiles are committed in `public/data/de/tiles/` as a hidden test layer, built the same way with `--hidden`.

### Census geography, poverty and spatial weights

```sh
Rscript scripts/prepare-data.R
```

The script downloads the state's 2024 TIGER/Line tract ZIP and the 2020–2024 ACS S1701 table for all its tracts (a data.census.gov export, `ACSST5Y2024.S1701.zip` in the cache, which must contain `ACSST5Y2024.S1701-Data.csv`).

The script joins one ACS record per TIGER GEOID, checks counts against denominators, and constructs queen and rook neighbors from unsimplified shared boundaries. Zero-denominator rates remain missing. It writes the following files. The [Census manifest](public/data/ms/sources.json) gives the download URLs, exact variable IDs, TIGER ZIP hash, extracted ACS CSV hash and product hashes.

| Output under `public/data/ms/` | Use |
| --- | --- |
| `tracts.parquet` | Full tract geometry in WKB and ACS attributes for spatial SQL |
| `tracts.geojson` | Simplified map display with the same GEOIDs and measures |
| `neighbors.json` | First-order queen and rook adjacency keyed by GEOID |
| `reference.json` | Independent R/spdep global and local Moran statistics for all-ages poverty |
| `sources.json` | Provenance and checksums for the four products above |

### CDC PLACES and the independent comparison fixture

Download the national **2025 census tract GIS-friendly CSV**. Its v3 export serves the same bytes as the `rows.csv` link the outputs record, which Socrata retired in October 2026 (SHA-256 `201b7eb5…709c` either way). The county file and long-format tract file have different schemas. The script extracts four measures, their confidence limits and the adult population for Mississippi, then checks tract IDs against the Atlas geography. [CDC source table](https://data.cdc.gov/d/yjkw-uj5s) · [Extraction script and measure definitions](scripts/prepare-places.py)

```sh
curl --fail --location 'https://data.cdc.gov/api/v3/views/yjkw-uj5s/export.csv' \
  --output "$input_dir/places-2025.csv"
python3 scripts/prepare-places.py "$input_dir/places-2025.csv"
Rscript scripts/reference-comparison.R
```

`public/data/ms/places-2025.json` records the source metadata, national CSV hash, definitions and 870 GEOID-keyed records. `tests/comparison-reference.json` contains independently calculated R scores, ranks and quadrants for the default pair. The extraction checks are specific to this release and geography. A future release needs its own coverage review.

The archived national CSV used for the baseline has SHA-256 `201b7eb5e6df3053115712debd436e76cda1d51058612420a1636249b808709c`. A fresh public export on November 21, 2026 had SHA-256 `d6db01cef81316fb32b9ef97228db1921c2914398c69803b72951c2b9a906481`. All Mississippi estimates, intervals, population counts and definitions matched. Only the recorded national-file hash differed. On November 24, 2026 the live export (SHA-256 `d6db01…`) was compared with the pinned one for every row: the only difference is that `TotalPop18plus` has no thousands separators (82,017 of 83,522 rows), which both scripts strip. `scripts/tables.json` lists it under `equivalent`, so the scripts accept either file and record the pinned checksum, and CI's fresh downloads rebuild Mississippi and Delaware identically. A new export with another checksum stops the build: compare it the same way, then add it to `equivalent`.

```sh
python3 - <<'PY'
import json, pathlib, subprocess
path = "public/data/places-2025.json"
baseline = json.loads(subprocess.check_output(["git", "show", "4cbfc4a:" + path]))
rebuilt = json.loads(pathlib.Path(path.replace("data/", "data/ms/")).read_text())
for obj in (baseline, rebuilt):
    print("National CSV SHA-256", obj["source"].pop("sha256"))
assert baseline == rebuilt, "Derived records or metadata changed"
print("All Mississippi records and other metadata match.")
PY
```

### Natural Earth basemap

The basemap script downloads the fixed Natural Earth revision `ca96624a56bd078437bca8184e78163e5039ad19` by default (set `RUMB_NE_REVISION` to use another). All six input files at this revision were checked against the inputs that reproduce the committed backdrop. To keep the downloads, set `RUMB_NE_CACHE` (the older `BGIS_NE_CACHE` also works) to a directory; the script reuses files there, named as shown.

```sh
export RUMB_NE_CACHE="$input_dir/natural-earth"
mkdir -p "$RUMB_NE_CACHE"
ne_revision=ca96624a56bd078437bca8184e78163e5039ad19
for layer in ne_50m_land ne_50m_lakes ne_50m_admin_1_states_provinces_lines \
             ne_10m_rivers_lake_centerlines ne_10m_populated_places_simple ne_110m_land
do
  curl --fail --location \
    "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/$ne_revision/geojson/$layer.geojson" \
    --output "$RUMB_NE_CACHE/bgis-$layer.geojson" || exit 1
done
Rscript scripts/prepare-basemap.R
```

`context.geojson` contains the regional backdrop clipped to 6° of longitude and 4° of latitude past the state, in whole degrees: 98°W–82°W and 26°N–39°N for Mississippi. Alaska's extent runs past 180°W, so the far side is cropped separately and moved west by 360°. For a new state's catalog, the script also writes `.cache/build/<id>/backdrop.json`: the state's bounds, the extent, and labels for the eight nearest other states with at least 10,000 km² in view (at a point inside their visible part), plus the seas and lakes in [`scripts/waters.json`](scripts/waters.json) whose first listed point lies in view on open water. Mississippi's committed catalog keeps its hand-placed labels. `world-land.geojson` supplies a global outline when the map leaves that region. These are display assets. The tract neighbor graph comes from TIGER geography.

The same script also builds `roads.geojson` from the 2024 TIGER/Line primary and secondary roads for Mississippi (`tl_2024_28_prisecroads.zip`, SHA-256 `421905d94b9429037db33c027fd9637a35d631aa2dd90a00ec4a665054e5b702` on November 22, 2026). It keeps the numbered routes (Interstate, U.S. and state highways), dissolves each class and route into one feature, simplifies it to about 40 m and labels it with a short reference such as `I-55` or `MS 25` (the state's abbreviation prefixes its routes). To rebuild only the roads:

```sh
Rscript scripts/prepare-basemap.R roads
```

### Add-on layers (facilities, districts, County Health Rankings)

The add-on layers a reader can stack over the tracts come from 32 MARIS downloads and the County Health Rankings 2025 analytic file. [`scripts/layers.json`](scripts/layers.json) lists each source URL, the fields kept, their labels and code meanings. [`scripts/prepare-layers.R`](scripts/prepare-layers.R) downloads each source, projects it to longitude and latitude, simplifies polygon display geometry with shared arcs, and writes the files under `public/data/ms/layers/`. It takes the options above, and runs after `prepare-data.R`.

```sh
Rscript scripts/prepare-layers.R
```

**Other states.** MARIS covers Mississippi only, so another state's library holds the layers whose sources cover the nation: County Health Rankings 2025, filtered to the state's counties and placed on the Census Bureau's 2024 cartographic boundary counties (`cb_2024_us_county_500k.zip`, simplified with shared arcs to 40% of its vertices). Tracts nest in counties, so two counties touch at a point or along a segment exactly when some of their tracts do; their queen and rook neighbors come from the state's tract neighbors, which are built on full-resolution TIGER vertices. National files are pinned once, in [`scripts/sources/national.json`](scripts/sources/national.json).

| Output under `public/data/ms/layers/` | Use |
| --- | --- |
| `<layer>.geojson` | Display geometry and the kept fields, one file per layer, keyed by a top-level `id` |
| `<layer>.neighbors.json` | Queen and rook neighbors for polygon layers |
| `library.json` | What the app shows about every layer: fields, formats, pooling rules, styles, credit, source URL, source SHA-256 and output SHA-256 |

**Where each layer comes from.** The map_project workbench these layers were first gathered for kept 12 of them without a recorded source. On November 22, 2026 each of those 12 was found at `https://maris.mississippi.edu/MARISdata/<Category>/<Name>.zip`. All 32 MARIS downloads were byte-identical (`.shp` and `.dbf`) to the copies map_project had used. Their metadata states public use with no access constraints. MARIS asks to be credited as a source provider, and the Census Bureau's TIGER-derived layers ask for acknowledgement. No layer restricts reuse. The third-party ArcGIS copies map_project also used (HIFLD and RxOpen services with unstated terms) are not included.

| Layers traced on November 22, 2026 | MARIS folder |
| --- | --- |
| Casinos 2020, law enforcement sites 2017, places of worship 2020 | `Cultural` |
| Community college districts 1995, public school districts 2015–16, public schools 2024 | `Education` |
| Mental health regions 1998, MSDH rural health facilities 2007, nursing homes 2024, pharmacies 2010, public health departments 2010 | `Health` |
| Highway Patrol districts 2023 | `Boundaries` |

**Cleaning rules.**
- Placeholder text (`NOT AVAILABLE`, `N/A`) and `-999` become missing.
- Coded fields get their published meanings: law enforcement site types from the MARIS metadata, and NCES school types and statuses.
- All-capital names are shown in title case.
- One courthouse record whose location is a placeholder at the largest representable coordinate is dropped. `library.json` records the count.
- Four post-office multipoints keep their first point.
- Point IDs are source row numbers; census polygons use their GEOIDs.

**Neighbors.** Neighbors for these older layers use tolerances instead of exact shared vertices. Queen neighbors are polygons within 0.5 m of each other; rook neighbors share at least 1 m of boundary. 911 PSAP service areas overlap one another, so their queen graph is dense.

**County Health Rankings.** The rows come from the analytic CSV filtered to the 82 Mississippi counties, placed on the 2020 Census county geometry from the MARIS county layer, and joined on the five-digit FIPS code. Fractions become percentages, and provider ratios become rates per 100,000. Each pooled measure keeps its numerator, denominator and flag. The official file downloaded on November 22, 2026 has SHA-256 `5a129b856489fe6646013d7fcf85397dd576f6d67a65f5db72738a1df29643de` and matched map_project's copy. Cite it as: University of Wisconsin Population Health Institute, *County Health Rankings & Roadmaps 2025*.

### Tract tables: ACS profile covariates, CDC PLACES and centers of population

Statistics on tracts need more than poverty. [`scripts/tables.json`](scripts/tables.json) lists 15 ACS 2020–2024 covariates (each a published data-profile percentage with its margin of error, count and universe, or an estimate with its margin), all 40 CDC PLACES 2025 tract measures, and the 2020 Census centers of population for tracts and counties. [`scripts/prepare-tables.R`](scripts/prepare-tables.R) builds them into `public/data/ms/tables/`. The app reads `tables/index.json` after the first map, and a table's values only when one of its fields is mapped or a method needs it.

```sh
Rscript scripts/prepare-tables.R
```

- **ACS profiles.** The api.census.gov endpoint now requires a key, so the script requests the data.census.gov exports of `ACSDP5Y2024.DP02` to `DP05` for all Mississippi tracts, the same way `prepare-data.R` requests S1701. Each variable code is checked against the label it had on November 23, 2026. A changed label stops the build. "No high school diploma" is 100 minus the published "high school graduate or higher" percentage, with that percentage's margin of error; its count is the sum of the two published categories below a diploma. Every percentage is checked against count ÷ universe within 0.05 points.
- **CDC PLACES.** The table uses the national 2025 GIS-friendly tract CSV, the same file (and SHA-256) as `places-2025.json` below. Values are model-based crude prevalence among adults with 95% intervals. 870 of Mississippi's 878 tracts have estimates; the 8 without are listed in `index.json`. CDC publishes none for tracts with almost no adults, so the script stops if a tract with an ACS population of 50 or more has no PLACES row (Mississippi's 8 have at most 30 people). The 2025 release lacks whole measures for some states: Kentucky and Pennsylvania have only the 2022 measures (teeth lost, dental visits, colorectal screening and mammography), and Colorado, Florida, Oregon, South Dakota, Tennessee, Texas, Vermont, Washington and Wyoming have none of the seven social-needs measures. A measure with no estimate anywhere in the state is left out of its table and listed in `index.json` as `measures_not_published`. A single tract without an estimate stays missing. Measures for all adults pool over a selection as a mean weighted by adult population; the six measures for narrower groups (65 and over, women 50–74, ages 18–64, people screened or with high blood pressure) do not pool.
- **Centers of population.** `CenPop2020_Mean_TR28.txt` and `CenPop2020_Mean_CO28.txt` (each state's files carry its FIPS code) give each tract's and county's population-weighted center and 2020 population. Distance-based statistics use them instead of shape centroids when they are loaded.
- **County Health Rankings additions.** `scripts/layers.json` adds v127 (premature age-adjusted mortality) and v161 (suicides). Their published values are age-adjusted, but their numerators and denominators are crude counts and person-years, so pooled or smoothed values are crude rates and the app labels them so. Rebuilding the library on November 23, 2026 reproduced every other layer byte for byte.

`tables/index.json` records each export's data-file SHA-256, the PLACES file hash, the center files' hashes, and each output's size and hash.

Each table is also written as Parquet (`tracts-acs.parquet`, `tracts-places.parquet`: `GEOID`, then one double column per field, Snappy-compressed). The app reads that copy with [hyparquet](https://github.com/hyparam/hyparquet) 1.32.0 (MIT, pure JavaScript), a 58 KB chunk loaded only when a table is first needed. Values are rounded to the 15 significant digits the JSON carries, so both copies read back to the same numbers; `tests/parquet.test.js` checks every column of Mississippi's and Delaware's tables. The JSON copies stay for builds that read them.

### Independent fixtures for the map tools

Seven R scripts write the fixtures the unit tests compare against. Each uses
the committed data files, so rerun them only when those files change.

| Script | Writes | What it computes |
| --- | --- | --- |
| `scripts/reference-classify.R` | `tests/classify-reference.json` | classInt Fisher natural breaks (no sampling) and standard-deviation breaks for six fields at 3 to 9 classes |
| `scripts/reference-geo.R` | `tests/geo-reference.json` | 259 NAD83 positions projected to EPSG:3814 by PROJ |
| `scripts/reference-filters.R` | `tests/filter-reference.json` | GEOS radius, buffer and polygon filters on the display files, in EPSG:3814 |
| `scripts/reference-tools.R` | `tests/tools-reference.json` | GEOS (sf 1.0-21, GEOS 3.13.0) for the toolbox: 1-mile station buffers (8 segments a quarter circle) and their union, tracts dissolved by county, stations counted per tract; areas in EPSG:3814 |
| `scripts/reference-rasters.R` | `tests/rasters-reference.json` | terra 1.8.54 (GDAL 3.8.5) on the fixture DEM `tests/fixtures/rasters/dem-jackson.tif`: `extract` over the 64 tracts that meet it (cells whose centres are inside, nodata left out) for count, sum, mean, minimum, maximum and population standard deviation, and the values at the 22 fire stations on it |
| `scripts/reference-counts.R` | `tests/counts-reference.json` | GEOS point-in-polygon counts per tract and county; pooled County Health Rankings measures by map_project's rules |
| `scripts/reference-stats.R` | `tests/stats-reference.json` | R's distribution functions and quantiles (deep tails included) and `poisson.test` limits; spdep k-nearest, distance-band and inverse-distance weights between tract centers of population projected by PROJ, with Moran's I on each; GEOS centroids; spdep Gi* (`localG`), `globalG.test`, `geary.test`, `localmoran_bv` and `EBImoran.mc`; `EBest` and `EBlocal`; smerc `scan.test` clusters for county overdose deaths and tract poverty |
| `scripts/reference-models.R` | `tests/models-reference.json` | `qr.coef`, `chol2inv`, `chol` and symmetric `eigen` on tract data and weights; `lm` with VIF, condition number and Jarque–Bera by formula, `lmtest::bptest`, spdep `lm.morantest` and `lm.RStests`; spatialreg `lagsarlm`, `errorsarlm` (eigen) and `impacts`; `glm` and `MASS::glm.nb` for overdose deaths with an offset; access (nearest, within, E2SFCA) and point patterns (nearest neighbor, Ripley's L, centrography, quartic density) by formula on sf's distances |

The raster fixtures in `tests/fixtures/rasters/` come from `scripts/make-raster-fixtures.R`, which reads a window of USGS 3DEP 1/3 arc-second elevation (tile n33w091, public domain) by range requests through terra's GDAL, averages it to about 60 m and writes a DEM cloud-optimized GeoTIFF with a nodata corner and an RGB GeoTIFF in UTM zone 15N. Downloading the same tile again gives the same files while USGS keeps that version of the tile; the e2e checks compare with `tests/rasters-reference.json`, so the two must be regenerated together.

The scripts need the R packages `classInt`, `spdep`, `smerc`, `spatialreg`, `lmtest`, `MASS` and `terra` besides those above. `renv.lock` leaves out the ones only these scripts use, since CI never runs them; `.renvignore` keeps renv from scanning them. The statistics fixtures were written with spdep 1.4-3, smerc 1.8.6, spatialreg 1.4-3, lmtest 0.9-40 and MASS 7.3-65 (installed November 23, 2026; `prepare-data.R`'s spdep reference reproduces with them to 4e-16). [METHODS.md](METHODS.md) lists each formula with the R function it is checked against and the tolerance.

### Region outline

Point patterns need the region's area and shape: the average nearest neighbor uses the area, Ripley's L envelopes place random points inside the outline, and density surfaces are clipped to it. [`scripts/prepare-outline.R`](scripts/prepare-outline.R) takes Mississippi from the Census Bureau's 2024 cartographic boundary file of states (`cb_2024_us_state_500k.zip`, SHA-256 `3e81cbb6cf5f60d9b01ef3e730afa14d61ce5f784252a0b33a696135e71447bc` on November 23, 2026). It simplifies the state with shared arcs and writes `public/data/ms/outline.geojson` (5,694 bytes; SHA-256 `12e94462d7443b83db3b164a211d7998ba4ed19f7f8a5f060c94505f014dc508`). In EPSG:3814 the outline covers 47,682 square miles.

```sh
Rscript scripts/prepare-outline.R
```

## 4. Verify the rebuild

Run the baseline checks after regenerating the inputs. The first command lists changed products. With the original inputs and the reference environment, the list was empty. With the fresh CDC export described above, expect only `public/data/ms/places-2025.json` and run its record comparison above.

```sh
git diff --name-only -M 4cbfc4a -- public/data tests/comparison-reference.json
npm test
npm run build
```

The data moved from `public/data/` to `public/data/ms/` after the baseline; `-M` reports those as renames, so an unchanged rebuild lists only the moves and the new `catalog.json` and `index.json`. The unit tests include agreement with R for 872 local Moran statistics under each neighbor rule and for all 870 default comparison results. They also exercise missing data, ties, constant fields, direction reversal, polygon topology, permutations and FDR. If results differ, compare raw hashes, eligibility and GEOIDs before updating the fixtures. Regenerating both a dataset and its expected results can conceal an input change. [Statistics tests](tests/stats.test.js) · [Comparison tests](tests/compare.test.js)

For browser verification, build first. The browser checks start their own server under `/rumb/`, as GitHub Pages does. They use the installed Google Chrome when present, otherwise Playwright's Chromium (`npx playwright install chromium`). Install the matching Playwright WebKit build with `npx playwright install webkit`. On a Linux test host, Playwright may also need browser system dependencies.

```sh
npm run e2e
BROWSER=webkit npm run e2e
```

The checks cover:

- **the map:** both neighbor rules (global I 0.2768 and 0.2846);
- **data:** imports, table joins, exports, SQL and mobile layout;
- **projects:** project restore, including a version 1 Field Atlas archive;
- **Compare:** linked selections, weights, exclusions, imported polygons,
  narrow-screen resizing, and restore with the PLACES request blocked;
- **the shell:** themes, the command palette, keyboard shortcuts and the
  status bar;
- **library layers:** stacking them, with the tract statistics and Compare
  unchanged, and restoring them from a project without refetching;
- **map tools:** looks, labels and popups; the new class methods; measuring,
  location and go-to; the radius, buffer and area filters against the GEOS
  fixture; pooled selections and point counts;
- **sharing and output:** share links opened in a second browser; exports
  read back in; the printed report;
- **offline:** an offline reload.

All of them check that runtime requests stay on the site's own origin. Playwright WebKit supplies engine coverage. Native Safari requires a separate device or browser check.

**Verification on November 21, 2026 (baseline `4cbfc4a`).** A separate checkout reproduced all eight tracked files under `public/data/` and the R comparison fixture byte for byte using the archived inputs. The automated Census download reproduced the same source manifest and product hashes. All eight unit tests at that commit, the production build and both browser suites passed in Chrome and Playwright WebKit. The public CDC export comparison above records the one input-hash difference observed when fetching data again.

## 5. Publish and locate implementation details

For a fork, select **Settings → Pages → Build and deployment → Source → GitHub Actions**. A push to `main` or a manual run of **Publish rumb** builds the 49 states that are not committed with the R pipeline (six shards; `renv.lock` pins R 4.5.0's packages, installed as Posit binaries), rebuilds Mississippi and Delaware and compares them with the committed folders, then installs dependencies, runs unit tests, builds the site with every state, checks that it fits GitHub Pages (under 900 MB, no file over 100 MB), runs the national browser checks on the built site in Chromium and WebKit, and deploys `dist/`. Downloads must match the pins in `scripts/sources/`. **Test rumb** runs the unit and browser tests on Chromium and WebKit. For a local reproduction, `npm run serve` is sufficient. [Pages workflow](.github/workflows/pages.yml) · [GitHub Pages configuration](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

| When investigating | Start here |
| --- | --- |
| Initial map, layer selection and workspace state | [Application entry](src/main.js), [MapLibre map](src/map/map.js), [region catalog](public/data/ms/catalog.json) |
| Import schemas, coordinate transforms, joins and SQL limits | [DuckDB integration](src/data/database.js), [data and SQL workspace](src/panels/workbench.js) |
| Spatial inference and neighbor rules on imported polygons | [Moran calculations](src/stats/stats.js), [worker](src/stats/worker.js), [polygon topology](src/stats/weights.js) |
| Weighted ranks, quadrant definitions and CSV fields | [Score calculation](src/stats/compare-score.js), [comparison interface](src/panels/compare.js) |
| How the code fits together | [Developer guide](DEVELOPER-GUIDE.md) |
| Repeating the 50 MB / 500 MB point-file benchmark | [Measured example and commands](README.md#measured-example), [R data generator](scripts/benchmark-db.R), [browser measurements](scripts/benchmark-browser.mjs) |

The separate benchmark uses R packages `DBI` and `duckdb` with its spatial extension available to `LOAD spatial`. Its timings depend on hardware, browser and cache state. Use the numerical and data checks above for release acceptance.
