import { walkingCost, GRADE_LIMIT } from './effort.js';

/**
 * Route metrics, computed independently of the planner: the polyline is
 * resampled every half grid cell over the bilinear surface, so the numbers do
 * not depend on the planner's move model. Tests compare the two.
 *
 * @typedef {Object} PathStats
 * @property {number} horizontalM        plan-view length
 * @property {number} surfaceM           length along the terrain surface
 * @property {number} ascentM            sum of positive elevation change
 * @property {number} descentM           sum of negative elevation change (positive number)
 * @property {number} maxGradeDeg        steepest sampled gradient, any direction
 * @property {number} meanGradeDeg       surface-length-weighted mean of |gradient|
 * @property {number} p95GradeDeg        95th percentile of |gradient| by length
 * @property {number} effortJPerKg       integrated walking cost, J per kg of walker
 * @property {number} effortVsFlat       effort / (cost of the same horizontal distance on level ground)
 * @property {number} fractionOverLimit  share of length on terrain steeper than limit (local slope)
 * @property {boolean} outsideModelRange true if any gradient exceeded the +-0.45 effort model range
 * @property {{d:number[], z:number[], x:number[], y:number[]}} profile  per sample: cumulative surface
 *           distance (m), elevation (m) and grid position (fractional col, row)
 */

const STEP_CELLS = 0.5;

/**
 * @param {import('./dem.js').Dem} dem
 * @param {[number, number][]} vertices  polyline in grid coordinates (may be fractional)
 * @param {{slopes?: Float32Array, maxSlopeDeg?: number}} [opts]
 * @returns {PathStats}
 */
export function analysePolyline(dem, vertices, opts = {}) {
  const { cellM, n } = dem;
  const toDeg = 180 / Math.PI;
  let horiz = 0, surf = 0, up = 0, down = 0, effort = 0, over = 0, maxG = 0;
  let outside = false;
  const gradeSamples = []; // [|grade rad|, length]
  const profile = { d: [0], z: [dem.sample(vertices[0][0], vertices[0][1])], x: [vertices[0][0]], y: [vertices[0][1]] };

  for (let s = 0; s + 1 < vertices.length; s++) {
    const [x0, y0] = vertices[s], [x1, y1] = vertices[s + 1];
    const lenCells = Math.hypot(x1 - x0, y1 - y0);
    if (lenCells === 0) continue;
    const steps = Math.max(1, Math.ceil(lenCells / STEP_CELLS));
    const dh = (lenCells * cellM) / steps;
    let zPrev = profile.z[profile.z.length - 1];

    for (let k = 1; k <= steps; k++) {
      const t = k / steps;
      const x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t;
      const z = dem.sample(x, y);
      const dz = z - zPrev;
      const grade = dz / dh;
      const L = dh * Math.sqrt(1 + grade * grade);
      horiz += dh;
      surf += L;
      if (dz > 0) up += dz; else down -= dz;
      if (Math.abs(grade) > GRADE_LIMIT) outside = true;
      const g = Math.max(-GRADE_LIMIT, Math.min(GRADE_LIMIT, grade));
      effort += L * walkingCost(g);
      const a = Math.atan(Math.abs(grade));
      maxG = Math.max(maxG, a);
      gradeSamples.push([a, L]);
      if (opts.slopes && opts.maxSlopeDeg != null) {
        const c = Math.min(n - 1, Math.max(0, Math.round(x)));
        const r = Math.min(n - 1, Math.max(0, Math.round(y)));
        if (opts.slopes[r * n + c] > opts.maxSlopeDeg) over += L;
      }
      profile.d.push(profile.d[profile.d.length - 1] + L);
      profile.z.push(z);
      profile.x.push(x);
      profile.y.push(y);
      zPrev = z;
    }
  }

  let weighted = 0;
  for (const [a, L] of gradeSamples) weighted += a * L;
  gradeSamples.sort((p, q) => p[0] - q[0]);
  let acc = 0, p95 = 0;
  for (const [a, L] of gradeSamples) {
    acc += L;
    if (acc >= 0.95 * surf) { p95 = a; break; }
  }

  return {
    horizontalM: horiz,
    surfaceM: surf,
    ascentM: up,
    descentM: down,
    maxGradeDeg: maxG * toDeg,
    meanGradeDeg: surf > 0 ? (weighted / surf) * toDeg : 0,
    p95GradeDeg: p95 * toDeg,
    effortJPerKg: effort,
    effortVsFlat: horiz > 0 ? effort / (walkingCost(0) * horiz) : 0,
    fractionOverLimit: surf > 0 ? over / surf : 0,
    outsideModelRange: outside,
    profile,
  };
}

/** Metrics for the straight line between two cells, for comparison with a planned route. */
export function analyseStraightLine(dem, a, b, opts = {}) {
  return analysePolyline(dem, [a, b], opts);
}
