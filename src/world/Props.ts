import { PHONE } from '../core/Phone';
import { ALARM, BLAST, BLAST_AGE, BRAKE_LIGHT, PARKED, POLE, SHAKE_DECL, SHAKE_MOVE, SWAY_MOVE } from './Blasts';
import { SMOOTH } from '../style/Style';
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { CONFIG } from '../config';
import { Batch } from './Batch';
import type { AABB } from './Collision';
import type { CityLayout } from './City';
import { lampSpots } from './Streets';
import { paintedCar } from './Cars';

/**
 * Everything in the city that isn't a building or a road: street trees and park
 * trees, parked cars, traffic lights, street lamps, benches, hydrants and bins;
 * water tanks, spires and helipads on the roofs; fountains and obelisks on the
 * plazas; piers and a lighthouse on the waterfront.
 *
 * Placement is pure data (deterministic, part of the layout, so collision and the
 * tests see the same props as the renderer). Drawing uses one shared material:
 * every vertex carries a "kind" (paint, glass, matte, lamp, metal, leaf, signal
 * lamps, beacon) that sets its roughness, metalness and glow; paint and leaves take
 * the per-instance colour. Many-of-a-kind props are drawn all together (see Batch.ts), in
 * patches so that what's off screen or too far is skipped, with a low-detail version further out.
 */

export type PropKind =
  | 'tree'
  | 'oak'
  | 'pine'
  | 'car'
  | 'signal'
  | 'bench'
  | 'hydrant'
  | 'bin'
  | 'tank'
  | 'spire'
  | 'helipad'
  | 'fountain'
  | 'obelisk'
  | 'lighthouse'
  | 'pier';

export interface Prop {
  kind: PropKind;
  x: number;
  y: number;
  z: number;
  yaw: number;
  /** scale (or size: helipad radius, pier length) */
  s: number;
  /** variant (car model, traffic-light axis) */
  v: number;
  /** colour (paint, leaves) */
  c: number;
  /** height (spires, obelisks) */
  h: number;
}

// vertex kinds
export const PAINT = 0;
export const GLASS = 1;
export const MATTE = 2;
export const LAMP = 3;
export const METAL = 4;
export const LEAF = 5;
const SIG_RED = 6;
const SIG_AMBER = 7;
const SIG_GREEN = 8;
export const BEACON = 9;
/** lit signs, in their own colours */
export const NEON = 10;
/** a vehicle's second colour, worked out from its paint */
export const TRIM = 11;
/** tail lights, brighter while braking */
export const TAIL = 12;

/** car models: length, width, height (for collision) */
export const CAR_DIMS = [
  { L: 4.6, W: 1.8, H: 1.45 }, // sedan
  { L: 4.8, W: 1.95, H: 1.85 }, // SUV
  { L: 4.0, W: 1.75, H: 1.48 }, // hatchback
  { L: 5.2, W: 2.0, H: 2.28 }, // van
  { L: 4.6, W: 1.8, H: 1.62 }, // taxi
];

const CAR_PAINT = [0xe8e8e8, 0xf4f4f2, 0x1a1a1c, 0x2a2b2e, 0x8d9096, 0xb6b9bd, 0x1f3354, 0x7a1418, 0x2f4a3a, 0x5a3a26, 0x9aa7b5, 0x3a4250];
const LEAVES = [0x5e8a34, 0x6b9a3c, 0x547d2f, 0x78a046, 0x4f7330, 0x8aa84a];

// ------------------------------------------------------------------------------------------
// placement

/**
 * Lays out the street furniture, parked cars, traffic lights, park trees, plazas and
 * the waterfront. `rand` must be the city's seeded generator (same city every run).
 */
