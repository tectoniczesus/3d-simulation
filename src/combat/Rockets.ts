import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { CONFIG } from '../config';
import type { Fireballs } from '../fx/Fireball';
import { makeRayHit, type World } from '../world/Collision';
import { chest, turnToward, type Fighter } from './Fighter';
import type { Flare, Flares } from './Flares';

export interface Rocket {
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
  /** has it been decided whether the buildings fool it? */
  judged: boolean;
  /** ...and whether the roof its target hides under does? */
  foiled: boolean;
  /** already had its chance to fall for the flares */
  tested: Set<Flare>;
}

const R = CONFIG.rockets;
const MAX = 48;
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
  onBlast: (at: THREE.Vector3, normal: THREE.Vector3, owner: Fighter, hit: Fighter | null, box: number) => void = () => {};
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
      scene.add(m);
    }
  }

  launch(owner: Fighter, at: THREE.Vector3, dir: THREE.Vector3, target: Fighter | THREE.Vector3 | null, phase: number) {
    if (this.live.length >= MAX) return;
    const vel = owner.player.vel.clone().addScaledVector(dir, R.eject);
    this.live.push({ pos: at.clone(), vel, dir: dir.clone(), owner, target, age: 0, speed: 0, phase, smoke: 0, blind: 0, look: 0, judged: false, foiled: false, tested: new Set() });
  }

  /** rockets after this fighter, nearest first */
  after(f: Fighter) {
    return this.live.filter((r) => r.target === f).sort((a, b) => a.pos.distanceToSquared(f.player.pos) - b.pos.distanceToSquared(f.player.pos));
  }

  step(dt: number, fighters: Fighter[]) {
    for (let i = this.live.length - 1; i >= 0; i--) {
      const r = this.live[i];
      if (this.fly(r, dt, fighters)) this.live.splice(i, 1);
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
    if (d > R.cityLook) return;
    // inside a building (see world/Gates.ts) it has walls all round it to choose from
    const under = !r.foiled && this.world.raycast(_c, UP, 40, _hit);
    if (r.judged && !under) return;
    r.judged = true;
    if (under) r.foiled = true;
    const walls: THREE.Vector3[] = [];
    let near = 0;
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      _u.set(Math.sin(a), -0.12, Math.cos(a));
      if (!this.world.raycast(_c, _u, 45, _hit) || Math.abs(_hit.normal.y) > 0.5) continue;
      near++;
      // one it can reach, and far enough from you not to hurt
      if (_hit.dist < R.blastRadius || _w.subVectors(_hit.point, r.pos).normalize().dot(r.dir) < 0.75) continue;
      walls.push(_hit.point.clone().addScaledVector(_u, 4));
    }
    if (near < 2 || !walls.length) return;
    const quick = Math.min(1, t.player.speed / 30);
    if (Math.random() < (under ? R.coverMiss : 0) || Math.random() < R.cityMiss[0] + (R.cityMiss[1] - R.cityMiss[0]) * quick) r.target = walls[Math.floor(Math.random() * walls.length)];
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
      // never quite on: the faster you fly, the further off
      const off = Math.min(R.maxWander, t.player.speed * R.wander);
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
    if (fresh && Math.random() < CONFIG.flares.chance) r.target = fresh;
  }

  /** returns true when it is gone */
  private fly(r: Rocket, dt: number, fighters: Fighter[]): boolean {
    const before = r.age;
    r.age += dt;
    if (r.age > R.life) {
      this.onBlast(r.pos, _v.copy(r.dir).negate(), r.owner, null, -9);
      return true;
    }
    if (r.age < R.ignite) {
      r.vel.y -= 6 * dt;
    } else {
      if (before < R.ignite) {
        r.speed = Math.max(20, r.vel.dot(r.dir));
        this.onIgnite(r);
      }
      this.tempt(r);
      this.seek(r, dt);
      // thrown forward by a fast suit, it settles back to its own speed
      r.speed = r.speed > R.speed ? Math.max(R.speed, r.speed - R.settle * dt) : Math.min(R.speed, r.speed + R.accel * dt);
      if (this.aim(r, _c)) {
        _v.subVectors(_c, r.pos);
        const d = _v.length();
        _v.divideScalar(d || 1);
        // they corkscrew on the way, so a salvo doesn't fly as one
        const wide = Math.min(0.16, d / 500);
        _u.crossVectors(_v, _w.set(0, 1, 0)).normalize();
        _w.crossVectors(_u, _v);
        const a = r.age * 7 + r.phase;
        _v.addScaledVector(_u, Math.cos(a) * wide).addScaledVector(_w, Math.sin(a) * wide).normalize();
        turnToward(r.dir, _v, R.turnRate * dt);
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
      if (d < (f === r.target ? R.fuse : 1.1) * Math.min(1.5, f.size)) {
        r.pos.addScaledVector(r.vel, dt * t);
        this.onBlast(r.pos, _v.subVectors(r.pos, _c).normalize(), r.owner, f, -3);
        return true;
      }
    }
    if (isFlare(r.target) && r.pos.distanceTo(r.target.pos) < Math.max(R.fuse, len)) {
      this.onBlast(r.pos.copy(r.target.pos), _v.set(0, 1, 0), r.owner, null, -9);
      return true;
    }
    if (this.world.shoot(r.pos, _u, len + 0.2, _hit)) {
      this.onBlast(_hit.point.clone(), _hit.normal.clone(), r.owner, null, _hit.box);
      return true;
    }
    r.pos.addScaledVector(r.vel, dt);

    // a rope of smoke, fire at its root
    if (this.trail && r.age > R.ignite) {
      r.smoke += len;
      const gap = 1.15;
      while (r.smoke > gap) {
        r.smoke -= gap;
        _v.copy(r.pos).addScaledVector(_u, -r.smoke - 0.5);
        const J = () => (Math.random() - 0.5) * 1.6;
        this.trail.puff(_v, J(), J() + 0.4, J(), 0, 0.9 + Math.random() * 0.7, 0.85 + Math.random() * 0.5, 0.1);
        if (Math.random() < 0.5) this.trail.puff(_v, r.vel.x * 0.4, r.vel.y * 0.4, r.vel.z * 0.4, 0, 0.09, 0.8, 1);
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
      const k = 1 + Math.min(1, r.age * 3) * THREE.MathUtils.clamp(r.pos.distanceTo(eye) / 5 - 1, 2, 9);
      this.body.setMatrixAt(i, _m.compose(r.pos, _q, _s.setScalar(k)));
      const lit = r.age > R.ignite ? 1 : 0;
      _v.copy(r.dir).multiplyScalar(-0.21 * k).add(r.pos);
      this.flame.setMatrixAt(i, _m.compose(_v, _q, _s.set(k * lit, k * lit, lit * (1.3 + Math.random() * 0.8))));
    });
    this.body.instanceMatrix.needsUpdate = this.flame.instanceMatrix.needsUpdate = true;
  }
}
