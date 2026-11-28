// Block registry: everything the game's own files say about each block, turned into geometry.
// Block states and models come from the user's Minecraft jar (served by the app as one bundle).
import * as THREE from 'three';

export const DIRS = ['down', 'up', 'north', 'south', 'west', 'east'];
export const DIR_VEC = { down: [0, -1, 0], up: [0, 1, 0], north: [0, 0, -1], south: [0, 0, 1], west: [-1, 0, 0], east: [1, 0, 0] };
export const OPPOSITE = { down: 'up', up: 'down', north: 'south', south: 'north', west: 'east', east: 'west' };
export const HORIZONTAL = ['north', 'east', 'south', 'west']; // clockwise seen from above
export const DIR_INDEX = { down: 0, up: 1, north: 2, south: 3, west: 4, east: 5 };

export function vecToDir(v) {
  const [x, y, z] = v;
  const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
  if (ay >= ax && ay >= az) return y > 0 ? 'up' : 'down';
  if (ax >= az) return x > 0 ? 'east' : 'west';
  return z > 0 ? 'south' : 'north';
}

// ------------------------------------------------------------------------------------------ atlas

const CELL = 18; // 16 px tile plus a 1 px repeated edge all round, so nearest sampling never bleeds
const COLS = 64;

export class Atlas {
  constructor() {
    this.tex = new Map();
    this.canvas = document.createElement('canvas');
  }

  async build(textures, onProgress) {
    const names = Object.keys(textures);
    const rows = Math.ceil((names.length + 2) / COLS);
    const c = this.canvas;
    c.width = COLS * CELL;
    c.height = rows * CELL;
    this.W = c.width; this.H = c.height;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = false;
    let slot = 0, done = 0;
    const place = (name, draw) => {
      const x = (slot % COLS) * CELL, y = Math.floor(slot / COLS) * CELL;
      slot++;
      draw(ctx, x + 1, y + 1);
      // repeat the outer pixels into the padding
      ctx.drawImage(c, x + 1, y + 1, 16, 1, x + 1, y, 16, 1);
      ctx.drawImage(c, x + 1, y + 16, 16, 1, x + 1, y + 17, 16, 1);
      ctx.drawImage(c, x + 1, y, 1, CELL, x, y, 1, CELL);
      ctx.drawImage(c, x + 16, y, 1, CELL, x + 17, y, 1, CELL);
      const px = ctx.getImageData(x + 1, y + 1, 16, 16).data;
      let clear = 0, partial = 0, r = 0, g = 0, b = 0, n = 0;
      for (let i = 0; i < px.length; i += 4) {
        const a = px[i + 3];
        if (a < 8) clear++;
        else if (a < 248) partial++;
        if (a >= 8) { r += px[i]; g += px[i + 1]; b += px[i + 2]; n++; }
      }
      const cls = partial > 6 ? 'translucent' : clear > 0 ? 'cutout' : 'opaque';
      this.tex.set(name, { x, y, cls, avg: n ? [r / n, g / n, b / n] : [128, 128, 128] });
    };

    // synthetic: the carve marker, and a pattern for anything missing
    place('studio:air', (g, x, y) => {
      g.clearRect(x, y, 16, 16);
      g.fillStyle = 'rgba(120,190,255,0.85)';
      for (let i = 0; i < 16; i += 4) { g.fillRect(x + i, y, 2, 1); g.fillRect(x + i, y + 15, 2, 1); g.fillRect(x, y + i, 1, 2); g.fillRect(x + 15, y + i, 1, 2); }
    });
    place('studio:missing', (g, x, y) => {
      for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { g.fillStyle = (i + j) % 2 ? '#000' : '#f0f'; g.fillRect(x + i * 4, y + j * 4, 4, 4); }
    });

    const images = await Promise.all(names.map(async name => {
      const img = new Image();
      img.src = textures[name];
      try { await img.decode(); } catch { return null; }
      done++;
      if (onProgress && done % 100 === 0) onProgress(done / names.length);
      return img;
    }));
    names.forEach((name, i) => {
      const img = images[i];
      if (!img || !img.width) return;
      const f = img.width; // animated textures are a vertical strip of square frames: take the first
      place(name, (g, x, y) => { g.clearRect(x, y, 16, 16); g.drawImage(img, 0, 0, f, Math.min(f, img.height), x, y, 16, 16); });
    });

    this.texture = new THREE.CanvasTexture(c);
    this.texture.magFilter = THREE.NearestFilter;
    this.texture.minFilter = THREE.NearestFilter;
    this.texture.generateMipmaps = false;
    this.texture.flipY = false;
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.needsUpdate = true;
  }

