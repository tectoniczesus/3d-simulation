import * as THREE from 'three';
import { CONFIG } from '../config';
import type { AABB, World } from '../world/Collision';

/**
 * Tumbling pieces: rigid bodies with mass, spin and friction, resting on their outermost
 * points. Contacts are solved with impulses (Coulomb friction), so a hit off-centre spins
 * a body and a sliding one digs in, tips and settles by itself.
 */

const _p = new THREE.Vector3();
const _r = new THREE.Vector3();
const _rv = new THREE.Vector3();
const _t = new THREE.Vector3();
const _c = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _qi = new THREE.Quaternion();
// (for solve(), which nothing interrupts)
const _N = new THREE.Vector3();
const _at = new THREE.Vector3();
const _j = new THREE.Vector3();
const _tang = new THREE.Vector3();
const _out = new THREE.Vector3();

/** directions in which a body's outermost points are looked for */
const DIRS: THREE.Vector3[] = [];
for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) if (x || y || z) DIRS.push(new THREE.Vector3(x, y, z).normalize());

const MAX_CONTACTS = 24;
const STEP = 1 / 120;

export class Body {
  readonly pos = new THREE.Vector3();
  readonly rot = new THREE.Quaternion();
  readonly vel = new THREE.Vector3();
  /** spin, radians per second about each world axis */
  readonly spin = new THREE.Vector3();
  /** outermost points, about the centre of mass */
  readonly points: Float32Array;
  /** the box round the points (in the body's own frame) */
  readonly min = new THREE.Vector3(Infinity, Infinity, Infinity);
  readonly max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
  readonly radius: number;
  /** inverse moments of inertia about the body's own axes */
  private readonly inv = new THREE.Vector3();
  asleep = false;
  private still = 0;
  /** seconds spent lying against something: rocking dies out */
  private worn = 0;
  /** resting against another loose body (set from outside after each step) */
  leaning = false;
  /** touching something after the last step */
  touching = false;
  /** hardest knock (m/s) of the last step, and where */
  knock = 0;
  readonly knockAt = new THREE.Vector3();
  /** fastest sliding contact (m/s) of the last step */
  slide = 0;

  // contacts of the current step
  private n = 0;
  private cp = new Float32Array(MAX_CONTACTS * 3);
  private cn = new Float32Array(MAX_CONTACTS * 3);
  private cd = new Float32Array(MAX_CONTACTS);
  private cv = new Float32Array(MAX_CONTACTS);
  private cj = new Float32Array(MAX_CONTACTS);
  /** boxes close by, and a corner of its own being looked at (`solid` may move other bodies) */
  private near: AABB[] = [];
  private idx: number[] = [];
  private pt = new THREE.Vector3();
  private postN = new THREE.Vector3();
  private postAt = new THREE.Vector3();

  constructor(
    vertices: Float32Array[],
    readonly mass: number,
    readonly bounce = 0.18,
    readonly friction = 0.6,
  ) {
    const best = DIRS.map(() => -Infinity);
    const at = DIRS.map(() => [0, 0, 0]);
    let r2 = 0;
    for (const v of vertices)
      for (let i = 0; i < v.length; i += 3) {
        const x = v[i];
        const y = v[i + 1];
        const z = v[i + 2];
        r2 = Math.max(r2, x * x + y * y + z * z);
        this.min.min(_p.set(x, y, z));
        this.max.max(_p);
        for (let d = 0; d < DIRS.length; d++) {
          const s = x * DIRS[d].x + y * DIRS[d].y + z * DIRS[d].z;
          if (s > best[d]) {
            best[d] = s;
            at[d] = [x, y, z];
          }
        }
      }
    const seen = new Set<string>();
    const pts: number[] = [];
    for (const a of at) {
      const k = a.map((n) => n.toFixed(2)).join();
      if (seen.has(k)) continue;
      seen.add(k);
      pts.push(...a);
    }
    this.points = new Float32Array(pts);
    this.radius = Math.sqrt(r2);
    // a solid block of this size (never thinner than a few cm, or it would spin forever)
    const hx = Math.max(0.08, (this.max.x - this.min.x) / 2);
    const hy = Math.max(0.08, (this.max.y - this.min.y) / 2);
    const hz = Math.max(0.08, (this.max.z - this.min.z) / 2);
    this.inv.set(3 / (mass * (hy * hy + hz * hz)), 3 / (mass * (hx * hx + hz * hz)), 3 / (mass * (hx * hx + hy * hy)));
  }

