// Where the R console looks for R.
import assert from "node:assert/strict";
import test from "node:test";
import { pickSource, webrSources } from "../src/r/source.js";

const page = "https://example.test/rumb/?r=ms";
const denr = "https://example.test/denr/webr-0.6.1/";
const open = "https://webr.r-wasm.org/v0.6.1/";

test("a build with its own copy of R uses only that", () => {
  assert.deepEqual(webrSources({ folder: "vendor/webr-0.6.1", version: "0.6.1", page, controlled: true }), ["https://example.test/rumb/vendor/webr-0.6.1/"]);
});

test("the published site tries its service worker, denr, then the public copy", () => {
  assert.deepEqual(webrSources({ version: "0.6.1", page, controlled: true }), ["https://example.test/rumb/vendor/webr-0.6.1/", denr, open]);
  assert.deepEqual(webrSources({ version: "0.6.1", page }), [denr, open]);
});

test("the first address with webR's worker wins, and the last is taken on trust", async () => {
  const asked = [];
  const has = (...urls) => async (url, { method, redirect }) => {
    assert.equal(redirect, "error");
    asked.push(method + " " + url);
    return { ok: urls.some((u) => url.startsWith(u)) };
  };
  assert.equal(await pickSource([denr, open], has(denr)), denr);
  assert.equal(await pickSource([denr, open], has()), open);
  assert.equal(await pickSource([denr, open], async () => { throw new TypeError("Failed to fetch"); }), open);
  assert.equal(await pickSource([denr], has()), denr);
  assert.deepEqual(asked, ["HEAD " + denr + "webr-worker.js", "HEAD " + denr + "webr-worker.js"]);
});
