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

const _v = new THREE.Vector3();
const _w = new THREE.Vector3();
const _r = new THREE.Vector3();
const _n = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _m = new THREE.Matrix4();

export class Ragdoll {
  readonly p = LOCAL.map(() => new THREE.Vector3());
  private prev = LOCAL.map(() => new THREE.Vector3());
  private normals = LOCAL.map(() => new THREE.Vector3());
  private hit = LOCAL.map(() => false);
  private rest: number[];
  private minDist: number[];
  /** seconds since the ragdoll started */
  time = 0;
  /** seconds the ragdoll has been (nearly) still */
  stillTime = 0;
  /** fastest joint speed this step (m/s) */
  maxSpeed = 0;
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

  step(dt: number, world: World) {
    const R = CONFIG.ragdoll;
    const g = CONFIG.gravity * dt * dt;
    this.time += dt;
    this.maxSpeed = 0;
    this.impact = 0;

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

    for (let iter = 0; iter < R.iterations; iter++) {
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

    if (this.maxSpeed < R.settleSpeed) this.stillTime += dt;
    else this.stillTime = 0;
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
