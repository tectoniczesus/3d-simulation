import * as THREE from 'three';
import { CONFIG } from '../config';
import { SHATTER_N, type CityLayout } from '../world/City';

/**
 * Breaking glass. A sonic boom right next to buildings blows the windows out of
 * every facade facing it within its radius:
 *  - the building shader shows those panes broken (dark holes with jagged glass
 *    left in the frames); they stay broken
 *  - real shards burst out of the facades, tumble down glinting, bounce on the
 *    street and lie there for a while
 *
 * Blasts are remembered in a ring of SHATTER_N spheres shared with the shader; when
 * it wraps, the oldest blast's windows are "repaired".
 */

const MAX_SHARDS = 3000;
const SHARD_LIFE = 14; // seconds a shard lies on the ground before it fades

interface Face {
  /** a point on the face and its outward normal (axis-aligned) */
  nx: number;
  nz: number;
  /** fixed coordinate of the face plane */
  plane: number;
  /** extent along the face (x or z) and in height */
  lo: number;
  hi: number;
  y0: number;
  y1: number;
}

export class GlassBreaker {
  private mesh: THREE.InstancedMesh;
  private pos = new Float32Array(MAX_SHARDS * 3);
  private vel = new Float32Array(MAX_SHARDS * 3);
  private rot: THREE.Quaternion[] = [];
  private spinAxis: THREE.Vector3[] = [];
  private spin = new Float32Array(MAX_SHARDS);
  private size = new Float32Array(MAX_SHARDS);
  private age = new Float32Array(MAX_SHARDS);
  private rest = new Uint8Array(MAX_SHARDS);
  private alive = new Uint8Array(MAX_SHARDS);
  private next = 0;
  private ring = 0;
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private s = new THREE.Vector3();
  private v = new THREE.Vector3();
  private dirty = false;

  /** called with (how much glass 0..1, centre of the blast) when windows break */
  onShatter: (amount: number, at: THREE.Vector3) => void = () => {};