export function generateStreetProps(
  layout: Pick<CityLayout, 'blocks' | 'parks' | 'plazas' | 'halfSize' | 'landHalf'>,
  rand: () => number,
): Prop[] {
  const cfg = CONFIG.city;
  const curb = cfg.curbHeight;
  const hw = cfg.streetWidth / 2;
  const pitch = cfg.blockSize + cfg.streetWidth;
  const props: Prop[] = [];
  const parkSet = new Set(layout.parks);
  const plazaSet = new Set(layout.plazas);
  const add = (kind: PropKind, x: number, y: number, z: number, yaw: number, s = 1, v = 0, c = 0xffffff, h = 0) =>
    props.push({ kind, x, y, z, yaw, s, v, c, h });
  const pick = <T>(a: T[]) => a[Math.floor(rand() * a.length)];
  const leaf = () => pick(LEAVES);

  layout.blocks.forEach((b, bi) => {
    const park = parkSet.has(b);
    const plaza = plazaSet.has(b);
    const L = b.maxX - b.minX;
    const cx = (b.minX + b.maxX) / 2;
    const cz = (b.minZ + b.maxZ) / 2;
    const downtown = 1 - Math.min(1, Math.hypot(cx, cz) / (layout.halfSize * 0.7));
    // the four sides: start corner, direction along, outward normal
    const sides = [
      { x0: b.minX, z0: b.minZ, dx: 1, dz: 0, ox: 0, oz: -1 },
      { x0: b.maxX, z0: b.minZ, dx: 0, dz: 1, ox: 1, oz: 0 },
      { x0: b.maxX, z0: b.maxZ, dx: -1, dz: 0, ox: 0, oz: 1 },
      { x0: b.minX, z0: b.maxZ, dx: 0, dz: -1, ox: -1, oz: 0 },
    ];
    const lined = park || plaza || rand() < 0.6;
    sides.forEach((sd, k) => {
      // point u metres along the side, `inset` metres in from the curb (negative = in the street)
      const at = (u: number, inset: number) => ({ x: sd.x0 + sd.dx * u - sd.ox * inset, z: sd.z0 + sd.dz * u - sd.oz * inset });
      const facingOut = Math.atan2(sd.ox, sd.oz);
      const lamps = [L * 0.22, L * 0.78];
      const nearLamp = (u: number, d: number) => lamps.some((l) => Math.abs(u - l) < d);
      // street trees in the sidewalk, between the lamps
      if (lined) {
        for (let u = 6; u < L - 5; u += 10) {
          if (nearLamp(u, 2.5)) continue;
          const p = at(u + (rand() - 0.5), 1.0);
          add('tree', p.x, curb, p.z, rand() * 6.28, 0.85 + rand() * 0.4, 0, leaf());
        }
      }
      if (!park) {
        if (k === bi % 4) {
          const p = at(3.2, 0.65);
          add('hydrant', p.x, curb, p.z, facingOut, 1, 0, rand() < 0.8 ? 0xa8191a : 0xd6a21c);
        }
        if (k % 2 === 1) {
          const p = at(L - 4.4, 0.8);
          add('bin', p.x, curb, p.z, 0, 1, 0, rand() < 0.5 ? 0x1f3a2a : 0x26272b);
        }
      }
      if (rand() < 0.35) {
        const p = at(L / 2 + 0.5, 0.95);
        add('bench', p.x, curb, p.z, facingOut);
      }
      // cars parked along the curb, all facing the same way on this side of the street
      const fill = 0.24 + 0.3 * downtown;
      for (let u = 6.5; u < L - 6.5; u += 5.8) {
        if (rand() > fill) continue;
        const r = rand();
        const v = r < 0.4 ? 0 : r < 0.62 ? 1 : r < 0.77 ? 2 : r < 0.86 ? 3 : 4;
        const p = at(u + (rand() - 0.5) * 0.6, -1.12);
        const yaw = Math.atan2(sd.dx, sd.dz) + (rand() - 0.5) * 0.03;
        add('car', p.x, 0, p.z, yaw, 1, v, v === 4 ? 0xf0b81c : pick(CAR_PAINT));
      }
    });

    if (park) {
      // trees on the grass, not too close to each other
      const pts: [number, number][] = [];
      const want = 26;
      for (let tries = 0; tries < want * 6 && pts.length < want; tries++) {
        const x = b.minX + 4.5 + rand() * (L - 9);
        const z = b.minZ + 4.5 + rand() * (b.maxZ - b.minZ - 9);
        if (pts.some(([px, pz]) => Math.hypot(px - x, pz - z) < 5)) continue;
        pts.push([x, z]);
        const r = rand();
        const kind: PropKind = r < 0.55 ? 'oak' : r < 0.85 ? 'pine' : 'tree';
        add(kind, x, curb, z, rand() * 6.28, 0.8 + rand() * 0.5, 0, leaf());
      }
      // benches along the path, facing it
      for (let k = 0; k < 4; k++) {
        const sd = sides[k];
        const u = L * (0.3 + rand() * 0.4);
        add('bench', sd.x0 + sd.dx * u - sd.ox * 3.1, curb, sd.z0 + sd.dz * u - sd.oz * 3.1, Math.atan2(sd.ox, sd.oz));
      }
    }
    if (plaza) {
      // a fountain or an obelisk in the middle, a ring of trees and benches facing it
      if (rand() < 0.6) add('fountain', cx, curb, cz, 0);
      else add('obelisk', cx, curb, cz, rand() * 6.28, 1, 0, 0, 22 + rand() * 16);
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2 + 0.2;
        add('tree', cx + Math.cos(a) * 13, curb, cz + Math.sin(a) * 13, rand() * 6.28, 1.1, 0, leaf());
      }
      for (let k = 0; k < 4; k++) {
        const a = (k / 4) * Math.PI * 2 + Math.PI / 4;
        const x = cx + Math.cos(a) * 9;
        const z = cz + Math.sin(a) * 9;
        add('bench', x, curb, z, Math.atan2(cx - x, cz - z));
      }
    }
  });

  // traffic lights: one pole per approach at every intersection, on the far corner,
  // the arm reaching over the approaching lanes and the lights facing them
  const n = Math.round((layout.halfSize * 2) / pitch);
  const off = hw + 0.6;
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= n; j++) {
      const X = -layout.halfSize + i * pitch;
      const Z = -layout.halfSize + j * pitch;
      const inBlock = (x: number, z: number) => Math.abs(x) < layout.halfSize && Math.abs(z) < layout.halfSize;
      const pole = (x: number, z: number, yaw: number, axis: number) => add('signal', x, inBlock(x, z) ? curb : 0, z, yaw, 1, axis);
      if (i < n) pole(X - off, Z + off, Math.PI / 2, 0); // traffic coming from +x
      if (i > 0) pole(X + off, Z - off, -Math.PI / 2, 0); // from -x
      if (j < n) pole(X - off, Z - off, 0, 1); // from +z
      if (j > 0) pole(X + off, Z + off, Math.PI, 1); // from -z
    }
  }

  // the waterfront: a row of trees in the park strip, benches facing the sea,
  // and piers out into the water, one with a lighthouse at its end
  const L = layout.landHalf;
  const piers: { side: number; a: number }[] = [];
  for (let side = 0; side < 4; side++) for (const a of [-0.42, 0.38]) piers.push({ side, a: a * layout.halfSize });
  for (let side = 0; side < 4; side++) {
    const ang = (side * Math.PI) / 2;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    // side frame: outward = (ca, sa), along = (-sa, ca)
    const P = (out: number, along: number) => ({ x: ca * out - sa * along, z: sa * out + ca * along });
    const nearPier = (a: number, d: number) => piers.some((p) => p.side === side && Math.abs(p.a - a) < d);
    for (let a = -L + 20; a < L - 20; a += 15) {
      if (nearPier(a, 12)) continue;
      if (side === 1 && Math.abs(a) < 26) continue; // the bridge approach (Bridge.ts) runs out here
      const p = P(layout.halfSize + 30 + (rand() - 0.5) * 6, a + (rand() - 0.5) * 4);
      add(rand() < 0.7 ? 'oak' : 'tree', p.x, 0, p.z, rand() * 6.28, 0.9 + rand() * 0.4, 0, leaf());
      if (rand() < 0.4) {
        const q = P(L - 6, a + 7);
        add('bench', q.x, 0, q.z, Math.atan2(ca, sa));
      }
    }
    for (const pier of piers.filter((p) => p.side === side)) {
      const len = 70 + rand() * 30;
      const c = P(L + len / 2 - 2, pier.a);
      add('pier', c.x, 0, c.z, Math.atan2(ca, sa), len);
      if (side === 0 && pier.a < 0) {
        const t = P(L + len - 8, pier.a);
        add('lighthouse', t.x, 0, t.z, 0);
      }
    }
  }
  return props;
}

