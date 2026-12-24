import * as THREE from 'three';
import { col, G_CORE, G_PLUME } from '../style/glsl';
import { SMOOTH } from '../style/Style';

/**
 * Thruster gas:
 *
 *  - ThrustPlume: a jet of glowing gas in warm layers, narrowing to a point, with shock
 *    diamonds while boosting. A clear cone around it can refract the world behind it:
 *    heat shimmer (off by default, see CONFIG.graphics.heatHaze).
 *
 *  - GasParticles: puffs with their own size, spin and temperature. "hot" puffs glow and
 *    cool as they expand; "vapor" puffs are the spent gas: they grow, slow down, rise a
 *    little and fade.
 */

const plumeVertex = /* glsl */ `
  varying vec3 vPos;
  varying vec3 vCam;
  void main() {
    vPos = position;
    // the camera in the plume's own space, so the fragment shader can march along the view ray
    vCam = (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

/**
 * The jet: for every pixel, step along the view ray through a box around it (pPlume), in
 * flat layers of colour. Works from any angle, including straight up into the nozzle.
 * Plume space: nozzle at the origin, jet along -Y to y = -1 (scaled to the jet length),
 * x/z in metres (scaled by the flare width).
 */
const plumeFragment = /* glsl */ `
  uniform float time;
  uniform float intensity;
  uniform float boost;
  uniform float seed;
  uniform float nozzleR;
  uniform float halfW;
  varying vec3 vPos;
  varying vec3 vCam;
  ${G_CORE}
  ${G_PLUME}
  void main() {
    vec3 rd = normalize(vPos - vCam);
    vec3 inv = 1.0 / rd;
    vec3 a = (vec3(-halfW, -1.0, -halfW) - vCam) * inv;
    vec3 b = (vec3(halfW, 0.0, halfW) - vCam) * inv;
    vec3 lo = min(a, b);
    vec3 hi = max(a, b);
    float t0 = max(max(max(lo.x, lo.y), lo.z), 0.0);
    float t1 = min(min(hi.x, hi.y), hi.z);
    if (t1 <= t0) discard;
    vec4 c = pPlume(vCam, rd, t0, t1, nozzleR * 1.3, intensity, boost, time, seed, pBayer(gl_FragCoord.xy));
    if (c.a < ${SMOOTH ? '0.01' : '0.5'}) discard;
    gl_FragColor = c;
  }
