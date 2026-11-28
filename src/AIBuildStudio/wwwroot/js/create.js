// Talking to the game: reading the player's status and sending the structure to the AIBuild mod's
// build tool, turned to face the player and split into parts when it is bigger than one build allows.
import { HORIZONTAL } from './registry.js';

export async function api(path, body, method) {
  const opts = { method: method || (body === undefined ? 'GET' : 'POST'), headers: {} };
  if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = typeof body === 'string' ? body : JSON.stringify(body); }
  const res = await fetch(path, opts);
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new Error((data && data.error) || `${path} failed (${res.status})`);
  return data;
}

/** Pull the useful parts out of get_status's text. */
export function parseStatus(text) {
  const s = { raw: text, inWorld: false };
  let m = text.match(/^Game: (.*)$/m);
  s.game = m ? m[1] : '';
  m = text.match(/^Player: (\S+) in (\S+) at (-?[\d.]+), (-?[\d.]+), (-?[\d.]+) \(standing in block (-?\d+),(-?\d+),(-?\d+)\), (\w+)/m);
  if (m) {
    s.inWorld = true;
    s.player = m[1];
    s.dimension = m[2];
    s.pos = [+m[3], +m[4], +m[5]];
    s.feet = [+m[6], +m[7], +m[8]];
    s.mode = m[9];
  }
  m = text.match(/^Facing: (\w+) \(yaw (-?[\d.]+), pitch (-?[\d.]+)/m);
  if (m) { s.facing = m[1]; s.yaw = +m[2]; s.pitch = +m[3]; }
  m = text.match(/^Looking at: (\S+) at (-?\d+),(-?\d+),(-?\d+) \((\w+) face, ([\d.]+) blocks away\)\. Something built there would start at (-?\d+),(-?\d+),(-?\d+)/m);
  if (m) s.look = { block: m[1].replace(/^minecraft:/, ''), at: [+m[2], +m[3], +m[4]], face: m[5], dist: +m[6], origin: [+m[7], +m[8], +m[9]] };
  s.paused = /^PAUSED/m.test(text);
  m = text.match(/^Building: (.*)$/m);
  s.building = m ? m[1].trim() : '';
  s.busy = !!s.building && !/^idle/i.test(s.building);
  m = text.match(/Limits per build: (\d+) blocks, (\d+) across/);
  s.maxBlocks = m ? +m[1] : 250000;
  s.maxSpan = m ? +m[2] : 512;
  return s;
}

/** Quarter turns that take the editor's forward (north, -Z) to the player's facing. */
export function turnsFor(facing) { return Math.max(0, HORIZONTAL.indexOf(facing || 'north')); }

/** Turn an offset clockwise (seen from above) by k quarter turns. */
export function rotateOffset([x, y, z], k) {
  for (let i = 0; i < (k & 3); i++) [x, z] = [-z, x];
  return [x, y, z];
}

/**
 * Merge cells of the same block into boxes: grow along x, then z, then y.
 * cells: Map(key -> {p:[x,y,z], b:'block string'}) where key is "x,y,z". Returns [{block,x,y,z,x2,y2,z2}].
 */
export function mergeBoxes(cells) {
  const used = new Set();
  const free = (x, y, z, b) => { const k = x + ',' + y + ',' + z; if (used.has(k)) return false; const c = cells.get(k); return !!c && c.b === b; };
  const order = [...cells.values()].sort((a, b) => a.p[1] - b.p[1] || a.p[2] - b.p[2] || a.p[0] - b.p[0]);
  const out = [];
  for (const c of order) {
    const [x0, y0, z0] = c.p;
    if (used.has(x0 + ',' + y0 + ',' + z0)) continue;
    const b = c.b;
    let x1 = x0;
    while (free(x1 + 1, y0, z0, b)) x1++;
    let z1 = z0;
    outerZ: while (true) {
      for (let x = x0; x <= x1; x++) if (!free(x, y0, z1 + 1, b)) break outerZ;
      z1++;
    }
    let y1 = y0;
    outerY: while (true) {
      for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) if (!free(x, y1 + 1, z, b)) break outerY;
      y1++;
    }
    for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) used.add(x + ',' + y + ',' + z);
    const e = { block: b, x: x0, y: y0, z: z0 };
    if (x1 !== x0 || y1 !== y0 || z1 !== z0) Object.assign(e, { x2: x1, y2: y1, z2: z1 });
    out.push(e);
  }
  return out;
}

