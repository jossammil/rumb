# rumb developer guide

This guide explains:

- how rumb works inside, and which program runs what
- the libraries it uses and why
- how to change, rebuild, test and publish each part
- how to debug it

**To study it,** read sections 1 to 4 in order. Section 4 follows real actions
(Find clusters, mapping a joined table, saving a project) through the code.
After that, the other sections work as a reference. Line counts are approximate.

Contents

1. [The big picture](#1-the-big-picture)
2. [Which program runs what](#2-which-program-runs-what)
3. [Repository map](#3-repository-map)
4. [Follow an action through the code](#4-follow-an-action-through-the-code)
5. [The browser code, module by module](#5-the-browser-code-module-by-module)
6. [Data: regions and the catalog](#6-data-regions-and-the-catalog)
7. [The design system and themes](#7-the-design-system-and-themes)
8. [Commands, keys and the palette](#8-commands-keys-and-the-palette)
9. [The service worker and offline use](#9-the-service-worker-and-offline-use)
10. [Storage and file formats](#10-storage-and-file-formats)
11. [Libraries and packages](#11-libraries-and-packages)
12. [Tools and the build cycle](#12-tools-and-the-build-cycle)
13. [How to update things](#13-how-to-update-things)
14. [Tests](#14-tests)
15. [Publishing on GitHub Pages](#15-publishing-on-github-pages)
16. [Debugging](#16-debugging)
17. [Glossary](#17-glossary)
18. [Possible future work](#18-possible-future-work)

---

## 1. The big picture

rumb is a **static web app**: a folder of HTML, JavaScript, CSS, WebAssembly
and data files. There is no server code. Everything happens in the reader's
browser:

- drawing the map (MapLibre, WebGL)
- spatial SQL (DuckDB compiled to WebAssembly, in a worker)
- cluster statistics (GeoDaLib's wasm and plain JavaScript, in a worker)
- keeping projects (a `.rumb` file the reader saves) and offline copies (a
  service worker's caches)

```
 ┌─────────────────────────────── one browser tab ────────────────────────────────┐
 │                                                                                │
 │  MAIN THREAD (the page)                  WORKER: statistics                    │
 │  dist/app.js  ← src/main.js and          dist/stats-worker.js ← src/stats/     │
 │  ┌──────────────────────────┐            Moran's I, LISA, permutations,       │
 │  │ map      (MapLibre)      │ ─values──► GeoDaLib wasm, jsts contiguity        │
 │  │ panels   (style, Compare,│ ◄─result──                                       │
 │  │           inspector, SQL)│                                                  │
 │  │ palette, status bar      │            WORKER: DuckDB                        │
 │  │ store (the state)        │ ─SQL─────► vendor/duckdb-<v>/ duckdb-eh.wasm     │
 │  └────────────┬─────────────┘ ◄─rows───  + parquet, json, spatial extensions   │
 │               │ fetch                                                          │
 │               ▼                                                                │
 │  SERVICE WORKER  dist/sw.js: answers from its caches when it can (offline)     │
 └───────────────┬────────────────────────────────────────────────────────────────┘
                 │ static files only
                 ▼
     GitHub Pages: index.html, app.js, chunks/, vendor/, data/<region>/ …
```

The page reads the **catalog** for its region (`data/ms/catalog.json`) and,
in a fresh workspace, shows Mississippi's counties from the geo catalog
(`data/ms/geo/county.geojson` with variables from `data/ms/data/`; section 6).
These load only when the reader first needs them:

- the **tract reference layer** (`data/ms/tracts.geojson` and its tables),
  the region's analysis layer, when a project, link or command asks for it;
- the **layer library** (`data/ms/layers/library.json`, 33 add-on layers) and
  each library layer's file;
- the roads, which wait for the first map;
- GSAP, for animated readouts, after the first map and only when motion is
  allowed;
- deck.gl (`vendor/deck-<hash>/deck.js`, about 880 KB), the first time a
  layer is drawn as hexagon bins, 3D columns, a heatmap or arcs, or the
  analysis draws its links;
- DuckDB (about 59 MB) and the statistics code;
- for a tile layer (the national tract map), the PMTiles reader, its tiles
  and its values, read by range requests (section 6).

The screen is a **workstation**: a menu bar and a toolbar above, a status bar
below, and between them a tree of docked panes (`ui/layout-tree.js`, pure).
A split divides its space between two children; a pane shows one or more
**panels** as tabs. Each panel's body is a fixed element in `index.html`
(`PANEL_BODIES` in `main.js`) that `ui/docks.js` moves into whichever pane
shows it, so control ids never change. Panels: map, layers, data, style
(labelled Properties), analysis, filter, identify, compare, table, sql and
log. `rumb.reveal(selector)` also shows the Properties tab that holds a
control. Compare mode is on while the
Compare panel shows (on a phone, while it is in the layout). The tree is
saved under `rumb.layout`; presets (workstation, compare, data, minimal) are
keys 1–4.

The map draws a **stack** of layers, one GeoJSON source each. The **current
layer** (`state.active`, once called the focus layer) is the one Properties,
the inspector and analysis act on; it can be hidden like any other. Layers
may sit in **groups** (`state.groups`, `{ id, name, open, visible }`; an
entry's `group` names its group), and `core/stack.js` keeps a group's layers
next to each other. A stack entry also carries the layer's own settings:
`style` (look, zoom range, size by a field; `map/look.js` lists and checks
its keys), `label` and `labelStyle`, `fields` (aliases, hidden and popup
fields), `name` (a renamed catalog layer) and `count` (show the feature
count). Rule-based colors are the view key `symbolRules`, kept per layer like
the measure. All of them travel in projects and share links. Saved styles
(`state.styles`, `map/styles.js`) stay with the project and never travel in
links.

Proportional symbols (`style.sizeField`) put each feature's radius in
`properties.__rumb_size`, which circles and shapes read. A sized polygon
layer also gets a point at each area's centre (`__rumb_centroid`, the same
`__rumb_id`) in its source, drawn by a `-bubble` circle layer over faded
fills; the map's feature lookup skips those points.

A few looks MapLibre has no layer for are drawn by **deck.gl** in MapLibre's
own WebGL context (`map/deck.js`, an interleaved `MapLibreOverlay`): point
layers as hexagon bins (flat or as 3D columns) or a heatmap, flows as arcs,
and the links of the analysis's weights and of access measures. The app hands
deck plain descriptions, already classed and colored (`map/point-looks.js`,
`map/flows.js`), each placed in the stack by a `beforeId` at a band anchor, so
the legend, popups and PNG export agree with what deck draws.

## 2. Which program runs what

| Work | Runs in | Code |
| --- | --- | --- |
| Map drawing, picking, fitting | Main thread, WebGL | `src/map/map.js` (MapLibre) |
| Class breaks, colors, legends | Main thread | `src/map/classify.js`, `src/map/legend.js`, `src/panels/style.js` |
| Moran's I, LISA, permutations, FDR | Statistics worker | `src/stats/stats.js` (+ `@geoda/lisa` wasm) |
| Queen/rook contiguity of imported polygons | Statistics worker | `src/stats/weights.js` (jsts) |
| Compare scores and ranks | Main thread | `src/stats/compare-score.js` |
| SQL, imports, joins, CSV export | DuckDB worker | `src/data/database.js` (DuckDB-Wasm) |
| Project files | Main thread | `src/data/project.js` (zip.js) |
| Autosave, versions, undo | Main thread; IndexedDB | `src/core/autosave.js`, `src/data/idb.js`, `src/core/projects.js` (loaded after the first map) |
| Import formats, layer and CRS choices | DuckDB worker (GDAL `ST_Read`, the excel extension) | `src/data/formats.js`, `src/panels/imports.js` (loaded on first import) |
| Vector exports (GeoPackage, Shapefile, KML, FlatGeobuf) | Main thread; reprojection in the DuckDB worker | `src/data/writers.js`, `src/data/geopackage.js` (sql.js), `src/data/write-vector.js` (loaded on first use) |
| Editing: digitizing, vertices, snapping, attributes | Main thread; tables in the DuckDB worker | `src/edit/session.js` (terra-draw, loaded on first use), `src/edit/layers.js`, `src/edit/tables.js`, `src/edit/model.js` |
| GeoTIFF rasters: tiles, warping, hillshade, terrain heights, pixel values, zonal statistics | Raster worker | `src/raster/worker.js` (geotiff, proj4; `dist/raster-worker.js`, loaded with the first raster), `src/raster/client.js`, `src/raster/warp.js`, `src/raster/crs.js` |
| Raster layers, looks, imports | Main thread | `src/raster/layers.js`, `src/raster/import.js`, `src/panels/raster-style.js` (loaded when used) |
| Offline caching | Service worker | `public/sw.js`, `src/data/offline.js` |
| Building | Node.js | `scripts/build.mjs` (esbuild) |
| Layer stack, looks, labels, popups | Main thread, WebGL | `src/map/layer-specs.js`, `src/map/map.js`, `src/panels/layers.js`, `src/catalog/popup.js` |
| Projection, distances, filters, point counts | Main thread | `src/geo/*.js`, `src/panels/filter.js` |
| Buffer outlines | Statistics worker | `src/stats/buffer.js` (jsts) |
| Pooled measures over a selection | Main thread | `src/stats/pool.js`, `src/panels/inspector.js` |
| Measuring, my location, go to | Main thread | `src/panels/tools.js`, `src/map/sketch.js` |
| Share links | Main thread | `src/core/share.js`, `src/panels/share.js` (loaded when used) |
| Layer exports, quick report | Main thread; GeoParquet in the DuckDB worker | `src/data/export.js`, `src/panels/exports.js`, `src/report/report.js` (loaded when used) |
| Viewer links, embed code and web map packages | Main thread (the package viewer is a page of its own) | `src/core/viewer.js`, `src/panels/viewer.js`, `src/panels/publish.js`, `src/publish/package.js`, `src/publish/build.js` (loaded when used), `src/viewer/` (built into `vendor/viewer-<hash>/`) |
| Print layouts: the editor, map frames off screen, PNG and PDF | Main thread (second MapLibre maps, canvases) | `src/print/layout.js`, `src/print/compose.js`, `src/print/render.js`, `src/print/pdf.js` (pdf-lib), `src/panels/print.js` (all loaded when used) |
| Stories: scenes from the map, Tour and Scroll layouts, standalone `.story.html` export | Main thread (the live map moves into the player; standalone bundle in `vendor/story-*`) | `src/story/core/` (model, Markdown, media, pack, player), `src/story/capture.js`, `src/story/looks.js`, `src/story/export.js`, `src/story/map-stage.js`, `src/story/rumb-stage.js`, `src/panels/story.js` (all loaded when used) |
| Reference data | R and Python, by hand | `scripts/prepare-*.R`, `scripts/prepare-places.py`, `scripts/layers.json` |

## 3. Repository map

```
rumb (this repository, jossammil/rumb; it was jossammil/bgis)
├── public/                  copied to dist/ as is
│   ├── index.html           the page: all static markup and element ids
│   ├── sw.js                service worker template (the build fills it in)
│   ├── manifest.webmanifest app name and icons
│   ├── rumb.svg, icons/     logo and PNG app icons (scripts/make-icons.mjs)
│   └── data/
│       ├── index.json       which regions exist
│       └── ms/              Mississippi: catalog.json, tracts, backdrop and roads
│           ├── geo/         boundaries by level (GeoJSON, GeoParquet, neighbors) and catalog.json
│           ├── data/        variables: source=<src>/level=<level>/year=<yyyy>.parquet
│           └── layers/      the library: library.json and one GeoJSON per add-on layer
├── src/
│   ├── main.js              wiring: creates everything, binds commands and events
│   ├── core/                state, commands, keys, settings, the workspace (pure, mostly)
│   ├── catalog/             reading the catalog, library and geo catalog; formatting; popups
│   ├── geo/                 projection, measuring, plane geometry, filters, counts (pure)
│   ├── map/                 MapLibre, the style and layer specs, classes, legend, shapes, sketching, PNG export
│   ├── data/                DuckDB, project files, CSV and SQL quoting, offline
│   ├── stats/               statistics, contiguity, Compare scoring, the worker
│   ├── panels/              one module per part of the screen (layers, style, filter, tools, …)
│   ├── report/              the quick report (loaded when used)
│   ├── print/               print layouts: the model, drawing operations, frames off screen, PNG and PDF (loaded when used)
│   ├── publish/             web map packages: map.json and data files from the style, raster pictures, the zip
│   ├── viewer/              a package's own viewer (page, script, CSS), built on its own
│   ├── story/               stories: scenes from the map and presenting them; core/ is the separable part
│   ├── web/                 web services: ArcGIS REST, WMS, WMTS, OGC API, XYZ; web layer specs
│   ├── tools/               the processing toolbox: tool registry, vector SQL builders, running a tool
│   ├── edit/                editable layers and the edit session (terra-draw); their DuckDB tables
│   ├── raster/              GeoTIFF layers: the raster worker, its client, warping and colours, coordinate systems
│   ├── ui/                  h(), toasts, icons, palette, themes, help, status bar
│   └── styles/              tokens, base, shell, map, panels, themes (CSS)
├── scripts/                 build, serve, vendor DuckDB, data preparation, benchmarks
├── tests/                   unit tests (node --test) and e2e/e2e.mjs (Playwright)
├── design/                  themes and review screenshots (not published)
└── .github/workflows/       pages.yml (publish), test.yml (unit + browser tests)
```

**Generated files you never edit by hand:** everything in `dist/`;
`.cache/vendor/` (DuckDB, from `scripts/vendor-db.mjs`); `public/icons/*.png`
(from `scripts/make-icons.mjs`); `design/screens/` (from `scripts/screens.mjs`);
the data in `public/data/ms/` except `catalog.json`, including `geo/` and
`data/` (from the prepare scripts, `geo/` and `data/` from
`scripts/prepare-geo-catalog.R`; see [REPRODUCIBILITY.md](REPRODUCIBILITY.md)).

## 4. Follow an action through the code

### Run a spatial analysis

1. The button `#analyze` (or **R**; **H** picks Gi* first) calls
   `app.analysis.run()` in `src/panels/analysis.js`. The **Method** menu
   (`state.method`) lists the entries of `src/stats/methods.js`; a method with
   controls of its own loads them from `src/panels/methods/<id>.js` the first
   time it is chosen.
2. `run()` gets what the weights need. For queen or rook, it uses the
   neighbor graph: the precomputed `neighbors.json` for the reference layer
   (`ws.neighbors()` in `src/core/workspace.js`), a library layer's own, or
   contiguity the worker computes for an imported layer (cached in
   `ws.graphs`). For k nearest, a band or inverse distance (and for a scan),
   it projects each feature's 2020 center of population (`ws.centers()`) or
   its area-weighted centroid to EPSG:3814.
3. It builds `{ values, neighbors | points, weights, denominators, studyIds }`
   plus the method's extras: a second measure (bivariate), the counts behind a
   rate (EB-adjusted, scan) or the scan's window limits. A zero denominator
   excludes an area instead of reading as 0%.
4. `callStats()` (`src/stats/client.js`) posts the request to the one
   statistics worker, which runs the method's `request`: `analyze()` in
   `stats/stats.js` (Local Moran), `hotSpots()` in `stats/hotspots.js`,
   `bivariate()` or `ebMoran()` in `stats/variants.js`, or `scanAreas()` in
   `stats/scan.js`. All share `prepareUniverse()` (eligibility and weights)
   and the keyed random streams in `stats/random.js`; the local tests build
   one conditional-permutation job (`stats/permute.js`). With "Use the GPU
   for large tests" on (the default, a device setting), a large job goes to
   WebGPU (`stats/gpu/`) and comes back with the CPU's exact p-values. A
   scan posts progress.
5. The result, which names its method, goes into the store (`result`,
   `mode: "cluster"`). `app.draw()` (`src/panels/style.js`) recolors the map
   and legend from the method's classes; `src/panels/inspector.js` draws its
   summary and feature rows; the CSV, PNG note and report read the same entry.

### Fit a regression

1. With **Regression** chosen, `src/panels/methods/model.js` lists the
   covariates in the measure picker's groups. The measure on the map is the
   outcome.
2. `run()` sends `{ type: "model", modelType, values, covariates, … }`. For
   count models it also sends the measure's numerator and denominator
   (`poolOf`).
3. In the worker, `fitModel()` (`stats/models.js`) keeps the areas with
   every variable and an eligible neighbor, then fits the model:
   - OLS always (`stats/regression.js`), for its diagnostics;
   - the spatial model (`stats/spatial-models.js`) or the count model
     (`stats/glm.js`) on top.
   It classes the standardized residuals.
4. The registry entry `model` (`stats/methods.js`) supplies the summary rows,
   the coefficient, impact and diagnostic tables, and the two charts. The
   inspector renders these generically.
5. **Add predictions and residuals as fields** stores a model spec on the
   stack entry. `app.ensureDerived()` refits it in the worker, so
   `fit_*`, `res_*` and `sres_*` appear under Derived.

### Smooth a rate

1. **Smooth a rate…** opens `src/panels/smooth.js`, which lists the focus
   layer's measures with a numerator and denominator (`poolOf` in
   `stats/pool.js`).
2. It stores a spec on the layer's stack entry:
   `derived: [{ kind: "rate", measure, methods }]`.
3. `app.ensureDerived()` (`main.js`) computes the fields with `rateFields()`
   (`stats/rates.js`), using the queen graph for the spatial methods, and
   caches them by collection. `app.layerById()` adds them, so they appear
   under "Derived" and work everywhere a field does. Restores and share links
   carry the spec and call `ensureDerived()` again.

### Import a CSV, check the join and map it

1. Dropping a file (`src/ui/drop.js`) or **I** calls
   `app.files.importFiles()` (`src/panels/files.js`), which loads
   `src/panels/imports.js`. It unzips zips and KMZ, groups files by base name
   (`groupFiles()` in `src/data/formats.js`: a Shapefile and its sidecars are
   one dataset), asks which layers of a many-layer file to import and, when a
   file names no coordinate system, which one it is (`chooseCRS()`, checked
   by a trial import). Each import is a spec `{ files, main, reader, label,
   choices }` in `ws.inputs`.
2. `ws.db()` opens DuckDB the first time (`openDatabase()` in
   `src/data/database.js`), registering the reference GeoParquet as the view
   `tracts`; then `importFile()` registers the CSV as a view. Key-like columns
   (GEOID, FIPS, ZIP) are read as text so leading zeros stay.
3. The Data view (`src/panels/workbench.js`) shows the table. **Check join**
   calls `joinReport()` (matched, unmatched, duplicate keys) and `joinSQL()`.
4. **Map joined table** calls `mapSQL()` in the workbench, which streams the
   query through `mapQuery()`; rows keyed by the reference ID get the
   reference display geometry. `app.addLayer()` stores the layer and
   `app.showLayer()` switches to it.

### Save and reopen a project

1. **Save** (Ctrl/⌘ S) runs `saveProject()` in `src/panels/files.js`:
   `packProject()` writes `project.json` (the state and the camera), the
   imported files under `imports/` and the reference files under `base/`.
2. **Open** runs `restoreProject()`: `unpackProject()` checks the archive,
   then `openProject()` does what every open shares (a project file, a
   project kept on this device, a version): `ws.stage()` opens the imported
   tables in a **new** DuckDB first, so a bad archive leaves the workspace
   untouched; only then does `commit()` swap the data and
   `store.replace(normalizeState(...))` the state. `normalizeState()`
   (`src/core/state.js`) upgrades Field Atlas states.
3. **Autosave** (`src/core/autosave.js`, started after the first map) hears
   every store change. A second after changes stop, `capture()` turns the
   state into a head: layer features and imported files become blobs named
   by their SHA-256 (hashed once per object), and the rest stays JSON. The
   head is written with the revision it was read at (`idb.save()`); a
   mismatch means another window wrote first, and this window's work becomes
   a copy. Before a change that adds or removes a layer, the head last saved
   is kept as a version; otherwise at most one version every five minutes
   (`shouldVersion()` in `src/core/projects.js`). On the next visit,
   `current:<region>` in the store's `kv` names the project to reopen, unless
   the address carries a shared map or a project file waiting for its region.
4. **Undo** steps are state snapshots (features by reference), committed
   400 ms after changes pause and named by `describeChange()`. Undo applies
   the step's `before` the way a project opens, keeping the view and SQL.

### Add a library layer, filter it and share the map

1. **N** (or **Add layer**) runs `openLibrary()` in `src/panels/layers.js`.
   `ws.library()` reads `layers/library.json` once. Choosing a layer calls
   `app.addLibraryLayer(id)`, which reads its GeoJSON through
   `ws.loadLayer()` (cached as a Blob, so a project can carry it) and makes
   it the focus with `focusLayer()`.
2. `focusLayer()` stashes the outgoing layer's view settings in
   `state.layerViews`, adds the layer to `state.stack` (`src/core/stack.js`)
   and calls `renderAll()`.
3. `app.syncMap()` makes the map match the stack. `atlas.addLayer()` builds
   the layer's MapLibre layers from `layerSpecs()` (`src/map/layer-specs.js`)
   and puts them in their band. Then `style.draw()` colors every shown layer
   from its own view settings.
4. **C** arms a click (`tools.pick()`). The radius filter goes to
   `state.filter`.
5. `filter.keptFor(layer)` (`src/panels/filter.js`) runs `applyFilter()` from
   `src/geo/filter.js` on a projected index of each layer, cached per layer.
   `style.draw()` then dims or hides what it leaves out.
6. **U** loads `src/panels/share.js`. `shareState()` (`src/core/share.js`)
   picks what may travel. `encodeShare()` deflates it into `#state=…`.
   Opening that link runs `readShare()` and replaces the state.

### Present a story

1. **Project ▸ Add scene to story** loads `src/panels/story.js`.
   `captureScene()` (`src/story/capture.js`) keeps the camera, a JPEG
   thumbnail of the map canvas and `snapshotScene(state)`: the stack and
   groups, each shown layer's view keys (`LAYER_VIEW_KEYS` less the
   selection), roads, places, graticule and the filter. Layers are kept by
   id, not copied; a scene whose layers are gone is flagged in the list.
2. The panel changes `state.stories` through the pure functions of
   `src/story/core/model.js`, one undo step per change (typing is one step
   when the box loses focus). Stories travel in projects, versions and
   `.rumb` files, never in share links.
3. **Present** calls `presentStory()` (`src/story/rumb-stage.js`), which
   holds autosave (`autosave.hold()`: no saves or undo steps), keeps a
   shallow copy of the state and the camera, and opens the player
   (`src/story/core/player.js`). The player's stage moves `#canvas-area`
   into itself; a `MutationObserver` keeps it there if the dock layout
   redraws.
4. Each map scene goes through `applyScene()`: `scenePatch()` makes a store
   patch as a project restore would, then `loadStack()`, `ensureTables()`,
   `ensureDerived()` and `renderAll()`, and `moveCamera()` flies, glides,
   cuts or fades (reduced motion makes every move a cut). Scene changes run
   one after another; a newer one skips those it overtook and stops the
   camera mid-flight.
5. A scene can also be a picture (`stage: { type: "image", src, alt,
   source }`): a PNG, JPEG, WebP or SVG data URL up to 8 MB, drawn by an
   `<img>` so an SVG's scripts never run. DENR sends plots this way (see
   *Pairing with DENR*); the player shows the picture with the scene's card
   beside it, and the Story panel adds a description field for screen
   readers. A text slide can carry one big number (`stage.stat: { value,
   label }`), drawn as large as its length allows; a player from before it
   shows the slide's title and text.
6. Keys are read on `window` in the capture phase and stopped there, so
   rumb's shortcuts wait. **Esc** closes the player; the state keys that
   changed (all but `stories` and `layers`) are set back, the map is redrawn,
   `docks.render()` returns the map to its pane and the hold is released.
7. **Export…** (`src/story/export.js`) walks each map scene, captures its
   paper-colour style (`printStyle`), legend, popups, local rasters as PNGs,
   and an optional **Open this in rumb ↗** viewer link when every layer in
   the scene is shareable. `dedupeLooks()` (`src/story/looks.js`) shares one
   copy of identical GeoJSON geometry across scenes while attaching per-scene
   style columns (`__c1`, `__c2`, …) and rewriting MapLibre expressions.
   `packSingleFile()` and `packFolder()` (`src/story/core/pack.js`) assemble
   either a self-contained `<title>.story.html` (opening directly from
   `file://` with an IIFE player bundle from `vendor/story-*`, gzip+base64
   inline assets decoded into in-memory objects via `DecompressionStream`,
   and a strict CSP `<meta>` restricting network access to the story's
   explicit tile origins) or a multi-file `.zip` folder. Both Tour and
   Scroll (sidecar) layouts work on desktop and phone viewports, with
   **Explore** / **Back to scene** map interaction controls. Presenter notes
   are left out of every file (`withoutNotes()`), a passphrase or not, unless
   **Include presenter notes** is ticked: whoever opens the file could read
   them. `exported.withNotes(on)` packs the same export again.

### Change the theme

**T**, the palette or the Appearance dialog call `update()` in
`src/ui/themes.js`, which sets `data-theme` on `<html>` and saves the choice.
Its listener in `main.js` calls `atlas.retheme()` (backdrop paint from CSS
tokens, `src/map/basemap-style.js`) and redraws the data layer, because
"not significant" and "unavailable" colors are theme tokens too.

## 5. The browser code, module by module

"Pure" modules import nothing from the DOM side, so `node --test` can load them.

| Module | Pure? | What it does | Main exports |
| --- | --- | --- | --- |
| `main.js` | no | Creates the store, workspace, map and panels; binds commands, keys and events; exposes `window.rumb` | — |
| `core/store.js` | yes | One state object; `set(patch)` tells listeners which keys changed | `createStore` |
| `core/state.js` | yes | Defaults, per-layer view keys, upgrading saved states | `defaults`, `normalizeState`, `LAYER_VIEW_KEYS` |
| `core/projects.js` | yes | Version policy, trash, copy names, change labels, the undo stack | `shouldVersion`, `describeChange`, `UndoStack` |
| `core/autosave.js` | no | Saves the open project to IndexedDB, versions, undo and redo, reopening (lazy) | `startAutosave` |
| `core/workspace.js` | mostly | Catalog, reference files (cached as Blobs), imports, DuckDB, neighbor graphs, staging a restore | `createWorkspace` |
| `core/features.js` | yes | Feature IDs, polygon test, numeric fields, groups | `featureId`, `numericFields`, `groups` |
| `core/commands.js` | yes | The list of commands | `COMMANDS`, `bindCommands` |
| `core/keys.js` | yes | Shortcut table, typing test, key → command | `SHORTCUTS`, `KEY_OF`, `shortcutFor` |
| `core/settings.js` | yes | Themes list, appearance settings, coordinate formats | `THEMES`, `normalizeSettings`, `formatPosition` |
| `core/storage.js` | yes | `localStorage` under `rumb.` | `load`, `save` |
| `core/about.js` | yes | The about text | `ABOUT` |
| `catalog/catalog.js` | yes | Loads and checks the catalog and the layer library; field labels; starter SQL | `loadCatalog`, `loadLibrary`, `layerMeta`, `fieldInfo`, `fieldLabel` |
| `catalog/popup.js` | yes | Popup rows from a layer's popup fields, formatted | `popupRows`, `formatValue` |
| `catalog/geo-catalog.js` | yes | The geo catalog (`geo/catalog.json`): loading and checking it; levels, sources, variables and their `(level, year)` availability; search; companion columns (MOE, CI, counts); DuckDB SQL for a boundary view and a layer's joined variables (`<var>_<year>` when two years are loaded); legacy layer ids to levels | `loadGeoCatalog`, `validateGeoCatalog`, `variablesForLevel`, `searchCatalogVariables`, `geoTableSQL`, `boundaryViewSQL`, `migrateLegacyLayer` |
| `catalog/gaps.js` | yes | Notes for areas a source reports few measures for (`meta.gaps`, such as Connecticut's planning regions in County Health Rankings) | `gapNotes` |
| `core/geo-layers.js` | yes | Boundary layers `{ kind: "geo", level, vars: [{ var, year }] }`: the starting county layer, ids, adding and removing variables (at most 80), subtitles and credits, what a query layer keeps from the boundary it is drawn on, migrating old projects and links | `defaultCountySpec`, `normalizeGeoSpec`, `geoLayerId`, `addVarsToGeoSpec`, `removeVarFromGeoSpec`, `queryLayerMeta`, `layerCredit`, `joinCredits`, `migrateLegacyState` |
| `core/layer-uses.js` | yes | What in a project uses a layer (stories, print layouts, other layers' SQL), and the project without it | `layerUses`, `withoutProjectLayer` |
| `core/file-name.js` | yes | File names from a title or id: letters, digits, dots, dashes and underscores, accents dropped | `fileName` |
| `core/bridge.js` | yes | The versioned `window.rumb.bridge` contract for paired tabs: what rumb offers (`BRIDGE_CAPABILITIES`), layers out and in as Parquet+WKB or GeoJSON, joins, stories | `createBridge`, `decodeBridgeParquet`, `joinBridgeTable`, `BRIDGE_CAPABILITIES` |
| `core/bridge-channel.js` | yes (BroadcastChannel) | The protocol between paired tabs, shared with denr, Story Studio and scratchy, which copy this file: rooms and links, transfer limits, story requests, the channel. No imports | `openBridgeChannel`, `parseBridgeRoom`, `bridgeUrl`, `peerName`, `peerTakes`, `busyText`, `storyScenePayload`, `BRIDGE_VERSION` |
| `core/stack.js` | yes | The layer stack and its groups: add, remove, move, drag drops, group visibility, the tree as rows, normalize | `withLayer`, `moveLayer`, `dropLayer`, `dropGroup`, `groupLayers`, `treeRows`, `isShown`, `normalizeStack` |
| `core/fields.js` | yes | A layer's field settings: aliases, hidden fields, popup fields | `normalizeFieldConfig` |
| `core/share.js` | yes (CompressionStream) | What a share link carries; encode, decode, check | `shareState`, `encodeShare`, `readShare` |
| `geo/project.js` | yes | Transverse Mercator (EPSG:3814) forward and inverse | `transverseMercator`, `regionProjection` |
| `geo/measure.js`, `geo/coords.js` | yes | Lengths and areas in miles; reading typed coordinates | `measurePath`, `parseCoordinate` |
| `geo/spatial.js` | yes | Plane geometry: boxes, point in polygon, distances | `pointDistance`, `geometryDistance` |
| `geo/filter.js`, `geo/counts.js`, `geo/filter-sql.js` | yes | Radius, buffer and polygon filters; point counts; the filter as DuckDB SQL | `applyFilter`, `countPoints`, `filterSQL` |
| `catalog/format.js` | yes | Number formatting | `number`, `plural` |
| `map/map.js` | no | MapLibre map: the stack, Compare, selection, popups, capture for tools, fit, retheme | `initMap` |
| `map/layer-specs.js` | yes | MapLibre layers for one stacked layer, by kind and band, within its zoom range: outlines and dashes, line ends, point outlines, rotation, sized symbols and area circles | `layerSpecs`, `entryStyle`, `kindOf`, `DASHES`, `CAPS` |
| `map/rules.js` | yes | Rule-based symbology: conditions joined by and/or, a size per rule, matching features, describing rules, MapLibre filter expressions | `matches`, `ruleOf`, `toExpression`, `normalizeRules`, `conditionsOf`, `OPS` |
| `map/look.js` | yes | A layer's look (`entry.style`): its keys and their checks, for links and saved styles | `LOOK_KEYS`, `normalizeLook` |
| `map/proportional.js` | yes | Proportional symbols: sizes by area, Flannery or radius, legend steps, nested circles, where an area's circle goes | `sizer`, `sizeSettings`, `sizeLegend`, `nestedCircles`, `symbolPoint` |
| `map/styles.js` | yes | Styles to copy, paste and save: capture, fit to another layer's fields, saved lists | `captureStyle`, `fitStyle`, `normalizeStyles`, `saveStyle` |
| `map/labels.js` | yes | Label text from a field, a formatted field (`{rate:.1f}`) or an inline formula (`{round(rate, 1)}`, `{if(…)}`), rounding, "Only label where…" rules; the label layer's layout, filter and paint | `labelSpec`, `labelText`, `fillTemplate`, `parseFormula`, `normalizeLabelWhere`, `normalizeLabelStyle` |
| `table/query.js` | yes | The attribute table's columns, filters, search, sort, statistics, counts and CSV | `columnsOf`, `filterRows`, `sortRows`, `fieldStats`, `valueCounts`, `toCSV` |
| `map/deck.js` | no | deck.gl inside MapLibre (its own lazy bundle): hexagons, heatmap, arcs; picking | `createDeck` |
| `map/hexbin.js` | yes | Points binned into pointy hexagons in Web Mercator metres, sized in miles | `hexbin`, `HEX_MILES`, `rgb` |
| `map/point-looks.js` | yes | deck.gl descriptions and legends for a layer drawn as hexagons, a heatmap or arcs | `pointLook`, `lineLook`, `renderOf`, `isExtruded` |
| `map/flows.js` | yes | Neighbor links, access links and origin–destination rows as arcs | `neighborLinks`, `accessLinks`, `odFeatures`, `idLookup` |
| `map/basemap-style.js` | no | Style JSON from tokens: backdrop, roads, anchors, overlays | `buildStyle`, `mapColors`, `neutralColors` |
| `map/classify.js` | yes | Palettes and their groups (OKLab ramps, reversed or custom, unclassed colors), category colors and palettes, quantile, equal, Jenks, SD, pretty (R's `pretty()`), geometric and manual breaks | `palettes`, `PALETTE_GROUPS`, `classify`, `jenks`, `pretty`, `categories`, `ramp`, `continuousColor` |
| `map/symbology.js` | yes | The reader's symbology choices (reverse, custom ramp, unclassed, class and category edits, legend numbers): their defaults and checks, legend number formats, class counts and histogram bins | `SYMBOLOGY_DEFAULTS`, `normalizeSymbology`, `legendNumber`, `rangeStep`, `setClassEdit`, `setCategoryEdit`, `histogramBins` |
| `map/shapes.js` | yes (+ map images) | Nine point shapes as signed distance fields | `SHAPES`, `shapeImage`, `addShapeImages` |
| `map/sketch.js` | no | Click-to-draw for measuring and the polygon filter | `createSketch` |
| `map/legend.js` | no | One legend renderer (map and Compare), and nested circles for sizes (also the published viewer) | `renderLegend`, `classItems`, `classText`, `sizeLegend` |
| `map/export-png.js` | no | PNG with title, legend and credits | `exportMapImage` |
| `data/database.js` | no | DuckDB-Wasm: views, SELECT checks, map and CSV queries, joins | `openDatabase` |
| `data/project.js` | no | `.rumb` ZIP reading and writing | `packProject`, `unpackProject` |
| `data/idb.js` | no | IndexedDB stores for projects, versions and blobs by hash; revision guard; BroadcastChannel | `openProjects`, `digest` |
| `data/formats.js` | yes | Import formats, grouping files by base name, x/y detection, CRS list and parsing | `groupFiles`, `FORMATS`, `COMMON_CRS`, `parseCRS` |
| `data/writers.js` | yes | Shapefile, KML, FlatGeobuf, WKB and GeoPackage geometry blobs | `writeShapefile`, `writeKML`, `writeFlatGeobuf` |
| `data/geopackage.js` | yes (given sql.js) | A GeoPackage 1.4 file with one feature table | `writeGeoPackage` |
| `data/write-vector.js` | no | Reprojects (DuckDB) and writes a vector export (lazy) | `writeVector`, `inCRS` |
| `web/xml.js`, `web/urls.js` | yes | A small XML reader for capabilities; classifying a pasted address, query parameters, the `{bbox-epsg-3857}` template, fetch failures explained (CORS) | `parseXML`, `classify`, `withParams`, `fetchFailure` |
| `web/arcgis.js` | yes | ArcGIS REST: describing roots, folders, services and layers; raster sources (cached tiles, `export`, `exportImage`); legends; queries, paging by offset or ids, Esri JSON to GeoJSON | `describe`, `rasterSource`, `queryURL`, `queryAll`, `esriFeatures` |
| `web/wms.js`, `web/wmts.js`, `web/ogcapi.js` | yes | WMS 1.1/1.3 and WMTS capabilities and raster sources in Web Mercator; OGC API – Features collections and items through `next` links | `parseCapabilities`, `rasterSource`, `collections`, `itemsAll` |
| `web/layers.js` | yes | Web layer specs (what links and projects carry), their ids and checks; the public presets | `webLayer`, `normalizeWeb`, `webLayerId`, `PRESETS` |
| `web/live.js` | no | Layers "in view": fetch the view's features after the map moves (lazy) | `startLive`, `VIEW_LIMIT` |
| `tools/registry.js` | yes | The toolbox's tools (vector SQL tools, raster tools run in the raster worker, and rumb's own panels): groups, inputs and their kinds, defaults, which inputs apply, resolving a form's values, how a run reads in History; combining selections | `TOOLS`, `GROUPS`, `toolById`, `activeInputs`, `resolveParams`, `describeRun`, `combineSelection` |
| `tools/vector.js` | yes | Vector tools as DuckDB SQL builders over temporary tables (longitude/latitude `geom`, `rumb_fid`), measuring in the region's projection; selection SQL; the field calculator and its `$area_sqmi`-style helpers; Delaunay (Bowyer–Watson, in JS) | `buffer`, `dissolve`, `spatialJoin`, `selectByExpression`, `fieldCalculator`, `GEOMETRY_HELPERS`, `delaunay`, … |
| `tools/run.js` | no | Runs a tool: its layers as temporary tables, the SQL, the result imported as a GeoJSON file (a new table and layer) or applied as a selection; zonal statistics and sampling through the raster worker; Log and History (lazy) | `runTool`, `layerInfo`, `toolLayers`, `rasterLayers`, `RESULT_LIMIT` |
| `panels/toolbox.js` | no | The Toolbox panel: search, the tool tree, forms built from the inputs (field and value pickers, helpers), History (lazy) | `createToolbox` |
| `edit/model.js` | yes | Editable layers: field types and names, typing values, inferring a copy's fields, table names; the session's edit buffer with undo; rings and parts as terra-draw shapes and back; moves in Web Mercator; snapping to vertices and edges; the table's SQL | `createBuffer`, `explode`, `assemble`, `translation`, `snapPoint`, `coerce`, `inferFields`, `createTableSQL` |
| `edit/tables.js` | no | Keeps each editable layer's DuckDB table in step with its features (made again after a save, an undo or an opened project; dropped with the layer) | `watchEditableTables` |
| `edit/layers.js` | no | The New layer and Make an editable copy dialogs (lazy) | `newLayer`, `editableCopy`, `copyProblem` |
| `edit/session.js` | no | The edit session: terra-draw in the map, the edit bar, the attribute form, clicks that open features, snapping, copy and paste, save (with `ST_IsValid`) or discard (lazy) | `startSession` |
| `raster/warp.js` | yes | Tile maths for the raster worker: a tile's bounds, the 9 × 9 control grid of source pixel positions and the window it reads, the overview for a tile, quantiles and band statistics, colour ramps, terrarium heights, and painting a tile (one band, RGB or terrarium) | `tileBounds`, `controlGrid`, `gridWindow`, `pickOverview`, `bandStats`, `ramp`, `terrarium`, `paint` |
| `raster/crs.js` | yes | A GeoTIFF's EPSG code from its geokeys and the proj4 definition for it (longitude/latitude, Web Mercator, UTM, or WKT from `data/crs-wkt.json`) | `epsgOf`, `definition`, `crsLabel` |
| `raster/layers.js` | yes | Raster layer specs (what links and projects carry) and their checks; looks: ramps, stretches, hillshade and terrain settings; the cog:// source and its style key; legends | `rasterLayer`, `normalizeRaster`, `normalizeStyle`, `defaultStyle`, `stretchRange`, `rasterSource`, `demSource`, `rasterLegend`, `RAMPS` |
| `raster/worker.js` | no | The raster worker: opens files (`fromBlob`) and URLs (range requests), reads overviews by zoom, warps tiles to Web Mercator, colours them or shades them (Horn's method) as PNG, terrarium tiles for 3D terrain, pixel values, zonal statistics over cell centres and sampling | messages `open`, `tile`, `values`, `zonal`, `sample`, `close` |
| `raster/client.js` | no | Talks to the raster worker; answers MapLibre's `cog://<layer>/<style key>/{z}/{x}/{y}` requests, opening a layer's file on first use (lazy) | `tile`, `values`, `zonal`, `sample`, `open`, `close` |
| `raster/import.js` | no | Adding GeoTIFF files and URLs: reading what they hold, asking for a missing coordinate system, the no-proxy message (lazy) | `importRasters`, `addRasterURL` |
| `panels/symbology.js` | no | Layer Properties ▸ Symbology for features: the ramp picker, class table, histogram with draggable breaks, category table and legend numbers (the renderer and field selects, and colorize, are `panels/style.js`) | `createSymbology` |
| `panels/raster-style.js` | no | Layer Properties ▸ Symbology for a raster: mode, bands, ramp, stretch, hillshade sun, under the areas, 3D terrain (lazy) | `renderRasterStyle` |
| `panels/browser.js` | no | The Browser panel: connections, presets, the service tree, adding and downloading (lazy) | `createBrowser` |
| `panels/imports.js` | no | Unzipping, the layer and CRS choosers, mapping imports (lazy) | `importFiles` |
| `panels/projects.js` | no | Projects on this device, Version history (lazy) | `openProjects`, `openVersions` |
| `data/csv.js`, `data/sql.js` | yes | CSV cells; SQL quoting | `csvText`, `ident`, `sqlString` |
| `data/export.js` | yes | A layer's features for CSV and GeoJSON export (x/y in a projected CRS) | `exportFeatures`, `featuresCSV` |
| `data/offline.js` | no | Registers the service worker; Download for offline | `createOffline` |
| `stats/stats.js` | yes | Moran's I and LISA on contiguity or distance weights; eligibility, permutations, FDR | `analyze`, `prepareUniverse`, `adjustFdr` |
| `stats/methods.js` | yes | The analysis methods: how each result reads in the legend, inspector, CSV, PNG and report | `METHODS`, `methodOf`, `basisOf` |
| `stats/neighbors.js` | yes | k nearest, distance-band and inverse-distance weights; centroids; summaries | `distanceWeights`, `centroid`, `weightsSpec` |
| `stats/hotspots.js` | yes | Getis–Ord Gi*, General G, Geary's C | `hotSpots`, `giStar`, `generalG`, `gearyC` |
| `stats/variants.js` | yes | Bivariate and EB-adjusted Local Moran | `bivariate`, `ebMoran`, `ebStandardize` |
| `stats/rates.js` | yes | EB, spatial EB and window rates, excess risk, Poisson limits, reliability | `rateFields`, `empiricalBayes`, `acsReliability` |
| `stats/scan.js` | yes | Kulldorff's spatial scan (Poisson) with Monte Carlo replicates | `scanAreas`, `scan`, `scanSetup`, `cpuScan`, `llr` |
| `stats/dist.js` | yes | Normal, t, F, chi-square, gamma and Poisson distributions and quantiles | `pnorm`, `qnorm`, `pt`, `pchisq`, `qgamma`, `poissonCI` |
| `stats/random.js` | yes | Keyed streams (Philox2x32-10) for permutations, replicates and envelopes; Mulberry32 for the model diagnostics; shuffles, binomial and multinomial draws | `keyedStream`, `localWords`, `philox2x32`, `randomGenerator`, `binomial`, `multinomial` |
| `stats/permute.js` | yes | Conditional-permutation jobs (local Moran, bivariate, Gi*) and global permutation p-values; sends a large job to the GPU and rechecks its near-ties | `makeJob`, `conditionalP`, `conditionalCounts`, `globalPermutationP` |
| `stats/gpu/device.js` | worker | The WebGPU adapter and device, buffers and read-back | `gpuDevice` |
| `stats/gpu/conditional.js` | worker | The permutation kernel: the CPU's picks, summed in f32, near-ties written out | `gpuConditionalCounts`, `KMAX` |
| `stats/gpu/scan.js` | worker | The scan's replicate maxima as f32 bounds; straddling replicates redone on the CPU | `scanOnDevice` |
| `stats/linalg.js` | yes | Householder QR, (XᵀX)⁻¹, Cholesky, solves, symmetric eigenvalues | `leastSquares`, `qr`, `symmetricEigenvalues` |
| `stats/regression.js` | yes | OLS with GeoDa's diagnostics and the spatial LM tests, from sparse traces | `ols`, `spatialDiagnostics`, `standardize` |
| `stats/spatial-models.js` | yes | ML spatial lag and spatial error models, with impacts | `spatialModel`, `weightEigenvalues`, `brent` |
| `stats/glm.js` | yes | Poisson and negative binomial regression with an offset | `countModel`, `thetaML` |
| `stats/models.js` | yes | A model over a layer's areas: eligibility, residual classes, the worker entry | `fitModel`, `MODEL_TYPES` |
| `stats/access.js` | yes | Nearest facility, facilities within a distance, E2SFCA | `accessMeasures`, `decay` |
| `stats/points.js` | yes | Nearest neighbor, Ripley's L with envelopes, centrography, kernel density | `pointPattern`, `densityGrid`, `centrography` |
| `core/derived.js` | yes | Derived-field and generated-layer specs: rates, models, access, density | `derivedSpec`, `modelSpec`, `accessSpec`, `densitySpec` |
| `ui/chart.js` | partly | Moran scatterplot, point chart, line chart with a band, histogram; nice ticks (pure) | `scatter`, `pointChart`, `lineChart`, `histogram`, `niceTicks` |
| `stats/weights.js` | yes | Queen/rook contiguity with jsts | `polygonNeighbors` |
| `stats/grid.js` | yes | A uniform grid over projected points that narrows distance queries; results match a full scan exactly | `pointGrid`, `within`, `nearest` |
| `stats/compare-score.js` | yes | Compare percentiles, scores, ranks, CSV | `compareAreas`, `comparisonCSV` |
| `stats/pool.js` | yes | Pooled measures (Σ numerator / Σ denominator) with coverage | `aggregate`, `poolOf`, `neighborsOf` |
| `stats/buffer.js` | worker | Buffer outlines with jsts | `bufferOutline` |
| `stats/worker.js`, `stats/client.js` | worker | The worker and its persistent client | `callStats` |
| `panels/*.js` | no | Layers, style, filter, tools, analysis, inspector, find, Compare, workbench, files, share, exports, smoothing | `create…`, `open…` |
| `panels/add-data.js` | no | The Add data dialog (lazy): **By boundary** (a level, then variables by topic with source badges and year chips), **By variable** (search the catalog, pick a `level · year`), **Reference layers** (the library) and **Import** (files, web services, COG URLs) | `openAddData` |
| `panels/bridge.js` | no | Analysis ▸ Connect to DENR…: opens or joins a bridge room (`?bridge=<uuid>`), answers DENR's requests, sends the current layer or selection as a data frame or sf object | `openBridge`, `connectBridge` |
| `panels/compare.js` | no | Compare: rank areas on two or three weighted indicators with a linked map, scatterplot and table | `createCompare` |
| `panels/find.js` | no | Find a feature by name, group or id; also feeds the palette | `findFeatures`, `openFind` |
| `panels/layers.js` | no | The layer tree: rows, groups, drag and drop, the layer and group menus, rename in place, legends under rows, and the project's layers that are off the map, which can be deleted there | `renderLayers`, `fillLegends`, `openLibrary` |
| `panels/properties.js` | no | Layer Properties tabs: the rules editor, Labels, Rendering's zoom range, Fields, Source | `createProperties` |
| `panels/table.js` | no | The attribute table: tabs per layer, the windowed grid, column popovers, selection sync, stepping, CSV | `createTable` |
| `panels/methods/*.js` | no | Controls a method adds under the Method menu (loaded when chosen) | `render` |
| `panels/access.js`, `panels/density.js`, `panels/smooth.js`, `panels/flows.js` | no | The access, density surface, smoothing and flows dialogs (loaded when used) | `openAccess`, `openDensity`, `openSmooth`, `openFlows` |
| `report/report.js` | no | The quick report (loaded when used) | `openReport`, `buildReport` |
| `print/layout.js` | yes | Print layouts in mm, y down from the page's top-left: page sizes, item types, the five templates (portrait, landscape, two maps side by side, poster, report), up to six map frames each with its own scene (follow the main map, one layer group, or chosen layers) and legends, scale bars and north arrows tied to a frame by `mapId`, add, move, resize and order items, snapping to margins, centres and other items, a frame's view and scale (and its zoom on screen), scale-bar lengths, the north arrow's turn, what a frame is called, saved layouts checked | `createLayout`, `addItem`, `moveItem`, `snapRect`, `resizeRect`, `frameView`, `frameScale`, `screenZoom`, `scaleBar`, `normalizeLayouts`, `normalizeScene`, `sceneLayerIds`, `mapLabel`, `TEMPLATES`, `MAX_MAPS` |
| `print/compose.js` | yes (given a text measure) | A layout as drawing operations (rectangles, lines, polygons, circles, text, frames, images) and warnings, which the PNG and PDF writers both draw: wrapped text, the legend in columns, the scale bar, the north arrow | `compose`, `fitText` |
| `print/text.js` | yes | Text the PDF's standard fonts can encode (WinAnsi): ≥ as ">=", accents dropped where needed, else "?", and what was lost; word wrapping | `printable`, `wrapText`, `winAnsi` |
| `print/paper.js` | yes | Paper colours for maps and the page's ink (Workstation light's map tokens; a test checks them against `tokens.css`) | `PAPER_COLORS`, `INK` |
| `core/viewer.js` | yes | The viewer (`?viewer=1`): its options from the query, viewer links, the app's address back, embed code, the keys a viewer keeps | `viewerOptions`, `viewerUrl`, `appUrl`, `embedCode`, `VIEWER_COMMANDS` |
| `panels/viewer.js` | no | A viewer's layer list with boxes to show or hide layers, and "Open in rumb" with the map as it is (lazy, viewers only) | `createViewer` |
| `panels/publish.js` | no | Project ▸ Publish: the viewer link and its options, embed code, making and saving a package (lazy) | `createPublish` |
| `publish/package.js` | yes | A package's map.json and data files from the map's style (working marks, camera and terrain out; GeoJSON over 4 KB to files; tiles by address made absolute; rasters as image sources), the tiles for a raster's picture, the README, sizes | `packageMap`, `pictureGrid`, `packageReadme`, `packageBytes` |
| `publish/build.js` | no | Gathers a package in the browser: the paper style, legends, popups, tiled layers' feature-state colours, raster pictures from their own tiles, the viewer's files; zips it with zip.js (lazy) | `makePackage`, `zipPackage` |
| `viewer/parts.js` | no | Shared popup and legend DOM builders used by web map packages and exported stories | `popupContent`, `legendSection` |
| `viewer/viewer.js` | no | A package's viewer: reads map.json, draws it with MapLibre (PMTiles for linked tiles), title, legend, layer list, popups through `viewer/parts.js` | — |
| `print/render.js` | no | A frame drawn by a second, hidden MapLibre map at the print size and dpi (the paper or theme style, deck.gl looks, up to the GPU's limit), each frame's own layers, the locator map's bounds, the page's credits (from the layers drawn on the page) and date, the canvas writer and PNG export | `renderFrame`, `renderFrames`, `creditsText`, `drawOps`, `renderPNG`, `canvasLimit` |
| `print/pdf.js` | no | The PDF writer: pdf-lib, standard fonts, shapes as vectors, frames as PNG or JPEG pictures (lazy) | `renderPDF`, `savePDF` |
| `panels/print.js` | no | The Print layout panel: the page at screen scale, item boxes with handles, guides, the live map frame and the locator picture, page and item settings, the check before printing, exports (lazy). Leaving a field redraws the panel, so a pressed bar or settings pane is redrawn only after the release | `createPrint` |
| `story/core/model.js` | yes | The story format (`rumb-story` v1): stories (`layout`: `tour` / `scroll` / `narrated`), scenes (`map`, `title`, `text` slide, `image`, `video`, `table`, `sketch`, `html` stages, `annotations`, `narration`, `captions`, Markdown text, presenter notes, transition, advance, thumbnail), validation and immutable edits | `normalizeStories`, `createStory`, `makeScene`, `addScene`, `addSourceScene`, `moveScene`, `duplicateScene`, `removeScene`, `updateScene`, `sceneLabel`, `statText`, `withoutNotes`, `TRANSITIONS`, `LAYOUTS` |
| `story/core/annotations.js` | yes | Scene annotations (callout, arrow, highlight circle/box, text label) with clean vector and deterministic hand-drawn (`sketch`) SVG strokes, anchored to stage or projected map coordinates | `normalizeAnnotations`, `renderAnnotations`, `sketchLinePath`, `sketchRectPath`, `sketchEllipsePath` |
| `story/core/captions.js` | yes | Pure WebVTT & SRT captions parser, formatter, cue editing (`updateCue`, `splitCue`, `mergeCueWithNext`, `deleteCue`, `shiftCues`) and active cue lookup (`MM:SS.mmm` and `HH:MM:SS.mmm`, strips HTML cue tags) | `parseVtt`, `parseSubtitles`, `formatVtt`, `formatSrt`, `activeCue`, `normalizeVtt`, `splitCue`, `mergeCueWithNext` |
| `story/core/receive.js` | yes | Scenes from a paired tab: which kinds a story takes and up to what size, the stories to choose from, adding the scene | `receiveScene`, `storyList`, `STORY_CAPABILITIES` |
| `story/core/table.js` | yes | Pure RFC 4180 CSV/TSV parser, object-array converter, table normalizer, numeric-aware sorter and substring filter for story table scenes | `parseDelimited`, `tableFromObjects`, `normalizeTable`, `sortTableRows`, `filterTableRows` |
| `story/core/sketch.js` | yes | Pure Excalidraw / Scratchy JSON-to-SVG renderer and multi-frame scene extractor, encoded as safe `data:image/svg+xml;base64` URLs | `excalidrawToSvg`, `extractExcalidrawFrames`, `svgToDataUrl` |
| `story/record.js` | no | Browser `MediaRecorder` helper for per-scene voice, webcam and screen recording (MP4 first, WebM fallback; lazy) | `startRecording`, `pickMimeType` |
| `story/transcribe.js` | no | Live speech-to-text WebVTT captioning during recording (Web Speech API) and 16 kHz mono PCM decoding helper (`audioToMono16k`, lazy) | `supportsLiveSpeech`, `startLiveCaptions`, `audioToMono16k` |
| `story/core/markdown.js` | yes | The Markdown subset scene text uses, parsed to a tree and drawn with `h()`: headings, lists, quotes, rules, bold, italic, code, links (http, https and mailto only); no HTML gets through | `parseMarkdown`, `toNodes`, `safeHref`, `plainText` |
| `story/core/media.js` | yes | Chunked base64, `CompressionStream`/`DecompressionStream` gzip helpers, and lazy inline/folder asset reader for exported stories | `bytesToBase64`, `base64ToBytes`, `gzipBytes`, `gunzipBytes`, `readInlineAssets` |
| `story/core/pack.js` | yes | Pure single-file `.story.html` and folder (`.zip`) assembly with strict CSP `<meta>` and script-tag escaping | `buildCsp`, `safeScriptText`, `packSingleFile`, `packFolder` |
| `story/core/player.js` | partly (its key and step helpers) | The player in Tour, Scroll (sidecar), or Narrated layout and phone view: sticky stage, `text`/`image`/`video`/`table`/`sketch`/`html` stages, interactive sortable/filterable tables, sandboxed HTML iframes, clickable transcript drawer (`T`), SVG annotation overlay, live-presenting controls (laser pointer `L`, black/white blank screen `B`/`W`, presenter timer & next-scene preview), Explore / Back to scene, Open this in rumb links | `createPlayer`, `keyAction`, `stepIndex` |
| `story/looks.js` | yes | Deduplicates shared GeoJSON geometry across scenes into one source with per-scene style columns (`__c1`, `__s1`, …) and rewrites MapLibre expressions | `dedupeLooks`, `rewriteExpressions` |
| `story/map-stage.js` | no | Standalone MapLibre stage for exported stories (blob/data worker, in-memory GeoJSON, `setStyle` diff, legend, layer toggle, popups, Explore/lock) | `createMapStage` |
| `story/player-entry.js` | no | IIFE entry point for `vendor/story-*/player.js` + `player.css` | — |
| `story/export.js` | no | Walks map scenes, captures print styles/legends/rasters/viewer links, deduplicates looks, compresses assets, and packs `.story.html` and `.zip` (lazy) | `exportStory`, `zipStoryFolder` |
| `story/capture.js` | no | A map scene from rumb's state (the stack, groups, each shown layer's view keys, roads, places, graticule, the filter, the camera, a thumbnail) and putting one back, as a project restore does | `snapshotScene`, `scenePatch`, `captureScene`, `applyScene`, `moveCamera` |
| `story/rumb-stage.js` | no | Presenting inside rumb: the live map as the player's stage, autosave and undo held, Explore/lock and Back to scene, project and camera restored on exit (lazy) | `presentStory`, `rumbStage` |
| `panels/story.js` | no | The Story panel: stories, layout picker, scene list (thumbnails, drag and Alt+arrow reordering, per-scene menu), map lock, scene text/timing, and Export dialog (lazy) | `createStoryPanel` |
| `ui/dom.js` | no | `$`, `h`, `s`, `fill`, `icon`, `toast`, `on` | — |
| `ui/icons.js` | yes | Stroke icons on a 24px grid, drawn with `currentColor` | `icons` |
| `ui/palette.js` | partly | Ranking (pure) and the palette dialog | `fuzzyScore`, `rankItems`, `createPalette` |
| `ui/themes.js`, `ui/help.js`, `ui/statusbar.js`, `ui/drop.js`, `ui/fullscreen.js` | partly | Appearance, help sheet, status bar slots, drag-and-drop, browser Fullscreen API toggle with Apple touch detection | — |
| `panels/reset.js` | partly | **Project ▸ Reset rumb…** confirmation dialog and origin-safe `clearBrowserData` (wipes `rumb-projects`, `rumb.*` preferences, `rumb-pending`, and optionally offline `rumb-*` caches) | `openReset`, `clearBrowserData` |
| `ui/layout-tree.js` | yes | The dock layout: splits, panes, panels, presets, moves | `normalizeLayout`, `movePanel`, `splitPane`, `restorePanel`, `preset` |
| `ui/docks.js`, `ui/tab-drag.js` | no | Renders the layout: dividers, tab strips, tab dragging, pane menus, the phone switcher | `createDocks`, `dragTabs` |
| `ui/menu.js`, `ui/menubar.js` | no | Popover menus; the ARIA menu bar built from `MENUS` | `openMenu`, `createMenubar` |
| `panels/log.js`, `panels/bookmarks.js` | no | The Log panel (every toast); Bookmarks… | `createLog`, `openBookmarks` |
| `core/bookmarks.js`, `geo/scale.js` | yes | Bookmark lists; map scale 1:N from zoom and back | `addBookmark`, `scaleAt`, `zoomForScale`, `parseScale` |
| `ui/motion.js` | yes (one `matchMedia` call aside) | When the boot screen shows, whether readouts animate, camera-move durations | `bootWanted`, `readoutsAnimate`, `moveDuration` |
| `ui/boot.js` | no | The boot screen, its own bundle `dist/boot.js` | — |
| `ui/readouts.js` | no | Values that scramble into place (GSAP, lazy) | `readout`, `startReadouts` |

**Conventions.**
- Build DOM with `h(tag, props, ...children)`; never assemble HTML strings.
- `fill(el, ...)` replaces children and skips `false`/`null`, for conditional
  parts.
- Handlers attached with `on()` turn a thrown `Error` into a toast, so code can
  simply `throw new Error("message for the reader")`.
- File and query work goes through `app.perform(button, fn)`, which runs one
  at a time and reports errors.
- Code style: double quotes, semicolons, a comment at the top of each module
  saying what it is for.

## 6. Data: regions and the catalog

`public/data/index.json` lists regions; the page opens `default`. Each region
folder has a `catalog.json`:

- `region`: id, name, bounds, credit line, and the backdrop (files, the extent
  of the regional backdrop, and labels for neighboring states).
- `layers[0]`: the reference layer:
  - `files`: display GeoJSON, GeoParquet, neighbors, sources;
  - `idField`, `labelField`, `groupField` (county);
  - `measures` (offered in the map style);
  - `fields`: label, unit, margin of error, count, universe, source, vintage;
  - `compare`: the reference file, lead fields, notes and links.

**Boundaries and variables (the geo catalog).** A region whose `catalog.json`
has `"geoCatalog": "geo/catalog.json"` keeps its boundaries apart from its
indicators (written by `scripts/prepare-geo-catalog.R`; Mississippi and
Delaware are committed):

- `geo/<level>.geojson`, `.parquet` and `.neighbors.json` for each level
  (`state`, `county`, `tract`, and districts), carrying only an id, a name and
  a group field;
- `data/source=<src>/level=<level>/year=<yyyy>.parquet`, one wide table per
  source, level and year;
- `geo/catalog.json`: `levels` (category `admin` or `district`, nouns,
  count, id and label fields, vintage, files, `populationVar`), `sources`
  (name, credit, vintage, confidence, URL), `variables` (label, topic,
  format, unit, companion `moe`/`count`/`universe` columns, and
  `availability`: `{ level, year, file, column, boundary }`), and
  `legacyMap` (old polygon library ids to a level and its variables).
  `validateGeoCatalog()` checks it, and `scripts/check-region.mjs` checks it
  against the files.

A boundary layer in the stack is `{ kind: "geo", level, vars: [{ var, year }] }`
(`core/geo-layers.js`), with the level as its id (`county`,
`school_district`, …), so a share link carries no geometry. The workspace
reads `geo/catalog.json` on first use, caches each level's GeoJSON and
neighbors, and reads only the asked-for columns (and their companions) from
the Parquet tables with hyparquet. DuckDB gets a `catalog` table, a
`geo_<level>` view for each boundary, and a view per layer that joins its
variables (`SELECT * FROM county`). Older projects and links that name
`chr_counties_2025`, `census_county_*_2020` or a district layer are moved to
the matching level, with field names remapped, by `migrateLegacyState()`.
Point, line and tile layers stay in the library.

**What a new workspace opens on.** When the region has a geo catalog with a
`county` level, a fresh workspace (no project, link or autosave) starts on
Counties with one lead indicator (the first available of 2020 Census
poverty, then County Health Rankings measures) and the level's population
variable, so rates, access and Compare work at once (`starterState()` in
`main.js`). The tract reference files then load only when something needs
them. Setting the `rumb.start` preference to tracts in a browser
(`localStorage.setItem("rumb.start", '"tracts"')`; preferences are stored
as JSON) keeps the old tract start; a region without a geo catalog, or a county load that
fails, also falls back to tracts. Offline, the county files and roads are
precached by the service worker, so the county start works without a
network.

**Pairing with DENR.** **Analysis ▸ Connect to DENR…** (`panels/bridge.js`)
opens a room shared with a DENR tab on the same origin
(`../denr/?bridge=<uuid>`) over a BroadcastChannel; nothing goes through a
server. `core/bridge.js` defines what rumb hands out and takes in
(`window.rumb.bridge`, its capabilities) and moves layers either as Parquet
with WKB geometry or, as a fallback, GeoJSON.
DENR can ask for a layer or send back a table, which rumb joins on a guessed
key. With the `story` capability, DENR can also ask for the project's stories
(`stories`) and add a scene at the end of one, or of a new story
(`story.add`, `bridge.addStoryScene()`). `storyTypes` lists the kinds it can
send: `image` (a plot), `table`, `sketch` (a drawing, also as a picture) and
`html` (a report, shown without its scripts). The limits go with it:
`maxImageBytes`, `maxHtmlBytes`, `maxTableRows` and `maxTableCols`; a longer
table is cut to its limits. `BRIDGE_VERSION` stays 1: a DENR that doesn't see
`story` doesn't offer it, and one that sees no `storyTypes` sends pictures
only. The bridge launcher in the
separate `rumb-denr-bridge` repository uses the same contract.

**The shared bridge file.** `core/bridge-channel.js` is the protocol itself, and
this repository has the copy to edit. denr and scratchy copy it with
`npm run sync-bridge`, Story Studio with `npm run sync-core`. Each app updates
in its own time, and so does each reader's browser, so a new version must work
with the one before: add optional fields, and don't change what one means. Each
side says its name (`app`) and the requests it answers (`actions`) in its
capabilities. rumb answers `targets`, `layer`, `stories` and `story.add`, and
asks DENR for `object`; a peer that sends no list is asked as before. Any tab
that sends scenes can pair: from scratchy the dialog says so, and *Send to
DENR* stays off because scratchy doesn't list `object`.

Two tabs that pair stay paired. When a third says hello, the tab it asks
sends its peer a hello too. If the peer answers, the third gets `busy` with
both apps' names, and shows `busyText()` ("Story Studio is paired with DENR.
Disconnect DENR first."). If nothing comes back in 3 seconds and no transfer is
running, the peer has crashed or sleeps: it is sent a `bye`, and the third
takes its place. A version from before `busy` ignores it and keeps asking.

**The layer library** (`layers/library.json`) is written by
`scripts/prepare-layers.R` from the manifest `scripts/layers.json`. Each layer
has:

- `id`, `name`, `group`, `geometry` (point, line, polygon), `file` and, for
  polygons, `neighbors`;
- `count`, `bbox`;
- `labelField`, `typeField`, `placeField`, `populationField`;
- `popupFields`, `measures`;
- `fields`, each with a label, a format (text, number, integer, percent,
  rate, currency, phone, url), a unit and a `pool` rule;
- `style.color`, `credit`, `vintage`, and `source` (URL, terms, input and
  output SHA-256).

Feature IDs are the top-level GeoJSON `id`. The catalog points at the library
(`"library": "layers/library.json"`). `validateLibrary()` checks it, and a unit
test checks it against every file.

**Tile layers.** A catalog's `"tiles": "tiles/tiles.json"` adds tile layers
to the library, marked `tiled`: the national tract map (`us`), and Delaware's
hidden test copy. `scripts/build-tiles.mjs` writes them (section 13). An entry
has `tiles` (a PMTiles file), `sourceLayer`, `minzoom`, `maxzoom`, `idField`,
`values` (a Parquet file), `states` (each state's `start` row and `rows`), and
the usual `measures` and `fields`.

- **Features.** `ws.loadLayer()` makes one feature per row of the values file,
  with no geometry: its id, name and county. `ensureFields()` reads a field,
  and the fields its meaning rests on (MOE, counts, limits, pooling), as
  columns by HTTP range requests (`src/data/parquet.js` `readColumns`). The
  file's size comes from a one-byte range request, not HEAD: GitHub Pages
  gzips, so a HEAD's Content-Length is the compressed size (`npm run serve`
  does the same, so the tests see it). So `colorize()` runs unchanged.
- **Map.** `addLayer(id, kind, style, tiled)` makes a vector source with
  `promoteId`. `setData()` writes `color`, `out` and `unreliable` as
  feature-state, and `select()` writes `selected` and `neighbor`. Clicks read
  the promoted id.
- **The reader.** `src/map/tiles.js` (pmtiles) is a lazy chunk. It takes
  `addProtocol` from the map, so MapLibre stays in `app.js`.
- **Scope.** `src/core/scope.js` makes a tile layer view-only. Analysis and
  Filter are inert under a note (`src/panels/scope.js`), and Find, the
  filters, Compare and the analysis commands refuse with the reason. The
  inspector's **Open <state>** reloads into the tract's state with
  `?at=lon,lat,zoom`, which the app applies once and drops.

**The map's layers.** Each stacked layer gets a source `lyr-<id>` and the
layers `-fill`, `-outline`, `-line`, `-point` or `-shape` and `-label`. They
sit in three bands, each closed by a hidden anchor layer:

| Band | Holds | Position |
| --- | --- | --- |
| `anchor-areas` | fills, outlines and lines | below the roads |
| `anchor-points` | points | above the roads |
| `anchor-labels` | labels | above selections |

Within a band, the stack order decides. Compare draws from its own `cmp`
source while the stack is hidden. The selection draws from `selection`, and
the field tools from `sketch`, `filter` and `locate`. A MapLibre layer id
never changes type: a point layer switches between `-point` (circles) and
`-shape` (symbols).

**State keys.**

| Key | Holds |
| --- | --- |
| `stack` | `[{ id, visible, style, label, counts }]`, bottom to top |
| `active` | the current layer |
| `groups` | layer groups in the Layers panel |
| `symbolRules` | rule-based colors of the current layer, or null |
| `filter`, `filterMode` | the spatial filter, and whether the rest is dimmed or hidden |
| `picks` | more selected features |
| `category`, `breaks` | a field to color by; manual class breaks |
| `reverse`, `customRamp`, `continuous` | a reversed ramp; the Custom palette's colors; unclassed colors |
| `classEdits`, `categoryStyle`, `legendFormat` | the reader's class colors, labels and hidden classes; category palette, count, colors, labels, hidden and merged values; legend numbers, and classes written "20 to 24.9" with `ranges` (`map/symbology.js`) |
| `roads`, `graticule` | the backdrop options |
| `styles` | saved styles, `[{ name, style }]` (`map/styles.js`), never in a share link |
| `layers[].geo` | a boundary layer's level and variables, `{ kind: "geo", level, vars }` (`core/geo-layers.js`) |
| `places` | basemap city names above areas, below them, or hidden (**Layer ▸ City names**) |

`normalizeState()` brings older projects up to date. Their single active
layer becomes the stack.

Nothing about Mississippi is in `src/`. **Regions.** Two are committed:
Mississippi (the default, with the MARIS library) and Delaware (the small
fixture the pipeline builds). The other 49 are built in CI by
`scripts/build-regions.mjs` and merged into `dist/data/` and the index
(`RUMB_REGIONS`). `tests/core.test.js` runs `scripts/check-region.mjs` on
every committed region.

- **Which region opens** (`src/core/regions.js`): `?r=<id>`, then the
  region used last on the device (`rumb.region` in localStorage), then
  `index.default`.
- **Changing region reloads the page.** The catalog, projection and
  workspace are fixed when the app starts. The state picker
  (`src/panels/regions.js`, the region tag or **Change state…**), share
  links for another region, and projects from another region all go through
  `app.openRegion()`. A project waits in the `rumb-pending` cache across the
  reload (`?restore=1`).
- **Index entries** carry `id`, `name`, `path`, `tracts` (or `counties`
  for the national region) and `bounds`, so the picker reads nothing else.
- **The national region** (`us`, `scripts/regions.json` `national`) is built
  by the same scripts with `--state US`. Its reference layer is `counties`,
  in EPSG:5070. `--all` and the CI shards leave it out of the states; it
  joins the lightest shard.
- **To add or refresh a state:** `node scripts/build-regions.mjs <id> --pin`,
  review `scripts/sources/<id>.json`, and commit the pins. CI builds it on
  the next deploy.

## 7. The design system and themes

- `src/styles/tokens.css` defines every color, font and size as a CSS variable:
  - surfaces `--bg0…3`, text `--text1…3`, lines;
  - `--accent`, `--accent-2`, `--sel`, `--sem-*`;
  - map colors `--map-*`, plot colors `--plot-*`, `--na`, `--cluster-ns`;
  - fonts `--ui-font`, `--display-font`, `--label-font`, `--mono-font`.
- **Workstation** is the default for new visitors (`normalizeSettings`); a
  stored theme is kept. The setting `workstation` follows the system's light
  or dark (`resolveTheme`), drawn as `workstation-light` or
  `workstation-dark`; those two can also be chosen directly.
- A theme is one block, `:root[data-theme="id"] { … }`. Rules in the other CSS
  files use only variables.
- `src/styles/themes.css` holds each theme's ornament: corner ticks, HUD
  brackets and grid, the Field Kit hazard stripe, Starship bands and elbows.
  All of it switches off with `data-decor="off"`.
- **Data colors** (`map/classify.js`) are the same in every theme; only the
  neutrals (`--na`, `--cluster-ns`) follow it. Terminal Night filters the map
  and data chips red with `--data-filter`; exported PNGs are not filtered.
- Motion is near zero: `--dur-fast` fades, a pulsing status dot, and a global
  `prefers-reduced-motion` switch. `src/ui/motion.js` decides the optional
  motion, and the system's reduce-motion setting wins over Appearance:
  - **Boot screen** (`src/ui/boot.js`, its own bundle `dist/boot.js`, which
    the build fails above 20 KB). It loads before `app.js` and draws a WebGL2
    contour field in the theme's colors behind a load log. `main.js` reports
    each stage as a `rumb:boot` event (`app`, `catalog`, `engine`, `display`,
    `first-map`, `error`), and the log prints them with the time since
    navigation. It shows once per app version (`rumb.boot` holds the version
    it last showed for), leaves at the first map (no sooner than 700 ms after
    it appeared) or on any key or click, and gives up after 10 s. `?boot=1`
    forces it.
  - **Readouts** (`src/ui/readouts.js`). `readout(el, text, key)` writes a
    value; after the first map, with motion allowed, GSAP and its
    ScrambleTextPlugin load as a chunk and a changed value scrambles into
    place, with `aria-busy` set until it settles. `key` names values in
    panels that rebuild their elements (the analysis summary, a filter's
    counts). Pointer-move readouts never go through it.
  - Map camera moves (`fit`, `flyTo`) jump instead of flying.

**To add a theme:**
1. Add an entry to `THEMES` in `src/core/settings.js` (id, name, note, swatch,
   theme color).
2. Copy a token block in `tokens.css` and change the values.
3. Optionally add ornament in `themes.css`.
4. Add its id to the theme list in `tests/e2e/e2e.mjs` and `scripts/screens.mjs`.

Fonts come from Fontsource packages; `tokens.css` references the woff2 files
in `node_modules`, and esbuild copies them to `dist/assets/` with a hash. A
font downloads only when a theme uses it.

## 8. Commands, keys and the palette

- `COMMANDS` (`src/core/commands.js`) names every action; `main.js` binds a
  handler for each (`bindCommands`).
- `KEY_OF` and `SHORTCUTS` (`src/core/keys.js`) map keys to commands; the help
  sheet is drawn from `SHORTCUTS`.
- `MENUS` (same file) lays out the menu bar by command id, with `-` for a
  separator and `@panels`, `@layouts`, `@bookmarks` for lists the menu bar
  fills in. A command's optional `short` label is used in menus. A menu with
  no items is hidden. F10 focuses the bar.
- While a layer is edited, `app.editing.key(e)` takes Delete, Backspace,
  Escape and Ctrl/⌘ C and V first, and Undo and Redo (with their menu
  labels) go to the session's own undo; a save then becomes one step of the
  project's undo (`app.autosave.checkpoint()` closes the step before and
  after it).
- The toolbar (`#toolbar` in `index.html`) runs commands by `data-command`
  and picks the map tool by `data-mode` (pan, identify, select, measure;
  `atlas.setMode`).
- The palette (`src/ui/palette.js`, ranking from Plank) lists the commands,
  then layers, measures, bookmarks and themes, and, for queries of two or
  more characters, matching places.

**To add a command:** add it to `COMMANDS`, bind its handler in `wire()` in
`main.js`, place it in a menu in `MENUS`, and optionally give it a key in
`KEY_OF` and `SHORTCUTS`. `tests/shell.test.js` fails if a key or menu points
at an unknown command, two keys clash, or a command is in no menu.

## 9. The service worker and offline use

The build fills in `public/sw.js` and writes `dist/offline.json`.

| Cache | Holds | Filled |
| --- | --- | --- |
| `rumb-shell-<version>` | Page, scripts, CSS, fonts, icons | At install; version is a hash of the shell |
| `rumb-data-<id>-<hash>` | One region's `data/<id>/` files; the hash covers only that region, so rebuilding one state leaves the others cached | The default region's catalog, display geography and backdrop at install; the rest on first use |
| `rumb-data-shared-<hash>` | `data/index.json` and `data/shared/` (the world outline every region uses) | The index at install |
| `rumb-vendor-v1` | `vendor/duckdb-<v>/`, `vendor/geoda-lisa-<v>/`, `vendor/deck-<hash>/` (deck.gl, named by its code's hash), `vendor/viewer-<hash>/` (the package viewer, fetched when a package is made) | On first use |
| `rumb-r-<webR version>` | R itself (`R.wasm`, the worker, base files), in builds without their own copy; see below | When R starts |
| `rumb-webr-packages-v1` | R packages from `repo.r-wasm.org`, for the R console. Package files carry their version, so they are kept once fetched; the repository's `PACKAGES` index changes, so it is asked for again each time and the kept copy serves only offline (`tests/sw.test.js`) | On first use |
| `rumb-pending` | A project opened in another region, while the app reopens there | By the restore, then emptied |

**Where R comes from.** A full build carries webR in `vendor/webr-<v>/`. The
published build (`RUMB_SLIM_VENDOR=1`) leaves it out to stay under the size
limit, and `src/r/source.js` tries, in order:

1. `vendor/webr-<v>/`, which the service worker answers for (`runtimeFile()`
   in `public/sw.js`): from any cache on this origin, then from denr's copy at
   `../denr/webr-<v>/`, then from `webr.r-wasm.org`. What it fetches is kept
   in `rumb-r-<v>` under denr's address, so R works offline afterwards, and
   denr finds the files too.
2. With no service worker, denr's folder directly, then `webr.r-wasm.org`.

The folder name carries the version, so denr moving to another webR first
only means rumb goes back to `webr.r-wasm.org` until it is updated. Packages
work the same way: a file either app has kept is not downloaded again. Each
app deletes only its own caches, so if denr drops files rumb was using, rumb
fetches them the next time it is online.

**How layers reach R** (`src/r/files.js`). Before each run rumb writes the list
of loaded layers (`rumb_layers()`). The layers themselves go only once a run's
code mentions `rumb_layer`, and again when they change. Each one is written as
GeoJSON in slices, so the page keeps answering, and mounted read-only as a Blob
at `/tmp/rumb/<id>/layer.geojson`. Don't use `webR.FS.writeFile()` for anything
big: webR copies it one boxed byte at a time, and 26 MB could hang Safari for
minutes.

`offline.json` lists `vendor`, `shared` and `regions: { <id>: [...] }` files,
and `bytes` for the runtimes and shared data (`base`) and for each region.
**Download for offline** (palette or command) fetches the vendor files, the
shared data and the open region's data through the worker and asks for
persistent storage. A region with more than 50 MB of its own data (only the
national region: its tiles) first says how much it downloads and waits for
a yes. A new worker deletes data caches it does not name,
including the single `rumb-data-<hash>` cache of builds before regions.

`RUMB_REGIONS=.cache/data npm run build` adds every state built by
`scripts/build-regions.mjs` to `dist/data/` and to the index, after the
committed regions (Mississippi and Delaware), in name order. With all 51,
`dist` is 589 MB on the published site, with the national region and its
tiles (503 MB before them). Range
requests are answered by slicing the cached file as a Blob, and HEAD requests
by its size. Neither reads the whole file, which matters for the 37 MB of
tiles. A new version installs itself
and the page offers **Reload**. The dev server (`npm run dev`) unregisters the
worker. There is no cross-origin isolation (COOP/COEP); single-threaded DuckDB
does not need it. The worker answers only its own origin's requests, so web
service responses (`src/web/`) are never cached and web layers do not work
offline. Those fetches send no cookies and no referrer
(`credentials: "omit"`, `referrerPolicy: "no-referrer"`), and rumb has no
proxy: a server without CORS headers cannot be used, and `fetchFailure`
says so.

## 10. Storage and file formats

- `localStorage`:
  - `rumb.settings`: theme, text size, decoration, scanlines, coordinate
    format, when the boot screen shows (`boot`: `first`, `always`, `off`) and
    whether readouts animate (`readouts`). The inline script in `index.html`
    applies the look before first paint.
  - `rumb.region`: the last state opened.
  - `rumb.layout`: the dock layout, `{ tree, known }` (`normalizeLayout`
    adds panels a newer version brings, in their home docks).
  - `rumb.boot`: the app version the boot screen last showed for.
  - `rumb.services`: saved web service connections in the Browser panel.
  - **Project ▸ Reset rumb…** (`src/panels/reset.js`) removes only `rumb.*`
    keys, empties and deletes IndexedDB `rumb-projects`, clears `rumb-pending`
    (and optionally `rumb-shell-*`/`rumb-data-*`/`rumb-vendor-*` caches and
    rumb's service worker), then navigates to `location.pathname` so the app
    reopens in the default Mississippi state without affecting sibling apps on
    the same host.
- **IndexedDB `rumb-projects`** (`src/data/idb.js`):
  - `projects`: `{ id, name, region, createdAt, updatedAt, deletedAt,
    revision, fingerprint, head }`. A head is `{ state, camera, inputs }`,
    with each layer's `collection` replaced by `{ blob: <sha256> }` and each
    import's files by `{ name, size, type, key }`.
  - `versions`: `{ id, projectId, createdAt, fingerprint, label, head }`,
    at most 50 per project.
  - `blobs`: `{ key, bytes, type, size }` (bytes, not Blobs, which WebKit cannot keep in a private window), shared by every head and version naming
    them; `gc()` deletes the unnamed ones after a project is deleted.
  - `kv`: `current:<region>`, the project to reopen there.
  - Trashed projects (`deletedAt`) are deleted for good after 30 days, when
    the app next starts.
- **`.rumb` project** (a stored ZIP):
  - `project.json`: `{ format: "rumb", version: 2, state, files }`; the state
    includes query layers (GeoJSON), editable layers (their features, with
    `editable: { table, geometry, fields }`), settings, comparisons, results,
    bookmarks and the camera. Each entry of `files` is an import:
    `{ table, main, reader, label, choices, files: [{ name, path, size }] }`.
    Version 1 projects (one file per import) still open.
  - `imports/<n>/<m>`: the original imported files, a Shapefile with its
    sidecars.
  - `base/`: the reference files, plus the Compare reference when used.
  - `base/layers/`: the files of library layers in the stack, so a project
    opens offline and with the same data.
- Field Atlas projects (`format: "field-atlas"`, `.bgis`) open the same way;
  `normalizeState()` renames old layer flags.
- **Share links** (`#state=…`) are the map's state, deflated and base64url
  encoded, in the part of the address browsers never send. They carry only
  catalog layers and settings, never imported files, SQL or results.
  `readShare()` checks every value against a whitelist.

## 11. Libraries and packages

Versions are pinned exactly in `package.json`. A new version should be at
least two weeks old.

| Package | Version | Licence | Why |
| --- | --- | --- | --- |
| maplibre-gl | 6.23.1 | BSD-3-Clause | WebGL2 map, globe and terrain ready for later; its tile worker is built into `app.js` (`scripts/build.mjs`). With pmtiles and fflate it is also built on its own into `vendor/viewer-<hash>/viewer.js` (about 1.6 MB, 450 KB gzipped), the viewer each web map package carries, with its page, CSS and a THIRD-PARTY.txt of the three licences |
| @duckdb/duckdb-wasm | 1.32.0 | MIT | SQL, spatial joins and Parquet in the browser |
| @geoda/lisa | 0.0.25 | MIT | GeoDaLib observed Local Moran on binary weights (everything else is rumb's own code) |
| jsts | 2.12.1 | EDL-1.0 / EPL-1.0 | DE-9IM contiguity for imported polygons |
| @zip.js/zip.js | 2.8.11 | BSD-3-Clause | Project files, unzipping imports (zip, KMZ), zipping Shapefile exports |
| sql.js | 1.16.0 | MIT | SQLite for GeoPackage exports (`data/geopackage.js`); its wasm is `vendor/sqljs-1.16.0/`, both loaded on first use |
| flatgeobuf | 4.6.0 | BSD-3-Clause | FlatGeobuf exports, a lazy chunk; brings its own flatbuffers 25.9.23 (Apache-2.0), slice-source and @repeaterjs/repeater (MIT) |
| terra-draw, terra-draw-maplibre-gl-adapter | 1.40.0, 1.5.0 | MIT | Drawing and editing (point, line and polygon modes; select mode for corners, midpoints and moves), a lazy chunk with `edit/session.js`. It has no holes or multipart shapes, so the session gives it each ring or part as its own shape; it refuses coordinates finer than nine decimals and moves shapes in Web Mercator, so `edit/model.js` rounds and measures moves there |
| geotiff | 3.0.5 | MIT | Reading GeoTIFF and cloud-optimized GeoTIFF files in the raster worker (`fromBlob` for files, range requests for URLs). Not the 3.1 beta. Tags are read with `fileDirectory.getValue(...)` in version 3. Each decoder is its own chunk, loaded only for files that need it: pako (MIT and Zlib), lerc (Apache-2.0), zstddec (MIT and BSD-3-Clause); with @petamoriken/float16 and quick-lru (MIT) and xml-utils (CC0-1.0) |
| proj4 | 2.23.0 | MIT | Reprojecting raster tiles in the raster worker: UTM and the WKT definitions of `data/crs-wkt.json` (state plane in metres and US survey feet, Albers and others); brings wkt-parser 1.9.0 and mgrs (MIT) |
| pdf-lib | 1.17.1 | MIT | Print layouts as PDF (`print/pdf.js`), a lazy chunk of about 515 KB (205 KB gzipped; pdf-lib itself 270 KB and the standard fonts' metrics 170 KB). Text uses the standard fonts, which encode WinAnsi only, so `print/text.js` swaps or reports other characters. `drawSvgPath` takes SVG's y-down coordinates from its anchor, the page's top-left. Brings @pdf-lib/standard-fonts 1.0.0 and @pdf-lib/upng 1.0.1 (MIT), pako 1.0.11 (MIT and Zlib) and tslib 1.14.1 (0BSD), nested in `node_modules/pdf-lib/node_modules/` |
| hyparquet | 1.32.0 | MIT | Parquet tables and tile-layer values, a lazy chunk |
| gsap (with ScrambleTextPlugin) | 3.15.1 | GSAP Standard "no charge" licence (not OSI open source; free for this use) | Animated readouts, a lazy chunk loaded only with motion allowed |
| pmtiles (with fflate) | 4.5.0 | BSD-3-Clause (MIT) | Vector tiles from one file by range requests, a lazy chunk |
| @deck.gl/core, layers, aggregation-layers, maplibre | 9.4.1 | MIT | Hexagon bins, 3D columns, heatmaps and arcs inside MapLibre's WebGL context; built on its own as `vendor/deck-<hash>/deck.js`, loaded on first use. `@deck.gl/maplibre`, not `@deck.gl/mapbox`, whose overlay reads a `map.transform` MapLibre 6 no longer has. It brings @luma.gl 9.4.2, @math.gl 4.1.1, @loaders.gl 4.5.5, @probe.gl 4.1.2 and mjolnir.js 3.1.1, all MIT |
| @mapbox/vector-tile, pbf | 3.0.0, 5.2.0 | BSD-3-Clause | Decoding tiles in `scripts/check-tiles.mjs` (dev) |
| @fontsource(-variable)/* | 5.3.0 | OFL-1.1 | Theme fonts |
| esbuild | 0.28.2 | MIT | Bundling (dev) |
| playwright | 1.65.1 | Apache-2.0 | Browser tests (dev) |

DuckDB's extensions (parquet, json, spatial and excel for DuckDB 1.4.3) are fetched by
`scripts/vendor-db.mjs` and checked against SHA-256 pins.

The GPU statistics use the browser's WebGPU directly, with no library: the
kernels are WGSL strings in `src/stats/gpu/`.

**Numerics rule:** rumb's statistics are written from the published methods
(papers and textbooks, cited at the top of each module), not ported from R's
or other GPL sources. R, spdep, spatialreg and smerc only produce the
reference values the tests compare against.

**Licence rule:** a shipped library must have a compatible licence. List it in
`shipped` in `scripts/build.mjs`, which writes `dist/THIRD-PARTY.txt`, and in
the README's credits table.

## 12. Tools and the build cycle

```sh
npm run dev          # build once, rebuild src/ and public/ on change, serve /rumb/
npm run build        # production build (minified); prints sizes
npm run build:debug  # readable build with source maps
npm run serve        # serve dist/ like GitHub Pages (RUMB_BASE, RUMB_PORT)
npm run vendor       # stage DuckDB in .cache/vendor/ (the build does this too)
```

`scripts/build.mjs`:
1. stages DuckDB;
2. copies `public/` and the versioned runtimes into `dist/`;
3. bundles `src/main.js` (`app.js`) and `src/stats/worker.js`
   (`stats-worker.js`) as ES modules, with lazy chunks in `chunks/`;
4. writes `bundle-report.txt` and `THIRD-PARTY.txt`;
5. fills in the service worker.

Build constants: `__RUMB_VERSION__`, `__RUMB_DEV__`, `__DUCKDB_FOLDER__`,
`__LISA_WASM__`.

## 13. How to update things

- **DuckDB-Wasm:** bump the version, update the extension version and
  SHA-256 pins in `scripts/vendor-db.mjs` (it refuses a mismatched version),
  run `npm run build` and `npm run e2e`.
- **A data file:** run its prepare script (REPRODUCIBILITY.md), keep
  `catalog.json` in step, run `npm test` (catalog against data, statistics
  against R).
- **A library layer:**
  1. Add or change its entry in `scripts/layers.json`: its URL, the fields
     to keep with labels and formats, its popup fields and its color.
  2. Run `Rscript scripts/prepare-layers.R` (`--pin` for a new or changed download, then review `scripts/sources/`).
  3. Run `npm test`; the library test checks every file and field.
- **The R fixtures** for class breaks, the projection, filters, and counts and
  pooling: rerun `scripts/reference-classify.R`, `reference-geo.R`,
  `reference-filters.R`, `reference-counts.R`, `reference-tools.R` and `reference-rasters.R` only
  when their inputs change.
  `scripts/reference-stats.R` writes every statistics fixture (distributions,
  weights, hot spots, variants, rates, scans) into `tests/stats-reference.json`.
  `scripts/reference-models.R` writes the models, access and point-pattern
  fixtures into `tests/models-reference.json`.
- **The tract tables:** edit `scripts/tables.json` (a variable code must keep
  its label), run `Rscript scripts/prepare-tables.R` (add `--pin` if a download changed, and review `scripts/sources/`), then
  `npm test`.
- **A new analysis method:**
  1. Write it as a pure module in `src/stats/` that takes the same inputs as
     `analyze()` and returns `{ method, byId, … }`. Use `prepareUniverse()`
     for eligibility and weights.
  2. Route its `request` in `src/stats/worker.js`.
  3. Add its entry to `METHODS` in `src/stats/methods.js`: classes and
     colors, feature and summary rows, CSV, report line.
  4. If it needs controls, add `src/panels/methods/<id>.js` and list it in
     `PANELS` in `src/panels/analysis.js`; put new state keys in
     `LAYER_VIEW_KEYS` and the share whitelist.
  5. Add an R fixture to `scripts/reference-stats.R`, a unit test and an e2e
     check.
- **The national tract map:** after the states are built, run
  `node scripts/build-tiles.mjs --out .cache/data/us <every state folder>`
  (tippecanoe 2.79.0 on the PATH: `brew install tippecanoe`), then
  `node scripts/check-tiles.mjs .cache/data/us`. Delaware's committed test
  copy is rebuilt with `node scripts/build-tiles.mjs --out public/data/de
  --hidden public/data/de`. REPRODUCIBILITY.md gives the flags and why
  tracts start at zoom 5.
- **The logo:** edit `public/rumb.svg`, then `node scripts/make-icons.mjs`.
- **Review screenshots:** `npm run build`, then
  `node scripts/screens.mjs <stage>`.

## 14. Tests

- `npm test` runs `node --test tests/*.test.js`, in under a second:
  - **statistics:** 872 local Moran values against R/spdep under queen and
    rook; small cases against matrix algebra and exhaustive permutations;
  - **more statistics against R:**
    - distributions and quantiles to 1e-12, deep tails included;
    - k-nearest, band and inverse-distance weights and Moran's I on each
      (spdep);
    - Gi*, General G and Geary's C (spdep);
    - bivariate and EB-adjusted Moran (spdep);
    - EB, spatial EB and window rates (spdep, formulas) and Poisson limits;
    - the spatial scan's clusters (smerc);
    - linear algebra (`qr.coef`, `chol2inv`, `eigen`), OLS and its
      diagnostics (lm, lmtest, spdep), spatial lag and error models and
      impacts (spatialreg), Poisson and negative binomial (glm, MASS);
    - access measures and point patterns, by R formulas on sf's distances;
  - **Compare:** all 870 scores, ranks and quadrants against R;
  - **pure modules:** catalog and library against data, store, stack, layer
    specs, classes, CSV, keys, settings, palette ranking, popups, exports;
    hexagon bins, deck looks, neighbor and access links, origin–destination
    rows;
  - **random streams:** Philox2x32-10 against Random123's known answers, the
    high-half product against 64-bit integers, local picks (sparse, as the
    GPU makes them, against a dense shuffle; uniform; no repeats);
  - **against R:**
    - natural breaks and SD classes against classInt, pretty breaks against
      base R's `pretty()` (42 cases each);
    - EPSG:3814 against PROJ (259 points, under 1 mm);
    - filters and point counts against GEOS on the display files;
    - pooled measures against map_project's rules;
  - **share links:** what travels, round trips, checks and the size limit;
    groups, names, field and label settings, rules;
  - **layer tree, rules, labels, table:** groups kept together, drag drops
    and moves (`core.test.js`); rules matched in JS and as MapLibre filters,
    checked against MapLibre's own evaluator (`rules.test.js`); label
    templates evaluated by MapLibre (`labels.test.js`); the table's filters,
    sort, statistics and CSV (`table.test.js`).
- `npm run e2e` runs `tests/e2e/e2e.mjs` against `dist/`, served under `/rumb/`
  with no special headers. It prints PASS, FAIL or SKIP for each check.
  Panels can sit behind other tabs, so the harness wraps each page's
  actions (`click`, `fill`, `selectOption`…) and `waitText` to show the
  panel holding the target first (`rumb.reveal(selector)`), as a click on
  its tab would; `openPanel(p, id)` shows one by name.
  - Most checks were written against the tract start, so the harness sets
    the `rumb.start` preference to tracts in every new context unless a
    check asks for `{ start: "counties" }`.
  - Switches: `BROWSER=webkit`, `SHOTS=dir` (screenshots; always on failure),
    `ONLY=clusters,keys`, `HEADED=1`, `RUMB_BASE=/other/` (another subpath),
    `STRICT=1` (a check that skips, or a name in `ONLY` that no check has,
    fails).
  - CI runs `npm run e2e:ci` (`scripts/e2e-ci.mjs`): a failed run gets one more
    full run, and only a failure on both fails the job. The first run's
    failures are listed in the job summary; look into a check that keeps
    needing the second run.
  - What it checks:
    - **startup:** the map before any analytics, roads, deck.gl or library
      layers load;
    - **deck.gl:** hexagon bins (count, popup, zoom, 3D columns and tilt,
      pixels drawn, a share link), the heatmap, the analysis's links,
      access links, and flows from an imported table (`flows-od`);
    - **statistics:** queen and rook global I; distance weights; hot spots;
      bivariate and EB clusters; rate smoothing and hatching; the scan;
      regressions (OLS, lag, error) and count models; access to facilities;
      point patterns and density surfaces;
      the tract tables (lazy, pooled, in SQL, shared);
      `gpu-parity`: local Moran, bivariate, Gi* and the scan with the GPU
      forced on and then off, every p-value identical (skips without a
      WebGPU adapter; Chromium gets one from `--enable-unsafe-webgpu`, on CI
      SwiftShader's; Playwright's WebKit has WebGPU);
    - **data:** imports, joins and mapped queries; every import format
      from `tests/fixtures/` (`import-formats`: a two-layer GeoPackage, a
      zipped Shapefile in state plane feet, KMZ, GPX, Excel, FlatGeobuf),
      their project round trip (`import-restore`) and the coordinate-system
      prompt (`import-crs-prompt`);
    - **projects:** save and restore, including old Field Atlas projects;
      autosave and reopening with imported files (`autosave-reload`); undo
      and redo with labels (`undo-redo`); restoring a version
      (`version-restore`); two windows on one project (`two-windows`);
    - **map:** layer identity on click; stacking library layers and
      restoring them from a project; looks, labels, categories and popups;
      class methods;
    - **symbology:** a class's color, label and hiding, kept on reload and
      in print legends (`class-edits`); dragging and typing breaks
      (`histogram-breaks`); reversed ColorBrewer ramps, pretty and geometric
      classes, a custom ramp and unclassed colors (`ramps`); 45 categories
      from SQL with colors, labels, hidden and merged values
      (`categories-50`); legend numbers (`legend-format`); end classes with
      nothing in them and classes written as ranges (`legend-ranges`); dotted
      outlines, a rotated star with a red outline, kept on reload
      (`symbols`); proportional circles on tracts, radius scaling and sizes
      with graduated colors (`proportional`); "and" and "or" rule conditions
      and rule sizes (`rules-and-or`); a style copied between layers, saved
      and applied after a reload, leaving out a missing field
      (`copy-style`);
    - **layers and tables:** the layer tree (`layer-tree`: drag into and
      out of groups, group and current-layer hiding, rename, feature count,
      a link round trip); names typed with spaces, clicks and a redraw
      meanwhile (`layer-rename`); a layer deleted from the project and
      brought back (`layer-delete`); categorized and rule-based colors, aliases, zoom
      ranges and Source (`categorized`); label templates, size, placement
      and zoom (`labels`); the attribute table (`attribute-table`: sort,
      column filter, search, selection both ways, CSV, zoom to, in view);
      stepping through the table from Identify and the arrow keys
      (`identify-step`);
    - **boundaries and variables:** a boundary added from Add data and its
      variables added and removed (`add-boundary-variables`); a variable
      found by search and added at a `level · year` (`variable-first`); an
      old project naming `census_county_poverty_2020` opening on the county
      level (`old-project-migrates`); the `catalog` table, `geo_county` and
      the joined `county` view in DuckDB (`geo-view-sql`); the dialog at
      1440 and 390 px wide with no sideways scrolling (`add-data-width`);
    - **county start:** a fresh workspace on Counties with its lead
      indicator (`start-counties`); a CSV joined to the county layer and
      points counted by county from Data (`county-data-targets`); a query
      layer's own title, fields, credits and file names (`query-layer`); a
      new project's tables (`new-project-tables`); the tract start when counties fail
      (`county-start-fallback`); the county start offline
      (`offline-county-start`);
    - **DENR bridge:** `window.rumb.bridge`'s version and targets, a layer
      exported, and a joined table and a Parquet+WKB layer received over the
      BroadcastChannel (`bridge`); a plot received as a picture scene in a
      new story, shown in the Story panel and the player, a web address
      refused, and one undo step to take it away (`bridge-story`); the dialog
      with scratchy paired, with an older DENR, with a tab that takes the
      place of one that stopped answering, and with a DENR paired elsewhere
      (`bridge-peers`);
    - **tools:** measuring, my location and go-to; the radius, buffer and
      area filters against GEOS; pooled selections and point counts;
    - **toolbox:** search, Enter and the menus opening forms
      (`toolbox-search`); a dissolved buffer's area and the tracts dissolved
      by county against sf (`buffer-dissolve`, `field-calculator`, from
      `tests/tools-reference.json`); stations counted per tract by a
      spatial join (`spatial-join`); select by expression built from the
      field and value pickers, "within", invert, clear, and the freehand and
      radius map tools (`select-by-expression`); a field replaced in place
      and an error that adds nothing (`field-calculator`); History reopening
      a run, undo, and the history kept with the project
      (`tool-history-rerun`);
    - **editing:** an area drawn, its attribute form checking types, a
      bowtie refused at save, and the saved table's types
      (`digitize-polygon`); a corner dragged, a midpoint added and a corner
      deleted, undo and redo, and the whole area moved (`vertex-edit`);
      snapping to a station and to a tract's edge, and not with snapping
      off (`snap`); the attribute form and a table cell of an editable copy
      (`attribute-edit`); Discard, the stop dialog, and the project's undo
      of a save (`discard`); saved edits and their typed table after a
      reload, unsaved ones gone (`edits-survive-reload`);
    - **rasters:** the fixtures in `tests/fixtures/rasters/` (from
      `scripts/make-raster-fixtures.R`: a DEM cut from USGS 3DEP in NAD83
      longitude/latitude with a nodata corner, and a colour picture in UTM
      zone 15N). `raster-import`: what each file holds, drawn pixels and the
      transparent nodata corner read from the map's canvas, Source, pixel
      values; `raster-style`: a ramp, a custom stretch, undo, hillshade
      grey and clear at nodata; `raster-reload`: autosave and a `.rumb` file
      carrying the GeoTIFF; `raster-url`: a COG from the fixture server by
      range requests and the no-proxy message; `raster-identify`;
      `raster-terrain`: 3D terrain heights and their scale; `raster-in-png`;
      `zonal-stats`: zonal statistics for the 64 tracts the DEM meets and
      values at the fire stations, against terra
      (`tests/rasters-reference.json`);
    - **sharing and output:** share links in a second browser; exports
      (CSV, GeoJSON, GeoParquet read back; `export-formats`: GeoPackage,
      Shapefile, FlatGeobuf in projected systems and KML, each imported back
      and landing in Mississippi, CSV in state plane feet); the quick
      report as PDF;
    - **print layouts:** `layout-template` (the empty panel's templates, a
      landscape page's items, the title from the map, the live frame
      following the main map, the layout kept after a reload);
      `layout-drag` (a drag with Alt exactly, one that snaps to the margin
      with a guide, arrow keys and undo, the map frame resized by its
      corner, a pan inside the frame fixing its view and leaving the main
      map alone); `scalebar-accuracy` (a typed 1:50,000: the frame's ground
      width from MapLibre's corners, and the scale bar's length against its
      label, both within 1%); `pdf-export` (read back in Node with pdf-lib:
      one Letter landscape page, the title as text and the document's
      title, the standard fonts with nothing embedded, the map frame as a
      picture at 150 dpi); `layout-png` (Letter at 150 dpi: paper at the
      corner, the map in the frame, ink in the title); `layout-two-maps`
      (two frames drawing different layer groups, the legend, scale bar and
      north arrow tied to Map 2, credits from the drawn layers only, two map
      pictures in the PDF); `layout-title-typing` (focus kept
      while typing a title); `layout-frames` (each live frame exactly on its
      item, and a frame's label printed); `layout-first-click` (one click
      works right after typing in a field, and the text is kept);
    - **stories:** `story-scenes` (two map scenes with different variables
      and a title card, the title card moved to the front with Alt+↑;
      presenting from the start: the map on the stage, each scene's
      variable and zoom, the scene announced, notes only where a scene has
      them, Ctrl+K kept from rumb, Home and End; Esc puts the map, the
      variable and the zoom back with no undo step; the story kept after a
      reload); `story-stages` (an exported file's tall and wide pictures
      inside the stage, seven table columns, heading sizes, the card as wide
      as in rumb); `story-big-number` (a short number and a long one, each on
      one line); `story-notes` (no notes in the file, the folder or the
      protected file unless they are asked for);
    - **publishing:** `viewer-link` (Publish's link with and without the
      legend; the viewer hides the workstation, lists the stack, opens a
      popup with no "Focus" button, hides a layer, ignores other keys,
      loads no DuckDB, keeps its map on reload; `legend=0&layers=0`);
      `embed-snippet` (the embed code's size, escaped title and options, in
      a page of its own, the frame's size and its viewer);
      `package-serves` (a package with the tracts and a DEM: the zip's
      files, map.json's layers, the DEM as a picture, all 878 tracts; served
      from another port as a static host would, its title, legend, layer
      list and a tract's popup, the DEM's box hiding it, and no request
      outside the package's folder);
    - **shell:** Compare; themes; the palette; keys; the status bar; 320px
      layouts; offline reload;
    - **web services:** against `tests/e2e/services.mjs`, a local server on
      another port that imitates ArcGIS REST (a root with a paged
      FeatureServer, a cached and a dynamic MapServer, a geocoder that is
      not offered), WMS, XYZ and OGC API – Features, and a `/blocked/` path
      without CORS headers. `web-features`: features in view, paging, the
      view following the map, a filtered download, autosave keeping the
      live layer; `web-maps`: cached tiles, `export` with `layers=show:`,
      the legend, Properties and analysis for pictures, raster order;
      `web-wms-xyz-ogc`; `web-refused`: the CORS message; `web-link-png`:
      a PNG export with a raster and a share link that draws it in another
      browser. The fixture's origin is allowed only while these checks run;
    - **privacy:** every other request stays on the site's own origin
      (`same-origin`);
    - **national:** Delaware's tile layer (`tiles`); and, only when the build
      merged `us` (`RUMB_REGIONS`), the counties (`us-counties`), the tract
      map and Open <state> (`us-tracts`), and its offline download
      (`offline-us`). CI's test workflow builds only the committed regions,
      so it skips the last three; Publish's `national` job runs them.
  - Wait for the condition the next step needs, not for time. For example, a
    model check waits for its note to count the covariates before it runs
    (ticks wait for their table to load), and the tiles check waits until
    every tract is drawn, not just colored.
- `node scripts/check-services.mjs` (by hand, not in CI) asks each public
  preset in the Browser panel for its description with an `Origin` header,
  and says whether it answers, allows other sites (CORS), how long it took
  and what rumb finds there.
- Benchmarks: `node scripts/benchmark-stats.mjs` times the statistics in
  Node on 9,129 synthetic areas; `node scripts/benchmark-gpu.mjs` (after a
  build; `BROWSER=webkit` for WebKit) runs local Moran at 9,999
  permutations and the 61-mile scan at 999 replicates in a browser on the
  GPU and on the CPU, and fails if their p-values differ. On 2026-12-02
  (Apple M-series): Chrome with Metal, local Moran 14.8 s on the CPU and
  2.2 s on the GPU, the scan 21.4 s and 2.1 s; WebKit 22.2 s and 3.4 s,
  11.4 s and 3.0 s. `node scripts/benchmark-browser.mjs --lean` measures JS
  heap and longest animation frame across stacked-layer Shift-clicks, restyle,
  and a 9,129-row "In view" table pan (2026-12-06, SwiftShader Chrome: 20
  Shift-clicks longest frame 167 ms → 83 ms, restyle longest frame
  100 ms → 50 ms, post-table heap 19.15 MB → 18.65 MB).
- CI (`.github/workflows/test.yml`) runs both on Chromium and WebKit, and a
  failure in either fails the run. On Linux, WebKit reports work it refuses
  for a page being left ("Cannot load blob:… due to access control checks",
  "Cache API operation failed: Context is stopped", and "Fetch API cannot
  load <this site's URL> due to access control checks"). The harness leaves out
  only those, within 5 s of a navigation request or once a context is
  closing, and counts them on a `NOTE` line. It also reports the refused
  request in `web-refused` as a page error; that one is left out too. To reproduce a WebKit-only
  failure, run the suite in `mcr.microsoft.com/playwright:v<version>-noble`
  (add `--cpus=1` to match a slow runner).

## 15. Publishing on GitHub Pages

`.github/workflows/pages.yml` runs on every push to `main`:

| Job | What it does |
| --- | --- |
| `data` (6 shards) | Builds the 49 states that are not committed, and the national counties (`us`, on the lightest shard), with the R pipeline (`renv.lock` pins the R packages), in shards balanced by tract count (`scripts/shards.mjs`), and checks each one. Downloads must match `scripts/sources/`. Downloads and each shard's output are cached, so a deploy without data or script changes rebuilds nothing. |
| `verify` | Rebuilds Mississippi and Delaware and compares them with `public/data/` (`scripts/compare-region.R --geometry 2e-4`). Values, ids, neighbors, tables and the analytical GeoParquet must match exactly; display geometry may differ by Linux's GDAL and GEOS rounding (see REPRODUCIBILITY.md). |
| `tiles` | Builds tippecanoe 2.79.0 from its source tarball (SHA-256 pinned, cached by version), then the national tract tiles and values from the shards' states and the committed Mississippi and Delaware (`scripts/build-tiles.mjs`). Uploads only `us/tiles/`. |
| `build` | `npm ci`, `npm test`, `scripts/check-tiles.mjs` on Delaware's and the national tiles, then `RUMB_REGIONS=.cache/data npm run build` with every shard's states and the tiles, and `scripts/check-size.mjs` (under 900 MB, no file over 100 MB). |
| `national` | Unpacks the Pages artifact `build` made and runs `us-counties`, `us-tracts` and `offline-us` on it in Chromium and WebKit, with `STRICT=1`. A failure in either browser stops the deploy. |
| `deploy` | Publishes `dist/` to <https://jossammil.github.io/rumb/>, only from `main`. Running **Publish rumb** by hand on another branch runs every other job, including `national`, and deploys nothing. |

A run that rebuilds every state (any change under `scripts/`, `renv.lock`
or the pins) takes about 40 minutes when it must download the Census
exports; the first successful one was run 45358371426 on November 24, 2026.
With the downloads cached (they are keyed on the pins), a rebuild takes
about 12 minutes, as the national map's first deploy did (run 45545303865).
A run with no data or script changes reuses every shard's cache and takes a
few minutes.

**When the data jobs fail**, read `gh run view <id> --log-failed` and the
uploaded `data-logs-<n>`, `verify-logs` and `verify-rebuild` artifacts.
Before pushing a change to the pipeline, build one state from an empty
download cache (`RUMB_SOURCE_CACHE=$(mktemp -d) node scripts/build-regions.mjs de --out-root $(mktemp -d)`):
with everything cached, download code never runs. Four of the first five
deploys after phase 3 failed on things only a cold CI run exposes:
- CDC regenerates the PLACES CSV on each download (handled with
  `places.equivalent` in `scripts/tables.json`);
- its 75 MB export outlasted R's 60-second download timeout;
- `prepare-layers.R`'s own `fetch()` shadowed a shared helper;
- Linux rounds display geometry differently from macOS.

Since then:
- **Socrata retired CDC's `rows.csv` download links in October 2026**; they
  now answer with an error, ahead of a sunset on December 21, 2026. PLACES
  downloads from the v3 export (`api/v3/views/<id>/export.csv`), which
  serves the same bytes. Outputs recorded the old URL as provenance until
  November 26, 2026; now `tables.json` and `prepare-places.py` record the v3
  export, and the committed regions' `places-2025.json` and
  `tables/index.json` changed only in that URL.
- **Wait for CI before merging.** `pages.yml` ran only on `main`, so the
  tiles job first ran after the merge (now Publish can be started by hand on
  a branch, and deploys only from `main`). And three fixes for flaky checks were
  merged before their WebKit result came in.

All paths are relative, so the same build
works under any subpath. The repository was renamed from `bgis` in November
2026; GitHub redirects the old repository URL but not the old Pages address
(`/bgis/` no longer serves).

## 16. Debugging

In the browser console, `window.rumb` has:

- `state` (the store's state) and `app` (every panel and helper, including
  `app.filter`, `app.tools`, `app.layerById(id)` and `app.ws.library()`);
- `map` (the MapLibre map) and `runCommand("…")`;
- `appearance({ theme: "hud" })`;
- `timings` (`firstMap`, `lastQuery`, `lastAnalysis`, all in ms);
- `openDatabase()` (a separate DuckDB, for benchmarks).

| Problem | Likely cause |
| --- | --- |
| Changes do not show after `npm run build` | The service worker served the old shell: reload twice, or use DevTools › Application › Service workers › Update on reload. `npm run dev` avoids it. |
| "The data catalog is missing …" | `catalog.json` lacks a required key; `validateCatalog()` names it. |
| SQL engine fails to start | `.cache/vendor/` incomplete: run `npm run vendor`; it re-downloads and checks the extensions. |
| Statistics worker failed to load | `dist/stats-worker.js` or `dist/vendor/geoda-lisa-*/` missing: rebuild. |
| e2e: "Run `npm run build` first" | `dist/` is missing. |

## 17. Glossary

- **Reference layer:** the region's built-in polygons (Mississippi tracts),
  with neighbors and field metadata from the catalog.
- **Library layer:** an add-on layer from `layers/library.json`, loaded when
  added to the map.
- **Stack, current layer:** the layers on the map, bottom to top, some in
  groups; the current layer is the one Properties, the inspector and
  analysis act on.
- **Pooled measure:** a rate over several areas computed from summed
  numerators and denominators, not by averaging rates.
- **Query layer:** a map layer made from SQL. It is "on the reference" when
  keyed by the reference ID, which gives it the reference geometry and
  weights. Drawn on a boundary layer, it keeps the boundary's label, fields
  and credits only for what the query returns or names; the reader enters
  its data source in Properties ▸ Source.
- **Queen / rook:** neighbors share any boundary point / a boundary segment.
- **LISA:** Local Indicators of Spatial Association (local Moran's I).
- **Shell:** the files that make the app run, as opposed to data and the
  large runtimes.
- **Token:** a CSS variable that a theme sets.

## 18. Possible future work

Ideas that were tried or suggested and set aside, with what they wait on.

- **Threaded DuckDB.** DuckDB-Wasm's `coi` build runs queries on several
  threads, which could speed up large SQL queries, spatial joins on big
  imports, and large imports and exports. It needs a cross-origin isolated
  page, which the service worker can give every page it controls by adding
  the COOP, COEP and CORP headers. That part works in Chromium and WebKit.
  What blocks it: the official `wasm_threads` extensions (parquet, json,
  spatial; checked for DuckDB 1.4.3, 1.4.4 and 1.5.2 in December 2026) are
  built for unshared memory, so the browser will not link them into the
  `coi` build's shared memory ("mismatch in shared state of memory"), and
  rumb cannot run without them. It can go ahead when DuckDB publishes
  threaded extensions that use shared memory: check with a quick load of
  `coi` and `LOAD parquet` before starting. Work already done (isolation
  headers with an `?isolate=0` switch, vendoring both builds, choosing one
  at load with a fallback, the thread count in the status bar, and keeping
  only the needed build offline) is kept on the maintainer's
  `isolation-threads` branch.
