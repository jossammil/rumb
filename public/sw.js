// rumb service worker: offline use.
// - The app shell (page, scripts, styles, fonts) is cached when the worker
//   installs, with the default region's catalog and display geography.
// - DuckDB and GeoDaLib (vendor/<name>-<version>/) and the rest of the data are
//   cached the first time they load, or by "Download for offline" (the vendor
//   files and the open region's data).
// - Each region's data (data/<id>/) has its own cache, named by a hash of its
//   files, so rebuilding one state leaves the others cached; the index and
//   data/shared/ have one too.
// - R packages from repo.r-wasm.org are kept once fetched. The repository's
//   index is asked for again each time, and the kept copy serves offline.
// - A build without its own copy of R (the published site) gets R from denr,
//   which is on the same origin and publishes the same version, or else from
//   webr.r-wasm.org, and keeps it. What denr has already kept is used as it is,
//   for R and for packages; denr does the same with rumb's.
// - Byte-range requests are answered from a cached file when there is one.
// No cross-origin isolation headers are added: single-threaded DuckDB does not
// need them, and they would restrict cross-origin assets.
// scripts/build.mjs fills in VERSION, DATA_CACHES, PRECACHE, PREDATA and
// SHARED_WEBR (webR's version, or empty when the build has its own copy).
const VERSION = "__VERSION__";
const DATA_CACHES = "__DATA_CACHES__";
const PRECACHE = "__PRECACHE__";
const PREDATA = "__PREDATA__";
const SHELL = `rumb-shell-${VERSION}`;
/** The cache for a data path: its region's (data/<id>/…), else the shared one. */
const dataCache = (path) => DATA_CACHES[path.split("/")[1]] || DATA_CACHES.shared;
// Vendor folders carry their version, so one cache can keep them across app versions.
const VENDOR = "rumb-vendor-v1";
const WEBR_PKGS = "rumb-webr-packages-v1";
const WEBR_REPO = "https://repo.r-wasm.org/";
const SHARED_WEBR = "__SHARED_WEBR__";
const RUNTIME = `rumb-r-${SHARED_WEBR}`;
const RUNTIME_PATH = `vendor/webr-${SHARED_WEBR}/`;
const scope = new URL(self.registration.scope);
const DENR_R = new URL(`../denr/webr-${SHARED_WEBR}/`, scope).href;
const PUBLIC_R = `https://webr.r-wasm.org/v${SHARED_WEBR}/`;
const at = (path) => new Request(new URL(path, scope), { cache: "reload" });

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      await (await caches.open(SHELL)).addAll(PRECACHE.map(at));
      for (const path of PREDATA) await (await caches.open(dataCache(path))).add(at(path));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        // Older builds kept all data in one rumb-data-<hash> cache; it goes too.
        const stale =
          (name.startsWith("rumb-shell-") && name !== SHELL) ||
          (name.startsWith("rumb-r-") && name !== RUNTIME) ||
          (name.startsWith("rumb-data-") && !Object.values(DATA_CACHES).includes(name));
        if (stale) await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

async function cacheFirst(cacheName, request) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request, { ignoreSearch: true });
  if (hit) return hit;
  const response = await fetch(request);
  if (response.ok && response.status === 200 && (response.type === "basic" || response.type === "cors"))
    await cache.put(request, response.clone());
  return response;
}

async function networkFirst(cacheName, request) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (response.ok && response.status === 200 && (response.type === "basic" || response.type === "cors"))
      await cache.put(request, response.clone());
    return response;
  } catch (error) {
    const hit = await cache.match(request, { ignoreSearch: true });
    if (hit) return hit;
    throw error;
  }
}

/** A file any app on this origin has kept. Only for files whose address names their version. */
const keptAnywhere = (request) => caches.match(request, { ignoreSearch: true });

let runtimeSource = DENR_R;
/**
 * One of R's files. It is kept under the address it has at denr, wherever it
 * came from, so denr finds it too.
 */
