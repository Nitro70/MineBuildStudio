// Tools and input: placing, filling by dragging, erasing, painting, selecting, copying and pasting,
// the keyboard cursor, the hotbar and the "you stand here" marker.
import { HORIZONTAL, OPPOSITE, DIR_VEC } from './registry.js';
import { key } from './world.js';

const MAX_FILL = 2_000_000;
const ORIENT_PROPS = new Set(['facing', 'axis', 'half', 'rotation', 'face', 'hanging', 'part', 'shape', 'orientation', 'hinge']);
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const same = (a, b) => a && b && a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

export class Editor {
  constructor({ view, world, states, reg, mesher }) {
    Object.assign(this, { view, world, states, reg, mesher });
    this.tool = 'build';
    this.hotbar = Array.from({ length: 9 }, () => null);
    this.slot = 0;
    this.turns = 0;
    this.flip = false;
    this.fillEmptyOnly = true;
    this.marker = [0, 0, 0];
    this.markerMode = false;
    this.selection = null;
    this.clipboard = null;
    this.pasting = false;
    this.drag = null;
    this.hover = null;
    this.cursor = null;
    this.cursorAnchor = null;
    this.selAnchor = null;   // the block the last Select click started from; Shift + click selects from here
    this.shiftHeld = false;
    this.ctrlHeld = false;
    this.rangeLabel = false;
    this.spaceDown = false;
    this.clipY = null;
    this.listeners = new Map();
    this.ghostKey = '';
    this.lastPointer = null;
    this.bindPointer();
  }

  on(name, fn) { (this.listeners.get(name) || this.listeners.set(name, []).get(name)).push(fn); }
  emit(name, ...a) { for (const fn of this.listeners.get(name) || []) fn(...a); }
  toast(msg, kind) { this.emit('toast', msg, kind); }

  // ------------------------------------------------------------------------------------ current block

  get current() { return this.hotbar[this.slot]; }

  setSlot(i) { this.slot = i; this.turns = 0; this.flip = false; this.emit('hotbar'); this.emit('block'); this.refreshHover(); }

  /** Put a block in the selected hotbar slot (or the first slot that already holds it). */
  choose(id, pinned = {}) {
    const existing = this.hotbar.findIndex(h => h && h.id === id && JSON.stringify(h.pinned) === JSON.stringify(pinned));
    if (existing >= 0) this.slot = existing;
    else this.hotbar[this.slot] = { id, pinned: { ...pinned } };
    this.turns = 0; this.flip = false;
    if (this.tool === 'erase' || this.tool === 'pick' || this.tool === 'select') this.setTool('build');
    this.emit('hotbar'); this.emit('block');
    this.refreshHover();
  }

  setPinned(prop, value) {
    const cur = this.current;
    if (!cur) return;
    if (value === null) delete cur.pinned[prop]; else cur.pinned[prop] = value;
    this.emit('hotbar'); this.emit('block');
    this.refreshHover();
  }

  setTool(t) {
    if (this.pasting && t !== 'build') this.endPaste();
    this.tool = t;
    this.markerMode = false;
    this.cancelDrag();
    this.emit('tool');
    this.refreshHover();
  }

  orientCtx(hit) {
    const cell = hit.cell;
    const frac = hit.point ? [hit.point[0] - cell[0], hit.point[1] - cell[1], hit.point[2] - cell[2]] : [0.5, 0.5, 0.5];
    return { normal: hit.normal, frac, look: this.view.lookDir(), turns: this.turns, flip: this.flip, pinned: this.current?.pinned };
  }

  stateFor(hit) {
    if (!this.current) return 0;
    return this.states.orient(this.current.id, this.orientCtx(hit));
  }

  // ------------------------------------------------------------------------------------ world edits

  solidAt = (x, y, z) => (this.clipY === null || y <= this.clipY) && this.world.get(x, y, z) !== 0;

  placeOne(cell, sid) {
    if (!sid) return false;
    if (this.world.get(...cell)) return false;
    this.world.edit('Place', () => {
      this.world.set(...cell, sid);
      for (const [dx, dy, dz, csid] of this.states.companions(sid)) {
        const c = add(cell, [dx, dy, dz]);
        if (!this.world.get(...c)) this.world.set(...c, csid);
      }
    });
    return true;
  }

  removeOne(cell) {
    const sid = this.world.get(...cell);
    if (!sid) return false;
    this.world.edit('Erase', () => {
      this.world.set(...cell, 0);
      const off = this.states.partnerOffset(sid);
      if (off) {
        const p = add(cell, off);
        const other = this.world.get(...p);
        if (other && this.states.info(other).id === this.states.info(sid).id) this.world.set(...p, 0);
      }
    });
    return true;
  }

  paintOne(cell) {
    const sid = this.world.get(...cell);
    if (!sid || !this.current) return false;
    const next = this.states.repaint(sid, this.current.id, this.current.pinned);
    if (next === sid) return false;
    this.world.edit('Paint', () => this.world.set(...cell, next));
    return true;
  }

  forBox(min, max, fn) {
    for (let y = min[1]; y <= max[1]; y++) for (let z = min[2]; z <= max[2]; z++) for (let x = min[0]; x <= max[0]; x++) fn(x, y, z);
  }

