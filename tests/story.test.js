import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  IMAGE_MAX,
  LAYOUTS,
  STORY_FORMAT,
  STORY_VERSION,
  addImageScene,
  addScene,
  addSourceScene,
  createStory,
  duplicateScene,
  freshId,
  isImageSource,
  makeScene,
  moveScene,
  normalizeScene,
  normalizeStories,
  normalizeStory,
  normalizeView,
  removeScene,
  sceneLabel,
  updateScene,
  statText,
  updateStory,
  withoutNotes,
} from "../src/story/core/model.js";
import {
  ANNOTATION_KINDS,
  ANNOTATION_STYLES,
  normalizeAnnotation,
  normalizeAnnotations,
  resolvePoints,
  sketchEllipsePath,
  sketchLinePath,
  sketchRectPath,
} from "../src/story/core/annotations.js";
import {
  activeCue,
  chunksToCues,
  deleteCue,
  formatSrt,
  formatTimestamp,
  formatVtt,
  mergeCueWithNext,
  normalizeVtt,
  parseSubtitles,
  parseTimestamp,
  parseVtt,
  shiftCues,
  splitCue,
  updateCue,
} from "../src/story/core/captions.js";
import { excalidrawToSvg, extractExcalidrawFrames, svgToDataUrl } from "../src/story/core/sketch.js";
import { filterTableRows, normalizeTable, parseDelimited, sortTableRows, tableFromObjects } from "../src/story/core/table.js";
import { base64ToBytes, bytesToBase64, gunzipBytes, gzipBytes } from "../src/story/core/media.js";
import { decryptPayload, encryptPayload } from "../src/story/core/crypto.js";
import { planHandoutPages } from "../src/story/core/handout-layout.js";
import { buildPresenterHtml, formatElapsed, makePresenterState } from "../src/story/core/presenter-sync.js";
import { buildCsp, packFolder, packSingleFile, safeScriptText } from "../src/story/core/pack.js";
import { dedupeLooks, rewriteExpressions } from "../src/story/looks.js";
import { parseInline, parseMarkdown, plainText, safeHref, toNodes } from "../src/story/core/markdown.js";
import { announcement, keyAction, stepIndex } from "../src/story/core/player.js";
import { defaults, normalizeState } from "../src/core/state.js";
import { shareState } from "../src/core/share.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const catalog = JSON.parse(readFileSync(path.join(root, "public/data/ms/catalog.json"), "utf8"));
const view = { center: [-90.1848123456, 32.2988], zoom: 9.25, bearing: 12.34, pitch: 0 };
const mapStage = { type: "map", view, snapshot: { active: "tracts", stack: [{ id: "tracts", visible: true }] } };

test("a story's scenes are added, moved, copied, changed and removed", () => {
  let { stories, story } = createStory([], { title: "  Uninsured in Mississippi  " });
  assert.equal(story.id, "story1");
  assert.equal(story.title, "Uninsured in Mississippi");
  const a = makeScene(story, { title: "Statewide", stage: mapStage });
  story = addScene(story, a);
  const b = makeScene(story, { title: "Delta", stage: { ...mapStage, view: { ...view, zoom: 10 } } });
  story = addScene(story, b);
  const t = makeScene(story, { stage: { type: "title" } });
  story = addScene(story, t, null);
  assert.deepEqual(story.scenes.map((s) => s.id), ["scene1", "scene2", "scene3"]);
  story = moveScene(story, "scene3", 0);
  assert.deepEqual(story.scenes.map((s) => s.id), ["scene3", "scene1", "scene2"]);
  assert.equal(sceneLabel(story.scenes[0], 0), "Title");
  assert.equal(sceneLabel({ ...story.scenes[1], title: "" }, 1), "Scene 2");
  story = duplicateScene(story, "scene1");
  assert.deepEqual(story.scenes.map((s) => s.id), ["scene3", "scene1", "scene4", "scene2"]);
  assert.equal(story.scenes[2].title, "Statewide (copy)");
  // A copy's snapshot is its own, not shared with the original.
  assert.notEqual(story.scenes[2].stage.snapshot, story.scenes[1].stage.snapshot);
  story = updateScene(story, "scene4", { narrative: "**Hello**", transition: { kind: "fade" } });
  assert.deepEqual(story.scenes[2].transition, { kind: "fade", ms: 600 });
  story = removeScene(story, "scene1");
  // A deleted id is never given out again.
  assert.equal(makeScene(story, { stage: { type: "title" } }).id, "scene5");
  stories = updateStory([story], story.id, { subtitle: "2025" });
  assert.equal(stories[0].subtitle, "2025");
  assert.equal(freshId("story", ["story2", "other9"]), "story3");
});

