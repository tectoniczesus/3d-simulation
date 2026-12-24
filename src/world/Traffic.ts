import * as THREE from 'three';
import { CONFIG } from '../config';
import { CAR_COLORS } from '../style/propColor';
import { BUS_DIMS, busGeometry, paintedCar, TRUCK_DIMS, truckGeometry } from './Cars';
import type { CityLayout } from './City';
import type { Batch } from './Batch';
import { packLean } from './Blasts';
import { CAR_DIMS, type PropMaterials } from './Props';

/**
 * Moving traffic (painterly look only). Vehicles drive on the right, in two lanes each
 * way, stop at the lights, queue, turn at crossings and brake for the hero and for
 * people in the road. Wreckage.ts makes them solid.
 *
 * A vehicle's route is a chain of pieces: a LINK (the straight lane between two
 * crossings) and a JUNCTION (the path across a crossing). `u` is how far its front
 * bumper is along the current piece. Only the streets round the camera are simulated;
 * vehicles left behind are moved back in somewhere out of sight.
 */

const PITCH = CONFIG.city.blockSize + CONFIG.city.streetWidth;
const HW = CONFIG.city.streetWidth / 2;
/** from a crossing's middle to the stop line (just past the zebra) */
export const STOP = HW + 4.4;
/** lane centres, out from the middle of the street: beside the centre line, and beside the parked cars */
export const LANES = [2.3, 5.45];
const LINK = PITCH - 2 * STOP;
/** headings 0..3: +x, +z, -x, -z. The right of heading d is heading d + 1. */
const DX = [1, 0, -1, 0];
const DZ = [0, 1, 0, -1];

const COUNT = 120;
const RANGE = 225; // vehicles are placed within this of the camera...
const DROP = 260; // ...and taken away beyond this
const NEAR = 110; // detailed models up to here
const GAP = 1.6; // bumper to bumper when queued
const ACCEL = 2.6;
const BRAKE = 8; // the hardest a driver brakes

/** vehicle types: the five cars, the bus, the truck; `share` of all traffic */
export const TYPES = [
  ...CAR_DIMS.map((d, v) => ({ L: d.L, W: d.W, H: d.H, share: [0.31, 0.2, 0.16, 0.1, 0.13][v] })),
  { ...BUS_DIMS, share: 0.05 },
  { ...TRUCK_DIMS, share: 0.05 },
];
const BUS = 5;
const TRUCK = 6;
const BUS_PAINT = [0xc8402e, 0x4f9a68, 0x3a6fb0, 0xd9822b];
const CAB_PAINT = [0xc8402e, 0x3a6fb0, 0x4d5a7c, 0xe8b84a, 0x5fa56a];

export class Piece {
  key = -1;
  junction = false;
  /** the crossing (junction), or the crossing the lane starts from (link) */
  node = 0;
  dir = 0;
  lane = 0;
  /** 0 straight, 1 right, 2 left */
  turn = 0;
  exitDir = 0;
  exitLane = 0;
  x = 0;
  z = 0;
  /** straight run, then a quarter circle of radius r, then straight again */
  l1 = 0;
  r = 0;
  arc = 0;
  len = 0;

  /** the point s metres along (also a little before the start and past the end) */
  sample(s: number, out: { x: number; z: number }) {
    const dx = DX[this.dir];
    const dz = DZ[this.dir];
    if (this.turn === 0 || s <= this.l1) {
      out.x = this.x + dx * s;
      out.z = this.z + dz * s;
      return out;
    }
    const ex = DX[this.exitDir];
    const ez = DZ[this.exitDir];
    // the circle's centre is off to the side we turn to
    const cx = this.x + dx * this.l1 + ex * this.r;
    const cz = this.z + dz * this.l1 + ez * this.r;
    const past = s - this.l1 - this.arc;
    const a = past < 0 ? (s - this.l1) / this.r : Math.PI / 2;
    const c = Math.cos(a);
    const n = Math.sin(a);
    out.x = cx - ex * this.r * c + dx * this.r * n + (past > 0 ? ex * past : 0);
    out.z = cz - ez * this.r * c + dz * this.r * n + (past > 0 ? ez * past : 0);
    return out;
  }
}

