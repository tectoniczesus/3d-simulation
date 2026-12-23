import * as THREE from 'three';
import { GLASS, LAMP, MATTE, PAINT, TAIL, TRIM } from '../world/Props';

/**
 * Breaking things: cuts a prop's model into pieces along planes between seed points
 * (Voronoi cells), and dents what is left. Models are loose triangles with a colour and
 * a kind per vertex (see Props.ts). Sheet metal gets an inside, so a torn-off door or a
 * bonnet isn't see-through from behind.
 */

/** One piece: loose triangles, three vertices each. */
export interface Frag {
  /** index in the model it was cut from (tells neighbours apart) */
  id: number;
  pos: Float32Array;
  nor: Float32Array;
  col: Float32Array;
  kind: Float32Array;
  center: THREE.Vector3;
  mass: number;
  /** how much harder than sheet metal this piece is to tear off (1 = like a door) */
  tough: number;
}

export interface FractureModel {
  frags: Frag[];
  /** pairs of pieces that touch */
  joints: [number, number][];
}

export interface Seed {
  at: [number, number, number];
  mass: number;
  tough?: number;
  /** take every triangle whose middle this accepts, uncut (wheels stay round) */
  whole?: (x: number, y: number, z: number) => boolean;
}

const STRIDE = 10; // position, normal, colour, kind
type Poly = number[][];

function readTriangles(g: THREE.BufferGeometry): Poly[] {
  const at = (n: string) => g.getAttribute(n) as THREE.BufferAttribute;
  const [p, n, c, k] = [at('position'), at('normal'), at('color'), at('aKind')];
  const idx = g.index;
  const count = idx ? idx.count : p.count;
  const out: Poly[] = [];
  for (let i = 0; i < count; i += 3) {
    out.push(
      [0, 1, 2].map((e) => {
        const v = idx ? idx.getX(i + e) : i + e;
        return [p.getX(v), p.getY(v), p.getZ(v), n.getX(v), n.getY(v), n.getZ(v), c.getX(v), c.getY(v), c.getZ(v), k.getX(v)];
      }),
    );
  }
  return out;
}

const mix = (a: number[], b: number[], t: number) => {
  const o = new Array<number>(STRIDE);
  for (let i = 0; i < STRIDE - 1; i++) o[i] = a[i] + (b[i] - a[i]) * t;
  o[STRIDE - 1] = a[STRIDE - 1];
  return o;
};
const gap = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Splits long edges in half until none is longer than `max`, so a panel can bend. */
function refine(tris: Poly[], max: number): Poly[] {
  const out: Poly[] = [];
  const todo = tris.slice();
  while (todo.length) {
    const [a, b, c] = todo.pop()!;
    const ab = gap(a, b);
    const bc = gap(b, c);
    const ca = gap(c, a);
    const l = Math.max(ab, bc, ca);
    if (l <= max) out.push([a, b, c]);
    else if (l === ab) {
      const m = mix(a, b, 0.5);
      todo.push([a, m, c], [m, b, c]);
    } else if (l === bc) {
      const m = mix(b, c, 0.5);
      todo.push([a, b, m], [a, m, c]);
    } else {
      const m = mix(c, a, 0.5);
      todo.push([a, b, m], [m, b, c]);
    }
  }
  return out;
}

/** The part of a polygon nearer to seed a than to seed b. */
function clip(poly: Poly, a: THREE.Vector3, b: THREE.Vector3): Poly {
  const nx = b.x - a.x;
  const ny = b.y - a.y;
  const nz = b.z - a.z;
  const d = (nx * (a.x + b.x) + ny * (a.y + b.y) + nz * (a.z + b.z)) / 2;
  const side = (v: number[]) => nx * v[0] + ny * v[1] + nz * v[2] - d;
  const out: Poly = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    const sp = side(p);
    const sq = side(q);
    if (sp <= 0) out.push(p);
    if (sp < 0 !== sq < 0 && sp !== sq) out.push(mix(p, q, sp / (sp - sq)));
  }
  return out;
}

/** body panels bend, and have a bare inside; small fittings don't need either */
const isPanel = (kind: number) => kind === PAINT || kind === TRIM;
const INSIDE = new THREE.Color(0x5b5f6b);

/**
 * Cuts a model along the planes halfway between seeds. `edge`: longest triangle edge
 * (0 = leave the triangles alone); `skin`: how thick sheet metal is (0 = no inside).
 */
