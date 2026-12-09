import { MinHeap } from './heap.js';
import { slopeDegrees } from './dem.js';
import { walkingCost, minWalkingCost, GRADE_LIMIT } from './effort.js';

/**
 * Route planning on a DEM grid.
 *
 * Moves: the 8 king moves plus the 8 knight moves (16-connectivity). Plain
 * 8-connected grids bend paths toward 45-degree headings and overestimate
 * straight-line distance by up to ~8%; 16-connectivity cuts that to ~2.6%.
 *
 * Cost of a move is the sum over its sub-steps of
 *     surface_length * C(gradient)
 * where C is the Minetti walking cost (objective "effort") or 1 (objective
 * "distance"). A move is forbidden if any sub-step's gradient exceeds the
 * slope limit, or if it enters a cell whose local (Horn) slope exceeds it.
 * Cells with no elevation data have NaN slope and are therefore impassable
 * (all comparisons are written as !(slope <= limit) so NaN is blocked).
 *
 * Cost is admissible and consistent: every move costs at least
 * horizontal_length * min(C), so the heuristic
 *     h(n) = min(C) * euclidean_horizontal_distance(n, goal)
 * never overestimates and A* returns optimal routes for the discrete model.
 */

const MOVES = (() => {
  const list = [];
  const deltas = [
    [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1],
    [2, 1], [2, -1], [-2, 1], [-2, -1], [1, 2], [1, -2], [-1, 2], [-1, -2],
  ];
  for (const [dx, dy] of deltas) {
    const knight = Math.abs(dx) + Math.abs(dy) === 3;
    const move = { dx, dy, len: Math.hypot(dx, dy), knight };
    if (knight) {
      const mx = dx / 2, my = dy / 2;
      move.midA = [Math.floor(mx), Math.floor(my)];
      move.midB = [Math.ceil(mx), Math.ceil(my)];
    }
    list.push(move);
  }
  return list;
})();

/**
 * @typedef {Object} PlanOptions
 * @property {number} [maxSlopeDeg=20]  hard slope limit
 * @property {'effort'|'distance'} [objective='effort']
 * @property {Float32Array} [slopes]    precomputed slopeDegrees(dem)
 * @property {number} [heuristicWeight=1]  0 turns A* into Dijkstra (used by the tests to
 *                                       verify optimality); values above 1 trade optimality for speed
 */

/**
 * Nearest cell (by grid distance) within `radius` whose local slope is within
 * the limit, or null.
 * @returns {[number, number] | null}
 */
export function nearestWalkable(dem, slopes, col, row, maxSlopeDeg, radius = 30) {
  const n = dem.n;
  let best = null, bestD = Infinity;
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      const c = col + dx, r = row + dy;
      if (c < 0 || r < 0 || c >= n || r >= n) continue;
      if (!(slopes[r * n + c] <= maxSlopeDeg)) continue;
      const d = dx * dx + dy * dy;
      if (d < bestD) { bestD = d; best = [c, r]; }
    }
  }
  return best;
}

/**
 * Plan a route between two cells.
 * @param {import('./dem.js').Dem} dem
 * @param {[number, number]} start  [col, row]
 * @param {[number, number]} goal   [col, row]
 * @param {PlanOptions} [opts]
 * @returns {{path: [number, number][] | null, cost: number, expanded: number,
 *            reason?: string, effectiveMaxSlopeDeg: number}}
 */