`;

/** Scrolling noise normal map for the heat shimmer cone (browser only). */
let hazeMap: THREE.Texture | null | undefined;
function hazeNormal(): THREE.Texture | null {
  if (hazeMap !== undefined) return hazeMap;
  if (typeof document === 'undefined') return (hazeMap = null);
  const S = 128;
  const h = new Float32Array(S * S);
  // a few octaves of smooth random bumps that tile
  for (let o = 0; o < 4; o++) {
    const cells = 4 << o;
    const grid = Array.from({ length: cells * cells }, () => Math.random());
    const amp = 1 / (1 << o);
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const gx = (x / S) * cells;
        const gy = (y / S) * cells;
        const x0 = Math.floor(gx);
        const y0 = Math.floor(gy);
        const fx = gx - x0;
        const fy = gy - y0;
        const sx = fx * fx * (3 - 2 * fx);
        const sy = fy * fy * (3 - 2 * fy);
        const g = (i: number, j: number) => grid[((j + cells) % cells) * cells + ((i + cells) % cells)];
        const v = THREE.MathUtils.lerp(
          THREE.MathUtils.lerp(g(x0, y0), g(x0 + 1, y0), sx),
          THREE.MathUtils.lerp(g(x0, y0 + 1), g(x0 + 1, y0 + 1), sx),
          sy,
        );
        h[y * S + x] += v * amp;
      }
    }
  }
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(S, S);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const at = (i: number, j: number) => h[((j + S) % S) * S + ((i + S) % S)];
      const dx = (at(x + 1, y) - at(x - 1, y)) * 6;
      const dy = (at(x, y + 1) - at(x, y - 1)) * 6;
      const len = Math.hypot(dx, dy, 1);
      const k = (y * S + x) * 4;
      img.data[k] = (-dx / len) * 127 + 128;
      img.data[k + 1] = (-dy / len) * 127 + 128;
      img.data[k + 2] = (1 / len) * 127 + 128;
      img.data[k + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 3);
  return (hazeMap = tex);
}

/** One nozzle's jet. Lives in a group whose local -Y is the exhaust direction. */
export class ThrustPlume {
  readonly group = new THREE.Group();
  private mats: THREE.ShaderMaterial[] = [];
  private haze: THREE.Mesh | null = null;
  private hazeMat: THREE.MeshPhysicalMaterial | null = null;
  private seed = Math.random() * 100;

  /** radius: jet radius at the nozzle (m) */
  constructor(radius: number, heatHaze: boolean) {
    const halfW = radius * 3.6;
    const mat = new THREE.ShaderMaterial({
      vertexShader: plumeVertex,
      fragmentShader: plumeFragment,
      uniforms: {
        time: { value: 0 },
        intensity: { value: 1 },
        boost: { value: 0 },
        seed: { value: this.seed },
        nozzleR: { value: radius },
        halfW: { value: halfW },
        scaleVec: { value: new THREE.Vector3(1, 1, 1) },
      },
      transparent: true,
      depthWrite: false,
      // the back faces of the box, so it still draws with the camera inside it
      side: THREE.BackSide,
    });
    this.mats.push(mat);
    const box = new THREE.Mesh(new THREE.BoxGeometry(halfW * 2, 1, halfW * 2).translate(0, -0.5, 0), mat);
    box.renderOrder = 5;
    box.frustumCulled = false;
    this.group.add(box);
    // heat shimmer: a clear cone that bends the light passing through it
    const normalMap = heatHaze ? hazeNormal() : null;
    if (normalMap) {
      this.hazeMat = new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        metalness: 0,
        roughness: 0.04,
        transmission: 1,
        thickness: 0.06,
        ior: 1.12,
        specularIntensity: 0,
        normalMap,
        normalScale: new THREE.Vector2(1.6, 1.6),
        depthWrite: false,
        side: THREE.FrontSide,
      });
      this.hazeMat.userData.noShadowSetup = true;
      const g = new THREE.CylinderGeometry(radius * 1.6, radius * 3.2, 1, 20, 1, true).translate(0, -0.5, 0);
      this.haze = new THREE.Mesh(g, this.hazeMat);
      this.haze.scale.y = 1.9;
      this.haze.renderOrder = 4;
      this.group.add(this.haze);
    }
    this.group.visible = false;
  }

  /**
   * length: jet length (m), power: brightness 0..~3, boost: 0..1 shock diamonds,
   * width: extra flare (ignition), time: seconds.
   */
  set(length: number, power: number, boost: number, width: number, time: number) {
    this.group.scale.set(width, length, width);
    for (const m of this.mats) {
      const u = m.uniforms;
      u.time.value = time;
      u.intensity.value = power;
      u.boost.value = boost;
      (u.scaleVec.value as THREE.Vector3).set(width, length, width);
    }
    if (this.hazeMat?.normalMap) {
      // the shimmer streams away from the nozzle
      this.hazeMat.normalMap.offset.set(time * 0.13, -time * (1.2 + power * 0.6));
      this.hazeMat.normalScale.setScalar(0.8 + Math.min(power, 2) * 0.6);
    }
  }
}

// ------------------------------------------------------------------------------------------
const gasVertex = /* glsl */ `
  attribute float aSize;
  attribute float aAlpha;
  attribute float aHeat;
  attribute float aRot;
  uniform float scale;
  varying float vAlpha;
  varying float vHeat;
  varying float vRot;
  varying float vSeed;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = aAlpha > 0.0 ? aSize * scale / max(0.1, -mv.z) : 0.0;
    vAlpha = aAlpha;
    vHeat = aHeat;
    vRot = aRot;
    vSeed = float(gl_VertexID) * 0.618;
    gl_Position = projectionMatrix * mv;
  }
