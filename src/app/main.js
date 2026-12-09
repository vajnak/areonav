import { demFromU16, slopeDegrees, makeGeo, formatLatLon, GRADE_LIMIT } from '../core/index.js';
import { hillshadeLayer, slopeLayer, elevationLayer, blockedOverlay } from './layers.js';
import { MapView } from './mapview.js';
import { ProfileChart } from './profile.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const EFFORT_CAP_DEG = (Math.atan(GRADE_LIMIT) * 180) / Math.PI;
const DEFAULT_TRIP = { start: [901, 1376], goal: [940, 780] };
const SWEEP_LIMITS = [8, 10, 12, 14, 16, 18, 20, 24];

const TINT = '#ffb27a';
const state = {
  tint: true,
  tool: 'start',
  start: null, goal: null, via: [],
  limit: 20, objective: 'effort', layer: 'photo',
  result: null, planId: 0, sweepId: 0,
};

let meta, dem, slopes, geo, map, profile, worker, view3d = null, orthoImg;
const layerCache = {};

// ---------- loading -----------------------------------------------------------

async function loadAll() {
  const [metaRes, demRes] = await Promise.all([fetch('data/meta.json'), fetch('data/dem.u16')]);
  if (!metaRes.ok || !demRes.ok) throw new Error('Could not load terrain data.');
  meta = await metaRes.json();
  const buffer = await demRes.arrayBuffer();
  orthoImg = new Image();
  orthoImg.src = 'data/ortho.jpg';
  await orthoImg.decode();

  dem = demFromU16(buffer, meta);
  slopes = slopeDegrees(dem);
  geo = makeGeo(meta);

  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = onWorker;
  worker.onerror = (e) => fail(`Worker error: ${e.message || 'failed to start'}`);
  worker.postMessage({ type: 'init', meta, buffer: buffer.slice(0) });
}

function fail(msg) {
  $('#loading').textContent = msg;
  $('#loading').hidden = false;
  $('#busy').hidden = true;
}

// ---------- layers --------------------------------------------------------------

function getLayer(name) {
  if (name === 'photo') return orthoImg;
  if (!layerCache[name]) {
    layerCache[name] =
      name === 'shade' ? hillshadeLayer(dem)
      : name === 'slope' ? slopeLayer(dem, slopes)
      : elevationLayer(dem, meta.elevation.min, meta.elevation.max);
  }
  return layerCache[name];
}

function applyTint() {
  map.tint = state.tint && state.layer === 'photo' ? TINT : null;
  map.draw();
  if (view3d) view3d.setTint(state.tint);
  $('#tint').checked = $('#tint3d').checked = state.tint;
}

function setLayer(name) {
  state.layer = name;
  $$('#layers button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.layer === name)));
  map.setBase(getLayer(name));
  applyTint();
  $('#tint').hidden = name !== 'photo';
}

let overlayCanvas = null;
function refreshOverlay() {
  overlayCanvas = blockedOverlay(dem.n, slopes, state.limit, overlayCanvas);
  map.setOverlay(overlayCanvas);
}

// ---------- scene & planning ------------------------------------------------------

function allPoints() {
  if (!state.start || !state.goal) return null;
  return [state.start, ...state.via, state.goal];
}

function sceneMarkers() {
  const pts = [];
  if (state.start) pts.push({ kind: 'start', cell: state.start });
  state.via.forEach((c, i) => pts.push({ kind: 'via', cell: c, index: i + 1 }));
  if (state.goal) pts.push({ kind: 'goal', cell: state.goal });
  return pts;
}

function effectiveLimit() {
  return state.objective === 'effort' ? Math.min(state.limit, EFFORT_CAP_DEG) : state.limit;
}

function straightSegments(points) {
  const lim = effectiveLimit();
  const pts = [], over = [];
  for (let s = 0; s + 1 < points.length; s++) {
    const [x0, y0] = points[s], [x1, y1] = points[s + 1];
    const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 4));
    for (let k = 0; k < steps; k++) {
      const a = k / steps, b = (k + 1) / steps;
      if (k === 0) pts.push([x0, y0]);
      pts.push([x0 + (x1 - x0) * b, y0 + (y1 - y0) * b]);
      const mx = Math.round(x0 + (x1 - x0) * (a + b) / 2), my = Math.round(y0 + (y1 - y0) * (a + b) / 2);
      over.push(!(slopes[my * dem.n + mx] <= lim));
    }
  }
  return { pts, over };
}

