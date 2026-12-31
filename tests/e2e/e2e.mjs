// End-to-end checks in a real browser against the built app (npm run build
// first). Starts its own server like GitHub Pages: the site under a subpath,
// no special headers. Each check prints PASS, FAIL or SKIP with its time.
//   npm run e2e                      Chrome (installed Chrome when present)
//   BROWSER=webkit npm run e2e       WebKit (Safari's engine); needs `npx playwright install webkit`
//   SHOTS=/some/dir npm run e2e      also save screenshots (always on failure)
//   ONLY=clusters,join npm run e2e   run some checks (boot always runs)
//   STRICT=1 npm run e2e             a check that skips fails instead (for data that must be there)
//   HEADED=1 npm run e2e             watch it in a browser window
//   RUMB_BASE=/rumb/ npm run e2e     serve under another subpath
import { chromium, webkit } from "playwright";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { formatMiles, measurePath } from "../../src/geo/measure.js";
import { transverseMercator } from "../../src/geo/project.js";
import { startServices } from "./services.mjs";
import { decodePDFRawStream, PDFDict, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import {
  BlobReader,
  BlobWriter,
  TextReader,
  Uint8ArrayWriter,
  ZipReader,
  ZipWriter,
} from "@zip.js/zip.js/lib/zip-core-native.js";
import http from "node:http";

const which = process.env.BROWSER || "chromium";
const shots = process.env.SHOTS;
const only = process.env.ONLY ? new Set(process.env.ONLY.split(",")) : null;
const strict = process.env.STRICT === "1";
const basePath = (process.env.RUMB_BASE || "/rumb/").replace(/\/?$/, "/");
const port = 4500 + Math.floor(Math.random() * 400);
const base = `http://127.0.0.1:${port}${basePath}`;

if (!existsSync("dist/index.html")) {
  console.error("Run `npm run build` first.");
  process.exit(1);
}
const server = spawn(process.execPath, ["scripts/serve.mjs"], {
  env: { ...process.env, RUMB_PORT: String(port), RUMB_BASE: basePath },
  stdio: "ignore",
});
await new Promise((r) => setTimeout(r, 500));

const show = process.env.HEADED === "1" ? { headless: false, slowMo: 120 } : {};
const browser = await (which === "webkit"
  ? webkit.launch(show)
  : chromium.launch({
      ...show,
      ...(existsSync("/Applications/Google Chrome.app") || process.env.CHROME
        ? { channel: "chrome" }
        : {}),
      args: [
        "--enable-unsafe-swiftshader",
        "--use-angle=swiftshader",
        // WebGPU for "gpu-parity": the machine's adapter, or SwiftShader's on CI.
        "--enable-unsafe-webgpu",
        ...(process.env.CI ? ["--use-webgpu-adapter=swiftshader"] : []),
      ],
    }));

// Every context asks for reduced motion unless a check says otherwise, so the
// boot screen and animated readouts (checked in "boot-screen" and "readouts")
// stay out of the way of the other checks' clicks and text.
const newContext = browser.newContext.bind(browser);
// New sessions start with counties; the statistical parity checks below were
// written against the classic tract map, so contexts start with tracts
// (the rumb.start preference) unless a check asks for { start: "counties" }.
browser.newContext = async ({ start = "tracts", ...options } = {}) => {
  const ctx = await newContext({ reducedMotion: "reduce", ...options });
  if (start === "tracts")
    await ctx.addInitScript(() => {
      try {
        if (localStorage.getItem("rumb.start") == null) localStorage.setItem("rumb.start", '"tracts"');
      } catch {}
    });
  return ctx;
};

// Reference data, read from the repository (the region folder or the old flat layout).
async function dataFile(name) {
  for (const p of [`public/data/ms/${name}`, `public/data/${name}`])
    if (existsSync(p)) return readFile(p);
  throw new Error(`missing data file ${name}`);
}
const ids = JSON.parse(await dataFile("tracts.geojson")).features.map(
  (f) => f.properties.GEOID,
);

const errors = [];
// The check running now. A page error names the check that opened its page,
// and the check that was running when it fired, if that is another one: some
// errors arrive after their check has finished (WebKit's "Context is stopped").
let running = "setup";
// WebKit (on Linux) reports work it refuses for a page it is leaving:
// reading a Blob ("Cannot load blob:… due to access control checks"),
// Cache API calls ("Cache API operation failed: Context is stopped") and
// fetches (below). The
// app's handlers cannot see these, and nothing a reader sees depends on
// them. They come when a check navigates a page, or closes its context,
// before its startup work (the offline check's cache lookups take seconds on
// a slow machine) is done, and they can arrive before the next document
// commits. Only those three errors, in WebKit, within 5 s of the page asking for
// a new document or once its context is closing, are left out; they are
// counted in the summary.
// A fetch the leaving page started is refused the same way ("Fetch API cannot
// load <url> due to access control checks."), and is left out only when the
// address is this site's own.
const TEARDOWN = /^(Cache API operation failed: Context is stopped|Cannot load blob:\S+ due to access control checks\.|Fetch API cannot load (\S+) due to access control checks\.)$/;
const isTeardown = (text) => {
  const m = TEARDOWN.exec(text);
  return !!m && (!m[2] || m[2].startsWith(base));
};
const TEARDOWN_MS = 5000;
let teardown = 0,
  teardownLatest = 0;
// The workstation shows some panels as tabs behind others. A check acts on a
// control the way a person would: its panel's tab first, then the control.
// rumb.reveal(selector) shows the panel that holds the element (main.js).
const ACTIONS = ["click", "dblclick", "fill", "check", "uncheck", "selectOption", "focus", "hover", "type", "press"];
const revealFor = (p, selector) => p.evaluate((s) => window.rumb?.reveal?.(s) ?? null, selector).catch(() => null);
function reachPanels(p) {
  if (p.__panels) return;
  p.__panels = true;
  for (const name of ACTIONS) {
    const act = p[name].bind(p);
    p[name] = async (selector, ...rest) => {
      await revealFor(p, selector);
      return act(selector, ...rest);
    };
  }
}
/** Leaves Compare, back to the plain map (the old Map tab). */
const toMap = (p) => p.evaluate(() => window.rumb.runCommand("view-map"));
/** Shows a panel by id (layers, data, style, analysis, filter, identify, compare, sql, log). */
const openPanel = (p, id) => p.evaluate((panel) => window.rumb.app.docks.show(panel), id);

function watchErrors(target) {
  reachPanels(target);
  const opener = running;
  let navigated = 0,
    closing = false;
  // From the moment the page asks for its next document: on a slow machine
  // the old one's teardown errors arrive before the new one commits.
  target.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === target.mainFrame()) navigated = Date.now();
  });
  // Closing the context leaves the page too; mark it when the close starts.
  const context = target.context();
  if (!context.__watched) {
    context.__watched = new Set();
    const close = context.close.bind(context);
    context.close = (...args) => {
      for (const mark of context.__watched) mark();
      return close(...args);
    };
  }
  context.__watched.add(() => (closing = true));
  target.on("pageerror", (e) => {
    // Playwright splits WebKit's text at its first colon into name and message;
    // the stack's first line keeps it whole, when there is a stack.
    const text = (e.stack || "").split("\n")[0] || e.name + ": " + e.message;
    const since = navigated ? Date.now() - navigated : null;
    // WebKit reports a request the browser refused for CORS as a page error,
    // though the app catches it; web-refused asks for exactly that.
    if (which === "webkit" && (running === "web-refused" || running === "raster-url") && /^Fetch API cannot load .*\/blocked\/.* due to access control checks\.$/.test(text)) return;
    if (which === "webkit" && isTeardown(text) && (closing || (since != null && since < TEARDOWN_MS))) {
      teardown++;
      if (!closing) teardownLatest = Math.max(teardownLatest, since);
      return;
    }
    const where = (e.stack || "").split("\n").slice(1, 3).join(" ").trim();
    // The page's address says which step of a check it was on (a region, a
    // restore), and the time since it last navigated says whether it came
    // from a page being left.
    const page = target.url().replace(/^https?:\/\/[^/]+/, "");
    const after = since == null ? "" : ` · ${since} ms after navigating`;
    errors.push(`[${opener}${running !== opener ? " → " + running : ""} · ${page}${after}] ${text}${where ? " @ " + where : ""}`);
  });
}
const external = new Set();
const origin = new URL(base).origin;
// Web services for the web-* checks, on another port (tests/e2e/services.mjs):
// their requests are allowed during those checks only.
const services = await startServices(port + 1000);
const WEB_CHECKS = new Set(["web-features", "web-maps", "web-wms-xyz-ogc", "web-refused", "web-link-png", "raster-url"]);
let page;
const pages = [];

async function openPage(viewport = { width: 1440, height: 960 }) {
  const ctx = await browser.newContext({ viewport, acceptDownloads: true });
  const p = await ctx.newPage();
  p.setDefaultTimeout(35000);
  watchErrors(p);
  p.on("request", (r) => {
    const u = new URL(r.url());
    if (u.origin === services.origin && WEB_CHECKS.has(running)) return;
    if (/^https?:$/.test(u.protocol) && u.origin !== origin) external.add(u.origin);
  });
  pages.push(p);
  await p.goto(base);
  await ready(p);
  return p;
}
const ready = (p) =>
  p.waitForFunction(
    () =>
      window.rumb?.timings?.firstMap ||
      performance.getEntriesByName("rumb-first-map").length ||
      performance.getEntriesByName("field-atlas-first-map").length,
    null,
    { timeout: 60000 },
  );

/** Picks a reference/library layer inside the unified Add data dialog (switching to Reference layers if needed). */
async function pickLibrary(p, id) {
  await p.waitForSelector("#dialog[open] .add-data-tabs, #dialog[open] #library-results");
  const refTab = p.locator('#dialog[open] [data-add-tab="reference"]');
  if (await refTab.isVisible()) await refTab.click();
  await p.click(`#dialog[open] [data-library="${id}"]`);
}

let passed = 0,
  failed = 0,
  skipped = 0;
const ran = new Set();
async function check(name, fn) {
  if (only && !only.has(name) && name !== "boot") return;
  ran.add(name);
  running = name;
  const started = Date.now();
  try {
    const result = await fn();
    if (result === "skip" && strict) {
      failed++;
      console.log(`FAIL  ${name}: skipped, and STRICT=1 does not allow that`);
      return;
    }
    if (result === "skip") {
      skipped++;
      console.log(`SKIP  ${name}`);
      return;
    }
    passed++;
    console.log(`PASS  ${name} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
  } catch (error) {
    failed++;
    const lines = error.message.split("\n");
    console.log(`FAIL  ${name}: ${lines[0]}`);
    // Playwright's call log says what a timed-out action was waiting for.
    for (const line of lines.slice(1, 8)) if (line.trim()) console.log("      " + line.trim());
    const at = error.stack?.split("\n").find((l) => l.includes("e2e.mjs:"));
    if (at) console.log("      " + at.trim());
    if (shots) {
      await page
        ?.screenshot({ path: path.join(shots, `${which}-FAIL-${name}.png`) })
        .catch(() => {});
      // Most checks open their own page; capture the newest one still open too.
      const own = pages.filter((p) => p !== page && !p.isClosed()).at(-1);
      await own?.screenshot({ path: path.join(shots, `${which}-FAIL-${name}-page.png`) }).catch(() => {});
    }
  }
}
const expect = (ok, message) => {
  if (!ok) throw new Error(message);
};
const shot = (name, p = page) =>
  shots ? p.screenshot({ path: path.join(shots, `${which}-${name}.png`) }) : null;
/** Picks a color ramp in Properties ▸ Symbology (the picker folds away after a pick). */
const pickRamp = async (p, name) => {
  await p.evaluate(() => (document.getElementById("ramp-picker").open = true));
  await p.click(`[data-palette="${name}"]`);
};
/** Sets a slider and tells the app, as letting go of it would. */
const setRange = async (p, selector, value) => {
  await p.locator(selector).fill(String(value));
  await p.locator(selector).dispatchEvent("change");
};
/** Picks a renderer, then (optionally) its field: QGIS-style Symbology. */
const symbolize = async (p, renderer, value) => {
  await p.selectOption("#renderer", renderer);
  if (value) await p.selectOption("#measure", value);
};
const waitText = async (selector, text, p = page) => {
  await revealFor(p, selector);
  return p.locator(selector).filter({ hasText: text }).first().waitFor();
};
let lastDownloadName = "";
async function download(selector, p = page) {
  const [file] = await Promise.all([p.waitForEvent("download"), p.click(selector)]);
  const bytes = await readFile(await file.path());
  expect(bytes.length > 0, `empty download from ${selector}`);
  lastDownloadName = file.suggestedFilename();
  return bytes;
}
const noOverflow = (p = page) =>
  p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

// Single-line CSV fields only (including quoted names).
function csvRows(bytes) {
  const records = bytes
    .toString("utf8")
    .replace(/^﻿/, "")
    .trimEnd()
    .split(/\r?\n/)
    .map((line) =>
      [...line.matchAll(/(?:^|,)("(?:[^"]|"")*"|[^,]*)/g)].map(([, cell]) =>
        cell.startsWith('"') ? cell.slice(1, -1).replaceAll('""', '"') : cell,
      ),
    );
  const [header, ...rows] = records;
  return rows.map((row) => {
    expect(row.length === header.length, "CSV header and data column counts differ");
    return Object.fromEntries(header.map((field, i) => [field, row[i]]));
  });
}

async function restore(p, buffer, name = "workspace.bgis") {
  await p.setInputFiles("#project-picker", {
    name,
    mimeType: "application/zip",
    buffer,
  });
  await waitText("#toast", /project restored/i, p);
}

// The original v1 manifest and file inventory, independent of today's writer.
async function legacyProject() {
  const zip = new ZipWriter(new BlobWriter("application/zip"), {
    useWebWorkers: false,
    level: 0,
  });
  const state = {
    view: "map",
    active: "tracts",
    measure: "child_poverty_pct",
    palette: "Ember",
    classification: "equal",
    count: 4,
    rule: "rook",
    study: "all",
    permutations: 999,
    seed: 12345,
    fdr: false,
    selected: null,
    result: null,
    mode: "value",
    inspector: false,
    sql: "SELECT 42 AS answer",
    layers: [],
    layerViews: {},
  };
  await zip.add(
    "project.json",
    new TextReader(JSON.stringify({ format: "field-atlas", version: 1, state, files: [] })),
  );
  for (const name of ["tracts.parquet", "tracts.geojson", "neighbors.json", "sources.json"])
    await zip.add(`base/${name}`, new BlobReader(new Blob([await dataFile(name)])));
  return Buffer.from(await (await zip.close()).arrayBuffer());
}

const districts = {
  type: "FeatureCollection",
  features: [
    ["A", -91, -88, 1, 4, 10],
    ["B", -92, -91, 4, 1, 10],
    ["C", -93, -92, 3, 3, 30],
    ["D", -88, -87, 2, 2, null],
  ].map(([GEOID, west, east, need, reach, capacity]) => ({
    type: "Feature",
    properties: { GEOID, name: `District ${GEOID}`, need, reach, capacity },
    geometry: {
      type: "Polygon",
      coordinates: [[[west, 32], [east, 32], [east, 34], [west, 34], [west, 32]]],
    },
  })),
};

async function chooseSettings(p, fields, weights, directions) {
  if (!(await p.locator("#cmp-settings").evaluate((el) => el.open)))
    await p.click("#cmp-settings summary");
  if (fields.length === 3 && !(await p.locator("#cmp-field-2").count()))
    await p.click("#cmp-add");
  for (const [i, field] of fields.entries()) {
    await p.selectOption(`#cmp-field-${i}`, field);
    await p.selectOption(`#cmp-direction-${i}`, directions[i]);
    await p.fill(`#cmp-weight-${i}`, String(weights[i]));
  }
  await p.click("#cmp-apply");
}

if (shots) await mkdir(shots, { recursive: true });
let savedProject, compareProject;

// ---- the map and cluster analysis ------------------------------------------------
await check("boot", async () => {
  const requests = [];
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 960 },
    acceptDownloads: true,
  });
  page = await ctx.newPage();
  page.setDefaultTimeout(35000);
  watchErrors(page);
  page.on("request", (r) => {
    requests.push(r.url());
    const u = new URL(r.url());
    if (/^https?:$/.test(u.protocol) && u.origin !== origin) external.add(u.origin);
  });
  pages.push(page);
  await page.goto(base);
  await waitText("#foot-status", "878 features");
  await ready(page);
  await page.waitForFunction(
    () => document.querySelectorAll('#measure optgroup[label="Measure"] option').length === 2,
  );
  expect(
    !requests.some((u) => /duckdb|geoda-lisa.*wasm/.test(u)),
    "analytics downloaded before the first map",
  );
  expect(!requests.some((u) => /vendor\/deck-/.test(u)), "deck.gl downloaded for a map that draws no hexagons, heatmap or arcs");
  // Roads and add-on layers wait for the first map; roads then draw on their own.
  await page.waitForFunction(() => window.rumb.map.querySourceFeatures("roads").length > 0);
  const late = await page.evaluate(() => {
    const first = window.rumb.timings.firstMap;
    return performance
      .getEntriesByType("resource")
      .filter((e) => /roads\.geojson|\/layers\/|\/tables\//.test(e.name))
      .every((e) => e.startTime >= first - 1);
  });
  expect(late, "roads, layer or table files were requested before the first map");
  expect(!requests.some((u) => /\/layers\//.test(u)), "add-on layers loaded without being asked for");
  // The table index follows the first map; its values wait until a field needs them.
  await page.waitForSelector('#measure optgroup[label="CDC PLACES 2025 (model-based)"]', { state: "attached" });
  expect(!requests.some((u) => /tables\/tracts-(acs|places)/.test(u)), "table values loaded without being asked for");
  await page.waitForTimeout(500);
  await shot("map");
});

await check("boot-screen", async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 850 }, reducedMotion: "no-preference" });
  const p = await ctx.newPage();
  p.setDefaultTimeout(35000);
  watchErrors(p);
  pages.push(p);
  // A first visit shows it: the log names each stage, then it leaves at the first map.
  await p.goto(base);
  await p.waitForSelector(".boot .boot-log li");
  await p.waitForSelector(".boot", { state: "detached", timeout: 20000 });
  await ready(p);
  const shown = await p.evaluate(() => JSON.parse(localStorage.getItem("rumb.boot")));
  expect(typeof shown === "string" && shown.length > 0, "the boot screen did not record the version it showed for");
  // The page's own requests (the service worker precaches chunks on its own).
  // firstMap is rounded to the millisecond, and GSAP starts in the same tick.
  const early = await p.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .filter((e) => /duckdb|geoda-lisa|gsap|ScrambleText|vendor\/deck-/.test(e.name) && e.startTime < window.rumb.timings.firstMap - 1)
      .map((e) => e.name),
  );
  expect(early.length === 0, "analytics or animation code loaded before the first map: " + early.join(", "));
  // A second load of the same version skips it.
  await p.reload();
  await ready(p);
  expect((await p.$(".boot")) === null, "the boot screen showed again for the same version");
  // ?boot=1 forces it, and its log names every stage, in order.
  await p.addInitScript(() => {
    window.bootStages = [];
    new MutationObserver((records) => {
      for (const r of records)
        for (const n of r.addedNodes) if (n.matches?.(".boot-log li")) window.bootStages.push(n.querySelector(".s").textContent.trim());
    }).observe(document, { childList: true, subtree: true });
  });
  await p.goto(base + "?boot=1");
  await p.waitForSelector(".boot", { state: "detached", timeout: 20000 });
  const stages = await p.evaluate(() => window.bootStages);
  const order = ["SHELL", "APP", "CATALOG", "DISPLAY", "FIRST-MAP"];
  expect(
    order.every((stage, i) => stages.includes(stage) && (i === 0 || stages.indexOf(stage) > stages.indexOf(order[i - 1]))),
    "the boot log's stages: " + stages.join(", "),
  );
  // Any key skips it at once.
  await p.goto(base + "?boot=1");
  await p.waitForSelector(".boot");
  await p.keyboard.press("x");
  await p.waitForSelector(".boot", { state: "detached", timeout: 1500 });
  await ready(p);
  // Reduced motion: never shown, even on a first visit.
  const quiet = await browser.newContext({ viewport: { width: 1280, height: 850 } });
  const q = await quiet.newPage();
  watchErrors(q);
  pages.push(q);
  await q.goto(base);
  await ready(q);
  expect((await q.$(".boot")) === null && (await q.evaluate(() => localStorage.getItem("rumb.boot"))) === null, "the boot screen showed with reduced motion");
  await quiet.close();
  await ctx.close();
});

await check("readouts", async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 850 }, reducedMotion: "no-preference" });
  await ctx.addInitScript(() => {
    localStorage.setItem("rumb.settings", JSON.stringify({ boot: "off" }));
  });
  const p = await ctx.newPage();
  p.setDefaultTimeout(35000);
  watchErrors(p);
  pages.push(p);
  await p.goto(base);
  await ready(p);
  // GSAP is a lazy chunk that follows the first map.
  const gsapAt = await p.waitForFunction(
    () => performance.getEntriesByType("resource").find((e) => /ScrambleText/.test(e.name))?.startTime,
  );
  expect((await gsapAt.jsonValue()) >= (await p.evaluate(() => window.rumb.timings.firstMap)) - 1, "GSAP loaded before the first map");
  // Watches every frame for a value that is still scrambling.
  const watchBusy = () =>
    p.evaluate(() => {
      window.busy = 0;
      const look = () => {
        window.busy += document.querySelectorAll("#inspect-panel [aria-busy]").length;
        if (window.busy < 1e6) requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
  await watchBusy();
  await p.click("#analyze");
  // The result scrambles into place and settles on the exact value.
  await p.waitForFunction(() => window.busy > 0);
  await p.locator("#inspect-panel dd", { hasText: /^0\.2768/ }).first().waitFor();
  await p.waitForFunction(() => !document.querySelector("#inspect-panel [aria-busy]"));
  await p.waitForFunction(() => /features/.test(document.querySelector("#foot-status").textContent) && !document.querySelector("#foot-status[aria-busy]"));
  // Turned off in Appearance, values are written at once.
  await p.evaluate(() => window.rumb.appearance({ readouts: false }));
  await p.selectOption("#rule", "rook");
  await watchBusy();
  await p.click("#analyze");
  await p.locator("#inspect-panel dd", { hasText: /^0\.2846/ }).first().waitFor();
  await p.waitForTimeout(500);
  expect((await p.evaluate(() => window.busy)) === 0, "readouts animated with the setting off");
  await ctx.close();
});

await check("clusters", async () => {
  await page.click("#analyze");
  await waitText("#inspect-panel", "0.2768");
  await waitText("#inspect-panel", "872");
  await page.click("#find-feature");
  await page.fill("#find-term", ids[0]);
  await page.locator("#find-results button").first().click();
  await waitText("#inspect-panel", "Adams County");
  await waitText("#inspect-panel", "90% margin of error");
  await waitText("#inspect-panel", "Eligible neighbors");
  await download("#save-results");
  await page.selectOption("#rule", "rook");
  await page.click("#analyze");
  await waitText("#inspect-panel", "0.2846");
  await page.click("#fit");
  await page.waitForTimeout(500);
  await shot("clusters");
  await download("#export-map");
});

await check("weights", async () => {
  const ref = JSON.parse(await readFile("tests/stats-reference.json", "utf8")).weights.moran;
  const p = await openPage();
  const run = async (expected) => {
    await p.click("#analyze");
    await waitText("#inspect-panel", expected.toFixed(4), p);
  };
  // k nearest between 2020 centers of population, as spdep finds them.
  await p.selectOption("#rule", "knn");
  await p.waitForSelector("#k", { state: "visible" });
  await run(ref.knn6);
  await waitText("#weights-note", "6 neighbors each · no islands · from 2020 centers of population", p);
  await p.check("#symmetric");
  await run(ref.knn6sym);
  await p.selectOption("#rule", "band");
  await run(ref.connected);
  await waitText("#weights-note", "Every area within 14.8 mi", p);
  await p.fill("#band", "25");
  await p.press("#band", "Enter");
  await run(ref.band25);
  await p.selectOption("#rule", "idw");
  await p.selectOption("#power", "2");
  await p.fill("#band", "");
  await p.press("#band", "Enter");
  await run(ref.idw2);
  await p.click("#find-feature");
  await p.fill("#find-term", ids[0]);
  await p.locator("#find-results button").first().click();
  await waitText("#inspect-panel", "Eligible neighbors", p);
  // The weights travel in a share link.
  await p.evaluate(() => window.rumb.runCommand("share"));
  await p.locator("#share-link").waitFor();
  const url = await p.inputValue("#share-link");
  await p.context().close();
  const q = await openPage();
  await q.goto(url.replace(/^https?:\/\/[^/]+/, origin));
  await ready(q);
  await waitText("#toast", "Opened a shared map", q);
  const kept = await q.evaluate(() => [window.rumb.state.rule, window.rumb.state.power, window.rumb.state.band].join());
  expect(kept === "idw,2,", "shared weights " + kept);
  await q.context().close();
});

await check("hotspots", async () => {
  const hs = JSON.parse(await readFile("tests/stats-reference.json", "utf8")).hotspots.queen;
  const { pnorm } = await import("../../src/stats/dist.js");
  const hot = hs.gi.filter((z) => z > 0 && 2 * pnorm(-Math.abs(z)) <= 0.1).length;
  const p = await openPage();
  // H switches the method to Gi* and runs it on the focus measure.
  await p.keyboard.press("h");
  await waitText("#inspect-panel", "Hot spot analysis", p);
  await waitText("#legend", "Gi* hot and cold spots", p);
  const shown = await p.$eval("#inspect-panel", (el) => el.textContent.match(/Hot spots(\d+)/)?.[1]);
  expect(Number(shown) === hot, "hot spots " + shown + " vs " + hot);
  await p.evaluate((id) => window.rumb.app.selectFeature(id), hs.ids[0]);
  await waitText("#inspect-panel", "Gi* z-score" + hs.gi[0].toFixed(3), p);
  const bytes = await download("#save-results", p);
  expect(bytes.toString().startsWith("GEOID_or_feature_ID,measure,value,Gi_star_z"), "hot spot CSV header");
  // Permutation inference with FDR runs too.
  await p.selectOption("#gi-inference", "permutation");
  await p.click("#inference summary");
  await p.check("#fdr");
  await p.click("#analyze");
  await waitText("#inspect-panel", "Conditional permutations, FDR-adjusted", p);
  // The map's source updates after the inspector; wait for its features.
  const bins = await p
    .waitForFunction(
      () => window.rumb.map.querySourceFeatures("lyr-tracts").some((f) => /^[HC]9/.test(f.properties.__rumb_class)),
      null,
      { timeout: 10000 },
    )
    .then(() => true, () => false);
  if (!bins) console.log("      classes on the map: " + JSON.stringify(await p.evaluate(() => [...new Set(window.rumb.map.querySourceFeatures("lyr-tracts").map((f) => f.properties.__rumb_class))].slice(0, 12))));
  expect(bins, "hot spot bins on the map");
  await p.context().close();
});

await check("bivariate", async () => {
  const ref = JSON.parse(await readFile("tests/stats-reference.json", "utf8")).variants;
  const p = await openPage();
  await p.selectOption("#method", "bilisa");
  await p.waitForSelector("#y-field");
  await p.selectOption("#y-field", "child_poverty_pct");
  await p.click("#analyze");
  await waitText("#inspect-panel", "Bivariate Moran’s I" + ref.bivariate.globalI.toFixed(4), p);
  await waitText("#inspect-panel", "Neighbors' second measure", p);
  await waitText("#legend", "Bivariate Local Moran clusters", p);
  // EB-adjusted clusters on the poverty rate's counts, as spdep::EBImoran.mc.
  await p.selectOption("#method", "eblisa");
  await waitText("#eb-note", "Rates from", p);
  await p.click("#analyze");
  await waitText("#inspect-panel", "EB Moran’s I" + ref.eb.I.toFixed(4), p);
  await p.evaluate((id) => window.rumb.app.selectFeature(id), ref.eb.ids[0]);
  await waitText("#inspect-panel", "EB-standardized rate" + ref.eb.z[0].toFixed(3), p);
  // A measure without counts says why it cannot be used.
  await p.evaluate(() => window.rumb.app.setMeasure("places_diabetes"));
  await waitText("#eb-note", "This measure has no counts", p);
  // Results on model-based estimates carry a caution.
  await p.selectOption("#method", "gistar");
  await p.click("#analyze");
  await waitText("#analysis-caution", "Model-based estimates (Diagnosed diabetes)", p);
  await p.context().close();
});

// The GPU's permutation counts equal the CPU's: forced on ("always", any
// adapter, any size) and then off, every p-value must match. Skips where the
// browser has no WebGPU adapter, unless STRICT=1.
await check("gpu-parity", async () => {
  const p = await openPage();
  const pValues = () =>
    p.evaluate(() => {
      const r = window.rumb.state.result;
      return {
        byId: Object.fromEntries(Object.entries(r.byId).map(([id, v]) => [id, v.p ?? v.cluster ?? null])),
        globalP: JSON.stringify([r.globalP ?? null, (r.clusters || []).map((k) => [k.center, k.p, k.llr, k.members.length])]),
        on: r.computedOn,
      };
    });
  const runWith = async (gpu) => {
    await p.evaluate((g) => {
      window.rumb.appearance({ gpu: g });
      window.rumb.app.analysis.clearResults();
      // The next result's note replaces this one.
      document.querySelector("#computed-on")?.remove();
    }, gpu);
    await p.click("#analyze");
    await p.waitForSelector("#computed-on", { timeout: 120000 });
    return pValues();
  };
  const compare = async (label, first = false) => {
    const gpu = await runWith("always");
    if (gpu.on?.device !== "gpu" && first) return false;
    expect(gpu.on?.device === "gpu", `${label} ran on ${gpu.on?.device}`);
    await waitText("#computed-on", "Computed on the GPU", p);
    const cpu = await runWith("off");
    await waitText("#computed-on", "Computed on the CPU", p);
    const ids = Object.keys(cpu.byId);
    const differ = ids.filter((id) => cpu.byId[id] !== gpu.byId[id]);
    expect(differ.length === 0, `${label}: ${differ.length} of ${ids.length} p-values differ, such as ${differ[0]} ${cpu.byId[differ[0]]} vs ${gpu.byId[differ[0]]}`);
    expect(cpu.globalP === gpu.globalP, `${label}: global p ${cpu.globalP} vs ${gpu.globalP}`);
    return true;
  };
  if (!(await compare("Local Moran", true))) {
    await p.context().close();
    if (strict) throw new Error("No WebGPU adapter in this browser.");
    return "skip";
  }
  await p.selectOption("#method", "bilisa");
  await p.waitForSelector("#y-field");
  await p.selectOption("#y-field", "child_poverty_pct");
  await compare("Bivariate Moran");
  await p.selectOption("#method", "gistar");
  await p.waitForSelector("#gi-inference");
  await p.selectOption("#gi-inference", "permutation");
  await compare("Gi*");
  // The scan: replicate maxima bounded on the GPU, near ones redone on the CPU.
  await p.keyboard.press("n");
  await pickLibrary(p, "chr_counties_2025");
  await waitText("#toast", "Added County Health Rankings", p);
  await p.evaluate(() => window.rumb.app.setMeasure("v138_rawvalue"));
  await p.selectOption("#method", "scan");
  await p.waitForSelector("#scan-pop");
  await p.selectOption("#scan-pop", "0.5");
  await compare("Scan");
  await p.evaluate(() => window.rumb.appearance({ gpu: "auto" }));
  await p.context().close();
});

await check("rates", async () => {
  const ref = JSON.parse(await readFile("tests/stats-reference.json", "utf8")).rates.chr;
  const chr = JSON.parse(await dataFile("layers/chr_counties_2025.geojson")).features;
  const small = chr.filter((f) => Number.isFinite(f.properties.v138_rawvalue) && f.properties.v138_numerator < 20).length;
  const p = await openPage();
  await p.keyboard.press("n");
  await pickLibrary(p, "chr_counties_2025");
  await waitText("#toast", "Added County Health Rankings", p);
  await p.evaluate(() => window.rumb.app.setMeasure("v138_rawvalue"));
  await p.click("#smooth-rate");
  await p.selectOption("#smooth-measure", "v138_rawvalue");
  await p.click("#smooth-go");
  await waitText("#legend", "Drug overdose deaths (per 100,000): empirical Bayes", p);
  // Empirical Bayes rates as spdep::EBest finds them, per 100,000.
  const eb = await p.evaluate(() =>
    Object.fromEntries(window.rumb.app.layer().collection.features.map((f) => [f.id, f.properties.eb_v138_rawvalue])),
  );
  const off = ref.ids.filter((id, i) => Math.abs(eb[id] - ref.eb[i] * 1e5) > 1e-6 * ref.eb[i] * 1e5);
  expect(!off.length, "EB rates differ for " + off.join(", "));
  expect(await p.evaluate(() => window.rumb.app.fieldList(window.rumb.app.layer()).includes("seb_v138_rawvalue")), "spatial EB field");
  // Hatching marks rates on fewer than 20 deaths.
  await p.evaluate(() => window.rumb.app.setMeasure("v138_rawvalue"));
  await p.check("#look-hatch");
  await p.waitForSelector("[data-hatched]");
  const hatched = await p.$eval("[data-hatched]", (el) => Number(el.dataset.hatched));
  expect(hatched === small, "hatched " + hatched + " vs " + small);
  await p.evaluate((id) => window.rumb.app.selectFeature(id), ref.ids[0]);
  await waitText("#inspect-panel", "95% limits (exact Poisson)", p);
  // The smoothed fields and the hatch travel in a share link.
  await p.evaluate(() => window.rumb.runCommand("share"));
  await p.locator("#share-link").waitFor();
  const url = await p.inputValue("#share-link");
  await p.context().close();
  const q = await openPage();
  await q.goto(url.replace(/^https?:\/\/[^/]+/, origin));
  await ready(q);
  await waitText("#toast", "Opened a shared map", q);
  await q.waitForSelector("[data-hatched]");
  const kept = await q.evaluate(() => {
    const e = window.rumb.state.stack.find((x) => x.id === "chr_counties_2025");
    const l = window.rumb.app.layerById("chr_counties_2025");
    return [e.derived?.[0]?.methods?.join("+"), e.style?.hatch, l.collection.features.some((f) => Number.isFinite(f.properties.eb_v138_rawvalue))].join();
  });
  expect(kept === "eb+seb+ci,true,true", "shared smoothing " + kept);
  await q.context().close();
});

await check("scan", async () => {
  const ref = JSON.parse(await readFile("tests/stats-reference.json", "utf8")).scan.chr;
  const p = await openPage();
  await p.keyboard.press("n");
  await pickLibrary(p, "chr_counties_2025");
  await waitText("#toast", "Added County Health Rankings", p);
  await p.evaluate(() => window.rumb.app.setMeasure("v138_rawvalue"));
  await p.selectOption("#method", "scan");
  await p.waitForSelector("#scan-pop");
  await p.selectOption("#scan-pop", "0.5");
  await p.click("#analyze");
  // The most likely cluster is smerc's: the same counties and log-likelihood ratio.
  const first = ref.clusters[0];
  await waitText("#inspect-panel", first.members.length + " areas", p);
  await waitText("#inspect-panel", "LLR " + Number(first.llr.toFixed(2)), p);
  await waitText("#inspect-panel", "33 areas without counts", p);
  await waitText("#legend", "Spatial scan clusters", p);
  const members = await p.evaluate(() =>
    Object.entries(window.rumb.state.result.byId).filter(([, r]) => r.cluster === "K1").map(([id]) => id).sort(),
  );
  expect(JSON.stringify(members) === JSON.stringify([...first.members].sort()), "cluster members " + members);
  await p.waitForFunction(() => window.rumb.map.querySourceFeatures("analysis").length > 0);
  const bytes = await download("#save-results", p);
  expect(bytes.toString().startsWith("GEOID_or_feature_ID,measure,cases,population,expected,cluster"), "scan CSV header");
  await p.context().close();
});

await check("regression", async () => {
  const ref = JSON.parse(await readFile("tests/models-reference.json", "utf8"));
  const p = await openPage();
  await p.evaluate(() => window.rumb.app.setMeasure("places_diabetes"));
  await p.selectOption("#method", "model");
  await p.waitForSelector("#covariates");
  for (const x of ref.linalg.covariates) await p.check(`[data-covariate="${x}"]`);
  // Run once every covariate is in the model (ticks wait for their table to load).
  await waitText("#model-note", ref.linalg.covariates.length + " covariates chosen.", p);
  await p.click("#analyze");
  // The same fit and residual diagnostics as lm and spdep.
  await waitText("#inspect-panel", "R² · adjusted" + ref.ols.r2.toFixed(3), p);
  await waitText("#inspect-panel", "Residual Moran’s I" + ref.ols.queen.I.toFixed(4), p);
  await waitText("#legend", "Standardized residuals", p);
  await waitText("#analysis-caution", "Model-based estimates", p);
  const intercept = await p.locator('[data-table="Coefficients"] tbody tr td').first().textContent();
  expect(intercept === ref.ols.coef[0].toFixed(4), "intercept " + intercept);
  expect((await p.locator("#inspect-panel svg.chart").count()) === 2, "residual charts");
  const bytes = await download('[data-export="0"]', p);
  expect(bytes.toString().startsWith("Coefficients"), "coefficient CSV");
  // Predictions and residuals become fields that other analyses can use.
  await p.click("#model-fields");
  await waitText("#toast", "Added predictions and residuals", p);
  await p.evaluate(() => window.rumb.app.setMeasure("res_places_diabetes"));
  await p.keyboard.press("h");
  await waitText("#inspect-panel", "Hot spot analysis", p);
  // Spatial lag and error models by maximum likelihood, as spatialreg fits them.
  await p.evaluate(() => window.rumb.app.setMeasure("places_diabetes"));
  await p.selectOption("#method", "model");
  await p.selectOption("#model-type", "lag");
  await p.click("#analyze");
  await waitText("#inspect-panel", "ρ (rho)" + ref.spatial.queen.lag.rho.toFixed(4), p);
  await p.waitForSelector('[data-table^="Impacts"]');
  await p.selectOption("#model-type", "error");
  await p.click("#analyze");
  await waitText("#inspect-panel", "λ (lambda)" + ref.spatial.queen.error.lambda.toFixed(4), p);
  // Plain k nearest is not symmetric, so the model says so.
  await p.selectOption("#rule", "knn");
  await p.click("#analyze");
  await waitText("#toast", "Spatial models need symmetric weights", p);
  await p.context().close();
});

await check("counts-model", async () => {
  const ref = JSON.parse(await readFile("tests/models-reference.json", "utf8")).counts;
  const p = await openPage();
  await p.keyboard.press("n");
  await pickLibrary(p, "chr_counties_2025");
  await waitText("#toast", "Added County Health Rankings", p);
  await p.evaluate(() => window.rumb.app.setMeasure("v138_rawvalue"));
  await p.selectOption("#method", "model");
  await p.waitForSelector("#model-type");
  await p.selectOption("#model-type", "poisson");
  for (const x of ref.covariates) await p.check(`[data-covariate="${x}"]`);
  await waitText("#model-note", ref.covariates.length + " covariates chosen.", p);
  await waitText("#model-note", "with log(", p);
  await p.click("#analyze");
  // Drug overdose deaths are overdispersed for a Poisson model, so it says so.
  await waitText("#inspect-panel", "overdispersed", p);
  await waitText("#inspect-panel", "Log-likelihood · AIC", p);
  await p.selectOption("#model-type", "nb");
  await p.click("#analyze");
  // The negative binomial fit is MASS::glm.nb's.
  await waitText("#inspect-panel", "θ (dispersion)" + ref.nb.theta.toFixed(3), p);
  const ratio = await p.locator('[data-table="Coefficients"] tbody tr:nth-child(2) td:nth-child(6)').textContent();
  expect(ratio === String(Number(Math.exp(ref.nb.coef[1]).toPrecision(3))), "rate ratio " + ratio);
  await waitText("#legend", "Standardized residuals", p);
  await p.context().close();
});

await check("access", async () => {
  const ref = JSON.parse(await readFile("tests/models-reference.json", "utf8")).access;
  const p = await openPage();
  await p.click("#access-tool");
  await p.selectOption("#access-layer", "pharmacies_2010");
  await p.check("#access-links");
  await p.click("#access-go");
  await waitText("#toast", "Added access to Pharmacies", p);
  await waitText("#legend", "access (E2SFCA", p);
  // Links from each tract to the pharmacies in its 30-mile catchment (deck.gl).
  const arcs = () =>
    window.rumb.app.accessDecks(window.rumb.state.stack.find((e) => e.id === window.rumb.state.active))?.[0]?.data.length;
  expect((await p.evaluate(arcs)) === 48157, "access links " + (await p.evaluate(arcs)));
  await p.evaluate(() => window.rumb.app.atlas.deckReady());
  // The same distances, counts and E2SFCA ratios as R on sf's distances.
  const got = await p.evaluate(() =>
    Object.fromEntries(
      window.rumb.app.layer().collection.features.map((f) => [
        f.properties.GEOID,
        [f.properties.near_pharmacies_2010, f.properties.in_pharmacies_2010, f.properties.acc_pharmacies_2010],
      ]),
    ),
  );
  const off = ref.ids.filter((id, i) => {
    const [near, count, ratio] = got[id];
    return (
      Math.abs(near - ref.pharmacies.nearest[i]) > 1e-6 ||
      count !== ref.pharmacies.count[i] ||
      Math.abs(ratio - ref.pharmacies.ratio[i]) > 1e-6 * Math.max(1, ref.pharmacies.ratio[i])
    );
  });
  expect(!off.length, "access differs for " + off.slice(0, 5).join(", "));
  // The access fields travel in a share link.
  await p.evaluate(() => window.rumb.runCommand("share"));
  await p.locator("#share-link").waitFor();
  const url = await p.inputValue("#share-link");
  await p.context().close();
  const q = await openPage();
  await q.goto(url.replace(/^https?:\/\/[^/]+/, origin));
  await ready(q);
  await waitText("#legend", "access (E2SFCA", q);
  await q.waitForFunction(arcs);
  expect((await q.evaluate(arcs)) === 48157, "shared access links " + (await q.evaluate(arcs)));
  await q.context().close();
});

await check("points", async () => {
  const ref = JSON.parse(await readFile("tests/models-reference.json", "utf8")).points.health;
  const p = await openPage();
  await p.keyboard.press("n");
  await pickLibrary(p, "public_health_departments_2010");
  await waitText("#toast", "Added Public health departments", p);
  await p.selectOption("#method", "points");
  await p.waitForSelector("#point-weight");
  await p.click("#analyze");
  // About one department per county: more even than random, as R's formula finds.
  await waitText("#inspect-panel", "Nearest neighbor ratio" + ref.ann.ratio.toFixed(3) + ": dispersed", p);
  expect((await p.locator("#inspect-panel svg.chart").count()) === 1, "Ripley's L chart");
  await p.waitForFunction(() => window.rumb.map.querySourceFeatures("analysis").length >= 2);
  // A density surface becomes a layer of its own.
  await p.click("#density-tool");
  await waitText("#density-note", "Auto bandwidth for 90 points", p);
  await p.click("#density-go");
  await waitText("#toast", "Added Density of public health departments", p);
  await waitText("#legend", "per sq mi (quartic kernel", p);
  const cells = await p.evaluate(() => window.rumb.app.layer().collection.features.length);
  expect(cells > 1000, "density cells " + cells);
  // The surface travels in a share link as its spec and is rebuilt.
  await p.evaluate(() => window.rumb.runCommand("share"));
  await p.locator("#share-link").waitFor();
  const url = await p.inputValue("#share-link");
  await p.context().close();
  const q = await openPage();
  await q.goto(url.replace(/^https?:\/\/[^/]+/, origin));
  await ready(q);
  await waitText("#toast", "Opened a shared map", q);
  const rebuilt = await q.evaluate(() => window.rumb.state.layers.find((l) => l.generated)?.collection.features.length);
  expect(rebuilt === cells, "rebuilt cells " + rebuilt);
  await q.context().close();
});

// Point layers drawn by deck.gl: hexagon bins (flat and 3D), their popup,
// tilt, the PNG, a share link, and a heatmap.
await check("hexbin", async () => {
  const p = await openPage();
  await p.keyboard.press("n");
  await pickLibrary(p, "places_of_worship_2020");
  await waitText("#toast", "Added Places of worship", p);
  const canvas = () => p.evaluate(() => window.rumb.map.getCanvas().toDataURL("image/png"));
  const changed = (a, b) =>
    p.evaluate(
      async ([a, b]) => {
        const load = (u) => new Promise((r) => { const i = new Image(); i.onload = () => r(i); i.src = u; });
        const [x, y] = await Promise.all([load(a), load(b)]);
        const c = new OffscreenCanvas(x.width, x.height), g = c.getContext("2d");
        g.drawImage(x, 0, 0);
        const da = g.getImageData(0, 0, x.width, x.height).data;
        g.drawImage(y, 0, 0);
        const db = g.getImageData(0, 0, x.width, x.height).data;
        let n = 0;
        for (let i = 0; i < da.length; i += 4) if (Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2]) > 30) n++;
        return n / (da.length / 4);
      },
      [a, b],
    );
  await p.waitForFunction(() => window.rumb.map.loaded());
  const before = await canvas();
  await p.evaluate(() => (document.querySelector("#look").open = true));
  await p.selectOption("#look-render", "hexbin");
  await waitText("#legend", "Points per hexagon", p);
  await waitText("#legend", "416 hexagons, 5 mi center to corner", p);
  await p.evaluate(() => window.rumb.app.atlas.deckReady());
  expect(
    await p.evaluate(() => performance.getEntriesByType("resource").some((e) => /vendor\/deck-.*\/deck\.js/.test(e.name))),
    "deck.gl loaded from its vendor folder",
  );
  expect(!(await p.evaluate(() => window.rumb.map.getLayer("lyr-places_of_worship_2020-point"))), "points hidden under hexagons");
  await p.waitForFunction(() => window.rumb.map.loaded());
  // The map canvas (which the PNG export and the report read) has deck's pixels.
  const share = await changed(before, await canvas());
  expect(share > 0.05, "hexagons drawn into the map canvas: " + (share * 100).toFixed(1) + "% of pixels changed");
  // Jackson's hexagon holds 89 places; its popup lists them and zooms to them.
  const at = await p.evaluate(() => {
    const q = window.rumb.map.project([-90.18, 32.3]),
      r = window.rumb.map.getCanvas().getBoundingClientRect();
    return { x: q.x + r.x, y: q.y + r.y };
  });
  await p.mouse.click(at.x, at.y);
  await waitText("[data-bin]", "89 points", p);
  await waitText("[data-bin]", "and 83 more", p);
  const zoom = await p.evaluate(() => window.rumb.map.getZoom());
  await p.click("[data-bin] button");
  await p.waitForFunction((z) => window.rumb.map.getZoom() > z + 1, zoom);
  await p.keyboard.press("0");
  // 3D columns tilt the map; V toggles it; without columns it lies flat.
  await p.check("#look-extrude");
  await p.waitForFunction(() => window.rumb.map.getPitch() === 45);
  expect(await p.isVisible("#tilt"), "tilt button shown with 3D columns");
  await p.keyboard.press("v");
  await p.waitForFunction(() => window.rumb.map.getPitch() === 0);
  await p.keyboard.press("v");
  await p.waitForFunction(() => window.rumb.map.getPitch() === 45);
  // The look travels in a share link.
  await p.evaluate(() => window.rumb.runCommand("share"));
  await p.locator("#share-link").waitFor();
  const url = await p.inputValue("#share-link");
  await p.keyboard.press("Escape");
  await p.uncheck("#look-extrude");
  await p.waitForFunction(() => window.rumb.map.getPitch() === 0);
  expect(!(await p.isVisible("#tilt")), "tilt button hidden without 3D columns");
  // A heatmap instead: its own legend, no pickable objects.
  await p.selectOption("#look-render", "heatmap");
  await waitText("#legend", "Point density, relative to the view", p);
  await waitText("#legend", "A screen heatmap of 2,067 points", p);
  await p.selectOption("#look-render", "points");
  await p.waitForFunction(() => !!window.rumb.map.getLayer("lyr-places_of_worship_2020-point"));
  const q = await openPage();
  await q.goto(url.replace(/^https?:\/\/[^/]+/, origin));
  await ready(q);
  await waitText("#toast", "Opened a shared map", q);
  await waitText("#legend", "Points per hexagon", q);
  const look = await q.evaluate(() => window.rumb.state.stack.find((e) => e.id === "places_of_worship_2020")?.style);
  expect(look?.render === "hexbin" && look.extrude === true, "shared look " + JSON.stringify(look));
  await q.waitForFunction(() => window.rumb.map.getPitch() === 45);
  await p.context().close();
  await q.context().close();
});

// The active weights as lines on the map (deck.gl), redrawn when they change.
await check("links", async () => {
  const p = await openPage();
  await p.keyboard.press("a");
  await p.check("#show-links");
  await waitText("#links-note", "2,594 links between 2020 centers of population", p);
  await p.evaluate(() => window.rumb.app.atlas.deckReady());
  await p.selectOption("#rule", "knn");
  await waitText("#links-note", "3,374 links", p);
  await p.uncheck("#show-links");
  await p.waitForSelector("#links-note", { state: "hidden" });
  await p.context().close();
});

await check("flows-od", async () => {
  const p = await openPage();
  // Three flows between tracts, one row whose origin is no tract, one from a tract to itself.
  const rows = [[ids[0], ids[100], 50], [ids[1], ids[200], 10], [ids[2], ids[300], 5], ["99999999999", ids[3], 7], [ids[4], ids[4], 9]];
  await p.setInputFiles("#file-picker", {
    name: "commutes.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("origin,destination,trips\n" + rows.map((r) => r.join(",")).join("\n")),
  });
  await waitText("#toast", "Imported 1 table", p);
  await waitText("#work-content", "Table preview", p);
  await toMap(p);
  await p.click("#flows-tool");
  await p.waitForSelector("dialog[open] #flows-go");
  expect((await p.inputValue("#flows-from")) === "origin" && (await p.inputValue("#flows-to")) === "destination", "origin and destination guessed");
  expect((await p.inputValue("#flows-value")) === "trips", "value column guessed");
  await p.click("#flows-go");
  await waitText("#toast", "Added 3 flows (1 could not be placed; 1 start and end in the same place).", p);
  await waitText("#map-title", "Flows: commutes", p);
  await waitText("#map-subtitle", "3 flows · from the imported table commutes", p);
  const style = await p.evaluate(() => window.rumb.state.stack.find((e) => e.id === "flows_commutes")?.style);
  expect(style?.render === "arcs", "flows drawn as arcs");
  expect((await p.inputValue("#look-render")) === "arcs", "the look shows arcs");
  await p.evaluate(() => window.rumb.app.atlas.deckReady());
  // A click on the widest arc selects its flow. Arcs bend on the ground, so look across its chord's middle.
  const found = await p.waitForFunction(() => {
    const f = window.rumb.app.layer().collection.features[0],
      [a, b] = f.geometry.coordinates,
      map = window.rumb.map,
      p0 = map.project(a),
      p1 = map.project(b),
      r = map.getCanvas().getBoundingClientRect();
    const mx = (p0.x + p1.x) / 2,
      my = (p0.y + p1.y) / 2,
      nx = p0.y - p1.y,
      ny = p1.x - p0.x;
    // Whole pixels, as a click reports them; the middle of the run that hits the arc.
    const on = [];
    for (let t = -0.4; t <= 0.4; t += 0.002) {
      const pt = { x: Math.round(mx + nx * t), y: Math.round(my + ny * t) };
      if (window.rumb.app.atlas.deckAt(pt)?.object?.id === "f0") on.push(pt);
    }
    const pt = on[on.length >> 1];
    return pt ? { x: r.left + pt.x, y: r.top + pt.y } : null;
  });
  const arc = await found.jsonValue();
  await p.mouse.click(arc.x, arc.y);
  await p.waitForFunction(() => window.rumb.state.selected === "f0");
  await waitText("#inspect-panel", ids[0] + " → " + ids[100], p);
  // Back to plain lines, and MapLibre draws them.
  await p.evaluate(() => (document.querySelector("#look").open = true));
  await p.selectOption("#look-render", "lines");
  await p.waitForFunction(() => window.rumb.map.querySourceFeatures("lyr-flows_commutes").length > 0);
  await p.context().close();
});

await check("identity", async () => {
  const p = await openPage();
  const ids = ["lyr-tracts-fill", "lyr-tracts-outline", "anchor-areas", "anchor-points", "anchor-labels", "sel-line"];
  const has = await p.evaluate(
    (list) => list.every((id) => window.rumb.map.getLayer(id)) && !window.rumb.map.getLayer("areas"),
    ids,
  );
  expect(has, "stacked map layers missing");
  // A click picks the feature under the cursor through its layer.
  const box = await p.locator("#map").boundingBox();
  await p.mouse.click(box.x + box.width * 0.62, box.y + box.height * 0.55);
  await p.locator("#inspect-panel:not([hidden])").waitFor();
  const selected = await p.evaluate(() => window.rumb.state.selected);
  expect(/^28\d{9}$/.test(selected || ""), "a click did not select a tract");
  await p.waitForFunction(() => window.rumb.map.querySourceFeatures("selection").length > 0);
  await p.context().close();
});

await check("join", async () => {
  await page.setInputFiles("#file-picker", {
    name: "measures.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      "GEOID,service_rate\n" + ids.map((id, i) => id + "," + (i % 12)).join("\n"),
    ),
  });
  await waitText("#work-content", "Table preview");
  await page.click("#check-join");
  await waitText("#join-result", "878 matched");
  await page.click("#join-map");
  await waitText("#map-title", "measures by tract");
  expect((await page.inputValue("#measure")) === "service_rate", "joined measure not chosen");
  await page.click("#analyze");
  await waitText("#inspect-panel", "Global Moran");
  await page.click("#find-feature");
  await page.fill("#find-term", ids[0]);
  await page.locator("#find-results button").first().click();
  savedProject = await download("#save-project");
  expect(/\.rumb$/.test(lastDownloadName), `project saved as ${lastDownloadName}`);
});

await check("restore", async () => {
  if (!savedProject) return "skip";
  const p = await openPage({ width: 1280, height: 850 });
  await restore(p, savedProject, "measures.rumb");
  await waitText("#map-title", "measures by tract", p);
  await waitText("#inspect-panel", "Global Moran", p);
  await waitText("#inspect-panel", ids[0], p);
  expect((await p.inputValue("#measure")) === "service_rate", "restored measure");
  await openPanel(p, "sql");
  await p.fill("#sql-input", "SELECT count(*) AS total FROM measures");
  await p.click("#run-query");
  await waitText("#query-grid", "878", p);
  const csv = (await download("#export-query", p)).toString("utf8");
  expect(/total\r?\n878/.test(csv), "restored query CSV");
  await toMap(p);
  await p.click('[data-layer="tracts"]');
  await waitText("#inspect-panel", "0.2846", p);
  await p.selectOption("#study", "county:Adams County");
  await p.selectOption("#measure", "child_poverty_pct");
  await p.click("#inference summary");
  await p.check("#fdr");
  await p.click("#analyze");
  await waitText("#inspect-panel", "FDR-adjusted q", p);
  await waitText("#inspect-panel", "Adams County", p);
  await p.context().close();
});

await check("points", async () => {
  await page.setInputFiles("#file-picker", {
    name: "sites.geojson",
    mimeType: "application/geo+json",
    buffer: Buffer.from(
      JSON.stringify({
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            properties: { name: "Jackson site" },
            geometry: { type: "Point", coordinates: [-90.18, 32.3] },
          },
        ],
      }),
    ),
  });
  await waitText("#work-content", "Table preview");
  await page.click("#count-source");
  await page.click("#run-query");
  await waitText("#query-grid", "point_count");
  await page.click("#map-query");
  await waitText("#map-title", "Query result");
  expect((await page.inputValue("#measure")) === "point_count", "point count measure");
});

// Import fixtures (scripts/make-fixtures.R): Mississippi counties and fire stations.
const fixture = (name) => path.join(import.meta.dirname, "../fixtures", name);
// Every coordinate of a layer, checked to lie in Mississippi.
const inMississippi = (p, name) =>
  p.evaluate((name) => {
    const l = window.rumb.state.stack.map((e) => window.rumb.app.layerById(e.id)).find((x) => x.name === name);
    const out = [];
    const walk = (c) => (typeof c[0] === "number" ? out.push(c) : c.forEach(walk));
    for (const f of l?.collection.features || []) walk(f.geometry.coordinates);
    return out.length > 0 && out.every(([x, y]) => x > -92 && x < -88 && y > 30 && y < 35.1);
  }, name);

let importedProject = null;
await check("import-formats", async () => {
  const p = await openPage();
  const layers = () =>
    p.evaluate(() =>
      window.rumb.state.stack.map((e) => {
        const l = window.rumb.app.layerById(e.id);
        return l.name + ":" + l.collection.features.length + ":" + (l.source || "");
      }),
    );
  // A GeoPackage with two layers: both are offered, ticked, and imported.
  await p.setInputFiles("#file-picker", fixture("ms.gpkg"));
  await p.locator("#import-layers").waitFor();
  expect((await p.locator("#import-layers input:checked").count()) === 2, "GeoPackage layers offered");
  await p.click("#import-layers-go");
  await waitText("#toast", "Imported 2 tables, 2 on the map", p);
  // Five files at once: a zipped Shapefile, a KMZ, a GPX (its empty layers
  // are not offered), an Excel workbook and FlatGeobuf.
  await p.setInputFiles("#file-picker", ["counties_shp.zip", "stations.kmz", "route.gpx", "stations.xlsx", "counties.fgb"].map(fixture));
  await p.locator("#import-layers").waitFor();
  const offered = await p.locator("#import-layers li").allTextContents();
  expect(offered.length === 3 && /^waypoints/.test(offered[0]) && /^track_points/.test(offered[2]), "GPX layers " + offered);
  await p.uncheck("#import-layer-2");
  await p.click("#import-layers-go");
  await waitText("#toast", "Imported 6 tables, 6 on the map", p);
  const got = await layers();
  for (const want of ["counties:12:GeoPackage", "stations:25:GeoPackage", "counties:12:Shapefile", "stations:25:KML", "waypoints:25:GPX", "tracks:1:GPX", "stations:25:Excel workbook", "counties:12:FlatGeobuf"])
    expect(got.includes(want), "missing " + want + " in " + got);
  // Mississippi TM (the GeoPackage) and State Plane feet (the Shapefile) both land in Mississippi.
  expect((await inMississippi(p, "counties")) && (await inMississippi(p, "stations")), "reprojected layers off the map");
  // Points without a field worth coloring by start in one color.
  await p.click('[data-layer]:has-text("waypoints")');
  expect((await p.inputValue("#measure")) === "", "waypoints colored by " + (await p.inputValue("#measure")));
  // Source says where a layer came from.
  const shp = await p.evaluate(() => window.rumb.state.stack.find((e) => window.rumb.app.layerById(e.id).source === "Shapefile").id);
  await p.click(`[data-layer="${shp}"]`);
  await p.evaluate(() => window.rumb.reveal("#source-info"));
  await waitText("#source-info", /counties\.shp and \d sidecar files/, p);
  await waitText("#source-info", "Imported file (Shapefile)", p);
  // Imports travel in a project with their sidecars and choices.
  importedProject = await download("#save-project", p);
  await p.context().close();
});

await check("import-restore", async () => {
  if (!importedProject) return "skip";
  const p = await openPage();
  await restore(p, importedProject, "imports.rumb");
  const n = await p.evaluate(() => window.rumb.state.stack.length);
  expect(n === 9, n + " layers after restore");
  await openPanel(p, "sql");
  await p.fill("#sql-input", "SELECT (SELECT count(*) FROM ms_stations) + (SELECT count(*) FROM counties) * 100 + (SELECT count(*) FROM route_tracks) * 10000 AS n");
  await p.click("#run-query");
  await waitText("#query-grid", "11225", p);
  await p.context().close();
});

await check("import-crs-prompt", async () => {
  const p = await openPage();
  // A Shapefile without its .prj: rumb asks, and checks the answer.
  await p.setInputFiles("#file-picker", ["noprj.shp", "noprj.shx", "noprj.dbf"].map(fixture));
  await p.locator("#crs-search").waitFor();
  await p.fill("#crs-search", "4326");
  await p.keyboard.press("Enter");
  await waitText("#crs-error", "land off the map", p);
  await p.fill("#crs-search", "mississippi east");
  await p.click('[data-crs="EPSG:2254"]');
  await waitText("#map-title", "noprj", p);
  expect(await inMississippi(p, "noprj"), "noprj not in Mississippi");
  // Projected x and y in a CSV.
  await p.setInputFiles("#file-picker", fixture("stations_xy.csv"));
  await waitText(".import-crs", "not longitude and latitude", p);
  await p.fill("#crs-search", "3814");
  await p.keyboard.press("Enter");
  await waitText("#map-title", "stations_xy", p);
  expect(await inMississippi(p, "stations_xy"), "stations_xy not in Mississippi");
  await p.evaluate(() => window.rumb.reveal("#source-info"));
  await waitText("#source-info", "EPSG:3814, reprojected on import", p);
  // A Shapefile alone names the files it needs.
  await p.setInputFiles("#file-picker", fixture("noprj.shp"));
  await waitText("#toast", "noprj.shp needs noprj.shx and noprj.dbf", p);
  await shot("import-crs", p);
  await p.context().close();
});

await check("export-formats", async () => {
  const p = await openPage();
  // One file in, and the import finished (each toast reads the same).
  const imported = async (file) => {
    const n = await p.evaluate(() => window.rumb.state.stack.length);
    await p.setInputFiles("#file-picker", file);
    await p.waitForFunction((n) => window.rumb.state.stack.length === n + 1 && !window.rumb.app.busy(), n);
  };
  await imported(fixture("counties.fgb"));
  // The current layer, its feature count and whether every coordinate is in Mississippi.
  const current = () =>
    p.evaluate(() => {
      const l = window.rumb.app.layerById(window.rumb.state.active);
      const out = [];
      const walk = (c) => (typeof c[0] === "number" ? out.push(c) : c.forEach(walk));
      for (const f of l.collection.features) walk(f.geometry.coordinates);
      return { name: l.name, source: l.source, n: l.collection.features.length, ok: out.length > 0 && out.every(([x, y]) => x > -92 && x < -88 && y > 30 && y < 35.1) };
    });
  const exported = async (format, crs) => {
    await p.keyboard.press("w");
    await p.locator("#export-go").waitFor();
    await p.selectOption("#export-format", format);
    if (crs) await p.selectOption("#export-crs", crs);
    return download("#export-go", p);
  };
  // Each file goes out in a projected system and comes back where it was;
  // each export is of the layer the previous one brought back.
  const runs = [
    ["gpkg", "EPSG:3814", "rt_gpkg.gpkg", "GeoPackage"],
    ["shp", "EPSG:2254", "rt_shp.zip", "Shapefile"],
    ["fgb", "EPSG:5070", "rt_fgb.fgb", "FlatGeobuf"],
    ["kml", null, "rt_kml.kml", "KML"],
  ];
  for (const [format, crs, name, source] of runs) {
    const from = (await current()).name;
    const bytes = await exported(format, crs);
    expect(lastDownloadName.startsWith(from + "."), format + " named " + lastDownloadName);
    await imported({ name, mimeType: "application/octet-stream", buffer: bytes });
    const got = await current();
    expect(got.n === 12 && got.source === source && got.ok, format + " round trip " + JSON.stringify(got));
  }
  // KML is always longitude and latitude.
  await p.keyboard.press("w");
  await p.selectOption("#export-format", "kml");
  expect(await p.isDisabled("#export-crs"), "KML offers a coordinate system");
  await p.click("#dialog .dialog-close");
  // CSV of points in a projected system: x and y in feet.
  await imported(fixture("stations.xlsx"));
  const csv = csvRows(await exported("csv", "EPSG:2254"));
  expect(csv.length === 25 && csv.every((r) => Math.abs(Number(r.x)) > 1000 && Number(r.y) > 1000 && !("lon" in r)), "CSV x and y " + JSON.stringify(csv[0]));
  await p.context().close();
});

// Autosave (core/autosave.js): started after the first map; save() writes now.
const autosaved = (p) => p.waitForFunction(() => window.rumb.app.autosave).then(() => p.evaluate(() => window.rumb.app.autosave.save()));
const stackIds = (p) => p.evaluate(() => window.rumb.state.stack.map((e) => e.id));
const addLibrary = async (p, id) => {
  await p.keyboard.press("n");
  await pickLibrary(p, id);
  await p.waitForFunction((id) => window.rumb.state.stack.some((e) => e.id === id), id);
};

await check("autosave-reload", async () => {
  const p = await openPage();
  await addLibrary(p, "fire_stations_2020");
  await p.setInputFiles("#file-picker", fixture("stations.xlsx"));
  await p.waitForFunction(() => window.rumb.state.stack.length === 3 && !window.rumb.app.busy());
  await p.evaluate(() => window.rumb.app.store.set({ palette: "Ember" }));
  await autosaved(p);
  await p.reload();
  await ready(p);
  await waitText("#toast", "Reopened Untitled", p);
  const ids = await stackIds(p);
  expect(ids.length === 3 && ids.includes("fire_stations_2020"), "stack after reload " + ids);
  const back = await p.evaluate(() => ({
    palette: window.rumb.state.palette,
    inputs: window.rumb.app.ws.inputs.size,
    stations: window.rumb.state.layers.find((l) => l.name === "stations")?.collection.features.length,
  }));
  expect(back.inputs === 1 && back.stations === 25, "imports after reload " + JSON.stringify(back));
  // The imported file is back in the SQL engine, not only on the map.
  await openPanel(p, "sql");
  await p.fill("#sql-input", "SELECT count(*) * 7 AS n FROM stations");
  await p.click("#run-query");
  await waitText("#query-grid", "175", p);
  // Project ▸ Projects on this device lists it as the open one.
  await p.keyboard.press("Escape");
  await p.evaluate(() => window.rumb.app.runCommand("projects"));
  await p.locator("#projects-list li.open").waitFor();
  expect((await p.locator("#projects-list li").count()) === 1, "one project");
  await shot("projects", p);
  await p.context().close();
});

await check("undo-redo", async () => {
  const p = await openPage();
  await p.waitForFunction(() => window.rumb.app.autosave);
  await addLibrary(p, "fire_stations_2020");
  await p.locator("#map").click({ position: { x: 5, y: 5 } }).catch(() => {});
  // Edit ▸ Undo names the step.
  await p.waitForTimeout(600);
  await p.click('.menubar-item[data-menu="edit"]');
  await waitText('.menu-item[data-command="undo"]', "Undo add Fire stations", p);
  await p.keyboard.press("Escape");
  await p.keyboard.press("ControlOrMeta+z");
  await p.waitForFunction(() => !window.rumb.state.stack.some((e) => e.id === "fire_stations_2020"));
  await waitText("#toast", "Undid add Fire stations", p);
  await p.keyboard.press("ControlOrMeta+Shift+z");
  await p.waitForFunction(() => window.rumb.state.stack.some((e) => e.id === "fire_stations_2020"));
  // A style change, then undo it: the layer stays.
  await p.evaluate(() => window.rumb.app.store.set({ palette: "Ember" }));
  await p.waitForTimeout(600);
  await p.keyboard.press("ControlOrMeta+z");
  await p.waitForFunction(() => window.rumb.state.palette === "Lagoon");
  expect((await stackIds(p)).includes("fire_stations_2020"), "undoing the palette removed the layer");
  // In a text box, the keys stay the text box's.
  await openPanel(p, "sql");
  await p.fill("#sql-input", "SELECT 1");
  await p.focus("#sql-input");
  await p.keyboard.press("ControlOrMeta+z");
  await p.waitForTimeout(300);
  expect((await p.evaluate(() => window.rumb.state.palette)) === "Lagoon", "undo ran from a text box");
  await p.context().close();
});

await check("version-restore", async () => {
  const p = await openPage();
  await addLibrary(p, "fire_stations_2020");
  await autosaved(p);
  await p.evaluate(() => window.rumb.app.store.set({ palette: "Ember" }));
  await autosaved(p);
  // Adding a layer keeps a version of the project before it.
  await addLibrary(p, "law_enforcement_2017");
  await autosaved(p);
  await p.evaluate(() => window.rumb.app.runCommand("versions"));
  await p.locator("#versions-list").waitFor();
  const labels = await p.locator("#versions-list li").allTextContents();
  expect(labels.length === 2 && /Before: add Law enforcement/i.test(labels[0]), "versions " + labels);
  await p.locator("#versions-list li").first().locator("[data-version-restore]").click();
  await p.waitForFunction(() => !window.rumb.state.stack.some((e) => e.id === "law_enforcement_2017") && !window.rumb.app.busy());
  expect((await stackIds(p)).includes("fire_stations_2020"), "restored version lost Fire stations");
  expect((await p.evaluate(() => window.rumb.state.palette)) === "Ember", "restored version lost its palette");
  // What was there before the restore is a version too.
  await p.evaluate(() => window.rumb.app.runCommand("versions"));
  await waitText("#versions-list", "Before restoring a version", p);
  await p.context().close();
});

await check("two-windows", async () => {
  const one = await openPage();
  await addLibrary(one, "fire_stations_2020");
  await autosaved(one);
  // A second window on the same project reopens it.
  const two = await one.context().newPage();
  watchErrors(two);
  await two.goto(base);
  await ready(two);
  await waitText("#toast", "Reopened", two);
  // The first window changes it; the second, behind, keeps its work as a copy.
  await addLibrary(one, "law_enforcement_2017");
  await autosaved(one);
  await two.evaluate(() => window.rumb.app.store.set({ palette: "Ember" }));
  await autosaved(two);
  await waitText("#toast", "saved as “Untitled", two);
  const names = await two.evaluate(async () => (await window.rumb.app.autosave.store.list()).map((p) => p.name));
  expect(names.length === 2 && names.some((n) => n.endsWith("(copy)")), "projects " + names);
  // The first window's project still has its layers.
  const first = await one.evaluate(async () => {
    const a = window.rumb.app.autosave;
    return (await a.store.get(a.project.id)).head.state.stack.map((e) => e.id);
  });
  expect(first.includes("law_enforcement_2017"), "first window's project overwritten " + first);
  await one.context().close();
});

await check("mobile", async () => {
  const p = await openPage({ width: 390, height: 844 });
  // One panel at a time, picked along the foot.
  await p.click('[data-switch="layers"]');
  await p.locator("#sec-layers").waitFor();
  expect(!(await p.locator("#map").isVisible()), "the map stayed up behind the Layers panel");
  await p.click('[data-layer="tracts"]');
  await p.click('[data-switch="map"]');
  await p.locator("#map").waitFor();
  await p.waitForTimeout(400);
  expect(await noOverflow(p), "page wider than a 390px phone");
  await shot("mobile", p);
  await p.context().close();
});

await check("layers", async () => {
  const p = await openPage();
  await p.click("#add-layer");
  await pickLibrary(p, "fire_stations_2020");
  await waitText("#toast", /Added Fire stations/, p);
  await p.keyboard.press("n");
  await pickLibrary(p, "chr_counties_2025");
  await waitText("#toast", /Added County Health Rankings/, p);
  const ids = () => p.evaluate(() => window.rumb.state.stack.map((e) => e.id + (e.visible ? "" : ":hidden")).join());
  expect((await ids()) === "tracts,fire_stations_2020,chr_counties_2025", "stack " + (await ids()));
  // The newest layer is the focus, so its measures fill the style panel.
  expect((await p.inputValue("#measure")) === "v085_rawvalue", "County Health Rankings lead measure");
  await waitText("#legend", "Uninsured", p);
  // Areas draw below the roads and points above them, whatever the stack order.
  const bands = await p.evaluate(() => {
    const order = window.rumb.map.getStyle().layers.map((l) => l.id);
    return ["lyr-tracts-fill", "lyr-chr_counties_2025-fill", "roads-primary", "lyr-fire_stations_2020-point"].map((id) =>
      order.indexOf(id),
    );
  });
  expect(bands.every((v, i) => v >= 0 && (i === 0 || v > bands[i - 1])), "layer bands " + bands);
  await p.focus('[data-layer="chr_counties_2025"]');
  await p.keyboard.press("Alt+ArrowDown");
  await p.focus('[data-layer="chr_counties_2025"]');
  await p.keyboard.press("Alt+ArrowDown");
  await p.click('[data-row="fire_stations_2020"] .eye');
  expect((await ids()) === "chr_counties_2025,tracts,fire_stations_2020:hidden", "moved and hidden " + (await ids()));
  expect(
    (await p.evaluate(() => window.rumb.map.getLayoutProperty("lyr-fire_stations_2020-point", "visibility"))) === "none",
    "hidden layer still drawn",
  );
  // The tracts keep their statistics with other layers on the map.
  await p.click('[data-layer="tracts"]');
  expect((await p.inputValue("#measure")) === "poverty_pct", "tract measure restored");
  await p.click("#analyze");
  await waitText("#inspect-panel", "0.2768", p);
  await openPanel(p, "compare");
  await waitText("#cmp-count", "870 of 878 areas ranked", p);
  await toMap(p);
  // A project keeps the stack and carries the library layers' files.
  const saved = await download("#save-project", p);
  const q = await openPage();
  const fetched = [];
  q.on("request", (r) => fetched.push(r.url()));
  await restore(q, saved, "stack.rumb");
  const back = await q.evaluate(() => window.rumb.state.stack.map((e) => e.id + (e.visible ? "" : ":hidden")).join());
  expect(back === "chr_counties_2025,tracts,fire_stations_2020:hidden", "restored stack " + back);
  await q.click('[data-layer="chr_counties_2025"]');
  await waitText("#legend", "Uninsured", q);
  expect(!fetched.some((u) => /chr_counties_2025\.geojson|fire_stations_2020\.geojson/.test(u)), "layer files fetched again");
  await shot("layers", q);
  await p.context().close();
  await q.context().close();
});

await check("symbology", async () => {
  const p = await openPage();
  const add = async (id, name) => {
    await p.keyboard.press("n");
    await pickLibrary(p, id);
    await waitText("#toast", "Added " + name, p);
  };
  await add("law_enforcement_2017", "Law enforcement sites");
  // Color by category: the catalog's type field comes first.
  await symbolize(p, "categorized", "category:type");
  await waitText("#legend", "Police station", p);
  // Shape, size and labels rebuild the layer as symbols.
  await p.click("#look summary");
  await p.selectOption("#look-shape", "triangle");
  await p.locator("#look-size").fill("9");
  await p.locator("#look-size").dispatchEvent("change");
  await p.selectOption("#look-label", "name");
  const built = await p.evaluate(() => {
    const m = window.rumb.map;
    return [
      m.getLayer("lyr-law_enforcement_2017-shape")?.type,
      m.getLayoutProperty("lyr-law_enforcement_2017-shape", "icon-image"),
      m.getLayoutProperty("lyr-law_enforcement_2017-shape", "icon-size"),
      !!m.getLayer("lyr-law_enforcement_2017-label"),
    ].join();
  });
  expect(built === "symbol,rumb-shape-triangle,1.125,true", "shape and labels " + built);
  // Fire stations go on top; then the tracts take the focus back.
  await add("fire_stations_2020", "Fire stations");
  await p.click('[data-layer="tracts"]');
  await waitText("#legend .legend-others", "Fire stations", p);
  await waitText("#legend .legend-others", "Law enforcement sites", p);
  // A click on a fire station (not the focus) opens its popup; it can take the focus.
  const station = await p.evaluate(() => {
    const f = window.rumb.app.layerById("fire_stations_2020").collection.features[0];
    window.rumb.map.jumpTo({ center: f.geometry.coordinates, zoom: 13 });
    return f.properties.name;
  });
  await p.waitForTimeout(600);
  const box = await p.locator("#map").boundingBox();
  await p.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await waitText(".map-popup", station, p);
  await p.click(".map-popup button");
  await p.waitForFunction(() => window.rumb.state.active === "fire_stations_2020" && window.rumb.state.selected === "1");
  await waitText("#inspect-panel", station, p);
  // The PNG lists the other shown layers.
  const png = await download("#export-map", p);
  expect(png.length > 10000, "map image");
  await shot("symbology", p);
  await p.context().close();
});

await check("layer-tree", async () => {
  const p = await openPage();
  const add = async (id, name) => {
    await p.keyboard.press("n");
    await pickLibrary(p, id);
    await waitText("#toast", "Added " + name, p);
  };
  await add("fire_stations_2020", "Fire stations");
  await add("chr_counties_2025", "County Health Rankings");
  const tree = () =>
    p.evaluate(() => window.rumb.state.stack.map((e) => e.id + (e.group ? "@" + e.group : "") + (e.visible ? "" : ":hidden")).join(" "));
  // Each row shows its legend; the classed layer lists its classes.
  await waitText('[data-legend-for="chr_counties_2025"]', "Uninsured", p);
  expect((await p.locator('[data-legend-for="tracts"] .row-legend-item').count()) === 5, "tract legend classes");
  // A new group; drag the fire stations into it (HTML drag and drop, as a mouse does).
  await p.click("#add-group");
  const drag = (from, to, where) =>
    p.evaluate(
      ([from, to, where]) => {
        const src = document.querySelector(from),
          dst = document.querySelector(to);
        const dt = new DataTransfer();
        src.dispatchEvent(new DragEvent("dragstart", { dataTransfer: dt, bubbles: true }));
        const r = dst.getBoundingClientRect();
        const y = where === "above" ? r.top + 2 : r.bottom - 2;
        dst.dispatchEvent(new DragEvent("dragover", { dataTransfer: dt, bubbles: true, cancelable: true, clientY: y }));
        dst.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true, clientY: y }));
        src.dispatchEvent(new DragEvent("dragend", { dataTransfer: dt, bubbles: true }));
      },
      [from, to, where],
    );
  await drag('[data-row="fire_stations_2020"]', "[data-group] .group-row", "below");
  await p.waitForFunction(() => window.rumb.state.stack.some((e) => e.group));
  expect((await tree()) === "tracts chr_counties_2025 fire_stations_2020@g1", "dragged into the group: " + (await tree()));
  // Then the tracts above the counties, out of any group.
  await drag('[data-row="tracts"]', '[data-row="chr_counties_2025"]', "above");
  expect((await tree()) === "chr_counties_2025 tracts fire_stations_2020@g1", "dragged above: " + (await tree()));
  // Hiding the group hides its layers on the map; the layer's own box stays on.
  await p.click("[data-group] .group-row .eye");
  const shown = () => p.evaluate(() => window.rumb.map.getLayoutProperty("lyr-fire_stations_2020-point", "visibility"));
  expect((await shown()) === "none", "group hides its layer");
  expect(await p.isChecked('[data-row="fire_stations_2020"] .eye'), "the layer's own box stays checked");
  await p.click("[data-group] .group-row .eye");
  expect((await shown()) === "visible", "group shows its layer again");
  // The current layer can be hidden too.
  await p.click('[data-layer="tracts"]');
  await p.click('[data-row="tracts"] .eye');
  expect((await tree()).includes("tracts:hidden"), "current layer hidden: " + (await tree()));
  await p.click('[data-row="tracts"] .eye');
  // Rename from the context menu, and the feature count.
  await p.click('[data-row="chr_counties_2025"] .layer', { button: "right" });
  await p.click('.menu .menu-item:has-text("Rename")');
  await p.fill(".tree-rename", "Counties");
  await p.keyboard.press("Enter");
  await waitText('[data-row="chr_counties_2025"] .layer strong', "Counties", p);
  await p.click('[data-row="chr_counties_2025"] .row-more');
  await p.click('.menu .menu-item:has-text("Show feature count")');
  await waitText('[data-row="chr_counties_2025"] .layer strong', "Counties [82]", p);
  // F2 renames the group; Alt+arrows move a layer.
  await p.dblclick("[data-group] .group-label");
  await p.fill(".tree-rename", "Services");
  await p.keyboard.press("Enter");
  await waitText("[data-group] .group-name", "Services", p);
  await p.focus('[data-layer="tracts"]');
  await p.keyboard.press("Alt+ArrowDown");
  expect((await tree()) === "tracts chr_counties_2025 fire_stations_2020@g1", "Alt+Down: " + (await tree()));
  // A share link carries the group, its name and the renamed layer.
  await p.evaluate(() => window.rumb.runCommand("share"));
  const link = await p.inputValue("#share-link");
  const q = await openPage();
  await q.goto(link);
  await q.waitForFunction(() => window.rumb?.state?.groups?.length === 1, null, { timeout: 30000 });
  const back = await q.evaluate(() => [window.rumb.state.groups[0].name, window.rumb.state.stack.find((e) => e.id === "chr_counties_2025")?.name].join());
  expect(back === "Services,Counties", "link round trip: " + back);
  await q.context().close();
  await shot("layer-tree", p);
  await p.context().close();
});

// Names are typed in a box outside the row's button, so spaces and clicks stay in the box.
await check("layer-rename", async () => {
  const p = await openPage();
  await addLibrary(p, "fire_stations_2020");
  await p.click('[data-layer="tracts"]');
  await p.click('[data-row="fire_stations_2020"] .layer', { button: "right" });
  await p.click('.menu .menu-item:has-text("Rename")');
  await p.keyboard.type("Fire ho", { delay: 40 });
  // A redraw while typing (a layer finishing its load, say) leaves the box alone.
  await p.evaluate(() => window.rumb.app.renderAll());
  await p.keyboard.type("uses near me", { delay: 40 });
  await p.click(".tree-rename", { timeout: 3000 });
  // Safari's End key scrolls: put the caret at the end by hand.
  await p.evaluate(() => {
    const box = document.querySelector(".tree-rename");
    box.setSelectionRange(box.value.length, box.value.length);
  });
  await p.keyboard.type("!");
  expect((await p.inputValue(".tree-rename")) === "Fire houses near me!", "typed name " + (await p.inputValue(".tree-rename")));
  await p.keyboard.press("Enter");
  await waitText('[data-row="fire_stations_2020"] .layer strong', "Fire houses near me!", p);
  expect(await p.evaluate(() => window.rumb.state.active === "tracts"), "renaming does not change the current layer");
  // Escape keeps the name and brings the row back.
  await p.click('[data-row="fire_stations_2020"] .layer', { button: "right" });
  await p.click('.menu .menu-item:has-text("Rename")');
  await p.keyboard.type("Nope");
  await p.keyboard.press("Escape");
  await waitText('[data-row="fire_stations_2020"] .layer strong', "Fire houses near me!", p);
  // Double-click: a layer's properties, a group's name, as their tooltips say.
  expect((await p.getAttribute('[data-row="fire_stations_2020"] .layer', "title")).includes("double-click for its properties"), "layer tooltip");
  await p.dblclick('[data-row="fire_stations_2020"] .layer');
  await p.locator("#sec-style").waitFor();
  await p.context().close();
});

// End classes with nothing in them, and classes written as ranges.
await check("legend-ranges", async () => {
  const p = await openPage();
  const max = await p.evaluate(() => {
    const { app, state } = window.rumb;
    const values = app.layer().collection.features.map((f) => f.properties[state.measure]).filter(Number.isFinite);
    const top = Math.ceil(Math.max(...values));
    app.store.set({ classification: "manual", breaks: [-5, 20, 25, top + 5], count: 5, legendFormat: { decimals: 1, separator: true, prefix: "", suffix: "" } });
    app.renderAll();
    return top;
  });
  const range = (i) => p.locator(`#class-table [data-class="${i}"] .class-range`);
  await range(4).waitFor();
  await p.waitForFunction((t) => document.querySelector('#class-table [data-class="4"] .class-range')?.textContent.startsWith(t), max + 5 + ".0");
  expect((await range(4).innerText()).trim() === max + 5 + ".0 or more (none)", "empty top class: " + (await range(4).innerText()));
  expect((await range(0).innerText()).trim() === "none below", "empty bottom class: " + (await range(0).innerText()));
  expect((await range(0).locator("input").count()) === 1, "the bottom class keeps its break to edit");
  await revealFor(p, "#format-ranges");
  await p.evaluate(() => (document.querySelector("#format-ranges").closest("details").open = true));
  await p.check("#format-ranges");
  await p.waitForFunction(() => [...document.querySelectorAll("#legend .legend-bar i")].some((x) => x.title === "20.0 to 24.9"));
  const spec = await p.evaluate(() => window.rumb.app.style.legendSpecs(["tracts"])[0].items.map((x) => x.text));
  expect(spec[0] === "Under -5.0" && spec[2] === "20.0 to 24.9" && spec[4] === max + 5 + ".0 or more", "printed legend " + spec);
  await shot("legend-ranges", p);
  await p.context().close();
});

// A layer taken off the map can be deleted from the project, and brought back.
await check("layer-delete", async () => {
  const p = await openPage();
  await openPanel(p, "sql");
  await p.fill("#sql-input", "SELECT * FROM tracts LIMIT 5");
  await p.click("#map-query");
  await toMap(p);
  await waitText("#map-title", "Query result", p);
  const id = await p.evaluate(() => window.rumb.state.active);
  await p.evaluate(() => window.rumb.runCommand("story-add-scene"));
  await p.locator(".story-scene").first().waitFor();
  await p.evaluate((x) => window.rumb.app.removeFromStack(x), id);
  await revealFor(p, `[data-off-map="${id}"]`);
  const row = p.locator(`[data-off-map="${id}"]`);
  const ask = (accept) => new Promise((done) => p.once("dialog", (d) => (done(d.message()), accept ? d.accept() : d.dismiss())));
  const del = async (accept) => {
    const said = ask(accept);
    await row.click({ button: "right" });
    await p.click('.menu .menu-item:has-text("Delete from project")');
    return said;
  };
  const said = await del(false);
  expect(said.includes("Query result") && said.includes("1 scene in the story"), "what uses the layer: " + said);
  expect((await row.count()) === 1, "Cancel keeps the layer");
  await del(true);
  await row.waitFor({ state: "detached" });
  expect(!(await p.evaluate((x) => window.rumb.state.layers.some((l) => l.id === x), id)), "the layer left the project");
  await p.click("#toast button");
  await row.waitFor();
  await p.context().close();
});

// A new project's Data panel lists the new project's tables.
await check("new-project-tables", async () => {
  const p = await openPage();
  await p.setInputFiles("#file-picker", fixture("stations.xlsx"));
  await p.waitForFunction(() => window.rumb.state.stack.length === 2 && !window.rumb.app.busy());
  await openPanel(p, "data");
  await p.locator('#table-list [data-table="stations"]').waitFor();
  await p.evaluate(() => window.rumb.runCommand("new-project"));
  await waitText("#toast", "New project", p);
  await p.waitForFunction(() => !document.querySelector('#table-list [data-table="stations"]'), null, { timeout: 5000 });
  await p.context().close();
});

await check("categorized", async () => {
  const p = await openPage();
  await p.keyboard.press("n");
  await pickLibrary(p, "law_enforcement_2017");
  await waitText("#toast", "Added Law enforcement sites", p);
  // Categorized: Okabe–Ito colors by type.
  await symbolize(p, "categorized", "category:type");
  await waitText("#legend", "Police station", p);
  const okabe = await p.evaluate(() => window.rumb.app.style.drawn("law_enforcement_2017").some((f) => f.properties.__rumb_color === "#e69f00"));
  expect(okabe, "Okabe–Ito category colors");
  // Rule-based: a starter rule and everything else, then edit the rule.
  await symbolize(p, "rules");
  await p.waitForSelector("#rules-editor .rule-row");
  await p.selectOption('[aria-label="Field for rule 1"]', "type");
  await p.selectOption('[aria-label="Test for rule 1"]', "contains");
  await p.fill('[aria-label="Value for rule 1"]', "sheriff");
  await p.press('[aria-label="Value for rule 1"]', "Tab");
  await waitText("#legend", "type contains sheriff", p);
  const counts = await p.evaluate(() => {
    const drawn = window.rumb.app.style.drawn("law_enforcement_2017");
    const sheriff = drawn.filter((f) => /sheriff/i.test(f.properties.type || ""));
    return [sheriff.length, sheriff.every((f) => f.properties.__rumb_class === 0), drawn.filter((f) => f.properties.__rumb_class === 1).length, drawn.length];
  });
  expect(counts[0] > 0 && counts[1] && counts[0] + counts[2] === counts[3], "rule classes " + counts);
  // The row's legend in the Layers panel says the same.
  await waitText('[data-legend-for="law_enforcement_2017"]', "type contains sheriff", p);
  // Fields: an alias renames the field in the rule's legend.
  await p.click("#ptab-fields");
  await p.fill('[data-field="type"] input[type="text"]', "Agency kind");
  await p.press('[data-field="type"] input[type="text"]', "Tab");
  await waitText("#legend", "Agency kind contains sheriff", p);
  // Rendering: a zoom range on every MapLibre layer of the layer.
  await p.click("#ptab-rendering");
  await p.fill("#look-minzoom", "9");
  await p.press("#look-minzoom", "Tab");
  const range = await p.evaluate(() => window.rumb.map.getLayer("lyr-law_enforcement_2017-point")?.minzoom);
  expect(range === 9, "zoom range " + range);
  // Source says what the layer is.
  await p.click("#ptab-source");
  await waitText("#source-info", "Catalog layer", p);
  await shot("categorized", p);
  await p.context().close();
});

await check("labels", async () => {
  const p = await openPage();
  await p.keyboard.press("n");
  await pickLibrary(p, "fire_stations_2020");
  await waitText("#toast", "Added Fire stations", p);
  await openPanel(p, "style");
  await p.click("#ptab-labels");
  await p.fill("#label-text", "{name} · {city}");
  await p.press("#label-text", "Tab");
  await waitText("#label-preview", " · ", p);
  await p.fill("#label-size", "14");
  await p.press("#label-size", "Tab");
  await p.selectOption("#label-placement", "point");
  await p.fill("#label-minzoom", "6");
  await p.press("#label-minzoom", "Tab");
  const spec = await p.evaluate(() => {
    const m = window.rumb.map,
      id = "lyr-fire_stations_2020-label";
    return [JSON.stringify(m.getLayoutProperty(id, "text-field")), m.getLayoutProperty(id, "text-size"), m.getLayoutProperty(id, "text-anchor") ?? "none", m.getLayer(id).minzoom];
  });
  expect(spec[0].includes('"concat"') && spec[0].includes('"city"'), "template label " + spec[0]);
  expect(spec[1] === 14 && spec[2] === "none" && spec[3] === 6, "label size, placement, zoom " + spec.slice(1));
  // Labels are drawn: zoom to a station and find its label on screen.
  await p.evaluate(() => {
    const f = window.rumb.app.layerById("fire_stations_2020").collection.features[0];
    window.rumb.map.jumpTo({ center: f.geometry.coordinates, zoom: 12 });
  });
  await p.waitForFunction(() => window.rumb.map.queryRenderedFeatures({ layers: ["lyr-fire_stations_2020-label"] }).length > 0, null, { timeout: 15000 });
  // An unknown field warns.
  await p.fill("#label-text", "{nope}");
  await p.press("#label-text", "Tab");
  await waitText("#label-options .field-error", "nope", p);
  await p.click('#label-options button:has-text("No labels")');
  expect(!(await p.evaluate(() => !!window.rumb.map.getLayer("lyr-fire_stations_2020-label"))), "labels off");
  await p.context().close();
});

await check("attribute-table", async () => {
  const p = await openPage();
  await p.click('[data-command="attribute-table"]');
  await waitText("#table-count", "878 of 878 rows", p);
  // Sort descending by poverty: the first row is the highest.
  await p.click('.grid-head-cell[data-col="poverty_pct"] .col-sort');
  await p.click('.grid-head-cell[data-col="poverty_pct"] .col-sort');
  const top = await p.evaluate(() => {
    const values = window.rumb.app.layer().collection.features.map((f) => f.properties.poverty_pct).filter(Number.isFinite);
    return [Math.max(...values), document.querySelector('.grid-row[data-k="0"]').dataset.fid];
  });
  const firstValue = await p.evaluate((id) => window.rumb.app.layer().collection.features.find((f) => f.properties.GEOID === id).properties.poverty_pct, top[1]);
  expect(firstValue === top[0], "sorted descending " + firstValue + " vs " + top[0]);
  // A column filter from its popover, with its statistics.
  await p.click('.grid-head-cell[data-col="poverty_pct"] .col-filter');
  await waitText(".col-pop .pop-stats", "Median", p);
  await p.fill('.col-pop [data-filter="min"]', "40");
  await p.press('.col-pop [data-filter="min"]', "Tab");
  const kept = await p.evaluate(() => window.rumb.app.layer().collection.features.filter((f) => f.properties.poverty_pct >= 40).length);
  await waitText("#table-count", kept + " of 878 rows", p);
  await p.keyboard.press("Escape");
  // Search narrows further, over every field (here the county).
  const shownRows = () => p.evaluate(() => Number(document.querySelector("#table-count").textContent.split(" of ")[0].replace(/,/g, "")));
  await p.fill("#table-search", "Hinds");
  await p.waitForFunction((n) => Number(document.querySelector("#table-count").textContent.split(" of ")[0].replace(/,/g, "")) < n, kept);
  expect((await shownRows()) > 0, "search finds Hinds County tracts");
  await p.fill("#table-search", "");
  await waitText("#table-count", kept + " of 878 rows", p);
  // A row click selects the feature on the map; the map's selection shows in the table.
  await p.click('.grid-row[data-k="1"]');
  const second = await p.evaluate(() => document.querySelector('.grid-row[data-k="1"]').dataset.fid);
  await p.waitForFunction((id) => window.rumb.state.selected === id, second);
  expect(await p.isVisible('.grid-row.selected[data-k="1"]'), "the row shows selected");
  await p.evaluate(() => window.rumb.app.selectFeature("28121020500"));
  await waitText("#table-count", "1 selected", p);
  // Selected only: the one row, if the filter keeps it.
  await p.check("#table-selected");
  const only = await shownRows();
  expect(only <= 1, "selected only " + only);
  await p.uncheck("#table-selected");
  const before = await p.evaluate(() => window.rumb.map.getZoom());
  // Export what the table shows.
  const csv = (await download("#table-export", p)).toString("utf8").trim().split(/\r?\n/);
  expect(csv.length === kept + 1, "CSV rows " + csv.length + " vs " + (kept + 1));
  // Double-click zooms to a feature.
  await p.dblclick('.grid-row[data-k="0"]');
  await p.waitForFunction((z) => window.rumb.map.getZoom() > z + 0.5, before);
  // In view only keeps rows on screen.
  await p.check("#table-in-view");
  const inView = await shownRows();
  expect(inView > 0 && inView <= kept, "in view " + inView);
  await shot("attribute-table", p);
  await p.context().close();
});

await check("identify-step", async () => {
  const p = await openPage();
  // Identify steps through the table's rows in its order (here: sorted by name).
  await p.click('[data-command="attribute-table"]');
  await p.click('.grid-head-cell[data-col="name"] .col-sort');
  await p.click('.grid-row[data-k="0"]');
  await waitText("#inspect-place", "1 of 878", p);
  const order = await p.evaluate(() => [...document.querySelectorAll(".grid-row")].slice(0, 3).map((r) => r.dataset.fid));
  await p.click('#inspect-panel [aria-label="Next feature"]');
  await p.waitForFunction((id) => window.rumb.state.selected === id, order[1]);
  await waitText("#inspect-place", "2 of 878", p);
  await p.click('#inspect-panel [aria-label="Next feature"]');
  await p.waitForFunction((id) => window.rumb.state.selected === id, order[2]);
  await p.click('#inspect-panel [aria-label="Previous feature"]');
  await p.waitForFunction((id) => window.rumb.state.selected === id, order[1]);
  // Arrow keys in the grid step too, and pan the map to each feature.
  const center = await p.evaluate(() => window.rumb.map.getCenter().toArray().join());
  await p.focus(".grid");
  await p.keyboard.press("ArrowDown");
  await p.waitForFunction((id) => window.rumb.state.selected === id, order[2]);
  await p.waitForFunction((c) => window.rumb.map.getCenter().toArray().join() !== c, center);
  await p.context().close();
});

await check("classes", async () => {
  const p = await openPage();
  const bar = () => p.$$eval("#legend .legend-bar i", (els) => els.map((e) => getComputedStyle(e).backgroundColor));
  await p.selectOption("#classification", "jenks");
  await p.selectOption("#class-count", "9");
  await p.waitForFunction(() => document.querySelectorAll("#legend .legend-bar i").length === 9);
  // Standard deviations on a diverging palette: the middle class is the neutral color.
  await p.selectOption("#class-count", "5");
  await p.selectOption("#classification", "sd");
  await pickRamp(p, "RdBu");
  await p.waitForFunction(() => document.querySelectorAll("#legend .legend-bar i").length === 5);
  expect((await bar())[2] === "rgb(247, 247, 247)", "diverging middle " + (await bar())[2]);
  // Manual breaks start from the map's breaks and accept typed ones.
  await p.selectOption("#classification", "manual");
  expect((await p.inputValue("#manual-breaks")).split(",").length === 4, "manual breaks seeded");
  await p.fill("#manual-breaks", "10, 20, 40");
  await p.locator("#manual-breaks").dispatchEvent("change");
  await waitText("#legend .breaks", "20–<40", p);
  await waitText("#legend .breaks", "≥ 40", p);
  expect((await p.evaluate(() => window.rumb.state.breaks.join())) === "10,20,40", "breaks kept");
  await p.context().close();
});

// QGIS-style symbology (panels/symbology.js): class edits, a histogram to drag,
// ramps, long category lists and legend numbers.
await check("class-edits", async () => {
  const p = await openPage();
  await p.waitForSelector('#class-table [data-class="4"]');
  const drawn = (key) => p.evaluate((k) => window.rumb.app.style.drawn("tracts").filter((f) => f.properties[k.key] === k.value).length, key);
  // One class's color, its legend label and whether it is drawn.
  await p.locator('[aria-label="Color for class 2"]').fill("#ff0000");
  await p.waitForFunction(() => window.rumb.app.style.drawn("tracts").some((f) => f.properties.__rumb_color === "#ff0000"));
  // Kept once the color input commits (as closing the picker does), before the next edit.
  await p.waitForFunction(() => Object.values(window.rumb.state.classEdits?.colors || {}).includes("#ff0000"));
  expect((await drawn({ key: "__rumb_class", value: 2 })) === (await drawn({ key: "__rumb_color", value: "#ff0000" })), "class 2 recolored");
  await p.fill('[aria-label="Legend label for class 1"]', "Lowest fifth");
  await p.press('[aria-label="Legend label for class 1"]', "Tab");
  await waitText("#legend .breaks", "Lowest fifth", p);
  await p.uncheck('[aria-label="Draw class 5"]');
  await p.waitForFunction(() => document.querySelectorAll("#legend .legend-bar i").length === 4);
  const hidden = await drawn({ key: "__rumb_hidden", value: true });
  expect(hidden > 100 && hidden === (await drawn({ key: "__rumb_class", value: 5 })), "class 5 left off the map: " + hidden);
  const onMap = await p.evaluate(async () => (await window.rumb.map.getSource("lyr-tracts").getData()).features.length);
  expect(onMap === 878 - hidden, "map source without class 5: " + onMap);
  const spec = await p.evaluate(() => window.rumb.app.style.legendSpecs(["tracts"])[0]);
  expect(spec.items.length === 4 && spec.items[0].text === "Lowest fifth" && spec.items[1].color === "#ff0000", "print legend " + JSON.stringify(spec.items));
  // Edits survive a reload (autosave) and travel in a share link.
  await autosaved(p);
  await p.reload();
  await ready(p);
  await p.waitForFunction(() => window.rumb.state.classEdits?.labels?.[0] === "Lowest fifth");
  expect((await p.evaluate(() => window.rumb.state.classEdits.hidden[4])) === true, "hidden class restored");
  // A new class count starts the classes afresh.
  await p.selectOption("#class-count", "4");
  await p.waitForFunction(() => window.rumb.state.classEdits === null && document.querySelectorAll("#legend .legend-bar i").length === 4);
  await p.context().close();
});

await check("histogram-breaks", async () => {
  const p = await openPage();
  await p.waitForSelector('#histogram [data-break="1"]');
  const before = await p.evaluate(() => window.rumb.app.style.cuts());
  // Drag the second break to about three quarters of the range.
  await p.locator("#histogram svg").scrollIntoViewIfNeeded();
  const svg = await p.locator("#histogram svg").boundingBox();
  const hit = await p.locator('#histogram [data-break="1"]').boundingBox();
  await p.mouse.move(hit.x + hit.width / 2, hit.y + hit.height / 2);
  await p.mouse.down();
  await p.mouse.move(svg.x + svg.width * 0.5, hit.y + hit.height / 2, { steps: 5 });
  await p.mouse.move(svg.x + svg.width * 0.75, hit.y + hit.height / 2, { steps: 5 });
  await p.mouse.up();
  await p.waitForFunction(() => window.rumb.state.classification === "manual");
  const after = await p.evaluate(() => window.rumb.state.breaks);
  const max = await p.evaluate(() => Math.max(...window.rumb.app.style.drawn("tracts").map((f) => f.properties.poverty_pct).filter(Number.isFinite)));
  expect(Math.abs(after.at(-1) - max * 0.75) < max * 0.05, "dragged break " + JSON.stringify(after) + " of " + max);
  expect(after[0] === Number(before[0].toPrecision(12)), "other breaks kept " + JSON.stringify([before, after]));
  // Arrow keys move a focused break by a hundredth of the range.
  await p.locator('#histogram [data-break="0"]').focus();
  await p.keyboard.press("ArrowRight");
  await p.waitForFunction((b) => window.rumb.state.breaks[0] > b, after[0]);
  const focused = await p.evaluate(() => document.activeElement?.getAttribute("aria-label"));
  expect(focused === "Break 1", "focus kept on the break: " + focused);
  // Typing an upper break in the class table does the same.
  await p.fill('[aria-label="Upper break of class 1"]', "5");
  await p.press('[aria-label="Upper break of class 1"]', "Tab");
  await p.waitForFunction(() => window.rumb.state.breaks[0] === 5);
  await p.context().close();
});

await check("ramps", async () => {
  const p = await openPage();
  const bar = () => p.$$eval("#legend .legend-bar i", (els) => els.map((e) => getComputedStyle(e).backgroundColor));
  // A ColorBrewer ramp, reversed: the lowest class takes the darkest color.
  await pickRamp(p, "YlOrRd");
  await p.check("#ramp-reverse");
  await p.waitForFunction(() => window.rumb.state.reverse && window.rumb.state.palette === "YlOrRd");
  expect((await bar())[0] === "rgb(128, 0, 38)", "reversed YlOrRd starts dark: " + (await bar())[0]);
  await waitText("#ramp-current", "YlOrRd (reversed)", p);
  // Twelve pretty classes are round numbers.
  await p.selectOption("#classification", "pretty");
  await p.selectOption("#class-count", "12");
  const cuts = await p.evaluate(() => window.rumb.app.style.cuts());
  expect(cuts.length >= 8 && cuts.every((c) => c % 5 === 0), "pretty breaks " + JSON.stringify(cuts));
  // Geometric intervals need values above zero, and say so.
  await p.selectOption("#classification", "geometric");
  await waitText("#method-note", "above zero", p);
  // A custom ramp from two colors.
  await p.uncheck("#ramp-reverse");
  await p.selectOption("#classification", "quantile");
  await p.selectOption("#class-count", "3");
  await p.evaluate(() => (document.getElementById("ramp-picker").open = true));
  await p.locator("#custom-low").fill("#000000");
  await p.locator("#custom-high").fill("#ffffff");
  await p.click("#custom-apply");
  await p.waitForFunction(() => window.rumb.state.palette === "Custom");
  expect(JSON.stringify(await bar()) === JSON.stringify(["rgb(0, 0, 0)", "rgb(99, 99, 99)", "rgb(255, 255, 255)"]), "custom ramp " + (await bar()));
  // Unclassed: a gradient legend, and every value its own color.
  await p.check("#ramp-continuous");
  await p.waitForSelector("#legend .legend-bar.gradient");
  const colors = await p.evaluate(() => new Set(window.rumb.app.style.drawn("tracts").map((f) => f.properties.__rumb_color)).size);
  expect(colors > 100, "unclassed colors " + colors);
  const spec = await p.evaluate(() => window.rumb.app.style.legendSpecs(["tracts"])[0]);
  expect(spec.ramp?.length === 12 && spec.items.length === 2, "unclassed print legend " + JSON.stringify(spec));
  expect(await p.locator("#class-count").isDisabled(), "classes off while unclassed");
  await p.context().close();
});

await check("categories-50", async () => {
  const p = await openPage();
  // A whole-number field with 45 values, from SQL.
  await openPanel(p, "sql");
  await p.fill("#sql-input", "SELECT *, CAST(round(poverty_pct) AS INTEGER) % 45 AS band FROM tracts");
  await p.click("#map-query");
  await toMap(p);
  await waitText("#map-title", "Query result", p);
  await symbolize(p, "categorized", "category:band");
  await p.waitForFunction(() => document.querySelectorAll("#class-table .class-row.category").length === 8);
  await p.selectOption("#category-max", "50");
  await p.waitForFunction(() => document.querySelectorAll("#class-table .class-row.category").length === 45);
  const colors = await p.$$eval("#class-table .class-row.category input[type=color]", (els) => new Set(els.map((e) => e.value)).size);
  expect(colors === 45, "45 distinct category colors: " + colors);
  // One value's color and label, another hidden, a third merged into Other.
  const keys = await p.$$eval("#class-table .class-row.category", (els) => els.map((e) => e.dataset.category));
  const [a, b, c] = keys;
  await p.locator(`[data-category="${a}"] input[type=color]`).fill("#123456");
  await p.waitForFunction((v) => window.rumb.state.categoryStyle?.colors?.[v] === "#123456", a);
  await p.fill(`[aria-label="Legend label for ${a}"]`, "Most common");
  await p.press(`[aria-label="Legend label for ${a}"]`, "Tab");
  await waitText("#legend", "Most common", p);
  await p.uncheck(`[aria-label="Draw ${b}"]`);
  await p.click(`[aria-label="Merge ${c} into Other"]`);
  await p.waitForSelector('[data-category="__other"]');
  const state = await p.evaluate(() => window.rumb.state.categoryStyle);
  expect(state.hidden[0] === b && state.other[0] === c && state.max === 50, "category edits " + JSON.stringify(state));
  const hidden = await p.evaluate((v) => {
    const l = window.rumb.state.active;
    return window.rumb.app.style.drawn(l).filter((f) => String(f.properties.band) === v).every((f) => f.properties.__rumb_hidden);
  }, b);
  expect(hidden, "hidden category left off the map");
  // A new palette recolors values; the label stays.
  await p.selectOption("#category-palette", "Set2");
  await p.waitForFunction(() => !window.rumb.state.categoryStyle.colors && window.rumb.state.categoryStyle.palette === "Set2");
  await waitText("#legend", "Most common", p);
  await p.context().close();
});

await check("legend-format", async () => {
  const p = await openPage();
  await p.click("#legend-format summary");
  await p.selectOption("#format-decimals", "0");
  await p.fill("#format-suffix", "%");
  await p.press("#format-suffix", "Tab");
  await waitText("#legend .legend-extents", "%", p);
  const spec = await p.evaluate(() => window.rumb.app.style.legendSpecs(["tracts"])[0]);
  expect(spec.items.every((x) => /^[<≥]? ?\d[\d,]*%(–<\d[\d,]*%)?$/.test(x.text)), "formatted legend " + JSON.stringify(spec.items.map((x) => x.text)));
  const format = await p.evaluate(() => window.rumb.state.legendFormat);
  expect(format?.suffix === "%" && format.decimals === 0, "format kept " + JSON.stringify(format));
  await p.context().close();
});

await check("symbols", async () => {
  const p = await openPage();
  const paint = (layer, props) => p.evaluate(([id, keys]) => keys.map(([kind, k]) => (kind === "l" ? window.rumb.map.getLayoutProperty(id, k) : window.rumb.map.getPaintProperty(id, k)) ?? null), [layer, props]);
  // Areas: a dotted outline at half opacity.
  await p.click("#ptab-rendering");
  await p.selectOption("#look-dash", "dot");
  await setRange(p, "#look-outline-opacity", "0.5");
  await p.waitForFunction(() => window.rumb.map.getPaintProperty("lyr-tracts-outline", "line-opacity") === 0.5);
  const outline = await paint("lyr-tracts-outline", [["p", "line-dasharray"], ["l", "line-cap"]]);
  expect(JSON.stringify(outline) === JSON.stringify([[0.1, 2.5], "round"]), "dotted outline " + JSON.stringify(outline));
  // Points: a star turned 45°, with a thick red outline.
  await addLibrary(p, "fire_stations_2020");
  await p.click("#ptab-symbology");
  await p.click("#look summary");
  await p.selectOption("#look-shape", "star");
  await setRange(p, "#look-rotation", "45");
  await p.click("#ptab-rendering");
  await setRange(p, "#look-outline", "2");
  await p.locator("#look-outline-color").fill("#ff0000");
  await p.waitForFunction(() => window.rumb.map.getPaintProperty("lyr-fire_stations_2020-shape", "icon-halo-color") === "#ff0000");
  const star = await paint("lyr-fire_stations_2020-shape", [["l", "icon-image"], ["l", "icon-rotate"], ["p", "icon-halo-width"]]);
  expect(JSON.stringify(star) === JSON.stringify(["rumb-shape-star", 45, 2]), "star " + JSON.stringify(star));
  // The look survives a reload.
  await autosaved(p);
  await p.reload();
  await ready(p);
  await p.waitForFunction(() => window.rumb.map.getLayer("lyr-fire_stations_2020-shape"));
  const kept = await p.evaluate(() => Object.fromEntries(window.rumb.state.stack.map((e) => [e.id, e.style])));
  expect(kept.tracts?.dash === "dot" && kept.fire_stations_2020?.rotation === 45, "kept " + JSON.stringify(kept));
  await shot("symbols", p);
  await p.context().close();
});

await check("proportional", async () => {
  const p = await openPage();
  const bubbles = () =>
    p.evaluate(async () => {
      const c = (await window.rumb.map.getSource("lyr-tracts").getData()).features.filter((f) => f.properties.__rumb_centroid);
      const sizes = c.map((f) => f.properties.__rumb_size);
      return { n: c.length, min: Math.min(...sizes), max: Math.max(...sizes), colors: new Set(c.map((f) => f.properties.__rumb_color)).size };
    });
  await symbolize(p, "proportional");
  await p.waitForFunction(() => !!window.rumb.map.getLayer("lyr-tracts-bubble"));
  const field = (await p.inputValue("#measure")).replace(/^size:/, "");
  let got = await bubbles();
  expect(field && got.n > 850 && got.min === 3 && got.max === 18 && got.colors === 1, "bubbles " + field + " " + JSON.stringify(got));
  await waitText("#legend .legend-sizes", "Size:", p);
  const spec = await p.evaluate(() => window.rumb.app.style.legendSpecs(["tracts"])[0]);
  expect(spec.sizes?.items.length === 3 && spec.sizes.items[0].radius === 18, "print sizes " + JSON.stringify(spec.sizes));
  // Scaled by radius up to 30 pixels.
  await p.click("#look summary");
  await p.selectOption("#look-size-scale", "radius");
  await setRange(p, "#look-size-max", "30");
  await p.waitForFunction(async () => (await window.rumb.map.getSource("lyr-tracts").getData()).features.some((f) => f.properties.__rumb_size === 30));
  // Graduated colors drop the sizes; Layer look ▸ Size by adds them back.
  await symbolize(p, "graduated");
  await p.waitForFunction(() => !window.rumb.map.getLayer("lyr-tracts-bubble"));
  await p.selectOption("#look-size-field", field);
  await p.waitForFunction(() => !!window.rumb.map.getLayer("lyr-tracts-bubble"));
  got = await bubbles();
  expect(got.colors >= 4 && (await p.inputValue("#renderer")) === "graduated", "graduated bubbles " + JSON.stringify(got));
  await shot("proportional", p);
  await p.context().close();
});

await check("rules-and-or", async () => {
  const p = await openPage();
  await addLibrary(p, "fire_stations_2020");
  await symbolize(p, "rules");
  await p.waitForSelector("#rules-editor .rule-row");
  await p.click('[aria-label="Add a condition for rule 1"]');
  await p.selectOption('[aria-label="Field for rule 1 (condition 2)"]', "city");
  await p.selectOption('[aria-label="Test for rule 1 (condition 2)"]', "=");
  await p.fill('[aria-label="Value for rule 1 (condition 2)"]', "Jackson");
  await p.press('[aria-label="Value for rule 1 (condition 2)"]', "Tab");
  await p.fill('[aria-label="Point size for rule 1"]', "14");
  await p.press('[aria-label="Point size for rule 1"]', "Tab");
  const count = () =>
    p.evaluate(() => {
      const drawn = window.rumb.app.style.drawn("fire_stations_2020");
      const named = (f) => !!f.properties.name;
      return {
        sized: drawn.filter((f) => f.properties.__rumb_size === 14).length,
        and: drawn.filter((f) => named(f) && f.properties.city === "Jackson").length,
        or: drawn.filter((f) => named(f) || f.properties.city === "Jackson").length,
      };
    });
  await p.waitForFunction(() => window.rumb.app.style.drawn("fire_stations_2020").some((f) => f.properties.__rumb_size === 14));
  let got = await count();
  expect(got.sized > 0 && got.sized === got.and, "and " + JSON.stringify(got));
  await waitText("#legend", "and City = Jackson", p);
  const radius = await p.evaluate(() => JSON.stringify(window.rumb.map.getPaintProperty("lyr-fire_stations_2020-point", "circle-radius")));
  expect(radius.includes("__rumb_size"), "sized circles " + radius);
  // "or": either condition.
  await p.selectOption('[aria-label="Join conditions for rule 1"]', "or");
  await waitText("#legend", "or City = Jackson", p);
  got = await count();
  expect(got.sized === got.or && got.or > got.and, "or " + JSON.stringify(got));
  // A removed condition leaves the first.
  await p.click('[aria-label="Remove condition 2 for rule 1"]');
  await p.waitForFunction(() => !window.rumb.state.symbolRules[0].more?.length);
  await p.context().close();
});

await check("copy-style", async () => {
  const p = await openPage();
  await addLibrary(p, "fire_stations_2020");
  await p.click("#look summary");
  await p.selectOption("#look-shape", "hexagon");
  await symbolize(p, "rules");
  await p.waitForSelector("#rules-editor .rule-row");
  await p.selectOption('[aria-label="Field for rule 1"]', "city");
  await p.selectOption('[aria-label="Test for rule 1"]', "=");
  await p.fill('[aria-label="Value for rule 1"]', "Jackson");
  await p.press('[aria-label="Value for rule 1"]', "Tab");
  await p.waitForFunction(() => window.rumb.state.symbolRules?.[0]?.value === "Jackson");
  await p.evaluate(() => window.rumb.runCommand("copy-style"));
  await waitText("#toast", "Copied the style of Fire stations", p);
  // Pasted on another point layer from its menu in the Layers panel.
  await addLibrary(p, "pharmacies_2010");
  await openPanel(p, "layers");
  await p.click('[data-row="pharmacies_2010"]', { button: "right" });
  await p.getByRole("menuitem", { name: "Paste style" }).click();
  await waitText("#toast", "Applied the style to Pharmacies.", p);
  const pasted = await p.evaluate(() => ({
    shape: window.rumb.state.stack.find((e) => e.id === "pharmacies_2010").style?.shape,
    rule: window.rumb.state.symbolRules?.[0]?.value,
    jackson: window.rumb.app.style.drawn("pharmacies_2010").filter((f) => f.properties.__rumb_class === 0).length,
  }));
  expect(pasted.shape === "hexagon" && pasted.rule === "Jackson" && pasted.jackson > 0, "pasted " + JSON.stringify(pasted));
  // Saved with the project, then put on the tracts, which have no city field.
  await p.click("#styles-box summary");
  await p.fill("#style-name", "Jackson hexagons");
  await p.click("#style-save");
  await waitText("#style-list", "Jackson hexagons", p);
  await autosaved(p);
  await p.reload();
  await ready(p);
  await p.waitForFunction(() => window.rumb.state.stack.some((e) => e.id === "pharmacies_2010"));
  await openPanel(p, "layers");
  await p.click('[data-layer="tracts"]');
  await p.waitForFunction(() => window.rumb.state.active === "tracts");
  await p.click("#styles-box summary");
  await p.click('#style-list [data-style="Jackson hexagons"] .plain-btn');
  await waitText("#toast", "leaving out the rules on city", p);
  const tracts = await p.evaluate(() => ({ shape: window.rumb.state.stack.find((e) => e.id === "tracts").style?.shape, rules: window.rumb.state.symbolRules }));
  expect(tracts.shape === "hexagon" && tracts.rules === null, "on tracts " + JSON.stringify(tracts));
  await p.context().close();
});

await check("measure", async () => {
  const p = await openPage();
  await p.evaluate(() => window.rumb.map.jumpTo({ center: [-90.15, 32.3], zoom: 9 }));
  await p.keyboard.press("m");
  await p.locator("#tool-card:not([hidden])").waitFor();
  const box = await p.locator("#map").boundingBox();
  for (const pt of [[-90.3, 32.2], [-90.0, 32.2], [-90.0, 32.4]]) {
    const xy = await p.evaluate((q) => window.rumb.map.project(q), pt);
    await p.mouse.click(box.x + xy.x, box.y + xy.y);
  }
  await p.keyboard.press("Enter");
  await waitText("#tool-card", "Measure again", p);
  // The readout matches the same measurement made outside the browser.
  const points = await p.evaluate(() => window.rumb.app.tools.sketch.points);
  expect(points.length === 3, "three points");
  const region = JSON.parse(await dataFile("catalog.json")).region;
  const m = measurePath(points, transverseMercator(region.projection.tmerc));
  expect((await p.textContent("#measure-distance")) === formatMiles(m.miles), "distance");
  expect((await p.textContent("#measure-area")) === formatMiles(m.squareMiles, "sq mi"), "area");
  expect(m.miles > 25 && m.miles < 35, "about 31 miles: " + m.miles);
  // Clicks while measuring do not select features.
  expect((await p.evaluate(() => window.rumb.state.selected)) == null, "measuring selected a feature");
  await p.context().close();
});

await check("locate", async () => {
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 850 },
    geolocation: { latitude: 32.3, longitude: -90.18, accuracy: 30 },
    permissions: ["geolocation"],
  });
  const p = await ctx.newPage();
  p.setDefaultTimeout(35000);
  watchErrors(p);
  await p.goto(base);
  await ready(p);
  await p.keyboard.press("g");
  await waitText("#toast", "You are at", p);
  const me = await p.evaluate(() => window.rumb.app.tools.located);
  expect(Math.abs(me.lonlat[0] + 90.18) < 1e-6 && Math.abs(me.lonlat[1] - 32.3) < 1e-6, "position");
  await p.waitForFunction(() => window.rumb.map.querySourceFeatures("locate").length >= 2);
  // Your position is never part of the saved state.
  expect(!JSON.stringify(await p.evaluate(() => window.rumb.state)).includes("-90.18"), "position in state");
  await ctx.close();
});

await check("goto", async () => {
  const p = await openPage();
  await p.keyboard.press("Control+k");
  await p.keyboard.type("32.3, -90.18");
  await p.locator("#palette-list li", { hasText: "90.18000" }).first().click();
  await waitText("#toast", "Showing", p);
  await p.waitForFunction(() => {
    const c = window.rumb.map.getCenter();
    return Math.abs(c.lng + 90.18) < 0.01 && Math.abs(c.lat - 32.3) < 0.01;
  });
  await p.context().close();
});

await check("filters", async () => {
  const ref = JSON.parse(await readFile("tests/filter-reference.json", "utf8"));
  const p = await openPage();
  const add = async (id, name) => {
    await p.keyboard.press("n");
    await pickLibrary(p, id);
    await waitText("#toast", "Added " + name, p);
  };
  await add("fire_stations_2020", "Fire stations");
  const count = (id) => p.textContent(`[data-count="${id}"] dd`);
  // C arms a click for the center; the panel then counts what is kept.
  await p.keyboard.press("c");
  await waitText("#tool-card", "Radius filter", p);
  const box = await p.locator("#map").boundingBox();
  const xy = await p.evaluate(() => window.rumb.map.project([-90.18, 32.3]));
  await p.mouse.click(box.x + xy.x, box.y + xy.y);
  await p.waitForFunction(() => window.rumb.state.filter?.kind === "radius");
  await p.waitForFunction(() => window.rumb.map.querySourceFeatures("filter").length > 0);
  // Exactly at Jackson, the counts match GEOS.
  await p.evaluate((c) => window.rumb.app.filter.set({ kind: "radius", center: c, miles: 25 }), ref.center);
  expect((await count("fire_stations_2020")) === ref.stations25.length + " of 1,043", "25 mi: " + (await count("fire_stations_2020")));
  await p.locator("#filter-miles").fill("50");
  await p.locator("#filter-miles").dispatchEvent("input");
  await waitText('[data-count="fire_stations_2020"]', ref.stations50.length + " of", p);
  await p.check("#filter-hide");
  await p.waitForFunction(
    (n) => new Set(window.rumb.map.querySourceFeatures("lyr-fire_stations_2020").map((f) => f.properties.__rumb_id)).size <= n,
    ref.stations50.length,
  );
  await p.uncheck("#filter-hide");
  // B buffers the selection: stations within 5 miles of Hinds County.
  await add("chr_counties_2025", "County Health Rankings");
  await p.evaluate(() => window.rumb.app.selectFeature("28049"));
  await p.keyboard.press("b");
  await p.waitForFunction(() => window.rumb.state.filter?.kind === "buffer");
  await waitText('[data-count="fire_stations_2020"]', ref.stationsNearHinds.length + " of", p);
  await p.waitForFunction(() => window.rumb.map.querySourceFeatures("filter").length > 0);
  // D draws an area by clicking its corners; the drawn area matches GEOS too.
  await p.keyboard.press("d");
  for (const pt of ref.ring.slice(0, 3)) {
    const q = await p.evaluate((c) => window.rumb.map.project(c), pt);
    await p.mouse.click(box.x + q.x, box.y + q.y);
  }
  await p.keyboard.press("Enter");
  await p.waitForFunction(() => window.rumb.state.filter?.kind === "polygon");
  await p.evaluate((ring) => window.rumb.app.filter.set({ kind: "polygon", ring }), ref.ring);
  await waitText('[data-count="fire_stations_2020"]', ref.stationsInArea.length + " of", p);
  await waitText('[data-count="chr_counties_2025"]', ref.countiesInArea.length + " of", p);
  await p.waitForFunction(() => window.rumb.map.querySourceFeatures("filter").some((f) => f.geometry.type === "Polygon"));
  await p.waitForTimeout(700);
  await shot("filters", p);
  await p.keyboard.press("x");
  await p.waitForFunction(() => window.rumb.state.filter === null);
  expect(!(await p.locator("[data-count]").count()), "counts after clearing");
  await p.context().close();
});

await check("pooled", async () => {
  const ref = JSON.parse(await readFile("tests/counts-reference.json", "utf8"));
  const p = await openPage();
  const add = async (id, name) => {
    await p.keyboard.press("n");
    await pickLibrary(p, id);
    await waitText("#toast", "Added " + name, p);
  };
  await add("chr_counties_2025", "County Health Rankings");
  // One county pooled with its neighbors, then a second county added with Shift.
  await p.evaluate((id) => window.rumb.app.selectFeature(id), ref.selected);
  await waitText("#inspect-panel", "Pooled with neighbors", p);
  const pct = (v) => (Math.round(v * 10) / 10).toFixed(1).replace(/\.0$/, "") + "%";
  const cells = () => p.$$eval('[data-pool="v085_rawvalue"] td', (tds) => tds.map((td) => td.textContent));
  await p.waitForFunction(() => document.querySelectorAll('[data-pool="v085_rawvalue"] td').length === 3);
  const want = ["selected", "neighbors", "total"].map((k) => pct(ref.pooled.v085_rawvalue[k].value));
  expect((await cells()).join() === want.join(), "pooled uninsured " + (await cells()) + " vs " + want);
  await p.evaluate(() => window.rumb.app.togglePick("28121"));
  await waitText("#inspect-panel", "2 areas selected", p);
  await p.waitForFunction(
    () => new Set(window.rumb.map.querySourceFeatures("selection").filter((f) => f.properties.role === "selected").map((f) => f.properties.id)).size === 2,
  );
  // Q counts the fire stations in each county, as GEOS does.
  await add("fire_stations_2020", "Fire stations");
  await p.click('[data-layer="chr_counties_2025"]');
  await p.keyboard.press("q");
  await waitText("#legend", "Fire stations (count)", p);
  const counted = await p.evaluate(() =>
    Object.fromEntries(window.rumb.app.layer().collection.features.map((f) => [f.id, f.properties.count_fire_stations_2020])),
  );
  expect(JSON.stringify(counted) === JSON.stringify(ref.counties), "county counts");
  expect(await p.evaluate(() => window.rumb.app.fieldList(window.rumb.app.layer()).includes("rate_fire_stations_2020")), "rate per 10,000");
  // A filter's features can become the selection.
  await p.evaluate(() => window.rumb.app.filter.set({ kind: "radius", center: [-90.18, 32.3], miles: 25 }));
  await p.click("#filter-select");
  await waitText("#inspect-panel", "areas selected", p);
  await p.keyboard.press("q");
  await p.waitForFunction(() => !window.rumb.app.layer().countFields);
  await p.context().close();
});

await check("tables", async () => {
  const places = JSON.parse(await dataFile("tables/tracts-places.json"));
  const p = await openPage();
  await p.waitForSelector('#measure optgroup[label="ACS 2020–2024 profile"] option[value="acs_uninsured_pct"]', { state: "attached" });
  await p.selectOption("#measure", "places_diabetes");
  await waitText("#legend", "Diagnosed diabetes", p);
  const drawn = await p.evaluate(() =>
    window.rumb.app.layer().collection.features.filter((f) => Number.isFinite(f.properties.places_diabetes)).length,
  );
  expect(drawn === 870, "PLACES values on " + drawn + " tracts");
  // The values came from the Parquet copy, read by hyparquet, not the JSON.
  const fetched = await p.evaluate(() => performance.getEntriesByType("resource").map((e) => e.name).filter((n) => /tracts-places\./.test(n)));
  expect(fetched.some((n) => n.endsWith(".parquet")) && !fetched.some((n) => n.endsWith(".json")), "tables read: " + fetched.join());
  await p.evaluate((id) => window.rumb.app.selectFeature(id), ids[0]);
  await waitText("#inspect-panel", "95% confidence interval", p);
  await waitText("#inspect-panel", "Model-based", p);
  // Two tracts pool as an adult-population-weighted mean.
  await p.evaluate((list) => window.rumb.app.selectMany(list), [ids[0], ids[1]]);
  const i = [0, 1].map((k) => places.ids.indexOf(ids[k]));
  const w = i.map((k) => places.columns.places_pop18[k]),
    v = i.map((k) => places.columns.places_diabetes[k]);
  const want = ((v[0] * w[0] + v[1] * w[1]) / (w[0] + w[1])).toFixed(1).replace(/\.0$/, "") + "%";
  await p.waitForFunction(() => document.querySelector('[data-pool="places_diabetes"] td'));
  const got = await p.$eval('[data-pool="places_diabetes"] td', (td) => td.textContent);
  expect(got === want, "pooled diabetes " + got + " vs " + want);
  // SQL sees the tables as views keyed by GEOID.
  await p.evaluate(() => window.rumb.app.store.set({ sql: "SELECT count(*) AS n, round(avg(acs_uninsured_pct), 3) AS u FROM tract_acs JOIN tracts USING (GEOID)" }));
  await p.evaluate(() => window.rumb.app.setView("sql"));
  await p.click("#run-query");
  await waitText("#work-content", "878", p);
  await p.context().close();
  // A shared link with a table field reads that table before drawing.
  const q = await openPage();
  await q.evaluate(async () => {
    await window.rumb.app.setMeasure("acs_no_vehicle_pct");
  });
  await q.keyboard.press("u");
  await q.locator("#share-link").waitFor();
  const url = await q.inputValue("#share-link");
  await q.context().close();
  const r = await openPage();
  await r.goto(url.replace(/^https?:\/\/[^/]+/, origin));
  await ready(r);
  await waitText("#toast", "Opened a shared map", r);
  await waitText("#legend", "Households with no vehicle", r);
  const restored = await r.evaluate(() => window.rumb.app.layer().collection.features.some((f) => Number.isFinite(f.properties.acs_no_vehicle_pct)));
  expect(restored, "shared table field has values");
  await r.context().close();
});

await check("share", async () => {
  const p = await openPage();
  await p.keyboard.press("n");
  await pickLibrary(p, "fire_stations_2020");
  await waitText("#toast", "Added Fire stations", p);
  await p.click("#look summary");
  await p.selectOption("#look-shape", "diamond");
  await p.click('[data-layer="tracts"]');
  await pickRamp(p, "Viridis");
  await p.selectOption("#classification", "jenks");
  await p.evaluate(() => window.rumb.app.filter.set({ kind: "radius", center: [-90.18, 32.3], miles: 25 }));
  await p.evaluate((id) => window.rumb.app.selectFeature(id), ids[0]);
  await p.evaluate(() => window.rumb.map.jumpTo({ center: [-89.5, 32.1], zoom: 8.25 }));
  await p.keyboard.press("u");
  await p.locator("#share-link").waitFor();
  const url = await p.inputValue("#share-link");
  expect(/#state=1\.[A-Za-z0-9_-]+$/.test(url) && url.length < 1200, "link " + url.length);
  // Another browser opens it; the state never leaves the address bar.
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 850 } });
  const q = await ctx.newPage();
  q.setDefaultTimeout(35000);
  watchErrors(q);
  const sent = [];
  q.on("request", (r) => sent.push(r.url()));
  await q.goto(url.replace(/^https?:\/\/[^/]+/, origin));
  await ready(q);
  await waitText("#toast", "Opened a shared map", q);
  const got = await q.evaluate(() => {
    const s = window.rumb.state;
    const c = window.rumb.map.getCenter();
    return {
      stack: s.stack.map((e) => e.id + (e.style?.shape ? ":" + e.style.shape : "")).join(),
      active: s.active,
      palette: s.palette,
      classification: s.classification,
      filter: s.filter?.kind + " " + s.filter?.miles,
      selected: s.selected,
      camera: [c.lng.toFixed(2), c.lat.toFixed(2), window.rumb.map.getZoom().toFixed(2)].join(),
      hash: location.hash,
    };
  });
  const want = {
    stack: "tracts,fire_stations_2020:diamond",
    active: "tracts",
    palette: "Viridis",
    classification: "jenks",
    filter: "radius 25",
    selected: ids[0],
    camera: "-89.50,32.10,8.25",
    hash: "",
  };
  expect(JSON.stringify(got) === JSON.stringify(want), "opened " + JSON.stringify(got));
  await waitText('[data-count="fire_stations_2020"]', "88 of", q);
  expect(!sent.some((u) => /state=/.test(u)), "the shared state reached a server");
  await ctx.close();
  await p.context().close();
});

await check("regions", async () => {
  // The state picker (the region tag by the wordmark) reopens the app in
  // another region, and the app remembers it for the next visit.
  const p = await openPage();
  await p.click("#brand-region");
  await p.locator("#region-results [data-region=ms][aria-current=true]").waitFor();
  await p.fill("#region-term", "dela");
  expect((await p.locator("#region-results [data-region]").count()) === 1, "one match for dela");
  await Promise.all([p.waitForURL(/\?r=de/), p.keyboard.press("Enter")]);
  await ready(p);
  await waitText("#foot-status", "262 features", p);
  // Returning to Mississippi through the state picker overrides the stored Delaware preference.
  await p.click("#brand-region");
  await p.locator("#region-results [data-region=de][aria-current=true]").waitFor();
  await p.fill("#region-term", "mississippi");
  expect((await p.locator("#region-results [data-region]").count()) === 1, "one match for mississippi");
  await Promise.all([p.waitForURL(/\?r=ms/), p.keyboard.press("Enter")]);
  await ready(p);
  await waitText("#foot-status", "878 features", p);
  expect((await p.textContent("#brand-region")).trim() === "MS", "brand back to MS");
  // Visiting the bare address now stays on Mississippi.
  await p.goto(base);
  await ready(p);
  await waitText("#foot-status", "878 features", p);
  await p.goto(base + "?r=de");
  await ready(p);
  await waitText("#foot-status", "262 features", p);
  expect((await p.textContent("#brand-region")).trim() === "DE", "brand shows DE");
  expect((await p.evaluate(() => window.rumb.app.catalog.region.name)) === "Delaware", "Delaware catalog");
  await p.goto(base);
  await ready(p);
  await waitText("#foot-status", "262 features", p);
  await p.goto(base + "?r=zz");
  await ready(p);
  await waitText("#toast", "No data for the region", p);
  // A Delaware link opened where Mississippi is open reopens the app in Delaware.
  await pickRamp(p, "Viridis");
  await p.keyboard.press("u");
  await p.locator("#share-link").waitFor();
  const url = (await p.inputValue("#share-link")).replace(/^https?:\/\/[^/]+/, origin);
  expect(url.includes("?r=de#state="), "Delaware share link carries ?r=de: " + url);
  const plain = url.replace(/[?&]r=de/, "").replace(/\?(?=#)/, "");
  expect(!plain.includes("r=de") && plain.includes("#state="), "link without ?r=: " + plain);
  const q = await openPage();
  await waitText("#foot-status", "878 features", q);
  await q.goto(plain);
  await waitText("#toast", "Opened a shared map", q);
  await waitText("#foot-status", "262 features", q);
  const got = await q.evaluate(() => ({ region: window.rumb.app.catalog.region.id, palette: window.rumb.state.palette, search: location.search }));
  expect(got.region === "de" && got.palette === "Viridis" && got.search.includes("r=de"), JSON.stringify(got));
  // A Delaware project opened in Mississippi switches region, then restores.
  const saved = await download("#save-project", q);
  const m = await openPage();
  await waitText("#foot-status", "878 features", m);
  await m.setInputFiles("#project-picker", { name: "delaware.rumb", mimeType: "application/zip", buffer: saved });
  await waitText("#toast", /project restored/i, m);
  const after = await m.evaluate(async () => ({
    region: window.rumb.app.catalog.region.id,
    palette: window.rumb.state.palette,
    search: location.search,
    pending: (await (await caches.open("rumb-pending")).keys()).length,
  }));
  expect(after.region === "de" && after.palette === "Viridis" && !after.search.includes("restore") && after.pending === 0, JSON.stringify(after));
  await m.context().close();
  await q.context().close();
  await p.context().close();
});

await check("fullscreen", async () => {
  const p = await openPage();
  const supported = await p.evaluate(() => !!document.fullscreenEnabled);
  if (supported) {
    await p.locator("#fullscreen-btn").waitFor({ state: "visible" });
    expect((await p.getAttribute("#fullscreen-btn", "aria-pressed")) === "false", "starts not pressed");
  }
  await p.click('.menubar-item[data-menu="view"]');
  await p.locator('.menu-item[data-command="fullscreen"]').waitFor({ state: "visible" });
  await p.keyboard.press("Escape");
  if (supported) {
    await p.click("#fullscreen-btn");
    const entered = await p.waitForFunction(() => !!document.fullscreenElement, null, { timeout: 2000 }).then(() => true, () => false);
    if (entered) {
      await p.waitForFunction(() => document.getElementById("fullscreen-btn")?.getAttribute("aria-pressed") === "true");
      expect((await p.getAttribute("#fullscreen-btn", "aria-label")) === "Leave full screen", "leave label");
      await p.click("#fullscreen-btn");
      await p.waitForFunction(() => !document.fullscreenElement);
      await p.waitForFunction(() => document.getElementById("fullscreen-btn")?.getAttribute("aria-pressed") === "false");
    }
  }
  await p.context().close();
});

await check("reset-browser", async () => {
  const p = await openPage();
  // Seed a sibling app key on the same origin (e.g. Plank) to verify reset leaves it alone.
  await p.evaluate(() => localStorage.setItem("plank.test", "keep"));
  // Switch to Delaware, change theme and autosave a project.
  await p.click("#brand-region");
  await p.fill("#region-term", "dela");
  await Promise.all([p.waitForURL(/\?r=de/), p.keyboard.press("Enter")]);
  await ready(p);
  await waitText("#foot-status", "262 features", p);
  await p.evaluate(() => {
    window.rumb.appearance({ theme: "hud" });
    window.rumb.app.store.set({ palette: "Ember" });
  });
  await autosaved(p);
  // Reach Reset rumb from Projects on this device (also verifies modal transition).
  await p.evaluate(() => window.rumb.app.runCommand("projects"));
  await p.locator("#projects-list li.open").waitFor();
  await p.click("#projects-reset");
  await p.locator("#reset-confirm").waitFor({ state: "visible" });
  expect((await p.isChecked("#reset-offline")) === false, "offline cache checkbox starts unchecked");
  await Promise.all([p.waitForURL((u) => u.pathname === basePath && !u.search && !u.hash), p.click("#reset-confirm")]);
  await ready(p);
  await waitText("#foot-status", "878 features", p);
  await p.waitForFunction(() => window.rumb.app.autosave);
  const after = await p.evaluate(async () => ({
    region: window.rumb.app.catalog.region.id,
    theme: document.documentElement.dataset.theme,
    palette: window.rumb.state.palette,
    stack: window.rumb.state.stack.length,
    projects: (await window.rumb.app.autosave.store.list()).length,
    sibling: localStorage.getItem("plank.test"),
  }));
  expect(
    after.region === "ms" &&
      after.theme.startsWith("workstation-") &&
      after.palette === "Lagoon" &&
      after.stack === 1 &&
      after.projects === 0 &&
      after.sibling === "keep",
    JSON.stringify(after),
  );
  await p.context().close();
});

await check("tiles", async () => {
  // Delaware's tract tiles (a hidden library layer, the fixture for the
  // national tract map): drawn from PMTiles by range requests, colored by
  // feature-state from values that match the state's own, and clickable.
  const display = JSON.parse(await readFile("public/data/de/tracts.geojson", "utf8")).features;
  const p = await openPage();
  const tileRequests = [];
  p.on("request", (r) => {
    if (r.url().includes(".pmtiles")) tileRequests.push({ url: r.url(), range: r.headers().range || "" });
  });
  await p.goto(base + "?r=de");
  await ready(p);
  expect(!tileRequests.length, "no tile requests before the layer is added");
  // A filter set on the reference layer leaves the tile layer as it is.
  await p.evaluate(() => window.rumb.app.filter.set({ kind: "radius", center: [-75.55, 39.16], miles: 5 }));
  await p.evaluate(() => window.rumb.app.addLibraryLayer("tracts_tiles"));
  await waitText("#toast", "Added Delaware tracts (tiles)", p);
  await p.evaluate(() => window.rumb.app.filter.set(null));
  await p.evaluate(() => window.rumb.app.setMeasure("poverty_pct"));
  await p.waitForFunction((count) => {
    const m = window.rumb.map;
    return m.getFeatureState({ source: "lyr-tracts_tiles", sourceLayer: "tracts", id: "10001040100" }).color &&
      m.areTilesLoaded() &&
      new Set(m.queryRenderedFeatures({ layers: ["lyr-tracts_tiles-fill"] }).map((f) => f.id)).size === count;
  }, display.length);
  const got = await p.evaluate(() => {
    const m = window.rumb.map,
      l = window.rumb.app.layer();
    const colored = l.collection.features.filter(
      (f) => m.getFeatureState({ source: "lyr-tracts_tiles", sourceLayer: "tracts", id: f.id }).color,
    ).length;
    const drawn = new Set(m.queryRenderedFeatures({ layers: ["lyr-tracts_tiles-fill"] }).map((f) => f.id));
    return { values: Object.fromEntries(l.collection.features.map((f) => [f.id, f.properties.poverty_pct])), colored, drawn: drawn.size };
  });
  // Every value is the state's own; every tract has a color and is drawn.
  for (const f of display) expect(got.values[f.properties.GEOID] === (f.properties.poverty_pct ?? null), "value of " + f.properties.GEOID);
  expect(got.colored === display.length && got.drawn === display.length, `colored ${got.colored}, drawn ${got.drawn} of ${display.length}`);
  // A click selects the tract under it, by its promoted id.
  const box = await p.locator("#map canvas").boundingBox();
  const at = await p.evaluate(() => window.rumb.map.project([-75.55, 39.16]));
  await p.mouse.click(box.x + at.x, box.y + at.y);
  await waitText("#inspect-panel", "10001040700", p);
  const selected = await p.evaluate(
    () => window.rumb.map.getFeatureState({ source: "lyr-tracts_tiles", sourceLayer: "tracts", id: "10001040700" }).selected,
  );
  expect(selected === true, "selected in feature-state");
  // On the tile layer, the methods that need shapes are off, and say why.
  for (const id of ["sec-filter", "sec-analyze"]) {
    await waitText(`#${id} .scope-note`, "for viewing", p);
    expect(await p.evaluate((sid) => document.querySelector("#" + sid + " #analyze, #" + sid + " #filter-kind")?.closest("[inert]") != null, id), id + " is inert");
  }
  await p.keyboard.press("f");
  await waitText("#toast", "Statistics, filters, search and Compare run on", p);
  expect(!(await p.locator("#find-term").count()), "Find does not open");
  await p.evaluate(() => window.rumb.app.setView("compare"));
  expect((await p.evaluate(() => window.rumb.state.view)) === "map", "Compare does not open");
  // "Use Delaware tracts" puts the reference layer in focus, where everything runs.
  await p.click('#sec-analyze [data-scope-action="counties"]');
  await p.waitForFunction(() => window.rumb.state.active === "tracts");
  expect(!(await p.locator(".scope-note").count()), "notes gone with the reference layer in focus");
  // Tiles came from this origin, by range requests.
  expect(tileRequests.length > 0 && tileRequests.every((r) => r.url.startsWith(origin) && /^bytes=\d+-\d+$/.test(r.range)), JSON.stringify(tileRequests.slice(0, 3)));
  await p.context().close();
});

await check("us-counties", async () => {
  // The national region: every county, with neighbors across state lines.
  // Only where the build merged it (scripts/build-regions.mjs us).
  if (!existsSync("dist/data/us/catalog.json")) return "skip";
  const ref = JSON.parse(await readFile("dist/data/us/reference.json", "utf8"));
  const count = JSON.parse(await readFile("dist/data/us/counties.geojson", "utf8")).features.length;
  const p = await openPage();
  await p.goto(base + "?r=us");
  await ready(p);
  await waitText("#foot-status", count.toLocaleString("en-US") + " features", p);
  expect((await p.evaluate(() => window.rumb.app.catalog.region.projection.epsg)) === 5070, "CONUS Albers");
  // Moran's I on poverty, queen and rook, as spdep computed them in the build.
  await p.click("#analyze");
  await waitText("#inspect-panel", ref.queen.globalI.toFixed(4), p);
  await p.selectOption("#rule", "rook");
  await p.click("#analyze");
  await waitText("#inspect-panel", ref.rook.globalI.toFixed(4), p);
  // Without links across water (Door County, WI no longer touches Michigan),
  // rook and queen match spdep on the build's shoreline graphs.
  await p.check("#land");
  await p.click("#analyze");
  await waitText("#inspect-panel", ref.rookShore.globalI.toFixed(4), p);
  await waitText("#weights-note", "Shared edge only (rook), not across water", p);
  await p.selectOption("#rule", "queen");
  await p.click("#analyze");
  await waitText("#inspect-panel", ref.queenShore.globalI.toFixed(4), p);
  expect((await p.evaluate(async () => (await window.rumb.app.ws.neighbors()).queenShore["55029"])).join() === "55061", "Door County's only neighbor on land is Kewaunee");
  await p.uncheck("#land");
  // Distance weights go through the grid; Hawaii's islands are far from all.
  await p.selectOption("#rule", "knn");
  await p.waitForSelector("#k", { state: "visible" });
  await p.click("#analyze");
  await waitText("#weights-note", "6 neighbors each · no islands", p);
  // A spatial lag model at 3,141 areas (Hawaii's three islands left out)
  // takes the Chebyshev log-determinant. spatialreg::lagsarlm(poverty_pct ~
  // acs_bachelors_pct, method = "Chebyshev", cheb_q = 7) on the 2024 build
  // gives ρ 0.605113 and an intercept of 9.380723.
  await p.selectOption("#rule", "queen");
  await p.selectOption("#method", "model");
  await p.waitForSelector("#covariates");
  await p.check('[data-covariate="acs_bachelors_pct"]');
  await waitText("#model-note", "1 covariates chosen.", p);
  await p.selectOption("#model-type", "lag");
  await p.click("#analyze");
  await waitText("#inspect-panel", "Areas3,141", p);
  await waitText("#inspect-panel", "ρ (rho)0.6051", p);
  await waitText("#inspect-panel", "Intercept9.3807", p);
  // County Health Rankings leaves most measures out for Connecticut's
  // planning regions; the legend says so.
  await p.evaluate(() => window.rumb.app.addLibraryLayer("chr_counties_2025"));
  await p.evaluate(() => window.rumb.app.setMeasure("v147_rawvalue"));
  await waitText("#legend", "9 in Connecticut, whose planning regions", p);
  await p.context().close();
});

await check("us-tracts", async () => {
  // Every tract in the country, from tiles, listed in the national library.
  // Only where the build merged the national tiles (CI's tiles job, or
  // scripts/build-tiles.mjs --out .cache/data/us).
  if (!existsSync("dist/data/us/tiles/tiles.json")) return "skip";
  const p = await openPage();
  await p.goto(base + "?r=us");
  await ready(p);
  await p.evaluate(() => window.rumb.map.jumpTo({ center: [-90.2, 38.63], zoom: 9 }));
  await p.keyboard.press("n");
  await pickLibrary(p, "tracts_tiles");
  await waitText("#toast", "Added All U.S. tracts", p);
  await p.evaluate(() => window.rumb.app.setMeasure("places_diabetes"));
  const tract = "29510125500";
  await p.waitForFunction((id) => window.rumb.map.getFeatureState({ source: "lyr-tracts_tiles", sourceLayer: "tracts", id }).color, tract);
  // The values are Missouri's own, where the build has Missouri.
  if (existsSync("dist/data/mo/tables/tracts-places.json")) {
    const mo = JSON.parse(await readFile("dist/data/mo/tables/tracts-places.json", "utf8"));
    const got = await p.evaluate(
      (ids) => {
        const byId = new Map(window.rumb.app.layer().collection.features.map((f) => [f.id, f.properties.places_diabetes]));
        return ids.map((id) => byId.get(id));
      },
      mo.ids,
    );
    got.forEach((v, i) => expect(v === mo.columns.places_diabetes[i], "Missouri value for " + mo.ids[i]));
  }
  // Feature-state is set before tiles arrive; click once the tract is drawn.
  await p.waitForFunction(() => {
    const m = window.rumb.map;
    return m.areTilesLoaded() && m.queryRenderedFeatures(m.project([-90.2, 38.63]), { layers: ["lyr-tracts_tiles-fill"] }).length > 0;
  });
  const box = await p.locator("#map canvas").boundingBox();
  const at = await p.evaluate(() => window.rumb.map.project([-90.2, 38.63]));
  await p.mouse.click(box.x + at.x, box.y + at.y);
  await waitText("#inspect-panel", tract, p);
  // "Open Missouri" goes to the state at the same place.
  if (await p.locator("#open-state").count()) {
    const camera = await p.evaluate(() => window.rumb.app.atlas.camera());
    await Promise.all([p.waitForURL(/\?r=mo/), p.click("#open-state")]);
    await ready(p);
    const after = await p.evaluate(() => ({ region: window.rumb.app.catalog.region.id, camera: window.rumb.app.atlas.camera(), search: location.search }));
    expect(after.region === "mo" && !after.search.includes("at="), JSON.stringify(after));
    expect(Math.abs(after.camera.center[0] - camera.center[0]) < 1e-3 && Math.abs(after.camera.zoom - camera.zoom) < 0.02, JSON.stringify([camera, after.camera]));
  }
  await p.context().close();
});

await check("exports", async () => {
  const ref = JSON.parse(await readFile("tests/filter-reference.json", "utf8"));
  const p = await openPage();
  await p.keyboard.press("n");
  await pickLibrary(p, "fire_stations_2020");
  await waitText("#toast", "Added Fire stations", p);
  await p.evaluate((c) => window.rumb.app.filter.set({ kind: "radius", center: c, miles: 25 }), ref.center);
  // CSV of what the filter keeps, with distances and the drawn color.
  await p.keyboard.press("w");
  expect((await p.inputValue("#export-scope")) === "filtered", "filtered by default");
  await p.selectOption("#export-format", "csv");
  const csv = csvRows(await download("#export-go", p));
  expect(csv.length === ref.stations25.length, "CSV rows " + csv.length);
  expect(JSON.stringify(csv.map((r) => r.id).sort()) === JSON.stringify(ref.stations25), "CSV ids");
  expect(csv.every((r) => Number(r.distance_mi) <= 25 && /^#[0-9a-f]{6}$/i.test(r.style_color) && r.lon && r.lat), "CSV columns");
  // GeoJSON of all of them.
  await p.keyboard.press("w");
  await p.selectOption("#export-scope", "all");
  await p.selectOption("#export-format", "geojson");
  const geo = JSON.parse((await download("#export-go", p)).toString("utf8"));
  expect(geo.features.length === 1043 && geo.features[0].geometry.type === "Point", "GeoJSON");
  // GeoParquet, written by DuckDB, reads back in with its geometry.
  await p.keyboard.press("w");
  await p.selectOption("#export-format", "parquet");
  const parquet = await download("#export-go", p);
  expect(parquet.subarray(0, 4).toString() === "PAR1", "a Parquet file");
  await p.setInputFiles("#file-picker", { name: "kept.parquet", mimeType: "application/octet-stream", buffer: parquet });
  await waitText("#work-content", "Table preview", p);
  await waitText("#work-content", ref.stations25.length + " rows", p);
  await p.context().close();
});

await check("report", async () => {
  const p = await openPage();
  await p.evaluate(() => window.rumb.app.filter.set({ kind: "radius", center: [-90.18, 32.3], miles: 10 }));
  await p.evaluate(() => (window.print = () => (window.__printed = true)));
  await p.keyboard.press("p");
  await p.locator("#report-print").waitFor();
  await p.fill("#report-notes", "Checked on site.");
  await p.click("#report-print");
  await p.waitForFunction(() => window.__printed === true);
  const sections = await p.$$eval("#print-root [data-section]", (els) => els.map((e) => e.dataset.section));
  expect(sections.join() === "map,legend,summary,features,counts,sources,notes", "sections " + sections);
  // The report is hidden on screen; it shows only when printing.
  expect((await p.textContent("#print-root")).includes("Kept by the filter"), "filtered features in the report");
  expect((await p.$eval("#print-root .print-map", (img) => img.src.length)) > 10000, "map image");
  // Printing shows only the report.
  await p.emulateMedia({ media: "print" });
  const shown = await p.evaluate(() => [getComputedStyle(document.querySelector("#print-root")).display, getComputedStyle(document.querySelector(".shell-body")).display]);
  expect(shown.join() === "block,none", "print layout " + shown);
  if (which === "chromium") {
    const pdf = await p.pdf({ format: "Letter" });
    expect(pdf.length > 20000 && pdf.subarray(0, 4).toString() === "%PDF", "PDF");
  }
  await p.context().close();
});

// ---- compare -----------------------------------------------------------------
await check("compare", async () => {
  const p = await openPage();
  const places = [];
  p.on("request", (r) => {
    if (r.url().includes("places-2025.json")) places.push(r.url());
  });
  expect(places.length === 0, "PLACES fetched before Compare opened");
  await openPanel(p, "compare");
  await waitText("#cmp-count", "870 of 878", p);
  expect((await p.locator("#cmp-plot circle").count()) === 870, "870 plot points");
  let rows = csvRows(await download("#cmp-export", p));
  expect(rows.length === 878, `CSV rows ${rows.length}`);
  expect(rows.filter((r) => r.exclusion_reason).length === 8, "8 unranked");
  await p.check("#cmp-unranked");
  expect((await p.locator("#cmp-table tbody tr").count()) === 8, "unranked filter");
  await p.uncheck("#cmp-unranked");
  await p.click('[data-sort="name"]');
  expect(
    (await p
      .locator('[data-sort="name"]')
      .evaluate((b) => b.parentNode.getAttribute("aria-sort"))) === "ascending",
    "name sort",
  );
  await p.click('[data-sort="rank"]');
  const first = p.locator("#cmp-table tbody tr").first();
  const id = await first.getAttribute("data-id");
  expect(id === "28121020500", `top tract ${id}`);
  await first.locator("button").click();
  await waitText("#cmp-details", "90% MOE", p);
  await waitText("#cmp-details", "95% CI", p);
  const dot = p.locator(`#cmp-plot circle[data-id="${id}"]`);
  const second = p.locator("#cmp-table tbody tr").nth(1).locator("button");
  await second.click();
  await waitText("#cmp-selection", "2 selected", p);
  await second.click();
  await dot.click({ force: true });
  await waitText("#cmp-selection", "0 selected", p);
  await first.locator("button").click();
  await p.selectOption("#cmp-color", "quadrant");
  // The divider before the right dock widens it from the keyboard.
  await p.focus('[data-split="s2"] > .divider');
  const prev = await p.locator("#cmp-panel").boundingBox();
  await p.keyboard.press("ArrowLeft");
  expect((await p.locator("#cmp-panel").boundingBox()).width > prev.width, "divider key");
  await chooseSettings(
    p,
    ["poverty_pct", "housing_insecurity_pct", "food_insecurity_pct"],
    [40, 35, 25],
    ["higher", "lower", "higher"],
  );
  rows = csvRows(await download("#cmp-export", p));
  expect(rows[0].component_2_direction === "lower", "direction in CSV");
  await p.fill("#cmp-weight-0", "5");
  await p.click("#cmp-apply");
  await waitText("#cmp-error", "100", p);
  compareProject = await download("#save-project", p);
  await shot("compare", p);
  page = p;
});

await check("compare-restore", async () => {
  if (!compareProject) return "skip";
  const p = await openPage();
  await p.route("**/places-2025.json", (r) => r.abort());
  await restore(p, compareProject);
  await waitText("#cmp-selection", "1 selected", p);
  expect((await p.inputValue("#cmp-field-2")) === "food_insecurity_pct", "restored field");
  expect((await p.inputValue("#cmp-color")) === "quadrant", "restored color mode");
  await p.context().close();
});

await check("compare-districts", async () => {
  const p = page;
  await p.setInputFiles("#file-picker", {
    name: "districts.geojson",
    mimeType: "application/geo+json",
    buffer: Buffer.from(JSON.stringify(districts)),
  });
  // A file with geometry goes on the map as it is imported.
  await waitText("#map-title", "districts", p);
  await openPanel(p, "compare");
  await chooseSettings(p, ["need", "reach", "capacity"], [40, 35, 25], ["higher", "lower", "higher"]);
  await waitText("#cmp-count", "3 of 4", p);
  const rows = csvRows(await download("#cmp-export", p));
  expect(rows.filter((r) => r.exclusion_reason).length === 1, "1 excluded district");
  expect(rows[0].area_name === "District B", `top district ${rows[0].area_name}`);
  await p.click("#fit");
  await p.waitForTimeout(750);
  const box = await p.locator("#map").boundingBox();
  await p.mouse.click(box.x + box.width * 0.55, box.y + box.height * 0.5);
  await waitText("#cmp-selection", "1 selected", p);
  await waitText("#cmp-details", "District A", p);
  await p.check("#cmp-only");
  expect((await p.locator("#cmp-table tbody tr").count()) === 1, "selected-only filter");
  await p.selectOption("#cmp-layer", "tracts");
  await waitText("#cmp-selection", "1 selected", p);
});

await check("compare-mobile", async () => {
  const p = page;
  await p.setViewportSize({ width: 390, height: 844 });
  await p.locator('[data-pane="phone"]').waitFor();
  expect(await noOverflow(p), "page wider than a 390px phone");
  // One panel at a time: Compare, then the map it colors, still comparing.
  await p.click('[data-switch="compare"]');
  await p.locator("#cmp-panel").waitFor();
  expect(!(await p.locator("#map").isVisible()), "the map stayed up behind Compare");
  await p.click('[data-switch="map"]');
  await p.locator("#map").waitFor();
  expect((await p.evaluate(() => window.rumb.state.view)) === "compare", "Compare ended when the map showed");
  await p.setViewportSize({ width: 1440, height: 960 });
  await p.locator("#cmp-panel").waitFor();
});

await check("legacy-project", async () => {
  const p = await openPage();
  await restore(p, await legacyProject());
  expect((await p.inputValue("#measure")) === "child_poverty_pct", "legacy measure");
  // A project saved by today's writer still opens when it carries the old .bgis name.
  if (savedProject) {
    await restore(p, savedProject, "measures.bgis");
    await waitText("#map-title", "measures by tract", p);
  }
  await p.context().close();
});

// ---- the shell: themes, palette, keys, status bar --------------------------------
const THEMES = ["workstation", "workstation-light", "workstation-dark", "terminal", "terminal-night", "terminal-day", "hud", "fieldkit", "starship"];
await check("themes", async () => {
  const p = await openPage();
  await p.click("#analyze");
  await waitText("#inspect-panel", "0.2768", p);
  await p.click("#find-feature");
  await p.fill("#find-term", ids[0]);
  await p.locator("#find-results button").first().click();
  for (const theme of THEMES) {
    await p.evaluate((t) => window.rumb.appearance({ theme: t }), theme);
    const repainted = await p.evaluate(
      () =>
        window.rumb.map.getPaintProperty("ocean", "background-color") ===
        getComputedStyle(document.documentElement).getPropertyValue("--map-water").trim(),
    );
    expect(repainted, `${theme}: map backdrop did not follow the theme`);
    const roads = await p.evaluate(
      () =>
        window.rumb.map.getPaintProperty("roads-primary", "line-color") ===
        getComputedStyle(document.documentElement).getPropertyValue("--map-road").trim(),
    );
    expect(roads, `${theme}: roads did not follow the theme`);
    expect(
      (await p.evaluate(() => document.documentElement.dataset.theme)) === (theme === "workstation" ? "workstation-light" : theme),
      `${theme} not applied`,
    );
    await p.waitForTimeout(300);
    await shot("theme-" + theme, p);
  }
  // The choice is remembered for the next visit.
  await p.reload();
  await ready(p);
  expect((await p.evaluate(() => document.documentElement.dataset.theme)) === "starship", "theme not kept");
  await p.context().close();
});

await check("palette", async () => {
  const p = await openPage();
  await p.keyboard.press("Control+k");
  await p.locator("#palette[open]").waitFor();
  await p.keyboard.type("sql edit");
  await p.keyboard.press("Enter");
  await p.locator("#sql-input").waitFor();
  expect(await p.locator("#sql-input").isVisible(), "palette did not open SQL");
  // Places are found by name, and choosing one selects it on the map.
  await p.keyboard.press("Control+k");
  await p.locator("#palette[open]").waitFor();
  await p.waitForFunction(() => document.activeElement?.id === "palette-input", null, { timeout: 5000 });
  // A busy page can deliver the first close event after the palette has opened
  // again; replay that late event and the typing must still reach the palette.
  await p.evaluate(() => document.querySelector("#palette").dispatchEvent(new Event("close")));
  await p.keyboard.type(ids[0]);
  // If the typing went anywhere but the palette, say where, rather than time out on the click.
  const typed = await p.evaluate(() => ({
    value: document.querySelector("#palette-input").value,
    open: document.querySelector("#palette").open,
    focus: document.activeElement?.id || document.activeElement?.tagName,
    view: window.rumb.state.view,
  }));
  expect(typed.value === ids[0] && typed.open, "palette lost the typing: " + JSON.stringify(typed));
  await p.locator("#palette-list li", { hasText: ids[0] }).first().click();
  await waitText("#inspect-panel", "Adams County", p);
  await p.context().close();
});

await check("keys", async () => {
  const p = await openPage();
  // 1-4 pick layouts: Data and SQL, then the workstation.
  await p.keyboard.press("3");
  await waitText("#work-content", "rows", p);
  await p.locator("#sql-input").waitFor();
  await p.keyboard.press("1");
  await p.locator("#map").waitFor();
  await p.locator("#sql-input").waitFor({ state: "hidden" });
  // 5: the print layout beside the map.
  await p.keyboard.press("5");
  await p.locator("#print-panel").waitFor();
  await p.locator("#map").waitFor();
  await p.keyboard.press("1");
  await p.locator("#print-panel").waitFor({ state: "hidden" });
  await p.keyboard.press("?");
  await p.locator("#dialog[open] .help-sheet").waitFor();
  await p.keyboard.press("Escape");
  await p.locator("#dialog:not([open])").waitFor({ state: "attached" });
  await p.keyboard.press("r");
  await waitText("#inspect-panel", "0.2768", p);
  const theme = () => p.evaluate(() => JSON.parse(localStorage.getItem("rumb.settings")).theme);
  const before = await theme();
  await p.keyboard.press("t");
  const after = await theme();
  expect(before !== after, "T did not change the theme");
  // Keys typed into a text box stay there.
  await openPanel(p, "sql");
  await p.click("#sql-input");
  await p.keyboard.type("1");
  expect(await p.locator("#sql-input").isVisible(), "a key in the editor switched layouts");
  await p.context().close();
});

await check("ux-keys-overlays", async () => {
  const p = await openPage();
  // No outer-page vertical or horizontal scroll.
  const fitViewport = async (label) => {
    const m = await p.evaluate(() => ({
      sh: document.documentElement.scrollHeight,
      ih: window.innerHeight,
      sw: document.documentElement.scrollWidth,
      iw: window.innerWidth,
    }));
    expect(m.sh <= m.ih && m.sw <= m.iw, label + " overflowed viewport: " + JSON.stringify(m));
  };
  await fitViewport("desktop");
  await p.setViewportSize({ width: 900, height: 560 });
  await fitViewport("compact desktop");
  await p.setViewportSize({ width: 1280, height: 800 });

  // Ctrl+Alt+O hides all map overlays and restores them on second press.
  await p.locator(".map-title").waitFor();
  await p.locator("#legend").waitFor();
  await p.keyboard.press("Control+Alt+KeyO");
  await p.locator(".map-title").waitFor({ state: "hidden" });
  await p.locator("#legend").waitFor({ state: "hidden" });
  await p.locator(".map-controls").waitFor({ state: "hidden" });
  await p.locator(".attribution").waitFor({ state: "hidden" });
  await p.keyboard.press("Control+Alt+KeyO");
  await p.locator(".map-title").waitFor();
  await p.locator("#legend").waitFor();

  // Individual overlay toggle persists across reload.
  await p.evaluate(() => window.rumb.runCommand("overlay-title"));
  await p.locator(".map-title").waitFor({ state: "hidden" });
  await p.locator("#legend").waitFor();
  await p.reload();
  await waitText("#foot-status", "878 features", p);
  await p.locator(".map-title").waitFor({ state: "hidden" });
  await p.locator("#legend").waitFor();
  await p.evaluate(() => window.rumb.runCommand("overlay-title"));
  await p.locator(".map-title").waitFor();

  // Ctrl+` cycles pane focus; Ctrl+Alt+ArrowRight cycles tabs; Ctrl+Alt works inside inputs.
  await p.keyboard.press("Control+Backquote");
  const firstPane = await p.evaluate(() => document.activeElement?.closest(".pane")?.dataset.pane || null);
  expect(!!firstPane, "Ctrl+` did not focus a pane");
  await p.keyboard.press("Control+Backquote");
  const secondPane = await p.evaluate(() => document.activeElement?.closest(".pane")?.dataset.pane || null);
  expect(secondPane && secondPane !== firstPane, "second Ctrl+` did not move to another pane");
  await openPanel(p, "sql");
  await p.click("#sql-input");
  await p.keyboard.press("Control+Alt+KeyL");
  const activeInLayers = await p.evaluate(() => !!document.activeElement?.closest("#sec-layers"));
  expect(activeInLayers, "Ctrl+Alt+L did not focus Layers from inside #sql-input");
  await p.context().close();
});

await check("bridge", async () => {
  const room = "11111111-2222-3333-4444-555555555555";
  const p = await openPage();
  await p.goto(base + "?bridge=" + room);
  await ready(p);
  const info = await p.evaluate(() => window.rumb.bridge.info());
  expect(info.version === 1 && info.region === "ms" && info.usable, "bridge info wrong: " + JSON.stringify(info));
  const targets = await p.evaluate(() => window.rumb.bridge.targets());
  expect(targets.list.some((t) => t.id === "tracts") && targets.capabilities.parquet, "bridge targets missing tracts/parquet");
  // Export active layer as JSON, and receive a joined table + binary Parquet+WKB geometry via BroadcastChannel.
  const exported = await p.evaluate(() => window.rumb.bridge.exportLayer({ format: "table", transport: "json" }));
  expect(exported.kind === "table" && exported.count === 878, "bridge export count wrong: " + exported.count);
  const result = await p.evaluate(async (r) => {
    const ch = new BroadcastChannel("rumb-denr-v1-" + r);
    const id = crypto.randomUUID();
    let peer = null;
    const reqs = new Map();
    const readyCh = new Promise((resolve) => {
      ch.onmessage = ({ data: m }) => {
        if (!m || m.side !== "map") return;
        if (m.type === "hello" || m.type === "ack") {
          peer = m.id;
          if (m.type === "hello") ch.postMessage({ type: "ack", side: "denr", id, to: peer, capabilities: { version: 1, parquet: true } });
          resolve();
        } else if (m.type === "reply" && reqs.has(m.req)) {
          const w = reqs.get(m.req);
          reqs.delete(m.req);
          m.error ? w.reject(new Error(m.error)) : w.resolve(m.value);
        }
      };
    });
    ch.postMessage({ type: "hello", side: "denr", id, capabilities: { version: 1, parquet: true } });
    await readyCh;
    const call = (action, value) =>
      new Promise((resolve, reject) => {
        const req = crypto.randomUUID();
        reqs.set(req, { resolve, reject });
        ch.postMessage({ type: "request", side: "denr", id, to: peer, req, action, value });
      });
    const t = await call("targets");
    const firstId = [...window.rumb.app.values.keys()][0];
    const msg = await call("layer", {
      object: "demo_df",
      name: "DENR Demo",
      mode: "update",
      field: "score",
      numeric: true,
      region: "ms",
      kind: "table",
      target: "tracts",
      key: "GEOID",
      mapKey: "GEOID",
      data: [{ GEOID: firstId, score: 42.5 }],
    });
    // Binary Parquet+WKB round-trip: export the 1-feature layer as Parquet+WKB and send back over BroadcastChannel.
    const pq = await window.rumb.bridge.exportLayer({ format: "geometry", transport: "parquet" });
    const pqMsg = await call("layer", {
      object: "demo_sf",
      name: "DENR Parquet SF",
      mode: "new",
      field: "score",
      numeric: true,
      region: "ms",
      kind: "geometry",
      parquet: pq.parquet,
    });
    ch.postMessage({ type: "bye", side: "denr", id, to: peer });
    ch.close();
    return { targets: t.list.length, msg, pqBytes: pq.parquet?.byteLength || 0, pqMsg };
  }, room);
  expect(result.targets >= 1 && result.msg.includes("Added DENR Demo"), "bridge channel table failed: " + JSON.stringify(result));
  expect(result.pqBytes > 100 && result.pqMsg.includes("Added DENR Parquet SF"), "bridge Parquet+WKB round-trip failed: " + JSON.stringify(result));
  await p.context().close();
});

await check("docks", async () => {
  const p = await openPage();
  const paneOf = (panel) => p.evaluate((id) => document.querySelector(`.pane-tab-wrap[data-panel="${id}"]`)?.closest(".pane").dataset.pane, panel);
  // Resize: the divider before the right dock, from the keyboard.
  const width = async () => (await p.locator('[data-pane="right"]').boundingBox()).width;
  const before = await width();
  await p.focus('[data-split="s2"] > .divider');
  await p.keyboard.press("ArrowLeft");
  await p.keyboard.press("ArrowLeft");
  expect((await width()) > before + 20, "divider keys did not widen the right dock");
  // Fold and unfold: the bottom dock starts folded to its tabs.
  // Its first tab is the attribute table.
  await p.locator("#table-panel").waitFor({ state: "hidden" });
  await p.click('[data-pane="bottom"] .pane-fold');
  await p.locator("#table-panel").waitFor();
  await p.click('[data-pane="bottom"] .pane-fold');
  await p.locator("#table-panel").waitFor({ state: "hidden" });
  // Move: drag the Style tab onto the left dock's tab strip.
  const tab = await p.locator('.pane-tab-wrap[data-panel="style"] .pane-tab').boundingBox();
  const strip = await p.locator('[data-pane="left"] .pane-tabs').boundingBox();
  await p.mouse.move(tab.x + tab.width / 2, tab.y + tab.height / 2);
  await p.mouse.down();
  await p.mouse.move(strip.x + strip.width - 10, strip.y + strip.height / 2, { steps: 12 });
  await p.mouse.up();
  expect((await paneOf("style")) === "left", "Style did not move to the left dock: " + (await paneOf("style")));
  // Split: the pane menu puts the right dock's tab in a pane of its own.
  const panes = await p.locator(".pane").count();
  await p.click('[data-pane="right"] .pane-menu');
  await p.locator(".menu .menu-item", { hasText: /^Split down/ }).click();
  expect((await p.locator(".pane").count()) === panes + 1, "split made no pane");
  // The layout is kept for the next visit, and 1 puts the workstation back.
  await p.reload();
  await ready(p);
  expect((await paneOf("style")) === "left", "layout not kept");
  await p.keyboard.press("1");
  expect((await paneOf("style")) === "right", "the workstation layout did not come back");
  await shot("docks", p);
  await p.context().close();
});

await check("menubar", async () => {
  const p = await openPage();
  const menus = await p.locator(".menubar-item").allTextContents();
  expect(menus.join() === "Project,Edit,View,Layer,Select,Vector,Raster,Analysis,Web,Help", "menus " + menus);
  // F10, then arrows along the bar and into a menu; Enter runs the item.
  await p.keyboard.press("F10");
  expect((await p.evaluate(() => document.activeElement.dataset.menu)) === "project", "F10 did not reach the menu bar");
  await p.keyboard.press("ArrowRight");
  await p.keyboard.press("ArrowRight");
  await p.keyboard.press("ArrowRight");
  await p.keyboard.press("Enter");
  await p.locator('.menu[aria-label="Layer"]').waitFor();
  await p.keyboard.press("ArrowRight");
  await p.locator('.menu[aria-label="Select"]').waitFor();
  await p.keyboard.press("Escape");
  await p.locator(".menu").waitFor({ state: "detached" });
  // View ▸ Panels shows what is on screen and shows the rest.
  await p.click('.menubar-item[data-menu="view"]');
  expect((await p.locator('.menu-item[role="menuitemcheckbox"]', { hasText: /^Layers$/ }).getAttribute("aria-checked")) === "true", "Layers not checked");
  await p.locator(".menu-item", { hasText: /^Log$/ }).click();
  await p.locator("#log-list").waitFor();
  // Analysis ▸ Find hot and cold spots runs Gi*.
  await p.click('.menubar-item[data-menu="analysis"]');
  await p.locator('.menu-item[data-command="hot-spots"]').click();
  await waitText("#legend", "Gi* hot and cold spots", p);
  await shot("menubar", p);
  await p.context().close();
});

await check("toolbar-modes", async () => {
  const p = await openPage();
  const pressed = () => p.$$eval("#toolbar [data-mode]", (bs) => bs.filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.dataset.mode).join());
  expect((await pressed()) === "identify", "identify is the starting tool");
  const box = await p.locator("#map").boundingBox();
  const at = (fx, fy) => [box.x + box.width * fx, box.y + box.height * fy];
  // Pan: a click picks nothing.
  await p.click('[data-mode="pan"]');
  expect((await pressed()) === "pan", "pan not shown as the tool");
  await p.click("#fit");
  await p.waitForTimeout(600);
  await p.mouse.click(...at(0.55, 0.5));
  await p.waitForTimeout(300);
  expect((await p.evaluate(() => window.rumb.state.selected)) === null, "the pan tool selected a feature");
  // Select: a dragged box selects many features, and the map does not move.
  await p.click('[data-mode="select"]');
  const center = await p.evaluate(() => window.rumb.map.getCenter().toArray().join());
  await p.mouse.move(...at(0.45, 0.4));
  await p.mouse.down();
  await p.mouse.move(...at(0.6, 0.6), { steps: 8 });
  await p.mouse.up();
  await p.waitForFunction(() => window.rumb.state.picks.length > 5);
  expect((await p.evaluate(() => window.rumb.map.getCenter().toArray().join())) === center, "the map panned while selecting");
  // Measure shows as the tool while it runs; Identify takes over again.
  await p.click('[data-mode="measure"]');
  expect((await pressed()) === "measure", "measure not shown as the tool");
  await p.locator("#tool-card:not([hidden])").waitFor();
  await p.click('[data-mode="identify"]');
  await p.locator("#tool-card").waitFor({ state: "hidden" });
  expect((await pressed()) === "identify", "identify not back");
  // The status bar's scale takes a typed one.
  await p.fill("#sb-scale-input", "1:250k");
  await p.press("#sb-scale-input", "Enter");
  await p.waitForFunction(() => document.querySelector("#sb-scale-input").value === "250,000");
  await p.context().close();
});

await check("bookmarks", async () => {
  const p = await openPage();
  await p.evaluate(() => window.rumb.map.jumpTo({ center: [-90.18, 32.3], zoom: 10 }));
  await p.click("#bookmark-menu");
  await p.locator(".menu-item", { hasText: "Bookmark this view" }).click();
  await p.evaluate(() => window.rumb.map.jumpTo({ center: [-89.6, 32.7], zoom: 6 }));
  await p.click("#bookmark-menu");
  await p.locator(".menu-item", { hasText: "Bookmark 1" }).click();
  await p.waitForFunction(() => Math.abs(window.rumb.map.getZoom() - 10) < 0.01 && !window.rumb.map.isMoving());
  // Renamed in Bookmarks…, kept in the project.
  await p.evaluate(() => window.rumb.runCommand("bookmarks"));
  await p.fill(".bookmark-list input", "Jackson");
  await p.press(".bookmark-list input", "Tab");
  await p.keyboard.press("Escape");
  const saved = await download("#save-project", p);
  const q = await openPage();
  await restore(q, saved, "bookmarks.rumb");
  expect((await q.evaluate(() => window.rumb.state.bookmarks.map((b) => b.name).join())) === "Jackson", "bookmark not restored");
  await q.keyboard.press("Control+k");
  await q.keyboard.type("Jackson");
  await q.locator("#palette-list li", { hasText: "Jackson" }).first().waitFor();
  await q.context().close();
  await p.context().close();
});

await check("phone-layout", async () => {
  const p = await openPage({ width: 390, height: 844 });
  expect(await noOverflow(p), "page wider than a 390px phone");
  expect(!(await p.locator(".menubar").isVisible()) && (await p.locator(".menubar-all").isVisible()), "menus not folded into one button");
  await p.click(".menubar-all");
  await p.locator(".menu .menu-heading", { hasText: "Analysis" }).waitFor();
  await p.keyboard.press("Escape");
  for (const panel of ["layers", "style", "analysis", "identify"]) {
    await p.click(`[data-switch="${panel}"]`);
    await p.locator(`[data-pane="phone"][data-panel="${panel}"]`).waitFor();
    expect(await noOverflow(p), panel + " wider than a 390px phone");
  }
  await p.click('[data-switch="map"]');
  await p.locator("#map").waitFor();
  await shot("phone", p);
  await p.context().close();
});

await check("statusbar", async () => {
  const p = await openPage();
  const box = await p.locator("#map").boundingBox();
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await p.locator("#sb-coords span", { hasText: /\d+\.\d{5} N/ }).waitFor();
  await p.click("#sb-coords");
  await p.mouse.move(box.x + box.width / 2 + 5, box.y + box.height / 2);
  await p.locator("#sb-coords span", { hasText: /°.*″N/ }).waitFor();
  expect(/^\d+\.\d$/.test(await p.textContent("#sb-zoom span")), "zoom readout");
  expect((await p.textContent("#sb-db span")) === "idle", "database idle before use");
  await p.click("#analyze");
  await waitText("#sb-time", "lisa", p);
  await openPanel(p, "sql");
  await p.click("#run-query");
  await waitText("#sb-db", "ready", p);
  await waitText("#sb-state", "READY", p);
  await p.context().close();
});

await check("narrow", async () => {
  const p = await openPage({ width: 320, height: 640 });
  expect(await noOverflow(p), "page wider than 320px");
  await p.click('[data-switch="sql"]');
  await p.locator("#sql-input").waitFor();
  expect(await noOverflow(p), "SQL panel wider than 320px");
  await p.click('[data-switch="compare"]');
  await waitText("#cmp-count", "870", p);
  expect(await noOverflow(p), "Compare wider than 320px");
  await shot("narrow-320", p);
  await p.context().close();
});

// ---- offline -------------------------------------------------------------------
// The toolbox (src/tools): a tool's form runs SQL in DuckDB, and the result
// is imported as a new table and layer. Areas and counts are checked against
// sf (scripts/reference-tools.R).
const toolResult = async (p, name) => {
  await p.waitForFunction((name) => window.rumb.state.layers.some((l) => l.name === name && l.collection?.features.length), name, { timeout: 60000 });
  return p.evaluate((name) => {
    const l = window.rumb.state.layers.find((x) => x.name === name);
    return { id: l.id, rows: l.collection.features.map((f) => f.properties) };
  }, name);
};
// Opens a tool's form filled with values (as History does) and runs it.
const runTool = async (p, id, values) => {
  await p.evaluate(({ id, values }) => window.rumb.app.toolbox.open(id, values), { id, values });
  await p.locator("#toolbox-form h3").waitFor();
  await p.click("#toolbox-run");
};
const near = (a, b, rel = 1e-3) => Math.abs(a - b) <= rel * Math.abs(b);
const selectedCount = (p) => p.evaluate(() => window.rumb.app.selection().length);

await check("toolbox-search", async () => {
  const p = await openPage();
  await p.click('.menubar-item[data-menu="analysis"]');
  await p.locator('.menu-item[data-command="toolbox"]').click();
  await p.locator("#toolbox-search").waitFor();
  // Search ranks the tools; Enter opens the first one's form.
  await p.fill("#toolbox-search", "buff");
  await p.waitForFunction(() => document.querySelector("#toolbox-tools [data-tool]")?.dataset.tool === "buffer");
  await p.press("#toolbox-search", "Enter");
  await waitText("#toolbox-form h3", "Buffer", p);
  expect((await p.inputValue("#tool-distance")) === "1", "the distance starts at 1");
  // Back to the list; a search with no match says so.
  await p.click('#toolbox-form [aria-label="Back to the tools"]');
  await p.fill("#toolbox-search", "zzqx");
  await waitText("#toolbox-tools", "No tool matches", p);
  // rumb's own tools are in the toolbox too: Hot spots opens Spatial statistics.
  await p.fill("#toolbox-search", "hot spots");
  const first = await p.locator("#toolbox-tools [data-tool]").first().getAttribute("data-tool");
  expect(/^method-/.test(first), "first match for hot spots: " + first);
  // The Vector menu opens a tool's form.
  await p.click('.menubar-item[data-menu="vector"]');
  await p.locator('.menu-item[data-command="tool:dissolve"]').click();
  await waitText("#toolbox-form h3", "Dissolve", p);
  await shot("toolbox-search", p);
  await p.context().close();
});

await check("buffer-dissolve", async () => {
  const ref = JSON.parse(await readFile("tests/tools-reference.json", "utf8"));
  const p = await openPage();
  await addLibrary(p, "fire_stations_2020");
  // Buffer from the form: 1 mile around each station, dissolved into one area.
  await p.evaluate(() => window.rumb.app.toolbox.open("buffer"));
  await p.selectOption("#tool-layer", "fire_stations_2020");
  await p.fill("#tool-distance", "1");
  await p.check("#tool-dissolve");
  await p.click("#toolbox-run");
  const buffered = await toolResult(p, "Fire stations buffer 1 mi");
  expect(buffered.rows.length === 1 && buffered.rows[0].features === 1043, "dissolved buffer " + JSON.stringify(buffered.rows));
  // Its area, from the field calculator's helper, matches GEOS through sf.
  await runTool(p, "field-calculator", { layer: { id: buffered.id }, field: "sqmi", expression: "$area_sqmi" });
  const area = (await toolResult(p, "Fire stations buffer 1 mi with sqmi")).rows[0].sqmi;
  expect(near(area, ref.buffer.dissolved), `buffer area ${area} vs sf ${ref.buffer.dissolved}`);
  // Dissolve the tracts by county: one area for each of the 82 counties.
  await runTool(p, "dissolve", { layer: { id: "tracts" }, field: "county" });
  const counties = await toolResult(p, "Mississippi tracts dissolved by county");
  expect(counties.rows.length === ref.dissolve.counties, "counties " + counties.rows.length);
  const hinds = counties.rows.find((r) => r.county === "Hinds County");
  expect(hinds?.features === 67, "Hinds tracts " + JSON.stringify(hinds));
  // The log keeps the SQL that ran.
  await openPanel(p, "log");
  await waitText("#log-list", "ST_Union_Agg", p);
  await shot("buffer-dissolve", p);
  await p.context().close();
});

await check("spatial-join", async () => {
  const ref = JSON.parse(await readFile("tests/tools-reference.json", "utf8")).join;
  const p = await openPage();
  await addLibrary(p, "fire_stations_2020");
  // Count the stations each tract contains.
  await p.evaluate(() => window.rumb.app.toolbox.open("spatial-join"));
  await p.selectOption("#tool-layer", "tracts");
  await p.selectOption("#tool-join", "fire_stations_2020");
  await p.selectOption("#tool-predicate", "contains");
  await p.selectOption("#tool-how", "count");
  await p.click("#toolbox-run");
  const { rows } = await toolResult(p, "Mississippi tracts joined with Fire stations");
  const counts = rows.map((r) => r.count);
  expect(rows.length === ref.tracts, "tracts " + rows.length);
  expect(counts.reduce((a, b) => a + b, 0) === ref.stations, "stations counted " + counts.reduce((a, b) => a + b, 0));
  expect(counts.filter((n) => n > 0).length === ref.withStations, "tracts with stations " + counts.filter((n) => n > 0).length);
  expect(rows.find((r) => r.GEOID === ref.most.GEOID)?.count === ref.most.count, "the tract with the most stations");
  await p.context().close();
});

await check("select-by-expression", async () => {
  const p = await openPage();
  const expected = (test) => p.evaluate((src) => window.rumb.app.layerById("tracts").collection.features.filter((f) => new Function("r", "return " + src)(f.properties)).length, test);
  // Select ▸ Select by expression: the field picker and its values build the condition.
  await p.click('.menubar-item[data-menu="select"]');
  await p.locator('.menu-item[data-command="select-expression"]').click();
  await waitText("#toolbox-form h3", "Select by expression", p);
  await p.locator('#toolbox-form .tool-fields:not(.tool-values) .tool-field', { hasText: /^county$/ }).click();
  await p.locator("#toolbox-form .tool-values:not([hidden])").waitFor();
  await p.locator("#tool-expression").pressSequentially(" = ");
  await p.locator("#toolbox-form .tool-values .tool-field", { hasText: "'Adams County'" }).click();
  expect((await p.inputValue("#tool-expression")) === `"county" = 'Adams County'`, "built " + (await p.inputValue("#tool-expression")));
  await p.click("#toolbox-run");
  const adams = await expected("r.county === 'Adams County'");
  await p.waitForFunction((n) => window.rumb.app.selection().length === n, adams);
  // A new condition replaces it; "within" keeps only what is selected and matches.
  await runTool(p, "select-expression", { layer: { id: "tracts" }, expression: "poverty_pct > 30" });
  const poor = await expected("r.poverty_pct > 30");
  await p.waitForFunction((n) => window.rumb.app.selection().length === n, poor);
  await runTool(p, "select-expression", { layer: { id: "tracts" }, expression: "county = 'Hinds County'", mode: "within" });
  const both = await expected("r.poverty_pct > 30 && r.county === 'Hinds County'");
  await p.waitForFunction((n) => window.rumb.app.selection().length === n, both);
  expect(both > 0 && both < poor, "within " + both);
  // Invert, then clear.
  await p.evaluate(() => window.rumb.runCommand("invert-selection"));
  await p.waitForFunction((n) => window.rumb.app.selection().length === n, 878 - both);
  await p.evaluate(() => window.rumb.runCommand("clear-selection"));
  await p.waitForFunction(() => window.rumb.app.selection().length === 0);
  // The map's freehand and radius tools select what they cover.
  await p.evaluate(() => window.rumb.map.jumpTo({ center: [-90.2, 32.3], zoom: 9 }));
  await p.click('[data-mode="lasso"]');
  const box = await p.locator("#map").boundingBox();
  const cx = box.x + box.width / 2,
    cy = box.y + box.height / 2;
  await p.mouse.move(cx + 80, cy);
  await p.mouse.down();
  for (let a = 0.2; a <= 2 * Math.PI + 0.2; a += 0.2) await p.mouse.move(cx + 80 * Math.cos(a), cy + 80 * Math.sin(a));
  await p.mouse.up();
  await p.waitForFunction(() => window.rumb.app.selection().length > 5);
  const lasso = await selectedCount(p);
  await p.click('[data-mode="select-radius"]');
  await p.mouse.click(cx, cy);
  await p.mouse.move(cx + 120, cy, { steps: 4 });
  await waitText("#circle-radius", "mi", p);
  await p.mouse.click(cx + 120, cy);
  await p.waitForFunction((n) => window.rumb.app.selection().length > n, lasso);
  await shot("select-by-expression", p);
  await p.context().close();
});

await check("field-calculator", async () => {
  const ref = JSON.parse(await readFile("tests/tools-reference.json", "utf8")).dissolve;
  const p = await openPage();
  await runTool(p, "dissolve", { layer: { id: "tracts" }, field: "county" });
  const counties = await toolResult(p, "Mississippi tracts dissolved by county");
  // Vector ▸ Field calculator: a new field from a geometry helper.
  await p.click('.menubar-item[data-menu="vector"]');
  await p.locator('.menu-item[data-command="tool:field-calculator"]').click();
  await waitText("#toolbox-form h3", "Field calculator", p);
  await p.selectOption("#tool-layer", counties.id);
  await p.fill("#tool-field", "sqmi");
  await p.locator("#toolbox-form .tool-helpers .tool-field", { hasText: /^\$area_sqmi$/ }).click();
  await p.click("#toolbox-run");
  const { rows } = await toolResult(p, "Mississippi tracts dissolved by county with sqmi");
  const worst = Math.max(...rows.map((r) => Math.abs(r.sqmi - ref.area[r.county]) / ref.area[r.county]));
  expect(rows.length === ref.counties && worst < 1e-3, "county areas differ from sf by up to " + worst);
  // An existing field is replaced in place.
  await runTool(p, "field-calculator", { layer: { id: "tracts" }, field: "county", expression: "upper(county)" });
  const upper = await toolResult(p, "Mississippi tracts with county");
  expect(upper.rows.length === 878 && upper.rows.every((r) => r.county === r.county.toUpperCase()) && !("county_1" in upper.rows[0]), "upper " + JSON.stringify(upper.rows[0]));
  // A mistake says what went wrong, and adds no layer.
  const layers = await p.evaluate(() => window.rumb.state.layers.length);
  await runTool(p, "field-calculator", { layer: { id: "tracts" }, field: "x", expression: "no_such_field + 1" });
  await waitText("#toast", "no_such_field", p);
  expect((await p.evaluate(() => window.rumb.state.layers.length)) === layers, "an error added a layer");
  await p.context().close();
});

await check("tool-history-rerun", async () => {
  const p = await openPage();
  await addLibrary(p, "fire_stations_2020");
  await runTool(p, "buffer", { layer: { id: "fire_stations_2020" }, distance: { value: 1, unit: "mi" } });
  await toolResult(p, "Fire stations buffer 1 mi");
  // Analysis ▸ Tool history lists the run; Open fills its form again.
  await p.click('.menubar-item[data-menu="analysis"]');
  await p.locator('.menu-item[data-command="tool-history"]').click();
  await waitText("#toolbox-history", "Buffer", p);
  await p.locator('#toolbox-history [data-run="0"] button').click();
  await waitText("#toolbox-form h3", "Buffer", p);
  expect((await p.inputValue("#tool-layer")) === "fire_stations_2020" && (await p.inputValue("#tool-distance")) === "1", "the form is not the run's");
  await p.fill("#tool-distance", "2");
  await p.click("#toolbox-run");
  const two = await toolResult(p, "Fire stations buffer 2 mi");
  expect(two.rows.length === 1043, "2 mi buffers " + two.rows.length);
  await p.waitForFunction(() => window.rumb.state.toolRuns.length === 2);
  // Undo takes back the second run (its layer and its history line).
  await p.evaluate(() => window.rumb.runCommand("undo"));
  await p.waitForFunction(() => !window.rumb.state.layers.some((l) => l.name === "Fire stations buffer 2 mi") && window.rumb.state.toolRuns.length === 1);
  // The history is kept with the project.
  await autosaved(p);
  await p.reload();
  await ready(p);
  await p.waitForFunction(() => window.rumb.state.toolRuns?.length === 1 && window.rumb.state.layers.some((l) => l.name === "Fire stations buffer 1 mi"));
  await p.context().close();
});

// ---- Editing (edit/session.js) ----------------------------------------------
/** A map position on the page, for the mouse. */
const pageXY = (p, lonlat) =>
  p.evaluate((ll) => {
    const q = window.rumb.map.project(ll),
      r = window.rumb.map.getCanvas().getBoundingClientRect();
    return [r.left + q.x, r.top + q.y];
  }, lonlat);
/** The map's center on the page, offset by [dx, dy] pixels. */
const mapPoint = (p, dx = 0, dy = 0) =>
  p.evaluate(([dx, dy]) => {
    const r = window.rumb.map.getCanvas().getBoundingClientRect();
    return [r.left + r.width / 2 + dx, r.top + r.height / 2 + dy];
  }, [dx, dy]);
const lonlatAt = (p, [x, y]) =>
  p.evaluate(([x, y]) => {
    const r = window.rumb.map.getCanvas().getBoundingClientRect();
    return window.rumb.map.unproject([x - r.left, y - r.top]).toArray();
  }, [x, y]);
/** A click on the map that is not a double-click. */
const clickMap = async (p, [x, y], options = {}) => {
  await p.mouse.move(x, y, { steps: 2 });
  await p.mouse.click(x, y, options);
  await p.waitForTimeout(350);
};
const dragMap = async (p, [x, y], [dx, dy]) => {
  await p.mouse.move(x, y, { steps: 2 });
  await p.mouse.down();
  await p.mouse.move(x + dx, y + dy, { steps: 14 });
  await p.mouse.up();
  await p.waitForTimeout(250);
};
const editStatus = (p, text) => p.waitForFunction((t) => document.querySelector("#edit-status")?.textContent.includes(t), text);
const editedFeatures = (p) => p.evaluate(() => window.rumb.app.editing.features());
/** Settles the map at a place and zoom. */
const viewAt = async (p, center, zoom) => {
  await p.evaluate(([c, z]) => window.rumb.map.jumpTo({ center: c, zoom: z }), [center, zoom]);
  await p.waitForFunction(() => window.rumb.map.loaded() && !window.rumb.map.isMoving());
  await p.waitForTimeout(300);
};
/** Layer ▸ New layer: name, kind (polygon, line or point) and fields ([name, type]); the session starts. */
async function newEditLayer(p, name, kind, fields = []) {
  await p.click('.menubar-item[data-menu="layer"]');
  await p.locator('.menu-item[data-command="new-layer"]').click();
  await p.fill("#new-layer-name", name);
  await p.check("#new-layer-kind-" + kind);
  // The dialog starts with a text field "name"; this list replaces it.
  await p.locator("#new-layer-fields li button").click();
  for (const [field, type] of fields) {
    await p.click("#new-layer-add-field");
    await p.locator("#new-layer-fields li input").last().fill(field);
    await p.locator("#new-layer-fields li select").last().selectOption(type);
  }
  await p.click("#new-layer-create");
  await p.locator("#edit-bar").waitFor();
  return p.evaluate(() => window.rumb.app.editing.layerId);
}
const tableRowsOf = (p, sql) => p.evaluate(async (q) => (await (await window.rumb.app.ws.db()).query(q)).rows, sql);
/** Fire stations, then an editable copy of them, being edited. */
async function editableStations(p) {
  await addLibrary(p, "fire_stations_2020");
  await p.click('.menubar-item[data-menu="layer"]');
  await p.locator('.menu-item[data-command="editable-copy"]').click();
  expect((await p.inputValue("#copy-layer-name")) === "Fire stations (editable)", "copy name");
  await p.click("#copy-layer-go");
  await p.waitForFunction(() => window.rumb.state.layers.some((l) => l.name === "Fire stations (editable)" && l.collection.features.length === 1043));
  await p.click("#edit-toggle");
  await p.locator("#edit-bar").waitFor();
  return p.evaluate(() => window.rumb.app.editing.layerId);
}

await check("digitize-polygon", async () => {
  const p = await openPage();
  await newEditLayer(p, "Survey areas", "polygon", [["name", "text"], ["visits", "integer"]]);
  await viewAt(p, [-90.18, 32.3], 12);
  await p.click("#edit-tool-add");
  const corners = [await mapPoint(p, -90, -70), await mapPoint(p, 90, -70), await mapPoint(p, 90, 70), await mapPoint(p, -90, 70)];
  for (const c of corners) await clickMap(p, c);
  await clickMap(p, corners[0]);
  // The attribute form checks each field's type.
  await p.locator("#edit-field-name").waitFor();
  await p.fill("#edit-field-name", "North lot");
  await p.fill("#edit-field-visits", "three");
  await p.click("#edit-attributes-save");
  await waitText(".edit-attributes .form-error", "not a number", p);
  await p.fill("#edit-field-visits", "3");
  await p.click("#edit-attributes-save");
  await editStatus(p, "1 feature added, not saved");
  // A shape whose edges cross is not saved.
  const bow = [await mapPoint(p, 120, 100), await mapPoint(p, 220, 180), await mapPoint(p, 220, 100), await mapPoint(p, 120, 180)];
  for (const c of bow) await clickMap(p, c);
  await clickMap(p, bow[0]);
  await p.locator("#edit-field-name").waitFor();
  await p.locator(".edit-attributes button", { hasText: "Skip" }).click();
  await editStatus(p, "2 features added");
  await p.click("#edit-save");
  await waitText("#toast", "not valid (fid 2)", p);
  expect((await p.evaluate(() => window.rumb.state.layers.find((l) => l.editable).collection.features.length)) === 0, "an invalid shape was saved");
  // Undo takes the bowtie back; Save keeps the rest.
  await p.keyboard.press("Escape");
  await p.keyboard.press("ControlOrMeta+z");
  await editStatus(p, "1 feature added");
  await p.click("#edit-save");
  await editStatus(p, "1 feature, no changes");
  const saved = await p.evaluate(() => window.rumb.state.layers.find((l) => l.editable).collection.features);
  expect(saved.length === 1 && saved[0].geometry.type === "Polygon" && saved[0].geometry.coordinates[0].length === 5, "saved shape " + JSON.stringify(saved[0]?.geometry).slice(0, 80));
  expect(saved[0].properties.name === "North lot" && saved[0].properties.visits === 3, "saved attributes " + JSON.stringify(saved[0].properties));
  // Each corner is where it was clicked, or snapped to a tract within the tolerance.
  const placed = await Promise.all(saved[0].geometry.coordinates[0].slice(0, 4).map((c) => pageXY(p, c)));
  expect(corners.every((c) => placed.some((q) => Math.hypot(q[0] - c[0], q[1] - c[1]) <= 12)), "corners not where they were clicked: " + JSON.stringify([corners, placed]));
  // Its table has the fields' types, for Data and SQL.
  await p.waitForFunction(async () => (await window.rumb.app.ws.db()).tables().some((t) => t.name === "survey_areas" && t.rows === 1));
  const [row] = await tableRowsOf(p, "SELECT fid, name, visits, typeof(visits) AS t, ST_GeometryType(geometry) AS g FROM survey_areas");
  expect(row.fid === 1 && row.name === "North lot" && row.visits === 3 && row.t === "BIGINT" && row.g === "POLYGON", "table row " + JSON.stringify(row));
  await openPanel(p, "data");
  await waitText("#table-list", "Editable layer · Survey areas", p);
  await shot("digitize-polygon", p);
  await p.context().close();
});

await check("vertex-edit", async () => {
  const p = await openPage();
  const id = await newEditLayer(p, "Parcels", "polygon");
  await viewAt(p, [-90.18, 32.3], 12);
  await p.click("#edit-tool-add");
  const corners = [await mapPoint(p, -80, -80), await mapPoint(p, 80, -80), await mapPoint(p, 80, 80), await mapPoint(p, -80, 80)];
  for (const c of corners) await clickMap(p, c);
  await clickMap(p, corners[0]);
  await editStatus(p, "1 feature added");
  await p.click("#edit-save");
  await editStatus(p, "1 feature, no changes");
  // Edit: a click on the area opens it; its corners take a drag.
  await p.click("#edit-tool-edit");
  await clickMap(p, await mapPoint(p, 10, 10));
  await p.waitForFunction(() => window.rumb.app.editing.openFids.length === 1);
  const ring = async () => (await editedFeatures(p))[0].geometry.coordinates[0];
  const before = await ring();
  const corner = await pageXY(p, before[1]);
  await dragMap(p, corner, [60, 0]);
  await editStatus(p, "1 feature changed");
  const moved = await ring();
  const target = await lonlatAt(p, [corner[0] + 60, corner[1]]);
  expect(Math.abs(moved[1][0] - target[0]) < 2e-4 && Math.abs(moved[1][1] - before[1][1]) < 2e-4, "the corner did not follow: " + JSON.stringify([before[1], moved[1], target]));
  expect(moved.length === 5, "corners " + moved.length);
  // A midpoint dragged becomes a new vertex; a right-click on one deletes it.
  const mid = await pageXY(p, [(moved[2][0] + moved[3][0]) / 2, (moved[2][1] + moved[3][1]) / 2]);
  await dragMap(p, mid, [0, 40]);
  await p.waitForFunction(() => window.rumb.app.editing.features()[0].geometry.coordinates[0].length === 6);
  const added = (await ring()).find((q) => !moved.some((m) => Math.abs(m[0] - q[0]) < 1e-9 && Math.abs(m[1] - q[1]) < 1e-9));
  await clickMap(p, await pageXY(p, added), { button: "right" });
  await p.waitForFunction(() => window.rumb.app.editing.features()[0].geometry.coordinates[0].length === 5);
  // Undo and redo step through the session.
  await p.keyboard.press("ControlOrMeta+z");
  await p.waitForFunction(() => window.rumb.app.editing.features()[0].geometry.coordinates[0].length === 6);
  await p.evaluate(() => window.rumb.runCommand("redo"));
  await p.waitForFunction(() => window.rumb.app.editing.features()[0].geometry.coordinates[0].length === 5);
  // Dragging inside the area moves all of it.
  const whole = await ring();
  await dragMap(p, await mapPoint(p, -20, 0), [0, 50]);
  await p.waitForFunction(() => window.rumb.app.editing.undoLabel === "move feature");
  const shifted = await ring();
  // Every corner the same way down on the screen (a drag is even in Mercator, not in
  // degrees; terra-draw takes the drag's first pixels as its start).
  const from = await Promise.all(whole.map((q) => pageXY(p, q))),
    to = await Promise.all(shifted.map((q) => pageXY(p, q)));
  const down = to[0][1] - from[0][1];
  expect(down > 35 && to.every((q, i) => Math.abs(q[1] - from[i][1] - down) < 0.5 && Math.abs(q[0] - from[i][0]) < 0.5), "not moved as one: " + JSON.stringify([from, to]));
  await p.click("#edit-save");
  await editStatus(p, "1 feature, no changes");
  const [row] = await tableRowsOf(p, "SELECT ST_NPoints(geometry) AS n FROM parcels");
  expect(Number(row.n) === 5, "saved vertices " + row.n);
  expect(Math.abs((await p.evaluate((id) => window.rumb.app.layerById(id).collection.features[0].geometry.coordinates[0][0][1], id)) - shifted[0][1]) < 1e-9, "saved shape is not the moved one");
  await shot("vertex-edit", p);
  await p.context().close();
});

await check("snap", async () => {
  const p = await openPage();
  await addLibrary(p, "fire_stations_2020");
  await newEditLayer(p, "Hydrants", "point");
  const station = await p.evaluate(() => window.rumb.app.layerById("fire_stations_2020").collection.features[0].geometry.coordinates);
  await viewAt(p, station, 15);
  await p.click("#edit-tool-add");
  const at = await pageXY(p, station);
  // 6 px off: the point lands on the station.
  await clickMap(p, [at[0] + 5, at[1] + 3]);
  await editStatus(p, "1 feature added");
  let [snapped] = await editedFeatures(p);
  expect(snapped.geometry.coordinates[0] === station[0] && snapped.geometry.coordinates[1] === station[1], "not snapped: " + JSON.stringify([snapped.geometry.coordinates, station]));
  // With snapping off it lands where it was clicked.
  await p.click("#edit-snap");
  expect((await p.getAttribute("#edit-snap", "aria-pressed")) === "false", "snapping still on");
  await clickMap(p, [at[0] + 5, at[1] + 3]);
  await editStatus(p, "2 features added");
  const loose = await pageXY(p, (await editedFeatures(p))[1].geometry.coordinates);
  // At the click (WebKit truncates the mouse to whole pixels: up to √2 px off), not on the station.
  expect(Math.hypot(loose[0] - at[0] - 5, loose[1] - at[1] - 3) < 1.5 && Math.hypot(loose[0] - at[0], loose[1] - at[1]) > 4, "snapped with snapping off: " + JSON.stringify([loose, at]));
  // Snapping to an edge: a line's end lands on a tract boundary.
  await p.click("#edit-snap");
  const edge = await p.evaluate((s) => {
    const app = window.rumb.app;
    const tract = app.layerById(app.ws.ref.id).collection.features.find((f) => f.geometry.type === "Polygon");
    const [a, b] = tract.geometry.coordinates[0];
    return { a, b, mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], center: s };
  }, station);
  await viewAt(p, edge.mid, 16);
  const mid = await pageXY(p, edge.mid);
  await clickMap(p, [mid[0] + 2, mid[1] - 4]);
  await editStatus(p, "3 features added");
  const onEdge = (await editedFeatures(p))[2].geometry.coordinates;
  // The distance from the point to the segment a–b, in degrees.
  const { a, b } = edge;
  const t = ((onEdge[0] - a[0]) * (b[0] - a[0]) + (onEdge[1] - a[1]) * (b[1] - a[1])) / ((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2);
  const off = Math.hypot(a[0] + t * (b[0] - a[0]) - onEdge[0], a[1] + t * (b[1] - a[1]) - onEdge[1]);
  expect(off < 1e-7, "not on the tract's edge: " + off);
  await p.context().close();
});

await check("attribute-edit", async () => {
  const p = await openPage();
  await editableStations(p);
  const first = await p.evaluate(() => window.rumb.app.editing.features()[0]);
  // A click on a station while editing opens it for editing, not a popup.
  await viewAt(p, first.geometry.coordinates, 14);
  await clickMap(p, await pageXY(p, first.geometry.coordinates));
  await p.waitForFunction((fid) => window.rumb.app.editing.openFids.includes(fid), first.fid);
  expect(!(await p.locator(".maplibregl-popup").count()), "identify opened while editing");
  // The attribute form of the open feature.
  await p.click("#edit-attributes");
  await p.fill("#edit-field-city", "Gulfport");
  await p.click("#edit-attributes-save");
  await editStatus(p, "1 feature changed");
  // A cell of the attribute table changes on a double-click.
  await p.click('#toolbar [data-command="attribute-table"]');
  await p.locator(".grid-row").first().waitFor();
  // The table is long: search brings the station's row into view.
  await p.fill("#table-search", first.properties.name);
  // The search applies after a pause in typing: wait for the table to show only that row.
  await p.waitForFunction((fid) => {
    const rows = document.querySelectorAll(".grid-row");
    return rows.length === 1 && rows[0].dataset.fid === String(fid);
  }, first.fid);
  const col = await p.evaluate(() => [...document.querySelectorAll(".grid-head-cell")].findIndex((c) => c.dataset.col === "name"));
  expect(col >= 0, "no name column");
  // Selecting a row never moves the rows (at any width of the bar), so the
  // second click of a double-click lands where the first did.
  const shifted = await p.evaluate(async (fid) => {
    const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const style = document.head.appendChild(document.createElement("style"));
    const top = () => document.querySelector(".grid").getBoundingClientRect().top;
    const out = [];
    for (let w = 360; w <= 1100; w += 20) {
      style.textContent = `.table-bar { width: ${w}px; box-sizing: border-box; }`;
      window.rumb.runCommand("clear-selection");
      await frame();
      const before = top();
      window.rumb.app.selectFeature(String(fid));
      await frame();
      if (top() !== before) out.push(w);
    }
    style.remove();
    window.rumb.runCommand("clear-selection");
    await frame();
    return out;
  }, first.fid);
  expect(!shifted.length, "selecting a row moved the table at bar widths " + shifted.join(", "));
  await p.locator(`.grid-row[data-fid="${first.fid}"] .grid-cell[data-col="${col}"]`).dblclick();
  await p.locator(".grid-input").fill("Station");
  // The edit session redraws the table as it changes: an open cell keeps its box and what was typed.
  await p.evaluate(() => window.rumb.app.table.render());
  expect((await p.inputValue(".grid-input")) === "Station", "the cell's box lost what was typed");
  await p.locator(".grid-input").fill("Station One");
  await p.keyboard.press("Enter");
  await p.waitForFunction((fid) => window.rumb.app.editing.features().find((f) => f.fid === fid).properties.name === "Station One", first.fid);
  await p.fill("#table-search", "Station One");
  await waitText(`.grid-row[data-fid="${first.fid}"]`, "Station One", p);
  await editStatus(p, "1 feature changed");
  await p.click("#edit-save");
  await editStatus(p, "1,043 features, no changes");
  const [row] = await tableRowsOf(p, "SELECT name, city FROM fire_stations_editable WHERE fid = " + first.fid);
  expect(row.name === "Station One" && row.city === "Gulfport", "saved row " + JSON.stringify(row));
  // The library layer itself is as it was.
  expect((await p.evaluate(() => window.rumb.app.layerById("fire_stations_2020").collection.features[0].properties.name)) === first.properties.name, "the library layer changed");
  await shot("attribute-edit", p);
  await p.context().close();
});

await check("discard", async () => {
  const p = await openPage();
  const id = await editableStations(p);
  const count = () => p.evaluate((id) => window.rumb.app.layerById(id).collection.features.length, id);
  const fid = await p.evaluate(() => window.rumb.app.editing.features()[4].fid);
  const remove = async () => {
    await p.evaluate((fid) => window.rumb.app.editing.open([fid]), fid);
    await p.locator("#map canvas").focus();
    await p.keyboard.press("Delete");
    await editStatus(p, "1 feature deleted");
  };
  await remove();
  expect((await editedFeatures(p)).length === 1042 && (await count()) === 1043, "deleting reached the layer before saving");
  await p.click("#edit-discard");
  await editStatus(p, "1,043 features, no changes");
  // Stopping with unsaved edits asks: Discard keeps the layer as it was…
  await remove();
  await p.click("#edit-stop");
  await p.click("#edit-stop-discard");
  await p.waitForFunction(() => !window.rumb.app.editing && !document.querySelector("#edit-bar"));
  expect((await count()) === 1043, "discarded edits were kept");
  // …Save keeps the edits, and the project's undo takes them back.
  await p.click("#edit-toggle");
  await p.locator("#edit-bar").waitFor();
  await remove();
  await p.click("#edit-stop");
  await p.click("#edit-stop-save");
  await p.waitForFunction(() => !window.rumb.app.editing);
  expect((await count()) === 1042, "saved edits were lost");
  await p.waitForFunction(async () => (await window.rumb.app.ws.db()).tables().some((t) => t.name === "fire_stations_editable" && t.rows === 1042));
  await autosaved(p);
  await p.click('.menubar-item[data-menu="edit"]');
  await waitText('.menu-item[data-command="undo"]', "Undo save edits to Fire stations (editable)", p);
  await p.locator('.menu-item[data-command="undo"]').click();
  await p.waitForFunction((id) => window.rumb.app.layerById(id)?.collection.features.length === 1043, id);
  await p.waitForFunction(async () => (await window.rumb.app.ws.db()).tables().some((t) => t.name === "fire_stations_editable" && t.rows === 1043));
  await p.context().close();
});

await check("edits-survive-reload", async () => {
  const p = await openPage();
  const id = await newEditLayer(p, "Trails", "line", [["trail", "text"], ["opened", "date"]]);
  await viewAt(p, [-89.6, 31.3], 12);
  await p.click("#edit-tool-add");
  const pts = [await mapPoint(p, -100, 40), await mapPoint(p, 0, -30), await mapPoint(p, 100, 20)];
  for (const c of pts) await clickMap(p, c);
  await clickMap(p, pts[2]);
  await p.fill("#edit-field-trail", "Longleaf");
  await p.fill("#edit-field-opened", "2026-04-18");
  await p.click("#edit-attributes-save");
  await p.click("#edit-save");
  await editStatus(p, "1 feature, no changes");
  // An unsaved line is not kept.
  const more = [await mapPoint(p, -60, 80), await mapPoint(p, 60, 80)];
  for (const c of more) await clickMap(p, c);
  await clickMap(p, more[1]);
  await p.locator(".edit-attributes button", { hasText: "Skip" }).click();
  await editStatus(p, "1 feature added, not saved");
  await autosaved(p);
  await p.reload();
  await ready(p);
  await p.waitForFunction((id) => window.rumb.app.layerById(id)?.collection.features.length === 1, id, { timeout: 60000 });
  const f = await p.evaluate((id) => window.rumb.app.layerById(id).collection.features[0], id);
  expect(f.geometry.type === "LineString" && f.geometry.coordinates.length === 3 && f.properties.trail === "Longleaf" && f.properties.opened === "2026-04-18", "kept feature " + JSON.stringify(f).slice(0, 160));
  // Its table comes back when the database opens, with the date typed.
  await p.waitForFunction(async () => (await window.rumb.app.ws.db()).tables().some((t) => t.name === "trails" && t.rows === 1), null, { timeout: 60000 });
  const [row] = await tableRowsOf(p, "SELECT trail, typeof(opened) AS t, CAST(opened AS VARCHAR) AS d FROM trails");
  expect(row.trail === "Longleaf" && row.t === "DATE" && row.d === "2026-04-18", "table " + JSON.stringify(row));
  // Editing again picks up where the saved layer is.
  await p.evaluate((id) => window.rumb.app.startEditing(id), id);
  await editStatus(p, "1 feature, no changes");
  await p.context().close();
});

// ---- Rasters: GeoTIFF files and URLs (tests/fixtures/rasters, from
// scripts/make-raster-fixtures.R: a DEM in NAD83 longitude/latitude with a
// nodata corner, and a colour picture in UTM zone 15N).
const rasterFixture = (name) => fixture("rasters/" + name);
const rasterLayers = (p) => p.evaluate(() => window.rumb.state.layers.filter((l) => l.raster).map((l) => ({ id: l.id, name: l.name, ...l.raster })));
/** The map's colours at [lon, lat] points, once its tiles have drawn. */
async function mapColors(p, points) {
  // A repaint, then the next idle: new tiles a look asked for have drawn by then.
  await p.evaluate(() => new Promise((r) => {
    const map = window.rumb.map;
    map.once("idle", r);
    map.triggerRepaint();
  }));
  await p.waitForFunction(() => window.rumb.map.loaded() && window.rumb.map.areTilesLoaded(), null, { timeout: 30000 });
  return p.evaluate(async (points) => {
    const map = window.rumb.map,
      c = map.getCanvas();
    const g = new OffscreenCanvas(c.width, c.height).getContext("2d");
    g.drawImage(await createImageBitmap(c), 0, 0);
    const k = c.width / c.clientWidth;
    return points.map(([lon, lat]) => {
      const at = map.project([lon, lat]);
      return [...g.getImageData(Math.round(at.x * k), Math.round(at.y * k), 1, 1).data.slice(0, 3)];
    });
  }, points);
}
/** The map's colours once `ok(colours)` holds (new tiles replace old ones a little after idle), or the last ones read. */
async function mapColorsUntil(p, points, ok, timeout = 15000) {
  const end = Date.now() + timeout;
  let colors = await mapColors(p, points);
  while (!ok(colors) && Date.now() < end) {
    await p.waitForTimeout(250);
    colors = await mapColors(p, points);
  }
  return colors;
}
const colorGap = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
// Inside the DEM, and in its nodata corner (north-west).
const DEM_INSIDE = [-90.2, 32.3],
  DEM_NODATA = [-90.295, 32.395];

await check("raster-import", async () => {
  const p = await openPage();
  await p.setInputFiles("#file-picker", [rasterFixture("dem-jackson.tif"), rasterFixture("rgb-jackson.tif")]);
  await waitText("#toast", "Added 2 rasters", p);
  const [dem, rgb] = await rasterLayers(p);
  const near = (a, b, eps) => a.every((v, i) => Math.abs(v - b[i]) < eps);
  expect(
    dem.name === "dem-jackson" && dem.epsg === 4269 && dem.width === 360 && dem.height === 270 && dem.bands === 1 && dem.dtype === "float32" && dem.nodata === -9999 && dem.overviews === 2,
    "DEM " + JSON.stringify({ ...dem, stats: undefined }),
  );
  expect(near(dem.bbox, [-90.3, 32.25, -90.1, 32.4], 1e-6), "DEM extent " + dem.bbox);
  expect(dem.style.mode === "single" && dem.style.ramp === "terrain" && dem.stats[0].min > 70 && dem.stats[0].max < 140, "DEM look " + JSON.stringify(dem.style));
  // The colour picture is in UTM zone 15N: its extent comes back in degrees.
  expect(rgb.epsg === 26915 && rgb.bands === 3 && rgb.style.mode === "rgb" && near(rgb.bbox, [-90.3045, 32.2454, -90.0953, 32.4045], 1e-3), "RGB " + JSON.stringify({ ...rgb, stats: undefined }));
  // The DEM draws where it has values and leaves its nodata corner to the map below.
  await p.evaluate((id) => window.rumb.app.toggleLayer(id), rgb.id);
  await p.evaluate(() => window.rumb.map.jumpTo({ center: [-90.2, 32.325], zoom: 11 }));
  const shown = await mapColors(p, [DEM_INSIDE, DEM_NODATA]);
  await p.evaluate((id) => window.rumb.app.toggleLayer(id), dem.id);
  const hidden = await mapColors(p, [DEM_INSIDE, DEM_NODATA]);
  expect(colorGap(shown[0], hidden[0]) > 40, "the DEM did not draw: " + shown[0] + " vs " + hidden[0]);
  expect(colorGap(shown[1], hidden[1]) < 12, "the nodata corner drew: " + shown[1] + " vs " + hidden[1]);
  await p.evaluate((id) => window.rumb.app.toggleLayer(id), dem.id);
  // Its row legend has the stretch's ends; Source says what the file holds.
  await waitText(`[data-legend-for="${dem.id}"]`, "121", p);
  await p.evaluate((id) => window.rumb.app.focusLayer(id), dem.id);
  await openPanel(p, "style");
  await p.click("#ptab-source");
  await waitText("#source-info", "360 × 270, 1 band of float32", p);
  await waitText("#source-info", "EPSG:4269", p);
  // Pixel values for a point: the worker reads the full-resolution image.
  const values = await p.evaluate(
    ([id, pts]) => window.rumb.app.rasters().then((m) => m.values(id, pts, window.rumb.app.rasterLookup)),
    [dem.id, [DEM_INSIDE, DEM_NODATA, [-80, 30]]],
  );
  // A value per band; null at nodata, and no values off the raster.
  expect(values[0]?.[0] > 70 && values[0][0] < 140 && values[1]?.[0] === null && values[2] === null, "values " + JSON.stringify(values));
  await shot("raster-import", p);
  await p.context().close();
});

await check("raster-style", async () => {
  const p = await openPage();
  await p.setInputFiles("#file-picker", rasterFixture("dem-jackson.tif"));
  await waitText("#toast", "Added 1 raster", p);
  const [dem] = await rasterLayers(p);
  await p.evaluate(() => window.rumb.map.jumpTo({ center: [-90.2, 32.325], zoom: 11 }));
  await openPanel(p, "style");
  await p.click("#ptab-symbology");
  await p.locator("#raster-mode").waitFor();
  // The feature controls make way for the raster's.
  expect(!(await p.locator("#measure").isVisible()), "feature symbology still shown");
  const tile = () => p.evaluate((id) => window.rumb.app.atlas.rasterOf(id).tiles[0], dem.id);
  const before = await tile();
  const [terrain] = await mapColors(p, [DEM_INSIDE]);
  // Another ramp: new tiles, other colours.
  await p.click('[data-ramp="magma"]');
  await p.waitForFunction(([id, t]) => window.rumb.app.atlas.rasterOf(id).tiles[0] !== t, [dem.id, before]);
  const [magma] = await mapColorsUntil(p, [DEM_INSIDE], ([c]) => colorGap(terrain, c) > 60);
  expect(colorGap(terrain, magma) > 60, "the ramp did not change the colours: " + terrain + " vs " + magma);
  // A custom stretch keeps the values typed.
  await p.selectOption("#raster-stretch", "custom");
  await p.fill("#raster-min", "90");
  await p.press("#raster-min", "Enter");
  await p.waitForFunction((id) => window.rumb.app.layerById(id).raster.style.min === 90, dem.id);
  await waitText("#legend", "90", p);
  // Undo puts the ramp's stretch back.
  await p.evaluate(() => window.rumb.app.runCommand("undo"));
  await p.waitForFunction((id) => window.rumb.app.layerById(id).raster.style.stretch !== "custom" || window.rumb.app.layerById(id).raster.style.min !== 90, dem.id);
  // Hillshade: grey, lit from the north-west, and still clear at nodata.
  const coloured = await tile();
  await p.selectOption("#raster-mode", "hillshade");
  await p.locator("#raster-azimuth").waitFor();
  await waitText("#legend", "Hillshade of band 1", p);
  await p.waitForFunction(([id, t]) => window.rumb.app.atlas.rasterOf(id).tiles[0] !== t, [dem.id, coloured]);
  const grey = ([c]) => Math.abs(c[0] - c[1]) < 6 && Math.abs(c[1] - c[2]) < 6;
  const [shade, corner] = await mapColorsUntil(p, [DEM_INSIDE, DEM_NODATA], grey);
  expect(Math.abs(shade[0] - shade[1]) < 6 && Math.abs(shade[1] - shade[2]) < 6, "hillshade is not grey: " + shade);
  await p.evaluate((id) => window.rumb.app.toggleLayer(id), dem.id);
  const [, below] = await mapColors(p, [DEM_INSIDE, DEM_NODATA]);
  expect(colorGap(corner, below) < 12, "hillshade drew in the nodata corner: " + corner + " vs " + below);
  await p.context().close();
});

await check("raster-reload", async () => {
  const p = await openPage();
  await p.setInputFiles("#file-picker", rasterFixture("dem-jackson.tif"));
  await waitText("#toast", "Added 1 raster", p);
  const [dem] = await rasterLayers(p);
  await openPanel(p, "style");
  await p.click("#ptab-symbology");
  await p.click('[data-ramp="viridis"]');
  await p.waitForFunction((id) => window.rumb.app.layerById(id).raster.style.ramp === "viridis", dem.id);
  await autosaved(p);
  // The file is kept on this device with the project, and draws again after a reload.
  await p.reload();
  await ready(p);
  await waitText("#toast", "Reopened Untitled", p);
  const [back] = await rasterLayers(p);
  expect(back?.id === dem.id && back.style.ramp === "viridis", "raster after reload " + JSON.stringify(back?.style));
  await p.evaluate(() => window.rumb.map.jumpTo({ center: [-90.2, 32.325], zoom: 11 }));
  const [drawn] = await mapColors(p, [DEM_INSIDE]);
  await p.evaluate((id) => window.rumb.app.toggleLayer(id), dem.id);
  const [under] = await mapColors(p, [DEM_INSIDE]);
  expect(colorGap(drawn, under) > 40, "the raster did not draw after reload");
  await p.evaluate((id) => window.rumb.app.toggleLayer(id), dem.id);
  // A .rumb project carries the GeoTIFF, and opens with it.
  const [saved] = await Promise.all([p.waitForEvent("download"), p.evaluate(() => window.rumb.app.runCommand("save"))]);
  const bytes = await readFile(await saved.path());
  const q = await openPage();
  await restore(q, bytes, "raster.rumb");
  const [opened] = await rasterLayers(q);
  expect(opened?.id === dem.id && opened.style.ramp === "viridis", "raster from the project file " + JSON.stringify(opened?.style));
  const size = await q.evaluate((id) => window.rumb.app.rasterFiles.get(id)?.size, dem.id);
  expect(size === dem.size, "project file raster size " + size + " vs " + dem.size);
  await q.context().close();
  await p.context().close();
});

// A cloud-optimized GeoTIFF read from a server by range requests.
await check("raster-url", async () => {
  const p = await openPage();
  const url = services.origin + "/cog/dem-jackson.tif";
  const conn = await connect(p, url);
  const from = services.requests.length;
  await p.click(`${conn} [data-web-geotiff]`);
  await p.waitForFunction(() => window.rumb.state.layers.some((l) => l.raster?.url));
  const [layer] = await rasterLayers(p);
  expect(layer.url === url && layer.width === 360 && layer.overviews === 2, "COG " + JSON.stringify({ ...layer, stats: undefined }));
  await p.evaluate(() => window.rumb.map.jumpTo({ center: [-90.2, 32.325], zoom: 11 }));
  const [drawn] = await mapColors(p, [DEM_INSIDE]);
  await p.evaluate((id) => window.rumb.app.toggleLayer(id), layer.id);
  const [under] = await mapColors(p, [DEM_INSIDE]);
  expect(colorGap(drawn, under) > 40, "the COG did not draw");
  // Read in pieces, never whole.
  const reads = services.requests.slice(from).filter((r) => r === "/cog/dem-jackson.tif");
  expect(reads.length > 1, "COG requests " + reads.length);
  // A server that does not let the browser read it: a message, no layer.
  await connect(p, services.origin + "/blocked/cog/dem-jackson.tif").then((c) => p.click(`${c} [data-web-geotiff]`));
  await waitText("#toast", "rumb has no proxy", p);
  expect((await rasterLayers(p)).length === 1, "a blocked COG was added");
  await p.context().close();
});

// Identify on a raster: the values of its bands where you click.
await check("raster-identify", async () => {
  const p = await openPage();
  await p.setInputFiles("#file-picker", rasterFixture("dem-jackson.tif"));
  await waitText("#toast", "Added 1 raster", p);
  const [dem] = await rasterLayers(p);
  await p.evaluate((id) => window.rumb.app.focusLayer(id), dem.id);
  await p.evaluate(([lon, lat]) => window.rumb.map.jumpTo({ center: [lon, lat], zoom: 12 }), DEM_INSIDE);
  await p.evaluate(() => window.rumb.runCommand("tool-identify"));
  await clickMap(p, await mapPoint(p));
  const pixel = p.locator(`[data-popup="raster"] [data-pixel="${dem.id}"]`);
  await pixel.waitFor();
  const [expected] = await p.evaluate(
    ([id, pt]) => window.rumb.app.rasters().then((m) => m.values(id, [pt], window.rumb.app.rasterLookup)),
    [dem.id, await p.evaluate(() => window.rumb.map.getCenter().toArray())],
  );
  const shown = Number((await pixel.locator("dd").textContent()).replace(/,/g, ""));
  expect(Math.abs(shown - expected[0]) < 0.01 && shown > 70 && shown < 140, "identified " + shown + " vs " + expected);
  // In the nodata corner it says so.
  await p.evaluate(([lon, lat]) => window.rumb.map.jumpTo({ center: [lon, lat], zoom: 14 }), DEM_NODATA);
  await clickMap(p, await mapPoint(p));
  await p.waitForFunction(() => document.querySelector('[data-popup="raster"] dd')?.textContent === "no data");
  await p.context().close();
});

// Elevation as 3D terrain: terrarium tiles from the worker lift the map.
await check("raster-terrain", async () => {
  const p = await openPage();
  await p.setInputFiles("#file-picker", rasterFixture("dem-jackson.tif"));
  await waitText("#toast", "Added 1 raster", p);
  const [dem] = await rasterLayers(p);
  await p.evaluate(([lon, lat]) => window.rumb.map.jumpTo({ center: [lon, lat], zoom: 12 }), DEM_INSIDE);
  await openPanel(p, "style");
  await p.click("#ptab-symbology");
  await p.check("#raster-terrain");
  await p.waitForFunction(() => window.rumb.map.getTerrain() && window.rumb.map.getPitch() > 0);
  await p.locator("#raster-terrain-scale").waitFor();
  // Heights come back from the terrain where the DEM has them (metres × the scale).
  await p.waitForFunction(
    ([lon, lat]) => window.rumb.map.areTilesLoaded() && (window.rumb.map.queryTerrainElevation([lon, lat]) ?? 0) > 50,
    DEM_INSIDE,
    { timeout: 30000 },
  );
  // A taller scale: the terrain is set again with it, and its tiles load.
  await p.locator("#raster-terrain-scale").fill("3");
  await p.locator("#raster-terrain-scale").dispatchEvent("change");
  await p.waitForFunction(
    (id) => window.rumb.map.getTerrain()?.exaggeration === 3 && window.rumb.map.isSourceLoaded("dem-" + id),
    dem.id,
    { timeout: 30000 },
  );
  await shot("raster-terrain", p);
  // Hidden, the terrain goes with it.
  await p.evaluate((id) => window.rumb.app.toggleLayer(id), dem.id);
  await p.waitForFunction(() => !window.rumb.map.getTerrain());
  await p.context().close();
});

// The map's PNG export has the raster in it.
await check("raster-in-png", async () => {
  const p = await openPage();
  await p.setInputFiles("#file-picker", rasterFixture("dem-jackson.tif"));
  await waitText("#toast", "Added 1 raster", p);
  const [dem] = await rasterLayers(p);
  await p.evaluate(([lon, lat]) => window.rumb.map.jumpTo({ center: [lon, lat], zoom: 11 }), DEM_INSIDE);
  await mapColors(p, [DEM_INSIDE]);
  const shown = await download("#export-map", p);
  await p.evaluate((id) => window.rumb.app.toggleLayer(id), dem.id);
  await mapColors(p, [DEM_INSIDE]);
  const hidden = await download("#export-map", p);
  expect(shown.subarray(1, 4).toString() === "PNG", "not a PNG");
  // The middle of the picture differs where the DEM is drawn.
  const gap = await p.evaluate(async ([a, b]) => {
    const middle = async (b64) => {
      const img = await createImageBitmap(await (await fetch("data:image/png;base64," + b64)).blob());
      const g = new OffscreenCanvas(img.width, img.height).getContext("2d");
      g.drawImage(img, 0, 0);
      return g.getImageData(Math.round(img.width / 2) - 20, Math.round(img.height / 2) - 20, 40, 40).data;
    };
    const [x, y] = [await middle(a), await middle(b)];
    let sum = 0;
    for (let i = 0; i < x.length; i += 4) sum += Math.abs(x[i] - y[i]) + Math.abs(x[i + 1] - y[i + 1]) + Math.abs(x[i + 2] - y[i + 2]);
    return sum / (x.length / 4);
  }, [shown.toString("base64"), hidden.toString("base64")]);
  expect(gap > 30, "the PNG's middle barely changed without the raster: " + gap.toFixed(1));
  await p.context().close();
});

// Zonal statistics and sampling, checked against terra (scripts/reference-rasters.R).
await check("zonal-stats", async () => {
  const ref = JSON.parse(await readFile("tests/rasters-reference.json", "utf8"));
  const p = await openPage();
  await p.setInputFiles("#file-picker", rasterFixture("dem-jackson.tif"));
  await waitText("#toast", "Added 1 raster", p);
  const [dem] = await rasterLayers(p);
  // Raster ▸ Zonal statistics opens the tool on the raster.
  await p.click('.menubar-item[data-menu="raster"]');
  await p.locator('.menu-item[data-command="tool:zonal-stats"]').click();
  await waitText("#toolbox-form h3", "Zonal statistics", p);
  expect((await p.inputValue("#tool-raster")) === dem.id, "raster input " + (await p.inputValue("#tool-raster")));
  await p.selectOption("#tool-layer", "tracts");
  await p.click("#toolbox-run");
  const { rows } = await toolResult(p, "Mississippi tracts · dem-jackson statistics");
  expect(rows.length === 878, "tracts " + rows.length);
  const zones = Object.entries(ref.zonal.zones);
  const off = [];
  for (const [geoid, z] of zones) {
    const r = rows.find((x) => x.GEOID === geoid);
    const ok =
      r && r.z_count === z.count && near(r.z_sum, z.sum, 1e-6) && near(r.z_mean, z.mean, 1e-6) && near(r.z_min, z.min, 1e-6) && near(r.z_max, z.max, 1e-6) && Math.abs(r.z_std - z.std) < 1e-4;
    if (!ok) off.push(geoid + " " + JSON.stringify(r && { count: r.z_count, mean: r.z_mean, std: r.z_std }) + " vs " + JSON.stringify(z));
  }
  expect(!off.length, off.length + " of " + zones.length + " zones differ from terra: " + off.slice(0, 2).join("; "));
  // Tracts off the raster have no cells.
  const withCells = rows.filter((r) => r.z_count > 0).length;
  expect(withCells === ref.zonal.withCells, "tracts with cells " + withCells);
  // Sampling at the fire stations.
  await addLibrary(p, "fire_stations_2020");
  await runTool(p, "sample-raster", { raster: dem.id, layer: { id: "fire_stations_2020" } });
  const sampled = (await toolResult(p, "Fire stations · dem-jackson values")).rows;
  const values = sampled.map((r) => r.value).filter((v) => v != null);
  const sum = values.reduce((a, b) => a + b, 0);
  expect(sampled.length === ref.sample.stations && values.length === ref.sample.withValues && near(sum, ref.sample.sum, 1e-6), "sampled " + values.length + " values, sum " + sum);
  await p.context().close();
});

// ---- print layouts -------------------------------------------------------------
/** The Print layout beside the map (key 5, which the keys check presses); a template when given. */
async function printLayout(p, template) {
  await p.evaluate(() => window.rumb.runCommand("layout-print"));
  await p.locator("#print-panel").waitFor();
  if (template) {
    await p.click(`#print-empty [data-template="${template}"]`);
    await p.locator("#print-map canvas.maplibregl-canvas").waitFor();
  }
  // waitForFunction does not await a promise: checks wait on window.__print, set here.
  await p.evaluate(async () => (window.__print = await window.rumb.app.loadPrint()));
}
const shownLayout = (p) => p.evaluate(async () => (await window.rumb.app.loadPrint()).layout());
const layoutItem = async (p, id) => (await shownLayout(p)).items.find((i) => i.id === id);
/** CSS px per mm of the page on screen. */
const pageScale = async (p) => (await p.locator("#print-page").boundingBox()).width / (await p.evaluate(async () => (await window.rumb.print()).pageSize((await window.rumb.app.loadPrint()).layout().page).w));
// The panel redraws its items when a selection or the layout changes, so an
// element found a moment ago can be replaced (WebKit on CI caught a resize
// handle between two draws): wait until it shows, and ask again if it went.
const middleOf = async (p, selector) => {
  for (let i = 0; i < 20; i++) {
    const at = p.locator(selector).first();
    await at.waitFor({ state: "visible", timeout: 10000 }).catch((e) => {
      throw new Error(selector + " is not shown: " + e.message.split("\n")[0]);
    });
    const b = await at.boundingBox();
    if (b) return [b.x + b.width / 2, b.y + b.height / 2];
    await p.waitForTimeout(50);
  }
  throw new Error(selector + " never settled on the page");
};
async function dragBy(p, selector, dx, dy, { alt = false, pressed, during } = {}) {
  const [x, y] = await middleOf(p, selector);
  await p.mouse.move(x, y);
  await p.mouse.down();
  if (pressed) await pressed();
  if (alt) await p.keyboard.down("Alt");
  await p.mouse.move(x + dx, y + dy, { steps: 8 });
  if (during) await during();
  await p.mouse.up();
  if (alt) await p.keyboard.up("Alt");
}
/** Waits until the map frame has left (or joined) the main map's view. */
const frameFollows = (p, follow) =>
  p.waitForFunction((f) => window.__print.layout().items.find((i) => i.id === "map").follow === f, follow).catch(() => {
    throw new Error(follow ? "the frame does not follow the main map" : "the pan inside the frame was lost: it still follows the main map");
  });

await check("layout-template", async () => {
  const p = await openPage();
  await printLayout(p);
  // No layout yet: the templates on the stage.
  expect((await p.locator("#print-empty [data-template]").count()) === 5, "five templates");
  await p.click('#print-empty [data-template="landscape"]');
  await p.locator("#print-map canvas.maplibregl-canvas").waitFor();
  const l = await shownLayout(p);
  const types = l.items.map((i) => i.type).sort().join();
  expect(l.page.orientation === "landscape" && l.page.size === "letter", "page " + JSON.stringify(l.page));
  expect(types === "credits,date,legend,map,north,scalebar,subtitle,title", "items " + types);
  // The title comes from the map's, the legend from the layers shown.
  const title = l.items.find((i) => i.id === "title").text;
  expect(title && title === (await p.textContent("#map-title")), "title " + title);
  await p.locator("#print-preflight").waitFor({ state: "attached" });
  expect(!(await p.textContent("#print-props")).includes("no layers"), "the legend has the layers");
  // The live frame follows the main map until it is panned.
  const before = await p.evaluate(async () => (await window.rumb.app.loadPrint()).frameMap().getCenter().toArray());
  await p.evaluate(() => window.rumb.map.jumpTo({ center: [-89.6, 32.6] }));
  await p.waitForFunction((b) => Math.abs(window.__print.frameMap().getCenter().lng - b[0]) > 0.1, before);
  // Layouts are part of the project: kept on reload.
  await autosaved(p);
  await p.reload();
  await ready(p);
  await waitText("#toast", "Reopened", p);
  const back = await p.evaluate(() => window.rumb.state.layouts.map((x) => x.page.orientation + " " + x.items.length));
  expect(back.join() === "landscape 8", "layouts after reload " + back);
  await shot("layout-template", p);
  await p.context().close();
});

// Every live map frame sits exactly on its item.
await check("layout-frames", async () => {
  const p = await openPage();
  await printLayout(p, "twoMaps");
  await p.waitForFunction(() => document.querySelectorAll("#print-maps .print-map canvas.maplibregl-canvas").length === 2);
  const off = await p.evaluate(() =>
    [...document.querySelectorAll("#print-maps .print-map")].map((el) => {
      const a = el.getBoundingClientRect(),
        b = document.querySelector(`.print-item[data-item="${el.dataset.mapId}"]`).getBoundingClientRect();
      return Math.round(Math.max(Math.abs(a.top - b.top), Math.abs(a.left - b.left), Math.abs(a.width - b.width)));
    }),
  );
  expect(off.length === 2 && off.every((d) => d <= 1), "map frames away from their items, in px: " + off);
  // A label prints when asked: the grip shows it as it prints, and the PDF holds its text.
  await p.locator(".print-item.is-map .print-grip").first().click();
  await p.fill("#print-map-name", "Poverty rate");
  await p.check("#print-map-label");
  await p.locator(".print-grip.printed", { hasText: "Poverty rate" }).waitFor();
  await shot("layout-frames", p);
  const pdf = await PDFDocument.load(await download("#print-pdf", p));
  expect(pdf.getPageCount() === 1, "one page");
  await p.context().close();
});

// The press that leaves a field also has to land on what was pressed.
await check("layout-first-click", async () => {
  const p = await openPage();
  await printLayout(p, "portrait");
  const press = async (selector) => {
    const [x, y] = await middleOf(p, selector);
    await p.mouse.move(x, y);
    await p.mouse.down();
    await p.waitForTimeout(60);
    await p.mouse.up();
  };
  // A button in the bar.
  await p.fill("#print-name", "Handout");
  await press("#print-add");
  await p.locator(".menu .menu-item", { hasText: "Text" }).first().waitFor({ timeout: 3000 });
  await p.keyboard.press("Escape");
  expect((await shownLayout(p)).name === "Handout", "the typed name was kept");
  // Another setting: one click ticks it.
  await p.click('.print-item[data-item="map"] .print-grip');
  await p.fill("#print-map-name", "Poverty");
  await press(".print-check:has-text('Frame line') input");
  await p.waitForFunction(() => window.__print.layout().items.find((i) => i.id === "map").frame === false, null, { timeout: 3000 });
  expect((await layoutItem(p, "map")).name === "Poverty", "the typed map name was kept");
  // An item on the page: it is selected, and the typed text is not lost.
  await p.click('.print-item[data-item="title"]');
  await p.fill("#print-text", "Where help is far away");
  await press('.print-item[data-item="legend"]');
  await p.locator('.print-item[data-item="legend"].selected').waitFor({ timeout: 3000 });
  expect((await layoutItem(p, "title")).text === "Where help is far away", "the typed title was lost: " + (await layoutItem(p, "title")).text);
  // Dragging the item straight after typing its text moves it and keeps the text.
  await p.click('.print-item[data-item="title"]');
  await p.fill("#print-text", "Typed, then dragged");
  const [x, y] = await middleOf(p, '.print-item[data-item="title"]');
  await p.mouse.move(x, y);
  await p.mouse.down();
  await p.mouse.move(x, y + 30, { steps: 3 });
  await p.waitForTimeout(400);
  await p.mouse.up();
  expect((await layoutItem(p, "title")).text === "Typed, then dragged", "the drag brought back the old title: " + (await layoutItem(p, "title")).text);
  await p.context().close();
});

// Typing a title in the layout's settings stays in the text box: digits and
// letters never reach the single-key shortcuts (2 → Compare, c → radius filter).
await check("layout-title-typing", async () => {
  const p = await openPage();
  await printLayout(p, "portrait");
  await p.click('.print-item[data-item="title"]');
  await p.locator("#print-text").waitFor();
  await p.fill("#print-text", "");
  await p.click("#print-text");
  await p.keyboard.type("County 2 rates, c 1-5", { delay: 120 });
  await p.waitForTimeout(500);
  const focused = await p.evaluate(() => document.activeElement?.id);
  expect(focused === "print-text", "focus left the title box: " + focused);
  expect(await p.locator("#print-panel").isVisible(), "the print layout closed");
  const view = await p.evaluate(() => window.rumb.state.view);
  expect(view !== "compare", "a key opened Compare");
  const title = (await layoutItem(p, "title")).text;
  expect(title === "County 2 rates, c 1-5", "title " + JSON.stringify(title));
  await p.context().close();
});

// Two map frames, each showing its own layer group (one hidden on the main map).
await check("layout-two-maps", async () => {
  const p = await openPage();
  await p.evaluate(async () => {
    const { app } = window.rumb;
    const counties = await app.addGeoLayer({ level: "county", vars: [{ var: "census_poverty_pct", year: 2020 }] });
    const excluded = await app.addGeoLayer({ level: "school_district", vars: [] });
    const s = app.state;
    const groups = [
      { id: "ga", name: "Scene A", open: true, visible: true },
      { id: "gb", name: "Scene B", open: true, visible: false },
    ];
    app.store.set({
      groups,
      stack: s.stack.map((e) => ({
        ...e, group: e.id === app.ref.id ? "ga" : "gb", visible: e.id !== excluded.id,
      })),
      layers: s.layers.map((l) => ({
        ...l, meta: { ...l.meta, credit: l.id === counties.id ? "County scene credit" : "Excluded scene credit" },
      })),
    });
    app.focusLayer(app.ref.id);
    app.renderAll();
  });
  await printLayout(p, "twoMaps");
  await p.locator("#print-map-map-2 canvas.maplibregl-canvas").waitFor();
  await p.click('[data-item="map"] .print-grip');
  await p.selectOption("#print-scene", "group:ga");
  await p.click('[data-item="map-2"] .print-grip');
  await p.selectOption("#print-scene", "group:gb");
  await p.selectOption("#print-scene", "layers");
  await p.uncheck('#print-scene-layers label:has-text("Counties") input');
  await p.check('#print-scene-layers label:has-text("Counties") input');
  const custom = (await layoutItem(p, "map-2")).scene;
  expect(custom.kind === "layers" && custom.layers.join() === "county", "custom scene " + JSON.stringify(custom));
  await p.selectOption("#print-scene", "group:gb");
  await p.click('[data-item="legend"]');
  await p.selectOption("#print-legend-map", "map-2");
  for (const id of ["scalebar", "north"]) {
    await p.click('[data-item="' + id + '"]');
    await p.selectOption("#print-target-map", "map-2");
  }
  const l = await shownLayout(p);
  expect(l.items.filter((i) => i.type === "map").length === 2, "two map frames");
  const r = await p.evaluate(async () => {
    const P = await window.rumb.print();
    const app = window.rumb.app;
    const layout = (await app.loadPrint()).layout();
    const env = P.printEnv(app, layout, P.frameInfo(layout, app.atlas));
    return { mapLayers: env.mapLayers, credits: env.credits, countyOnMain: app.atlas.map.getLayoutProperty("lyr-county-fill", "visibility") };
  });
  expect(r.mapLayers.map.join() === "tracts" && r.mapLayers["map-2"].join() === "county", "frame layers " + JSON.stringify(r.mapLayers));
  expect(r.countyOnMain === "none", "the county group is visible on the main map");
  expect(r.credits.includes("County scene credit") && !r.credits.includes("Excluded scene credit"), "scene credits " + r.credits);
  expect(["legend", "scalebar", "north"].every((id) => l.items.find((i) => i.id === id).mapId === "map-2"), "items link to Map 2");
  await p.selectOption("#print-dpi", "150");
  const pdf = await PDFDocument.load(await download("#print-pdf", p));
  const contents = pdf.getPage(0).node.Contents();
  const streams = contents.asArray ? contents.asArray().map((ref) => pdf.context.lookup(ref)) : [contents];
  const commands = streams.map((s) => Buffer.from(decodePDFRawStream(s).decode()).toString("latin1")).join("\n");
  expect((commands.match(/\/Image[^\s]*\s+Do\b/g) || []).length === 2, "PDF draws two map images");
  const png = await download("#print-png", p);
  const frames = l.items.filter((i) => i.type === "map");
  const colored = await p.evaluate(async ([b64, maps, widthMm]) => {
    const img = await createImageBitmap(await (await fetch("data:image/png;base64," + b64)).blob());
    const ctx = new OffscreenCanvas(img.width, img.height).getContext("2d");
    ctx.drawImage(img, 0, 0);
    const k = img.width / widthMm;
    return maps.map((m) => {
      const pixels = ctx.getImageData(Math.round((m.x + m.w / 2 - 5) * k), Math.round((m.y + m.h / 2 - 5) * k), Math.round(10 * k), Math.round(10 * k)).data;
      let count = 0;
      for (let i = 0; i < pixels.length; i += 4) if (Math.max(...pixels.subarray(i, i + 3)) - Math.min(...pixels.subarray(i, i + 3)) > 15) count++;
      return count;
    });
  }, [png.toString("base64"), frames, 279.4]);
  expect(colored.every((n) => n > 0), "PNG shows color in both frames: " + colored);
  await shot("layout-two-maps", p);
  await p.context().close();
});

// A fresh session opens on counties; tracts are still one Add data away.
await check("start-counties", async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 960 }, start: "counties" });
  const p = await ctx.newPage();
  const requested = [];
  ctx.on("request", (req) => requested.push(new URL(req.url()).pathname));
  p.setDefaultTimeout(35000);
  watchErrors(p);
  pages.push(p);
  await p.goto(base);
  await ready(p);
  await waitText("#foot-status", "82 features", p);
  const st = await p.evaluate(() => ({ active: window.rumb.state.active, stack: window.rumb.state.stack.map((e) => e.id) }));
  expect(st.active === "county" && !st.stack.includes("tracts"), "starter " + JSON.stringify(st));
  await openPanel(p, "sql");
  await p.click("#run-query");
  await waitText("#query-grid", "Holmes County", p);
  const result = await p.evaluate(async () => {
    const { app } = window.rumb;
    const db = await app.ws.db();
    const shadow = await db.query("WITH tracts AS (SELECT 10 AS n) SELECT * FROM tracts");
    return { population: app.layer().meta.populationField, display: app.ws.display, shadow: shadow.rows[0].n };
  });
  expect(result.population === "v051_rawvalue" && !result.display && result.shadow === 10, "county SQL " + JSON.stringify(result));
  expect(!requested.some((f) => /\/tracts\.(geojson|parquet)$|\/tables\//.test(f)), "county startup or SQL fetched tract files");
  await toMap(p);
  await p.evaluate(() => window.rumb.runCommand("access"));
  expect((await p.inputValue("#access-population")) === "v051_rawvalue", "county population in Access");
  await p.keyboard.press("Escape");

  // The city names move across the county fills, underneath user labels.
  await p.evaluate(() => window.rumb.runCommand("layers"));
  for (const mode of ["below", "above"]) {
    await p.selectOption("#places-mode", mode);
    const order = await p.evaluate(() => window.rumb.app.atlas.printStyle().layers.map((l) => l.id));
    expect(order.indexOf("towns") < order.indexOf("anchor-labels"), "town labels cover user labels");
    expect((order.indexOf("towns") < order.indexOf("lyr-county-fill")) === (mode === "below"), "city names " + mode);
  }
  await p.selectOption("#places-mode", "none");
  await p.waitForFunction(() => window.rumb.map.getLayoutProperty("towns", "visibility") === "none");
  for (const scope of ["all", "selected"]) {
    if (scope === "selected") await p.evaluate(() => window.rumb.app.selectFeature("28001"));
    await p.evaluate(() => window.rumb.runCommand("connect-denr"));
    expect((await p.inputValue("#bridge-scope")) === scope, "DENR export scope " + scope);
    await p.keyboard.press("Escape");
  }
  await openPanel(p, "style");
  await p.click("#ptab-labels");
  await p.fill("#label-text", "{census_poverty_pct}");
  await p.press("#label-text", "Tab");
  await p.selectOption("#label-decimals", "0");
  await p.check("#label-where-on");
  await p.selectOption('[aria-label="Label filter field 1"]', "census_poverty_pct");
  await p.selectOption('[aria-label="Label filter operator 1"]', ">");
  await p.fill('[aria-label="Label filter value 1"]', "30");
  await p.press('[aria-label="Label filter value 1"]', "Tab");
  const styles = await p.evaluate(() => {
    const { map, state } = window.rumb;
    const label = state.stack[0].labelStyle;
    return [label.decimals, label.where.field, label.where.value, !!map.getFilter("lyr-county-label")];
  });
  expect(styles[0] === 0 && styles[1] === "census_poverty_pct" && Number(styles[2]) === 30 && styles[3], "conditional county labels " + styles);

  await openPanel(p, "sql");
  await p.fill("#sql-input", "SELECT t.GEOID FROM tracts t CROSS JOIN county c LIMIT 1");
  await p.click("#map-query");
  await waitText("#toast", "more than one boundary layer", p);
  await p.fill("#sql-input", 'WITH few AS (SELECT GEOID, poverty_pct FROM "TRACTS" ORDER BY GEOID LIMIT 3) SELECT * FROM few');
  await p.click("#map-query");
  await waitText("#map-title", "Query result", p);
  const mapped = await p.evaluate(() => window.rumb.app.layer().collection.features.map((f) => f.id));
  expect(mapped.length === 3 && mapped.every((id) => /^28\d{9}$/.test(id)), "tract IDs mapped from county focus " + mapped);
  await p.evaluate(() => window.rumb.runCommand("new-project"));
  await waitText("#toast", "New project", p);
  expect(await p.evaluate(() => window.rumb.state.stack.map((e) => e.id).join()) === "county", "new project resets to counties");
  await p.goto(base + "?r=de");
  await ready(p);
  expect(await p.evaluate(() => window.rumb.state.active === "county" && window.rumb.app.layer().collection.features.length === 3), "Delaware opens on its three counties");
  await ctx.close();
});

await check("county-data-targets", async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 960 }, start: "counties" });
  const p = await ctx.newPage();
  p.setDefaultTimeout(35000);
  watchErrors(p);
  await p.goto(base);
  await ready(p);
  // The county boundary retains the name county when a county.csv file is imported.
  await p.setInputFiles("#file-picker", { name: "county.csv", mimeType: "text/csv", buffer: Buffer.from("GEOID,value\n28001,11\n28003,13\n99999,22\n") });
  await waitText("#work-content", "Table preview", p);
  await p.click("#check-join");
  await waitText("#join-result", "2 matched rows · 1 unmatched rows", p);
  await p.click("#join-map");
  await waitText("#map-title", "county_2 by county", p);
  expect(await p.evaluate(() => window.rumb.app.layer().collection.features.find((f) => f.id === "28001").properties.value) === 11, "county join carried the value");
  await p.evaluate(() => window.rumb.app.addGeoLayer({ level: "school_district" }));
  await p.setInputFiles("#file-picker", {
    name: "count_site.geojson", mimeType: "application/geo+json",
    buffer: Buffer.from(JSON.stringify({ type: "FeatureCollection", features: [{
      type: "Feature", properties: { name: "Jackson site" }, geometry: { type: "Point", coordinates: [-90.18, 32.3] },
    }] })),
  });
  await waitText("#work-content h1", "count_site", p);
  await waitText("#work-content", "Table preview", p);
  await p.selectOption("#join-target", "county");
  await waitText("#count-source", "Count points by county", p);
  await p.click("#count-source");
  expect((await p.inputValue("#sql-input")).includes('FROM "county"'), "point count SQL names the selected target");
  await p.click("#map-query");
  await waitText("#map-title", "Query result", p);
  const counts = await p.evaluate(() => window.rumb.app.layer().collection.features.map((f) => f.properties.point_count));
  const total = counts.reduce((a, b) => a + b, 0);
  expect(counts.length === 82 && total === 1, "point count with county geometry: " + counts.length + " areas, total " + total);
  await ctx.close();
});

await check("query-layer", async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 960 }, start: "counties", acceptDownloads: true });
  const p = await ctx.newPage();
  p.setDefaultTimeout(35000);
  watchErrors(p);
  await p.goto(base);
  await ready(p);
  const before = await p.textContent("#map-credit");
  expect(before === "MARIS · U.S. Census Bureau · County Health Rankings & Roadmaps 2025", "the county layer credits its variables: " + before);
  await openPanel(p, "sql");
  const sql = `SELECT GEOID, 'Clinic ' || right(GEOID, 3) AS clinic, CAST(right(GEOID, 3) AS INTEGER) AS visits FROM geo_county`;
  await p.fill("#sql-input", sql);
  await p.click("#map-query");
  await toMap(p);
  await waitText("#map-title", "Query result", p);
  const first = await p.evaluate(() => ({ id: window.rumb.state.active, meta: window.rumb.app.layer().meta }));
  expect(first.meta.labelField === "clinic" && first.meta.popupFields.join() === "visits", "query title and fields " + JSON.stringify(first.meta));
  // The credit is the boundary's alone, and the subtitle has no years the query did not use.
  expect((await p.textContent("#map-credit")) === "U.S. Census Bureau", "query credit " + (await p.textContent("#map-credit")));
  expect(!/\b20\d\d\b/.test(await p.textContent("#map-subtitle")), "query subtitle " + (await p.textContent("#map-subtitle")));
  // The reader says where the data came from; it reaches the map, the print credits and a reload.
  await p.click("#ptab-source");
  await p.fill("#data-source", "Clinic survey 2024");
  await p.press("#data-source", "Tab");
  await waitText("#map-credit", "Clinic survey 2024 · U.S. Census Bureau", p);
  // A second result gets its own name.
  await openPanel(p, "sql");
  await p.fill("#sql-input", sql + " LIMIT 5");
  await p.click("#map-query");
  await toMap(p);
  await waitText("#map-title", "Query result 2", p);
  await p.evaluate((id) => window.rumb.app.removeFromStack(id), await p.evaluate(() => window.rumb.state.active));
  // Clicking the query layer while the counties have the focus: its own title and values, and no stray 0.
  await p.evaluate(() => window.rumb.app.focusLayer("county"));
  await viewAt(p, [-90.44, 32.27], 9);
  const box = await p.locator("#map").boundingBox();
  await clickMap(p, [box.x + box.width / 2, box.y + box.height / 2]);
  await waitText(".map-popup h3", "Clinic 049", p);
  expect((await p.locator(".map-popup dl").innerText()).replace(/\s+/g, " ") === "visits 49", "popup rows " + (await p.locator(".map-popup dl").innerText()));
  // A result with only an ID and numbers it hides shows no "0" where the rows would be.
  await p.evaluate((id) => {
    const app = window.rumb.app;
    app.store.set({ stack: window.rumb.state.stack.map((e) => (e.id === id ? { ...e, fields: { hidden: ["visits"] } } : e)) });
    app.atlas.closePopup();
  }, first.id);
  await clickMap(p, [box.x + box.width / 2, box.y + box.height / 2]);
  await waitText(".map-popup h3", "Clinic 049", p);
  expect(!/(^|\n)0(\n|$)/.test(await p.locator(".map-popup").innerText()), "stray 0 in " + (await p.locator(".map-popup").innerText()));
  // Files are named after the project (accents and punctuation included) and the query layer.
  await p.evaluate(() => window.rumb.app.autosave.save());
  const rename = (name) => p.evaluate((n) => window.rumb.app.autosave.rename(window.rumb.app.autosave.project.id, n), name);
  await rename("Río: north / south");
  await download("#save-project", p);
  expect(lastDownloadName === "Rio-north-south.rumb", "project file " + lastDownloadName);
  await rename("Second map");
  await download("#save-project", p);
  expect(lastDownloadName === "Second-map.rumb", "renamed project file " + lastDownloadName);
  await openPanel(p, "sql");
  await p.fill("#sql-input", sql);
  await download("#export-query", p);
  expect(lastDownloadName === "Query-result.csv", "layer query file " + lastDownloadName);
  await p.fill("#sql-input", "SELECT 1 AS one");
  await download("#export-query", p);
  expect(lastDownloadName === "Second-map-query-results.csv", "other query file " + lastDownloadName);
  await ctx.close();
});

await check("add-data-width", async () => {
  const p = await openPage();
  for (const width of [1440, 390]) {
    await p.setViewportSize({ width, height: 860 });
    await p.evaluate(() => window.rumb.runCommand("add-layer"));
    const modal = p.locator("#dialog[open] .dialog-body.add-data");
    await modal.waitFor();
    const sizes = await modal.evaluate((body) => {
      const list = body.querySelector(".ad-var-list");
      const footer = body.querySelector(".ad-footer").getBoundingClientRect();
      const noHorizontal = [body, body.closest("dialog"), list].every((e) => e.scrollWidth <= e.clientWidth + 1);
      return { noHorizontal, listScrolls: list.scrollHeight > list.clientHeight, footerVisible: footer.bottom <= body.getBoundingClientRect().bottom };
    });
    expect(sizes.noHorizontal && sizes.listScrolls && (width === 390 || sizes.footerVisible), "Add Data at width " + width + " " + JSON.stringify(sizes));
    await p.keyboard.press("Escape");
  }
  await p.context().close();
});

await check("county-start-fallback", async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 850 }, serviceWorkers: "block", start: "counties" });
  await ctx.route("**/geo/county.geojson", (route) => route.fulfill({ status: 404 }));
  const p = await ctx.newPage();
  watchErrors(p);
  await p.goto(base);
  await ready(p);
  await waitText("#foot-status", "878 features", p);
  expect(await p.evaluate(() => window.rumb.state.active === "tracts"), "reference map opens when county data is missing");
  await ctx.close();
});

await check("layout-drag", async () => {
  const p = await openPage();
  await printLayout(p, "portrait");
  const k = await pageScale(p);
  const t0 = await layoutItem(p, "title");
  // Alt: no snapping, so the title moves by exactly the drag.
  // (Sideways only: lower down, the subtitle covers it.)
  await dragBy(p, '.print-item[data-item="title"]', 40, 0, { alt: true });
  const t1 = await layoutItem(p, "title");
  expect(Math.abs(t1.x - (t0.x + 40 / k)) < 0.15 && t1.y === t0.y, `moved to ${t1.x}, ${t1.y} from ${t0.x}, ${t0.y}`);
  // Without Alt it snaps back to the margin, with a guide shown on the way.
  let guides = 0;
  await dragBy(p, '.print-item[data-item="title"]', -40 + 2, 0, { during: async () => (guides = await p.locator(".print-guide").first().waitFor({ timeout: 3000 }).then(() => 1, () => 0)) });
  const t2 = await layoutItem(p, "title");
  expect(t2.x === t0.x, "did not snap to the margin: " + t2.x);
  expect(guides > 0, "no guide while snapping");
  // Arrows move the item that was pressed: 1 mm, Shift 5 mm; undo puts it back.
  await p.keyboard.press("ArrowRight");
  await p.keyboard.press("Shift+ArrowDown");
  const t3 = await layoutItem(p, "title");
  expect(t3.x === t2.x + 1 && Math.abs(t3.y - (t2.y + 5)) < 1e-9, `arrows: ${t3.x}, ${t3.y}`);
  await p.evaluate(() => window.rumb.runCommand("undo"));
  await p.waitForFunction((y) => window.__print.layout().items.find((i) => i.id === "title").y === y, t2.y, { timeout: 5000 }).catch(() => {});
  expect((await layoutItem(p, "title")).y === t2.y, "undo: " + (await layoutItem(p, "title")).y + ", not " + t2.y);
  // The map frame: its grip selects it, its corner resizes it.
  await p.click('.print-item[data-item="map"] .print-grip');
  const m0 = await layoutItem(p, "map");
  await dragBy(p, '.print-item[data-item="map"] .h-se', -50, -40, { alt: true });
  const m1 = await layoutItem(p, "map");
  expect(Math.abs(m1.w - (m0.w - 50 / k)) < 0.15 && Math.abs(m1.h - (m0.h - 40 / k)) < 0.15 && m1.x === m0.x, `resized to ${m1.w} × ${m1.h}`);
  // Panning inside the frame fixes its view and leaves the main map alone.
  const main = await p.evaluate(() => window.rumb.map.getCenter().toArray());
  await dragBy(p, "#print-map", -60, -40);
  await frameFollows(p, false);
  expect(JSON.stringify(main) === JSON.stringify(await p.evaluate(() => window.rumb.map.getCenter().toArray())), "the main map moved");
  // A redraw between the press and the first move (the main map settling, the
  // panel resized) must not cancel the pan.
  await p.check("#print-follow");
  await frameFollows(p, true);
  await dragBy(p, "#print-map", -60, -40, { pressed: () => p.evaluate(() => (window.rumb.map.fire("moveend"), window.__print.render({ keepFocus: true }))) });
  await frameFollows(p, false);
  // Settings that don't apply leave nothing behind.
  const stray = await p.evaluate(() => [...document.querySelector("#print-panel").querySelectorAll("*")].flatMap((el) => [...el.childNodes]).filter((n) => n.nodeType === 3 && /^(false|null|undefined)$/.test(n.data.trim())).length);
  expect(stray === 0, stray + " stray values shown in the print settings");
  await shot("layout-drag", p);
  await p.context().close();
});

// The scale bar against the frame as MapLibre draws it: ground across the
// frame's middle over its width on paper.
await check("scalebar-accuracy", async () => {
  const p = await openPage();
  await printLayout(p, "portrait");
  await p.click('.print-item[data-item="map"] .print-grip');
  await p.fill("#print-scale", "1:50,000");
  await p.press("#print-scale", "Enter");
  await p.waitForFunction(() => window.__print.layout().items.find((i) => i.id === "map").scale === 50000);
  const r = await p.evaluate(async () => {
    const P = await window.rumb.print();
    const app = window.rumb.app;
    const l = (await app.loadPrint()).layout();
    const map = l.items.find((i) => i.type === "map");
    const bar = l.items.find((i) => i.type === "scalebar");
    const { frames, info } = await P.renderFrames(app, { ...l, items: [map] }, 96);
    const c = frames.get(map.id).corners;
    const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const [w, e] = [mid(c[0], c[3]), mid(c[1], c[2])];
    const rad = Math.PI / 180;
    const hav = 2 * 6371008.8 * Math.asin(Math.sqrt(Math.sin(((e[1] - w[1]) * rad) / 2) ** 2 + Math.cos(w[1] * rad) * Math.cos(e[1] * rad) * Math.sin(((e[0] - w[0]) * rad) / 2) ** 2));
    const { ops } = P.compose(l, { ...P.printEnv(app, l, info), measure: P.canvasMeasure(), encode: (t) => t });
    const inBar = (o) => o.y >= bar.y - 0.01 && o.y <= bar.y + bar.h + 0.01 && o.x >= bar.x - 1 && o.x <= bar.x + bar.w + 1;
    const rects = ops.filter((o) => o.op === "rect" && inBar(o) && o.stroke);
    const numbers = ops.filter((o) => o.op === "text" && inBar(o)).map((o) => Number(o.text)).filter((n) => Number.isFinite(n));
    return {
      frame: hav / (map.w / 1000),
      barMm: Math.max(...rects.map((o) => o.x + o.w)) - Math.min(...rects.map((o) => o.x)),
      length: Math.max(...numbers),
      units: bar.units,
    };
  });
  const metres = { mi: 1609.344, km: 1000, ft: 0.3048, m: 1 }[r.units];
  const barScale = (r.length * metres) / (r.barMm / 1000);
  expect(Math.abs(r.frame / 50000 - 1) < 0.01, "the frame draws at 1:" + Math.round(r.frame));
  expect(Math.abs(barScale / r.frame - 1) < 0.01, `the bar says 1:${Math.round(barScale)}, the frame 1:${Math.round(r.frame)} (${r.length} ${r.units} over ${r.barMm.toFixed(2)} mm)`);
  await p.context().close();
});

await check("pdf-export", async () => {
  const p = await openPage();
  await printLayout(p, "landscape");
  await p.selectOption("#print-dpi", "150");
  const bytes = await download("#print-pdf", p);
  expect(/\.pdf$/.test(lastDownloadName), "file name " + lastDownloadName);
  const l = await shownLayout(p);
  const title = l.items.find((i) => i.id === "title").text;
  const doc = await PDFDocument.load(bytes);
  expect(doc.getPageCount() === 1, "pages " + doc.getPageCount());
  const page = doc.getPage(0);
  const { width, height } = page.getSize();
  expect(Math.abs(width - 792) < 0.01 && Math.abs(height - 612) < 0.01, `page ${width} × ${height} pt`);
  expect(doc.getTitle() === title, "PDF title " + doc.getTitle());
  // Text is set in the standard fonts (nothing embedded), as text.
  const objects = doc.context.enumerateIndirectObjects().map(([, o]) => o);
  const dictOf = (o) => (o instanceof PDFDict ? o : o instanceof PDFRawStream ? o.dict : null);
  const fonts = objects.map(dictOf).filter((d) => d?.get(PDFName.of("Type")) === PDFName.of("Font")).map((d) => d.get(PDFName.of("BaseFont")).asString());
  expect(fonts.includes("/Helvetica") && fonts.includes("/Helvetica-Bold"), "fonts " + fonts);
  expect(!objects.map(dictOf).some((d) => d?.has(PDFName.of("FontFile2")) || d?.has(PDFName.of("FontFile3"))), "an embedded font");
  const contents = page.node.Contents();
  const streams = contents.asArray ? contents.asArray().map((ref) => doc.context.lookup(ref)) : [contents];
  const ops = streams.map((st) => Buffer.from(decodePDFRawStream(st).decode()).toString("latin1")).join("\n");
  const shown = [...ops.matchAll(/<([0-9A-Fa-f]*)>\s*Tj/g)].map((m) => Buffer.from(m[1], "hex").toString("latin1")).join(" ");
  expect(shown.replace(/\s+/g, " ").includes(title.replace(/\s+/g, " ")), "the title is not in the page's text");
  // The map frame is a picture at the dpi asked.
  const map = l.items.find((i) => i.type === "map");
  const images = objects.filter((o) => o instanceof PDFRawStream && o.dict.get(PDFName.of("Subtype")) === PDFName.of("Image"));
  const widths = images.map((o) => o.dict.get(PDFName.of("Width")).asNumber());
  expect(widths.some((w) => Math.abs(w - (map.w / 25.4) * 150) <= 2), `image widths ${widths}, the frame is ${map.w} mm`);
  await p.context().close();
});

await check("layout-png", async () => {
  const p = await openPage();
  await printLayout(p, "portrait");
  await p.selectOption("#print-dpi", "150");
  const png = await download("#print-png", p);
  expect(png.subarray(1, 4).toString() === "PNG", "not a PNG");
  // Letter at 150 dpi.
  expect(png.readUInt32BE(16) === 1275 && png.readUInt32BE(20) === 1650, `size ${png.readUInt32BE(16)} × ${png.readUInt32BE(20)}`);
  // Paper at the corner, the map in the frame, ink in the title.
  const l = await shownLayout(p);
  const look = await p.evaluate(
    async ([b64, map, title]) => {
      const img = await createImageBitmap(await (await fetch("data:image/png;base64," + b64)).blob());
      const g = new OffscreenCanvas(img.width, img.height).getContext("2d");
      g.drawImage(img, 0, 0);
      const k = img.width / 215.9;
      const box = (x, y, w, h) => {
        const d = g.getImageData(Math.round(x * k), Math.round(y * k), Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))).data;
        let white = 0,
          dark = 0;
        for (let i = 0; i < d.length; i += 4) {
          const v = d[i] + d[i + 1] + d[i + 2];
          if (v > 750) white++;
          if (v < 200) dark++;
        }
        return { white: white / (d.length / 4), dark: dark / (d.length / 4) };
      };
      return { corner: box(1, 1, 8, 8), frame: box(map.x + map.w / 2 - 10, map.y + map.h / 2 - 10, 20, 20), title: box(title.x, title.y, title.w, title.h) };
    },
    [png.toString("base64"), l.items.find((i) => i.id === "map"), l.items.find((i) => i.id === "title")],
  );
  expect(look.corner.white === 1, "the corner is not paper white");
  expect(look.frame.white < 0.5, "the frame looks empty");
  expect(look.title.dark > 0.01, "no ink in the title");
  await p.context().close();
});

// ---- publishing: viewer links, embed code, web map packages ---------------------
/** Another page in a check's context, its requests kept (and any to other sites counted). */
async function trackedPage(ctx) {
  const v = await ctx.newPage();
  v.setDefaultTimeout(35000);
  watchErrors(v);
  v.requests = [];
  v.on("request", (r) => {
    v.requests.push(r.url());
    const u = new URL(r.url());
    if (/^https?:$/.test(u.protocol) && u.origin !== origin && u.origin !== packageOrigin) external.add(u.origin);
  });
  pages.push(v);
  return v;
}
/** Project ▸ Publish's viewer link, with the legend and layer list as asked. */
async function publishLink(p, { legend = true, layers = true } = {}) {
  await p.evaluate(() => window.rumb.runCommand("publish"));
  await p.locator("#publish-link").waitFor();
  if (!legend) await p.uncheck("#publish-legend");
  if (!layers) await p.uncheck("#publish-layers");
  return p.inputValue("#publish-link");
}
let packageServer = null,
  packageOrigin = "";

await check("viewer-link", async () => {
  const p = await openPage();
  const link = await publishLink(p);
  expect(/\?viewer=1#state=/.test(link), "viewer link " + link.slice(0, 80));
  const bare = await publishLink(p, { legend: false });
  expect(/viewer=1&legend=0#state=/.test(bare), "no-legend link " + bare.slice(0, 80));
  const v = await trackedPage(p.context());
  await v.goto(link);
  await ready(v);
  await v.locator("#viewer-box [data-viewer-layer]").first().waitFor();
  // The map, its title and legend; nothing of the workstation, and no database.
  const look = await v.evaluate(() => ({
    chrome: [".appbar", ".toolbar", ".statusbar", ".pane-head"].map((s) => [...document.querySelectorAll(s)].some((el) => el.offsetParent)),
    legend: !!document.getElementById("legend").offsetParent,
    title: document.getElementById("map-title").textContent,
    boxes: [...document.querySelectorAll("[data-viewer-layer]")].map((i) => i.dataset.viewerLayer),
    stack: window.rumb.state.stack.map((e) => e.id).reverse(),
    autosave: window.rumb.app.autosave ?? null,
  }));
  expect(!look.chrome.some(Boolean), "workstation chrome shows: " + look.chrome);
  expect(look.legend && look.title === "Mississippi", "legend or title " + JSON.stringify(look));
  expect(look.boxes.join() === look.stack.join(), "layer list " + look.boxes + " vs " + look.stack);
  expect(look.autosave === null, "autosave ran in a viewer");
  const vfs = await v.evaluate(() => ({
    supported: !!document.fullscreenEnabled,
    visible: !!document.getElementById("viewer-fullscreen")?.offsetParent,
  }));
  if (vfs.supported) expect(vfs.visible, "viewer fullscreen button hidden");
  // A click opens the feature's popup, with nothing to change.
  const box = await v.locator("#map").boundingBox();
  await v.mouse.click(box.x + box.width * 0.55, box.y + box.height * 0.5);
  await waitText(".map-popup", "Mississippi tracts", v);
  expect((await v.locator(".map-popup button").count()) === 0, "the popup offers to focus a layer");
  // The list hides a layer; keys outside moving the map do nothing.
  await v.click("[data-viewer-layer]");
  await v.waitForFunction(() => window.rumb.state.stack[0].visible === false);
  await v.keyboard.press("t");
  expect(!(await v.locator("#dialog[open]").count()), "a key opened a dialog");
  expect(!v.requests.some((u) => /duckdb/i.test(u)), "the viewer loaded DuckDB");
  // Reloading keeps the map in the address.
  await v.reload();
  await ready(v);
  expect(v.url().includes("#state="), "the viewer lost its map on reload");
  // Without a legend or a layer list.
  await v.goto(bare.replace("legend=0", "legend=0&layers=0"));
  await ready(v);
  await v.locator("#viewer-box").waitFor();
  const trimmed = await v.evaluate(() => ({ legend: !!document.getElementById("legend").offsetParent, list: !!document.querySelector(".viewer-layers") }));
  expect(!trimmed.legend && !trimmed.list, "legend=0&layers=0 " + JSON.stringify(trimmed));
  await shot("viewer-link", v);
  await p.context().close();
});

await check("embed-snippet", async () => {
  const p = await openPage();
  await publishLink(p, { layers: false });
  await p.fill("#publish-width", "640");
  await p.fill("#publish-height", "420");
  await p.fill("#publish-title", 'Poverty & "tracts"');
  const code = await p.inputValue("#publish-embed");
  expect(/^<iframe src="[^"]+viewer=1&amp;layers=0#state=[^"]+" width="640" height="420" title="Poverty &amp; &quot;tracts&quot;"/.test(code), "embed code " + code.slice(0, 160));
  // The snippet in a page of its own shows the map in a frame of that size.
  const v = await trackedPage(p.context());
  await v.setContent("<!doctype html><title>Host</title><h1>A page</h1>" + code);
  let frame = null;
  for (let i = 0; i < 100 && !frame; i++) {
    frame = v.frames().find((f) => f.url().includes("viewer=1"));
    if (!frame) await v.waitForTimeout(100);
  }
  expect(frame, "no viewer frame");
  await ready(frame);
  const size = await v.evaluate(() => [document.querySelector("iframe").offsetWidth, document.querySelector("iframe").offsetHeight, document.querySelector("iframe").title]);
  expect(size[0] === 640 && size[1] === 420 && size[2] === 'Poverty & "tracts"', "frame " + size);
  await frame.locator("#viewer-box").waitFor();
  expect(!(await frame.locator(".viewer-layers").count()), "the layer list shows");
  await shot("embed-snippet", v);
  await p.context().close();
});

await check("package-serves", async () => {
  const p = await openPage();
  await p.setInputFiles("#file-picker", rasterFixture("dem-jackson.tif"));
  await waitText("#toast", "Added 1 raster", p);
  const [dem] = await rasterLayers(p);
  // The package is named after the map's title (the raster's name, now it is the current layer).
  const title = (await p.textContent("#map-title")).trim();
  await p.evaluate(() => window.rumb.runCommand("publish"));
  await p.click("#publish-make");
  await waitText("#publish-size", "MB in", p);
  const summary = await p.locator("#publish-package").innerText();
  expect(/Layers: dem-jackson, Mississippi tracts\./.test(summary), "summary " + summary);
  const zip = await download("#publish-save", p);
  const folder = title.toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
  expect(lastDownloadName === folder + ".zip", "file name " + lastDownloadName + " for " + title);
  // Unzipped: one folder with the viewer, map.json, the data and the DEM's picture.
  const reader = new ZipReader(new BlobReader(new Blob([zip])), { useWebWorkers: false });
  const files = new Map();
  for (const e of await reader.getEntries()) if (!e.directory) files.set(e.filename, await e.getData(new Uint8ArrayWriter(), { useWebWorkers: false }));
  await reader.close();
  const names = [...files.keys()].sort();
  for (const name of ["index.html", "viewer.js", "viewer.css", "map.json", "README.txt", "THIRD-PARTY.txt", "data/layer-tracts.geojson", "images/" + dem.id + ".png"])
    expect(names.includes(folder + "/" + name), "missing " + name + " in " + names.join(", "));
  const doc = JSON.parse(new TextDecoder().decode(files.get(folder + "/map.json")));
  expect(doc.format === "rumb-map" && doc.layers.map((l) => l.name).join() === "dem-jackson,Mississippi tracts", "map.json layers " + doc.layers.map((l) => l.name));
  expect(doc.style.sources["lyr-" + dem.id].type === "image" && files.get(folder + "/images/" + dem.id + ".png").length > 2000, "the DEM's picture");
  const tracts = JSON.parse(new TextDecoder().decode(files.get(folder + "/data/layer-tracts.geojson")));
  expect(tracts.features.length === 878, "tract features " + tracts.features.length);
  // Served from another port, as any static host would.
  const types = { html: "text/html", js: "text/javascript", css: "text/css", json: "application/json", geojson: "application/geo+json", png: "image/png", txt: "text/plain" };
  packageServer = http.createServer((req, res) => {
    const name = folder + (new URL(req.url, "http://x").pathname.replace(/\/$/, "/index.html"));
    const body = files.get(name);
    res.writeHead(body ? 200 : 404, { "content-type": types[name.split(".").pop()] || "application/octet-stream" });
    res.end(body || "");
  });
  await new Promise((r) => packageServer.listen(port + 1001, "127.0.0.1", r));
  packageOrigin = `http://127.0.0.1:${port + 1001}`;
  const v = await trackedPage(await browser.newContext({ viewport: { width: 1200, height: 800 } }));
  await v.goto(packageOrigin + "/");
  await v.waitForFunction(() => window.__viewer && window.__viewer.map.loaded() && !window.__viewer.map.isMoving());
  // Settled: a repaint, then its idle (an idle map would never send another).
  await v.evaluate(() => new Promise((r) => (window.__viewer.map.once("idle", r), window.__viewer.map.triggerRepaint())));
  // Title, legend and layer list as in rumb.
  const look = await v.evaluate(() => ({
    title: document.querySelector("#viewer-title h1").textContent,
    legend: [...document.querySelectorAll("#viewer-legend section")].map((s) => s.dataset.legend),
    items: document.querySelectorAll("#viewer-legend li").length,
    boxes: [...document.querySelectorAll("#viewer-layers [data-layer]")].map((i) => i.dataset.layer),
  }));
  expect(look.title === title && look.boxes.join() === dem.id + ",tracts", "viewer " + JSON.stringify(look));
  expect(look.legend.includes("tracts") && look.items >= 5, "legend " + JSON.stringify(look));
  // A tract's popup, with its formatted fields (the tract under the middle of the map).
  const under = await v.evaluate(() => {
    const m = window.__viewer.map,
      c = m.getCanvas();
    const ids = window.__viewer.doc.layers.find((l) => l.id === "tracts").mapLayers;
    const f = m.queryRenderedFeatures([c.clientWidth / 2, c.clientHeight / 2], { layers: ids })[0];
    return f && { county: f.properties.county, rect: c.getBoundingClientRect().toJSON() };
  });
  expect(under?.county, "no tract in the middle of the map");
  await v.mouse.click(under.rect.x + under.rect.width / 2, under.rect.y + under.rect.height / 2);
  await waitText(".maplibregl-popup", under.county, v);
  await waitText(".maplibregl-popup", "Population below poverty", v);
  // The DEM's box hides its picture.
  await v.click(`[data-layer="${dem.id}"]`);
  const shown = await v.evaluate((id) => window.__viewer.doc.layers.find((l) => l.id === id).mapLayers.map((l) => window.__viewer.map.getLayoutProperty(l, "visibility")), dem.id);
  expect(shown.length && shown.every((x) => x === "none"), "the DEM still shows: " + shown);
  // Everything came from the package's own folder.
  const outside = [...new Set(v.requests.filter((u) => /^https?:/.test(u) && !u.startsWith(packageOrigin + "/")).map((u) => new URL(u).origin))];
  expect(!outside.length, "the package asked other sites: " + outside.join(", "));
  await shot("package-serves", v);
  await v.context().close();
  await p.context().close();
  packageServer.close();
});

await check("offline", async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 850 }, serviceWorkers: "allow" });
  const p = await ctx.newPage();
  p.setDefaultTimeout(60000);
  watchErrors(p);
  await p.goto(base);
  await ready(p);
  const controlled = await p
    .waitForFunction(() => navigator.serviceWorker?.controller, null, { timeout: 20000 })
    .then(() => true)
    .catch(() => false);
  if (!controlled) {
    await ctx.close();
    return "skip"; // this browser build does not run service workers under automation
  }
  await p.evaluate(() => window.rumb.runCommand("offline"));
  await waitText("#sb-net", "offline ready", p);
  await ctx.setOffline(true);
  await p.reload();
  await ready(p);
  await waitText("#foot-status", "878 features", p);
  await waitText("#sb-net", "OFFLINE", p);
  // DuckDB, its extensions and the GeoParquet come from the cache.
  await openPanel(p, "sql");
  await p.click("#run-query");
  await waitText("#query-grid", "Census Tract", p);
  // So do the statistics worker and GeoDaLib.
  await p.click("#analyze");
  await waitText("#inspect-panel", "0.2768", p);
  // Tract tables, hot spots on distance weights from the centers, and smoothing.
  await p.evaluate(() => window.rumb.app.setMeasure("acs_uninsured_pct"));
  await waitText("#legend", "No health insurance", p);
  await p.selectOption("#rule", "knn");
  await p.keyboard.press("h");
  await waitText("#inspect-panel", "Hot spot analysis", p);
  await waitText("#weights-note", "from 2020 centers of population", p);
  await p.click("#smooth-rate");
  await p.click("#smooth-go");
  await waitText("#legend", "No health insurance: empirical Bayes", p);
  // The library, its layers, the roads, filters and the report work offline too.
  await p.keyboard.press("n");
  await pickLibrary(p, "fire_stations_2020");
  await waitText("#toast", "Added Fire stations", p);
  await p.waitForFunction(() => window.rumb.map.querySourceFeatures("roads").length > 0);
  await p.evaluate(() => window.rumb.app.filter.set({ kind: "radius", center: [-90.18, 32.3], miles: 25 }));
  await waitText('[data-count="fire_stations_2020"]', "88 of", p);
  // Point patterns (with the region's outline) and regressions run offline too.
  await p.evaluate(() => window.rumb.app.filter.clear());
  await p.selectOption("#method", "points");
  await p.waitForSelector("#point-weight");
  await p.click("#analyze");
  await waitText("#inspect-panel", "Nearest neighbor ratio", p);
  await p.click('[data-layer="tracts"]');
  await p.selectOption("#method", "model");
  await p.waitForSelector("#covariates");
  await p.check('[data-covariate="acs_no_vehicle_pct"]');
  await waitText("#model-note", "1 covariates chosen.", p);
  await p.click("#analyze");
  await waitText("#inspect-panel", "R² · adjusted", p);
  await p.evaluate(() => (window.print = () => (window.__printed = true)));
  await p.keyboard.press("p");
  await p.click("#report-print");
  await p.waitForFunction(() => window.__printed === true);
  await ctx.setOffline(false);
  await ctx.close();
});

await check("offline-county-start", async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 960 }, serviceWorkers: "allow", start: "counties" });
  const p = await ctx.newPage();
  p.setDefaultTimeout(35000);
  watchErrors(p);
  // Install the worker without opening the map, so only its precache can supply data.
  await p.goto(base + "offline.json");
  await p.evaluate(async () => {
    await navigator.serviceWorker?.register("./sw.js");
  });
  const controlled = await p.waitForFunction(() => navigator.serviceWorker?.controller, null, { timeout: 20000 })
    .then(() => true, () => false);
  if (!controlled) {
    await ctx.close();
    return "skip";
  }
  await ctx.setOffline(true);
  await p.goto(base);
  await ready(p);
  await waitText("#foot-status", "82 features", p);
  expect(await p.evaluate(() => window.rumb.state.active === "county" && !window.rumb.app.ws.display), "precached county starter");
  await p.waitForFunction(() => window.rumb.map.querySourceFeatures("roads").length > 0);
  await ctx.close();
});

// ---- across all checks --------------------------------------------------------
await check("offline-region", async () => {
  // "Download for offline" in Delaware keeps Delaware's data, in its own cache.
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 850 }, serviceWorkers: "allow" });
  const p = await ctx.newPage();
  p.setDefaultTimeout(60000);
  watchErrors(p);
  await p.goto(base + "?r=de");
  await ready(p);
  const controlled = await p
    .waitForFunction(() => navigator.serviceWorker?.controller, null, { timeout: 20000 })
    .then(() => true)
    .catch(() => false);
  if (!controlled) {
    await ctx.close();
    return "skip";
  }
  await p.evaluate(() => window.rumb.runCommand("offline"));
  await waitText("#sb-net", "offline ready", p);
  const names = await p.evaluate(async () => (await caches.keys()).filter((k) => k.startsWith("rumb-data-")));
  expect(names.some((k) => k.startsWith("rumb-data-de-")) && names.some((k) => k.startsWith("rumb-data-shared-")), JSON.stringify(names));
  const msTables = await p.evaluate(async () => !!(await caches.match(new URL("data/ms/tables/tracts-acs.json", document.baseURI).href)));
  expect(!msTables, "Mississippi's tables were not downloaded for Delaware");
  await ctx.setOffline(true);
  await p.reload();
  await ready(p);
  await waitText("#foot-status", "262 features", p);
  await p.click("#analyze");
  await waitText("#inspect-panel", "Moran", p);
  await ctx.close();
});

await check("offline-us", async () => {
  // The national map is large: "Download for offline" says its size first,
  // then keeps it, and its tiles are read offline as ranges of the cached file.
  if (!existsSync("dist/data/us/tiles/tiles.json")) return "skip";
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 850 }, serviceWorkers: "allow" });
  const p = await ctx.newPage();
  p.setDefaultTimeout(120000);
  watchErrors(p);
  await p.goto(base + "?r=us");
  await ready(p);
  const controlled = await p
    .waitForFunction(() => navigator.serviceWorker?.controller, null, { timeout: 20000 })
    .then(() => true)
    .catch(() => false);
  if (!controlled) {
    await ctx.close();
    return "skip";
  }
  const list = JSON.parse(await readFile("dist/offline.json", "utf8"));
  const mb = Math.round((list.bytes.base + list.bytes.us) / 1048576);
  await p.evaluate(() => window.rumb.runCommand("offline"));
  await waitText("#toast", `downloads ${mb} MB`, p);
  const tiles = () => p.evaluate(async () => !!(await caches.match(new URL("data/us/tiles/tracts.pmtiles", document.baseURI).href)));
  expect(!(await tiles()), "the tiles are not downloaded before the yes");
  await p.click("#toast .toast-action");
  await waitText("#sb-net", "offline ready", p);
  expect(await tiles(), "the tiles are cached");
  await ctx.setOffline(true);
  await p.reload();
  await ready(p);
  await p.evaluate(() => window.rumb.map.jumpTo({ center: [-90.2, 38.63], zoom: 9 }));
  await p.evaluate(() => window.rumb.app.addLibraryLayer("tracts_tiles"));
  await p.evaluate(() => window.rumb.app.setMeasure("places_diabetes"));
  await p.waitForFunction(() => {
    const m = window.rumb.map;
    return (
      m.getFeatureState({ source: "lyr-tracts_tiles", sourceLayer: "tracts", id: "29510125500" }).color &&
      m.areTilesLoaded() &&
      m.queryRenderedFeatures({ layers: ["lyr-tracts_tiles-fill"] }).length > 100
    );
  });
  await ctx.close();
});

// ---- Web services (tests/e2e/services.mjs) ----------------------------------

/** Opens the Browser and connects to an address; resolves once its row is there. */
async function connect(p, url) {
  await p.evaluate(() => window.rumb.runCommand("add-service"));
  await p.locator("#service-url").waitFor();
  await p.fill("#service-url", url);
  await p.click("#service-connect");
  // The newest connection is listed first, under the address rumb kept.
  const first = p.locator("#web-connections [data-connection]").first();
  await first.waitFor();
  const kept = await first.getAttribute("data-connection");
  return `#web-connections [data-connection="${kept.replace(/"/g, '\\"')}"]`;
}
const servedSince = (from, pattern) => services.requests.slice(from).filter((r) => pattern.test(r));
/** Waits until the fixture server has answered a request matching the pattern. */
async function served(from, pattern, what) {
  const until = Date.now() + 20000;
  while (!servedSince(from, pattern).length) {
    if (Date.now() > until) throw new Error("the server was never asked for " + what);
    await new Promise((r) => setTimeout(r, 100));
  }
}
const webLayerOf = (p, test) => p.evaluate((src) => window.rumb.state.layers.find(new Function("l", "return " + src))?.id, test);

await check("web-features", async () => {
  const p = await openPage();
  const root = services.origin + "/arcgis/rest/services";
  const conn = await connect(p, root);
  // The root lists what rumb can draw; a geocoder is not offered.
  await p.locator(`${conn} [data-url="${root}/Wells/FeatureServer"]`).waitFor();
  expect(!(await p.locator(`${conn} [data-url="${root}/Locator/GeocodeServer"]`).count()), "a geocoder is listed");
  await p.click(`${conn} [data-url="${root}/Wells/FeatureServer"] .web-toggle`);
  // Features in view: the server sends two a page; all five are in Mississippi's view.
  const from = services.requests.length;
  await p.click(`[data-web-view="${root}/Wells/FeatureServer/0"]`);
  await p.waitForFunction(() => window.rumb.state.layers.some((l) => l.web?.mode === "view" && l.collection.features.length === 5));
  const live = await webLayerOf(p, 'l.web?.mode === "view"');
  expect(await p.evaluate((id) => !!window.rumb.map.getLayer("lyr-" + id + "-point"), live), "the wells are drawn");
  const pages = servedSince(from, /Wells\/FeatureServer\/0\/query/);
  expect(pages.length === 3 && pages.every((r) => /geometry=/.test(r) && /outSR=4326/.test(r)), "paged view queries " + pages.join(" "));
  await waitText("#layer-list", "5 in view", p);
  // Zoomed in on Jackson: the view asks again and holds one well.
  await p.evaluate(() => window.rumb.map.jumpTo({ center: [-90.18, 32.3], zoom: 10 }));
  await p.waitForFunction((id) => window.rumb.state.layers.find((l) => l.id === id).collection.features.length === 1, live);
  // Downloaded with a filter: imported as a table and a layer.
  await p.click(`[data-web-download="${root}/Wells/FeatureServer/0"]`);
  await p.fill("#web-where", "DEPTH > 120");
  await p.click("#web-where-ok");
  await waitText("#toast", "Imported 1 table", p);
  const got = await p.evaluate(() => {
    const l = window.rumb.state.layers.find((x) => x.sql && x.source?.startsWith("ArcGIS"));
    return l && { n: l.collection.features.length, source: l.source, names: l.collection.features.map((f) => f.properties.NAME).sort().join() };
  });
  expect(got?.n === 4 && got.names === "Biloxi,Clarksdale,Hattiesburg,Tupelo", "downloaded " + JSON.stringify(got));
  expect(/ArcGIS feature layer · 127\.0\.0\.1:/.test(got.source), "source " + got.source);
  // The project keeps the layer in view (not its features) and the download.
  await autosaved(p);
  await p.reload();
  await ready(p);
  await p.waitForFunction((id) => window.rumb.state.layers.find((l) => l.id === id)?.collection.features.length >= 1, live);
  expect(await p.evaluate(() => window.rumb.state.layers.some((l) => l.sql && l.source?.startsWith("ArcGIS") && l.collection.features.length === 4)), "the download is kept");
  await p.context().close();
});

await check("web-maps", async () => {
  const p = await openPage();
  const root = services.origin + "/arcgis/rest/services";
  const conn = await connect(p, root);
  // A cached MapServer draws from its own tiles.
  await p.click(`${conn} [data-url="${root}/Topo/MapServer"] .web-toggle`);
  let from = services.requests.length;
  await p.click(`[data-web-add="${root}/Topo/MapServer"]`);
  await p.waitForFunction(() => window.rumb.state.layers.some((l) => l.web?.service === "arcgis-map"));
  const topo = await webLayerOf(p, 'l.web?.service === "arcgis-map"');
  await served(from, /\/Topo\/MapServer\/tile\/\d+\/\d+\/\d+$/, "Topo tiles");
  expect(await p.evaluate((id) => window.rumb.map.getLayer("lyr-" + id + "-raster")?.type === "raster", topo), "a raster layer");
  // Properties: only Rendering and Source; analysis says why it is off.
  await openPanel(p, "style");
  expect(await p.locator("#ptab-symbology").isHidden(), "Symbology shows for pictures");
  await waitText("#source-info", "pictures the server draws", p).catch(async () => {
    await p.click("#ptab-source");
    await waitText("#source-info", "pictures the server draws", p);
  });
  await openPanel(p, "analysis");
  await waitText('[data-scope="sec-analyze"]', "pictures drawn by a web service", p);
  // One layer of a dynamic MapServer: the server draws it per tile, with its legend.
  await openPanel(p, "browser");
  await p.click(`${conn} [data-url="${root}/Roads/MapServer"] .web-toggle`);
  from = services.requests.length;
  await p.locator(`${conn} [data-url="${root}/Roads/MapServer/0"] button`, { hasText: "Picture" }).click();
  await p.waitForFunction(() => window.rumb.state.layers.some((l) => l.name === "Test roads: Highways"));
  const roads = await webLayerOf(p, 'l.name === "Test roads: Highways"');
  await served(from, /\/Roads\/MapServer\/export\?/, "a Roads export");
  await p.waitForFunction(() => window.rumb.map.areTilesLoaded());
  const exports = servedSince(from, /\/Roads\/MapServer\/export\?/);
  expect(exports.length > 0 && exports.every((r) => /bboxSR=3857/.test(r) && /layers=show%3A0/.test(r) && /f=image/.test(r)), "export requests " + exports.slice(0, 2).join(" "));
  await openPanel(p, "layers");
  await p.locator(`#layer-list [data-legend-for="${roads}"] img`).waitFor();
  // Order: Highways on top of the stack, Topo below it, both in the areas band.
  const order = await p.evaluate(() => window.rumb.map.getStyle().layers.map((l) => l.id).filter((id) => id.endsWith("-raster")));
  expect(order.join() === ["lyr-" + topo + "-raster", "lyr-" + roads + "-raster"].join(), "raster order " + order);
  await p.context().close();
});

await check("web-wms-xyz-ogc", async () => {
  const p = await openPage();
  // WMS: GetMap per tile in Web Mercator.
  const wmsUrl = services.origin + "/wms?service=WMS&request=GetCapabilities";
  const wmsConn = await connect(p, wmsUrl);
  let from = services.requests.length;
  await p.click(`${wmsConn} [data-wms-layer="floods"] [data-web-add]`);
  await p.waitForFunction(() => window.rumb.state.layers.some((l) => l.web?.service === "wms"));
  await served(from, /\/wms\?.*request=GetMap/, "a GetMap");
  await p.waitForFunction(() => window.rumb.map.areTilesLoaded());
  const maps = servedSince(from, /\/wms\?.*request=GetMap/);
  expect(maps.length > 0 && maps.every((r) => /crs=EPSG%3A3857/.test(r) && /layers=floods/.test(r) && /bbox=-?\d/.test(r)), "GetMap " + maps[0]);
  // XYZ tiles from a template.
  const xyz = services.origin + "/xyz/{z}/{x}/{y}.png";
  const xyzConn = await connect(p, xyz);
  from = services.requests.length;
  await p.click(`${xyzConn} [data-web-add]`);
  await p.waitForFunction(() => window.rumb.state.layers.some((l) => l.web?.service === "xyz"));
  await served(from, /^\/xyz\/\d+\/\d+\/\d+\.png$/, "XYZ tiles");
  // OGC API - Features: items in view, through the "next" link.
  const ogcConn = await connect(p, services.origin + "/ogc/collections");
  from = services.requests.length;
  await p.click(`${ogcConn} [data-ogc-collection="wells"] [data-web-view]`);
  await p.waitForFunction(() => window.rumb.state.layers.some((l) => l.web?.service === "ogcapi" && l.collection.features.length === 5));
  const items = servedSince(from, /\/ogc\/collections\/wells\/items/);
  expect(items.length === 2 && /bbox=/.test(items[0]) && /start=3/.test(items[1]), "items " + items.join(" "));
  await p.context().close();
});

await check("web-refused", async () => {
  const p = await openPage();
  // A server that does not let other sites read it: the row says so.
  const conn = await connect(p, services.origin + "/blocked/arcgis/rest/services");
  await waitText(`${conn} .web-error`, "CORS", p);
  // A bad address never reaches a server.
  await p.fill("#service-url", "javascript:alert(1)");
  await p.click("#service-connect");
  await waitText("#toast", "not a web address", p);
  await p.context().close();
});

await check("web-link-png", async () => {
  const p = await openPage();
  const xyz = services.origin + "/xyz/{z}/{x}/{y}.png";
  const conn = await connect(p, xyz);
  let from = services.requests.length;
  await p.click(`${conn} [data-web-add]`);
  await p.waitForFunction(() => window.rumb.state.layers.some((l) => l.web?.service === "xyz"));
  await served(from, /^\/xyz\//, "XYZ tiles");
  await p.waitForFunction(() => window.rumb.map.areTilesLoaded());
  // The map exports with the server's pictures in it (CORS keeps the canvas readable).
  const image = await download("#export-map", p);
  expect(image.subarray(1, 4).toString() === "PNG" && image.length > 10000, "PNG " + image.length);
  // A share link carries the layer by its address; another browser draws it.
  await p.keyboard.press("u");
  await p.locator("#share-link").waitFor();
  const url = await p.inputValue("#share-link");
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 850 } });
  const q = await ctx.newPage();
  q.setDefaultTimeout(35000);
  watchErrors(q);
  from = services.requests.length;
  await q.goto(url.replace(/^https?:\/\/[^/]+/, origin));
  await ready(q);
  await waitText("#toast", "It shows layers from 127.0.0.1", q);
  await q.waitForFunction(() => window.rumb.state.layers.some((l) => l.web?.service === "xyz"));
  await served(from, /^\/xyz\//, "the shared layer's tiles");
  await ctx.close();
  await p.context().close();
});

await check("add-boundary-variables", async () => {
  const p = await openPage();
  await p.click("#add-layer");
  await p.waitForSelector('[data-geo-level="county"]');
  await p.click('[data-geo-level="county"]');
  await p.check('[data-geo-var="v085_rawvalue"]');
  await p.check('[data-geo-var="census_density"]');
  await p.click("#add-data-submit");
  await waitText("#toast", /Added Counties \(2 variables\)/, p);
  await waitText('[data-row="county"] .layer small', "Counties · 2 variables", p);
  expect((await p.inputValue("#measure")) === "v085_rawvalue", "active measure " + (await p.inputValue("#measure")));
  await waitText("#legend", "Uninsured", p);

  // Add a 3rd variable via the Layers row "+ Variables" button.
  await p.click('[data-add-vars="county"]');
  await p.waitForSelector('[data-geo-var="v063_rawvalue"]');
  await p.check('[data-geo-var="v063_rawvalue"]');
  await p.click("#add-data-submit");
  await waitText('[data-row="county"] .layer small', "Counties · 3 variables", p);

  // Open Properties -> Fields and remove one variable.
  await p.click("#ptab-fields");
  await p.waitForSelector('[data-remove-var="census_density"]');
  await p.click('[data-remove-var="census_density"]');
  await waitText('[data-row="county"] .layer small', "Counties · 2 variables", p);

  // Verify the layer's values match real Parquet data and share link round-trips.
  const info = await p.evaluate(() => {
    const l = window.rumb.app.layerById("county");
    return {
      count: l.collection.features.length,
      vars: l.geo.vars.map((v) => v.var),
      hasUninsured: l.collection.features.every((f) => Number.isFinite(f.properties.v085_rawvalue)),
      hasDensity: "census_density" in l.collection.features[0].properties,
    };
  });
  expect(info.count === 82, "82 counties, got " + info.count);
  expect(info.vars.join(",") === "v085_rawvalue,v063_rawvalue", "remaining vars " + info.vars.join(","));
  expect(info.hasUninsured && !info.hasDensity, "joined values updated cleanly");

  // Share link round-trip for geo boundary layer.
  await p.keyboard.press("u");
  await p.locator("#share-link").waitFor();
  const url = await p.inputValue("#share-link");
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 850 } });
  const q = await ctx.newPage();
  q.setDefaultTimeout(35000);
  watchErrors(q);
  await q.goto(url.replace(/^https?:\/\/[^/]+/, origin));
  await ready(q);
  await q.waitForFunction(() => window.rumb.app.layerById("county")?.collection?.features?.length === 82);
  await waitText('[data-row="county"] .layer small', "Counties · 2 variables", q);
  await ctx.close();
  await p.context().close();
});

await check("variable-first", async () => {
  const p = await openPage();
  await p.click("#add-layer");
  await p.click('[data-add-tab="variable"]');
  await p.fill("#add-data-search", "Population (2020)");
  // Multi-level availability chips: both Counties and School districts appear.
  await p.waitForSelector('[data-avail-var="census_population"][data-avail-level="county"]');
  await p.waitForSelector('[data-avail-var="census_population"][data-avail-level="school_district"]');
  await p.click('[data-avail-var="census_population"][data-avail-level="school_district"]');
  await waitText("#toast", /Added School districts \(1 variable\)/, p);
  await waitText('[data-row="school_district"] .layer small', "School districts · 1 variable", p);
  const count = await p.evaluate(() => window.rumb.app.layerById("school_district")?.collection?.features?.length);
  expect(count === 138, "138 school districts, got " + count);
  expect((await p.inputValue("#measure")) === "census_population", "measure " + (await p.inputValue("#measure")));
  await p.context().close();
});

await check("old-project-migrates", async () => {
  const p = await openPage();
  // Simulate opening an older saved project referencing census_county_poverty_2020 without a bundled GeoJSON.
  await p.evaluate(async () => {
    const saved = {
      ...window.rumb.state,
      active: "census_county_poverty_2020",
      measure: "poverty_pct",
      layers: [],
      stack: [
        { id: "tracts", visible: true },
        { id: "census_county_poverty_2020", visible: true },
      ],
    };
    await window.rumb.app.files.openProject({ state: saved, inputs: new Map(), base: null });
  });
  await p.waitForFunction(() => window.rumb.state.active === "county");
  const migrated = await p.evaluate(() => {
    const l = window.rumb.app.layerById("county");
    return {
      active: window.rumb.state.active,
      measure: window.rumb.state.measure,
      level: l?.geo?.level,
      count: l?.collection?.features?.length,
      sample: l?.collection?.features?.[0]?.properties?.census_poverty_pct,
    };
  });
  expect(migrated.active === "county", "migrated active " + migrated.active);
  expect(migrated.measure === "census_poverty_pct", "remapped measure " + migrated.measure);
  expect(migrated.level === "county" && migrated.count === 82, "82 counties hydrated");
  expect(Number.isFinite(migrated.sample), "real poverty value joined: " + migrated.sample);
  await p.context().close();
});

await check("geo-view-sql", async () => {
  const p = await openPage();
  await p.evaluate(() => window.rumb.app.addGeoLayer({ level: "county", vars: [{ var: "v085_rawvalue", year: 2025 }] }));
  await p.waitForFunction(() => window.rumb.app.layerById("county")?.collection?.features?.length === 82);
  // Open DuckDB and query catalog, geo_county, and the generated county join view!
  const sqlRes = await p.evaluate(async () => {
    const db = await window.rumb.app.ws.db();
    const cat = await db.query("SELECT COUNT(*) AS n FROM catalog WHERE level = 'county'");
    const geo = await db.query("SELECT COUNT(*) AS n FROM geo_county");
    const joined = await db.query("SELECT GEOID, name, v085_rawvalue FROM county WHERE v085_rawvalue IS NOT NULL ORDER BY v085_rawvalue DESC LIMIT 3");
    return {
      catCount: Number(cat.rows[0].n),
      geoCount: Number(geo.rows[0].n),
      topRows: joined.rows.length,
      topVal: Number(joined.rows[0].v085_rawvalue),
    };
  });
  expect(sqlRes.catCount >= 70, "catalog county vars " + sqlRes.catCount);
  expect(sqlRes.geoCount === 82, "geo_county rows " + sqlRes.geoCount);
  expect(sqlRes.topRows === 3 && Number.isFinite(sqlRes.topVal) && sqlRes.topVal > 0, "joined county view " + JSON.stringify(sqlRes));
  await p.context().close();
});

await check("story-scenes", async () => {
  const p = await openPage();
  const sceneCount = () => p.locator(".sp-count").textContent();
  const measure = () => p.evaluate(() => window.rumb.state.measure);
  // Scene 1, the region as it opens; scene 2, Jackson with another variable; then a title card.
  await p.evaluate(() => window.rumb.runCommand("story-add-scene"));
  await p.locator(".story-scene").first().waitFor();
  await p.fill("#story-scene-title", "The state");
  await p.fill("#story-scene-text", "Read **darker** as higher.");
  await p.fill("#story-scene-notes", "Start wide.");
  const wide = await measure();
  const other = await p.evaluate(() => [...document.querySelectorAll("#measure option")].map((o) => o.value).find((v) => v && v !== window.rumb.state.measure));
  await p.evaluate(() => window.rumb.map.jumpTo({ center: [-90.18, 32.3], zoom: 10 }));
  await revealFor(p, "#measure");
  await p.selectOption("#measure", other);
  await p.waitForFunction((m) => window.rumb.state.measure === m, other);
  await p.click("#story-add-scene");
  await p.fill("#story-scene-title", "Jackson");
  await p.click("#story-add-title");
  await p.fill("#story-scene-title", "Questions?");
  // The title card moves to the front from the keyboard.
  await p.locator('.story-scene[data-scene="scene3"] .story-scene-pick').press("Alt+ArrowUp");
  await p.keyboard.press("Alt+ArrowUp");
  const order = () => p.evaluate(() => window.rumb.state.stories[0].scenes.map((s) => s.title).join());
  expect((await order()) === "Questions?,The state,Jackson", "scene order " + (await order()));
  // Somewhere else on the map before presenting: presenting must come back here.
  await p.evaluate(() => window.rumb.map.jumpTo({ center: [-89.7, 32.7], zoom: 7 }));
  const before = await p.evaluate(() => {
    window.rumb.app.autosave.checkpoint();
    return { undo: window.rumb.app.autosave.undoLabel, zoom: window.rumb.map.getZoom() };
  });
  await p.click("#story-present");
  await p.locator(".story-player .sp-title h1", { hasText: "Questions?" }).waitFor();
  expect((await sceneCount()) === "1 / 3", "starts at the first scene");
  expect(await p.evaluate(() => !!document.querySelector(".sp-map #canvas-area")), "map not on the stage");
  await p.keyboard.press("ArrowRight");
  await p.locator(".sp-card h2", { hasText: "The state" }).waitFor();
  await p.waitForFunction((m) => window.rumb.state.measure === m, wide);
  await p.keyboard.press("Space");
  await p.locator(".sp-card h2", { hasText: "Jackson" }).waitFor();
  await p.waitForFunction((m) => window.rumb.state.measure === m && Math.abs(window.rumb.map.getZoom() - 10) < 0.01, other);
  expect((await p.locator(".sp-live").textContent()) === "Scene 3 of 3: Jackson", "announced scene");
  // Notes show for scenes that have them; rumb's own shortcuts wait.
  await p.keyboard.press("s");
  expect(await p.locator(".sp-notes").isHidden(), "notes shown for a scene without notes");
  await p.keyboard.press("ArrowLeft");
  await p.locator(".sp-notes", { hasText: "Start wide." }).waitFor();
  await p.keyboard.press("Control+k");
  expect(!(await p.evaluate(() => document.querySelector("dialog[open]"))), "a rumb shortcut opened a dialog while presenting");
  await p.keyboard.press("End");
  await p.waitForFunction(() => document.querySelector(".sp-count").textContent === "3 / 3");
  await p.keyboard.press("Home");
  await p.waitForFunction(() => document.querySelector(".sp-count").textContent === "1 / 3");
  await shot("story-present", p);
  await p.keyboard.press("Escape");
  await p.waitForFunction(() => !document.querySelector(".story-player") && !window.rumb.app.story.player);
  const after = await p.evaluate(() => ({ undo: window.rumb.app.autosave.undoLabel, zoom: window.rumb.map.getZoom(), inPane: !!document.querySelector(".pane-body > #canvas-area") }));
  expect((await measure()) === other && Math.abs(after.zoom - before.zoom) < 0.01, "the map is not as it was before presenting");
  expect(after.inPane, "map not back in its pane");
  expect(after.undo === before.undo, `presenting left an undo step: ${after.undo}`);
  // The story is part of the project: it comes back after a reload.
  await autosaved(p);
  await p.reload();
  await ready(p);
  await waitText("#toast", "Reopened Untitled", p);
  expect((await order()) === "Questions?,The state,Jackson", "story not kept: " + (await order()));
  await p.evaluate(() => window.rumb.runCommand("story"));
  await p.locator(".story-scene").nth(2).waitFor();
  await p.context().close();
});

await check("bridge-story", async () => {
  // DENR (played here by a second BroadcastChannel) lists the stories and adds a plot as a picture scene.
  const room = "33333333-4444-5555-6666-777777777777";
  const p = await openPage();
  await p.goto(base + "?bridge=" + room);
  await ready(p);
  // Undo starts just after the first map; a picture sent before then is part of the starting state.
  await p.evaluate(() => window.rumb.app.autosaveReady);
  const png =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const result = await p.evaluate(
    async ([r, src]) => {
      const ch = new BroadcastChannel("rumb-denr-v1-" + r);
      const id = crypto.randomUUID();
      let peer = null;
      const reqs = new Map();
      const linked = new Promise((resolve) => {
        ch.onmessage = ({ data: m }) => {
          if (!m || m.side !== "map") return;
          if (m.type === "hello" || m.type === "ack") {
            peer = m.id;
            if (m.type === "hello") ch.postMessage({ type: "ack", side: "denr", id, to: peer, capabilities: { version: 1, parquet: true } });
            resolve(m.capabilities);
          } else if (m.type === "reply" && reqs.has(m.req)) {
            const w = reqs.get(m.req);
            reqs.delete(m.req);
            m.error ? w.reject(new Error(m.error)) : w.resolve(m.value);
          }
        };
      });
      ch.postMessage({ type: "hello", side: "denr", id, capabilities: { version: 1, parquet: true } });
      const caps = await linked;
      const call = (action, value) =>
        new Promise((resolve, reject) => {
          const req = crypto.randomUUID();
          reqs.set(req, { resolve, reject });
          ch.postMessage({ type: "request", side: "denr", id, to: peer, req, action, value });
        });
      const before = await call("stories");
      const message = await call("story.add", { story: "", storyTitle: "From R", title: "Rates by county", narrative: "Made in **R**.", src, alt: "A bar chart", source: "DENR" });
      const bad = await call("story.add", { story: "", title: "x", src: "https://example.com/a.png" }).catch((e) => e.message);
      const after = await call("stories");
      const id0 = after.list[0].id;
      const table = await call("story.add", { story: id0, type: "table", title: "Top counties", columns: ["county", "rate"], rows: [["Hinds", 12.5], ["Rankin", null]], source: "DENR" });
      const report = await call("story.add", { story: id0, type: "html", title: "The report", html: "<h1>Findings</h1><script>parent.hacked = 1</script>", alt: "A report", source: "DENR" });
      const big = await call("story.add", { story: id0, type: "html", html: "x".repeat(caps.maxHtmlBytes + 1) }).catch((e) => e.message);
      ch.close();
      return { caps, before: before.list.length, message, bad, after: after.list, table, report, big };
    },
    [room, png],
  );
  expect(result.caps?.story === true, "rumb did not offer stories over the bridge");
  expect(["image", "table", "sketch", "html"].every((t) => result.caps.storyTypes?.includes(t)), "scene kinds offered: " + result.caps.storyTypes);
  expect(result.caps.maxTableRows === 500 && result.caps.maxTableCols === 50, "table limits offered: " + JSON.stringify(result.caps));
  expect(result.before === 0, "a fresh project has stories");
  expect(/Added “Rates by county” to “From R” as scene 1/.test(result.message), "reply: " + result.message);
  expect(/PNG, JPEG, WebP or SVG/.test(result.bad), "a web address was accepted as a picture: " + result.bad);
  expect(result.after.length === 1 && result.after[0].scenes === 1, "stories after: " + JSON.stringify(result.after));
  expect(/Added “Top counties” .* as scene 2/.test(result.table) && /Added “The report” .* as scene 3/.test(result.report), "replies: " + result.table + " / " + result.report);
  expect(/up to 2 MB/.test(result.big), "an oversized report was not refused clearly: " + result.big);
  const sent = await p.evaluate(() => window.rumb.state.stories[0].scenes.slice(1).map((s) => s.stage));
  expect(sent.length === 2 && sent[0].type === "table" && sent[0].rows[0][1] === 12.5 && sent[0].source === "DENR" && sent[1].type === "html", "scenes sent: " + JSON.stringify(sent));
  // The rest of the check is about the picture alone.
  await p.evaluate(async () => {
    const { autosave } = window.rumb.app;
    autosave.checkpoint();
    await autosave.undo();
    await autosave.undo();
  });
  await p.waitForFunction(() => window.rumb.state.stories[0]?.scenes.length === 1);
  const stage = await p.evaluate(() => window.rumb.state.stories[0].scenes[0].stage);
  expect(stage.type === "image" && stage.source === "DENR" && stage.alt === "A bar chart", "stage: " + JSON.stringify({ ...stage, src: undefined }));
  // The Story panel lists it with its picture, and the player shows it beside its text.
  await p.evaluate(() => window.rumb.runCommand("story"));
  await p.locator(".story-thumb.picture img").first().waitFor();
  expect((await p.locator(".story-inspector-head").textContent()).includes("picture from DENR"), "inspector does not say where the picture came from");
  // The scene's saved text shows in its boxes (textareas included) when the panel draws it.
  expect((await p.inputValue("#story-scene-alt")) === "A bar chart", "picture description not shown");
  expect((await p.inputValue("#story-scene-text")) === "Made in **R**.", "scene text not shown");
  await p.click("#story-present");
  await p.locator('.story-player .sp-figure img[alt="A bar chart"]').waitFor();
  await p.locator(".sp-card h2", { hasText: "Rates by county" }).waitFor();
  expect(await p.locator(".sp-title").isHidden(), "the title card covers the picture");
  await shot("bridge-story", p);
  await p.keyboard.press("Escape");
  await p.waitForFunction(() => !document.querySelector(".story-player"));
  // One undo step takes the picture (and its new story) away again.
  await p.evaluate(() => window.rumb.app.autosave.undo());
  await p.waitForFunction(() => !window.rumb.state.stories.length);
  await p.context().close();
});

await check("bridge-peers", async () => {
  // A drawing app can pair too: the dialog names it and doesn't offer to send it a layer.
  // A DENR from before names and actions were sent is offered one, as before.
  const p = await openPage();
  for (const [room, caps, name, takesLayers] of [
    ["44444444-5555-6666-7777-888888888888", { version: 1, app: "scratchy", actions: [] }, "scratchy", false],
    ["55555555-6666-7777-8888-999999999999", { version: 1, parquet: true }, "DENR", true],
  ]) {
    await p.goto(base + "?bridge=" + room);
    await ready(p);
    await p.evaluate(
      ([r, capabilities]) => {
        const ch = new BroadcastChannel("rumb-denr-v1-" + r);
        ch.postMessage({ type: "hello", side: "denr", id: crypto.randomUUID(), capabilities });
      },
      [room, caps],
    );
    await p.evaluate(() => window.rumb.runCommand("connect-denr"));
    await p.locator("#dialog [role=status]", { hasText: name + " connected" }).waitFor();
    expect((await p.isEnabled("#bridge-send")) === takesLayers, "Send to DENR with " + name + " paired: " + !takesLayers);
    const note = await p.locator("#dialog-content form").textContent();
    expect(/scratchy can't take layers/.test(note) === !takesLayers, "note with " + name + " paired: " + note.slice(0, 200));
  }
  // The DENR paired above never answers (it only said hello), so a new tab takes its place within seconds.
  const room = "55555555-6666-7777-8888-999999999999";
  await p.evaluate((r) => {
    window.__late = new BroadcastChannel("rumb-denr-v1-" + r);
    window.__late.postMessage({ type: "hello", side: "denr", id: crypto.randomUUID(), capabilities: { version: 1, app: "scratchy", actions: [] } });
  }, room);
  await p.locator("#dialog [role=status]", { hasText: "scratchy connected" }).waitFor({ timeout: 6000 });
  // A second rumb in that room is told who has DENR's place.
  const second = await p.context().newPage();
  const other = "66666666-7777-8888-9999-000000000000";
  await second.goto(base + "?bridge=" + other);
  await ready(second);
  await second.evaluate((r) => {
    window.__denr = new BroadcastChannel("rumb-denr-v1-" + r);
    window.__denr.onmessage = ({ data: m }) =>
      m.type === "hello" && window.__denr.postMessage({ type: "busy", side: "denr", id: "11111111-1111-1111-1111-111111111111", to: m.id, app: "DENR", peer: "Story Studio" });
    window.__denr.postMessage({ type: "busy", side: "denr", id: "11111111-1111-1111-1111-111111111111", app: "DENR", peer: "Story Studio" });
  }, other);
  await second.evaluate(() => window.rumb.runCommand("connect-denr"));
  await second.locator("#dialog [role=status]", { hasText: "DENR is paired with Story Studio. Disconnect Story Studio first." }).waitFor();
  await p.context().close();
});

await check("story-export", async () => {
  const p = await openPage();
  // Build a 3-scene story: Title card, Statewide map (unlocked, catalog-only), Jackson map (locked, different measure).
  await p.evaluate(() => window.rumb.runCommand("story-add-scene"));
  await p.locator(".story-scene").first().waitFor();
  await p.fill("#story-scene-title", "Statewide");
  await p.fill("#story-scene-text", "Overview of **Mississippi**.");
  const other = await p.evaluate(() => [...document.querySelectorAll("#measure option")].map((o) => o.value).find((v) => v && v !== window.rumb.state.measure));
  await p.evaluate(() => window.rumb.map.jumpTo({ center: [-90.18, 32.3], zoom: 9 }));
  await revealFor(p, "#measure");
  await p.selectOption("#measure", other);
  await p.waitForFunction((m) => window.rumb.state.measure === m, other);
  await p.click("#story-add-scene");
  await p.fill("#story-scene-title", "Jackson");
  await p.fill("#story-scene-text", "Zoomed in and locked.");
  await p.check("#story-scene-locked");
  await p.click("#story-add-title");
  await p.fill("#story-scene-title", "Exported Story");
  await p.locator('.story-scene[data-scene="scene3"] .story-scene-pick').press("Alt+ArrowUp");
  await p.keyboard.press("Alt+ArrowUp");

  // Export and download the single .story.html file.
  await p.click("#story-export");
  await p.locator("#story-export-size").waitFor({ timeout: 30000 });
  const sizeText = await p.locator("#story-export-size").textContent();
  expect(sizeText.includes("3 scenes"), "export size report: " + sizeText);

  const [download] = await Promise.all([p.waitForEvent("download"), p.click("#story-export-download")]);
  expect(download.suggestedFilename().endsWith(".story.html"), "filename: " + download.suggestedFilename());
  const tmpDir = await mkdtemp(path.join(tmpdir(), "rumb-story-"));
  const htmlPath = path.join(tmpDir, download.suggestedFilename());
  await download.saveAs(htmlPath);
  await p.context().close();

  // Open the downloaded .story.html directly from file:// with zero network allowed.
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const externalHits = [];
  const pageErrors = [];
  await ctx.route(/^https?:/, (route) => {
    externalHits.push(route.request().url());
    route.abort();
  });
  const sp = await ctx.newPage();
  const consoleMsgs = [];
  sp.on("pageerror", (err) => pageErrors.push(err.message));
  sp.on("console", (msg) => {
    if (msg.type() === "error" || msg.type() === "warning") consoleMsgs.push(msg.type() + ": " + msg.text());
  });
  try {
    await sp.goto(pathToFileURL(htmlPath).href, { waitUntil: "domcontentloaded" });
    await sp.locator(".story-player .sp-title h1", { hasText: "Exported Story" }).waitFor({ timeout: 15000 });
    expect((await sp.locator(".sp-exit").count()) === 0, "standalone story should not show Exit button");

    // Advance to Scene 2 (Statewide) in Tour mode.
    await sp.keyboard.press("ArrowRight");
    await sp.locator(".sp-card h2", { hasText: "Statewide" }).waitFor();
    await sp.waitForFunction(() => !!window.__storyStage?.map?.loaded(), null, { timeout: 15000 });
    await sp.locator(".sm-legend section").first().waitFor();
    const rumbLink = await sp.locator(".sp-card .sp-rumb-link").getAttribute("href");
    expect(rumbLink && rumbLink.includes("#state="), "Open this in rumb link missing: " + rumbLink);

    // Switch to Scroll layout via the toggle button.
    await sp.click(".sp-layout-btn");
    await sp.waitForFunction(() => document.querySelector(".story-player")?.dataset.layout === "scroll");
    const stagePos = await sp.evaluate(() => getComputedStyle(document.querySelector(".sp-stage")).position);
    expect(stagePos === "sticky", "stage not sticky in Scroll layout: " + stagePos);
    expect(await sp.locator(".sp-map.sp-locked").count() === 1, "map should start locked in Scroll mode");
    await sp.locator(".sp-explore").waitFor({ state: "visible" });

    // Click Explore -> unlocks map -> pan -> Back to scene appears -> click Back to scene.
    await sp.click(".sp-explore");
    expect((await sp.locator(".sp-map.sp-locked").count()) === 0, "Explore did not unlock map");
    const box = await sp.locator(".sm-canvas").boundingBox();
    const beforeCenter = await sp.evaluate(() => window.__storyStage.map.getCenter().toArray());
    await sp.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await sp.mouse.down();
    await sp.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2 + 60, { steps: 6 });
    await sp.mouse.up();
    await sp.locator(".sp-back").waitFor({ state: "visible", timeout: 5000 });
    await sp.click(".sp-back");
    await sp.locator(".sp-back").waitFor({ state: "hidden", timeout: 5000 });
    await sp.waitForFunction(
      ([lng, lat]) => {
        const c = window.__storyStage.map.getCenter();
        return Math.abs(c.lng - lng) < 0.05 && Math.abs(c.lat - lat) < 0.05;
      },
      beforeCenter,
      { timeout: 5000 },
    );

    // Scroll to Scene 3 (locked map): becomes active and Explore button is hidden.
    await sp.locator('.sp-step[data-scene-index="2"]').evaluate((el) => el.scrollIntoView({ behavior: "auto", block: "center" }));
    await sp.waitForFunction(() => window.__storyPlayer?.index === 2, null, { timeout: 5000 });
    expect(await sp.locator(".sp-explore").isHidden(), "locked scene should hide Explore button");

    // Phone viewport (390x844): stage sits on top without horizontal overflow.
    await sp.setViewportSize({ width: 390, height: 844 });
    const phone = await sp.evaluate(() => {
      const stage = document.querySelector(".sp-stage").getBoundingClientRect();
      const player = document.querySelector(".story-player");
      return { top: stage.top, height: stage.height, overflowX: player.scrollWidth - player.clientWidth };
    });
    expect(phone.top === 0 && phone.height > 300 && phone.height < 500, "phone stage geometry: " + JSON.stringify(phone));
    expect(phone.overflowX <= 1, "phone horizontal overflow: " + phone.overflowX);

    expect(externalHits.length === 0, "exported story made external requests: " + externalHits.join(", "));
    expect(pageErrors.length === 0, "exported story page errors: " + pageErrors.join("; "));
  } catch (err) {
    const extra =
      (pageErrors.length ? "\npageErrors: " + pageErrors.join(" | ") : "") +
      (consoleMsgs.length ? "\nconsole: " + consoleMsgs.join(" | ") : "") +
      (externalHits.length ? "\nexternalHits: " + externalHits.join(" | ") : "");
    if (extra) err.message += extra;
    throw err;
  } finally {
    await ctx.close();
    await rm(tmpDir, { recursive: true, force: true });
  }
});

/** A story of slides, pictures and tables, exported and opened from its file: `read(page)` looks at it. */
async function openExported(stories, { before, name = "story", password } = {}, read) {
  const p = await openPage();
  await p.evaluate((list) => window.rumb.app.store.set({ stories: list }), stories);
  await p.evaluate(() => window.rumb.runCommand("story"));
  await p.click("#story-export");
  await p.locator("#story-export-size").waitFor({ timeout: 30000 });
  if (before) await before(p);
  if (password) {
    await p.locator("#story-export-protect summary").click();
    await p.fill("#story-export-pass", password);
  }
  const [download] = await Promise.all([p.waitForEvent("download"), p.click("#story-export-download")]);
  const dir = await mkdtemp(path.join(tmpdir(), "rumb-story-"));
  const file = path.join(dir, download.suggestedFilename());
  await download.saveAs(file);
  await p.context().close();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const sp = await ctx.newPage();
    sp.on("pageerror", (err) => errors.push(name + ": " + err.message));
    await sp.goto(pathToFileURL(file).href, { waitUntil: "domcontentloaded" });
    return await read(sp, await readFile(file, "utf8"), download.suggestedFilename());
  } finally {
    await ctx.close();
    await rm(dir, { recursive: true, force: true });
  }
}
const pictureOf = (w, h) =>
  "data:image/svg+xml;base64," +
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="#2f6fde"/></svg>`).toString("base64");
const sceneOf = (id, title, stage, rest = {}) => ({ id, title, stage, narrative: "", notes: "", transition: { kind: "jump", ms: 0 }, advance: { kind: "click", seconds: 8 }, annotations: [], ...rest });

await check("story-stages", async () => {
  const story = {
    id: "story1",
    title: "Stages",
    subtitle: "",
    author: "",
    layout: "tour",
    scenes: [
      sceneOf("s1", "Tall", { type: "image", src: pictureOf(900, 2400), alt: "Tall", source: "DENR" }, { narrative: "Beside it." }),
      sceneOf("s2", "Wide", { type: "image", src: pictureOf(3200, 900), alt: "Wide", source: "DENR" }),
      sceneOf("s3", "Counties", {
        type: "table",
        columns: ["County", "Total population", "Median household income", "People below the poverty level", "People without health insurance", "Adults with high blood pressure", "Adults with diabetes"],
        rows: Array.from({ length: 40 }, (_, i) => ["County " + (i + 1), 10000 + i, 41000 + i, 21.5, 12.4, 41.2, 14.9]),
        caption: "Counties",
        source: "DENR",
      }, { narrative: "Seven columns beside the text." }),
      sceneOf("s4", "The slide", { type: "text", align: "left" }, { narrative: "# First\n\nText.\n\n## Second\n\nText.\n\n### Third\n\nText." }),
    ],
  };
  await openExported([story], { name: "story-stages" }, async (sp) => {
    const fits = (selector) =>
      sp.evaluate((sel) => {
        const img = document.querySelector(sel).getBoundingClientRect();
        const bar = document.querySelector(".sp-bar").getBoundingClientRect();
        const card = document.querySelector(".sp-card");
        return { top: img.top, bottom: img.bottom, left: img.left, right: img.right, ratio: img.width / img.height, bar: bar.top, card: card.offsetParent ? card.getBoundingClientRect().left : innerWidth, cardWidth: card.offsetWidth };
      }, selector);
    await sp.locator('.sp-figure img[alt="Tall"]').waitFor();
    const tall = await fits(".sp-figure img");
    expect(tall.top >= 0 && tall.bottom <= tall.bar && Math.abs(tall.ratio - 0.375) < 0.01, "the tall picture does not fit: " + JSON.stringify(tall));
    expect(tall.cardWidth === 416, "the card is " + tall.cardWidth + " px wide, 416 in rumb");
    await shot("story-stages-tall", sp);
    await sp.keyboard.press("ArrowRight");
    await sp.locator('.sp-figure img[alt="Wide"]').waitFor();
    const wide = await fits(".sp-figure img");
    expect(wide.left >= 0 && wide.right <= wide.card && Math.abs(wide.ratio - 3200 / 900) < 0.02, "the wide picture does not fit: " + JSON.stringify(wide));
    await sp.keyboard.press("ArrowRight");
    await sp.locator(".sp-table th").first().waitFor();
    const table = await sp.evaluate(() => {
      const box = document.querySelector(".sp-table-scroll");
      const names = [...document.querySelectorAll(".sp-table tbody td:first-child")];
      return { over: box.scrollWidth - box.clientWidth, tallest: Math.max(...names.map((td) => td.offsetHeight)), text: document.querySelector(".sp-table-card").textContent };
    });
    await shot("story-stages-table", sp);
    expect(table.over <= 0, "seven columns run " + table.over + " px past the table");
    expect(table.tallest < 34, "a short county name takes two lines: " + table.tallest + " px");
    expect(!table.text.includes("DENR"), "the table names the app it came from");
    await sp.keyboard.press("ArrowRight");
    await sp.locator(".sp-slide h3").waitFor();
    const sizes = await sp.evaluate(() => ["h1", "h3", "h4", "h5", "p"].map((t) => parseFloat(getComputedStyle(document.querySelector(".sp-slide-inner " + t)).fontSize)));
    await shot("story-stages-slide", sp);
    expect(sizes.every((v, i) => !i || v < sizes[i - 1]) && sizes[1] > 1.5 * sizes[4], "heading sizes: " + sizes);
  });
});

await check("story-big-number", async () => {
  const p = await openPage();
  await p.evaluate(() => window.rumb.runCommand("story"));
  await p.click("#story-start");
  await p.click("#story-add-more");
  await p.locator('[role="menuitem"]', { hasText: "Big number slide" }).click();
  // The number is chosen, ready to be typed over.
  await p.waitForFunction(() => document.activeElement?.id === "story-stat-value");
  await p.keyboard.type("24.8%");
  await p.fill("#story-stat-label", "of children live in poverty");
  await p.fill("#story-scene-text", "Up from 22% in 2020.");
  const scene = await p.evaluate(() => window.rumb.state.stories[0].scenes[1]);
  expect(scene.stage.stat.value === "24.8%" && scene.stage.stat.label === "of children live in poverty", "saved: " + JSON.stringify(scene.stage));
  expect((await p.locator(".story-scene-label").nth(1).textContent()) === "24.8% of children live in poverty", "the scene list does not name the number");
  await p.click("#story-present");
  await p.locator(".story-player .sp-count", { hasText: "1 / 2" }).waitFor();
  await p.keyboard.press("ArrowRight");
  await p.locator(".sp-stat-value", { hasText: "24.8%" }).waitFor({ state: "visible" });
  await shot("story-big-number", p);
  const seen = async () => p.evaluate(() => {
    const v = document.querySelector(".sp-stat-value"), r = document.createRange();
    r.selectNodeContents(v);
    const text = r.getBoundingClientRect(), box = document.querySelector(".sp-slide-inner").getBoundingClientRect();
    return { size: parseFloat(getComputedStyle(v).fontSize), lines: Math.round(v.offsetHeight / parseFloat(getComputedStyle(v).lineHeight)), over: Math.round(text.right - box.right), body: parseFloat(getComputedStyle(document.querySelector(".sp-slide-inner")).fontSize) };
  });
  const short = await seen();
  expect(short.size > 5 * short.body && short.lines === 1 && short.over <= 0, "a short number: " + JSON.stringify(short));
  await p.keyboard.press("Escape");
  await p.waitForFunction(() => !document.querySelector(".story-player"));
  await p.fill("#story-stat-value", "$41,234,567,890");
  await p.click("#story-present");
  await p.locator(".story-player .sp-count", { hasText: "1 / 2" }).waitFor();
  await p.keyboard.press("ArrowRight");
  await p.locator(".sp-stat-value", { hasText: "$41,234" }).waitFor({ state: "visible" });
  const long = await seen();
  expect(long.lines === 1 && long.over <= 0 && long.size > 2 * long.body, "a long number: " + JSON.stringify(long));
  await p.context().close();
});

await check("story-notes", async () => {
  const secret = "Say it slowly, then pause";
  const story = { id: "story1", title: "Notes", subtitle: "", author: "", layout: "tour", scenes: [sceneOf("s1", "One", { type: "title" }, { notes: secret }), sceneOf("s2", "Two", { type: "text", align: "left" })] };
  const notesIn = (sp) => sp.evaluate(() => ({ button: document.querySelector(".sp-notes-btn").offsetParent !== null, text: document.querySelector(".sp-notes").textContent + document.querySelector(".sp-scroll").textContent }));
  await openExported([story], { name: "story-notes" }, async (sp, html) => {
    expect(!html.includes(secret), "the exported file holds the presenter notes");
    await sp.locator(".story-player").waitFor();
    expect(!(await notesIn(sp)).button, "a story without notes shows the notes button");
  });
  // A passphrase does not hide them from the people it is given to.
  await openExported([story], { name: "story-notes", password: "delta" }, async (sp) => {
    await sp.fill("#sm-pass", "delta");
    await sp.click("#sm-unlock");
    await sp.locator(".story-player").waitFor();
    const seen = await notesIn(sp);
    expect(!seen.button && !seen.text.includes(secret), "the protected file holds the presenter notes");
  });
  const before = async (p) => {
    expect((await p.locator("#story-export-dialog").textContent()).includes("Include presenter notes (1 scene)"), "the dialog does not count the notes");
    const [zip] = await Promise.all([p.waitForEvent("download"), p.click("#story-export-folder")]);
    const { ZipReader, Uint8ArrayReader, TextWriter } = await import("@zip.js/zip.js");
    const files = await new ZipReader(new Uint8ArrayReader(new Uint8Array(await readFile(await zip.path())))).getEntries();
    for (const f of files) if (/\.(html|json|js|txt|md)$/.test(f.filename)) expect(!(await f.getData(new TextWriter())).includes(secret), f.filename + " in the folder holds the presenter notes");
    await p.check("#story-export-notes");
  };
  await openExported([story], { name: "story-notes", before }, async (sp, html) => {
    expect(html.includes(secret), "the notes were asked for and are missing");
    await sp.locator(".story-player").waitFor();
    await sp.click(".sp-notes-btn");
    await sp.locator(".sp-notes", { hasText: secret }).waitFor({ state: "visible" });
  });
});

await check("story-annotations", async () => {
  const p = await openPage();
  // Map scene with a hand-drawn callout annotation pinned to the map center.
  await p.evaluate(() => window.rumb.runCommand("story-add-scene"));
  await p.locator(".story-scene").first().waitFor();
  await p.fill("#story-scene-title", "Annotated map");
  await p.locator("#story-annotations summary").click();
  await p.selectOption("#story-ann-kind", "callout");
  await p.selectOption("#story-ann-style", "sketch");
  await p.click("#story-ann-add");
  await p.locator(".story-ann-item .story-ann-text").fill("Study area");

  // Add a Text slide via the Slide / media menu.
  await p.click("#story-add-more");
  await p.locator('[role="menuitem"]', { hasText: "Text slide" }).click();
  await p.fill("#story-scene-title", "Key takeaways");
  await p.fill("#story-scene-text", "- Finding **one**\n- Finding two");

  // Present: verify SVG annotation renders, laser pointer and blank curtain toggle, and text slide renders.
  await p.click("#story-present");
  await p.locator(".story-player .sp-annotations .sp-ann-callout path").first().waitFor();
  const annText = await p.locator(".story-player .sp-annotations text").first().textContent();
  expect(annText === "Study area", "annotation text: " + annText);

  await p.keyboard.press("l");
  expect(await p.locator(".story-player.sp-laser-on").count() === 1, "laser pointer did not activate");
  await p.keyboard.press("b");
  await p.locator('.sp-curtain[data-mode="black"]').waitFor({ state: "visible" });
  await p.keyboard.press("Escape");
  await p.locator(".sp-curtain").waitFor({ state: "hidden" });

  await p.keyboard.press("ArrowRight");
  await p.locator(".sp-slide h1", { hasText: "Key takeaways" }).waitFor();
  await p.keyboard.press("Escape");
  await p.waitForFunction(() => !document.querySelector(".story-player"));
  await p.context().close();
});

await check("story-recording", async () => {
  const p = await openPage();
  // Create a 2-scene story with narrated layout, a tiny silent WAV narration on scene 1, and WebVTT captions.
  await p.evaluate(() => window.rumb.runCommand("story-add-scene"));
  await p.locator(".story-scene").first().waitFor();
  await p.fill("#story-scene-title", "Narrated scene");
  await p.locator("#story-narration summary").click();
  await p.fill("#story-scene-captions", "WEBVTT\n\n00:00.000 --> 00:05.000\nWelcome to Mississippi.");
  await p.evaluate(() => {
    // Build a 10-second silent 8 kHz 8-bit PCM WAV so autoplay never ends before caption assertions run.
    const rate = 8000,
      samples = rate * 10;
    const buf = new ArrayBuffer(44 + samples);
    const v = new DataView(buf);
    const str = (off, s) => [...s].forEach((ch, i) => v.setUint8(off + i, ch.charCodeAt(0)));
    str(0, "RIFF");
    v.setUint32(4, 36 + samples, true);
    str(8, "WAVE");
    str(12, "fmt ");
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true);
    v.setUint16(22, 1, true);
    v.setUint32(24, rate, true);
    v.setUint32(28, rate, true);
    v.setUint16(32, 1, true);
    v.setUint16(34, 8, true);
    str(36, "data");
    v.setUint32(40, samples, true);
    new Uint8Array(buf, 44).fill(128);
    let bin = "";
    const bytes = new Uint8Array(buf);
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    const wav = "data:audio/wav;base64," + btoa(bin);
    const st = window.rumb.state.stories[0];
    const scenes = st.scenes.map((s, i) => (i === 0 ? { ...s, narration: { kind: "audio", src: wav, duration: 10 } } : s));
    window.rumb.app.store.set({ stories: [{ ...st, layout: "narrated", scenes }] });
  });
  await p.click("#story-add-title");
  await p.fill("#story-scene-title", "The End");

  // Present in narrated layout: verify transport bar, WebVTT caption, CC toggle, and auto-advance on ended.
  await p.click("#story-present");
  await p.waitForFunction(() => document.querySelector(".story-player")?.dataset.layout === "narrated");
  await p.locator(".sp-nar-bar").waitFor({ state: "visible" });
  await p.locator(".sp-captions", { hasText: "Welcome to Mississippi." }).waitFor({ state: "visible" });
  await p.keyboard.press("c");
  await p.locator(".sp-captions").waitFor({ state: "hidden" });
  await p.keyboard.press("c");
  await p.locator(".sp-captions", { hasText: "Welcome to Mississippi." }).waitFor({ state: "visible" });

  // Trigger audio 'ended' event to confirm narrated autoplay advances to scene 2.
  await p.evaluate(() => document.querySelector(".sp-nar-audio")?.dispatchEvent(new Event("ended")));
  await p.locator(".story-player .sp-title h1", { hasText: "The End" }).waitFor();
  await p.keyboard.press("Escape");
  await p.waitForFunction(() => !document.querySelector(".story-player"));

  // Export and verify narration asset + WebVTT captions are packed in .story.html.
  await p.click("#story-export");
  await p.locator("#story-export-download").waitFor({ timeout: 30000 });
  const [download] = await Promise.all([p.waitForEvent("download"), p.click("#story-export-download")]);
  const tmpDir = await mkdtemp(path.join(tmpdir(), "rumb-nar-"));
  const htmlPath = path.join(tmpDir, download.suggestedFilename());
  await download.saveAs(htmlPath);
  const html = await readFile(htmlPath, "utf8");
  expect(html.includes('data-id="nar-scene1"'), "exported story missing narration asset");
  expect(html.includes("Welcome to Mississippi."), "exported story missing WebVTT captions");
  await rm(tmpDir, { recursive: true, force: true });
  await p.context().close();
});

await check("story-sources-captions", async () => {
  const p = await openPage();
  // Start a story from the map, then add a table from the active layer via the Story panel menu.
  await p.evaluate(() => window.rumb.runCommand("story-add-scene"));
  await p.locator(".story-scene").first().waitFor();
  await p.click("#story-add-more");
  await p.locator(".menu-item", { hasText: "Table from current map layer" }).click();
  await p.waitForFunction(() => window.rumb.state.stories[0]?.scenes.length === 2);

  // Use the extended bridge API to add a sketch scene and a sandboxed HTML output scene.
  const added = await p.evaluate(() => {
    const sid = window.rumb.state.stories[0].id;
    const svg = "data:image/svg+xml;base64," + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="#eef"/></svg>');
    const sk = window.rumb.bridge.addStoryScene({ story: sid, type: "sketch", title: "Workflow sketch", src: svg, source: "Scratchy" });
    const ht = window.rumb.bridge.addStoryScene({ story: sid, type: "html", title: "R summary", html: "<h1>Model summary</h1><p>R2 = 0.84</p>", source: "DENR" });
    return { sk, ht, count: window.rumb.state.stories[0].scenes.length };
  });
  expect(added.count === 4, "expected 4 scenes, got " + added.count);

  // Open the Cue Editor on the current scene, add a cue, and split it.
  await p.locator("#story-narration summary").click();
  await p.click("#story-cue-editor-toggle");
  await p.click("#story-cue-add");
  await p.locator(".story-cue-item").first().waitFor();
  await p.locator(".story-cue-item button", { hasText: "Split" }).first().click();
  await p.waitForFunction(() => document.querySelectorAll(".story-cue-item").length === 2);

  // Present from the start, move to scene 2 (Table), test sorting & filtering, then check Sketch, HTML, and Transcript.
  await p.click("#story-present");
  await p.locator(".story-player").waitFor();
  await p.keyboard.press("ArrowRight");
  await p.locator(".sp-table").waitFor({ state: "visible" });
  const firstTh = p.locator(".sp-table thead th").first();
  await firstTh.locator("button").click();
  expect((await firstTh.getAttribute("aria-sort")) === "ascending", "table column did not sort ascending");
  const initialRows = await p.locator(".sp-table tbody tr").count();
  expect(initialRows > 0, "table rendered 0 rows");
  await p.fill(".sp-table-search", "zzz-no-match-999");
  expect((await p.locator(".sp-table tbody tr").count()) === 0, "table filter did not filter rows");
  await p.fill(".sp-table-search", "");
  await p.locator(".sp-table-search").blur();

  // Toggle Transcript (T) on scene 2 where the 2 split cues were added.
  await p.keyboard.press("t");
  await p.locator(".sp-transcript").waitFor({ state: "visible" });
  expect((await p.locator(".sp-tx-cue").count()) === 2, "transcript did not render 2 cues");
  await p.keyboard.press("t");
  await p.locator(".sp-transcript").waitFor({ state: "hidden" });

  // Advance to Sketch (scene 3) and HTML (scene 4).
  await p.keyboard.press("ArrowRight");
  await p.locator(".sp-figure img").waitFor({ state: "visible" });
  await p.keyboard.press("ArrowRight");
  const frame = p.locator(".sp-html-frame");
  await frame.waitFor({ state: "visible" });
  expect((await frame.getAttribute("sandbox")) === "", "HTML iframe must have strict empty sandbox");

  await p.keyboard.press("Escape");
  await p.waitForFunction(() => !document.querySelector(".story-player"));
  await p.context().close();
});

await check("r-console", async () => {
  const p = await openPage();
  await p.evaluate(() => window.rumb.runCommand("r-console"));
  await p.locator("#rc-input").waitFor({ state: "visible" });
  expect((await p.locator("#rc-status").getAttribute("data-state")) === "idle", "R should start idle until requested");
  // Insert layer snippet and run a quick base R expression (100% offline/self-hosted).
  await p.fill("#rc-input", "cat('RUMB_SUM=', 21 + 21, '\\n', sep = '')");
  await p.click("#rc-run");
  await p.waitForFunction(() => document.querySelector("#rc-output")?.textContent?.includes("RUMB_SUM=42"), null, { timeout: 60000 });
  await p.locator('#rc-status[data-state="ready"]').waitFor({ timeout: 10000 });
  // Layers go to R only once a script asks for one (base R reads the file, so no package is needed).
  const layerFiles = async (n, code) => {
    await p.fill("#rc-input", code + `; cat("FILES${n}", "=", sum(file.size(list.files("/tmp/rumb", "layer.geojson", recursive = TRUE, full.names = TRUE))), ";", sep = "")`);
    await p.click("#rc-run");
    return Number(await (await p.waitForFunction((k) => new RegExp("FILES" + k + "=([0-9.e+]+);").exec(document.querySelector("#rc-output").textContent)?.[1], n, { timeout: 30000 })).jsonValue());
  };
  expect((await layerFiles(1, "invisible()")) === 0, "layers went to R before a script asked");
  const asked = await layerFiles(2, "exists('rumb_layer')");
  expect(asked > 50000, "the layers in R are " + asked + " bytes");
  // Draw a base R plot and send it straight to the Story panel.
  await p.fill("#rc-input", "plot(1:5, main = 'Test plot')");
  await p.click("#rc-run");
  await p.locator(".rc-plot-img").first().waitFor({ state: "visible", timeout: 30000 });
  await p.locator(".rc-plot-actions button", { hasText: "Send to Story" }).first().click();
  await p.waitForFunction(() => window.rumb.state.stories.length === 1 && window.rumb.state.stories[0].scenes.length === 1);
  await p.context().close();
});

await check("story-present-export", async () => {
  const p = await openPage();
  await p.evaluate(() => window.rumb.runCommand("story-add-scene"));
  await p.locator("#story-panel").waitFor({ state: "visible" });
  await p.waitForFunction(() => window.rumb.state.stories[0]?.scenes.length === 1);
  // Add a second text slide with speaker notes.
  await p.evaluate(() => {
    const sid = window.rumb.state.stories[0].id;
    window.rumb.bridge.addStoryScene({ story: sid, type: "html", title: "Second slide", html: "<p>Summary</p>", source: "DENR" });
  });
  await p.waitForFunction(() => window.rumb.state.stories[0]?.scenes.length === 2);

  // 1. Dual-screen presenter popup: open player, open 2nd screen, verify sync + remote Next.
  await p.click("#story-present");
  await p.locator(".story-player").waitFor();
  const [popup] = await Promise.all([
    p.context().waitForEvent("page"),
    p.click(".sp-presenter-btn"),
  ]);
  await popup.locator("#p-scene").waitFor();
  await popup.waitForFunction(() => document.querySelector("#p-count")?.textContent?.includes("1 / 2"));
  await popup.click("#p-next");
  await popup.waitForFunction(() => document.querySelector("#p-count")?.textContent?.includes("2 / 2"));
  await p.keyboard.press("Escape");
  await p.waitForFunction(() => !document.querySelector(".story-player"));

  // 2. Password-protected .story.html export + file:// unlock round-trip, and PDF handout.
  await p.click("#story-export");
  await p.locator("#story-export-download").waitFor({ state: "visible", timeout: 30000 });
  await p.locator("#story-export-protect summary").click();
  await p.fill("#story-export-pass", "delta-secret-2026");
  const [dl] = await Promise.all([p.waitForEvent("download"), p.click("#story-export-download")]);
  const encPath = (await dl.path()) + ".story.html";
  await dl.saveAs(encPath);
  const encHtml = await readFile(encPath, "utf8");
  expect(encHtml.includes('id="story-encrypted"'), "encrypted story missing #story-encrypted");
  expect(!encHtml.includes("Second slide"), "encrypted story leaked plaintext scene title");

  // Open the encrypted .story.html directly from file:// and unlock it!
  const fp = await p.context().newPage();
  await fp.goto("file://" + encPath);
  await fp.locator("#sm-pass").waitFor({ state: "visible" });
  await fp.fill("#sm-pass", "wrong-pass");
  await fp.click("#sm-unlock");
  await fp.locator(".sm-lock-err").waitFor({ state: "visible" });
  await fp.fill("#sm-pass", "delta-secret-2026");
  await fp.click("#sm-unlock");
  await fp.locator(".story-player").waitFor({ state: "visible", timeout: 15000 });
  await fp.close();

  // 3. PDF story handout generation.
  await p.locator("#story-export-handout summary").click();
  const [pdfDl] = await Promise.all([p.waitForEvent("download"), p.click("#story-export-pdf")]);
  const pdfBytes = await readFile(await pdfDl.path());
  expect(pdfBytes.subarray(0, 5).toString("latin1") === "%PDF-", "PDF handout missing %PDF- header");
  expect(pdfBytes.length > 2000, "PDF handout unexpectedly small: " + pdfBytes.length);

  await p.context().close();
});

await check("story-whisper", async () => {
  const p = await openPage();
  await p.evaluate(() => window.rumb.runCommand("story-add-scene"));
  await p.locator("#story-panel").waitFor({ state: "visible" });
  await p.waitForFunction(() => window.rumb.state.stories[0]?.scenes.length === 1);
  // Attach a 1-second 16 kHz mono WAV narration clip via the real "Upload audio…" button.
  await p.locator("#story-narration summary").click();
  const sampleRate = 16000;
  const wav = Buffer.alloc(44 + sampleRate * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + sampleRate * 2, 4);
  wav.write("WAVE", 8);
  wav.write("fmt ", 12);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(sampleRate * 2, 40);
  const [fc] = await Promise.all([p.waitForEvent("filechooser"), p.click("#story-upload-audio")]);
  await fc.setFiles({ name: "clip.wav", mimeType: "audio/wav", buffer: wav });
  await p.locator("#story-whisper-transcribe").waitFor({ state: "visible" });
  if (existsSync("dist/vendor/whisper-tiny-en-v1/manifest.json")) {
    // Trigger offline Whisper transcription and wait for worker inference to complete cleanly.
    await p.click("#story-whisper-transcribe");
    await p.waitForFunction(
      () => {
        const b = document.querySelector("#story-whisper-transcribe");
        return b && b.disabled;
      },
      null,
      { timeout: 10000 },
    ).catch(() => {});
    await p.waitForFunction(
      () => {
        const b = document.querySelector("#story-whisper-transcribe");
        return b && !b.disabled && b.textContent === "Transcribe offline (Whisper)";
      },
      null,
      { timeout: 60000 },
    );
  }
  await p.context().close();
});

await check("same-origin", async () => {
  expect(external.size === 0, `requests to ${[...external].join(", ")}`);
});
if (teardown)
  console.log(`NOTE  ${teardown} WebKit teardown error${teardown > 1 ? "s" : ""} from pages being left, not counted (latest ${teardownLatest} ms after a navigation began)`);
// Under STRICT=1, a name in ONLY that no check has (a typo, a rename) fails too.
for (const name of strict && only ? only : [])
  if (!ran.has(name)) {
    failed++;
    console.log(`FAIL  ${name}: no check has this name`);
  }
if (errors.length) {
  failed++;
  console.log(`FAIL  page errors (${errors.length}):`);
  for (const e of errors.slice(0, 12)) console.log("      " + e);
}
console.log(
  `${which}: ${passed}/${passed + failed} checks passed${skipped ? `, ${skipped} skipped` : ""}`,
);
await browser.close();
server.kill();
services.close();
process.exit(failed ? 1 : 0);
