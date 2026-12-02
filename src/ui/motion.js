// Motion: the boot screen, animated readouts and map camera moves. The
// system's reduce-motion setting wins over every choice in Appearance.
// Pure apart from reducedMotion(), which asks the browser.

/** True when the system asks for reduced motion. */
export const reducedMotion = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A camera move's duration in ms: 0 when motion is reduced. */
export const moveDuration = (ms, reduced = reducedMotion()) => (reduced ? 0 : ms);

/**
 * Whether the boot screen shows. `settings.boot` is "first" (once per app
 * version), "always" or "off"; `seen` is the version it last showed for.
 * `forced` (?boot=1) shows it whatever the settings say.
 */
export function bootWanted({ settings, seen, version, reduced, forced = false }) {
  if (forced) return true;
  if (reduced || settings.boot === "off") return false;
  return settings.boot === "always" || seen !== version;
}

/** Whether readouts animate as their numbers change. */
export const readoutsAnimate = (settings, reduced = reducedMotion()) => !reduced && settings.readouts;