  wake() {
    this.asleep = false;
    this.still = 0;
  }

  /** as good as new, to be thrown again */
  reset() {
    this.wake();
    this.worn = this.knock = this.slide = 0;
    this.leaning = this.touching = false;
    this.vel.set(0, 0, 0);
    this.spin.set(0, 0, 0);
  }

  /** out = I^-1 * v (world space) */
  private invInertia(v: THREE.Vector3, out: THREE.Vector3) {
    _qi.copy(this.rot).invert();
    return out.copy(v).applyQuaternion(_qi).multiply(this.inv).applyQuaternion(this.rot);
  }

  /** velocity of the body's material at a world point */
  velocityAt(p: THREE.Vector3, out: THREE.Vector3) {
    _r.subVectors(p, this.pos);
    return out.crossVectors(this.spin, _r).add(this.vel);
  }

  /** a push (kg m/s) at a world point */
  push(j: THREE.Vector3, at: THREE.Vector3) {
    if (this.asleep && j.length() < 0.6 * this.mass) return; // too weak to get it going
    if (j.length() > 0.6 * this.mass) this.wake();
    if (j.length() > 2.5 * this.mass) this.worn = 0;
    this.vel.addScaledVector(j, 1 / this.mass);
    _r.subVectors(at, this.pos).cross(j);
    this.spin.add(this.invInertia(_r, _c));
  }

  /** how easily the body gives way at a point along a direction (1/kg) */
  give(at: THREE.Vector3, dir: THREE.Vector3) {
    _r.subVectors(at, this.pos);
    _t.crossVectors(_r, dir);
    this.invInertia(_t, _c).cross(_r);
    return 1 / this.mass + _c.dot(dir);
  }

  /** is a world point inside the body's box (grown by m)? depth below its nearest face, or -1 */
  inside(p: THREE.Vector3, m: number, normal?: THREE.Vector3) {
    _qi.copy(this.rot).invert();
    _p.subVectors(p, this.pos).applyQuaternion(_qi);
    const x0 = _p.x - this.min.x;
    const x1 = this.max.x - _p.x;
    const y0 = _p.y - this.min.y;
    const y1 = this.max.y - _p.y;
    const z0 = _p.z - this.min.z;
    const z1 = this.max.z - _p.z;
    const d = Math.min(x0, x1, y0, y1, z0, z1);
    if (d + m < 0) return -1;
    if (normal) {
      if (d === x0) normal.set(-1, 0, 0);
      else if (d === x1) normal.set(1, 0, 0);
      else if (d === y0) normal.set(0, -1, 0);
      else if (d === y1) normal.set(0, 1, 0);
      else normal.set(0, 0, d === z0 ? -1 : 1);
      normal.applyQuaternion(this.rot);
    }
    return d + m;
  }

  private contact(x: number, y: number, z: number, nx: number, ny: number, nz: number, depth: number) {
    if (this.n >= MAX_CONTACTS) return;
    const i = this.n++;
    const o = i * 3;
    this.cp[o] = x;
    this.cp[o + 1] = y;
    this.cp[o + 2] = z;
    this.cn[o] = nx;
    this.cn[o + 1] = ny;
    this.cn[o + 2] = nz;
    this.cd[i] = depth;
    this.cj[i] = 0;
  }

  /**
   * Move on by dt. `solid`: called for each box the body runs into (index, approach speed,
   * place, way out); return false if the box gave way and is no longer there.
   */
  step(dt: number, world: World, solid?: (i: number, into: number, at: THREE.Vector3, n: THREE.Vector3) => boolean) {
    this.knock = 0;
    this.slide = 0;
    if (this.asleep) return;
    const steps = Math.min(8, Math.max(1, Math.ceil(dt / STEP - 1e-6)));
    for (let s = 0; s < steps && !this.asleep; s++) this.substep(dt / steps, world, solid);
  }

