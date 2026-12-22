import * as THREE from 'three';
import type { World } from '../world/Collision';
import { PAINTERLY, SMOOTH } from '../style/Style';

/** painterly at full resolution: effects are see-through and hot ones glow */
const SOFT = PAINTERLY && SMOOTH;

// painterly: bursts step through flat colours, cream -> orange -> rust (linear rgb)
const BURST = [0xffe7b0, 0xff8a3d, 0xb5452e].map((h) => new THREE.Color(h));
const burst = (t: number) => BURST[t > 0.6 ? 0 : t > 0.25 ? 1 : 2]; // t: 1 = new, 0 = dead
const DUST = new THREE.Color(PAINTERLY ? 0xb7aec8 : 0xffffff);
const FOAM = new THREE.Color(0xe8f1f7);

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _n = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _s = new THREE.Vector3();
const Y = new THREE.Vector3(0, 1, 0);

/** Soft round dot used for every particle (drawn on a canvas, so no image files needed). */
let dotTexture: THREE.Texture | null | undefined;
export function softDot(): THREE.Texture | null {
  if (dotTexture !== undefined) return dotTexture;
  if (typeof document === 'undefined') return (dotTexture = null); // headless tests
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.35, 'rgba(255,255,255,0.6)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return (dotTexture = new THREE.CanvasTexture(c));
}