  static volume(min, max) { return (max[0] - min[0] + 1) * (max[1] - min[1] + 1) * (max[2] - min[2] + 1); }

  fillBox(min, max, sid, onlyEmpty, label = 'Fill') {
    if (Editor.volume(min, max) > MAX_FILL) { this.toast(`That is ${Editor.volume(min, max).toLocaleString()} cells; the limit for one fill is ${MAX_FILL.toLocaleString()}.`, 'bad'); return 0; }
    let n = 0;
    this.world.edit(label, () => this.forBox(min, max, (x, y, z) => {
      if (onlyEmpty && this.world.get(x, y, z)) return;
      if (this.world.get(x, y, z) !== sid) { this.world.set(x, y, z, sid); n++; }
    }));
    return n;
  }

  /** Filled cells inside a box, walking whichever is smaller: the box or the whole structure. */
  cellsIn(min, max) {
    const out = [];
    if (Editor.volume(min, max) > this.world.count * 2) {
      for (const [x, y, z, sid] of this.world.entries())
        if (x >= min[0] && x <= max[0] && y >= min[1] && y <= max[1] && z >= min[2] && z <= max[2]) out.push([x, y, z, sid]);
    } else {
      this.forBox(min, max, (x, y, z) => { const sid = this.world.get(x, y, z); if (sid) out.push([x, y, z, sid]); });
    }
    return out;
  }

  clearCells(cells, label) {
    if (!cells.length) return 0;
    this.world.edit(label, () => { for (const [x, y, z] of cells) this.world.set(x, y, z, 0); });
    return cells.length;
  }

  clearBox(min, max, label = 'Erase') { return this.clearCells(this.cellsIn(min, max), label); }

  paintBox(min, max) {
    if (!this.current) return 0;
    let n = 0;
    this.world.edit('Paint', () => this.forBox(min, max, (x, y, z) => {
      const sid = this.world.get(x, y, z);
      if (!sid) return;
      const next = this.states.repaint(sid, this.current.id, this.current.pinned);
      if (next !== sid) { this.world.set(x, y, z, next); n++; }
    }));
    return n;
  }

  pickAt(cell) {
    const sid = this.world.get(...cell);
    if (!sid) return;
    const s = this.states.info(sid);
    if (s.foreign) { this.toast(`${s.key} is not in this Minecraft version, so it cannot be picked.`, 'bad'); return; }
    const pinned = {};
    for (const [k, v] of Object.entries(s.props)) {
      if (ORIENT_PROPS.has(k) || k === 'persistent') continue;
      if (k === 'type' && (v === 'top' || v === 'bottom')) continue;
      pinned[k] = v;
    }
    let id = s.id;
    // picking a wall torch gives the torch
    for (const b of this.reg.blocks.values()) if (b.wallId === id) { id = b.id; break; }
    this.choose(id, pinned);
    this.toast(`Picked ${this.reg.blocks.get(id).name}`);
  }

  undo() { const l = this.world.undo(); if (l) this.toast('Undid ' + l.toLowerCase()); this.refreshHover(); }
  redo() { const l = this.world.redo(); if (l) this.toast('Redid ' + l.toLowerCase()); this.refreshHover(); }

  // ------------------------------------------------------------------------------------ mouse

  bindPointer() {
    const c = this.view.canvas;
    c.addEventListener('contextmenu', e => e.preventDefault());
    c.addEventListener('pointerdown', e => this.pointerDown(e));
    c.addEventListener('pointermove', e => this.pointerMove(e));
    c.addEventListener('pointerup', e => this.pointerUp(e));
    c.addEventListener('pointerleave', () => { if (!this.drag && !this.press) { this.hover = null; this.showHover(); } });
    c.addEventListener('wheel', e => this.wheel(e), { passive: false });
  }

  hitAt(e) {
    const ray = this.view.ray(e.clientX, e.clientY);
    return { ray, hit: this.view.pick(ray, this.solidAt) };
  }

  pointerDown(e) {
    this.view.canvas.focus();
    try { this.view.canvas.setPointerCapture(e.pointerId); } catch { /* capture is a nicety, never a reason to drop the click */ }
    this.press = { button: e.button, x: e.clientX, y: e.clientY, moved: false, shift: e.shiftKey };
    if (e.button !== 0) return;
    const { hit } = this.hitAt(e);
    if (!hit) return;
    if (this.markerMode) {
      const c = hit.ground ? add(hit.cell, hit.normal) : add(hit.cell, hit.normal);
      this.setMarker(c);
      this.markerMode = false;
      this.emit('tool');
      this.press = null;
      return;
    }
    if (this.pasting) { this.applyPaste(this.pasteOrigin(hit)); this.press = null; return; }
    if (this.tool === 'pick' || e.altKey) { if (!hit.ground) this.pickAt(hit.cell); this.press = null; return; }
    if (this.tool !== 'select' && this.tool !== 'build' && hit.ground) { this.press = null; return; }
    if (this.tool === 'select' && e.shiftKey && this.rangeAnchor()) { this.selectRange(hit, e.ctrlKey || e.metaKey); this.press = null; return; }
    this.startDrag(hit, e.ctrlKey || e.metaKey);
  }