  private substep(h: number, world: World, solid?: (i: number, into: number, at: THREE.Vector3, n: THREE.Vector3) => boolean) {
    this.vel.y -= CONFIG.gravity * h;
    const sp = this.vel.length();
    this.vel.multiplyScalar(Math.max(0, 1 - 0.004 * sp * h));
    this.spin.multiplyScalar(1 - 0.4 * h);
    if (this.spin.lengthSq() > 900) this.spin.setLength(30);
    this.pos.addScaledVector(this.vel, h);
    const w = this.spin.length();
    if (w > 1e-5) this.rot.premultiply(_q.setFromAxisAngle(_t.copy(this.spin).divideScalar(w), w * h)).normalize();

    // --- what it touches
    this.n = 0;
    const R = this.radius;
    const P = this.points;
    const { near, idx } = this;
    near.length = idx.length = 0;
    world.query(this.pos.x - R, this.pos.z - R, this.pos.x + R, this.pos.z + R, (b, i) => {
      if (this.pos.x + R < b.minX || this.pos.x - R > b.maxX || this.pos.z + R < b.minZ || this.pos.z - R > b.maxZ || this.pos.y + R < b.minY || this.pos.y - R > b.maxY) return;
      near.push(b);
      idx.push(i);
    });
    for (let k = 0; k < near.length; k++) {
      const b = near[k];
      if (b.maxX - b.minX > 0.9 || b.maxZ - b.minZ > 0.9) continue;
      // a post or a trunk: too thin for the corners to find, so look for its middle line
      const y0 = Math.max(b.minY, this.pos.y - R);
      const y1 = Math.min(b.maxY, this.pos.y + R);
      let deep = 0;
      const n = this.postN;
      const at = this.postAt;
      const x = (b.minX + b.maxX) / 2;
      const z = (b.minZ + b.maxZ) / 2;
      for (let e = 0; e <= 4; e++) {
        const y = y0 + ((y1 - y0) * e) / 4;
        const d = this.inside(_t.set(x, y, z), (b.maxX - b.minX) / 2, _rv);
        if (d <= deep || Math.abs(_rv.y) > 0.8) continue;
        deep = d;
        n.copy(_rv).negate().setY(0).normalize(); // the way the body has to go
        at.set(x, y, z);
      }
      if (!deep) continue;
      const into = -this.velocityAt(at, _rv).dot(n);
      if (into > 0.5 && solid && !solid(idx[k], into, at, n)) continue;
      this.contact(at.x, at.y, at.z, n.x, 0, n.z, Math.min(deep, 0.3));
    }
    let gone = -1;
    for (let i = 0; i < P.length; i += 3) {
      const _p = this.pt.set(P[i], P[i + 1], P[i + 2]).applyQuaternion(this.rot).add(this.pos);
      const gy = world.groundY(_p.x, _p.z);
      if (_p.y < gy + 0.005) this.contact(_p.x, _p.y, _p.z, 0, 1, 0, gy - _p.y);
      for (let k = 0; k < near.length; k++) {
        const b = near[k];
        if (idx[k] === gone || _p.x < b.minX || _p.x > b.maxX || _p.z < b.minZ || _p.z > b.maxZ || _p.y < b.minY || _p.y > b.maxY + 0.005) continue;
        // out through the nearest face
        const d0 = _p.x - b.minX;
        const d1 = b.maxX - _p.x;
        const d2 = _p.z - b.minZ;
        const d3 = b.maxZ - _p.z;
        const up = b.maxY - _p.y;
        const down = b.minY < 0.5 ? Infinity : _p.y - b.minY;
        let depth = Math.min(d0, d1, d2, d3, up, down);
        let m = depth === d0 ? 0 : depth === d1 ? 1 : depth === d2 ? 2 : depth === d3 ? 3 : depth === up ? 4 : 5;
        if (b.maxY < 0.3) {
          m = 4; // a pavement: always up, never sideways out from under it
          depth = up;
        }
        const nx = m === 0 ? -1 : m === 1 ? 1 : 0;
        const nz = m === 2 ? -1 : m === 3 ? 1 : 0;
        const ny = m === 4 ? 1 : m === 5 ? -1 : 0;
        const into = -this.velocityAt(_p, _rv).dot(_t.set(nx, ny, nz));
        if (into > 0.5 && solid && !solid(idx[k], into, _p.clone(), new THREE.Vector3(nx, ny, nz))) {
          gone = idx[k];
          continue;
        }
        this.contact(_p.x, _p.y, _p.z, nx, ny, nz, depth);
      }
    }
    this.touching = this.n > 0 || this.leaning;
    this.solve();

    // --- at rest?
    if (this.touching) this.worn += h;
    const ease = 1 + Math.max(0, this.worn - 1.5) ** 2;
    const slow = this.vel.lengthSq() < 0.12 * ease && this.spin.lengthSq() * R * R < 0.25 * ease;
    if (this.touching && slow) {
      this.still += h;
      this.vel.multiplyScalar(Math.max(0, 1 - 3 * ease * h));
      this.spin.multiplyScalar(Math.max(0, 1 - 3 * ease * h));
      if (this.still > 0.5) {
        this.asleep = true;
        this.vel.set(0, 0, 0);
        this.spin.set(0, 0, 0);
      }
    } else this.still = Math.max(0, this.still - h * 2);
  }

