import * as THREE from 'three';
import { CAR_DIMS, GLASS, LAMP, MATTE, METAL, PAINT, TAIL, TRIM } from './Props';

/**
 * Vehicle models of the painterly look: five cars (parked and driving), a city bus
 * and a box truck (driving only). They face +z and stand on y = 0.
 *
 * Built triangle by triangle with flat normals, so the light bands break along the
 * creases. PAINT takes the instance colour, TRIM is the second colour derived from
 * it, TAIL glows brighter while a driving vehicle brakes (see propColor.ts).
 *
 * (Props.ts imports this file, so nothing here may read its values at load time.)
 */

export const BUS_DIMS = { L: 11.2, W: 2.5, H: 3.05 };
export const TRUCK_DIMS = { L: 7.4, W: 2.34, H: 3.15 };

type V = [number, number, number];

const DARK = 0x17171b;
const RUBBER = 0x0e0e0f;
const HUB = 0xb4b8bf;
const HEAD = 0xfff1dc;
const REAR = 0xb3121a;
const PLATE = 0xe9e6da;
const WHITE = 0xffffff;

/** Collects flat-shaded triangles; `out` is any direction on the outside of the face. */
class Builder {
  private pos: number[] = [];
  private nor: number[] = [];
  private col: number[] = [];
  private kinds: number[] = [];
  private c = new THREE.Color();

  tri(a: V, b: V, d: V, out: V, color: number, kind: number) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-7) return;
    const flip = nx * out[0] + ny * out[1] + nz * out[2] < 0;
    const k = (flip ? -1 : 1) / len;
    nx *= k;
    ny *= k;
    nz *= k;
    this.c.set(color);
    for (const p of flip ? [a, d, b] : [a, b, d]) {
      this.pos.push(p[0], p[1], p[2]);
      this.nor.push(nx, ny, nz);
      this.col.push(this.c.r, this.c.g, this.c.b);
      this.kinds.push(kind);
    }
  }

  quad(a: V, b: V, c: V, d: V, out: V, color: number, kind: number) {
    this.tri(a, b, c, out, color, kind);
    this.tri(a, c, d, out, color, kind);
  }

  /** a box; faces in `skip` (e.g. 'b' bottom, 'k' back) are left out where nobody can see them */
  box(w: number, h: number, d: number, x: number, y: number, z: number, color: number, kind: number, skip = '') {
    const x0 = x - w / 2, x1 = x + w / 2, y0 = y - h / 2, y1 = y + h / 2, z0 = z - d / 2, z1 = z + d / 2;
    if (!skip.includes('r')) this.quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1], [1, 0, 0], color, kind);
    if (!skip.includes('l')) this.quad([x0, y0, z0], [x0, y1, z0], [x0, y1, z1], [x0, y0, z1], [-1, 0, 0], color, kind);
    if (!skip.includes('t')) this.quad([x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1], [0, 1, 0], color, kind);
    if (!skip.includes('b')) this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0], color, kind);
    if (!skip.includes('f')) this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], color, kind);
    if (!skip.includes('k')) this.quad([x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [0, 0, -1], color, kind);
  }

  /** flat rectangle on a side of the vehicle (x = const), facing outward */
  side(x: number, z0: number, z1: number, y0: number, y1: number, color: number, kind: number) {
    this.quad([x, y0, z0], [x, y1, z0], [x, y1, z1], [x, y0, z1], [Math.sign(x), 0, 0], color, kind);
  }

  /** flat rectangle on the front (dir 1) or back (dir -1) */
  end(z: number, x: number, w: number, y: number, h: number, dir: number, color: number, kind: number) {
    this.quad([x - w / 2, y - h / 2, z], [x + w / 2, y - h / 2, z], [x + w / 2, y + h / 2, z], [x - w / 2, y + h / 2, z], [0, 0, dir], color, kind);
  }

  /** a wheel: tyre, rim, hub; `s` is the side (+-1), x the middle of the tyre */
  wheel(s: number, x: number, z: number, r: number, w: number, sides = 12) {
    const at = (a: number, rr: number, dx: number): V => [s * (x + dx), r + Math.sin(a) * rr, z + Math.cos(a) * rr];
    const out: V = [s, 0, 0];
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * Math.PI * 2;
      const b = ((i + 1) / sides) * Math.PI * 2;
      const m: V = [0, Math.sin((a + b) / 2), Math.cos((a + b) / 2)];
      this.quad(at(a, r, -w / 2), at(b, r, -w / 2), at(b, r, w / 2), at(a, r, w / 2), m, RUBBER, MATTE);
      // sidewall, then the rim set just inside it
      this.quad(at(a, r, w / 2), at(b, r, w / 2), at(b, r * 0.64, w / 2 + 0.008), at(a, r * 0.64, w / 2 + 0.008), out, RUBBER, MATTE);
      this.tri([s * (x + w / 2 + 0.008), r, z], at(a, r * 0.64, w / 2 + 0.008), at(b, r * 0.64, w / 2 + 0.008), out, i % 3 === 0 ? 0x4a4d55 : HUB, i % 3 === 0 ? MATTE : METAL);
    }
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const b = ((i + 1) / 6) * Math.PI * 2;
      this.tri([s * (x + w / 2 + 0.035), r, z], at(a, r * 0.2, w / 2 + 0.02), at(b, r * 0.2, w / 2 + 0.02), out, 0xd9dce2, METAL);
    }
  }

  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('aKind', new THREE.Float32BufferAttribute(this.kinds, 1));
    g.setIndex([...Array(this.kinds.length).keys()]);
    g.computeBoundingSphere();
    return g;
  }
}

