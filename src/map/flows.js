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

/** Above this many area–facility pairs, access links show each area's nearest facility only. */
export const MAX_ACCESS_PAIRS = 50000;

/**
 * Access links from areas (demand positions) to the facilities they reach
 * (supply positions), from accessMeasures' { pairs, nearestIndex }: one arc
 * per pair inside the catchment, wider for a larger decay weight. Past `max`
 * pairs, each area's nearest facility only. Returns { links, pairs, nearestOnly }.
 */
export function accessLinks({ pairs, nearestIndex }, demand, supply, { color = [128, 128, 128], targetColor, max = MAX_ACCESS_PAIRS, nearestOnly = false } = {}) {
  const count = pairs.length / 3;
  const links = [];
  const add = (i, j, g) => {
    if (demand[i] && supply[j]) links.push({ source: demand[i], target: supply[j], color, targetColor, width: 0.4 + 2.6 * g, weight: g });
  };
  const slim = nearestOnly || count > max;
  if (!slim) for (let k = 0; k < pairs.length; k += 3) add(pairs[k], pairs[k + 1], pairs[k + 2]);
  else nearestIndex.forEach((j, i) => j >= 0 && add(i, j, 1));
  return { links, pairs: count, nearestOnly: slim };
}

/** Calmer access-link opacity at low (state) zoom, firmer when zoomed in. */
export function accessLinkOpacity(zoom, nearestOnly = false) {
  const z = Number.isFinite(zoom) ? zoom : 7;
  const t = Math.max(0, Math.min(1, (z - 6) / 4));
  const lo = nearestOnly ? 0.45 : 0.26;
  const hi = nearestOnly ? 0.75 : 0.7;
  return +(lo + (hi - lo) * t).toFixed(2);
}

/** Most rows of an origin–destination table read into flows. */
export const MAX_FLOWS = 10000;

// Ids as a table may hold them: "28049010100", 28049010100 or "01001" read as 1001.
const numericKey = (v) => {
  const s = String(v).trim();
  return /^\d+(\.0+)?$/.test(s) ? "#" + s.split(".")[0].replace(/^0+(?=\d)/, "") : null;
};

/** A lookup from the ids a table may hold to a layer's ids, forgiving leading zeros and numbers read as numbers. */
export function idLookup(ids) {
  const map = new Map();
  for (const id of ids) {
    map.set(String(id), String(id));
    const n = numericKey(id);
    if (n && !map.has(n)) map.set(n, String(id));
  }
  return (v) => (v == null || v === "" ? null : (map.get(String(v).trim()) ?? map.get(numericKey(v)) ?? null));
}

const RADIUS_MILES = 3958.7613;
/** Great-circle miles between two [lon, lat] positions. */
export function miles(a, b) {
  const rad = Math.PI / 180,
    dLat = (b[1] - a[1]) * rad,
    dLon = (b[0] - a[0]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * RADIUS_MILES * Math.asin(Math.min(1, Math.sqrt(h)));
}

const lonLat = (lon, lat) => {
  const x = Number(lon),
    y = Number(lat);
  return lon != null && lat != null && lon !== "" && lat !== "" && Number.isFinite(x) && Number.isFinite(y) && Math.abs(x) <= 180 && Math.abs(y) <= 90 ? [x, y] : null;
};

/**
 * Flow lines from an origin–destination table's rows (objects by column).
 * `spec.mode` "areas": `from` and `to` columns hold area ids, placed by
 * `positionOf(id)` → [lon, lat] (or null), ids matched by `lookup`; "points":
 * `fromLon`, `fromLat`, `toLon`, `toLat` columns. An optional `value` column
 * is kept as a number. Returns { features (LineStrings with origin,
 * destination, name, miles and the value), unplaced, same }: rows whose ends
 * could not be placed, and rows from a place to itself, which are left out.
 */
export function odFeatures(rows, spec, { lookup = (v) => (v == null ? null : String(v)), positionOf = () => null } = {}) {
  const features = [];
  let unplaced = 0,
    same = 0;
  for (const row of rows) {
    let a, b, from, to;
    if (spec.mode === "points") {
      a = lonLat(row[spec.fromLon], row[spec.fromLat]);
      b = lonLat(row[spec.toLon], row[spec.toLat]);
      from = a && a.map((v) => +v.toFixed(5)).join(", ");
      to = b && b.map((v) => +v.toFixed(5)).join(", ");
    } else {
      from = lookup(row[spec.from]);
      to = lookup(row[spec.to]);
      a = from == null ? null : positionOf(from);
      b = to == null ? null : positionOf(to);
    }
    if (!a || !b) {
      unplaced++;
      continue;
    }
    if (from === to || (a[0] === b[0] && a[1] === b[1])) {
      same++;
      continue;
    }
    const id = "f" + features.length;
    const properties = { flow: id, name: from + " → " + to, origin: from, destination: to, miles: +miles(a, b).toFixed(2) };
    if (spec.value) {
      const v = Number(row[spec.value]);
      properties[spec.value] = row[spec.value] == null || row[spec.value] === "" || !Number.isFinite(v) ? null : v;
    }
    features.push({ type: "Feature", id, properties, geometry: { type: "LineString", coordinates: [a, b] } });
  }
  return { features, unplaced, same };
}