  get(name) { return this.tex.get(name) || this.tex.get('studio:missing'); }
  has(name) { return this.tex.has(name); }
  u(t, px) { return (t.x + 1 + px) / this.W; }
  v(t, px) { return (t.y + 1 + px) / this.H; }
}

// ------------------------------------------------------------------------------------------ tints

const GRASS = 0x91bd59, FOLIAGE = 0x77ab2f, WATER = 0x3f76e4;
const TINTS = {
  grass_block: GRASS, short_grass: GRASS, tall_grass: GRASS, fern: GRASS, large_fern: GRASS, potted_fern: GRASS,
  sugar_cane: GRASS, bush: GRASS, oak_leaves: FOLIAGE, jungle_leaves: FOLIAGE, acacia_leaves: FOLIAGE, dark_oak_leaves: FOLIAGE,
  mangrove_leaves: 0x8db127, vine: FOLIAGE, birch_leaves: 0x80a755, spruce_leaves: 0x619961, lily_pad: 0x208030, water: WATER,
  water_cauldron: WATER, bubble_column: WATER, redstone_wire: 0xb01010, melon_stem: 0x80b000, pumpkin_stem: 0x80b000,
  attached_melon_stem: 0xe0c71c, attached_pumpkin_stem: 0xe0c71c, leaf_litter: 0xa38150,
};
const tintCache = new Map();
function tintColor(id) {
  if (tintCache.has(id)) return tintCache.get(id);
  const hex = TINTS[id] ?? (id.endsWith('_leaves') && !/cherry|azalea|pale_oak/.test(id) ? FOLIAGE : 0xffffff);
  const c = new THREE.Color().setHex(hex, THREE.SRGBColorSpace);
  const out = [c.r, c.g, c.b];
  tintCache.set(id, out);
  return out;
}

// Minecraft's face shading, applied in sRGB like the game and converted for three.js
const SHADE = { up: 1.0, down: 0.5, north: 0.8, south: 0.8, west: 0.6, east: 0.6 };
const lin = v => Math.pow(v, 2.2);

// ------------------------------------------------------------------------------------------ geometry helpers

function faceCorners(dir, f, t) {
  // four corners in the order top-left, bottom-left, bottom-right, top-right as the texture sees them
  switch (dir) {
    case 'north': return [[t[0], t[1], f[2]], [t[0], f[1], f[2]], [f[0], f[1], f[2]], [f[0], t[1], f[2]]];
    case 'south': return [[f[0], t[1], t[2]], [f[0], f[1], t[2]], [t[0], f[1], t[2]], [t[0], t[1], t[2]]];
    case 'west': return [[f[0], t[1], f[2]], [f[0], f[1], f[2]], [f[0], f[1], t[2]], [f[0], t[1], t[2]]];
    case 'east': return [[t[0], t[1], t[2]], [t[0], f[1], t[2]], [t[0], f[1], f[2]], [t[0], t[1], f[2]]];
    case 'up': return [[f[0], t[1], f[2]], [f[0], t[1], t[2]], [t[0], t[1], t[2]], [t[0], t[1], f[2]]];
    default: return [[f[0], f[1], t[2]], [f[0], f[1], f[2]], [t[0], f[1], f[2]], [t[0], f[1], t[2]]];
  }
}

function defaultUV(dir, f, t) {
  switch (dir) {
    case 'down': return [f[0], 16 - t[2], t[0], 16 - f[2]];
    case 'up': return [f[0], f[2], t[0], t[2]];
    case 'north': return [16 - t[0], 16 - t[1], 16 - f[0], 16 - f[1]];
    case 'south': return [f[0], 16 - t[1], t[0], 16 - f[1]];
    case 'west': return [f[2], 16 - t[1], t[2], 16 - f[1]];
    default: return [16 - t[2], 16 - t[1], 16 - f[2], 16 - f[1]];
  }
}

