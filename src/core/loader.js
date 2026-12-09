import { Dem } from './dem.js';

/**
 * Build a Dem from the app's dem.u16 buffer and meta.json.
 * Samples are little-endian uint16; value `nodata` becomes NaN.
 * @param {ArrayBuffer} buffer
 * @param {object} meta  parsed data/meta.json
 */
export function demFromU16(buffer, meta) {
  const raw = new Uint16Array(buffer);
  if (raw.length !== meta.n * meta.n) {
    throw new Error(`dem.u16 has ${raw.length} samples, expected ${meta.n * meta.n}`);
  }
  const { z0, scale, nodata } = meta.elevation;
  const h = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i++) h[i] = raw[i] === nodata ? NaN : z0 + raw[i] * scale;
  return new Dem(h, meta.n, meta.cell_m);
}
