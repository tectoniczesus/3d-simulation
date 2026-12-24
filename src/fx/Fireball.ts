import * as THREE from 'three';
import { col, G_CORE } from '../style/glsl';
import type { Glows } from './Glows';

const VERT = /* glsl */ `
attribute vec3 aStart;
attribute vec3 aVel;
attribute vec4 aInfo; // birth time, life, size, seed
attribute float aHot;
uniform float uTime;
varying vec2 vP;
varying float vAge;
varying float vSeed;
varying float vHot;
void main() {
  float t = uTime - aInfo.x;
  vAge = t / aInfo.y;
  vP = position.xy * 2.0;
  vSeed = aInfo.w;
  vHot = aHot;
  // thrown out fast, braked by the air, then carried up by its own heat
  vec3 p = aStart + aVel * (1.0 - exp(-5.0 * t)) / 5.0;
  p.y += t * t * 1.6 * (1.0 - aHot * 0.5);
  float grow = aInfo.z * (0.35 + 0.65 * (1.0 - exp(-t * 7.0))) * (1.0 + vAge * 0.5);
  if (t < 0.0 || vAge >= 1.0) grow = 0.0;
  vec4 mv = viewMatrix * vec4(p, 1.0);
  float a = aInfo.w * 6.28 + t * (fract(aInfo.w * 7.0) - 0.5) * 1.5;
  mv.xy += mat2(cos(a), sin(a), -sin(a), cos(a)) * position.xy * grow;
  // never right in front of the eyes
  if (mv.z > -1.5) mv.z = 10.0;
  gl_Position = projectionMatrix * mv;
}
`;
export const FIREBALL_FRAG = /* glsl */ `
varying vec2 vP;
varying float vAge;
varying float vSeed;
varying float vHot;
${G_CORE}
void main() {
  float r = length(vP);
  if (r > 1.0) discard;
  vec2 q = vP + vSeed * 40.0;
  float n = pNoise(q * 1.7) * 0.5 + pNoise(q * 3.9 + 5.0) * 0.32 + pNoise(q * 8.3 + 9.0) * 0.18;
  // the puff is eaten away from its rim inward as it ages
  float body = 1.0 - r + (n - 0.5) * 1.1 - vAge * vAge * 0.75;
  float d = smoothstep(0.05, 0.3, body) * (1.0 - smoothstep(0.8, 1.0, r));
  // white-hot, then orange, then rust; what's left is lilac smoke
  float heat = clamp(vHot * (1.25 - vAge * 2.1) + (body - 0.45) * 0.9 * (1.0 - vAge), 0.0, 1.0);
  vec3 smoke = mix(${col(0x4a3f66)}, ${col(0xb9a6c8)}, smoothstep(-0.6, 0.8, vP.y * 0.6 + n));
  vec3 c = mix(smoke, ${col(0xb5452e)}, smoothstep(0.06, 0.22, heat));
  c = mix(c, ${col(0xff8a3d)} * 1.25, smoothstep(0.2, 0.42, heat));
  c = mix(c, ${col(0xffe7b0)} * 1.9, smoothstep(0.5, 0.85, heat));
  float a = d * mix(0.55, 0.95, smoothstep(0.05, 0.3, heat)) * (1.0 - smoothstep(0.7, 1.0, vAge));
  if (a < 0.004) discard;
  gl_FragColor = vec4(c, a);
}
`;

/**
 * Explosions for the painterly look: lumps of fire that burst outward, cool from cream
 * through orange to rust, and roll away as lilac smoke. All motion happens on the
 * graphics card; a blast only writes its puffs once.
 */
export class Fireballs {
  readonly mesh: THREE.InstancedMesh | THREE.Mesh;
  private geo = new THREE.InstancedBufferGeometry();
  private start: THREE.InstancedBufferAttribute;
  private vel: THREE.InstancedBufferAttribute;
  private info: THREE.InstancedBufferAttribute;
  private hot: THREE.InstancedBufferAttribute;
  private time = { value: 0 };
  private next = 0;
  private until = 0;

