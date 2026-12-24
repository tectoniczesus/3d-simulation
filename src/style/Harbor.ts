import * as THREE from 'three';
import { WATER_Y } from '../world/Collision';
import { BEACON, box, cyl, GLASS, LAMP, MATTE, merge, METAL, NEON, PAINT, part, type PropMaterials } from '../world/Props';
import { rnd } from './districts';
import { PAL } from './palette';

/**
 * Life on the sea around the city: sailing and motor boats, ferries, tugs, container
 * ships, channel buoys, a dock with its cranes off the west shore, and gulls.
 *
 * Every boat runs round a closed loop worked out from the time alone, so nothing is
 * stored or saved. Boats that share a loop share a speed, and loops never cross, so
 * they can't collide. Nothing here is solid.
 */

// ------------------------------------------------------------------ where things go
/*
 * Each side of the island has its own frame: `out` metres from the middle of the city
 * towards the sea, `along` metres down the shore. 0 = east, 1 = south (the bridge),
 * 2 = west (the sunset side, with the dock), 3 = north.
 */
const sideX = (side: number, out: number, along: number) => (side === 0 ? out : side === 1 ? -along : side === 2 ? -out : along);
const sideZ = (side: number, out: number, along: number) => (side === 0 ? along : side === 1 ? out : side === 2 ? -along : -out);

export type BoatKind = 'sail' | 'motor' | 'ferry' | 'tug' | 'cargo';
/** half length and half beam of each kind (for keeping apart, and for wakes) */
export const BOAT_SIZE: Record<BoatKind, { hl: number; hw: number }> = {
  sail: { hl: 9, hw: 2.5 },
  motor: { hl: 5.5, hw: 1.9 },
  ferry: { hl: 23, hw: 6.2 },
  tug: { hl: 10, hw: 4.2 },
  cargo: { hl: 66, hw: 10.5 },
};

/** a rounded rectangle in a side's frame; `out` is measured from the sea wall */
interface Loop {
  side: number;
  a0: number;
  a1: number;
  o0: number;
  o1: number;
}
export interface Boat {
  kind: BoatKind;
  /** null: tied up (at x, z, yaw) */
  loop: Loop | null;
  /** share of the way round at t = 0 */
  phase: number;
  speed: number;
  variant: number;
  x: number;
  z: number;
  yaw: number;
}
export interface Pose {
  x: number;
  z: number;
  yaw: number;
}

export function harborFleet(landHalf: number): Boat[] {
  const fleet: Boat[] = [];
  const add = (kind: BoatKind, side: number, a0: number, a1: number, o0: number, o1: number, n: number, speed: number, first = 0) => {
    const loop = { side, a0, a1, o0: landHalf + o0, o1: landHalf + o1 };
    for (let i = 0; i < n; i++) fleet.push({ kind, loop, phase: (first + i / n) % 1, speed, variant: fleet.length, x: 0, z: 0, yaw: 0 });
  };
  // west: working boats by the dock, sails beyond, a container ship far out
  add('motor', 2, -330, 330, 135, 215, 3, 11, 0.04);
  add('tug', 2, -720, -390, 135, 195, 1, 5);
  add('tug', 2, 390, 640, 135, 195, 1, 4.5, 0.6);
  add('sail', 2, -760, 760, 265, 470, 9, 3.6, 0.02);
  add('cargo', 2, -780, 780, 590, 780, 1, 6, 0.93);
  // south: the ferry one side of the bridge, a regatta the other
  add('ferry', 1, 100, 640, 160, 370, 2, 6.5, 0.08);
  add('sail', 1, -700, -100, 160, 470, 6, 3.8, 0.05);
  add('sail', 1, 110, 780, 500, 740, 4, 3.4, 0.1);
  add('cargo', 1, -820, -110, 580, 800, 1, 5.5, 0.3);
  // east, past the lighthouse
  add('sail', 0, -700, 700, 150, 410, 7, 4, 0.03);
  add('tug', 0, -620, 620, 480, 560, 2, 5);
  // north
  add('motor', 3, -620, 620, 140, 230, 4, 10, 0.1);
  add('ferry', 3, -520, 520, 290, 430, 1, 7, 0.4);
  add('sail', 3, -760, 760, 490, 720, 5, 3.5, 0.2);
  // a container ship tied up under the cranes
  fleet.push({ kind: 'cargo', loop: null, phase: 0, speed: 0, variant: fleet.length, x: -(landHalf + DOCK.ship), z: -8, yaw: 0 });
  return fleet;
}

