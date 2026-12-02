// The synthetic inputs of the statistics benchmarks (benchmark-stats.mjs in
// Node, benchmark-gpu.mjs in a browser): 9,129 areas, the size of
// California's tracts, the same on every run. Uniform random points in a
// 1,000 × 1,200 km box with populations of 1,000–8,000 and cases at about
// 1%, and a 51 × 179 lattice with queen neighbors.
import { randomGenerator } from "../src/stats/random.js";

export const N = 9129,
  COLUMNS = 179,
  ROWS = 51;

/** The synthetic inputs, the same on every run. */
export function inputs() {
  const random = randomGenerator(20261123);
  const xy = Array.from({ length: N }, () => [random() * 1e6, random() * 1.2e6]);
  const population = xy.map(() => 1000 + Math.round(random() * 7000));
  const cases = population.map((p) => Math.round(p * 0.01 * (0.5 + random())));
  const ids = xy.map((_, i) => "a" + String(i).padStart(5, "0"));
  // The lattice cell of area i: row ⌊i / 179⌋, column i mod 179.
  const queen = ids.map((_, i) => {
    const r = Math.floor(i / COLUMNS),
      c = i % COLUMNS,
      out = [];
    for (let dr = -1; dr <= 1; dr++)
      for (let dc = -1; dc <= 1; dc++) {
        const rr = r + dr,
          cc = c + dc;
        if ((dr || dc) && rr >= 0 && rr < ROWS && cc >= 0 && cc < COLUMNS) out.push(rr * COLUMNS + cc);
      }
    return out;
  });
  // A smooth surface plus noise, so the models find dependence.
  const x1 = ids.map((_, i) => Math.sin(i / 400) + random()),
    x2 = ids.map(() => random() * 10);
  const y = ids.map((_, i) => 2 + x1[i] - 0.2 * x2[i] + Math.cos((i % COLUMNS) / 20) + random());
  return { xy, population, cases, ids, queen, x1, x2, y };
}

export const byId = (ids, values) => Object.fromEntries(ids.map((id, i) => [id, values[i]]));
export const graph = (ids, rows) => Object.fromEntries(ids.map((id, i) => [id, rows[i].map((j) => ids[j])]));