function glowMaterial(color: number, opacity: number, additive = true) {
  return new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

// ------------------------------------------------------------------------------------------
type ParticleMode = 'thrust' | 'spark' | 'dust' | 'mist';

/**
 * A pool of particles recycled in a ring. Each mode has its own color ramp:
 * thrust = white-hot -> cyan -> blue, spark = white -> orange, dust = grey puffs that fade in and out.
 */
export class Particles {
  readonly points: THREE.Points;
  private pos: Float32Array;
  private col: Float32Array;
  private vel: Float32Array;
  private life: Float32Array;
  private maxLife: Float32Array;
  private next = 0;

  constructor(
    scene: THREE.Scene,
    private max: number,
    size: number,
    private mode: ParticleMode,
    private drag: number,
    private gravity: number,
  ) {
    this.pos = new Float32Array(max * 3);
    this.col = new Float32Array(max * 4);
    this.vel = new Float32Array(max * 3);
    this.life = new Float32Array(max);
    this.maxLife = new Float32Array(max).fill(1);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(this.col, 4));
    const mat = new THREE.PointsMaterial({
      size,
      map: softDot(),
      vertexColors: true,
      transparent: true,
      blending: PAINTERLY || mode === 'dust' || mode === 'mist' ? THREE.NormalBlending : THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    scene.add(this.points);
  }

  /**
   * Spawns count particles at origin moving with baseVel plus random spread.
   * carrier: if the emitter is moving fast, spawn points are spread along its last
   * frame of travel so the stream doesn't break into dashes.
   */
  emit(
    origin: THREE.Vector3,
    baseVel: THREE.Vector3,
    count: number,
    spread: number,
    lifeMin: number,
    lifeMax: number,
    carrier?: THREE.Vector3,
  ) {
    for (let n = 0; n < count; n++) {
      const i = this.next;
      this.next = (this.next + 1) % this.max;
      const j = i * 3;
      const back = carrier ? Math.random() * 0.016 : 0;
      this.pos[j] = origin.x - (carrier ? carrier.x * back : 0);
      this.pos[j + 1] = origin.y - (carrier ? carrier.y * back : 0);
      this.pos[j + 2] = origin.z - (carrier ? carrier.z * back : 0);
      this.vel[j] = baseVel.x + (Math.random() - 0.5) * spread;
      this.vel[j + 1] = baseVel.y + (Math.random() - 0.5) * spread;
      this.vel[j + 2] = baseVel.z + (Math.random() - 0.5) * spread;
      const life = lifeMin + Math.random() * (lifeMax - lifeMin);
      this.life[i] = life;
      this.maxLife[i] = life;
    }
  }

  update(dt: number) {
    const drag = Math.max(0, 1 - dt * this.drag);
    for (let i = 0; i < this.max; i++) {
      const j = i * 3;
      const c = i * 4;
      if (this.life[i] <= 0) {
        this.col[c + 3] = 0;
        this.col[c] = this.col[c + 1] = this.col[c + 2] = 0;
        continue;
      }
      this.life[i] -= dt;
      const t = Math.max(0, this.life[i] / this.maxLife[i]); // 1 = new, 0 = dead
      this.vel[j + 1] -= this.gravity * dt;
      this.vel[j] *= drag;
      this.vel[j + 1] *= drag;
      this.vel[j + 2] *= drag;
      this.pos[j] += this.vel[j] * dt;
      this.pos[j + 1] += this.vel[j + 1] * dt;
      this.pos[j + 2] += this.vel[j + 2] * dt;
      if (PAINTERLY) {
        // flat colours; the alpha becomes a dither pattern (see Painterly.ts)
        const k = this.mode === 'dust' ? DUST : this.mode === 'mist' ? FOAM : burst(t);
        k.toArray(this.col, c);
        const puff = this.mode === 'dust' || this.mode === 'mist';
        if (SOFT && !puff) for (let e = 0; e < 3; e++) this.col[c + e] *= 1 + t * 1.5; // sparks bloom
        this.col[c + 3] = puff ? (SOFT ? 0.34 : 0.9) * Math.min(1, (1 - t) * 6) * t : Math.min(1, t * 4);
      } else if (this.mode === 'thrust') {
        this.col[c] = t * t * 0.9;
        this.col[c + 1] = t * 0.85;
        this.col[c + 2] = Math.min(1, t * 1.3);
        this.col[c + 3] = 1;
      } else if (this.mode === 'spark') {
        this.col[c] = t;
        this.col[c + 1] = t * (0.45 + 0.55 * t);
        this.col[c + 2] = t * t * t;
        this.col[c + 3] = 1;
      } else if (this.mode === 'mist') {
        // sea spray: white droplets that hang and thin out
        this.col[c] = 0.86;
        this.col[c + 1] = 0.9;
        this.col[c + 2] = 0.93;
        this.col[c + 3] = 0.5 * Math.min(1, (1 - t) * 6) * t;
      } else {
        this.col[c] = 0.62;
        this.col[c + 1] = 0.6;
        this.col[c + 2] = 0.56;
        this.col[c + 3] = 0.45 * Math.min(1, (1 - t) * 5) * t; // fade in fast, out slow
      }
    }
    const g = this.points.geometry;
    g.attributes.position.needsUpdate = true;
    g.attributes.color.needsUpdate = true;
  }
}

// ------------------------------------------------------------------------------------------
/**
 * Contrail: a camera-facing ribbon following an emitter. Points are dropped
 * further apart at high speed so the trail covers ~2 seconds; the vapor
 * spreads out and fades as it ages.
 */
export class Contrail {
  private readonly n = 96;
  private pts: THREE.Vector3[] = [];
  private age: Float32Array;
  private strength: Float32Array;
  private count = 0;
  private head = 0; // index of newest point
  private mesh: THREE.Mesh;
  private posArr: Float32Array;
  private colArr: Float32Array;
  private readonly life = 2.2;

  constructor(
    scene: THREE.Scene,
    private width: number,
  ) {
    for (let i = 0; i < this.n; i++) this.pts.push(new THREE.Vector3());
    this.age = new Float32Array(this.n);
    this.strength = new Float32Array(this.n);
    this.posArr = new Float32Array(this.n * 2 * 3);
    this.colArr = new Float32Array(this.n * 2 * 4);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.posArr, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(this.colArr, 4));
    const idx: number[] = [];
    for (let i = 0; i < this.n - 1; i++) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    geo.setIndex(idx);
    this.mesh = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);
  }

  /** Feed the emitter position every frame; strength 0 = no vapor. */
  feed(p: THREE.Vector3, strength: number, speed: number) {
    const spacing = Math.max(0.6, speed * 0.028);
    const lastFixed = (this.head - 1 + this.n) % this.n;
    // the newest point rides with the emitter; once it is far enough from the
    // previous one it gets left behind and a new live point starts
    if (this.count < 2 || this.pts[lastFixed].distanceTo(p) > spacing) {
      this.head = (this.head + 1) % this.n;
      this.count = Math.min(this.n, this.count + 1);
    }
    this.pts[this.head].copy(p);
    this.age[this.head] = 0;
    this.strength[this.head] = strength;
  }

  update(dt: number, camPos: THREE.Vector3) {
    for (let i = 0; i < this.n; i++) this.age[i] += dt;
    for (let k = 0; k < this.n; k++) {
      const i = (this.head - k + this.n) % this.n;
      const prev = (i + 1) % this.n; // newer
      const next = (i - 1 + this.n) % this.n; // older
      const visible = k < this.count;
      // unused slots collapse onto the oldest point so they draw nothing
      const p = visible ? this.pts[i] : this.pts[(this.head - (this.count - 1) + this.n) % this.n];
      // ribbon side vector: perpendicular to the trail and to the view direction
      _v.subVectors(k === 0 ? p : this.pts[prev], k === this.count - 1 ? p : this.pts[next]);
      _v2.subVectors(camPos, p);
      _n.crossVectors(_v, _v2);
      if (_n.lengthSq() < 1e-8) _n.set(0, 1, 0);
      const age = this.age[i];
      const w = visible ? this.width * (0.25 + age * 1.6) : 0;
      _n.normalize().multiplyScalar(w);
      const j = k * 6;
      this.posArr[j] = p.x + _n.x;
      this.posArr[j + 1] = p.y + _n.y;
      this.posArr[j + 2] = p.z + _n.z;
      this.posArr[j + 3] = p.x - _n.x;
      this.posArr[j + 4] = p.y - _n.y;
      this.posArr[j + 5] = p.z - _n.z;
      const fade = Math.max(0, 1 - age / this.life);
      let a = visible ? this.strength[i] * fade * fade * Math.min(1, k / 4) * 0.55 : 0;
      if (SOFT) a *= THREE.MathUtils.smoothstep(_v2.length(), 2, 16); // don't white out the camera
      const c = k * 8;
      for (let e = 0; e < 2; e++) {
        this.colArr[c + e * 4] = SOFT ? 0.86 : 1;
        this.colArr[c + e * 4 + 1] = SOFT ? 0.74 : 1;
        this.colArr[c + e * 4 + 2] = SOFT ? 0.78 : 1;
        this.colArr[c + e * 4 + 3] = a;
      }
    }
    const g = this.mesh.geometry;
    g.attributes.position.needsUpdate = true;
    g.attributes.color.needsUpdate = true;
  }
}

