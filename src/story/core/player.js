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
import { activeCue, formatTimestamp, parseSubtitles } from "./captions.js";
import { parseMarkdown, toNodes } from "./markdown.js";
import { sceneLabel } from "./model.js";
import { buildPresenterHtml, makePresenterState, PRESENTER_CHANNEL_PREFIX } from "./presenter-sync.js";
import { filterTableRows, sortTableRows } from "./table.js";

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
  c: "captions",
  t: "transcript",
  m: "mute",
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

/** A slide's big number over what it counts. Longer ones are drawn smaller, to stay on one line. */
function statEl(stat) {
  if (!stat?.value) return stat?.label ? h("p", { class: "sp-stat-label", text: stat.label }) : null;
  const value = h("strong", { class: "sp-stat-value", text: stat.value });
  value.style.setProperty("--sp-stat-length", String(Math.max(3, stat.value.length)));
  return h("p", { class: "sp-stat" }, value, stat.label ? h("span", { class: "sp-stat-label", text: stat.label }) : null);
}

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
  const hasNarration = scenes.some((sc) => !!sc.narration) || initialLayout === "narrated";
  const hasCaptions = scenes.some((sc) => !!sc.captions);
  let index = -1,
    seq = 0,
    timer = 0,
    closed = false,
    layout = initialLayout === "scroll" ? "scroll" : initialLayout === "narrated" ? "narrated" : "tour",
    exploring = false,
    laserOn = false,
    captionsOn = true,
    muted = false,
    currentCues = [],
    activeMedia = null,
    curtainMode = null,
    clockSec = 0,
    clockRunning = false,
    clockInterval = 0,
    presenterWin = null,
    presenterChannel = null,
    presenterChannelName = "",
    stageResizeObs = null,
    scrollRaf = 0,
    suppressScrollUntil = 0,
    // What the player covers is inert while it shows, so Tab stays in the story.
    covered = [],
    // Stage changes run one after another; a newer request skips the ones it overtook.
    queue = Promise.resolve();

  const mapHost = h("div", { class: "sp-map" });
  const titleCard = h("div", { class: "sp-title", hidden: true, onclick: () => layout !== "scroll" && go(index + 1) });
  const slideCard = h("div", { class: "sp-slide", hidden: true });
  const figure = h("figure", { class: "sp-figure", hidden: true });
  const videoEl = h("video", { class: "sp-video-el", controls: true, playsinline: true });
  const videoWrap = h("div", { class: "sp-video", hidden: true }, videoEl);
  const tableWrap = h("div", { class: "sp-table-wrap", hidden: true });
  const htmlFrame = h("iframe", { class: "sp-html-frame", sandbox: "", title: "Embedded output" });
  const htmlWrap = h("div", { class: "sp-html-wrap", hidden: true }, htmlFrame);
  const narAudio = h("audio", { class: "sp-nar-audio", preload: "auto" });
  const narPip = h("video", { class: "sp-nar-pip", hidden: true, playsinline: true, preload: "auto" });
  const captionBox = h("div", { class: "sp-captions", hidden: true, role: "region", "aria-label": "Captions" });
  const transcriptBox = h("aside", { class: "sp-transcript", hidden: true, "aria-label": "Transcript" });
  const annSvg = s("svg", { class: "sp-annotations", "aria-hidden": "true" });
  const laserDot = h("div", { class: "sp-laser", hidden: true, "aria-hidden": "true" });
  const fade = h("div", { class: "sp-fade", "aria-hidden": "true" });
  const curtain = h("div", { class: "sp-curtain", hidden: true, onclick: () => setCurtain(null) });

  // Narration transport bar (play/pause, mute, scrubber, time).
  const narPlayBtn = h("button", {
    class: "sp-nar-btn sp-nar-play",
    type: "button",
    "aria-label": "Play or pause narration",
    text: "Play",
    onclick: () => toggleNarrationPlay(),
  });
  const narMuteBtn = h("button", {
    class: "sp-nar-btn sp-nar-mute",
    type: "button",
    "aria-label": "Mute narration",
    text: "Mute",
    onclick: () => toggleMute(),
  });
  const narSeek = h("input", {
    class: "sp-nar-seek",
    type: "range",
    min: 0,
    max: 100,
    step: 0.1,
    value: 0,
    "aria-label": "Narration position",
    oninput: (e) => {
      if (activeMedia && Number.isFinite(activeMedia.duration) && activeMedia.duration > 0) {
        activeMedia.currentTime = (Number(e.target.value) / 100) * activeMedia.duration;
        syncCaption();
      }
    },
  });
  const narTime = h("span", { class: "sp-nar-time", text: "00:00" });
  const narBar = h("div", { class: "sp-nar-bar", hidden: true }, narPlayBtn, narSeek, narTime, narMuteBtn);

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
  // An export leaves the notes out unless its author keeps them.
  notesBtn.hidden = !scenes.some((s) => s.notes);
  const presenterBtn = h("button", {
    class: "sp-btn sp-presenter-btn",
    type: "button",
    title: "Open second-screen presenter window",
    "aria-label": "Open second-screen presenter window",
    text: "2nd",
    onclick: () => openPresenterWindow(),
  });
  const laserBtn = button("sp-laser-btn", "Laser pointer", "locate", () => toggleLaser(), "L");
  const ccBtn = hasCaptions
    ? h("button", {
        class: "sp-btn sp-cc-btn",
        type: "button",
        title: "Captions (C)",
        "aria-label": "Toggle captions",
        "aria-pressed": "true",
        text: "CC",
        onclick: () => toggleCaptions(),
      })
    : null;
  const transcriptBtn = hasCaptions
    ? h("button", {
        class: "sp-btn sp-transcript-btn",
        type: "button",
        title: "Transcript (T)",
        "aria-label": "Toggle transcript",
        "aria-pressed": "false",
        text: "Tx",
        onclick: () => toggleTranscript(),
      })
    : null;
  const nextLayoutMode = () => {
    if (!hasNarration) return layout === "tour" ? "scroll" : "tour";
    return layout === "tour" ? "scroll" : layout === "scroll" ? "narrated" : "tour";
  };
  const layoutBtn = allowLayoutToggle
    ? h("button", {
        class: "sp-pill sp-layout-btn",
        type: "button",
        title: "Switch story layout",
        onclick: () => setLayout(nextLayoutMode()),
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

  const stageEl = h("div", { class: "sp-stage" }, mapHost, titleCard, slideCard, figure, videoWrap, tableWrap, htmlWrap, narAudio, narPip, annSvg, captionBox, laserDot, fade, stageActions);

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
    transcriptBox,
    narBar,
    h(
      "nav",
      { class: "sp-bar", "aria-label": "Story" },
      prevBtn,
      dots,
      counter,
      nextBtn,
      notesBtn,
      presenterBtn,
      laserBtn,
      ccBtn,
      transcriptBtn,
      button("sp-full", "Full screen", "expand", () => toggleFullscreen(), "F"),
    ),
    curtain,
    live,
  );

  function syncLayoutBtn() {
    if (!layoutBtn) return;
    const next = nextLayoutMode();
    layoutBtn.textContent = next === "scroll" ? "Scroll view" : next === "narrated" ? "Narrated view" : "Tour view";
    layoutBtn.setAttribute("aria-pressed", String(layout !== "tour"));
  }
  syncLayoutBtn();

  function isInteractive(scene) {
    if (!scene || scene.stage.type !== "map") return false;
    if (scene.stage.locked) return false;
    return layout === "scroll" ? exploring : true;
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
    const mode = next === "scroll" ? "scroll" : next === "narrated" ? "narrated" : "tour";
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
      if (layout === "narrated" && activeMedia && activeMedia.paused) {
        activeMedia.play?.().catch(() => {});
      }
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
  function toggleClock() {
    clockRunning = !clockRunning;
    clockToggleBtn.textContent = clockRunning ? "Pause" : "Start";
    if (clockRunning) {
      clockInterval = setInterval(() => {
        clockSec++;
        clockDisplay.textContent = fmtClock(clockSec);
        pushPresenterState();
      }, 1000);
    } else {
      clearInterval(clockInterval);
      clockInterval = 0;
    }
    pushPresenterState();
  }
  function resetClock() {
    clockSec = 0;
    clockDisplay.textContent = "00:00";
    pushPresenterState();
  }
  const clockToggleBtn = h("button", {
    class: "sp-clock-btn",
    type: "button",
    text: "Start",
    onclick: () => toggleClock(),
  });
  const clockResetBtn = h("button", {
    class: "sp-clock-btn",
    type: "button",
    text: "Reset",
    onclick: () => resetClock(),
  });
  const clockBar = h("div", { class: "sp-clock" }, clockDisplay, clockToggleBtn, clockResetBtn);

  function pushPresenterState() {
    if (closed || (!presenterChannel && (!presenterWin || presenterWin.closed))) return;
    const st = makePresenterState(story, Math.max(0, index), {
      clockSec,
      clockRunning,
      curtainMode,
      laserOn,
      captionsOn,
    });
    try {
      presenterChannel?.postMessage(st);
    } catch {}
    try {
      if (presenterWin && !presenterWin.closed) presenterWin.postMessage(st, "*");
    } catch {}
  }

  function handlePresenterCmd(msg) {
    if (closed || !msg || msg.type !== "presenter-cmd") return;
    if (presenterChannelName && msg.channel && msg.channel !== presenterChannelName) return;
    const c = msg.cmd;
    if (c === "hello") return pushPresenterState();
    if (c === "next" || c === "prev" || c === "first" || c === "last") return go(stepIndex(c, index, scenes.length));
    if (c === "blank-black") return setCurtain("black");
    if (c === "blank-white") return setCurtain("white");
    if (c === "laser") return toggleLaser();
    if (c === "captions") return toggleCaptions();
    if (c === "clock-toggle") return toggleClock();
    if (c === "clock-reset") return resetClock();
  }

  function onPresenterMessage(e) {
    if (e.data?.type === "presenter-cmd") handlePresenterCmd(e.data);
  }

  function openPresenterWindow() {
    if (presenterWin && !presenterWin.closed) {
      presenterWin.focus();
      pushPresenterState();
      return presenterWin;
    }
    if (!presenterChannelName) {
      const uid = globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : String(Date.now()) + "-" + Math.random().toString(36).slice(2, 8);
      presenterChannelName = PRESENTER_CHANNEL_PREFIX + uid;
    }
    if (!presenterChannel && typeof win.BroadcastChannel === "function") {
      try {
        presenterChannel = new win.BroadcastChannel(presenterChannelName);
        presenterChannel.onmessage = (e) => handlePresenterCmd(e.data);
      } catch {}
    }
    const popup = win.open("", "rumb-presenter-" + presenterChannelName, "width=960,height=680");
    if (!popup) return null;
    presenterWin = popup;
    try {
      popup.document.open();
      popup.document.write(buildPresenterHtml({ channelName: presenterChannelName, title: story.title || "Story" }));
      popup.document.close();
    } catch {}
    setTimeout(() => pushPresenterState(), 50);
    return popup;
  }

  function syncCaption() {
    const t = activeMedia ? activeMedia.currentTime : 0;
    const cue = activeCue(currentCues, t);
    if (!captionsOn || !currentCues.length || !cue) {
      captionBox.hidden = true;
    } else {
      captionBox.textContent = cue.text;
      captionBox.hidden = false;
    }
    if (!transcriptBox.hidden) {
      const items = transcriptBox.querySelectorAll(".sp-tx-cue");
      items.forEach((btn, idx) => {
        btn.classList.toggle("on", !!cue && currentCues[idx] === cue);
      });
    }
  }

  function renderTranscript() {
    if (!currentCues.length) {
      transcriptBox.replaceChildren(
        h("div", { class: "sp-tx-head" }, h("h2", { text: "Transcript" }), h("button", { type: "button", class: "sp-clock-btn", text: "Close", onclick: () => toggleTranscript(false) })),
        h("p", { class: "sp-notes-empty", text: "No captions for this scene." }),
      );
      return;
    }
    const list = h(
      "ol",
      { class: "sp-tx-list" },
      currentCues.map((cue) =>
        h(
          "li",
          null,
          h(
            "button",
            {
              type: "button",
              class: "sp-tx-cue",
              onclick: () => {
                if (activeMedia) {
                  activeMedia.currentTime = cue.start;
                  syncCaption();
                  syncNarBar();
                }
              },
            },
            h("span", { class: "sp-tx-time", text: formatTimestamp(cue.start).replace(/\.\d{3}$/, "") }),
            h("span", { class: "sp-tx-text", text: cue.text }),
          ),
        ),
      ),
    );
    transcriptBox.replaceChildren(
      h("div", { class: "sp-tx-head" }, h("h2", { text: "Transcript" }), h("button", { type: "button", class: "sp-clock-btn", text: "Close", onclick: () => toggleTranscript(false) })),
      list,
    );
    syncCaption();
  }

  function toggleTranscript(on = transcriptBox.hidden) {
    const show = !!on;
    transcriptBox.hidden = !show;
    transcriptBtn?.setAttribute("aria-pressed", String(show));
    if (show) renderTranscript();
  }

  function renderTableStage(stageData) {
    let sortCol = -1;
    let sortDir = "asc";
    let query = "";
    const countEl = h("span", { class: "sp-table-count" });
    const thead = h("thead");
    const tbody = h("tbody");
    const search = h("input", {
      type: "search",
      class: "sp-table-search",
      placeholder: "Filter rows…",
      "aria-label": "Filter table rows",
      oninput: (e) => {
        query = e.target.value;
        drawRows();
      },
    });
    function drawHead() {
      thead.replaceChildren(
        h(
          "tr",
          null,
          stageData.columns.map((col, idx) =>
            h(
              "th",
              {
                scope: "col",
                "aria-sort": sortCol === idx ? (sortDir === "asc" ? "ascending" : "descending") : "none",
              },
              h(
                "button",
                {
                  type: "button",
                  class: "sp-th-btn" + (sortCol === idx ? " sorted" : ""),
                  onclick: () => {
                    if (sortCol === idx) sortDir = sortDir === "asc" ? "desc" : "asc";
                    else {
                      sortCol = idx;
                      sortDir = "asc";
                    }
                    drawHead();
                    drawRows();
                  },
                },
                col,
                sortCol === idx ? h("span", { class: "sp-sort-ind", "aria-hidden": "true", text: sortDir === "asc" ? " ▲" : " ▼" }) : null,
              ),
            ),
          ),
        ),
      );
    }
    function drawRows() {
      const filtered = filterTableRows(stageData.rows, query);
      const sorted = sortCol >= 0 ? sortTableRows(filtered, sortCol, sortDir) : filtered;
      countEl.textContent =
        filtered.length === stageData.rows.length
          ? `${stageData.rows.length} rows`
          : `${filtered.length} of ${stageData.rows.length} rows`;
      tbody.replaceChildren(
        ...sorted.map((row) =>
          h(
            "tr",
            null,
            // Headings wrap, so a short name in the first column is kept on one line.
            row.map((cell, i) => {
              const text = cell == null ? "" : String(cell);
              return h("td", { class: !i && text.length <= 24 ? "sp-td-name" : null, text });
            }),
          ),
        ),
      );
    }
    drawHead();
    drawRows();
    const headBar = h(
      "div",
      { class: "sp-table-bar" },
      h(
        "div",
        { class: "sp-table-meta" },
        stageData.caption ? h("span", { class: "sp-table-caption", text: stageData.caption }) : null,
        countEl,
      ),
      search,
    );
    tableWrap.replaceChildren(
      h("div", { class: "sp-table-card" }, headBar, h("div", { class: "sp-table-scroll" }, h("table", { class: "sp-table" + (stageData.columns.length > 5 ? " sp-table-many" : "") }, thead, tbody))),
    );
  }

  function syncNarBar() {
    if (!activeMedia || activeMedia === videoEl) {
      narBar.hidden = true;
      return;
    }
    narBar.hidden = false;
    narPlayBtn.textContent = activeMedia.paused ? "Play" : "Pause";
    narMuteBtn.textContent = muted ? "Unmute" : "Mute";
    const cur = activeMedia.currentTime || 0;
    const dur = Number.isFinite(activeMedia.duration) && activeMedia.duration > 0 ? activeMedia.duration : scenes[index]?.narration?.duration || 0;
    narSeek.value = dur > 0 ? String(Math.min(100, (cur / dur) * 100)) : "0";
    narTime.textContent = dur > 0 ? `${fmtClock(Math.floor(cur))} / ${fmtClock(Math.floor(dur))}` : fmtClock(Math.floor(cur));
  }

  function toggleNarrationPlay() {
    if (!activeMedia || activeMedia === videoEl) return;
    if (activeMedia.paused) activeMedia.play?.().catch(() => {});
    else activeMedia.pause();
    syncNarBar();
  }

  function toggleMute(on = !muted) {
    muted = !!on;
    narAudio.muted = muted;
    narPip.muted = muted;
    syncNarBar();
  }

  function toggleCaptions(on = !captionsOn) {
    captionsOn = !!on;
    ccBtn?.setAttribute("aria-pressed", String(captionsOn));
    syncCaption();
  }

  function stopNarration() {
    if (!narAudio.paused) narAudio.pause();
    if (!narPip.paused) narPip.pause();
    narPip.hidden = true;
    activeMedia = null;
    narBar.hidden = true;
    captionBox.textContent = "";
    captionBox.hidden = true;
  }

  for (const media of [narAudio, narPip, videoEl]) {
    media.addEventListener("timeupdate", () => {
      if (media === activeMedia) {
        syncCaption();
        syncNarBar();
      }
    });
    media.addEventListener("play", () => media === activeMedia && syncNarBar());
    media.addEventListener("pause", () => media === activeMedia && syncNarBar());
    media.addEventListener("loadedmetadata", () => media === activeMedia && syncNarBar());
    media.addEventListener("ended", () => {
      if (media !== activeMedia) return;
      syncNarBar();
      if (!closed && layout === "narrated" && index < scenes.length - 1) {
        go(index + 1);
      }
    });
  }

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
    // Maps, pictures, videos, tables, sketches and HTML outputs show their title and text in the card beside them (Tour mode).
    const hasSideCard = type === "map" || type === "image" || type === "video" || type === "table" || type === "sketch" || type === "html";
    card.hidden = layout === "scroll" || !hasSideCard || (!scene.title && !text && !link);
    card.replaceChildren(...(scene.title ? [h("h2", { text: scene.title })] : []), ...markdown(text), ...(link ? [link] : []));
    card.scrollTop = 0;
    if (type === "image" || type === "sketch") {
      figure.classList.toggle("sp-figure-wide", card.hidden);
      figure.replaceChildren(
        h("img", { src: scene.stage.src, alt: scene.stage.alt || scene.title || (type === "sketch" ? "Sketch" : "Picture"), decoding: "async" }),
      );
    } else if (type === "table") {
      tableWrap.classList.toggle("sp-figure-wide", card.hidden);
      renderTableStage(scene.stage);
    } else if (type === "html") {
      htmlWrap.classList.toggle("sp-figure-wide", card.hidden);
      htmlFrame.title = scene.stage.alt || scene.title || "Embedded output";
      htmlFrame.srcdoc = scene.stage.html;
    } else if (type === "text") {
      slideCard.dataset.align = scene.stage.align === "center" ? "center" : "left";
      slideCard.replaceChildren(
        h(
          "div",
          { class: "sp-slide-inner" },
          scene.title ? h("h1", { text: scene.title }) : null,
          statEl(scene.stage.stat),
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
    pushPresenterState();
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
    currentCues = parseSubtitles(scene.captions || "");
    stopNarration();
    drawChrome(scene, i);
    if (!transcriptBox.hidden) renderTranscript();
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
        titleCard.hidden = stype === "map" || stype === "image" || stype === "sketch" || stype === "text" || stype === "video" || stype === "table" || stype === "html";
        slideCard.hidden = stype !== "text";
        figure.hidden = stype !== "image" && stype !== "sketch";
        videoWrap.hidden = stype !== "video";
        tableWrap.hidden = stype !== "table";
        htmlWrap.hidden = stype !== "html";
        if (stype === "video") {
          const src = scene.stage.asset && assets ? await assets.getBlobUrl(scene.stage.asset) : scene.stage.src || "";
          if (videoEl.getAttribute("src") !== src) videoEl.setAttribute("src", src);
          activeMedia = videoEl;
          syncCaption();
          if (scene.stage.autoplay || layout === "narrated") videoEl.play?.().catch(() => {});
        }
        if (scene.narration) {
          const nsrc = scene.narration.asset && assets ? await assets.getBlobUrl(scene.narration.asset) : scene.narration.src || "";
          const el = scene.narration.kind === "video" ? narPip : narAudio;
          if (el.getAttribute("src") !== nsrc) el.setAttribute("src", nsrc);
          el.currentTime = 0;
          el.muted = muted;
          narPip.hidden = scene.narration.kind !== "video";
          activeMedia = el;
          syncNarBar();
          syncCaption();
          if (layout === "narrated") el.play?.().catch(() => {});
        }
        if (stype === "map") await stage.show(scene, transition);
        drawAnnotations();
        if (fading) await fadeTo(0, transition.ms / 2);
        if (token === seq && !closed && i < scenes.length - 1) {
          if (layout === "tour" && scene.advance.kind === "timer") {
            timer = setTimeout(() => go(i + 1), scene.advance.seconds * 1000);
          } else if (layout === "narrated" && !scene.narration && stype !== "video") {
            timer = setTimeout(() => go(i + 1), (scene.advance.seconds || 6) * 1000);
          }
        }
      })
      .catch(onError);
  }

  function onKey(e) {
    if (closed) return;
    // rumb's own shortcuts wait while a story is shown; the browser's still work.
    e.stopPropagation();
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target.closest?.("input, textarea, select")) return;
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
    if (action === "captions") return toggleCaptions();
    if (action === "transcript") return toggleTranscript();
    if (action === "mute") return toggleMute();
    go(stepIndex(action, index, scenes.length));
  }

  function close() {
    if (closed) return;
    closed = true;
    seq++;
    clearTimeout(timer);
    clearInterval(clockInterval);
    clockInterval = 0;
    stopNarration();
    if (!videoEl.paused) videoEl.pause();
    stageResizeObs?.disconnect();
    stageResizeObs = null;
    root.removeEventListener("pointermove", onPointerMove);
    root.removeEventListener("scroll", onScroll);
    if (scrollRaf && win.cancelAnimationFrame) win.cancelAnimationFrame(scrollRaf);
    scrollRaf = 0;
    win.removeEventListener("keydown", onKey, true);
    win.removeEventListener("message", onPresenterMessage);
    try {
      presenterChannel?.close();
    } catch {}
    presenterChannel = null;
    try {
      if (presenterWin && !presenterWin.closed) presenterWin.close();
    } catch {}
    presenterWin = null;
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
      win.addEventListener("message", onPresenterMessage);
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
    openPresenterWindow,
    close,
    get index() {
      return index;
    },
    /** Resolves once the stage has caught up with the latest scene. */
    settled: () => queue,
  };
}