  pointerMove(e) {
    this.lastPointer = e;
    this.shiftHeld = e.shiftKey;
    this.ctrlHeld = e.ctrlKey || e.metaKey;
    const p = this.press;
    if (p) {
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      if (!p.moved && Math.hypot(dx, dy) > 4) p.moved = true;
      if (p.button === 2 && p.moved) {
        if (e.shiftKey) this.view.pan(e.movementX, e.movementY); else this.view.orbit(e.movementX, e.movementY);
        return;
      }
      if (p.button === 1 && p.moved) { this.view.pan(e.movementX, e.movementY); return; }
      if (p.button === 0 && this.drag) { this.moveDrag(this.view.ray(e.clientX, e.clientY)); return; }
    }
    this.updateHover(e);
  }

  pointerUp(e) {
    const p = this.press;
    this.press = null;
    try { this.view.canvas.releasePointerCapture(e.pointerId); } catch { /* already released */ }
    if (!p) return;
    if (p.button === 2 && !p.moved) {
      // right click: quick erase
      const { hit } = this.hitAt(e);
      if (hit && !hit.ground) this.removeOne(hit.cell);
      this.updateHover(e);
    } else if (p.button === 1 && !p.moved) {
      const { hit } = this.hitAt(e);
      if (hit && !hit.ground) this.pickAt(hit.cell);
    } else if (p.button === 0 && this.drag) {
      this.finishDrag(!p.moved);
      this.updateHover(e);
    }
  }

  wheel(e) {
    e.preventDefault();
    if (this.drag) { this.changeDepth(e.deltaY < 0 ? 1 : -1); return; }
    const { hit } = this.hitAt(e);
    this.view.zoom(e.deltaY, hit ? new (this.view.goal.target.constructor)(...hit.point) : null);
  }

  // ------------------------------------------------------------------------------------ drag to fill

  /** addTo: Ctrl was held, so a selection box is added to the selection instead of replacing it. */
  startDrag(hit, addTo = false) {
    const n = hit.normal;
    const axis = n[0] ? 0 : n[1] ? 1 : 2;
    const sign = n[axis];
    const kind = this.tool;
    const outward = kind === 'build' || hit.ground;
    const base = outward ? add(hit.cell, n) : hit.cell.slice();
    this.drag = {
      kind, hit, axis, base, cur: base.slice(), depth: 1, addTo,
      planeValue: hit.cell[axis] + (sign > 0 ? 1 : 0),
      extrude: outward ? sign : -sign,
      sid: kind === 'build' ? this.stateFor(hit) : 0,
    };
    this.showDrag();
  }

  moveDrag(ray) {
    const d = this.drag;
    const p = this.view.planeHit(ray, d.axis, d.planeValue);
    if (!p) return;
    const cell = [Math.floor(p[0]), Math.floor(p[1]), Math.floor(p[2])];
    cell[d.axis] = d.base[d.axis];
    for (let i = 0; i < 3; i++) cell[i] = Math.max(d.base[i] - 511, Math.min(d.base[i] + 511, cell[i]));
    if (!same(cell, d.cur)) { d.cur = cell; this.showDrag(); }
  }

  changeDepth(delta) {
    const d = this.drag;
    if (!d) return;
    d.depth = Math.max(1, Math.min(512, d.depth + delta));
    if (this.press) this.press.moved = true;
    this.showDrag();
  }

  dragBox() {
    const d = this.drag;
    const min = [0, 0, 0], max = [0, 0, 0];
    for (let i = 0; i < 3; i++) { min[i] = Math.min(d.base[i], d.cur[i]); max[i] = Math.max(d.base[i], d.cur[i]); }
    const far = d.base[d.axis] + d.extrude * (d.depth - 1);
    min[d.axis] = Math.min(d.base[d.axis], far);
    max[d.axis] = Math.max(d.base[d.axis], far);
    return { min, max };
  }

  showDrag() {
    const { min, max } = this.dragBox();
    const colors = { build: 0x5aa9ff, erase: 0xff5d5d, paint: 0xffb547, select: 0x46e3d1 };
    this.view.showBox(this.view.dragBox, min, max, colors[this.drag.kind]);
    this.view.showBox(this.view.hoverBox, null);
    const size = [max[0] - min[0] + 1, max[1] - min[1] + 1, max[2] - min[2] + 1];
    const verb = this.drag.kind === 'select' && this.drag.addTo && this.selection ? 'Add' : { build: 'Fill', erase: 'Erase', paint: 'Paint', select: 'Select' }[this.drag.kind];
    this.emit('dragLabel', { at: [(min[0] + max[0] + 1) / 2, max[1] + 1, (min[2] + max[2] + 1) / 2],
      text: `${verb}  ${size[0]} × ${size[1]} × ${size[2]}  =  ${(size[0] * size[1] * size[2]).toLocaleString()}` });
    if (this.drag.kind === 'build' && this.drag.sid && Editor.volume(min, max) <= 4096) {
      const cells = [];
      this.forBox(min, max, (x, y, z) => { if (!(this.fillEmptyOnly && this.world.get(x, y, z))) cells.push([x - min[0], y - min[1], z - min[2], this.drag.sid]); });
      this.setGhostCells(cells, min, `drag:${this.drag.sid}:${size}:${this.fillEmptyOnly}:${min}`);
    } else this.setGhostCells(null);
  }