function rotAxis(p, axis, deg, origin, rescale) {
  const a = deg * Math.PI / 180;
  let c = Math.cos(a), s = Math.sin(a);
  if (Math.abs(deg % 90) < 1e-6) { c = Math.round(c); s = Math.round(s); }
  const x = p[0] - origin[0], y = p[1] - origin[1], z = p[2] - origin[2];
  let nx = x, ny = y, nz = z;
  if (axis === 'x') { ny = y * c - z * s; nz = y * s + z * c; }
  else if (axis === 'y') { nx = x * c + z * s; nz = -x * s + z * c; }
  else { nx = x * c - y * s; ny = x * s + y * c; }
  if (rescale) {
    const k = 1 / Math.max(Math.abs(Math.cos(a)), 1e-3);
    if (axis !== 'x') nx *= k;
    if (axis !== 'y') ny *= k;
    if (axis !== 'z') nz *= k;
  }
  return [nx + origin[0], ny + origin[1], nz + origin[2]];
}

const CENTER = [8, 8, 8], ZERO = [0, 0, 0];
function variantRotate(p, x, y, origin = CENTER) {
  let q = p;
  if (x) q = rotAxis(q, 'x', -x, origin, false);
  if (y) q = rotAxis(q, 'y', -y, origin, false);
  return q;
}

// preferred value for a property the user did not set (what the game would most likely show)
const PREF = {
  waterlogged: 'false', powered: 'false', lit: 'false', open: 'false', snowy: 'false', occupied: 'false', attached: 'false',
  triggered: 'false', inverted: 'false', conditional: 'false', extended: 'false', short: 'false', locked: 'false',
  enabled: 'true', hanging: 'false', has_book: 'false', berries: 'false', bloom: 'false', drag: 'true', bottom: 'false',
  half: 'bottom', type: 'bottom', part: 'foot', hinge: 'left', face: 'floor', axis: 'y', facing: 'north', mode: 'compare',
  delay: '1', shape: 'straight', age: '0', level: '0', power: '0', rotation: '0', stage: '0', moisture: '7', bites: '0',
  candles: '1', pickles: '1', eggs: '1', layers: '1', hatch: '0', thickness: 'tip', vertical_direction: 'up', tilt: 'none',
  up: 'false', down: 'false', north: 'false', south: 'false', east: 'false', west: 'false', in_wall: 'false',
  flower_amount: '4', segment_amount: '4', leaves: 'none', honey_level: '0', charges: '0', dusted: '0', note: '0',
  sculk_sensor_phase: 'inactive', trial_spawner_state: 'inactive', vault_state: 'inactive', copper_golem_pose: 'standing',
  side_chain: 'unconnected',
};
const GENERIC = ['false', 'none', '0', 'bottom', 'lower', 'north', 'floor', 'single', 'straight', 'y', 'foot', 'left', 'tip'];

function sortValues(values) {
  if (values.every(v => /^\d+$/.test(v))) return values.sort((a, b) => +a - +b);
  if (values.length === 2 && values.includes('true') && values.includes('false')) return ['false', 'true'];
  return values;
}

// ------------------------------------------------------------------------------------------ categories

