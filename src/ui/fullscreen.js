// Full screen: toggles the browser's Fullscreen API on <html> (ported from
// denr's src/main.js). Works in desktop browsers and on Android; iPhone Safari
// has none for pages, and iPad Safari leaves full screen as soon as you type,
// so on both the button explains Add to Home Screen.
import { icon } from "./dom.js";

/** True on iPhone, iPad, iPod (including iPadOS reporting as Macintosh with touch). */
export function isAppleTouch(nav = globalThis.navigator) {
  const ua = nav?.userAgent || "";
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && (nav?.maxTouchPoints || 0) > 1);
}

/** True when the app is running as an installed standalone/fullscreen PWA. */
export function isInstalledApp(win = globalThis.window, nav = globalThis.navigator) {
  return !!(
    win?.matchMedia?.("(display-mode: standalone), (display-mode: fullscreen)")?.matches ||
    nav?.standalone === true
  );
}

/** True when the Fullscreen API can be used (and the device is not Apple touch Safari). */
export function fullscreenSupported(doc = globalThis.document, nav = globalThis.navigator) {
  return !!(doc?.fullscreenEnabled || doc?.webkitFullscreenEnabled) && !isAppleTouch(nav);
}

/** True when an element is currently full screen. */
export function fullscreenActive(doc = globalThis.document) {
  return !!(doc?.fullscreenElement || doc?.webkitFullscreenElement);
}

/**
 * Wires one or more toggle buttons and document fullscreenchange events.
 * Returns { active, supported, toggle, sync }.
 */
export function createFullscreen({ button, buttons, onNotify, onChange } = {}) {
  const doc = globalThis.document;
  const nav = globalThis.navigator;
  const list = (buttons || [button]).filter(Boolean);

  function sync() {
    const on = fullscreenActive(doc);
    const hidden = !fullscreenSupported(doc, nav) && (isInstalledApp(globalThis.window, nav) || !isAppleTouch(nav));
    const label = on ? "Leave full screen" : "Full screen";
    for (const el of list) {
      el.hidden = hidden;
      el.replaceChildren(icon(on ? "collapse" : "expand"));
      el.title = label + " (Ctrl/⌘ Alt F)";
      el.setAttribute("aria-label", label);
      el.setAttribute("aria-pressed", String(on));
    }
  }

  async function toggle() {
    if (!fullscreenSupported(doc, nav)) {
      const ipad = isAppleTouch(nav) && !/iPhone|iPod/.test(nav?.userAgent || "");
      onNotify?.(
        isInstalledApp(globalThis.window, nav)
          ? "rumb is already using the whole screen this device allows."
          : `${
              ipad
                ? "Safari on iPad leaves full screen as soon as you type, so rumb does not use it."
                : "Safari on iPhone cannot show pages full screen."
            } Instead choose Share › Add to Home Screen: rumb then opens on its own, without Safari’s bars.`,
        { ms: 9000 },
      );
      return;
    }
    const root = doc.documentElement;
    try {
      if (fullscreenActive(doc)) await (doc.exitFullscreen || doc.webkitExitFullscreen).call(doc);
      else await (root.requestFullscreen || root.webkitRequestFullscreen).call(root, { navigationUI: "hide" });
      sync();
    } catch (error) {
      onNotify?.("Full screen is not available here (" + error.message + ").", { error: true });
    }
  }

  for (const name of ["fullscreenchange", "webkitfullscreenchange"]) {
    doc?.addEventListener(name, () => {
      sync();
      onChange?.(fullscreenActive(doc));
    });
  }
  sync();

  return {
    get active() {
      return fullscreenActive(doc);
    },
    get supported() {
      return fullscreenSupported(doc, nav);
    },
    toggle,
    sync,
  };
}
