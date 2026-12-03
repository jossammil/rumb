// Hexagon bins for point layers, drawn by deck.gl (map/deck.js) as flat
// hexagons or 3D columns. Points fall into pointy-top hexagons laid out in
// Web Mercator metres, so neighbours share edges exactly on the map; the
// size is set in miles on the ground at the points' middle latitude. Pure.

const R = 6378137; // Web Mercator's sphere, metres
const METERS_PER_MILE = 1609.344;
const RAD = Math.PI / 180;
const SQRT3 = Math.sqrt(3);

const project = ([lon, lat]) => [R * lon * RAD, R * Math.log(Math.tan(Math.PI / 4 + (lat * RAD) / 2))];
const unproject = ([x, y]) => [x / R / RAD, (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) / RAD];

/** Hexagon sizes Properties ▸ Symbology offers, in miles (center to corner). */
export const HEX_MILES = { min: 0.5, max: 50, default: 5 };

/** Rounds fractional axial coordinates to the hexagon that holds them. */
function roundAxial(q, r) {
  const s = -q - r;
  let rq = Math.round(q),
    rr = Math.round(r);
  const rs = Math.round(s);
  const dq = Math.abs(rq - q),
    dr = Math.abs(rr - r),
    ds = Math.abs(rs - s);
  if (dq > dr && dq > ds) rq = -rr - rs;
  else if (dr > ds) rr = -rq - rs;
  return [rq + 0, rr + 0];
}

/**
 * Bins points ({ id, position: [lon, lat] }) into hexagons `miles` across
 * from center to corner. Returns { size (Mercator metres), bins: [{ key,
 * center, polygon (closed ring of [lon, lat]), count, ids }] }, the bins in
 * key order so results are stable. `latitude` fixes the size's latitude;
 * by default it is the points' middle latitude.
 */
export function hexbin(points, miles = HEX_MILES.default, { latitude } = {}) {
  const valid = points.filter((p) => Number.isFinite(p.position?.[0]) && Number.isFinite(p.position?.[1]));
  if (!valid.length) return { size: 0, bins: [] };
  let lat = latitude;
  if (!Number.isFinite(lat)) {
    let lo = Infinity,
      hi = -Infinity;
    for (const p of valid) {
      lo = Math.min(lo, p.position[1]);
      hi = Math.max(hi, p.position[1]);
    }
    lat = (lo + hi) / 2;
  }
  const size = (Math.max(0.01, miles) * METERS_PER_MILE) / Math.cos(Math.min(85, Math.abs(lat)) * RAD);
  const byKey = new Map();
  for (const p of valid) {
    const [x, y] = project(p.position);
    const [q, r] = roundAxial(((SQRT3 / 3) * x - y / 3) / size, ((2 / 3) * y) / size);
    const key = q + "," + r;
    let bin = byKey.get(key);
    if (!bin) byKey.set(key, (bin = { key, q, r, count: 0, ids: [] }));
    bin.count++;
    bin.ids.push(p.id);
  }
  const bins = [...byKey.values()]
    .sort((a, b) => a.r - b.r || a.q - b.q)
    .map(({ key, q, r, count, ids }) => {
      const cx = size * SQRT3 * (q + r / 2),
        cy = size * 1.5 * r;
      const polygon = [];
      for (let i = 0; i <= 6; i++) {
        const a = (60 * (i % 6) - 30) * RAD;
        polygon.push(unproject([cx + size * Math.cos(a), cy + size * Math.sin(a)]));
      }
      return { key, center: unproject([cx, cy]), polygon, count, ids };
    });
  return { size, bins };
}

/** "#rrggbb" as [r, g, b] (deck.gl's colors). */
export function rgb(hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(String(hex || ""));
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [128, 128, 128];
}