  cancelDrag() {
    if (!this.drag) return;
    this.drag = null;
    this.view.showBox(this.view.dragBox, null);
    this.emit('dragLabel', null);
    this.setGhostCells(null);
  }

  finishDrag(click) {
    const d = this.drag;
    const box = this.dragBox();
    this.cancelDrag();
    const single = click && d.depth === 1;
    if (d.kind === 'build') {
      if (!this.current) { this.toast('Pick a block on the left first.'); return; }
      if (single) this.placeOne(d.base, d.sid);
      else this.fillBox(box.min, box.max, d.sid, this.fillEmptyOnly, 'Fill');
    } else if (d.kind === 'erase') {
      if (single) this.removeOne(d.base); else this.clearBox(box.min, box.max);
    } else if (d.kind === 'paint') {
      if (!this.current) { this.toast('Pick a block on the left first.'); return; }
      if (single) this.paintOne(d.base); else this.paintBox(box.min, box.max);
    } else if (d.kind === 'select') {
      this.setSelection(box.min, box.max, d.addTo);
      this.selAnchor = d.base.slice();
    }
  }

  // ------------------------------------------------------------------------------------ hover and ghost

  updateHover(e) {
    if (!e) return;
    const { hit } = this.hitAt(e);
    this.hover = hit;
    this.showHover();
  }

  refreshHover() { if (this.lastPointer && !this.drag) this.updateHover(this.lastPointer); else this.showHover(); }

  showHover() {
    const hit = this.hover;
    const v = this.view;
    if (this.drag) return;
    let range = false;
    this.emit('cursorInfo', hit);
    try { this.showHoverFor(hit, v, () => { range = true; }); }
    finally { if (!range && this.rangeLabel) { this.rangeLabel = false; this.emit('dragLabel', null); } }
  }

  showHoverFor(hit, v, markRange) {
    if (!hit) { v.showBox(v.hoverBox, null); if (!this.cursor) this.setGhostCells(null); return; }
    const place = add(hit.cell, hit.normal);
    if (this.markerMode) {
      v.showBox(v.hoverBox, place, place, 0x5aa9ff);
      this.setGhostCells(null);
      return;
    }
    if (this.pasting && this.clipboard) {
      const o = this.pasteOrigin(hit);
      const s = this.clipboard.size;
      v.showBox(v.hoverBox, o, [o[0] + s[0] - 1, o[1] + s[1] - 1, o[2] + s[2] - 1], 0x5aa9ff);
      this.setGhostCells(this.clipboard.cells, o, 'paste:' + this.clipboard.rev);
      return;
    }
    switch (this.tool) {
      case 'build': {
        v.showBox(v.hoverBox, place, place, 0xffffff);
        const sid = this.stateFor(hit);
        if (sid && !this.world.get(...place)) {
          const cells = [[0, 0, 0, sid], ...this.states.companions(sid).map(([x, y, z, s]) => [x, y, z, s])];
          this.setGhostCells(cells, place, 'one:' + cells.map(c => c.join(',')).join(';'));
        } else this.setGhostCells(null);
        break;
      }
      case 'erase':
        if (hit.ground) v.showBox(v.hoverBox, null); else v.showBox(v.hoverBox, hit.cell, hit.cell, 0xff5d5d);
        this.setGhostCells(null);
        break;
      case 'paint':
        if (hit.ground) v.showBox(v.hoverBox, null); else v.showBox(v.hoverBox, hit.cell, hit.cell, 0xffb547);
        this.setGhostCells(null);
        break;
      case 'select': {
        const c = this.selectCell(hit);
        const a = this.shiftHeld ? this.rangeAnchor() : null;
        if (a) {
          const { min, max } = Editor.span(a, c);
          v.showBox(v.hoverBox, min, max, 0x46e3d1);
          const size = [max[0] - min[0] + 1, max[1] - min[1] + 1, max[2] - min[2] + 1];
          this.emit('dragLabel', { at: [(min[0] + max[0] + 1) / 2, max[1] + 1, (min[2] + max[2] + 1) / 2],
            text: `${this.ctrlHeld ? 'Add' : 'Select'}  ${size[0]} × ${size[1]} × ${size[2]}  =  ${Editor.volume(min, max).toLocaleString()}` });
          this.rangeLabel = true;
          markRange();
        } else v.showBox(v.hoverBox, c, c, 0x46e3d1);
        this.setGhostCells(null);
        break;
      }
      default:
        if (hit.ground) v.showBox(v.hoverBox, null); else v.showBox(v.hoverBox, hit.cell, hit.cell, 0xffd24a);
        this.setGhostCells(null);
    }
  }