/** Solid parts of a prop, for collision. */
export function propBoxes(p: Prop): AABB[] {
  const box = (hx: number, y0: number, y1: number, hz = hx, x = p.x, z = p.z): AABB => ({
    minX: x - hx,
    maxX: x + hx,
    minY: y0,
    maxY: y1,
    minZ: z - hz,
    maxZ: z + hz,
  });
  switch (p.kind) {
    case 'tree':
    case 'oak':
    case 'pine':
      return [box(0.16 * p.s, p.y, p.y + 3 * p.s)];
    case 'car': {
      const d = CAR_DIMS[p.v];
      const along = Math.abs(Math.sin(p.yaw)) > 0.7; // facing along x
      return [box(along ? d.L / 2 : d.W / 2, 0, d.H, along ? d.W / 2 : d.L / 2)];
    }
    case 'signal':
      return [box(0.14, p.y, p.y + 5.6)];
    case 'tank':
      return [box(2.15, p.y, p.y + 7.2)];
    case 'spire':
      return [box(0.6, p.y, p.y + p.h)];
    case 'fountain':
      return [box(5.7, p.y, p.y + 0.7), box(0.8, p.y, p.y + 3.4)];
    case 'obelisk':
      return [box(3, p.y, p.y + 1.5), box(1.3, p.y, p.y + p.h + 3)];
    case 'lighthouse':
      return [box(2.6, -0.5, 24)];
    case 'pier': {
      const along = Math.abs(Math.sin(p.yaw)) > 0.7;
      return [box(along ? p.s / 2 : 6, -0.5, 0, along ? 6 : p.s / 2)];
    }
    default:
      return [];
  }
}

// ------------------------------------------------------------------------------------------
// geometry

/** Tag a geometry with a colour and a kind; returns it indexed, without uvs. */
export function part(g: THREE.BufferGeometry, color: number, kind: number) {
  if (g.getAttribute('uv')) g.deleteAttribute('uv');
  if (!g.index) {
    g.deleteAttribute('normal');
    g = mergeVertices(g);
    g.computeVertexNormals();
  }
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(color);
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) c.toArray(col, i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aKind', new THREE.BufferAttribute(new Float32Array(n).fill(kind), 1));
  return g;
}

export function merge(parts: THREE.BufferGeometry[]) {
  const g = mergeGeometries(parts)!;
  g.computeBoundingSphere();
  return g;
}

export const box = (w: number, h: number, d: number, x: number, y: number, z: number) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);
export const cyl = (r0: number, r1: number, h: number, seg: number, x: number, y: number, z: number) =>
  new THREE.CylinderGeometry(r0, r1, h, seg).translate(x, y, z);

/** cheap deterministic noise for lumpy foliage */
function lump(x: number, y: number, z: number) {
  const s = Math.sin(x * 3.1 + y * 1.7) * Math.cos(z * 2.3 - y * 2.9) + Math.sin(x * 7.3 - z * 5.1 + y * 4.7) * 0.5;
  return s / 1.5;
}

