// Ready-made shapes, made as a clipboard so they can be placed with a click like a paste.

export const SHAPES = {
  box: { label: 'Box', params: { width: 9, height: 5, depth: 9 } },
  sphere: { label: 'Sphere', params: { radius: 6 } },
  dome: { label: 'Dome', params: { radius: 8 } },
  cylinder: { label: 'Cylinder', params: { radius: 5, height: 8 } },
  cone: { label: 'Cone', params: { radius: 6, height: 10 } },
  pyramid: { label: 'Pyramid', params: { width: 15 } },
  arch: { label: 'Arch', params: { width: 9, depth: 3 } },
  ring: { label: 'Ring', params: { radius: 8, thickness: 2 } },
};

/** Cells [x,y,z] (all >= 0) for a shape. */
export function shapeCells(kind, p, hollow) {
  const out = [];
  const R = v => Math.max(1, Math.min(128, Math.round(+v || 1)));
  if (kind === 'box') {
    const w = R(p.width), h = R(p.height), d = R(p.depth);
    for (let y = 0; y < h; y++) for (let z = 0; z < d; z++) for (let x = 0; x < w; x++) {
      const edge = x === 0 || x === w - 1 || y === 0 || y === h - 1 || z === 0 || z === d - 1;
      if (!hollow || edge) out.push([x, y, z]);
    }
  } else if (kind === 'sphere' || kind === 'dome') {
    const r = R(p.radius), rr = (r + 0.5) ** 2, inner = (r - 0.5) ** 2;
    const y0 = kind === 'dome' ? 0 : -r;
    for (let y = y0; y <= r; y++) for (let z = -r; z <= r; z++) for (let x = -r; x <= r; x++) {
      const d = x * x + y * y + z * z;
      if (d > rr) continue;
      if (hollow && d < inner && !(kind === 'dome' && y === 0)) continue;
      out.push([x + r, y - y0, z + r]);
    }
  } else if (kind === 'cylinder' || kind === 'cone') {
    const r = R(p.radius), h = R(p.height);
    for (let y = 0; y < h; y++) {
      const ry = kind === 'cone' ? r * (1 - y / h) : r;
      const outer = (ry + 0.5) ** 2, inner = (ry - 0.5) ** 2;
      for (let z = -r; z <= r; z++) for (let x = -r; x <= r; x++) {
        const d = x * x + z * z;
        if (d > outer) continue;
        const cap = kind === 'cylinder' && (y === 0 || y === h - 1);
        if (hollow && d < inner && !cap) continue;
        out.push([x + r, y, z + r]);
      }
    }
  } else if (kind === 'pyramid') {
    const w = R(p.width);
    for (let y = 0; 2 * y < w; y++) {
      const a = y, b = w - 1 - y;
      for (let z = a; z <= b; z++) for (let x = a; x <= b; x++) {
        const edge = x === a || x === b || z === a || z === b;
        if (!hollow || edge || 2 * (y + 1) >= w) out.push([x, y, z]);
      }
    }
  } else if (kind === 'arch') {
    const w = R(p.width), d = R(p.depth), r = (w - 1) / 2;
    const h = Math.ceil(r) + 1;
    for (let z = 0; z < d; z++) for (let x = 0; x < w; x++) {
      const dx = x - r;
      const top = Math.round(Math.sqrt(Math.max(0, r * r - dx * dx)));
      for (let y = 0; y <= h; y++) {
        const inside = Math.abs(dx) < r - 0.5 && y <= top - 1;
        if (!inside) out.push([x, y, z]);
      }
    }
  } else if (kind === 'ring') {
    const r = R(p.radius), t = R(p.thickness);
    const outer = (r + 0.5) ** 2, inner = Math.max(0, (r - t + 0.5) ** 2);
    for (let z = -r; z <= r; z++) for (let x = -r; x <= r; x++) {
      const d = x * x + z * z;
      if (d <= outer && d >= inner) out.push([x + r, 0, z + r]);
    }
  }
  return out;
}