/** A side profile point: z, y, and whether the surface from here to the next is underside. */
type P = [number, number, boolean?];

/** The wheel arch cut into a profile, from the back of the wheel to the front. */
function arch(z: number, r: number, R: number, y0: number, seg: number): P[] {
  const a0 = Math.asin((y0 - r) / R);
  const out: P[] = [];
  for (let i = 0; i <= seg; i++) {
    const a = Math.PI - a0 - ((Math.PI - 2 * a0) * i) / seg;
    out.push([z + Math.cos(a) * R, r + Math.sin(a) * R, true]);
  }
  return out;
}

/**
 * Extrudes a side profile (anticlockwise seen from +x, z to the left) into a body with
 * chamfered sides; hw(z) gives the half width, so noses and tails can narrow.
 */
function extrude(b: Builder, prof: P[], hw: (z: number) => number, bevel: number) {
  const n = prof.length;
  let area = 0;
  for (let i = 0; i < n; i++) {
    const [z0, y0] = prof[i];
    const [z1, y1] = prof[(i + 1) % n];
    area += z0 * y1 - z1 * y0;
  }
  const turn = area > 0 ? 1 : -1;
  // outward normal of the edge after point i
  const normals = prof.map(([z0, y0], i) => {
    const [z1, y1] = prof[(i + 1) % n];
    const l = Math.hypot(z1 - z0, y1 - y0) || 1;
    return [(turn * (y1 - y0)) / l, (-turn * (z1 - z0)) / l];
  });
  const inner = prof.map(([z, y], i) => {
    const a = normals[(i + n - 1) % n];
    const c = normals[i];
    const k = bevel / Math.max(0.6, 1 + a[0] * c[0] + a[1] * c[1]);
    return [z - (a[0] + c[0]) * k, y - (a[1] + c[1]) * k];
  });
  const contour = inner.map(([z, y]) => new THREE.Vector2(z, y));
  const caps = THREE.ShapeUtils.triangulateShape(contour, []);
  for (const s of [-1, 1]) {
    const side = (i: number): V => [s * hw(inner[i][0]), inner[i][1], inner[i][0]];
    const edge = (i: number): V => [s * (hw(prof[i][0]) - bevel), prof[i][1], prof[i][0]];
    for (const [i, j, k] of caps) b.tri(side(i), side(j), side(k), [s, 0, 0], WHITE, PAINT);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const [nz, ny] = normals[i];
      const under = prof[i][2];
      b.quad(side(i), side(j), edge(j), edge(i), [s, ny, nz], under ? DARK : WHITE, under ? MATTE : PAINT);
    }
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const [nz, ny] = normals[i];
    const under = prof[i][2];
    const w0 = hw(prof[i][0]) - bevel;
    const w1 = hw(prof[j][0]) - bevel;
    b.quad([-w0, prof[i][1], prof[i][0]], [w0, prof[i][1], prof[i][0]], [w1, prof[j][1], prof[j][0]], [-w1, prof[j][1], prof[j][0]], [0, ny, nz], under ? DARK : WHITE, under ? MATTE : PAINT);
  }
}

/** A dark lip round a wheel arch. */
function lip(b: Builder, x: number, z: number, r: number, R: number, y0: number) {
  const inner = arch(z, r, R - 0.01, y0, 9);
  const outer = arch(z, r, R + 0.07, y0, 9);
  for (const s of [-1, 1])
    for (let i = 0; i < 9; i++)
      b.quad([s * x, inner[i][1], inner[i][0]], [s * x, inner[i + 1][1], inner[i + 1][0]], [s * x, outer[i + 1][1], outer[i + 1][0]], [s * x, outer[i][1], outer[i][0]], [s, 0, 0], DARK, MATTE);
}

interface CarSpec {
  /** wheel radius */
  r: number;
  /** nose and tail height, belt line (under the windows) */
  nose: number;
  tail: number;
  belt: number;
  /** windscreen base and top, roof's back end, rear window base (z) */
  f0: number;
  f1: number;
  r1: number;
  r0: number;
  /** side windows, as fractions from the back to the front of the cabin */
  win: [number, number][];
}