export interface Vehicle {
  id: number;
  type: number;
  active: boolean;
  len: number;
  wid: number;
  cruise: number;
  color: THREE.Color;
  cur: Piece;
  prev: Piece;
  next: Piece;
  after: Piece;
  hasPrev: boolean;
  /** front bumper: distance along cur, and in the world */
  u: number;
  x: number;
  z: number;
  v: number;
  /** 0..1, the brake lights */
  brake: number;
  /** has decided to cross the next junction */
  committed: boolean;
  /** seconds held at a stop line */
  wait: number;
  /** seconds it hasn't moved on yet */
  owed: number;
  /** the body on its springs: nose up and leaning over (rad), and how fast that changes */
  pitch: number;
  roll: number;
  dPitch: number;
  dRoll: number;
  yaw: number;
  /** pull of the last step along its way (m/s2) */
  pull: number;
}

/** Traffic lights: the same 24 s cycle and phases as PROP_COLOR in propColor.ts. */
export function lightFor(dir: number, t: number): 'green' | 'amber' | 'red' {
  const p = (t + (dir % 2 === 1 ? 12 : 0)) % 24;
  return p < 10 ? 'green' : p < 12.5 ? 'amber' : 'red';
}

/** Could two paths across the same crossing touch? */
function conflict(a: Piece, b: Piece) {
  if (a.dir === b.dir) return false; // side by side, or one behind the other
  if (a.dir % 2 === b.dir % 2) return a.turn === 2 || b.turn === 2; // oncoming: only left turns cross
  return true;
}

const sameApproach = (a: Piece, b: Piece) => a.junction && b.junction && a.node === b.node && a.dir === b.dir && a.lane === b.lane;

export class Traffic {
  readonly vehicles: Vehicle[] = [];
  private half: number;
  /** crossings along one side */
  private side: number;
  /** what draws them, and each one's number there */
  private batch: Batch;
  private drawn: number[];
  private frames = 0;
  private lastCam = new THREE.Vector3(1e9, 0, 0);
  private seed = 12345;
  private t = 0;
  /** people standing or walking in the road near the camera, this frame (x, z pairs) */
  private road = new Float32Array(400);
  /** wrecks lying about, to stop for (x, z, radius triples; see Wreckage.ts) */
  readonly blocked: number[] = [];
  private roadCount = 0;
  private path = new Float32Array(2 * 48);
  private pt = { x: 0, z: 0 };
  private pa = { x: 0, z: 0 };
  private pb = { x: 0, z: 0 };
  private m = new THREE.Matrix4();

  constructor(layout: CityLayout, mats: Pick<PropMaterials, 'stillBatch'>) {
    this.half = layout.halfSize;
    this.side = Math.round((this.half * 2) / PITCH) + 1;

    for (let i = 0; i < COUNT; i++) {
      // types are dealt out in proportion, buses and trucks spread through the list
      let k = (i * 0.618034) % 1;
      let type = 0;
      while (type < TYPES.length - 1 && k >= TYPES[type].share) k -= TYPES[type++].share;
      const d = TYPES[type];
      const paint =
        type === 4 ? 0xf0b81c : type === BUS ? this.pick(BUS_PAINT) : type === TRUCK ? this.pick(CAB_PAINT) : this.pick(CAR_COLORS);
      this.vehicles.push({
        id: i,
        type,
        active: false,
        len: d.L,
        wid: d.W,
        cruise: (type >= BUS ? 8.5 : 10) + this.random() * 3,
        color: new THREE.Color(paint),
        cur: new Piece(),
        prev: new Piece(),
        next: new Piece(),
        after: new Piece(),
        hasPrev: false,
        u: 0,
        x: 0,
        z: 0,
        v: 0,
        brake: 0,
        committed: false,
        wait: 0,
        owed: 0,
        pitch: 0,
        roll: 0,
        dPitch: 0,
        dRoll: 0,
        yaw: NaN,
        pull: 0,
      });
    }

    const shapes = TYPES.map((_, type) =>
      [false, true].map((low) => (type === BUS ? busGeometry(low) : type === TRUCK ? truckGeometry(low) : paintedCar(type, low, true))),
    );
    this.batch = mats.stillBatch;
    this.drawn = this.vehicles.map((v) => this.batch.mover([[shapes[v.type][0], NEAR], [shapes[v.type][1], DROP + 40]], 3, v.color));
  }