`;

/** Puffs at full resolution: soft billows, peach on top and lilac below. */
const gasSmooth = /* glsl */ `
  uniform float hot;
  varying float vAlpha;
  varying float vHeat;
  varying float vRot;
  varying float vSeed;
  ${G_CORE}
  void main() {
    vec2 p = gl_PointCoord * 2.0 - 1.0;
    vec2 q = p + vec2(vSeed, vRot);
    float lump = pNoise(q * 1.6) * 0.5 + pNoise(q * 3.7 + 5.0) * 0.3 + pNoise(q * 8.1 + 9.0) * 0.2 - 0.5;
    float r = length(p) + lump * 0.75;
    float edge = 1.0 - smoothstep(0.82, 1.0, length(p)); // never show the square it's drawn on
    float d = (1.0 - smoothstep(0.2, 0.95, r)) * edge;
    if (d <= 0.004) discard;
    if (hot > 0.5) {
      vec3 c = mix(${col(0xe0602e)}, ${col(0xff9a48)}, smoothstep(0.1, 0.45, vHeat));
      c = mix(c, ${col(0xffe7b0)}, smoothstep(0.45, 0.8, vHeat));
      gl_FragColor = vec4(c * (1.0 + vHeat * 0.8), d * min(1.0, vAlpha) * 0.42);
    } else {
      float up = smoothstep(-0.7, 0.7, -p.y - lump * 1.6);
      vec3 c = mix(${col(0x8f86b4)}, ${col(0xeed9d6)}, up);
      c = mix(c, ${col(0xff9a55)}, vHeat * 0.5); // young gas is lit by the jet next to it
      gl_FragColor = vec4(c, d * min(1.0, vAlpha * 1.5) * 0.6);
    }
  }
`;
/** puffs thin out right in front of the camera instead of filling the screen */
const gasVertexSmooth = gasVertex.replace('vAlpha = aAlpha;', 'vAlpha = aAlpha * smoothstep(1.0, 6.0, -mv.z);');

/** Puffs in the big-pixel sizes: solid lumps with a dithered edge, light on top and lilac below. */
const gasPixel = /* glsl */ `
  uniform float hot;
  varying float vAlpha;
  varying float vHeat;
  varying float vRot;
  varying float vSeed;
  ${G_CORE}
  void main() {
    vec2 p = gl_PointCoord * 2.0 - 1.0;
    float b = pBayer(gl_FragCoord.xy);
    float lump = pNoise(p * 1.8 + vec2(vSeed, vRot)) - 0.5;
    float r = length(p) + lump * 0.5;
    // solid in the middle, breaking up toward the edge and as the puff ages
    float d = 1.0 - smoothstep(0.45, 0.95, r);
    if (hot > 0.5) {
      if (d * min(1.0, vAlpha * 1.6) <= b) discard;
      gl_FragColor = vec4(vHeat > 0.55 ? ${col(0xffe7b0)} : vHeat > 0.2 ? ${col(0xff8a3d)} : ${col(0xb5452e)}, 1.0);
    } else {
      if (d * min(1.0, vAlpha * 2.4) <= b) discard;
      gl_FragColor = vec4(p.y + lump < 0.1 ? ${col(0xefe6f2)} : ${col(0xb7aec8)}, 1.0);
    }
  }
