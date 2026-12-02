import { test } from "node:test";
import assert from "node:assert/strict";
import { hexbin, rgb } from "../src/map/hexbin.js";
import { pointLook, renderOf, isExtruded } from "../src/map/point-looks.js";

// A deterministic scatter over Mississippi.
function scatter(n, seed = 7) {
  let s = seed;
  const next = () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  return Array.from({ length: n }, (_, i) => ({ id: "p" + i, position: [-91 + next() * 2.9, 30.2 + next() * 4.8] }));
}

const R = 6378137;
const merc = ([lon, lat]) => [(R * lon * Math.PI) / 180, R * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))];
function inside([x, y], ring) {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i],
      [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}
function miles([lon1, lat1], [lon2, lat2]) {
  const r = Math.PI / 180,
    a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return 2 * 3958.7613 * Math.asin(Math.sqrt(a));
}

test("hexbin puts every point in the hexagon drawn around it", () => {
  const points = scatter(2000);
  const { bins } = hexbin(points, 5);
  assert.equal(bins.reduce((n, b) => n + b.count, 0), points.length);
  const where = new Map();
  for (const b of bins) for (const id of b.ids) where.set(id, b);
  for (const p of points) {
    const ring = where.get(p.id).polygon.map(merc);
    assert.ok(inside(merc(p.position), ring), "point " + p.id + " lies in its hexagon");
  }
});

test("hexbin's hexagons share corners with their neighbours and match the size asked for", () => {
  const { bins } = hexbin(scatter(3000), 5);
  const key = ([lon, lat]) => lon.toFixed(7) + "," + lat.toFixed(7);
  const corners = new Map();
  for (const b of bins) for (const c of b.polygon.slice(0, 6)) corners.set(key(c), (corners.get(key(c)) || 0) + 1);
  // In a filled tiling most corners belong to three hexagons.
  const shared = [...corners.values()].filter((n) => n >= 2).length;
  assert.ok(shared / corners.size > 0.6, "corners are shared: " + shared + " of " + corners.size);
  // Center to corner is 5 miles on the ground at the middle latitude (32.6°).
  const middle = bins.reduce((best, b) => (Math.abs(b.center[1] - 32.6) < Math.abs(best.center[1] - 32.6) ? b : best));
  const d = miles(middle.center, middle.polygon[0]);
  assert.ok(Math.abs(d - 5) < 0.1, "center to corner " + d.toFixed(3) + " mi");
  assert.deepEqual(middle.polygon[0], middle.polygon[6], "rings are closed");
});

test("hexbin is stable, skips bad positions and handles nothing", () => {
  const points = scatter(300);
  const a = hexbin(points, 3),
    b = hexbin([...points].reverse(), 3);
  assert.deepEqual(a.bins.map((x) => [x.key, x.count]), b.bins.map((x) => [x.key, x.count]));
  assert.deepEqual(hexbin([], 5), { size: 0, bins: [] });
  assert.equal(hexbin([{ id: "x", position: [NaN, 3] }, { id: "y", position: [-90, 32] }], 5).bins.length, 1);
});

test("rgb reads hex colors", () => {
  assert.deepEqual(rgb("#ff8000"), [255, 128, 0]);
  assert.deepEqual(rgb("bad"), [128, 128, 128]);
});

const feature = (id, position, out) => ({
  type: "Feature",
  geometry: { type: "Point", coordinates: position },
  properties: { __rumb_id: id, ...(out ? { __rumb_out: true } : {}) },
});

