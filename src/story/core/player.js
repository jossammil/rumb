// The story player, in Tour (step-by-step) or Scroll (sidecar) layout:
// one scene at a time on a stage, its text in a card or scrollable column,
// and controls to move through the story by keys, clicks, scrolling or a
// scene's timer. Title cards and pictures are drawn here; map scenes are put
// on the stage by the caller's `stage` ({ mount(host), show(scene, transition),
// interrupt(), unmount(), setInteractive?(on), resetView?(), onUserMove?(cb),
// resize?() }): story/rumb-stage.js drives rumb's live map, and
// story/map-stage.js drives exported stories. Imports nothing outside
// story/core except ui/dom.js.
import { h, icon, s } from "../../ui/dom.js";
import { renderAnnotations } from "./annotations.js";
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
  l: "laser",
  b: "blank-black",
  w: "blank-white",
};

const SCROLL_NATIVE_KEYS = new Set(["ArrowDown", "ArrowUp", "PageDown", "PageUp", " ", "Home", "End"]);
const SAFE_HTTP = /^https?:\/\/[^\s<>"']+$/;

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
const rumbHref = (scene) => (typeof scene?.stage?.rumbUrl === "string" && SAFE_HTTP.test(scene.stage.rumbUrl) ? scene.stage.rumbUrl : null);

/**
 * A player for `story`, not yet on the page: `open(parent)` shows it at
 * scene `start`. `onExit(index)` runs once it has closed and the stage is
 * unmounted. `reduced` drops fades (the stage drops camera flights itself).
 */
export function createPlayer(
  story,
  {
    stage,
    assets = null,
    start = 0,
    layout: initialLayout = story.layout || "tour",
    allowExit = true,
    allowLayoutToggle = true,
    onExit,
    onError = console.error,
    reduced = false,
    win = globalThis.window,
  } = {},
) {
  const scenes = story.scenes;
  const doc = win.document;
  let index = -1,
    seq = 0,
    timer = 0,
    closed = false,
    layout = initialLayout === "scroll" ? "scroll" : "tour",
    exploring = false,
    laserOn = false,
    curtainMode = null,
    clockSec = 0,
    clockRunning = false,
    clockInterval = 0,
    stageResizeObs = null,
    scrollRaf = 0,
    suppressScrollUntil = 0,
    // What the player covers is inert while it shows, so Tab stays in the story.
    covered = [],
    // Stage changes run one after another; a newer request skips the ones it overtook.
    queue = Promise.resolve();

  const mapHost = h("div", { class: "sp-map" });
  const titleCard = h("div", { class: "sp-title", hidden: true, onclick: () => layout === "tour" && go(index + 1) });
  const slideCard = h("div", { class: "sp-slide", hidden: true });
  const figure = h("figure", { class: "sp-figure", hidden: true });
  const videoEl = h("video", { class: "sp-video-el", controls: true, playsinline: true });
  const videoWrap = h("div", { class: "sp-video", hidden: true }, videoEl);
  const annSvg = s("svg", { class: "sp-annotations", "aria-hidden": "true" });
  const laserDot = h("div", { class: "sp-laser", hidden: true, "aria-hidden": "true" });
  const fade = h("div", { class: "sp-fade", "aria-hidden": "true" });
  const curtain = h("div", { class: "sp-curtain", hidden: true, onclick: () => setCurtain(null) });

  const exploreBtn = h("button", {
    class: "sp-action sp-explore",
    type: "button",
    hidden: true,
    "aria-pressed": "false",
    text: "Explore",
    onclick: () => {
      exploring = !exploring;
      syncInteractive(scenes[index]);
    },
  });
  const backBtn = h("button", {
    class: "sp-action sp-back",
    type: "button",
    hidden: true,
    text: "Back to scene",
    onclick: () => {
      backBtn.hidden = true;
      stage.resetView?.();
    },
  });
  const stageActions = h("div", { class: "sp-stage-actions" }, exploreBtn, backBtn);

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
  const laserBtn = button("sp-laser-btn", "Laser pointer", "locate", () => toggleLaser(), "L");
  const layoutBtn = allowLayoutToggle
    ? h("button", {
        class: "sp-pill sp-layout-btn",
        type: "button",
        title: "Switch between Tour and Scroll layouts",
        onclick: () => setLayout(layout === "tour" ? "scroll" : "tour"),
      })
    : null;

  function rumbLinkEl(scene) {
    const href = rumbHref(scene);
    if (!href) return null;
    return h(
      "p",
      { class: "sp-rumb-wrap" },
      h("a", { class: "sp-rumb-link", href, target: "_blank", rel: "noopener noreferrer", text: "Open this in rumb ↗" }),
    );
  }

  // Scroll layout steps (one section per scene).
  const stepEls = scenes.map((scene, i) => {
    const text = scene.narrative.trim();
    const isTitle = scene.stage.type === "title";
    const heading = scene.title || (isTitle ? story.title : sceneLabel(scene, i));
    return h(
      "section",
      {
        class: "sp-step" + (isTitle ? " sp-step-title" : ""),
        dataset: { sceneIndex: String(i) },
        onclick: (e) => {
          if (e.target.closest?.("a, button, summary, details")) return;
          if (i !== index) go(i, { fromScroll: true });
        },
      },
      h(
        "div",
        { class: "sp-step-card" },
        h("div", { class: "sp-step-kicker", text: i + 1 + " / " + scenes.length }),
        heading && h(isTitle ? "h1" : "h2", { text: heading }),
        ...markdown(text),
        i === 0 && isTitle && story.author ? h("p", { class: "sp-step-byline", text: story.author }) : null,
        rumbLinkEl(scene),
        scene.notes &&
          h("details", { class: "sp-step-notes" }, h("summary", { text: "Presenter notes" }), ...markdown(scene.notes)),
      ),
    );
  });
  const scrollPane = h("div", { class: "sp-scroll", hidden: layout !== "scroll" }, ...stepEls);

  const stageEl = h("div", { class: "sp-stage" }, mapHost, titleCard, slideCard, figure, videoWrap, annSvg, laserDot, fade, stageActions);

  const root = h(
    "div",
    {
      class: "story-player",
      role: allowExit ? "dialog" : "main",
      "aria-modal": allowExit ? "true" : null,
      "aria-label": story.title,
      tabindex: "-1",
      dataset: { layout },
    },
    stageEl,
    scrollPane,
    h(
      "div",
      { class: "sp-top" },
      allowExit && button("sp-exit", "Exit the story", "close", () => close(), "Esc"),
      h("span", { class: "sp-story", text: story.title }),
      layoutBtn,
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
      laserBtn,
      button("sp-full", "Full screen", "expand", () => toggleFullscreen(), "F"),
    ),
    curtain,
    live,
  );

  function syncLayoutBtn() {
    if (!layoutBtn) return;
    layoutBtn.textContent = layout === "tour" ? "Scroll view" : "Tour view";
    layoutBtn.setAttribute("aria-pressed", String(layout === "scroll"));
  }
  syncLayoutBtn();

  function isInteractive(scene) {
    if (!scene || scene.stage.type !== "map") return false;
    if (scene.stage.locked) return false;
    return layout === "tour" ? true : exploring;
  }

  function syncInteractive(scene) {
    const isMap = scene?.stage.type === "map";
    const locked = !!scene?.stage.locked;
    exploreBtn.hidden = !isMap || layout !== "scroll" || locked;
    exploreBtn.textContent = exploring ? "Done exploring" : "Explore";
    exploreBtn.setAttribute("aria-pressed", String(exploring));
    const on = isInteractive(scene);
    if (!isMap || !on) backBtn.hidden = true;
    stage.setInteractive?.(on);
  }

  function syncFromScroll() {
    scrollRaf = 0;
    if (closed || layout !== "scroll" || Date.now() < suppressScrollUntil) return;
    const rr = root.getBoundingClientRect();
    const targetY = rr.top + rr.height * (rr.width <= 700 ? 0.62 : 0.5);
    let best = index,
      bestDist = Infinity;
    for (let i = 0; i < stepEls.length; i++) {
      const r = stepEls[i].getBoundingClientRect();
      const mid = r.top + r.height / 2;
      const d = Math.abs(mid - targetY);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    }
    if (best !== index && best >= 0) go(best, { fromScroll: true });
  }

  function onScroll() {
    if (closed || layout !== "scroll" || scrollRaf) return;
    scrollRaf = win.requestAnimationFrame ? win.requestAnimationFrame(syncFromScroll) : setTimeout(syncFromScroll, 16);
  }

  function setLayout(next) {
    const mode = next === "scroll" ? "scroll" : "tour";
    if (mode === layout) return;
    layout = mode;
    root.dataset.layout = layout;
    scrollPane.hidden = layout !== "scroll";
    exploring = false;
    backBtn.hidden = true;
    syncLayoutBtn();
    if (index >= 0) {
      drawChrome(scenes[index], index);
      syncInteractive(scenes[index]);
    }
    if (layout === "scroll") {
      if (index >= 0 && stepEls[index]) {
        stepEls[index].scrollIntoView({ behavior: "auto", block: "center" });
      }
      suppressScrollUntil = 0;
      root.addEventListener("scroll", onScroll, { passive: true });
    } else {
      root.removeEventListener("scroll", onScroll);
    }
    stage.resize?.();
    win.requestAnimationFrame?.(() => !closed && stage.resize?.());
  }

  const fmtClock = (sec) => String(Math.floor(sec / 60)).padStart(2, "0") + ":" + String(sec % 60).padStart(2, "0");
  const clockDisplay = h("span", { class: "sp-clock-time", text: "00:00" });
  const clockToggleBtn = h("button", {
    class: "sp-clock-btn",
    type: "button",
    text: "Start",
    onclick: () => {
      clockRunning = !clockRunning;
      clockToggleBtn.textContent = clockRunning ? "Pause" : "Start";
      if (clockRunning) {
        clockInterval = setInterval(() => {
          clockSec++;
          clockDisplay.textContent = fmtClock(clockSec);
        }, 1000);
      } else {
        clearInterval(clockInterval);
        clockInterval = 0;
      }
    },
  });
  const clockResetBtn = h("button", {
    class: "sp-clock-btn",
    type: "button",
    text: "Reset",
    onclick: () => {
      clockSec = 0;
      clockDisplay.textContent = "00:00";
    },
  });
  const clockBar = h("div", { class: "sp-clock" }, clockDisplay, clockToggleBtn, clockResetBtn);

  function drawAnnotations() {
    if (closed || index < 0) return;
    const scene = scenes[index];
    const anns = scene?.annotations || [];
    if (!anns.length) {
      annSvg.replaceChildren();
      return;
    }
    const r = stageEl.getBoundingClientRect();
    renderAnnotations(annSvg, anns, {
      width: r.width,
      height: r.height,
      project: scene.stage.type === "map" ? stage.project : null,
      s,
    });
  }

  function onPointerMove(e) {
    if (!laserOn) return;
    const r = stageEl.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    const inside = x >= 0 && y >= 0 && x <= r.width && y <= r.height;
    laserDot.hidden = !inside;
    if (inside) laserDot.style.transform = `translate(${x}px, ${y}px)`;
  }

  function toggleLaser(on = !laserOn) {
    laserOn = !!on;
    laserBtn.setAttribute("aria-pressed", String(laserOn));
    root.classList.toggle("sp-laser-on", laserOn);
    if (!laserOn) laserDot.hidden = true;
  }

  function setCurtain(mode) {
    curtainMode = curtainMode === mode ? null : mode;
    curtain.hidden = !curtainMode;
    curtain.dataset.mode = curtainMode || "";
  }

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
    stepEls.forEach((el, j) => {
      el.classList.toggle("active", j === i);
      if (j === i) el.setAttribute("aria-current", "step");
      else el.removeAttribute("aria-current");
    });
    const type = scene.stage.type;
    const text = scene.narrative.trim();
    const link = rumbLinkEl(scene);
    // Maps, pictures and videos have their title and text in the card beside them (Tour mode).
    const hasSideCard = type === "map" || type === "image" || type === "video";
    card.hidden = layout === "scroll" || !hasSideCard || (!scene.title && !text && !link);
    card.replaceChildren(...(scene.title ? [h("h2", { text: scene.title })] : []), ...markdown(text), ...(link ? [link] : []));
    card.scrollTop = 0;
    if (type === "image") {
      figure.classList.toggle("sp-figure-wide", card.hidden);
      figure.replaceChildren(h("img", { src: scene.stage.src, alt: scene.stage.alt || scene.title || "Picture", decoding: "async" }));
    } else if (type === "text") {
      slideCard.dataset.align = scene.stage.align === "center" ? "center" : "left";
      slideCard.replaceChildren(
        h(
          "div",
          { class: "sp-slide-inner" },
          scene.title ? h("h1", { text: scene.title }) : null,
          ...markdown(text),
        ),
      );
    } else if (type === "video") {
      videoWrap.classList.toggle("sp-figure-wide", card.hidden);
      videoEl.muted = !!scene.stage.muted;
      videoEl.loop = !!scene.stage.loop;
      videoEl.autoplay = !!scene.stage.autoplay;
      videoEl.setAttribute("aria-label", scene.stage.alt || scene.title || "Video");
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
    const nextScene = scenes[i + 1];
    notes.replaceChildren(
      h("div", { class: "sp-notes-head" }, h("h2", { text: "Notes" }), clockBar),
      ...(scene.notes ? markdown(scene.notes) : [h("p", { class: "sp-notes-empty", text: "No presenter notes for this scene." })]),
      nextScene ? h("p", { class: "sp-notes-next", text: "Next: " + sceneLabel(nextScene, i + 1) }) : null,
    );
    notes.hidden = !root.classList.contains("sp-notes-on") || !scene.notes;
    live.textContent = announcement(scene, i, n);
  }

  async function fadeTo(opacity, ms) {
    fade.style.transitionDuration = ms + "ms";
    fade.style.opacity = String(opacity);
    await wait(ms);
  }

  /** Shows scene i: the chrome at once, then the stage by the scene's transition. */
  function go(i, { fromScroll = false } = {}) {
    if (closed || !scenes.length) return;
    i = Math.max(0, Math.min(scenes.length - 1, i));
    if (i === index) return;
    const first = index < 0;
    index = i;
    exploring = false;
    backBtn.hidden = true;
    const token = ++seq;
    clearTimeout(timer);
    const scene = scenes[i];
    drawChrome(scene, i);
    syncInteractive(scene);
    if (layout === "scroll" && !fromScroll && stepEls[i]) {
      const smooth = !first && !reduced;
      if (smooth) suppressScrollUntil = Date.now() + 450;
      stepEls[i].scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "center" });
    }
    stage.interrupt?.();
    queue = queue
      .then(async () => {
        if (token !== seq || closed) return;
        const transition = first ? { kind: "jump", ms: 0 } : scene.transition;
        const fading = transition.kind === "fade" && !reduced && transition.ms > 0;
        if (fading) await fadeTo(1, transition.ms / 2);
        const stype = scene.stage.type;
        if (stype !== "video" && !videoEl.paused) videoEl.pause();
        titleCard.hidden = stype === "map" || stype === "image" || stype === "text" || stype === "video";
        slideCard.hidden = stype !== "text";
        figure.hidden = stype !== "image";
        videoWrap.hidden = stype !== "video";
        if (stype === "video") {
          const src = scene.stage.asset && assets ? await assets.getBlobUrl(scene.stage.asset) : scene.stage.src || "";
          if (videoEl.getAttribute("src") !== src) videoEl.setAttribute("src", src);
          if (scene.stage.autoplay) videoEl.play?.().catch(() => {});
        }
        if (stype === "map") await stage.show(scene, transition);
        drawAnnotations();
        if (fading) await fadeTo(0, transition.ms / 2);
        if (token === seq && !closed && layout === "tour" && scene.advance.kind === "timer" && i < scenes.length - 1)
          timer = setTimeout(() => go(i + 1), scene.advance.seconds * 1000);
      })
      .catch(onError);
  }

  function onKey(e) {
    if (closed) return;
    // rumb's own shortcuts wait while a story is shown; the browser's still work.
    e.stopPropagation();
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (layout === "scroll" && SCROLL_NATIVE_KEYS.has(e.key)) return;
    const action = keyAction(e.key);
    // Enter and Space press the focused button.
    if (!action || ((e.key === "Enter" || e.key === " ") && e.target.closest?.("button, a"))) return;
    if (action === "exit") {
      if (curtainMode) {
        e.preventDefault();
        setCurtain(null);
      } else if (doc.fullscreenElement) {
        e.preventDefault();
        toggleFullscreen();
      } else if (allowExit) {
        e.preventDefault();
        close();
      }
      return;
    }
    e.preventDefault();
    if (action === "notes") return toggleNotes();
    if (action === "fullscreen") return toggleFullscreen();
    if (action === "laser") return toggleLaser();
    if (action === "blank-black") return setCurtain("black");
    if (action === "blank-white") return setCurtain("white");
    go(stepIndex(action, index, scenes.length));
  }

  function close() {
    if (closed) return;
    closed = true;
    seq++;
    clearTimeout(timer);
    clearInterval(clockInterval);
    clockInterval = 0;
    if (!videoEl.paused) videoEl.pause();
    stageResizeObs?.disconnect();
    stageResizeObs = null;
    root.removeEventListener("pointermove", onPointerMove);
    root.removeEventListener("scroll", onScroll);
    if (scrollRaf && win.cancelAnimationFrame) win.cancelAnimationFrame(scrollRaf);
    scrollRaf = 0;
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
      covered = allowExit ? [...parent.children].filter((el) => !el.inert && !el.matches('[role="status"], [role="alert"]')) : [];
      for (const el of covered) el.inert = true;
      parent.append(root);
      stage.mount?.(mapHost);
      stage.onRender?.(() => drawAnnotations());
      stage.onUserMove?.(() => {
        if (!closed && isInteractive(scenes[index])) backBtn.hidden = false;
      });
      if (typeof win.ResizeObserver === "function") {
        stageResizeObs = new win.ResizeObserver(() => drawAnnotations());
        stageResizeObs.observe(stageEl);
      }
      root.addEventListener("pointermove", onPointerMove);
      win.addEventListener("keydown", onKey, true);
      if (layout === "scroll") root.addEventListener("scroll", onScroll, { passive: true });
      root.focus();
      go(start);
    },
    go,
    next: () => go(index + 1),
    prev: () => go(index - 1),
    setLayout,
    get layout() {
      return layout;
    },
    close,
    get index() {
      return index;
    },
    /** Resolves once the stage has caught up with the latest scene. */
    settled: () => queue,
  };
}