  /** cells relative to `origin`; reuses the last mesh when only the position changed. */
  setGhostCells(cells, origin, key) {
    const v = this.view;
    if (!cells || !cells.length) {
      if (this.ghostKey) { this.ghostKey = ''; v.setGhost(null); }
      return;
    }
    if (key !== this.ghostKey) {
      this.ghostKey = key;
      v.setGhost(this.mesher.previewMesh(cells, v.ghostMaterial, [0, 0, 0], false));
    }
    v.ghost.position.set(origin[0], origin[1], origin[2]);
    v.needsRender = true;
  }

  // ------------------------------------------------------------------------------------ rotate and flip

  rotate(dir = 1) {
    if (this.pasting && this.clipboard) { this.rotateClipboard(dir); return; }
    this.turns = (this.turns + dir + 4) % 4;
    this.emit('block');
    this.refreshHover();
  }

  toggleFlip() {
    this.flip = !this.flip;
    this.emit('block');
    this.refreshHover();
  }

  // ------------------------------------------------------------------------------------ selection
  // A selection is one or more boxes (Ctrl adds another one); min and max are the box around all of them.

  static boxesOf(boxes) {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const b of boxes) for (let i = 0; i < 3; i++) { min[i] = Math.min(min[i], b.min[i]); max[i] = Math.max(max[i], b.max[i]); }
    return { boxes, min, max };
  }

  /** Select a box. With `addTo`, keep what is already selected and add the box to it. */
  setSelection(min, max, addTo = false) {
    if (!min) this.selection = null;
    else {
      const box = { min: min.slice(), max: max.slice() };
      this.selection = Editor.boxesOf(addTo && this.selection ? [...this.selection.boxes, box] : [box]);
    }
    this.showSelection();
  }

  /** The block a Select click or drag starts from: the block itself, or the cell above the ground. */
  selectCell(hit) { return hit.ground ? add(hit.cell, hit.normal) : hit.cell.slice(); }

  static span(a, b) {
    return { min: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2])], max: [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2])] };
  }

  /** Where Shift + click selects from, like a file list: the last block clicked, while it is still selected. */
  rangeAnchor() {
    const a = this.selAnchor;
    return a && this.inSelection(a[0], a[1], a[2]) ? a : null;
  }

  /** Shift + click: select everything between the anchor and this block. With Ctrl, add it instead. */
  selectRange(hit, addTo) {
    const { min, max } = Editor.span(this.selAnchor, this.selectCell(hit));
    this.setSelection(min, max, addTo);
  }

  /** Modifier keys pressed or let go without the mouse moving: redraw the Shift range preview. */
  modifiers(e) {
    const shift = e.shiftKey, ctrl = e.ctrlKey || e.metaKey;
    if (shift === this.shiftHeld && ctrl === this.ctrlHeld) return;
    this.shiftHeld = shift; this.ctrlHeld = ctrl;
    if (this.tool === 'select' && !this.drag) this.refreshHover();
  }

  setSelectionBoxes(boxes) {
    this.selection = boxes.length ? Editor.boxesOf(boxes) : null;
    this.showSelection();
  }

  showSelection() {
    this.view.showBoxes(this.view.selBoxes, this.selection ? this.selection.boxes : []);
    this.emit('selection');
  }

  selectAll() {
    const b = this.world.bounds();
    if (!b) { this.toast('Nothing to select yet.'); return; }
    this.setSelection(b.min, b.max);
    if (this.tool !== 'select') this.setTool('select');
  }

  inSelection(x, y, z) {
    const s = this.selection;
    return !!s && s.boxes.some(b => x >= b.min[0] && x <= b.max[0] && y >= b.min[1] && y <= b.max[1] && z >= b.min[2] && z <= b.max[2]);
  }

  /** Filled cells in the selection, each once even where boxes overlap. */
  selectionCells() {
    const s = this.selection;
    if (!s) return [];
    if (s.boxes.length === 1) return this.cellsIn(s.min, s.max);
    const seen = new Set(), out = [];
    for (const b of s.boxes) for (const c of this.cellsIn(b.min, b.max)) {
      const k = key(c[0], c[1], c[2]);
      if (!seen.has(k)) { seen.add(k); out.push(c); }
    }
    return out;
  }

  /** Cells the selection covers, filled or not (overlaps counted once when that is cheap to work out). */
  selectionVolume() {
    const s = this.selection;
    if (!s) return 0;
    if (s.boxes.length === 1) return Editor.volume(s.min, s.max);
    if (Editor.volume(s.min, s.max) <= 2_000_000) {
      let n = 0;
      this.forBox(s.min, s.max, (x, y, z) => { if (this.inSelection(x, y, z)) n++; });
      return n;
    }
    return s.boxes.reduce((t, b) => t + Editor.volume(b.min, b.max), 0);
  }

  selectionState() {
    return this.states.orient(this.current.id, { normal: [0, 1, 0], look: this.view.lookDir(), turns: this.turns, flip: this.flip, pinned: this.current.pinned });
  }

  fillSelection() {
    const s = this.selection;
    if (!s || !this.current) return;
    const sid = this.selectionState();
    let n = 0;
    this.world.edit('Fill', () => { for (const b of s.boxes) n += this.fillBox(b.min, b.max, sid, false, 'Fill'); });
    this.toast(`Filled ${n.toLocaleString()} blocks`);
  }

  /** Each box becomes a hollow box (walls, floor and roof) or just four walls. */
  shellSelection(walls) {
    const s = this.selection;
    if (!s || !this.current) return;
    const sid = this.selectionState();
    let n = 0;
    this.world.edit(walls ? 'Walls' : 'Hollow', () => {
      for (const { min, max } of s.boxes) this.forBox(min, max, (x, y, z) => {
        const edgeX = x === min[0] || x === max[0], edgeZ = z === min[2] || z === max[2], edgeY = y === min[1] || y === max[1];
        const on = walls ? (edgeX || edgeZ) : (edgeX || edgeZ || edgeY);
        if (on) { if (this.world.get(x, y, z) !== sid) { this.world.set(x, y, z, sid); n++; } }
        else if (!walls && this.world.get(x, y, z)) this.world.set(x, y, z, 0);
      });
    });
    this.toast(`${walls ? 'Walls' : 'Hollow box'}: ${n.toLocaleString()} blocks`);
  }

  deleteSelection() {
    const s = this.selection;
    if (!s) return false;
    const n = this.clearCells(this.selectionCells(), 'Delete');
    this.toast(`Deleted ${n.toLocaleString()} blocks`);
    return true;
  }

  replaceInSelection(fromId) {
    const s = this.selection;
    if (!s || !this.current) return;
    let n = 0;
    this.world.edit('Replace', () => {
      for (const [x, y, z, sid] of this.selectionCells()) {
        if (this.states.info(sid).id !== fromId) continue;
        const next = this.states.repaint(sid, this.current.id, this.current.pinned);
        if (next !== sid) { this.world.set(x, y, z, next); n++; }
      }
    });
    this.toast(`Replaced ${n.toLocaleString()} blocks`);
  }

  copySelection(cut = false) {
    const s = this.selection;
    if (!s) { this.toast('Select something first (V, then drag).'); return; }
    const filled = this.selectionCells();
    const cells = filled.map(([x, y, z, sid]) => [x - s.min[0], y - s.min[1], z - s.min[2], sid]);
    if (!cells.length) { this.toast('The selection is empty.'); return; }
    this.clipboard = { cells, size: [s.max[0] - s.min[0] + 1, s.max[1] - s.min[1] + 1, s.max[2] - s.min[2] + 1], rev: Date.now() };
    if (cut) this.clearCells(filled, 'Cut');
    this.toast(`${cut ? 'Cut' : 'Copied'} ${cells.length.toLocaleString()} blocks. Ctrl+V to paste.`);
  }

  /** Move what is in the selection by a step, and the selection with it. */
  moveSelection(v) {
    const s = this.selection;
    if (!s) return;
    const cells = this.selectionCells();
    this.world.edit('Move', () => {
      for (const [x, y, z] of cells) this.world.set(x, y, z, 0);
      for (const [x, y, z, sid] of cells) this.world.set(x + v[0], y + v[1], z + v[2], sid);
    });
    if (this.selAnchor) this.selAnchor = add(this.selAnchor, v);
    this.setSelectionBoxes(s.boxes.map(b => ({ min: add(b.min, v), max: add(b.max, v) })));
  }

  /** Turn the selection's contents a quarter turn clockwise (seen from above) about its centre. */
  rotateSelection() {
    const s = this.selection;
    if (!s) return;
    const cells = this.selectionCells();
    const sx = s.max[0] - s.min[0] + 1, sz = s.max[2] - s.min[2] + 1;
    const ox = s.min[0] + Math.floor((sx - sz) / 2), oz = s.min[2] + Math.floor((sz - sx) / 2);
    const turn = (x, z) => [ox + (sz - 1 - (z - s.min[2])), oz + (x - s.min[0])];
    this.world.edit('Turn', () => {
      for (const [x, y, z] of cells) this.world.set(x, y, z, 0);
      for (const [x, y, z, sid] of cells) {
        const [nx, nz] = turn(x, z);
        this.world.set(nx, y, nz, this.states.rotate(sid, 1));
      }
    });
    if (this.selAnchor) { const [ax, az] = turn(this.selAnchor[0], this.selAnchor[2]); this.selAnchor = [ax, this.selAnchor[1], az]; }
    this.setSelectionBoxes(s.boxes.map(b => {
      const a = turn(b.min[0], b.min[2]), c = turn(b.max[0], b.max[2]);
      return { min: [Math.min(a[0], c[0]), b.min[1], Math.min(a[1], c[1])], max: [Math.max(a[0], c[0]), b.max[1], Math.max(a[1], c[1])] };
    }));
  }

  mirrorSelection(axis) {
    const s = this.selection;
    if (!s) return;
    const cells = this.selectionCells();
    const i = axis === 'x' ? 0 : axis === 'z' ? 2 : 1;
    const flip = v => s.min[i] + s.max[i] - v;
    this.world.edit('Mirror', () => {
      for (const [x, y, z] of cells) this.world.set(x, y, z, 0);
      for (const [x, y, z, sid] of cells) {
        if (axis === 'x') this.world.set(flip(x), y, z, this.states.mirror(sid, 'x'));
        else if (axis === 'z') this.world.set(x, y, flip(z), this.states.mirror(sid, 'z'));
        else this.world.set(x, flip(y), z, this.states.flipY(sid));
      }
    });
    if (this.selAnchor) { this.selAnchor = this.selAnchor.slice(); this.selAnchor[i] = flip(this.selAnchor[i]); }
    this.setSelectionBoxes(s.boxes.map(b => {
      const min = b.min.slice(), max = b.max.slice();
      min[i] = flip(b.max[i]); max[i] = flip(b.min[i]);
      return { min, max };
    }));
  }

  // ------------------------------------------------------------------------------------ paste

  startPaste(clip) {
    if (clip) this.clipboard = clip;
    if (!this.clipboard) { this.toast('Nothing copied yet. Select (V), then Ctrl+C.'); return; }
    this.cancelDrag();
    this.pasting = true;
    if (this.tool !== 'build') { this.tool = 'build'; this.emit('tool'); }
    this.emit('paste', true);
    this.refreshHover();
  }

  endPaste() {
    if (!this.pasting) return;
    this.pasting = false;
    this.emit('paste', false);
    this.setGhostCells(null);
    this.refreshHover();
  }

  pasteOrigin(hit) {
    const s = this.clipboard.size;
    const place = hit ? add(hit.cell, hit.normal) : (this.cursor || [0, 0, 0]);
    return [place[0] - Math.floor(s[0] / 2), place[1], place[2] - Math.floor(s[2] / 2)];
  }

  applyPaste(o) {
    const cb = this.clipboard;
    this.world.edit('Paste', () => { for (const [x, y, z, sid] of cb.cells) this.world.set(o[0] + x, o[1] + y, o[2] + z, sid); });
    this.toast(`Pasted ${cb.cells.length.toLocaleString()} blocks. Click again for another copy, Esc when done.`);
  }

  rotateClipboard(dir = 1) {
    const cb = this.clipboard;
    const turns = (dir + 4) % 4;
    for (let t = 0; t < turns; t++) {
      const [sx, sy, sz] = cb.size;
      cb.cells = cb.cells.map(([x, y, z, sid]) => [sz - 1 - z, y, x, this.states.rotate(sid, 1)]);
      cb.size = [sz, sy, sx];
    }
    cb.rev = Date.now();
    this.refreshHover();
  }

  mirrorClipboard() {
    const cb = this.clipboard;
    if (!cb) return;
    cb.cells = cb.cells.map(([x, y, z, sid]) => [cb.size[0] - 1 - x, y, z, this.states.mirror(sid, 'x')]);
    cb.rev = Date.now();
    this.refreshHover();
  }

  // ------------------------------------------------------------------------------------ keyboard cursor

  cameraStep(arrow) {
    const f = this.view.lookDir();
    const i = HORIZONTAL.indexOf(f);
    const dir = arrow === 'ArrowUp' ? f : arrow === 'ArrowDown' ? OPPOSITE[f] : arrow === 'ArrowRight' ? HORIZONTAL[(i + 1) % 4] : HORIZONTAL[(i + 3) % 4];
    return DIR_VEC[dir];
  }

  moveCursor(v, { shift, ctrl } = {}) {
    if (ctrl && this.selection) { this.moveSelection(v); return; }
    if (!this.cursor) {
      const h = this.hover;
      this.cursor = h ? add(h.cell, h.normal) : add(this.marker, [0, 0, -1]);
      if (!shift && !this.spaceDown) { this.showCursor(); return; }
    }
    if (shift && !this.cursorAnchor) this.cursorAnchor = this.cursor.slice();
    this.cursor = add(this.cursor, v);
    if (shift) {
      const a = this.cursorAnchor, c = this.cursor;
      this.setSelection([Math.min(a[0], c[0]), Math.min(a[1], c[1]), Math.min(a[2], c[2])], [Math.max(a[0], c[0]), Math.max(a[1], c[1]), Math.max(a[2], c[2])]);
    }
    if (this.spaceDown) this.placeAtCursor();
    this.showCursor();
  }

  placeAtCursor() {
    if (!this.cursor || !this.current) return;
    const sid = this.states.orient(this.current.id, { normal: [0, 1, 0], look: this.view.lookDir(), turns: this.turns, flip: this.flip, pinned: this.current.pinned });
    this.placeOne(this.cursor, sid);
  }

  showCursor() {
    const v = this.view;
    if (!this.cursor) { v.showBox(v.cursorBox, null); return; }
    v.showBox(v.cursorBox, this.cursor, this.cursor);
    this.emit('cursorInfo', { cell: this.cursor, normal: [0, 0, 0], cursor: true });
    // keep the cursor on screen
    const t = v.goal.target;
    const d = Math.hypot(this.cursor[0] + 0.5 - t.x, this.cursor[2] + 0.5 - t.z);
    if (d > v.goal.dist * 0.45) { t.x += (this.cursor[0] + 0.5 - t.x) * 0.25; t.z += (this.cursor[2] + 0.5 - t.z) * 0.25; }
  }

  clearCursor() { this.cursor = null; this.cursorAnchor = null; this.showCursor(); }

  // ------------------------------------------------------------------------------------ marker and view

  setMarker(c) {
    this.marker = c.slice();
    this.view.setMarker(c);
    this.emit('marker');
    this.world.touch();
  }

  setClip(y) {
    this.clipY = y;
    this.mesher.setClip(y);
    this.emit('clip');
    this.refreshHover();
  }

  frameAll() {
    const b = this.world.bounds();
    if (b) this.view.frame(b.min, b.max);
    else this.view.frame(add(this.marker, [-4, 0, -10]), add(this.marker, [4, 2, -2]));
  }

  // ------------------------------------------------------------------------------------ keys

  keyDown(e) {
    const k = e.key;
    const ctrl = e.ctrlKey || e.metaKey;
    if (k === 'Shift' || k === 'Control' || k === 'Meta') this.modifiers(e);
    if (ctrl) {
      const lower = k.toLowerCase();
      if (lower === 'z' && !e.shiftKey) { this.undo(); return true; }
      if (lower === 'y' || (lower === 'z' && e.shiftKey)) { this.redo(); return true; }
      if (lower === 'c') { this.copySelection(false); return true; }
      if (lower === 'x') { this.copySelection(true); return true; }
      if (lower === 'v') { this.startPaste(); return true; }
      if (lower === 'a') { this.selectAll(); return true; }
      if (lower === 'd') { this.setSelection(null); return true; }
      if (k.startsWith('Arrow')) { this.moveCursor(this.cameraStep(k), { ctrl: true }); return true; }
      if (k === 'PageUp') { this.moveCursor([0, 1, 0], { ctrl: true }); return true; }
      if (k === 'PageDown') { this.moveCursor([0, -1, 0], { ctrl: true }); return true; }
      return false;
    }
    if (this.drag && (k === 'ArrowUp' || k === 'ArrowDown')) { this.changeDepth(k === 'ArrowUp' ? 1 : -1); return true; }
    if (k.startsWith('Arrow')) { this.moveCursor(this.cameraStep(k), { shift: e.shiftKey }); return true; }
    if (k === 'PageUp') { this.moveCursor([0, 1, 0], { shift: e.shiftKey }); return true; }
    if (k === 'PageDown') { this.moveCursor([0, -1, 0], { shift: e.shiftKey }); return true; }
    if (k === ' ') {
      if (!e.repeat) { this.spaceDown = true; if (!this.cursor) this.moveCursor([0, 0, 0]); this.placeAtCursor(); }
      return true;
    }
    if (k === 'Enter') {
      if (this.selection) this.fillSelection(); else this.placeAtCursor();
      return true;
    }
    if (k === 'Delete' || k === 'Backspace') {
      if (this.selection) this.deleteSelection(); else if (this.cursor) this.removeOne(this.cursor);
      return true;
    }
    if (k === 'Escape') {
      if (this.drag) this.cancelDrag();
      else if (this.pasting) this.endPaste();
      else if (this.markerMode) { this.markerMode = false; this.emit('tool'); this.refreshHover(); }
      else if (this.cursor) this.clearCursor();
      else if (this.selection) this.setSelection(null);
      return true;
    }
    const lower = k.toLowerCase();
    if (/^[1-9]$/.test(k)) { this.setSlot(+k - 1); return true; }
    if (lower === 'b') { this.setTool('build'); return true; }
    if (lower === 'x') { this.setTool('erase'); return true; }
    if (lower === 'g') { this.setTool('paint'); return true; }
    if (lower === 'v') { this.setTool('select'); return true; }
    if (lower === 'i') { this.setTool('pick'); return true; }
    if (lower === 'r') { this.rotate(e.shiftKey ? -1 : 1); return true; }
    if (lower === 'f') { this.toggleFlip(); return true; }
    if (lower === 'm' && this.pasting) { this.mirrorClipboard(); return true; }
    if (k === 'Home') { this.frameAll(); return true; }
    if (k === '[' || k === ']') {
      const b = this.world.bounds();
      const top = b ? b.max[1] : 0;
      const cur = this.clipY === null ? top : this.clipY;
      const next = cur + (k === ']' ? 1 : -1);
      this.setClip(k === ']' && next >= top ? null : Math.max(b ? b.min[1] - 1 : -1, next));
      return true;
    }
    if (k === '\\') { this.setClip(null); return true; }
    if ('wasdqe'.includes(lower) && lower.length === 1) { this.view.keys.add(lower); return true; }
    if (k === 'Shift') { this.view.keys.add('shift'); return false; }
    return false;
  }

  keyUp(e) {
    const lower = e.key.toLowerCase();
    if (e.key === 'Shift' || e.key === 'Control' || e.key === 'Meta') this.modifiers(e);
    if (e.key === ' ') this.spaceDown = false;
    if (e.key === 'Shift') { this.cursorAnchor = null; this.view.keys.delete('shift'); }
    if ('wasdqe'.includes(lower) && lower.length === 1) this.view.keys.delete(lower);
  }
}
