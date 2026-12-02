// Readouts: numbers that change in place (the status bar's timings and
// state, the feature count, analysis results, Compare's counts, a filter's
// kept counts). With motion allowed (ui/motion.js), a changed value
// scrambles into place through GSAP's ScrambleTextPlugin, a lazy chunk
// loaded after the first map; otherwise, or until it loads, the text is set
// at once. While a value scrambles its element is aria-busy, so screen
// readers announce only the final text.
import { readoutsAnimate } from "./motion.js";
import { getSettings, onSettings } from "./themes.js";

const DURATION = 0.35; // seconds
const DIGITS = "0123456789";
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

let gsap = null,
  loading = null,
  started = false;
// The last text written under each key, for elements a panel rebuilds.
const last = new Map();

function load() {
  if (!started || !readoutsAnimate(getSettings())) return;
  loading ??= Promise.all([import("gsap"), import("gsap/ScrambleTextPlugin")]).then(
    ([core, plugin]) => {
      core.gsap.registerPlugin(plugin.ScrambleTextPlugin);
      gsap = core.gsap;
    },
    () => {
      loading = null; // offline before it was cached: values just appear
    },
  );
}

/** Starts animating readouts (after the first map), if the settings allow it. */
export function startReadouts() {
  started = true;
  load();
}
onSettings(load);

/** readout(), returning the element: for cells built inline. */
export const readoutCell = (el, text, key) => (readout(el, text, key), el);

/**
 * Writes `text` into a leaf element. `key` names the value when the panel
 * rebuilds its elements, so an unchanged value doesn't scramble again;
 * without one, the element's own text is the previous value.
 */
export function readout(el, text, key) {
  if (!el) return;
  text = String(text);
  const before = key ? last.get(key) : el.textContent;
  if (key) last.set(key, text);
  const animate =
    gsap && before !== text && readoutsAnimate(getSettings()) && document.visibilityState === "visible";
  gsap?.killTweensOf(el);
  if (!animate) {
    el.textContent = text;
    el.removeAttribute("aria-busy");
    return;
  }
  el.setAttribute("aria-busy", "true");
  gsap.to(el, {
    duration: DURATION,
    ease: "none",
    scrambleText: { text, chars: /\d/.test(text) ? DIGITS : LETTERS, revealDelay: 0.1, speed: 1 },
    onComplete: () => {
      el.textContent = text;
      el.removeAttribute("aria-busy");
    },
  });
}