let planTimer = 0;
function schedulePlan(delay = 120) {
  clearTimeout(planTimer);
  planTimer = setTimeout(plan, delay);
}

function plan() {
  const pts = allPoints();
  map.setScene({ points: sceneMarkers() });
  if (!pts) { renderResult(null); return; }
  const id = ++state.planId;
  $('#busy').hidden = false;
  worker.postMessage({
    type: 'plan', id, points: pts, limit: state.limit, objective: state.objective,
  });
}

function onWorker(e) {
  const m = e.data;
  if (m.type === 'ready') {
    $('#loading').hidden = true;
    state.start = DEFAULT_TRIP.start; state.goal = DEFAULT_TRIP.goal;
    plan();
  } else if (m.type === 'plan:done') {
    if (m.id !== state.planId) return;
    $('#busy').hidden = true;
    applyResult(m.result);
  } else if (m.type === 'plan:return') {
    if (m.id !== state.planId || !state.result || !state.result.ok) return;
    state.result.ret = m.ret;
    renderReturn();
  } else if (m.type === 'sweep:row') {
    if (m.id === state.sweepId) addSweepRow(m.row);
  } else if (m.type === 'sweep:done') {
    if (m.id === state.sweepId) { $('#sweep').disabled = false; $('#sweep').textContent = 'Run sweep again'; }
  } else if (m.type === 'error') {
    $('#busy').hidden = true;
    fail(`Planner error: ${m.message}`);
  }
}

function applyResult(r) {
  state.result = r;
  if (r.snapped) {
    // markers move onto the walkable ground the planner actually used
    const all = r.snapped;
    state.start = all[0]; state.goal = all.at(-1); state.via = all.slice(1, -1);
  }
  if (r.ok) {
    map.setScene({
      path: r.path,
      straight: straightSegments(r.snapped),
      points: sceneMarkers(),
      probe: null,
    });
    profile.set(r.stats.profile, r.stats.profile.x.map((x, i) => [x, r.stats.profile.y[i]]));
  } else {
    map.setScene({ path: null, straight: null, points: sceneMarkers(), probe: null });
    profile.clear();
  }
  renderResult(r);
  if (view3d) pushRouteTo3D();
}

// ---------- result panel --------------------------------------------------------------

const f0 = (v) => v.toFixed(0);
const f1 = (v) => v.toFixed(1);
const f2 = (v) => v.toFixed(2);
const pct = (v) => `${(v * 100).toFixed(v > 0 && v < 0.1 ? 1 : 0)}%`;

