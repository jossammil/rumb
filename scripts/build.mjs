// Builds dist/: the app bundle and the statistics worker, the static files in
// public/, and the self-hosted runtimes in versioned vendor folders (DuckDB and
// its signed extensions, GeoDaLib's wasm). Also writes dist/bundle-report.txt
// (what is in each JavaScript file, by library).
//   npm run build          minified, for publishing
//   npm run build:debug    readable code with source maps, for studying and debugging
//   npm run dev            build, then rebuild on change and serve at http://127.0.0.1:4180/rumb/
import { build, context } from "esbuild";
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { levelById, resolveLayerColumns } from "../src/catalog/geo-catalog.js";
import { defaultCountySpec } from "../src/core/geo-layers.js";

const debug = process.env.RUMB_DEBUG === "1";
const watch = process.argv.includes("--watch");
const pkg = JSON.parse(await readFile("package.json", "utf8"));
const lisaPkg = JSON.parse(
  await readFile("node_modules/@geoda/lisa/package.json", "utf8"),
);
const maplibrePkg = JSON.parse(
  await readFile("node_modules/maplibre-gl/package.json", "utf8"),
);

// 1. DuckDB's runtime and extensions, checked against pinned checksums and
//    staged in .cache/vendor/ (scripts/vendor-db.mjs).
const { folder: duckdbFolder } = await import("./vendor-db.mjs");
const lisaFolder = `geoda-lisa-${lisaPkg.version}`;
const sqljsPkg = JSON.parse(await readFile("node_modules/sql.js/package.json", "utf8"));
const sqljsFolder = `sqljs-${sqljsPkg.version}`;
const webrPkg = JSON.parse(await readFile("node_modules/webr/package.json", "utf8"));
const webrFolder = `webr-${webrPkg.version}`;

// 2. Static files as they are, then the versioned runtimes. The folder names
//    carry the version, so a cached copy of another build is never reused.
await rm("dist", { recursive: true, force: true });
await mkdir("dist", { recursive: true });
await cp("public", "dist", { recursive: true });

// 2b. More regions: RUMB_REGIONS names a folder of states built by
//     scripts/build-regions.mjs (CI builds every state). Each one not already
//     in public/data joins the index, in name order after the committed ones.
if (process.env.RUMB_REGIONS) {
  const index = JSON.parse(await readFile("dist/data/index.json", "utf8"));
  const have = new Set(index.regions.map((r) => r.id));
  const added = [];
  for (const entry of await readdir(process.env.RUMB_REGIONS, { withFileTypes: true })) {
    const dir = path.join(process.env.RUMB_REGIONS, entry.name);
    if (!entry.isDirectory() || have.has(entry.name)) continue;
    const catalog = JSON.parse(await readFile(path.join(dir, "catalog.json"), "utf8").catch(() => "null"));
    if (!catalog) continue;
    await cp(dir, "dist/data/" + entry.name, { recursive: true });
    // Tile layers built separately (CI's tiles job) join the catalog when present.
    const hasTiles = await stat(path.join(dir, "tiles", "tiles.json")).then(() => true, () => false);
    if (hasTiles !== !!catalog.tiles) {
      const { layers, tiles, ...rest } = catalog;
      await writeFile(
        path.join("dist/data", entry.name, "catalog.json"),
        JSON.stringify({ ...rest, ...(hasTiles && { tiles: "tiles/tiles.json" }), layers }, null, 1) + "\n",
      );
    }
    const areas = JSON.parse(await readFile(path.join(dir, catalog.layers[0].files.display), "utf8")).features.length;
    // The national region's areas are counties, and the picker says so.
    const counties = catalog.layers[0].id === "counties";
    added.push({
      id: catalog.region.id,
      name: catalog.region.name + (counties ? " (counties)" : ""),
      path: entry.name + "/",
      ...(counties ? { counties: areas } : { tracts: areas }),
      bounds: catalog.region.bounds,
    });
  }
  index.regions.push(...added.sort((a, b) => a.name.localeCompare(b.name)));
  await writeFile("dist/data/index.json", JSON.stringify(index, null, 1) + "\n");
}
// The world outline is the same for every region: one copy, in data/shared/.
for (const entry of await readdir("dist/data", { withFileTypes: true }))
  if (entry.isDirectory() && entry.name !== "shared") await rm(path.join("dist/data", entry.name, "world-land.geojson"), { force: true });