test("saved stories are checked: bad scenes dropped, fields clamped, unknown stages kept", () => {
  const raw = [
    {
      id: "story1",
      title: "",
      scenes: [
        { id: "scene1", stage: { type: "map", view: { center: [0, 120], zoom: 3 } } },
        { id: "scene2", stage: { type: "map", view: { ...view, bearing: 190, pitch: 99 } }, transition: { kind: "warp", ms: 1e9 }, advance: { kind: "timer", seconds: 0 }, thumb: "javascript:alert(1)" },
        { id: "scene2", stage: { type: "title" } },
        { id: "scene3", stage: { type: "chart", spec: { a: 1 } } },
        { id: "bad id!", stage: { type: "title" } },
      ],
    },
    { id: "story1", title: "duplicate" },
    "nonsense",
  ];
  const [story, ...rest] = normalizeStories(raw);
  assert.equal(rest.length, 0);
  assert.equal(story.title, "Untitled story");
  assert.deepEqual(story.scenes.map((s) => s.id), ["scene2", "scene3"]);
  const s2 = story.scenes[0];
  assert.equal(s2.stage.view.bearing, -170);
  assert.equal(s2.stage.view.pitch, 85);
  assert.deepEqual(s2.transition, { kind: "fly", ms: 10000 });
  assert.deepEqual(s2.advance, { kind: "timer", seconds: 1 });
  assert.equal(s2.thumb, null);
  assert.deepEqual(story.scenes[1].stage, { type: "chart", spec: { a: 1 } });
  assert.equal(normalizeView({ center: [-90, 32] }), null);
  assert.equal(normalizeScene({ id: "x", stage: { type: "map", view } }).stage.snapshot, null);
  assert.equal(normalizeStories("x").length, 0);
});

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test("a picture scene keeps a safe image, its description and where it came from", () => {
  assert.equal(isImageSource(PNG), true);
  assert.equal(isImageSource("data:image/svg+xml;base64,PHN2Zy8+"), true);
  for (const bad of ["https://example.com/a.png", "javascript:alert(1)", "data:text/html;base64,PGI+", "data:image/png;base64,ab cd", "data:image/png,raw", 42])
    assert.equal(isImageSource(bad), false, String(bad));
  assert.equal(isImageSource("data:image/png;base64," + "A".repeat(IMAGE_MAX)), false);
  const scene = normalizeScene({ id: "scene1", title: "Rates", stage: { type: "image", src: PNG, alt: " A bar chart ", source: "DENR", extra: 1 } });
  assert.deepEqual(scene.stage, { type: "image", src: PNG, alt: "A bar chart", source: "DENR" });
  assert.equal(normalizeScene({ id: "scene1", stage: { type: "image", src: "https://example.com/a.png" } }), null);
});

test("a picture from DENR joins a chosen story, or a new one", () => {
  const { stories } = createStory([], { title: "Coast" });
  const added = addImageScene(stories, "story1", { title: "Rates by county", narrative: "From R.", src: PNG, alt: "Bars", source: "DENR" });
  assert.equal(added.stories.length, 1);
  assert.equal(added.story.scenes.length, 1);
  assert.equal(added.scene.stage.type, "image");
  assert.equal(added.scene.transition.kind, "fade");
  assert.equal(added.stories[0], added.story);
  const fresh = addImageScene(added.stories, "", { title: "Model", src: PNG, storyTitle: "From R" });
  assert.deepEqual(fresh.stories.map((s) => s.title), ["Coast", "From R"]);
  assert.equal(fresh.story.scenes[0].title, "Model");
  assert.throws(() => addImageScene(stories, "story9", { src: PNG }), /no longer in the project/);
  assert.throws(() => addImageScene(stories, "story1", { src: "https://x/y.png" }), /PNG, JPEG, WebP or SVG/);
});

test("stories live in the project state and never travel in a share link", () => {
  const story = createStory([], { title: "Tour" }).story;
  const state = normalizeState({ stories: [addScene(story, makeScene(story, { stage: mapStage }))] }, catalog);
  assert.equal(state.stories.length, 1);
  assert.deepEqual(defaults(catalog).stories, []);
  assert.deepEqual(normalizeState({ stories: "bad" }, catalog).stories, []);
  const shared = shareState(state, { camera: null, isShared: () => true, reference: state.active });
  assert.ok(!JSON.stringify(shared).includes("Tour"));
});

test("Markdown: blocks, inline marks and links", () => {
  const blocks = parseMarkdown("# Title\n\nSome **bold** and *it* with `x<y`.\nNext line\n\n- one\n- two\n  more\n\n1. first\n\n> quoted *text*\n\n---\n\n[site](https://example.org/a?b=1)");
  assert.deepEqual(
    blocks.map((b) => b.type),
    ["h", "p", "ul", "ol", "quote", "hr", "p"],
  );
  assert.deepEqual(blocks[1].children.map((n) => n.type), ["text", "strong", "text", "em", "text", "code", "text", "br", "text"]);
  assert.deepEqual(blocks[2].items.length, 2);
  assert.equal(blocks[6].children[0].href, "https://example.org/a?b=1");
  assert.equal(plainText("## A *b*\n\n- c\n- `d`"), "A b c d");
  assert.deepEqual(parseInline("snake_case_name"), [{ type: "text", text: "snake_case_name" }]);
  assert.deepEqual(parseInline("\\*not em\\*"), [{ type: "text", text: "*not em*" }]);
});

