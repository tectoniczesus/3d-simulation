import * as THREE from 'three';

/** Soft round dot used for every particle (made on a canvas, so no image files needed). */
function softDot(): THREE.Texture | null {
  if (typeof document === 'undefined') return null; // headless tests
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.35, 'rgba(255,255,255,0.6)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

/**
 * Glowing exhaust particles. A fixed pool recycled in a ring; additive blending
 * means fading the color to black makes a particle disappear.
 */
export class ThrusterParticles {
  readonly points: THREE.Points;
  private readonly max = 900;
  private pos: Float32Array;
  private col: Float32Array;
  private vel: Float32Array;
  private life: Float32Array;
  private maxLife: Float32Array;
  private next = 0;

  constructor(scene: THREE.Scene) {
    this.pos = new Float32Array(this.max * 3);
    this.col = new Float32Array(this.max * 3);
    this.vel = new Float32Array(this.max * 3);
    this.life = new Float32Array(this.max);
    this.maxLife = new Float32Array(this.max).fill(1);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3));
    const mat = new THREE.PointsMaterial({
      size: 0.5,
      map: softDot(),
      vertexColors: true,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    scene.add(this.points);
  }

  /** Shoots count particles from origin along dir (unit), inheriting carrierVel. */
  emit(origin: THREE.Vector3, dir: THREE.Vector3, carrierVel: THREE.Vector3, count: number, power: number) {
    for (let n = 0; n < count; n++) {
      const i = this.next;
      this.next = (this.next + 1) % this.max;
      const speed = 12 + power * 10 + Math.random() * 6;
      const j = i * 3;
      // spread the spawn point along the last bit of travel so fast flight leaves a continuous trail
      const back = Math.random() * 0.016;
      this.pos[j] = origin.x - carrierVel.x * back;
      this.pos[j + 1] = origin.y - carrierVel.y * back;
      this.pos[j + 2] = origin.z - carrierVel.z * back;
      this.vel[j] = dir.x * speed + carrierVel.x * 0.6 + (Math.random() - 0.5) * 2;
      this.vel[j + 1] = dir.y * speed + carrierVel.y * 0.6 + (Math.random() - 0.5) * 2;
      this.vel[j + 2] = dir.z * speed + carrierVel.z * 0.6 + (Math.random() - 0.5) * 2;
      const life = 0.18 + Math.random() * 0.22 + power * 0.06;
      this.life[i] = life;
      this.maxLife[i] = life;
    }
  }

  update(dt: number) {
    const drag = Math.max(0, 1 - dt * 4);
    for (let i = 0; i < this.max; i++) {
      const j = i * 3;
      if (this.life[i] <= 0) {
        this.col[j] = this.col[j + 1] = this.col[j + 2] = 0;
        continue;
      }
      this.life[i] -= dt;
      const t = Math.max(0, this.life[i] / this.maxLife[i]); // 1 = new, 0 = dead
      this.pos[j] += this.vel[j] * dt;
      this.pos[j + 1] += this.vel[j + 1] * dt;
      this.pos[j + 2] += this.vel[j + 2] * dt;
      this.vel[j] *= drag;
      this.vel[j + 1] *= drag;
      this.vel[j + 2] *= drag;
      // white-hot core fading through cyan to dark blue
      this.col[j] = t * t * 0.9;
      this.col[j + 1] = t * 0.85;
      this.col[j + 2] = Math.min(1, t * 1.3);
    }
    const g = this.points.geometry;
    g.attributes.position.needsUpdate = true;
    g.attributes.color.needsUpdate = true;
  }
}

/** Expanding shockwave ring + vapor flash when you break the sound barrier. */
export class SonicBoom {
  private group = new THREE.Group();
  private ring: THREE.Mesh;
  private disc: THREE.Mesh;
  private t = 99;
  private readonly duration = 0.8;

  constructor(scene: THREE.Scene) {
    const mat = (opacity: number) =>
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.8, 1, 64), mat(0.8));
    this.disc = new THREE.Mesh(new THREE.CircleGeometry(1, 48), mat(0.35));
    this.group.add(this.ring, this.disc);
    this.group.visible = false;
    scene.add(this.group);
  }

  trigger(pos: THREE.Vector3, dir: THREE.Vector3) {
    this.group.position.copy(pos);
    this.group.lookAt(pos.x + dir.x, pos.y + dir.y, pos.z + dir.z);
    this.t = 0;
    this.group.visible = true;
  }

  update(dt: number) {
    if (this.t >= this.duration) {
      this.group.visible = false;
      return;
    }
    this.t += dt;
    const k = this.t / this.duration;
    const ringScale = 2 + 45 * Math.sqrt(k);
    this.ring.scale.setScalar(ringScale);
    (this.ring.material as THREE.MeshBasicMaterial).opacity = 0.8 * (1 - k);
    this.disc.scale.setScalar(1.5 + 8 * k);
    (this.disc.material as THREE.MeshBasicMaterial).opacity = 0.45 * Math.max(0, 1 - k * 2.5);
  }
}
