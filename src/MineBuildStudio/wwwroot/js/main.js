// Start-up: read the game files, build the editor, restore the last session, keep it autosaved.
import { Atlas, Registry } from './registry.js';
import { States } from './states.js';
import { World } from './world.js';
import { Mesher } from './mesher.js';
import { View } from './view.js';
import { Editor } from './editor.js';
import { Icons } from './icons.js';
import { UI } from './ui.js';
import { api } from './create.js';

const $ = s => document.querySelector(s);
window.__mbsErrors = [];
window.addEventListener('error', e => window.__mbsErrors.push(String(e.message)));
window.addEventListener('unhandledrejection', e => window.__mbsErrors.push(String(e.reason && e.reason.message || e.reason)));

function loading(text, frac) {
  $('#loadingText').textContent = text;
  if (frac !== undefined) $('#loadingBar').style.width = Math.round(5 + frac * 95) + '%';
}

class App {
  constructor() {
    this.name = 'Untitled';
    this.savedName = null;
    this.savedRevision = 0;
    this.autosaveTimer = null;
    this.ready = false;
  }

  async start() {
    loading('Finding your Minecraft files…', 0.02);
    let info = null;
    try { info = await api('/api/info'); } catch { /* shown below if the bundle fails too */ }
    if (info && info.assets && info.assets.version) loading(`Reading Minecraft ${info.assets.version}…`, 0.05);
    else loading('Reading block models and textures from your Minecraft jar (first start only takes a few seconds)…', 0.05);
    const res = await fetch('/api/assets');
    if (!res.ok) {
      let msg = `The game files could not be loaded (${res.status}).`;
      try { msg = (await res.json()).error || msg; } catch { /* keep the generic text */ }
      throw new Error(msg);
    }
    const bundle = await res.json();
    loading(`Minecraft ${bundle.version}: preparing ${Object.keys(bundle.textures).length} textures…`, 0.35);
    const atlas = new Atlas();
    await atlas.build(bundle.textures, f => loading(`Minecraft ${bundle.version}: preparing textures…`, 0.35 + f * 0.4));
    loading('Building the block list…', 0.8);
    await new Promise(r => setTimeout(r, 0));
    this.reg = new Registry(bundle, atlas);
    this.states = new States(this.reg);
    this.world = new World();
    this.view = new View($('#view'), atlas.texture);
    this.mesher = new Mesher(this.world, this.reg, this.states, this.view.blocks, this.view.materials);
    this.editor = new Editor({ view: this.view, world: this.world, states: this.states, reg: this.reg, mesher: this.mesher });
    this.icons = new Icons(this.mesher, this.states, this.reg, atlas.texture);
    this.version = info ? info.version : '';
    $('#sbAssets').textContent = `Minecraft ${bundle.version} · ${this.reg.list.length} blocks · MineBuild Studio ${this.version}`;

    // keep meshes current every frame (cheap when nothing changed)
    this.view.onFrame = () => {
      this.mesher.sync();
      if (this.mesher.pending.size) { this.mesher.update(14); this.view.needsRender = true; }
    };
    this.world.onChange = () => { this.ui && this.ui.updateCounts(); this.scheduleAutosave(); };

    loading('Restoring your last session…', 0.9);
    await this.restore();
    this.ui = new UI(this);
    this.ui.updateCounts();
    this.editor.frameAll();
    this.setTitle();
    this.ready = true;
    $('#loading').classList.add('done');
    setTimeout(() => $('#loading').remove(), 500);
    $('#view').tabIndex = 0;
  }

  // ------------------------------------------------------------------------------------ naming

  setName(n) {
    this.name = (n || '').trim() || 'Untitled';
    this.setTitle();
    this.scheduleAutosave();
  }

  setTitle() { document.title = `${this.name}${this.unsaved() ? ' •' : ''} · MineBuild Studio`; }

  unsaved() { return this.world.count > 0 && this.world.revision !== this.savedRevision; }

  // ------------------------------------------------------------------------------------ autosave

  snapshot() {
    const data = this.world.serialize(this.states, this.name, this.editor.marker);
    data.session = { savedName: this.savedName, saved: this.world.revision === this.savedRevision };
    return data;
  }

  scheduleAutosave() {
    this.setTitle();
    if (!this.ready) return;
    clearTimeout(this.autosaveTimer);
    this.autosaveTimer = setTimeout(() => this.flush(), 900);
  }

  /** Write the autosave. Writes run one after another, each with the state at the moment it starts. */
  flush() {
    clearTimeout(this.autosaveTimer);
    this.autosaveTimer = null;
    this.flushing = (this.flushing || Promise.resolve()).then(async () => {
      try { await api('/api/autosave', JSON.stringify(this.snapshot())); }
      catch (e) { console.warn('autosave failed', e); this.ui && this.ui.toast('Autosave failed: ' + e.message, 'bad'); }
    });
    return this.flushing;
  }

