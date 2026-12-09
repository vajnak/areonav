/** Pan/zoom canvas map. Cell coordinates are DEM grid units (col, row). */
export class MapView {
  constructor(canvas, { n, cellM }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.n = n;
    this.cellM = cellM;
    this.base = null;
    this.overlay = null;
    this.showOverlay = true;
    this.tint = null; // CSS colour multiplied over the photo layer, or null
    this.scene = { path: null, straight: null, points: [], probe: null };
    this.view = { k: 1, x: 0, y: 0 };
    this.onClick = () => {};
    this.onHover = () => {};
    this.dpr = 1;
    this.#bind();
    new ResizeObserver(() => this.resize()).observe(canvas);
  }

  setBase(layer) { this.base = layer; this.draw(); }
  setOverlay(canvas) { this.overlay = canvas; this.draw(); }
  setScene(partial) { Object.assign(this.scene, partial); this.draw(); }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, Math.round(r.width * this.dpr));
    this.canvas.height = Math.max(1, Math.round(r.height * this.dpr));
    this.w = r.width; this.h = r.height;
    if (!this.fitted) { this.fit(); this.fitted = true; }
    this.draw();
  }

  fit() {
    const k = Math.min(this.w, this.h) / this.n;
    this.view = { k, x: (this.w - this.n * k) / 2, y: (this.h - this.n * k) / 2 };
  }

  toCell(sx, sy) { return [(sx - this.view.x) / this.view.k, (sy - this.view.y) / this.view.k]; }
  toScreen(c, r) { return [this.view.x + c * this.view.k, this.view.y + r * this.view.k]; }

  #bind() {
    const cv = this.canvas;
    let drag = null;
    cv.addEventListener('pointerdown', (e) => {
      cv.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, y: e.clientY, vx: this.view.x, vy: this.view.y, moved: false };
    });
    cv.addEventListener('pointermove', (e) => {
      const r = cv.getBoundingClientRect();
      if (drag) {
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (Math.hypot(dx, dy) > 4) { drag.moved = true; cv.classList.add('panning'); }
        if (drag.moved) { this.view.x = drag.vx + dx; this.view.y = drag.vy + dy; this.draw(); }
      }
      this.onHover(this.toCell(e.clientX - r.left, e.clientY - r.top));
    });
    const end = (e) => {
      if (drag && !drag.moved && e.type === 'pointerup') {
        const r = cv.getBoundingClientRect();
        const [c, rr] = this.toCell(e.clientX - r.left, e.clientY - r.top);
        if (c >= 0 && rr >= 0 && c <= this.n - 1 && rr <= this.n - 1) this.onClick([c, rr]);
      }
      drag = null;
      cv.classList.remove('panning');
    };
    cv.addEventListener('pointerup', end);
    cv.addEventListener('pointercancel', end);
    cv.addEventListener('pointerleave', () => this.onHover(null));
    cv.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = cv.getBoundingClientRect();
      const sx = e.clientX - r.left, sy = e.clientY - r.top;
      const [c, rr] = this.toCell(sx, sy);
      const minK = Math.min(this.w, this.h) / this.n * 0.8;
      const k = Math.min(12, Math.max(minK, this.view.k * Math.exp(-e.deltaY * 0.0015)));
      this.view = { k, x: sx - c * k, y: sy - rr * k };
      this.draw();
    }, { passive: false });
    cv.addEventListener('dblclick', () => { this.fit(); this.draw(); });
  }

  draw() {
    const { ctx, view, n } = this;
    if (!this.w) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, this.w, this.h);
    if (this.base) {
      ctx.imageSmoothingEnabled = view.k < 1.5;
      ctx.drawImage(this.base, view.x, view.y, n * view.k, n * view.k);
      if (this.tint) {
        ctx.globalCompositeOperation = 'multiply';
        ctx.fillStyle = this.tint;
        ctx.fillRect(view.x, view.y, n * view.k, n * view.k);
        ctx.globalCompositeOperation = 'source-over';
      }
      if (this.overlay && this.showOverlay) ctx.drawImage(this.overlay, view.x, view.y, n * view.k, n * view.k);
    }
    this.#drawScene();
    this.#drawScale();
  }

  #poly(pts) {
    const { ctx } = this;
    ctx.beginPath();
    pts.forEach(([c, r], i) => {
      const [x, y] = this.toScreen(c + 0.5, r + 0.5);
      if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
    });
  }

  #drawScene() {
    const { ctx, scene } = this;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    if (scene.path) {
      this.#poly(scene.path);
      ctx.strokeStyle = 'rgba(0,0,0,.7)'; ctx.lineWidth = 6; ctx.stroke();
      ctx.strokeStyle = '#4cc9f0'; ctx.lineWidth = 3; ctx.stroke();
    }
    if (scene.straight) {
      const { pts, over } = scene.straight;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([6, 5]);
      for (let i = 0; i + 1 < pts.length; i++) {
        ctx.strokeStyle = over[i] ? 'rgba(255,90,100,.95)' : 'rgba(235,238,242,.85)';
        this.#poly([pts[i], pts[i + 1]]);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }
    scene.points.forEach((p, i) => {
      const [x, y] = this.toScreen(p.cell[0] + 0.5, p.cell[1] + 0.5);
      ctx.beginPath(); ctx.arc(x, y, 9, 0, Math.PI * 2);
      ctx.fillStyle = p.kind === 'start' ? '#f4f6f8' : p.kind === 'goal' ? '#4cc9f0' : '#ffe08a';
      ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = '#0d0f12'; ctx.stroke();
      ctx.fillStyle = '#0d0f12';
      ctx.font = '700 10px system-ui, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(p.kind === 'start' ? 'S' : p.kind === 'goal' ? 'G' : String(p.index), x, y + 0.5);
    });
    if (scene.probe) {
      const [x, y] = this.toScreen(scene.probe[0] + 0.5, scene.probe[1] + 0.5);
      ctx.beginPath(); ctx.arc(x, y, 6, 0, Math.PI * 2);
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke();
      ctx.strokeStyle = '#000'; ctx.lineWidth = 1; ctx.stroke();
    }
  }

  #drawScale() {
    const { ctx } = this;
    const mPerPx = this.cellM / this.view.k;
    const nice = [5, 10, 20, 50, 100, 200, 500, 1000, 2000];
    const target = mPerPx * 120;
    const len = nice.find((v) => v >= target) ?? nice.at(-1);
    const px = len / mPerPx;
    const x0 = this.w - 20 - px, y0 = this.h - 22;
    ctx.fillStyle = 'rgba(20,23,28,.85)';
    ctx.fillRect(x0 - 8, y0 - 18, px + 16, 32);
    ctx.strokeStyle = '#e8ebef'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(x0, y0 - 4); ctx.lineTo(x0, y0 + 2); ctx.lineTo(x0 + px, y0 + 2); ctx.lineTo(x0 + px, y0 - 4); ctx.stroke();
    ctx.fillStyle = '#e8ebef'; ctx.font = '12px ui-monospace, monospace';
    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    ctx.fillText(len >= 1000 ? `${len / 1000} km` : `${len} m`, x0 + px / 2, y0 - 8);
  }
}
