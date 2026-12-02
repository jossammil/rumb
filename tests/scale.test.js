import assert from "node:assert/strict";
import { test } from "node:test";
import { formatScale, parseScale, scaleAt, zoomForScale } from "../src/geo/scale.js";

test("scale from zoom and latitude, and back", () => {
  // Zoom 0 at the equator: one 512-pixel tile spans the earth.
  const n = scaleAt(0, 0);
  assert.ok(Math.abs(n - 40075016.686 / 512 / (0.0254 / 96)) < 1, String(n));
  // Each zoom step halves N; latitude shrinks it by cos(lat).
  assert.ok(Math.abs(scaleAt(1, 0) * 2 - n) < 1e-6);
  assert.ok(Math.abs(scaleAt(0, 60) - n / 2) < 1e-3);
  for (const [z, lat] of [
    [5.6, 32.7],
    [12, 45],
    [17.3, -33.9],
  ])
    assert.ok(Math.abs(zoomForScale(scaleAt(z, lat), lat) - z) < 1e-9);
});

test("scales print and parse", () => {
  assert.equal(formatScale(2348912), "2,350,000");
  assert.equal(formatScale(24012), "24,000");
  assert.equal(formatScale(512.4), "512");
  assert.equal(formatScale(0), "—");
  assert.equal(parseScale("1:24000"), 24000);
  assert.equal(parseScale("1 : 24,000"), 24000);
  assert.equal(parseScale("24k"), 24000);
  assert.equal(parseScale("1:1.5M"), 1500000);
  assert.equal(parseScale("abc"), null);
  assert.equal(parseScale("0"), null);
});
