// Block states: a numbered table of (block, properties) pairs, plus the rules for placing, turning
// and mirroring them, and the looks the game works out by itself (fence joins, stair corners).
import { DIR_VEC, HORIZONTAL, OPPOSITE, vecToDir } from './registry.js';

// Blocks Minecraft renamed: chain in 1.21.9, grass in 1.20.3, grass_path in 1.17, sign in 1.14.
const RENAMED = { chain: 'iron_chain', grass: 'short_grass', grass_path: 'dirt_path', sign: 'oak_sign', wall_sign: 'oak_wall_sign' };

export class States {
  constructor(registry) {
    this.reg = registry;
    this.list = [null];
    this.byKey = new Map();
  }

  static key(id, props) {
    const keys = Object.keys(props || {}).filter(k => props[k] !== undefined && props[k] !== null).sort();
    return keys.length ? `${id}[${keys.map(k => k + '=' + props[k]).join(',')}]` : id;
  }

  /** Number for a block with only the properties that matter to the user (display ones are dropped). */
  get(id, props = {}) {
    const block = this.reg.blocks.get(id);
    if (!block) throw new Error('Unknown block ' + id);
    const clean = {};
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || this.reg.isDisplayProp(block, k)) continue;
      const values = block.props.get(k);
      if (values && values.includes(String(v))) clean[k] = String(v);
      else if (k === 'persistent' && block.leaves && (v === 'true' || v === 'false')) clean[k] = String(v); // not in the model files
    }
    const key = States.key(id, clean);
    let sid = this.byKey.get(key);
    if (sid) return sid;
    sid = this.list.length;
    this.list.push({ sid, id, block, props: clean, key });
    this.byKey.set(key, sid);
    return sid;
  }

  info(sid) { return this.list[sid]; }

  /**
   * A placeholder for a block this Minecraft version does not know (from a file made with another
   * version). It is kept and written back unchanged, drawn as the missing pattern.
   */
  foreign(text) {
    const key = String(text).trim();
    let sid = this.byKey.get(key);
    if (sid) return sid;
    const id = (key.match(/^(?:minecraft:)?([^[\]]+)/) || [null, key])[1];
    const block = { id, name: `${id} (not in this Minecraft version)`, props: new Map(), foreign: true, hidden: true, category: 'Other' };
    sid = this.list.length;
    this.list.push({ sid, id, block, props: {}, key, foreign: true });
    this.byKey.set(key, sid);
    return sid;
  }

  /**
   * "minecraft:oak_stairs[facing=east]" -> state number, or null when the block is unknown here.
   * Blocks the game has renamed since (older schematics use the old ids) come in under their new name.
   */
  parse(text) {
    const m = String(text).trim().match(/^(?:minecraft:)?([a-z0-9_./-]+)(?:\[(.*)\])?$/);
    if (!m) return null;
    let id = m[1];
    if (!this.reg.blocks.has(id) && RENAMED[id] && this.reg.blocks.has(RENAMED[id])) id = RENAMED[id];
    if (!this.reg.blocks.has(id)) return null;
    const props = {};
    if (m[2]) for (const part of m[2].split(',')) { const [k, v] = part.split('='); if (k && v !== undefined) props[k.trim()] = v.trim(); }
    return this.get(id, props);
  }

  with(sid, changes) {
    const s = this.info(sid);
    return this.get(s.id, { ...s.props, ...changes });
  }

  // ------------------------------------------------------------------------------------ placing

  /**
   * The state to place for block `id` given where it was clicked.
   * ctx: normal [x,y,z] of the clicked face, frac [x,y,z] where on the face (0..1), look (horizontal
   * direction the camera faces), turns (R presses), flip (F), pinned (properties the user fixed).
   */
  orient(id, ctx) {
    const reg = this.reg;
    let block = reg.blocks.get(id);
    const P = block.props;
    const props = {};
    const face = vecToDir(ctx.normal || [0, 1, 0]);
    const horizontalFace = HORIZONTAL.includes(face);
    const turn = d => HORIZONTAL[(HORIZONTAL.indexOf(d) + (ctx.turns || 0) % 4 + 4) % 4];
    const look = ctx.look || 'north';
    const upperHalf = face === 'down' || (horizontalFace && (ctx.frac ? ctx.frac[1] > 0.5 : false));

    // torches, signs, banners, heads and coral fans on the side of a block hang on the wall
    if (horizontalFace && block.wallId && !ctx.pinned?.noWall) {
      block = reg.blocks.get(block.wallId);
      id = block.id;
      return this.get(id, { facing: turn(face), ...(ctx.pinned || {}) });
    }

    if (P.has('axis')) {
      let axis = face === 'up' || face === 'down' ? 'y' : face === 'east' || face === 'west' ? 'x' : 'z';
      if ((ctx.turns || 0) % 2) axis = axis === 'x' ? 'z' : axis === 'z' ? 'x' : axis;
      if (ctx.flip) axis = axis === 'y' ? (look === 'east' || look === 'west' ? 'x' : 'z') : 'y';
      if (P.get('axis').includes(axis)) props.axis = axis;
    }

    if (P.has('face') && P.get('face').includes('ceiling')) {
      // buttons, levers, grindstones
      props.face = face === 'up' ? 'floor' : face === 'down' ? 'ceiling' : 'wall';
      if (props.face === 'wall') props.facing = turn(face);
      else if (P.has('facing')) props.facing = turn(look);
      if (ctx.flip && props.face !== 'wall') props.face = props.face === 'floor' ? 'ceiling' : 'floor';
    } else if (P.has('facing')) {
      const values = P.get('facing');
      let facing;
      if (values.includes('up')) {
        facing = face; // six way blocks point out of the face they were put on
        if ((ctx.turns || 0) && HORIZONTAL.includes(facing)) facing = turn(facing);
        else if ((ctx.turns || 0) && !HORIZONTAL.includes(facing)) facing = turn(OPPOSITE[look]);
        if (ctx.flip) facing = OPPOSITE[facing];
      } else if (/ladder|_wall_|tripwire_hook|^cocoa$|small_dripleaf/.test(id) || (/trapdoor/.test(id) && horizontalFace)) {
        facing = horizontalFace ? turn(face) : turn(OPPOSITE[look]);
      } else if (/_stairs$|_door$|_fence_gate$|_bed$/.test(id)) {
        facing = turn(look);
      } else if (/^(anvil|chipped_anvil|damaged_anvil)$/.test(id)) {
        facing = turn(HORIZONTAL[(HORIZONTAL.indexOf(look) + 1) % 4]);
      } else {
        facing = turn(OPPOSITE[look]); // the front faces you
      }
      if (values.includes(facing)) props.facing = facing;
    }

    if (P.has('rotation') && P.get('rotation').length === 16) {
      // signs, banners, heads: face the camera, in 16 steps
      const base = { south: 0, west: 4, north: 8, east: 12 }[OPPOSITE[look]] ?? 0;
      props.rotation = String((base + 4 * (ctx.turns || 0)) % 16);
    }

    const halves = P.get('half');
    if (halves && halves.includes('top') && halves.includes('bottom')) {
      props.half = upperHalf !== !!ctx.flip ? 'top' : 'bottom';
    }
    const types = P.get('type');
    if (types && types.includes('top') && types.includes('bottom')) {
      props.type = upperHalf !== !!ctx.flip ? 'top' : 'bottom';
    }
    if (P.has('hanging') && P.get('hanging').includes('true')) props.hanging = (face === 'down') !== !!ctx.flip ? 'true' : 'false';
    if (block.leaves) props.persistent = 'true'; // placed leaves must not decay

    Object.assign(props, ctx.pinned || {});
    return this.get(id, props);
  }

  /** Extra cells a block brings along: the top of a door or tall plant, the head of a bed. */
  companions(sid) {
    const s = this.info(sid);
    const P = s.block.props;
    const halves = P.get('half');
    if (halves && halves.includes('lower') && halves.includes('upper') && (s.props.half || 'lower') === 'lower') {
      return [[0, 1, 0, this.get(s.id, { ...s.props, half: 'upper' })]];
    }
    const parts = P.get('part');
    if (parts && parts.includes('head') && (s.props.part || 'foot') === 'foot' && s.props.facing) {
      const v = DIR_VEC[s.props.facing];
      return [[v[0], 0, v[2], this.get(s.id, { ...s.props, part: 'head' })]];
    }
    return [];
  }

  /** The other cell of a two block thing standing at a cell, if it belongs to it. */
  partnerOffset(sid) {
    const s = this.info(sid);
    const half = s.props.half;
    if (half === 'upper' && s.block.props.get('half')?.includes('lower')) return [0, -1, 0];
    if (half === 'lower' && s.block.props.get('half')?.includes('upper')) return [0, 1, 0];
    if (s.props.part && s.props.facing) {
      const v = DIR_VEC[s.props.facing];
      return s.props.part === 'foot' ? [v[0], 0, v[2]] : [-v[0], 0, -v[2]];
    }
    return null;
  }

  /** Same block, properties carried over where the new block has them (for the paint tool). */
  repaint(oldSid, newId, pinned) {
    const old = this.info(oldSid);
    const block = this.reg.blocks.get(newId);
    const props = {};
    for (const [k, v] of Object.entries(old.props)) if (block.props.get(k)?.includes(v)) props[k] = v;
    if (block.leaves) props.persistent = 'true';
    return this.get(newId, { ...props, ...(pinned || {}) });
  }

  // ------------------------------------------------------------------------------------ turning and mirroring

  /** Turn a state clockwise (seen from above) by `k` quarter turns. */
  rotate(sid, k) {
    k = ((k % 4) + 4) % 4;
    if (!k) return sid;
    const s = this.info(sid);
    if (s.foreign) return sid;
    const out = { ...s.props };
    const turnDir = d => HORIZONTAL.includes(d) ? HORIZONTAL[(HORIZONTAL.indexOf(d) + k) % 4] : d;
    if (out.facing) out.facing = turnDir(out.facing);
    if (out.axis && k % 2) out.axis = out.axis === 'x' ? 'z' : out.axis === 'z' ? 'x' : out.axis;
    if (out.rotation !== undefined && /^\d+$/.test(out.rotation)) out.rotation = String((+out.rotation + 4 * k) % 16);
    if (out.orientation) out.orientation = out.orientation.split('_').map(turnDir).join('_');
    if (out.shape) out.shape = rotateRail(out.shape, k);
    const sides = ['north', 'east', 'south', 'west'].filter(d => out[d] !== undefined);
    if (sides.length) {
      const old = { ...out };
      for (const d of ['north', 'east', 'south', 'west']) delete out[d];
      for (const d of sides) out[turnDir(d)] = old[d];
    }
    return this.get(s.id, out);
  }

  /** Mirror a state across the x axis (east and west swap) or the z axis (north and south swap). */
  mirror(sid, axis) {
    const s = this.info(sid);
    if (s.foreign) return sid;
    const out = { ...s.props };
    const swap = axis === 'x' ? { east: 'west', west: 'east' } : { north: 'south', south: 'north' };
    const flipDir = d => swap[d] || d;
    if (out.facing) out.facing = flipDir(out.facing);
    if (out.rotation !== undefined && /^\d+$/.test(out.rotation)) out.rotation = String(axis === 'x' ? (16 - +out.rotation) % 16 : (24 - +out.rotation) % 16);
    if (out.orientation) out.orientation = out.orientation.split('_').map(flipDir).join('_');
    if (out.shape) {
      const m = out.shape.split('_').map(flipDir).join('_');
      out.shape = { west_east: 'east_west', south_north: 'north_south' }[m] ?? m;
    }
    if (out.hinge) out.hinge = out.hinge === 'left' ? 'right' : 'left';
    if (out.type === 'left' || out.type === 'right') out.type = out.type === 'left' ? 'right' : 'left';
    const sides = Object.keys(swap).filter(d => out[d] !== undefined);
    if (sides.length) {
      const old = { ...out };
      for (const d of sides) delete out[d];
      for (const d of sides) out[swap[d]] = old[d];
    }
    return this.get(s.id, out);
  }

  /** Upside down (for mirroring top to bottom). */
  flipY(sid) {
    const s = this.info(sid);
    if (s.foreign) return sid;
    const out = { ...s.props };
    if (out.half === 'top' || out.half === 'bottom') out.half = out.half === 'top' ? 'bottom' : 'top';
    if (out.type === 'top' || out.type === 'bottom') out.type = out.type === 'top' ? 'bottom' : 'top';
    if (out.facing === 'up' || out.facing === 'down') out.facing = out.facing === 'up' ? 'down' : 'up';
    if (out.face === 'floor' || out.face === 'ceiling') out.face = out.face === 'floor' ? 'ceiling' : 'floor';
    return this.get(s.id, out);
  }

  // ------------------------------------------------------------------------------------ the game's own joins

  /**
   * Properties the game would work out from the neighbours: fence, pane and wall joins, redstone
   * dust lines and stair corners. `at(dx,dy,dz)` returns the state number next door (0 = empty).
   */
  displayProps(sid, at) {
    const s = this.info(sid);
    const b = s.block;
    if (!b.connect && !b.stairs) return null;
    const reg = this.reg;
    const out = {};
    const solidAt = (n) => {
      if (!n) return false;
      const ni = this.info(n);
      if (ni.block.leaves || ni.block.carve) return false;
      return this.isCube(n);
    };
    if (b.stairs) {
      const full = reg.fullProps(b, s.props);
      out.shape = stairShape(full.facing, full.half, (d) => {
        const v = DIR_VEC[d];
        const n = at(v[0], 0, v[2]);
        if (!n) return null;
        const ni = this.info(n);
        if (!ni.block.stairs) return null;
        const nf = reg.fullProps(ni.block, ni.props);
        return { facing: nf.facing, half: nf.half };
      });
      return out;
    }
    const sides = ['north', 'east', 'south', 'west'];
    if (b.connect === 'wire') {
      const above = at(0, 1, 0);
      const coverAbove = solidAt(above);
      let count = 0;
      for (const d of sides) {
        const v = DIR_VEC[d];
        const n = at(v[0], 0, v[2]);
        let val = 'none';
        if (n && (this.info(n).id === 'redstone_wire' || isRedstoneSource(this.info(n).id, d))) val = 'side';
        else if (!coverAbove && solidAt(n) && this.info(at(v[0], 1, v[2]) || 0)?.id === 'redstone_wire') val = 'up';
        else if (!solidAt(n) && this.info(at(v[0], -1, v[2]) || 0)?.id === 'redstone_wire') val = 'side';
        out[d] = val;
        if (val !== 'none') count++;
      }
      if (count === 1) for (const d of sides) if (out[d] !== 'none') { const o = OPPOSITE[d]; if (out[o] === 'none') out[o] = 'side'; }
      return out;
    }
    for (const d of sides) {
      const v = DIR_VEC[d];
      const n = at(v[0], 0, v[2]);
      let join = false;
      if (n) {
        const ni = this.info(n);
        const nb = ni.block;
        if (b.connect === 'fence') join = (nb.connect === 'fence' && (b.id === 'nether_brick_fence') === (nb.id === 'nether_brick_fence')) || /_fence_gate$/.test(nb.id) || solidAt(n);
        else if (b.connect === 'pane') join = nb.connect === 'pane' || nb.connect === 'wall' || solidAt(n);
        else if (b.connect === 'wall') join = nb.connect === 'wall' || nb.connect === 'pane' || /_fence_gate$/.test(nb.id) || solidAt(n);
      }
      out[d] = b.connect === 'wall' ? (join ? (solidAt(at(0, 1, 0)) ? 'tall' : 'low') : 'none') : String(join);
    }
    if (b.connect === 'wall') {
      const on = sides.filter(d => out[d] !== 'none');
      const straight = on.length === 2 && OPPOSITE[on[0]] === on[1];
      const aboveWall = (() => { const n = at(0, 1, 0); return n && this.info(n).block.connect === 'wall'; })();
      out.up = String(!straight || aboveWall);
    }
    return out;
  }

  isCube(sid) {
    const s = this.info(sid);
    if (s._cube === undefined) {
      const reg = this.reg;
      s._cube = !!reg.bake(s.block, reg.fullProps(s.block, s.props), 0).cube;
    }
    return s._cube;
  }
}

