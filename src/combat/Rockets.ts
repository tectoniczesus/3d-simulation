import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { CONFIG } from '../config';
import type { Fireballs } from '../fx/Fireball';
import { makeRayHit, type World } from '../world/Collision';
import { chest, turnToward, type Fighter } from './Fighter';
import type { Flare, Flares } from './Flares';

export interface Rocket {
  /** see ROCKETS */
  kind: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  dir: THREE.Vector3;
  owner: Fighter;
  /** what it is after: someone, a flare that fooled it, a place, or nothing */
  target: Fighter | Flare | THREE.Vector3 | null;
  age: number;
  speed: number;
  phase: number;
  smoke: number;
  /** seconds since it last saw its target */
  blind: number;
  look: number;
  /** bomblets: goes off by itself at this age */
  burst: number;
  /** flies past whoever it is after by this much (m); 0: it goes for him */
  past: number;
  /** has it been decided whether the buildings fool it? */
  judged: boolean;
  /** already had its chance to fall for the flares */
  tested: Set<Flare>;
}

/** kinds of rocket, in the order Z goes through them; bomblets only come out of a cluster */
export const ROCKETS = ['HOMING', 'SWARM', 'HEAVY', 'DART', 'CLUSTER'] as const;
export const HOMING = 0;
export const SWARM = 1;
export const HEAVY = 2;
export const DART = 3;
export const CLUSTER = 4;
export const BOMBLET = 5;

const R = CONFIG.rockets;
const K = R.kinds;
/** the numbers of each kind */
export const SPECS = [K.homing, K.swarm, K.heavy, K.dart, K.cluster, K.bomblet];
const TINT = [0xffffff, 0xffc27a, 0xff6a5a, 0x8fd8ff, 0xb8e08a, 0xffb060].map((h) => new THREE.Color(h));
const MAX = 128;
const isFighter = (t: Rocket['target']): t is Fighter => !!t && 'weapons' in t;
const isFlare = (t: Rocket['target']): t is Flare => !!t && 'life' in t;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _v = new THREE.Vector3();
const _w = new THREE.Vector3();
const _u = new THREE.Vector3();
const _c = new THREE.Vector3();
const _hit = makeRayHit();
const Z = new THREE.Vector3(0, 0, 1);
const UP = new THREE.Vector3(0, 1, 0);

/** Guided rockets: kicked out of the tube, then the motor lights and they steer for the target. */
export class Rockets {
  readonly live: Rocket[] = [];
  private body: THREE.InstancedMesh;
  private flame: THREE.InstancedMesh;

  /** it goes off: where, the way out of the surface, who fired it, who it hit (if anyone), what box */
  onBlast: (at: THREE.Vector3, normal: THREE.Vector3, owner: Fighter, hit: Fighter | null, box: number, kind: number) => void = () => {};
  /** a cluster rocket opens up */
  onOpen: (at: THREE.Vector3) => void = () => {};
  /** the motor lights */
  onIgnite: (r: Rocket) => void = () => {};