test("Markdown never lets script or unsafe links through", () => {
  for (const url of ["javascript:alert(1)", "JAVASCRIPT:alert(1)", "data:text/html,<b>", "vbscript:x", " java\nscript:x", "//evil.example", "https://a.b/<script>"])
    assert.equal(safeHref(url), null, url);
  assert.equal(safeHref("mailto:a@b.org"), "mailto:a@b.org");
  // An unsafe link keeps its text, without the link.
  assert.deepEqual(parseInline("[click](javascript:alert(1))"), [{ type: "text", text: "click" }]);
  // HTML stays text: the builder below would put it in a text node.
  const made = [];
  const h = (tag, props, ...children) => {
    made.push(tag);
    return { tag, props, children: children.flat(Infinity) };
  };
  const nodes = toNodes(parseMarkdown('<img src=x onerror="alert(1)"> <script>alert(1)</script> [a](https://ok.org)'), h);
  assert.deepEqual(made.sort(), ["a", "p"]);
  assert.equal(nodes[0].children[0], '<img src=x onerror="alert(1)"> <script>alert(1)</script> ');
  assert.equal(nodes[0].children[1].props.rel, "noopener noreferrer");
});

test("the player's keys step through a story and stay in range", () => {
  for (const key of ["ArrowRight", "ArrowDown", "PageDown", " ", "Enter", "n", "N"]) assert.equal(keyAction(key), "next", key);
  for (const key of ["ArrowLeft", "ArrowUp", "PageUp", "Backspace", "p"]) assert.equal(keyAction(key), "prev", key);
  assert.equal(keyAction("Home"), "first");
  assert.equal(keyAction("End"), "last");
  assert.equal(keyAction("Escape"), "exit");
  assert.equal(keyAction("s"), "notes");
  assert.equal(keyAction("F"), "fullscreen");
  assert.equal(keyAction("x"), null);
  assert.equal(keyAction("Tab"), null);
  assert.equal(stepIndex("next", 0, 3), 1);
  assert.equal(stepIndex("next", 2, 3), 2);
  assert.equal(stepIndex("prev", 0, 3), 0);
  assert.equal(stepIndex("first", 2, 3), 0);
  assert.equal(stepIndex("last", 0, 3), 2);
  assert.equal(stepIndex("next", 0, 0), -1);
  const scene = normalizeScene({ id: "scene2", title: "", stage: mapStage });
  assert.equal(announcement(scene, 1, 5), "Scene 2 of 5: Scene 2");
  assert.equal(announcement({ ...scene, title: "The coast" }, 1, 5), "Scene 2 of 5: The coast");
});

test("src/story/core imports nothing outside it but ui/dom.js", () => {
  const core = path.join(root, "src/story/core");
  const allowed = new Set([path.join(root, "src/ui/dom.js")]);
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = path.join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith(".js")) files.push(p);
    }
  };
  walk(core);
  assert.ok(files.length >= 2);
  for (const file of files) {
    const src = readFileSync(file, "utf8");
    for (const [, spec] of src.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)["']([^"']+)["']/gm)) {
      assert.ok(spec.startsWith("."), `${path.relative(root, file)} imports the package ${spec}`);
      const target = path.resolve(path.dirname(file), spec);
      assert.ok(target.startsWith(core + path.sep) || allowed.has(target), `${path.relative(root, file)} imports ${spec}`);
    }
  }
});

test("a map scene keeps the stack, looks and views, and goes back as a store patch", async () => {
  const { snapshotScene, scenePatch, missingLayers, SCENE_VIEW_KEYS } = await import("../src/story/capture.js");
  const base = defaults(catalog);
  const state = {
    ...base,
    active: "lyrA",
    measure: "uninsured",
    palette: "Viridis",
    mode: "cluster",
    result: { kind: "lisa", values: [1, 2] },
    selected: "28049",
    picks: ["1"],
    stack: [
      { id: "lyrB", visible: false, style: { opacity: 0.5 } },
      { id: "lyrA", visible: true, label: "name", group: "g1" },
    ],
    groups: [{ id: "g1", name: "Health", open: true, visible: true }],
    layerViews: { lyrB: { measure: "poverty", mode: "value", result: { big: true }, selected: "x" } },
    roads: "below",
    filter: { kind: "radius", center: [-90, 32], miles: 10 },
    filterMode: "hide",
  };
  const snap = snapshotScene(state);
  assert.deepEqual(Object.keys(snap.views).sort(), ["lyrA", "lyrB"]);
  assert.equal(snap.views.lyrA.result.kind, "lisa");
  // A result the map does not show, and the selection, stay out.
  assert.equal(snap.views.lyrB.result, undefined);
  assert.equal(snap.views.lyrB.selected, undefined);
  assert.ok(!SCENE_VIEW_KEYS.includes("selected"));
  // The snapshot is a copy: later edits to the state do not reach it.
  state.stack[0].style.opacity = 1;
  assert.equal(snap.stack[0].style.opacity, 0.5);

  // Back over a state where another layer is current and lyrB is gone from the project.
  const now = { ...base, active: "other", measure: "m1", stack: [{ id: "other", visible: true }], layerViews: {}, selected: "9", roads: "above" };
  const known = (id) => id !== "lyrB";
  assert.deepEqual(missingLayers(snap, known), ["lyrB"]);
  const patch = scenePatch(now, snap, known);
  assert.equal(patch.active, "lyrA");
  assert.deepEqual(patch.stack.map((e) => e.id), ["lyrA"]);
  assert.equal(patch.stack[0].group, "g1");
  assert.equal(patch.measure, "uninsured");
  assert.equal(patch.result.kind, "lisa");
  assert.equal(patch.selected, null);
  assert.deepEqual(patch.picks, []);
  // The layer that was current keeps its own view for later.
  assert.equal(patch.layerViews.other.measure, "m1");
  assert.equal(patch.layerViews.lyrA, undefined);
  assert.equal(patch.roads, "below");
  assert.equal(patch.filterMode, "hide");
  assert.equal(patch.filter.miles, 10);
  // All of a scene's layers gone: nothing to put back.
  assert.equal(scenePatch(now, snap, () => false), null);
  assert.equal(scenePatch(now, null), null);
  // A scene whose current layer is gone shows its top layer instead.
  const p2 = scenePatch(now, { ...snap, active: "lyrZ" }, () => true);
  assert.equal(p2.active, "lyrA");
  assert.equal(p2.measure, "uninsured");
});

