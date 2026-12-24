import * as THREE from 'three';
import { CONFIG } from '../config';
import type { World } from '../world/Collision';

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();
const _c = new THREE.Color();
const LEAVES = [0xd9772e, 0xe0a63a, 0xb8512c, 0x8f8a3c, 0xc9622f];
const PAPER = [0xe9e2d2, 0xd8d3c8, 0xc9b48f];

/** how far round the hero it lies (m), and up to what height above the street he can stir it */
const AREA = 36;
const HIGH = 55;
const PITCH = CONFIG.city.blockSize + CONFIG.city.streetWidth;
const CURB = CONFIG.city.streetWidth / 2;

/** The air the jets and the hero move. */
export interface Air {
  /** where the jets hit the ground, and how hard (0..1) */
  wash: THREE.Vector4;
  hero: THREE.Vector3;
  vel: THREE.Vector3;
}

/** Leaves and paper on the streets round the hero: they lie still until the air moves. */
export class Litter {
  readonly mesh: THREE.InstancedMesh;
  readonly pos: Float32Array;
  readonly vel: Float32Array;
  readonly awake: Uint8Array;
  private turn: Float32Array;
  private spin: Float32Array;
  private grown: Float32Array;
  private light: Float32Array;
  private wide: Float32Array;
  private long: Float32Array;
  private changed = true;

