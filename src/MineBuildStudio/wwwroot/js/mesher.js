// Turns the grid into GPU meshes, 16x16x16 cells at a time: hidden faces dropped, game-style face
// shading and soft corner shadows, solid and see-through faces in separate meshes.
import * as THREE from 'three';
import { key, unkey } from './world.js';
import { DIRS, DIR_VEC } from './registry.js';

const OPP = [1, 0, 3, 2, 5, 4];
const AO_CURVE = [0.42, 0.6, 0.8, 1].map(v => Math.pow(v, 2.2));
const AXES = [[1, 2], [1, 2], [0, 1], [0, 1], [2, 1], [2, 1]]; // tangent axes per face direction (not used for order)
void AXES;

class Buffers {
  constructor() { this.pos = []; this.uv = []; this.col = []; this.idx = []; this.n = 0; }
  toGeometry() {
    if (!this.n) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.n > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
    g.computeBoundingSphere();
    return g;
  }
}

export class Mesher {
  constructor(world, reg, states, root, materials) {
    this.world = world;
    this.reg = reg;
    this.states = states;
    this.root = root;
    this.mat = materials;
    this.chunks = new Map();
    this.pending = new Set();
    this.clipY = null;
    this.ao = true;
  }

  /** Pull the world's changed cells and queue every chunk they (or their neighbours' looks) touch. */
  sync() {
    const dirty = this.world.takeDirty();
    for (const k of dirty) {
      const [x, y, z] = unkey(k);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++)
        this.pending.add(key((x + dx) >> 4, (y + dy) >> 4, (z + dz) >> 4));
    }
  }

  rebuildAll() {
    for (const k of this.world.cells.keys()) { const [x, y, z] = unkey(k); this.pending.add(key(x >> 4, y >> 4, z >> 4)); }
    for (const k of this.chunks.keys()) this.pending.add(k);
  }

  setClip(y) {
    if (this.clipY === y) return;
    this.clipY = y;
    this.rebuildAll();
  }

  /** Rebuild queued chunks for up to `budget` ms. Returns how many are left. */
  update(budget = 12) {
    if (!this.pending.size) return 0;
    const t0 = performance.now();
    for (const ck of this.pending) {
      this.pending.delete(ck);
      this.buildChunk(ck);
      if (performance.now() - t0 > budget) break;
    }
    return this.pending.size;
  }

  buildChunk(ck) {
    const [cx, cy, cz] = unkey(ck);
    const ox = cx * 16, oy = cy * 16, oz = cz * 16;
    const clip = this.clipY;
    const w = this.world;
    const get = (x, y, z) => (clip !== null && y > clip) ? 0 : w.get(x, y, z);
    const cells = [];
    if (clip === null || oy <= clip) {
      for (let y = oy; y < oy + 16; y++) {
        if (clip !== null && y > clip) break;
        for (let z = oz; z < oz + 16; z++) for (let x = ox; x < ox + 16; x++) {
          const sid = w.get(x, y, z);
          if (sid) cells.push(x, y, z, sid);
        }
      }
    }
    const old = this.chunks.get(ck);
    if (old) {
      for (const m of [old.solid, old.trans]) if (m) { this.root.remove(m); m.geometry.dispose(); }
      this.chunks.delete(ck);
    }
    if (!cells.length) return;
    const { solid, trans } = this.emit(cells, get, [ox, oy, oz], this.ao);
    const entry = { solid: null, trans: null };
    const gs = solid.toGeometry(), gt = trans.toGeometry();
    if (gs) { entry.solid = new THREE.Mesh(gs, this.mat.solid); entry.solid.position.set(ox, oy, oz); entry.solid.matrixAutoUpdate = false; entry.solid.updateMatrix(); this.root.add(entry.solid); }
    if (gt) { entry.trans = new THREE.Mesh(gt, this.mat.trans); entry.trans.position.set(ox, oy, oz); entry.trans.renderOrder = 1; entry.trans.matrixAutoUpdate = false; entry.trans.updateMatrix(); this.root.add(entry.trans); }
    this.chunks.set(ck, entry);
  }

  /** A stand-alone mesh for a handful of cells (previews, icons). cells: [[x,y,z,sid], ...] */
  previewMesh(cells, material, origin = [0, 0, 0], ao = false) {
    const map = new Map();
    const flat = [];
    for (const [x, y, z, sid] of cells) { if (!sid) continue; map.set(key(x, y, z), sid); flat.push(x, y, z, sid); }
    const get = (x, y, z) => map.get(key(x, y, z)) || 0;
    const { solid, trans } = this.emit(flat, get, origin, ao);
    const group = new THREE.Group();
    const gs = solid.toGeometry(), gt = trans.toGeometry();
    if (gs) group.add(new THREE.Mesh(gs, material.solid || material));
    if (gt) { const m = new THREE.Mesh(gt, material.trans || material); m.renderOrder = 2; group.add(m); }
    group.position.set(origin[0], origin[1], origin[2]);
    return group;
  }

  /** Writes the faces of `cells` (flat x,y,z,sid list) into solid and see-through buffers. */
  emit(cells, get, origin, ao) {
    const reg = this.reg, states = this.states;
    const solid = new Buffers(), trans = new Buffers();
    const cache = new Map();
    const bakedAt = (x, y, z) => {
      const k = key(x, y, z);
      let v = cache.get(k);
      if (v !== undefined) return v;
      const sid = get(x, y, z);
      if (!sid) { cache.set(k, null); return null; }
      const info = states.info(sid);
      if (!info._full) info._full = reg.fullProps(info.block, info.props);
      let full = info._full;
      const disp = states.displayProps(sid, (dx, dy, dz) => get(x + dx, y + dy, z + dz));
      if (disp) full = { ...full, ...disp };
      if (info.block._random === undefined) info.block._random = hasRandom(info.block);
      const hash = info.block._random ? ((x * 3129871) ^ (z * 116129781) ^ (y * 52813)) >>> 0 & 3 : 0;
      v = { block: info.block, b: reg.bake(info.block, full, hash) };
      cache.set(k, v);
      return v;
    };
    const solidAt = (x, y, z) => { const n = bakedAt(x, y, z); return !!(n && n.b.solid); };

    for (let i = 0; i < cells.length; i += 4) {
      const x = cells[i], y = cells[i + 1], z = cells[i + 2];
      const cur = bakedAt(x, y, z);
      if (!cur) continue;
      const lx = x - origin[0], ly = y - origin[1], lz = z - origin[2];
      for (const q of cur.b.quads) {
        if (q.cull >= 0) {
          const d = DIR_VEC[DIRS[q.cull]];
          const nb = bakedAt(x + d[0], y + d[1], z + d[2]);
          if (nb && (nb.b.occ[OPP[q.cull]] ||
              (nb.block === cur.block && ((cur.b.cube && nb.b.cube) || cur.block.fluid)))) continue;
        }
        const buf = q.cls === 'translucent' ? trans : solid;
        const a = [3, 3, 3, 3];
        if (ao && q.ao) {
          const n = DIR_VEC[DIRS[q.dir]];
          const axis = n[0] ? 0 : n[1] ? 1 : 2;
          const t1 = axis === 0 ? 1 : 0, t2 = axis === 2 ? 1 : 2;
          const L = [x + n[0], y + n[1], z + n[2]];
          for (let v = 0; v < 4; v++) {
            const p = [q.pos[v * 3], q.pos[v * 3 + 1], q.pos[v * 3 + 2]];
            const s1 = p[t1] > 0.5 ? 1 : -1, s2 = p[t2] > 0.5 ? 1 : -1;
            const A = L.slice(); A[t1] += s1;
            const Bc = L.slice(); Bc[t2] += s2;
            const C = L.slice(); C[t1] += s1; C[t2] += s2;
            const o1 = solidAt(A[0], A[1], A[2]), o2 = solidAt(Bc[0], Bc[1], Bc[2]);
            a[v] = o1 && o2 ? 0 : 3 - (o1 + o2 + solidAt(C[0], C[1], C[2]));
          }
        }
        const base = buf.n;
        for (let v = 0; v < 4; v++) {
          buf.pos.push(lx + q.pos[v * 3], ly + q.pos[v * 3 + 1], lz + q.pos[v * 3 + 2]);
          buf.uv.push(q.uvs[v * 2], q.uvs[v * 2 + 1]);
          const f = AO_CURVE[a[v]];
          buf.col.push(q.color[0] * f, q.color[1] * f, q.color[2] * f);
        }
        if (a[0] + a[2] >= a[1] + a[3]) buf.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
        else buf.idx.push(base + 1, base + 2, base + 3, base + 1, base + 3, base);
        buf.n += 4;
      }
    }
    return { solid, trans };
  }

  dispose() {
    for (const e of this.chunks.values()) for (const m of [e.solid, e.trans]) if (m) { this.root.remove(m); m.geometry.dispose(); }
    this.chunks.clear();
  }
}

function hasRandom(block) {
  if (block.variants) return block.variants.some(v => Array.isArray(v.value) && v.value.length > 1);
  if (block.multipart) return block.multipart.some(p => Array.isArray(p.apply) && p.apply.length > 1);
  return false;
}
