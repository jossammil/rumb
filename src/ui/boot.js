// The boot screen: a contour field drawn by WebGL2 and an honest load log,
// shown while app.js downloads and the first map draws. Its own small entry
// (dist/boot.js, under 20 KB), loaded before app.js; it imports nothing from
// the app. main.js reports each stage as a "rumb:boot" event:
//   { stage: "catalog" | "engine" | "display" | "first-map" | "error", text }.
// It shows once per app version (Appearance › Motion can make that every
// load or never), never when the system asks for reduced motion, and leaves
// at the first map or on any key or click. ?boot=1 forces it.
import { normalizeSettings } from "../core/settings.js";
import { load, save } from "../core/storage.js";
import { bootWanted, reducedMotion } from "./motion.js";

// The app version; scripts/build.mjs writes it in after hashing the shell.
const BUILD = "__RUMB_BUILD__";
const MIN_MS = 700; // shortest stay, so a fast load doesn't flash
const FADE_MS = 250;
const TIMEOUT_MS = 10000;

const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  gl_Position = vec4(p, 0.0, 1.0);
}`;

// Isolines of a slowly drifting fractal noise field: every fifth an index
// contour in the accent color, the rest in the theme's line color.
const FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 res;
uniform float t;
uniform vec3 bg, ink, hi;
out vec4 color;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.0), f.x), f.y);
}
float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int k = 0; k < 4; k++) { v += a * noise(p); p = p * 2.03 + 17.0; a *= 0.5; }
  return v;
}
void main() {
  vec2 uv = gl_FragCoord.xy / res.y;
  float v = fbm(uv * 2.2 + vec2(t * 0.02, -t * 0.013)) + 0.15 * fbm(uv * 5.0 - t * 0.03);
  float level = v * 16.0;
  float d = abs(fract(level - 0.5) - 0.5) / fwidth(level);
  float line = 1.0 - clamp(d, 0.0, 1.0);
  float index = step(4.5, mod(floor(level + 0.5), 5.0));
  vec2 c = gl_FragCoord.xy / res - 0.5;
  float fade = clamp(t * 0.8, 0.0, 1.0) * (1.0 - smoothstep(0.35, 0.75, length(c)));
  vec3 rgb = mix(bg, mix(ink, hi, index), line * fade * mix(0.55, 0.9, index));
  color = vec4(rgb, 1.0);
}`;

const CSS = `
.boot{position:fixed;inset:0;z-index:100;background:var(--bg1);color:var(--text2);font:var(--ui-size)/1.5 var(--mono-font);transition:opacity ${FADE_MS}ms}
.boot.leaving{opacity:0}
.boot canvas{position:absolute;inset:0;width:100%;height:100%}
.boot-panel{position:absolute;left:max(24px,8vw);bottom:max(24px,12vh);min-width:min(420px,84vw);padding:14px 16px;background:color-mix(in srgb,var(--bg1) 82%,transparent);border:1px solid var(--line-strong)}
.boot-brand{color:var(--accent);font-family:var(--display-font);font-size:1.6em;letter-spacing:.12em;text-transform:uppercase}
.boot-log{margin:8px 0 6px;padding:0;list-style:none;font-variant-numeric:tabular-nums}
.boot-log li{white-space:pre}
.boot-log .t{color:var(--text3)}
.boot-log .s{color:var(--accent)}
.boot-log .err .s{color:var(--sem-error)}
.boot-skip{color:var(--text3);font-size:.85em}
`;

/** "#ffb000" or "rgb(…)" from a CSS variable → [r, g, b] in 0–1. */
function rgb(name) {
  const ctx = document.createElement("canvas").getContext("2d");
  ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "#000";
  const hex = ctx.fillStyle;
  if (hex.startsWith("#")) return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  return (hex.match(/[\d.]+/g) || [0, 0, 0]).slice(0, 3).map((x) => x / 255);
}

