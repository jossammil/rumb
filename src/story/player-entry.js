// Entry point for the standalone exported story player bundle
// (dist/vendor/story-<hash>/player.js + player.css). Built as an IIFE so
// exported .story.html files run directly from file:// in every browser.
// Supports both plain and passphrase-protected (AES-GCM) story files.
import "maplibre-gl/dist/maplibre-gl.css";
import "./core/player.css";
import "./player-standalone.css";
import { STORY_FORMAT, STORY_VERSION } from "./core/model.js";
import { createMemoryAssets, readInlineAssets } from "./core/media.js";
import { decryptPayload } from "./core/crypto.js";
import { createPlayer } from "./core/player.js";
import { createMapStage } from "./map-stage.js";
import { h } from "../ui/dom.js";

function fail(message) {
  document.body.replaceChildren(
    h("div", { class: "sm-error" }, h("div", null, h("h1", { text: "This story could not open" }), h("p", { text: message }))),
  );
}

function launch(doc, assets) {
  if (!doc || doc.format !== STORY_FORMAT || !(doc.version <= STORY_VERSION)) {
    return fail("This story was made by a newer version of rumb than its player.");
  }
  if (!Array.isArray(doc.scenes) || !doc.scenes.length) {
    return fail("This story has no scenes.");
  }
  document.title = doc.title || "Story";
  const reduced = !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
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
  document.body.replaceChildren();
  player.open(document.body);
  window.__storyPlayer = player;
}

function showUnlock(envelope) {
  if (!globalThis.crypto?.subtle) {
    return fail("This browser cannot decrypt password-protected stories in this context. Try opening over HTTPS or in a modern desktop browser.");
  }
  const input = h("input", {
    type: "password",
    id: "sm-pass",
    class: "sm-pass-input",
    autocomplete: "current-password",
    placeholder: "Enter passphrase",
    required: true,
  });
  const errEl = h("p", { class: "sm-lock-err", role: "alert", hidden: true });
  const btn = h("button", { type: "submit", class: "sm-lock-btn", id: "sm-unlock", text: "Unlock story" });
  const form = h(
    "form",
    {
      class: "sm-lock-card",
      onsubmit: async (e) => {
        e.preventDefault();
        errEl.hidden = true;
        btn.disabled = true;
        btn.textContent = "Unlocking…";
        try {
          const payload = await decryptPayload(envelope, input.value);
          const assets = createMemoryAssets(payload.assets || []);
          launch(payload.story, assets);
        } catch (err) {
          errEl.textContent = err?.message || "Incorrect passphrase.";
          errEl.hidden = false;
          btn.disabled = false;
          btn.textContent = "Unlock story";
          input.select();
        }
      },
    },
    h("h1", { text: "Protected story" }),
    h("p", { text: "Enter the passphrase to decrypt and open this story." }),
    input,
    errEl,
    btn,
  );
  document.body.replaceChildren(h("div", { class: "sm-lock" }, form));
  input.focus();
}

function start() {
  const encEl = document.getElementById("story-encrypted");
  if (encEl) {
    const envelope = JSON.parse(encEl.textContent || "null");
    if (!envelope) return fail("The encrypted story payload is missing.");
    return showUnlock(envelope);
  }
  const el = document.getElementById("story-data");
  if (!el) return fail("No story data was found in this file.");
  const doc = JSON.parse(el.textContent || "null");
  const assets = readInlineAssets(document);
  launch(doc, assets);
}

try {
  start();
} catch (err) {
  console.error(err);
  fail(err?.message || String(err));
}
