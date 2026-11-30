// Everything on screen around the 3D view: block picker, block settings, hotbar, inspector,
// the game connection and the Create button, dialogs, toasts and the status bar.
import { CATEGORIES } from './registry.js';
import { api, parseStatus, planBuild, turnsFor } from './create.js';
import { SHAPES, shapeCells } from './shapes.js';
import { FORMATS, collect, previewPixels } from './export.js';
import { checkStructure } from './world.js';

const $ = (s, root = document) => root.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k, d) { try { const v = localStorage.getItem('mbs.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('mbs.' + k, JSON.stringify(v)); } catch { /* storage off */ } },
};
const PRETTY = s => s.replace(/_/g, ' ');

export class UI {
  constructor(app) {
    this.app = app;
    const { editor } = app;
    this.editor = editor;
    this.category = store.get('category', 'All');
    this.query = '';
    this.game = { ok: false, reachable: false, status: null, text: '' };
    this.creating = false;
    this.lastCreate = null;
    this.result = null;
    this.opts = Object.assign({ anchor: 'feet', face: true, clearSpace: false, speed: 0 }, store.get('createOpts', {}));
    this.shape = Object.assign({ kind: 'box', hollow: false, params: {} }, store.get('shape', {}));
    this.sections = store.get('sections', {});

    editor.on('toast', (m, k) => this.toast(m, k));
    editor.on('hotbar', () => { this.renderHotbar(); this.saveHotbar(); });
    editor.on('block', () => { this.renderState(); this.markPicked(); this.renderHint(); });
    editor.on('tool', () => { this.renderTools(); this.renderInspector(); this.renderHint(); });
    editor.on('selection', () => this.renderInspector());
    editor.on('marker', () => this.renderInspector());
    editor.on('clip', () => this.renderInspector());
    editor.on('paste', on => { $('#pasteBar').hidden = !on; this.renderHint(); });
    editor.on('dragLabel', d => { this.dragLabel = d; this.placeDragLabel(); });
    editor.on('cursorInfo', hit => this.renderCursor(hit));
    app.view.afterRender = () => this.placeDragLabel();

    this.buildCategories();
    this.buildBlocks();
    this.bindTopbar();
    this.bindKeys();
    this.bindFiles();
    this.restoreHotbar();
    this.renderHotbar();
    this.renderState();
    this.renderTools();
    this.renderInspector();
    this.renderHint();
    this.pollGame();
    setInterval(() => this.pollGame(), 2500);
    setInterval(() => this.renderCompass(), 100);
  }

  // ------------------------------------------------------------------------------------ toasts

  toast(msg, kind = '') {
    const el = document.createElement('div');
    el.className = 'toast ' + kind;
    el.textContent = msg;
    $('#toasts').appendChild(el);
    const life = kind === 'bad' ? 7000 : 3200;
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 300); }, life);
    while ($('#toasts').children.length > 4) $('#toasts').firstChild.remove();
  }

  // ------------------------------------------------------------------------------------ top bar

  bindTopbar() {
    document.addEventListener('click', e => {
      const b = e.target.closest('[data-act]');
      if (b && !b.disabled) this.act(b.dataset.act, b);
      const t = e.target.closest('[data-tool]');
      if (t) this.editor.setTool(t.dataset.tool);
    });
    $('#gamePill').addEventListener('click', () => this.openSection('game'));
  }

  act(name) {
    const ed = this.editor;
    switch (name) {
      case 'new': return this.newStructure();
      case 'open': return this.openDialog();
      case 'openFile': return this.pickFile();
      case 'save': return this.save(false);
      case 'saveAs': return this.save(true);
      case 'export': return this.exportDialog('all');
      case 'exportSel': return this.exportDialog('selection');
      case 'undo': return ed.undo();
      case 'redo': return ed.redo();
      case 'rotate': return ed.rotate(1);
      case 'flip': return ed.toggleFlip();
      case 'settings': return this.settingsDialog();
      case 'help': return this.helpDialog();
      case 'create': return this.create();
      case 'pasteRotate': return ed.rotateClipboard(1);
      case 'pasteMirror': return ed.mirrorClipboard();
      case 'pasteDone': return ed.endPaste();
      case 'retry': return location.reload();
      default: return null;
    }
  }

  renderTools() {
    document.querySelectorAll('[data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === this.editor.tool && !this.editor.markerMode));
  }

  // ------------------------------------------------------------------------------------ keys

  bindKeys() {
    const typing = e => {
      const t = e.target;
      return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
    };
    document.addEventListener('keydown', e => {
      if ($('#modalHost').classList.contains('open')) {
        if (e.key === 'Escape') this.closeModal();
        return;
      }
      if (e.key === '/' && !typing(e)) { e.preventDefault(); $('#search').focus(); $('#search').select(); return; }
      if (typing(e)) { if (e.key === 'Escape') e.target.blur(); return; }
      const ctrl = e.ctrlKey || e.metaKey;
      if (ctrl && e.key.toLowerCase() === 's') { e.preventDefault(); this.save(e.shiftKey); return; }
      if (ctrl && e.key.toLowerCase() === 'o') { e.preventDefault(); if (e.shiftKey) this.pickFile(); else this.openDialog(); return; }
      if (ctrl && e.key.toLowerCase() === 'n') { e.preventDefault(); this.newStructure(); return; }
      if (ctrl && e.key.toLowerCase() === 'e') { e.preventDefault(); this.exportDialog(this.editor.selection ? 'selection' : 'all'); return; }
      if (ctrl && e.key === 'Enter') { e.preventDefault(); this.create(); return; }
      if (!ctrl && (e.key === 'h' || e.key === 'H' || e.key === 'F1')) { e.preventDefault(); this.helpDialog(); return; }
      if (this.editor.keyDown(e)) e.preventDefault();
    });
    document.addEventListener('keyup', e => this.editor.keyUp(e));
    window.addEventListener('blur', () => {
      const ed = this.editor;
      ed.view.keys.clear(); ed.spaceDown = false; ed.cursorAnchor = null;
      if (ed.shiftHeld || ed.ctrlHeld) ed.modifiers({ shiftKey: false, ctrlKey: false, metaKey: false });
    });
  }

  renderHint() {
    const ed = this.editor;
    let h;
    if (ed.markerMode) h = 'Click where you will be standing in the game. <kbd>Esc</kbd> cancels.';
    else if (ed.pasting) h = 'Click to place a copy. <kbd>R</kbd> turn, <kbd>M</kbd> mirror, <kbd>Esc</kbd> done.';
    else if (ed.tool === 'build') h = '<kbd>Click</kbd> place, <kbd>Drag</kbd> fill an area (<kbd>↑</kbd><kbd>↓</kbd> or wheel for height), <kbd>Right click</kbd> remove, <kbd>R</kbd> turn, <kbd>F</kbd> flip. <kbd>Space</kbd>+<kbd>arrows</kbd> draw.';
    else if (ed.tool === 'erase') h = '<kbd>Click</kbd> remove a block, <kbd>Drag</kbd> clear an area (<kbd>↑</kbd><kbd>↓</kbd> for depth).';
    else if (ed.tool === 'paint') h = '<kbd>Click</kbd> or <kbd>Drag</kbd> to turn blocks into the chosen block, keeping their direction.';
    else if (ed.tool === 'select') h = '<kbd>Drag</kbd> a box (<kbd>↑</kbd><kbd>↓</kbd> for height). <kbd>Ctrl</kbd>+click adds, <kbd>Shift</kbd>+click selects everything in between. <kbd>Ctrl+C</kbd> copy, <kbd>Ctrl+V</kbd> paste, <kbd>Ctrl</kbd>+<kbd>arrows</kbd> move, <kbd>Del</kbd> delete.';
    else h = '<kbd>Click</kbd> a block to build with it (middle click works with any tool).';
    $('#hint').innerHTML = h + '  <kbd>H</kbd> all controls';
  }

  renderCompass() {
    const yaw = this.editor.view.cur.yaw;
    $('#compassRose').setAttribute('transform', `rotate(${(-yaw * 180 / Math.PI).toFixed(1)} 32 32)`);
  }

  placeDragLabel() {
    const el = $('#dragLabel');
    const d = this.dragLabel;
    if (!d) { el.style.display = 'none'; return; }
    const p = this.editor.view.project(d.at);
    if (!p) { el.style.display = 'none'; return; }
    el.textContent = d.text;
    el.style.left = p[0] + 'px';
    el.style.top = p[1] + 'px';
    el.style.display = 'block';
  }

  renderCursor(hit) {
    const el = $('#sbCursor');
    if (!hit) { el.textContent = ''; return; }
    const ed = this.editor;
    const c = hit.cursor ? hit.cell : hit.ground ? [hit.cell[0], 0, hit.cell[2]] : hit.cell;
    const m = ed.marker;
    const dx = c[0] - m[0], dy = c[1] - m[1], dz = c[2] - m[2];
    const fwd = dz < 0 ? `${-dz} ahead` : dz > 0 ? `${dz} behind` : '';
    const side = dx > 0 ? `${dx} right` : dx < 0 ? `${-dx} left` : '';
    const up = dy > 0 ? `${dy} up` : dy < 0 ? `${-dy} down` : '';
    const sid = !hit.ground && !hit.cursor ? ed.world.get(...hit.cell) : 0;
    const name = sid ? ed.states.info(sid).block.name + '  ·  ' : '';
    el.textContent = `${name}${[fwd, side, up].filter(Boolean).join(', ') || 'where you stand'}  (x ${dx}, y ${dy}, z ${dz})`;
  }

  updateCounts() {
    const w = this.editor.world;
    $('#sbCount').textContent = `${w.count.toLocaleString()} block${w.count === 1 ? '' : 's'}`;
    const b = w.bounds();
    $('#sbSize').textContent = b ? `${b.max[0] - b.min[0] + 1} × ${b.max[1] - b.min[1] + 1} × ${b.max[2] - b.min[2] + 1}` : '';
    const s = $('#structCount');
    if (s) s.textContent = $('#sbCount').textContent + ($('#sbSize').textContent ? '  ·  ' + $('#sbSize').textContent : '');
  }

  // ------------------------------------------------------------------------------------ block picker

  buildCategories() {
    const el = $('#cats');
    el.innerHTML = CATEGORIES.map(c => `<button class="cat${c === this.category ? ' on' : ''}" data-cat="${c}">${c}</button>`).join('');
    el.addEventListener('click', e => {
      const b = e.target.closest('[data-cat]');
      if (!b) return;
      this.category = b.dataset.cat;
      store.set('category', this.category);
      el.querySelectorAll('.cat').forEach(x => x.classList.toggle('on', x === b));
      this.filterBlocks();
    });
    const search = $('#search');
    search.addEventListener('input', () => { this.query = search.value.trim().toLowerCase(); this.filterBlocks(); });
    search.addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        const first = [...$('#blocks').children].find(c => c.style.display !== 'none' && c.dataset.id);
        if (first) { this.editor.choose(first.dataset.id); search.blur(); }
      }
    });
  }

  buildBlocks() {
    const el = $('#blocks');
    const { reg, icons } = this.app;
    const frag = document.createDocumentFragment();
    this.tiles = new Map();
    for (const b of reg.list) {
      const t = document.createElement('div');
      t.className = 'blk';
      t.dataset.id = b.id;
      t.title = `${b.name}\n${b.id}`;
      t.draggable = true;
      t.innerHTML = '<span class="ph"></span>';
      frag.appendChild(t);
      this.tiles.set(b.id, t);
    }
    const none = document.createElement('div');
    none.className = 'empty-note';
    none.textContent = 'No blocks match.';
    none.style.display = 'none';
    frag.appendChild(none);
    this.noneNote = none;
    el.appendChild(frag);
    const io = new IntersectionObserver(entries => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        const t = en.target;
        io.unobserve(t);
        icons.get(t.dataset.id, url => { if (url) t.innerHTML = `<img src="${url}" alt="">`; });
      }
    }, { root: el, rootMargin: '200px' });
    for (const t of this.tiles.values()) io.observe(t);
    el.addEventListener('click', e => { const t = e.target.closest('.blk'); if (t) this.editor.choose(t.dataset.id); });
    el.addEventListener('dragstart', e => { const t = e.target.closest('.blk'); if (t) e.dataTransfer.setData('text/block', t.dataset.id); });
    this.filterBlocks();
  }

  filterBlocks() {
    const q = this.query, cat = this.category;
    let shown = 0;
    const words = q ? q.split(/\s+/) : [];
    for (const [id, t] of this.tiles) {
      const b = this.app.reg.blocks.get(id);
      const hay = (b.name + ' ' + id).toLowerCase();
      const ok = (cat === 'All' || b.category === cat || q) && words.every(w => hay.includes(w));
      t.style.display = ok ? '' : 'none';
      if (ok) shown++;
    }
    this.noneNote.style.display = shown ? 'none' : '';
  }

  markPicked() {
    const cur = this.editor.current;
    for (const [id, t] of this.tiles) t.classList.toggle('on', !!cur && cur.id === id);
  }

  // ------------------------------------------------------------------------------------ block settings

  renderState() {
    const el = $('#statePanel');
    const cur = this.editor.current;
    if (!cur) { el.innerHTML = '<p class="id" style="margin:0">Pick a block above to start building.</p>'; return; }
    const { reg } = this.app;
    const b = reg.blocks.get(cur.id);
    const ed = this.editor;
    const rows = [];
    for (const [prop, values] of b.props) {
      if (reg.isDisplayProp(b, prop) || values.length < 2 || prop === 'waterlogged') continue;
      const pinned = cur.pinned[prop];
      const btns = [`<button class="auto${pinned === undefined ? ' on' : ''}" data-prop="${prop}" data-val="">Auto</button>`]
        .concat(values.slice(0, 16).map(v => `<button class="${pinned === v ? 'on' : ''}" data-prop="${prop}" data-val="${esc(v)}">${esc(PRETTY(v))}</button>`));
      rows.push(`<div class="prop"><label title="${esc(prop)}">${esc(PRETTY(prop))}</label><div class="seg">${btns.join('')}</div></div>`);
    }
    const turn = ed.turns ? ` · turned ${ed.turns * 90}°` : '';
    const flip = ed.flip ? ' · flipped' : '';
    el.innerHTML = `<h3>${esc(b.name)}</h3><div class="id">${esc(b.id)}${turn}${flip}</div>` +
      (rows.length ? rows.join('') : '<p class="id" style="margin:4px 0 0">No settings: it always looks the same.</p>');
    el.onclick = e => {
      const btn = e.target.closest('[data-prop]');
      if (!btn) return;
      ed.setPinned(btn.dataset.prop, btn.dataset.val === '' ? null : btn.dataset.val);
    };
  }

  // ------------------------------------------------------------------------------------ hotbar

  renderHotbar() {
    const el = $('#hotbar');
    const ed = this.editor;
    el.innerHTML = '';
    ed.hotbar.forEach((h, i) => {
      const s = document.createElement('div');
      s.className = 'slot' + (i === ed.slot ? ' on' : '');
      s.title = h ? `${this.app.reg.blocks.get(h.id)?.name || h.id}  (${i + 1})` : `Empty slot (${i + 1}): pick a block on the left`;
      s.innerHTML = `<i>${i + 1}</i>`;
      if (h) this.app.icons.get(h.id, url => { if (url) { const img = document.createElement('img'); img.src = url; s.appendChild(img); } }, true);
      s.addEventListener('click', () => ed.setSlot(i));
      s.addEventListener('contextmenu', e => { e.preventDefault(); ed.hotbar[i] = null; this.renderHotbar(); this.saveHotbar(); ed.emit('block'); });
      s.addEventListener('dragover', e => { e.preventDefault(); s.classList.add('drop'); });
      s.addEventListener('dragleave', () => s.classList.remove('drop'));
      s.addEventListener('drop', e => {
        e.preventDefault();
        const id = e.dataTransfer.getData('text/block');
        if (id) { ed.slot = i; ed.hotbar[i] = { id, pinned: {} }; ed.emit('hotbar'); ed.emit('block'); ed.refreshHover(); }
      });
      el.appendChild(s);
    });
  }

  saveHotbar() { store.set('hotbar', { slots: this.editor.hotbar, slot: this.editor.slot }); }

  restoreHotbar() {
    const saved = store.get('hotbar', null);
    const reg = this.app.reg;
    const ed = this.editor;
    if (saved && Array.isArray(saved.slots)) {
      ed.hotbar = saved.slots.slice(0, 9).map(h => (h && reg.blocks.has(h.id) ? { id: h.id, pinned: h.pinned || {} } : null));
      while (ed.hotbar.length < 9) ed.hotbar.push(null);
      ed.slot = Math.min(8, Math.max(0, saved.slot || 0));
    } else {
      const defaults = ['stone_bricks', 'oak_planks', 'oak_log', 'glass', 'oak_stairs', 'oak_slab', 'white_concrete', 'lantern', 'oak_door'];
      ed.hotbar = defaults.map(id => (reg.blocks.has(id) ? { id, pinned: {} } : null));
    }
  }

  // ------------------------------------------------------------------------------------ inspector

  openSection(name) {
    this.sections[name] = true;
    store.set('sections', this.sections);
    this.renderInspector();
    const el = document.querySelector(`[data-sec="${name}"]`);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  sectionHtml(name, title, body, open = true) {
    const isOpen = this.sections[name] ?? open;
    return `<section class="sec" data-sec="${name}"><h2 data-toggle="${name}" style="cursor:pointer">${title}<span class="spacer"></span><span style="opacity:.6">${isOpen ? '−' : '+'}</span></h2>${isOpen ? body : ''}</section>`;
  }

  renderInspector() {
    const ed = this.editor;
    const el = $('#inspector');
    const sec = (name, title, body, open = true) => this.sectionHtml(name, title, body, open);
    const parts = [];
    parts.push(sec('game', 'Build in game', this.gameHtml()));

    const s = ed.selection;
    if (s) {
      const size = [s.max[0] - s.min[0] + 1, s.max[1] - s.min[1] + 1, s.max[2] - s.min[2] + 1];
      const cellsCovered = ed.selectionVolume();
      const inSel = new Map();
      if (cellsCovered <= 300000) for (const [, , , sid] of ed.selectionCells()) { const info = ed.states.info(sid); const e = inSel.get(info.id) || { n: 0, name: info.block.name }; e.n++; inSel.set(info.id, e); }
      const options = [...inSel.entries()].sort((a, b) => b[1].n - a[1].n).map(([id, e]) => `<option value="${esc(id)}">${esc(e.name)} (${e.n})</option>`).join('');
      parts.push(sec('selection', 'Selection', `
        <p>${s.boxes.length > 1 ? `${s.boxes.length} boxes, within ` : ''}${size[0]} × ${size[1]} × ${size[2]}  ·  ${cellsCovered.toLocaleString()} cells</p>
        <div class="grid3">
          <button class="btn" data-sel="fill" title="Fill with the chosen block (Enter)">Fill</button>
          <button class="btn" data-sel="hollow" title="Shell only, inside cleared">Hollow</button>
          <button class="btn" data-sel="walls" title="Four walls, no floor or roof">Walls</button>
          <button class="btn" data-sel="copy" title="Ctrl+C">Copy</button>
          <button class="btn" data-sel="cut" title="Ctrl+X">Cut</button>
          <button class="btn danger" data-sel="delete" title="Delete">Delete</button>
          <button class="btn" data-sel="rotate" title="Quarter turn clockwise">Turn</button>
          <button class="btn" data-sel="mirrorX" title="Swap east and west">Mirror ↔</button>
          <button class="btn" data-sel="mirrorZ" title="Swap north and south">Mirror ↕</button>
        </div>
        ${options ? `<div class="row"><select class="input" id="replaceFrom">${options}</select><button class="btn" data-sel="replace" style="flex:0 0 auto" title="Turn these into the chosen block">Replace</button></div>` : ''}
        <div class="row"><button class="btn" data-act="exportSel" title="Save the selected blocks as a schematic">Export…</button><button class="btn" data-sel="clear">Deselect</button></div>
        <p style="margin-top:8px;font-size:11.5px;color:var(--faint)">Like a file list: Ctrl + click or drag adds a box, Shift + click selects everything from the last block you clicked to this one. Move it all with Ctrl + arrows, Ctrl + PgUp / PgDn.</p>`));
    }

    if (ed.tool === 'build' || ed.tool === 'paint') {
      parts.push(sec('tool', ed.tool === 'build' ? 'Build' : 'Paint', `
        ${ed.tool === 'build' ? `<label class="check"><input type="checkbox" id="optEmpty" ${ed.fillEmptyOnly ? 'checked' : ''}><span>Fill only empty cells<small>Dragging over blocks keeps them. Off: replace them.</small></span></label>` : '<p>Keeps each block\'s direction where the new block has one.</p>'}
        <div class="row"><button class="btn" data-act="rotate">Turn (R)</button><button class="btn" data-act="flip">Flip (F)</button></div>`, true));
    }

    const kinds = Object.entries(SHAPES).map(([k, v]) => `<option value="${k}" ${k === this.shape.kind ? 'selected' : ''}>${v.label}</option>`).join('');
    const params = Object.entries(SHAPES[this.shape.kind].params).map(([p, d]) => {
      const v = this.shape.params[this.shape.kind + '.' + p] ?? d;
      return `<div class="field"><label>${PRETTY(p)}</label><input class="input" type="number" min="1" max="128" data-shape-param="${p}" value="${v}"></div>`;
    }).join('');
    parts.push(sec('shapes', 'Shapes', `
      <div class="field"><label>Shape</label><select class="input" id="shapeKind">${kinds}</select></div>
      ${params}
      <label class="check"><input type="checkbox" id="shapeHollow" ${this.shape.hollow ? 'checked' : ''}><span>Hollow</span></label>
      <div class="row"><button class="btn primary" data-shape-make>Make with the chosen block</button></div>
      <p style="margin-top:8px;font-size:11.5px;color:var(--faint)">Then click in the view to place it, as many times as you like.</p>`, false));

    const b = ed.world.bounds();
    const clip = ed.clipY;
    const lo = b ? b.min[1] - 1 : -1, hi = b ? b.max[1] : 0;
    parts.push(sec('view', 'View', `
      <div class="field"><label>Cut away above</label><div style="display:flex;gap:8px;align-items:center"><input type="range" id="clip" min="${lo}" max="${hi + 1}" value="${clip === null ? hi + 1 : clip}"><span class="tag" id="clipVal">${clip === null ? 'off' : 'y ' + (clip - ed.marker[1])}</span></div></div>
      <div class="row"><button class="btn" data-view="frame">Frame all (Home)</button><button class="btn" data-view="reset">Reset view</button></div>
      <p style="margin-top:8px;font-size:11.5px;color:var(--faint)">[ and ] cut away layers to see inside. Camera: right drag turn, middle drag or Shift + right drag pan, WASD move, Q / E down and up.</p>`, false));

    parts.push(sec('structure', 'Structure', `
      <div class="field"><label>Name</label><input class="input" id="structName" value="${esc(this.app.name)}" spellcheck="false"></div>
      <p style="margin:8px 0 0" id="structCount"></p>
      <div class="row"><button class="btn" data-act="save">Save</button><button class="btn" data-act="saveAs">Save as…</button><button class="btn" data-act="open">Open…</button></div>
      <div class="row"><button class="btn" data-act="export" title="WorldEdit .schem, Litematica .litematic or a structure .nbt (Ctrl+E)">Export schematic…</button></div>
      <div class="row"><button class="btn" data-marker="move">Set where you stand</button><button class="btn" data-marker="reset" style="flex:0 0 auto">Reset</button></div>
      <p style="margin-top:8px;font-size:11.5px;color:var(--faint)">The blue figure is you in the game. The arrow is the way you face when Create turns the build towards you.</p>`, true));

    el.innerHTML = parts.join('');
    this.updateCounts();
    this.bindInspector();
  }

  bindInspector() {
    const el = $('#inspector');
    const ed = this.editor;
    el.onclick = e => {
      const tg = e.target.closest('[data-toggle]');
      if (tg) { const n = tg.dataset.toggle; this.sections[n] = !(this.sections[n] ?? (n !== 'shapes' && n !== 'view')); store.set('sections', this.sections); this.renderInspector(); return; }
      const sb = e.target.closest('[data-sel]');
      if (sb) {
        const a = sb.dataset.sel;
        if (a === 'fill') ed.fillSelection();
        else if (a === 'hollow') ed.shellSelection(false);
        else if (a === 'walls') ed.shellSelection(true);
        else if (a === 'copy') ed.copySelection(false);
        else if (a === 'cut') ed.copySelection(true);
        else if (a === 'delete') ed.deleteSelection();
        else if (a === 'rotate') ed.rotateSelection();
        else if (a === 'mirrorX') ed.mirrorSelection('x');
        else if (a === 'mirrorZ') ed.mirrorSelection('z');
        else if (a === 'replace') ed.replaceInSelection($('#replaceFrom').value);
        else if (a === 'clear') ed.setSelection(null);
        this.renderInspector();
        return;
      }
      const vb = e.target.closest('[data-view]');
      if (vb) {
        if (vb.dataset.view === 'frame') ed.frameAll();
        else { ed.view.goal.yaw = 0.55; ed.view.goal.pitch = 0.62; ed.frameAll(); }
        return;
      }
      const mb = e.target.closest('[data-marker]');
      if (mb) {
        if (mb.dataset.marker === 'reset') ed.setMarker([0, 0, 0]);
        else { ed.markerMode = true; ed.emit('tool'); ed.refreshHover(); }
        return;
      }
      if (e.target.closest('[data-shape-make]')) { this.makeShape(); return; }
      const ob = e.target.closest('[data-opt]');
      if (ob) {
        this.opts[ob.dataset.opt] = ob.dataset.val;
        store.set('createOpts', this.opts);
        this.renderInspector();
        return;
      }
      if (e.target.closest('[data-game="undo"]')) { this.undoCreate(); return; }
      if (e.target.closest('[data-game="cancel"]')) { this.cancelCreate(); return; }
    };
    el.onchange = e => {
      const t = e.target;
      if (t.id === 'optEmpty') ed.fillEmptyOnly = t.checked;
      else if (t.id === 'optFace' || t.id === 'optClear') {
        this.opts[t.id === 'optFace' ? 'face' : 'clearSpace'] = t.checked;
        store.set('createOpts', this.opts);
      } else if (t.id === 'shapeKind') { this.shape.kind = t.value; store.set('shape', this.shape); this.renderInspector(); }
      else if (t.id === 'shapeHollow') { this.shape.hollow = t.checked; store.set('shape', this.shape); }
      else if (t.dataset.shapeParam) { this.shape.params[this.shape.kind + '.' + t.dataset.shapeParam] = +t.value; store.set('shape', this.shape); }
      else if (t.id === 'structName') { this.app.setName(t.value); }
    };
    el.oninput = e => {
      const t = e.target;
      if (t.id === 'clip') {
        const b = ed.world.bounds();
        const v = +t.value;
        const top = b ? b.max[1] : 0;
        ed.clipY = v > top ? null : v;
        ed.mesher.setClip(ed.clipY);
        ed.refreshHover();
        $('#clipVal').textContent = ed.clipY === null ? 'off' : 'y ' + (ed.clipY - ed.marker[1]);
      } else if (t.id === 'optSpeed') {
        this.opts.speed = +t.value;
        store.set('createOpts', this.opts);
        $('#speedVal').textContent = this.opts.speed ? `${this.opts.speed} blocks a tick` : 'instant';
      }
    };
  }

  makeShape() {
    const ed = this.editor;
    if (!ed.current) { this.toast('Pick a block first.'); return; }
    const kind = this.shape.kind;
    const p = {};
    for (const k of Object.keys(SHAPES[kind].params)) p[k] = this.shape.params[kind + '.' + k] ?? SHAPES[kind].params[k];
    const cells = shapeCells(kind, p, this.shape.hollow);
    if (!cells.length) { this.toast('That shape came out empty.'); return; }
    if (cells.length > 1_500_000) { this.toast('That shape is too big.', 'bad'); return; }
    const sid = ed.states.orient(ed.current.id, { normal: [0, 1, 0], look: ed.view.lookDir(), turns: ed.turns, flip: ed.flip, pinned: ed.current.pinned });
    const size = [0, 0, 0];
    for (const c of cells) for (let i = 0; i < 3; i++) size[i] = Math.max(size[i], c[i] + 1);
    ed.startPaste({ cells: cells.map(([x, y, z]) => [x, y, z, sid]), size, rev: Date.now() });
    this.toast(`${SHAPES[kind].label}: ${cells.length.toLocaleString()} blocks. Click in the view to place it.`);
  }

  // ------------------------------------------------------------------------------------ the game

  gameHtml() {
    const g = this.game;
    const st = g.status;
    let dot = 'bad', head = 'Game not found', msg = esc(g.text || 'Looking for the game…');
    if (g.reachable && st && st.inWorld) {
      dot = st.busy || this.creating ? 'busy' : st.paused ? 'warn' : 'ok';
      head = `${esc(st.player)}  ·  ${esc(st.dimension.replace('minecraft:', ''))}`;
      msg = `Standing at ${st.feet.join(', ')}, facing ${st.facing}${st.paused ? ' · game paused' : ''}<br>${esc(st.game)}`;
      if (st.busy) msg += `<br>Building: ${esc(st.building)}`;
    } else if (g.reachable) {
      dot = 'warn'; head = 'Game open, not in a world';
      msg = 'Join a world or server, then come back.';
    } else if (!g.text) {
      dot = ''; head = 'Looking for the game…'; msg = '';
    } else {
      msg = 'Open Minecraft with the AIBuild mod. Its MCP port must be on (it is by default).';
    }
    const o = this.opts;
    const radio = (opt, items) => `<div class="radio">${items.map(([v, l]) => `<button data-opt="${opt}" data-val="${v}" class="${o[opt] === v ? 'on' : ''}">${l}</button>`).join('')}</div>`;
    const lookOk = st && st.look;
    const res = this.result ? `<div class="result ${this.result.ok ? '' : 'bad'}">${esc(this.result.text)}</div>` : '';
    return `
      <div class="game-card"><div class="head"><i class="dot ${dot}"></i><span>${head}</span></div><div class="msg">${msg}</div></div>
      <div class="field"><label>Build at</label>${radio('anchor', [['feet', 'Where I stand'], ['look', 'Where I look']])}</div>
      ${o.anchor === 'look' && st && st.inWorld && !lookOk ? '<p style="color:var(--warn);font-size:12px;margin:6px 0 0">You are not looking at a block right now.</p>' : ''}
      <label class="check"><input type="checkbox" id="optFace" ${o.face ? 'checked' : ''}><span>Turn it to face my direction<small>The arrow in the view points where you look in game.</small></span></label>
      <label class="check"><input type="checkbox" id="optClear" ${o.clearSpace ? 'checked' : ''}><span>Clear the space first<small>Empties the structure's whole box (terrain, trees) before building.</small></span></label>
      <div class="field"><label>Speed</label><div><input type="range" id="optSpeed" min="0" max="200" step="1" value="${o.speed || 0}"><span class="tag" id="speedVal">${o.speed ? o.speed + ' blocks a tick' : 'instant'}</span></div></div>
      <div class="row" style="margin-top:12px"><button class="btn primary big" data-act="create" ${this.creating || this.undoing ? 'disabled' : ''}>${this.creating ? 'Building…' : this.undoing ? 'Undoing…' : 'Create in game'}</button></div>
      <div class="row">
        ${this.creating ? '<button class="btn danger" data-game="cancel">Stop building</button>' : ''}
        <button class="btn" data-game="undo" ${this.lastCreate && !this.creating && !this.undoing ? '' : 'disabled'} title="Puts back what the last Create replaced">Undo last create</button>
      </div>${res}`;
  }

  renderGame() {
    const g = this.game;
    const st = g.status;
    const dot = $('#gamePill .dot');
    const text = $('#gamePillText');
    if (g.reachable && st && st.inWorld) {
      dot.className = 'dot ' + (st.busy || this.creating ? 'busy' : st.paused ? 'warn' : 'ok');
      text.textContent = `${st.player} · ${st.feet.join(' ')}${this.creating ? ' · building' : ''}`;
    } else if (g.reachable) { dot.className = 'dot warn'; text.textContent = 'Game open, not in a world'; }
    else if (g.text) { dot.className = 'dot bad'; text.textContent = 'Game not running'; }
    // refresh the card without rebuilding the inspector (keeps focus in inputs)
    const card = document.querySelector('[data-sec="game"] .game-card');
    if (card) {
      const tmp = document.createElement('div');
      tmp.innerHTML = this.gameHtml();
      card.replaceWith(tmp.querySelector('.game-card'));
    }
  }

  async pollGame() {
    if (this.polling) return;
    this.polling = true;
    try {
      const r = await api('/api/status');
      const before = JSON.stringify([this.game.reachable, this.game.status?.inWorld]);
      this.game = { ok: r.ok, reachable: r.reachable, text: r.text, status: r.ok ? parseStatus(r.text) : null };
      const after = JSON.stringify([this.game.reachable, this.game.status?.inWorld]);
      if (before !== after) this.renderGameSection();
      this.renderGame();
    } catch (e) {
      this.game = { ok: false, reachable: false, text: e.message, status: null };
      this.renderGame();
    } finally { this.polling = false; }
  }

  /** Rebuild only the "Build in game" section (the rest keeps focus and half-typed text). */
  renderGameSection() {
    const el = document.querySelector('[data-sec="game"]');
    if (!el) { this.renderInspector(); return; }
    const tmp = document.createElement('div');
    tmp.innerHTML = this.sectionHtml('game', 'Build in game', this.gameHtml());
    el.replaceWith(tmp.firstElementChild);
    $('.create-btn').disabled = !!(this.creating || this.undoing);
  }

  async create() {
    const ed = this.editor;
    if (this.creating || this.undoing) return;
    if (!ed.world.count) { this.toast('Build something first.'); return; }
    // busy from the first moment, so a double click cannot send it twice
    this.creating = true;
    this.stopRequested = false;
    this.renderGameSection();
    let started = false, done = 0, total = 0, stopped = false;
    const texts = [];
    const maybe = '\nThe game may have built some of that part; /aibuild undo in game removes it.';
    try {
      const r = await api('/api/status');
      if (!r.ok) { this.result = { ok: false, text: r.text }; this.openSection('game'); this.toast('The game is not reachable. Open Minecraft with the AIBuild mod.', 'bad'); return; }
      const st = parseStatus(r.text);
      if (!st.inWorld) { this.toast('Join a world in Minecraft first.', 'bad'); return; }
      const anchor = this.opts.anchor === 'look' ? st.look?.origin : st.feet;
      if (!anchor) { this.toast('You are not looking at a block. Look at the ground where it should go, or build where you stand.', 'bad'); return; }
      const turns = this.opts.face ? turnsFor(st.facing) : 0;
      const plan = planBuild(ed.world, ed.states, ed.marker, { turns, clearSpace: this.opts.clearSpace, maxBlocks: st.maxBlocks, maxSpan: st.maxSpan });
      if (!plan.parts.length) return;
      total = plan.parts.length;
      const where = `${anchor.join(', ')}${turns ? `, turned to face ${st.facing}` : ''}`;
      if (plan.count > 20000 || plan.parts.length > 1 || this.opts.clearSpace) {
        const ok = await this.confirm('Build in game?',
          `${plan.count.toLocaleString()} blocks at ${where}${plan.parts.length > 1 ? `, sent in ${plan.parts.length} parts` : ''}.` +
          (this.opts.clearSpace ? '\n\nThe space inside its box is cleared first.' : '') +
          '\n\nUndo last create puts back what was there.', 'Build it');
        if (!ok) return;
      }
      started = true;
      this.result = null;
      this.renderGameSection();
      this.renderGame();
      const name = 'MineBuild Studio: ' + (this.app.name || 'structure');
      for (const blocks of plan.parts) {
        if (this.stopRequested) { stopped = true; break; }
        const body = { name: total > 1 ? `${name} (${done + 1}/${total})` : name, origin: { x: anchor[0], y: anchor[1], z: anchor[2] }, blocks };
        if (this.opts.speed) body.speed = this.opts.speed;
        let res;
        try { res = await api('/api/build', body); }
        catch (e) { throw new Error(e.message + maybe); }
        texts.push(res.text);
        if (!res.ok) throw new Error(res.reachable ? res.text : res.text + maybe);
        done++;
        // a cancelled build answers normally, starting "Cancelled"
        if (/^Cancelled /.test(res.text) || this.stopRequested) { stopped = true; break; }
      }
      this.result = { ok: true, text: texts.join('\n') };
      if (stopped) this.toast(`Stopped after ${done} of ${total} part${total === 1 ? '' : 's'}. Undo last create removes what went in.`);
      else this.toast(`Built ${plan.count.toLocaleString()} blocks at ${where}.`, 'good');
    } catch (e) {
      this.result = { ok: false, text: e.message };
      this.toast(done ? `Stopped after ${done} of ${total} parts: ${e.message}` : e.message, 'bad');
    } finally {
      this.creating = false;
      if (started && done) this.lastCreate = { parts: done };
      this.renderGameSection();
      this.renderGame();
      this.pollGame();
    }
  }

  async undoCreate() {
    const lc = this.lastCreate;
    if (!lc || this.undoing || this.creating) return;
    this.undoing = true;
    let left = lc.parts;
    this.lastCreate = null;
    this.renderGameSection();
    const texts = [];
    try {
      while (left > 0) {
        const r = await api('/api/undo', {});
        texts.push(r.text);
        if (!r.ok) throw new Error(r.text);
        left--;
      }
      this.result = { ok: true, text: texts.join('\n') };
      this.toast('The last create was undone in game.', 'good');
    } catch (e) {
      if (left > 0) this.lastCreate = { parts: left };
      this.result = { ok: false, text: e.message };
      this.toast(e.message, 'bad');
    } finally {
      this.undoing = false;
      this.renderGameSection();
    }
  }

  async cancelCreate() {
    this.stopRequested = true; // no more parts after the one being built
    try { const r = await api('/api/cancel', {}); this.toast(r.text || 'Stopping…'); }
    catch (e) { this.toast(e.message, 'bad'); }
  }

  // ------------------------------------------------------------------------------------ dialogs

  modal(html, { wide = false } = {}) {
    const host = $('#modalHost');
    host.innerHTML = `<div class="modal${wide ? ' wide' : ''}">${html}</div>`;
    host.classList.add('open');
    host.onclick = e => { if (e.target === host || e.target.closest('[data-close]')) this.closeModal(); };
    return host.firstChild;
  }

  closeModal() {
    const host = $('#modalHost');
    host.classList.remove('open');
    host.innerHTML = '';
    if (this.modalResolve) { const r = this.modalResolve; this.modalResolve = null; r(null); }
  }

  confirm(title, text, okLabel = 'OK', danger = false) {
    return new Promise(resolve => {
      const m = this.modal(`<header>${esc(title)}<span class="spacer"></span><button class="x" data-close>✕</button></header>
        <div class="body"><p style="margin:0;white-space:pre-wrap;color:var(--dim)">${esc(text)}</p></div>
        <footer><button class="btn" data-close>Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" id="mOk">${esc(okLabel)}</button></footer>`);
      this.modalResolve = resolve;
      $('#mOk', m).onclick = () => { this.modalResolve = null; this.closeModal(); resolve(true); };
      setTimeout(() => $('#mOk', m).focus(), 30);
    });
  }

  prompt(title, label, value, okLabel = 'OK') {
    return new Promise(resolve => {
      const m = this.modal(`<header>${esc(title)}<span class="spacer"></span><button class="x" data-close>✕</button></header>
        <div class="body"><div class="field"><label>${esc(label)}</label><input class="input" id="mIn" value="${esc(value)}" spellcheck="false"></div></div>
        <footer><button class="btn" data-close>Cancel</button><button class="btn primary" id="mOk">${esc(okLabel)}</button></footer>`);
      this.modalResolve = resolve;
      const input = $('#mIn', m);
      const ok = () => { const v = input.value.trim(); if (!v) return; this.modalResolve = null; this.closeModal(); resolve(v); };
      $('#mOk', m).onclick = ok;
      input.onkeydown = e => { if (e.key === 'Enter') ok(); };
      setTimeout(() => { input.focus(); input.select(); }, 30);
    });
  }

  async newStructure() {
    if (this.app.unsaved() && !(await this.confirm('New structure?', 'The current structure has changes that are not saved to the library. Start a new one anyway?', 'Start new', true))) return;
    this.app.newStructure();
    this.toast('New structure');
  }

  async save(asNew) {
    const app = this.app;
    if (!app.world.count) { this.toast('Nothing to save yet.'); return; }
    let name = app.savedName && !asNew ? app.savedName : null;
    if (!name) {
      name = await this.prompt(asNew ? 'Save as' : 'Save structure', 'Name', app.name && app.name !== 'Untitled' ? app.name : '', 'Save');
      if (!name) return;
    }
    try {
      let r = await app.saveTo(name, !!app.savedName && app.savedName === name);
      if (r.exists) {
        if (!(await this.confirm('Replace it?', `There is already a structure called "${r.name}". Replace it?`, 'Replace', true))) return;
        r = await app.saveTo(name, true);
      }
      this.toast(`Saved "${r.name}"`, 'good');
      this.renderInspector();
    } catch (e) { this.toast(e.message, 'bad'); }
  }

  async openDialog() {
    let data;
    try { data = await api('/api/library'); } catch (e) { this.toast(e.message, 'bad'); return; }
    const items = data.items || [];
    const card = it => `<div class="card" data-open="${esc(it.name)}">
        <div class="pic">${it.hasPicture ? `<img src="/api/library/picture?name=${encodeURIComponent(it.name)}&t=${new Date(it.modified).getTime()}" alt="">` : '<span style="color:var(--faint)">no picture</span>'}</div>
        <div class="meta"><b>${esc(it.name)}</b><span>${it.blocks != null ? it.blocks.toLocaleString() + ' blocks' : ''}${it.size ? ' · ' + it.size.join(' × ') : ''} · ${new Date(it.modified).toLocaleDateString()}</span></div>
        <div class="acts"><button class="btn" data-open="${esc(it.name)}">Open</button><button class="btn danger" data-del="${esc(it.name)}">Delete</button></div></div>`;
    const m = this.modal(`<header>Open a structure<span class="spacer"></span>
        <input class="input" id="libSearch" placeholder="Search" style="width:200px;height:28px" spellcheck="false">
        <button class="btn" data-reveal style="height:28px">Show folder</button>
        <button class="btn primary" data-act="openFile" style="height:28px" title="A .schem, .litematic or .nbt file, or a structure from elsewhere (Ctrl+Shift+O)">Open a file…</button><button class="x" data-close>✕</button></header>
      <div class="body">${items.length ? `<div class="gallery" id="gal">${items.map(card).join('')}</div>` :
        `<p style="color:var(--dim);margin:0">Nothing saved yet. Structures are saved in <b>${esc(data.dir)}</b>.<br>Open a file opens a schematic (.schem, .litematic, .nbt); you can also drop one on the window.</p>`}</div>`, { wide: true });
    m.onclick = async e => {
      const del = e.target.closest('[data-del]');
      if (del) {
        e.stopPropagation();
        const name = del.dataset.del;
        if (!(await this.confirm('Delete structure?', `Move "${name}" to the Recycle Bin?`, 'Delete', true))) { this.openDialog(); return; }
        try { await api('/api/library/delete', { name }); this.toast(`"${name}" moved to the Recycle Bin`); } catch (err) { this.toast(err.message, 'bad'); }
        this.openDialog();
        return;
      }
      if (e.target.closest('[data-reveal]')) { api('/api/library/reveal', {}).catch(err => this.toast(err.message, 'bad')); return; }
      const op = e.target.closest('[data-open]');
      if (op) {
        const name = op.dataset.open;
        if (this.app.unsaved() && !(await this.confirm('Open structure?', 'The current structure has changes that are not saved to the library. Open another anyway?', 'Open', true))) return;
        this.closeModal();
        try { await this.app.openFromLibrary(name); this.toast(`Opened "${name}"`, 'good'); }
        catch (err) { this.toast(err.message, 'bad'); }
      }
    };
    const search = $('#libSearch', m);
    if (search) search.oninput = () => {
      const q = search.value.toLowerCase();
      m.querySelectorAll('.card').forEach(c => { c.style.display = c.dataset.open.toLowerCase().includes(q) ? '' : 'none'; });
    };
  }

  async settingsDialog() {
    let info;
    try { info = await api('/api/info'); } catch (e) { this.toast(e.message, 'bad'); return; }
    const jars = info.jars || [];
    const cur = info.settings.jarPath || '';
    const jarOptions = [`<option value="">Automatic (newest release: ${esc(jars[0]?.version || 'none found')})</option>`]
      .concat(jars.map(j => `<option value="${esc(j.path)}" ${j.path === cur ? 'selected' : ''}>${esc(j.version)}  ·  ${esc(j.path)}</option>`)).join('');
    const a = info.assets;
    const m = this.modal(`<header>Settings<span class="spacer"></span><button class="x" data-close>✕</button></header>
      <div class="body">
        <h2 style="font-size:11px;letter-spacing:.9px;text-transform:uppercase;color:var(--dim);margin:0 0 8px">The game</h2>
        <div class="field"><label>MCP address</label><input class="input" id="sUrl" value="${esc(info.settings.mcpUrl)}" spellcheck="false"></div>
        <div class="field"><label>Token</label><input class="input" id="sToken" type="password" placeholder="${info.settings.tokenSet ? 'set (leave empty to keep)' : 'only if mcpToken is set in aibuild.json'}"></div>
        <p style="font-size:12px;color:var(--faint);margin:8px 0 18px">The AIBuild mod opens this port when Minecraft starts. Default http://127.0.0.1:25586/mcp</p>
        <h2 style="font-size:11px;letter-spacing:.9px;text-transform:uppercase;color:var(--dim);margin:0 0 8px">Block models and textures</h2>
        <div class="field"><label>Minecraft jar</label><select class="input" id="sJar">${jarOptions}</select></div>
        <div class="field"><label>Or a path</label><input class="input" id="sJarPath" placeholder="C:\\...\\versions\\26.3\\26.3.jar" spellcheck="false"></div>
        <p style="font-size:12px;color:var(--faint);margin:8px 0 0">Now using ${esc(a.version || '?')} (${esc(a.state)})${a.error ? ': ' + esc(a.error) : ''}.<br>Read from your own game; nothing from Minecraft is shipped with the app. Changing it reloads the page.</p>
        <p style="font-size:12px;color:var(--faint);margin:14px 0 0">MineBuild Studio ${esc(info.version)} · saved structures: ${esc(info.libraryDir)}</p>
      </div>
      <footer><button class="btn" data-close>Cancel</button><button class="btn primary" id="sSave">Save</button></footer>`);
    $('#sSave', m).onclick = async () => {
      const body = { mcpUrl: $('#sUrl', m).value.trim() };
      const tok = $('#sToken', m).value;
      if (tok) body.mcpToken = tok;
      const path = $('#sJarPath', m).value.trim();
      const pick = $('#sJar', m).value;
      const jarChanged = path ? true : pick !== cur;
      if (path) body.jarPath = path;
      else if (pick !== cur) { if (pick) body.jarPath = pick; else body.clearJar = true; }
      try {
        const res = await api('/api/settings', body);
        this.closeModal();
        if (jarChanged) {
          if (res.assets.state === 'error') { this.toast(res.assets.error, 'bad'); return; }
          await this.app.flush();
          location.reload();
          return;
        }
        this.toast('Settings saved', 'good');
        this.pollGame();
      } catch (e) { this.toast(e.message, 'bad'); }
    };
  }

  // ------------------------------------------------------------------------------------ opening files

  pickFile() {
    const input = $('#filePicker');
    input.value = '';
    input.click();
  }

  /** The file picker, and dropping a file anywhere on the window (instead of the browser opening it). */
  bindFiles() {
    $('#filePicker').addEventListener('change', e => { const f = e.target.files && e.target.files[0]; if (f) this.openFile(f); });
    const overlay = $('#dropOverlay');
    const hasFiles = e => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
    let depth = 0;
    document.addEventListener('dragenter', e => { if (!hasFiles(e)) return; e.preventDefault(); depth++; overlay.classList.add('on'); });
    document.addEventListener('dragleave', e => { if (!hasFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) overlay.classList.remove('on'); });
    document.addEventListener('dragover', e => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
    document.addEventListener('drop', e => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      overlay.classList.remove('on');
      const f = e.dataTransfer.files[0];
      if (f) this.openFile(f);
    });
  }

  /** Read a file into a structure: schematics through the app, MineBuild structures (.json) here. */
  async readFile(file) {
    if (/\.json$/i.test(file.name)) {
      let data;
      try { data = JSON.parse(await file.text()); } catch { throw new Error(`${file.name} is not a MineBuild Studio structure.`); }
      checkStructure(data);
      return { structure: data, info: null };
    }
    if (file.size > 256 * 1024 * 1024) throw new Error(`${file.name} is bigger than 256 MB, more than the app opens.`);
    const res = await fetch('/api/import?name=' + encodeURIComponent(file.name), { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file });
    let data = null;
    try { data = await res.json(); } catch { /* reported below */ }
    if (!res.ok || !data || !data.structure) throw new Error((data && data.error) || `Could not open ${file.name} (${res.status}).`);
    return data;
  }

  /** Ask what to do with a file when something is already being built: open it instead, or paste it in. */
  chooseOpenOrPaste(name, blocks) {
    return new Promise(resolve => {
      const m = this.modal(`<header>Open ${esc(name)}<span class="spacer"></span><button class="x" data-close>✕</button></header>
        <div class="body"><p style="margin:0 0 12px;color:var(--dim)">${blocks.toLocaleString()} blocks. What should happen to the structure you have open?</p>
          <div class="choice">
            <button data-choice="open"><b>Open it on its own</b>Replaces the structure you have open (it stays in the library if you saved it).</button>
            <button data-choice="paste"><b>Paste it into this structure</b>Click in the view to place it, as many times as you like.</button>
          </div></div>
        <footer><button class="btn" data-close>Cancel</button></footer>`);
      this.modalResolve = resolve;
      m.onclick = e => {
        const c = e.target.closest('[data-choice]');
        if (!c) return;
        this.modalResolve = null;
        this.closeModal();
        resolve(c.dataset.choice);
      };
    });
  }

  async openFile(file) {
    const app = this.app;
    if ($('#modalHost').classList.contains('open')) this.closeModal();
    let data;
    try { data = await this.readFile(file); } catch (e) { this.toast(e.message, 'bad'); return; }
    const { structure, info } = data;
    const blocks = info ? info.blocks : Math.floor(structure.cells.length / 4);
    let mode = 'open';
    if (app.world.count) {
      mode = await this.chooseOpenOrPaste(file.name, blocks);
      if (!mode) return;
      if (mode === 'open' && app.unsaved() && !(await this.confirm('Open it?', 'The structure you have open has changes that are not saved to the library. Open the file anyway?', 'Open', true))) return;
    }
    let unknown;
    try {
      if (mode === 'open') unknown = app.openStructure(structure, null);
      else unknown = this.pasteStructure(structure);
    } catch (e) { this.toast(e.message, 'bad'); return; }
    const notes = [];
    if (info && info.blockEntities) notes.push(`What was inside ${info.blockEntities.toLocaleString()} blocks (chest items, sign text and the like) was left out.`);
    if (info && info.entities) notes.push(`${info.entities.toLocaleString()} entities (mobs, item frames, armor stands) were left out.`);
    if (unknown.length) notes.push(`Kept as placeholders, not in Minecraft ${app.reg.version}: ${unknown.slice(0, 6).map(u => u.replace(/^minecraft:/, '').replace(/\[.*$/, '')).join(', ')}${unknown.length > 6 ? '…' : ''}.`);
    const what = info ? ` (${info.format})` : '';
    const where = mode === 'paste' ? 'Click in the view to place it.' : info && !info.placedByFile ? 'It stands just in front of the blue figure.' : '';
    this.toast(`${mode === 'paste' ? 'Ready to paste' : 'Opened'} ${file.name}${what}: ${blocks.toLocaleString()} blocks. ${where}`.trim(), 'good');
    if (notes.length) this.toast(notes.join('\n'), unknown.length ? 'bad' : '');
  }

  /** Put a structure on the clipboard and start pasting it. Returns the blocks this version does not know. */
  pasteStructure(structure) {
    const ed = this.editor, states = this.app.states;
    const unknown = new Set();
    const sids = structure.palette.map(p => {
      const sid = states.parse(p);
      if (sid) return sid;
      unknown.add(p);
      return states.foreign(p);
    });
    const c = structure.cells;
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i + 3 < c.length; i += 4) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], c[i + k]); max[k] = Math.max(max[k], c[i + k]); }
    const cells = [];
    for (let i = 0; i + 3 < c.length; i += 4) cells.push([c[i] - min[0], c[i + 1] - min[1], c[i + 2] - min[2], sids[c[i + 3]]]);
    ed.startPaste({ cells, size: [max[0] - min[0] + 1, max[1] - min[1] + 1, max[2] - min[2] + 1], rev: Date.now() });
    return [...unknown];
  }

  /** Save the structure or the selection as a WorldEdit, Litematica or structure-block file. */
  async exportDialog(which = 'all') {
    const ed = this.editor, app = this.app;
    if (!app.world.count) { this.toast('Nothing to export yet.'); return; }
    const selCount = ed.selection ? ed.selectionCells().length : 0;
    const st = {
      which: which === 'selection' && selCount ? 'selection' : 'all',
      fmt: FORMATS[store.get('exportFormat')] ? store.get('exportFormat') : 'schem',
      name: app.name && app.name !== 'Untitled' ? app.name : '',
    };
    const dims = (min, max) => [max[0] - min[0] + 1, max[1] - min[1] + 1, max[2] - min[2] + 1];
    const m = this.modal('');
    const go = async () => {
      const btn = $('#xGo', m);
      if (!btn || btn.disabled) return;
      btn.disabled = true; btn.textContent = 'Exporting…';
      store.set('exportFormat', st.fmt);
      try {
        const data = collect(ed, st.which);
        const body = {
          format: st.fmt, name: st.name.trim() || 'Untitled', author: this.game.status?.player || '',
          size: data.size, offset: data.offset, palette: data.palette, cells: data.cells,
        };
        if (st.fmt === 'litematic') { try { body.preview = previewPixels(app.view, data.min, data.max); } catch (e) { console.warn('preview', e); } }
        const r = await api('/api/export', body);
        if (r.cancelled) { btn.disabled = false; btn.textContent = 'Export…'; return; }
        const file = r.path.split(/[\\/]/).pop();
        done(r, file);
        this.toast(`Exported ${data.count.toLocaleString()} blocks to ${file}`, 'good');
      } catch (e) {
        this.toast(e.message, 'bad');
        btn.disabled = false; btn.textContent = 'Export…';
      }
    };
    const form = () => {
      const b = st.which === 'selection' ? ed.selection : app.world.bounds();
      const d = dims(b.min, b.max);
      const count = st.which === 'selection' ? selCount : app.world.count;
      const boxes = st.which === 'selection' && ed.selection.boxes.length > 1 ? ` in ${ed.selection.boxes.length} boxes` : '';
      const big = st.fmt === 'nbt' && d.some(v => v > 48);
      m.innerHTML = `<header>Export schematic<span class="spacer"></span><button class="x" data-close>✕</button></header>
        <div class="body">
          <div class="field"><label>Export</label><div class="radio">
            <button data-what="all" class="${st.which === 'all' ? 'on' : ''}">Whole structure</button>
            <button data-what="selection" class="${st.which === 'selection' ? 'on' : ''}" ${selCount ? '' : 'disabled title="Select something first"'}>Selection</button></div></div>
          <p class="xinfo">${count.toLocaleString()} blocks${boxes}, within ${d.join(' × ')}</p>
          <div class="fmts">${Object.entries(FORMATS).map(([id, f]) => `<button class="fmt ${id === st.fmt ? 'on' : ''}" data-fmt="${id}"><i></i>
            <span><b>${f.title}</b> <code>${f.ext}</code><small>${f.tools}</small></span></button>`).join('')}</div>
          <div class="field" style="margin-top:14px"><label>Name</label><input class="input" id="xName" value="${esc(st.name)}" placeholder="Untitled" spellcheck="false"></div>
          ${big ? '<p class="xnote">Bigger than 48 × 48 × 48: a structure block cannot load it, but <code>/place template</code> can.</p>' : ''}
        </div>
        <footer><button class="btn" data-close>Cancel</button><button class="btn primary" id="xGo">Export…</button></footer>`;
      const name = $('#xName', m);
      name.oninput = () => { st.name = name.value; };
      name.onkeydown = e => { if (e.key === 'Enter') go(); };
      $('#xGo', m).onclick = go;
      setTimeout(() => $('#xGo', m)?.focus(), 30);
    };
    const done = (r, file) => {
      m.innerHTML = `<header>Exported<span class="spacer"></span><button class="x" data-close>✕</button></header>
        <div class="body">
          <div class="xdone"><svg viewBox="0 0 24 24"><path d="m5 12 5 5L20 7"/></svg><div><b>${esc(file)}</b><span>${esc(r.path)}</span></div></div>
          <p class="xhow">${FORMATS[st.fmt].how(esc(file))}</p>
        </div>
        <footer><button class="btn" data-x="reveal">Show in folder</button><span class="spacer"></span><button class="btn" data-x="again">Export another</button><button class="btn primary" data-close>Done</button></footer>`;
    };
    m.onclick = e => {
      const w = e.target.closest('[data-what]');
      if (w && !w.disabled) { st.which = w.dataset.what; form(); return; }
      const f = e.target.closest('[data-fmt]');
      if (f) { st.fmt = f.dataset.fmt; form(); return; }
      const x = e.target.closest('[data-x]');
      if (x && x.dataset.x === 'reveal') api('/api/export/reveal', {}).catch(err => this.toast(err.message, 'bad'));
      if (x && x.dataset.x === 'again') form();
    };
    form();
  }

  helpDialog() {
    const row = (k, d) => `<div><span>${d}</span><span>${k}</span></div>`;
    this.modal(`<header>Controls<span class="spacer"></span><button class="x" data-close>✕</button></header>
      <div class="body"><div class="help">
        <h4>Mouse</h4>
        ${row('<kbd>Left</kbd>', 'Use the tool')}${row('<kbd>Left drag</kbd>', 'Fill, clear, paint or select an area')}
        ${row('<kbd>↑</kbd> <kbd>↓</kbd> / wheel while dragging', 'Make the area taller or deeper')}${row('<kbd>Right click</kbd>', 'Remove a block')}
        ${row('<kbd>Right drag</kbd>', 'Turn the camera')}${row('<kbd>Middle drag</kbd> / <kbd>Shift</kbd>+<kbd>Right drag</kbd>', 'Pan')}
        ${row('<kbd>Middle click</kbd> / <kbd>Alt</kbd>+<kbd>Left</kbd>', 'Pick the block under the mouse')}${row('<kbd>Wheel</kbd>', 'Zoom towards the mouse')}
        <h4>Tools and blocks</h4>
        ${row('<kbd>B</kbd>', 'Build')}${row('<kbd>X</kbd>', 'Erase')}${row('<kbd>G</kbd>', 'Paint')}${row('<kbd>V</kbd>', 'Select')}
        ${row('<kbd>I</kbd>', 'Pick')}${row('<kbd>1</kbd>…<kbd>9</kbd>', 'Hotbar slot')}${row('<kbd>R</kbd> / <kbd>Shift</kbd>+<kbd>R</kbd>', 'Turn the block')}
        ${row('<kbd>F</kbd>', 'Upside down, other half, other axis')}${row('<kbd>/</kbd>', 'Search blocks')}${row('Drag a block onto a slot', 'Put it in the hotbar')}
        <h4>Keyboard building</h4>
        ${row('<kbd>Arrows</kbd>', 'Move the yellow cursor (follows the camera)')}${row('<kbd>PgUp</kbd> <kbd>PgDn</kbd>', 'Cursor up and down')}
        ${row('Hold <kbd>Space</kbd> + arrows', 'Lay blocks as you move')}${row('Hold <kbd>Shift</kbd> + arrows', 'Stretch a box')}
        ${row('<kbd>Enter</kbd>', 'Fill the box / place at the cursor')}${row('<kbd>Del</kbd>', 'Clear the box / the cursor block')}
        <h4>Selection</h4>
        ${row('<kbd>Ctrl</kbd> + drag or click (Select)', 'Add another box to the selection')}
        ${row('<kbd>Shift</kbd> + click (Select)', 'Select everything from the last block clicked to this one')}
        ${row('<kbd>Ctrl</kbd>+<kbd>Shift</kbd> + click (Select)', 'Add that range as another box')}
        ${row('<kbd>Ctrl</kbd>+<kbd>C</kbd> / <kbd>X</kbd> / <kbd>V</kbd>', 'Copy, cut, paste (click to place copies)')}${row('<kbd>Ctrl</kbd>+<kbd>A</kbd>', 'Select everything')}
        ${row('<kbd>Ctrl</kbd>+<kbd>arrows</kbd>, <kbd>PgUp</kbd>, <kbd>PgDn</kbd>', 'Move the selected blocks')}${row('<kbd>Ctrl</kbd>+<kbd>D</kbd> / <kbd>Esc</kbd>', 'Deselect')}
        ${row('<kbd>R</kbd> / <kbd>M</kbd> while pasting', 'Turn / mirror the paste')}
        <h4>View and file</h4>
        ${row('<kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> <kbd>Q</kbd> <kbd>E</kbd>', 'Fly the camera')}${row('<kbd>Home</kbd>', 'Frame the structure')}
        ${row('<kbd>[</kbd> <kbd>]</kbd> <kbd>\\</kbd>', 'Cut layers away / back / off')}${row('<kbd>Ctrl</kbd>+<kbd>Z</kbd> / <kbd>Y</kbd>', 'Undo / redo')}
        ${row('<kbd>Ctrl</kbd>+<kbd>S</kbd> / <kbd>O</kbd> / <kbd>N</kbd>', 'Save, open, new')}${row('<kbd>Ctrl</kbd>+<kbd>Enter</kbd>', 'Create in game')}
        ${row('<kbd>Ctrl</kbd>+<kbd>E</kbd>', 'Export a schematic (the selection, if there is one)')}
        ${row('<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>O</kbd> / drop a file', 'Open a .schem, .litematic or .nbt (or paste it in)')}
      </div>
      <p style="color:var(--faint);font-size:12px;margin:16px 0 0">Create sends the structure through the AIBuild mod's MCP port. The blue figure is where you stand in the game; with "Turn it to face my direction" on, its arrow becomes the way you look.</p></div>`, { wide: true });
  }
}
