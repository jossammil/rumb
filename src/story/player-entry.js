// Entry point for the standalone exported story player bundle
// (dist/vendor/story-<hash>/player.js + player.css). Built as an IIFE so
// exported .story.html files run directly from file:// in every browser.
import "maplibre-gl/dist/maplibre-gl.css";
import "./core/player.css";
import "./player-standalone.css";
import { STORY_FORMAT, STORY_VERSION } from "./core/model.js";
import { readInlineAssets } from "./core/media.js";
import { createPlayer } from "./core/player.js";
import { createMapStage } from "./map-stage.js";
import { h } from "../ui/dom.js";

function fail(message) {
  document.body.replaceChildren(
    h("div", { class: "sm-error" }, h("div", null, h("h1", { text: "This story could not open" }), h("p", { text: message }))),
  );
}

function start() {
  const el = document.getElementById("story-data");
  if (!el) return fail("No story data was found in this file.");
  const doc = JSON.parse(el.textContent || "null");
  if (!doc || doc.format !== STORY_FORMAT || !(doc.version <= STORY_VERSION)) {
    return fail("This story was made by a newer version of rumb than its player.");
  }
  if (!Array.isArray(doc.scenes) || !doc.scenes.length) {
    return fail("This story has no scenes.");
  }
  document.title = doc.title || "Story";
  const reduced = !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const assets = readInlineAssets(document);
  const stage = createMapStage(doc, assets, { reduced });
  const player = createPlayer(doc, {
    stage,
    assets,
    layout: doc.layout || "tour",
    allowExit: false,
    allowLayoutToggle: true,
    reduced,
    onError: (err) => console.error(err),
  });
  player.open(document.body);
  window.__storyPlayer = player;
}

try {
  start();
} catch (err) {
  console.error(err);
  fail(err?.message || String(err));
}
