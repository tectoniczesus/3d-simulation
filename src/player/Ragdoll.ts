import * as THREE from 'three';
import { CONFIG } from '../config';
import type { World } from '../world/Collision';

/**
 * Verlet ragdoll: 15 point "joints" held together by distance constraints
 * ("sticks"), each joint a small sphere that collides with the city.
 *
 * Joint positions are in body space (+Y head, +Z facing, +X right), matching
 * the hero's rig (HeroModel RIG), with the origin at the body center.
 */
export const J = {
  head: 0,
  neck: 1,
  pelvis: 2,
  shL: 3,
  elL: 4,
  haL: 5,
  shR: 6,
  elR: 7,
  haR: 8,
  hipL: 9,
  knL: 10,
  ftL: 11,
  hipR: 12,
  knR: 13,
  ftR: 14,
} as const;

const LOCAL: [number, number, number][] = [
  [0, 0.72, 0], // head
  [0, 0.5, 0], // neck
  [0, -0.05, 0], // pelvis
  [-0.228, 0.45, 0], // shoulder L
  [-0.228, 0.16, 0], // elbow L
  [-0.228, -0.147, 0], // hand L (palm)
  [0.228, 0.45, 0], // shoulder R
  [0.228, 0.16, 0], // elbow R
  [0.228, -0.147, 0], // hand R
  [-0.1, -0.11, 0], // hip L
  [-0.1, -0.51, 0], // knee L
  [-0.1, -0.87, 0], // foot L (ankle)
  [0.1, -0.11, 0], // hip R
  [0.1, -0.51, 0], // knee R
  [0.1, -0.87, 0], // foot R (ankle)
];

const RADII = [0.19, 0.12, 0.18, 0.1, 0.08, 0.08, 0.1, 0.08, 0.08, 0.1, 0.09, 0.09, 0.1, 0.09, 0.09];

/** Rigid sticks: bones plus cross-braces that keep the torso and head in shape. */
const STICKS: [number, number][] = [
  [J.head, J.neck],
  [J.head, J.shL],
  [J.head, J.shR],
  [J.head, J.pelvis],
  [J.neck, J.pelvis],
  [J.neck, J.shL],
  [J.neck, J.shR],
  [J.shL, J.shR],
  [J.pelvis, J.hipL],
  [J.pelvis, J.hipR],
  [J.hipL, J.hipR],
  [J.shL, J.hipL],
  [J.shR, J.hipR],
  [J.shL, J.hipR],
  [J.shR, J.hipL],
  [J.shL, J.elL],
  [J.elL, J.haL],
  [J.shR, J.elR],
  [J.elR, J.haR],
  [J.hipL, J.knL],
  [J.knL, J.ftL],
  [J.hipR, J.knR],
  [J.knR, J.ftR],
];

/** Elbows/knees can bend but not fold completely: [start, middle, end]. */
const LIMITS: [number, number, number][] = [
  [J.shL, J.elL, J.haL],
  [J.shR, J.elR, J.haR],
  [J.hipL, J.knL, J.ftL],
  [J.hipR, J.knR, J.ftR],
];

/** where the limbs go to protect him: [joint, x, y, z] in body space */
const BRACE: [number, number, number, number][] = [
  [J.elL, -0.3, 0.25, 0.2],
  [J.haL, -0.12, 0.5, 0.32],
  [J.elR, 0.3, 0.25, 0.2],
  [J.haR, 0.12, 0.5, 0.32],
  [J.knL, -0.12, -0.35, 0.35],
  [J.ftL, -0.12, -0.62, 0.13],
  [J.knR, 0.12, -0.35, 0.35],
  [J.ftR, 0.12, -0.62, 0.13],
];
const TRUNK = [J.head, J.neck, J.pelvis, J.shL, J.shR, J.hipL, J.hipR];

const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _w = new THREE.Vector3();
const _r = new THREE.Vector3();
const _n = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _right = new THREE.Vector3();
const _d = new THREE.Vector3();
const _f = new THREE.Vector3();

/** Hinges [start, middle, end, side]: knees point forward of the body, elbows back. */
const HINGES: [number, number, number, number][] = [
  [J.hipL, J.knL, J.ftL, 1],
  [J.hipR, J.knR, J.ftR, 1],
  [J.shL, J.elL, J.haL, -1],
  [J.shR, J.elR, J.haR, -1],
];

export class Ragdoll {
  readonly p = LOCAL.map(() => new THREE.Vector3());
  private prev = LOCAL.map(() => new THREE.Vector3());
  private normals = LOCAL.map(() => new THREE.Vector3());
  private hit = LOCAL.map(() => false);
  private airTime = 0;
  private rest: number[];
  private minDist: number[];
  /** seconds since the ragdoll started */
  time = 0;
  /** seconds the ragdoll has been (nearly) still */
  stillTime = 0;
  /** fastest joint speed this step (m/s) */
  maxSpeed = 0;
  /** 1: alive, he tucks in while he tumbles through the air; 0: limp */
  muscle = 1;
  /** hardest hit this step (m/s into a surface), for camera shake */
  impact = 0;