// ------------------------------------------------------------------------------------------
/** Translucent vapor cone that wraps the body near the sound barrier. */
export class VaporCone {
  private mesh: THREE.Mesh;
  private time = 0;

  constructor(scene: THREE.Scene) {
    const g = new THREE.ConeGeometry(1.6, 3.2, 32, 1, true);
    this.mesh = new THREE.Mesh(g, glowMaterial(0xffffff, 0, false));
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  /** intensity 0..1 */
  update(dt: number, center: THREE.Vector3, vel: THREE.Vector3, intensity: number) {
    this.time += dt;
    this.mesh.visible = intensity > 0.02;
    if (!this.mesh.visible) return;
    _v.copy(vel).normalize();
    // cone apex points forward just in front of the chest, opening backward
    this.mesh.quaternion.setFromUnitVectors(Y, _v);
    this.mesh.position.copy(center).addScaledVector(_v, -0.7);
    const flick = 0.85 + Math.sin(this.time * 40) * 0.1 + Math.random() * 0.1;
    this.mesh.scale.set(flick, 1 + Math.random() * 0.15, flick);
    (this.mesh.material as THREE.MeshBasicMaterial).opacity = 0.28 * intensity * flick;
  }
}

// ------------------------------------------------------------------------------------------
/** A ring that fades out on both edges (alpha per vertex). */
function softRing() {
  const g = new THREE.RingGeometry(0.74, 1, 96, 6);
  const p = g.attributes.position;
  const c = new Float32Array(p.count * 4).fill(1);
  for (let i = 0; i < p.count; i++) {
    const k = (Math.hypot(p.getX(i), p.getY(i)) - 0.74) / 0.26; // 0 inside .. 1 outside
    c[i * 4 + 3] = k < 0.8 ? (k / 0.8) ** 2 : (1 - k) / 0.2;
  }
  g.setAttribute('color', new THREE.BufferAttribute(c, 4));
  return g;
}

/** Expanding ring (+ flash disc). Used for the sonic boom and for blast impacts. */
export class Shockwave {
  private items: { group: THREE.Group; ring: THREE.Mesh; disc: THREE.Mesh; t: number; size: number; dur: number }[] = [];

  constructor(scene: THREE.Scene, pool = 4) {
    for (let i = 0; i < pool; i++) {
      const group = new THREE.Group();
      const ring = new THREE.Mesh(SOFT ? softRing() : new THREE.RingGeometry(0.8, 1, 64), glowMaterial(0xffffff, 0.8));
      if (SOFT) (ring.material as THREE.MeshBasicMaterial).vertexColors = true;
      const disc = new THREE.Mesh(new THREE.CircleGeometry(1, 48), glowMaterial(0xffffff, 0.35));
      group.add(ring, disc);
      group.visible = false;
      scene.add(group);
      this.items.push({ group, ring, disc, t: 99, size: 1, dur: 1 });
    }
  }