export function fracture(g: THREE.BufferGeometry, seeds: Seed[], edge: number, skin: number): FractureModel {
  const pts = seeds.map((s) => new THREE.Vector3(...s.at));
  const cutters = seeds.map((_, i) => i).filter((i) => !seeds[i].whole);
  const bins: Poly[][] = seeds.map(() => []);
  const near = (v: number[]) => {
    let best = cutters[0];
    let bd = Infinity;
    for (const i of cutters) {
      const d = (v[0] - pts[i].x) ** 2 + (v[1] - pts[i].y) ** 2 + (v[2] - pts[i].z) ** 2;
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    return best;
  };
  for (const tri of readTriangles(g)) {
    const m = [0, 1, 2].map((k) => (tri[0][k] + tri[1][k] + tri[2][k]) / 3);
    const w = seeds.findIndex((s) => s.whole?.(m[0], m[1], m[2]));
    if (w >= 0) {
      bins[w].push(tri);
      continue;
    }
    for (const t of edge > 0 && isPanel(tri[0][9]) ? refine([tri], edge) : [tri]) {
      const [a, b, c] = [near(t[0]), near(t[1]), near(t[2])];
      if (a === b && b === c) {
        bins[a].push(t); // (cells are convex: all three corners in means all of it in)
        continue;
      }
      for (const i of cutters) {
        let poly = t;
        for (const j of cutters) {
          if (j === i || poly.length < 3) continue;
          poly = clip(poly, pts[i], pts[j]);
        }
        for (let k = 1; k + 1 < poly.length; k++) bins[i].push([poly[0], poly[k], poly[k + 1]]);
      }
    }
  }

  const frags: Frag[] = [];
  bins.forEach((tris, id) => {
    if (!tris.length) return;
    const lined = skin > 0 && !seeds[id].whole;
    const panels = lined ? tris.filter((t) => isPanel(t[0][9]) || edge === 0) : [];
    const n = (tris.length + panels.length) * 3;
    const f: Frag = {
      id,
      pos: new Float32Array(n * 3),
      nor: new Float32Array(n * 3),
      col: new Float32Array(n * 3),
      kind: new Float32Array(n),
      center: new THREE.Vector3(),
      mass: seeds[id].mass,
      tough: seeds[id].tough ?? 1,
    };
    let o = 0;
    for (const t of tris)
      for (const v of t) {
        f.pos.set([v[0], v[1], v[2]], o * 3);
        f.nor.set([v[3], v[4], v[5]], o * 3);
        f.col.set([v[6], v[7], v[8]], o * 3);
        f.kind[o++] = v[9];
        f.center.x += v[0];
        f.center.y += v[1];
        f.center.z += v[2];
      }
    f.center.divideScalar(o);
    // the bare metal behind: the same triangles, turned round and set in a little
    for (const t of panels)
      for (const v of [t[0], t[2], t[1]]) {
        f.pos.set([v[0] - v[3] * skin, v[1] - v[4] * skin, v[2] - v[5] * skin], o * 3);
        f.nor.set([-v[3], -v[4], -v[5]], o * 3);
        f.col.set([INSIDE.r, INSIDE.g, INSIDE.b], o * 3);
        f.kind[o++] = MATTE;
      }
    frags.push(f);
  });

  // which pieces hold on to each other: those that come within a few centimetres
  const joints: [number, number][] = [];
  for (let i = 0; i < frags.length; i++)
    for (let j = i + 1; j < frags.length; j++) if (touching(frags[i].pos, frags[j].pos, 0.12)) joints.push([frags[i].id, frags[j].id]);
  return { frags, joints };
}

function touching(a: Float32Array, b: Float32Array, d: number) {
  // hash one side's points into cells of size d, look the other's up
  const key = (x: number, y: number, z: number) => (Math.floor(x / d) * 73856093) ^ (Math.floor(y / d) * 19349663) ^ (Math.floor(z / d) * 83492791);
  const cells = new Set<number>();
  for (let i = 0; i < a.length; i += 3) cells.add(key(a[i], a[i + 1], a[i + 2]));
  for (let i = 0; i < b.length; i += 3)
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++) if (cells.has(key(b[i] + dx * d, b[i + 1] + dy * d, b[i + 2] + dz * d))) return true;
  return false;
}

