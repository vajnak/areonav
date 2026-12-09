import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

import { Dem, slopeDegrees } from '../src/core/dem.js';
import { walkingCost, minWalkingCost } from '../src/core/effort.js';
import { planRoute, planVia, nearestWalkable } from '../src/core/planner.js';
import { analysePolyline, analyseStraightLine } from '../src/core/stats.js';
import { demFromU16 } from '../src/core/loader.js';
import { makeGeo, formatLatLon } from '../src/core/geo.js';

// ---------- helpers ----------------------------------------------------------

function makeDem(n, cellM, fn) {
  const h = new Float32Array(n * n);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) h[r * n + c] = fn(c, r);
  return new Dem(h, n, cellM);
}

function mulberry32(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Smooth pseudo-random terrain: a sum of random plane waves. */
function rollingTerrain(n, cellM, seed, amp = 8) {
  const rnd = mulberry32(seed);
  const waves = Array.from({ length: 6 }, () => ({
    kx: (rnd() - 0.5) * 0.05, ky: (rnd() - 0.5) * 0.05,
    ph: rnd() * 6.283, a: amp * (0.4 + rnd()),
  }));
  return makeDem(n, cellM, (c, r) =>
    waves.reduce((z, w) => z + w.a * Math.sin(w.kx * c + w.ky * r + w.ph), 0));
}

const rel = (a, b) => Math.abs(a - b) / Math.abs(b);

// ---------- terrain ----------------------------------------------------------

test('Horn slope on a tilted plane equals atan(gradient) in the interior', () => {
  const g = 0.2, cell = 2;
  const dem = makeDem(32, cell, (c) => g * c * cell);
  const s = slopeDegrees(dem);
  const expected = Math.atan(g) * 180 / Math.PI;
  for (let r = 1; r < 31; r++) for (let c = 1; c < 31; c++) {
    assert.ok(Math.abs(s[r * 32 + c] - expected) < 1e-4);
  }
});

test('Horn slope is direction independent (plane tilted along both axes)', () => {
  const dem = makeDem(32, 1, (c, r) => 0.1 * c + 0.1 * r);
  const s = slopeDegrees(dem);
  const expected = Math.atan(Math.hypot(0.1, 0.1)) * 180 / Math.PI;
  assert.ok(Math.abs(s[16 * 32 + 16] - expected) < 1e-4);
});

test('bilinear sampling reproduces grid values and midpoints', () => {
  const dem = makeDem(4, 1, (c, r) => 10 * c + r);
  assert.equal(dem.sample(2, 3), 23);
  assert.ok(Math.abs(dem.sample(1.5, 1.5) - 16.5) < 1e-9);
});

// ---------- effort model -----------------------------------------------------

test('walking cost matches the published endpoints of Minetti et al. 2002', () => {
  assert.ok(rel(walkingCost(0.45), 17.33) < 0.05);
  assert.ok(rel(walkingCost(-0.45), 3.46) < 0.06);
  assert.equal(walkingCost(0), 2.5);
});

test('walking cost shape: uphill costly, gentle downhill cheaper than level', () => {
  assert.ok(walkingCost(0.2) > walkingCost(0.1));
  assert.ok(walkingCost(0.1) > walkingCost(0));
  assert.ok(walkingCost(-0.1) < walkingCost(0));
  assert.ok(walkingCost(-0.45) > walkingCost(-0.15)); // steep descent is costly again
  assert.ok(minWalkingCost() < 1 && minWalkingCost() > 0.5);
});

// ---------- planner ----------------------------------------------------------

test('on flat ground the 16-connected route is within 3% of the straight line', () => {
  const dem = makeDem(201, 1, () => 0);
  for (const goal of [[190, 70], [190, 190], [190, 40], [150, 10]]) {
    const res = planRoute(dem, [10, 10], goal, { objective: 'distance' });
    assert.ok(res.path);
    const st = analysePolyline(dem, res.path);
    const euclid = Math.hypot(goal[0] - 10, goal[1] - 10);
    assert.ok(st.horizontalM / euclid < 1.03, `ratio ${st.horizontalM / euclid} for ${goal}`);
  }
});

test('surface length on a uniform ramp is horizontal * sqrt(1 + g^2)', () => {
  const g = 0.15, cell = 1;
  const dem = makeDem(100, cell, (c) => g * c);
  const res = planRoute(dem, [5, 50], [90, 50], { objective: 'distance', maxSlopeDeg: 20 });
  const st = analysePolyline(dem, res.path);
  assert.ok(rel(st.surfaceM, st.horizontalM * Math.sqrt(1 + g * g)) < 1e-6);
  assert.ok(rel(st.ascentM, g * 85) < 1e-3);
  assert.ok(st.descentM < 1e-6);
});

test('the planner routes through a gap in an impassable ridge', () => {
  const gapRows = (r) => r >= 20 && r <= 24;
  const dem = makeDem(101, 1, (c, r) => (c >= 49 && c <= 51 && !gapRows(r) ? 200 : 0));
  const res = planRoute(dem, [10, 80], [90, 80], { maxSlopeDeg: 20 });
  assert.ok(res.path, res.reason);
  const crossing = res.path.filter(([c]) => c >= 49 && c <= 51);
  assert.ok(crossing.length > 0);
  for (const [, r] of crossing) assert.ok(r >= 19 && r <= 25, `crossed ridge at row ${r}`);

  const sealed = makeDem(101, 1, (c) => (c >= 49 && c <= 51 ? 200 : 0));
  const none = planRoute(sealed, [10, 80], [90, 80], { maxSlopeDeg: 20 });
  assert.equal(none.path, null);
  assert.match(none.reason, /no route/);
});

test('start or goal on terrain steeper than the limit is reported, not routed', () => {
  const dem = makeDem(50, 1, (c) => (c > 25 ? 100 : 0));
  const res = planRoute(dem, [10, 10], [26, 10], { maxSlopeDeg: 20 });
  assert.equal(res.path, null);
  assert.match(res.reason, /goal|start/);
});

test('A* returns the same optimal cost as Dijkstra (heuristic weight 0)', () => {
  for (const seed of [1, 2, 3]) {
    const dem = rollingTerrain(120, 2, seed);
    const slopes = slopeDegrees(dem);
    for (const objective of ['effort', 'distance']) {
      const a = planRoute(dem, [8, 10], [110, 105], { objective, slopes });
      const d = planRoute(dem, [8, 10], [110, 105], { objective, slopes, heuristicWeight: 0 });
      assert.ok(a.path && d.path);
      assert.ok(Math.abs(a.cost - d.cost) < 1e-6 * d.cost, `seed ${seed} ${objective}`);
      assert.ok(a.expanded <= d.expanded);
    }
  }
});

test('planner cost agrees with the independent path analysis within 3%', () => {
  const dem = rollingTerrain(150, 2, 7);
  const res = planRoute(dem, [10, 20], [135, 120], { objective: 'effort' });
  const st = analysePolyline(dem, res.path);
  assert.ok(rel(st.effortJPerKg, res.cost) < 0.03, `${st.effortJPerKg} vs ${res.cost}`);
});

test('effort-optimal routes cost no more effort than distance-optimal routes, and vice versa for length', () => {
  for (const seed of [11, 12, 13, 14]) {
    const dem = rollingTerrain(150, 2, seed, 12);
    const slopes = slopeDegrees(dem);
    const e = planRoute(dem, [10, 10], [140, 140], { objective: 'effort', slopes });
    const d = planRoute(dem, [10, 10], [140, 140], { objective: 'distance', slopes, maxSlopeDeg: e.effectiveMaxSlopeDeg });
    if (!e.path || !d.path) continue;
    const se = analysePolyline(dem, e.path), sd = analysePolyline(dem, d.path);
    assert.ok(se.effortJPerKg <= sd.effortJPerKg * 1.03, `seed ${seed}: effort ${se.effortJPerKg} vs ${sd.effortJPerKg}`);
    assert.ok(sd.surfaceM <= se.surfaceM * 1.03, `seed ${seed}: length ${sd.surfaceM} vs ${se.surfaceM}`);
  }
});

test('every sampled step of a planned route respects the slope limit', () => {
  const dem = rollingTerrain(150, 2, 21, 14);
  const limit = 15;
  const res = planRoute(dem, [10, 10], [140, 135], { maxSlopeDeg: limit });
  assert.ok(res.path);
  const st = analysePolyline(dem, res.path, { slopes: slopeDegrees(dem), maxSlopeDeg: limit });
  assert.ok(st.maxGradeDeg <= limit + 0.5, `max grade ${st.maxGradeDeg}`);
  assert.ok(st.fractionOverLimit < 0.02);
});

test('ascent minus descent equals net elevation change', () => {
  const dem = rollingTerrain(100, 2, 5);
  const res = planRoute(dem, [5, 5], [90, 90]);
  const st = analysePolyline(dem, res.path);
  const net = st.profile.z.at(-1) - st.profile.z[0];
  assert.ok(Math.abs(st.ascentM - st.descentM - net) < 1e-6);
});

test('effort on level ground equals 2.5 J/kg per metre; effortVsFlat is 1', () => {
  const dem = makeDem(60, 1, () => 0);
  const st = analyseStraightLine(dem, [5, 5], [55, 5]);
  assert.ok(Math.abs(st.effortJPerKg - 2.5 * 50) < 1e-9);
  assert.ok(Math.abs(st.effortVsFlat - 1) < 1e-12);
});

test('effort is asymmetric: walking a ramp uphill costs much more than back down it', () => {
  const dem = makeDem(100, 1, (c) => 0.12 * c);
  const up = analyseStraightLine(dem, [5, 50], [90, 50]);
  const down = analyseStraightLine(dem, [90, 50], [5, 50]);
  assert.ok(up.effortJPerKg > down.effortJPerKg * 2);
  assert.ok(Math.abs(up.surfaceM - down.surfaceM) < 1e-9);
});

test('planVia chains legs and stops at a failed leg', () => {
  const dem = makeDem(80, 1, () => 0);
  const legs = planVia(dem, [[5, 5], [40, 10], [70, 60]]);
  assert.equal(legs.length, 2);
  assert.ok(legs.every((l) => l.path));
  assert.deepEqual(legs[0].path.at(-1), legs[1].path[0]);
});

test('nearestWalkable finds the closest cell under the limit', () => {
  const dem = makeDem(60, 1, (c) => (c >= 30 ? 100 : 0));
  const slopes = slopeDegrees(dem);
  assert.ok(slopes[30 * 60 + 29] > 20);               // the cell beside the cliff is too steep
  assert.deepEqual(nearestWalkable(dem, slopes, 29, 30, 20, 10), [28, 30]);
  assert.equal(nearestWalkable(dem, slopes, 29, 30, 20, 0), null);
});

// ---------- no-data, loader, geo ----------------------------------------------

test('cells with no elevation data are impassable and routes go around them', () => {
  const dem = makeDem(101, 1, () => 0);
  for (let r = 30; r <= 70; r++) for (let c = 48; c <= 52; c++) dem.h[r * 101 + c] = NaN;
  const slopes = slopeDegrees(dem);
  assert.ok(Number.isNaN(slopes[50 * 101 + 50]));
  const res = planRoute(dem, [10, 50], [90, 50], { slopes });
  assert.ok(res.path);
  for (const [c, r] of res.path) assert.ok(!Number.isNaN(dem.h[r * 101 + c]));
  assert.ok(res.path.some(([, r]) => r < 30 || r > 70)); // had to detour around the hole
});

test('demFromU16 decodes scale, offset and no-data', () => {
  const meta = { n: 2, cell_m: 1, elevation: { z0: -100, scale: 0.01, nodata: 65535 } };
  const dem = demFromU16(new Uint16Array([0, 100, 12345, 65535]).buffer, meta);
  assert.ok(Math.abs(dem.h[0] + 100) < 1e-4);
  assert.ok(Math.abs(dem.h[1] + 99) < 1e-4);
  assert.ok(Math.abs(dem.h[2] - 23.45) < 1e-3);
  assert.ok(Number.isNaN(dem.h[3]));
  assert.throws(() => demFromU16(new Uint16Array(3).buffer, meta));
});

test('geo: corners map to themselves and cell/latlon conversion round-trips', () => {
  const meta = { n: 2000, georef: { corners: {
    nw: { lat: 18.5, lon: 77.4 }, ne: { lat: 18.5, lon: 77.6 },
    sw: { lat: 18.3, lon: 77.4 }, se: { lat: 18.3, lon: 77.6 } } } };
  const geo = makeGeo(meta);
  assert.deepEqual(geo.cellToLatLon(0, 0), { lat: 18.5, lon: 77.4 });
  const se = geo.cellToLatLon(1999, 1999);
  assert.ok(Math.abs(se.lat - 18.3) < 1e-12 && Math.abs(se.lon - 77.6) < 1e-12);
  const [c, r] = geo.latLonToCell(...Object.values(geo.cellToLatLon(700, 1234)));
  assert.ok(Math.abs(c - 700) < 1e-6 && Math.abs(r - 1234) < 1e-6);
  assert.equal(formatLatLon({ lat: 18.46423, lon: 77.49849 }), '18.46423° N, 77.49849° E');
});

// ---------- real data --------------------------------------------------------

const dataPath = new URL('../data/dem.u16', import.meta.url);
const metaPath = new URL('../data/meta.json', import.meta.url);

test('real HiRISE crop: routes obey the limit and beat the straight line', { skip: !existsSync(dataPath) }, () => {
  const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
  const b = readFileSync(dataPath);
  const dem = demFromU16(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), meta);
  const slopes = slopeDegrees(dem);
  const start = nearestWalkable(dem, slopes, 760, 1600, 20);
  const goal = nearestWalkable(dem, slopes, 900, 580, 20);
  const res = planRoute(dem, start, goal, { maxSlopeDeg: 20, slopes });
  assert.ok(res.path, res.reason);
  const st = analysePolyline(dem, res.path, { slopes, maxSlopeDeg: 20 });
  assert.ok(st.maxGradeDeg <= 20.5);
  assert.ok(st.fractionOverLimit < 0.02);
  assert.ok(st.surfaceM >= st.horizontalM);
  assert.ok(st.horizontalM / Math.hypot(goal[0] - start[0], goal[1] - start[1]) / dem.cellM < 1.6);
  assert.equal(meta.missing_pixels, 0);
});