function foliageBlob(r: number, x: number, y: number, z: number, dark: number, light: number, y0: number, y1: number, detail = 1) {
  let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(r, detail);
  g.deleteAttribute('normal');
  g.deleteAttribute('uv');
  g = mergeVertices(g);
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const vx = p.getX(i);
    const vy = p.getY(i);
    const vz = p.getZ(i);
    const k = 1 + 0.22 * lump(vx + x, vy + y, vz + z) + (detail > 1 ? 0.05 * lump(vx * 3.1 + x, vy * 3.3 + y, vz * 3.7 + z) : 0);
    p.setXYZ(i, vx * k + x, vy * k * 0.9 + y, vz * k + z);
  }
  g.computeVertexNormals();
  // darker underneath and inside, lighter on top
  const c0 = new THREE.Color(dark);
  const c1 = new THREE.Color(light);
  const col = new Float32Array(p.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < p.count; i++) {
    const t = THREE.MathUtils.clamp((p.getY(i) - y0) / (y1 - y0), 0, 1);
    c.copy(c0).lerp(c1, t * t).toArray(col, i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aKind', new THREE.BufferAttribute(new Float32Array(p.count).fill(LEAF), 1));
  return g;
}

/** sprays of leaves standing out from a canopy, so its outline isn't a smooth lump (share: fewer, bigger ones) */
function leafSprays(r: number, x: number, y: number, z: number, y0: number, y1: number, share = 1) {
  const pos: number[] = [];
  const nor: number[] = [];
  const col: number[] = [];
  const n = new THREE.Vector3();
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Color();
  const count = Math.round(75 * r * share);
  for (let i = 0; i < count; i++) {
    // spread evenly over the ball
    const h = 1 - (2 * (i + 0.5)) / count;
    const t = i * 2.39996 + x * 5;
    const f = Math.sqrt(1 - h * h);
    n.set(Math.cos(t) * f, h, Math.sin(t) * f);
    const k = 1 + 0.22 * lump(n.x * r + x, n.y * r + y, n.z * r + z);
    const wob = lump(i * 1.7, x * 9 + i, z * 7);
    a.set(-n.z, wob * 0.8, n.x).normalize();
    b.crossVectors(n, a).addScaledVector(n, 0.55 + 0.5 * wob).normalize();
    const s = (0.15 + 0.05 * wob) / Math.sqrt(share);
    const [px, py, pz] = [n.x * r * k * 0.97 + x, n.y * r * k * 0.88 + y, n.z * r * k * 0.97 + z];
    const v = THREE.MathUtils.clamp((py - y0) / (y1 - y0), 0, 1);
    c.set(0x2a461b).lerp(new THREE.Color(0x7aa04a), v * v).multiplyScalar(1.15 + wob * 0.35);
    // one broad leaf-shaped dab, seen from either side
    for (const [u0, v0, u1, v1, u2, v2] of [[0, -0.5, 0.75, 0.5, 0, 1.6], [0, -0.5, 0, 1.6, -0.75, 0.5]]) {
      const p = [[u0, v0], [u1, v1], [u2, v2]].map(([u, w]) => [px + (a.x * u + b.x * w) * s, py + (a.y * u + b.y * w) * s, pz + (a.z * u + b.z * w) * s]);
      for (const q of [p[0], p[1], p[2], p[0], p[2], p[1]]) {
        pos.push(...q);
        nor.push(n.x, n.y, n.z);
        col.push(c.r, c.g, c.b);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aKind', new THREE.Float32BufferAttribute(new Array(pos.length / 3).fill(LEAF), 1));
  g.setIndex([...Array(pos.length / 3).keys()]);
  return g;
}

/** level: 0 close up, 1 across the street, 2 far away */
function treeGeometry(kind: 'tree' | 'oak' | 'pine', level: 0 | 1 | 2) {
  const low = level === 2;
  const parts: THREE.BufferGeometry[] = [];
  const bark = 0x4a3b2e;
  if (kind === 'pine') {
    parts.push(part(cyl(0.1, 0.17, 2.4, low ? 5 : 7, 0, 1.2, 0), bark, MATTE));
    const tiers = low ? [[2.2, 4.6, 3.6]] : [[2.3, 3.0, 2.6], [1.9, 2.7, 4.1], [1.45, 2.4, 5.5], [0.95, 2.0, 6.8], [0.5, 1.4, 7.9]];
    tiers.forEach(([r, h, y], i) => {
      const g = part(new THREE.ConeGeometry(r, h, low ? 6 : 10).translate(0, y, 0), 0x1d3a1e, LEAF);
      const col = g.getAttribute('color') as THREE.BufferAttribute;
      const p = g.getAttribute('position');
      const c = new THREE.Color();
      for (let k = 0; k < p.count; k++) {
        const t = THREE.MathUtils.clamp((p.getY(k) - y + h / 2) / h, 0, 1);
        c.set(0x1a301a).lerp(new THREE.Color(0x3a6430), t * 0.6 + i * 0.08).toArray(col.array, k * 3);
      }
      parts.push(g);
    });
    return merge(parts);
  }
  const big = kind === 'oak';
  const th = big ? 3.2 : 3.0;
  const k = big ? 1.4 : 1;
  parts.push(part(cyl(0.09 * k, 0.15 * k, th, low ? 5 : 8, 0, th / 2, 0), bark, MATTE));
  if (low) {
    parts.push(foliageBlob(2.0 * k, 0, th + 1.4 * k, 0, 0x2a461b, 0x6d9440, th, th + 3.5 * k, 0));
    return merge(parts);
  }
  for (const s of [-1, 1]) {
    parts.push(part(new THREE.CylinderGeometry(0.035 * k, 0.07 * k, 1.5 * k, 5).translate(0, 0.75 * k, 0).rotateZ(s * 0.6).rotateY(s * 0.8 + 0.4).translate(0, th - 0.4, 0), bark, MATTE));
  }
  const blobs = [
    [0, 1.5, 0, 1.55],
    [0.95, 1.0, 0.35, 1.15],
    [-0.85, 1.1, -0.4, 1.2],
    [0.25, 0.9, -0.95, 1.05],
    [-0.35, 0.8, 0.95, 1.05],
    [0.1, 2.4, 0.1, 0.95],
  ];
  for (const [x, y, z, r] of blobs) {
    parts.push(foliageBlob(r * k, x * k, th + y * k, z * k, 0x2a461b, 0x7aa04a, th - 0.2, th + 3.6 * k, SMOOTH && !level ? 2 : 1));
    if (SMOOTH) parts.push(leafSprays(r * k, x * k, th + y * k, z * k, th - 0.2, th + 3.6 * k, level ? 0.26 : 1));
  }
  return merge(parts);
}

// poles and arms are drawn thicker, so they never get thinner than a pixel nearby
const THICK = SMOOTH ? 1.4 : 1.9;
/** with big pixels, things vanish into the haze much sooner */
const REACH = SMOOTH ? 1 : 0.6;

/** far: the same outline with a fraction of the triangles */
export function signalGeometry(far = false) {
  const parts: THREE.BufferGeometry[] = [];
  const metal = 0x34373b;
  if (!far) parts.push(part(cyl(0.2, 0.26, 0.4, 10, 0, 0.2, 0), metal, METAL));
  parts.push(part(cyl(0.09 * THICK, 0.12 * THICK, 5.6, far ? 4 : 8, 0, 2.8, 0), metal, METAL));
  parts.push(part(new THREE.CylinderGeometry(0.06 * THICK, 0.08 * THICK, 6.0, far ? 3 : 6).rotateZ(Math.PI / 2).translate(3.0, 5.45, 0), metal, METAL));
  // a head hanging from the arm over the lanes, and one on the pole
  const head = (x: number, y: number, z: number) => {
    parts.push(part(box(0.62, 1.32, 0.04, x, y, z - 0.17), 0x101112, MATTE)); // backplate
    if (!far) parts.push(part(box(0.38, 1.08, 0.3, x, y, z), 0x1a1b1d, MATTE));
    const lens = [
      [0.34, 0xff2b1c, SIG_RED],
      [0, 0xffa216, SIG_AMBER],
      [-0.34, 0x2cff8a, SIG_GREEN],
    ];
    for (const [dy, c, kind] of lens) {
      if (far) {
        parts.push(part(new THREE.CircleGeometry(0.14, 5).translate(x, y + dy, z - 0.1), c, kind));
        continue;
      }
      parts.push(part(new THREE.CylinderGeometry(0.12, 0.12, 0.05, 12).rotateX(Math.PI / 2).translate(x, y + dy, z + 0.16), c, kind));
      // visor over each lamp
      parts.push(part(box(0.3, 0.03, 0.2, x, y + dy + 0.15, z + 0.25), 0x1a1b1d, MATTE));
    }
  };
  head(4.9, 4.78, 0);
  head(0, 3.0, 0.24);
  return merge(parts);
}

export function lampGeometry(far = false) {
  const curb = CONFIG.city.curbHeight;
  const H = 6.6;
  const top = H + curb;
  const metal = 0x2b2e33;
  if (far)
    return merge([
      part(new THREE.CylinderGeometry(0.06 * THICK, 0.09 * THICK, H, 4, 1, true).translate(0, H / 2 + curb, 0), metal, METAL),
      part(new THREE.CylinderGeometry(0.045 * THICK, 0.045 * THICK, 1.7, 3, 1, true).rotateZ(Math.PI / 2 - 0.12).translate(0.8, top, 0), metal, METAL),
      part(new THREE.CylinderGeometry(0.16, 0.32, 0.22, 5, 1, true).translate(1.75, top, 0), metal, METAL),
      part(new THREE.CircleGeometry(0.29, 5).rotateX(Math.PI / 2).translate(1.75, top - 0.12, 0), 0xffe2b8, LAMP),
    ]);
  const curve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(0, top - 0.5, 0), new THREE.Vector3(0, top + 0.25, 0), new THREE.Vector3(1.6, top + 0.1, 0));
  return merge([
    part(cyl(0.16, 0.2, 0.5, 10, 0, 0.25 + curb, 0), metal, METAL),
    part(cyl(0.06 * THICK, 0.09 * THICK, H, 8, 0, H / 2 + curb, 0), metal, METAL),
    part(new THREE.TubeGeometry(curve, 10, 0.045 * THICK, 6, false), metal, METAL),
    part(cyl(0.16, 0.32, 0.22, 12, 1.75, top, 0), metal, METAL),
    part(cyl(0.27, 0.27, 0.03, 12, 1.75, top - 0.12, 0), 0xffe2b8, LAMP),
  ]);
}

function benchGeometry() {
  const wood = 0x7a5636;
  const iron = 0x232528;
  const parts: THREE.BufferGeometry[] = [];
  for (const z of [-0.14, 0, 0.14]) parts.push(part(box(1.75, 0.04, 0.12, 0, 0.45, z), wood, MATTE));
  for (const y of [0.62, 0.78]) parts.push(part(box(1.75, 0.1, 0.03, 0, y, -0.24 - (y - 0.62) * 0.2), wood, MATTE));
  for (const x of [-0.72, 0.72]) {
    parts.push(part(box(0.06, 0.45, 0.46, x, 0.225, 0), iron, METAL));
    parts.push(part(box(0.06, 0.42, 0.06, x, 0.66, -0.25), iron, METAL));
    parts.push(part(box(0.06, 0.05, 0.45, x, 0.66, -0.03), iron, METAL));
  }
  return merge(parts);
}

function hydrantGeometry() {
  return merge([
    part(cyl(0.2, 0.2, 0.06, 10, 0, 0.03, 0), 0xffffff, PAINT),
    part(cyl(0.13, 0.15, 0.58, 10, 0, 0.32, 0), 0xffffff, PAINT),
    part(new THREE.SphereGeometry(0.14, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, 0.6, 0), 0xffffff, PAINT),
    part(cyl(0.03, 0.04, 0.08, 6, 0, 0.75, 0), 0x9a9ea3, METAL),
    part(new THREE.CylinderGeometry(0.05, 0.05, 0.42, 8).rotateZ(Math.PI / 2).translate(0, 0.42, 0), 0xffffff, PAINT),
    part(new THREE.CylinderGeometry(0.065, 0.065, 0.12, 8).rotateX(Math.PI / 2).translate(0, 0.42, 0.15), 0xffffff, PAINT),
  ]);
}

function binGeometry() {
  return merge([
    part(cyl(0.27, 0.24, 0.92, 12, 0, 0.46, 0), 0xffffff, PAINT),
    part(cyl(0.3, 0.3, 0.07, 12, 0, 0.95, 0), 0x2a2c30, METAL),
    part(cyl(0.2, 0.2, 0.02, 10, 0, 0.99, 0), 0x0c0c0c, MATTE),
  ]);
}

/** A water tank on its legs, for the roofs. */
export function tankGeometry(far = false): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const wood = 0x6a4a32;
  const steel = 0x2e3033;
  if (far) {
    for (const [x, z] of [[-1.3, -1.3], [1.3, -1.3], [-1.3, 1.3], [1.3, 1.3]]) parts.push(part(new THREE.CylinderGeometry(0.13, 0.13, 3, 4, 1, true).translate(x, 1.5, z), steel, METAL));
    parts.push(part(box(3.2, 0.15, 3.2, 0, 3.05, 0), steel, METAL));
    parts.push(part(new THREE.CylinderGeometry(2.0, 2.1, 3.2, 10, 1, true).translate(0, 4.7, 0), wood, MATTE));
    parts.push(part(new THREE.ConeGeometry(2.25, 1.0, 10).translate(0, 6.8, 0), 0x4a3424, MATTE));
    return merge(parts);
  }
  for (const [x, z] of [
    [-1.3, -1.3],
    [1.3, -1.3],
    [-1.3, 1.3],
    [1.3, 1.3],
  ]) {
    parts.push(part(box(0.18, 3, 0.18, x, 1.5, z), steel, METAL));
  }
  parts.push(part(box(2.8, 0.12, 0.12, 0, 1.5, -1.3), steel, METAL), part(box(2.8, 0.12, 0.12, 0, 1.5, 1.3), steel, METAL));
  parts.push(part(box(0.12, 0.12, 2.8, -1.3, 1.5, 0), steel, METAL), part(box(0.12, 0.12, 2.8, 1.3, 1.5, 0), steel, METAL));
  parts.push(part(box(3.2, 0.15, 3.2, 0, 3.05, 0), steel, METAL));
  parts.push(part(cyl(2.0, 2.1, 3.2, 18, 0, 4.7, 0), wood, MATTE));
  for (const y of [3.5, 4.4, 5.3, 6.1]) parts.push(part(cyl(2.12 - (y - 3.5) * 0.03, 2.12 - (y - 3.5) * 0.03, 0.07, 18, 0, y, 0), steel, METAL));
  parts.push(part(new THREE.ConeGeometry(2.25, 1.0, 18).translate(0, 6.8, 0), 0x4a3424, MATTE));
  parts.push(part(cyl(0.12, 0.12, 0.3, 6, 0, 7.4, 0), steel, METAL));
  return merge(parts);
}

/** Geometry of a one-off prop (rooftop, plaza, waterfront), in world space. */
function landmarkGeometry(p: Prop): THREE.BufferGeometry[] {
  const parts: THREE.BufferGeometry[] = [];
  const stone = 0xc9c1b0;
  switch (p.kind) {
    case 'spire': {
      const h = p.h;
      parts.push(part(box(4, 2, 4, 0, 1, 0), 0x55585e, METAL));
      parts.push(part(cyl(0.12 * THICK * THICK, 0.6 * THICK, h - 2, 8, 0, 2 + (h - 2) / 2, 0), 0xa7adb3, METAL));
      for (const t of [0.3, 0.55, 0.75]) parts.push(part(cyl(0.9 - t * 0.6, 0.9 - t * 0.6, 0.25, 10, 0, 2 + (h - 2) * t, 0), 0x7a8086, METAL));
      parts.push(part(new THREE.SphereGeometry(0.32, 10, 8).translate(0, h + 0.1, 0), 0xff2014, BEACON));
      parts.push(part(new THREE.SphereGeometry(0.22, 8, 6).translate(0, 2 + (h - 2) * 0.55 + 0.3, 0), 0xff2014, BEACON));
      break;
    }
    case 'helipad': {
      const r = p.s;
      parts.push(part(new THREE.CylinderGeometry(r, r, 0.08, 40).translate(0, 0.04, 0), 0x2b2c2f, MATTE));
      parts.push(part(new THREE.RingGeometry(r * 0.8, r * 0.87, 40).rotateX(-Math.PI / 2).translate(0, 0.085, 0), 0xd8ae1c, MATTE));
      parts.push(part(box(0.55, 0.02, 3.4, -1.1, 0.09, 0), 0xececec, MATTE));
      parts.push(part(box(0.55, 0.02, 3.4, 1.1, 0.09, 0), 0xececec, MATTE));
      parts.push(part(box(1.7, 0.02, 0.55, 0, 0.09, 0), 0xececec, MATTE));
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        parts.push(part(cyl(0.09, 0.09, 0.12, 6, Math.cos(a) * r * 0.95, 0.12, Math.sin(a) * r * 0.95), 0x9cff9c, LAMP));
      }
      break;
    }
    case 'fountain': {
      parts.push(part(cyl(5.7, 5.8, 0.7, 40, 0, 0.35, 0), stone, MATTE));
      parts.push(part(new THREE.TorusGeometry(5.65, 0.16, 6, 40).rotateX(Math.PI / 2).translate(0, 0.72, 0), 0xd6cfbf, MATTE));
      parts.push(part(cyl(5.4, 5.4, 0.04, 40, 0, 0.6, 0), 0x2d5a63, GLASS));
      parts.push(part(cyl(0.6, 0.85, 1.6, 16, 0, 1.4, 0), stone, MATTE));
      parts.push(part(cyl(2.2, 0.6, 0.5, 28, 0, 2.35, 0), stone, MATTE));
      parts.push(part(cyl(2.05, 2.05, 0.04, 28, 0, 2.58, 0), 0x2d5a63, GLASS));
      parts.push(part(cyl(0.28, 0.4, 0.9, 12, 0, 3.0, 0), stone, MATTE));
      parts.push(part(cyl(1.0, 0.3, 0.32, 20, 0, 3.55, 0), stone, MATTE));
      parts.push(part(new THREE.SphereGeometry(0.22, 10, 8).translate(0, 3.85, 0), 0xb08a3c, METAL));
      break;
    }
    case 'obelisk': {
      const h = p.h;
      parts.push(part(box(6, 0.6, 6, 0, 0.3, 0), stone, MATTE));
      parts.push(part(box(4.4, 0.9, 4.4, 0, 1.05, 0), stone, MATTE));
      parts.push(part(new THREE.CylinderGeometry(0.9, 1.45, h, 4).rotateY(Math.PI / 4).translate(0, 1.5 + h / 2, 0), 0xd8cfbd, MATTE));
      parts.push(part(new THREE.ConeGeometry(0.9, 1.6, 4).rotateY(Math.PI / 4).translate(0, 1.5 + h + 0.8, 0), 0xb89a52, METAL));
      break;
    }
    case 'lighthouse': {
      parts.push(part(cyl(3.6, 3.9, 1.2, 24, 0, 0.6, 0), 0x8c877c, MATTE));
      for (let i = 0; i < 4; i++) {
        const y0 = 1.2 + i * 4.7;
        const r0 = 2.6 - i * 0.24;
        parts.push(part(cyl(r0 - 0.24, r0, 4.7, 24, 0, y0 + 2.35, 0), i % 2 ? 0xb3201c : 0xeeeae2, MATTE));
      }
      parts.push(part(cyl(2.4, 2.4, 0.25, 24, 0, 20.2, 0), 0x2a2c30, METAL));
      parts.push(part(new THREE.TorusGeometry(2.3, 0.04, 4, 24).rotateX(Math.PI / 2).translate(0, 21.1, 0), 0x2a2c30, METAL));
      parts.push(part(cyl(1.3, 1.3, 2.2, 16, 0, 21.4, 0), 0xfff0c4, LAMP));
      parts.push(part(new THREE.ConeGeometry(1.65, 1.6, 16).translate(0, 23.3, 0), 0xa01c18, METAL));
      break;
    }
    case 'pier': {
      const len = p.s;
      const wood = 0x6f5a43;
      parts.push(part(box(12, 0.5, len, 0, -0.25, 0), wood, MATTE));
      for (let z = -len / 2 + 2; z < len / 2; z += 6) {
        for (const x of [-5.6, 5.6]) {
          parts.push(part(cyl(0.28, 0.28, 4, 8, x, -2.2, z), 0x3d3328, MATTE));
          parts.push(part(box(0.09, 1.0, 0.09, x + Math.sign(x) * 0.25, 0.5, z), 0x2e3033, METAL));
        }
      }
      for (const x of [-5.85, 5.85]) parts.push(part(box(0.07, 0.07, len, x, 1.0, 0), 0x2e3033, METAL));
      break;
    }
    default:
      return [];
  }
  const m = new THREE.Matrix4().makeRotationY(p.yaw).setPosition(p.x, p.y, p.z);
  for (const g of parts) g.applyMatrix4(m);
  return parts;
}

// ------------------------------------------------------------------------------------------
// drawing

/** Thruster downwash pushing on trees: ground point (x, y, z) and strength (w, 0..1). */
export const WASH = { value: new THREE.Vector4(0, 0, 0, 0) };

const WIND_DECL = /* glsl */ `
attribute float aKind;
uniform float uTime;
uniform vec4 uWash;
uniform vec3 uAlarm;
${SHAKE_DECL}`;
/** what all of that needs */
const windUniforms = (sh: { uniforms: Record<string, THREE.IUniform> }, time: { value: number }) => Object.assign(sh.uniforms, { uTime: time, uWash: WASH, uAlarm: ALARM, uBlast: BLAST, uBlastAge: BLAST_AGE });
const WIND_MOVE = /* glsl */ `#include <begin_vertex>
        #if defined(WIND) && defined(USE_INSTANCING)
          // trees sway from the trunk up, leaves flutter
          float hgt = max(0.0, transformed.y - 1.0);
          vec2 ip = vec2(instanceMatrix[3][0], instanceMatrix[3][2]);
          float ph = uTime * 1.1 + ip.x * 0.13 + ip.y * 0.11;
          transformed.x += sin(ph) * 0.006 * hgt * hgt;
          transformed.z += cos(ph * 0.83) * 0.005 * hgt * hgt;
          if (aKind > 4.5 && aKind < 5.5) transformed += normal * sin(uTime * 3.1 + position.x * 4.0 + position.y * 3.0 + ip.x) * 0.035;
          // thruster downwash: trees bend away from the jets and thrash in the gusts
          if (uWash.w > 0.0) {
            vec2 wd = ip - uWash.xz;
            float wl = length(wd);
            float wf = (1.0 - smoothstep(2.0, 22.0, wl)) * uWash.w;
            if (wf > 0.0) {
              vec2 wdir = wd / max(wl, 0.5);
              float gust = 0.75 + 0.25 * sin(uTime * 11.0 + ip.x * 0.7) + 0.15 * sin(uTime * 23.0 + ip.y);
              float bend = wf * gust * 0.035 * hgt * hgt;
              // world-space push, taken into the tree's own (rotated, scaled) frame
              mat3 im = mat3(instanceMatrix);
              vec3 local = transpose(im) * vec3(wdir.x, -0.25, wdir.y) * bend / max(dot(im[0], im[0]), 1e-3);
              transformed += local;
              if (aKind > 4.5 && aKind < 5.5) transformed += normal * sin(uTime * 19.0 + position.y * 5.0 + ip.x) * 0.08 * wf;
            }
          }
          ${SWAY_MOVE}
        #endif
        ${SHAKE_MOVE}`;

function propMaterial(time: { value: number }, wind = false) {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0 });
  if (wind) mat.defines = { WIND: '' };
  mat.onBeforeCompile = (sh) => {
    windUniforms(sh, time);
    sh.vertexShader = sh.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        ${WIND_DECL}
        varying float vKind;
        varying vec3 vInst;
        varying float vBrake;`,
      )
      .replace(
        '#include <color_vertex>',
        `vColor = vec4(1.0); // (three's vColor is a vec4)
        #ifdef USE_COLOR
          vColor.rgb = color.rgb;
        #endif
        vKind = aKind;
        #ifdef BATCH
          ${BRAKE_LIGHT}
        #else
          vBrake = 0.0;
        #endif
        vInst = vec3(1.0);
        #ifdef USE_INSTANCING_COLOR
          vInst = instanceColor.rgb;
          // paint and leaves take the instance colour
          if (aKind < 0.5 || (aKind > 4.5 && aKind < 5.5)) vColor.rgb *= instanceColor.rgb;
        #endif`,
      )
      .replace('#include <begin_vertex>', WIND_MOVE);
  };
  mat.customProgramCacheKey = () => (wind ? 'props-wind' : 'props');
  return mat;
}

