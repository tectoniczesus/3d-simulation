import * as THREE from 'three';
import { CONFIG } from '../config';
import type { CityLayout } from '../world/City';
import type { Mover, Touch, World } from '../world/Collision';
import { type ChunkedSet, type Prop, type PropMaterials } from '../world/Props';
import { lampSpots } from '../world/Streets';
import { TYPES, type Traffic, type Vehicle } from '../world/Traffic';
import { assemble, crumple, groups, shift, type Frag } from './Fracture';
import { BILL, BLADE, FOOT, isPole, LAMP_POST, modelOf, prepareNext, SIGNAL, TANK } from './models';
import { Body } from './RigidBody';

/**
 * Real impacts. Anything the hero (or a flying wreck) runs into hard enough is swapped for
 * its broken-up model: how much comes apart depends on the energy of the hit, the pieces
 * share out the momentum it brought, and each one then tumbles as a rigid body. Cars,
 * buses, trucks (parked or driving), traffic lights and street lamps can all be smashed;
 * a thrown car smashes whatever it lands on in turn. Water tanks, billboards and hanging
 * signs give way after a few hits and come down on whatever is below. The hero can also pick
 * a car up whole and throw it. Far away, the city quietly mends.
 */

/** A light, a parked car, a tank or a sign standing where the city put it. */
interface Thing {
  kind: number;
  boxes: number[];
  tops: number[];
  at: THREE.Vector3;
  yaw: number;
  color: THREE.Color;
  show: (on: boolean) => void;
  broken: boolean;
  /** seconds since it broke */
  age: number;
  /** what is left standing after the last hit (a pole's foot) */
  stand: Piece | null;
  /** shots taken so far (tanks and signs hold out a little) */
  worn: number;
}

export interface Piece {
  kind: number;
  body: Body | null; // null: still bolted to the ground
  frags: Frag[];
  joints: [number, number][];
  mesh: THREE.InstancedMesh;
  color: THREE.Color;
  thing: Thing | null;
  /** a car's body, heavy enough to stop the hero and hit other things */
  big: boolean;
  age: number;
  /** seconds of smoke / of sparks left */
  smoke: number;
  /** how often it has already broken up on landing */
  hits: number;
  mover: Mover | null;
  fade: number;
  /** in the hero's hands */
  held: boolean;
  /** just thrown: seconds until it can bump into the one who threw it */
  free: number;
}

type Hittable = Thing | Vehicle | Piece;
const isVehicle = (o: unknown): o is Vehicle => !!o && typeof o === 'object' && 'cruise' in o;
const isPiece = (o: unknown): o is Piece => !!o && typeof o === 'object' && 'frags' in o;

const I = CONFIG.impact;
const UP = new THREE.Vector3(0, 1, 0);
const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();
const _w = new THREE.Vector3();
const _n = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _pose = { x: 0, z: 0, yaw: 0 };

export interface Smash {
  at: THREE.Vector3;
  /** the way the blow went */
  dir: THREE.Vector3;
  /** how violent (m/s of an armoured suit hitting it) */
  force: number;
  kind: number;
  color: THREE.Color;
  /** pieces it came apart into */
  pieces: number;
  /** it was still in one piece */
  fresh: boolean;
}

/** how much of a tank, billboard or sign a blow has to shift, and the shots it stands */
const STAND = (kind: number) => (kind === TANK ? { mass: 700, holds: 40 } : kind >= BLADE ? { mass: 110, holds: 25 } : { mass: 260, holds: 36 });
const isSign = (kind: number) => kind >= BILL;

/** a car in one piece, ready to be lifted (made once for each kind) */
interface Whole {
  frags: Frag[];
  joints: [number, number][];
  com: THREE.Vector3;
  mass: number;
  points: Float32Array;
  geo: THREE.BufferGeometry;
}

export class Wreckage {
  readonly pieces: Piece[] = [];
  private things = new Map<number, Thing | null>();
  private broken: Thing[] = [];
  private vehicleMovers = new Map<Vehicle, Mover>();
  private lamps;
  private frame = 0;
  private lastRag = new THREE.Vector3();
  private wasRag = false;
  private sweepTimer = 0;

  // hooks for effects and sound
  onSmash: (s: Smash) => void = () => {};
  /** a piece landing or hitting something: speed (m/s), mass (kg) */
  onKnock: (speed: number, at: THREE.Vector3, mass: number) => void = () => {};
  /** metal grinding along the road */
  onGrind: (at: THREE.Vector3, vel: THREE.Vector3) => void = () => {};
  onSmoke: (at: THREE.Vector3) => void = () => {};
  /** a live wire at the foot of a broken light */
  onLiveWire: (at: THREE.Vector3) => void = () => {};
  /** a car sliding through: anyone here gets out of the way or gets hit */
  onSweep: (at: THREE.Vector3, radius: number) => void = () => {};

  private speck: THREE.InstancedMesh;

  constructor(
    private scene: THREE.Object3D,
    private world: World,
    private layout: CityLayout,
    private props: { drawn: Map<Prop, { set: ChunkedSet; k: number }>; lamps: ChunkedSet; mats: Pick<PropMaterials, 'still'> },
    private traffic: Traffic | null,
    private signs: { items: { kind: string; x: number; y: number; z: number; yaw: number }[]; drawn: Map<object, { set: ChunkedSet; k: number }> } | null = null,
  ) {
    this.lamps = lampSpots(layout);
    world.onHit = (t) => this.heroHit(t);
    // a speck of wreck that is never seen: with it the start-up draw gets the shader of the
    // pieces ready, or the first crash would freeze for a fifth of a second
    const zero = new Float32Array(9);
    const speck = (this.speck = new THREE.InstancedMesh(assemble([{ pos: zero, nor: zero, col: zero, kind: new Float32Array(3) } as Frag]), props.mats.still, 1));
    speck.setMatrixAt(0, _m.identity());
    speck.setColorAt(0, new THREE.Color());
    speck.castShadow = speck.receiveShadow = true;
    speck.visible = false;
    scene.add(speck);
  }