function isRedstoneSource(id, dirFromWire) {
  if (/repeater|comparator/.test(id)) return false; // they join along their own line only; rarely matters for looks
  return /redstone_torch|redstone_wall_torch|lever|_button$|redstone_block|observer|target|daylight_detector|_pressure_plate$|trapped_chest|lectern|tripwire_hook|sculk_sensor|lightning_rod|detector_rail/.test(id);
}

function stairShape(facing, half, neighbour) {
  const cw = d => HORIZONTAL[(HORIZONTAL.indexOf(d) + 1) % 4];
  const ccw = d => HORIZONTAL[(HORIZONTAL.indexOf(d) + 3) % 4];
  const axisOf = d => (d === 'east' || d === 'west' ? 'x' : 'z');
  const canTake = (d) => { const n = neighbour(d); return !n || n.facing !== facing || n.half !== half; };
  const front = neighbour(facing);
  if (front && front.half === half && axisOf(front.facing) !== axisOf(facing) && canTake(OPPOSITE[front.facing])) {
    return front.facing === ccw(facing) ? 'outer_left' : 'outer_right';
  }
  const back = neighbour(OPPOSITE[facing]);
  if (back && back.half === half && axisOf(back.facing) !== axisOf(facing) && canTake(back.facing)) {
    return back.facing === ccw(facing) ? 'inner_left' : 'inner_right';
  }
  void cw;
  return 'straight';
}

function rotateRail(shape, k) {
  const turn = d => HORIZONTAL.includes(d) ? HORIZONTAL[(HORIZONTAL.indexOf(d) + k) % 4] : d;
  if (shape === 'north_south' || shape === 'east_west') return k % 2 ? (shape === 'north_south' ? 'east_west' : 'north_south') : shape;
  const m = shape.match(/^ascending_(\w+)$/);
  if (m) return 'ascending_' + turn(m[1]);
  const parts = shape.split('_');
  if (parts.length === 2 && parts.every(p => HORIZONTAL.includes(p))) {
    const t = parts.map(turn);
    const ns = t.find(p => p === 'north' || p === 'south'), ew = t.find(p => p === 'east' || p === 'west');
    return ns && ew ? `${ns}_${ew}` : shape;
  }
  return shape;
}
