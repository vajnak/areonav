/**
 * Rasterises derived terrain layers into offscreen canvases (one pixel per DEM cell).
 * All layers are computed from the elevation data; nothing is synthetic.
 */

function makeCanvas(n) {
  const c = document.createElement('canvas');
  c.width = c.height = n;
  return c;
}

function lerpStops(stops, t) {
  if (t <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i][0]) {
      const [t0, c0] = stops[i - 1], [t1, c1] = stops[i];
      const f = (t - t0) / (t1 - t0);
      return [c0[0] + (c1[0] - c0[0]) * f, c0[1] + (c1[1] - c0[1]) * f, c0[2] + (c1[2] - c0[2]) * f];
    }
  }
  return stops[stops.length - 1][1];
}

const SLOPE_RAMP = [
  [0, [243, 236, 201]], [10, [233, 184, 114]], [20, [209, 96, 74]], [30, [91, 26, 58]],
];
const ELEV_RAMP = [
  [0, [27, 42, 74]], [0.5, [107, 124, 143]], [1, [232, 214, 154]],
];

function fromPixels(n, fill) {
  const canvas = makeCanvas(n);
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(n, n);
  fill(img.data);
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/** Hillshade for display only: illumination azimuth/altitude are rendering choices. */
export function hillshadeLayer(dem, azimuthDeg = 315, altitudeDeg = 40) {
  const { h, n, cellM } = dem;
  const az = (azimuthDeg * Math.PI) / 180, alt = (altitudeDeg * Math.PI) / 180;
  const lx = Math.sin(az) * Math.cos(alt), ly = Math.cos(az) * Math.cos(alt), lz = Math.sin(alt);
  return fromPixels(n, (d) => {
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const i = r * n + c;
        const e = h[r * n + Math.min(n - 1, c + 1)], w = h[r * n + Math.max(0, c - 1)];
        const s = h[Math.min(n - 1, r + 1) * n + c], nn = h[Math.max(0, r - 1) * n + c];
        const dzdx = (e - w) / (2 * cellM);
        const dzdy = (nn - s) / (2 * cellM); // north positive; rows run south
        const inv = 1 / Math.sqrt(dzdx * dzdx + dzdy * dzdy + 1);
        let v = (-dzdx * lx - dzdy * ly + lz) * inv;
        v = v !== v ? 0 : Math.max(0, v);
        const g = 18 + 225 * v;
        const o = i * 4;
        d[o] = d[o + 1] = d[o + 2] = g;
        d[o + 3] = 255;
      }
    }
  });
}

export function slopeLayer(dem, slopes) {
  const n = dem.n;
  return fromPixels(n, (d) => {
    for (let i = 0; i < n * n; i++) {
      const s = slopes[i];
      const o = i * 4;
      if (s !== s) { d[o] = d[o + 1] = d[o + 2] = 20; d[o + 3] = 255; continue; }
      const [R, G, B] = lerpStops(SLOPE_RAMP, s);
      d[o] = R; d[o + 1] = G; d[o + 2] = B; d[o + 3] = 255;
    }
  });
}

export function elevationLayer(dem, zmin, zmax) {
  const n = dem.n, span = zmax - zmin || 1;
  return fromPixels(n, (d) => {
    for (let i = 0; i < n * n; i++) {
      const [R, G, B] = lerpStops(ELEV_RAMP, (dem.h[i] - zmin) / span);
      const o = i * 4;
      d[o] = R; d[o + 1] = G; d[o + 2] = B; d[o + 3] = 255;
    }
  });
}

/** Translucent red wherever local slope exceeds the limit (or elevation is missing). */
export function blockedOverlay(n, slopes, limitDeg, target) {
  const canvas = target ?? makeCanvas(n);
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(n, n);
  const d = img.data;
  for (let i = 0; i < n * n; i++) {
    if (!(slopes[i] <= limitDeg)) {
      const o = i * 4;
      d[o] = 229; d[o + 1] = 60; d[o + 2] = 72; d[o + 3] = 120;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

export { SLOPE_RAMP };