`;

export type GasKind = 'hot' | 'vapor';

/** A pool of gas puffs recycled in a ring. */
export class GasParticles {
  readonly points: THREE.Points;
  private pos: Float32Array;
  private vel: Float32Array;
  private size: Float32Array;
  private alpha: Float32Array;
  private heat: Float32Array;
  private rot: Float32Array;
  private spin: Float32Array;
  private life: Float32Array;
  private maxLife: Float32Array;
  private size0: Float32Array;
  private size1: Float32Array;
  private next = 0;
  private busy = false;
  private mat: THREE.ShaderMaterial;

  constructor(
    scene: THREE.Scene,
    private max: number,
    private kind: GasKind,
    private drag: number,
    private buoyancy: number,
  ) {
    this.pos = new Float32Array(max * 3);
    this.vel = new Float32Array(max * 3);
    this.size = new Float32Array(max);
    this.alpha = new Float32Array(max);
    this.heat = new Float32Array(max);
    this.rot = new Float32Array(max);
    this.spin = new Float32Array(max);
    this.life = new Float32Array(max);
    this.maxLife = new Float32Array(max).fill(1);
    this.size0 = new Float32Array(max);
    this.size1 = new Float32Array(max);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1));
    geo.setAttribute('aHeat', new THREE.BufferAttribute(this.heat, 1));
    geo.setAttribute('aRot', new THREE.BufferAttribute(this.rot, 1));
    this.mat = new THREE.ShaderMaterial({
      vertexShader: SMOOTH ? gasVertexSmooth : gasVertex,
      fragmentShader: SMOOTH ? gasSmooth : gasPixel,
      uniforms: {
        scale: { value: 600 },
        hot: { value: kind === 'hot' ? 1 : 0 },
      },
      transparent: true,
      depthWrite: false,
    });
    this.points = new THREE.Points(geo, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = kind === 'hot' ? 6 : 3;
    this.points.visible = false;
    scene.add(this.points);
  }

  /**
   * Spawn count puffs at origin with velocity baseVel ± spread. size0 -> size1 is how
   * the puff grows over its life (gas expanding). carrier: the emitter's velocity, so
   * puffs are spread along its last frame of travel instead of bunching up.
   */
  emit(
    origin: THREE.Vector3,
    baseVel: THREE.Vector3,
    count: number,
    spread: number,
    lifeMin: number,
    lifeMax: number,
    size0: number,
    size1: number,
    carrier?: THREE.Vector3,
    frame = 1 / 60,
  ) {
    if (count > 0) this.busy = true;
    for (let n = 0; n < count; n++) {
      const i = this.next;
      this.next = (this.next + 1) % this.max;
      const j = i * 3;
      const back = carrier ? Math.random() * frame : 0;
      this.pos[j] = origin.x - (carrier ? carrier.x * back : 0);
      this.pos[j + 1] = origin.y - (carrier ? carrier.y * back : 0);
      this.pos[j + 2] = origin.z - (carrier ? carrier.z * back : 0);
      this.vel[j] = baseVel.x + (Math.random() - 0.5) * spread;
      this.vel[j + 1] = baseVel.y + (Math.random() - 0.5) * spread;
      this.vel[j + 2] = baseVel.z + (Math.random() - 0.5) * spread;
      const life = lifeMin + Math.random() * (lifeMax - lifeMin);
      this.life[i] = life;
      this.maxLife[i] = life;
      this.size0[i] = size0 * (0.75 + Math.random() * 0.5);
      this.size1[i] = size1 * (0.75 + Math.random() * 0.5);
      this.rot[i] = Math.random() * Math.PI * 2;
      this.spin[i] = (Math.random() - 0.5) * 3;
    }
  }

  /** camera + viewport height in pixels, for perspective point sizes */
  update(dt: number, camera?: THREE.PerspectiveCamera, viewportHeight = 800) {
    if (camera) this.mat.uniforms.scale.value = viewportHeight / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
    this.points.visible = this.busy;
    if (!this.busy) return;
    this.busy = false;
    const drag = Math.max(0, 1 - dt * this.drag);
    for (let i = 0; i < this.max; i++) {
      if (this.life[i] <= 0) {
        this.alpha[i] = 0;
        continue;
      }
      this.busy = true;
      const j = i * 3;
      this.life[i] -= dt;
      const t = Math.max(0, this.life[i] / this.maxLife[i]); // 1 = new, 0 = dead
      const age = 1 - t;
      this.vel[j] *= drag;
      this.vel[j + 1] = this.vel[j + 1] * drag + this.buoyancy * dt;
      this.vel[j + 2] *= drag;
      this.pos[j] += this.vel[j] * dt;
      this.pos[j + 1] += this.vel[j + 1] * dt;
      this.pos[j + 2] += this.vel[j + 2] * dt;
      this.rot[i] += this.spin[i] * dt;
      // expansion slows as the gas mixes with the air
      this.size[i] = this.size0[i] + (this.size1[i] - this.size0[i]) * (1 - (1 - age) * (1 - age));
      if (this.kind === 'hot') {
        this.heat[i] = t * t;
        this.alpha[i] = t * 0.9;
      } else {
        this.heat[i] = Math.max(0, 1 - age * 4);
        // fade in quickly, then thin out slowly
        this.alpha[i] = Math.min(1, age * 8) * t * t * 0.32;
      }
    }
    const g = this.points.geometry;
    for (const k in g.attributes) g.attributes[k].needsUpdate = true;
  }
}