const SPECS: CarSpec[] = [
  // sedan: long boot, low and raked
  { r: 0.34, nose: 0.74, tail: 0.92, belt: 0.95, f0: 0.95, f1: 0.2, r1: -0.82, r0: -1.45, win: [[0.09, 0.47], [0.53, 0.93]] },
  // SUV: tall, upright tail
  { r: 0.41, nose: 0.98, tail: 1.14, belt: 1.17, f0: 1.05, f1: 0.45, r1: -2.02, r0: -2.3, win: [[0.05, 0.27], [0.31, 0.63], [0.67, 0.95]] },
  // hatchback: short, sloping rear door
  { r: 0.32, nose: 0.74, tail: 0.94, belt: 0.95, f0: 0.85, f1: 0.1, r1: -1.22, r0: -1.86, win: [[0.1, 0.48], [0.54, 0.93]] },
  // van: one tall box, windows only at the cab
  { r: 0.37, nose: 0.96, tail: 1.1, belt: 1.18, f0: 2.05, f1: 1.42, r1: -2.48, r0: -2.54, win: [[0.74, 0.95]] },
  // taxi: a sedan with a sign
  { r: 0.34, nose: 0.74, tail: 0.92, belt: 0.95, f0: 0.95, f1: 0.2, r1: -0.82, r0: -1.45, win: [[0.09, 0.47], [0.53, 0.93]] },
];

function carFar(v: number, beam: number) {
  const S = SPECS[v];
  const { L, W, H } = CAR_DIMS[v];
  const roof = v === 4 ? 1.43 : H;
  const b = new Builder();
  b.box(W, S.belt - 0.26, L, 0, (S.belt + 0.26) / 2, 0, WHITE, PAINT, 'b');
  const w = W / 2 - 0.1;
  const t = w * 0.85;
  b.quad([-w, S.belt, S.f0], [w, S.belt, S.f0], [t, roof, S.f1], [-t, roof, S.f1], [0, 1, 1], DARK, GLASS);
  b.quad([-w, S.belt, S.r0], [w, S.belt, S.r0], [t, roof, S.r1], [-t, roof, S.r1], [0, 1, -1], DARK, GLASS);
  b.quad([-t, roof, S.r1], [t, roof, S.r1], [t, roof, S.f1], [-t, roof, S.f1], [0, 1, 0], WHITE, TRIM);
  for (const s of [-1, 1]) {
    b.quad([s * w, S.belt, S.r0], [s * t, roof, S.r1], [s * t, roof, S.f1], [s * w, S.belt, S.f0], [s, 0, 0], v === 3 ? WHITE : DARK, v === 3 ? PAINT : GLASS);
    for (const z of [L / 2 - 0.85, -L / 2 + 0.85]) b.side(s * (W / 2 + 0.01), z - S.r, z + S.r, 0, S.r * 1.8, RUBBER, MATTE);
    b.end(L / 2 + 0.01, s * (W / 2 - 0.34), 0.38, S.nose - 0.16, 0.13, 1, HEAD, beam);
    b.end(-L / 2 - 0.01, s * (W / 2 - 0.3), 0.36, S.tail - 0.18, 0.15, -1, REAR, TAIL);
  }
  if (v === 4) b.box(0.62, 0.17, 0.26, 0, roof + 0.11, (S.f1 + S.r1) / 2, 0xfff3c4, LAMP, 'b');
  return b.geometry();
}

/** Where a vehicle's wheels are (types as in Traffic.ts: 5 cars, bus, truck). */
export function wheelsOf(type: number) {
  if (type === 5) return { x: BUS_DIMS.W / 2 - 0.18, r: 0.48, w: 0.32, z: [BUS_DIMS.L / 2 - 2.1, -BUS_DIMS.L / 2 + 2.6] };
  if (type === 6) return { x: TRUCK_DIMS.W / 2 - 0.2, r: 0.46, w: 0.32, z: [TRUCK_DIMS.L / 2 - 1.15, -TRUCK_DIMS.L / 2 + 1.7] };
  const { L, W } = CAR_DIMS[type];
  const r = SPECS[type].r;
  return { x: W / 2 - 0.14, r, w: 0.24, z: [L / 2 - r - 0.46, -L / 2 + r + (type === 3 ? 0.6 : 0.44)] };
}