test("model normalizes story layout, locked map stages and safe rumbUrl", () => {
  assert.ok(LAYOUTS.tour && LAYOUTS.scroll);
  assert.equal(normalizeStory({ id: "s1", layout: "scroll", scenes: [] }).layout, "scroll");
  assert.equal(normalizeStory({ id: "s1", layout: "bogus", scenes: [] }).layout, "tour");
  const locked = normalizeScene({ id: "sc1", stage: { type: "map", view, locked: true, rumbUrl: "https://example.org/rumb/?viewer=1#state=abc" } });
  assert.equal(locked.stage.locked, true);
  assert.equal(locked.stage.rumbUrl, "https://example.org/rumb/?viewer=1#state=abc");
  const badUrl = normalizeScene({ id: "sc2", stage: { type: "map", view, rumbUrl: "javascript:alert(1)" } });
  assert.equal(badUrl.stage.locked, false);
  assert.equal(badUrl.stage.rumbUrl, undefined);
});

test("looks.js deduplicates shared GeoJSON geometry and rewrites __rumb_* expressions", () => {
  const makeFeature = (id, name, color, size, out) => ({
    type: "Feature",
    geometry: { type: "Point", coordinates: [-90 + id, 32] },
    properties: { __rumb_id: id, name, __rumb_color: color, ...(size != null ? { __rumb_size: size } : {}), ...(out != null ? { __rumb_out: out } : {}) },
  });
  const mkStyle = (features) => ({
    version: 8,
    sources: {
      "lyr-a": { type: "geojson", data: { type: "FeatureCollection", features } },
    },
    layers: [
      {
        id: "lyr-a-fill",
        type: "circle",
        source: "lyr-a",
        paint: {
          "circle-color": ["coalesce", ["get", "__rumb_color"], "#ccc"],
          "circle-radius": ["get", "__rumb_size"],
        },
        filter: ["!=", ["get", "__rumb_out"], true],
      },
    ],
  });

  const s1 = {
    sceneId: "scene1",
    style: mkStyle([makeFeature(1, "A", "#f00", 6, false), makeFeature(2, "B", "#0f0", 10, true)]),
    layers: [{ id: "a", name: "Layer A", mapLayers: ["lyr-a-fill"] }],
    legend: [],
    credits: "",
    view,
  };
  // Scene 2: same geometry, different colours, same sizes -> shares source, new __c2, reuses __s1.
  const s2 = {
    sceneId: "scene2",
    style: mkStyle([makeFeature(1, "A", "#00f", 6, false), makeFeature(2, "B", "#ff0", 10, false)]),
    layers: [{ id: "a", name: "Layer A", mapLayers: ["lyr-a-fill"] }],
    legend: [],
    credits: "",
    view,
  };
  // Scene 3: same colours as Scene 1 -> reuses __c1!
  const s3 = {
    sceneId: "scene3",
    style: mkStyle([makeFeature(1, "A", "#f00", 6, false), makeFeature(2, "B", "#0f0", 10, true)]),
    layers: [{ id: "a", name: "Layer A", mapLayers: ["lyr-a-fill"] }],
    legend: [],
    credits: "",
    view,
  };
  // Scene 4: filtered geometry (1 feature instead of 2) -> gets variant id lyr-a~2 without clobbering lyr-a.
  const s4 = {
    sceneId: "scene4",
    style: mkStyle([makeFeature(1, "A", "#123", 8, false)]),
    layers: [{ id: "a", name: "Layer A", mapLayers: ["lyr-a-fill"] }],
    legend: [],
    credits: "",
    view,
  };

  const out = dedupeLooks([s1, s2, s3, s4]);
  assert.deepEqual([...out.sharedGeojson.keys()], ["lyr-a", "lyr-a~2"]);
  const sharedA = out.sharedGeojson.get("lyr-a");
  assert.equal(sharedA.features.length, 2);
  assert.equal(sharedA.features[0].properties.__c1, "#f00");
  assert.equal(sharedA.features[0].properties.__c2, "#00f");
  assert.equal(sharedA.features[0].properties.__s1, 6);
  assert.equal(sharedA.features[0].properties.__s2, undefined);
  assert.equal(sharedA.features[0].properties.__rumb_color, undefined);

  assert.deepEqual(out.scenes[0].styleLayers[0].paint["circle-color"], ["coalesce", ["get", "__c1"], "#ccc"]);
  assert.deepEqual(out.scenes[1].styleLayers[0].paint["circle-color"], ["coalesce", ["get", "__c2"], "#ccc"]);
  assert.deepEqual(out.scenes[1].styleLayers[0].paint["circle-radius"], ["get", "__s1"]);
  assert.deepEqual(out.scenes[2].styleLayers[0].paint["circle-color"], ["coalesce", ["get", "__c1"], "#ccc"]);
  assert.equal(out.scenes[3].styleLayers[0].source, "lyr-a~2");
  assert.equal(out.sharedGeojson.get("lyr-a~2").features.length, 1);
  assert.deepEqual(rewriteExpressions(["==", "__rumb_out", true], { __rumb_out: "__o1" }), ["==", "__o1", true]);
});