  /** facing: direction the ring faces (travel direction, or a surface normal) */
  trigger(pos: THREE.Vector3, facing: THREE.Vector3, size: number, duration: number) {
    const it = this.items.reduce((a, b) => (a.t > b.t ? a : b)); // reuse the oldest
    it.group.position.copy(pos);
    it.group.lookAt(pos.x + facing.x, pos.y + facing.y, pos.z + facing.z);
    it.t = 0;
    it.size = size;
    it.dur = duration;
    it.group.visible = true;
  }

  update(dt: number) {
    for (const it of this.items) {
      if (it.t >= it.dur) {
        it.group.visible = false;
        continue;
      }
      it.t += dt;
      const k = Math.min(1, it.t / it.dur);
      it.ring.scale.setScalar(it.size * (0.05 + Math.sqrt(k)));
      (it.ring.material as THREE.MeshBasicMaterial).opacity = (SOFT ? 0.35 : 0.8) * (1 - k);
      it.disc.scale.setScalar(it.size * (0.04 + 0.18 * k));
      (it.disc.material as THREE.MeshBasicMaterial).opacity = (SOFT ? 0.12 : 0.45) * Math.max(0, 1 - k * 2.5);
    }
  }
}

// ------------------------------------------------------------------------------------------
/** Repulsor beams: a bright core inside a cyan glow, fading out in a fraction of a second. */
export class Beams {
  private items: { group: THREE.Group; outer: THREE.Mesh; inner: THREE.Mesh; t: number; w: number }[] = [];
  private readonly dur = SOFT ? 0.26 : 0.18;

  constructor(scene: THREE.Scene) {
    const geo = new THREE.CylinderGeometry(1, 1, 1, 10, 1, true);
    geo.translate(0, 0.5, 0); // from the base (hand) up to the end
    for (let i = 0; i < 6; i++) {
      const group = new THREE.Group();
      const outer = new THREE.Mesh(geo, glowMaterial(PAINTERLY ? 0x7fb8e0 : 0x34c8ff, 0.7));
      const inner = new THREE.Mesh(geo, glowMaterial(0xf0fdff, 1));
      if (SOFT) (inner.material as THREE.MeshBasicMaterial).color.multiplyScalar(2);
      group.add(outer, inner);
      group.visible = false;
      scene.add(group);
      this.items.push({ group, outer, inner, t: 99, w: 1 });
    }
  }

  fire(from: THREE.Vector3, to: THREE.Vector3, power: number) {
    const it = this.items.reduce((a, b) => (a.t > b.t ? a : b));
    _v.subVectors(to, from);
    const len = _v.length();
    it.group.position.copy(from);
    it.group.quaternion.setFromUnitVectors(Y, _v.divideScalar(len));
    it.group.scale.set(1, len, 1);
    it.w = 0.1 + power * 0.25;
    it.t = 0;
    it.group.visible = true;
  }

  update(dt: number) {
    for (const it of this.items) {
      if (it.t >= this.dur) {
        it.group.visible = false;
        continue;
      }
      it.t += dt;
      const k = 1 - it.t / this.dur;
      it.outer.scale.set(it.w * k, 1, it.w * k);
      it.inner.scale.set(it.w * 0.35 * k, 1, it.w * 0.35 * k);
      (it.outer.material as THREE.MeshBasicMaterial).opacity = 0.7 * k;
    }
  }
}

// ------------------------------------------------------------------------------------------
/** Bright flash ball + a real light at blast impacts. */
export class ImpactFlashes {
  private items: { mesh: THREE.Mesh | THREE.Sprite; t: number; size: number }[] = [];
  private light: THREE.PointLight;
  private lightT = 99;
  private lightPower = 0;
  private readonly dur = SOFT ? 0.2 : PAINTERLY ? 0.5 : 0.3; // (soft: the fireball takes over)