  // ---------------------------------------------------------------- what is there to hit

  /** the breakable thing a collision box belongs to (null: a building, a tree...) */
  private thingAt(box: number): Thing | null {
    const known = this.things.get(box);
    if (known !== undefined) return known;
    let t: Thing | null = null;
    const pi = this.world.propBox.get(box);
    const li = this.world.lampBox.get(box);
    const si = this.world.signBox.get(box);
    const tops = [this.world.boxes[box].maxY];
    if (pi !== undefined) {
      const p = this.layout.props[pi];
      const d = this.props.drawn.get(p);
      if ((p.kind === 'car' || p.kind === 'signal' || p.kind === 'tank') && d) {
        const signal = p.kind === 'signal';
        t = {
          kind: signal ? SIGNAL : p.kind === 'tank' ? TANK : p.v,
          boxes: [box],
          tops,
          at: new THREE.Vector3(p.x, p.y, p.z),
          yaw: p.yaw,
          color: signal ? new THREE.Color(p.v, 0, 0) : new THREE.Color(p.c),
          show: (on) => d.set.show(d.k, on),
          broken: false,
          age: 0,
          stand: null,
          worn: 0,
        };
      }
    } else if (si !== undefined && this.signs) {
      const it = this.signs.items[si];
      const d = this.signs.drawn.get(it);
      if (d)
        t = {
          kind: (it.kind.startsWith('bill') ? BILL : BLADE) + +it.kind.slice(-1),
          boxes: [box],
          tops,
          at: new THREE.Vector3(it.x, it.y, it.z),
          yaw: it.yaw,
          color: new THREE.Color(1, 1, 1),
          show: (on) => d.set.show(d.k, on),
          broken: false,
          age: 0,
          stand: null,
          worn: 0,
        };
    } else if (li !== undefined) {
      const s = this.lamps[li];
      t = {
        kind: LAMP_POST,
        boxes: [box],
        tops,
        at: new THREE.Vector3(s.x, 0, s.z),
        yaw: Math.atan2(-s.dz, s.dx),
        color: new THREE.Color(1, 1, 1),
        show: (on) => this.props.lamps.show(li, on),
        broken: false,
        age: 0,
        stand: null,
        worn: 0,
      };
    }
    this.things.set(box, t);
    return t;
  }

  private kindOf(o: Hittable) {
    return isVehicle(o) ? o.type : o.kind;
  }

  /** how much mass a blow has to shift (a pole only gives way where it is hit) */
  private massOf(o: Hittable) {
    const kind = this.kindOf(o);
    if (isPole(kind)) return I.poleMass;
    if (isPiece(o)) return o.body?.mass ?? 1e6;
    if (kind >= TANK) return STAND(kind).mass;
    return modelOf(kind).frags.reduce((s, f) => s + f.mass, 0);
  }

  // ---------------------------------------------------------------- the hero

  /** The hero runs into something: does it break, and how much speed does that cost him? */
  private heroHit(t: Touch): number {
    const o = (t.box >= 0 ? this.thingAt(t.box) : t.mover!.owner) as Hittable | null;
    if (!o) return -1;
    const pole = isPole(this.kindOf(o)) || this.kindOf(o) >= BLADE;
    // standing on it, jumping on it, bumping into it: nothing breaks
    if (t.into < (pole ? I.poleSpeed : t.normal.y > 0.5 ? I.roofSpeed : I.carSpeed)) {
      if (isPiece(o) && o.body && t.into > 2) o.body.push(_v.copy(t.normal).multiplyScalar(-t.into * I.heroMass * 0.7), t.point);
      return -1;
    }
    return this.strike(o, t.point, t.normal, t.into, I.heroMass);
  }

  /**
   * Something of mass `m` hits `o` at `into` m/s; n: the way out of its surface. Breaks it,
   * hands over the momentum, and returns the share of the speed the other one loses.
   */
  private strike(o: Hittable, at: THREE.Vector3, n: THREE.Vector3, into: number, m: number): number {
    const M = this.massOf(o);
    const mu = (m * M) / (m + M);
    const fromAbove = n.y > 0.7; // the road pushes back
    const j = (fromAbove ? m : mu * 1.05) * into;
    const force = into * Math.sqrt((fromAbove ? m : mu) / I.heroMass);
    this.smash(o, at, _n.copy(n).negate().clone(), fromAbove ? 0 : j, force);
    return Math.min(1, j / (m * into) + (isPole(this.kindOf(o)) ? 0.04 : 0));
  }