/** A car, models 0..4 as in CAR_DIMS; low: the far version; driving: headlights on. */
export function paintedCar(v: number, low: boolean, driving = false) {
  if (low) return carFar(v, driving ? LAMP : METAL);
  const beam = driving ? LAMP : METAL; // parked cars have their headlights off
  const S = SPECS[v];
  const { L, W, H } = CAR_DIMS[v];
  const roof = v === 4 ? 1.43 : H - 0.035;
  const van = v === 3;
  const b = new Builder();
  const y0 = 0.27;
  const R = S.r + 0.075;
  const za = L / 2 - S.r - 0.46; // front axle
  const zb = -L / 2 + S.r + (van ? 0.6 : 0.44);
  const half = W / 2;
  const hw = (z: number) => {
    const t = Math.max(0, (Math.abs(z) - (L / 2 - 0.62)) / 0.62);
    return half * (1 - (z > 0 ? 0.12 : 0.07) * t * t);
  };

  const prof: P[] = [
    [-L / 2 + 0.16, y0 + 0.03, true],
    ...arch(zb, S.r, R, y0, 9),
    ...arch(za, S.r, R, y0, 9),
    [L / 2 - 0.14, y0 + 0.03],
    [L / 2, y0 + 0.2],
    [L / 2, S.nose - 0.14],
    [L / 2 - 0.13, S.nose],
    [S.f0 + 0.04, S.belt],
    [S.r0 - 0.04, S.belt],
    [-L / 2 + 0.1, S.tail],
    [-L / 2, S.tail - 0.12],
    [-L / 2, y0 + 0.24],
  ];
  // the last point of each arch leads on to the sill, which is also underside
  extrude(b, prof, hw, 0.07);

  // cabin: painted shell, glass laid just outside it, so the frame reads as pillars
  const wb = half - 0.09;
  const wt = wb * (van ? 0.92 : 0.82);
  const lerp = THREE.MathUtils.lerp;
  const front = (s: number, k: number, off = 0): V => [s * lerp(wb, wt, k), lerp(S.belt, roof, k), lerp(S.f0, S.f1, k) + off];
  const back = (s: number, k: number, off = 0): V => [s * lerp(wb, wt, k), lerp(S.belt, roof, k), lerp(S.r0, S.r1, k) - off];
  b.quad(front(-1, 0), front(1, 0), front(1, 1), front(-1, 1), [0, 0.5, 1], WHITE, PAINT);
  b.quad(front(-0.92, 0.07, 0.022), front(0.92, 0.07, 0.022), front(0.92, 0.9, 0.022), front(-0.92, 0.9, 0.022), [0, 0.5, 1], DARK, GLASS);
  b.quad(back(-1, 0), back(1, 0), back(1, 1), back(-1, 1), [0, 0.5, -1], WHITE, PAINT);
  if (!van) b.quad(back(-0.9, 0.1, 0.022), back(0.9, 0.1, 0.022), back(0.9, 0.87, 0.022), back(-0.9, 0.87, 0.022), [0, 0.5, -1], DARK, GLASS);
  else {
    // rear doors: two small windows and the split between them
    for (const s of [-1, 1]) b.quad(back(s * 0.1, 0.52, 0.022), back(s * 0.82, 0.52, 0.022), back(s * 0.82, 0.86, 0.022), back(s * 0.1, 0.86, 0.022), [0, 0, -1], DARK, GLASS);
    b.quad(back(-0.015, 0, 0.024), back(0.015, 0, 0.024), back(0.015, 0.96, 0.024), back(-0.015, 0.96, 0.024), [0, 0, -1], DARK, MATTE);
  }
  for (const s of [-1, 1]) {
    b.quad(back(s, 0), front(s, 0), front(s, 1), back(s, 1), [s, 0.2, 0], WHITE, PAINT);
    // u: 0 at the back of the cabin, 1 at the front; k: up
    const at = (u: number, k: number, off = 0.022): V => [s * (lerp(wb, wt, k) + off), lerp(S.belt, roof, k), lerp(lerp(S.r0, S.r1, k), lerp(S.f0, S.f1, k), u)];
    for (const [u0, u1] of S.win) b.quad(at(u0, 0.1), at(u1, 0.1), at(u1, 0.86), at(u0, 0.86), [s, 0.2, 0], DARK, GLASS);
    // chrome along the foot of the windows
    if (!van) b.quad(at(0.04, 0.02, 0.026), at(0.97, 0.02, 0.026), at(0.97, 0.08, 0.026), at(0.04, 0.08, 0.026), [s, 0.2, 0], HUB, METAL);
  }
  // roof, with a chamfered edge
  const rz0 = S.r1 + 0.09;
  const rz1 = S.f1 - 0.09;
  const t = wt - 0.09;
  const top = roof + 0.035;
  b.quad([-t, top, rz0], [t, top, rz0], [t, top, rz1], [-t, top, rz1], [0, 1, 0], WHITE, TRIM);
  for (const s of [-1, 1]) b.quad([s * wt, roof, S.r1], [s * t, top, rz0], [s * t, top, rz1], [s * wt, roof, S.f1], [s, 1, 0], WHITE, TRIM);
  b.quad([-wt, roof, S.f1], [wt, roof, S.f1], [t, top, rz1], [-t, top, rz1], [0, 1, 1], WHITE, TRIM);
  b.quad([-wt, roof, S.r1], [wt, roof, S.r1], [t, top, rz0], [-t, top, rz0], [0, 1, -1], WHITE, TRIM);

  // wheels and arches
  for (const s of [-1, 1]) for (const z of [za, zb]) b.wheel(s, half - 0.14, z, S.r, 0.24, 16);
  lip(b, half + 0.006, za, S.r, R, y0);
  lip(b, half + 0.006, zb, S.r, R, y0);

  // sides: sill cladding in the second colour, door seams and handles
  for (const s of [-1, 1]) {
    b.box(0.05, 0.17, za - zb - 2 * R - 0.06, s * (half - 0.005), y0 + 0.11, (za + zb) / 2, WHITE, TRIM, s > 0 ? 'l' : 'r');
    const x = s * (half + 0.004);
    const doors = van ? [1.95, 0.85, -0.45] : [S.f0 - 0.02, lerp(S.r0, S.f0, 0.48), S.r0 + 0.3];
    for (const z of doors) b.side(x, z - 0.012, z + 0.012, y0 + 0.24, S.belt - 0.08, DARK, MATTE);
    for (const z of doors.slice(1)) b.side(x + s * 0.004, z + 0.08, z + 0.26, S.belt - 0.19, S.belt - 0.14, HUB, METAL);
    // wing mirrors: stalk, shell, glass
    b.box(0.14, 0.04, 0.07, s * (wb + 0.09), S.belt + 0.07, S.f0 - 0.14, DARK, MATTE);
    b.box(0.13, 0.13, 0.2, s * (wb + 0.21), S.belt + 0.13, S.f0 - 0.15, WHITE, TRIM, 'k');
    b.end(S.f0 - 0.25, s * (wb + 0.21), 0.13, S.belt + 0.13, 0.13, -1, DARK, GLASS);
  }

  // nose and tail
  const nw = hw(L / 2);
  const tw = hw(-L / 2);
  for (const s of [-1, 1]) {
    b.box(0.42, 0.14, 0.06, s * (nw - 0.29), S.nose - 0.19, L / 2 - 0.005, HEAD, beam, 'k');
    b.box(0.46, 0.03, 0.07, s * (nw - 0.29), S.nose - 0.1, L / 2 - 0.005, HUB, METAL, 'k');
    b.box(van ? 0.17 : 0.4, van ? 0.46 : 0.16, 0.06, s * (tw - (van ? 0.17 : 0.28)), van ? 1.0 : S.tail - 0.2, -L / 2 + 0.005, REAR, TAIL, 'f');
  }
  // amber indicators, fog lamps, exhaust
  for (const s of [-1, 1]) {
    b.box(0.09, 0.09, 0.05, s * (nw - 0.05), S.nose - 0.19, L / 2 - 0.02, 0xe8962e, MATTE, 'k');
    b.box(0.14, 0.06, 0.04, s * (nw - 0.24), y0 + 0.17, L / 2 + 0.02, HUB, METAL, 'k');
    b.box(0.09, 0.07, 0.05, s * (tw - 0.12), S.tail - 0.32, -L / 2 + 0.005, 0xe9ecf2, MATTE, 'f');
  }
  b.box(0.13, 0.09, 0.18, -half * 0.55, y0 + 0.06, -L / 2 + 0.08, HUB, METAL, 'f');
  // a raised panel down the bonnet, and the wipers lying at the foot of the screen
  const hood = (x: number, z: number): V => [x, lerp(S.nose, S.belt, (L / 2 - 0.13 - z) / (L / 2 - 0.13 - S.f0 - 0.04)) + 0.022, z];
  const z0 = S.f0 + 0.14;
  const z1 = L / 2 - 0.26;
  if (z1 > z0 + 0.2) {
    b.quad(hood(-half * 0.5, z0), hood(half * 0.5, z0), hood(half * 0.38, z1), hood(-half * 0.38, z1), [0, 1, 0], WHITE, PAINT);
    for (const s of [-1, 1])
      b.quad(hood(s * half * 0.5, z0), hood(s * half * 0.38, z1), [s * (half * 0.38 + 0.05), hood(0, z1)[1] - 0.03, z1], [s * (half * 0.5 + 0.05), hood(0, z0)[1] - 0.03, z0], [s, 1, 0], WHITE, PAINT);
  }
  for (const x of [-0.45, 0.12]) b.quad(front(x, 0.09, 0.034), front(x + 0.42, 0.13, 0.034), front(x + 0.42, 0.16, 0.034), front(x, 0.12, 0.034), [0, 0.5, 1], DARK, MATTE);
  // grille with two bright bars
  b.end(L / 2 + 0.006, 0, nw * 0.72, S.nose - 0.22, 0.17, 1, DARK, MATTE);
  for (const dy of [-0.19, -0.25]) b.end(L / 2 + 0.012, 0, nw * 0.6, S.nose + dy, 0.022, 1, HUB, METAL);
  // bumpers
  b.box(nw * 1.96, 0.17, 0.17, 0, y0 + 0.17, L / 2 - 0.07, DARK, MATTE, 'k');
  b.box(tw * 1.96, 0.17, 0.17, 0, y0 + 0.19, -L / 2 + 0.07, DARK, MATTE, 'f');
  // number plates: a pale card with a few dark strokes, no real format
  const plates: [number, number, number][] = [
    [L / 2 + 0.022, y0 + 0.18, 1],
    [-L / 2 - 0.022, van ? y0 + 0.36 : S.tail - 0.22, -1],
  ];
  for (const [z, y, dir] of plates) {
    b.end(z, 0, 0.5, y, 0.14, dir, PLATE, MATTE);
    for (const [x, w] of [[-0.17, 0.06], [-0.07, 0.08], [0.05, 0.04], [0.15, 0.09]]) b.end(z + dir * 0.004, x, w, y, 0.07, dir, DARK, MATTE);
  }

  if (v === 1) {
    // roof rails and a spoiler over the back window
    for (const s of [-1, 1]) {
      b.box(0.06, 0.05, S.f1 - S.r1 - 0.5, s * (t - 0.04), H + 0.035, (S.f1 + S.r1) / 2, DARK, METAL);
      for (const z of [S.r1 + 0.35, S.f1 - 0.35]) b.box(0.07, 0.05, 0.1, s * (t - 0.04), H, z, DARK, METAL, 'tb');
    }
    b.box(wt * 1.7, 0.05, 0.22, 0, roof - 0.01, S.r1 - 0.1, WHITE, TRIM, 'f');
  }
  if (v === 4) {
    // taxi: lit sign and a chequer stripe along the doors
    const z = (S.f1 + S.r1) / 2;
    b.box(0.62, 0.15, 0.24, 0, top + 0.09, z, 0xfff3c4, LAMP, 'b');
    b.box(0.68, 0.03, 0.28, 0, top + 0.012, z, DARK, MATTE, 'b');
    for (const s of [-1, 1])
      for (let i = 0; i < 16; i++) {
        const z0 = -1.04 + i * 0.13;
        if (z0 > za - R - 0.14 || z0 < zb + R) continue;
        const y = i % 2 ? 0.62 : 0.69;
        b.side(s * (half + 0.009), z0, z0 + 0.13, y, y + 0.07, DARK, MATTE);
      }
  }
  return b.geometry();
}

