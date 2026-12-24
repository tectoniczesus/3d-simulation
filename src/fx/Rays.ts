import * as THREE from 'three';
import { G_CORE } from '../style/glsl';

const BEAM = 0;
const BLAST = 1;
const TRACER = 2;
const FLASH = 3;
const ORB = 4;

const VERT = /* glsl */ `
attribute vec3 aFrom;
attribute vec3 aTo;
attribute vec4 aColor; // rgb, strength
attribute vec4 aShape; // half width, kind, seed, age 0..1
varying vec2 vP; // across -1..1, metres from the start
varying float vLeft; // metres to the end
varying vec4 vColor;
varying vec3 vShape;
void main() {
  vec3 axis = aTo - aFrom;
  float len = length(axis);
  axis = len > 0.001 ? axis / len : vec3(0.0, 1.0, 0.0);
  float k = position.y;
  // rows bunched up near the hand, where a long ribbon turns the most to face the eye
  float s = len * (aShape.y < 1.5 ? k * k * k : k);
  vec3 p = aFrom + axis * s;
  vec3 eye = cameraPosition - p;
  float d = length(eye);
  vec3 side = cross(axis, eye);
  float l = length(side);
  float w = aShape.x;
  // it leaves the palm narrow and swells
  if (aShape.y < 0.5) w *= mix(0.3, 1.0, smoothstep(0.0, 1.8, s));
  else if (aShape.y < 1.5) w *= mix(0.35, 1.0, smoothstep(0.0, 2.6, s)) * (1.0 - 0.45 * aShape.w);
  // far off: never thinner than a pixel, only dimmer
  float wide = max(w, 2.2 * d / (projectionMatrix[1][1] * 1080.0));
  p += (l > 0.0001 ? side / l : vec3(1.0, 0.0, 0.0)) * position.x * wide;
  vP = vec2(position.x, s);
  if (aShape.y > 3.5) {
    // a ball: a square facing the camera
    vP.y = k * 2.0 - 1.0;
    wide = w;
    p = aFrom + (vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]) * vP.x + vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]) * vP.y) * w;
  }
  vLeft = len - s;
  vColor = vec4(aColor.rgb, aColor.a * w / wide * exp(-d / 1400.0));
  vShape = aShape.yzw;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}
`;

const FRAG = /* glsl */ `
uniform float uTime;
varying vec2 vP;
varying float vLeft;
varying vec4 vColor;
varying vec3 vShape; // kind, seed, age
${G_CORE}
void main() {
  float x = abs(vP.x);
  float s = vP.y;
  float seed = vShape.y * 31.0;
  float age = vShape.z;
  float soft = (1.0 - x * x) * (1.0 - x * x); // (the ribbon's own edge never shows)
  float core;
  float glow;
  float a = vColor.a;
  if (vShape.x < 1.5) {
    // a white-hot thread in the middle, coloured strands racing along it, a soft glow around
    float y = vP.x + (pNoise(vec2(s * 0.7 - uTime * 26.0, seed)) - 0.5) * 0.24 * smoothstep(0.2, 3.0, s);
    float n = pNoise(vec2(s * 1.1 - uTime * 42.0, y * 5.0 + seed)) * 0.6 + pNoise(vec2(s * 3.1 - uTime * 70.0, y * 12.0 + seed)) * 0.4;
    core = 1.0 - smoothstep(0.1, 0.19, abs(y) + (n - 0.5) * 0.14);
    glow = (exp(-y * y * 10.0) * (0.1 + 1.0 * n * n) + 0.1) * soft;
    a *= smoothstep(0.0, 0.1, s) * smoothstep(0.0, 0.3, vLeft);
    if (vShape.x > 0.5) {
      // a blast thins out and breaks into wisps
      core *= smoothstep(0.75, 0.2, age);
      glow *= smoothstep(age * 1.1 - 0.3, age * 1.1, n);
      a *= (1.0 - age);
    }
  } else if (vShape.x < 2.5) {
    // a round: hot head, fading tail
    float f = s / (s + vLeft + 0.001);
    core = (1.0 - smoothstep(0.18, 0.4, x)) * f * f * smoothstep(0.0, 0.05, 1.0 - f);
    glow = soft * f * 0.55;
  } else if (vShape.x > 3.5) {
    // energy gathering in a palm: strands drawn in to a white-hot ball (age = how full)
    float r = length(vP);
    vec2 to = vP / max(r, 0.01);
    float n = pNoise(to * 2.6 + vec2(r * 4.0 + uTime * 9.0, seed + r * 2.0)) * 0.65 + pNoise(to * 6.0 + vec2(r * 7.0 + uTime * 16.0, seed)) * 0.35;
    float ball = 0.1 + age * 0.16;
    core = 1.0 - smoothstep(ball, ball + 0.1, r + (n - 0.5) * 0.12);
    glow = max(0.0, 1.0 - r) * max(0.0, 1.0 - r) * (0.25 + 1.5 * n * n);
  } else {
    // a tongue of flame at the muzzle
    float f = s / (s + vLeft + 0.001);
    float n = pNoise(vec2(f * 5.0 + seed, vP.x * 3.0 + seed));
    float e = x / (2.3 * sqrt(f + 0.004) * (1.0 - f) + 0.001) + (n - 0.5) * 0.7;
    core = 1.0 - smoothstep(0.35, 0.6, e);
    glow = 1.0 - smoothstep(0.65, 0.95, e);
    a *= 1.0 - age * age;
  }
  vec3 c = vColor.rgb * glow + (vColor.rgb * 0.35 + 0.65) * core * 2.4;
  gl_FragColor = vec4(c * a, 1.0);
}
`;

