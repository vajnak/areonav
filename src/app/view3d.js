/* global THREE */
import { formatLatLon } from '../core/geo.js';

const EYE_HEIGHT_M = 1.7; // camera height above ground, a viewing choice
const WALK_MS = 8;        // free-walk speed, m/s (viewer speed, not a physiological claim)
const RUN_MS = 30;
const FOLLOW_MS = 12;

/**
 * 3D view of the real DTM with the HiRISE orthoimage draped on it. The photo is
 * drawn unlit: it already contains the real illumination and shadows of the
 * moment it was taken, so no synthetic lighting is added.
 */
export class Terrain3D {
  constructor(container, hud, { dem, slopes, geo, meta, ortho, stride }) {
    this.container = container;
    this.hud = hud;
    Object.assign(this, { dem, slopes, geo, meta, ortho });
    this.stride = stride;
    this.zmin = meta.elevation.min;
    this.sizeM = (dem.n - 1) * dem.cellM;
    this.mode = 'walk';
    this.keys = new Set();
    this.yaw = 0; this.pitch = 0;
    this.route = null;
    this.following = false;
    this.followS = 0;
    this.orbit = { yaw: 0.6, pitch: 0.65, dist: 1400, target: new THREE.Vector3(this.sizeM / 2, 0, this.sizeM / 2) };
    this.running = false;
    this.#init();
  }

  #init() {
    const renderer = this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.container.appendChild(renderer.domElement);

    const scene = this.scene = new THREE.Scene();
    const camera = this.camera = new THREE.PerspectiveCamera(70, 1, 0.3, 6000);
    camera.rotation.order = 'YXZ';

    this.#buildTerrain();
    this.routeGroup = new THREE.Group();
    scene.add(this.routeGroup);