  constructor(scene: THREE.Scene) {
    const geo = new THREE.SphereGeometry(1, 16, 12);
    for (let i = 0; i < 4; i++) {
      const mesh = SOFT
        ? new THREE.Sprite(new THREE.SpriteMaterial({ map: softDot(), transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending }))
        : new THREE.Mesh(geo, glowMaterial(PAINTERLY ? 0xffe7b0 : 0xbff6ff, 1, !PAINTERLY));
      mesh.visible = false;
      scene.add(mesh);
      this.items.push({ mesh, t: 99, size: 1 });
    }
    this.light = new THREE.PointLight(PAINTERLY ? 0xffa860 : 0x7fe9ff, 0, 30, 2);
    scene.add(this.light);
  }

  trigger(pos: THREE.Vector3, power: number) {
    const it = this.items.reduce((a, b) => (a.t > b.t ? a : b));
    it.mesh.position.copy(pos);
    it.t = 0;
    it.size = 0.8 + power * 2.6;
    it.mesh.visible = true;
    this.light.position.copy(pos);
    this.lightT = 0;
    this.lightPower = 30 + power * 120;
  }

  update(dt: number) {
    for (const it of this.items) {
      if (it.t >= this.dur) {
        it.mesh.visible = false;
        continue;
      }
      it.t += dt;
      const k = it.t / this.dur;
      it.mesh.scale.setScalar(it.size * (0.3 + 0.9 * Math.sqrt(k)) * (SOFT ? 2.6 : 1));
      (it.mesh.material as THREE.MeshBasicMaterial).opacity = SOFT ? (1 - k) ** 2 : 1 - k;
      if (PAINTERLY) (it.mesh.material as THREE.MeshBasicMaterial).color.copy(burst(1 - k)).multiplyScalar(SOFT ? 2 : 1);
    }
    this.lightT += dt;
    this.light.intensity = this.lightT < 0.35 ? this.lightPower * (1 - this.lightT / 0.35) : 0;
  }
}

// ------------------------------------------------------------------------------------------
/** Chunks knocked off buildings: little boxes with gravity, bouncing off the city. */
export class Debris {
  private mesh: THREE.InstancedMesh;
  private readonly max = 120;
  private next = 0;
  private pos: THREE.Vector3[] = [];
  private vel: THREE.Vector3[] = [];
  private axis: THREE.Vector3[] = [];
  private angle: number[] = [];
  private spin: number[] = [];
  private size: number[] = [];
  private life: number[] = [];

  constructor(
    scene: THREE.Scene,
    private world: World,
  ) {
    this.mesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({ color: 0x8d8a84, roughness: 0.9 }),
      this.max,
    );
    this.mesh.name = 'debris';
    this.mesh.castShadow = true;
    this.mesh.frustumCulled = false;
    for (let i = 0; i < this.max; i++) {
      this.pos.push(new THREE.Vector3());
      this.vel.push(new THREE.Vector3());
      this.axis.push(new THREE.Vector3(1, 0, 0));
      this.angle.push(0);
      this.spin.push(0);
      this.size.push(0);
      this.life.push(0);
      this.mesh.setMatrixAt(i, _m.makeScale(0, 0, 0));
    }
    scene.add(this.mesh);
  }

  burst(at: THREE.Vector3, normal: THREE.Vector3, count: number, force: number) {
    for (let n = 0; n < count; n++) {
      const i = this.next;
      this.next = (this.next + 1) % this.max;
      this.pos[i].copy(at).addScaledVector(normal, 0.3);
      // spray out from the surface in a cone
      this.vel[i]
        .set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5)
        .multiplyScalar(force * 0.9)
        .addScaledVector(normal, force * (0.5 + Math.random() * 0.6));
      this.axis[i].set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
      this.spin[i] = (Math.random() - 0.5) * 20;
      this.size[i] = 0.12 + Math.random() * 0.35;
      this.life[i] = 3 + Math.random() * 2;
    }
  }

  update(dt: number) {
    for (let i = 0; i < this.max; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      const p = this.pos[i];
      const v = this.vel[i];
      v.y -= 30 * dt;
      p.addScaledVector(v, dt);
      const r = this.size[i] * 0.5;
      if (this.world.resolveSphere(p, r, _n)) {
        const vn = v.dot(_n);
        if (vn < 0) v.addScaledVector(_n, -vn * 1.35); // bounce
        v.multiplyScalar(0.7); // and scrape
        this.spin[i] *= 0.7;
      }
      this.angle[i] += this.spin[i] * dt;
      const shrink = Math.min(1, this.life[i] / 0.5);
      _q.setFromAxisAngle(this.axis[i], this.angle[i]);
      _s.setScalar(this.size[i] * Math.max(0, shrink));
      this.mesh.setMatrixAt(i, _m.compose(p, _q, _s));
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
