// Dual-screen presenter window protocol and self-contained popup document
// builder. Uses BroadcastChannel on HTTP(S) with a window.opener.postMessage
// fallback so dual-screen presenting also works from exported .story.html
// files opened over file://. Pure (no DOM): unit-tested in tests/story.test.js.
import { plainText } from "./markdown.js";
import { sceneLabel, statText } from "./model.js";

export const PRESENTER_CHANNEL_PREFIX = "rumb-story-presenter-";

const escapeHtml = (text) =>
  String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const safeScriptText = (text) =>
  String(text ?? "")
    .replace(/<\/(script)/gi, "<\\/$1")
    .replace(/<!--/g, "<\\!--");

/** Formats elapsed seconds as MM:SS or H:MM:SS. */
export function formatElapsed(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
}

/**
 * Builds the serializable state snapshot sent from the main story player to
 * the second-screen presenter popup.
 */
export function makePresenterState(
  story,
  index,
  { clockSec = 0, clockRunning = false, curtainMode = null, laserOn = false, captionsOn = true } = {},
) {
  const scenes = story?.scenes || [];
  const total = scenes.length;
  const i = Math.max(0, Math.min(total - 1, Number(index) || 0));
  const cur = scenes[i] || null;
  const next = scenes[i + 1] || null;
  return {
    type: "presenter-state",
    storyTitle: story?.title || "Story",
    index: i,
    total,
    current: cur
      ? {
          id: cur.id,
          label: sceneLabel(cur, i),
          stageType: cur.stage?.type || "map",
          notes: cur.notes || "",
          narrative: [statText(cur.stage), plainText(cur.narrative || "")].filter(Boolean).join(" · ").slice(0, 600),
        }
      : null,
    next: next
      ? {
          id: next.id,
          label: sceneLabel(next, i + 1),
          stageType: next.stage?.type || "map",
          narrative: plainText(next.narrative || "").slice(0, 260),
          thumb: typeof next.thumb === "string" && next.thumb.startsWith("data:image/") ? next.thumb : "",
        }
      : null,
    clockSec: Math.max(0, Math.floor(Number(clockSec) || 0)),
    clockRunning: !!clockRunning,
    curtainMode: curtainMode || null,
    laserOn: !!laserOn,
    captionsOn: !!captionsOn,
  };
}

/**
 * Generates the self-contained HTML document for the second-screen presenter
 * popup window. Syncs over BroadcastChannel and window.opener.postMessage.
 */