await cp(`.cache/vendor/${duckdbFolder}`, `dist/vendor/${duckdbFolder}`, {
  recursive: true,
  filter: (src) => !/(?:^|[\\/])(?:duckdb-[^\\/]*coi[^\\/]*|wasm_threads)(?:[\\/]|$)/.test(src),
});
await cp(
  "node_modules/@duckdb/duckdb-wasm/LICENSE",
  `dist/vendor/${duckdbFolder}/LICENSE`,
).catch(() => {});
await mkdir(`dist/vendor/${lisaFolder}`, { recursive: true });
await cp(
  "node_modules/@geoda/lisa/wasm/geoda-lisa.wasm",
  `dist/vendor/${lisaFolder}/geoda-lisa.wasm`,
);
// SQLite for GeoPackage exports, loaded only when one is written.
await mkdir(`dist/vendor/${sqljsFolder}`, { recursive: true });
await cp("node_modules/sql.js/dist/sql-wasm.wasm", `dist/vendor/${sqljsFolder}/sql-wasm.wasm`);
// webR runtime for the in-app R console, loaded only when R is started.
// Skipped when RUMB_SLIM_VENDOR=1 (51-state GitHub Pages deploy, which must stay under 900 MB);
// in that build, src/r/source.js and the service worker use denr's copy, or webr.r-wasm.org.
const slimVendor = process.env.RUMB_SLIM_VENDOR === "1";
if (!slimVendor) {
  const webrSource = "node_modules/webr/dist";
  await cp(webrSource, `dist/vendor/${webrFolder}`, {
    recursive: true,
    filter: (src) => {
      const rel = path.relative(webrSource, src);
      if (!rel) return true;
      const top = rel.split(path.sep)[0];
      if (["webR", "repl", "tests"].includes(top)) return false;
      return !/\.(map|d\.ts|cjs|mjs)$/.test(rel) && rel !== "webr.js";
    },
  });
  await cp("node_modules/webr/LICENSE.md", `dist/vendor/${webrFolder}/LICENSE.md`).catch(() => {});
}
// Optional vendored Whisper (whisper-tiny.en + ONNX Runtime Web), staged by `npm run vendor:whisper`.
const whisperName = "whisper-tiny-en-v1";
const whisperCache = `.cache/vendor/${whisperName}`;
const hasWhisper = !slimVendor && existsSync(path.join(whisperCache, "manifest.json"));
if (hasWhisper) {
  await cp(whisperCache, `dist/vendor/${whisperName}`, { recursive: true });
}

const target = ["safari16", "chrome110", "firefox115"];
// MapLibre's tile worker is built to the same targets as one file and imported
// by src/map/map.js as text. The map starts it from a blob, as MapLibre 5 did,
// so WebKit sends its requests through the service worker; offline, WebKit
// fails the imports and fetches of a worker loaded from its own URL.
const workerFile = "node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs";
const mapWorker = {
  name: "map-worker",
  setup(b) {
    b.onResolve({ filter: /^map-worker:source$/ }, () => ({ path: workerFile, namespace: "map-worker" }));
    b.onLoad({ filter: /.*/, namespace: "map-worker" }, async () => {
      const out = await build({
        entryPoints: [workerFile],
        bundle: true,
        format: "esm",
        write: false,
        target,
        minify: !debug && !watch,
        legalComments: "eof",
        logLevel: "warning",
      });
      return { contents: out.outputFiles[0].text, loader: "text" };
    });
  },
};
// 3. The app (src/main.js and what it imports) and the statistics worker, as ES
//    modules. Dynamic imports (DuckDB's bindings, zip.js, jsts, GeoDaLib) become
//    chunks that load only when first used. CSS imported from JS lands in app.css.
const options = {
  entryPoints: { app: "src/main.js", "stats-worker": "src/stats/worker.js", "raster-worker": "src/raster/worker.js" },
  bundle: true,
  format: "esm",
  splitting: true,
  chunkNames: "chunks/[name]-[hash]",
  outdir: "dist",
  platform: "browser",
  target,
  minify: !debug && !watch,
  sourcemap: debug || watch ? "linked" : false,
  define: {
    __RUMB_VERSION__: JSON.stringify(pkg.version),
    // The dev server skips the service worker so edits show on reload.
    __RUMB_DEV__: JSON.stringify(watch),
    __DUCKDB_FOLDER__: JSON.stringify(`vendor/${duckdbFolder}`),
    __LISA_WASM__: JSON.stringify(`vendor/${lisaFolder}/geoda-lisa.wasm`),
    __SQLJS_WASM__: JSON.stringify(`vendor/${sqljsFolder}/sql-wasm.wasm`),
    __WEBR_FOLDER__: JSON.stringify(slimVendor ? "" : `vendor/${webrFolder}`),
    __WEBR_VERSION__: JSON.stringify(webrPkg.version),
    __WHISPER_FOLDER__: JSON.stringify(hasWhisper ? `vendor/${whisperName}` : ""),
  },
  // Fonts referenced from the CSS are copied under assets/ with a content hash.
  loader: { ".woff2": "file", ".R": "text" },
  assetNames: "assets/[name]-[hash]",
  legalComments: "linked",
  metafile: true,
  logLevel: "warning",
  plugins: [mapWorker],
};