/** City bus: painted skirt, a long window band, doors on the kerb side (-x, facing +z). */
export function busGeometry(low: boolean) {
  const { L, W, H } = BUS_DIMS;
  const b = new Builder();
  const half = W / 2;
  const r = 0.48;
  const za = L / 2 - 2.1;
  const zb = -L / 2 + 2.6;
  const top = H - 0.14;
  if (low) {
    b.box(W, top - 0.35, L, 0, (top + 0.35) / 2, 0, WHITE, PAINT, 'b');
    b.box(W * 0.9, 0.14, L * 0.92, 0, H - 0.07, 0, WHITE, TRIM, 'b');
    for (const s of [-1, 1]) {
      b.side(s * (half + 0.01), -L / 2 + 0.3, L / 2 - 0.3, 1.35, 2.4, DARK, GLASS);
      for (const z of [za, zb]) b.side(s * (half + 0.012), z - r, z + r, 0, r * 1.9, RUBBER, MATTE);
      b.end(L / 2 + 0.01, s * 0.85, 0.36, 0.72, 0.16, 1, HEAD, LAMP);
      b.end(-L / 2 - 0.01, s * 0.98, 0.24, 1.0, 0.34, -1, REAR, TAIL);
    }
    b.end(L / 2 + 0.01, 0, W * 0.9, 1.85, 1.25, 1, DARK, GLASS);
    b.end(-L / 2 - 0.01, 0, W * 0.8, 2.05, 0.7, -1, DARK, GLASS);
    return b.geometry();
  }
  const y0 = 0.34;
  const R = r + 0.09;
  const hw = (z: number) => half - Math.max(0, (Math.abs(z) - (L / 2 - 0.4)) / 0.4) * 0.09;
  extrude(b, [
    [-L / 2 + 0.14, y0, true],
    ...arch(zb, r, R, y0, 8),
    ...arch(za, r, R, y0, 8),
    [L / 2 - 0.12, y0],
    [L / 2, y0 + 0.2],
    [L / 2 - 0.06, top - 0.3],
    [L / 2 - 0.34, top],
    [-L / 2 + 0.2, top],
    [-L / 2, top - 0.22],
    [-L / 2, y0 + 0.2],
  ], hw, 0.09);
  // roof pod and hatch in the second colour
  b.box(W * 0.7, 0.14, L * 0.42, 0, top + 0.07, -1.6, WHITE, TRIM, 'b');
  b.box(W * 0.6, 0.09, 1.6, 0, top + 0.045, 2.4, WHITE, TRIM, 'b');
  for (const s of [-1, 1]) {
    const x = s * (half + 0.012);
    // window band with slim pillars, and the stripe under it
    b.side(x, -L / 2 + 0.24, L / 2 - 0.22, 1.27, 2.47, DARK, MATTE);
    for (let z = -L / 2 + 0.34; z < L / 2 - 1.4; z += 1.32) b.side(x + s * 0.008, z, z + 1.22, 1.36, 2.4, DARK, GLASS);
    b.side(x + s * 0.008, L / 2 - 1.3, L / 2 - 0.3, 1.36, 2.4, DARK, GLASS);
    b.side(x, -L / 2 + 0.12, L / 2 - 0.12, 1.06, 1.22, WHITE, TRIM);
    b.side(x, -L / 2 + 0.12, L / 2 - 0.12, 2.56, 2.66, WHITE, TRIM);
    for (const z of [za, zb]) b.wheel(s, half - 0.18, z, r, 0.32, 14);
  }
  lip(b, half + 0.014, za, r, R, y0);
  lip(b, half + 0.014, zb, r, R, y0);
  // two folding doors, kerb side
  for (const z of [L / 2 - 0.95, -0.55]) {
    b.side(-half - 0.028, z - 0.62, z + 0.62, 0.42, 2.45, 0x8d9096, METAL);
    for (const [z0, z1] of [[-0.56, -0.03], [0.03, 0.56]]) b.side(-half - 0.036, z + z0, z + z1, 0.55, 2.35, DARK, GLASS);
  }
  // front: tall windscreen, lit route board, lamps, mirrors
  b.quad([-1.13, 1.12, L / 2 + 0.012], [1.13, 1.12, L / 2 + 0.012], [1.11, 2.42, L / 2 - 0.035], [-1.11, 2.42, L / 2 - 0.035], [0, 0, 1], DARK, GLASS);
  b.end(L / 2 + 0.016, 0, 0.04, 1.75, 1.3, 1, DARK, MATTE);
  b.box(1.5, 0.24, 0.08, 0, 2.6, L / 2 - 0.07, DARK, MATTE, 'k');
  for (const [x, w] of [[-0.5, 0.2], [-0.2, 0.3], [0.14, 0.24], [0.45, 0.26]]) b.end(L / 2 - 0.025, x, w, 2.6, 0.11, 1, 0xffc45a, LAMP);
  for (const s of [-1, 1]) {
    b.box(0.4, 0.17, 0.06, s * 0.84, 0.74, L / 2 - 0.005, HEAD, LAMP, 'k');
    b.box(0.26, 0.4, 0.06, s * 0.96, 1.02, -L / 2 + 0.005, REAR, TAIL, 'f');
    b.box(0.3, 0.05, 0.05, s * (half + 0.06), 2.5, L / 2 - 0.2, DARK, MATTE);
    b.box(0.09, 0.42, 0.16, s * (half + 0.2), 2.28, L / 2 - 0.16, DARK, MATTE);
  }
  b.box(W * 0.96, 0.24, 0.16, 0, 0.45, L / 2 - 0.06, DARK, MATTE, 'k');
  b.box(W * 0.96, 0.24, 0.16, 0, 0.48, -L / 2 + 0.06, DARK, MATTE, 'f');
  b.end(-L / 2 - 0.012, 0, 2.0, 2.05, 0.7, -1, DARK, GLASS);
  for (let i = 0; i < 4; i++) b.end(-L / 2 - 0.012, 0, 1.3, 0.8 + i * 0.13, 0.05, -1, DARK, MATTE);
  b.end(L / 2 + 0.03, 0, 0.5, 0.47, 0.14, 1, PLATE, MATTE);
  b.end(-L / 2 - 0.03, 0, 0.5, 1.45, 0.15, -1, PLATE, MATTE);
  return b.geometry();
}

