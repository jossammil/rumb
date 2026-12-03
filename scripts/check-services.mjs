// Tries each public preset of the Browser panel (src/web/layers.js) against
// the real servers, as the app would: it asks with an Origin header and
// reports whether the server lets a page on another site read the answer
// (CORS), and what rumb finds there. Run by hand, not in CI:
//   node scripts/check-services.mjs [origin]
// The origin defaults to the published site's.
import { PRESETS } from "../src/web/layers.js";
import { classify, withParams } from "../src/web/urls.js";
import * as arcgis from "../src/web/arcgis.js";
import * as wms from "../src/web/wms.js";
import * as ogc from "../src/web/ogcapi.js";

const origin = process.argv[2] || "https://jossammil.github.io";

async function get(url) {
  const started = Date.now();
  const response = await fetch(url, { headers: { Origin: origin, "User-Agent": "rumb-check-services" }, signal: AbortSignal.timeout(30000) });
  const allow = response.headers.get("access-control-allow-origin");
  return {
    ok: response.ok,
    status: response.status,
    cors: allow === "*" || allow === origin,
    ms: Date.now() - started,
    text: await response.text(),
  };
}

async function check(url) {
  const { kind } = classify(url);
  if (kind === "arcgis") {
    const r = await get(withParams(url, { f: "json" }));
    const info = arcgis.describe(arcgis.checkError(JSON.parse(r.text)), url);
    const what = info.layers ? info.layers.length + " layers" : "";
    return { r, found: [info.type || info.kind, info.cached ? "cached" : "", what].filter(Boolean).join(", ") };
  }
  if (kind === "wms") {
    const r = await get(wms.capabilitiesURL(url));
    const caps = wms.parseCapabilities(r.text, url);
    return { r, found: caps.layers.filter((l) => l.mercator).length + " layers in Web Mercator" };
  }
  if (kind === "ogcapi") {
    const r = await get(withParams(url, { f: "json" }));
    return { r, found: ogc.collections(JSON.parse(r.text), url).length + " feature collections" };
  }
  throw new Error("not checked: " + kind);
}

let failures = 0;
for (const { group, items } of PRESETS)
  for (const { name, url } of items) {
    try {
      const { r, found } = await check(url);
      const ok = r.ok && r.cors;
      if (!ok) failures++;
      console.log(`${ok ? "OK  " : "FAIL"} ${group} · ${name}: ${r.status}, ${r.cors ? "CORS allowed" : "no CORS"}, ${r.ms} ms; ${found}`);
    } catch (error) {
      failures++;
      console.log(`FAIL ${group} · ${name}: ${error.message}`);
    }
  }
process.exitCode = failures ? 1 : 0;