  private random() {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }
  private pick<T>(a: T[]) {
    return a[Math.floor(this.random() * a.length)];
  }

  // ---------------------------------------------------------------- routes

  private nodeX(node: number) {
    return -this.half + Math.floor(node / this.side) * PITCH;
  }
  private nodeZ(node: number) {
    return -this.half + (node % this.side) * PITCH;
  }
  /** the crossing next to `node` in heading d, or -1 at the edge of the city */
  private step(node: number, d: number) {
    const i = Math.floor(node / this.side) + DX[d];
    const j = (node % this.side) + DZ[d];
    return i < 0 || j < 0 || i >= this.side || j >= this.side ? -1 : i * this.side + j;
  }

  private link(p: Piece, node: number, dir: number, lane: number) {
    const r = (dir + 1) % 4;
    p.junction = false;
    p.node = node;
    p.dir = p.exitDir = dir;
    p.lane = p.exitLane = lane;
    p.turn = 0;
    p.x = this.nodeX(node) + DX[dir] * STOP + DX[r] * LANES[lane];
    p.z = this.nodeZ(node) + DZ[dir] * STOP + DZ[r] * LANES[lane];
    p.len = p.l1 = LINK;
    p.r = p.arc = 0;
    p.key = (node * 4 + dir) * 2 + lane;
  }

  private junction(p: Piece, node: number, dir: number, lane: number, turn: number, exitLane: number) {
    const r = (dir + 1) % 4;
    p.junction = true;
    p.node = node;
    p.dir = dir;
    p.lane = lane;
    p.turn = turn;
    p.exitDir = (dir + [0, 1, 3][turn]) % 4;
    p.exitLane = turn === 0 ? lane : exitLane;
    p.x = this.nodeX(node) - DX[dir] * STOP + DX[r] * LANES[lane];
    p.z = this.nodeZ(node) - DZ[dir] * STOP + DZ[r] * LANES[lane];
    if (turn === 0) {
      p.len = p.l1 = 2 * STOP;
      p.r = p.arc = 0;
    } else {
      // to the corner where the two lane lines meet, and on from there
      const sign = turn === 1 ? 1 : -1;
      const a = STOP + sign * -LANES[p.exitLane];
      const c = STOP + sign * -LANES[lane];
      p.r = Math.min(a, c);
      p.l1 = a - p.r;
      p.arc = (p.r * Math.PI) / 2;
      p.len = p.l1 + p.arc + (c - p.r);
    }
    p.key = 100000 + (((node * 4 + dir) * 2 + lane) * 3 + turn) * 2 + p.exitLane;
  }

  /** fill `out` with the piece that follows `p` */
  private plan(v: Vehicle, p: Piece, out: Piece) {
    if (p.junction) {
      this.link(out, p.node, p.exitDir, p.exitLane);
      return;
    }
    const node = this.step(p.node, p.dir);
    const can = (turn: number) => this.step(node, (p.dir + [0, 1, 3][turn]) % 4) >= 0;
    // right turns from the outer lane, left turns from the inner one; long vehicles never turn right
    const own = p.lane === 0 ? 2 : 1;
    const side = can(own) && !(v.len > 6 && own === 1);
    let turn = side && (!can(0) || this.random() < 0.38) ? own : 0;
    let exit = this.random() < 0.5 ? 0 : 1;
    if (turn === 0 && !can(0)) {
      turn = can(3 - own) ? 3 - own : own; // a corner of the city: go whichever way there is
      exit = p.lane;
    }
    this.junction(out, node, p.dir, p.lane, turn, exit);
  }