    // spawn at the centre of the crop, facing north
    this.pos = new THREE.Vector3(this.sizeM / 2, 0, this.sizeM / 2);
    this.#bindInput();
    new ResizeObserver(() => this.resize()).observe(this.container);
    this.resize();
  }

  #buildTerrain() {
    const { dem, stride, zmin } = this;
    const m = Math.floor((dem.n - 1) / stride) + 1;
    const pos = new Float32Array(m * m * 3);
    const uv = new Float32Array(m * m * 2);
    for (let j = 0; j < m; j++) {
      const row = Math.min(dem.n - 1, j * stride);
      for (let i = 0; i < m; i++) {
        const col = Math.min(dem.n - 1, i * stride);
        const k = j * m + i;
        const z = dem.h[row * dem.n + col];
        pos[k * 3] = col * dem.cellM;
        pos[k * 3 + 1] = (z === z ? z : zmin) - zmin;
        pos[k * 3 + 2] = row * dem.cellM;
        uv[k * 2] = col / (dem.n - 1);
        uv[k * 2 + 1] = 1 - row / (dem.n - 1);
      }
    }
    const idx = new Uint32Array((m - 1) * (m - 1) * 6);
    let t = 0;
    for (let j = 0; j < m - 1; j++) {
      for (let i = 0; i < m - 1; i++) {
        const a = j * m + i, b = a + 1, c = a + m, d = c + 1;
        idx[t++] = a; idx[t++] = c; idx[t++] = b;
        idx[t++] = b; idx[t++] = c; idx[t++] = d;
      }
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geom.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geom.setIndex(new THREE.BufferAttribute(idx, 1));
    const tex = new THREE.Texture(this.ortho);
    tex.encoding = THREE.sRGBEncoding;
    tex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    tex.needsUpdate = true;
    this.terrain = new THREE.Mesh(geom, new THREE.MeshBasicMaterial({ map: tex }));
    this.scene.add(this.terrain);
  }

  /** Multiply the greyscale photo by a warm colour (display only), or restore it. */
  setTint(on) {
    this.terrain.material.color = on ? new THREE.Color(0xffb27a).convertSRGBToLinear() : new THREE.Color(1, 1, 1);
  }

  groundY(x, z) {
    const { dem, zmin } = this;
    const v = dem.sample(x / dem.cellM, z / dem.cellM);
    return (v === v ? v : zmin) - zmin;
  }

  /** Drape the planned route and its endpoints on the terrain. */
  setRoute(profile, points) {
    this.routeGroup.clear();
    this.route = null;
    if (!profile || profile.x.length < 2) return;
    const { dem } = this;
    const px = profile.x.map((c) => c * dem.cellM), pz = profile.y.map((r) => r * dem.cellM);
    this.route = { x: px, z: pz, d: profile.d, total: profile.d.at(-1) };

    // Two ribbons draped on the ground: a narrow one for walking, a wide one that stays visible from the overview.
    const step = Math.max(1, Math.round(2 / (profile.d[1] || 1)));
    const ribbon = (half, lift, opacity) => {
      const verts = [], index = [];
      let prev = null;
      for (let i = 0; i < px.length; i += step) {
        const j = Math.min(px.length - 1, i + step);
        const dx = px[j] - px[i], dz = pz[j] - pz[i];
        const len = Math.hypot(dx, dz) || 1;
        const nx = (-dz / len) * half, nz = (dx / len) * half;
        const y = (x, z) => this.groundY(x, z) + lift;
        verts.push(px[i] + nx, y(px[i] + nx, pz[i] + nz), pz[i] + nz, px[i] - nx, y(px[i] - nx, pz[i] - nz), pz[i] - nz);
        const k = verts.length / 3 - 2;
        if (prev !== null) index.push(prev, prev + 1, k, prev + 1, k + 1, k);
        prev = k;
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
      g.setIndex(index);
      const mat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(0x4cc9f0).convertSRGBToLinear(), side: THREE.DoubleSide,
        transparent: opacity < 1, opacity, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      });
      return new THREE.Mesh(g, mat);
    };
    this.ribbonWalk = ribbon(0.25, 0.4, 0.75);
    this.ribbonWide = ribbon(4, 1.5, 0.9);
    this.routeGroup.add(this.ribbonWalk, this.ribbonWide);
    this.#syncRibbons();

    for (const p of points) {
      const x = p.cell[0] * dem.cellM, z = p.cell[1] * dem.cellM, y = this.groundY(x, z);
      const hex = p.kind === 'start' ? 0xf4f6f8 : p.kind === 'goal' ? 0x4cc9f0 : 0xffe08a;
      const color = new THREE.Color(hex).convertSRGBToLinear();
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, 24, 8), new THREE.MeshBasicMaterial({ color }));
      pole.position.set(x, y + 12, z);
      this.routeGroup.add(pole);
    }
    // orbit around the route
    const cx = (Math.min(...px) + Math.max(...px)) / 2, cz = (Math.min(...pz) + Math.max(...pz)) / 2;
    this.orbit.target.set(cx, this.groundY(cx, cz), cz);
    this.orbit.dist = Math.max(300, Math.hypot(Math.max(...px) - Math.min(...px), Math.max(...pz) - Math.min(...pz)) * 1.4);
    this.followS = 0;
    this.following = false;
  }

  #syncRibbons() {
    if (this.ribbonWalk) this.ribbonWalk.visible = this.mode === 'walk';
    if (this.ribbonWide) this.ribbonWide.visible = this.mode === 'orbit';
  }

  setMode(mode) {
    this.mode = mode;
    this.#syncRibbons();
    this.following = false;
    if (document.pointerLockElement) document.exitPointerLock();
  }

  startFollow() {
    if (!this.route) return false;
    this.mode = 'walk';
    this.#syncRibbons();
    this.following = !this.following;
    if (this.following) this.followS = 0;
    return this.following;
  }

  /** Place the walker at the route start, facing along it. */
  goToStart() {
    if (!this.route) return;
    this.pos.set(this.route.x[0], 0, this.route.z[0]);
    const k = Math.min(this.route.x.length - 1, 10);
    this.yaw = Math.atan2(-(this.route.x[k] - this.route.x[0]), -(this.route.z[k] - this.route.z[0]));
  }

  #bindInput() {
    const el = this.renderer.domElement;
    el.addEventListener('click', () => {
      if (this.mode === 'walk' && el.requestPointerLock && !this.following) el.requestPointerLock();
    });
    document.addEventListener('mousemove', (e) => {
      if (this.mode === 'walk' && document.pointerLockElement === el) {
        this.yaw -= e.movementX * 0.0022;
        this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch - e.movementY * 0.0022));
      }
    });
    let drag = null;
    el.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY }; });
    window.addEventListener('pointerup', () => { drag = null; });
    el.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      drag = { x: e.clientX, y: e.clientY };
      if (this.mode === 'orbit') {
        this.orbit.yaw -= dx * 0.005;
        this.orbit.pitch = Math.max(0.08, Math.min(1.5, this.orbit.pitch + dy * 0.005));
      } else if (this.mode === 'walk' && document.pointerLockElement !== el) {
        this.yaw -= dx * 0.004;
        this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch - dy * 0.004));
      }
    });
    el.addEventListener('wheel', (e) => {
      if (this.mode !== 'orbit') return;
      e.preventDefault();
      this.orbit.dist = Math.max(60, Math.min(4000, this.orbit.dist * Math.exp(e.deltaY * 0.0012)));
    }, { passive: false });
    window.addEventListener('keydown', (e) => { if (this.running) this.keys.add(e.code); });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
  }

  resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    this.resize();
    const loop = (t) => {
      if (!this.running) return;
      const dt = Math.min(0.1, (t - this.last) / 1000);
      this.last = t;
      this.#update(dt);
      this.renderer.render(this.scene, this.camera);
      this.#hud();
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.keys.clear();
    if (document.pointerLockElement) document.exitPointerLock();
  }

  #update(dt) {
    const { camera } = this;
    const lim = this.sizeM - 1;
    if (this.mode === 'orbit') {
      const o = this.orbit;
      camera.position.set(
        o.target.x + o.dist * Math.cos(o.pitch) * Math.sin(o.yaw),
        o.target.y + o.dist * Math.sin(o.pitch),
        o.target.z + o.dist * Math.cos(o.pitch) * Math.cos(o.yaw),
      );
      camera.lookAt(o.target);
      return;
    }
    if (this.following && this.route) {
      this.followS += FOLLOW_MS * dt;
      const r = this.route;
      if (this.followS >= r.total) { this.followS = r.total; this.following = false; }
      const at = (s) => {
        let lo = 0, hi = r.d.length - 1;
        while (lo < hi) { const m = (lo + hi) >> 1; if (r.d[m] < s) lo = m + 1; else hi = m; }
        return [r.x[lo], r.z[lo]];
      };
      const [x, z] = at(this.followS);
      const [ax, az] = at(Math.min(r.total, this.followS + 18));
      this.pos.x = x; this.pos.z = z;
      if (Math.hypot(ax - x, az - z) > 1) {
        const target = Math.atan2(-(ax - x), -(az - z));
        let diff = target - this.yaw;
        diff = Math.atan2(Math.sin(diff), Math.cos(diff));
        this.yaw += diff * Math.min(1, dt * 3);
      }
      this.pitch += (-0.08 - this.pitch) * Math.min(1, dt * 2);
    } else {
      const sp = (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') ? RUN_MS : WALK_MS) * dt;
      const f = (this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0) - (this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0);
      const s = (this.keys.has('KeyD') ? 1 : 0) - (this.keys.has('KeyA') ? 1 : 0);
      this.pos.x += (-Math.sin(this.yaw) * f + Math.cos(this.yaw) * s) * sp;
      this.pos.z += (-Math.cos(this.yaw) * f - Math.sin(this.yaw) * s) * sp;
      if (this.keys.has('ArrowLeft')) this.yaw += 1.6 * dt;
      if (this.keys.has('ArrowRight')) this.yaw -= 1.6 * dt;
    }
    this.pos.x = Math.min(lim, Math.max(0, this.pos.x));
    this.pos.z = Math.min(lim, Math.max(0, this.pos.z));
    const ground = this.groundY(this.pos.x, this.pos.z);
    camera.position.set(this.pos.x, ground + EYE_HEIGHT_M, this.pos.z);
    camera.rotation.set(this.pitch, this.yaw, 0);
  }

  #hud() {
    const { dem } = this;
    const px = this.mode === 'orbit' ? this.orbit.target.x : this.pos.x;
    const pz = this.mode === 'orbit' ? this.orbit.target.z : this.pos.z;
    const col = px / dem.cellM, row = pz / dem.cellM;
    const ci = Math.min(dem.n - 1, Math.max(0, Math.round(col))), ri = Math.min(dem.n - 1, Math.max(0, Math.round(row)));
    const elev = dem.sample(col, row);
    const slope = this.slopes[ri * dem.n + ci];
    const heading = ((-this.yaw * 180) / Math.PI % 360 + 360) % 360;
    const lines = [
      formatLatLon(this.geo.cellToLatLon(col, row), 5),
      `elevation ${elev.toFixed(1)} m   slope ${slope.toFixed(1)}°`,
    ];
    if (this.mode === 'walk') lines.push(`heading ${heading.toFixed(0)}° from north`);
    if (this.route && this.mode === 'walk') {
      // nearest route sample for progress
      const r = this.route;
      let best = 0, bd = Infinity;
      for (let i = 0; i < r.x.length; i += 4) {
        const d2 = (r.x[i] - px) ** 2 + (r.z[i] - pz) ** 2;
        if (d2 < bd) { bd = d2; best = i; }
      }
      lines.push(`route ${r.d[best].toFixed(0)} of ${r.total.toFixed(0)} m   off-route ${Math.sqrt(bd).toFixed(0)} m`);
    }
    this.hud.textContent = lines.join('\n');
    this.hud.style.whiteSpace = 'pre';
  }
}