function field(canvas) {
  const gl = canvas.getContext("webgl2", { antialias: false, depth: false, powerPreference: "low-power" });
  if (!gl) return null;
  const shader = (type, source) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, source);
    gl.compileShader(s);
    return s;
  };
  const program = gl.createProgram();
  gl.attachShader(program, shader(gl.VERTEX_SHADER, VERTEX));
  gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAGMENT));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.bindVertexArray(gl.createVertexArray());
  const at = (name) => gl.getUniformLocation(program, name);
  gl.uniform3fv(at("bg"), rgb("--bg1"));
  gl.uniform3fv(at("ink"), rgb("--line-strong"));
  gl.uniform3fv(at("hi"), rgb("--accent"));
  // Adaptive frame budget: at most 30 frames a second, at a fraction of the
  // CSS size, lowered when frames run long, so the field leaves the main
  // thread and GPU to the map's start.
  let scale = 0.5,
    frame = 0,
    slow = 0,
    last = 0,
    raf = 0;
  const start = performance.now();
  const draw = (now) => {
    raf = requestAnimationFrame(draw);
    if (last && now - last < 30) return;
    if (last && now - last > 50) slow++;
    last = now;
    if (++frame % 20 === 0) {
      if (slow > 6 && scale > 0.15) scale *= 0.7;
      slow = 0;
    }
    const w = Math.max(1, Math.round(canvas.clientWidth * scale)),
      h = Math.max(1, Math.round(canvas.clientHeight * scale));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      gl.viewport(0, 0, w, h);
    }
    gl.uniform2f(at("res"), w, h);
    gl.uniform1f(at("t"), (now - start) / 1000);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  raf = requestAnimationFrame(draw);
  return () => {
    cancelAnimationFrame(raf);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  };
}

function boot() {
  const settings = normalizeSettings(load("settings"));
  const forced = new URLSearchParams(location.search).get("boot") === "1";
  // A viewer (a shared or embedded map) opens straight onto its map.
  if (!forced && /[?&]viewer(=(?!0)|&|$)/.test(location.search)) return;
  if (!bootWanted({ settings, seen: load("boot"), version: BUILD, reduced: reducedMotion(), forced })) return;
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  const stop = field(canvas);
  if (!stop) return; // no WebGL2: no boot screen
  save("boot", BUILD);

  const style = document.createElement("style");
  style.textContent = CSS;
  const root = document.createElement("div");
  root.className = "boot";
  const panel = document.createElement("div");
  panel.className = "boot-panel";
  const brand = document.createElement("div");
  brand.className = "boot-brand";
  brand.textContent = "rumb";
  const log = document.createElement("ol");
  log.className = "boot-log";
  log.setAttribute("role", "status");
  log.setAttribute("aria-label", "Loading rumb");
  const skip = document.createElement("div");
  skip.className = "boot-skip";
  skip.textContent = "Any key or click to skip";
  panel.append(brand, log, skip);
  root.append(canvas, panel);
  document.head.append(style);
  document.body.append(root);
  const shown = performance.now();

  // A line: seconds since navigation, the stage, what it found.
  const line = (stage, text, error = false) => {
    const li = document.createElement("li");
    if (error) li.className = "err";
    const t = document.createElement("span");
    t.className = "t";
    t.textContent = (performance.now() / 1000).toFixed(3).padStart(7) + "  ";
    const s = document.createElement("span");
    s.className = "s";
    s.textContent = stage.toUpperCase().padEnd(10);
    li.append(t, s, text || "");
    log.append(li);
  };
  const kb = (url) => {
    const entry = performance.getEntriesByName(new URL(url, location.href).href)[0];
    const bytes = entry?.encodedBodySize || entry?.transferSize || 0;
    return bytes ? " · " + Math.round(bytes / 1024).toLocaleString("en-US") + " KB" : "";
  };
  const page = performance.getEntriesByType("navigation")[0];
  line("shell", "index.html" + (page?.encodedBodySize ? " · " + Math.round(page.encodedBodySize / 1024) + " KB" : ""));

  // Leaving: after the first map it fades out on timers; a key or click
  // removes it at once, even mid-fade (timers run late while app.js parses).
  let done = false,
    gone = false,
    timer = 0;
  const remove = () => {
    if (gone) return;
    gone = done = true;
    clearTimeout(timer);
    removeEventListener("rumb:boot", onStage);
    removeEventListener("keydown", onKey, true);
    stop();
    root.remove();
    style.remove();
  };
  const finish = (delay = 0) => {
    if (done) return;
    done = true;
    removeEventListener("rumb:boot", onStage);
    timer = setTimeout(() => {
      root.classList.add("leaving");
      timer = setTimeout(remove, FADE_MS);
    }, delay);
  };
  const onStage = ({ detail }) => {
    if (detail.stage === "app") line("app", "app.js" + kb("app.js"));
    else line(detail.stage, detail.text, detail.stage === "error");
    if (detail.stage === "first-map") finish(Math.max(0, MIN_MS - (performance.now() - shown)));
    if (detail.stage === "error") finish(1500);
  };
  const onKey = (e) => {
    e.preventDefault();
    e.stopPropagation();
    remove();
  };
  addEventListener("rumb:boot", onStage);
  addEventListener("keydown", onKey, true);
  root.addEventListener("pointerdown", remove);
  setTimeout(() => {
    if (done) return;
    line("wait", "the map is taking longer than usual");
    finish(1200);
  }, TIMEOUT_MS);
}

try {
  boot();
} catch {
  /* The boot screen is decoration; the app opens without it. */
}