// 3b. The boot screen (src/ui/boot.js) is its own small bundle with nothing
//     shared, so it paints while app.js downloads. It must stay under 20 KB.
const BOOT_LIMIT = 20 * 1024;
const bootOptions = {
  entryPoints: { boot: "src/ui/boot.js" },
  bundle: true,
  format: "esm",
  outdir: "dist",
  platform: "browser",
  target,
  minify: !debug && !watch,
  sourcemap: debug || watch ? "linked" : false,
  legalComments: "none",
  metafile: true,
  logLevel: "warning",
};

// 3c. deck.gl (src/map/deck.js and the deck.gl packages) is its own bundle in
//     a content-hashed vendor folder: like DuckDB it is cached the first time
//     it loads and never precached, and it loads only when a layer is drawn as
//     hexagons, a heatmap or arcs. The app finds it by __DECK_URL__.
const deckBuild = await build({
  entryPoints: ["src/map/deck.js"],
  bundle: true,
  format: "esm",
  outfile: "deck.js",
  write: false,
  platform: "browser",
  target,
  minify: !debug && !watch,
  legalComments: "none",
  metafile: true,
  logLevel: "warning",
});
const deckCode = deckBuild.outputFiles.find((f) => f.path.endsWith(".js")).contents;
const deckFolder = "vendor/deck-" + createHash("sha256").update(deckCode).digest("hex").slice(0, 10);
options.define.__DECK_URL__ = JSON.stringify(deckFolder + "/deck.js");
async function writeDeck() {
  await mkdir("dist/" + deckFolder, { recursive: true });
  await writeFile(`dist/${deckFolder}/deck.js`, deckCode);
  await cp("node_modules/@deck.gl/core/LICENSE", `dist/${deckFolder}/LICENSE`);
}

// 3d. The viewer of a web map package (src/viewer/: MapLibre and PMTiles, no
//     DuckDB) is its own bundle in a content-hashed vendor folder, with its
//     page and licences. Project ▸ Publish copies the folder into each package;
//     the app finds it by __VIEWER_FOLDER__ and loads it only then.
const viewerBuild = await build({
  entryPoints: { viewer: "src/viewer/viewer.js" },
  bundle: true,
  format: "esm",
  outdir: "viewer-out",
  write: false,
  platform: "browser",
  target,
  minify: !debug && !watch,
  legalComments: "none",
  logLevel: "warning",
  plugins: [mapWorker],
});
const viewerFiles = {
  "viewer.js": viewerBuild.outputFiles.find((f) => f.path.endsWith("viewer.js")).contents,
  "viewer.css": viewerBuild.outputFiles.find((f) => f.path.endsWith("viewer.css")).contents,
  "index.html": await readFile("src/viewer/index.html"),
};
{
  const notices = ["The viewer of this map includes these third-party components.", ""];
  for (const name of ["maplibre-gl", "pmtiles", "fflate"]) {
    const info = JSON.parse(await readFile(`node_modules/${name}/package.json`, "utf8"));
    // The package's own licence file, or (pmtiles ships none) where to read it.
    const file = ["LICENSE", "LICENSE.txt", "LICENSE.md"].map((f) => `node_modules/${name}/${f}`).find(existsSync);
    const repo = String(info.repository?.url || info.repository || info.homepage || "").replace(/^git\+/, "");
    const text = file ? (await readFile(file, "utf8")).trim() : `${info.license}; the full text is in the package's repository, ${repo}.`;
    notices.push(`---- ${name} ${info.version} (${info.license}) ----`, "", text, "");
  }
  viewerFiles["THIRD-PARTY.txt"] = notices.join("\n");
}
const viewerHash = createHash("sha256");
for (const [name, bytes] of Object.entries(viewerFiles)) viewerHash.update(name).update(bytes);
const viewerFolder = "vendor/viewer-" + viewerHash.digest("hex").slice(0, 10);
options.define.__VIEWER_FOLDER__ = JSON.stringify(viewerFolder);
async function writeViewer() {
  await mkdir("dist/" + viewerFolder, { recursive: true });
  for (const [name, bytes] of Object.entries(viewerFiles)) await writeFile(`dist/${viewerFolder}/${name}`, bytes);
}

