# rumb <img src="public/rumb.svg" align="right" height="120" alt="rumb logo" />

**rumb** is a desktop-style GIS that runs entirely in your browser: maps, spatial SQL, and spatial statistics, with no install, no backend, and nothing uploaded. It only talks to another server when you point it at a web map service, which is rather the point of a web map service.

It opens on Mississippi counties with County Health Rankings and 2020 Census indicators, with census tracts (ACS and CDC PLACES), districts, the other 49 states, D.C., and all 3,144 U.S. counties a click away. Boundaries and variables are stored separately so you can mix indicators across sources without hauling around duplicate geometry, drop in your own files, work offline, or pair directly with [denr](https://jossammil.github.io/denr/) for R workflows.

Named for the rhumb line—a navigator's course of constant bearing. Formerly Field Atlas (`bgis`). *Vibed and Frankensteined by MillJS.*

**[Open rumb on GitHub Pages →](https://jossammil.github.io/rumb/)**

![rumb showing Mississippi county uninsured rates with public health departments and Hinds County inspected](design/rumb-overview.jpg)

## Overview

- **Maps and symbology:** Choropleths, categories, proportional symbols, rule-based styles, 37 palettes, labels, map overlay toggles, and PNG/PDF print layouts.
- **Boundaries and variables:** Unified **Add data** dialog separating boundaries (state, counties, tracts, districts) from Parquet variable tables (ACS, CDC PLACES, County Health Rankings, 2020 Census), alongside point reference layers, web services, and local imports (GeoJSON, Shapefile, GeoPackage, GeoParquet, CSV, KML, FlatGeobuf, GeoTIFF).
- **Spatial SQL:** In-browser DuckDB-Wasm with spatial extensions over `tracts`, `geo_<level>`, `catalog`, and any imported or joined layers.
- **Spatial statistics:** Moran's *I*, Local Moran (LISA), Getis–Ord *G<sub>i</sub>\**, Kulldorff spatial scan, empirical Bayes smoothing, OLS/SAR/SEM/count regression, point patterns, kernel density, and 2SFCA access—verified against R's `spdep` and `smerc`.
- **Stories:** Map scenes, Markdown text slides, big-number slides, images, video clips, sortable/searchable tables (CSV/TSV, Plank, or active map layer), Scratchy/Excalidraw sketches (including multi-frame import), and sandboxed HTML/R outputs with clean or hand-drawn annotations, per-scene voice/webcam/screen narration with WebVTT/SRT cue editor, live auto-captioning, and clickable transcript drawer (`T`), live presenting tools (presenter notes with timer, laser pointer, blank screen), Tour, Scroll (sidecar), and Narrated (autoplay) layouts on desktop and phone, and standalone `.story.html` / `.zip` export.
- **DENR bridge:** Direct same-origin tab pairing with [denr](https://github.com/jossammil/denr-app) over `BroadcastChannel` using binary Parquet+WKB (or GeoJSON fallback) with zero server traffic.
- **Keyboard and offline:** `Ctrl`/`Ctrl+Alt` navigation across panels and tabs, `.rumb` project archives, `#state=` share links, and full offline caching via Service Worker.

## Development

Requires Node.js 24 or later.

```sh
npm ci          # install exact dependencies
npm run dev     # build, watch, and serve at http://127.0.0.1:4180/rumb/
npm test        # unit tests (including statistical fixtures checked against R)
npm run build   # production build in dist/
npm run e2e     # Playwright checks (BROWSER=webkit for WebKit)
```

Pushes to `main` test and publish to GitHub Pages.

## Documentation

- [Developer guide](DEVELOPER-GUIDE.md) — architecture, modules, and how to extend rumb.
- [Methods](METHODS.md) — statistical definitions, formulas, and caveats.
- [Reproducibility](REPRODUCIBILITY.md) — rebuilding region data and verifying against R.

## Built with

Powered by MapLibre GL JS, DuckDB-Wasm, Apache Arrow, GeoDaLib, deck.gl, hyparquet, PMTiles, JSTS, Terra Draw, geotiff.js, Proj4js, pdf-lib, zip.js, and sql.js. Public boundary and indicator data come from the U.S. Census Bureau, CDC PLACES, County Health Rankings, MARIS, and Natural Earth. Full third-party notices are generated into `dist/THIRD-PARTY.txt` on build.
