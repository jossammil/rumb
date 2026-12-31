import assert from "node:assert/strict";
import { test } from "node:test";
import { scaleAt } from "../src/geo/scale.js";
import {
  addItem,
  contentBox,
  createLayout,
  duplicateLayout,
  fitZoom,
  frameScale,
  frameView,
  ITEM_TYPES,
  mapLabel,
  MAX_MAPS,
  moveItem,
  niceLength,
  normalizeLayout,
  normalizeLayouts,
  normalizeScene,
  northRotation,
  outsidePage,
  pageSize,
  printZoom,
  PX_PER_MM,
  reorder,
  resizeRect,
  scaleBar,
  sceneLayerIds,
  screenZoom,
  setPage,
  snapRect,
  snapTargets,
  TEMPLATES,
  uniqueName,
  updateItem,
} from "../src/print/layout.js";
import { printable, winAnsi, wrapText } from "../src/print/text.js";

const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} ≉ ${b}`);

test("page sizes turn with their orientation", () => {
  assert.deepEqual(pageSize({ size: "letter" }), { w: 215.9, h: 279.4 });
  assert.deepEqual(pageSize({ size: "letter", orientation: "landscape" }), { w: 279.4, h: 215.9 });
  assert.deepEqual(pageSize({ size: "a4", orientation: "landscape" }), { w: 297, h: 210 });
  assert.deepEqual(pageSize({ size: "custom", w: 300, h: 100 }), { w: 300, h: 100 });
  assert.deepEqual(pageSize({ size: "custom", w: 100, h: 300, orientation: "landscape" }), { w: 100, h: 300 });
  // Custom sizes stay within reason; unknown sizes are Letter.
  assert.deepEqual(pageSize({ size: "custom", w: 5, h: 99999 }), { w: 50, h: 1500 });
  assert.deepEqual(pageSize({ size: "nope" }), { w: 215.9, h: 279.4 });
  assert.deepEqual(contentBox({ size: "a4", margin: 10 }), { x: 10, y: 10, w: 190, h: 277 });
});

test("every template fits inside its margins on every paper", () => {
  for (const [key, t] of Object.entries(TEMPLATES))
    for (const size of ["letter", "legal", "tabloid", "a4", "a3"])
      for (const orientation of ["portrait", "landscape"]) {
        const l = createLayout(key, [], { page: { size, orientation } });
        const box = contentBox(l.page);
        assert.equal(outsidePage(l).length, 0, `${key} ${size} ${orientation}`);
        for (const i of l.items) {
          assert.ok(i.w > 0 && i.h > 0, `${key} ${size} ${orientation} ${i.id} has no size`);
          assert.ok(i.x >= box.x - 0.1 && i.x + i.w <= box.x + box.w + 0.1, `${key} ${size} ${orientation} ${i.id} x`);
          assert.ok(i.y >= box.y - 0.1 && i.y + i.h <= box.y + box.h + 0.1, `${key} ${size} ${orientation} ${i.id} y`);
        }
        assert.equal(l.items.filter((i) => i.type === "map").length, key === "twoMaps" ? 2 : 1, key);
        assert.ok(t.label);
      }
});

test("layouts are named, copied and changed without touching the original", () => {
  const a = createLayout("portrait", []);
  assert.equal(a.id, "layout-1");
  assert.equal(a.name, "Map layout");
  const b = createLayout("landscape", [a]);
  assert.equal(b.id, "layout-2");
  assert.equal(b.name, "Map layout 2");
  const c = duplicateLayout(a, [a, b]);
  assert.equal(c.id, "layout-3");
  assert.equal(c.name, "Map layout copy");
  c.items[0].text = "Changed";
  assert.notEqual(a.items[0].text, "Changed");
  assert.equal(uniqueName("X", ["X", "X 2"]), "X 3");

  const moved = moveItem(a, "title", 5, -2);
  const t0 = a.items.find((i) => i.id === "title"),
    t1 = moved.items.find((i) => i.id === "title");
  near(t1.x - t0.x, 5, 1e-6);
  near(t1.y - t0.y, -2, 1e-6);
  const locked = updateItem(a, "title", { locked: true });
  assert.deepEqual(moveItem(locked, "title", 5, 5).items.find((i) => i.id === "title").x, t0.x);

  // Up to MAX_MAPS map frames, and one locator map at most; other items get their own ids.
  let manyMaps = a;
  for (let n = 1; n < MAX_MAPS; n++) {
    manyMaps = addItem(manyMaps, "map");
    assert.ok(manyMaps, "map " + (n + 1));
  }
  assert.equal(manyMaps.items.filter((i) => i.type === "map").length, MAX_MAPS);
  assert.equal(addItem(manyMaps, "map"), null);
  const withText = addItem(addItem(a, "text"), "text");
  assert.deepEqual(withText.items.filter((i) => i.type === "text").map((i) => i.id), ["text-1", "text-2"]);
  const withInset = addItem(a, "inset");
  assert.equal(addItem(withInset, "inset"), null);
  const inset = withInset.items.at(-1),
    frame = a.items.find((i) => i.type === "map");
  assert.equal(inset.id, "inset");
  // The locator map starts in the map frame's lower-right corner.
  near(inset.x + inset.w, frame.x + frame.w - 3, 1e-6);
  near(inset.y + inset.h, frame.y + frame.h - 3, 1e-6);

  // Drawing order.
  const ids = (l) => l.items.map((i) => i.id);
  assert.equal(ids(reorder(a, "title", "front")).at(-1), "title");
  assert.equal(ids(reorder(a, "date", "back"))[0], "date");
  const up = ids(reorder(a, "title", "up"));
  assert.equal(up.indexOf("title"), 1);
  assert.equal(ids(reorder(a, "title", "down"))[0], "title");
});

test("a new page size can re-place a template's items and keeps their settings", () => {
  let l = createLayout("portrait", []);
  l = updateItem(l, "title", { text: "Poverty in Mississippi" });
  const same = setPage(l, { size: "a4" });
  assert.deepEqual(same.items, l.items);
  const refit = setPage(l, { size: "tabloid" }, { refit: true });
  assert.equal(refit.items.find((i) => i.id === "title").text, "Poverty in Mississippi");
  assert.ok(refit.items.find((i) => i.id === "map").w > l.items.find((i) => i.id === "map").w);
  assert.equal(outsidePage(refit).length, 0);
});

test("items snap to the page, its margins and other items", () => {
  const l = createLayout("portrait", []);
  const targets = snapTargets(l, "north");
  const map = l.items.find((i) => i.id === "map");
  // Moving: the right edge lands on the map's right edge.
  const { rect, guides } = snapRect({ x: map.x + map.w - 10 + 1.2, y: 100, w: 10, h: 14 }, targets, 2);
  near(rect.x + rect.w, map.x + map.w, 1e-9);
  assert.ok(guides.some((g) => g.axis === "x" && Math.abs(g.at - (map.x + map.w)) < 1e-9));
  // Too far: nothing moves.
  const far = snapRect({ x: 101.3, y: 151.7, w: 3, h: 3 }, { x: [{ at: 90 }], y: [{ at: 140 }] }, 2);
  assert.deepEqual(far.rect, { x: 101.3, y: 151.7, w: 3, h: 3 });
  assert.equal(far.guides.length, 0);
  // Centres snap too: the page's centre line.
  const { w } = pageSize(l.page);
  const centred = snapRect({ x: w / 2 - 20 + 0.8, y: 50, w: 40, h: 10 }, targets, 1);
  near(centred.rect.x + 20, w / 2, 1e-9);
  // Resizing from the south-east corner moves only those edges.
  const r = snapRect({ x: 10, y: 10, w: 50, h: 50 }, { x: [{ at: 61.5 }, { at: 11 }], y: [{ at: 59 }] }, 2, "se");
  assert.deepEqual(r.rect, { x: 10, y: 10, w: 51.5, h: 49 });
  const nw = snapRect({ x: 10, y: 10, w: 50, h: 50 }, { x: [{ at: 11 }], y: [{ at: 9 }] }, 2, "nw");
  assert.deepEqual(nw.rect, { x: 11, y: 9, w: 49, h: 51 });
  // Resizing keeps a minimum size.
  assert.deepEqual(resizeRect({ x: 10, y: 10, w: 20, h: 20 }, "nw", 30, 5), { x: 27, y: 15, w: 3, h: 15 });
  assert.deepEqual(resizeRect({ x: 10, y: 10, w: 20, h: 20 }, "e", 5, 99), { x: 10, y: 10, w: 25, h: 20 });
});

test("a map frame's scale follows from its print zoom", () => {
  // A frame drawn at its size in CSS pixels at zoom z shows 1:scaleAt(z, lat).
  const main = { center: [-89.7, 32.7], zoom: 6.2, bearing: 15, pitch: 0 };
  const item = { ...ITEM_TYPES.map.props, w: 180, h: 120 };
  // Following the main map fits its view inside the frame.
  const v = frameView(item, main, [1200, 700]);
  const fw = 180 * PX_PER_MM,
    fh = 120 * PX_PER_MM;
  near(v.zoom, 6.2 + Math.log2(Math.min(fw / 1200, fh / 700)));
  assert.equal(v.bearing, 15);
  near(fitZoom(6, [100, 100], [100 / PX_PER_MM, 100 / PX_PER_MM]), 6);
  // A typed scale sets the zoom.
  const typed = frameView({ ...item, scale: 250000 }, main, [1200, 700]);
  near(frameScale(typed), 250000, 1e-6);
  // A locked frame keeps its own view.
  const own = { center: [-90, 33], zoom: 8, bearing: 0, pitch: 0 };
  assert.deepEqual(frameView({ ...item, follow: false, view: own }, main, [1200, 700]), own);
  // On screen the frame is smaller; its zoom moves with the ratio and back.
  const z = screenZoom(8, 180, 340);
  near(z, 8 + Math.log2(340 / fw));
  near(printZoom(z, 180, 340), 8);
  near(frameScale(own), scaleAt(8, 33));
});

test("scale bars are a round length, and as long on paper as that length on the ground", () => {
  assert.equal(niceLength(7.3), 5);
  assert.equal(niceLength(2), 2);
  assert.equal(niceLength(0.031), 0.02);
  assert.equal(niceLength(1999), 1000);
  // At 1:250,000 one inch is 3.95 miles; 60 mm holds 9.3 miles, so the bar is 5 miles.
  const bar = scaleBar(250000, 60, "mi", 5);
  assert.equal(bar.length, 5);
  assert.equal(bar.units, "mi");
  near(bar.mm, (5 * 1609.344 * 1000) / 250000);
  assert.equal(bar.ticks.length, 6);
  assert.deepEqual(bar.ticks.map((t) => t.label), ["0", "1", "2", "3", "4", "5"]);
  near(bar.ticks[5].mm, bar.mm);
  // The bar measures what it says to within 1% at any scale and unit.
  for (const n of [1200, 24000, 100000, 2.35e6, 1.6e7])
    for (const units of ["mi", "km", "ft", "m"]) {
      const b = scaleBar(n, 50, units, 4);
      assert.ok(b.mm <= 50 + 1e-9 && b.mm > 50 / 5 - 1e-9, `${n} ${units} ${b.mm}`);
      const ground = ((b.mm / 1000) * n) / { mi: 1609.344, km: 1000, ft: 0.3048, m: 1 }[units];
      assert.ok(Math.abs(ground - b.length) / b.length < 0.01);
    }
  assert.deepEqual(scaleBar(24000, 50, "km", 4).ticks.map((t) => t.label), ["0", "0.25", "0.5", "0.75", "1"]);
  assert.equal(northRotation(30), -30);
  assert.equal(northRotation(undefined), -0);
});

test("saved layouts are checked", () => {
  const a = createLayout("poster", []);
  assert.deepEqual(normalizeLayout(JSON.parse(JSON.stringify(a))), a);
  const bad = normalizeLayout({
    id: "x",
    name: "  ",
    page: { size: "huge", margin: -5 },
    paper: "neon",
    dpi: 72,
    items: [
      { type: "map", id: "map", x: 1, y: 2, w: 3, h: 4, view: { center: [1, "a"], zoom: 3 }, scale: -1 },
      { type: "map", id: "map2" },
      { type: "bogus", id: "b" },
      { type: "text", id: "t", text: 5, size: 1000, color: "red", align: "middle" },
      { type: "text", id: "t" },
      { type: "image", id: "img", src: "javascript:alert(1)" },
      { type: "scalebar", id: "sb", units: "furlongs", segments: 99 },
    ],
  });
  assert.equal(bad.name, "Map layout");
  assert.deepEqual(bad.page, { size: "letter", orientation: "portrait", margin: 0 });
  assert.equal(bad.paper, "paper");
  assert.equal(bad.dpi, 300);
  assert.deepEqual(bad.items.map((i) => i.id), ["map", "map2", "t", "img", "sb"]);
  assert.equal(bad.items[0].view, null);
  assert.equal(bad.items[0].scale, null);
  assert.equal(bad.items[2].text, "Write about the map here.");
  assert.equal(bad.items[2].size, 144);
  assert.equal(bad.items[2].color, "#1d2125");
  assert.equal(bad.items[2].align, "left");
  assert.equal(bad.items[3].src, null);
  assert.equal(bad.items[4].units, "mi");
  assert.equal(bad.items[4].segments, 10);
  const list = normalizeLayouts([a, a, null, { items: "no" }]);
  assert.deepEqual(list.map((l) => l.id), ["layout-1", "layout-2"]);
  assert.deepEqual(normalizeLayouts("nope"), []);
});

test("text the standard PDF fonts cannot draw is swapped or reported", () => {
  assert.ok(winAnsi("é") && winAnsi("–") && winAnsi("·") && winAnsi("€") && winAnsi("×"));
  assert.ok(!winAnsi("≥") && !winAnsi("ő") && !winAnsi("中"));
  assert.deepEqual(printable("≥ 30.6"), { text: ">= 30.6", lost: [] });
  assert.deepEqual(printable("8.72–<14.94"), { text: "8.72–<14.94", lost: [] });
  assert.deepEqual(printable("Łódź, Erdős"), { text: "Lódz, Erdos", lost: [] });
  assert.deepEqual(printable("tract\u202f# 中文"), { text: "tract # ??", lost: ["中", "文"] });
  assert.deepEqual(printable("a\nb"), { text: "a\nb", lost: [] });
  assert.deepEqual(printable(null), { text: "", lost: [] });
});

test("text wraps to a width", () => {
  const measure = (s) => s.length; // one unit a character
  assert.deepEqual(wrapText("the quick brown fox", 10, measure), ["the quick", "brown fox"]);
  assert.deepEqual(wrapText("a\n\nb", 10, measure), ["a", "", "b"]);
  assert.deepEqual(wrapText("abcdefghijkl xy", 5, measure), ["abcde", "fghij", "kl xy"]);
  assert.deepEqual(wrapText("xy abcdefghijkl", 5, measure), ["xy", "abcde", "fghij", "kl"]);
  assert.deepEqual(wrapText("", 5, measure), [""]);
});

import { readFileSync } from "node:fs";
import { compose, fitText, MM_PER_PT } from "../src/print/compose.js";
import { PAPER_COLORS, PAPER_TOKENS } from "../src/print/paper.js";

test("paper colours are Workstation light's map colours", () => {
  const css = readFileSync(new URL("../src/styles/tokens.css", import.meta.url), "utf8");
  const block = css.slice(css.indexOf(':root[data-theme="workstation-light"]'));
  const body = block.slice(0, block.indexOf("}"));
  for (const [key, token] of Object.entries(PAPER_TOKENS)) {
    const m = body.match(new RegExp(token + ":\\s*([^;]+);"));
    assert.ok(m, token);
    assert.equal(PAPER_COLORS[key], m[1].trim().toLowerCase(), token);
  }
});

// Half a millimetre a character at 10 pt.
const env = (extra = {}) => ({
  measure: (t, s) => [...t].length * 0.05 * s.size,
  encode: (t) => printable(t).text,
  legends: [
    { id: "tracts", name: "Mississippi tracts", kind: "polygon", title: "Population below poverty", items: [{ color: "#fee", text: "< 8.72" }, { color: "#f00", text: "≥ 30.6" }], ramp: null, more: 0 },
    { id: "fire", name: "Fire stations", kind: "point", title: null, items: [{ color: "#00f", text: "Fire stations" }], ramp: null, more: 0 },
  ],
  frames: { map: { scale: 2.5e6, bearing: 0 }, inset: null },
  credits: "U.S. Census Bureau",
  date: "December 3, 2026",
  ...extra,
});

test("a layout composes to drawing operations", () => {
  const l = createLayout("portrait", []);
  const { ops, warnings } = compose(l, env());
  assert.deepEqual(warnings, []);
  assert.deepEqual(ops[0], { op: "rect", x: 0, y: 0, w: 215.9, h: 279.4, fill: "#ffffff" });
  const map = l.items.find((i) => i.id === "map");
  assert.ok(ops.some((o) => o.op === "frame" && o.id === "map" && o.w === map.w));
  const texts = ops.filter((o) => o.op === "text").map((o) => o.text);
  for (const t of ["Map title", "Subtitle", "Legend", "Mississippi tracts", "Population below poverty", ">= 30.6", "Fire stations", "U.S. Census Bureau", "December 3, 2026", "N", "1:2,500,000"])
    assert.ok(texts.includes(t), t);
  // The title sits inside its box, its baseline under the top.
  const title = l.items.find((i) => i.id === "title");
  const t = ops.find((o) => o.op === "text" && o.text === "Map title");
  assert.ok(t.x === title.x && t.y > title.y && t.y < title.y + title.h);
  near(t.y - title.y, 20 * MM_PER_PT * 0.86);
  // A point layer's entry is a dot.
  assert.ok(ops.some((o) => o.op === "circle" && o.fill === "#00f"));
});

test("the scale bar on the page measures what its labels say", () => {
  const l = createLayout("portrait", []);
  const item = l.items.find((i) => i.id === "scalebar");
  const { ops } = compose(l, env({ frames: { map: { scale: 250000, bearing: 0 } } }));
  const segs = ops.filter((o) => o.op === "rect" && o.y > item.y && o.y < item.y + item.h && o.x >= item.x && o.x < item.x + item.w);
  assert.equal(segs.length, 4);
  const lengthMm = segs.at(-1).x + segs.at(-1).w - segs[0].x;
  const label = ops.filter((o) => o.op === "text" && o.y < item.y + item.h && o.y > item.y && o.x >= item.x - 1 && o.x <= item.x + item.w);
  const miles = Math.max(...label.map((o) => +o.text).filter(Number.isFinite));
  // On the ground: mm on paper × 1:N, in miles; within 1%.
  const ground = (lengthMm / 1000) * 250000 / 1609.344;
  assert.ok(Math.abs(ground - miles) / miles < 0.01, `${ground} vs ${miles}`);
  assert.ok(label.some((o) => o.text === " mi"));
  // Everything stays inside the item.
  assert.ok(label.every((o) => o.x + o.text.length * 0.05 * o.size <= item.x + item.w + 0.01));
});

test("compose warns about what will not print well", () => {
  let l = createLayout("portrait", []);
  l = updateItem(l, "legend", { h: 6 });
  l = updateItem(l, "title", { text: "A title much too long to fit on one line of its little box, which is far too small for it", w: 40, h: 5 });
  l = moveItem(l, "date", 0, 50);
  l = addItem(l, "image");
  const { warnings } = compose(l, env({ frames: { map: null } }));
  const text = warnings.map((w) => w.item + ": " + w.text);
  assert.ok(text.some((t) => t.startsWith("legend: The legend does not fit")), text.join("\n"));
  assert.ok(text.some((t) => t.startsWith("title: The text in the title does not fit")), text.join("\n"));
  assert.ok(text.some((t) => t.startsWith("date: The date reaches past")), text.join("\n"));
  assert.ok(text.some((t) => t.startsWith("image-1: An image item has no picture")), text.join("\n"));
  assert.ok(text.some((t) => t.startsWith("scalebar: The scale bar has no map frame")), text.join("\n"));
  assert.ok(compose(l, env({ legends: [] })).warnings.some((w) => w.text === "The legend has no layers to show."));
  // Two columns hold what one could not.
  let tall = updateItem(createLayout("portrait", []), "legend", { h: 14 });
  assert.ok(compose(tall, env()).warnings.some((w) => w.item === "legend"));
  tall = updateItem(tall, "legend", { columns: 3 });
  assert.deepEqual(compose(tall, env()).warnings, []);
});

test("the north arrow turns against the bearing", () => {
  const l = createLayout("portrait", []);
  const n = l.items.find((i) => i.id === "north");
  const tipX = (bearing) => compose(l, env({ frames: { map: { scale: 1e6, bearing } } })).ops.find((o) => o.op === "poly").points[0][0];
  near(tipX(0), n.x + n.w / 2, 1e-9);
  // The map turned 90° clockwise: north points left.
  assert.ok(tipX(90) < n.x + n.w / 2 - 1);
  assert.ok(tipX(-90) > n.x + n.w / 2 + 1);
  assert.equal(fitText("abcdef", 4, (t) => t.length), "abc…");
  assert.equal(fitText("ab", 4, (t) => t.length), "ab");
});

test("a sized layer's legend prints nested circles at their map size", () => {
  const l = updateItem(createLayout("portrait", []), "legend", { h: 30, columns: 2 });
  const sizes = { title: "Population", color: null, items: [{ radius: 18, value: 900, text: "900" }, { radius: 9, value: 450, text: "450" }] };
  const legends = [{ id: "tracts", name: "Mississippi tracts", kind: "polygon", title: null, items: [{ color: "#fee", text: "Tracts" }], ramp: null, more: 0, sizes }];
  const { ops, warnings } = compose(l, env({ legends }));
  assert.deepEqual(warnings, []);
  const circles = ops.filter((o) => o.op === "circle" && !o.fill);
  assert.equal(circles.length, 2);
  // 18 CSS pixels are 4.76 mm on paper; the circles share a bottom edge.
  near(circles[0].r, 18 / PX_PER_MM, 1e-9);
  near(circles[0].y + circles[0].r, circles[1].y + circles[1].r, 1e-9);
  const texts = ops.filter((o) => o.op === "text").map((o) => o.text);
  for (const t of ["Size: Population", "900", "450"]) assert.ok(texts.includes(t), t);
});

test("multi-map scenes resolve hidden layer groups and link legends and scale bars per map", () => {
  assert.equal(normalizeScene(null), null);
  assert.equal(normalizeScene({ kind: "group", group: "  " }), null);
  assert.deepEqual(normalizeScene({ kind: "group", group: "g2" }), { kind: "group", group: "g2" });
  assert.deepEqual(normalizeScene({ kind: "layers", layers: ["a", "b", "a", 42] }), { kind: "layers", layers: ["a", "b"] });

  const state = {
    groups: [
      { id: "g1", name: "Baseline", visible: true },
      { id: "g2", name: "Scenario B", visible: false }, // hidden on main map!
    ],
    stack: [
      { id: "county", visible: true, group: "g1" },
      { id: "roads", visible: false, group: "g2" },
      { id: "hospitals", visible: true, group: "g2" },
      { id: "schools", visible: true },
    ],
  };
  assert.equal(sceneLayerIds(state, { scene: null }), null);
  // Group scene includes visible layers inside g2 even though g2 itself is hidden on the main map.
  assert.deepEqual(sceneLayerIds(state, { scene: { kind: "group", group: "g2" } }), ["hospitals"]);
  assert.deepEqual(sceneLayerIds(state, { scene: { kind: "layers", layers: ["schools", "county"] } }), ["county", "schools"]);

  let l = createLayout("twoMaps", []);
  l = updateItem(l, "map", { scene: { kind: "group", group: "g1" } });
  l = updateItem(l, "map-2", { scene: { kind: "group", group: "g2" } });
  l = updateItem(l, "legend", { mapId: "map-2" });
  l = updateItem(l, "scalebar", { mapId: "map-2" });
  const saved = normalizeLayout(JSON.parse(JSON.stringify(l)));
  assert.deepEqual(saved.items.find((i) => i.id === "map-2").scene, { kind: "group", group: "g2" });
  assert.equal(saved.items.find((i) => i.id === "legend").mapId, "map-2");

  const { ops, warnings } = compose(
    saved,
    env({
      legends: [
        { id: "county", name: "Counties", kind: "polygon", title: null, items: [{ color: "#fee", text: "Counties" }], ramp: null, more: 0 },
        { id: "hospitals", name: "Hospitals", kind: "point", title: null, items: [{ color: "#08f", text: "Hospitals" }], ramp: null, more: 0 },
      ],
      mapLayers: { map: ["county"], "map-2": ["hospitals"] },
      frames: {
        map: { scale: 2500000, bearing: 0 },
        maps: {
          map: { scale: 2500000, bearing: 0 },
          "map-2": { scale: 100000, bearing: 0 },
        },
      },
    }),
  );
  assert.deepEqual(warnings, []);
  const frameIds = ops.filter((o) => o.op === "frame").map((o) => o.id);
  assert.deepEqual(frameIds, ["map", "map-2"]);
  const texts = ops.filter((o) => o.op === "text").map((o) => o.text);
  // Legend linked to map-2 shows Hospitals and omits Counties; scalebar linked to map-2 shows 1:100,000.
  assert.ok(texts.includes("Hospitals"));
  assert.ok(!texts.includes("Counties"));
  assert.ok(texts.includes("1:100,000"));
});

test("a map frame's label prints when asked, inside the frame", () => {
  const l = createLayout("twoMaps", []);
  const [a, b] = l.items.filter((i) => i.type === "map");
  assert.equal(mapLabel(l, { ...a, name: "" }), "Map 1");
  assert.equal(mapLabel(l, { ...b, name: "", scene: { kind: "group", group: "g" } }, [{ id: "g", name: "Clinics" }]), "Clinics");
  assert.equal(mapLabel(l, { ...b, name: "Typed" }), "Typed");
  const env = { measure: (t) => t.length * 1.8, encode: (t) => t, legends: [], frames: {}, credits: "", date: "", mapLabels: { [a.id]: "Poverty rate" } };
  const texts = (layout) => compose(layout, env).ops.filter((o) => o.op === "text" && o.text === "Poverty rate");
  assert.equal(texts(l).length, 0, "off unless asked");
  const on = updateItem(l, a.id, { printLabel: true });
  const [text] = texts(on);
  assert.ok(text.x > a.x && text.y > a.y && text.y < a.y + 8, "in the frame's top-left corner");
  // Drawn after its frame, so the map does not cover it; a long name is cut to the frame.
  const ops = compose(on, env).ops;
  assert.ok(ops.indexOf(ops.find((o) => o.op === "text" && o.text === "Poverty rate")) > ops.findIndex((o) => o.op === "frame" && o.id === a.id));
  const long = compose(on, { ...env, mapLabels: { [a.id]: "x".repeat(400) } }).ops.find((o) => o.op === "text" && o.text.startsWith("xx"));
  assert.ok(env.measure(long.text) <= a.w, "cut to the frame");
  // Kept in a saved project, and off for anything else.
  assert.equal(normalizeLayouts([on])[0].items.find((i) => i.id === a.id).printLabel, true);
  assert.equal(normalizeLayouts([updateItem(l, a.id, { printLabel: "yes" })])[0].items.find((i) => i.id === a.id).printLabel, false);
});
