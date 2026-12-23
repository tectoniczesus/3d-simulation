import type { AABB } from './Collision';
import type { Building, Rect } from './City';
import type { Prop } from './Props';

/** A way through a building: clear air from one side to the other. */
export interface Opening {
  box: AABB;
  /** flown along x (0) or z (1) */
  axis: 0 | 1;
  kind: string;
}
export interface Gates {
  openings: Opening[];
  /** strips of light round the mouths, so you see from afar where you can fly in */
  lights: AABB[];
}

export interface Lot {
  bx: number;
  bz: number;
  block: Rect;
  /** how tall buildings get here */
  maxH: number;
}

const hash = (x: number, z: number, k: number) => {
  const s = Math.sin(x * 127.1 + z * 311.7 + k * 74.7) * 43758.5453;
  return s - Math.floor(s);
};
const HALF = 20; // of a lot, sidewalks taken off
const CLEAR = 85; // nothing stands this far in front of a way out (m)
const HIGHEST = 118; // no way through starts higher than this (a bit more among the tallest towers)
const KINDS = ['portal', 'ring', 'gardens', 'twins', 'court'] as const;

/**
 * Rebuilds some of the city's blocks as buildings you can fly through, and hide from
 * rockets in. All of it is made of boxes, like every other building. Nothing here uses the
 * city's own random numbers, so the rest of the city stays exactly as it was.
 */