const MAX = 220;
const ROWS = 18;
const STRIDE = 14;

interface Lit {
  kind: number;
  from: THREE.Vector3;
  to: THREE.Vector3;
  color: THREE.Color;
  width: number;
  power: number;
  age: number;
  life: number;
  seed: number;
  /** moving along with whoever fired it */
  vel: THREE.Vector3;
}

/**
 * Light that shoots: beams, palm blasts, tracer rounds and muzzle flames. Soft ribbons turned
 * to face the eye, all of them in one draw. Beams and tracers are put in anew every frame.
 */
export class Rays {
  readonly mesh: THREE.Mesh;
  private data = new Float32Array(MAX * STRIDE);
  private buf = new THREE.InstancedInterleavedBuffer(this.data, STRIDE).setUsage(THREE.DynamicDrawUsage) as THREE.InstancedInterleavedBuffer;
  private geo = new THREE.InstancedBufferGeometry();
  private time = { value: 0 };
  private n = 0;
  private lit: Lit[] = [];

  constructor(scene: THREE.Scene) {
    const strip = new THREE.PlaneGeometry(2, 1, 1, ROWS).translate(0, 0.5, 0);
    this.geo.setAttribute('position', strip.getAttribute('position'));
    this.geo.setIndex(strip.index);
    let at = 0;
    for (const [name, size] of [['aFrom', 3], ['aTo', 3], ['aColor', 4], ['aShape', 4]] as const) {
      this.geo.setAttribute(name, new THREE.InterleavedBufferAttribute(this.buf, size, at));
      at += size;
    }
    this.geo.instanceCount = 1; // (never none: the first draw behind the menu builds the shader)
    const mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: { uTime: this.time },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      forceSinglePass: true,
    });
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.name = 'rays';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 6;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  /** the palm's blast; vel: how the shooter moves */
  blast(from: THREE.Vector3, to: THREE.Vector3, power: number, color: THREE.Color, vel: THREE.Vector3) {
    this.light(BLAST, from, to, 0.24 + power * 0.42, 0.9 + power * 0.5, 0.2 + power * 0.12, color, vel);
  }

  /** flame out of a barrel; side: how far off to the sides it may lick */
  flash(at: THREE.Vector3, dir: THREE.Vector3, size: number, color: THREE.Color, vel: THREE.Vector3, side = 0) {
    const to = at.clone().addScaledVector(dir, size);
    if (side) to.add(new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(size * side));
    this.light(FLASH, at, to, size * 0.24, 0.8, 0.04, color, vel);
  }

  private light(kind: number, from: THREE.Vector3, to: THREE.Vector3, width: number, power: number, life: number, color: THREE.Color, vel: THREE.Vector3) {
    if (this.lit.length > 60) this.lit.shift();
    this.lit.push({ kind, from: from.clone(), to: to.clone(), color, width, power, age: 0, life, seed: Math.random(), vel: vel.clone() });
  }

  begin(dt: number) {
    this.time.value = (this.time.value + dt) % 100;
    this.n = 0;
    for (let i = this.lit.length - 1; i >= 0; i--) {
      const l = this.lit[i];
      this.put(l.kind, l.from, l.to, l.width, l.power, l.color, l.seed, l.age / l.life);
      l.from.addScaledVector(l.vel, dt);
      if (l.kind === FLASH) l.to.addScaledVector(l.vel, dt);
      l.age += dt;
      if (l.age >= l.life) this.lit.splice(i, 1);
    }
  }
  beam(from: THREE.Vector3, to: THREE.Vector3, width: number, power: number, color: THREE.Color, seed: number) {
    this.put(BEAM, from, to, width, power, color, seed, 0);
  }
  tracer(tail: THREE.Vector3, head: THREE.Vector3, width: number, color: THREE.Color) {
    this.put(TRACER, tail, head, width, 1, color, 0, 0);
  }

  /** a ball of energy, 0..1 full */
  orb(at: THREE.Vector3, radius: number, full: number, color: THREE.Color) {
    this.put(ORB, at, at, radius, 0.6 + full * 0.4, color, 0.3, full);
  }

  private put(kind: number, from: THREE.Vector3, to: THREE.Vector3, width: number, power: number, c: THREE.Color, seed: number, age: number) {
    if (this.n >= MAX) return;
    this.data.set([from.x, from.y, from.z, to.x, to.y, to.z, c.r, c.g, c.b, power, width, kind, seed, age], this.n++ * STRIDE);
  }

  end() {
    this.mesh.visible = this.n > 0;
    if (!this.n) return;
    this.geo.instanceCount = this.n;
    this.buf.clearUpdateRanges();
    this.buf.addUpdateRange(0, this.n * STRIDE);
    this.buf.needsUpdate = true;
  }
}
