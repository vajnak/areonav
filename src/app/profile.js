/** Elevation-vs-distance chart for the planned route. Hover reports position and moves a probe on the map. */
export class ProfileChart {
  constructor(canvas, tipEl) {
    this.canvas = canvas;
    this.tip = tipEl;
    this.data = null;
    this.hoverIdx = -1;
    this.onProbe = () => {};
    canvas.addEventListener('pointermove', (e) => this.#hover(e));
    canvas.addEventListener('pointerleave', () => { this.hoverIdx = -1; this.tip.textContent = ''; this.onProbe(null); this.draw(); });
    new ResizeObserver(() => this.draw()).observe(canvas);
  }

  /** @param {{d:number[], z:number[]}} profile  @param {[number,number][]} cells one grid cell per sample */
  set(profile, cells) { this.data = { ...profile, cells }; this.hoverIdx = -1; this.draw(); }
  clear() { this.data = null; this.draw(); }

  #layout() {
    const r = this.canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, Math.round(r.width * dpr));
    this.canvas.height = Math.max(1, Math.round(r.height * dpr));
    const ctx = this.canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w: r.width, h: r.height };
  }

  #hover(e) {
    if (!this.data) return;
    const r = this.canvas.getBoundingClientRect();
    const { d } = this.data;
    const pad = this.pad;
    const t = Math.min(1, Math.max(0, (e.clientX - r.left - pad.l) / (r.width - pad.l - pad.r)));
    const target = t * d[d.length - 1];
    let lo = 0, hi = d.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (d[m] < target) lo = m + 1; else hi = m; }
    this.hoverIdx = lo;
    const grade = lo > 0 ? Math.atan2(this.data.z[lo] - this.data.z[lo - 1], d[lo] - d[lo - 1]) * 180 / Math.PI : 0;
    this.tip.textContent = `${d[lo].toFixed(0)} m · ${this.data.z[lo].toFixed(1)} m elev · ${grade >= 0 ? '+' : ''}${grade.toFixed(1)}°`;
    this.onProbe(this.data.cells[lo]);
    this.draw();
  }

  draw() {
    const { ctx, w, h } = this.#layout();
    ctx.clearRect(0, 0, w, h);
    if (!this.data) return;
    const { d, z } = this.data;
    const pad = this.pad = { l: 44, r: 8, t: 14, b: 20 };
    const dMax = d[d.length - 1];
    let zMin = Infinity, zMax = -Infinity;
    for (const v of z) { zMin = Math.min(zMin, v); zMax = Math.max(zMax, v); }
    const zPad = Math.max(1, (zMax - zMin) * 0.12);
    zMin -= zPad; zMax += zPad;
    const X = (v) => pad.l + (v / dMax) * (w - pad.l - pad.r);
    const Y = (v) => pad.t + (1 - (v - zMin) / (zMax - zMin)) * (h - pad.t - pad.b);

    ctx.strokeStyle = '#262b34'; ctx.fillStyle = '#8b93a0'; ctx.lineWidth = 1;
    ctx.font = '10.5px ui-monospace, monospace';
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (let i = 0; i <= 2; i++) {
      const v = zMin + ((zMax - zMin) * i) / 2, y = Y(v);
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke();
      ctx.fillText(v.toFixed(0), pad.l - 6, y);
    }
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    ctx.fillText('0', X(0), h - pad.b + 4);
    ctx.fillText(`${dMax.toFixed(0)} m`, X(dMax) - 12, h - pad.b + 4);

    ctx.beginPath();
    d.forEach((v, i) => (i ? ctx.lineTo(X(v), Y(z[i])) : ctx.moveTo(X(v), Y(z[i]))));
    ctx.lineTo(X(dMax), h - pad.b); ctx.lineTo(X(0), h - pad.b); ctx.closePath();
    ctx.fillStyle = 'rgba(76,201,240,.14)'; ctx.fill();
    ctx.beginPath();
    d.forEach((v, i) => (i ? ctx.lineTo(X(v), Y(z[i])) : ctx.moveTo(X(v), Y(z[i]))));
    ctx.strokeStyle = '#4cc9f0'; ctx.lineWidth = 1.6; ctx.stroke();

    if (this.hoverIdx >= 0) {
      const x = X(d[this.hoverIdx]), y = Y(z[this.hoverIdx]);
      ctx.strokeStyle = 'rgba(255,255,255,.35)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, pad.t); ctx.lineTo(x, h - pad.b); ctx.stroke();
      ctx.beginPath(); ctx.arc(x, y, 3.5, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill();
    }
  }
}