  constructor(
    scene: THREE.Scene,
    private layout: CityLayout,
    private shatter: THREE.Vector4[],
    private broken: THREE.InstancedBufferAttribute,
    private surfaceHeight: (x: number, z: number) => number,
  ) {
    // an irregular sliver of glass, lying in the XZ plane
    const geo = new THREE.BufferGeometry();
    geo.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([-0.5, 0, -0.35, 0.55, 0, -0.1, -0.1, 0, 0.5, 0.55, 0, -0.1, 0.25, 0, 0.42, -0.1, 0, 0.5], 3),
    );
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({
      color: 0xc9dde4,
      metalness: 0.9,
      roughness: 0.04,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.InstancedMesh(geo, mat, MAX_SHARDS);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    for (let i = 0; i < MAX_SHARDS; i++) {
      this.rot.push(new THREE.Quaternion());
      this.spinAxis.push(new THREE.Vector3());
    }
    scene.add(this.mesh);
  }

  setEnvironment(env: THREE.Texture) {
    (this.mesh.material as THREE.MeshStandardMaterial).envMap = env;
    (this.mesh.material as THREE.MeshStandardMaterial).needsUpdate = true;
  }

  /**
   * A shock wave at `center` reaching `radius` metres; `push` is the direction it
   * travels (the flight direction), which throws the shards along with it.
   * Returns how much glass broke (0 = nothing in reach).
   */
  blast(center: THREE.Vector3, radius: number, push?: THREE.Vector3, near = radius): number {
    const r2 = radius * radius;
    // only if a building is really close (within `near`) does anything break
    let closest = Infinity;
    for (const b of this.layout.buildings) {
      if (b.style > 2) continue;
      const bx = b.box;
      const dx = Math.max(bx.minX - center.x, 0, center.x - bx.maxX);
      const dy = Math.max(bx.minY - center.y, 0, center.y - bx.maxY);
      const dz = Math.max(bx.minZ - center.z, 0, center.z - bx.maxZ);
      closest = Math.min(closest, Math.hypot(dx, dy, dz));
    }
    if (closest > near) return 0;
    let area = 0;
    const faces: Face[] = [];
    const hit: number[] = [];
    this.layout.buildings.forEach((b, i) => {
      if (b.style > 2) return; // roof props have no windows
      const bx = b.box;
      const dx = Math.max(bx.minX - center.x, 0, center.x - bx.maxX);
      const dy = Math.max(bx.minY - center.y, 0, center.y - bx.maxY);
      const dz = Math.max(bx.minZ - center.z, 0, center.z - bx.maxZ);
      if (dx * dx + dy * dy + dz * dz > r2) return;
      // facades facing the blast: the windowed band (above street level, below the parapet)
      const y0 = Math.max(bx.minY + 0.6, center.y - radius);
      const y1 = Math.min(bx.maxY - 1.6, center.y + radius);
      if (y1 <= y0) return;
      const cand: Face[] = [];
      if (center.x < bx.minX) cand.push({ nx: -1, nz: 0, plane: bx.minX, lo: bx.minZ, hi: bx.maxZ, y0, y1 });
      if (center.x > bx.maxX) cand.push({ nx: 1, nz: 0, plane: bx.maxX, lo: bx.minZ, hi: bx.maxZ, y0, y1 });
      if (center.z < bx.minZ) cand.push({ nx: 0, nz: -1, plane: bx.minZ, lo: bx.minX, hi: bx.maxX, y0, y1 });
      if (center.z > bx.maxZ) cand.push({ nx: 0, nz: 1, plane: bx.maxZ, lo: bx.minX, hi: bx.maxX, y0, y1 });
      for (const f of cand) {
        const d = f.nx !== 0 ? Math.abs(center.x - f.plane) : Math.abs(center.z - f.plane);
        if (d >= radius) continue;
        // the disc where the sphere meets the face plane, clipped to the face
        const rc = Math.sqrt(r2 - d * d);
        const c = f.nx !== 0 ? center.z : center.x;
        f.lo = Math.max(f.lo, c - rc);
        f.hi = Math.min(f.hi, c + rc);
        f.y0 = Math.max(f.y0, center.y - rc);
        f.y1 = Math.min(f.y1, center.y + rc);
        if (f.hi <= f.lo || f.y1 <= f.y0) continue;
        area += (f.hi - f.lo) * (f.y1 - f.y0);
        faces.push(f);
        if (hit[hit.length - 1] !== i) hit.push(i);
      }
    });
    if (!faces.length) return 0;

    // the shader breaks the panes; remember the blast (oldest is overwritten)
    this.shatter[this.ring].set(center.x, center.y, center.z, radius);
    this.ring = (this.ring + 1) % SHATTER_N;
    for (const i of hit) this.broken.setX(i, 1);
    this.broken.needsUpdate = true;

    // shards: about one per 2 m² of facade, at most 700 per blast
    const count = Math.min(700, Math.round(area / 2));
    const total = faces.reduce((a, f) => a + (f.hi - f.lo) * (f.y1 - f.y0), 0);
    for (const f of faces) {
      const share = ((f.hi - f.lo) * (f.y1 - f.y0)) / total;
      const n = Math.max(1, Math.round(count * share));
      for (let k = 0; k < n; k++) {
        const a = f.lo + Math.random() * (f.hi - f.lo);
        const y = f.y0 + Math.random() * (f.y1 - f.y0);
        const x = f.nx !== 0 ? f.plane + f.nx * 0.05 : a;
        const z = f.nx !== 0 ? a : f.plane + f.nz * 0.05;
        // closer to the blast = thrown harder
        const dist = Math.hypot(x - center.x, y - center.y, z - center.z);
        const k2 = 1 - Math.min(1, dist / radius);
        const out = 2 + Math.random() * 5 + k2 * 10;
        let vx = f.nx * out + (Math.random() - 0.5) * 4;
        let vy = (Math.random() - 0.3) * 4;
        let vz = f.nz * out + (Math.random() - 0.5) * 4;
        if (push) {
          vx += push.x * k2 * 8;
          vz += push.z * k2 * 8;
        }
        this.spawn(x, y, z, vx, vy, vz);
      }
    }
    this.dirty = true;
    const amount = Math.min(1, area / 600);
    this.onShatter(amount, center);
    return amount;
  }

  private spawn(x: number, y: number, z: number, vx: number, vy: number, vz: number) {
    const i = this.next;
    this.next = (this.next + 1) % MAX_SHARDS;
    this.pos[i * 3] = x;
    this.pos[i * 3 + 1] = y;
    this.pos[i * 3 + 2] = z;
    this.vel[i * 3] = vx;
    this.vel[i * 3 + 1] = vy;
    this.vel[i * 3 + 2] = vz;
    this.rot[i].setFromEuler(new THREE.Euler(Math.random() * 6.3, Math.random() * 6.3, Math.random() * 6.3));
    this.spinAxis[i].set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
    this.spin[i] = 4 + Math.random() * 14;
    // mostly small pieces, some big panes
    this.size[i] = 0.12 + Math.pow(Math.random(), 3) * 0.7;
    this.age[i] = 0;
    this.rest[i] = 0;
    this.alive[i] = 1;
    this.mesh.count = Math.max(this.mesh.count, i + 1);
  }

  update(dt: number) {
    if (this.mesh.count === 0) return;
    const g = CONFIG.gravity;
    let any = false;
    for (let i = 0; i < this.mesh.count; i++) {
      if (!this.alive[i]) continue;
      any = true;
      const p = i * 3;
      let scale = this.size[i];
      if (!this.rest[i]) {
        // flat pieces flutter: strong air drag, a little sideways drift
        const drag = Math.exp(-dt * (0.5 + 1.2 / (this.size[i] * 6)));
        this.vel[p] *= drag;
        this.vel[p + 2] *= drag;
        this.vel[p + 1] = (this.vel[p + 1] - g * dt) * Math.exp(-dt * 0.15);
        this.pos[p] += this.vel[p] * dt;
        this.pos[p + 1] += this.vel[p + 1] * dt;
        this.pos[p + 2] += this.vel[p + 2] * dt;
        this.q.setFromAxisAngle(this.spinAxis[i], this.spin[i] * dt);
        this.rot[i].premultiply(this.q);
        const floor = this.surfaceHeight(this.pos[p], this.pos[p + 2]) + 0.01;
        if (this.pos[p + 1] < floor) {
          this.pos[p + 1] = floor;
          if (Math.abs(this.vel[p + 1]) > 3 && floor > -0.5) {
            // bounce, losing most of the energy (and maybe breaking up further)
            this.vel[p + 1] *= -0.22;
            this.vel[p] *= 0.45;
            this.vel[p + 2] *= 0.45;
            this.spin[i] *= 0.5;
          } else {
            // settle flat on the ground (or sink in the sea)
            this.rest[i] = floor < -0.5 ? 2 : 1;
            const yaw = Math.random() * 6.3;
            this.rot[i].set(0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2));
            this.age[i] = 0;
          }
        }
      } else {
        this.age[i] += dt;
        const life = this.rest[i] === 2 ? 0.4 : SHARD_LIFE;
        const fade = 1 - THREE.MathUtils.smoothstep(this.age[i], life - 2, life);
        scale *= this.rest[i] === 2 ? 1 - this.age[i] / life : fade;
        if (this.age[i] >= life) {
          this.alive[i] = 0;
          scale = 0;
        }
      }
      this.s.setScalar(scale);
      this.v.set(this.pos[p], this.pos[p + 1], this.pos[p + 2]);
      this.m.compose(this.v, this.rot[i], this.s);
      this.mesh.setMatrixAt(i, this.m);
    }
    if (any || this.dirty) this.mesh.instanceMatrix.needsUpdate = true;
    this.dirty = false;
    if (!any) this.mesh.count = 0;
  }
}
