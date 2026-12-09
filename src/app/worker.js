import {
  demFromU16, slopeDegrees, planVia, nearestWalkable, analysePolyline, GRADE_LIMIT,
} from '../core/index.js';

let dem = null;
let slopes = null;
const SNAP_RADIUS_CELLS = 40;

function effectiveLimit(limitDeg, objective) {
  const cap = (Math.atan(GRADE_LIMIT) * 180) / Math.PI;
  return objective === 'effort' ? Math.min(limitDeg, cap) : limitDeg;
}

/** Snap every requested point onto walkable ground; returns null + reason if impossible. */
function snapAll(points, limit) {
  const out = [];
  for (let i = 0; i < points.length; i++) {
    const cell = nearestWalkable(dem, slopes, points[i][0], points[i][1], limit, SNAP_RADIUS_CELLS);
    if (!cell) return { reason: `No ground under ${limit.toFixed(0)}° within ${SNAP_RADIUS_CELLS} m of point ${i + 1}.` };
    out.push(cell);
  }
  return { points: out };
}

function planThrough(points, limit, objective) {
  const legs = planVia(dem, points, { maxSlopeDeg: limit, objective, slopes });
  const bad = legs.find((l) => !l.path);
  if (bad || legs.length < points.length - 1) {
    return { ok: false, reason: bad ? bad.reason : 'no route' };
  }
  const path = [];
  legs.forEach((l, i) => path.push(...(i === 0 ? l.path : l.path.slice(1))));
  return {
    ok: true,
    path,
    cost: legs.reduce((s, l) => s + l.cost, 0),
    expanded: legs.reduce((s, l) => s + l.expanded, 0),
    limit: legs[0].effectiveMaxSlopeDeg,
  };
}

function plan(m) {
  const limit = effectiveLimit(m.limit, m.objective);
  const snapped = snapAll(m.points, limit);
  if (!snapped.points) return { ok: false, reason: snapped.reason };
  const pts = snapped.points;

  const t0 = performance.now();
  const r = planThrough(pts, limit, m.objective);
  if (!r.ok) {
    const noRoute = /no route/.test(r.reason);
    return {
      ok: false, snapped: pts,
      reason: noRoute
        ? `No route exists at a ${limit.toFixed(0)}° limit. Raise the limit or move a point.`
        : r.reason,
    };
  }
  const opts = { slopes, maxSlopeDeg: limit };
  const stats = analysePolyline(dem, r.path, opts);
  const straight = analysePolyline(dem, pts, opts);
  return {
    ok: true, snapped: pts, path: r.path, stats, straight,
    limit, expanded: r.expanded, ms: performance.now() - t0,
  };
}

/** Return trip (goal back to start); computed after the outbound result has been sent. */
function planReturn(m, snapped, limit) {
  const back = planThrough([...snapped].reverse(), limit, m.objective);
  return back.ok ? analysePolyline(dem, back.path, { slopes, maxSlopeDeg: limit }) : null;
}

function sweep(m) {
  const rows = [];
  for (const L of m.limits) {
    const limit = effectiveLimit(L, m.objective);
    const snapped = snapAll(m.points, limit);
    let row = { limit: L, ok: false };
    if (snapped.points) {
      const r = planThrough(snapped.points, limit, m.objective);
      if (r.ok) {
        const opts = { slopes, maxSlopeDeg: limit };
        const st = analysePolyline(dem, r.path, opts);
        const straight = analysePolyline(dem, snapped.points, opts);
        row = {
          limit: L, ok: true, surfaceM: st.surfaceM, ascentM: st.ascentM,
          detourPct: (st.surfaceM / straight.surfaceM - 1) * 100,
          effortVsFlat: st.effortVsFlat, straightOverLimit: straight.fractionOverLimit,
        };
      }
    }
    rows.push(row);
    postMessage({ type: 'sweep:row', id: m.id, row });
  }
  postMessage({ type: 'sweep:done', id: m.id, rows });
}

self.onmessage = (e) => {
  const m = e.data;
  try {
    if (m.type === 'init') {
      dem = demFromU16(m.buffer, m.meta);
      slopes = slopeDegrees(dem);
      postMessage({ type: 'ready' });
    } else if (m.type === 'plan') {
      const result = plan(m);
      postMessage({ type: 'plan:done', id: m.id, result });
      if (result.ok) postMessage({ type: 'plan:return', id: m.id, ret: planReturn(m, result.snapped, result.limit) });
    } else if (m.type === 'sweep') {
      sweep(m);
    }
  } catch (err) {
    postMessage({ type: 'error', id: m.id, message: String(err && err.message ? err.message : err) });
  }
};