export const CATEGORIES = ['All', 'Building', 'Colored', 'Natural', 'Plants', 'Functional', 'Redstone', 'Other'];
const COLORS = 'white|orange|magenta|light_blue|yellow|lime|pink|gray|light_gray|cyan|purple|blue|brown|green|red|black';
const RX = {
  colored: new RegExp(`^(${COLORS})_(wool|carpet|concrete|concrete_powder|terracotta|glazed_terracotta|stained_glass|stained_glass_pane|candle|bed|banner|shulker_box|candle_cake)$`),
  redstone: /redstone|repeater|comparator|piston|observer|hopper|dropper|dispenser|lever|_button$|_pressure_plate$|rail$|^tnt$|^target$|daylight_detector|note_block|sculk_sensor|tripwire|crafter|copper_bulb|lightning_rod|trapped_chest|^lectern$|^bell$|jukebox|slime_block|honey_block|^observer$|command_block/,
  other: /^(structure_block|structure_void|jigsaw|barrier|light|test_block|test_instance_block|spawner|trial_spawner|vault|reinforced_deepslate|end_portal_frame|budding_amethyst|end_portal|end_gateway|nether_portal|petrified_oak_slab|infested_.*|frosted_ice|fire|soul_fire)$/,
  functional: /chest$|barrel|furnace|smoker|crafting_table|_table$|anvil|grindstone|stonecutter|loom|lantern|torch|campfire|_sign$|_door$|trapdoor|_fence$|_fence_gate$|ladder|scaffolding|_bed$|cauldron|brewing_stand|enchanting_table|beacon|conduit|composter|bookshelf|flower_pot|^potted_|candle|_chain$|^chain$|_bars$|glass|_pane$|_carpet$|banner|_head$|_skull$|decorated_pot|end_rod|respawn_anchor|lodestone|heavy_core|_shelf$|shulker_box$|bee_nest|beehive|bed$|^cake$|_lamp$|froglight|sea_pickle|^ladder$|^bell$|copper_golem_statue/,
  plants: /sapling|_leaves$|flower|tulip|orchid|allium|bluet|daisy|poppy|dandelion|cornflower|lily|rose|peony|lilac|sunflower|grass$|^fern$|large_fern|^bush$|dead_bush|vine|mushroom$|kelp|seagrass|coral(_fan)?$|bamboo$|cactus|sugar_cane|moss_carpet|azalea|dripleaf|roots|fungus|sprouts|petals|berry_bush|nether_wart$|chorus_plant|chorus_flower|spore_blossom|lichen|cocoa|torchflower|pitcher|wheat$|carrots|potatoes|beetroots|_stem$|^melon$|^pumpkin$|carved_pumpkin|jack_o_lantern|hay_block|firefly_bush|leaf_litter|cactus_flower|grass$|eyeblossom|wildflowers|hanging_moss|^moss_block$|pale_moss/,
  natural: /dirt|grass_block|podzol|mycelium|^sand$|red_sand|gravel|^clay$|snow|ice$|_ore$|^stone$|netherrack|end_stone$|obsidian|magma|soul_sand|soul_soil|^mud$|sculk|dripstone|amethyst|^basalt$|^blackstone$|calcite|^tuff$|^deepslate$|bedrock|^water$|^lava$|sponge|coral_block|_log$|_wood$|_stem$|hyphae|mushroom_block|bone_block|nylium|wart_block|shroomlight|glowstone|frogspawn|turtle_egg|sniffer_egg|dragon_egg|^granite$|^diorite$|^andesite$|raw_.*_block|^cobweb$|rooted_dirt|farmland|dirt_path|honeycomb_block|^cobblestone$|mossy_cobblestone$|bamboo_block|resin_clump|creaking_heart|pointed_dripstone/,
};

function categorize(id) {
  if (id === 'air') return 'Other';
  if (RX.colored.test(id)) return 'Colored';
  if (RX.other.test(id)) return 'Other';
  if (RX.redstone.test(id)) return 'Redstone';
  if (RX.plants.test(id) && !/_slab|_stairs|_wall$|_planks|_door|_trapdoor|_fence|_sign|_button|_pressure/.test(id)) return 'Plants';
  if (RX.natural.test(id) && !/_slab|_stairs|_wall$|_planks|_door|_trapdoor|_fence|_sign|_button|_pressure|stripped|smooth|polished|_bricks?$|chiseled|cut_/.test(id)) return 'Natural';
  if (RX.functional.test(id)) return 'Functional';
  return 'Building';
}

// blocks that are only ever a side effect, or that the editor makes on its own
const HIDDEN = /^(air|cave_air|void_air|moving_piston|piston_head|bubble_column|end_gateway|end_portal|frosted_ice|.*_wall_(torch|sign|banner|skull|head|fan|hanging_sign)|wall_torch|redstone_wall_torch|soul_wall_torch|copper_wall_torch|attached_(melon|pumpkin)_stem|tripwire|.*_cauldron|piston_head|kelp_plant|twisting_vines_plant|weeping_vines_plant|cave_vines_plant|big_dripleaf_stem|bamboo_sapling)$/;

// ------------------------------------------------------------------------------------------ registry

export class Registry {
  constructor(bundle, atlas) {
    this.atlas = atlas;
    this.version = bundle.version;
    this.blockstates = bundle.blockstates;
    this.models = bundle.models;
    this.names = bundle.names || {};
    this.tags = bundle.tags || {};
    this.blocks = new Map();
    this.modelCache = new Map();
    this.bakeCache = new Map();
    for (const id of Object.keys(this.blockstates)) this.blocks.set(id, this.makeBlock(id));
    // the carve marker: an editor-only "air" block that clears whatever is in the world
    const air = this.blocks.get('air') || { id: 'air' };
    Object.assign(air, { id: 'air', name: 'Air (clear space)', props: new Map(), hidden: false, category: 'Other', carve: true });
    this.blocks.set('air', air);
    // wall variants: torch -> wall_torch and so on
    for (const b of this.blocks.values()) {
      const wall = this.wallVariantOf(b.id);
      if (wall) b.wallId = wall;
    }
    this.list = [...this.blocks.values()].filter(b => !b.hidden).sort((a, b) => a.name.localeCompare(b.name));
  }