/** how far round its loop a boat is, in metres, and the loop's length */
function loopLength(l: Loop) {
  const r = Math.min(l.a1 - l.a0, l.o1 - l.o0) / 2;
  return 2 * (l.a1 - l.a0 - 2 * r) + 2 * (l.o1 - l.o0 - 2 * r) + 2 * Math.PI * r;
}
/** the point s metres round a loop, and the way it heads there */
function loopPoint(l: Loop, s: number, out: Pose) {
  const r = Math.min(l.a1 - l.a0, l.o1 - l.o0) / 2;
  const w = l.a1 - l.a0 - 2 * r;
  const h = l.o1 - l.o0 - 2 * r;
  const q = (Math.PI / 2) * r;
  let u = ((s % (2 * w + 2 * h + 4 * q)) + 2 * w + 2 * h + 4 * q) % (2 * w + 2 * h + 4 * q);
  // four straights and four quarter turns, starting along the inshore side
  let a = 0, o = 0, h0 = 0; // h0: heading, 0 = +along, turning towards +out
  const turn = (ca: number, co: number, from: number) => {
    const t = from + u / r;
    a = ca + Math.sin(t) * r;
    o = co - Math.cos(t) * r;
    h0 = t;
  };
  if (u < w) (a = l.a0 + r + u), (o = l.o0), (h0 = 0);
  else if ((u -= w) < q) turn(l.a1 - r, l.o0 + r, 0);
  else if ((u -= q) < h) (a = l.a1), (o = l.o0 + r + u), (h0 = Math.PI / 2);
  else if ((u -= h) < q) turn(l.a1 - r, l.o1 - r, Math.PI / 2);
  else if ((u -= q) < w) (a = l.a1 - r - u), (o = l.o1), (h0 = Math.PI);
  else if ((u -= w) < q) turn(l.a0 + r, l.o1 - r, Math.PI);
  else if ((u -= q) < h) (a = l.a0), (o = l.o1 - r - u), (h0 = Math.PI * 1.5);
  else (u -= h), turn(l.a0 + r, l.o0 + r, Math.PI * 1.5);
  const da = Math.cos(h0);
  const dout = Math.sin(h0);
  out.x = sideX(l.side, o, a);
  out.z = sideZ(l.side, o, a);
  out.yaw = Math.atan2(sideX(l.side, dout, da), sideZ(l.side, dout, da));
  return out;
}

/** Where a boat is at time t; `back`: that many metres behind it on its course. */
export function boatPose(b: Boat, t: number, out: Pose, back = 0): Pose {
  if (!b.loop) {
    out.x = b.x;
    out.z = b.z;
    out.yaw = b.yaw;
    return out;
  }
  return loopPoint(b.loop, b.phase * loopLength(b.loop) + b.speed * t - back, out);
}

/** The dock, in metres off the west sea wall: the quay's near and far edge, the moored ship. */
export const DOCK = { near: 30, far: 80, half: 235, ship: 97, deck: 1.2, cranes: [-48, 4, 56, 165] };

/** channel buoys: x, z and whether the red (or green) one */
export function buoySpots(landHalf: number) {
  const out: { x: number; z: number; red: boolean }[] = [];
  const add = (side: number, o: number, a: number, red: boolean) => out.push({ x: sideX(side, landHalf + o, a), z: sideZ(side, landHalf + o, a), red });
  for (let a = -300; a <= 300; a += 100) {
    add(2, 122, a, false);
    add(2, 240, a, true);
  }
  for (let a = -450; a <= 450; a += 150) {
    if (Math.abs(a) > 80) add(1, 134, a, a > 0);
    add(0, 128, a + 40, a % 300 === 0);
    add(3, 255, a, a % 300 !== 0);
  }
  return out;
}

// ------------------------------------------------------------------ building the shapes
/** a flat-shaded solid from triangles, each turned to face away from `mid` */
function solid(tris: number[][][], mid: number[], color: number, kind: number) {
  const pos: number[] = [];
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3(), m = new THREE.Vector3(...(mid as [number, number, number]));
  for (const [p, q, r] of tris) {
    a.fromArray(p);
    b.fromArray(q);
    c.fromArray(r);
    n.subVectors(b, a).cross(c.clone().sub(a));
    const away = a.clone().add(b).add(c).divideScalar(3).sub(m);
    pos.push(...p, ...(n.dot(away) < 0 ? [...r, ...q] : [...q, ...r]));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  g.setIndex([...Array(pos.length / 3).keys()]); // (indexed, so part() keeps these normals)
  return part(g, color, kind);
}

/** A hull: flat stern, pointed bow (+z), sides leaning in toward the water. */
function hull(len: number, wid: number, y0: number, y1: number, color: number, kind: number, z = 0) {
  const w = wid / 2;
  const h = len / 2;
  const line = [[-w * 0.86, -h], [w * 0.86, -h], [w, -h * 0.55], [w, h * 0.3], [w * 0.66, h * 0.7], [0, h], [-w * 0.66, h * 0.7], [-w, h * 0.3], [-w, -h * 0.55]];
  const top = line.map(([x, lz]) => [x, y1, lz + z]);
  const low = line.map(([x, lz]) => [x * 0.72, y0, lz * 0.9 + z]);
  const tris: number[][][] = [];
  for (let i = 0; i < line.length; i++) {
    const j = (i + 1) % line.length;
    tris.push([low[i], low[j], top[j]], [low[i], top[j], top[i]]);
    tris.push([top[i], top[j], [0, y1, z]]);
  }
  return solid(tris, [0, (y0 + y1) / 2 - 0.01, z], color, kind);
}

/** a sail: a bellied triangle from the foot (a to b) up to the head, seen from both sides */
function sail(a: number[], b: number[], head: number[], belly: number, color: number) {
  const N = 4;
  const at = (i: number, j: number) => {
    const u = i / N; // foot to head
    const v = N - i ? j / (N - i) : 0; // a to b
    const p = [0, 1, 2].map((k) => (a[k] + (b[k] - a[k]) * v) * (1 - u) + head[k] * u);
    p[0] += belly * Math.sin(v * Math.PI) * (1 - u);
    return p;
  };
  const pos: number[] = [];
  for (let i = 0; i < N; i++)
    for (let j = 0; j < N - i; j++) {
      const tri = [[at(i, j), at(i, j + 1), at(i + 1, j)]];
      if (j < N - i - 1) tri.push([at(i, j + 1), at(i + 1, j + 1), at(i + 1, j)]);
      // both faces, a hair apart, each with its own normals
      for (const [p, q, r] of tri) {
        pos.push(p[0] + 0.03, p[1], p[2], q[0] + 0.03, q[1], q[2], r[0] + 0.03, r[1], r[2]);
        pos.push(p[0] - 0.03, p[1], p[2], r[0] - 0.03, r[1], r[2], q[0] - 0.03, q[1], q[2]);
      }
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  g.setIndex([...Array(pos.length / 3).keys()]);
  return part(g, color, MATTE);
}

/** a beam between two points */
function bar(a: number[], b: number[], t: number, color: number, kind = METAL) {
  const p = new THREE.Vector3(...(a as [number, number, number]));
  const q = new THREE.Vector3(...(b as [number, number, number]));
  const g = new THREE.BoxGeometry(t, p.distanceTo(q), t);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), q.clone().sub(p).normalize()));
  g.translate((p.x + q.x) / 2, (p.y + q.y) / 2, (p.z + q.z) / 2);
  return part(g, color, kind);
}

