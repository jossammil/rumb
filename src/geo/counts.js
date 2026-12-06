// Point-in-polygon counts: how many points of a layer fall inside each area,
// on projected display geometry (geo/filter.js indexes). Uses a uniform grid
// index over polygon bounding boxes so large states stay fast. Points on a
// boundary are not counted, as ST_Within leaves them out. Pure.
import { pointInPolygon, parts } from "./spatial.js";

/** Map(area id → count) for projected area and point indexes ({ id, geometry, box }). */
export function countPoints(areas, points) {
  const counts = new Map(areas.map((a) => [a.id, 0]));
  const polys = areas
    .map((a) => ({ id: a.id, box: a.box, rings: parts(a.geometry).filter((p) => p.type === "polygon") }))
    .filter((a) => a.rings.length && a.box);
  if (!polys.length || !points.length) return counts;

  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const a of polys) {
    const b = a.box;
    if (b[0] < minX) minX = b[0];
    if (b[1] < minY) minY = b[1];
    if (b[2] > maxX) maxX = b[2];
    if (b[3] > maxY) maxY = b[3];
  }
  const cols = Math.max(1, Math.min(64, Math.ceil(Math.sqrt(polys.length))));
  const rows = cols;
  const spanX = maxX - minX || 1;
  const spanY = maxY - minY || 1;
  const cellOfX = (x) => Math.max(0, Math.min(cols - 1, Math.floor(((x - minX) / spanX) * cols)));
  const cellOfY = (y) => Math.max(0, Math.min(rows - 1, Math.floor(((y - minY) / spanY) * rows)));
  const grid = Array.from({ length: cols * rows }, () => []);
  for (const a of polys) {
    const x0 = cellOfX(a.box[0]),
      x1 = cellOfX(a.box[2]),
      y0 = cellOfY(a.box[1]),
      y1 = cellOfY(a.box[3]);
    for (let cy = y0; cy <= y1; cy++) {
      const base = cy * cols;
      for (let cx = x0; cx <= x1; cx++) grid[base + cx].push(a);
    }
  }

  for (const p of points) {
    if (!p.point) continue;
    const [x, y] = p.geometry.coordinates;
    if (x < minX || x > maxX || y < minY || y > maxY) continue;
    const candidates = grid[cellOfY(y) * cols + cellOfX(x)];
    for (let i = 0; i < candidates.length; i++) {
      const a = candidates[i];
      const b = a.box;
      if (x < b[0] || x > b[2] || y < b[1] || y > b[3]) continue;
      if (a.rings.some((part) => pointInPolygon([x, y], part.rings))) {
        counts.set(a.id, counts.get(a.id) + 1);
        break;
      }
    }
  }
  return counts;
}