  wallVariantOf(id) {
    const tries = [];
    if (id === 'torch') tries.push('wall_torch');
    const m = id.match(/^(.*)_(torch|sign|banner|skull|head)$/);
    if (m) tries.push(`${m[1]}_wall_${m[2]}`);
    const fan = id.match(/^(.*)_coral_fan$/);
    if (fan) tries.push(`${fan[1]}_coral_wall_fan`);
    return tries.find(t => this.blockstates[t]) || null;
  }

  makeBlock(id) {
    const def = this.blockstates[id];
    const props = new Map();
    const add = (k, v) => { if (!props.has(k)) props.set(k, []); const l = props.get(k); for (const x of String(v).split('|')) if (!l.includes(x)) l.push(x); };
    let variants = null, multipart = null;
    if (def.variants) {
      variants = [];
      for (const [key, value] of Object.entries(def.variants)) {
        const cond = {};
        if (key) for (const part of key.split(',')) { const [k, v] = part.split('='); cond[k] = v; add(k, v); }
        variants.push({ cond, value });
      }
    } else if (def.multipart) {
      multipart = def.multipart;
      const walk = w => {
        if (!w) return;
        if (w.OR) return w.OR.forEach(walk);
        if (w.AND) return w.AND.forEach(walk);
        for (const [k, v] of Object.entries(w)) add(k, v);
      };
      for (const part of multipart) walk(part.when);
    }
    for (const [k, l] of props) props.set(k, sortValues(l));
    // Blocks drawn by the game's code (chests, banners, heads, shulker boxes...) list no properties in
    // their block state file, but they do have them: fill in the ones that matter for placing.
    if (variants && props.size === 0) {
      const H = ['north', 'east', 'south', 'west'];
      if (/chest$/.test(id)) { props.set('facing', H.slice()); if (id !== 'ender_chest') props.set('type', ['single', 'left', 'right']); }
      else if (/_wall_(banner|head|skull)$/.test(id) || id === 'decorated_pot' || /copper_golem_statue$/.test(id)) props.set('facing', H.slice());
      else if (/_(banner|head|skull)$/.test(id) && id !== 'piston_head') props.set('rotation', Array.from({ length: 16 }, (_, i) => String(i)));
      else if (/shulker_box$/.test(id)) props.set('facing', ['north', 'east', 'south', 'west', 'up', 'down']);
    }
    const name = this.names[id] || id.split('_').map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
    const north = props.get('north') || [];
    let connect = null;
    if (id === 'redstone_wire') connect = 'wire';
    else if (north.includes('low') || north.includes('tall')) connect = 'wall';
    else if (/_fence$/.test(id) && north.includes('true')) connect = 'fence';
    else if ((/_pane$|_bars$/.test(id) || id === 'iron_bars') && north.includes('true')) connect = 'pane';
    return {
      id, name, props, variants, multipart, connect,
      stairs: /_stairs$/.test(id) && props.has('shape'),
      hidden: HIDDEN.test(id),
      category: categorize(id),
      leaves: /_leaves$/.test(id),
      fluid: id === 'water' || id === 'lava',
    };
  }

  /** Properties the editor fills in by itself (connections, stair corners): never stored or sent. */
  isDisplayProp(block, prop) {
    if (block.connect && ['north', 'south', 'east', 'west', 'up'].includes(prop)) return true;
    if (block.stairs && prop === 'shape') return true;
    return false;
  }

  /** What the block probably shows for a property nobody set. */
  defaultValue(block, prop) {
    const values = block.props.get(prop);
    if (!values) return undefined;
    let pref = PREF[prop];
    if (prop === 'lit' && /redstone_(wall_)?torch|redstone_lamp/.test(block.id)) pref = /lamp/.test(block.id) ? 'false' : 'true';
    if (prop === 'half' && values.includes('lower')) pref = 'lower';
    if (prop === 'type' && values.includes('single')) pref = 'single';
    if (prop === 'shape' && values.includes('north_south')) pref = 'north_south';
    if (prop === 'face' && values.includes('floor')) pref = 'floor';
    if (pref !== undefined && values.includes(pref)) return pref;
    return values.find(v => GENERIC.includes(v)) ?? values[0];
  }