const WHITE = 0xf2eee6;
const DARK = 0x3a3656;
const DECK = 0xb98a62;
const SAILS: [number, number][] = [
  [0xfff3dc, 0xc8402e], // cream with a red jib
  [0xd9523c, 0xf2e2c4], // rust red
  [0xf0a83c, 0xfff3dc], // gold
  [0x4f86b8, 0xe98aa0], // blue and rose
];

function sailGeometry(v: number) {
  const [main, jib] = SAILS[v];
  return merge([
    hull(17, 4.6, -0.5, 1.5, WHITE, MATTE),
    hull(17.15, 4.7, 0.7, 1.05, main, MATTE),
    hull(15, 3.8, 1.5, 1.62, DECK, MATTE),
    part(box(2.4, 0.9, 4.6, 0, 2.0, -1.8), WHITE, MATTE),
    part(box(2.5, 0.3, 3.4, 0, 2.05, -1.8), 0x2e3a55, GLASS),
    part(box(0.26, 20, 0.26, 0, 11.4, 1.2), 0xd8d2e2, METAL),
    part(box(0.2, 0.2, 7.6, 0, 3.4, -2.4), 0xd8d2e2, METAL),
    sail([0, 3.6, 1.0], [0, 3.6, -6.1], [0, 21, 1.0], 1.3, main),
    sail([0, 2.6, 8.0], [0, 3.0, 2.0], [0, 17.5, 1.35], 0.9, jib),
    part(box(0.3, 0.3, 0.3, 0, 21.5, 1.2), 0xffe7b0, LAMP),
  ]);
}

function motorGeometry() {
  return merge([
    hull(11, 3.8, -0.4, 1.2, 0xffffff, PAINT),
    hull(11.1, 3.9, -0.05, 0.25, DARK, MATTE),
    hull(9.6, 3.2, 1.2, 1.32, WHITE, MATTE),
    part(box(2.5, 1.0, 3.0, 0, 1.8, 0.2), WHITE, MATTE),
    part(new THREE.BoxGeometry(2.3, 0.8, 0.12).rotateX(-0.5).translate(0, 2.55, 1.6), 0x2e3a55, GLASS),
    part(box(2.7, 0.16, 2.4, 0, 3.15, -0.4), 0xffffff, PAINT),
    part(box(0.16, 0.9, 0.16, -1.15, 2.6, -1.3), DARK, METAL),
    part(box(0.16, 0.9, 0.16, 1.15, 2.6, -1.3), DARK, METAL),
    part(box(1.0, 1.0, 0.9, 0, 0.9, -5.7), DARK, METAL),
    part(box(0.25, 0.25, 0.25, 0, 3.4, -0.4), 0xffe7b0, LAMP),
  ]);
}

function ferryGeometry() {
  const g = [
    hull(46, 12.4, -0.8, 2.8, 0x2f5c94, MATTE),
    hull(46.2, 12.55, 2.1, 2.9, WHITE, MATTE),
    hull(46.1, 12.5, -0.2, 0.45, 0xc8402e, MATTE),
    hull(43, 11.2, 2.9, 3.05, DECK, MATTE),
    part(box(10, 3.4, 30, 0, 4.7, -2), WHITE, MATTE),
    part(box(10.8, 0.3, 32, 0, 6.55, -2), 0xc9c4d6, MATTE),
    part(box(8.6, 3.0, 22, 0, 8.2, -3), WHITE, MATTE),
    part(box(9.4, 0.3, 24, 0, 9.85, -3), 0xc9c4d6, MATTE),
    part(box(6, 2.4, 5, 0, 11.2, 6), WHITE, MATTE),
    part(box(6.1, 1.0, 5.1, 0, 11.5, 6), PAL.window, NEON),
    part(box(6.8, 0.25, 5.8, 0, 12.55, 6), DARK, MATTE),
    part(cyl(1.3, 1.6, 4.4, 14, 0, 12.2, -7), 0xc8402e, MATTE),
    part(cyl(1.36, 1.36, 0.8, 14, 0, 14.6, -7), DARK, MATTE),
    part(box(0.3, 5, 0.3, 0, 15, 4.5), DARK, METAL),
    part(box(0.6, 0.6, 0.6, 0, 17.6, 4.5), 0xffe7b0, LAMP),
  ];
  // rows of lit windows down both decks
  for (let z = -15.4; z <= 11.4; z += 2.4) g.push(part(box(10.08, 1.5, 1.6, 0, 4.8, z), PAL.window, NEON));
  for (let z = -12.6; z <= 6.6; z += 2.4) g.push(part(box(8.68, 1.3, 1.6, 0, 8.3, z), PAL.window, NEON));
  return merge(g);
}