test("media.js and pack.js round-trip gzip+base64, build strict CSP, escape script tags and pack folder", async () => {
  const payload = JSON.stringify({ hello: "world", arr: Array.from({ length: 100 }, (_, i) => i) });
  const gz = await gzipBytes(payload);
  const b64 = bytesToBase64(gz);
  const back = new TextDecoder().decode(await gunzipBytes(base64ToBytes(b64)));
  assert.equal(back, payload);

  const csp = buildCsp(["https://tiles.example.org", "javascript:evil", "https://tiles.example.org"]);
  assert.ok(csp.includes("connect-src data: blob: https://tiles.example.org"));
  assert.ok(!csp.includes("javascript:"));
  assert.ok(!csp.includes("https://*"));
  assert.equal(safeScriptText("a</script>b<!--c"), "a<\\/script>b<\\!--c");

  const storyDoc = {
    format: STORY_FORMAT,
    version: STORY_VERSION,
    title: "Test </script> Story",
    scenes: [{ id: "scene1", title: "Hi", narrative: "Break </script> tag", stage: { type: "title" } }],
  };
  const html = packSingleFile({
    title: storyDoc.title,
    playerJs: "console.log('ok');",
    playerCss: "body{margin:0}",
    story: storyDoc,
    assets: [{ id: "lyr-a", encoding: "gzip+base64", mime: "application/geo+json", text: b64 }],
    tileOrigins: ["https://tiles.example.org"],
    thirdParty: "MIT License",
  });
  assert.ok(html.includes('http-equiv="Content-Security-Policy"'));
  assert.ok(html.includes("https://tiles.example.org"));
  assert.ok(!html.includes("Break </script> tag"));
  assert.ok(html.includes("Break <\\/script> tag"));
  assert.ok(html.includes('data-id="lyr-a" data-encoding="gzip+base64"'));

  const folder = packFolder({
    title: "Folder Story",
    playerJs: "console.log('ok');",
    playerCss: "body{margin:0}",
    story: storyDoc,
    assets: [{ id: "lyr-a", encoding: "gzip+base64", mime: "application/geo+json", ext: ".geojson.gz", bytes: gz, text: b64 }],
    tileOrigins: ["https://tiles.example.org"],
    thirdParty: "MIT License",
  });
  const paths = folder.entries.map((e) => e.path);
  assert.deepEqual(paths, ["index.html", "player.js", "player.css", "THIRD-PARTY.txt", "README.txt", "media/lyr-a.geojson.gz"]);
});

test("annotations normalize, project, and generate deterministic sketchy paths", () => {
  assert.ok(ANNOTATION_KINDS.callout && ANNOTATION_STYLES.sketch);
  const a = normalizeAnnotation({ id: "ann1", kind: "callout", style: "sketch", color: "#2f6fde", text: "Capital", anchor: "map", lngLat: [-90.1848, 32.2988] });
  assert.equal(a.anchor, "map");
  assert.deepEqual(a.lngLat, [-90.1848, 32.2988]);
  assert.equal(normalizeAnnotation({ id: "bad!", kind: "callout" }), null);
  // Invalid lngLat falls back to stage anchor.
  assert.equal(normalizeAnnotation({ id: "ann2", kind: "arrow", anchor: "map", lngLat: [0, 99] }).anchor, "stage");
  assert.equal(normalizeAnnotations([a, { ...a }, { id: "ann3", kind: "box" }]).length, 2);

  // Deterministic sketchy paths for the same seed.
  assert.equal(sketchLinePath(0, 0, 100, 50, "ann1"), sketchLinePath(0, 0, 100, 50, "ann1"));
  assert.ok(sketchRectPath(10, 10, 80, 40, "ann1").startsWith("M "));
  assert.ok(sketchEllipsePath(50, 50, 30, 20, "ann1").startsWith("M "));

  const pts = resolvePoints(a, { width: 1000, height: 600, project: ([lng, lat]) => ({ x: lng + 500, y: lat + 200 }) });
  assert.equal(pts.ax, -90.1848 + 500);
  assert.equal(pts.ay, 32.2988 + 200);
});