  /** A repulsor shot (power 0..1) goes off at a point. */
  blast(at: THREE.Vector3, from: THREE.Vector3, power: number) {
    const R = 0.6 + power * 3.2;
    const hit = new Set<Hittable>();
    this.world.query(at.x - R, at.z - R, at.x + R, at.z + R, (b, i) => {
      const d = Math.hypot(at.x - THREE.MathUtils.clamp(at.x, b.minX, b.maxX), at.y - THREE.MathUtils.clamp(at.y, b.minY, b.maxY), at.z - THREE.MathUtils.clamp(at.z, b.minZ, b.maxZ));
      const t = d < R ? this.thingAt(i) : null;
      if (t) hit.add(t);
    });
    for (const m of this.world.movers) if (this.outside(m, at) < R) hit.add(m.owner as Hittable);
    const shot = new THREE.Vector3().subVectors(at, from).normalize();
    for (const p of this.pieces) {
      if (!p.body || p.big) continue;
      const d = p.body.pos.distanceTo(at);
      if (d > R * 2) continue;
      _v.subVectors(p.body.pos, at).normalize().addScaledVector(shot, 0.4).addScaledVector(UP, 0.5);
      p.body.push(_v.multiplyScalar(p.body.mass * power * 22 * (1 - d / (R * 2))), _w.copy(p.body.pos).addScaledVector(UP, -0.1));
    }
    for (const o of hit) {
      const box = isVehicle(o) || isPiece(o) ? null : this.world.boxes[o.boxes[0]];
      const mv = box ? null : isVehicle(o) ? this.vehicleMovers.get(o) : (o as Piece).mover;
      const p = at.clone();
      if (box) p.set(THREE.MathUtils.clamp(p.x, box.minX, box.maxX), THREE.MathUtils.clamp(p.y, box.minY + 0.2, box.maxY), THREE.MathUtils.clamp(p.z, box.minZ, box.maxZ));
      const near = 1 - (box ? p.distanceTo(at) : Math.max(0, mv ? this.outside(mv, at) : 0)) / R;
      const c = box ? _w.set((box.minX + box.maxX) / 2, Math.min(box.maxY, 1), (box.minZ + box.maxZ) / 2) : _w.set(mv!.x, (mv!.minY + mv!.maxY) / 2, mv!.z);
      // the blast pushes away from itself, and along the shot
      const dir = new THREE.Vector3().subVectors(c, at).setY(0).normalize().addScaledVector(shot, 0.8);
      dir.y = Math.max(dir.y, 0.25);
      dir.normalize();
      const f = power * near;
      if (!isVehicle(o) && !isPiece(o) && o.kind >= TANK) {
        // bolted down: it takes a few shots, then all of it comes loose
        o.worn += I.blastForce * f;
        if (o.worn < STAND(o.kind).holds) continue;
      }
      this.smash(o, p, dir, I.blastPush * f * f, I.blastForce * f);
    }
  }

  /** how far a point is outside a mover's box */
  private outside(m: Mover, p: THREE.Vector3) {
    const c = Math.cos(m.yaw);
    const s = Math.sin(m.yaw);
    const x = (p.x - m.x) * c - (p.z - m.z) * s;
    const z = (p.x - m.x) * s + (p.z - m.z) * c;
    return Math.hypot(Math.max(0, Math.abs(x) - m.hx), Math.max(0, m.minY - p.y, p.y - m.maxY), Math.max(0, Math.abs(z) - m.hz));
  }

  // ---------------------------------------------------------------- breaking

  /** Takes something out of its place: where it was, how it moved, and what it is made of now. */
  private take(o: Hittable) {
    const pos = new THREE.Vector3();
    const rot = new THREE.Quaternion();
    const vel = new THREE.Vector3();
    const spin = new THREE.Vector3();
    let frags: Frag[];
    let joints: [number, number][];
    let color: THREE.Color;
    let thing: Thing | null = null;
    let hits = 0;
    if (isVehicle(o)) {
      this.traffic!.pose(o, _pose);
      pos.set(_pose.x, 0, _pose.z);
      rot.setFromAxisAngle(UP, _pose.yaw);
      vel.set(Math.sin(_pose.yaw) * o.v, 0, Math.cos(_pose.yaw) * o.v);
      ({ frags, joints } = modelOf(this.kindOf(o)));
      color = o.color.clone();
      o.active = false;
      this.dropMover(o);
    } else if (isPiece(o)) {
      if (!this.pieces.includes(o)) return null;
      pos.copy(o.body ? o.body.pos : o.mesh.position);
      rot.copy(o.body ? o.body.rot : o.mesh.quaternion);
      if (o.body) {
        vel.copy(o.body.vel);
        spin.copy(o.body.spin);
      }
      ({ frags, joints, color, thing } = o);
      hits = o.hits + 1;
      this.remove(o);
    } else {
      thing = o;
      pos.copy(o.at);
      rot.setFromAxisAngle(UP, o.yaw);
      ({ frags, joints } = modelOf(this.kindOf(o)));
      color = o.color.clone();
      o.show(false);
      o.broken = true;
      o.age = 0;
      if (!this.broken.includes(o)) this.broken.push(o);
      for (const b of o.boxes) this.world.setSolid(b, false);
    }
    return { pos, rot, vel, spin, frags, joints, color, thing, hits };
  }

  private wholes: (Whole | undefined)[] = [];
  private wholeOf(kind: number): Whole {
    const known = this.wholes[kind];
    if (known) return known;
    const { frags, joints } = modelOf(kind);
    const mass = frags.reduce((s, f) => s + f.mass, 0);
    const com = new THREE.Vector3();
    for (const f of frags) com.addScaledVector(f.center, f.mass / mass);
    const own = frags.map((f) => ({ ...f, pos: f.pos.slice(), center: f.center.clone() }));
    for (const f of own) shift(f, com);
    const points = new Body(own.map((f) => f.pos), mass).points;
    return (this.wholes[kind] = { frags: own, joints, com, mass, points, geo: assemble(own) });
  }

  /** Loosens a car from the road without breaking it, so it can be thrown about. */
  private loosen(o: Hittable): Piece | null {
    if (isPiece(o)) return o.body && this.pieces.includes(o) ? o : null;
    const kind = this.kindOf(o);
    const w = this.wholeOf(kind);
    const { pos, rot, vel, color, thing } = this.take(o)!;
    const body = new Body([w.points], w.mass, 0.15, 0.55);
    body.rot.copy(rot);
    body.pos.copy(w.com).applyQuaternion(rot).add(pos);
    body.vel.copy(vel);
    const p = this.spawn(kind, w.frags, w.joints, body, color, thing, w.geo);
    p.big = true;
    this.refreshMover(p);
    return p;
  }