  fullProps(block, props) {
    const out = {};
    for (const k of block.props.keys()) out[k] = props && props[k] !== undefined ? props[k] : this.defaultValue(block, k);
    return out;
  }

  // ---------------------------------------------------------------------------- models

  resolveModel(name) {
    name = name.replace(/^minecraft:/, '');
    if (this.modelCache.has(name)) return this.modelCache.get(name);
    const chain = [];
    let cur = name, guard = 0;
    while (cur && this.models[cur] && guard++ < 32) {
      chain.push(this.models[cur]);
      cur = this.models[cur].parent ? this.models[cur].parent.replace(/^minecraft:/, '') : null;
    }
    const textures = {};
    for (let i = chain.length - 1; i >= 0; i--) Object.assign(textures, chain[i].textures || {});
    const withElements = chain.find(m => m.elements);
    const res = { elements: withElements ? withElements.elements : null, textures };
    this.modelCache.set(name, res);
    return res;
  }

  static resolveTexture(textures, ref) {
    // an entry is a name, a #reference, or (newer versions) {"sprite": name, "force_translucent": true}
    const name = v => (v && typeof v === 'object' ? v.sprite : v);
    let r = name(ref), guard = 0;
    while (typeof r === 'string' && r.startsWith('#') && guard++ < 16) r = name(textures[r.slice(1)]);
    if (typeof r !== 'string' || r.startsWith('#')) return null;
    return r.replace(/^minecraft:/, '');
  }

  /** Model specs ({model, x, y}) that make up a block in the given full set of properties. */
  modelsFor(block, full, hash) {
    const pick = v => Array.isArray(v) ? v[hash % v.length] : v;
    if (block.variants) {
      let best = null;
      for (const vr of block.variants) {
        let ok = true;
        for (const k in vr.cond) if (full[k] !== vr.cond[k]) { ok = false; break; }
        if (ok) { best = vr; break; }
      }
      if (!best) best = block.variants[0];
      return best ? [pick(best.value)] : [];
    }
    if (block.multipart) {
      const out = [];
      const test = w => {
        if (!w) return true;
        if (w.OR) return w.OR.some(test);
        if (w.AND) return w.AND.every(test);
        for (const [k, v] of Object.entries(w)) if (!String(v).split('|').includes(full[k])) return false;
        return true;
      };
      for (const part of block.multipart) if (test(part.when)) out.push(pick(part.apply));
      return out;
    }
    return [];
  }

  /**
   * Geometry for one block state: quads in block units (0..1), which sides it fully covers, and
   * whether it is a plain solid cube. `full` holds every property, display ones included.
   */
  bake(block, full, hash = 0) {
    const key = block.id + '|' + Object.entries(full).map(([k, v]) => k + '=' + v).join(',') + '|' + hash;
    let b = this.bakeCache.get(key);
    if (b) return b;
    const quads = [];
    const tint = tintColor(block.id);
    if (block.carve) {
      this.bakeElements(quads, special.box([0.4, 0.4, 0.4], [15.6, 15.6, 15.6]), { all: 'studio:air' }, 0, 0, null, false);
    } else if (block.foreign) {
      this.bakeElements(quads, special.box([0, 0, 0], [16, 16, 16]), { all: 'studio:missing' }, 0, 0, null, true);
    } else {
      const specs = this.modelsFor(block, full, hash);
      let any = false;
      for (const spec of specs) {
        if (!spec || !spec.model) continue;
        const m = this.resolveModel(spec.model);
        if (!m.elements) continue;
        any = true;
        this.bakeElements(quads, m.elements, m.textures, spec.x || 0, spec.y || 0, tint, true);
      }
      if (!any) {
        const sp = this.specialShape(block, full, specs);
        if (sp) this.bakeElements(quads, sp.elements, sp.textures, sp.x || 0, sp.y || 0, sp.tint ?? tint, true, sp.noCull);
      }
    }
    // which sides are fully covered by an opaque face (for hiding the neighbour's face and for shadows)
    const occ = [false, false, false, false, false, false];
    let cover = [false, false, false, false, false, false];
    for (const q of quads) {
      if (!q.full) continue;
      cover[q.dir] = true;
      if (q.cls === 'opaque') occ[q.dir] = true;
    }
    const solid = occ.every(Boolean);
    const anyTranslucent = quads.some(q => q.cls === 'translucent');
    b = { quads, occ, solid, cube: cover.every(Boolean), translucent: anyTranslucent && cover.every(Boolean) };
    if (this.bakeCache.size > 60000) this.bakeCache.clear();
    this.bakeCache.set(key, b);
    return b;
  }

