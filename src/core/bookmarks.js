// Spatial bookmarks: named views of the map, saved with the project
// (state.bookmarks). A view is { center: [lon, lat], zoom, bearing, pitch }.
// Pure: tests/bookmarks.test.js.

const MAX = 100;
const finite = (v) => typeof v === "number" && Number.isFinite(v);

/** A valid view from anything, or null. */
function view(raw) {
  const c = raw?.center;
  if (!Array.isArray(c) || !finite(c[0]) || !finite(c[1]) || Math.abs(c[1]) > 90 || !finite(raw.zoom)) return null;
  return {
    center: [Number(c[0].toFixed(6)), Number(c[1].toFixed(6))],
    zoom: Number(Math.min(24, Math.max(0, raw.zoom)).toFixed(3)),
    bearing: finite(raw.bearing) ? Number(raw.bearing.toFixed(1)) : 0,
    pitch: finite(raw.pitch) ? Number(Math.min(85, Math.max(0, raw.pitch)).toFixed(1)) : 0,
  };
}

/** Keeps the well-formed bookmarks of a saved list, with unique ids. */
export function normalizeBookmarks(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set(),
    out = [];
  for (const b of raw) {
    const v = view(b);
    const id = typeof b?.id === "string" && b.id ? b.id : null;
    if (!v || !id || seen.has(id)) continue;
    seen.add(id);
    const name = typeof b.name === "string" && b.name.trim() ? b.name.trim().slice(0, 80) : "Bookmark";
    out.push({ id, name, ...v });
    if (out.length === MAX) break;
  }
  return out;
}

/** "Bookmark n", one past the highest such name in the list. */
export function nextName(list) {
  const n = Math.max(0, ...list.map((b) => Number(/^Bookmark (\d+)$/.exec(b.name)?.[1] || 0)));
  return "Bookmark " + (n + 1);
}

/** The list with the view added at the end (as "Bookmark n" unless named). */
export function addBookmark(list, camera, name) {
  const v = view(camera);
  if (!v) throw new Error("That view cannot be bookmarked.");
  if (list.length >= MAX) throw new Error("A project keeps up to " + MAX + " bookmarks.");
  const ids = new Set(list.map((b) => b.id));
  let i = list.length + 1;
  while (ids.has("b" + i)) i++;
  return [...list, { id: "b" + i, name: (name || "").trim().slice(0, 80) || nextName(list), ...v }];
}

export const renameBookmark = (list, id, name) =>
  list.map((b) => (b.id === id && name.trim() ? { ...b, name: name.trim().slice(0, 80) } : b));

export const removeBookmark = (list, id) => list.filter((b) => b.id !== id);
