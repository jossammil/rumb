// Map scale as 1:N for the status bar: from MapLibre's zoom (512-pixel
// tiles in Web Mercator) at a latitude, and back, taking a CSS pixel as
// 1/96 inch the way print layouts do. Pure: tests/scale.test.js.

const EARTH = 2 * Math.PI * 6378137;
const METRES_PER_PIXEL = 0.0254 / 96;

/** The scale denominator N (1:N) at a zoom and latitude. */
export function scaleAt(zoom, lat) {
  const metres = (EARTH * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** zoom);
  return metres / METRES_PER_PIXEL;
}

/** The zoom that shows 1:N at a latitude. */
export function zoomForScale(denominator, lat) {
  return Math.log2((EARTH * Math.cos((lat * Math.PI) / 180)) / (512 * denominator * METRES_PER_PIXEL));
}

/** N rounded to three significant figures, with thousands separators: 2,350,000. */
export function formatScale(denominator) {
  if (!Number.isFinite(denominator) || denominator <= 0) return "—";
  const digits = Math.floor(Math.log10(denominator)) + 1;
  const step = 10 ** Math.max(0, digits - 3);
  return (Math.round(denominator / step) * step).toLocaleString("en-US");
}

/** Reads a typed scale: "1:24000", "24,000", "24k", "1:1.5m". Null when it is not one. */
export function parseScale(text) {
  const m = String(text)
    .trim()
    .toLowerCase()
    .replace(/^1\s*:\s*/, "")
    .replace(/[,\s_]/g, "")
    .match(/^(\d+(?:\.\d+)?)(k|m)?$/);
  if (!m) return null;
  const n = Number(m[1]) * (m[2] === "k" ? 1e3 : m[2] === "m" ? 1e6 : 1);
  return n >= 1 ? n : null;
}