  bakeElements(quads, elements, textures, vx, vy, tint, shadeOn, noCull = false) {
    const atlas = this.atlas;
    for (const el of elements) {
      const f = el.from, t = el.to, r = el.rotation;
      const hasRot = r && r.angle;
      const shade = el.shade !== false && shadeOn;
      for (const [dir, face] of Object.entries(el.faces || {})) {
        const texName = Registry.resolveTexture(textures, face.texture) || Registry.resolveTexture(textures, '#particle');
        const tx = atlas.get(texName);
        const uv = face.uv || defaultUV(dir, f, t);
        const corners = [[uv[0], uv[1]], [uv[0], uv[3]], [uv[2], uv[3]], [uv[2], uv[1]]];
        const turn = ((face.rotation || 0) / 90) & 3;
        let pts = faceCorners(dir, f, t);
        if (hasRot) pts = pts.map(p => rotAxis(p, r.axis, r.angle, r.origin || CENTER, r.rescale));
        if (vx || vy) pts = pts.map(p => variantRotate(p, vx, vy));
        // normal from the transformed corners
        const a = pts[0], b = pts[1], c = pts[2];
        const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e2 = [c[0] - b[0], c[1] - b[1], c[2] - b[2]];
        let n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
        const len = Math.hypot(n[0], n[1], n[2]) || 1;
        n = [n[0] / len, n[1] / len, n[2] / len];
        const ndir = vecToDir(n);
        let cull = face.cullface && !noCull ? face.cullface : null;
        if (cull === 'bottom') cull = 'down';
        if (cull && (vx || vy)) cull = vecToDir(variantRotate(DIR_VEC[cull], vx, vy, ZERO));
        // shading
        let s = 1;
        if (shade) {
          const sd = el.shade_direction_override;
          if (sd) s = SHADE[sd] ?? 1;
          else s = n[0] * n[0] * 0.6 + n[2] * n[2] * 0.8 + (n[1] > 0 ? n[1] * n[1] : n[1] * n[1] * 0.5);
        }
        // a face lying on the block boundary and covering it whole
        const axisAligned = Math.abs(Math.abs(n[0]) + Math.abs(n[1]) + Math.abs(n[2]) - 1) < 1e-4;
        let boundary = false, full = false;
        if (axisAligned) {
          const ax = Math.abs(n[0]) > .5 ? 0 : Math.abs(n[1]) > .5 ? 1 : 2;
          const want = n[ax] > 0 ? 16 : 0;
          boundary = pts.every(p => Math.abs(p[ax] - want) < 1e-3);
          if (boundary) {
            const o = [0, 1, 2].filter(i => i !== ax);
            const mins = o.map(i => Math.min(...pts.map(p => p[i]))), maxs = o.map(i => Math.max(...pts.map(p => p[i])));
            full = mins.every(v => v < 1e-3) && maxs.every(v => v > 16 - 1e-3);
          }
        }
        const pos = new Float32Array(12), uvs = new Float32Array(8);
        for (let i = 0; i < 4; i++) {
          const p = pts[i];
          pos[i * 3] = p[0] / 16; pos[i * 3 + 1] = p[1] / 16; pos[i * 3 + 2] = p[2] / 16;
          const cu = corners[(i + turn) & 3];
          uvs[i * 2] = atlas.u(tx, Math.min(16, Math.max(0, cu[0])));
          uvs[i * 2 + 1] = atlas.v(tx, Math.min(16, Math.max(0, cu[1])));
        }
        const col = face.tintindex !== undefined && face.tintindex >= 0 && tint ? tint : [1, 1, 1];
        const k = lin(s);
        quads.push({
          pos, uvs, n, dir: DIR_INDEX[ndir], cull: cull ? DIR_INDEX[cull] : -1, cls: tx.cls,
          color: [col[0] * k, col[1] * k, col[2] * k], boundary, full, ao: boundary,
        });
      }
    }
  }

