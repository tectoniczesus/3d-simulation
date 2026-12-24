import * as THREE from 'three';
import { CONFIG } from '../config';
import { SHATTER_N, type CityLayout, type GlassUniforms } from '../world/City';

/**
 * Breaking glass. A sonic boom right next to buildings sends a shock front out at
 * CONFIG.flight.shockSpeed; every window facing it within the blast radius blows out
 * as the front arrives (so the damage ripples outward), and panes just past the
 * radius crack in a spider-web (drawn by the facade shader).
 *
 * The glass that comes out:
 *  - shards with real thickness (green edges), moved as flat plates: air pushes on
 *    them in proportion to how broadside they meet the airflow, so they flutter,
 *    glide sideways and tumble rather than drop like stones; big ones shatter again
 *    when they hit the street
 *  - tempered tower glass bursts into a cloud of tiny glittering cubes, old window
 *    glass into big daggers
 *  - glitter: fine bits that sparkle in the sun as they fall and lie on the street
 */

const MAX_SHARDS = 2500;
const MAX_GLITTER = 8000;
const SHARD_LIFE = 16;
const GLITTER_LIFE = 22;
const THICK = 0.008;

interface Face {
  nx: number;
  nz: number;
  plane: number;
  lo: number;
  hi: number;
  y0: number;
  y1: number;
  tempered: boolean;
}

interface Pending {
  at: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  size: number;
  glitter: number;
  shard: boolean;
  nx: number;
  nz: number;
}