  // ---------------------------------------------------------------- coming and going

  private free(key: number) {
    for (let i = 0; i < COUNT; i++) {
      const o = this.vehicles[i];
      if (o.active && (o.cur.key === key || (o.hasPrev && o.prev.key === key) || o.next.key === key || o.after.key === key)) return false;
    }
    return true;
  }

  /** Put a vehicle on an empty stretch of lane near the camera, where it won't be seen appearing. */
  private place(v: Vehicle, cam: THREE.Vector3, hero: THREE.Vector3, anywhere: boolean) {
    // which way the camera looks: from it to the hero
    let fx = hero.x - cam.x;
    let fz = hero.z - cam.z;
    const fl = Math.hypot(fx, fz);
    const facing = fl > 1;
    if (facing) {
      fx /= fl;
      fz /= fl;
    }
    for (let tries = 0; tries < (anywhere ? 40 : 6); tries++) {
      const i = Math.round((cam.x + (this.random() * 2 - 1) * RANGE + this.half) / PITCH);
      const j = Math.round((cam.z + (this.random() * 2 - 1) * RANGE + this.half) / PITCH);
      if (i < 0 || j < 0 || i >= this.side || j >= this.side) continue;
      const node = i * this.side + j;
      let dir = Math.floor(this.random() * 4);
      // mostly heading in toward the camera, or the streets round it empty out
      if (DX[dir] * (cam.x - this.nodeX(node)) + DZ[dir] * (cam.z - this.nodeZ(node)) < 0 && this.random() < 0.7) dir = (dir + 2) % 4;
      const lane = this.random() < 0.5 ? 0 : 1;
      if (this.step(node, dir) < 0) continue;
      this.link(v.cur, node, dir, lane);
      const u = v.len + 0.5 + this.random() * (LINK - v.len - 1);
      v.cur.sample(u, this.pt);
      const dx = this.pt.x - cam.x;
      const dz = this.pt.z - cam.z;
      const d = Math.hypot(dx, dz);
      if (d > RANGE) continue;
      // out in the haze, or behind the camera
      if (!anywhere && d < RANGE - 18 && !(facing && d > 45 && (dx * fx + dz * fz) / d < 0.3)) continue;
      if (hero.y < 6 && Math.hypot(this.pt.x - hero.x, this.pt.z - hero.z) < 25) continue;
      if (!this.free(v.cur.key)) continue;
      v.u = u;
      v.x = this.pt.x;
      v.z = this.pt.z;
      v.hasPrev = false;
      this.plan(v, v.cur, v.next);
      this.plan(v, v.next, v.after);
      v.committed = false;
      v.wait = 0;
      v.brake = 0;
      // already slow enough to stop at the line
      v.v = Math.min(v.cruise * 0.8, Math.sqrt(5 * (LINK - u)));
      v.active = true;
      v.pitch = v.roll = v.dPitch = v.dRoll = v.pull = 0;
      v.yaw = NaN;
      return;
    }
  }

  // ---------------------------------------------------------------- driving

  /** May this vehicle cross the junction ahead? (lights, crossing traffic, room on the far side) */
  private room(v: Vehicle) {
    const exit = v.after.key;
    let rear = LINK;
    let coming = 0;
    for (let i = 0; i < COUNT; i++) {
      const o = this.vehicles[i];
      if (!o.active || o === v) continue;
      if (o.cur.key === exit) rear = Math.min(rear, o.u - o.len);
      else if ((o.cur.junction && o.next.key === exit) || (o.committed && !o.cur.junction && o.after.key === exit)) coming += o.len + GAP;
    }
    return rear - coming >= v.len + 0.5;
  }

