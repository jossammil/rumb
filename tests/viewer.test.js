import assert from "node:assert/strict";
import test from "node:test";
import { appUrl, embedCode, VIEWER_COMMANDS, viewerOptions, viewerUrl } from "../src/core/viewer.js";

test("viewer options come from the query", () => {
  assert.equal(viewerOptions(""), null);
  assert.equal(viewerOptions("?r=tx"), null);
  assert.equal(viewerOptions("?viewer=0"), null);
  assert.deepEqual(viewerOptions("?viewer=1"), { legend: true, layers: true });
  assert.deepEqual(viewerOptions("?viewer&legend=0"), { legend: false, layers: true });
  assert.deepEqual(viewerOptions("?viewer=1&layers=0&legend=1"), { legend: true, layers: false });
});

test("viewer links keep the region and only the options that differ", () => {
  assert.equal(viewerUrl("https://x.org/rumb/?at=1,2,3#state=old", "1.abc"), "https://x.org/rumb/?viewer=1#state=1.abc");
  assert.equal(
    viewerUrl("https://x.org/rumb/?r=tx", "1.abc", { legend: false, layers: false }),
    "https://x.org/rumb/?r=tx&viewer=1&legend=0&layers=0#state=1.abc",
  );
  assert.equal(
    viewerUrl("https://x.org/rumb/", "1.abc", { region: "de" }),
    "https://x.org/rumb/?r=de&viewer=1#state=1.abc",
  );
  assert.deepEqual(viewerOptions(new URL(viewerUrl("https://x.org/", "t", { layers: false })).search), { legend: true, layers: false });
  // Back to the app: the viewer's options go, the rest stays.
  assert.equal(appUrl("https://x.org/rumb/?r=tx&viewer=1&legend=0#state=1.abc"), "https://x.org/rumb/?r=tx#state=1.abc");
});

test("embed code quotes what it carries and bounds its size", () => {
  const code = embedCode('https://x.org/?viewer=1#state=a"b', { width: 50, height: "9000", title: "Fire & <rescue>" });
  assert.match(code, /^<iframe src="https:\/\/x\.org\/\?viewer=1#state=a&quot;b" width="200" height="4000" title="Fire &amp; &lt;rescue&gt;" style="border:0" loading="lazy"/);
  assert.match(embedCode("u", { width: "wide" }), /width="800" height="600" title="Map"/);
  assert.ok(VIEWER_COMMANDS.has("fullscreen"));
});
