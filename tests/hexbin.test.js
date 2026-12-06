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

test("accessLinks draws every catchment pair, or each area's nearest past the limit or when requested", async () => {
  const { accessLinkOpacity, accessLinks } = await import("../src/map/flows.js");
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
  const opt = accessLinks(result, demand, supply, { nearestOnly: true });
  assert.equal(opt.nearestOnly, true);
  assert.equal(opt.links.length, 2);
  assert.ok(accessLinkOpacity(5, false) < accessLinkOpacity(10, false), "access links soften at low zoom");
  assert.ok(accessLinkOpacity(5, true) > accessLinkOpacity(5, false), "nearest-only links stay slightly firmer at state zoom");
});

test("idLookup matches ids a table holds as numbers or without leading zeros", async () => {
  const { idLookup } = await import("../src/map/flows.js");
  const find = idLookup(["01001020100", "28049010100", "c7"]);
  assert.equal(find("28049010100"), "28049010100");
  assert.equal(find(28049010100), "28049010100");
  assert.equal(find(1001020100), "01001020100", "a number lost its leading zero");
  assert.equal(find(" 01001020100 "), "01001020100");
  assert.equal(find("1001020100.0"), "01001020100");
  assert.equal(find("c7"), "c7");
  assert.equal(find("99"), null);
  assert.equal(find(null), null);
  assert.equal(find(""), null);
});

test("odFeatures turns table rows into flows between areas or coordinates", async () => {
  const { odFeatures, idLookup, miles } = await import("../src/map/flows.js");
  const at = { a: [-90, 32], b: [-89, 33], c: [-88, 34] };
  const rows = [
    { o: "a", d: "b", n: 12 },
    { o: "b", d: "a", n: "3" },
    { o: "a", d: "zz", n: 1 },
    { o: "c", d: "c", n: 4 },
    { o: "c", d: "a", n: null },
  ];
  const { features, unplaced, same } = odFeatures(rows, { mode: "areas", from: "o", to: "d", value: "n" }, { lookup: idLookup(Object.keys(at)), positionOf: (id) => at[id] || null });
  assert.equal(unplaced, 1);
  assert.equal(same, 1);
  assert.deepEqual(features.map((f) => f.properties.name), ["a → b", "b → a", "c → a"]);
  assert.deepEqual(features.map((f) => f.properties.n), [12, 3, null]);
  assert.deepEqual(features.map((f) => f.id), ["f0", "f1", "f2"]);
  assert.deepEqual(features[0].geometry.coordinates, [at.a, at.b]);
  // One degree of latitude and longitude near 32° N is about 85 miles.
  assert.ok(Math.abs(features[0].properties.miles - miles(at.a, at.b)) < 0.01 && features[0].properties.miles > 80 && features[0].properties.miles < 95);
  const coords = odFeatures(
    [{ x1: -90, y1: 32, x2: "-89.5", y2: "32.5" }, { x1: -90, y1: 32, x2: 200, y2: 0 }, { x1: "", y1: 32, x2: -89, y2: 33 }],
    { mode: "points", fromLon: "x1", fromLat: "y1", toLon: "x2", toLat: "y2" },
  );
  assert.equal(coords.features.length, 1);
  assert.equal(coords.unplaced, 2, "out-of-range and empty coordinates are left out");
  assert.equal(coords.features[0].properties.name, "-90, 32 → -89.5, 32.5");
});

test("lineLook draws a flow layer's lines as ground arcs, wider for larger values", async () => {
  const { lineLook, renderOf } = await import("../src/map/point-looks.js");
  const { entryStyle, layerSpecs } = await import("../src/map/layer-specs.js");
  const line = (id, v, color = "#336699") => ({
    type: "Feature",
    properties: { __rumb_id: id, __rumb_color: color, trips: v },
    geometry: { type: "LineString", coordinates: [[-90, 32], [-89.5, 32.2], [-89, 33]] },
  });
  const features = [line("f0", 100), line("f1", 25), line("f2", null), { ...line("f3", 50), properties: { ...line("f3", 50).properties, __rumb_out: true } }];
  assert.equal(lineLook("x", features, {}, { measure: "trips" }), null, "lines by default");
  assert.equal(renderOf({ render: "hexbin" }, "line"), "lines");
  const look = lineLook("x", features, { render: "arcs" }, { measure: "trips" });
  const [d] = look.descriptions;
  assert.equal(d.kind, "arcs");
  assert.equal(d.tilt, 90);
  assert.equal(d.data.length, 3, "what a filter dims is left out");
  assert.deepEqual(d.data[0].source, [-90, 32]);
  assert.deepEqual(d.data[0].target, [-89, 33], "an arc runs from a line's first point to its last");
  assert.deepEqual(d.data[0].targetColor, [51, 102, 153, 255]);
  assert.equal(d.data[0].color[3], 90, "arcs fade in toward the destination");
  assert.equal(d.data[0].width, 8);
  assert.ok(Math.abs(d.data[1].width - (0.75 + 7.25 * 0.5)) < 1e-9, "width grows with the square root");
  assert.equal(d.data[2].width, 0.75, "no value: the thinnest");
  assert.equal(lineLook("x", features, { render: "arcs", size: 4 }, {}).descriptions[0].data[0].width, 2, "no measure: the look's size");
  assert.equal(d.data[0].id, "f0");
  // A line layer drawn as arcs has no MapLibre lines.
  const colors = { outline: "#fff", pointStroke: "#000", label: "#111", halo: "#eee", selected: "#f00", neighbor: "#0f0" };
  assert.deepEqual(layerSpecs("l", "line", colors, entryStyle({ style: { render: "arcs" } }, "line")), []);
  assert.ok(layerSpecs("l", "line", colors, entryStyle({}, "line")).length > 0);
});