  constructor(
    scene: THREE.Scene,
    private world: World,
    private surface: (x: number, z: number) => number,
    readonly count = 640,
  ) {
    // a sheet folded a little down the middle
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, 0.12, -0.5, 0, 0, -0.5, 0.5, 0.12, -0.5, -0.5, 0.12, 0.5, 0, 0, 0.5, 0.5, 0.12, 0.5], 3));
    g.setIndex([0, 3, 1, 1, 3, 4, 1, 4, 2, 2, 4, 5]);
    g.computeVertexNormals();
    this.mesh = new THREE.InstancedMesh(g, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, side: THREE.DoubleSide }), count);
    this.mesh.name = 'litter';
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.pos = new Float32Array(count * 3).fill(1e6);
    this.vel = new Float32Array(count * 3);
    this.turn = new Float32Array(count * 3);
    this.spin = new Float32Array(count * 3);
    this.awake = new Uint8Array(count);
    this.grown = new Float32Array(count);
    this.light = new Float32Array(count);
    this.wide = new Float32Array(count);
    this.long = new Float32Array(count);
    _m.makeScale(0, 0, 0);
    for (let i = 0; i < count; i++) {
      const paper = i % 4 === 0;
      const list = paper ? PAPER : LEAVES;
      this.wide[i] = paper ? 0.2 : 0.09 + Math.random() * 0.07;
      this.long[i] = paper ? 0.28 : 0.13 + Math.random() * 0.08;
      this.light[i] = 0.7 + Math.random() * 0.7;
      this.mesh.setMatrixAt(i, _m);
      this.mesh.setColorAt(i, _c.set(list[Math.floor(Math.random() * list.length)]));
    }
    scene.add(this.mesh);
  }

  private solid(x: number, y: number, z: number) {
    let hit = false;
    this.world.query(x, z, x, z, (b) => {
      if (x > b.minX && x < b.maxX && z > b.minZ && z < b.maxZ && y < b.maxY - 0.02 && y > b.minY - 0.3) hit = true;
    });
    return hit;
  }

  /** lay one down somewhere near */
  private drop(i: number, hero: THREE.Vector3) {
    const j = i * 3;
    for (let n = 0; n < 5; n++) {
      let x = hero.x + (Math.random() * 2 - 1) * AREA;
      let z = hero.z + (Math.random() * 2 - 1) * AREA;
      if (n < 4 && Math.random() < 0.75) {
        // most of it gathers along the kerbs
        const half = (CONFIG.city.blocksPerSide * PITCH) / 2;
        const side = (CURB + (Math.random() + Math.random() - 1.3) * 1.3) * (Math.random() < 0.5 ? -1 : 1);
        if (Math.random() < 0.5) x = Math.round((x + half) / PITCH) * PITCH - half + side;
        else z = Math.round((z + half) / PITCH) * PITCH - half + side;
        if (Math.abs(x - hero.x) > AREA || Math.abs(z - hero.z) > AREA) continue;
      }
      const y = this.surface(x, z);
      if (y < 0 || this.solid(x, y + 0.05, z)) continue;
      this.pos.set([x, y + 0.015, z], j);
      this.vel.fill(0, j, j + 3);
      this.turn.set([0, Math.random() * 6.28, 0], j);
      this.awake[i] = 0;
      this.grown[i] = 0;
      this.changed = true;
      return;
    }
    this.pos[j] = 1e6; // (over the sea: try again next time)
  }

  /** A blast throws up whatever lies near. */
  gust(at: THREE.Vector3, power: number) {
    const reach = 26 * Math.sqrt(power);
    for (let i = 0; i < this.count; i++) {
      const j = i * 3;
      _p.fromArray(this.pos, j).sub(at);
      const d = _p.length();
      if (d > reach) continue;
      const k = power * 17 * (1 - d / reach) * this.light[i];
      _p.multiplyScalar(k / Math.max(d, 0.5));
      this.vel[j] += _p.x;
      this.vel[j + 1] += Math.abs(_p.y) + k * 0.45;
      this.vel[j + 2] += _p.z;
      this.stir(i);
    }
  }

  private stir(i: number) {
    if (this.awake[i]) return;
    this.awake[i] = 1;
    for (let e = 0; e < 3; e++) this.spin[i * 3 + e] = (Math.random() - 0.5) * 16;
  }

  update(dt: number, air: Air) {
    const { wash, hero, vel } = air;
    const on = hero.y < HIGH;
    this.mesh.visible = on;
    if (!on || dt <= 0) return;
    const speed = vel.length();
    const k = 1 - Math.exp(-3.2 * dt);
    let budget = 60;
    const { pos: p, vel: v } = this;
    for (let i = 0; i < this.count; i++) {
      const j = i * 3;
      if (Math.abs(p[j] - hero.x) > AREA + 6 || Math.abs(p[j + 2] - hero.z) > AREA + 6) {
        if (budget-- > 0) this.drop(i, hero);
        continue;
      }
      // the air here: spreading out from under the jets, and dragged along behind him
      let ax = 0;
      let ay = 0;
      let az = 0;
      if (wash.w > 0.05) {
        const dx = p[j] - wash.x;
        const dz = p[j + 2] - wash.z;
        const d = Math.hypot(dx, dz);
        const up = p[j + 1] - wash.y;
        if (d < 15 && up < 7) {
          const f = wash.w * 15 * Math.min(1, d / 1.5) * (1 - d / 15) * this.light[i];
          ax += (dx / Math.max(d, 0.3)) * f;
          az += (dz / Math.max(d, 0.3)) * f;
          ay += f * 0.42 * (1 - Math.max(0, up) / 7);
        }
      }
      if (speed > 12) {
        const dx = hero.x - p[j];
        const dy = hero.y + 1 - p[j + 1];
        const dz = hero.z - p[j + 2];
        const d = Math.hypot(dx, dy, dz);
        const R = 4 + speed * 0.06;
        if (d < R) {
          const f = (1 - d / R) * Math.min(26, speed * 0.4) * this.light[i];
          ax += (vel.x / speed) * f + (dx / d) * f * 0.3;
          ay += f * 0.4;
          az += (vel.z / speed) * f + (dz / d) * f * 0.3;
        }
      }
      if (!this.awake[i]) {
        if (ax * ax + az * az > 5 * this.light[i]) this.stir(i);
        else {
          if (this.grown[i] < 1) {
            this.grown[i] = Math.min(1, this.grown[i] + dt * 3);
            this.write(i);
          }
          continue;
        }
      }
      // it takes on the speed of the air at once, sinks slowly and slips from side to side
      const t = this.turn;
      v[j] += (ax + Math.sin(t[j]) * 1.1 - v[j]) * k;
      v[j + 1] += (ay - 1.5 / this.light[i] - v[j + 1]) * k;
      v[j + 2] += (az + Math.cos(t[j + 2]) * 1.1 - v[j + 2]) * k;
      const nx = p[j] + v[j] * dt;
      const nz = p[j + 2] + v[j + 2] * dt;
      if (this.solid(nx, p[j + 1], nz)) {
        v[j] *= -0.2;
        v[j + 2] *= -0.2;
      } else {
        p[j] = nx;
        p[j + 2] = nz;
      }
      p[j + 1] += v[j + 1] * dt;
      for (let e = 0; e < 3; e++) t[j + e] += this.spin[j + e] * dt;
      const floor = p[j + 1] < 6 || v[j + 1] < 0 ? (this.world.floorY(p[j], p[j + 2], 0.01, p[j + 1] + 0.4, 400) ?? 0) + 0.015 : -1e3;
      if (p[j + 1] <= floor) {
        p[j + 1] = floor;
        v[j + 1] = Math.max(0, v[j + 1]);
        if (ax * ax + az * az < 3 && v[j] * v[j] + v[j + 2] * v[j + 2] < 2.5) {
          this.awake[i] = 0;
          t[j] = t[j + 2] = 0; // flat on the ground
          v[j] = v[j + 1] = v[j + 2] = 0;
        }
      }
      this.grown[i] = Math.min(1, this.grown[i] + dt * 3);
      this.write(i);
    }
    if (this.changed) this.mesh.instanceMatrix.needsUpdate = true;
    this.changed = false;
  }

  private write(i: number) {
    const j = i * 3;
    const g = this.grown[i];
    _q.setFromEuler(_e.set(this.turn[j], this.turn[j + 1], this.turn[j + 2]));
    _m.compose(_p.fromArray(this.pos, j), _q, _s.set(this.wide[i] * g, 0.16 * g, this.long[i] * g));
    this.mesh.setMatrixAt(i, _m);
    this.changed = true;
  }
}
