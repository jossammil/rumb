// The story player, as a tour: one scene at a time on a stage, its text in a
// card beside it, and a bar to move through the story by keys, clicks or a
// scene's timer. Title cards and pictures are drawn here; map scenes are put on the stage
// by the caller's `stage` ({ mount(host), show(scene, transition),
// interrupt(), unmount() }): story/rumb-stage.js drives rumb's live map, and
// an exported story will bring its own. So that one player serves both, it
// imports nothing outside story/core but ui/dom.js.
import { h, icon } from "../../ui/dom.js";
import { parseMarkdown, toNodes } from "./markdown.js";
import { sceneLabel } from "./model.js";

const KEYS = {
  ArrowRight: "next",
  ArrowDown: "next",
  PageDown: "next",
  " ": "next",
  Enter: "next",
  n: "next",
  ArrowLeft: "prev",
  ArrowUp: "prev",
  PageUp: "prev",
  Backspace: "prev",
  p: "prev",
  Home: "first",
  End: "last",
  Escape: "exit",
  s: "notes",
  f: "fullscreen",
};

/** What a key does in the player: next, prev, first, last, exit, notes, fullscreen, or null. */
export const keyAction = (key) => KEYS[key.length === 1 ? key.toLowerCase() : key] || null;

/** The scene an action moves to from `i` of `n`, kept in range. */
export function stepIndex(action, i, n) {
  if (!n) return -1;
  const to = action === "next" ? i + 1 : action === "prev" ? i - 1 : action === "first" ? 0 : action === "last" ? n - 1 : i;
  return Math.max(0, Math.min(n - 1, to));
}

/** "Scene 2 of 5: The coast", for screen readers. */
export const announcement = (scene, i, n) => "Scene " + (i + 1) + " of " + n + ": " + sceneLabel(scene, i);

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const markdown = (text) => toNodes(parseMarkdown(text || ""), h);

/**
 * A player for `story`, not yet on the page: `open(parent)` shows it at
 * scene `start`. `onExit(index)` runs once it has closed and the stage is
 * unmounted. `reduced` drops fades (the stage drops camera flights itself).
 */
