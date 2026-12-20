import * as THREE from 'three';

/**
 * Thruster gas, drawn to look like a real jet rather than solid cones:
 *
 *  - ThrustPlume: three nested shells (white-hot core, cyan body, faint blue mantle)
 *    drawn with a shader. Each shell is see-through at its silhouette and dense where
 *    you look through its middle, so it reads as a glowing volume. Scrolling 3D noise
 *    makes the gas churn and flow away from the nozzle, the edges break up into
 *    turbulence downstream, and when boosting shock diamonds (Mach disks) appear.
 *    A fourth invisible-looking cone refracts the world behind it: heat shimmer.
 *
 *  - GasParticles: soft puffs with their own size, spin and temperature. "hot" puffs
 *    glow and cool from white to blue as they expand; "vapor" puffs are the spent gas:
 *    translucent, they grow, slow down, rise a little and fade.
 */

const NOISE = /* glsl */ `
  vec3 hash3(vec3 p) {
    p = vec3(dot(p, vec3(127.1, 311.7, 74.7)), dot(p, vec3(269.5, 183.3, 246.1)), dot(p, vec3(113.5, 271.9, 124.6)));
    return -1.0 + 2.0 * fract(sin(p) * 43758.5453123);
  }
  float noise3(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    vec3 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(dot(hash3(i), f), dot(hash3(i + vec3(1, 0, 0)), f - vec3(1, 0, 0)), u.x),
                   mix(dot(hash3(i + vec3(0, 1, 0)), f - vec3(0, 1, 0)), dot(hash3(i + vec3(1, 1, 0)), f - vec3(1, 1, 0)), u.x), u.y),
               mix(mix(dot(hash3(i + vec3(0, 0, 1)), f - vec3(0, 0, 1)), dot(hash3(i + vec3(1, 0, 1)), f - vec3(1, 0, 1)), u.x),
                   mix(dot(hash3(i + vec3(0, 1, 1)), f - vec3(0, 1, 1)), dot(hash3(i + vec3(1, 1, 1)), f - vec3(1, 1, 1)), u.x), u.y), u.z) * 0.5 + 0.5;
  }
  float fbm3(vec3 p) {
    return noise3(p) * 0.5 + noise3(p * 2.03 + 1.7) * 0.3 + noise3(p * 4.11 + 3.1) * 0.2;
  }
`;

const plumeVertex = /* glsl */ `
  uniform float time;
  uniform float seed;
  uniform float spread;   // how much the shell widens downstream
  uniform float wobble;   // sideways turbulence downstream
  varying float vT;
  varying vec3 vRing;
  varying vec3 vNormalV;
  varying vec3 vViewV;
  ${NOISE}
  void main() {
    // the geometry is a unit tube from y = 0 (nozzle) to y = -1 (tip)
    float t = -position.y;
    vec2 ring = normalize(position.xz + 1e-5);
    // gas expands after leaving the nozzle, then the hot region narrows to a point
    float r = (1.0 + t * spread) * (1.0 - smoothstep(0.55, 1.0, t) * 0.85);
    vec3 p = vec3(ring.x * r, position.y, ring.y * r);
    // turbulence: the jet wanders more the further it is from the nozzle
    float w = t * t * wobble;
    p.x += (noise3(vec3(t * 3.0 - time * 9.0, seed, 0.0)) - 0.5) * w;
    p.z += (noise3(vec3(t * 3.0 - time * 9.0, seed, 5.0)) - 0.5) * w;
    vT = t;
    vRing = vec3(ring, seed);
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    vNormalV = normalize(normalMatrix * vec3(ring.x, 0.0, ring.y));
    vViewV = -mv.xyz;
    gl_Position = projectionMatrix * mv;
  }
`;