  private clear(v: Vehicle) {
    const j = v.next;
    for (let i = 0; i < COUNT; i++) {
      const o = this.vehicles[i];
      if (!o.active || o === v) continue;
      if (o.cur.junction) {
        if (o.cur.node === j.node && conflict(o.cur, j)) return false;
      } else if (o.hasPrev && o.prev.junction && o.prev.node === j.node && o.u < o.len + 0.5) {
        if (conflict(o.prev, j)) return false; // its tail is still in the crossing
      } else if (o.next.junction && o.next.node === j.node && conflict(o.next, j)) {
        if (o.committed) return false;
        // whoever has waited long (a left turn against a stream) goes first
        if (o.wait > 6 && (o.wait > v.wait || (o.wait === v.wait && o.id < v.id)) && lightFor(o.next.dir, this.t) === 'green' && this.room(o)) return false;
      }
    }
    return true;
  }

  /** the free road from v's front to the back of whatever is ahead of it in its lane */
  private ahead(v: Vehicle) {
    let gap = 1e9;
    const d1 = v.cur.len - v.u; // where `next` starts
    const d2 = d1 + v.next.len; // and `after`
    for (let i = 0; i < COUNT; i++) {
      const o = this.vehicles[i];
      if (!o.active || o === v || Math.abs(o.x - v.x) + Math.abs(o.z - v.z) > 120) continue;
      const tail = o.u - o.len;
      const c = o.cur;
      // o's front on a piece of my route
      if (c.key === v.cur.key) {
        if (o.u > v.u || (o.u === v.u && o.id < v.id)) gap = Math.min(gap, tail - v.u);
      } else if (c.key === v.next.key) gap = Math.min(gap, d1 + tail);
      else if (c.key === v.after.key) gap = Math.min(gap, d2 + tail);
      // on another way across the same junction, but not yet off the shared start
      if (tail < 9 && c.key !== v.cur.key && c.key !== v.next.key) {
        if (sameApproach(c, v.cur) && o.u > v.u) gap = Math.min(gap, tail - v.u);
        else if (sameApproach(c, v.next)) gap = Math.min(gap, d1 + tail);
      }
      // moved on, its tail still on my route
      if (!o.hasPrev || tail >= 0) continue;
      const p = o.prev;
      const back = p.len + tail; // tail, measured along p
      if (p.key === v.cur.key) gap = Math.min(gap, back - v.u);
      else if (p.key === v.next.key) gap = Math.min(gap, d1 + back);
      else if (p.key === v.after.key) gap = Math.min(gap, d2 + back);
      else if (back < 9 && sameApproach(p, v.cur)) gap = Math.min(gap, back - v.u);
      else if (back < 9 && sameApproach(p, v.next)) gap = Math.min(gap, d1 + back);
    }
    return gap;
  }

  /** distance to the first point of the route ahead that someone is standing on */
  private obstacle(v: Vehicle, hero: THREE.Vector3) {
    const look = (v.v * v.v) / 6 + 14;
    let n = 0;
    let hit = 1e9;
    const check = (x: number, z: number, r: number) => {
      if (Math.abs(x - v.x) > look + 4 || Math.abs(z - v.z) > look + 4) return;
      if (n === 0) {
        // walk the route once, only if someone is near
        for (let s = 0; s <= look && n < 48; s += 1.4) {
          let p = v.cur;
          let q = v.u + s;
          if (q > p.len) {
            q -= p.len;
            p = v.next;
            if (q > p.len) {
              q -= p.len;
              p = v.after;
            }
          }
          p.sample(q, this.pt);
          this.path[n * 2] = this.pt.x;
          this.path[n * 2 + 1] = this.pt.z;
          n++;
        }
      }
      for (let k = 0; k < n; k++) {
        const dx = this.path[k * 2] - x;
        const dz = this.path[k * 2 + 1] - z;
        if (dx * dx + dz * dz < r * r) {
          hit = Math.min(hit, k * 1.4);
          return;
        }
      }
    };
    if (hero.y < 4.5) check(hero.x, hero.z, v.wid / 2 + 1.1);
    for (let i = 0; i < this.blocked.length; i += 3) check(this.blocked[i], this.blocked[i + 1], v.wid / 2 + this.blocked[i + 2]);
    for (let i = 0; i < this.roadCount; i++) check(this.road[i * 2], this.road[i * 2 + 1], v.wid / 2 + 0.55);
    return hit;
  }

