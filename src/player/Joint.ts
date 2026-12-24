import * as THREE from 'three';

const _e = new THREE.Euler();
const _d = new THREE.Quaternion();

/**
 * A joint driven by a damped spring toward its pose target, so the body has
 * momentum: limbs overshoot and settle, lag behind sudden moves, and react to the
 * body's acceleration (inertia) instead of snapping into poses.
 */
export class Joint {
  readonly angle = new THREE.Vector3();
  readonly vel = new THREE.Vector3();
  readonly target = new THREE.Vector3();
  /**
   * How a change in the body's velocity (body space, m/s) kicks this joint's
   * angular velocity: rows are the x, y, z rotation axes, columns the velocity axes.
   */
  inertia: number[] = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  /** limits on the x rotation (elbows / knees don't bend backwards) */
  minX = -Infinity;
  maxX = Infinity;
  /** tensed: this many times stiffer than usual (an arm that holds a weapon up) */
  tense = 1;

  constructor(
    readonly obj: THREE.Object3D,
    private k: number,
    private zeta: number,
  ) {}

  kick(dv: THREE.Vector3, scale: number) {
    const m = this.inertia;
    this.vel.x += (m[0] * dv.x + m[1] * dv.y + m[2] * dv.z) * scale;
    this.vel.y += (m[3] * dv.x + m[4] * dv.y + m[5] * dv.z) * scale;
    this.vel.z += (m[6] * dv.x + m[7] * dv.y + m[8] * dv.z) * scale;
  }

  step(dt: number, stiffness: number) {
    const k = this.k * stiffness * this.tense;
    const c = 2 * Math.sqrt(k) * this.zeta;
    const a = this.angle;
    const v = this.vel;
    const t = this.target;
    v.x += (k * (t.x - a.x) - c * v.x) * dt;
    v.y += (k * (t.y - a.y) - c * v.y) * dt;
    v.z += (k * (t.z - a.z) - c * v.z) * dt;
    a.addScaledVector(v, dt);
    if (a.x < this.minX) {
      a.x = this.minX;
      if (v.x < 0) v.x *= -0.3;
    } else if (a.x > this.maxX) {
      a.x = this.maxX;
      if (v.x > 0) v.x *= -0.3;
    }
  }

  apply() {
    this.obj.rotation.set(this.angle.x, this.angle.y, this.angle.z);
  }

  /** Put the joint straight at an angle (w < 1 blends from where it is). */
  force(x: number, y: number, z: number, w: number) {
    const a = this.angle;
    a.set(a.x + (x - a.x) * w, a.y + (y - a.y) * w, a.z + (z - a.z) * w);
    this.vel.set(0, 0, 0);
    this.apply();
  }

  /** Take over whatever rotation the object was given from outside. */
  sync() {
    _e.setFromQuaternion(this.obj.quaternion);
    this.angle.set(_e.x, _e.y, _e.z);
    this.vel.multiplyScalar(0.5);
  }

  set(x: number, y = 0, z = 0) {
    this.target.set(x, y, z);
  }
}

/** One number on a damped spring: w = how quick (rad/s), z = how damped (1 = no overshoot). */
export class Spring {
  v = 0;
  constructor(
    public x: number,
    private w: number,
    private z: number,
  ) {}

  step(dt: number, to: number, w = this.w) {
    const n = Math.max(1, Math.ceil(dt * 240));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      this.v += (w * w * (to - this.x) - 2 * w * this.z * this.v) * h;
      this.x += this.v * h;
    }
    return this.x;
  }
}

/**
 * A rotation on a damped spring. It takes the short way round to its goal whatever the
 * angles are, lags behind, overshoots a little, and can be knocked off (w).
 */
export class Swivel {
  readonly q = new THREE.Quaternion();
  /** turning at (rad/s, about axes of the space it turns in) */
  readonly w = new THREE.Vector3();
  /** how far it still was from the goal (rad) */
  off = 0;

  step(dt: number, goal: THREE.Quaternion, omega: number, zeta: number) {
    const n = Math.max(1, Math.ceil(dt * 240));
    const h = dt / n;
    const w = this.w;
    for (let i = 0; i < n; i++) {
      _d.copy(this.q).invert().premultiply(goal);
      if (_d.w < 0) _d.set(-_d.x, -_d.y, -_d.z, -_d.w);
      const s = Math.hypot(_d.x, _d.y, _d.z);
      this.off = 2 * Math.atan2(s, _d.w);
      const f = (s > 1e-6 ? this.off / s : 2) * omega * omega * h;
      const c = Math.max(0, 1 - 2 * omega * zeta * h);
      w.set(w.x * c + _d.x * f, w.y * c + _d.y * f, w.z * c + _d.z * f);
      const a = w.length() * h;
      if (a < 1e-9) continue;
      const k = Math.sin(a / 2) / (a / h);
      this.q.premultiply(_d.set(w.x * k, w.y * k, w.z * k, Math.cos(a / 2))).normalize();
    }
  }
}