  /** max: how many puffs there can be at once */
  constructor(
    scene: THREE.Scene,
    private max = 160,
    private glows?: Glows,
  ) {
    const MAX = max;
    this.start = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3);
    this.vel = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3);
    this.info = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4).fill(-99), 4);
    this.hot = new THREE.InstancedBufferAttribute(new Float32Array(MAX), 1);
    const quad = new THREE.PlaneGeometry(1, 1);
    this.geo.setAttribute('position', quad.getAttribute('position'));
    this.geo.setIndex(quad.index);
    this.geo.setAttribute('aStart', this.start);
    this.geo.setAttribute('aVel', this.vel);
    this.geo.setAttribute('aInfo', this.info);
    this.geo.setAttribute('aHot', this.hot);
    this.geo.instanceCount = MAX;
    for (let i = 0; i < MAX; i++) this.info.setY(i, 1); // (a life of 0 would divide by zero)
    const mat = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FIREBALL_FRAG, uniforms: { uTime: this.time }, transparent: true, depthWrite: false });
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.renderOrder = 5;
    scene.add(this.mesh);
  }

  /** one puff: hot 1 = fire, 0.15 = smoke */
  puff(at: THREE.Vector3, vx: number, vy: number, vz: number, delay: number, life: number, size: number, hot: number) {
    const i = this.next;
    this.next = (this.next + 1) % this.max;
    this.start.setXYZ(i, at.x, at.y, at.z);
    this.vel.setXYZ(i, vx, vy, vz);
    this.info.setXYZW(i, this.time.value + delay, life, size, Math.random());
    this.hot.setX(i, hot);
    this.until = Math.max(this.until, this.time.value + delay + life);
    for (const a of [this.start, this.vel, this.info, this.hot]) a.needsUpdate = true;
  }

  /** power 0..1; the fire leaves the surface along its normal */
  blast(at: THREE.Vector3, n: THREE.Vector3, power: number) {
    const size = 1.2 + power * 2.6;
    const R = () => Math.random() * 2 - 1;
    // smoke first, so the fire is drawn over it
    for (let i = 0; i < 5 + power * 7; i++) {
      const f = 5 + power * 9;
      this.puff(at, n.x * f * Math.random() + R() * f * 0.7, n.y * f * Math.random() + R() * f * 0.5 + 2, n.z * f * Math.random() + R() * f * 0.7, 0.05 + Math.random() * 0.12, 1.1 + Math.random() * 0.9 + power * 0.5, size * (1.0 + Math.random() * 0.7), 0.15);
    }
    for (let i = 0; i < 6 + power * 10; i++) {
      const f = 6 + power * 16;
      this.puff(at, n.x * f * Math.random() + R() * f * 0.55, n.y * f * Math.random() + R() * f * 0.55, n.z * f * Math.random() + R() * f * 0.55, Math.random() * 0.05, 0.35 + Math.random() * 0.4 + power * 0.25, size * (0.6 + Math.random() * 0.7), 0.75 + Math.random() * 0.25);
    }
  }

  /** the flash at the palm (of someone moving that fast) */
  muzzle(at: THREE.Vector3, dir: THREE.Vector3, power: number, vel?: THREE.Vector3) {
    this.glows?.flash(at, 2, 1.5, 1, 4 + power * 9, 0.13);
    for (let i = 0; i < 3; i++) {
      const f = 4 + i * 6;
      this.puff(at, dir.x * f + (vel?.x ?? 0), dir.y * f + (vel?.y ?? 0), dir.z * f + (vel?.z ?? 0), 0, 0.12 + i * 0.04, 0.5 + power * 0.9 - i * 0.12, 1);
    }
  }

  update(dt: number) {
    this.time.value += dt;
    this.mesh.visible = this.time.value < this.until;
  }
}