function tugGeometry() {
  const g = [
    hull(20, 8, -0.8, 2.3, DARK, MATTE),
    hull(20.15, 8.15, 1.4, 1.9, 0xc8402e, MATTE),
    hull(18, 6.8, 2.3, 2.45, DECK, MATTE),
    part(box(5, 3, 7, 0, 3.9, 0), 0xd9822b, MATTE),
    part(box(4, 2.6, 4, 0, 6.7, 1), WHITE, MATTE),
    part(box(4.1, 0.8, 4.1, 0, 7.1, 1), 0xd9a45a, NEON),
    part(box(4.6, 0.25, 4.8, 0, 8.1, 1), DARK, MATTE),
    part(cyl(0.8, 0.9, 3, 10, 0, 6.8, -2.6), DARK, MATTE),
    part(cyl(0.85, 0.85, 0.6, 10, 0, 7.6, -2.6), 0xe8b84a, MATTE),
    part(box(0.25, 4, 0.25, 0, 10, 1), DARK, METAL),
    part(box(0.45, 0.45, 0.45, 0, 12.1, 1), 0xffe7b0, LAMP),
  ];
  // old tyres for fenders
  for (const [x, z, yaw] of [[-4.0, -4, 1.57], [4.0, -4, 1.57], [-4.0, 1, 1.57], [4.0, 1, 1.57], [-2.2, 8.0, -0.75], [2.2, 8.0, 0.75]])
    g.push(part(new THREE.TorusGeometry(0.62, 0.26, 6, 10).rotateY(yaw).translate(x, 1.0, z), 0x2a2440, MATTE));
  return merge(g);
}

const BOXES = [0xc8402e, 0x4f86b8, 0xe8b84a, 0x5fa56a, 0xd9822b, 0xc9c4d6, 0x8b4a2e, 0x7a6aa8];
const pickBox = (a: number, b: number, c: number) => BOXES[Math.floor(rnd(a, b, c) * BOXES.length)];

function cargoGeometry() {
  const g = [
    hull(128, 20, -1.2, 6.5, 0x35466e, MATTE),
    hull(128.3, 20.2, -0.4, 1.5, 0xb5452e, MATTE),
    hull(128.2, 20.1, 5.6, 6.6, WHITE, MATTE),
    hull(122, 18.6, 6.6, 6.75, 0x6e7480, MATTE),
    // the bridge house aft, its wings, funnel and masts
    part(box(16, 14, 9, 0, 13.6, -46), WHITE, MATTE),
    part(box(21, 3, 6, 0, 22, -46), WHITE, MATTE),
    part(box(21.1, 1.3, 6.1, 0, 22.3, -46), PAL.window, NEON),
    part(box(6, 8, 6, 0, 24, -54), 0xc8402e, MATTE),
    part(box(6.2, 1.6, 6.2, 0, 28.4, -54), DARK, MATTE),
    part(box(0.5, 8, 0.5, 0, 27.5, -44), DARK, METAL),
    part(box(0.5, 9, 0.5, 0, 11, 57), DARK, METAL),
    part(box(0.8, 0.8, 0.8, 0, 31.8, -44), 0xffe7b0, LAMP),
    part(box(0.7, 0.7, 0.7, 0, 15.8, 57), 0xffe7b0, LAMP),
  ];
  for (let y = 10; y <= 18; y += 4) for (let x = -6; x <= 6; x += 3) g.push(part(box(1.4, 1.3, 9.1, x, y, -46), PAL.window, NEON));
  // containers, stacked unevenly
  for (let row = 0; row < 7; row++)
    for (let col = 0; col < 4; col++) {
      const high = 1 + Math.floor(rnd(row, col, 5) * 3);
      for (let k = 0; k < high; k++) g.push(part(box(4.1, 2.7, 11.6, (col - 1.5) * 4.3, 8.1 + k * 2.75, -32 + row * 12.3), pickBox(row, col, 7 + k), MATTE));
    }
  return merge(g);
}

/**
 * The dock, built with x running along the shore and z out to sea from the sea wall
 * (y as in the world): quay on piles, two ramps ashore, sheds, containers, lamps and cranes.
 */
