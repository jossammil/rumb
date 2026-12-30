// The service worker's R package cache: the repository's index is asked for
// again every time, and package files are fetched once. public/sw.js runs here
// in a small stand-in for a worker, with an in-memory cache and network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const REPO = "https://repo.r-wasm.org/bin/emscripten/contrib/4.6/";

function worker() {
  const listeners = {};
  const stores = new Map();
  const net = { online: true, asked: [], bodies: {} };
  const caches = {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name);
      return {
        match: async (request) => store.get(request.url.split("?")[0])?.clone(),
        put: async (request, response) => void store.set(request.url.split("?")[0], response),
      };
    },
  };
  const fetch = async (request) => {
    net.asked.push(request.url);
    if (!net.online) throw new TypeError("Failed to fetch");
    const response = new Response(net.bodies[request.url] ?? "missing", { status: request.url in net.bodies ? 200 : 404 });
    Object.defineProperty(response, "type", { value: "cors" });
    return response;
  };
  const self = {
    registration: { scope: "https://example.test/rumb/" },
    addEventListener: (type, fn) => (listeners[type] = fn),
  };
  vm.runInNewContext(readFileSync("public/sw.js", "utf8"), { self, caches, fetch, URL, Request, Response, Headers, TypeError });
  /** What the worker answers a GET with, or undefined when it leaves it alone. */
  const get = async (url) => {
    let answer;
    listeners.fetch({ request: new Request(url), respondWith: (promise) => (answer = promise) });
    return answer && (await answer).text();
  };
  return { net, get };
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