// 3e. The standalone story player (src/story/player-entry.js: MapLibre,
//     PMTiles and story/core, built as an IIFE so exported .story.html files
//     open directly from file://) in a content-hashed vendor folder.
const storyBuild = await build({
  entryPoints: { player: "src/story/player-entry.js" },
  bundle: true,
  format: "iife",
  outdir: "story-out",
  write: false,
  platform: "browser",
  target,
  minify: !debug && !watch,
  legalComments: "none",
  logLevel: "warning",
  plugins: [mapWorker],
});
const storyFiles = {
  "player.js": storyBuild.outputFiles.find((f) => f.path.endsWith("player.js")).contents,
  "player.css": storyBuild.outputFiles.find((f) => f.path.endsWith("player.css")).contents,
  "THIRD-PARTY.txt": viewerFiles["THIRD-PARTY.txt"].replace("The viewer of this map", "The player of this story"),
};
const storyHash = createHash("sha256");
for (const [name, bytes] of Object.entries(storyFiles)) storyHash.update(name).update(bytes);
const storyFolder = "vendor/story-" + storyHash.digest("hex").slice(0, 10);
options.define.__STORY_FOLDER__ = JSON.stringify(storyFolder);
async function writeStory() {
  await mkdir("dist/" + storyFolder, { recursive: true });
  for (const [name, bytes] of Object.entries(storyFiles)) await writeFile(`dist/${storyFolder}/${name}`, bytes);
}

// 3f. Dedicated offline Whisper transcription worker (self-contained ESM,
//     loaded only when the user clicks "Transcribe offline (Whisper)").
const whisperWorkerOptions = {
  entryPoints: { "whisper-worker": "src/story/whisper-worker.js" },
  bundle: true,
  format: "esm",
  outdir: "dist",
  platform: "browser",
  target,
  minify: !debug && !watch,
  legalComments: "none",
  logLevel: "warning",
};

async function walk(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full)));
    else out.push(full);
  }
  return out;
}