async function runtimeFile(name) {
  const address = DENR_R + name;
  const hit = await keptAnywhere(address);
  if (hit) return hit;
  // A redirect is not the file: a site without denr may send the reader elsewhere.
  let response = await fetch(runtimeSource + name, { redirect: "error" }).catch(() => null);
  if (!response?.ok) {
    // denr is not there, or has another version: ask the public copy from now on.
    runtimeSource = PUBLIC_R;
    response = await fetch(PUBLIC_R + name);
  }
  if (response.status === 200) await (await caches.open(RUNTIME)).put(address, response.clone()).catch(() => {});
  return response;
}

/**
 * The answer to a request for one of R's files, under the address asked for
 * and always whole: R asks for some files' sizes first (HEAD), and reads them
 * in ranges only when that is offered.
 */
async function runtime(name, head) {
  const file = await runtimeFile(name);
  const headers = new Headers({ "Content-Type": file.headers.get("Content-Type") || "application/octet-stream" });
  if (!head) return new Response(file.body, { status: file.status, headers });
  headers.set("Content-Length", String((await file.blob()).size));
  return new Response(null, { status: file.status, headers });
}

async function shell(request) {
  const cache = await caches.open(SHELL);
  const url = new URL(request.url);
  if (request.mode === "navigate" && url.pathname === scope.pathname) {
    const page = await cache.match(new URL("./index.html", scope));
    if (page) return page;
  }
  return (await cache.match(request, { ignoreSearch: true })) || fetch(request);
}

/** A 206 slice of a cached file, or null when the file is not cached. */
async function cachedRange(request) {
  const hit = await caches.match(request.url, { ignoreSearch: true });
  if (!hit) return null;
  // A Blob is sliced without reading the whole file (the national tiles are 37 MB).
  const body = await hit.blob();
  const size = body.size;
  const m = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("range") || "");
  if (!m || (!m[1] && !m[2])) return null;
  let start = m[1] ? Number(m[1]) : size - Number(m[2]);
  let end = m[1] && m[2] ? Number(m[2]) : size - 1;
  start = Math.max(0, start);
  end = Math.min(end, size - 1);
  if (start > end)
    return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
  const headers = new Headers(hit.headers);
  headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
  headers.set("Content-Length", String(end - start + 1));
  headers.set("Accept-Ranges", "bytes");
  return new Response(body.slice(start, end + 1), { status: 206, headers });
}

/** HEAD from the cache (DuckDB asks for sizes before reading). */
async function cachedHead(request) {
  const hit = await caches.match(request.url, { ignoreSearch: true });
  if (!hit) return fetch(request);
  const headers = new Headers(hit.headers);
  headers.set("Content-Length", String((await hit.blob()).size));
  return new Response(null, { status: 200, headers });
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method === "GET" && url.href.startsWith(WEBR_REPO)) {
    // Package files carry their version and never change; the PACKAGES index does.
    const index = /\/PACKAGES(\.gz|\.rds)?$/.test(url.pathname);
    event.respondWith(index ? networkFirst(WEBR_PKGS, request) : keptAnywhere(request).then((hit) => hit || cacheFirst(WEBR_PKGS, request)));
    return;
  }
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  const path = url.pathname.slice(scope.pathname.length);
  if (path === "sw.js") return;
  if (SHARED_WEBR && path.startsWith(RUNTIME_PATH) && (request.method === "GET" || request.method === "HEAD")) {
    event.respondWith(runtime(path.slice(RUNTIME_PATH.length), request.method === "HEAD"));
    return;
  }
  if (request.method === "HEAD") {
    event.respondWith(cachedHead(request));
    return;
  }
  if (request.method !== "GET") return;
  if (request.headers.has("range")) {
    event.respondWith(cachedRange(request).then((r) => r || fetch(request)));
    return;
  }
  if (path.startsWith("vendor/")) event.respondWith(cacheFirst(VENDOR, request));
  else if (path.startsWith("data/")) event.respondWith(cacheFirst(dataCache(path), request));
  else event.respondWith(shell(request));
});