  private solve() {
    if (!this.n) return;
    const N = _N;
    const at = _at;
    const j = _j;
    for (let i = 0; i < this.n; i++) {
      at.fromArray(this.cp, i * 3);
      N.fromArray(this.cn, i * 3);
      const vn = this.velocityAt(at, _rv).dot(N);
      this.cv[i] = vn < -1.5 ? -vn * this.bounce : 0;
      if (-vn > this.knock) {
        this.knock = -vn;
        this.knockAt.copy(at);
      }
      this.slide = Math.max(this.slide, _rv.addScaledVector(N, -vn).length());
    }
    for (let it = 0; it < 6; it++)
      for (let i = 0; i < this.n; i++) {
        at.fromArray(this.cp, i * 3);
        N.fromArray(this.cn, i * 3);
        const vn = this.velocityAt(at, _rv).dot(N);
        const dj = (this.cv[i] - vn) / this.give(at, N);
        const was = this.cj[i];
        this.cj[i] = Math.max(0, was + dj);
        this.apply(j.copy(N).multiplyScalar(this.cj[i] - was), at);
        // friction, never more than it can grip
        this.velocityAt(at, _rv);
        const tang = _tang.copy(_rv).addScaledVector(N, -_rv.dot(N));
        const ts = tang.length();
        if (ts < 1e-4) continue;
        tang.divideScalar(-ts);
        const jt = Math.min(ts / this.give(at, tang), (this.friction * this.cj[i]) / 6);
        this.apply(j.copy(tang).multiplyScalar(jt), at);
      }
    // ease it out of whatever it sank into
    const out = _out.set(0, 0, 0);
    for (let i = 0; i < this.n; i++) {
      N.fromArray(this.cn, i * 3);
      const d = this.cd[i] - out.dot(N) - 0.006;
      if (d > 0) out.addScaledVector(N, d * 0.6);
    }
    this.pos.add(out);
  }

  private apply(j: THREE.Vector3, at: THREE.Vector3) {
    this.vel.addScaledVector(j, 1 / this.mass);
    _r.subVectors(at, this.pos).cross(j);
    this.spin.add(this.invInertia(_r, _c));
  }

  /** movement energy (J), for tests */
  energy() {
    _qi.copy(this.rot).invert();
    _p.copy(this.spin).applyQuaternion(_qi);
    return 0.5 * this.mass * this.vel.lengthSq() + 0.5 * ((_p.x * _p.x) / this.inv.x + (_p.y * _p.y) / this.inv.y + (_p.z * _p.z) / this.inv.z);
  }
}