  constructor() {
    const v = (i: number) => new THREE.Vector3(...LOCAL[i]);
    this.rest = STICKS.map(([a, b]) => v(a).distanceTo(v(b)));
    this.minDist = LIMITS.map(([a, m, b]) => 0.55 * (v(a).distanceTo(v(m)) + v(m).distanceTo(v(b))));
  }

  /** Spawns the ragdoll in the given body pose, moving with vel and tumbling a bit. */
  start(center: THREE.Vector3, rotation: THREE.Quaternion, vel: THREE.Vector3, dt: number) {
    const spin = CONFIG.ragdoll.spin * (0.5 + Math.min(vel.length() / 30, 1));
    _w.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize().multiplyScalar(spin);
    for (let i = 0; i < LOCAL.length; i++) {
      this.p[i].set(...LOCAL[i]).applyQuaternion(rotation).add(center);
      _r.subVectors(this.p[i], center);
      _v.crossVectors(_w, _r).add(vel);
      this.prev[i].copy(this.p[i]).addScaledVector(_v, -dt);
    }
    this.time = 0;
    this.stillTime = 0;
  }

  /** A blast: every joint is thrown at about v (m/s), some more than others, so the body tumbles. */
  push(v: THREE.Vector3) {
    this.stillTime = 0;
    for (const p of this.prev) p.addScaledVector(v, -(0.6 + Math.random() * 0.8) / CONFIG.physicsHz);
  }

  /** Sets the whole body turning, about its middle (rad/s, world axes). */
  tumble(w: THREE.Vector3) {
    _c.copy(this.p[J.pelvis]).lerp(this.p[J.neck], 0.4);
    for (let i = 0; i < this.p.length; i++) this.prev[i].addScaledVector(_v.crossVectors(w, _r.subVectors(this.p[i], _c)), -1 / CONFIG.physicsHz);
  }

  /** In the air: arms up before the face, knees drawn in. What the limbs gain the trunk gives. */
  private brace(amount: number) {
    this.torsoRotation(_q);
    _c.copy(this.p[J.pelvis]).lerp(this.p[J.neck], 0.4);
    _w.set(0, 0, 0);
    for (const [i, x, y, z] of BRACE) {
      _v.set(x, y - 0.17, z).applyQuaternion(_q).add(_c).sub(this.p[i]).multiplyScalar(amount);
      this.p[i].add(_v);
      _w.add(_v);
    }
    _w.divideScalar(-7);
    for (const i of TRUNK) this.p[i].add(_w);
  }

  /** Held up by the chest at a place that moves at v: the limbs swing after it. */
  carry(at: THREE.Vector3, v: THREE.Vector3) {
    const h = 1 / CONFIG.physicsHz;
    this.stillTime = 0;
    _r.lerpVectors(this.p[J.neck], this.p[J.pelvis], 0.4);
    _r.subVectors(at, _r);
    for (let i = 0; i < this.p.length; i++) {
      // how it swings, about the hand; then the hand's own way
      _v.subVectors(this.p[i], this.prev[i]);
      if (_v.length() > 0.4) _v.setLength(0.4);
      _v.lerp(_w.copy(v).multiplyScalar(h), 0.12);
      this.p[i].add(_r);
      this.prev[i].copy(this.p[i]).sub(_v);
    }
  }

  /** Every joint moves at v from now on. */
  launch(v: THREE.Vector3) {
    this.stillTime = 0;
    for (let i = 0; i < this.p.length; i++) this.prev[i].copy(this.p[i]).addScaledVector(v, -(0.94 + Math.random() * 0.12) / CONFIG.physicsHz);
  }

  step(dt: number, world: World) {
    const R = CONFIG.ragdoll;
    this.time += dt;
    this.impact = 0;
    // lying still for a while: asleep, so it can't creep or shiver
    if (this.stillTime > R.sleepAfter) {
      this.stillTime += dt;
      this.maxSpeed = 0;
      for (let i = 0; i < this.p.length; i++) this.prev[i].copy(this.p[i]);
      return;
    }

    // fast throws are cut into pieces so no joint skips through a wall
    let fastest = 0;
    for (let i = 0; i < this.p.length; i++) fastest = Math.max(fastest, this.p[i].distanceTo(this.prev[i]));
    const n = Math.min(8, Math.max(1, Math.ceil(fastest / R.maxMoveStep)));
    if (n > 1) this.scaleStep(1 / n);
    for (let k = 0; k < n; k++) this.substep(dt / n, world, n > 1 ? Math.max(3, Math.ceil(R.iterations / n)) : R.iterations);
    if (n > 1) this.scaleStep(n);

    // nearly still: bleed off the last shiver
    if (this.maxSpeed < R.settleSpeed) for (let i = 0; i < this.p.length; i++) this.prev[i].lerp(this.p[i], R.restDamping);

    if (this.maxSpeed < R.settleSpeed) this.stillTime += dt;
    else this.stillTime = 0;
  }