/** Block text the game accepts: display-only properties dropped, leaves kept from decaying. */
export function blockText(states, sid) {
  const s = states.info(sid);
  if (s.id === 'air') return 'air';
  return s.key;
}

/**
 * Everything the build needs, in offsets from the anchor: per part a list of boxes.
 * opts: { turns, clearSpace, maxBlocks, maxSpan }
 */
export function planBuild(world, states, marker, opts) {
  const cells = new Map();
  let min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const [x, y, z, sid] of world.entries()) {
    const off = rotateOffset([x - marker[0], y - marker[1], z - marker[2]], opts.turns);
    const r = opts.turns ? states.rotate(sid, opts.turns) : sid;
    cells.set(off.join(','), { p: off, b: blockText(states, r) });
    for (let i = 0; i < 3; i++) { if (off[i] < min[i]) min[i] = off[i]; if (off[i] > max[i]) max[i] = off[i]; }
  }
  if (!cells.size) return { parts: [], count: 0 };
  // Split into parts that each fit one build: no wider or taller than the span limit, and no more
  // blocks than the block limit (the cleared box counts too). Tiles in x and z, bands in y.
  const span = Math.max(1, Math.min(opts.maxSpan || 512, 512));
  const budget = Math.max(1, Math.floor((opts.maxBlocks || 250000) * 0.95));
  const size = [max[0] - min[0] + 1, max[1] - min[1] + 1, max[2] - min[2] + 1];
  const band = Math.min(span, size[1]);
  let tile = Math.max(1, Math.min(span, Math.max(size[0], size[2])));
  // one layer of a tile must always fit, and a whole cleared column when clearing
  while (tile > 1 && tile * tile * (opts.clearSpace ? band : 1) > budget) tile = Math.max(1, Math.floor(tile / 2));
  const parts = new Map();
  const partAt = (tx, ty, tz) => {
    const pk = tx + ',' + ty + ',' + tz;
    if (!parts.has(pk)) parts.set(pk, { tx, ty, tz, cells: new Map() });
    return parts.get(pk);
  };
  // clearing covers the whole box, so every tile over it takes part even when it holds no blocks
  if (opts.clearSpace)
    for (let tx = 0; tx * tile < size[0]; tx++) for (let ty = 0; ty * band < size[1]; ty++) for (let tz = 0; tz * tile < size[2]; tz++) partAt(tx, ty, tz);
  for (const [k, c] of cells)
    partAt(Math.floor((c.p[0] - min[0]) / tile), Math.floor((c.p[1] - min[1]) / band), Math.floor((c.p[2] - min[2]) / tile)).cells.set(k, c);
  const out = [];
  const volume = b => ((b.x2 ?? b.x) - b.x + 1) * ((b.y2 ?? b.y) - b.y + 1) * ((b.z2 ?? b.z) - b.z + 1);
  // bottom bands first, so what holds things up goes in before what sits on it
  for (const part of [...parts.values()].sort((a, b) => a.ty - b.ty || a.tx - b.tx || a.tz - b.tz)) {
    let boxes = mergeBoxes(part.cells);
    if (opts.clearSpace) {
      const x0 = min[0] + part.tx * tile, y0 = min[1] + part.ty * band, z0 = min[2] + part.tz * tile;
      boxes = [{ block: 'air', x: x0, y: y0, z: z0, x2: Math.min(max[0], x0 + tile - 1), y2: Math.min(max[1], y0 + band - 1), z2: Math.min(max[2], z0 + tile - 1) }, ...boxes];
    }
    let chunk = [], n = 0;
    for (const b of boxes) {
      const v = volume(b);
      if (n + v > budget && chunk.length) { out.push(chunk); chunk = []; n = 0; }
      if (v > budget) {
        // a box bigger than one build: cut it into slabs; a slab is at most tile x tile, which fits
        const h = (b.y2 ?? b.y) - b.y + 1, per = Math.max(1, Math.floor(budget / (v / h)));
        for (let y = b.y; y <= (b.y2 ?? b.y); y += per) out.push([{ ...b, y, y2: Math.min(b.y2 ?? b.y, y + per - 1) }]);
        continue;
      }
      chunk.push(b); n += v;
    }
    if (chunk.length) out.push(chunk);
  }
  return { parts: out, count: cells.size, min, max };
}
