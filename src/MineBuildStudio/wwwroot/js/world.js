// The structure being edited: a sparse grid of state numbers, with undo and redo.

const B = 131072, O = 65536; // 17 bits per axis, coordinates from -65536 to 65535
export const key = (x, y, z) => ((x + O) * B + (y + O)) * B + (z + O);
export function unkey(k) {
  const z = (k % B) - O;
  const t = (k - (z + O)) / B;
  const y = (t % B) - O;
  const x = (t - (y + O)) / B - O;
  return [x, y, z];
}
export const LIMIT = 65000;

const BLOCK_TEXT = /^[a-z0-9_.-]+(?::[a-z0-9_./-]+)?(?:\[[a-z0-9_=, ]*\])?$/;

/** Throws unless the cells are whole numbers inside the editor's space and the palette is block text. */
export function checkStructure(data) {
  if (!data || !Array.isArray(data.cells) || !Array.isArray(data.palette)) throw new Error('That file is not a MineBuild Studio structure.');
  for (const p of data.palette) if (typeof p !== 'string' || !BLOCK_TEXT.test(p.trim())) throw new Error('That structure is damaged (its palette holds something that is not a block).');
  const c = data.cells, n = data.palette.length;
  for (let i = 0; i + 3 < c.length; i += 4) {
    for (let k = 0; k < 3; k++) if (!Number.isInteger(c[i + k]) || Math.abs(c[i + k]) > LIMIT) throw new Error('That structure is damaged or reaches outside the space the editor covers.');
    if (!Number.isInteger(c[i + 3]) || c[i + 3] < 0 || c[i + 3] >= n) throw new Error('That structure is damaged (a block points past its palette).');
  }
}

export class World {
  constructor() {
    this.cells = new Map();
    this.dirty = new Set();   // keys changed since the renderer last looked
    this.undoStack = [];
    this.redoStack = [];
    this.tx = null;
    this.revision = 0;        // bumps on every change (autosave, picture)
    this._bounds = null;
    this.onChange = null;
  }

  get count() { return this.cells.size; }

  get(x, y, z) { return this.cells.get(key(x, y, z)) || 0; }

  /** Set a cell (0 clears it). Returns the old value. Recorded in the open transaction. */
  set(x, y, z, sid) {
    if (Math.abs(x) > LIMIT || Math.abs(y) > LIMIT || Math.abs(z) > LIMIT) return 0;
    const k = key(x, y, z);
    const old = this.cells.get(k) || 0;
    if (old === sid) return old;
    if (sid) this.cells.set(k, sid); else this.cells.delete(k);
    if (this.tx) {
      const rec = this.tx.changes.get(k);
      if (rec) rec[1] = sid; else this.tx.changes.set(k, [old, sid]);
    }
    this.dirty.add(k);
    this._bounds = null;
    return old;
  }

  /** Group the changes that follow into one undo step. */
  begin(label) {
    if (this.tx) this.tx.depth++;
    else this.tx = { label, changes: new Map(), depth: 1 };
  }

  commit() {
    if (!this.tx) return 0;
    if (--this.tx.depth > 0) return 0;
    const tx = this.tx;
    this.tx = null;
    for (const [k, [a, b]] of tx.changes) if (a === b) tx.changes.delete(k);
    if (!tx.changes.size) return 0;
    this.redoStack.length = 0;
    this.pushUndo(tx);
    this.touch();
    return tx.changes.size;
  }

  /** Keep at most 300 steps and about 6 million changed cells of history. */
  pushUndo(tx) {
    this.undoStack.push(tx);
    this.undoCells = (this.undoCells || 0) + tx.changes.size;
    while (this.undoStack.length > 1 && (this.undoStack.length > 300 || this.undoCells > 6_000_000)) this.undoCells -= this.undoStack.shift().changes.size;
  }

  /** Run fn as one undo step. */
  edit(label, fn) {
    this.begin(label);
    try { fn(); } finally { this.commit(); }
  }