  private drive(v: Vehicle, dt: number, hero: THREE.Vector3) {
    let limit = v.cruise;
    let gap = this.ahead(v) - GAP;
    let lead = gap;
    if (!v.cur.junction) {
      const line = v.cur.len - v.u;
      const light = lightFor(v.next.dir, this.t);
      if (v.committed && light !== 'green' && line >= (v.v * v.v) / 12 - 0.05) v.committed = false;
      if (!v.committed && line < (v.v * v.v) / 6 + 6) {
        const late = light === 'amber' && line < (v.v * v.v) / 12;
        if ((light === 'green' || late) && this.room(v) && this.clear(v)) v.committed = true;
        else if (light === 'green' && v.wait > 12 && !this.room(v)) {
          // the way on is jammed: try another
          this.plan(v, v.cur, v.next);
          this.plan(v, v.next, v.after);
          v.wait = 7;
        }
      }
      if (!v.committed) lead = Math.min(lead, line);
      if (v.next.turn) limit = Math.min(limit, Math.sqrt(36 + 5 * line));
      v.wait = !v.committed && line < 3 ? v.wait + dt : 0;
    } else if (v.cur.turn) limit = Math.min(limit, v.cur.turn === 1 ? 5.5 : 7);
    lead = Math.min(lead, this.obstacle(v, hero) - 1.2);
    gap = Math.max(0, lead);

    const was = v.v;
    const target = Math.min(limit, Math.sqrt(6.4 * gap));
    v.v = target < v.v ? Math.max(target, v.v - BRAKE * dt) : Math.min(target, v.v + ACCEL * dt);
    let move = v.v * dt;
    if (move > gap) {
      move = gap; // never into anything
      v.v = dt > 0 ? move / dt : 0;
    }
    v.pull = dt > 0 ? THREE.MathUtils.clamp((v.v - was) / dt, -9, 5) : 0;
    const braking = v.v < 0.3 || was - v.v > 0.7 * dt ? 1 : 0;
    v.brake += (braking - v.brake) * Math.min(1, dt * 12);

    v.u += move;
    if (v.u > v.cur.len) {
      v.u -= v.cur.len;
      const old = v.prev;
      v.prev = v.cur;
      v.cur = v.next;
      v.next = v.after;
      v.after = old;
      v.hasPrev = true;
      if (!v.cur.junction) v.committed = false;
      v.wait = 0;
      this.plan(v, v.next, v.after);
    }
    v.cur.sample(v.u, this.pt);
    v.x = this.pt.x;
    v.z = this.pt.z;
  }

  /** the point `back` metres behind a vehicle's front, along the way it came */
  private behind(v: Vehicle, back: number, out: { x: number; z: number }) {
    const s = v.u - back;
    return s >= 0 || !v.hasPrev ? v.cur.sample(s, out) : v.prev.sample(v.prev.len + s, out);
  }

  /** Where a vehicle is drawn: its middle and heading (from two points like its axles). */
  pose(v: Vehicle, out: { x: number; z: number; yaw: number }) {
    const a = this.behind(v, v.len * 0.2, this.pa);
    const b = this.behind(v, v.len * 0.8, this.pb);
    out.x = (a.x + b.x) / 2;
    out.z = (a.z + b.z) / 2;
    out.yaw = Math.atan2(a.x - b.x, a.z - b.z);
    return out;
  }
  private at = { x: 0, z: 0, yaw: 0 };

