import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  IMAGE_MAX,
  addImageScene,
  addScene,
  createStory,
  duplicateScene,
  freshId,
  isImageSource,
  makeScene,
  moveScene,
  normalizeScene,
  normalizeStories,
  normalizeView,
  removeScene,
  sceneLabel,
  updateScene,
  updateStory,
} from "../src/story/core/model.js";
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
