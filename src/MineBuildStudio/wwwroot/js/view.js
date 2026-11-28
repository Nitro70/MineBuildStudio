// The 3D view: renderer, an orbit camera that eases, the grid, the "you stand here" marker,
// outline boxes, and picking cells under the mouse.
import * as THREE from 'three';

const ACCENT = 0x5aa9ff;

export class View {
  constructor(canvas, atlasTexture) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, preserveDrawingBuffer: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setClearColor(0x000000, 1);
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(0x000000, 260, 900);
    this.camera = new THREE.PerspectiveCamera(50, 1, 0.1, 4000);

    this.materials = {
      solid: new THREE.MeshBasicMaterial({ map: atlasTexture, vertexColors: true, alphaTest: 0.5 }),
      trans: new THREE.MeshBasicMaterial({ map: atlasTexture, vertexColors: true, transparent: true, depthWrite: false }),
    };
    this.ghostMaterial = new THREE.MeshBasicMaterial({ map: atlasTexture, vertexColors: true, transparent: true, opacity: 0.55, depthWrite: false, alphaTest: 0.05 });

    this.blocks = new THREE.Group();
    this.scene.add(this.blocks);

    // camera: eased towards the goal values
    this.goal = { target: new THREE.Vector3(0.5, 0, -6), yaw: 0.55, pitch: 0.62, dist: 34 };
    this.cur = { target: this.goal.target.clone(), yaw: this.goal.yaw, pitch: this.goal.pitch, dist: this.goal.dist };

    this.makeGrid();
    this.makeMarker();
    this.makeOverlays();