  /** Blocks whose look comes from code (chests, signs, beds, fluids...) get a simple stand-in shape. */
  specialShape(block, full, specs) {
    const id = block.id;
    let particle = null;
    for (const spec of specs) if (spec && spec.model) { const m = this.resolveModel(spec.model); particle = Registry.resolveTexture(m.textures, '#particle') || particle; }
    const facingY = { north: 0, east: 90, south: 180, west: 270 }[full.facing] || 0;
    const tex = name => ({ all: this.atlas.has(name) ? name : particle || 'studio:missing' });
    const color = (id.match(new RegExp(`^(${COLORS})_`)) || [])[1];
    if (id === 'water') return { elements: special.box([0, 0, 0], [16, 14, 16], true, true), textures: tex('block/water_still') };
    if (id === 'lava') return { elements: special.box([0, 0, 0], [16, 14, 16], true), textures: tex('block/lava_still') };
    if (/chest$/.test(id)) return { elements: special.box([1, 0, 1], [15, 14, 15]), textures: tex(particle), y: facingY };
    if (/_bed$/.test(id)) return { elements: special.box([0, 3, 0], [16, 9, 16]).concat(special.box([0, 0, 0], [3, 3, 3]), special.box([13, 0, 0], [16, 3, 3])), textures: tex(color ? `block/${color}_wool` : particle), y: facingY + 180 };
    if (/_wall_sign$/.test(id)) return { elements: special.box([0, 4.5, 14], [16, 12.5, 16]), textures: tex(particle), y: facingY };
    if (/_wall_hanging_sign$/.test(id)) return { elements: special.box([1, 0, 7], [15, 10, 9]).concat(special.box([0, 14, 6], [16, 16, 10])), textures: tex(particle), y: facingY };
    if (/_hanging_sign$/.test(id)) return { elements: special.box([1, 0, 7], [15, 10, 9]), textures: tex(particle), y: rotY(full.rotation) };
    if (/_sign$/.test(id)) return { elements: special.box([0, 7, 7.25], [16, 15, 8.75]).concat(special.box([7.25, 0, 7.25], [8.75, 7, 8.75])), textures: tex(particle), y: rotY(full.rotation) };
    if (/_wall_banner$/.test(id)) return { elements: special.box([1, -14, 14.5], [15, 14, 15.5]), textures: tex(color ? `block/${color}_wool` : particle), y: facingY };
    if (/_banner$/.test(id)) return { elements: special.box([1, 2, 7.5], [15, 30, 8.5]).concat(special.box([7.5, 0, 7.5], [8.5, 30, 8.5])), textures: tex(color ? `block/${color}_wool` : particle), y: rotY(full.rotation) };
    if (/_wall_(skull|head)$/.test(id)) return { elements: special.box([4, 4, 8], [12, 12, 16]), textures: tex(particle), y: facingY };
    if (/_(skull|head)$/.test(id)) return { elements: special.box([4, 0, 4], [12, 8, 12]), textures: tex(particle), y: rotY(full.rotation) };
    if (/shulker_box$/.test(id)) return { elements: special.box([0, 0, 0], [16, 16, 16]), textures: tex(particle) };
    if (id === 'decorated_pot') return { elements: special.box([1, 0, 1], [15, 16, 15]), textures: tex(particle) };
    if (id === 'conduit') return { elements: special.box([5, 5, 5], [11, 11, 11]), textures: tex(particle) };
    if (particle) return { elements: special.box([0, 0, 0], [16, 16, 16]), textures: tex(particle) };
    return { elements: special.box([0, 0, 0], [16, 16, 16]), textures: { all: 'studio:missing' } };
  }
}

function rotY(rotation) { return ((+rotation || 0) * 22.5) % 360; }

const special = {
  box(f, t, cullAll = false, tinted = false) {
    const faces = {};
    for (const d of DIRS) {
      const onEdge = (d === 'down' && f[1] === 0) || (d === 'up' && t[1] === 16) || (d === 'north' && f[2] === 0) ||
        (d === 'south' && t[2] === 16) || (d === 'west' && f[0] === 0) || (d === 'east' && t[0] === 16);
      faces[d] = { texture: '#all', ...(onEdge || cullAll ? { cullface: d } : {}), ...(tinted ? { tintindex: 0 } : {}) };
    }
    return [{ from: f, to: t, faces }];
  },
};
