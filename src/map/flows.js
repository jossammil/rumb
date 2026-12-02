// Lines and arcs between places, drawn by deck.gl (map/deck.js): the links of
// a spatial weights graph, access links from demand to providers, and
// origin–destination tables. Each becomes arc data, { source, target, color,
// width, … } with positions as [lon, lat]. Pure.

/** Most links drawn at once; past it the rest are left out and the note says so. */
export const MAX_LINKS = 200000;

/**
 * Links of a neighbor graph ({ id: [neighbor ids] }) between `positions`
 * ({ id: [lon, lat] }): one per pair that names each other, and one for a
 * one-way pair (k nearest neighbors). Returns { links, pairs, truncated }.
 */
export function neighborLinks(neighbors, positions, { color = [128, 128, 128], max = MAX_LINKS } = {}) {
  const sets = new Map(Object.entries(neighbors).map(([id, list]) => [id, new Set(list.map(String))]));
  const links = [];
  let pairs = 0;
  for (const [id, set] of sets) {
    const a = positions[id];
    for (const j of set) {
      if (j === id) continue;
      // A mutual pair is drawn from its lower id only.
      if (sets.get(j)?.has(id) && j < id) continue;
      const b = positions[j];
      if (!a || !b) continue;
      pairs++;
      if (links.length < max) links.push({ source: a, target: b, color, from: id, to: j });
    }
  }
  return { links, pairs, truncated: pairs > links.length };
}
