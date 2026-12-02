// The statistics worker on the GPU and on the CPU, in a real browser with its
// real GPU: local Moran at 9,999 permutations and the scan at 999 replicates
// (25% of the population within 61 miles, the radius benchmark-stats.mjs's
// advice gives), on the synthetic 9,129-area inputs (benchmark-inputs.mjs).
// Each pair must give identical p-values. Run after `npm run build`:
//   node scripts/benchmark-gpu.mjs                 (Chrome; BROWSER=webkit for WebKit)
// Measured on 2026-12-02 (Apple M-series, Chrome 143 with Metal): see
// DEVELOPER-GUIDE §14.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chromium, webkit } from "playwright";
import { byId, graph, inputs } from "./benchmark-inputs.mjs";

const port = 4197;
const base = `http://127.0.0.1:${port}/rumb/`;
const server = spawn(process.execPath, ["scripts/serve.mjs"], { env: { ...process.env, RUMB_PORT: String(port), RUMB_BASE: "/rumb/" }, stdio: "ignore" });
await new Promise((r) => setTimeout(r, 500));
const which = process.env.BROWSER === "webkit" ? "webkit" : "chromium";
const browser =
  which === "webkit"
    ? await webkit.launch()
    : await chromium.launch({ ...(existsSync("/Applications/Google Chrome.app") ? { channel: "chrome" } : {}), args: ["--enable-unsafe-webgpu"] });
try {
  const page = await browser.newPage();
  await page.goto(base);
  const { ids, queen, y, cases, population, xy } = inputs();
  const jobs = {
    lisa: { type: "analyze", values: byId(ids, y), neighbors: graph(ids, queen), permutations: 9999, seed: 12345 },
    scan: { type: "scan", cases: byId(ids, cases), population: byId(ids, population), points: byId(ids, xy), maxPop: 0.25, maxMiles: 61, permutations: 999, seed: 12345 },
  };
  const rows = [];
  for (const [name, job] of Object.entries(jobs)) {
    const out = {};
    for (const gpu of ["auto", "off"]) {
      out[gpu] = await page.evaluate(
        async ({ job, gpu }) => {
          const worker = new Worker(new URL("stats-worker.js", document.baseURI), { type: "module" });
          const t = performance.now();
          const result = await new Promise((resolve, reject) => {
            worker.onmessage = ({ data }) => data.progress == null && (data.ok ? resolve(data.result) : reject(new Error(data.error)));
            worker.postMessage({ id: 1, ...job, gpu });
          });
          const ms = performance.now() - t;
          worker.terminate();
          const p = result.clusters
            ? result.clusters.map((k) => [k.center, k.p, k.llr])
            : Object.fromEntries(Object.entries(result.byId).map(([id, r]) => [id, r.p]));
          return { ms, p: JSON.stringify(p), on: result.computedOn };
        },
        { job, gpu },
      );
    }
    const gpu = out.auto,
      cpu = out.off;
    rows.push({
      step: name,
      gpu: (gpu.ms / 1000).toFixed(2) + " s",
      cpu: (cpu.ms / 1000).toFixed(2) + " s",
      speedup: (cpu.ms / gpu.ms).toFixed(1) + "×",
      same: gpu.p === cpu.p ? "identical" : "DIFFERENT",
      on: gpu.on?.device === "gpu" ? `${gpu.on.name}, ${gpu.on.rechecked} rechecked` : "no GPU used",
    });
  }
  console.log(`GPU statistics in ${which}, 9,129 areas`);
  console.table(rows);
  if (rows.some((r) => r.same !== "identical")) process.exitCode = 1;
} finally {
  await browser.close();
  server.kill();
}