/** Copies of one thing, split into patches for culling, in simpler and simpler versions further out. */
export class ChunkedSet {
  /** which of the batch's copies each item is */
  private copy: Int32Array;

  constructor(
    private batch: Batch,
    /** its shapes and how far out each is drawn (m) */
    versions: [shape: THREE.BufferGeometry, range: number][],
    items: { m: THREE.Matrix4; c: THREE.Color }[],
    /** goes into this many of the four shadow maps, the sharpest first */
    casts: number,
    size = 160,
    /** how a blast shakes it (PARKED or POLE; 0: it stands firm) */
    shakes = 0,
  ) {
    // (all of a patch is drawn as finely as its nearest corner: smaller ones for a phone)
    if (PHONE) size /= 2;
    this.copy = new Int32Array(items.length);
    const groups = new Map<string, { x: number; z: number; list: number[] }>();
    const pos = new THREE.Vector3();
    items.forEach((it, k) => {
      pos.setFromMatrixPosition(it.m);
      const x = Math.floor(pos.x / size);
      const z = Math.floor(pos.z / size);
      const key = `${x},${z}`;
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { x, z, list: [] }));
      g.list.push(k);
    });
    const levels = versions.map(([g, range]) => ({ shape: batch.shape(g), range }));
    // neighbours next to each other: the batch draws a run of them as one
    for (const { x, z, list } of [...groups.values()].sort((a, b) => a.x - b.x || a.z - b.z)) {
      const first = batch.add(list.map((k) => items[k]), shakes);
      list.forEach((k, i) => (this.copy[k] = first + i));
      batch.patches.push({ levels, first, count: list.length, x: (x + 0.5) * size, z: (z + 0.5) * size, half: size / 2, casts });
    }
  }

  shown(k: number) {
    return this.batch.shown(this.copy[k]);
  }

  /** Take one item away (smashed), or put it back. */
  show(k: number, on: boolean) {
    this.batch.show(this.copy[k], on);
  }
}