    this.needsRender = true;
    this.keys = new Set();
    this.onFrame = null;
    this.resize();
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    let last = performance.now();
    const loop = (t) => {
      requestAnimationFrame(loop); // first, so one bad frame can never stop the view
      const dt = Math.min(0.05, (t - last) / 1000);
      last = t;
      try {
        if (this.onFrame) this.onFrame(dt);
        this.step(dt);
        if (this.needsRender) { this.needsRender = false; this.renderer.render(this.scene, this.camera); this.afterRender && this.afterRender(); }
      } catch (e) {
        if (!this.loopError) { this.loopError = true; console.error(e); (window.__mbsErrors || []).push('frame: ' + (e && e.message)); }
      }
    };
    requestAnimationFrame(loop);
  }

  resize() {
    const el = this.canvas.parentElement;
    const w = Math.max(1, el.clientWidth), h = Math.max(1, el.clientHeight);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.needsRender = true;
  }

  // ------------------------------------------------------------------------------------ camera

  step(dt) {
    // keyboard flight (WASD, Q/E)
    const k = this.keys;
    if (k.size) {
      const f = this.forward(), r = new THREE.Vector3(-f.z, 0, f.x);
      const speed = Math.max(6, this.goal.dist * 1.1) * dt * (k.has('shift') ? 2.5 : 1);
      const move = new THREE.Vector3();
      if (k.has('w')) move.add(f);
      if (k.has('s')) move.sub(f);
      if (k.has('d')) move.add(r);
      if (k.has('a')) move.sub(r);
      if (k.has('e')) move.y += 1;
      if (k.has('q')) move.y -= 1;
      if (move.lengthSq()) this.goal.target.addScaledVector(move.normalize(), speed);
    }
    const g = this.goal, c = this.cur;
    const a = 1 - Math.exp(-dt * 16);
    const before = c.target.x + c.target.y + c.target.z + c.yaw + c.pitch + c.dist;
    c.target.lerp(g.target, a);
    c.yaw += (g.yaw - c.yaw) * a;
    c.pitch += (g.pitch - c.pitch) * a;
    c.dist += (g.dist - c.dist) * a;
    const after = c.target.x + c.target.y + c.target.z + c.yaw + c.pitch + c.dist;
    if (Math.abs(after - before) > 1e-5) this.needsRender = true;
    const cp = Math.cos(c.pitch);
    this.camera.position.set(
      c.target.x + c.dist * cp * Math.sin(c.yaw),
      c.target.y + c.dist * Math.sin(c.pitch),
      c.target.z + c.dist * cp * Math.cos(c.yaw));
    this.camera.lookAt(c.target);
    this.camera.updateMatrixWorld();
    // keep the grid around what we look at
    const gx = Math.round(c.target.x / 16) * 16, gz = Math.round(c.target.z / 16) * 16;
    if (this.grid.position.x !== gx || this.grid.position.z !== gz) { this.grid.position.set(gx, -0.003, gz); this.needsRender = true; }
    this.gridFine.visible = c.dist < 140;
  }

  /** Horizontal unit vector the camera looks along. */
  forward() {
    const v = new THREE.Vector3(-Math.sin(this.cur.yaw), 0, -Math.cos(this.cur.yaw));
    return v.normalize();
  }

  /** Compass word for where the camera looks: north, east, south or west. */
  lookDir() {
    const f = this.forward();
    if (Math.abs(f.x) > Math.abs(f.z)) return f.x > 0 ? 'east' : 'west';
    return f.z > 0 ? 'south' : 'north';
  }

  orbit(dx, dy) {
    this.goal.yaw -= dx * 0.0055;
    this.goal.pitch = Math.max(-1.5, Math.min(1.5, this.goal.pitch + dy * 0.0055));
    this.cur.yaw = this.goal.yaw; this.cur.pitch = this.goal.pitch;
    this.needsRender = true;
  }

  pan(dx, dy) {
    const s = this.cur.dist * 0.0016;
    const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 1);
    this.goal.target.addScaledVector(right, -dx * s).addScaledVector(up, dy * s);
    this.cur.target.copy(this.goal.target);
    this.needsRender = true;
  }

  zoom(deltaY, toward) {
    const old = this.goal.dist;
    const next = Math.max(2.5, Math.min(900, old * Math.exp(deltaY * 0.0012)));
    if (toward && next < old) this.goal.target.lerp(toward, (1 - next / old) * 0.9);
    this.goal.dist = next;
    this.needsRender = true;
  }

  frame(min, max) {
    const c = new THREE.Vector3((min[0] + max[0] + 1) / 2, (min[1] + max[1] + 1) / 2, (min[2] + max[2] + 1) / 2);
    const size = Math.max(max[0] - min[0] + 1, max[1] - min[1] + 1, max[2] - min[2] + 1);
    this.goal.target.copy(c);
    this.goal.dist = Math.max(10, size * 1.7 + 6);
    this.needsRender = true;
  }

  // ------------------------------------------------------------------------------------ scene pieces

  makeGrid() {
    const group = new THREE.Group();
    const lines = (size, step, color, opacity) => {
      const pts = [];
      for (let i = -size; i <= size; i += step) { pts.push(i, 0, -size, i, 0, size, -size, 0, i, size, 0, i); }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      return new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false, fog: true }));
    };
    this.gridFine = lines(160, 1, 0xffffff, 0.055);
    group.add(this.gridFine);
    group.add(lines(160, 16, 0xffffff, 0.12));
    this.grid = group;
    this.grid.position.y = -0.003;
    this.scene.add(group);
  }

  makeMarker() {
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.6, 1.8, 0.6),
      new THREE.MeshBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.22, depthWrite: false }));
    body.position.set(0.5, 0.9, 0.5);
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(body.geometry), new THREE.LineBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.9 }));
    edges.position.copy(body.position);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), new THREE.MeshBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.55, depthWrite: false }));
    head.position.set(0.5, 1.6, 0.5);
    // arrow on the ground: which way "forward" is
    const shape = new THREE.Shape();
    shape.moveTo(0, -1.6); shape.lineTo(0.55, -0.7); shape.lineTo(0.2, -0.7); shape.lineTo(0.2, -0.15);
    shape.lineTo(-0.2, -0.15); shape.lineTo(-0.2, -0.7); shape.lineTo(-0.55, -0.7); shape.closePath();
    const arrow = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false }));
    arrow.rotation.x = Math.PI / 2;
    arrow.position.set(0.5, 0.02, 0.5);
    g.add(body, edges, head, arrow);
    g.renderOrder = 3;
    this.marker = g;
    this.scene.add(g);
  }

  setMarker(p) { this.marker.position.set(p[0], p[1], p[2]); this.needsRender = true; }

  makeOverlays() {
    const box = this.makeBox = (color, opacity, fillOpacity) => {
      const g = new THREE.Group();
      const geo = new THREE.BoxGeometry(1, 1, 1);
      geo.translate(0.5, 0.5, 0.5);
      const fill = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: fillOpacity, depthWrite: false }));
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthTest: true }));
      const front = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color, transparent: true, opacity: opacity * 0.28, depthTest: false }));
      fill.renderOrder = 4; edges.renderOrder = 5; front.renderOrder = 6;
      g.add(fill, edges, front);
      g.visible = false;
      this.scene.add(g);
      return g;
    };
    this.hoverBox = box(0xffffff, 0.9, 0.0);
    this.dragBox = box(ACCENT, 1, 0.14);
    this.selBoxes = []; // one outline per box in the selection
    this.cursorBox = box(0xffd24a, 1, 0.1);
    this.ghost = new THREE.Group();
    this.ghost.renderOrder = 7;
    this.scene.add(this.ghost);
  }

  showBox(box, min, max, color) {
    if (!min) { if (box.visible) { box.visible = false; this.needsRender = true; } return; }
    const s = 0.012;
    box.position.set(min[0] - s, min[1] - s, min[2] - s);
    box.scale.set(max[0] - min[0] + 1 + 2 * s, max[1] - min[1] + 1 + 2 * s, max[2] - min[2] + 1 + 2 * s);
    if (color !== undefined) for (const c of box.children) c.material.color.setHex(color);
    box.visible = true;
    this.needsRender = true;
  }

  /** Show a list of {min, max} boxes, growing the pool of outlines as needed. */
  showBoxes(pool, boxes) {
    while (pool.length < boxes.length) pool.push(this.makeBox(0x46e3d1, 1, 0.07));
    pool.forEach((b, i) => this.showBox(b, boxes[i]?.min ?? null, boxes[i]?.max));
    this.needsRender = true;
  }

  setGhost(obj) {
    for (const c of [...this.ghost.children]) { this.ghost.remove(c); c.traverse(o => o.geometry && o.geometry.dispose()); }
    if (obj) this.ghost.add(obj);
    this.needsRender = true;
  }

  /** Screen position (px, relative to the canvas) of a world point, or null behind the camera. */
  project(p) {
    const v = new THREE.Vector3(p[0], p[1], p[2]).project(this.camera);
    if (v.z > 1) return null;
    const r = this.canvas.getBoundingClientRect();
    return [(v.x + 1) / 2 * r.width, (1 - v.y) / 2 * r.height];
  }

  // ------------------------------------------------------------------------------------ picking

  ray(clientX, clientY) {
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, this.camera);
    return rc.ray;
  }

  /**
   * First filled cell along the ray (voxel walk), or the ground (y = 0) if that comes first.
   * Returns { cell, normal, point, ground } or null.
   */
  pick(ray, solid, maxDist = 1200) {
    const o = ray.origin, d = ray.direction;
    let x = Math.floor(o.x), y = Math.floor(o.y), z = Math.floor(o.z);
    const sx = Math.sign(d.x), sy = Math.sign(d.y), sz = Math.sign(d.z);
    const tdx = sx ? Math.abs(1 / d.x) : Infinity, tdy = sy ? Math.abs(1 / d.y) : Infinity, tdz = sz ? Math.abs(1 / d.z) : Infinity;
    let tx = sx ? ((sx > 0 ? x + 1 - o.x : o.x - x) * tdx) : Infinity;
    let ty = sy ? ((sy > 0 ? y + 1 - o.y : o.y - y) * tdy) : Infinity;
    let tz = sz ? ((sz > 0 ? z + 1 - o.z : o.z - z) * tdz) : Infinity;
    const groundT = d.y < 0 && o.y > 0 ? -o.y / d.y : Infinity;
    let t = 0, normal = [0, 0, 0];
    for (let i = 0; i < 4000 && t <= maxDist; i++) {
      if (t > groundT) break;
      if (solid(x, y, z)) {
        const p = o.clone().addScaledVector(d, t);
        return { cell: [x, y, z], normal, point: [p.x, p.y, p.z], ground: false, dist: t };
      }
      if (tx < ty && tx < tz) { x += sx; t = tx; tx += tdx; normal = [-sx, 0, 0]; }
      else if (ty < tz) { y += sy; t = ty; ty += tdy; normal = [0, -sy, 0]; }
      else { z += sz; t = tz; tz += tdz; normal = [0, 0, -sz]; }
    }
    if (groundT <= maxDist) {
      const p = o.clone().addScaledVector(d, groundT);
      return { cell: [Math.floor(p.x), -1, Math.floor(p.z)], normal: [0, 1, 0], point: [p.x, 0, p.z], ground: true, dist: groundT };
    }
    return null;
  }

  /** Where the ray meets the plane coord[axis] = value. */
  planeHit(ray, axis, value) {
    const o = [ray.origin.x, ray.origin.y, ray.origin.z], d = [ray.direction.x, ray.direction.y, ray.direction.z];
    if (Math.abs(d[axis]) < 1e-6) return null;
    const t = (value - o[axis]) / d[axis];
    if (t < 0) return null;
    return [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t];
  }

  // ------------------------------------------------------------------------------------ pictures

  /** A picture of the structure from a three-quarter view, as a PNG data URL. */
  snapshot(min, max, w = 640, h = 400) {
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    canvas.getContext('2d').putImageData(this.snapshotImage(min, max, w, h), 0, 0);
    return canvas.toDataURL('image/png');
  }

  /** A picture of the blocks between min and max, from above at an angle, on a clear background. */
  snapshotImage(min, max, w, h) {
    const cam = new THREE.PerspectiveCamera(36, w / h, 0.1, 5000);
    const c = new THREE.Vector3((min[0] + max[0] + 1) / 2, (min[1] + max[1] + 1) / 2, (min[2] + max[2] + 1) / 2);
    const size = new THREE.Vector3(max[0] - min[0] + 1, max[1] - min[1] + 1, max[2] - min[2] + 1);
    const radius = size.length() / 2;
    const dist = radius / Math.sin((cam.fov * Math.PI / 180) / 2) * 1.02;
    const dir = new THREE.Vector3(0.9, 0.75, 1).normalize();
    cam.position.copy(c).addScaledVector(dir, dist);
    cam.lookAt(c);
    const hidden = [this.grid, this.marker, this.hoverBox, this.dragBox, ...this.selBoxes, this.cursorBox, this.ghost].filter(o => o.visible);
    hidden.forEach(o => (o.visible = false));
    const fog = this.scene.fog;
    this.scene.fog = null;
    const rt = new THREE.WebGLRenderTarget(w, h, { samples: 4, colorSpace: THREE.SRGBColorSpace });
    this.renderer.setRenderTarget(rt);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.clear();
    this.renderer.render(this.scene, cam);
    const px = new Uint8Array(w * h * 4);
    this.renderer.readRenderTargetPixels(rt, 0, 0, w, h, px);
    this.renderer.setRenderTarget(null);
    this.renderer.setClearColor(0x000000, 1);
    rt.dispose();
    this.scene.fog = fog;
    hidden.forEach(o => (o.visible = true));
    this.needsRender = true;
    const img = new ImageData(w, h);
    for (let y = 0; y < h; y++) img.data.set(px.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
    return img;
  }
}