export function createPlayer(story, { stage, start = 0, onExit, onError = console.error, reduced = false, win = globalThis.window } = {}) {
  const scenes = story.scenes;
  const doc = win.document;
  let index = -1,
    seq = 0,
    timer = 0,
    closed = false,
    // What the player covers is inert while it shows, so Tab stays in the story.
    covered = [],
    // Stage changes run one after another; a newer request skips the ones it overtook.
    queue = Promise.resolve();

  const mapHost = h("div", { class: "sp-map" });
  const titleCard = h("div", { class: "sp-title", hidden: true, onclick: () => go(index + 1) });
  const figure = h("figure", { class: "sp-figure", hidden: true });
  const fade = h("div", { class: "sp-fade", "aria-hidden": "true" });
  const card = h("article", { class: "sp-card", hidden: true });
  const notes = h("aside", { class: "sp-notes", hidden: true, "aria-label": "Presenter notes" });
  const live = h("div", { class: "sp-live", role: "status", "aria-live": "polite" });
  const counter = h("span", { class: "sp-count" });
  const dots = h(
    "ol",
    { class: "sp-dots", "aria-label": "Scenes" },
    scenes.map((scene, i) =>
      h("li", null, h("button", { type: "button", title: sceneLabel(scene, i), "aria-label": "Scene " + (i + 1) + ": " + sceneLabel(scene, i), onclick: () => go(i) })),
    ),
  );
  const button = (cls, label, name, action, keys) =>
    h("button", { class: "sp-btn " + cls, type: "button", title: label + (keys ? " (" + keys + ")" : ""), "aria-label": label, onclick: action }, icon(name, 18));
  const prevBtn = button("sp-prev", "Previous scene", "chevron-left", () => go(index - 1), "←");
  const nextBtn = button("sp-next", "Next scene", "chevron-right", () => go(index + 1), "→");
  const notesBtn = button("sp-notes-btn", "Presenter notes", "list", () => toggleNotes(), "S");
  const root = h(
    "div",
    { class: "story-player", role: "dialog", "aria-modal": "true", "aria-label": story.title, tabindex: "-1" },
    h("div", { class: "sp-stage" }, mapHost, titleCard, figure, fade),
    h(
      "div",
      { class: "sp-top" },
      button("sp-exit", "Exit the story", "close", () => close(), "Esc"),
      h("span", { class: "sp-story", text: story.title }),
    ),
    card,
    notes,
    h(
      "nav",
      { class: "sp-bar", "aria-label": "Story" },
      prevBtn,
      dots,
      counter,
      nextBtn,
      notesBtn,
      button("sp-full", "Full screen", "expand", () => toggleFullscreen(), "F"),
    ),
    live,
  );

  function toggleNotes(on = !root.classList.contains("sp-notes-on")) {
    notes.hidden = !on || !scenes[index]?.notes;
    notesBtn.setAttribute("aria-pressed", String(on));
    root.classList.toggle("sp-notes-on", on);
  }
  function toggleFullscreen() {
    if (doc.fullscreenElement) doc.exitFullscreen?.().catch(() => {});
    else root.requestFullscreen?.().catch(() => {});
  }

  /** The card, title card, counter and notes for scene i; the stage follows. */
  function drawChrome(scene, i) {
    const n = scenes.length;
    counter.textContent = i + 1 + " / " + n;
    prevBtn.disabled = i === 0;
    nextBtn.disabled = i === n - 1;
    dots.querySelectorAll("button").forEach((b, j) => {
      b.classList.toggle("on", j === i);
      b.classList.toggle("seen", j < i);
      if (j === i) b.setAttribute("aria-current", "step");
      else b.removeAttribute("aria-current");
    });
    const type = scene.stage.type;
    const text = scene.narrative.trim();
    // Maps and pictures have their title and text in the card beside them.
    card.hidden = (type !== "map" && type !== "image") || (!scene.title && !text);
    card.replaceChildren(...(scene.title ? [h("h2", { text: scene.title })] : []), ...markdown(text));
    card.scrollTop = 0;
    if (type === "image") {
      figure.classList.toggle("sp-figure-wide", card.hidden);
      figure.replaceChildren(h("img", { src: scene.stage.src, alt: scene.stage.alt || scene.title || "Picture", decoding: "async" }));
    } else if (type !== "map") {
      const known = scene.stage.type === "title";
      titleCard.replaceChildren(
        h(
          "div",
          { class: "sp-title-inner" },
          h("h1", { text: scene.title || (known ? story.title : sceneLabel(scene, i)) }),
          ...(known ? markdown(text) : [h("p", { text: "This scene needs a newer version of rumb to show." })]),
          i === 0 && story.author ? h("p", { class: "sp-byline", text: story.author }) : null,
        ),
      );
    }
    notes.replaceChildren(h("h2", { text: "Notes" }), ...markdown(scene.notes));
    notes.hidden = !root.classList.contains("sp-notes-on") || !scene.notes;
    live.textContent = announcement(scene, i, n);
  }

  async function fadeTo(opacity, ms) {
    fade.style.transitionDuration = ms + "ms";
    fade.style.opacity = String(opacity);
    await wait(ms);
  }

  /** Shows scene i: the chrome at once, then the stage by the scene's transition. */
  function go(i) {
    if (closed || !scenes.length) return;
    i = Math.max(0, Math.min(scenes.length - 1, i));
    if (i === index) return;
    const first = index < 0;
    index = i;
    const token = ++seq;
    clearTimeout(timer);
    const scene = scenes[i];
    drawChrome(scene, i);
    stage.interrupt?.();
    queue = queue
      .then(async () => {
        if (token !== seq || closed) return;
        const transition = first ? { kind: "jump", ms: 0 } : scene.transition;
        const fading = transition.kind === "fade" && !reduced && transition.ms > 0;
        if (fading) await fadeTo(1, transition.ms / 2);
        titleCard.hidden = scene.stage.type === "map" || scene.stage.type === "image";
        figure.hidden = scene.stage.type !== "image";
        if (scene.stage.type === "map") await stage.show(scene, transition);
        if (fading) await fadeTo(0, transition.ms / 2);
        if (token === seq && !closed && scene.advance.kind === "timer" && i < scenes.length - 1)
          timer = setTimeout(() => go(i + 1), scene.advance.seconds * 1000);
      })
      .catch(onError);
  }

  function onKey(e) {
    if (closed) return;
    // rumb's own shortcuts wait while a story is shown; the browser's still work.
    e.stopPropagation();
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const action = keyAction(e.key);
    // Enter and Space press the focused button.
    if (!action || ((e.key === "Enter" || e.key === " ") && e.target.closest?.("button, a"))) return;
    e.preventDefault();
    if (action === "exit") return doc.fullscreenElement ? toggleFullscreen() : close();
    if (action === "notes") return toggleNotes();
    if (action === "fullscreen") return toggleFullscreen();
    go(stepIndex(action, index, scenes.length));
  }

  function close() {
    if (closed) return;
    closed = true;
    seq++;
    clearTimeout(timer);
    win.removeEventListener("keydown", onKey, true);
    if (doc.fullscreenElement === root) doc.exitFullscreen?.().catch(() => {});
    stage.interrupt?.();
    const finish = async () => {
      try {
        await stage.unmount?.();
      } finally {
        root.remove();
        for (const el of covered) el.inert = false;
        onExit?.(index);
      }
    };
    queue = queue.then(finish, finish).catch(onError);
    return queue;
  }

  return {
    root,
    open(parent = doc.body) {
      // Live regions (messages) stay heard.
      covered = [...parent.children].filter((el) => !el.inert && !el.matches('[role="status"], [role="alert"]'));
      for (const el of covered) el.inert = true;
      parent.append(root);
      stage.mount?.(mapHost);
      win.addEventListener("keydown", onKey, true);
      root.focus();
      go(start);
    },
    go,
    next: () => go(index + 1),
    prev: () => go(index - 1),
    close,
    get index() {
      return index;
    },
    /** Resolves once the stage has caught up with the latest scene. */
    settled: () => queue,
  };
}