test("model supports text slides, video stages, scene annotations, and live-presenting keys", () => {
  const slide = normalizeScene({ id: "s1", title: "Key findings", narrative: "- Point 1", stage: { type: "text", align: "center" }, annotations: [{ id: "ann1", kind: "label", text: "Hi" }] });
  assert.deepEqual(slide.stage, { type: "text", align: "center" });
  assert.equal(slide.annotations.length, 1);

  const vid = normalizeScene({ id: "s2", stage: { type: "video", src: "data:video/mp4;base64,AAAA", alt: "Demo", muted: true, loop: true } });
  assert.equal(vid.stage.type, "video");
  assert.equal(vid.stage.muted, true);
  assert.equal(normalizeScene({ id: "s3", stage: { type: "video", src: "https://evil.example/v.mp4" } }), null);
  assert.equal(normalizeScene({ id: "s4", stage: { type: "video", asset: "vid-s2" } }).stage.asset, "vid-s2");

  assert.equal(keyAction("l"), "laser");
  assert.equal(keyAction("b"), "blank-black");
  assert.equal(keyAction("w"), "blank-white");
  assert.equal(keyAction("c"), "captions");
  assert.equal(keyAction("m"), "mute");
});

test("a slide can carry one big number, checked, named and printed", () => {
  const stat = { value: " 1 in 4 ", label: "children live in poverty", size: 900 };
  const slide = normalizeScene({ id: "s1", title: "", narrative: "**Since** 2020.", stage: { type: "text", stat } });
  assert.deepEqual(slide.stage, { type: "text", align: "left", stat: { value: "1 in 4", label: "children live in poverty" } });
  assert.equal(statText(slide.stage), "1 in 4 children live in poverty");
  assert.equal(sceneLabel(slide, 0), "1 in 4 children live in poverty");
  assert.equal(normalizeScene({ id: "s2", stage: { type: "text", stat: { value: "9".repeat(90), label: 4 } } }).stage.stat.value.length, 40);
  assert.equal("stat" in normalizeScene({ id: "s3", stage: { type: "text", stat: "24%" } }).stage, false);
  assert.equal(sceneLabel(normalizeScene({ id: "s4", stage: { type: "text", stat: {} } }), 0), "Slide");
  const story = { title: "T", scenes: [slide] };
  assert.equal(makePresenterState(story, 0).current.narrative, "1 in 4 children live in poverty · Since 2020.");
  assert.equal(planHandoutPages(story).pages[0].slots[0].stat, "1 in 4 children live in poverty");
});

test("a story without its notes keeps everything else, and the story itself is not changed", () => {
  const story = { title: "T", scenes: [{ id: "a", title: "A", notes: "Say this" }, { id: "b", title: "B", notes: "" }] };
  assert.deepEqual(withoutNotes(story), { title: "T", scenes: [{ id: "a", title: "A", notes: "" }, { id: "b", title: "B", notes: "" }] });
  assert.equal(story.scenes[0].notes, "Say this");
});

test("captions.js parses, formats and looks up WebVTT cues safely", () => {
  assert.equal(parseTimestamp("00:01.500"), 1.5);
  assert.equal(parseTimestamp("01:02:03.250"), 3723.25);
  assert.equal(formatTimestamp(3723.25), "01:02:03.250");
  assert.equal(formatTimestamp(1.5), "00:01.500");

  const vtt = "WEBVTT\n\n00:00.000 --> 00:03.000\n<b>Hello</b> world\n\n00:03.500 --> 00:06.000\nSecond line\n";
  const cues = parseVtt(vtt);
  assert.equal(cues.length, 2);
  assert.equal(cues[0].text, "Hello world");
  assert.equal(activeCue(cues, 1.0).text, "Hello world");
  assert.equal(activeCue(cues, 3.2), null);
  assert.equal(activeCue(cues, 4.0).text, "Second line");

  const round = parseVtt(formatVtt(cues));
  assert.deepEqual(round, cues);
  assert.equal(normalizeVtt("  WEBVTT\r\n\r\n00:00.000 --> 00:01.000\nHi  "), "WEBVTT\n\n00:00.000 --> 00:01.000\nHi");
});

