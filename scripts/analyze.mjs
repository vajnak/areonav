// Runs the planner on the real HiRISE crop and prints a comparison table.
// Usage: node scripts/analyze.mjs
import { readFileSync } from 'node:fs';
import { slopeDegrees } from '../src/core/dem.js';
import { demFromU16 } from '../src/core/loader.js';
import { planRoute, nearestWalkable } from '../src/core/planner.js';
import { analysePolyline, analyseStraightLine } from '../src/core/stats.js';

const meta = JSON.parse(readFileSync(new URL('../data/meta.json', import.meta.url), 'utf8'));
const buf = readFileSync(new URL('../data/dem.u16', import.meta.url));
const dem = demFromU16(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), meta);
const slopes = slopeDegrees(dem);

// Positions are metres east / south of the crop centre (the convention of the original demo).
const cell = ([e, s]) => [Math.round((e / meta.size_m + 0.5) * (dem.n - 1)), Math.round((s / meta.size_m + 0.5) * (dem.n - 1))];
const BASE = [-100, 380];
const TARGETS = { 'A (-60, -222)': [-60, -222], 'B (-250, -144)': [-250, -144], 'C (120, -330)': [120, -330] };

const f = (x, d = 0) => x.toFixed(d);
const rows = [];
let totalMs = 0;

for (const [name, t] of Object.entries(TARGETS)) {
  for (const limit of [12, 16, 20, 24]) {
    const s = nearestWalkable(dem, slopes, ...cell(BASE), limit);
    const g = nearestWalkable(dem, slopes, ...cell(t), limit);
    const t0 = performance.now();
    const eff = planRoute(dem, s, g, { objective: 'effort', maxSlopeDeg: limit, slopes });
    const dst = planRoute(dem, s, g, { objective: 'distance', maxSlopeDeg: limit, slopes });
    totalMs += performance.now() - t0;
    const line = analyseStraightLine(dem, s, g, { slopes, maxSlopeDeg: limit });
    const se = eff.path && analysePolyline(dem, eff.path, { slopes, maxSlopeDeg: limit });
    const sd = dst.path && analysePolyline(dem, dst.path, { slopes, maxSlopeDeg: limit });
    rows.push({ name, limit, eff, se, sd, line });
  }
}

console.log(`grid ${dem.n}x${dem.n}, cell ${f(dem.cellM, 2)} m, relief ${f(meta.elevation.max - meta.elevation.min)} m`);
console.log(`planning time for ${rows.length * 2} routes: ${f(totalMs)} ms\n`);
console.log('target          limit | straight line: km  eff   >limit | min-distance: km  eff  | min-effort: km  eff   up/down m  max° | detour vs dist');
for (const r of rows) {
  const L = r.line;
  if (!r.se) { console.log(`${r.name.padEnd(15)} ${String(r.limit).padStart(3)}°  | no route (${r.eff.reason})`); continue; }
  const d = r.sd, e = r.se;
  console.log(
    `${r.name.padEnd(15)} ${String(r.limit).padStart(3)}°  | ${f(L.surfaceM / 1000, 2)}  ${f(L.effortVsFlat, 2)}  ${f(L.fractionOverLimit * 100).padStart(3)}%   | ${f(d.surfaceM / 1000, 2)}  ${f(d.effortVsFlat, 2)}   | ${f(e.surfaceM / 1000, 2)}  ${f(e.effortVsFlat, 2)}   ${f(e.ascentM).padStart(3)}/${f(e.descentM).padStart(3)}  ${f(e.maxGradeDeg, 1).padStart(4)} | ${f((e.surfaceM / d.surfaceM - 1) * 100, 1)}% longer, ${f((1 - e.effortJPerKg / d.effortJPerKg) * 100, 1)}% less effort`
  );
}