const plumeFragment = /* glsl */ `
  uniform float time;
  uniform float intensity; // overall brightness (thrust)
  uniform float boost;     // 0..1 shock diamonds
  uniform float heat;      // how hot this shell is (core 1, mantle 0)
  uniform float rough;     // how strongly the shell breaks up
  uniform float flow;      // scroll speed of the gas
  uniform vec3 hotColor;
  uniform vec3 midColor;
  uniform vec3 coolColor;
  varying float vT;
  varying vec3 vRing;
  varying vec3 vNormalV;
  varying vec3 vViewV;
  ${NOISE}
  void main() {
    float t = vT;
    // looking through the middle of the shell = more gas along the line of sight
    float facing = abs(dot(normalize(vNormalV), normalize(vViewV)));
    float depth = pow(facing, 1.6);
    // churning gas: noise scrolled down the jet, stretched along it
    vec3 q = vec3(vRing.xy * 1.6, t * 5.0 - time * flow) + vRing.z;
    float n = fbm3(q);
    float fine = noise3(q * 3.7 + vec3(0.0, -time * flow * 0.6, 0.0));
    // the end of the jet is ragged, not a clean cut: noise eats into it
    float body = 1.0 - smoothstep(0.35, 1.0, t + (n - 0.5) * rough * (0.3 + t));
    float base = smoothstep(0.0, 0.06, t);
    float density = depth * body * base * mix(1.0, n * 1.5 + fine * 0.4, rough * (0.35 + t));
    // shock diamonds: bright, evenly spaced knots in the core when boosting
    float diamonds = boost * pow(0.5 + 0.5 * cos(t * 6.2831 * 3.2 - 0.6), 10.0) * (1.0 - t) * facing;
    // temperature falls along the jet and out from its centre
    float temp = clamp(heat * (1.15 - t * 1.25) + facing * 0.25 + diamonds * 1.5, 0.0, 1.0);
    vec3 col = mix(coolColor, midColor, smoothstep(0.0, 0.55, temp));
    col = mix(col, hotColor, smoothstep(0.55, 1.0, temp));
    float a = clamp(density * intensity + diamonds * intensity, 0.0, 4.0);
    gl_FragColor = vec4(col * a, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const SHELLS = [
  // radius, length, spread, heat, rough, flow, brightness
  { r: 0.36, len: 0.62, spread: 0.15, heat: 1.0, rough: 0.35, flow: 26, bright: 1.6 },
  { r: 0.72, len: 0.95, spread: 0.45, heat: 0.65, rough: 0.8, flow: 20, bright: 0.75 },
  { r: 1.05, len: 1.2, spread: 0.9, heat: 0.25, rough: 1.3, flow: 15, bright: 0.32 },
];

let tubeGeo: THREE.BufferGeometry | null = null;
function tube() {
  if (!tubeGeo) {
    tubeGeo = new THREE.CylinderGeometry(1, 1, 1, 28, 24, true);
    tubeGeo.translate(0, -0.5, 0); // nozzle at the origin, tip at y = -1
  }
  return tubeGeo;
}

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
    for (const s of SHELLS) {
      const mat = new THREE.ShaderMaterial({
        vertexShader: plumeVertex,
        fragmentShader: plumeFragment,
        uniforms: {
          time: { value: 0 },
          seed: { value: this.seed + s.r * 10 },
          spread: { value: s.spread },
          wobble: { value: 0.35 * s.rough },
          intensity: { value: 1 },
          boost: { value: 0 },
          heat: { value: s.heat },
          rough: { value: s.rough },
          flow: { value: s.flow },
          hotColor: { value: new THREE.Color(1.0, 0.97, 0.92).multiplyScalar(3.0) },
          midColor: { value: new THREE.Color(0.35, 0.85, 1.0).multiplyScalar(1.8) },
          coolColor: { value: new THREE.Color(0.06, 0.22, 0.95) },
        },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      mat.userData.bright = s.bright;
      this.mats.push(mat);
      const m = new THREE.Mesh(tube(), mat);
      m.scale.set(radius * s.r, s.len, radius * s.r);
      m.renderOrder = 5;
      m.frustumCulled = false;
      this.group.add(m);
    }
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
      u.intensity.value = power * (m.userData.bright as number);
      u.boost.value = boost;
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

const gasFragment = /* glsl */ `
  uniform float hot;      // 1 = glowing exhaust (additive), 0 = spent vapor
  uniform vec3 smokeColor;
  varying float vAlpha;
  varying float vHeat;
  varying float vRot;
  varying float vSeed;
  ${NOISE}
  void main() {
    vec2 p = gl_PointCoord * 2.0 - 1.0;
    float c = cos(vRot), s = sin(vRot);
    p = mat2(c, -s, s, c) * p;
    float r = length(p);
    if (r > 1.0) discard;
    // a soft, lumpy puff rather than a perfect disc
    float n = fbm3(vec3(p * 2.2, vSeed));
    float d = smoothstep(1.0, 0.15, r + (n - 0.5) * 0.7);
    d *= 0.55 + n * 0.9;
    if (hot > 0.5) {
      vec3 col = mix(vec3(0.05, 0.25, 1.0), vec3(0.4, 0.88, 1.0) * 1.6, smoothstep(0.0, 0.6, vHeat));
      col = mix(col, vec3(1.0, 0.98, 0.95) * 2.6, smoothstep(0.65, 1.0, vHeat));
      gl_FragColor = vec4(col * d * vAlpha, 1.0);
    } else {
      // young vapor is still lit blue by the jet next to it
      vec3 col = mix(smokeColor, vec3(0.55, 0.8, 1.0), vHeat * 0.6);
      gl_FragColor = vec4(col * (0.85 + n * 0.3), d * vAlpha);
    }
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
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
      vertexShader: gasVertex,
      fragmentShader: gasFragment,
      uniforms: {
        scale: { value: 600 },
        hot: { value: kind === 'hot' ? 1 : 0 },
        smokeColor: { value: new THREE.Color(0.78, 0.8, 0.83) },
      },
      transparent: true,
      depthWrite: false,
      blending: kind === 'hot' ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.points = new THREE.Points(geo, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = kind === 'hot' ? 6 : 3;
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
    const drag = Math.max(0, 1 - dt * this.drag);
    for (let i = 0; i < this.max; i++) {
      if (this.life[i] <= 0) {
        this.alpha[i] = 0;
        continue;
      }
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
    for (const k of ['position', 'aSize', 'aAlpha', 'aHeat', 'aRot']) g.attributes[k].needsUpdate = true;
  }
}