test("pointLook draws hexagons classed by count, leaving out what a filter dims", () => {
  const features = scatter(500).map((p, i) => feature(p.id, p.position, i < 100));
  const look = pointLook("pts", features, { render: "hexbin", hexMiles: 10 }, { palette: "Lagoon", count: 5, classification: "quantile" });
  const [d] = look.descriptions;
  assert.equal(d.kind, "hexagons");
  assert.equal(d.beforeId, "anchor-areas");
  assert.equal(d.data.reduce((n, x) => n + x.count, 0), 400);
  assert.equal(look.legend.colors.length, look.legend.cuts.length + 1);
  assert.ok(d.data.every((x) => x.elevation === 0 && x.color.length === 3));
  // 3D: the tallest column is height × 2 × radius, above the roads.
  const tall = pointLook("pts", features, { render: "hexbin", hexMiles: 10, extrude: true, height: 2 }, {});
  const top = Math.max(...tall.descriptions[0].data.map((x) => x.elevation));
  assert.ok(Math.abs(top - 2 * 2 * 10 * 1609.344) < 1e-6);
  assert.equal(tall.descriptions[0].beforeId, "anchor-points");
});

test("pointLook draws a heatmap, and nothing for points or other kinds", () => {
  const features = scatter(50).map((p) => feature(p.id, p.position));
  const heat = pointLook("pts", features, { render: "heatmap", heatRadius: 500 }, { palette: "Lagoon" });
  assert.equal(heat.descriptions[0].radius, 100);
  assert.equal(heat.descriptions[0].data.length, 50);
  assert.equal(pointLook("pts", features, {}, {}), null);
  assert.equal(renderOf({ render: "hexbin" }, "polygon"), "points");
  assert.equal(renderOf({ render: "nonsense" }, "point"), "points");
  assert.equal(isExtruded({ render: "hexbin", extrude: true }, "point"), true);
  assert.equal(isExtruded({ render: "heatmap", extrude: true }, "point"), false);
});

test("a point layer drawn by deck.gl has no MapLibre points or labels", async () => {
  const { entryStyle, layerSpecs } = await import("../src/map/layer-specs.js");
  const colors = { outline: "#fff", pointStroke: "#000", label: "#111", halo: "#eee", selected: "#f00", neighbor: "#0f0" };
  const style = entryStyle({ style: { render: "hexbin" }, label: "name" }, "point");
  assert.equal(style.render, "hexbin");
  assert.deepEqual(layerSpecs("p", "point", colors, style), []);
  assert.equal(layerSpecs("p", "point", colors, entryStyle({ label: "name" }, "point")).length, 2);
  // Only point layers take a render; polygons keep theirs.
  assert.equal(entryStyle({ style: { render: "hexbin" } }, "polygon").render, undefined);
});

test("neighborLinks draws each pair once, one-way pairs too, and caps the count", async () => {
  const { neighborLinks } = await import("../src/map/flows.js");
  const pos = { a: [0, 0], b: [1, 0], c: [2, 0], d: [3, 0] };
  // a–b mutual, b–c mutual, c→d one way (k nearest), d names a missing area.
  const g = { a: ["b"], b: ["a", "c"], c: ["b", "d"], d: ["x"] };
  const { links, pairs, truncated } = neighborLinks(g, pos);
  assert.deepEqual(links.map((l) => l.from + l.to).sort(), ["ab", "bc", "cd"]);
  assert.equal(pairs, 3);
  assert.equal(truncated, false);
  const capped = neighborLinks(g, pos, { max: 2 });
  assert.equal(capped.links.length, 2);
  assert.equal(capped.truncated, true);
});

test("accessLinks draws every catchment pair, or each area's nearest past the limit", async () => {
  const { accessLinks } = await import("../src/map/flows.js");
  const demand = [[0, 0], [1, 1], null];
  const supply = [[5, 5], [6, 6]];
  const result = { pairs: [0, 0, 1, 0, 1, 0.25, 1, 1, 0.5, 2, 0, 1], nearestIndex: [0, 1, -1] };
  const all = accessLinks(result, demand, supply);
  assert.equal(all.links.length, 3, "an area without a position draws nothing");
  assert.equal(all.pairs, 4);
  assert.ok(all.links[0].width > all.links[1].width, "nearer (heavier) pairs are wider");
  const near = accessLinks(result, demand, supply, { max: 2 });
  assert.equal(near.nearestOnly, true);
  assert.deepEqual(near.links.map((l) => l.target), [[5, 5], [6, 6]]);
});