function renderResult(r) {
  const sec = $('#results');
  sec.hidden = false;
  const msg = $('#routeMsg');
  const body = [$('#ends'), $('#cmp'), $('.profileWrap'), $('#ret'), $('.actions')];
  const sweepSec = $('#sweepSec');

  if (!r) {
    msg.hidden = false; msg.className = 'msg info';
    msg.textContent = !state.start ? 'Click the map to place a start point.' : 'Click the map to place a goal.';
    body.forEach((e) => (e.hidden = true));
    sweepSec.hidden = true;
    return;
  }
  if (!r.ok) {
    msg.hidden = false; msg.className = 'msg';
    msg.textContent = r.reason;
    body.forEach((e) => (e.hidden = true));
    sweepSec.hidden = !allPoints();
    return;
  }
  body.forEach((e) => (e.hidden = false));
  sweepSec.hidden = false;

  const { stats: p, straight: s } = r;
  const notes = [];
  if (r.limit < state.limit - 1e-6) notes.push(`Effort model is valid to ±0.45 gradient, so the limit was capped at ${r.limit.toFixed(1)}°.`);
  msg.hidden = notes.length === 0; msg.className = 'msg info'; msg.textContent = notes.join(' ');

  const rows = [
    ['Surface distance', `${f0(p.surfaceM)} m`, `${f0(s.surfaceM)} m`],
    ['Ascent / descent', `${f0(p.ascentM)} / ${f0(p.descentM)} m`, `${f0(s.ascentM)} / ${f0(s.descentM)} m`],
    ['Steepest gradient', `${f1(p.maxGradeDeg)}°`, `${f1(s.maxGradeDeg)}°`],
    ['95th percentile gradient', `${f1(p.p95GradeDeg)}°`, `${f1(s.p95GradeDeg)}°`],
    ['On terrain over the limit', pct(p.fractionOverLimit), pct(s.fractionOverLimit), s.fractionOverLimit > 0.005 ? 'bad' : ''],
    ['Effort vs level ground', `${f2(p.effortVsFlat)}×`, `${f2(s.effortVsFlat)}×`],
  ];
  $('#cmp tbody').innerHTML = rows.map(([k, a, b, cls]) =>
    `<tr><td>${k}</td><td>${a}</td><td class="${cls || ''}">${b}</td></tr>`).join('');

  const first = geo.cellToLatLon(...r.snapped[0]), last = geo.cellToLatLon(...r.snapped.at(-1));
  $('#ends').innerHTML = `Start ${formatLatLon(first, 5)}<br>Goal ${formatLatLon(last, 5)}`;
  renderReturn();
}

function renderReturn() {
  const r = state.result;
  if (!r || !r.ok) return;
  const { stats: p, straight: s } = r;
  const detour = (p.surfaceM / s.surfaceM - 1) * 100;
  let ret;
  if (r.ret === undefined) ret = 'Return trip: computing…';
  else if (r.ret === null) ret = 'Return trip: no route within the limit.';
  else {
    const dE = (r.ret.effortJPerKg / p.effortJPerKg - 1) * 100;
    ret = `Return trip: <b>${f0(r.ret.surfaceM)} m</b>, ascent ${f0(r.ret.ascentM)} m, ` +
      `effort <b>${f2(r.ret.effortVsFlat)}×</b> (${dE >= 0 ? '+' : ''}${f0(dE)}% vs outbound)`;
  }
  $('#ret').innerHTML =
    `Detour vs straight line: <b>${detour >= 0 ? '+' : ''}${f1(detour)}%</b><br>${ret}<br>` +
    `<span style="opacity:.8">Planned in ${f0(r.ms)} ms, ${r.expanded.toLocaleString()} cells searched.</span>`;
}

// ---------- sweep ----------------------------------------------------------------------

function runSweep() {
  const pts = allPoints();
  if (!pts) return;
  state.sweepId++;
  $('#sweepTable').hidden = false;
  $('#sweepTable tbody').innerHTML = '';
  $('#sweep').disabled = true;
  $('#sweep').textContent = 'Running…';
  worker.postMessage({ type: 'sweep', id: state.sweepId, points: pts, limits: SWEEP_LIMITS, objective: state.objective });
}

function addSweepRow(row) {
  const tr = document.createElement('tr');
  tr.innerHTML = row.ok
    ? `<td>${row.limit}°</td><td>${f0(row.surfaceM)} m</td><td>${row.detourPct >= 0 ? '+' : ''}${f1(row.detourPct)}%</td><td>${f2(row.effortVsFlat)}×</td>`
    : `<td>${row.limit}°</td><td class="na" colspan="3">no route</td>`;
  $('#sweepTable tbody').appendChild(tr);
}