if (watch) {
  // Static files are copied again on each rebuild (data/ only at the start).
  const recopy = {
    name: "recopy-public",
    setup(b) {
      b.onStart(async () => {
        for (const entry of await readdir("public"))
          if (entry !== "data")
            await cp(path.join("public", entry), path.join("dist", entry), {
              recursive: true,
            });
      });
    },
  };
  const ctx = await context({ ...options, plugins: [...options.plugins, recopy] });
  await writeDeck();
  await writeViewer();
  await writeStory();
  await build(whisperWorkerOptions);
  await ctx.watch();
  await (await context(bootOptions)).watch();
  await import("./serve.mjs");
  console.log("Watching src/ and public/ for changes.");
} else {
  const result = await build(options);
  await writeDeck();
  await writeViewer();
  await writeStory();
  await build(whisperWorkerOptions);
  const bootBytes = (await build(bootOptions)).metafile.outputs["dist/boot.js"].bytes;
  if (!debug && bootBytes > BOOT_LIMIT)
    throw new Error(`dist/boot.js is ${bootBytes} bytes; the boot screen must stay under ${BOOT_LIMIT}.`);

  // 4. What each JavaScript file contains, by library (for learning and size checks).
  const report = [];
  for (const [file, output] of Object.entries(result.metafile.outputs)) {
    if (!file.endsWith(".js")) continue;
    const byLibrary = {};
    for (const [input, info] of Object.entries(output.inputs)) {
      const name =
        /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(input)?.[1] ||
        (input.startsWith("src/") ? "src (rumb)" : input);
      byLibrary[name] = (byLibrary[name] || 0) + info.bytesInOutput;
    }
    report.push(`${file}  ${(output.bytes / 1024).toFixed(0)} KB`);
    for (const [name, bytes] of Object.entries(byLibrary).sort((a, b) => b[1] - a[1]))
      report.push(`    ${name.padEnd(30)} ${(bytes / 1024).toFixed(1)} KB`);
  }
  // deck.gl's bundle, by library too (vendor/deck-*/deck.js).
  const deckOut = Object.values(deckBuild.metafile.outputs).find((o) => o.entryPoint);
  const deckLibraries = {};
  for (const [input, info] of Object.entries(deckOut.inputs)) {
    const name = /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(input)?.[1] || "src (rumb)";
    deckLibraries[name] = (deckLibraries[name] || 0) + info.bytesInOutput;
  }
  report.push(`${deckFolder}/deck.js  ${(deckCode.length / 1024).toFixed(0)} KB`);
  for (const [name, bytes] of Object.entries(deckLibraries).sort((a, b) => b[1] - a[1]))
    report.push(`    ${name.padEnd(30)} ${(bytes / 1024).toFixed(1)} KB`);
  await writeFile("dist/bundle-report.txt", `${report.join("\n")}\n`);

  // 4b. Third-party notices: what ships in dist/ and under which licence, with
  //     the full SIL Open Font License texts for the bundled fonts.
  const shipped = [
    ["maplibre-gl", "the map"],
    ["@duckdb/duckdb-wasm", "SQL engine (with apache-arrow and flatbuffers)"],
    ["apache-arrow", "DuckDB result tables"],
    ["flatbuffers", "DuckDB result tables"],
    ["@geoda/lisa", "GeoDaLib local Moran statistics"],
    ["jsts", "polygon contiguity"],
    ["@zip.js/zip.js", ".rumb project files, zipped imports and Shapefile exports"],
    ["sql.js", "SQLite for GeoPackage exports (vendor/sqljs-*, loaded on first use)"],
    ["webr", "in-app R console runtime (vendor/webr-*, loaded on first use)"],
    ["flatgeobuf", "FlatGeobuf exports (with its own flatbuffers 25.9.23)"],
    ["slice-source", "flatgeobuf's byte streams"],
    ["@repeaterjs/repeater", "flatgeobuf's async iterators"],
    ["hyparquet", "reads attribute tables stored as Parquet"],
    ["pmtiles", "reads tract tiles from one file by range requests"],
    ["fflate", "decompresses PMTiles directories"],
    ["terra-draw", "drawing and editing features (edit/session.js, loaded on first use)"],
    ["terra-draw-maplibre-gl-adapter", "terra-draw inside the MapLibre map"],
    ["geotiff", "reads GeoTIFF and cloud-optimized GeoTIFF rasters (raster-worker.js, loaded with the first raster)"],
    ["pako", "geotiff's Deflate decoding"],
    ["lerc", "geotiff's LERC decoding (loaded only for LERC files)"],
    ["zstddec", "geotiff's Zstandard decoding (loaded only for Zstandard files)"],
    ["@petamoriken/float16", "geotiff's 16-bit floating point"],
    ["quick-lru", "geotiff's block cache"],
    ["xml-utils", "geotiff's GDAL metadata"],
    ["pdf-lib", "print layouts saved as PDF (loaded on first use)"],
    ["@pdf-lib/standard-fonts", "pdf-lib's metrics for the standard PDF fonts"],
    ["@pdf-lib/upng", "pdf-lib's PNG reading"],
    ["tslib", "pdf-lib's helpers", "pdf-lib/node_modules/tslib"],
    ["pako", "pdf-lib's compression", "pdf-lib/node_modules/pako"],
    ["proj4", "places rasters in other coordinate systems (raster-worker.js)"],
    ["wkt-parser", "proj4's WKT definitions"],
    ["mgrs", "proj4's MGRS grid references"],
    ["gsap", "animated readouts (with ScrambleTextPlugin), loaded only when motion is allowed"],
    ["@deck.gl/core", "hexagon bins, heatmaps and arcs drawn in the map (vendor/deck-*, loaded on first use)"],
    ["@deck.gl/layers", "deck.gl polygon and arc layers"],
    ["@deck.gl/aggregation-layers", "deck.gl heatmap layer"],
    ["@deck.gl/maplibre", "deck.gl inside MapLibre's WebGL context"],
    ["@luma.gl/core", "deck.gl's WebGL (with @luma.gl/engine, webgl, shadertools and gpgpu)"],
    ["@math.gl/core", "deck.gl's math (with @math.gl/web-mercator, polygon and types)"],
    ["@loaders.gl/core", "deck.gl's loaders (with @loaders.gl/loader-utils, worker-utils and images)"],
    ["@probe.gl/log", "deck.gl's logging (with @probe.gl/env and stats)"],
    ["mjolnir.js", "deck.gl's input events"],
    ["@fontsource-variable/jetbrains-mono", "font, Field Terminal"],
    ["@fontsource-variable/antonio", "font, Starship"],
    ["@fontsource/chakra-petch", "font, Tactical HUD"],
    ["@fontsource/saira-stencil-one", "font, Rugged Field Kit"],
  ];
  const notices = ["rumb " + pkg.version + " includes these third-party components.", ""];
  const fontLicences = [];
  // An entry may name the folder of a copy nested under the package that ships it.
  for (const [name, use, folder = name] of shipped) {
    const info = JSON.parse(await readFile(`node_modules/${folder}/package.json`, "utf8"));
    notices.push(`${name} ${info.version}  ${info.license}  ${use}`);
    if (name.includes("fontsource"))
      fontLicences.push(`---- ${name} ----\n` + (await readFile(`node_modules/${name}/LICENSE`, "utf8")));
  }
  notices.push(
    "DuckDB parquet, json, spatial and excel extensions (MIT; spatial includes GEOS, PROJ and GDAL components)",
    "",
    "Data: U.S. Census Bureau (TIGER/Line, ACS) and CDC PLACES are public; Natural Earth is public domain.",
    "",
    ...fontLicences,
  );
  await writeFile("dist/THIRD-PARTY.txt", notices.join("\n") + "\n");

  // 5. The service worker and the offline list. The shell (everything but
  //    vendor/ and data/) is precached; its hash is the app version, so any
  //    change installs a new worker. Data has its own version, from its bytes.
  const rel = (f) => path.relative("dist", f).split(path.sep).join("/");
  const files = (await walk("dist")).map(rel).sort();
  const skip = (f) =>
    f === "sw.js" || f === "whisper-worker.js" || /\.(LEGAL\.txt|map)$/.test(f) || f === "bundle-report.txt" || f === "THIRD-PARTY.txt";
  const shellFiles = files.filter((f) => !f.startsWith("vendor/") && !f.startsWith("data/") && !skip(f));
  const dataFiles = files.filter((f) => f.startsWith("data/") && !f.endsWith("/reference.json"));
  const vendorFiles = files.filter(
    (f) => f.startsWith("vendor/") && !/LICENSE(\.md)?$/.test(f) && !f.startsWith("vendor/webr-") && !f.startsWith("vendor/whisper-"),
  );
  const digest = async (files) => {
    const hash = createHash("sha256");
    for (const file of files) hash.update(file).update(await readFile(path.join("dist", file)));
    return hash.digest("hex").slice(0, 10);
  };
  const version = `${pkg.version}-${await digest(shellFiles)}${debug ? "-debug" : ""}`;
  // Data is versioned per region (data/<id>/), plus the shared files (the
  // index and data/shared/), so rebuilding one state leaves the others cached.
  const index = JSON.parse(await readFile("dist/data/index.json", "utf8"));
  const regionOf = (f) => {
    const id = f.split("/")[1];
    return index.regions.some((r) => r.path === id + "/") ? id : "shared";
  };
  const groups = { shared: [] };
  for (const f of dataFiles) (groups[regionOf(f)] ??= []).push(f);
  const dataCaches = {};
  for (const [id, list] of Object.entries(groups)) dataCaches[id] = `rumb-data-${id}-${await digest(list)}`;
  // Precached data: the index and the default region's catalog, display geography and backdrop.
  const opening = index.regions.find((r) => r.id === index.default);
  const base = "data/" + opening.path;
  const catalog = JSON.parse(await readFile("dist/" + base + "catalog.json", "utf8"));
  const predata = ["data/index.json", base + "catalog.json"];
  const gc = catalog.geoCatalog
    ? JSON.parse(await readFile("dist/" + base + catalog.geoCatalog, "utf8"))
    : null;
  const county = defaultCountySpec(gc);
  if (county) {
    const level = levelById(gc, county.geo.level);
    const { files } = resolveLayerColumns(gc, level.id, county.geo.vars);
    predata.push(base + catalog.geoCatalog, base + level.files.display, ...files.map((f) => base + f.file));
  } else predata.push(base + catalog.layers[0].files.display);
  const backdrop = catalog.region.backdrop;
  if (backdrop?.context) predata.push(base + backdrop.context);
  // The map asks for roads after its first frame, including on offline startup.
  if (backdrop?.roads) predata.push(base + backdrop.roads);
  const { shared, ...regions } = groups;
  // What "Download for offline" fetches, in bytes: the vendor runtimes and
  // shared data, and each region's data (the app asks before a large one).
  const sizeOf = async (list) => {
    let n = 0;
    for (const f of list) n += (await stat(path.join("dist", f))).size;
    return n;
  };
  const bytes = { base: await sizeOf([...vendorFiles, ...shared]) };
  for (const [id, list] of Object.entries(regions)) bytes[id] = await sizeOf(list);
  await writeFile(
    "dist/offline.json",
    JSON.stringify(
      {
        version,
        dataCaches,
        vendor: vendorFiles,
        shared,
        regions,
        bytes,
        // Builds before regions were cached separately read `files`.
        files: [...vendorFiles, ...shared, ...(regions[index.default] || [])],
      },
      null,
      1,
    ) + "\n",
  );
  const sw = (await readFile("public/sw.js", "utf8"))
    .replace('"__VERSION__"', JSON.stringify(version))
    .replace('"__DATA_CACHES__"', JSON.stringify(dataCaches))
    .replace("__SHARED_WEBR__", slimVendor ? webrPkg.version : "")
    .replace('"__PRECACHE__"', JSON.stringify(["./", ...shellFiles, "offline.json"]))
    .replace('"__PREDATA__"', JSON.stringify(predata));
  await writeFile("dist/sw.js", sw);
  // The boot screen shows once per version: write it in after hashing, as for sw.js.
  const bootFile = await readFile("dist/boot.js", "utf8");
  if (!bootFile.includes('"__RUMB_BUILD__"')) throw new Error("dist/boot.js has no version placeholder.");
  await writeFile("dist/boot.js", bootFile.replace('"__RUMB_BUILD__"', JSON.stringify(version)));

  const outputs = Object.entries(result.metafile.outputs);
  const js = outputs.filter(([f]) => f.endsWith(".js"));
  const first = result.metafile.outputs["dist/app.js"].bytes;
  const all = js.reduce((n, [, o]) => n + o.bytes, 0);
  console.log(
    `Built rumb ${pkg.version}${debug ? ": debug build, readable code with source maps" : ""}`,
  );
  console.log(
    `  app.js ${(first / 1024).toFixed(0)} KB; all JS ${(all / 1024).toFixed(0)} KB across ${js.length} files. Details: dist/bundle-report.txt`,
  );
  console.log(`  boot.js ${(bootBytes / 1024).toFixed(1)} KB of ${BOOT_LIMIT / 1024} KB`);
  console.log(
    `  MapLibre ${maplibrePkg.version}; ${duckdbFolder}, ${lisaFolder}, ${sqljsFolder} and ${deckFolder.slice(7)} (${(deckCode.length / 1024).toFixed(0)} KB) in dist/vendor/, loaded on first use`,
  );
  console.log(
    `  service worker ${version}: ${shellFiles.length} shell files and ${predata.length} data files precached; offline.json lists ${vendorFiles.length} vendor files and ${dataFiles.length} data files in ${Object.keys(regions).length} regions`,
  );
}