function dockGeometry() {
  const D = DOCK;
  const g: THREE.BufferGeometry[] = [];
  const mid = (D.near + D.far) / 2;
  const wide = D.far - D.near;
  g.push(part(box(D.half * 2, 1.0, wide, 0, D.deck - 0.5, mid), 0x8a809c, MATTE));
  g.push(part(box(D.half * 2 + 0.4, 0.5, wide + 0.4, 0, D.deck - 1.15, mid), DARK, MATTE));
  g.push(part(box(D.half * 2, 0.08, 0.8, 0, D.deck + 0.02, D.far - 1), 0xe8b84a, MATTE));
  for (let x = -D.half + 4; x <= D.half; x += 14.5)
    for (const z of [D.near + 2, mid, D.far - 2]) g.push(part(cyl(0.8, 0.8, 4.4, 8, x, -2.2 + D.deck - 1.2, z), 0x4a3a44, MATTE));
  for (let x = -D.half + 8; x < D.half; x += 12) g.push(part(box(1.4, 1.8, 0.7, x, D.deck - 1.0, D.far + 0.3), 0x2a2440, MATTE));
  for (const x of [-150, 120]) {
    g.push(bar([x, 0.0, -1], [x, D.deck - 0.3, D.near + 1], 0.6, DARK));
    g.push(part(new THREE.BoxGeometry(7, 0.4, Math.hypot(D.near + 1, D.deck)).rotateX(-Math.atan2(D.deck - 0.1, D.near)).translate(x, D.deck / 2 - 0.12, D.near / 2), 0x8a809c, MATTE));
    for (const s of [-3.4, 3.4]) g.push(bar([x + s, 1.2, 0], [x + s, D.deck + 1.1, D.near], 0.3, DARK));
  }
  // two sheds at the ends, with pitched roofs and lit doors
  for (const [x, w, c] of [[-200, 56, 0xb5654a], [208, 44, 0x6e88a8]]) {
    g.push(part(box(w, 9, 20, x, D.deck + 4.5, D.near + 13), c, MATTE));
    for (const s of [-1, 1]) g.push(part(new THREE.BoxGeometry(w + 1.4, 0.6, 11.6).rotateX(s * 0.42).translate(x, D.deck + 11.2, D.near + 13 + s * 5.1), 0x5a4a6a, MATTE));
    g.push(part(box(w - 1, 3.6, 8, x, D.deck + 10, D.near + 13), c, MATTE));
    for (let dx = -w / 2 + 6; dx < w / 2 - 3; dx += 11) g.push(part(box(5, 4.6, 20.2, x + dx, D.deck + 2.3, D.near + 13), 0x3a3048, MATTE), part(box(3.4, 1.2, 20.4, x + dx, D.deck + 6.2, D.near + 13), PAL.window, NEON));
  }
  // container stacks in rows behind the cranes
  for (let i = 0; i < 20; i++)
    for (let j = 0; j < 3; j++) {
      const x = -158 + i * 16.4;
      if (Math.abs(x - 120) < 10 || rnd(i, j, 11) < 0.18) continue;
      const high = 1 + Math.floor(rnd(i, j, 12) ** 1.4 * 4);
      for (let k = 0; k < high; k++) g.push(part(box(12.2, 2.6, 4.4, x, D.deck + 1.3 + k * 2.65, D.near + 4 + j * 5.4), pickBox(i, j, 20 + k), MATTE));
    }
  for (let x = -220; x <= 220; x += 44) {
    g.push(part(box(0.4, 14, 0.4, x, D.deck + 7, D.far - 3), DARK, METAL));
    g.push(part(box(2.2, 0.6, 1.0, x, D.deck + 14, D.far - 3), 0xffe7b0, LAMP));
  }
  // the gantry cranes: four legs on the quay edge, a boom out over the ship
  for (const [i, x] of D.cranes.entries()) {
    const paint = i === 3 ? 0x4f86b8 : 0xd8583a;
    const trim = 0xf2e2c4;
    const z0 = D.far - 22, z1 = D.far - 3;
    const top = 38;
    const reach = i === 3 ? D.far + 30 : D.ship + 18;
    for (const sx of [-10, 10]) {
      for (const z of [z0, z1]) {
        g.push(part(box(1.8, top - D.deck, 1.8, x + sx, (top + D.deck) / 2, z), paint, MATTE));
        g.push(part(box(2.6, 1.6, 3.6, x + sx, D.deck + 0.8, z), DARK, METAL));
      }
      g.push(part(box(1.4, 1.6, z1 - z0, x + sx, 14, (z0 + z1) / 2), trim, MATTE));
      g.push(part(box(1.8, 2.2, z1 - z0 + 1.8, x + sx, top, (z0 + z1) / 2), paint, MATTE));
      g.push(bar([x + sx, 14, z0], [x + sx, top - 1, z1], 0.8, paint));
      g.push(bar([x + sx, top, z1], [x, 60, z1 - 4], 1.1, paint));
      g.push(bar([x + sx, top, z0], [x, 60, z1 - 4], 0.9, paint));
    }
    for (const z of [z0, z1]) g.push(part(box(21.8, 2.0, 1.8, x, top - 2, z), paint, MATTE));
    for (const sx of [-3.4, 3.4]) {
      g.push(part(box(1.5, 2.4, reach - z0 + 16, x + sx, top + 2.2, (reach + z0 - 16) / 2), paint, MATTE));
      for (let z = z0 - 8; z < reach; z += 9) g.push(part(box(1.6, 0.5, 4.5, x + sx, top + 1.3, z), trim, MATTE));
      g.push(bar([x, 60, z1 - 4], [x + sx, top + 3, reach - 4], 0.55, trim));
      g.push(bar([x, 60, z1 - 4], [x + sx, top + 3, z0 - 12], 0.55, trim));
    }
    g.push(part(box(8.6, 1.4, 1.4, x, top + 2.2, reach), trim, MATTE));
    g.push(part(box(10, 6, 11, x, top + 6.4, z0 - 8), trim, MATTE), part(box(10.1, 1.2, 8, x, top + 6.8, z0 - 8), PAL.window, NEON));
    // the driver's cab and a container on its wires
    const tz = i === 3 ? D.far + 14 : D.ship - 3 + i * 2;
    g.push(part(box(8, 1.2, 4, x, top + 0.4, tz), DARK, METAL));
    g.push(part(box(3, 2.8, 3, x + 2, top - 1.8, tz + 3), WHITE, MATTE), part(box(3.1, 1.2, 3.1, x + 2, top - 2, tz + 3), PAL.window, NEON));
    const hang = [31, 24, 29, 18][i];
    for (const sx of [-2.6, 2.6]) g.push(bar([x + sx, hang + 1.4, tz], [x + sx * 0.6, top, tz], 0.35, DARK));
    g.push(part(box(12, 2.6, 4.4, x, hang, tz), pickBox(i, 3, 4), MATTE));
    g.push(part(box(1.4, 1.4, 1.4, x, 61, z1 - 4), 0xff2014, BEACON), part(box(1.0, 1.0, 1.0, x, top + 4.2, reach), 0xff2014, BEACON));
  }
  return merge(g);
}