// ---------- export ------------------------------------------------------------------------

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportGeoJSON() {
  const r = state.result;
  if (!r || !r.ok) return;
  const pr = r.stats.profile;
  const coords = [];
  for (let i = 0; i < pr.x.length; i += 2) {
    const { lat, lon } = geo.cellToLatLon(pr.x[i], pr.y[i]);
    coords.push([+lon.toFixed(7), +lat.toFixed(7), +pr.z[i].toFixed(2)]);
  }
  const fc = {
    type: 'Feature',
    properties: {
      tool: 'AreoNav', objective: state.objective, max_slope_deg: r.limit,
      surface_m: +r.stats.surfaceM.toFixed(1), ascent_m: +r.stats.ascentM.toFixed(1),
      descent_m: +r.stats.descentM.toFixed(1), terrain_data: meta.source.dtm,
      crs_note: 'Mars planetocentric lat/lon (degrees), elevation in metres relative to the DTM datum',
    },
    geometry: { type: 'LineString', coordinates: coords },
  };
  download('areonav-route.geojson', JSON.stringify(fc, null, 2), 'application/geo+json');
}

function exportCSV() {
  const r = state.result;
  if (!r || !r.ok) return;
  const pr = r.stats.profile;
  const lines = ['distance_m,elevation_m,latitude_deg,longitude_deg,grade_deg'];
  for (let i = 0; i < pr.d.length; i += 2) {
    const { lat, lon } = geo.cellToLatLon(pr.x[i], pr.y[i]);
    const g = i ? (Math.atan2(pr.z[i] - pr.z[i - 1], pr.d[i] - pr.d[i - 1]) * 180) / Math.PI : 0;
    lines.push([pr.d[i].toFixed(2), pr.z[i].toFixed(2), lat.toFixed(7), lon.toFixed(7), g.toFixed(2)].join(','));
  }
  download('areonav-profile.csv', lines.join('\n'), 'text/csv');
}

// ---------- 3D ----------------------------------------------------------------------------

async function ensure3D() {
  if (view3d) return view3d;
  try {
    const { Terrain3D } = await import('./view3d.js');
    const coarse = matchMedia('(pointer: coarse)').matches;
    view3d = new Terrain3D($('#three'), $('#walkhud'), {
      dem, slopes, geo, meta, ortho: orthoImg, stride: coarse ? 4 : 2,
    });
    pushRouteTo3D();
    view3d.setTint(state.tint);
  } catch (err) {
    $('#walkEmpty').hidden = false;
    $('#walkEmpty').textContent = `3D view unavailable: ${err.message}`;
  }
  return view3d;
}

function pushRouteTo3D() {
  const r = state.result;
  const ok = r && r.ok;
  view3d.setRoute(ok ? r.stats.profile : null, ok ? sceneMarkers() : []);
  if (ok) view3d.goToStart();
  $('#walkHint').textContent = ok
    ? 'Click the view to look with the mouse · W A S D to walk · Shift to run · Esc releases the mouse'
    : 'No planned route yet. Plan one in the Planner tab.';
}