export function buildPresenterHtml({ channelName, title = "Presenter view" }) {
  const safeChannel = safeScriptText(JSON.stringify(String(channelName || "")));
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)} — Presenter</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0; font-family: system-ui, -apple-system, sans-serif;
    background: #111418; color: #f1f5f9;
    display: grid; grid-template-rows: auto 1fr auto; height: 100vh;
  }
  header {
    display: flex; align-items: center; gap: 12px; padding: 10px 16px;
    background: #1a2028; border-bottom: 1px solid #2b3440;
  }
  .p-title { font-weight: 600; font-size: 0.95rem; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .p-count { font-variant-numeric: tabular-nums; color: #94a3b8; font-size: 0.9rem; }
  .p-clock { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 1.15rem; font-weight: 700; color: #38bdf8; }
  .p-wall { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.85rem; color: #94a3b8; }
  main {
    display: grid; grid-template-columns: 1.5fr 1fr; gap: 16px;
    padding: 16px; min-height: 0; overflow: hidden;
  }
  .p-card {
    background: #181d24; border: 1px solid #2b3440; border-radius: 10px;
    padding: 16px; display: flex; flex-direction: column; min-height: 0; overflow: auto;
  }
  .p-label { font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.08em; color: #94a3b8; margin: 0 0 6px; }
  h1 { margin: 0 0 12px; font-size: 1.25rem; }
  .p-notes { font-size: 1.12rem; line-height: 1.55; white-space: pre-wrap; color: #f8fafc; flex: 1; }
  .p-muted { color: #64748b; font-style: italic; }
  .p-narrative { margin-top: 14px; padding-top: 12px; border-top: 1px solid #2b3440; font-size: 0.88rem; color: #cbd5e1; line-height: 1.45; }
  .p-thumb { width: 100%; max-height: 180px; object-fit: cover; border-radius: 6px; margin: 8px 0; border: 1px solid #2b3440; }
  footer {
    display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 10px 16px;
    background: #1a2028; border-top: 1px solid #2b3440;
  }
  button {
    background: #26303d; color: #f1f5f9; border: 1px solid #3b4859; border-radius: 6px;
    padding: 7px 12px; font-size: 0.86rem; cursor: pointer;
  }
  button:hover { background: #334155; }
  button[aria-pressed="true"] { background: #2563eb; border-color: #3b82f6; }
  .p-spacer { flex: 1; }
  @media (max-width: 700px) { main { grid-template-columns: 1fr; } }
</style>
</head>
<body>
  <header>
    <span class="p-title" id="p-story">${escapeHtml(title)}</span>
    <span class="p-count" id="p-count">—</span>
    <span class="p-clock" id="p-clock">00:00</span>
    <button type="button" id="p-clock-toggle">Start</button>
    <button type="button" id="p-clock-reset">Reset</button>
    <span class="p-wall" id="p-wall"></span>
  </header>
  <main>
    <section class="p-card">
      <p class="p-label">Current scene &amp; speaker notes</p>
      <h1 id="p-scene">Waiting for story…</h1>
      <div class="p-notes" id="p-notes"></div>
      <div class="p-narrative" id="p-narrative" hidden></div>
    </section>
    <aside class="p-card">
      <p class="p-label">Next scene</p>
      <h2 id="p-next-title" style="margin:0 0 8px;font-size:1.05rem;">—</h2>
      <img id="p-next-thumb" class="p-thumb" alt="" hidden>
      <p id="p-next-text" class="p-muted" style="font-size:0.9rem;line-height:1.45;margin:0;"></p>
    </aside>
  </main>
  <footer>
    <button type="button" id="p-prev">← Previous</button>
    <button type="button" id="p-next">Next →</button>
    <span class="p-spacer"></span>
    <button type="button" id="p-laser" aria-pressed="false">Laser (L)</button>
    <button type="button" id="p-black" aria-pressed="false">Black (B)</button>
    <button type="button" id="p-white" aria-pressed="false">White (W)</button>
    <button type="button" id="p-cc" aria-pressed="true">Captions (C)</button>
  </footer>
<script>
(function () {
  var CHANNEL = ${safeChannel};
  var bc = typeof BroadcastChannel === "function" && CHANNEL ? new BroadcastChannel(CHANNEL) : null;
  function send(cmd) {
    var msg = { type: "presenter-cmd", channel: CHANNEL, cmd: cmd };
    try { if (bc) bc.postMessage(msg); } catch (e) {}
    try { if (window.opener && !window.opener.closed) window.opener.postMessage(msg, "*"); } catch (e) {}
  }
  function fmt(sec) {
    var s = Math.max(0, Math.floor(sec || 0));
    var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    var pad = function (n) { return (n < 10 ? "0" : "") + n; };
    return h > 0 ? h + ":" + pad(m) + ":" + pad(r) : pad(m) + ":" + pad(r);
  }
  function apply(st) {
    if (!st || st.type !== "presenter-state") return;
    document.getElementById("p-story").textContent = st.storyTitle || "Story";
    document.getElementById("p-count").textContent = (st.index + 1) + " / " + st.total;
    document.getElementById("p-clock").textContent = fmt(st.clockSec);
    document.getElementById("p-clock-toggle").textContent = st.clockRunning ? "Pause" : "Start";
    document.getElementById("p-scene").textContent = st.current ? st.current.label : "—";
    var notesEl = document.getElementById("p-notes");
    if (st.current && st.current.notes) {
      notesEl.className = "p-notes";
      notesEl.textContent = st.current.notes;
    } else {
      notesEl.className = "p-notes p-muted";
      notesEl.textContent = "No presenter notes for this scene.";
    }
    var narEl = document.getElementById("p-narrative");
    if (st.current && st.current.narrative) {
      narEl.hidden = false;
      narEl.textContent = st.current.narrative;
    } else {
      narEl.hidden = true;
    }
    var nt = document.getElementById("p-next-title");
    var nImg = document.getElementById("p-next-thumb");
    var nTxt = document.getElementById("p-next-text");
    if (st.next) {
      nt.textContent = st.next.label;
      if (st.next.thumb) { nImg.src = st.next.thumb; nImg.hidden = false; } else { nImg.hidden = true; }
      nTxt.textContent = st.next.narrative || ("Stage: " + st.next.stageType);
    } else {
      nt.textContent = "End of story";
      nImg.hidden = true;
      nTxt.textContent = "This is the final scene.";
    }
    document.getElementById("p-laser").setAttribute("aria-pressed", st.laserOn ? "true" : "false");
    document.getElementById("p-black").setAttribute("aria-pressed", st.curtainMode === "black" ? "true" : "false");
    document.getElementById("p-white").setAttribute("aria-pressed", st.curtainMode === "white" ? "true" : "false");
    document.getElementById("p-cc").setAttribute("aria-pressed", st.captionsOn ? "true" : "false");
  }
  if (bc) bc.onmessage = function (e) { apply(e.data); };
  window.addEventListener("message", function (e) {
    if (e.data && e.data.type === "presenter-state") apply(e.data);
  });
  document.getElementById("p-prev").onclick = function () { send("prev"); };
  document.getElementById("p-next").onclick = function () { send("next"); };
  document.getElementById("p-laser").onclick = function () { send("laser"); };
  document.getElementById("p-black").onclick = function () { send("blank-black"); };
  document.getElementById("p-white").onclick = function () { send("blank-white"); };
  document.getElementById("p-cc").onclick = function () { send("captions"); };
  document.getElementById("p-clock-toggle").onclick = function () { send("clock-toggle"); };
  document.getElementById("p-clock-reset").onclick = function () { send("clock-reset"); };
  window.addEventListener("keydown", function (e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    var k = e.key;
    if (k === "ArrowRight" || k === " " || k === "PageDown" || k === "n") { e.preventDefault(); send("next"); }
    else if (k === "ArrowLeft" || k === "PageUp" || k === "p" || k === "Backspace") { e.preventDefault(); send("prev"); }
    else if (k === "Home") { e.preventDefault(); send("first"); }
    else if (k === "End") { e.preventDefault(); send("last"); }
    else if (k === "b" || k === "B") { e.preventDefault(); send("blank-black"); }
    else if (k === "w" || k === "W") { e.preventDefault(); send("blank-white"); }
    else if (k === "l" || k === "L") { e.preventDefault(); send("laser"); }
    else if (k === "c" || k === "C") { e.preventDefault(); send("captions"); }
  });
  function tickWall() {
    var d = new Date();
    document.getElementById("p-wall").textContent = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  tickWall();
  setInterval(tickWall, 15000);
  send("hello");
})();
</script>
</body>
</html>`;
}
