// Block pictures for the picker and hotbar, drawn from the real models in a small off-screen renderer,
// a few at a time so the app stays responsive.
import * as THREE from 'three';

const SIZE = 80;

export class Icons {
  constructor(mesher, states, reg, atlasTexture) {
    this.mesher = mesher;
    this.states = states;
    this.reg = reg;
    this.cache = new Map();   // id -> data URL
    this.waiting = new Map(); // id -> [callbacks]
    this.queue = [];
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.canvas.height = SIZE;
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, alpha: true, antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(SIZE, SIZE, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setClearColor(0x000000, 0);
    this.scene = new THREE.Scene();
    const s = 0.92;
    this.camera = new THREE.OrthographicCamera(-s, s, s, -s, 0.1, 50);
    // the inventory view: 30 degrees down, 225 degrees round
    const dir = new THREE.Vector3(-1, 0.82, -1).normalize().multiplyScalar(10);
    dir.x = -dir.x; dir.z = -dir.z;
    this.camera.position.copy(dir);
    this.camera.lookAt(0, 0, 0);
    this.material = {
      solid: new THREE.MeshBasicMaterial({ map: atlasTexture, vertexColors: true, alphaTest: 0.5, side: THREE.DoubleSide }),
      trans: new THREE.MeshBasicMaterial({ map: atlasTexture, vertexColors: true, transparent: true, depthWrite: false }),
    };
    this.busy = false;
  }

  /** Calls back with a data URL for the block's picture (now if it is ready). */
  get(id, cb, urgent = false) {
    const ready = this.cache.get(id);
    if (ready) { cb(ready); return; }
    if (!this.waiting.has(id)) { this.waiting.set(id, []); urgent ? this.queue.unshift(id) : this.queue.push(id); }
    else if (urgent) { const i = this.queue.indexOf(id); if (i > 0) { this.queue.splice(i, 1); this.queue.unshift(id); } }
    this.waiting.get(id).push(cb);
    this.pump();
  }

  pump() {
    if (this.busy) return;
    this.busy = true;
    const work = () => {
      const t0 = performance.now();
      while (this.queue.length && performance.now() - t0 < 10) {
        const id = this.queue.shift();
        let url = '';
        try { url = this.draw(id); } catch (e) { console.warn('icon', id, e); }
        this.cache.set(id, url);
        for (const cb of this.waiting.get(id) || []) cb(url);
        this.waiting.delete(id);
      }
      if (this.queue.length) requestAnimationFrame(work); else this.busy = false;
    };
    requestAnimationFrame(work);
  }

  draw(id) {
    const block = this.reg.blocks.get(id);
    if (!block) return '';
    // a sensible state for the picture: facing the viewer, bottom halves, doors with their top
    const props = {};
    if (block.props.get('facing')?.includes('south')) props.facing = 'south';
    if (block.props.get('half')?.includes('lower')) props.half = 'lower';
    if (block.props.get('type')?.includes('bottom') && block.props.get('type')?.includes('double')) props.type = 'bottom';
    if (block.props.get('rotation')) props.rotation = '0';
    const sid = this.states.get(id, props);
    const cells = [[0, 0, 0, sid], ...this.states.companions(sid)];
    // a fence, wall or pane on its own is just a post: show two joined, as the game's inventory does
    if (block.connect && block.connect !== 'wire') cells.push([1, 0, 0, sid]);
    const mesh = this.mesher.previewMesh(cells, this.material, [0, 0, 0], false);
    // centre and scale to fit
    const box = new THREE.Box3().setFromObject(mesh);
    if (box.isEmpty()) return '';
    const size = box.getSize(new THREE.Vector3()), centre = box.getCenter(new THREE.Vector3());
    const span = Math.max(size.x, size.y, size.z, 0.6);
    const holder = new THREE.Group();
    mesh.position.sub(centre);
    holder.add(mesh);
    holder.scale.setScalar(1.05 / span);
    this.scene.add(holder);
    this.renderer.clear();
    this.renderer.render(this.scene, this.camera);
    this.scene.remove(holder);
    mesh.traverse(o => o.geometry && o.geometry.dispose());
    return this.canvas.toDataURL('image/png');
  }
}
