// Presenting a story inside rumb: the player (story/core/player.js) on top of
// the workstation, with rumb's live map as its stage. The map (#canvas-area)
// moves into the player and each map scene is put on it (capture.js); undo
// steps and autosave wait meanwhile, and on exit the project and camera are
// put back as they were and the map returns to its pane.
import { createPlayer } from "./core/player.js";
import { applyScene, currentView } from "./capture.js";
import { $, report } from "../ui/dom.js";
import { reducedMotion } from "../ui/motion.js";

/** State a story does not change, or should keep: its own text, and layers read while presenting. */
const KEEP = new Set(["stories", "layers"]);

/** The live map as a player's stage. */
export function rumbStage(app) {
  const area = $("canvas-area");
  const warned = new Set();
  let host = null,
    watch = null;
  const map = () => app.atlas.map;
  return {
    mount(el) {
      host = el;
      host.append(area);
      // The dock layout re-places panels when it redraws (a phone turning, say): the map stays here.
      watch = new MutationObserver(() => area.parentElement !== host && queueMicrotask(() => host && host.append(area)));
      watch.observe(host, { childList: true });
      map().resize();
    },
    async show(scene, transition) {
      const missing = await applyScene(app, scene, transition);
      const fresh = missing.filter((id) => !warned.has(id));
      fresh.forEach((id) => warned.add(id));
      if (fresh.length) app.notify("This story shows layers the project no longer has: " + fresh.join(", ") + ".");
    },
    interrupt() {
      if (map().isMoving()) map().stop();
    },
    unmount() {
      watch?.disconnect();
      host = null;
      app.docks.render();
      map().resize();
    },
  };
}

let presenting = null;

/** Presents a story from one of its scenes (its first by default); resolves when it closes. */
export function presentStory(app, story, sceneId = null) {
  if (presenting || !story?.scenes.length) return presenting || Promise.resolve();
  const { map } = app.atlas;
  const release = app.autosave?.hold() || (() => {});
  const before = { ...app.state },
    camera = currentView(map),
    focus = document.activeElement;
  const start = Math.max(0, story.scenes.findIndex((s) => s.id === sceneId));
  let done;
  presenting = new Promise((resolve) => (done = resolve));
  const player = createPlayer(story, {
    stage: rumbStage(app),
    start,
    reduced: reducedMotion(),
    onError: report,
    onExit: async () => {
      try {
        await restore(app, before, camera);
      } catch (error) {
        report(error);
      } finally {
        release();
        presenting = null;
        app.story.player = null;
        if (focus?.isConnected) focus.focus();
        done();
      }
    },
  });
  // A message from before (a scene added, say) does not cover the story.
  const toast = $("toast");
  if (toast) toast.hidden = true;
  player.open();
  app.story.player = player;
  return presenting;
}

/** Puts the project back as it was before presenting (the story's own edits aside). */
async function restore(app, before, camera) {
  const patch = {};
  for (const [key, value] of Object.entries(before)) if (!KEEP.has(key) && !Object.is(app.state[key], value)) patch[key] = value;
  if (Object.keys(patch).length) {
    app.analysis.cancel();
    app.store.set(patch);
    await app.loadStack();
    await app.ensureTables();
    await app.ensureDerived();
    app.filter.drawShape();
    app.renderAll();
    app.setView(app.state.view, true);
  }
  app.atlas.map.jumpTo(camera);
}
