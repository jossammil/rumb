// Presenting a story inside rumb: the player (story/core/player.js) on top of
// the workstation, with rumb's live map as its stage. The map (#canvas-area)
// moves into the player and each map scene is put on it (capture.js); undo
// steps and autosave wait meanwhile, and on exit the project and camera are
// put back as they were and the map returns to its pane.
import { createPlayer } from "./core/player.js";
import { applyScene, currentView, moveCamera } from "./capture.js";
import { $, report } from "../ui/dom.js";
import { reducedMotion } from "../ui/motion.js";

/** State a story does not change, or should keep: its own text, and layers read while presenting. */
const KEEP = new Set(["stories", "layers"]);

const HANDLERS = ["dragPan", "scrollZoom", "boxZoom", "doubleClickZoom", "touchZoomRotate", "keyboard"];

/** The live map as a player's stage. */
export function rumbStage(app) {
  const area = $("canvas-area");
  const warned = new Set();
  let host = null,
    watch = null,
    currentScene = null,
    interactive = true,
    moving = false,
    userMoveCb = null,
    renderCb = null;
  const map = () => app.atlas.map;
  const onMapMove = () => renderCb?.();

  const notifyMove = () => {
    if (interactive && !moving) userMoveCb?.();
  };

  function applyInteractive(on) {
    interactive = !!on;
    const m = map();
    for (const h of HANDLERS) {
      if (!m[h]) continue;
      if (interactive) m[h].enable?.();
      else m[h].disable?.();
    }
    host?.classList.toggle("sp-locked", !interactive);
  }

  return {
    mount(el) {
      host = el;
      host.append(area);
      // The dock layout re-places panels when it redraws (a phone turning, say): the map stays here.
      watch = new MutationObserver(() => area.parentElement !== host && queueMicrotask(() => host && host.append(area)));
      watch.observe(host, { childList: true });
      const m = map();
      const onMoveStart = (e) => e.originalEvent && notifyMove();
      m.on("dragstart", notifyMove);
      m.on("movestart", onMoveStart);
      m.on("move", onMapMove);
      m.on("wheel", notifyMove);
      m.on("touchstart", notifyMove);
      this._onMoveStart = onMoveStart;
      m.resize();
    },
    async show(scene, transition) {
      currentScene = scene;
      moving = true;
      try {
        const missing = await applyScene(app, scene, transition);
        const fresh = missing.filter((id) => !warned.has(id));
        fresh.forEach((id) => warned.add(id));
        if (fresh.length) app.notify("This story shows layers the project no longer has: " + fresh.join(", ") + ".");
      } finally {
        moving = false;
      }
    },
    setInteractive(on) {
      applyInteractive(on);
    },
    async resetView() {
      if (!currentScene || currentScene.stage.type !== "map") return;
      moving = true;
      try {
        await moveCamera(map(), currentScene.stage.view, { kind: "ease", ms: 600 });
      } finally {
        moving = false;
      }
    },
    onUserMove(cb) {
      userMoveCb = cb;
    },
    onRender(cb) {
      renderCb = cb;
    },
    project(lngLat) {
      return map().project(lngLat);
    },
    resize() {
      map().resize();
    },
    interrupt() {
      if (map().isMoving()) map().stop();
    },
    unmount() {
      const m = map();
      m.off("dragstart", notifyMove);
      if (this._onMoveStart) m.off("movestart", this._onMoveStart);
      m.off("move", onMapMove);
      m.off("wheel", notifyMove);
      m.off("touchstart", notifyMove);
      applyInteractive(true);
      watch?.disconnect();
      host = null;
      app.docks.render();
      m.resize();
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