export function addGates(lots: Lot[], buildings: Building[], props: Prop[], spawnBox: AABB): Gates {
  const out: Gates = { openings: [], lights: [] };
  const byPlace = new Map(lots.map((l) => [`${l.bx},${l.bz}`, l]));
  const sx = (spawnBox.minX + spawnBox.maxX) / 2;
  const sz = (spawnBox.minZ + spawnBox.maxZ) / 2;
  const holds = (r: Rect, x: number, z: number) => x > r.minX && x < r.maxX && z > r.minZ && z < r.maxZ;
  const used = new Set<string>();
  const free = (l: Lot | undefined): l is Lot => {
    if (!l || l.maxH < 30 || holds(l.block, sx, sz)) return false;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) if (used.has(`${l.bx + i},${l.bz + j}`)) return false;
    return true;
  };
  const picked: { lot: Lot; kind: string; axis: 0 | 1; last: boolean; over: number }[] = [];
  /** how high the city stands in front of both mouths, for blocks a..b in a row */
  const inFront = (a: Lot, b: Lot, axis: 0 | 1) => {
    const mid = (l: Lot) => (axis ? l.block.minZ + l.block.maxZ : l.block.minX + l.block.maxX) / 2;
    const side = (axis ? a.block.minX + a.block.maxX : a.block.minZ + a.block.maxZ) / 2;
    const [m0, m1] = [mid(a) - HALF, mid(b) + HALF];
    let top = 0;
    const look = (l0: number, l1: number, c0: number, c1: number, y: number) => {
      if (c1 > side - 12 && c0 < side + 12 && ((l1 > m0 - CLEAR && l0 < m0) || (l0 < m1 + CLEAR && l1 > m1))) top = Math.max(top, y);
    };
    for (const { box: b } of buildings) axis ? look(b.minZ, b.maxZ, b.minX, b.maxX, b.maxY) : look(b.minX, b.maxX, b.minZ, b.maxZ, b.maxY);
    for (const p of props) axis ? look(p.z - 1, p.z + 1, p.x - 1, p.x + 1, p.y + p.h) : look(p.x - 1, p.x + 1, p.z - 1, p.z + 1, p.y + p.h);
    return Math.ceil(top) + 4;
  };

  // tunnels: three blocks in a row, roofed over the streets between them
  const rows = lots.filter((l) => l.maxH > 40).sort((a, b) => hash(a.bx, a.bz, 1) - hash(b.bx, b.bz, 1));
  let tunnels = 0;
  for (const l of rows) {
    if (tunnels >= 6) break;
    const axis = (hash(l.bx, l.bz, 2) < 0.5 ? 0 : 1) as 0 | 1;
    const row = [0, 1, 2].map((i) => byPlace.get(axis ? `${l.bx},${l.bz + i}` : `${l.bx + i},${l.bz}`));
    if (!row.every(free)) continue;
    const over = inFront(row[0]!, row[2]!, axis);
    if (over > 75) continue;
    row.forEach((lot, i) => {
      used.add(`${lot!.bx},${lot!.bz}`);
      picked.push({ lot: lot!, kind: 'tunnel', axis, last: i === 2, over });
    });
    tunnels++;
  }
  // the others stand alone, more of them near the middle of town
  let turn = 0;
  for (const l of [...lots].sort((a, b) => hash(a.bx, a.bz, 3) - hash(b.bx, b.bz, 3))) {
    if (hash(l.bx, l.bz, 3) > (l.maxH > 100 ? 1 : 0.6) || !free(l)) continue;
    const kind = KINDS[turn % KINDS.length];
    const o = [inFront(l, l, 0), inFront(l, l, 1)];
    // (the one with open floors is flown through both ways)
    const over = kind === 'gardens' ? Math.max(o[0], o[1]) : Math.min(o[0], o[1]);
    if (over > (l.maxH > 100 ? HIGHEST + 45 : HIGHEST)) continue;
    turn++;
    used.add(`${l.bx},${l.bz}`);
    picked.push({ lot: l, kind, axis: o[0] <= o[1] ? 0 : 1, last: false, over });
  }

  // clear those blocks
  const blocks = picked.map((p) => p.lot.block);
  const cleared = (x: number, z: number) => blocks.some((r) => holds(r, x, z));
  const keep = buildings.filter(({ box: b }) => !cleared((b.minX + b.maxX) / 2, (b.minZ + b.maxZ) / 2));
  buildings.splice(0, buildings.length, ...keep);
  const left = props.filter((p) => !cleared(p.x, p.z));
  props.splice(0, props.length, ...left);

  for (const { lot, kind, axis, last, over } of picked) {
    const cx = (lot.block.minX + lot.block.maxX) / 2;
    const cz = (lot.block.minZ + lot.block.maxZ) / 2;
    const roll = (k: number) => hash(lot.bx, lot.bz, 10 + k);
    const style = roll(0) < 0.55 ? 2 : 1;
    // a = along the way through, c = across it, both from the middle of the block
    const box = (a0: number, a1: number, c0: number, c1: number, y0: number, y1: number): AABB =>
      axis
        ? { minX: cx + c0, maxX: cx + c1, minZ: cz + a0, maxZ: cz + a1, minY: y0, maxY: y1 }
        : { minX: cx + a0, maxX: cx + a1, minZ: cz + c0, maxZ: cz + c1, minY: y0, maxY: y1 };
    const put = (b: AABB, bare = true, s = style) => buildings.push({ box: b, color: 0x9aa4b4, style: s, key: [cx, cz], bare });
    const lamp = (b: AABB) => out.lights.push(b);
    /** the way through, with lights round both mouths */
    const way = (a: number, c: number, y0: number, y1: number, lit = true, turned = false) => {
      const at = (a0: number, a1: number, c0: number, c1: number, l0: number, l1: number) => (turned ? box(c0, c1, a0, a1, l0, l1) : box(a0, a1, c0, c1, l0, l1));
      out.openings.push({ box: at(-a, a, -c, c, y0, y1), axis: (turned ? 1 - axis : axis) as 0 | 1, kind });
      if (!lit) return;
      const T = 0.45;
      for (const s of [-1, 1]) {
        const a0 = s > 0 ? a - 0.4 : -a - 0.2;
        const a1 = a0 + 0.6;
        lamp(at(a0, a1, -c, c, y1 - T, y1 + 0.02));
        lamp(at(a0, a1, -c, c, y0 - 0.02, y0 + 0.14));
        for (const e of [-1, 1]) lamp(at(a0, a1, e > 0 ? c - T : -c - 0.02, e > 0 ? c + 0.02 : -c + T, y0, y1));
      }
    };
    const tall = Math.max(70, lot.maxH * (0.7 + roll(1) * 0.35));
    let top = tall;

    if (kind === 'portal') {
      // a tower with a great square window in it
      const y0 = Math.max(over, 12 + Math.floor(roll(2) * 6) * 4);
      const y1 = y0 + 24;
      top = Math.max(tall, y1 + 16);
      put(box(-13, 13, -HALF, HALF, 0, y0));
      put(box(-13, 13, -HALF, -11, y0, y1));
      put(box(-13, 13, 11, HALF, y0, y1));
      put(box(-13, 13, -HALF, HALF, y1, top), false);
      way(13, 11, y0, y1);
    } else if (kind === 'ring') {
      // the same with a round one, in steps
      const r = 14;
      const y0 = Math.max(over, 14 + Math.floor(roll(2) * 5) * 4);
      const step = r / 5;
      top = Math.max(tall, y0 + r * 2 + 12);
      put(box(-10, 10, -HALF, HALF, 0, y0));
      for (let i = 0; i < 10; i++) {
        const l0 = y0 + i * step;
        const mid = l0 + step / 2 - (y0 + r);
        const w = Math.sqrt(r * r - mid * mid);
        for (const s of [-1, 1]) {
          put(s < 0 ? box(-10, 10, -HALF, -w, l0, l0 + step) : box(-10, 10, w, HALF, l0, l0 + step), true, 3);
          for (const e of [-1, 1]) lamp(box(e < 0 ? -10.2 : 9.8, e < 0 ? -9.8 : 10.2, s < 0 ? -w - 0.02 : w - 0.4, s < 0 ? -w + 0.4 : w + 0.02, l0, l0 + step));
        }
      }
      put(box(-10, 10, -HALF, HALF, y0 + r * 2, top), false);
      // (the square that fits in the circle)
      const q = r * 0.66;
      way(10, q, y0 + r - q, y0 + r + q, false);
    } else if (kind === 'gardens') {
      // whole floors left open on four corner pillars: in and out on any side
      const gaps = 2 + Math.floor(roll(2) * 2);
      let y = Math.max(over, 12 + Math.floor(roll(3) * 3) * 4);
      put(box(-18, 18, -18, 18, 0, y));
      for (let g = 0; g < gaps; g++) {
        for (const a of [-1, 1]) for (const c of [-1, 1]) put(box(a < 0 ? -18 : 13, a < 0 ? -13 : 18, c < 0 ? -18 : 13, c < 0 ? -13 : 18, y, y + 17), true, 1);
        way(18, 13, y, y + 17);
        way(18, 13, y, y + 17, true, true);
        const end = g === gaps - 1;
        const up = end ? Math.max(tall, y + 17 + 14) : y + 17 + 11;
        put(box(-18, 18, -18, 18, y + 17, up), !end);
        y = top = up;
      }
    } else if (kind === 'twins') {
      // two towers a street apart, joined by bridges
      const low = Math.max(over - 6, Math.round(tall * 0.35));
      const high = low + 6 + 26;
      top = Math.max(tall, high + 26);
      const h2 = Math.max(high + 12, top * (0.75 + roll(2) * 0.15));
      put(box(-15, 15, -HALF, -9.5, 0, top), false);
      put(box(-15, 15, 9.5, HALF, 0, h2), false);
      for (const y of [low, high]) put(box(-5, 5, -9.5, 9.5, y, y + 6), true, 2);
      way(15, 9.5, low + 6, high, false);
      for (const y of [low, high]) for (const a of [-5.15, 5]) for (const l of [y - 0.02, y + 5.7]) lamp(box(a, a + 0.15, -9.5, 9.5, l, l + 0.32));
    } else if (kind === 'court') {
      // hollow: in through the side, and out through the other or straight up
      const y0 = Math.max(over, 10);
      const y1 = y0 + 20;
      top = Math.max(y1 + 18, Math.min(tall, 90));
      put(box(-HALF, HALF, -HALF, HALF, 0, y0));
      for (const s of [-1, 1]) {
        put(box(-HALF, HALF, s < 0 ? -HALF : 12, s < 0 ? -12 : HALF, y0, top), false);
        const a0 = s < 0 ? -HALF : 13;
        const a1 = s < 0 ? -13 : HALF;
        for (const c of [-1, 1]) put(box(a0, a1, c < 0 ? -12 : 9.5, c < 0 ? -9.5 : 12, y0, y1));
        put(box(a0, a1, -12, 12, y1, top), false);
      }
      way(HALF, 9.5, y0, y1);
    } else {
      // a stretch of tunnel
      const y0 = Math.max(over, 9);
      const y1 = y0 + 22;
      top = y1 + 17 + roll(2) * 30;
      put(box(-HALF, HALF, -HALF, HALF, 0, y0), true, 1);
      for (const s of [-1, 1]) put(box(-HALF, HALF, s < 0 ? -HALF : 11, s < 0 ? -11 : HALF, y0, y1), true, 1);
      put(box(-HALF, HALF, -HALF, HALF, y1, top), false, 1);
      way(HALF, 11, y0, y1);
      // (on over the street to the next block)
      if (!last) put(box(HALF, HALF + 24, -15, 15, y1, y1 + 12), false, 2);
    }
    if (top > 120 && roll(5) < 0.6 && (kind === 'portal' || kind === 'ring')) props.push({ kind: 'spire', x: cx, y: top, z: cz, yaw: 0, s: 1, v: 0, c: 0, h: 22 + roll(6) * 24 });
  }
  return out;
}