test("model supports narrated layout, scene narration audio/video and WebVTT captions", () => {
  assert.ok(LAYOUTS.narrated);
  assert.equal(normalizeStory({ id: "s1", layout: "narrated", scenes: [] }).layout, "narrated");
  const sc = normalizeScene({
    id: "scene1",
    stage: { type: "title" },
    narration: { kind: "audio", src: "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAESsAACJWAAACABAAZGF0YQAAAAA=", duration: 2.5 },
    captions: "WEBVTT\n\n00:00.000 --> 00:02.000\nIntro",
  });
  assert.equal(sc.narration.kind, "audio");
  assert.equal(sc.narration.duration, 2.5);
  assert.ok(sc.captions.includes("Intro"));
  assert.equal(normalizeScene({ id: "scene2", stage: { type: "title" }, narration: { kind: "audio", src: "https://evil.example/a.mp3" } }).narration, undefined);
  assert.equal(normalizeScene({ id: "scene3", stage: { type: "title" }, narration: { kind: "video", asset: "nar-scene1" } }).narration.asset, "nar-scene1");
});

test("table.js parses CSV/TSV, builds from objects, sorts numerically and filters", () => {
  const csv = 'County,Rate,Notes\n"Hinds, MS","$1,200","Line 1\nLine 2"\nRankin,"$950",OK\nAdams,,Empty\n';
  const parsed = parseDelimited(csv);
  assert.deepEqual(parsed.columns, ["County", "Rate", "Notes"]);
  assert.equal(parsed.rows.length, 3);
  assert.equal(parsed.rows[0][0], "Hinds, MS");
  assert.equal(parsed.rows[0][2], "Line 1\nLine 2");

  const tsv = "A\tB\n10\tfoo\n2\tbar\n";
  assert.deepEqual(parseDelimited(tsv).columns, ["A", "B"]);

  const sorted = sortTableRows(parsed.rows, 1, "asc");
  assert.equal(sorted[0][0], "Rankin");
  assert.equal(sorted[1][0], "Hinds, MS");
  assert.equal(sorted[2][0], "Adams"); // empty always last

  const filtered = filterTableRows(parsed.rows, "rankin");
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0][0], "Rankin");

  const fromObj = tableFromObjects([{ name: "A", val: 1, __rumb_color: "#fff" }]);
  assert.deepEqual(fromObj.columns, ["name", "val"]);
  assert.deepEqual(fromObj.rows, [["A", 1]]);

  const norm = normalizeTable({ csv: "X,Y\n1,2", caption: "Test", source: "Plank" });
  assert.equal(norm.columns.length, 2);
  assert.equal(norm.source, "Plank");
  assert.equal(normalizeTable({ columns: [] }), null);
});

test("sketch.js converts Excalidraw scenes and extracts frames into safe SVG data URLs", () => {
  const doc = {
    type: "excalidraw",
    appState: { viewBackgroundColor: "#ffffff" },
    elements: [
      { id: "f1", type: "frame", x: 0, y: 0, width: 300, height: 200, name: "Intro" },
      { id: "f2", type: "frame", x: 400, y: 0, width: 300, height: 200, name: "Detail" },
      { id: "r1", type: "rectangle", frameId: "f1", x: 20, y: 20, width: 100, height: 60, strokeColor: "#111", roughness: 1 },
      { id: "t1", type: "text", frameId: "f1", x: 30, y: 40, width: 80, height: 24, text: "A < B & C", fontSize: 18 },
      { id: "a1", type: "arrow", frameId: "f2", x: 420, y: 40, points: [[0, 0], [120, 40]], strokeColor: "#2563eb" },
    ],
  };
  const svg = excalidrawToSvg(doc);
  assert.ok(svg.startsWith("<svg "));
  assert.ok(svg.includes("A &lt; B &amp; C"));
  const url = svgToDataUrl(svg);
  assert.ok(url.startsWith("data:image/svg+xml;base64,"));

  const frames = extractExcalidrawFrames(doc, "Board");
  assert.equal(frames.length, 2);
  assert.equal(frames[0].title, "Intro");
  assert.equal(frames[1].title, "Detail");
  assert.ok(frames[0].src.startsWith("data:image/svg+xml;base64,"));
});

test("captions.js supports SRT import/export and pure cue editing operations", () => {
  const srt = "1\n00:00:01,000 --> 00:00:05,000\nHello world from SRT\n\n2\n00:00:05,500 --> 00:00:08,000\nSecond cue\n";
  const cues = parseSubtitles(srt);
  assert.equal(cues.length, 2);
  assert.equal(cues[0].start, 1);
  assert.equal(cues[0].end, 5);
  assert.ok(formatSrt(cues).includes("00:00:01,000 --> 00:00:05,000"));

  const split = splitCue(cues, 0);
  assert.equal(split.length, 3);
  assert.equal(split[0].end, 3);
  assert.equal(split[1].start, 3);

  const merged = mergeCueWithNext(split, 0);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].text, "Hello world from SRT");

  const updated = updateCue(merged, 0, { text: "Edited" });
  assert.equal(updated[0].text, "Edited");

  const shifted = shiftCues(updated, 1.5);
  assert.equal(shifted[0].start, 2.5);

  assert.equal(deleteCue(shifted, 0).length, 1);
  assert.equal(keyAction("t"), "transcript");
});