/** the shared materials: for things that stand still, and for leaves in the wind */
export interface PropMaterials {
  still: THREE.Material;
  /** what draws the thousands of copies of each */
  stillBatch: Batch;
  windBatch: Batch;
}

/** Builds the meshes for all props; call update every frame. */
export function buildPropMeshes(layout: CityLayout, scene: THREE.Scene) {
  const time = { value: 0 };
  const mat = propMaterial(time);
  const attributes: [string, number][] = [['normal', 3], ['color', 3], ['aKind', 1]];
  const still = new Batch(scene, propMaterial(time), attributes);
  // (their shadows move in the wind with them)
  const wind = new Batch(scene, propMaterial(time, true), attributes, (sh) => {
    windUniforms(sh, time);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>\n${WIND_DECL}`).replace('#include <begin_vertex>', WIND_MOVE);
  });
  /** prop -> the set that draws it, and its number there */
  const drawn = new Map<Prop, { set: ChunkedSet; k: number }>();
  const by = new Map<string, Prop[]>();
  for (const p of layout.props) {
    const key = p.kind === 'car' ? `car${p.v}` : p.kind;
    let a = by.get(key);
    if (!a) by.set(key, (a = []));
    a.push(p);
  }
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const items = (list: Prop[]) =>
    list.map((p) => ({
      m: new THREE.Matrix4().compose(new THREE.Vector3(p.x, p.y, p.z), q.setFromAxisAngle(up, p.yaw), new THREE.Vector3(p.s, p.s, p.s)),
      // signals keep their axis in the instance colour (red = axis, green = phase)
      c: p.kind === 'signal' ? new THREE.Color(p.v, 0, 0) : new THREE.Color(p.c),
    }));
  const set = (key: string, versions: [THREE.BufferGeometry, number][], casts: number, size = 160, batch = still, shakes = 0) => {
    const list = by.get(key);
    if (!list?.length) return;
    const s = new ChunkedSet(batch, versions.map(([g, r]) => [g, r * REACH]), items(list), casts, size, shakes);
    list.forEach((p, k) => drawn.set(p, { set: s, k }));
  };
  // (thin things only throw a shadow you can see close by: a pole is thinner than a texel of the far maps)
  for (const t of ['tree', 'oak'] as const) set(t, SMOOTH ? [[treeGeometry(t, 0), 42], [treeGeometry(t, 1), 130], [treeGeometry(t, 2), 1300]] : [[treeGeometry(t, 0), 200], [treeGeometry(t, 2), 1300]], 4, 64, wind);
  set('pine', [[treeGeometry('pine', 0), 170], [treeGeometry('pine', 2), 1300]], 4, 96, wind);
  for (let v = 0; v < CAR_DIMS.length; v++) set(`car${v}`, [[paintedCar(v, false), 120], [paintedCar(v, true), 650]], 3, 80, still, PARKED);
  set('signal', [[signalGeometry(), 90], [signalGeometry(true), 340]], 2, 160, still, POLE);
  set('bench', [[benchGeometry(), 130]], 2, 96);
  set('hydrant', [[hydrantGeometry(), 110]], 2, 96);
  set('bin', [[binGeometry(), 110]], 2, 96);
  set('tank', [[tankGeometry(), 130], [tankGeometry(true), 1500]], 4);
  // street lamps
  const lampItems = lampSpots(layout).map((s) => ({
    m: new THREE.Matrix4().makeRotationY(Math.atan2(-s.dz, s.dx)).setPosition(s.x, 0, s.z),
    c: new THREE.Color(1, 1, 1),
  }));
  const lamps = new ChunkedSet(still, SMOOTH ? [[lampGeometry(), 70], [lampGeometry(true), 500]] : [[lampGeometry(), 170]], lampItems, 2, 160, POLE);

  // one-off props: one merged mesh
  const parts: THREE.BufferGeometry[] = [];
  for (const p of layout.props) parts.push(...landmarkGeometry(p));
  let landmarks: THREE.Mesh | null = null;
  if (parts.length) {
    landmarks = new THREE.Mesh(merge(parts), mat);
    landmarks.castShadow = true;
    landmarks.receiveShadow = true;
    scene.add(landmarks);
  }

  return {
    landmarks,
    drawn,
    lamps,
    mats: { still: mat, stillBatch: still, windBatch: wind } as PropMaterials,
    update(t: number, cam: THREE.Vector3) {
      time.value = t;
      still.update(cam);
      wind.update(cam);
    },
  };
}