/** A thin triangular plate in the XZ plane (thickness along Y), edges tinted green. */
function shardGeometry() {
  const top = [
    [-0.5, -0.35],
    [0.55, -0.1],
    [-0.1, 0.5],
  ];
  const pos: number[] = [];
  const col: number[] = [];
  const face = [0.92, 0.97, 0.96];
  const edge = [0.25, 0.55, 0.42];
  const v = (x: number, y: number, z: number, c: number[]) => {
    pos.push(x, y, z);
    col.push(...c);
  };
  const h = THICK / 2;
  // top and bottom
  v(top[0][0], h, top[0][1], face);
  v(top[2][0], h, top[2][1], face);
  v(top[1][0], h, top[1][1], face);
  v(top[0][0], -h, top[0][1], face);
  v(top[1][0], -h, top[1][1], face);
  v(top[2][0], -h, top[2][1], face);
  // the three edges
  for (let i = 0; i < 3; i++) {
    const a = top[i];
    const b = top[(i + 1) % 3];
    v(a[0], h, a[1], edge);
    v(b[0], h, b[1], edge);
    v(b[0], -h, b[1], edge);
    v(a[0], h, a[1], edge);
    v(b[0], -h, b[1], edge);
    v(a[0], -h, a[1], edge);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

export class GlassBreaker {
  private mesh: THREE.InstancedMesh;
  // shards (rigid plates)
  private pos = new Float32Array(MAX_SHARDS * 3);
  private vel = new Float32Array(MAX_SHARDS * 3);
  private rot: THREE.Quaternion[] = [];
  private ang: THREE.Vector3[] = [];
  private dim = new Float32Array(MAX_SHARDS * 2);
  /** when it came to rest (s) */
  private restAt = new Float32Array(MAX_SHARDS);
  private rest = new Uint8Array(MAX_SHARDS);
  private alive = new Uint8Array(MAX_SHARDS);
  private next = 0;
  // glitter (points)
  private glitter: THREE.Points;
  private gPos: Float32Array;
  private gVel = new Float32Array(MAX_GLITTER * 3);
  private gRestAt = new Float32Array(MAX_GLITTER);
  private gAlpha: Float32Array;
  private gRest = new Uint8Array(MAX_GLITTER);
  private gNext = 0;
  private gCount = 0;
  private glitterMat: THREE.ShaderMaterial;

  private pending: Pending[] = [];
  private ring = 0;
  private time = 0;
  private landings = 0;
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private s = new THREE.Vector3();
  private v = new THREE.Vector3();
  private n = new THREE.Vector3();
  private w = new THREE.Vector3();

  /** windows started breaking: (how much glass 0..1, centre of the blast) */
  onShatter: (amount: number, at: THREE.Vector3) => void = () => {};
  /** a pane blew out here, facing (nx, 0, nz): for a puff of glass dust */
  onPane: (at: THREE.Vector3, nx: number, nz: number) => void = () => {};
  /** shards landed on the street this frame (for the tinkle) */
  onLand: (count: number, at: THREE.Vector3) => void = () => {};

  constructor(
    scene: THREE.Scene,
    private layout: CityLayout,
    private uniforms: GlassUniforms,
    private broken: THREE.InstancedBufferAttribute,
    private surfaceHeight: (x: number, z: number) => number,
  ) {
    const mat = new THREE.MeshStandardMaterial({
      color: 0xd6ece6,
      vertexColors: true,
      metalness: 0.75,
      roughness: 0.03,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.InstancedMesh(shardGeometry(), mat, MAX_SHARDS);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
    for (let i = 0; i < MAX_SHARDS; i++) {
      this.rot.push(new THREE.Quaternion());
      this.ang.push(new THREE.Vector3());
    }
    scene.add(this.mesh);

    // glitter: points that twinkle (HDR peaks, so the bloom catches them)
    const g = new THREE.BufferGeometry();
    this.gPos = new Float32Array(MAX_GLITTER * 3);
    this.gAlpha = new Float32Array(MAX_GLITTER);
    const seed = new Float32Array(MAX_GLITTER);
    for (let i = 0; i < MAX_GLITTER; i++) seed[i] = Math.random();
    g.setAttribute('position', new THREE.BufferAttribute(this.gPos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aAlpha', new THREE.BufferAttribute(this.gAlpha, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    this.glitterMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uScale: { value: 600 } },
      vertexShader: /* glsl */ `
        attribute float aAlpha;
        attribute float aSeed;
        uniform float uTime;
        uniform float uScale;
        varying float vI;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          // each bit flashes when it turns to catch the sun
          float tw = pow(max(0.0, sin(uTime * (6.0 + aSeed * 14.0) + aSeed * 40.0)), 18.0);
          vI = aAlpha * (0.35 + 5.0 * tw);
          gl_PointSize = clamp(uScale * (0.025 + 0.02 * tw) / -mv.z, 1.0, 5.0);
          if (aAlpha <= 0.0) gl_PointSize = 0.0;
        }
      `,
      fragmentShader: /* glsl */ `
        varying float vI;
        void main() {
          vec2 c = gl_PointCoord - 0.5;
          float d = length(c);
          // a tiny star: round core plus a cross
          float a = smoothstep(0.5, 0.1, d) + 0.5 * smoothstep(0.08, 0.0, min(abs(c.x), abs(c.y))) * smoothstep(0.5, 0.2, d);
          gl_FragColor = vec4(vec3(0.92, 0.97, 1.0) * vI * a, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.glitter = new THREE.Points(g, this.glitterMat);
    this.glitter.frustumCulled = false;
    g.setDrawRange(0, 0);
    scene.add(this.glitter);
  }

  /** pixel height of the viewport, so glitter keeps its size on screen */
  setViewport(heightPx: number, fovDeg: number) {
    this.glitterMat.uniforms.uScale.value = heightPx / (2 * Math.tan((fovDeg * Math.PI) / 360));
  }

  /**
   * A shock wave at `center` reaching `radius` metres; `push` is the direction it
   * travels. Nothing happens unless a building is within `near` metres.
   * Returns how much glass will break (0 = nothing in reach).
   */
  blast(center: THREE.Vector3, radius: number, push?: THREE.Vector3, near = radius): number {
    const r2 = radius * radius;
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
    // panes break out to ~radius, and crack a bit beyond (the shader does that part)
    const crackR = radius * 1.4;
    this.layout.buildings.forEach((b, i) => {
      if (b.style > 2) return;
      const bx = b.box;
      const dx = Math.max(bx.minX - center.x, 0, center.x - bx.maxX);
      const dy = Math.max(bx.minY - center.y, 0, center.y - bx.maxY);
      const dz = Math.max(bx.minZ - center.z, 0, center.z - bx.maxZ);
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > crackR * crackR) return;
      hit.push(i);
      if (d2 > r2) return;
      const y0 = Math.max(bx.minY + 0.6, center.y - radius);
      const y1 = Math.min(bx.maxY - 1.6, center.y + radius);
      if (y1 <= y0) return;
      const tempered = b.style === 2;
      const cand: Face[] = [];
      if (center.x < bx.minX) cand.push({ nx: -1, nz: 0, plane: bx.minX, lo: bx.minZ, hi: bx.maxZ, y0, y1, tempered });
      if (center.x > bx.maxX) cand.push({ nx: 1, nz: 0, plane: bx.maxX, lo: bx.minZ, hi: bx.maxZ, y0, y1, tempered });
      if (center.z < bx.minZ) cand.push({ nx: 0, nz: -1, plane: bx.minZ, lo: bx.minX, hi: bx.maxX, y0, y1, tempered });
      if (center.z > bx.maxZ) cand.push({ nx: 0, nz: 1, plane: bx.maxZ, lo: bx.minX, hi: bx.maxX, y0, y1, tempered });
      for (const f of cand) {
        const d = f.nx !== 0 ? Math.abs(center.x - f.plane) : Math.abs(center.z - f.plane);
        if (d >= radius) continue;
        // the part of the face inside the (inner, surely broken) blast sphere
        const rc = Math.sqrt(r2 - d * d) * 0.85;
        const c = f.nx !== 0 ? center.z : center.x;
        f.lo = Math.max(f.lo, c - rc);
        f.hi = Math.min(f.hi, c + rc);
        f.y0 = Math.max(f.y0, center.y - rc);
        f.y1 = Math.min(f.y1, center.y + rc);
        if (f.hi <= f.lo || f.y1 <= f.y0) continue;
        area += (f.hi - f.lo) * (f.y1 - f.y0);
        faces.push(f);
      }
    });
    if (!hit.length) return 0;

    // the shader breaks and cracks the panes as the front passes
    this.uniforms.uShatter.value[this.ring].set(center.x, center.y, center.z, radius);
    this.uniforms.uShatterT.value[this.ring >> 2].setComponent(this.ring & 3, this.time);
    this.ring = (this.ring + 1) % SHATTER_N;
    for (const i of hit) this.broken.setX(i, 1);
    this.broken.needsUpdate = true;
    if (!faces.length) return 0;

    const c = CONFIG.flight.shockSpeed;
    const total = area;
    const shardBudget = Math.min(900, Math.round(area / 1.6));
    for (const f of faces) {
      const share = ((f.hi - f.lo) * (f.y1 - f.y0)) / total;
      const n = Math.max(1, Math.round(shardBudget * share));
      for (let k = 0; k < n; k++) {
        const a = f.lo + Math.random() * (f.hi - f.lo);
        const y = f.y0 + Math.random() * (f.y1 - f.y0);
        const x = f.nx !== 0 ? f.plane + f.nx * 0.06 : a;
        const z = f.nx !== 0 ? a : f.plane + f.nz * 0.06;
        const dist = Math.hypot(x - center.x, y - center.y, z - center.z);
        // closer to the blast = thrown harder (the overpressure pushes glass in, the
        // suction behind the front pulls it out: it comes out toward the street)
        const k2 = 1 - Math.min(1, dist / radius);
        const out = 2 + Math.random() * 4 + k2 * 12;
        let vx = f.nx * out + (Math.random() - 0.5) * 4;
        const vy = (Math.random() - 0.2) * 4 + k2 * 2;
        let vz = f.nz * out + (Math.random() - 0.5) * 4;
        if (push) {
          vx += push.x * k2 * 8;
          vz += push.z * k2 * 8;
        }
        const size = f.tempered ? 0.06 + Math.pow(Math.random(), 2) * 0.16 : 0.14 + Math.pow(Math.random(), 2.5) * 0.75;
        this.pending.push({
          at: this.time + dist / c,
          x,
          y,
          z,
          vx,
          vy,
          vz,
          size,
          glitter: f.tempered ? 2 : 0.67,
          shard: true,
          nx: f.nx,
          nz: f.nz,
        });
      }
    }
    const amount = Math.min(1, area / 600);
    const first = Math.max(0, closest) / c;
    this.pending.push({ at: this.time + first, x: center.x, y: center.y, z: center.z, vx: amount, vy: 0, vz: 0, size: 0, glitter: 0, shard: false, nx: 0, nz: 0 });
    return amount;
  }

  private spawnShard(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number) {
    const i = this.next;
    this.next = (this.next + 1) % MAX_SHARDS;
    this.pos.set([x, y, z], i * 3);
    this.vel.set([vx, vy, vz], i * 3);
    this.rot[i].setFromEuler(new THREE.Euler(Math.random() * 6.3, Math.random() * 6.3, Math.random() * 6.3));
    this.ang[i].set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(14);
    // irregular outlines: stretch the base triangle differently each time
    const stretch = 0.5 + Math.random() * 1.2;
    this.dim[i * 2] = size * stretch;
    this.dim[i * 2 + 1] = size / Math.sqrt(stretch);
    this.rest[i] = 0;
    this.alive[i] = 1;
    this.mesh.count = Math.max(this.mesh.count, i + 1);
  }

  private spawnGlitter(x: number, y: number, z: number, vx: number, vy: number, vz: number) {
    const i = this.gNext;
    this.gNext = (this.gNext + 1) % MAX_GLITTER;
    this.gPos.set([x, y, z], i * 3);
    this.gVel.set([vx, vy, vz], i * 3);
    this.gRest[i] = 0;
    this.gAlpha[i] = 1;
    this.gCount = Math.max(this.gCount, i + 1);
  }

  update(dt: number) {
    this.time += dt;
    this.uniforms.uGlassTime.value = this.time;
    this.glitterMat.uniforms.uTime.value = this.time;

    // the shock front reaching panes
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const e = this.pending[i];
      if (e.at > this.time) continue;
      this.pending[i] = this.pending[this.pending.length - 1];
      this.pending.pop();
      this.v.set(e.x, e.y, e.z);
      if (!e.shard) {
        this.onShatter(e.vx, this.v);
        continue;
      }
      this.spawnShard(e.x, e.y, e.z, e.vx, e.vy, e.vz, e.size);
      for (let k = 0; k < Math.round(e.glitter * 3 * (0.6 + Math.random() * 0.8)); k++) {
        this.spawnGlitter(e.x, e.y, e.z, e.vx * (0.6 + Math.random() * 0.6) + (Math.random() - 0.5) * 5, e.vy + (Math.random() - 0.5) * 5, e.vz * (0.6 + Math.random() * 0.6) + (Math.random() - 0.5) * 5);
      }
      if (Math.random() < 0.08) this.onPane(this.v, e.nx, e.nz);
    }

    this.landings = 0;
    this.updateShards(dt);
    this.updateGlitter(dt);
    if (this.landings > 0) {
      this.v.set(this.pos[0], this.pos[1], this.pos[2]);
      this.onLand(this.landings, this.v);
    }
  }

  private updateShards(dt: number) {
    if (this.mesh.count === 0) return;
    const g = CONFIG.gravity;
    let any = false;
    let moved = false;
    for (let i = 0; i < this.mesh.count; i++) {
      if (!this.alive[i]) continue;
      any = true;
      // lying on the paving, and not about to fade
      if (this.rest[i] === 1 && this.time - this.restAt[i] < SHARD_LIFE - 2) continue;
      moved = true;
      const p = i * 3;
      let sx = this.dim[i * 2];
      let sz = this.dim[i * 2 + 1];
      if (!this.rest[i]) {
        // a falling plate: air pushes along its normal in proportion to how
        // broadside it meets the airflow (A/m = 1 / (rho_glass * thickness))
        const v = this.v.set(this.vel[p], this.vel[p + 1], this.vel[p + 2]);
        const n = this.n.set(0, 1, 0).applyQuaternion(this.rot[i]);
        const sp = v.length();
        const vn = v.dot(n);
        const kN = 0.06;
        v.addScaledVector(n, -kN * vn * Math.abs(vn) * dt);
        v.multiplyScalar(Math.exp(-dt * 0.04 * sp)); // edge-on skin friction
        v.y -= g * dt;
        // the air turns it broadside (and it overshoots: flutter), spin decays
        if (sp > 0.5) {
          this.w.crossVectors(n, v).multiplyScalar((vn / sp) * 2.2 * dt / Math.max(0.1, sx));
          this.ang[i].add(this.w);
        }
        this.ang[i].multiplyScalar(Math.exp(-dt * 0.8));
        const wl = this.ang[i].length();
        if (wl > 1e-4) {
          this.q.setFromAxisAngle(this.w.copy(this.ang[i]).divideScalar(wl), wl * dt);
          this.rot[i].premultiply(this.q);
        }
        this.vel[p] = v.x;
        this.vel[p + 1] = v.y;
        this.vel[p + 2] = v.z;
        this.pos[p] += v.x * dt;
        this.pos[p + 1] += v.y * dt;
        this.pos[p + 2] += v.z * dt;
        const floor = this.surfaceHeight(this.pos[p], this.pos[p + 2]) + THICK * 0.5;
        if (this.pos[p + 1] < floor) {
          this.pos[p + 1] = floor;
          const impact = -v.y;
          if (floor < -0.5) {
            this.rest[i] = 2; // sank
            this.restAt[i] = this.time;
          } else if (impact > 7 && sx > 0.16) {
            // big pieces shatter on the street
            this.landings++;
            const pieces = 2 + Math.floor(Math.random() * 3);
            const size = sx * (0.35 + Math.random() * 0.15);
            for (let k = 0; k < pieces; k++) {
              const a = Math.random() * 6.28;
              const h = 1.5 + Math.random() * 3;
              this.spawnShard(this.pos[p], floor + 0.02, this.pos[p + 2], v.x * 0.3 + Math.cos(a) * h, 1 + Math.random() * impact * 0.15, v.z * 0.3 + Math.sin(a) * h, size);
            }
            for (let k = 0; k < 10; k++) {
              const a = Math.random() * 6.28;
              const h = 1 + Math.random() * 4;
              this.spawnGlitter(this.pos[p], floor + 0.02, this.pos[p + 2], Math.cos(a) * h, 0.5 + Math.random() * 3, Math.sin(a) * h);
            }
            this.alive[i] = 0;
            sx = sz = 0;
          } else if (impact > 2.5) {
            // bounce: loses most of its energy, skitters, spins
            this.landings++;
            this.vel[p + 1] = impact * 0.18;
            this.vel[p] *= 0.5;
            this.vel[p + 2] *= 0.5;
            this.ang[i].multiplyScalar(0.6).add(this.w.set(Math.random() - 0.5, 0, Math.random() - 0.5).multiplyScalar(8));
          } else {
            // settle flat, slightly tilted on the paving
            this.rest[i] = 1;
            const yaw = Math.random() * 6.3;
            this.rot[i].setFromEuler(new THREE.Euler((Math.random() - 0.5) * 0.12, yaw, (Math.random() - 0.5) * 0.12));
            this.restAt[i] = this.time;
          }
        }
      } else {
        const age = this.time - this.restAt[i];
        const life = this.rest[i] === 2 ? 0.4 : SHARD_LIFE;
        const k = this.rest[i] === 2 ? Math.max(0, 1 - age / life) : 1 - THREE.MathUtils.smoothstep(age, life - 2, life);
        sx *= k;
        sz *= k;
        if (age >= life) {
          this.alive[i] = 0;
          sx = sz = 0;
        }
      }
      this.s.set(sx, sx > 0 ? 1 : 0, sz);
      this.v.set(this.pos[p], this.pos[p + 1], this.pos[p + 2]);
      this.m.compose(this.v, this.rot[i], this.s);
      this.mesh.setMatrixAt(i, this.m);
    }
    if (moved) {
      this.mesh.instanceMatrix.addUpdateRange(0, this.mesh.count * 16);
      this.mesh.instanceMatrix.needsUpdate = true;
    }
    if (!any) this.mesh.count = 0;
  }

  private updateGlitter(dt: number) {
    if (this.gCount === 0) return;
    const g = CONFIG.gravity;
    let any = false;
    let moved = false;
    let faded = false;
    // tiny bits: heavy drag, they drift down slowly
    const drag = Math.exp(-dt * 1.4);
    for (let i = 0; i < this.gCount; i++) {
      if (this.gAlpha[i] <= 0) continue;
      any = true;
      const p = i * 3;
      if (!this.gRest[i]) {
        moved = true;
        this.gVel[p] *= drag;
        this.gVel[p + 2] *= drag;
        this.gVel[p + 1] = (this.gVel[p + 1] - g * 0.5 * dt) * drag;
        this.gPos[p] += this.gVel[p] * dt;
        this.gPos[p + 1] += this.gVel[p + 1] * dt;
        this.gPos[p + 2] += this.gVel[p + 2] * dt;
        const floor = this.surfaceHeight(this.gPos[p], this.gPos[p + 2]) + 0.005;
        if (this.gPos[p + 1] < floor) {
          this.gPos[p + 1] = floor;
          this.gRest[i] = floor < -0.5 ? 2 : 1;
          this.gRestAt[i] = this.time;
        }
      } else {
        const life = this.gRest[i] === 2 ? 0.3 : GLITTER_LIFE;
        const age = this.time - this.gRestAt[i];
        if (age < life - 4) continue;
        this.gAlpha[i] = age >= life ? 0 : 1 - THREE.MathUtils.smoothstep(age, life - 4, life);
        faded = true;
      }
    }
    const geo = this.glitter.geometry;
    const { position, aAlpha } = geo.attributes as Record<string, THREE.BufferAttribute>;
    // (only what is in use goes up to the graphics card, and only when it changed)
    if (moved) {
      position.addUpdateRange(0, this.gCount * 3);
      position.needsUpdate = true;
    }
    if (moved || faded) {
      aAlpha.addUpdateRange(0, this.gCount);
      aAlpha.needsUpdate = true;
    }
    this.glitter.visible = any;
    geo.setDrawRange(0, any ? this.gCount : 0);
    if (!any) this.gCount = 0;
  }
}