test("model supports table, sketch, and html stages and addSourceScene", () => {
  const { stories, story, scene } = addSourceScene([], "", {
    title: "Health table",
    storyTitle: "Sources",
    stage: { type: "table", columns: ["County", "Rate"], rows: [["Hinds", 12.4]], source: "Plank" },
  });
  assert.equal(stories.length, 1);
  assert.equal(scene.stage.type, "table");
  assert.equal(sceneLabel({ ...scene, title: "" }, 0), "Table");

  const svgUrl = svgToDataUrl('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>');
  const r2 = addSourceScene(stories, story.id, { title: "Diagram", stage: { type: "sketch", src: svgUrl, source: "Scratchy" } });
  assert.equal(r2.scene.stage.type, "sketch");

  const r3 = addSourceScene(r2.stories, story.id, { title: "R output", stage: { type: "html", html: "<p>Summary</p>", source: "DENR" } });
  assert.equal(r3.scene.stage.type, "html");
  assert.equal(normalizeScene({ id: "bad", stage: { type: "html", html: "   " } }), null);
});

test("presenter-sync builds state snapshots and self-contained popup HTML", () => {
  const { story } = createStory([], { title: "Delta briefing" });
  const s1 = makeScene(story, { title: "Overview", notes: "Speak slowly", narrative: "**Bold** intro", stage: { type: "title" } });
  const s2 = makeScene(story, { title: "Next slide", narrative: "Second scene", stage: { type: "text" } });
  const full = addScene(addScene(story, s1), s2);
  const st = makePresenterState(full, 0, { clockSec: 125, clockRunning: true, laserOn: true });
  assert.equal(st.index, 0);
  assert.equal(st.total, 2);
  assert.equal(st.current.notes, "Speak slowly");
  assert.equal(st.next.label, "Next slide");
  assert.equal(st.laserOn, true);
  assert.equal(formatElapsed(125), "02:05");
  assert.equal(formatElapsed(3665), "1:01:05");
  const html = buildPresenterHtml({ channelName: "rumb-story-presenter-abc", title: "Delta" });
  assert.ok(html.includes("BroadcastChannel"));
  assert.ok(html.includes("rumb-story-presenter-abc"));
});

test("crypto round-trips encrypted story payloads and packSingleFile omits plaintext", async () => {
  const payload = { story: { title: "Secret Atlas", scenes: [{ id: "s1" }] }, assets: [{ id: "a1", text: "abc" }] };
  const env = await encryptPayload(payload, "correct-horse-battery", { iterations: 2000 });
  assert.equal(env.v, 1);
  assert.equal(env.alg, "AES-GCM");
  const out = await decryptPayload(env, "correct-horse-battery");
  assert.deepEqual(out, payload);
  await assert.rejects(() => decryptPayload(env, "wrong-pass"), /Incorrect passphrase/);
  const html = packSingleFile({ title: "Secret Atlas", playerJs: "/*js*/", playerCss: "", encrypted: env });
  assert.ok(html.includes('id="story-encrypted"'));
  assert.ok(!html.includes('id="story-data"'));
  assert.ok(!html.includes("Secret Atlas"));
});

test("handout-layout plans 1-up slides and 2-up compact pages", () => {
  let { story } = createStory([], { title: "Handout Deck", author: "A. Author" });
  story = addScene(story, makeScene(story, { title: "One", notes: "Note 1", stage: { type: "title" } }));
  story = addScene(story, makeScene(story, { title: "Two", notes: "Note 2", stage: { type: "text" } }));
  story = addScene(story, makeScene(story, { title: "Three", stage: { type: "text" } }));

  const slides = planHandoutPages(story, { mode: "slides", includeNotes: true });
  assert.equal(slides.pages.length, 3);
  assert.ok(slides.widthMm > slides.heightMm);
  assert.equal(slides.pages[0].slots[0].notes, "Note 1");

  const twoUp = planHandoutPages(story, { mode: "two-up", includeNotes: false });
  assert.equal(twoUp.pages.length, 2);
  assert.ok(twoUp.heightMm > twoUp.widthMm);
  assert.equal(twoUp.pages[0].slots.length, 2);
  assert.equal(twoUp.pages[1].slots.length, 1);
  assert.equal(twoUp.pages[0].slots[0].notes, "");
});

test("chunksToCues normalizes Whisper chunks and fallback text into WebVTT cues", () => {
  const cues = chunksToCues([
    { timestamp: [0, 2.4], text: " Welcome to the delta map. " },
    { timestamp: [2.4, null], text: "Here we compare uninsured rates across counties." },
    { timestamp: [8.0, 7.5], text: "Clamped end time" },
  ]);
  assert.equal(cues.length, 3);
  assert.equal(cues[0].text, "Welcome to the delta map.");
  assert.equal(cues[0].end, 2.4);
  assert.ok(cues[1].end > cues[1].start);
  assert.ok(cues[2].end > cues[2].start);
  const fb = chunksToCues([], "Fallback sentence without timestamps.");
  assert.equal(fb.length, 1);
  assert.equal(fb[0].start, 0);
  assert.ok(fb[0].end >= 2);
});