  /** The body on its springs: the nose dips when it brakes, it leans out of a bend, and rocks to a stop. */
  private sway(v: Vehicle, yaw: number, dt: number) {
    let r = yaw - v.yaw;
    v.yaw = yaw;
    if (!(dt > 0) || Number.isNaN(r)) return;
    if (r > Math.PI) r -= 2 * Math.PI;
    else if (r < -Math.PI) r += 2 * Math.PI;
    const long = v.type >= BUS;
    const w = long ? 6.5 : 9.5;
    const pitch = v.pull * (long ? 0.0035 : 0.007);
    const roll = THREE.MathUtils.clamp((r / dt) * v.v, -8, 8) * (long ? 0.011 : 0.009);
    const n = Math.ceil(dt * 60);
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      v.dPitch += (w * w * (pitch - v.pitch) - 0.6 * w * v.dPitch) * h;
      v.dRoll += (w * w * (roll - v.roll) - 0.6 * w * v.dRoll) * h;
      v.pitch += v.dPitch * h;
      v.roll += v.dRoll * h;
    }
  }

  /** note who is in the road near the camera */
  private findWalkers(people: readonly { x: number; z: number }[], cam: THREE.Vector3) {
    this.roadCount = 0;
    const edge = this.half + HW;
    for (let i = 0; i < people.length && this.roadCount < this.road.length / 2; i++) {
      const p = people[i];
      if (Math.abs(p.x - cam.x) > RANGE || Math.abs(p.z - cam.z) > RANGE || Math.abs(p.x) > edge || Math.abs(p.z) > edge) continue;
      const fx = p.x + this.half - PITCH * Math.round((p.x + this.half) / PITCH);
      const fz = p.z + this.half - PITCH * Math.round((p.z + this.half) / PITCH);
      if (Math.abs(fx) > HW - 0.3 && Math.abs(fz) > HW - 0.3) continue;
      this.road[this.roadCount * 2] = p.x;
      this.road[this.roadCount * 2 + 1] = p.z;
      this.roadCount++;
    }
  }

  /**
   * dt: seconds since the last frame; t: the clock the traffic lights run on (their 24 s
   * cycle is in propColor.ts); hero: where to brake; people: who may be crossing
   */
  update(dt: number, t: number, hero: THREE.Vector3, people: readonly { x: number; z: number }[], cam: THREE.Vector3) {
    this.t = t;
    // first frame, or the camera jumped: fill the streets afresh
    const jumped = Math.hypot(cam.x - this.lastCam.x, cam.z - this.lastCam.z) > 90;
    this.lastCam.copy(cam);
    if (jumped) for (let i = 0; i < COUNT; i++) this.vehicles[i].active = false;
    const turn = this.frames++;
    if (jumped || turn % 3 === 0) this.findWalkers(people, cam);

    for (let i = 0; i < COUNT; i++) {
      const v = this.vehicles[i];
      let d = 0;
      let gone = 0;
      if (v.active) {
        d = Math.hypot(v.x - cam.x, v.z - cam.z);
        // (one stuck for ages, far off, is quietly moved too)
        if (d > DROP || (v.wait > 60 && d > 150)) v.active = false;
      }
      if (!v.active) {
        v.owed = 0;
        this.place(v, cam, hero, jumped);
      } else if (dt > 0) {
        // (far off, every other frame will do)
        v.owed += dt;
        if (d > 100 && dt < 0.012 && (turn + i) % 2) continue;
        this.drive(v, v.owed, hero);
        gone = v.owed;
        v.owed = 0;
      }
      if (v.active) {
        const p = this.pose(v, this.at);
        if (d < NEAR) this.sway(v, p.yaw, gone);
        else v.yaw = NaN;
        this.batch.move(this.drawn[i], this.m.makeRotationY(p.yaw).setPosition(p.x, 0, p.z), packLean(v.brake, v.pitch, v.roll));
      } else this.batch.move(this.drawn[i], null);
    }
  }
}