/** The pieces in `ids`, split into groups that still hang together. */
export function groups(ids: number[], joints: [number, number][]): number[][] {
  const left = new Set(ids);
  const out: number[][] = [];
  for (const start of ids) {
    if (!left.delete(start)) continue;
    const g = [start];
    for (let k = 0; k < g.length; k++)
      for (const [a, b] of joints) {
        const o = a === g[k] ? b : b === g[k] ? a : -1;
        if (o >= 0 && left.delete(o)) g.push(o);
      }
    out.push(g);
  }
  return out;
}

const wave = (x: number, y: number, z: number) => Math.sin(x * 7.1 + z * 3.3) * Math.cos(y * 8.7 - x * 2.9) + Math.sin(z * 11.3 + y * 5.1) * 0.5;

/**
 * Crushes a copy of a piece as a blow at `at` (along `dir`, both in the piece's own space)
 * would: metal near the blow is pushed in and crinkled, windows and lamps are smashed out.
 */
export function crumple(f: Frag, at: THREE.Vector3, dir: THREE.Vector3, depth: number, radius: number, glassRadius: number): Frag {
  const out: Frag = { ...f, pos: f.pos.slice(), col: f.col, kind: f.kind.slice(), center: f.center.clone() };
  const p = out.pos;
  let recolour = false;
  for (let i = 0; i < out.kind.length; i++) {
    const j = i * 3;
    const x = p[j];
    const y = p[j + 1];
    const z = p[j + 2];
    const d = Math.hypot(x - at.x, y - at.y, z - at.z);
    const k = out.kind[i];
    if (d < glassRadius && (k === GLASS || k === LAMP || k === TAIL || (k >= 6 && k <= 8))) {
      if (!recolour) {
        recolour = true;
        out.col = f.col.slice();
      }
      out.kind[i] = MATTE;
      out.col[j] = 0.012;
      out.col[j + 1] = 0.011;
      out.col[j + 2] = 0.022;
    }
    if (d >= radius) continue;
    const t = 1 - d / radius;
    const push = depth * t * t;
    const crinkle = depth * 0.28 * t * wave(x, y, z);
    p[j] += dir.x * push + crinkle * 0.7;
    p[j + 1] += dir.y * push + crinkle * 0.5;
    p[j + 2] += dir.z * push + crinkle * 0.7;
  }
  // flat shading again from the bent triangles
  if (depth > 0) {
    out.nor = f.nor.slice();
    for (let j = 0; j < p.length; j += 9) {
      const ux = p[j + 3] - p[j];
      const uy = p[j + 4] - p[j + 1];
      const uz = p[j + 5] - p[j + 2];
      const vx = p[j + 6] - p[j];
      const vy = p[j + 7] - p[j + 1];
      const vz = p[j + 8] - p[j + 2];
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz);
      if (l < 1e-9) continue;
      nx /= l;
      ny /= l;
      nz /= l;
      // only where the metal actually moved (round parts keep their smooth normals)
      if (nx * f.nor[j] + ny * f.nor[j + 1] + nz * f.nor[j + 2] > 0.985) continue;
      for (let e = 0; e < 9; e += 3) {
        out.nor[j + e] = nx;
        out.nor[j + e + 1] = ny;
        out.nor[j + e + 2] = nz;
      }
    }
  }
  return out;
}

/** Moves pieces into another frame: v -> q * (v - origin). */
export function shift(f: Frag, origin: THREE.Vector3) {
  for (let i = 0; i < f.pos.length; i += 3) {
    f.pos[i] -= origin.x;
    f.pos[i + 1] -= origin.y;
    f.pos[i + 2] -= origin.z;
  }
  f.center.sub(origin);
}

/** One geometry out of several pieces. */
export function assemble(frags: Frag[]): THREE.BufferGeometry {
  const n = frags.reduce((s, f) => s + f.kind.length, 0);
  const pos = new Float32Array(n * 3);
  const nor = new Float32Array(n * 3);
  const col = new Float32Array(n * 3);
  const kind = new Float32Array(n);
  let o = 0;
  for (const f of frags) {
    pos.set(f.pos, o * 3);
    nor.set(f.nor, o * 3);
    col.set(f.col, o * 3);
    kind.set(f.kind, o);
    o += f.kind.length;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aKind', new THREE.BufferAttribute(kind, 1));
  g.computeBoundingSphere();
  return g;
}