  constructor(
    scene: THREE.Scene,
    private world: World,
    private flares: Flares,
    private trail: Fireballs | null,
  ) {
    // a slim body with a pointed nose and four fins, flying along +Z
    const paint = (g: THREE.BufferGeometry, hex: number) => {
      const c = new THREE.Color(hex);
      const n = g.attributes.position.count;
      const a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) c.toArray(a, i * 3);
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      return g.index ? g.toNonIndexed() : g;
    };
    const parts = [
      paint(new THREE.CylinderGeometry(0.032, 0.032, 0.42, 10).rotateX(Math.PI / 2), 0xdadde6),
      paint(new THREE.ConeGeometry(0.032, 0.12, 10).rotateX(Math.PI / 2).translate(0, 0, 0.27), 0xc22a2a),
      paint(new THREE.CylinderGeometry(0.034, 0.034, 0.03, 10).rotateX(Math.PI / 2).translate(0, 0, 0.12), 0xd4af37),
      paint(new THREE.BoxGeometry(0.17, 0.006, 0.09).translate(0, 0, -0.17), 0x3a3d48),
      paint(new THREE.BoxGeometry(0.006, 0.17, 0.09).translate(0, 0, -0.17), 0x3a3d48),
    ];
    this.body = new THREE.InstancedMesh(mergeGeometries(parts)!, new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.5, roughness: 0.4 }), MAX);
    this.flame = new THREE.InstancedMesh(
      new THREE.ConeGeometry(0.06, 1, 8).rotateX(-Math.PI / 2).translate(0, 0, -0.5),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(3.4, 2.1, 0.9) }),
      MAX,
    );
    for (const m of [this.body, this.flame]) {
      m.name = 'rockets';
      m.frustumCulled = false;
      m.count = 0;
      m.visible = false;
      for (let i = 0; i < MAX; i++) m.setColorAt(i, TINT[0]);
      scene.add(m);
    }
  }

  launch(owner: Fighter, at: THREE.Vector3, dir: THREE.Vector3, target: Fighter | THREE.Vector3 | null, phase: number, kind = HOMING) {
    if (this.live.length >= MAX) return;
    const vel = owner.player.vel.clone().addScaledVector(dir, R.eject);
    const reach = kind === CLUSTER ? K.bomblet.radius + R.scatter : SPECS[kind].radius;
    const past = Math.random() < (owner.hero ? R.accuracy.yours : R.accuracy.theirs) ? 0 : reach + THREE.MathUtils.lerp(R.pastBy[0], R.pastBy[1], Math.random());
    this.live.push({ kind, past, pos: at.clone(), vel, dir: dir.clone(), owner, target, age: 0, speed: 0, phase, smoke: 0, blind: 0, look: 0, burst: Infinity, judged: false, tested: new Set() });
  }

  /** rockets after this fighter, nearest first */
  after(f: Fighter) {
    return this.live.filter((r) => r.target === f).sort((a, b) => a.pos.distanceToSquared(f.player.pos) - b.pos.distanceToSquared(f.player.pos));
  }

  step(dt: number, fighters: Fighter[]) {
    for (let i = this.live.length - 1; i >= 0; i--) {
      const r = this.live[i];
      if (this.fly(r, dt, fighters)) this.live.splice(this.live.indexOf(r), 1);
    }
  }

  /**
   * What the seeker makes of what it sees: hidden targets are lost, and close to walls it
   * may well take one of them for the target (then it slams into that building).
   */
  private seek(r: Rocket, dt: number) {
    const t = r.target;
    if (!isFighter(t) || !t.alive) return;
    chest(t, _c);
    const d = _v.subVectors(_c, r.pos).length();
    _v.divideScalar(d || 1);
    r.look -= dt;
    if (r.look <= 0) {
      r.look = 0.05;
      r.blind = d > 3 && this.world.raycast(r.pos, _v, d - 1.5, _hit) ? r.blind + 0.05 : 0;
      if (r.blind > R.losesSight) {
        // on to where it saw you last
        r.target = _c.clone();
        return;
      }
    }
    if (_v.dot(r.dir) < 0.4) {
      r.target = null; // flown past: no second try
      return;
    }
    if (r.judged || d > R.cityLook || r.kind === CLUSTER) return;
    r.judged = true;
    const walls: THREE.Vector3[] = [];
    let near = 0;
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      _u.set(Math.sin(a), -0.12, Math.cos(a));
      if (!this.world.raycast(_c, _u, 45, _hit) || Math.abs(_hit.normal.y) > 0.5) continue;
      near++;
      // one it can reach, and far enough from you not to hurt
      if (_hit.dist < SPECS[r.kind].radius || _w.subVectors(_hit.point, r.pos).normalize().dot(r.dir) < 0.75) continue;
      walls.push(_hit.point.clone().addScaledVector(_u, 4));
    }
    if (near < 2 || !walls.length) return;
    const quick = Math.min(1, t.player.speed / 30);
    if (Math.random() < (R.cityMiss[0] + (R.cityMiss[1] - R.cityMiss[0]) * quick) * (r.owner.hero ? R.yours.city : 1)) r.target = walls[Math.floor(Math.random() * walls.length)];
  }

  /** Moves the point it steers for to one side of him, as seen from the rocket, or over him. */
  private beside(r: Rocket, at: THREE.Vector3) {
    _w.subVectors(at, r.pos).normalize();
    _u.crossVectors(_w, UP);
    if (_u.lengthSq() < 0.01) _u.set(1, 0, 0);
    _u.normalize();
    _w.crossVectors(_u, _w);
    at.addScaledVector(_u, Math.cos(r.phase) * r.past).addScaledVector(_w, Math.abs(Math.sin(r.phase)) * r.past);
  }

  /** Where it is steering for. */
  private aim(r: Rocket, out: THREE.Vector3): boolean {
    const t = r.target;
    if (!t) return false;
    if (isFighter(t)) {
      if (!t.alive) {
        r.target = null;
        return false;
      }
      chest(t, out);
      // meets it where it will be
      const time = Math.min(1.6, out.distanceTo(r.pos) / Math.max(60, r.speed));
      out.addScaledVector(t.player.vel, time * 0.85);
      if (r.past) this.beside(r, out);
      // never quite on: the faster you fly, the further off
      const off = Math.min(R.maxWander, t.player.speed * R.wander) * SPECS[r.kind].wander * (r.owner.hero ? R.yours.wander : 1);
      const a = r.age * 1.3 + r.phase;
      out.x += Math.sin(a) * off;
      out.y += Math.sin(a * 1.4 + r.phase * 2) * off * 0.7;
      out.z += Math.cos(a * 0.9 + 1) * off;
    } else if (isFlare(t)) {
      if (t.age >= t.life) {
        r.target = null;
        return false;
      }
      out.copy(t.pos);
    } else {
      out.copy(t);
      // there, or past it: straight on until it hits something
      if (_v.subVectors(out, r.pos).dot(r.dir) < 6) {
        r.target = null;
        return false;
      }
    }
    return true;
  }

  /** Burning flares near its target may draw it off (each flare gets one try). */
  private tempt(r: Rocket) {
    if (!isFighter(r.target)) return;
    let fresh: Flare | null = null;
    for (const f of this.flares.live) {
      if (f.owner !== r.target || r.tested.has(f) || f.age < 0.08) continue;
      r.tested.add(f);
      if (f.pos.distanceTo(r.pos) < CONFIG.flares.range && _v.subVectors(f.pos, r.pos).normalize().dot(r.dir) > 0.2 && (!fresh || Math.random() < 0.4)) fresh = f;
    }
    // (one roll per charge, not per flare)
    if (fresh && Math.random() < CONFIG.flares.chance * (r.owner.hero ? R.yours.flares : 1)) r.target = fresh;
  }

  /** The dart's one look: straight at where its target will be. */
  private point(r: Rocket) {
    const t = r.target;
    r.target = null;
    if (!t || isFlare(t)) return;
    if (isFighter(t)) {
      chest(t, _c);
      const far = _c.distanceTo(r.pos);
      // (and it takes a moment to get up to speed)
      _c.addScaledVector(t.player.vel, far / K.dart.speed + K.dart.speed / (2 * K.dart.accel));
      if (r.past) this.beside(r, _c);
      // (theirs are a little off)
      const off = r.owner.hero ? 0 : far * 0.035;
      _c.x += (Math.random() - 0.5) * 2 * off;
      _c.y += (Math.random() - 0.5) * 2 * off;
      _c.z += (Math.random() - 0.5) * 2 * off;
    } else _c.copy(t);
    if (_c.distanceToSquared(r.pos) > 1) r.dir.subVectors(_c, r.pos).normalize();
  }

  /** A cluster rocket comes apart: the bomblets go on the way it went, spreading out. */
  private open(r: Rocket) {
    const target = isFighter(r.target) ? r.target : null;
    for (let i = 0; i < R.bomblets && this.live.length < MAX; i++) {
      // in a ring and a few in the middle, never quite even
      const a = i * 2.4 + r.phase;
      const out = R.scatter * Math.sqrt((i + 0.5) / R.bomblets) * (0.85 + Math.random() * 0.3);
      _u.crossVectors(r.dir, _w.set(0, 1, 0));
      if (_u.lengthSq() < 0.01) _u.set(1, 0, 0);
      _u.normalize();
      _w.crossVectors(_u, r.dir);
      const vel = r.vel.clone().multiplyScalar(0.75).addScaledVector(_u, Math.cos(a) * out).addScaledVector(_w, Math.sin(a) * out);
      if (target) vel.addScaledVector(target.player.vel, 0.6);
      // (thrown up enough to still be at his height when they get there)
      if (target) vel.y += (CONFIG.gravity * R.opensAt) / (2 * vel.length());
      // thrown at someone they burst about when they reach him; else they fall to the ground
      const burst = target ? (R.opensAt / Math.max(20, r.vel.dot(r.dir) * 0.75)) * (0.85 + Math.random() * 0.3) : Infinity;
      this.live.push({ kind: BOMBLET, past: 0, pos: r.pos.clone(), vel, dir: vel.clone().normalize(), owner: r.owner, target: null, age: 0, speed: 1, phase: a, smoke: 0, blind: 0, look: 0, burst, judged: true, tested: new Set() });
    }
    this.onOpen(r.pos);
  }

  /** returns true when it is gone */
  private fly(r: Rocket, dt: number, fighters: Fighter[]): boolean {
    const before = r.age;
    const S = SPECS[r.kind];
    const bomb = r.kind === BOMBLET;
    r.age += dt;
    if (r.age > (bomb ? Math.min(4, r.burst) : R.life)) {
      this.onBlast(r.pos, _v.copy(r.dir).negate(), r.owner, null, -9, r.kind);
      return true;
    }
    if (bomb) {
      r.vel.y -= CONFIG.gravity * dt;
      r.vel.multiplyScalar(1 - 0.25 * dt);
      r.dir.copy(r.vel).normalize();
    } else if (r.age < R.ignite) {
      r.vel.y -= 6 * dt;
    } else {
      if (before < R.ignite) {
        if (r.kind === DART) this.point(r);
        r.speed = Math.max(20, r.vel.dot(r.dir));
        this.onIgnite(r);
      }
      this.tempt(r);
      this.seek(r, dt);
      // thrown forward by a fast suit, it settles back to its own speed
      r.speed = r.speed > S.speed ? Math.max(S.speed, r.speed - R.settle * dt) : Math.min(S.speed, r.speed + S.accel * dt);
      if (this.aim(r, _c)) {
        _v.subVectors(_c, r.pos);
        const d = _v.length();
        if (r.kind === CLUSTER && d < R.opensAt && r.age > 0.35) {
          this.open(r);
          return true;
        }
        _v.divideScalar(d || 1);
        // they corkscrew on the way, so a salvo doesn't fly as one
        const wide = Math.min(0.16, d / 500) * (r.kind === SWARM ? 2.2 : r.kind === HEAVY ? 0.3 : 1);
        _u.crossVectors(_v, _w.set(0, 1, 0)).normalize();
        _w.crossVectors(_u, _v);
        const a = r.age * 7 + r.phase;
        _v.addScaledVector(_u, Math.cos(a) * wide).addScaledVector(_w, Math.sin(a) * wide).normalize();
        turnToward(r.dir, _v, S.turn * (r.owner.hero ? R.yours.turn : 1) * dt);
      }
      r.vel.copy(r.dir).multiplyScalar(r.speed);
    }

    const len = r.vel.length() * dt;
    _u.copy(r.vel).normalize();
    // someone in the way? (the one it is after sets it off from a little further away)
    for (const f of fighters) {
      if (!f.alive || f === r.owner) continue;
      chest(f, _c);
      // seen from him: his own speed counts, or the two could jump past each other
      _v.subVectors(r.pos, _c);
      _w.copy(r.vel).sub(f.player.vel).multiplyScalar(dt);
      const t = THREE.MathUtils.clamp(-_v.dot(_w) / (_w.lengthSq() || 1), 0, 1);
      const d = _v.addScaledVector(_w, t).length();
      if (bomb && f.hero && r.owner.hero) continue;
      if (d < (f === r.target ? R.fuse : bomb || r.kind === HEAVY ? 2.6 : r.kind === DART ? 1.8 : 1.1) * Math.min(1.5, f.size)) {
        r.pos.addScaledVector(r.vel, dt * t);
        this.onBlast(r.pos, _v.subVectors(r.pos, _c).normalize(), r.owner, f, -3, r.kind);
        return true;
      }
    }
    if (isFlare(r.target) && r.pos.distanceTo(r.target.pos) < Math.max(R.fuse, len)) {
      this.onBlast(r.pos.copy(r.target.pos), _v.set(0, 1, 0), r.owner, null, -9, r.kind);
      return true;
    }
    if (this.world.shoot(r.pos, _u, len + 0.2, _hit)) {
      this.onBlast(_hit.point.clone(), _hit.normal.clone(), r.owner, null, _hit.box, r.kind);
      return true;
    }
    r.pos.addScaledVector(r.vel, dt);

    // a rope of smoke, fire at its root
    if (this.trail && r.age > R.ignite) {
      r.smoke += len;
      // (the many and the quick leave thinner smoke)
      const gap = r.kind === DART ? 1.6 : bomb || r.kind === SWARM ? 3 : 1.15;
      const fat = r.kind === HEAVY ? 1.9 : S.size;
      while (r.smoke > gap) {
        r.smoke -= gap;
        _v.copy(r.pos).addScaledVector(_u, -r.smoke - 0.5);
        const J = () => (Math.random() - 0.5) * 1.6;
        if (r.kind === DART) {
          // gone before you see it: what you see is the line it burns into the air
          this.trail.puff(_v, 0, 0, 0, 0, 0.32 + Math.random() * 0.12, 0.62, 1);
          if (Math.random() < 0.3) this.trail.puff(_v, J() * 0.4, J() * 0.4, J() * 0.4, 0.2, 0.7, 0.45, 0.1);
          continue;
        }
        // (a swarm starts to smoke a little way off, out of your eyes)
        if (r.kind === SWARM && r.age < 0.4) continue;
        this.trail.puff(_v, J(), J() + 0.4, J(), 0, (0.9 + Math.random() * 0.7) * Math.min(1, fat), (0.85 + Math.random() * 0.5) * fat, 0.1);
        if (Math.random() < 0.5) this.trail.puff(_v, r.vel.x * 0.4, r.vel.y * 0.4, r.vel.z * 0.4, 0, 0.09, 0.8 * fat, 1);
      }
    }
    return false;
  }

  /** eye: where the camera is */
  draw(eye: THREE.Vector3) {
    const n = this.live.length;
    this.body.visible = this.flame.visible = n > 0;
    this.body.count = this.flame.count = n;
    this.live.forEach((r, i) => {
      _q.setFromUnitVectors(Z, r.dir);
      // easier to see in the air than in the tube, and bigger the further off it is
      const far = 1 + Math.min(1, r.age * 3) * THREE.MathUtils.clamp(r.pos.distanceTo(eye) / 5 - 1, 2, 9);
      const S = SPECS[r.kind];
      const k = far * S.size;
      // (a heavy one is fat, a dart long and thin)
      const wide = k * (r.kind === HEAVY || r.kind === CLUSTER ? 1.5 : r.kind === BOMBLET ? 1.8 : r.kind === DART ? 0.75 : 1);
      this.body.setMatrixAt(i, _m.compose(r.pos, _q, _s.set(wide, wide, r.kind === DART ? k * 1.5 : k)));
      this.body.setColorAt(i, TINT[r.kind]);
      const lit = r.age > R.ignite && r.kind !== BOMBLET ? 1 : 0;
      _v.copy(r.dir).multiplyScalar(-0.21 * k).add(r.pos);
      this.flame.setMatrixAt(i, _m.compose(_v, _q, _s.set(k * lit, k * lit, lit * (1.3 + Math.random() * 0.8) * (r.kind === DART ? 5 : S.size))));
    });
    if (n) this.body.instanceColor!.needsUpdate = true;
    this.body.instanceMatrix.needsUpdate = this.flame.instanceMatrix.needsUpdate = true;
  }
}