  /** Stretches the implied velocity (current - previous) to a longer or shorter step. */
  private scaleStep(k: number) {
    for (let i = 0; i < this.p.length; i++) this.prev[i].lerpVectors(this.p[i], this.prev[i], k);
  }

  private substep(dt: number, world: World, iterations: number) {
    const R = CONFIG.ragdoll;
    const g = CONFIG.gravity * dt * dt;
    this.maxSpeed = 0;

    // integrate (Verlet: velocity is implied by current - previous position)
    for (let i = 0; i < this.p.length; i++) {
      const p = this.p[i];
      _v.subVectors(p, this.prev[i]);
      const speed = _v.length() / dt;
      _v.multiplyScalar(Math.max(0, 1 - CONFIG.player.airDrag * speed * dt));
      this.prev[i].copy(p);
      p.add(_v);
      p.y -= g;
      this.hit[i] = false;
    }

    // (not once he touches something, or the last stretch: then he just lies there)
    const m = this.muscle * CONFIG.ragdoll.brace * Math.min(1, Math.max(0, (this.airTime - 0.08) * 6)) * Math.min(1, this.time * 3);
    if (m > 0) this.brace(m * dt * CONFIG.physicsHz);

    for (let iter = 0; iter < iterations; iter++) {
      this.bendRightWay();
      for (let s = 0; s < STICKS.length; s++) {
        const [ia, ib] = STICKS[s];
        this.satisfy(ia, ib, this.rest[s], false);
      }
      for (let l = 0; l < LIMITS.length; l++) {
        const [ia, , ib] = LIMITS[l];
        this.satisfy(ia, ib, this.minDist[l], true);
      }
      for (let i = 0; i < this.p.length; i++) {
        if (world.resolveSphere(this.p[i], RADII[i], _n)) {
          this.hit[i] = true;
          this.normals[i].copy(_n);
        }
      }
    }

    this.airTime = this.hit.includes(true) ? 0 : this.airTime + dt;
    // friction and bounce for joints touching something
    for (let i = 0; i < this.p.length; i++) {
      _v.subVectors(this.p[i], this.prev[i]);
      if (this.hit[i]) {
        const n = this.normals[i];
        let vn = _v.dot(n);
        _a.copy(_v).addScaledVector(n, -vn).multiplyScalar(1 - R.friction);
        if (vn < 0) {
          this.impact = Math.max(this.impact, -vn / dt);
          vn = -vn * R.bounce;
        }
        _v.copy(_a).addScaledVector(n, vn);
        this.prev[i].copy(this.p[i]).sub(_v);
      }
      this.maxSpeed = Math.max(this.maxSpeed, _v.length() / dt);
    }
  }

  /** Knees and elbows only fold the way a body's do. */
  private bendRightWay() {
    _right.subVectors(this.p[J.shR], this.p[J.shL]).normalize();
    for (let h = 0; h < HINGES.length; h++) {
      const [ia, ib, ic, side] = HINGES[h];
      const a = this.p[ia];
      const b = this.p[ib];
      const c = this.p[ic];
      _d.subVectors(c, a).normalize();
      _f.crossVectors(_d, _right);
      const len = _f.length();
      if (len < 0.3) continue; // limb pointing sideways: no clear front
      _f.multiplyScalar(side / len);
      _r.subVectors(b, a);
      const bend = _r.addScaledVector(_d, -_r.dot(_d)).dot(_f);
      if (bend >= 0) continue;
      const push = -bend * CONFIG.ragdoll.hinge * Math.min(1, len * 1.5);
      b.addScaledVector(_f, push * 0.66);
      a.addScaledVector(_f, -push * 0.17);
      c.addScaledVector(_f, -push * 0.17);
    }
  }

  /** Move two joints toward (or, for minOnly, away from) the given distance. */
  private satisfy(ia: number, ib: number, len: number, minOnly: boolean) {
    const a = this.p[ia];
    const b = this.p[ib];
    _a.subVectors(b, a);
    const d = _a.length();
    if (d < 1e-6) return;
    if (minOnly && d >= len) return;
    const k = (0.5 * (d - len)) / d;
    a.addScaledVector(_a, k);
    b.addScaledVector(_a, -k);
  }

  velocity(out: THREE.Vector3, dt: number) {
    return out.subVectors(this.p[J.pelvis], this.prev[J.pelvis]).divideScalar(dt);
  }

  /** Torso orientation (for drawing the body and for getting up smoothly). */
  torsoRotation(out: THREE.Quaternion) {
    const up = _a.subVectors(this.p[J.neck], this.p[J.pelvis]).normalize();
    const right = _b.subVectors(this.p[J.shR], this.p[J.shL]);
    right.addScaledVector(up, -right.dot(up)).normalize();
    const fwd = _c.crossVectors(right, up);
    _m.makeBasis(right, up, fwd);
    return out.setFromRotationMatrix(_m);
  }
}