function buoyGeometry() {
  return merge([
    part(cyl(1.3, 1.6, 1.2, 10, 0, 0.3, 0), 0xffffff, PAINT),
    part(cyl(0.45, 0.95, 2.6, 8, 0, 2.2, 0), 0xffffff, PAINT),
    part(cyl(0.6, 0.6, 0.5, 8, 0, 2.2, 0), WHITE, MATTE),
    part(cyl(0.55, 0.55, 0.2, 8, 0, 3.6, 0), DARK, METAL),
  ]);
}

// ------------------------------------------------------------------ foam wakes
const WAKE_SEG = 14;
const ACROSS = [-1, -0.62, 0, 0.62, 1];

export const WAKE_VERT = /* glsl */ `
  attribute float aFoam;
  varying float vFoam;
  varying vec3 vW;
  #include <fog_pars_vertex>
  void main() {
    vFoam = aFoam;
    vW = position;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }`;
/** pNoise comes with <common> in the painterly look */
export const WAKE_FRAG = /* glsl */ `
  uniform float uTime;
  uniform vec3 uFoamColor;
  varying float vFoam;
  varying vec3 vW;
  #include <common>
  #include <fog_pars_fragment>
  void main() {
    // torn into lacy patches that stay where the water is
    float n = pNoise(vW.xz * 0.55 + vec2(uTime * 0.35, 0.0)) * 0.6 + pNoise(vW.xz * 1.7 - uTime * 0.5) * 0.4;
    float a = smoothstep(0.4, 0.62, vFoam * (0.15 + 1.65 * n));
    // far wakes thin away instead of reading as white strips
    a *= 1.0 - 0.7 * smoothstep(90.0, 520.0, length(vW - cameraPosition));
    if (a < 0.02) discard;
    gl_FragColor = vec4(uFoamColor, a * 0.85);
    #include <fog_fragment>
  }`;

// ------------------------------------------------------------------ gulls
export const GULL_VERT = /* glsl */ `
  attribute vec3 aHome;
  attribute vec4 aOrbit; // radius, turn rate, phase, height
  uniform float uTime;
  varying float vTip;
  #include <fog_pars_vertex>
  void main() {
    float ang = aOrbit.z + uTime * aOrbit.y;
    float way = sign(aOrbit.y);
    vec3 fwd = vec3(-sin(ang), 0.0, cos(ang)) * way;
    vec3 side = vec3(fwd.z, 0.0, -fwd.x);
    vec3 c = aHome + vec3(cos(ang) * aOrbit.x, aOrbit.w + sin(uTime * 0.6 + aOrbit.z * 5.0) * 1.6, sin(ang) * aOrbit.x);
    // a few strong beats, then a glide
    float beat = smoothstep(-0.3, 0.4, sin(uTime * 0.8 + aOrbit.z * 9.0));
    float tip = abs(position.x) / 1.5;
    float flap = sin(uTime * 8.0 + aOrbit.z * 13.0) * beat + 0.18 * (1.0 - beat);
    vec3 p = c + side * position.x * (1.0 - 0.14 * tip * abs(flap)) + fwd * position.z;
    p.y += position.y + flap * tip * 0.75;
    vTip = tip;
    vec4 mvPosition = viewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }`;
export const GULL_FRAG = /* glsl */ `
  uniform vec3 uBody;
  uniform vec3 uWing;
  uniform vec3 uEnd;
  varying float vTip;
  #include <common>
  #include <fog_pars_fragment>
  void main() {
    vec3 c = vTip < 0.2 ? uBody : (vTip < 0.72 ? uWing : uEnd);
    gl_FragColor = vec4(c, 1.0);
    #include <fog_fragment>
  }`;

