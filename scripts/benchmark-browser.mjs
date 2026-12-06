// Run against a production build (npm run build, then npm run serve) after
// generating fixtures with benchmark-db.R, or with `--lean [url]` for the
// CDP memory and redraw scenario (serves dist/ automatically when no URL is given).
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import http from "node:http";
import { extname, join, resolve } from "node:path";
import { chromium } from "playwright";

const MIME = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".geojson": "application/geo+json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".wasm": "application/wasm", ".parquet": "application/octet-stream", ".webmanifest": "application/manifest+json" };

async function serveDist() {
  const root = resolve("dist");
  const server = http.createServer((req, res) => {
    const clean = new URL(req.url, "http://127.0.0.1").pathname.replace(/^\/rumb\//, "/");
    const file = join(root, clean === "/" ? "index.html" : clean);
    stat(file).then(
      () => {
        res.writeHead(200, { "Content-Type": MIME[extname(file)] || "application/octet-stream" });
        createReadStream(file).pipe(res);
      },
      () => {
        res.writeHead(404);
        res.end();
      },
    );
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  return { server, url: `http://127.0.0.1:${port}/rumb/` };
}

const args = process.argv.slice(2);
const leanMode = args.includes("--lean");
const positional = args.filter((a) => a !== "--lean");
const [directory, url = "http://127.0.0.1:4180/rumb/"] = positional;
if (!leanMode && !directory)
  throw Error(
    "Pass the directory containing points50.parquet and points500.parquet, or pass --lean.",
  );
const browser = await chromium.launch({
  channel: "chrome",
  args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
});
let local = null;
try {
  if (leanMode) {
    const targetUrl = directory && /^https?:/.test(directory) ? directory : (local = await serveDist()).url;
    const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width: 1280, height: 800 } });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("HeapProfiler.enable");
    await cdp.send("Performance.enable");
    const heapMB = async () => {
      await cdp.send("HeapProfiler.collectGarbage");
      const { metrics } = await cdp.send("Performance.getMetrics");
      const used = metrics.find((m) => m.name === "JSHeapUsedSize")?.value || 0;
      return +(used / 1048576).toFixed(2);
    };
    const startFrames = () =>
      page.evaluate(() => {
        window.__maxFrame = 0;
        let prev = performance.now();
        const tick = (now) => {
          window.__maxFrame = Math.max(window.__maxFrame, now - prev);
          prev = now;
          window.__frameId = requestAnimationFrame(tick);
        };
        window.__frameId = requestAnimationFrame(tick);
      });
    const stopFrames = () =>
      page.evaluate(() => {
        cancelAnimationFrame(window.__frameId);
        return Math.round(window.__maxFrame);
      });

    await page.goto(targetUrl);
    await page.waitForFunction(() => document.querySelector("#foot-status")?.textContent.includes("878 features"), null, { timeout: 60000 });
    await page.waitForFunction(() => window.rumb?.timings.firstMap, null, { timeout: 60000 });
    const firstMapMs = Math.round(await page.evaluate(() => window.rumb.timings.firstMap));
    const heapBootMB = await heapMB();

    // Stack 3 library layers so every redraw has real work to do.
    await page.evaluate(async () => {
      const { app } = window.rumb;
      for (const id of ["chr_counties_2025", "fire_stations_2020", "places_of_worship_2020"]) {
        await app.ws.loadLayer(id);
        app.focusLayer(id);
      }
      app.focusLayer(app.ref.id);
    });
    await page.waitForTimeout(200);
    const heapStackedMB = await heapMB();

    // 20 Shift-clicks (togglePick across 20 tracts).
    await startFrames();
    const tSel = performance.now();
    await page.evaluate(async () => {
      const { app } = window.rumb;
      const ids = [...app.values.keys()].slice(0, 20);
      for (const id of ids) {
        app.togglePick(id);
        await new Promise((r) => requestAnimationFrame(r));
      }
    });
    const shiftClicksMs = Math.round(performance.now() - tSel);
    const shiftClickLongestFrameMs = await stopFrames();
    const heapSelectMB = await heapMB();

    // Restyle focus layer.
    await startFrames();
    const tStyle = performance.now();
    await page.evaluate(async () => {
      const { app } = window.rumb;
      app.store.set({ palette: "Sunset", classification: "jenks" });
      app.renderAll();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });
    const restyleMs = Math.round(performance.now() - tStyle);
    const restyleLongestFrameMs = await stopFrames();
    const heapRestyleMB = await heapMB();

    // 9,129-row synthetic layer in Attribute table with "In view" while panning.
    await page.evaluate(() => {
      const { app } = window.rumb;
      const features = [];
      for (let i = 0; i < 9129; i++) {
        const lon = -91.5 + ((i * 73) % 340) / 100;
        const lat = 30.2 + ((i * 137) % 480) / 100;
        features.push({ type: "Feature", id: "p" + i, properties: { name: "Site " + i, score: (i * 17) % 1000, group: "G" + (i % 12) }, geometry: { type: "Point", coordinates: [lon, lat] } });
      }
      app.addLayer({ id: "bench-9129", name: "Benchmark 9129", collection: { type: "FeatureCollection", features }, preferredMeasure: "score" }, "");
    });
    await page.evaluate(() => window.rumb.runCommand("attribute-table"));
    await page.locator("#table-in-view").waitFor();
    await page.click("#table-in-view");
    await page.waitForTimeout(150);
    await startFrames();
    const tPan = performance.now();
    await page.evaluate(async () => {
      const m = window.rumb.map;
      for (let i = 0; i < 6; i++) {
        m.jumpTo({ center: [-89.7 + (i - 3) * 0.25, 32.5 + (i % 2) * 0.2], zoom: 7.5 + (i % 2) * 0.3 });
        await new Promise((r) => setTimeout(r, 40));
      }
      await new Promise((r) => setTimeout(r, 250));
    });
    const tablePanMs = Math.round(performance.now() - tPan);
    const tablePanLongestFrameMs = await stopFrames();
    const heapTableMB = await heapMB();

    console.log(
      JSON.stringify(
        {
          firstMapMs,
          heapBootMB,
          heapStackedMB,
          shiftClicksMs,
          shiftClickLongestFrameMs,
          heapSelectMB,
          restyleMs,
          restyleLongestFrameMs,
          heapRestyleMB,
          tablePanMs,
          tablePanLongestFrameMs,
          heapTableMB,
        },
        null,
        2,
      ),
    );
    await page.close();
  } else {
  // The first map with and without the boot screen (a first visit shows it;
  // reduced motion skips it): the median of five fresh loads each.
  for (const reducedMotion of ["reduce", "no-preference"]) {
    const times = [];
    for (let i = 0; i < 5; i++) {
      const page = await browser.newPage({ reducedMotion });
      await page.goto(url);
      await page.waitForFunction(() => window.rumb?.timings.firstMap, null, { timeout: 60000 });
      times.push(await page.evaluate(() => window.rumb.timings.firstMap));
      await page.close();
    }
    times.sort((a, b) => a - b);
    console.log(JSON.stringify({ firstMap: reducedMotion === "reduce" ? "no boot screen" : "boot screen", medianMs: times[2], times }));
  }
  for (const size of [50, 500]) {
    const page = await browser.newPage({ reducedMotion: "reduce" });
    const file = join(directory, "points" + size + ".parquet");
    const byteSize = (await stat(file)).size;

    await page.goto(url);
    await page.waitForFunction(() =>
      document
        .querySelector("#foot-status")
        .textContent.includes("878 features"),
    );
    await page.waitForFunction(() => window.rumb?.timings.firstMap);
    const mapReadyMs = await page.evaluate(() => window.rumb.timings.firstMap);
    await page.evaluate(async () => {
      window.benchDB = await window.rumb.openDatabase();
    });
    const worker = page
      .workers()
      .find((w) => w.url().includes("duckdb-browser-eh.worker"));
    assert.ok(worker);
    await worker.evaluate(() => {
      // Count bytes read through DuckDB's local File API for the benchmark file only.
      const marked = new WeakSet(),
        rawSlice = Blob.prototype.slice,
        rawRead = FileReaderSync.prototype.readAsArrayBuffer;
      globalThis.benchmarkBytes = 0;
      Blob.prototype.slice = function (...args) {
        const part = rawSlice.apply(this, args);
        if (
          (this instanceof File &&
            /^points(50|500)\.parquet$/.test(this.name)) ||
          marked.has(this)
        )
          marked.add(part);
        return part;
      };
      FileReaderSync.prototype.readAsArrayBuffer = function (blob) {
        const bytes = rawRead.call(this, blob);
        if (marked.has(blob)) globalThis.benchmarkBytes += bytes.byteLength;
        return bytes;
      };
    });
    await page.evaluate(() => {
      const input = document.createElement("input");
      input.type = "file";
      input.id = "benchmark-file";
      document.body.append(input);
    });
    await page.locator("#benchmark-file").setInputFiles(file);
    const logged = { fileMB: byteSize / 1e6, mapReadyMs };
    async function measure(key, fn) {
      const before = await worker.evaluate(() => globalThis.benchmarkBytes),
        t = Date.now();
      const r = await fn();
      logged[key] = {
        ms: Date.now() - t,
        fileBytesRead:
          (await worker.evaluate(() => globalThis.benchmarkBytes)) - before,
      };
      return r;
    }
    const meta = await measure("register", () =>
      page.evaluate(() =>
        window.benchDB.importFile(
          document.querySelector("#benchmark-file").files[0],
          "events",
        ),
      ),
    );
    logged.rows = meta.rows;
    await page.evaluate(() => {
      window.ticks = 0;
      window.maxFrame = 0;
      let prev = performance.now();
      function frame(now) {
        window.maxFrame = Math.max(window.maxFrame, now - prev);
        prev = now;
        window.ticks++;
        window.frameID = requestAnimationFrame(frame);
      }
      window.frameID = requestAnimationFrame(frame);
    });
    await measure("fullCategorySum", () =>
      page.evaluate(() =>
        benchDB.query(
          "SELECT category, sum(value) FROM events GROUP BY category",
        ),
      ),
    );
    const result = await measure("spatialJoinFirst50000", () =>
      page.evaluate(() =>
        benchDB.query(
          "WITH points AS (SELECT geometry FROM events WHERE event_id < 50000) SELECT t.GEOID, count(p.geometry) AS points FROM tracts t LEFT JOIN points p ON ST_Within(p.geometry,t.geometry) GROUP BY t.GEOID",
          { limit: 1000 },
        ),
      ),
    );
    assert.equal(result.rows.length, 878);
    logged.inTracts = result.rows.reduce((n, r) => n + r.points, 0);
    Object.assign(
      logged,
      await page.evaluate(() => {
        cancelAnimationFrame(window.frameID);
        return {
          animationFrames: window.ticks,
          longestFrameMs: Math.round(window.maxFrame),
        };
      }),
    );
    console.log(JSON.stringify(logged));
    await page.close();
  }
  }
} finally {
  local?.server.close();
  await browser.close();
}
