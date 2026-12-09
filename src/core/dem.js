/**
 * Digital elevation model on a regular square grid.
 * Row 0 is the northern edge, column 0 the western edge (image convention).
 */
export class Dem {
  /**
   * @param {Float32Array} heights  n*n elevations in metres, row-major
   * @param {number} n              grid size (cells per side)
   * @param {number} cellM          cell size in metres
   */
  constructor(heights, n, cellM) {
    if (heights.length !== n * n) {
      throw new Error(`Dem: expected ${n * n} samples, got ${heights.length}`);
    }
    this.h = heights;
    this.n = n;
    this.cellM = cellM;
  }

  /** Elevation at fractional grid coordinates (bilinear), clamped to the grid. */
  sample(x, y) {
    const n = this.n;
    x = Math.min(Math.max(x, 0), n - 1);
    y = Math.min(Math.max(y, 0), n - 1);
    const x0 = Math.min(Math.floor(x), n - 2);
    const y0 = Math.min(Math.floor(y), n - 2);
    const fx = x - x0, fy = y - y0;
    const h = this.h, i = y0 * n + x0;
    return (h[i] * (1 - fx) + h[i + 1] * fx) * (1 - fy)
         + (h[i + n] * (1 - fx) + h[i + n + 1] * fx) * fy;
  }
}

/**
 * Terrain slope in degrees using Horn's (1981) 3x3 weighted finite difference,
 * the estimator used by GDAL and most GIS packages. Edge cells use replicated
 * neighbours.
 * @returns {Float32Array} slope in degrees, n*n
 */
export function slopeDegrees(dem) {
  const { h, n, cellM } = dem;
  const out = new Float32Array(n * n);
  const toDeg = 180 / Math.PI;
  const at = (c, r) =>
    h[Math.min(n - 1, Math.max(0, r)) * n + Math.min(n - 1, Math.max(0, c))];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const a = at(c - 1, r - 1), b = at(c, r - 1), cc = at(c + 1, r - 1);
      const d = at(c - 1, r),                       f = at(c + 1, r);
      const g = at(c - 1, r + 1), hh = at(c, r + 1), i = at(c + 1, r + 1);
      const dzdx = ((cc + 2 * f + i) - (a + 2 * d + g)) / (8 * cellM);
      const dzdy = ((g + 2 * hh + i) - (a + 2 * b + cc)) / (8 * cellM);
      out[r * n + c] = Math.atan(Math.hypot(dzdx, dzdy)) * toDeg;
    }
  }
  return out;
}
