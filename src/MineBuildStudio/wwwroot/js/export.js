// Schematic export: the structure (or the selection) as full block states, for the app to write as a
// WorldEdit .schem, a Litematica .litematic or the game's own structure .nbt.
import { States } from './states.js';
import { key } from './world.js';

export const FORMATS = {
  schem: {
    ext: '.schem', title: 'WorldEdit schematic', tools: 'WorldEdit, FastAsyncWorldEdit, Axiom',
    how: file => `In game: <code>//schem load ${file.replace(/\.schem$/i, '')}</code> then <code>//paste</code>. It lands where it would with Create, without the turn (add <code>-a</code> to skip the air).`,
  },
  litematic: {
    ext: '.litematic', title: 'Litematica schematic', tools: 'Litematica',
    how: () => 'In game: open Litematica\'s schematic browser (<code>M</code> + <code>C</code>), load it and place it.',
  },
  nbt: {
    ext: '.nbt', title: 'Structure file', tools: 'Structure blocks and /place template, no mods',
    how: file => `Put it in a world's <code>generated\\minecraft\\structures</code> folder, then <code>/place template minecraft:${file.replace(/\.nbt$/i, '')}</code>. Empty cells keep what is already there.`,
  },
};

/** The text the game reads for a block: its own properties plus the joins it would work out (fences, stairs). */
export function exportState(states, sid, at) {
  const s = states.info(sid);
  if (s.foreign) return s.key;
  const joins = states.displayProps(sid, at);
  return joins ? States.key(s.id, { ...s.props, ...joins }) : s.key;
}

/**
 * The blocks to export, `which` = 'all' or 'selection'. Joins are worked out from the exported blocks
 * only, so a selection is saved the way it would stand on its own.
 * Returns { min, max, size, offset, palette, cells } with cells as flat x, y, z, palette index from min.
 */
export function collect(editor, which) {
  const cells = which === 'selection' ? editor.selectionCells() : [...editor.world.entries()];
  if (!cells.length) throw new Error(which === 'selection' ? 'There are no blocks in the selection.' : 'Nothing to export yet.');
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  const byPos = new Map();
  for (const [x, y, z, sid] of cells) {
    byPos.set(key(x, y, z), sid);
    if (x < min[0]) min[0] = x; if (y < min[1]) min[1] = y; if (z < min[2]) min[2] = z;
    if (x > max[0]) max[0] = x; if (y > max[1]) max[1] = y; if (z > max[2]) max[2] = z;
  }
  const palette = [], index = new Map(), flat = new Array(cells.length * 4);
  let i = 0;
  for (const [x, y, z, sid] of cells) {
    const text = exportState(editor.states, sid, (dx, dy, dz) => byPos.get(key(x + dx, y + dy, z + dz)) || 0);
    let p = index.get(text);
    if (p === undefined) { p = palette.length; palette.push(text); index.set(text, p); }
    flat[i++] = x - min[0]; flat[i++] = y - min[1]; flat[i++] = z - min[2]; flat[i++] = p;
  }
  const m = editor.marker;
  return {
    min, max, count: cells.length, palette, cells: flat,
    size: [max[0] - min[0] + 1, max[1] - min[1] + 1, max[2] - min[2] + 1],
    offset: [min[0] - m[0], min[1] - m[1], min[2] - m[2]],
  };
}

/** A square ARGB picture for Litematica's schematic browser. */
export function previewPixels(view, min, max, side = 140) {
  const img = view.snapshotImage(min, max, side, side);
  const out = new Array(side * side);
  for (let i = 0, p = 0; i < out.length; i++, p += 4) {
    const d = img.data;
    out[i] = ((d[p + 3] << 24) | (d[p] << 16) | (d[p + 1] << 8) | d[p + 2]) | 0;
  }
  return out;
}