/** where the flocks wheel: side, out from the wall, along, radius */
const FLOCKS = [
  [2, 95, -120, 26], [2, 60, 190, 22], [2, 30, -420, 18], [1, 36, 300, 20], [1, 45, -380, 24],
  [0, 85, -400, 20], [0, 30, 260, 18], [3, 35, -150, 22], [3, 40, 480, 20],
];
const GULLS = 11;

function gullGeometry(landHalf: number) {
  // a body and two swept wings
  const shape = [
    0, 0.02, 0.7, -0.17, 0, -0.05, 0.17, 0, -0.05, -0.17, 0, -0.05, 0, 0.02, -0.72, 0.17, 0, -0.05,
    -0.14, 0, 0.28, -0.72, 0.06, 0.1, -0.14, 0, -0.2, -0.72, 0.06, 0.1, -1.5, 0, -0.34, -0.14, 0, -0.2,
    0.14, 0, 0.28, 0.14, 0, -0.2, 0.72, 0.06, 0.1, 0.72, 0.06, 0.1, 0.14, 0, -0.2, 1.5, 0, -0.34,
  ];
  const pos: number[] = [];
  const home: number[] = [];
  const orbit: number[] = [];
  FLOCKS.forEach(([side, out, along, r], f) => {
    const x = sideX(side, landHalf + out, along);
    const z = sideZ(side, landHalf + out, along);
    for (let i = 0; i < GULLS; i++) {
      const way = f % 2 ? 1 : -1;
      const o = [r * (0.45 + 0.8 * rnd(f, i, 1)), way * (0.22 + 0.2 * rnd(f, i, 2)), rnd(f, i, 3) * 6.283, 7 + 18 * rnd(f, i, 4)];
      const s = 1 + 0.35 * rnd(f, i, 5);
      for (let k = 0; k < shape.length; k += 3) {
        pos.push(shape[k] * s, shape[k + 1] * s, shape[k + 2] * s);
        home.push(x, 0, z);
        orbit.push(...o);
      }
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aHome', new THREE.Float32BufferAttribute(home, 3));
  g.setAttribute('aOrbit', new THREE.Float32BufferAttribute(orbit, 4));
  return g;
}

// ------------------------------------------------------------------ the harbour
/** Boats, cranes, buoys and gulls around the city (painterly look only). landHalf: where the sea begins. */
export function buildHarbor(scene: THREE.Scene, landHalf: number, mats: Pick<PropMaterials, 'still'>) {
  const root = new THREE.Group();
  root.name = 'harbor';
  scene.add(root);
  const q = new THREE.Quaternion();
  const e = new THREE.Euler(0, 0, 0, 'YXZ');
  const m = new THREE.Matrix4();
  const v = new THREE.Vector3();
  const one = new THREE.Vector3(1, 1, 1);
  const pose: Pose = { x: 0, z: 0, yaw: 0 };

  const dock = new THREE.Mesh(dockGeometry(), mats.still);
  dock.name = 'dock';
  dock.rotation.y = -Math.PI / 2; // z (out to sea) turns to face west
  dock.position.x = -landHalf;
  dock.castShadow = true;
  dock.receiveShadow = true;
  root.add(dock);

  const instanced = (geo: THREE.BufferGeometry, n: number) => {
    const mesh = new THREE.InstancedMesh(geo, mats.still, n);
    mesh.frustumCulled = false; // they move all round the island; a few thousand triangles each
    mesh.receiveShadow = true;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    root.add(mesh);
    return mesh;
  };

  const fleet = harborFleet(landHalf);
  const HULLS = [0xc8402e, 0x2f5c94, 0xf2eee6, 0xe8b84a, 0x5fa56a];
  const groups: { boats: Boat[]; mesh: THREE.InstancedMesh }[] = [];
  const group = (boats: Boat[], geo: THREE.BufferGeometry) => {
    const mesh = instanced(geo, boats.length);
    boats.forEach((_, i) => mesh.setColorAt(i, new THREE.Color(HULLS[i % HULLS.length])));
    groups.push({ boats, mesh });
  };
  const sails = fleet.filter((b) => b.kind === 'sail');
  SAILS.forEach((_, v) => group(sails.filter((_, i) => i % SAILS.length === v), sailGeometry(v)));
  for (const [kind, geo] of [['motor', motorGeometry()], ['ferry', ferryGeometry()], ['tug', tugGeometry()], ['cargo', cargoGeometry()]] as const)
    group(fleet.filter((b) => b.kind === kind), geo);

  // buoys, and their lamps blinking in turn
  const spots = buoySpots(landHalf);
  const buoys = instanced(buoyGeometry(), spots.length);
  const lamps = new THREE.InstancedMesh(new THREE.OctahedronGeometry(0.75, 1), new THREE.MeshBasicMaterial({ color: 0xffffff }), spots.length);
  lamps.frustumCulled = false;
  root.add(lamps);
  spots.forEach((s, i) => {
    buoys.setColorAt(i, new THREE.Color(s.red ? PAL.red : 0x4f9a68));
    lamps.setColorAt(i, new THREE.Color(s.red ? 0xff6a48 : 0x8affb0).multiplyScalar(2.4));
  });

  // one ribbon of foam behind every moving boat
  const moving = fleet.filter((b) => b.loop);
  const perBoat = (WAKE_SEG + 1) * ACROSS.length;
  const wakeGeo = new THREE.BufferGeometry();
  const wakePos = new Float32Array(moving.length * perBoat * 3);
  const wakeFoam = new Float32Array(moving.length * perBoat);
  const idx: number[] = [];
  moving.forEach((_, n) => {
    for (let k = 0; k <= WAKE_SEG; k++) {
      const fade = 1 - k / WAKE_SEG;
      const core = Math.max(0, 1 - k / 7) * 0.95;
      const arm = fade * 0.85;
      wakeFoam.set([0, arm, core, arm, 0], n * perBoat + k * ACROSS.length);
      for (let j = 0; j < ACROSS.length; j++) wakePos[(n * perBoat + k * ACROSS.length + j) * 3 + 1] = WATER_Y + 0.12;
      if (k === WAKE_SEG) continue;
      for (let j = 0; j < ACROSS.length - 1; j++) {
        const a = n * perBoat + k * ACROSS.length + j;
        const b = a + ACROSS.length;
        idx.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
  });
  wakeGeo.setIndex(idx);
  wakeGeo.setAttribute('position', new THREE.BufferAttribute(wakePos, 3).setUsage(THREE.DynamicDrawUsage));
  wakeGeo.setAttribute('aFoam', new THREE.BufferAttribute(wakeFoam, 1));
  const uTime = { value: 0 };
  const wakeMat = new THREE.ShaderMaterial({
    uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), uTime, uFoamColor: { value: new THREE.Color(PAL.foam) } },
    vertexShader: WAKE_VERT,
    fragmentShader: WAKE_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    forceSinglePass: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
    fog: true,
  });
  const wakes = new THREE.Mesh(wakeGeo, wakeMat);
  wakes.name = 'wakes';
  wakes.frustumCulled = false;
  root.add(wakes);

  const gullMat = new THREE.ShaderMaterial({
    uniforms: {
      ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
      uTime,
      uBody: { value: new THREE.Color(0xfff6e4) },
      uWing: { value: new THREE.Color(0xd8d2e6) },
      uEnd: { value: new THREE.Color(0x4a4266) },
    },
    vertexShader: GULL_VERT,
    fragmentShader: GULL_FRAG,
    side: THREE.DoubleSide,
    fog: true,
  });
  const gulls = new THREE.Mesh(gullGeometry(landHalf), gullMat);
  gulls.name = 'gulls';
  gulls.frustumCulled = false;
  root.add(gulls);

  const update = (t: number, _cam: THREE.Vector3) => {
    uTime.value = t;
    for (const g of groups) {
      g.boats.forEach((b, i) => {
        boatPose(b, t, pose);
        const ph = b.variant * 2.4;
        const big = b.kind === 'cargo' ? 0.3 : b.kind === 'ferry' ? 0.5 : 1;
        const heel = b.kind === 'sail' ? 0.1 : 0;
        e.set(Math.sin(t * 0.9 + ph) * 0.022 * big, pose.yaw, heel + Math.sin(t * 1.15 + ph * 1.7) * 0.045 * big);
        m.compose(v.set(pose.x, WATER_Y + Math.sin(t * 1.3 + ph) * 0.18 * big, pose.z), q.setFromEuler(e), one);
        g.mesh.setMatrixAt(i, m);
      });
      g.mesh.instanceMatrix.needsUpdate = true;
    }
    spots.forEach((s, i) => {
      e.set(Math.sin(t * 1.1 + i) * 0.09, 0, Math.sin(t * 0.8 + i * 1.9) * 0.11);
      m.compose(v.set(s.x, WATER_Y + Math.sin(t * 1.4 + i * 2.1) * 0.2, s.z), q.setFromEuler(e), one);
      buoys.setMatrixAt(i, m);
      const on = (t * 0.5 + i * 0.17) % 1 < 0.45 ? 1 : 0;
      m.compose(v.set(0, 4.1, 0).applyMatrix4(m), q.identity(), one).scale(v.set(on, on, on));
      lamps.setMatrixAt(i, m);
    });
    buoys.instanceMatrix.needsUpdate = true;
    lamps.instanceMatrix.needsUpdate = true;
    moving.forEach((b, n) => {
      const { hl, hw } = BOAT_SIZE[b.kind];
      const long = 12 + b.speed * (b.kind === 'cargo' ? 18 : 8);
      for (let k = 0; k <= WAKE_SEG; k++) {
        const back = (k / WAKE_SEG) * long;
        boatPose(b, t, pose, back + hl * 0.8);
        const w = hw * 1.05 + back * 0.17;
        const rx = Math.cos(pose.yaw) * w;
        const rz = -Math.sin(pose.yaw) * w;
        for (let j = 0; j < ACROSS.length; j++) {
          const o = (n * perBoat + k * ACROSS.length + j) * 3;
          wakePos[o] = pose.x + rx * ACROSS[j];
          wakePos[o + 2] = pose.z + rz * ACROSS[j];
        }
      }
    });
    wakeGeo.attributes.position.needsUpdate = true;
  };
  update(0, v);

  /** t: seconds, for bobbing and sailing */
  return { update };
}