  // ---------------------------------------------------------------- the hero's own hands

  /** The car (or heavy piece of one) you would pick up: near, and where you look. */
  reachable(from: THREE.Vector3, forward: THREE.Vector3, reach: number): { what: Hittable; at: THREE.Vector3 } | null {
    let what: Hittable | null = null;
    let best = Infinity;
    const at = new THREE.Vector3();
    const offer = (o: Hittable, gap: number, x: number, y: number, z: number) => {
      if (gap > reach) return;
      _v.set(x, y, z).sub(from);
      const score = gap + 5 * (1 - _v.normalize().dot(forward));
      if (score >= best) return;
      best = score;
      what = o;
      at.set(x, y, z);
    };
    this.world.query(from.x - reach, from.z - reach, from.x + reach, from.z + reach, (b, i) => {
      const t = this.thingAt(i);
      if (!t || t.broken || t.kind >= SIGNAL) return;
      const gap = Math.hypot(from.x - THREE.MathUtils.clamp(from.x, b.minX, b.maxX), from.y - THREE.MathUtils.clamp(from.y, b.minY, b.maxY), from.z - THREE.MathUtils.clamp(from.z, b.minZ, b.maxZ));
      offer(t, gap, t.at.x, b.maxY * 0.6 + b.minY * 0.4, t.at.z);
    });
    for (const m of this.world.movers) {
      const o = m.owner as Hittable;
      if (isPiece(o) && (o.held || o.fade || !o.body)) continue;
      offer(o, this.outside(m, from), m.x, (m.minY + m.maxY) / 2, m.z);
    }
    return what && { what, at };
  }

  /** Pick something up. It hangs where you put it (piece.body.pos / rot) until thrown. */
  lift(o: Hittable): Piece | null {
    const p = this.loosen(o);
    if (!p) return null;
    p.held = true;
    p.fade = 0;
    this.dropMover(p);
    p.mover = null;
    return p;
  }

  /** Let go of it, at this speed. */
  release(p: Piece, vel: THREE.Vector3, spin: THREE.Vector3) {
    p.held = false;
    p.free = 0.5;
    p.age = 1;
    p.hits = Math.min(p.hits, 1);
    p.body!.reset();
    p.body!.vel.copy(vel);
    p.body!.spin.copy(spin);
  }

  /** Smash a loose piece against something it met in the air. */
  crack(p: Piece, at: THREE.Vector3, dir: THREE.Vector3, force: number) {
    this.smash(p, at, dir, 0, force);
  }