async function showTab(name) {
  $$('.tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === name)));
  $('#tab-map').hidden = name !== 'map';
  $('#tab-walk').hidden = name !== 'walk';
  if (name === 'walk') {
    const v = await ensure3D();
    if (v) v.start();
  } else if (view3d) {
    view3d.stop();
  }
}

// ---------- wiring ---------------------------------------------------------------------------

function wire() {
  map.onHover = (c) => {
    const el = $('#readout');
    if (!c || c[0] < 0 || c[1] < 0 || c[0] > dem.n - 1 || c[1] > dem.n - 1) { el.textContent = 'move over the map'; return; }
    const { lat, lon } = geo.cellToLatLon(c[0], c[1]);
    const i = Math.round(c[1]) * dem.n + Math.round(c[0]);
    el.textContent = `${formatLatLon({ lat, lon }, 5)} · ${dem.sample(c[0], c[1]).toFixed(1)} m · ${slopes[i].toFixed(1)}°`;
  };

  map.onClick = (c) => {
    const cell = [Math.round(c[0]), Math.round(c[1])];
    if (state.tool === 'start') { state.start = cell; setTool(state.goal ? 'start' : 'goal'); }
    else if (state.tool === 'goal') { state.goal = cell; }
    else { state.via.push(cell); }
    schedulePlan(30);
  };

  $$('#tools button').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));
  $('#clear').addEventListener('click', () => {
    state.start = state.goal = null; state.via = []; state.result = null;
    state.planId++; $('#busy').hidden = true;
    $('#sweepTable').hidden = true;
    map.setScene({ path: null, straight: null, points: [], probe: null });
    profile.clear();
    setTool('start');
    renderResult(null);
    if (view3d) pushRouteTo3D();
  });
  $$('#layers button').forEach((b) => b.addEventListener('click', () => setLayer(b.dataset.layer)));
  $$('#objective button').forEach((b) => b.addEventListener('click', () => {
    state.objective = b.dataset.obj;
    $$('#objective button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    schedulePlan(10);
  }));

  const limit = $('#limit');
  limit.addEventListener('input', () => {
    state.limit = Number(limit.value);
    $('#limitOut').textContent = `${state.limit}°`;
    refreshOverlay();
  });
  limit.addEventListener('change', () => schedulePlan(10));
  $('#showBlocked').addEventListener('change', (e) => { map.showOverlay = e.target.checked; map.draw(); });

  profile.onProbe = (cell) => map.setScene({ probe: cell });
  for (const id of ['#tint', '#tint3d']) {
    $(id).addEventListener('change', (e) => { state.tint = e.target.checked; applyTint(); });
  }
  $('#sweep').addEventListener('click', runSweep);
  $('#dlGeo').addEventListener('click', exportGeoJSON);
  $('#dlCsv').addEventListener('click', exportCSV);

  $$('.tabs button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
  $$('#camMode button').forEach((b) => b.addEventListener('click', () => {
    $$('#camMode button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    if (view3d) {
      view3d.setMode(b.dataset.cam);
      $('#follow').textContent = 'Follow route';
      $('#walkHint').textContent = b.dataset.cam === 'orbit'
        ? 'Drag to rotate · scroll to zoom'
        : 'Click the view to look with the mouse · W A S D to walk · Shift to run · Esc releases the mouse';
    }
  }));
  $('#follow').addEventListener('click', () => {
    if (!view3d) return;
    if (!state.result || !state.result.ok) return;
    $$('#camMode button').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.cam === 'walk')));
    if (!view3d.following) view3d.goToStart();
    $('#follow').textContent = view3d.startFollow() ? 'Stop following' : 'Follow route';
  });
}

function setTool(t) {
  state.tool = t;
  $$('#tools button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === t)));
}

function describeData() {
  const c = meta.georef.center;
  $('#about').innerHTML =
    `HiRISE digital terrain model <span class="mono">${meta.source.dtm.replace('.IMG', '')}</span> ` +
    `and orthoimage <span class="mono">${meta.source.ortho.replace('_ORTHO.JP2', '')}</span>, ` +
    `cropped to ${(meta.size_m / 1000).toFixed(2)} km × ${(meta.size_m / 1000).toFixed(2)} km ` +
    `at the native ${meta.cell_m.toFixed(3)} m per pixel, centred on ${formatLatLon(c, 4)} ` +
    `(${meta.elevation.min.toFixed(0)} to ${meta.elevation.max.toFixed(0)} m). ` +
    `${meta.missing_pixels === 0 ? 'No missing elevation pixels in this crop.' : `${meta.missing_pixels} missing pixels are treated as impassable.`} ` +
    `Slope is Horn's 3×3 estimator. Effort uses the Minetti et al. (2002) treadmill walking model at Earth gravity, ` +
    `so it ranks routes but does not predict Mars or spacesuit consumption. ` +
    `The photo is a greyscale single-band image; the optional warm tint is illustrative, not true colour. ` +
    `Credit: ${meta.source.credit}.`;
}

async function main() {
  try {
    await loadAll();
  } catch (err) {
    fail(err.message + ' Serve this folder over HTTP (npm run serve); opening index.html directly will not work.');
    return;
  }
  map = new MapView($('#map'), { n: dem.n, cellM: dem.cellM });
  profile = new ProfileChart($('#profile'), $('#profileTip'));
  map.resize();
  setLayer('photo');
  refreshOverlay();
  describeData();
  wire();
  renderResult(null);
  map.setScene({ points: sceneMarkers() });
}

main();