  /** Called by the window as it closes: write the last state, then say so. */
  async flushAndNotify() {
    try { if (this.ready) await this.flush(); }
    finally { if (window.chrome && window.chrome.webview) window.chrome.webview.postMessage('flushed'); }
  }

  async restore() {
    let data = null;
    try {
      const res = await fetch('/api/autosave');
      if (res.status === 200) data = await res.json();
    } catch { /* first start */ }
    if (!data) return;
    try {
      const unknown = this.world.load(this.states, data);
      this.name = data.name || 'Untitled';
      if (Array.isArray(data.marker)) this.editor.setMarker(data.marker);
      this.savedName = data.session?.savedName || null;
      this.savedRevision = data.session?.saved ? this.world.revision : -1;
      if (unknown.length) setTimeout(() => this.ui.toast(`Skipped blocks this Minecraft version does not have: ${unknown.slice(0, 6).join(', ')}`, 'bad'), 800);
    } catch (e) { console.warn('restore failed', e); }
  }

  // ------------------------------------------------------------------------------------ files

  newStructure() {
    this.world.clear(false);
    this.editor.setSelection(null);
    this.editor.setMarker([0, 0, 0]);
    this.editor.setClip(null);
    this.name = 'Untitled';
    this.savedName = null;
    this.savedRevision = this.world.revision;
    this.editor.frameAll();
    this.ui.renderInspector();
    this.flush();
  }

  async saveTo(name, overwrite) {
    const b = this.world.bounds();
    let picture = null;
    if (b) { try { picture = this.view.snapshot(b.min, b.max, 640, 400); } catch (e) { console.warn('picture', e); } }
    this.name = name;
    const data = this.world.serialize(this.states, name, this.editor.marker);
    const r = await api('/api/library/save', { name, data, picture, overwrite });
    if (r.saved) {
      this.name = r.name;
      this.savedName = r.name;
      this.savedRevision = this.world.revision;
      this.setTitle();
      this.flush();
    }
    return r;
  }

  async openFromLibrary(name) {
    const res = await fetch('/api/library/file?name=' + encodeURIComponent(name));
    if (!res.ok) throw new Error('Could not open ' + name);
    const unknown = this.openStructure(await res.json(), name);
    if (unknown.length) this.ui.toast(`Kept blocks this Minecraft version does not have as placeholders: ${unknown.slice(0, 6).join(', ')}`, 'bad');
  }

  /**
   * Replace the open structure. `savedName` is its name in the library, or null for a file opened from
   * elsewhere (it then counts as not saved). Returns the blocks this Minecraft version does not know.
   */
  openStructure(data, savedName = null) {
    const unknown = this.world.load(this.states, data);
    this.editor.setSelection(null);
    this.editor.setClip(null);
    this.editor.setMarker(Array.isArray(data.marker) ? data.marker : [0, 0, 0]);
    this.name = data.name || savedName || 'Untitled';
    this.savedName = savedName;
    this.savedRevision = savedName ? this.world.revision : -1;
    this.editor.frameAll();
    this.ui.renderInspector();
    this.setTitle();
    this.flush();
    return unknown;
  }

  selfTest() {
    if (!this.ready) return { ready: false, errors: window.__mbsErrors };
    const gl = this.view.renderer.getContext();
    return {
      ready: true,
      ok: !!gl && window.__mbsErrors.length === 0 && this.reg.list.length > 500,
      webgl2: typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext,
      blocks: this.reg.list.length, minecraft: this.reg.version, cells: this.world.count,
      tiles: document.querySelectorAll('.blk').length, errors: window.__mbsErrors,
    };
  }
}

const app = new App();
window.__mbs = {
  app,
  selfTest: () => app.selfTest(),
  flushAndNotify: () => app.flushAndNotify(),
};
app.start().catch(e => {
  console.error(e);
  window.__mbsErrors.push(String(e.message || e));
  loading(e.message || String(e), 1);
  $('#loadingBar').style.background = '#ff5d5d';
  $('#loadingActions').hidden = false;
  window.__mbs.selfTest = () => ({ ready: true, ok: false, error: String(e.message || e) });
  document.addEventListener('click', ev => {
    const b = ev.target.closest('[data-act]');
    if (!b) return;
    if (b.dataset.act === 'retry') location.reload();
    if (b.dataset.act === 'settings') chooseJar();
  });
});

async function chooseJar() {
  let info;
  try { info = await api('/api/info'); } catch { return; }
  const list = (info.jars || []).map(j => `${j.version}: ${j.path}`).join('\n');
  const path = window.prompt(`Path to a Minecraft client jar.${list ? '\n\nFound:\n' + list : ''}`, info.jars?.[0]?.path || '');
  if (!path) return;
  try { await api('/api/settings', { jarPath: path }); location.reload(); }
  catch (e) { loading(e.message, 1); }
}
