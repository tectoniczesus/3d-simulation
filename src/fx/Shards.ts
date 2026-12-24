import * as THREE from 'three';
import type { World } from '../world/Collision';

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const _p = new THREE.Vector3();
const BRASS = new THREE.Color(0xd9a441).multiplyScalar(1.3);
const SHELL = Math.fround(0.055);

/** Small bits thrown out when something is smashed: torn metal, plastic, cubes of car glass. */
export class Shards {
  private mesh: THREE.InstancedMesh;
  private pos: Float32Array;
  private vel: Float32Array;
  private size: Float32Array; // three sides each
  private axis: Float32Array;
  private turn: Float32Array; // angle, speed
  private life: Float32Array;
  private next = 0;
  private live = 0;

  constructor(
    scene: THREE.Scene,
    private world: World,
    private max = 420,
  ) {
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6 });
    this.mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), mat, max);
    this.mesh.name = 'shards';
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.pos = new Float32Array(max * 3);
    this.vel = new Float32Array(max * 3);
    this.size = new Float32Array(max * 3);
    this.axis = new Float32Array(max * 3);
    this.turn = new Float32Array(max * 2);
    this.life = new Float32Array(max);
    _m.makeScale(0, 0, 0);
    for (let i = 0; i < max; i++) {
      this.mesh.setMatrixAt(i, _m);
      this.mesh.setColorAt(i, _c.set(0xffffff));
    }
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  /** count bits from round `at`, flying out along dir and every way at about `speed` */
  burst(at: THREE.Vector3, dir: THREE.Vector3, count: number, speed: number, color: THREE.Color, glass: boolean, spread = 0.6) {
    for (let n = 0; n < count; n++) {
      const i = this.next;
      this.next = (i + 1) % this.max;
      const k = speed * (0.25 + Math.random() * 0.9);
      const R = () => Math.random() * 2 - 1;
      this.pos.set([at.x + R() * spread, Math.max(0.1, at.y + R() * spread * 0.6), at.z + R() * spread], i * 3);
      this.vel.set([(dir.x * 0.8 + R() * 0.7) * k, (dir.y * 0.6 + 0.2 + Math.random() * 0.6) * k, (dir.z * 0.8 + R() * 0.7) * k], i * 3);
      const s = glass ? 0.03 + Math.random() * 0.05 : 0.06 + Math.random() * 0.16;
      this.size.set(glass ? [s, s * 0.7, s] : [s, 0.015, s * (0.5 + Math.random() * 1.4)], i * 3);
      _s.set(R(), R(), R()).normalize().toArray(this.axis, i * 3);
      this.turn.set([Math.random() * 6, R() * 26], i * 2);
      this.life[i] = 5 + Math.random() * 7;
      this.mesh.setColorAt(i, _c.copy(color).multiplyScalar(0.7 + Math.random() * 0.5));
    }
    this.mesh.instanceColor!.needsUpdate = true;
    this.live = 13;
    this.mesh.visible = true;
  }

  /** a spent shell case thrown out of a gun */
  shell(at: THREE.Vector3, vel: THREE.Vector3) {
    const i = this.next;
    this.next = (i + 1) % this.max;
    at.toArray(this.pos, i * 3);
    vel.toArray(this.vel, i * 3);
    this.size.set([0.016, 0.016, SHELL], i * 3);
    _s.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize().toArray(this.axis, i * 3);
    this.turn.set([Math.random() * 6, 18 + Math.random() * 20], i * 2);
    this.life[i] = 2.6;
    this.mesh.setColorAt(i, BRASS);
    this.mesh.instanceColor!.needsUpdate = true;
    this.live = Math.max(this.live, 2.7);
    this.mesh.visible = true;
  }
  /** a shell case rang on the ground */
  onShell: (at: THREE.Vector3) => void = () => {};

  update(dt: number) {
    if (this.live <= 0) return;
    this.live -= dt;
    if (this.live <= 0) this.mesh.visible = false;
    for (let i = 0; i < this.max; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      const j = i * 3;
      const p = this.pos;
      const v = this.vel;
      const moving = v[j] || v[j + 1] || v[j + 2];
      if (moving) {
        v[j + 1] -= 30 * dt;
        const drag = 1 - Math.min(0.5, dt * 0.7);
        for (let e = 0; e < 3; e++) p[j + e] += (v[j + e] *= drag) * dt;
        this.turn[i * 2] += this.turn[i * 2 + 1] * dt;
        const floor = p[j + 1] < 0.6 && v[j + 1] < 0 ? (this.world.floorY(p[j], p[j + 2], 0.01, p[j + 1] + 0.4, 9) ?? -9) + 0.02 : -9;
        if (p[j + 1] < floor) {
          p[j + 1] = floor;
          if (this.size[j + 2] === SHELL && v[j + 1] < -1.5) this.onShell(_p.fromArray(p, j));
          if (v[j + 1] < -2.5) {
            v[j + 1] *= -0.3;
            v[j] *= 0.6;
            v[j + 2] *= 0.6;
            this.turn[i * 2 + 1] *= 0.5;
          } else {
            // lies flat where it stopped
            v[j] = v[j + 1] = v[j + 2] = 0;
            this.axis.set([0, 1, 0], j);
          }
        }
      }
      const k = Math.min(1, Math.max(0, this.life[i]));
      _q.setFromAxisAngle(_s.fromArray(this.axis, j), this.turn[i * 2]);
      _s.fromArray(this.size, j).multiplyScalar(k);
      _m.compose(_p.fromArray(p, j), _q, _s);
      this.mesh.setMatrixAt(i, _m);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

const _x = new THREE.Vector3(1, 0, 0);
const _d = new THREE.Vector3();

/** Sparks off metal: thin glowing streaks that stretch with their speed, fall, and cool from white to red. */
export class Streaks {
  private mesh: THREE.InstancedMesh;
  private pos: Float32Array;
  private vel: Float32Array;
  private life: Float32Array;
  private full: Float32Array;
  private next = 0;
  private any = false;

  constructor(
    scene: THREE.Scene,
    private max = 900,
  ) {
    this.mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0xffffff }), max);
    this.mesh.name = 'streaks';
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.pos = new Float32Array(max * 3);
    this.vel = new Float32Array(max * 3);
    this.life = new Float32Array(max);
    this.full = new Float32Array(max).fill(1);
    _m.makeScale(0, 0, 0);
    for (let i = 0; i < max; i++) {
      this.mesh.setMatrixAt(i, _m);
      this.mesh.setColorAt(i, _c.set(0xffffff));
    }
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  /** carrier: a fast-moving source, so the sparks start spread along its last frame of travel */
  emit(at: THREE.Vector3, base: THREE.Vector3, count: number, spread: number, lifeMin: number, lifeMax: number, carrier?: THREE.Vector3) {
    for (let n = 0; n < count; n++) {
      const i = this.next;
      this.next = (i + 1) % this.max;
      const back = carrier ? Math.random() * 0.016 : 0;
      for (let e = 0; e < 3; e++) {
        this.pos[i * 3 + e] = at.getComponent(e) - (carrier ? carrier.getComponent(e) * back : 0);
        this.vel[i * 3 + e] = base.getComponent(e) * (0.6 + Math.random() * 0.6) + (Math.random() + Math.random() - 1) * spread;
      }
      this.life[i] = this.full[i] = lifeMin + Math.random() * (lifeMax - lifeMin);
    }
    this.any = true;
  }

  update(dt: number) {
    if (!this.any) return;
    this.any = false;
    const drag = 1 - Math.min(0.5, dt * 1.1);
    for (let i = 0; i < this.max; i++) {
      if (this.life[i] <= -1) continue;
      this.life[i] -= dt;
      const j = i * 3;
      const t = this.life[i] / this.full[i];
      if (t <= 0) {
        this.life[i] = -1;
        this.mesh.setMatrixAt(i, _m.makeScale(0, 0, 0));
        this.any = true; // one more upload, to clear it
        continue;
      }
      this.any = true;
      this.vel[j + 1] -= 26 * dt;
      for (let e = 0; e < 3; e++) this.pos[j + e] += (this.vel[j + e] *= drag) * dt;
      if (this.pos[j + 1] < 0.03 && this.vel[j + 1] < 0) {
        this.pos[j + 1] = 0.03;
        this.vel[j + 1] *= -0.45;
      }
      _d.fromArray(this.vel, j);
      const speed = _d.length();
      _q.setFromUnitVectors(_x, _d.divideScalar(speed || 1));
      const thin = 0.022 + 0.022 * t;
      _s.set(0.05 + Math.min(1.1, speed * 0.026), thin, thin);
      _m.compose(_p.fromArray(this.pos, j), _q, _s);
      this.mesh.setMatrixAt(i, _m);
      // white hot, then orange, then a dull red
      this.mesh.setColorAt(i, _c.setRGB(1.2 + t * 2.4, 0.18 + t * t * 2.3, 0.05 + t ** 4 * 1.7));
    }
    this.mesh.visible = this.any;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor!.needsUpdate = true;
  }
}