export function planRoute(dem, start, goal, opts = {}) {
  const objective = opts.objective ?? 'effort';
  const effort = objective === 'effort';
  let limitDeg = opts.maxSlopeDeg ?? 20;
  // The effort model is only valid for gradients up to +-0.45 (about 24.2 deg).
  if (effort) limitDeg = Math.min(limitDeg, Math.atan(GRADE_LIMIT) * 180 / Math.PI);
  const gLimit = Math.tan(limitDeg * Math.PI / 180);

  const { h, n, cellM } = dem;
  const slopes = opts.slopes ?? slopeDegrees(dem);
  const fail = (reason) => ({ path: null, cost: Infinity, expanded: 0, reason, effectiveMaxSlopeDeg: limitDeg });

  const si = start[1] * n + start[0];
  const gi = goal[1] * n + goal[0];
  if (!(slopes[si] <= limitDeg)) return fail('start is on terrain steeper than the limit');
  if (!(slopes[gi] <= limitDeg)) return fail('goal is on terrain steeper than the limit');

  const hMin = effort ? minWalkingCost(Math.min(gLimit, GRADE_LIMIT)) : 1;
  const hw = opts.heuristicWeight ?? 1;
  const heur = (c, r) => hw * hMin * cellM * Math.hypot(c - goal[0], r - goal[1]);

  const G = new Float64Array(n * n).fill(Infinity);
  const from = new Int32Array(n * n).fill(-1);
  const closed = new Uint8Array(n * n);
  const heap = new MinHeap();
  G[si] = 0;
  heap.push(heur(start[0], start[1]), si);
  let expanded = 0;

  while (heap.size) {
    const cur = heap.pop();
    if (closed[cur]) continue;
    closed[cur] = 1;
    expanded++;
    if (cur === gi) break;
    const cx = cur % n, cy = (cur - cx) / n;

    for (let m = 0; m < MOVES.length; m++) {
      const mv = MOVES[m];
      const nx = cx + mv.dx, ny = cy + mv.dy;
      if (nx < 0 || ny < 0 || nx >= n || ny >= n) continue;
      const nj = ny * n + nx;
      if (closed[nj] || !(slopes[nj] <= limitDeg)) continue;

      const dh = mv.len * cellM;
      let moveCost = 0;
      const z0 = h[cur], z1 = h[nj];

      if (!mv.knight) {
        const dz = z1 - z0;
        const grade = dz / dh;
        if (Math.abs(grade) > gLimit) continue;
        const surf = dh * Math.sqrt(1 + grade * grade);
        moveCost = effort ? surf * walkingCost(grade) : surf;
      } else {
        const ax = cx + mv.midA[0], ay = cy + mv.midA[1];
        const bx = cx + mv.midB[0], by = cy + mv.midB[1];
        const ia = ay * n + ax, ib = by * n + bx;
        if (!(slopes[ia] <= limitDeg) || !(slopes[ib] <= limitDeg)) continue;
        const zm = 0.5 * (h[ia] + h[ib]);
        const half = dh / 2;
        const g1 = (zm - z0) / half, g2 = (z1 - zm) / half;
        if (Math.abs(g1) > gLimit || Math.abs(g2) > gLimit) continue;
        const s1 = half * Math.sqrt(1 + g1 * g1), s2 = half * Math.sqrt(1 + g2 * g2);
        moveCost = effort ? s1 * walkingCost(g1) + s2 * walkingCost(g2) : s1 + s2;
      }

      const ng = G[cur] + moveCost;
      if (ng < G[nj]) {
        G[nj] = ng;
        from[nj] = cur;
        heap.push(ng + heur(nx, ny), nj);
      }
    }
  }

  if (!closed[gi]) return { ...fail('no route within the slope limit'), expanded };

  const path = [];
  for (let i = gi; i !== -1; i = from[i]) {
    path.push([i % n, (i / n) | 0]);
    if (i === si) break;
  }
  path.reverse();
  return { path, cost: G[gi], expanded, effectiveMaxSlopeDeg: limitDeg };
}

/**
 * Plan through an ordered list of waypoints; returns one result per leg.
 * Stops at the first leg with no route.
 */
export function planVia(dem, waypoints, opts = {}) {
  const slopes = opts.slopes ?? slopeDegrees(dem);
  const legs = [];
  for (let i = 0; i + 1 < waypoints.length; i++) {
    const leg = planRoute(dem, waypoints[i], waypoints[i + 1], { ...opts, slopes });
    legs.push(leg);
    if (!leg.path) break;
  }
  return legs;
}