/** Box truck: painted cab, cargo box in the second colour on a dark chassis. */
export function truckGeometry(low: boolean) {
  const { L, W, H } = TRUCK_DIMS;
  const b = new Builder();
  const half = W / 2;
  const r = 0.46;
  const za = L / 2 - 1.15;
  const zb = -L / 2 + 1.7;
  const cab = L / 2 - 2.05; // back of the cab
  const boxLen = cab - 0.12 + L / 2;
  const boxZ = -L / 2 + boxLen / 2;
  const cw = half - 0.09; // the cab is a little narrower than the cargo box
  b.box(W, H - 1.02, boxLen, 0, (H + 1.02) / 2, boxZ, WHITE, TRIM, low ? 'b' : '');
  if (low) {
    b.box(cw * 2, 1.85, L / 2 - cab, 0, 1.4, (L / 2 + cab) / 2, WHITE, PAINT, 'b');
    b.end(L / 2 + 0.01, 0, cw * 1.8, 1.92, 0.66, 1, DARK, GLASS);
    for (const s of [-1, 1]) {
      for (const z of [za, zb]) b.side(s * (half + 0.01), z - r, z + r, 0, r * 1.9, RUBBER, MATTE);
      b.end(L / 2 + 0.012, s * 0.7, 0.34, 0.86, 0.15, 1, HEAD, LAMP);
      b.end(-L / 2 - 0.01, s * 0.9, 0.3, 0.84, 0.18, -1, REAR, TAIL);
    }
    return b.geometry();
  }
  extrude(b, [
    [cab, 0.5, true],
    ...arch(za, r, r + 0.09, 0.5, 8),
    [L / 2 - 0.1, 0.5],
    [L / 2, 0.66],
    [L / 2, 1.5],
    [L / 2 - 0.34, 2.33],
    [L / 2 - 0.56, 2.42],
    [cab, 2.42],
  ], () => cw, 0.08);
  lip(b, cw + 0.008, za, r, r + 0.09, 0.5);
  // windscreen and door windows
  b.quad([-cw + 0.12, 1.57, L / 2 - 0.012], [cw - 0.12, 1.57, L / 2 - 0.012], [cw - 0.14, 2.28, L / 2 - 0.3], [-cw + 0.14, 2.28, L / 2 - 0.3], [0, 0.4, 1], DARK, GLASS);
  for (const s of [-1, 1]) {
    const x = s * (cw + 0.012);
    b.quad([x, 1.55, cab + 0.55], [x, 1.55, L / 2 - 0.14], [x, 2.24, L / 2 - 0.4], [x, 2.24, cab + 0.55], [s, 0, 0], DARK, GLASS);
    b.side(x, cab + 0.42, cab + 0.445, 0.75, 2.3, DARK, MATTE);
    b.side(x + s * 0.004, cab + 0.55, cab + 0.75, 1.34, 1.4, HUB, METAL);
    b.box(0.2, 0.05, 0.05, s * (cw + 0.1), 1.68, L / 2 - 0.2, DARK, MATTE);
    b.box(0.09, 0.36, 0.14, s * (cw + 0.22), 1.8, L / 2 - 0.2, DARK, MATTE);
    b.box(0.36, 0.15, 0.06, s * (cw - 0.28), 0.9, L / 2 - 0.005, HEAD, LAMP, 'k');
    // the cargo box: a painted band, ribs, and a small marker light high at the back
    b.side(s * (half + 0.008), -L / 2 + 0.1, cab - 0.22, 1.45, 1.78, WHITE, PAINT);
    for (let z = -L / 2 + 0.7; z < cab - 0.4; z += 0.72) b.side(s * (half + 0.014), z, z + 0.04, 1.08, H - 0.08, 0x8d8798, MATTE);
    for (const z of [za, zb]) b.wheel(s, half - 0.2, z, r, 0.32);
    // chassis rail, side guard and mud flap
    b.box(0.12, 0.34, boxLen - 0.3, s * 0.55, 0.86, boxZ, DARK, MATTE);
    b.box(0.05, 0.1, za - zb - 1.3, s * (half - 0.05), 0.6, (za + zb) / 2, HUB, METAL);
    b.box(0.34, 0.5, 0.05, s * (half - 0.2), 0.55, zb - r - 0.14, DARK, MATTE);
    b.box(0.32, 0.18, 0.08, s * (half - 0.26), 0.86, -L / 2 + 0.04, REAR, TAIL, 'f');
  }
  // rear doors and bumper
  b.end(-L / 2 - 0.008, 0, 0.04, (H + 1.02) / 2, H - 1.16, -1, DARK, MATTE);
  for (const x of [-0.14, 0.14]) b.end(-L / 2 - 0.012, x, 0.04, 2.0, 1.5, -1, HUB, METAL);
  b.box(W * 0.94, 0.12, 0.14, 0, 0.56, -L / 2 + 0.07, DARK, MATTE);
  b.box(cw * 1.98, 0.28, 0.18, 0, 0.6, L / 2 - 0.06, DARK, MATTE, 'k');
  b.end(L / 2 + 0.008, 0, 1.1, 1.14, 0.42, 1, DARK, MATTE);
  for (let i = 0; i < 3; i++) b.end(L / 2 + 0.014, 0, 1.0, 1.02 + i * 0.12, 0.035, 1, HUB, METAL);
  b.end(L / 2 + 0.04, 0, 0.5, 0.6, 0.14, 1, PLATE, MATTE);
  b.end(-L / 2 - 0.02, 0, 0.5, 0.86, 0.15, -1, PLATE, MATTE);
  return b.geometry();
}