  /** The ground jumps: cars are thrown up and out, posts snap, tanks and signs come down. */
  heave(at: THREE.Vector3, radius: number, power: number) {
    const hit = new Map<Hittable, number>();
    this.world.query(at.x - radius, at.z - radius, at.x + radius, at.z + radius, (b, i) => {
      if (b.minY > at.y + 8 || b.maxY < at.y - 3) return;
      const t = this.thingAt(i);
      if (!t || t.broken) return;
      const d = Math.hypot((b.minX + b.maxX) / 2 - at.x, (b.minZ + b.maxZ) / 2 - at.z);
      if (d < radius * (t.kind < SIGNAL ? 1 : 0.5)) hit.set(t, d);
    });
    for (const m of this.world.movers) {
      const d = Math.hypot(m.x - at.x, m.z - at.z);
      const o = m.owner as Hittable;
      if (d < radius && Math.abs(m.minY - at.y) < 5 && !(isPiece(o) && o.held)) hit.set(o, d);
    }
    const out = new THREE.Vector3();
    for (const p of this.pieces) {
      if (!p.body || p.big || p.held) continue;
      out.subVectors(p.body.pos, at);
      const d = out.length();
      if (d > radius) continue;
      p.body.push(out.setY(0).normalize().setY(1).multiplyScalar(p.body.mass * 9 * power * (1 - d / radius)), _w.copy(p.body.pos).addScaledVector(UP, -0.1));
    }
    const near = [...hit].sort((a, b) => a[1] - b[1]).slice(0, 16);
    for (const [o, d] of near) {
      const k = power * (1 - d / radius);
      const c = isVehicle(o) ? new THREE.Vector3(o.x, 0.5, o.z) : isPiece(o) ? o.body!.pos.clone() : o.at.clone();
      const dir = c.clone().sub(at).setY(0);
      if (dir.lengthSq() < 0.01) dir.set(1, 0, 0);
      dir.normalize();
      const kind = this.kindOf(o);
      if (kind >= SIGNAL && !isPiece(o)) {
        this.smash(o, c.setY(c.y + 1), dir, 900 * k, 16 + 30 * k);
        continue;
      }
      if (d < 5.5 && kind < SIGNAL) {
        dir.y = 0.8;
        this.smash(o, c.addScaledVector(dir, -1), dir.normalize(), 7000 * k, 48 * power);
        continue;
      }
      const p = this.loosen(o);
      if (!p) continue;
      const b = p.body!;
      b.reset();
      // the heavier, the lower it hops
      const h = Math.min(1, 1900 / b.mass) ** 0.5;
      b.vel.addScaledVector(dir, (3 + 9 * k) * h);
      b.vel.y += (4 + 10 * k) * h;
      // tipped over, away from the blow
      b.spin.set(dir.z, 0, -dir.x).multiplyScalar((0.8 + 2.4 * k) * h).add(_v.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5));
      p.age = 1;
    }
  }

  /** Break something: a blow at `at` along `dir`, bringing j kg m/s, as violent as `force`. */
  private smash(o: Hittable, at: THREE.Vector3, dir: THREE.Vector3, j: number, force: number) {
    const kind = this.kindOf(o);
    const pole = isPole(kind);
    if (!isVehicle(o) && !isPiece(o) && o.stand) {
      this.smash(o.stand, at, dir, j, force);
      return;
    }
    const fresh = !isPiece(o);
    const was = this.take(o);
    if (!was) return;
    const { pos, rot, vel, spin, frags, joints, color, thing, hits } = was;

    // into its own frame
    const inv = _q.copy(rot).invert().clone();
    const lat = at.clone().sub(pos).applyQuaternion(inv);
    const ldir = dir.clone().applyQuaternion(inv);
    const M = frags.reduce((s, f) => s + f.mass, 0);
    const com = new THREE.Vector3();
    for (const f of frags) com.addScaledVector(f.center, f.mass / M);

    // --- what comes off: everything near enough to the blow
    const reach = pole ? (force - 8) / 22 : (force - I.tearForce) / 22;
    const dist = frags.map((f) => {
      let d2 = Infinity;
      for (let i = 0; i < f.pos.length; i += 9) d2 = Math.min(d2, (f.pos[i] - lat.x) ** 2 + (f.pos[i + 1] - lat.y) ** 2 + (f.pos[i + 2] - lat.z) ** 2);
      return Math.sqrt(d2) * f.tough * (0.85 + Math.random() * 0.3);
    });
    const off = new Set<number>();
    frags.forEach((f, i) => {
      if (dist[i] < reach && !(pole && f.id === FOOT)) off.add(f.id);
    });
    let holds = joints.filter(([a, b]) => !off.has(a) && !off.has(b));
    if (pole && !off.size) {
      // a pole snaps: at the foot if hit low down, else near the blow
      const mid = (p: [number, number]) => {
        const [a, b] = p.map((id) => frags.find((f) => f.id === id)!);
        return a && b ? (lat.y < 3 ? (a.center.y + b.center.y) / 2 : Math.abs((a.center.y + b.center.y) / 2 - lat.y) + Math.abs((a.center.x + b.center.x) / 2 - lat.x)) : Infinity;
      };
      const cut = holds.reduce((best, p) => (mid(p) < mid(best) ? p : best), holds[0]);
      holds = holds.filter((p) => p !== cut);
    }
    // the jolt runs up the pole and shears bolts on the way: arm, light heads, lamp
    if (pole) holds = holds.filter(() => Math.random() > Math.min(0.65, (force - 14) / 60));
    const sets = [...[...off].map((id) => [id]), ...groups(frags.map((f) => f.id).filter((id) => !off.has(id)), holds)];

    // --- dents, broken glass
    const depth = pole ? 0 : Math.min(0.75, Math.max(0, force - 6) * 0.014);
    const glassR = pole ? 1.6 : 0.8 + force * 0.09;
    const bent = new Map(frags.map((f) => [f.id, crumple(f, lat, ldir, depth, 0.9 + force * 0.03, glassR)]));

    // --- how fast each part leaves: the momentum shared by all, the turn it gives, and a
    // burst away from the blow for whatever tore off
    const dv = dir.clone().multiplyScalar(j / (pole ? Math.max(M, 220) : M));
    const arm = at.clone().sub(com.clone().applyQuaternion(rot).add(pos));
    const size = frags.reduce((s, f) => Math.max(s, f.center.distanceTo(com)), 0.6) * 1.3;
    const turn = new THREE.Vector3().crossVectors(arm, dv).multiplyScalar(1 / (size * size * 0.45));
    if (turn.length() > 9) turn.setLength(9);
    // a billboard's props give way behind it, so it tips out over the street; a sign peels off its wall
    const tip = new THREE.Vector3();
    if (fresh && isSign(kind)) {
      const front = new THREE.Vector3(0, 0, 1).applyQuaternion(rot);
      const back = Math.min(0, dv.dot(front));
      dv.addScaledVector(front, -back * 0.85);
      tip.copy(front).multiplyScalar(kind >= BLADE ? 1.5 : 4.5);
      if (kind < BLADE) turn.multiplyScalar(0.4).addScaledVector(_v.crossVectors(UP, front), 0.7);
    }
    const leave = sets.map((ids) => {
      const set = ids.map((id) => bent.get(id)!);
      const m = set.reduce((s, f) => s + f.mass, 0);
      const c = new THREE.Vector3();
      for (const f of set) c.addScaledVector(f.center, f.mass / m);
      const v = new THREE.Vector3();
      if (off.has(ids[0])) {
        const f = 1 - dist[frags.findIndex((g) => g.id === ids[0])] / (reach + 0.5);
        const k = force * (0.08 + 0.2 * f) * (0.6 + Math.random() * 0.7) * (m > 200 ? 0.4 : 1);
        v.subVectors(c, lat);
        if (v.lengthSq() < 0.01) v.set(Math.random() - 0.5, 0.5, Math.random() - 0.5);
        v.normalize().applyQuaternion(rot).multiplyScalar(0.75).addScaledVector(dir, 0.55);
        v.y += 0.35;
        v.multiplyScalar(k);
      }
      return { set, m, c, v, foot: pole && ids.includes(FOOT) };
    });
    // a burst can't change where the whole thing is going
    const extra = new THREE.Vector3();
    const loose = leave.reduce((s, l) => s + (l.foot ? 0 : l.m), 0);
    for (const l of leave) if (!l.foot) extra.addScaledVector(l.v, l.m / loose);
    if (pole) extra.multiplyScalar(0.3); // (the rest goes into the ground through the foot)

    for (const l of leave) {
      const keep = holds.filter(([a, b]) => l.set.some((f) => f.id === a) && l.set.some((f) => f.id === b));
      if (l.foot) {
        const p = this.spawn(kind, l.set, keep, null, color, thing);
        p.mesh.position.copy(pos);
        p.mesh.quaternion.copy(rot);
        p.smoke = kind === SIGNAL || kind === LAMP_POST ? I.liveWire : 0;
        thing!.stand = p;
        // whatever still stands is still solid
        const top = l.set.reduce((s, f) => f.pos.reduce((t, y, i) => (i % 3 === 1 && Math.abs(f.pos[i - 1]) < 0.4 ? Math.max(t, y) : t), s), 0);
        if (top > 1) {
          this.world.boxes[thing!.boxes[0]].maxY = pos.y + top;
          this.world.setSolid(thing!.boxes[0], true);
        }
        continue;
      }
      for (const f of l.set) shift(f, l.c);
      const body = new Body(l.set.map((f) => f.pos), l.m, l.m < 60 ? 0.28 : 0.15, pole ? 0.5 : 0.55);
      body.rot.copy(rot);
      body.pos.copy(l.c).applyQuaternion(rot).add(pos);
      _v.copy(body.pos).sub(pos).sub(_w.copy(com).applyQuaternion(rot));
      body.vel.copy(vel).add(dv).add(tip).add(l.v).sub(extra).add(_w.crossVectors(turn, _v)).add(_w.crossVectors(spin, _v));
      body.spin.copy(turn).add(spin);
      if (l.v.lengthSq() > 0) {
        const w = Math.min(16, 3 + force * 0.18);
        body.spin.add(_v.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(w));
      }
      const p = this.spawn(kind, l.set, keep, body, color, thing);
      p.hits = hits;
      p.big = !pole && l.m >= 250;
      // (whoever flew through a billboard is not to run into the rest of it as well)
      if (fresh && kind >= TANK) p.free = 0.8;
      if (p.big) {
        p.smoke = force > 22 && kind < SIGNAL ? 6 + force * 0.15 : 0;
        this.refreshMover(p);
      }
    }
    this.trim();
    this.onSmash({ at: at.clone(), dir: dir.clone(), force, kind, color, pieces: sets.length, fresh });
  }

  private spawn(kind: number, frags: Frag[], joints: [number, number][], body: Body | null, color: THREE.Color, thing: Thing | null, geo?: THREE.BufferGeometry): Piece {
    // (drawn as one instance, so it uses the very same shader as the parked cars)
    const mesh = new THREE.InstancedMesh(geo ?? assemble(frags), this.props.mats.still, 1);
    mesh.setMatrixAt(0, _m.identity());
    mesh.setColorAt(0, color);
    mesh.customDepthMaterial = this.speck.customDepthMaterial;
    mesh.receiveShadow = true;
    mesh.castShadow = !body || body.radius > 0.4;
    mesh.name = 'wreck';
    if (body) {
      mesh.position.copy(body.pos);
      mesh.quaternion.copy(body.rot);
    }
    this.scene.add(mesh);
    const p: Piece = { kind, body, frags, joints, mesh, color, thing, big: false, age: 0, smoke: 0, hits: 0, mover: null, fade: 0, held: false, free: 0 };
    this.pieces.push(p);
    return p;
  }

  private remove(p: Piece) {
    const i = this.pieces.indexOf(p);
    if (i < 0) return;
    this.pieces.splice(i, 1);
    this.scene.remove(p.mesh);
    if (!this.wholes.some((w) => w?.geo === p.mesh.geometry)) p.mesh.geometry.dispose();
    p.mesh.dispose();
    if (p.thing?.stand === p) p.thing.stand = null;
    this.dropMover(p);
  }

  /** too many pieces lying about: the oldest small ones go first */
  private trim() {
    let extra = this.pieces.filter((p) => !p.fade).length - I.maxPieces;
    for (const big of [false, true])
      for (const p of this.pieces) {
        if (extra <= 0) return;
        if (p.fade || p.held || !p.body || p.big !== big || (p.age < 0.5 && !big)) continue;
        p.fade = 0.01;
        extra--;
      }
  }

  // ---------------------------------------------------------------- every frame

  private dropMover(owner: unknown) {
    const ms = this.world.movers;
    const i = ms.findIndex((m) => m.owner === owner);
    if (i >= 0) ms.splice(i, 1);
    if (isVehicle(owner)) this.vehicleMovers.delete(owner);
  }

  /** the upright box the hero (and rays) collide with */
  private refreshMover(p: Piece) {
    const b = p.body!;
    _v.set(0, 0, 1).applyQuaternion(b.rot);
    if (Math.hypot(_v.x, _v.z) < 0.5) _v.set(1, 0, 0).applyQuaternion(b.rot);
    const yaw = Math.atan2(_v.x, _v.z);
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let i = 0; i < b.points.length; i += 3) {
      _v.fromArray(b.points, i).applyQuaternion(b.rot);
      const x = _v.x * c - _v.z * s;
      const z = _v.x * s + _v.z * c;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, _v.y);
      y1 = Math.max(y1, _v.y);
      z0 = Math.min(z0, z);
      z1 = Math.max(z1, z);
    }
    const mx = (x0 + x1) / 2;
    const mz = (z0 + z1) / 2;
    const m = (p.mover ??= { owner: p } as Mover);
    m.x = b.pos.x + mx * c + mz * s;
    m.z = b.pos.z - mx * s + mz * c;
    m.hx = (x1 - x0) / 2;
    m.hz = (z1 - z0) / 2;
    m.minY = b.pos.y + y0;
    m.maxY = b.pos.y + y1;
    m.yaw = yaw;
    m.vx = b.vel.x;
    m.vy = b.vel.y;
    m.vz = b.vel.z;
  }

  private vehicleMover(v: Vehicle) {
    let m = this.vehicleMovers.get(v);
    if (!m) this.vehicleMovers.set(v, (m = { owner: v, vy: 0, minY: 0 } as Mover));
    this.traffic!.pose(v, _pose);
    m.x = _pose.x;
    m.z = _pose.z;
    m.yaw = _pose.yaw;
    m.hx = v.wid / 2;
    m.hz = v.len / 2;
    m.maxY = TYPES[v.type].H;
    m.vx = Math.sin(_pose.yaw) * v.v;
    m.vz = Math.cos(_pose.yaw) * v.v;
    return m;
  }

  /** Move everything on by dt. rag: the hero is a limp body (its middle and velocity). */
  update(dt: number, hero: THREE.Vector3, heroVel: THREE.Vector3, limp: boolean, cam: THREE.Vector3) {
    if (this.frame++ % 20 === 10 && !prepareNext()) {
      // everything can break; now get the cars ready to be lifted, one at a time
      for (let k = 0; k < SIGNAL; k++)
        if (!this.wholes[k]) {
          this.wholeOf(k);
          break;
        }
    }
    if (dt > 0) {
      for (const p of this.pieces.slice()) if (p.body && this.pieces.includes(p)) this.move(p, dt);
      this.collideWrecks();
      this.hitTraffic();
      this.limpHero(hero, heroVel, limp);
      this.mend(dt, cam);
    }

    // --- what is solid round the hero
    const ms = this.world.movers;
    ms.length = 0;
    const R = 60;
    for (const p of this.pieces) if (p.mover && p.free <= 0 && Math.abs(p.mover.x - hero.x) < R && Math.abs(p.mover.z - hero.z) < R) ms.push(p.mover);
    if (this.traffic) {
      const blocked = this.traffic.blocked;
      blocked.length = 0;
      for (const p of this.pieces) {
        const m = p.mover;
        if (!m || m.minY > 2.5) continue;
        const l = Math.max(0, m.hz - m.hx);
        for (const k of [-1, 0, 1]) blocked.push(m.x + Math.sin(m.yaw) * l * k, m.z + Math.cos(m.yaw) * l * k, Math.min(m.hx, 1.3));
      }
      for (const v of this.traffic.vehicles) {
        if (v.active && Math.abs(v.x - hero.x) < R && Math.abs(v.z - hero.z) < R) ms.push(this.vehicleMover(v));
        else this.vehicleMovers.delete(v);
      }
    }
  }

  private move(p: Piece, dt: number) {
    const b = p.body!;
    if (p.held) {
      p.mesh.position.copy(b.pos);
      p.mesh.quaternion.copy(b.rot);
      return;
    }
    p.age += dt;
    p.free -= dt;
    if (p.fade) {
      p.fade += dt;
      p.mesh.scale.setScalar(Math.max(0.001, 1 - p.fade));
      if (p.fade >= 1) this.remove(p);
      return;
    }
    if (p.smoke > 0 && p.big) {
      p.smoke -= dt;
      if (Math.random() < dt * Math.min(9, p.smoke * 2)) this.onSmoke(_v.copy(b.pos).addScaledVector(UP, 0.5));
    }
    if (b.asleep) return;
    let landed: { v: number; at: THREE.Vector3; n: THREE.Vector3 } | null = null;
    b.step(dt, this.world, (box, into, at, n) => {
      const t = this.thingAt(box);
      if (t && b.mass > 60) {
        const pole = isPole(t.kind);
        const force = into * Math.sqrt((b.mass * this.massOf(t)) / (b.mass + this.massOf(t)) / I.heroMass);
        if (force > (pole ? 8 : 5)) {
          const lost = this.strike(t, at, n.clone().negate(), into, b.mass);
          b.push(_v.copy(n).multiplyScalar(lost * into * b.mass * 0.9), at);
          return false;
        }
      } else if (!t && into > 8 && (!landed || into > landed.v)) landed = { v: into, at: at.clone(), n: n.clone() };
      return true;
    });
    if (b.pos.y < -3 || !Number.isFinite(b.pos.x)) {
      this.remove(p); // sunk
      return;
    }
    p.mesh.position.copy(b.pos);
    p.mesh.quaternion.copy(b.rot);
    if (p.big) this.refreshMover(p);
    if (b.knock > 2.5) this.onKnock(b.knock, b.knockAt, b.mass);
    if (b.slide > 5 && b.mass > 15 && Math.random() < dt * (p.big ? 50 : 14)) this.onGrind(b.knockAt, b.vel);
    // a car thrown at a wall, or dropped from high up, breaks up on landing too
    const hard = landed as { v: number; at: THREE.Vector3; n: THREE.Vector3 } | null;
    const v = Math.max(hard?.v ?? 0, b.knock > 13 ? b.knock : 0);
    if (p.big && v > 9 && p.hits < 3 && p.age > 0.15) this.smash(p, (hard?.at ?? b.knockAt).clone(), (hard ? hard.n.clone() : UP.clone()), 0, v * 1.7);
  }

  /** wrecks shove each other */
  private collideWrecks() {
    const big = this.pieces.filter((p) => p.big && p.body && !p.fade && !p.held);
    for (const p of big) p.body!.leaning = false;
    for (const a of big)
      for (const b of big) {
        const A = a.body!;
        const B = b.body!;
        if (a === b || A.asleep || A.pos.distanceTo(B.pos) > A.radius + B.radius) continue;
        let deep = 0;
        for (let i = 0; i < A.points.length; i += 3) {
          _v.fromArray(A.points, i).applyQuaternion(A.rot).add(A.pos);
          const d = B.inside(_v, 0, _w);
          if (d > deep) {
            deep = d;
            _n.copy(_w);
            _pt.copy(_v);
          }
        }
        if (!deep) continue;
        A.leaning = B.leaning = true;
        const n = _n.clone();
        const at = _pt.clone();
        const vn = A.velocityAt(at, new THREE.Vector3()).sub(B.velocityAt(at, new THREE.Vector3())).dot(n);
        const share = B.mass / (A.mass + B.mass);
        A.pos.addScaledVector(n, Math.min(deep, 0.25) * share * 0.5);
        if (vn > -0.3) continue;
        const j = (-1.1 * vn) / (A.give(at, n) + B.give(at, n));
        A.push(n.multiplyScalar(j), at);
        B.push(n.negate(), at);
        this.onKnock(-vn, at, 400);
      }
  }

  /** a flying wreck and a moving car */
  private hitTraffic() {
    if (!this.traffic) return;
    for (const p of this.pieces.slice()) {
      const b = p.body;
      if (!p.big || p.held || !b || b.asleep || p.age < 0.1 || b.pos.y > 6) continue;
      for (const v of this.traffic.vehicles) {
        if (!v.active || Math.abs(v.x - b.pos.x) + Math.abs(v.z - b.pos.z) > 24) continue;
        const m = this.vehicleMover(v);
        let deep = false;
        const at = new THREE.Vector3();
        for (let i = 0; i < b.points.length && !deep; i += 3) {
          at.fromArray(b.points, i).applyQuaternion(b.rot).add(b.pos);
          deep = this.outside(m, at) === 0;
        }
        for (let k = 0; k < 8 && !deep; k++) {
          const x = (k & 1 ? 1 : -1) * m.hx;
          const z = (k & 2 ? 1 : -1) * m.hz;
          at.set(m.x + x * Math.cos(m.yaw) + z * Math.sin(m.yaw), k & 4 ? 0.9 : 0.35, m.z - x * Math.sin(m.yaw) + z * Math.cos(m.yaw));
          deep = b.inside(at, 0) > 0;
        }
        if (!deep) continue;
        const n = new THREE.Vector3(b.pos.x - m.x, 0, b.pos.z - m.z).normalize(); // out of the driving car
        const rel = b.velocityAt(at, new THREE.Vector3()).sub(_v.set(m.vx, 0, m.vz));
        const into = -rel.dot(n);
        if (into < 2.5) continue;
        const lost = this.strike(v, at, n, into, b.mass);
        b.push(n.multiplyScalar(lost * into * b.mass), at);
        return;
      }
    }
  }

  /** the hero thrown about like a doll smashes things too */
  private limpHero(hero: THREE.Vector3, vel: THREE.Vector3, limp: boolean) {
    const sp = this.lastRag.length();
    if (limp && this.wasRag && sp > I.carSpeed) {
      // what he was flying into, before it stopped him
      const at = new THREE.Vector3(hero.x, hero.y + 0.9, hero.z);
      const n = this.lastRag.clone().divideScalar(-sp);
      let found: Hittable | null = null;
      const p = at.clone().addScaledVector(n, -0.5);
      this.world.query(p.x - 0.6, p.z - 0.6, p.x + 0.6, p.z + 0.6, (b, i) => {
        if (p.y > b.minY - 0.5 && p.y < b.maxY + 0.5 && p.x > b.minX - 0.5 && p.x < b.maxX + 0.5 && p.z > b.minZ - 0.5 && p.z < b.maxZ + 0.5) found ??= this.thingAt(i);
      });
      if (!found) {
        const m = this.world.movers.find((q) => this.outside(q, p) < 0.45 && Math.hypot(this.lastRag.x - q.vx, this.lastRag.z - q.vz) > I.carSpeed && !(isPiece(q.owner) && q.owner.age < 0.5));
        found = (m?.owner as Hittable) ?? null;
      }
      const lost = sp - vel.length();
      if (found && lost > I.carSpeed * 0.6) this.strike(found, p, n, Math.min(sp, lost * 1.3), I.heroMass);
    }
    this.wasRag = limp;
    this.lastRag.copy(vel);
  }

  /** live wires, passers-by, and mending what is far out of sight */
  private mend(dt: number, cam: THREE.Vector3) {
    this.sweepTimer -= dt;
    const sweep = this.sweepTimer <= 0;
    if (sweep) this.sweepTimer = 0.12;
    for (const p of this.pieces.slice()) {
      if (!p.body && p.smoke > 0) {
        p.smoke -= dt;
        if (Math.random() < dt * 5) {
          let top = 0;
          for (const f of p.frags) top = Math.max(top, f.center.y);
          this.onLiveWire(_v.copy(p.mesh.position).addScaledVector(UP, Math.max(0.35, top + 0.2)));
        }
      }
      if (sweep && p.big && p.body && !p.body.asleep && p.body.vel.lengthSq() > 9 && p.body.pos.y < 3) this.onSweep(p.body.pos, p.body.radius * 0.6);
      const at = p.body?.pos;
      if (at && Math.hypot(at.x - cam.x, at.z - cam.z) > I.forgetDistance) this.remove(p);
    }
    for (let i = this.broken.length - 1; i >= 0; i--) {
      const t = this.broken[i];
      t.age += dt;
      if (t.age < I.mendAfter || Math.hypot(t.at.x - cam.x, t.at.z - cam.z) < I.forgetDistance) continue;
      if (t.stand) this.remove(t.stand);
      t.boxes.forEach((b, k) => {
        this.world.boxes[b].maxY = t.tops[k];
        this.world.setSolid(b, true);
      });
      t.show(true);
      t.worn = 0;
      t.broken = false;
      this.broken.splice(i, 1);
    }
  }

  /** (for tests) total momentum of everything loose */
  momentum(out = new THREE.Vector3()) {
    out.set(0, 0, 0);
    for (const p of this.pieces) if (p.body) out.addScaledVector(p.body.vel, p.body.mass);
    return out;
  }
}

const _pt = new THREE.Vector3();