  touch() {
    this.revision++;
    if (this.onChange) this.onChange();
  }

  undo() { return this._replay(this.undoStack, this.redoStack, 0); }
  redo() { return this._replay(this.redoStack, this.undoStack, 1); }

  _replay(from, to, side) {
    const tx = from.pop();
    if (!tx) return null;
    if (from === this.undoStack) this.undoCells -= tx.changes.size;
    for (const [k, pair] of tx.changes) {
      const v = pair[side];
      if (v) this.cells.set(k, v); else this.cells.delete(k);
      this.dirty.add(k);
    }
    this._bounds = null;
    if (to === this.undoStack) this.pushUndo(tx); else to.push(tx);
    this.touch();
    return tx.label;
  }

  clear(record = true) {
    if (record) {
      this.edit('Clear', () => { for (const k of [...this.cells.keys()]) { const [x, y, z] = unkey(k); this.set(x, y, z, 0); } });
    } else {
      for (const k of this.cells.keys()) this.dirty.add(k);
      this.cells.clear();
      this.undoStack.length = 0;
      this.redoStack.length = 0;
      this.undoCells = 0;
      this._bounds = null;
      this.touch();
    }
  }

  takeDirty() {
    const d = this.dirty;
    this.dirty = new Set();
    return d;
  }

  /** {min:[x,y,z], max:[x,y,z]} of everything placed, or null when empty. */
  bounds() {
    if (this._bounds !== null) return this._bounds;
    if (!this.cells.size) return (this._bounds = null);
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (const k of this.cells.keys()) {
      const [x, y, z] = unkey(k);
      if (x < x0) x0 = x; if (y < y0) y0 = y; if (z < z0) z0 = z;
      if (x > x1) x1 = x; if (y > y1) y1 = y; if (z > z1) z1 = z;
    }
    return (this._bounds = { min: [x0, y0, z0], max: [x1, y1, z1] });
  }

  *entries() {
    for (const [k, sid] of this.cells) yield [...unkey(k), sid];
  }

  // ------------------------------------------------------------------------------- files

  /** Plain object for saving: info first (the library reads only the head of the file). */
  serialize(states, name, marker) {
    const palette = [], index = new Map(), cells = [];
    for (const [k, sid] of this.cells) {
      let p = index.get(sid);
      if (p === undefined) { p = palette.length; palette.push(states.info(sid).key); index.set(sid, p); }
      const [x, y, z] = unkey(k);
      cells.push(x, y, z, p);
    }
    const b = this.bounds();
    const size = b ? [b.max[0] - b.min[0] + 1, b.max[1] - b.min[1] + 1, b.max[2] - b.min[2] + 1] : [0, 0, 0];
    return { format: 'minebuild-studio', version: 1, name, info: { blocks: this.cells.size, size }, marker, palette, cells };
  }

  /** Replace everything with a saved structure. Returns blocks that this game version does not know. */
  load(states, data) {
    // 'aibuild-studio' is what the app wrote before it was renamed to MineBuild Studio (0.1.0)
    if (!data || (data.format !== 'minebuild-studio' && data.format !== 'aibuild-studio') || !Array.isArray(data.cells) || !Array.isArray(data.palette))
      throw new Error('That file is not a MineBuild Studio structure.');
    checkStructure(data);
    const known = data.palette.map(p => states.parse(p));
    const unknown = [...new Set(data.palette.filter((p, i) => !known[i]))];
    const map = known.map((sid, i) => sid || states.foreign(data.palette[i]));
    for (const k of this.cells.keys()) this.dirty.add(k);
    this.cells.clear();
    const c = data.cells;
    for (let i = 0; i + 3 < c.length; i += 4) {
      const sid = map[c[i + 3]];
      if (sid) { const k = key(c[i], c[i + 1], c[i + 2]); this.cells.set(k, sid); this.dirty.add(k); }
    }
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.undoCells = 0;
    this._bounds = null;
    this.touch();
    return unknown;
  }
}
