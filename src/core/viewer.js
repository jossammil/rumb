// The viewer: rumb with only the map, its title, legend, a list of layers and
// popups, for a link or an <iframe> (Project ▸ Publish). It is the app itself
// in a plainer frame, opened with ?viewer=1, so a shared map looks the same
// as it does in rumb. Pure: tests/viewer.test.js.

/** The viewer's options from a page's query, or null when the page is not a viewer. */
export function viewerOptions(search) {
  const q = new URLSearchParams(search);
  if (!q.has("viewer") || q.get("viewer") === "0") return null;
  const off = (key) => q.get(key) === "0";
  return { legend: !off("legend"), layers: !off("layers") };
}

/**
 * A viewer link for a share text (core/share.js encodeShare), from the app's
 * address: the same page with ?viewer=1, the options that differ from the
 * default, and ?r= when `region` or the page names one.
 */
export function viewerUrl(href, text, { legend = true, layers = true, region } = {}) {
  const url = new URL(href);
  const q = new URLSearchParams();
  const r = region || url.searchParams.get("r");
  if (r) q.set("r", r);
  q.set("viewer", "1");
  if (!legend) q.set("legend", "0");
  if (!layers) q.set("layers", "0");
  return `${url.origin}${url.pathname}?${q}#state=${text}`;
}

/** The app's own address for a viewer page: the same map with the workstation around it. */
export function appUrl(href) {
  const url = new URL(href);
  for (const key of ["viewer", "legend", "layers"]) url.searchParams.delete(key);
  return url.toString();
}

const escapeAttr = (text) => String(text).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Bounds for an embedded map's size in CSS pixels. */
export const EMBED_SIZE = { min: 200, max: 4000 };
const size = (v, fallback) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(EMBED_SIZE.max, Math.max(EMBED_SIZE.min, n)) : fallback;
};

/** The HTML to put a viewer link in another page. */
export function embedCode(url, { width = 800, height = 600, title = "Map" } = {}) {
  return (
    `<iframe src="${escapeAttr(url)}" width="${size(width, 800)}" height="${size(height, 600)}" ` +
    `title="${escapeAttr(title || "Map")}" style="border:0" loading="lazy" allow="fullscreen; geolocation"></iframe>`
  );
}

/** Commands the viewer keeps from the keyboard: moving around the map and full screen. */
export const VIEWER_COMMANDS = new Set(["zoom-in", "zoom-out", "fit", "fullscreen"]);
