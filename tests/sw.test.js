// The service worker's caches for R and its packages. public/sw.js runs here in
// a small stand-in for a worker, with in-memory caches and network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const REPO = "https://repo.r-wasm.org/bin/emscripten/contrib/4.6/";

const SITE = "https://example.test/";

/** `webr` is the version a build without its own copy of R asks for. */
function worker({ webr = "" } = {}) {
  const listeners = {};
  const stores = new Map();
  const net = { online: true, asked: [], bodies: {} };
  const key = (request) => String(request.url ?? request).split("?")[0];
  const caches = {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name);
      return {
        match: async (request) => store.get(key(request))?.clone(),
        put: async (request, response) => void store.set(key(request), response),
      };
    },
    async match(request) {
      for (const store of stores.values()) if (store.has(key(request))) return store.get(key(request)).clone();
      return undefined;
    },
    keys: async () => [...stores.keys()],
    delete: async (name) => stores.delete(name),
  };
  const fetch = async (request) => {
    const url = String(request.url ?? request);
    net.asked.push(url);
    if (!net.online) throw new TypeError("Failed to fetch");
    const response = new Response(net.bodies[url] ?? "missing", { status: url in net.bodies ? 200 : 404 });
    Object.defineProperty(response, "type", { value: "cors" });
    return response;
  };
  const self = {
    registration: { scope: SITE + "rumb/" },
    clients: { claim: async () => {} },
    addEventListener: (type, fn) => (listeners[type] = fn),
  };
  const code = readFileSync("public/sw.js", "utf8").replace("__SHARED_WEBR__", webr).replace('"__DATA_CACHES__"', "{}");
  vm.runInNewContext(code, { self, caches, fetch, URL, Request, Response, Headers, TypeError });
  /** The worker's answer, or undefined when it leaves the request alone. */
  const respond = async (url, method = "GET") => {
    let answer;
    listeners.fetch({ request: new Request(url, { method }), respondWith: (promise) => (answer = promise) });
    return answer;
  };
  const get = async (url) => (await respond(url))?.text();
  const activate = async () => {
    let done;
    listeners.activate({ waitUntil: (promise) => (done = promise) });
    await done;
  };
  return { net, stores, caches, respond, get, activate };
}

for (const name of ["PACKAGES", "PACKAGES.gz", "PACKAGES.rds"])
  test(`the R package index (${name}) is asked for again, and kept for offline`, async () => {
    const { net, get } = worker();
    net.bodies[REPO + name] = "sf 1.0";
    assert.equal(await get(REPO + name), "sf 1.0");
    net.bodies[REPO + name] = "sf 1.1";
    assert.equal(await get(REPO + name), "sf 1.1");
    net.online = false;
    assert.equal(await get(REPO + name), "sf 1.1");
  });

test("an index the network cannot give, never seen before, is an error", async () => {
  const { net, get } = worker();
  net.online = false;
  await assert.rejects(get(`${REPO}PACKAGES`), /Failed to fetch/);
});

test("R package files are fetched once", async () => {
  const { net, get } = worker();
  const file = `${REPO}sf_1.0.tgz`;
  net.bodies[file] = "package";
  assert.equal(await get(file), "package");
  net.online = false;
  assert.equal(await get(file), "package");
  assert.deepEqual(net.asked, [file]);
});

test("a failed download is not kept", async () => {
  const { net, get } = worker();
  const file = `${REPO}sf_1.1.tgz`;
  assert.equal(await get(file), "missing");
  net.bodies[file] = "package";
  assert.equal(await get(file), "package");
});

test("a package denr has kept is not downloaded again", async () => {
  const { net, caches, get } = worker();
  const file = `${REPO}sf_1.0.tgz`;
  await (await caches.open("pocket-r-packages-v1")).put(file, new Response("package"));
  assert.equal(await get(file), "package");
  assert.deepEqual(net.asked, []);
});

const ASKED = SITE + "rumb/vendor/webr-0.6.1/";
const DENR = SITE + "denr/webr-0.6.1/";
const PUBLIC = "https://webr.r-wasm.org/v0.6.1/";

test("R comes from denr, once, and is kept under denr's address", async () => {
  const { net, stores, get, respond } = worker({ webr: "0.6.1" });
  net.bodies[DENR + "R.wasm"] = "R itself";
  assert.equal(await get(ASKED + "R.wasm"), "R itself");
  net.online = false;
  assert.equal(await get(ASKED + "R.wasm"), "R itself");
  assert.deepEqual(net.asked, [DENR + "R.wasm"]);
  assert.deepEqual([...stores.get("rumb-r-0.6.1").keys()], [DENR + "R.wasm"]);
  // R asks for a file's size, and must not be offered ranges.
  const head = await respond(ASKED + "R.wasm", "HEAD");
  assert.equal(head.headers.get("Content-Length"), "8");
  assert.equal(head.headers.get("Accept-Ranges"), null);
});

test("R that denr has kept is used, and not stored twice", async () => {
  const { net, stores, caches, get, activate } = worker({ webr: "0.6.1" });
  await (await caches.open("pocket-r-webr-0.6.1")).put(DENR + "R.wasm", new Response("R itself"));
  net.online = false;
  await activate();
  assert.equal(await get(ASKED + "R.wasm"), "R itself");
  assert.deepEqual([...stores.keys()], ["pocket-r-webr-0.6.1"]);
});

test("without denr's copy R comes from webr.r-wasm.org, and denr is not asked again", async () => {
  const { net, get } = worker({ webr: "0.6.1" });
  net.bodies[PUBLIC + "R.js"] = "loader";
  net.bodies[PUBLIC + "R.wasm"] = "R itself";
  assert.equal(await get(ASKED + "R.js"), "loader");
  assert.equal(await get(ASKED + "R.wasm"), "R itself");
  assert.deepEqual(net.asked, [DENR + "R.js", PUBLIC + "R.js", PUBLIC + "R.wasm"]);
});

test("a new version of R replaces rumb's old one and leaves denr's alone", async () => {
  const { stores, caches, activate } = worker({ webr: "0.7.0" });
  for (const name of ["rumb-r-0.6.1", "rumb-r-0.7.0", "rumb-webr-packages-v1", "pocket-r-webr-0.6.1"]) await caches.open(name);
  await activate();
  assert.deepEqual([...stores.keys()], ["rumb-r-0.7.0", "rumb-webr-packages-v1", "pocket-r-webr-0.6.1"]);
});

test("a build with its own copy of R asks no one else", async () => {
  const { net, get } = worker();
  net.bodies[ASKED + "R.wasm"] = "own R";
  assert.equal(await get(ASKED + "R.wasm"), "own R");
  assert.deepEqual(net.asked, [ASKED + "R.wasm"]);
});
