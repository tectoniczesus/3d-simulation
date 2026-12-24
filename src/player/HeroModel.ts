import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { makeArmorTextures } from './ArmorTextures';

/**
 * The armored hero (our own suit design: candy-red shell, gold plates, white-blue
 * lights) on an anatomical body. Body parts are smooth lofted surfaces; armor plates
 * are slices of those surfaces pushed outward so they follow the muscles. Every part
 * is built by a function so the animated rig and the ragdoll share them.
 *
 * Body space: +Y head, +Z chest/facing, +X right; origin at the body center.
 * Limb parts hang down their local -Y from their joint.
 */

export interface HeroMaterials {
  under: THREE.MeshPhysicalMaterial; // gunmetal undersuit and joints
  armor: THREE.MeshPhysicalMaterial; // glossy metallic red shell
  plate: THREE.MeshPhysicalMaterial; // polished gold plates
  accent: THREE.MeshPhysicalMaterial; // darker gold trim
  glow: THREE.MeshStandardMaterial; // small lights (thruster rings)
  /** chest reactor core: the brightest light on the suit (blooms) */
  core: THREE.MeshStandardMaterial;
  /** eye slits: warm white (blooms) */
  visor: THREE.MeshStandardMaterial;
  /** light strips with an energy pulse scrolling along them */
  pulse: THREE.MeshStandardMaterial;
  /** metal around the thrusters: glows orange when it gets hot */
  heat: THREE.MeshPhysicalMaterial;
  /** gun barrels and the beam's claws: the same metal, hot from firing instead */
  barrel: THREE.MeshPhysicalMaterial;
  // painterly fine detail (see "fine detail" below)
  /** vent slots and engraved panel lines */
  groove: THREE.MeshStandardMaterial;
  /** fasteners, in the trim colour */
  stud: THREE.MeshPhysicalMaterial;
  /** softly lit seams at the joints and thrusters */
  seam: THREE.MeshStandardMaterial;
}

/** What the armor shader reads of a suit's damage: every suit has its own. */
export interface DamageUniforms {
  /**
   * per body zone, 0..1 (see SuitDamage): 0 torso, 1 head, 2 left arm, 3 right arm,
   * 4 left leg, 5 right leg, 6 back pack / modules
   */
  zones: { value: number[] };
  time: { value: number };
}
export const damageUniforms = (): DamageUniforms => ({ zones: { value: new Array<number>(8).fill(0) }, time: { value: 0 } });

let textures: ReturnType<typeof makeArmorTextures> | undefined;

export function makeHeroMaterials(damage = damageUniforms()): HeroMaterials {
  const M: HeroMaterials = {
    under: new THREE.MeshPhysicalMaterial({ color: 0x2a2c31, metalness: 0.8, roughness: 0.5 }),
    armor: new THREE.MeshPhysicalMaterial({
      color: 0xb3121e,
      metalness: 0.9,
      roughness: 0.3,
      clearcoat: 0.5,
      clearcoatRoughness: 0.12,
    }),
    plate: new THREE.MeshPhysicalMaterial({ color: 0xd4af37, metalness: 1, roughness: 0.2 }),
    accent: new THREE.MeshPhysicalMaterial({ color: 0xa8832c, metalness: 1, roughness: 0.28 }),
    glow: new THREE.MeshStandardMaterial({ color: 0xeefcff, emissive: 0xa9ecff, emissiveIntensity: 1.0 }),
    core: new THREE.MeshStandardMaterial({ color: 0xf4fdff, emissive: 0xc8f6ff, emissiveIntensity: 4 }),
    visor: new THREE.MeshStandardMaterial({ color: 0xfff6e6, emissive: 0xffdca8, emissiveIntensity: 4 }),
    pulse: new THREE.MeshStandardMaterial({ color: 0xeefcff, emissive: 0xa9ecff, emissiveIntensity: 1.0 }),
    heat: new THREE.MeshPhysicalMaterial({
      color: 0x3a3634,
      metalness: 1,
      roughness: 0.35,
      emissive: 0xff5a14,
      emissiveIntensity: 0,
    }),
    barrel: new THREE.MeshPhysicalMaterial({ color: 0x4a4650, metalness: 1, roughness: 0.35, emissive: 0xff5a14, emissiveIntensity: 0 }),
    groove: new THREE.MeshStandardMaterial({ color: 0x0e0c12, roughness: 0.9, side: THREE.DoubleSide }),
    stud: new THREE.MeshPhysicalMaterial({ metalness: 1, roughness: 0.28 }),
    seam: new THREE.MeshStandardMaterial({ color: 0x14333d, emissive: 0x6fd6f2, emissiveIntensity: 0.55, side: THREE.DoubleSide }),
  };
  // fasteners take the Garage's trim colour: the same colour object, so paint reaches them
  M.stud.color = M.accent.color;

  // armor plates are single surfaces: draw both sides
  for (const m of [M.under, M.armor, M.plate, M.accent, M.visor, M.core]) m.side = THREE.DoubleSide;

  // fine surface detail, kept subtle so the suit reads as sleek polished metal
  // (painted once, whoever wears them; only the energy strip runs at its suit's own pace)
  const T = (textures ??= makeArmorTextures());
  if (T) {
    M.armor.normalMap = T.panelNormal;
    M.armor.normalScale.setScalar(0.12);
    M.plate.normalMap = T.plateNormal;
    M.plate.normalScale.set(0.25, 0.25);
    M.accent.normalMap = T.plateNormal;
    M.accent.normalScale.set(0.3, 0.3);
    M.heat.normalMap = M.barrel.normalMap = T.panelNormal;
    M.under.normalMap = T.meshNormal;
    M.under.normalScale.set(0.5, 0.5);
    M.pulse.emissiveMap = T.pulse.clone();
  }
  for (const m of [M.armor, M.plate, M.accent, M.under]) addFinish(m, damage);
  return M;
}

/**
 * Finish detail in the shader: each plate gets its own slight roughness and tone
 * (the "pvar" attribute, one random value per plate) so they don't look identical,
 * a faint brushed grain in the roughness, and a little darkening toward plate edges
 * (the "wear" attribute) so the seams between layered plates read as thin dark lines.
 */
function addFinish(mat: THREE.MeshPhysicalMaterial, damage: DamageUniforms) {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    prev.call(mat, shader, renderer);
    shader.uniforms.uDmg = damage.zones;
    shader.uniforms.uDmgTime = damage.time;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute float wear;\nattribute float pvar;\nattribute float dzone;\nuniform float uDmg[8];\nvarying float vWear;\nvarying float vPvar;\nvarying vec2 vFinUv;\nvarying float vDmg;\nvarying vec3 vDmgP;',
      )
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvWear = wear;\nvPvar = pvar;\nvFinUv = uv;\nvDmg = uDmg[int(dzone + 0.5)];\nvDmgP = position * 9.0 + pvar * 17.0;',
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying float vWear;
        varying float vPvar;
        varying vec2 vFinUv;
        varying float vDmg;
        varying vec3 vDmgP;
        uniform float uDmgTime;
        float fHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float fNoise(vec2 p) {
          vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(fHash(i), fHash(i + vec2(1.0, 0.0)), f.x), mix(fHash(i + vec2(0.0, 1.0)), fHash(i + vec2(1.0, 1.0)), f.x), f.y);
        }`,
      )
      .replace(
        '#include <metalnessmap_fragment>',
        `#include <metalnessmap_fragment>
        float brushed = fNoise(vFinUv * vec2(6.0, 260.0)) * 0.6 + fNoise(vFinUv * vec2(3.0, 90.0)) * 0.4;
        roughnessFactor = clamp(roughnessFactor + (vPvar - 0.5) * 0.1 + (brushed - 0.5) * 0.07, 0.05, 1.0);
        // a light line on each plate's bevelled edge, a dark one just inside it
        float bevel = step(1.5, vWear);
        float seam = smoothstep(0.72, 0.95, vWear) * (1.0 - bevel);
        diffuseColor.rgb *= (0.95 + 0.1 * vPvar) * (1.0 - seam * 0.3);
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 1.55 + 0.07, bevel);
        roughnessFactor = mix(roughnessFactor, 0.12, bevel);
        // --- battle damage, in layers as it builds up
        float dm = vDmg;
        vec2 dmgUv = vDmgP.xy + vDmgP.zz * 0.7;
        // 1) scuffs: thin scratches through the paint to bright bare metal
        float scr = 0.0;
        if (dm > 0.02) {
          vec2 sp = mat2(0.8, -0.6, 0.6, 0.8) * dmgUv;
          float l1 = 1.0 - abs(fNoise(sp * vec2(1.5, 26.0)) * 2.0 - 1.0);
          float l2 = 1.0 - abs(fNoise(sp.yx * vec2(2.2, 31.0) + 7.0) * 2.0 - 1.0);
          float mask = smoothstep(1.0 - dm * 1.4, 1.0, fNoise(dmgUv * 0.9 + 3.0) * 0.6 + 0.4 * fNoise(dmgUv * 2.3));
          scr = max(smoothstep(0.93, 0.99, l1), smoothstep(0.95, 0.995, l2)) * mask;
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.61, 0.6), scr * 0.85);
          roughnessFactor = mix(roughnessFactor, 0.45, scr);
        }
        // 2) scorching: sooty burns where the paint has cooked
        float soot = 0.0;
        if (dm > 0.25) {
          float sn = fNoise(dmgUv * 0.55 + 11.0) * 0.65 + fNoise(dmgUv * 1.7) * 0.35;
          soot = smoothstep(1.0 - (dm - 0.25) * 1.3, 1.08 - (dm - 0.25) * 1.3, sn);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.035, 0.03, 0.028), soot * 0.88);
          roughnessFactor = mix(roughnessFactor, 0.85, soot);
        }
        // 3) dents (normals, below) and 4) cracks glowing with heat from the systems inside
        float dentAmt = smoothstep(0.5, 0.85, dm);
        float crack = 0.0;
        if (dm > 0.72) {
          float cn = abs(fNoise(dmgUv * 1.6 + 5.0) - 0.5) + abs(fNoise(dmgUv * 3.4) - 0.5) * 0.5;
          crack = (1.0 - smoothstep(0.0, 0.035 * (dm - 0.7) * 4.0, cn)) * smoothstep(0.72, 0.9, dm);
          diffuseColor.rgb *= 1.0 - crack * 0.9;
        }`,
      );
  };
  const prev2 = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    prev2.call(mat, shader, renderer);
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        if (dentAmt > 0.0) {
          float e = 0.35;
          vec2 q = dmgUv * 0.8 + 21.0;
          vec2 gr = vec2(fNoise(q + vec2(e, 0.0)) - fNoise(q - vec2(e, 0.0)), fNoise(q + vec2(0.0, e)) - fNoise(q - vec2(0.0, e))) / (2.0 * e);
          normal = normalize(normal + vec3(gr, 0.0) * dentAmt * 0.9);
        }`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        float flick = 0.65 + 0.35 * sin(uDmgTime * 13.0 + vPvar * 40.0) * sin(uDmgTime * 5.3);
        totalEmissiveRadiance += vec3(1.0, 0.32, 0.06) * crack * 2.2 * flick;`,
      );
  };
  mat.customProgramCacheKey = () => 'hero-finish-dmg';
}

// ------------------------------------------------------------------ shape helpers
/** Rounded (beveled) box; bottomScale < 1 narrows it toward -Y (tapered armor). */
export function rbox(w: number, h: number, d: number, r: number, bottomScale = 1) {
  const g = new RoundedBoxGeometry(w, h, d, 3, Math.min(r, w / 2, h / 2, d / 2));
  if (bottomScale !== 1) {
    const pos = g.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const t = (pos.getY(i) + h / 2) / h; // 0 bottom, 1 top
      const s = bottomScale + (1 - bottomScale) * t;
      pos.setX(i, pos.getX(i) * s);
      pos.setZ(i, pos.getZ(i) * s);
    }
  }
  return g;
}

/** Flat hexagon facing +Z. */
function hex(r: number, depth: number) {
  const g = new THREE.CylinderGeometry(r, r, depth, 6);
  g.rotateX(Math.PI / 2);
  g.rotateZ(Math.PI / 6);
  return g;
}

// ------------------------------------------------------------------ lofted surfaces
/**
 * A body part is a "loft": horizontal cross-sections (super-ellipses) stacked along Y,
 * smoothed with a spline, like a sculptor's contour slices. Armor plates are slices of
 * the same surface pushed outward, so they hug the muscles underneath.
 */
export interface Section {
  y: number;
  /** half width (x) and half depth (z) */
  w: number;
  d: number;
  /** center offsets */
  x?: number;
  z?: number;
  /** squareness: 2 = ellipse, higher = boxier */
  n?: number;
}

const UV_TILE = 0.42; // meters per repeat of the surface-detail texture
const DEFAULT_N = 2.3;

function spow(v: number, p: number) {
  return Math.sign(v) * Math.pow(Math.abs(v), p);
}

function lerpSection(a: Section, b: Section, t: number): Section {
  const L = (p: number, q: number) => p + (q - p) * t;
  return {
    y: L(a.y, b.y),
    w: L(a.w, b.w),
    d: L(a.d, b.d),
    x: L(a.x ?? 0, b.x ?? 0),
    z: L(a.z ?? 0, b.z ?? 0),
    n: L(a.n ?? DEFAULT_N, b.n ?? DEFAULT_N),
  };
}

/** Catmull-Rom through the given sections for smooth muscle curves. */
export function smooth(secs: Section[], sub = 4): Section[] {
  const out: Section[] = [];
  const get = (i: number) => secs[Math.max(0, Math.min(secs.length - 1, i))];
  const cr = (a: number, b: number, c: number, d: number, t: number) =>
    0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (-a + 3 * b - 3 * c + d) * t * t * t);
  for (let i = 0; i < secs.length - 1; i++) {
    const a = get(i - 1);
    const b = get(i);
    const c = get(i + 1);
    const d = get(i + 2);
    for (let k = 0; k < sub; k++) {
      const t = k / sub;
      const f = (key: 'y' | 'w' | 'd' | 'x' | 'z', def: number) =>
        cr(a[key] ?? def, b[key] ?? def, c[key] ?? def, d[key] ?? def, t);
      out.push({
        y: f('y', 0),
        w: Math.max(0.0005, f('w', 0)),
        d: Math.max(0.0005, f('d', 0)),
        x: f('x', 0),
        z: f('z', 0),
        n: (b.n ?? DEFAULT_N) + ((c.n ?? DEFAULT_N) - (b.n ?? DEFAULT_N)) * t,
      });
    }
  }
  out.push({ x: 0, z: 0, n: DEFAULT_N, ...secs[secs.length - 1] });
  return out;
}

/** The part of a (smoothed) loft between heights y0 and y1, for cutting armor plates. */
export function slice(secs: Section[], y0: number, y1: number): Section[] {
  const lo = Math.min(y0, y1);
  const hi = Math.max(y0, y1);
  const asc = secs[0].y < secs[secs.length - 1].y ? secs : [...secs].reverse();
  const at = (y: number) => {
    for (let i = 0; i < asc.length - 1; i++) {
      if (y >= asc[i].y && y <= asc[i + 1].y) return lerpSection(asc[i], asc[i + 1], (y - asc[i].y) / (asc[i + 1].y - asc[i].y || 1));
    }
    return lerpSection(asc[0], asc[0], 0);
  };
  const out = [at(lo)];
  for (const s of asc) if (s.y > lo + 1e-4 && s.y < hi - 1e-4) out.push(lerpSection(s, s, 0));
  out.push(at(hi));
  return out;
}

/**
 * Builds the surface. a0..a1 is the range of angles around the part
 * (0 = front/+Z, PI/2 = +X); a full turn gives a closed tube. off pushes it outward.
 */
export function loft(secs: Section[], opts: { a0?: number; a1?: number; off?: number; segs?: number } = {}) {
  const a0 = opts.a0 ?? 0;
  const a1 = opts.a1 ?? Math.PI * 2;
  const off = opts.off ?? 0;
  const closed = a1 - a0 >= Math.PI * 2 - 1e-6;
  const segs = opts.segs ?? Math.max(4, Math.round((28 * (a1 - a0)) / (Math.PI * 2)));
  const cols = segs + 1;
  const rows = secs.length;
  const pos = new Float32Array(rows * cols * 3);
  const uv = new Float32Array(rows * cols * 2);
  let vAcc = 0;
  for (let r = 0; r < rows; r++) {
    const s = secs[r];
    const n = s.n ?? DEFAULT_N;
    if (r > 0) vAcc += Math.abs(s.y - secs[r - 1].y) + Math.abs(s.w - secs[r - 1].w) * 0.5;
    let uAcc = 0;
    let px = 0;
    let pz = 0;
    for (let c = 0; c < cols; c++) {
      const th = a0 + ((a1 - a0) * c) / segs;
      const x = (s.x ?? 0) + (s.w + off) * spow(Math.sin(th), 2 / n);
      const z = (s.z ?? 0) + (s.d + off) * spow(Math.cos(th), 2 / n);
      if (c > 0) uAcc += Math.hypot(x - px, z - pz);
      px = x;
      pz = z;
      const i = r * cols + c;
      pos.set([x, s.y, z], i * 3);
      uv.set([uAcc / UV_TILE, vAcc / UV_TILE], i * 2);
    }
  }
  // winding so the outside faces out (sections may be listed top-down or bottom-up)
  const up = secs[rows - 1].y > secs[0].y;
  const idx: number[] = [];
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < segs; c++) {
      const a = r * cols + c;
      const b = a + 1;
      const d = a + cols;
      const e = d + 1;
      if (up) idx.push(a, b, d, b, e, d);
      else idx.push(a, d, b, b, d, e);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  if (closed) {
    // weld the shading across the seam at the back
    const nrm = g.attributes.normal as THREE.BufferAttribute;
    const t = new THREE.Vector3();
    for (let r = 0; r < rows; r++) {
      const i0 = r * cols;
      const i1 = r * cols + segs;
      t.set(nrm.getX(i0) + nrm.getX(i1), nrm.getY(i0) + nrm.getY(i1), nrm.getZ(i0) + nrm.getZ(i1)).normalize();
      nrm.setXYZ(i0, t.x, t.y, t.z);
      nrm.setXYZ(i1, t.x, t.y, t.z);
    }
  }
  return g;
}

function sectionAtY(asc: Section[], y: number): Section {
  if (y <= asc[0].y) return lerpSection(asc[0], asc[0], 0);
  for (let i = 0; i < asc.length - 1; i++) {
    if (y <= asc[i + 1].y) return lerpSection(asc[i], asc[i + 1], (y - asc[i].y) / (asc[i + 1].y - asc[i].y || 1));
  }
  return lerpSection(asc[asc.length - 1], asc[asc.length - 1], 0);
}

function surfacePoint(s: Section, th: number, off: number, out: THREE.Vector3) {
  const n = s.n ?? DEFAULT_N;
  return out.set(
    (s.x ?? 0) + (s.w + off) * spow(Math.sin(th), 2 / n),
    s.y,
    (s.z ?? 0) + (s.d + off) * spow(Math.cos(th), 2 / n),
  );
}

/**
 * An armor plate with real thickness: a face, a chamfered (beveled) edge, a side
 * wall and an underside. Separate pieces keep the edges crisp so they catch light.
 * Vertices carry a "wear" value (1 at the edges) for chipping and grime.
 */
export function plate(secs: Section[], opts: { a0?: number; a1?: number; off?: number; t?: number; segs?: number } = {}) {
  const asc = secs[0].y < secs[secs.length - 1].y ? secs : [...secs].reverse();
  const y0 = asc[0].y;
  const y1 = asc[asc.length - 1].y;
  const a0 = opts.a0 ?? 0;
  const a1 = opts.a1 ?? Math.PI * 2;
  const closed = a1 - a0 >= Math.PI * 2 - 1e-6;
  const off = opts.off ?? 0.012;
  const t = opts.t ?? 0.007;
  const segs = opts.segs ?? Math.max(4, Math.round((28 * (a1 - a0)) / (Math.PI * 2)));
  const mid = asc[Math.floor(asc.length / 2)];
  const radius = (mid.w + mid.d) / 2 + off;
  const ch = Math.min(0.0075, (y1 - y0) * 0.2); // chamfer size
  const cha = closed ? 0 : Math.min(ch / radius, (a1 - a0) * 0.2);
  const R = asc.length;
  const C = segs + 1;
  const p = new THREE.Vector3();

  const rowSec = (r: number, inset: boolean) => {
    if (!inset || (r !== 0 && r !== R - 1)) return asc[r];
    return sectionAtY(asc, r === 0 ? y0 + ch : y1 - ch);
  };
  const colAngle = (c: number, inset: boolean) => {
    const lo = inset ? a0 + cha : a0;
    const hi = inset ? a1 - cha : a1;
    return lo + ((hi - lo) * c) / segs;
  };
  const grid = (inset: boolean, o: number) => {
    const pos = new Float32Array(R * C * 3);
    for (let r = 0; r < R; r++) {
      const s = rowSec(r, inset);
      for (let c = 0; c < C; c++) surfacePoint(s, colAngle(c, inset), o, p).toArray(pos, (r * C + c) * 3);
    }
    return pos;
  };
  const outer = grid(true, off + t);
  const rim = grid(false, off + t * 0.45);
  const inner = grid(false, off);

  const surface = (pos: Float32Array, wearOf: (r: number, c: number) => number) => {
    const uv = new Float32Array(R * C * 2);
    const wear = new Float32Array(R * C);
    let vAcc = 0;
    for (let r = 0; r < R; r++) {
      if (r > 0) vAcc += Math.abs(pos[(r * C) * 3 + 1] - pos[((r - 1) * C) * 3 + 1]);
      let uAcc = 0;
      for (let c = 0; c < C; c++) {
        const i = r * C + c;
        if (c > 0) uAcc += Math.hypot(pos[i * 3] - pos[(i - 1) * 3], pos[i * 3 + 2] - pos[(i - 1) * 3 + 2]);
        uv[i * 2] = uAcc / UV_TILE;
        uv[i * 2 + 1] = vAcc / UV_TILE;
        wear[i] = wearOf(r, c);
      }
    }
    const idx: number[] = [];
    for (let r = 0; r < R - 1; r++) {
      for (let c = 0; c < segs; c++) {
        const a = r * C + c;
        idx.push(a, a + 1, a + C, a + 1, a + C + 1, a + C);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setAttribute('wear', new THREE.BufferAttribute(wear, 1));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  };
  // wear: 1 at the edge of the face, fading out over ~3 cm
  const faceWear = (r: number, c: number) => {
    const y = rowSec(r, true).y;
    const dy = Math.min(y - y0, y1 - y);
    const th = colAngle(c, true);
    const da = closed ? 1 : Math.min(th - a0, a1 - th) * radius;
    return THREE.MathUtils.clamp(1 - Math.min(dy, da) / 0.03, 0, 1);
  };

  // border loops (indices into the grids), then strips between two grids along them
  const loops: [number, number][][] = [];
  if (closed) {
    loops.push(Array.from({ length: C }, (_, c) => [0, c] as [number, number]));
    loops.push(Array.from({ length: C }, (_, c) => [R - 1, C - 1 - c] as [number, number]));
  } else {
    const l: [number, number][] = [];
    for (let c = 0; c < C; c++) l.push([0, c]);
    for (let r = 1; r < R; r++) l.push([r, C - 1]);
    for (let c = C - 2; c >= 0; c--) l.push([R - 1, c]);
    for (let r = R - 2; r >= 0; r--) l.push([r, 0]);
    loops.push(l);
  }
  const strip = (A: Float32Array, B: Float32Array, edge = 1) => {
    const parts: THREE.BufferGeometry[] = [];
    for (const loop of loops) {
      const n = loop.length;
      const pos = new Float32Array(n * 2 * 3);
      const uv = new Float32Array(n * 2 * 2);
      const wear = new Float32Array(n * 2).fill(edge);
      let u = 0;
      loop.forEach(([r, c], i) => {
        const k = (r * C + c) * 3;
        pos.set([A[k], A[k + 1], A[k + 2]], i * 6);
        pos.set([B[k], B[k + 1], B[k + 2]], i * 6 + 3);
        if (i > 0) {
          const [pr, pc] = loop[i - 1];
          const pk = (pr * C + pc) * 3;
          u += Math.hypot(A[k] - A[pk], A[k + 1] - A[pk + 1], A[k + 2] - A[pk + 2]);
        }
        uv.set([u / UV_TILE, 0, u / UV_TILE, 0.02], i * 4);
      });
      const idx: number[] = [];
      for (let i = 0; i < n - 1; i++) {
        const a = i * 2;
        idx.push(a, a + 2, a + 1, a + 2, a + 3, a + 1);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      g.setAttribute('wear', new THREE.BufferAttribute(wear, 1));
      g.setIndex(idx);
      g.computeVertexNormals();
      parts.push(g);
    }
    return parts;
  };
  const merged = mergeGeometries([
    surface(outer, faceWear),
    surface(inner, () => 0.5),
    ...strip(outer, rim, 2), // chamfer
    ...strip(rim, inner), // side wall
  ])!;
  merged.setAttribute('pvar', new THREE.BufferAttribute(new Float32Array(merged.attributes.position.count).fill(Math.random()), 1));
  return merged;
}

/**
 * A flat inlay that follows a lofted surface (eye slits, grille, trim). The outline is
 * given in the surface's own coordinates, [angle around, height], so it wraps the curve.
 * The shape is subdivided so it hugs the surface instead of cutting through it.
 */
function decal(secs: Section[], outline: [number, number][], off: number, t = 0.002) {
  const asc = secs[0].y < secs[secs.length - 1].y ? secs : [...secs].reverse();
  // densify the outline edges
  const pts: THREE.Vector2[] = [];
  outline.forEach(([a, y], i) => {
    const [a2, y2] = outline[(i + 1) % outline.length];
    for (let k = 0; k < 4; k++) pts.push(new THREE.Vector2(a + ((a2 - a) * k) / 4, y + ((y2 - y) * k) / 4));
  });
  let tris = THREE.ShapeUtils.triangulateShape(pts, []).map((f) => f.map((i) => pts[i].clone()));
  for (let level = 0; level < 3; level++) {
    const next: THREE.Vector2[][] = [];
    for (const [p, q, r] of tris) {
      const pq = p.clone().add(q).multiplyScalar(0.5);
      const qr = q.clone().add(r).multiplyScalar(0.5);
      const rp = r.clone().add(p).multiplyScalar(0.5);
      next.push([p, pq, rp], [pq, q, qr], [rp, qr, r], [pq, qr, rp]);
    }
    tris = next;
  }
  const v = new THREE.Vector3();
  const pos: number[] = [];
  const map = (pt: THREE.Vector2, o: number) => surfacePoint(sectionAtY(asc, pt.y), pt.x, o, v).toArray();
  for (const tri of tris) for (const pt of tri) pos.push(...map(pt, off + t));
  // side wall down to the surface
  for (let i = 0; i < pts.length; i++) {
    const p0 = pts[i];
    const p1 = pts[(i + 1) % pts.length];
    const a = map(p0, off + t), b = map(p1, off + t), c = map(p0, off), d = map(p1, off);
    pos.push(...a, ...c, ...b, ...b, ...c, ...d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
  g.computeVertexNormals();
  return g;
}

/** Hexagon outline with a hole (for rings and trim), facing +Z. */
function hexRing(outer: number, inner: number, depth: number) {
  const shape = new THREE.Shape();
  const hole = new THREE.Path();
  for (let i = 0; i <= 6; i++) {
    const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
    if (i === 0) {
      shape.moveTo(Math.cos(a) * outer, Math.sin(a) * outer);
      hole.moveTo(Math.cos(a) * inner, Math.sin(a) * inner);
    } else {
      shape.lineTo(Math.cos(a) * outer, Math.sin(a) * outer);
      hole.lineTo(Math.cos(a) * inner, Math.sin(a) * inner);
    }
  }
  shape.holes.push(hole);
  return new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: true, bevelThickness: depth * 0.3, bevelSize: depth * 0.3, bevelSegments: 2 });
}

/** Mirror a list of sections for the left side (x offsets flip). */
function sided(secs: Section[], side: number): Section[] {
  return secs.map((s) => ({ ...s, x: (s.x ?? 0) * side }));
}

/** Angle range covering the front and the outer side of a limb. */
function frontOuter(side: number, spread = 1.2): [number, number] {
  return side > 0 ? [-spread * 0.7, Math.PI / 2 + spread] : [-Math.PI / 2 - spread, spread * 0.7];
}

// ------------------------------------------------------------------ anatomy
// (all in meters; each part's origin is its joint)

/** Torso above the waist (spine joint). */
const TORSO = smooth([
  { y: -0.03, w: 0.138, d: 0.102 },
  { y: 0.05, w: 0.137, d: 0.104 },
  { y: 0.14, w: 0.165, d: 0.112, z: 0.006 },
  { y: 0.24, w: 0.204, d: 0.124, z: 0.014 },
  { y: 0.32, w: 0.222, d: 0.128, z: 0.016 },
  { y: 0.39, w: 0.214, d: 0.12, z: 0.008 },
  { y: 0.44, w: 0.15, d: 0.098 },
  { y: 0.475, w: 0.08, d: 0.068 },
  { y: 0.5, w: 0.062, d: 0.058 },
]);

const PELVIS = smooth([
  { y: -0.205, w: 0.04, d: 0.045 },
  { y: -0.18, w: 0.12, d: 0.095 },
  { y: -0.11, w: 0.156, d: 0.112, z: -0.006 },
  { y: -0.03, w: 0.146, d: 0.106 },
  { y: 0.05, w: 0.136, d: 0.103 },
]);

const NECK = smooth([
  { y: -0.03, w: 0.062, d: 0.06 },
  { y: 0.08, w: 0.056, d: 0.058, z: 0.006 },
  { y: 0.15, w: 0.05, d: 0.05, z: 0.008 },
]);

const HEAD = smooth([
  { y: -0.138, w: 0.002, d: 0.002, z: 0.042 },
  { y: -0.132, w: 0.042, d: 0.04, z: 0.042 },
  { y: -0.112, w: 0.068, d: 0.072, z: 0.027 },
  { y: -0.07, w: 0.087, d: 0.1, z: 0.012 },
  { y: -0.02, w: 0.097, d: 0.113, z: 0.004 },
  { y: 0.03, w: 0.1, d: 0.117 },
  { y: 0.07, w: 0.097, d: 0.114, z: -0.002 },
  { y: 0.11, w: 0.08, d: 0.098, z: -0.006 },
  { y: 0.14, w: 0.048, d: 0.064, z: -0.01 },
  { y: 0.156, w: 0.002, d: 0.002, z: -0.01 },
]);

const UPPER_ARM = smooth([
  { y: 0.065, w: 0.002, d: 0.002 },
  { y: 0.055, w: 0.05, d: 0.05 },
  { y: 0.025, w: 0.086, d: 0.084, x: 0.01 },
  { y: -0.045, w: 0.083, d: 0.08, x: 0.012 },
  { y: -0.12, w: 0.064, d: 0.071, z: 0.008 },
  { y: -0.2, w: 0.057, d: 0.06 },
  { y: -0.265, w: 0.05, d: 0.052 },
  { y: -0.3, w: 0.036, d: 0.036 },
  { y: -0.312, w: 0.002, d: 0.002 },
]);

const FOREARM = smooth([
  { y: 0.038, w: 0.002, d: 0.002 },
  { y: 0.03, w: 0.035, d: 0.035 },
  { y: 0.0, w: 0.05, d: 0.05 },
  { y: -0.05, w: 0.058, d: 0.054, z: 0.004 },
  { y: -0.13, w: 0.05, d: 0.045 },
  { y: -0.21, w: 0.04, d: 0.034 },
  { y: -0.25, w: 0.036, d: 0.03 },
  { y: -0.268, w: 0.02, d: 0.02 },
  { y: -0.274, w: 0.002, d: 0.002 },
]);

const THIGH = smooth([
  { y: 0.055, w: 0.002, d: 0.002 },
  { y: 0.045, w: 0.06, d: 0.07 },
  { y: 0.0, w: 0.094, d: 0.098, z: -0.005 },
  { y: -0.08, w: 0.094, d: 0.096, z: 0.007 },
  { y: -0.2, w: 0.082, d: 0.084, z: 0.012 },
  { y: -0.31, w: 0.064, d: 0.066, z: 0.005 },
  { y: -0.39, w: 0.056, d: 0.058 },
  { y: -0.42, w: 0.035, d: 0.035 },
  { y: -0.432, w: 0.002, d: 0.002 },
]);

const SHIN = smooth([
  { y: 0.042, w: 0.002, d: 0.002 },
  { y: 0.035, w: 0.045, d: 0.045 },
  { y: 0.0, w: 0.058, d: 0.06 },
  { y: -0.08, w: 0.062, d: 0.072, z: -0.016 },
  { y: -0.17, w: 0.056, d: 0.064, z: -0.015 },
  { y: -0.27, w: 0.042, d: 0.044, z: -0.004 },
  { y: -0.34, w: 0.037, d: 0.038 },
  { y: -0.37, w: 0.03, d: 0.03 },
  { y: -0.38, w: 0.002, d: 0.002 },
]);

/** Boot, built along its length then turned so it points forward (+Z). z here = -height. */
const BOOT = smooth([
  { y: -0.078, w: 0.002, d: 0.002, z: 0.045, n: 2.6 },
  { y: -0.072, w: 0.034, d: 0.034, z: 0.045, n: 2.6 },
  { y: -0.045, w: 0.047, d: 0.05, z: 0.035, n: 2.6 },
  { y: 0.0, w: 0.05, d: 0.052, z: 0.033, n: 2.6 },
  { y: 0.06, w: 0.053, d: 0.036, z: 0.049, n: 2.8 },
  { y: 0.12, w: 0.05, d: 0.026, z: 0.059, n: 2.8 },
  { y: 0.16, w: 0.04, d: 0.021, z: 0.064, n: 2.6 },
  { y: 0.176, w: 0.002, d: 0.002, z: 0.064, n: 2.6 },
]);

/** Joint layout of the rig (body space for the root joints, parent space otherwise). */
export const RIG = {
  waistY: 0.03, // spine joint, from the body center
  hipX: 0.1,
  hipY: -0.11,
  thigh: 0.4, // hip -> knee
  shin: 0.36, // knee -> ankle
  soleY: -0.088, // ankle -> bottom of the boot
  shoulderX: 0.228,
  shoulderY: 0.42, // above the waist
  upperArm: 0.29, // shoulder -> elbow
  forearm: 0.26, // elbow -> wrist
  palmY: -0.047, // wrist -> palm center
  neckY: 0.47, // above the waist
  headY: 0.22, // neck joint -> head center
};

// ------------------------------------------------------------------ fine detail
/*
 * Painterly only: slots, engraved lines, fasteners and lit seams laid over the plates.
 */
class Detail {
  readonly groove: THREE.BufferGeometry[] = [];
  readonly stud: THREE.BufferGeometry[] = [];
  readonly seam: THREE.BufferGeometry[] = [];
  constructor(private M: HeroMaterials) {}

  /** a narrow strip on the surface from (angle a0, height y0) to (a1, y1) */
  line(secs: Section[], a0: number, y0: number, a1: number, y1: number, off: number, width = 0.0035) {
    const asc = secs[0].y < secs[secs.length - 1].y ? secs : [...secs].reverse();
    const mid = sectionAtY(asc, (y0 + y1) / 2);
    const radius = (mid.w + mid.d) / 2 + off;
    // square to the line, measured in metres on the surface
    const len = Math.hypot((a1 - a0) * radius, y1 - y0) || 1;
    const da = ((-(y1 - y0) / len) * (width / 2)) / radius;
    const dy = (((a1 - a0) * radius) / len) * (width / 2);
    const STEPS = 8;
    const p = new THREE.Vector3();
    const pos: number[] = [];
    const idx: number[] = [];
    for (let i = 0; i <= STEPS; i++) {
      const t = i / STEPS;
      const a = a0 + (a1 - a0) * t;
      const y = y0 + (y1 - y0) * t;
      for (const k of [-1, 1]) pos.push(...surfacePoint(sectionAtY(asc, y + dy * k), a + da * k, off, p).toArray());
      if (i < STEPS) idx.push(i * 2, i * 2 + 2, i * 2 + 1, i * 2 + 2, i * 2 + 3, i * 2 + 1);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    this.groove.push(g);
  }

  /** hex-headed fasteners at [angle, height], sitting square on the surface */
  studs(secs: Section[], off: number, at: [number, number][]) {
    const asc = secs[0].y < secs[secs.length - 1].y ? secs : [...secs].reverse();
    const up = new THREE.Vector3(0, 1, 0);
    for (const [a, y] of at) {
      const s = sectionAtY(asc, y);
      const out = new THREE.Vector3(Math.sin(a) / s.w, 0, Math.cos(a) / s.d).normalize();
      const p = surfacePoint(s, a, off, new THREE.Vector3());
      const g = new THREE.CylinderGeometry(0.0046, 0.0056, 0.004, 6);
      g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, out));
      this.stud.push(g.translate(p.x, p.y, p.z));
    }
  }

  /** a lit band right round the undersuit, where a joint shows between plates */
  ring(secs: Section[], y: number, height = 0.0055, off = 0.0035) {
    this.seam.push(loft(slice(secs, y, y + height), { off, segs: 20 }));
  }

  addTo(parent: THREE.Object3D) {
    // (each piece by itself: SuitMesh hangs it on the plate it sits on, so they go together)
    for (const [list, mat] of [
      [this.groove, this.M.groove],
      [this.stud, this.M.stud],
      [this.seam, this.M.seam],
    ] as const) for (const g of list) parent.add(part(g, mat));
  }
}

// ------------------------------------------------------------------ parts
/** a piece the body can't do without: only comes off when the whole suit goes */
function core(m: THREE.Mesh) {
  m.userData.core = true;
  return m;
}
export function part(geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0) {
  if (!geo.attributes.wear) geo.setAttribute('wear', new THREE.BufferAttribute(new Float32Array(geo.attributes.position.count), 1));
  if (!geo.attributes.pvar) geo.setAttribute('pvar', new THREE.BufferAttribute(new Float32Array(geo.attributes.position.count).fill(Math.random()), 1));
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  return m;
}

/**
 * An air-brake flap: a section of armor plate hinged along its upper edge (the leading
 * edge in flight, head first). Opening swings its lower edge out into the airflow.
 * base/tip are mounting points for the hydraulic ram that pushes it open.
 */
export interface Flap {
  pivot: THREE.Group;
  /** hinge axis (in the parent's space); rotating +angle about it opens the flap */
  axis: THREE.Vector3;
  /** fully open angle (radians) */
  max: number;
  base: THREE.Object3D;
  tip: THREE.Object3D;
  /** ram length (sleeve and rod each) */
  ram: number;
}

/** A plate that hangs from its top edge: `axis` is the way round that opens it. */
function hinged(parent: THREE.Object3D, secs: Section[], y0: number, y1: number, a0: number, a1: number, off: number, mat: THREE.Material) {
  const asc = secs[0].y < secs[secs.length - 1].y ? secs : [...secs].reverse();
  const t = 0.008;
  const top = sectionAtY(asc, y1);
  const c0 = surfacePoint(top, a0, off + t, new THREE.Vector3());
  const c1 = surfacePoint(top, a1, off + t, new THREE.Vector3());
  const hinge = c0.clone().add(c1).multiplyScalar(0.5);
  const axis = c1.clone().sub(c0).normalize();
  const mid = (a0 + a1) / 2;
  const bottom = surfacePoint(sectionAtY(asc, y0), mid, off, new THREE.Vector3()).sub(hinge);
  const outward = new THREE.Vector3(Math.sin(mid), 0, Math.cos(mid));
  const moved = bottom.clone().applyAxisAngle(axis, 0.1).sub(bottom);
  if (moved.dot(outward) < 0) axis.negate();
  const pivot = new THREE.Group();
  pivot.position.copy(hinge);
  parent.add(pivot);
  pivot.add(part(plate(slice(secs, y0, y1), { a0, a1, off, t }).translate(-hinge.x, -hinge.y, -hinge.z), mat));
  return { pivot, axis, hinge, asc, mid, t };
}

function hingedFlap(
  parent: THREE.Object3D,
  secs: Section[],
  y0: number,
  y1: number,
  a0: number,
  a1: number,
  off: number,
  mat: THREE.Material,
  max: number,
  trim?: THREE.Material,
): Flap {
  const { pivot, axis, hinge, asc, mid, t } = hinged(parent, secs, y0, y1, a0, a1, off, mat);
  if (trim) {
    // gold trailing edge
    const tg = plate(slice(secs, y0, y0 + (y1 - y0) * 0.14), { a0: a0 + 0.04, a1: a1 - 0.04, off: off + t, t: 0.004 });
    pivot.add(part(tg.translate(-hinge.x, -hinge.y, -hinge.z), trim));
  }
  // hydraulic ram: from the body near the hinge to the flap's underside further down
  const len = Math.abs(y1 - y0);
  const base = new THREE.Object3D();
  base.position.copy(surfacePoint(sectionAtY(asc, y1 - len * 0.22), mid, off * 0.45, new THREE.Vector3()));
  parent.add(base);
  const tip = new THREE.Object3D();
  tip.position.copy(surfacePoint(sectionAtY(asc, y1 - len * 0.68), mid, off - 0.002, new THREE.Vector3())).sub(hinge);
  pivot.add(tip);
  const ram = len * 0.68 * Math.max(0.5, Math.sin(max)) * 0.75;
  return { pivot, axis, max, base, tip, ram };
}

/** plates: over the hips, hung from their top edges (his right one first) */
export function buildPelvis(M: HeroMaterials): { group: THREE.Group; plates: { pivot: THREE.Group; axis: THREE.Vector3 }[] } {
  const plates = [];
  const g = new THREE.Group();
  g.add(part(loft(PELVIS), M.under));
  g.add(part(plate(slice(PELVIS, -0.045, 0.02), { off: 0.013 }), M.armor)); // belt
  g.add(part(plate(slice(PELVIS, -0.03, -0.018), { off: 0.016 }), M.accent)); // belt trim
  g.add(part(plate(slice(PELVIS, -0.175, -0.05), { a0: -0.55, a1: 0.55, off: 0.012 }), M.plate)); // front plate
  for (const s of [-1, 1]) {
    const [a0, a1] = s > 0 ? [0.95, 2.05] : [-2.05, -0.95];
    plates.push(hinged(g, PELVIS, -0.15, -0.05, a0, a1, 0.015, M.armor));
  }
  g.add(part(plate(slice(PELVIS, -0.165, -0.05), { a0: Math.PI - 0.85, a1: Math.PI + 0.85, off: 0.012 }), M.armor));
  g.add(part(hex(0.024, 0.012), M.accent, 0, -0.012, 0.126)); // buckle
  const d = new Detail(M);
  d.ring(PELVIS, 0.027);
  for (const sd of [-1, 1]) {
    d.line(PELVIS, sd * 0.2, -0.158, sd * 0.44, -0.075, 0.0195);
    d.studs(PELVIS, 0.022, [[sd * 0.4, -0.07]]);
    for (const y of [-0.13, -0.112, -0.094]) d.line(PELVIS, sd * (Math.PI - 0.55), y, sd * (Math.PI - 0.22), y, 0.02, 0.0035);
  }
  d.addTo(g);
  return { group: g, plates };
}

export interface TorsoHandles {
  group: THREE.Group;
  /** the chest itself (scaled gently for breathing; limbs aren't children of it) */
  chest: THREE.Group;
  fins: THREE.Group[];
  chestCore: THREE.Object3D;
  /** dorsal air brakes on the shoulder blades */
  airbrakes: Flap[];
}

export function buildTorso(M: HeroMaterials): TorsoHandles {
  const g = new THREE.Group();
  const c = new THREE.Group();
  g.add(c);
  c.add(part(loft(TORSO), M.under));
  // pectoral plates: two layered halves, each with a gold trim along its lower edge
  for (const s of [-1, 1]) {
    const [a0, a1] = s > 0 ? [0.3, 1.38] : [-1.38, -0.3];
    c.add(part(plate(slice(TORSO, 0.17, 0.44), { a0, a1, off: 0.014 }), M.armor));
    c.add(part(plate(slice(TORSO, 0.163, 0.182), { a0: a0 + s * 0.03, a1: a1 - s * 0.05, off: 0.021, t: 0.004 }), M.plate));
  }
  // gold sternum plate framing the reactor, overlapping the inner edges of the pecs
  c.add(part(plate(slice(TORSO, 0.2, 0.425), { a0: -0.38, a1: 0.38, off: 0.02 }), M.plate));
  // segmented abdomen bands (gold), each overlapping the one below like shingles
  for (let i = 0; i < 3; i++) {
    const y0 = -0.005 + i * 0.048;
    c.add(part(plate(slice(TORSO, y0, y0 + 0.055), { a0: -0.9 + i * 0.03, a1: 0.9 - i * 0.03, off: 0.012 + (2 - i) * 0.004 }), M.plate));
  }
  // oblique and rib plates (red), smaller plates layered over the waist
  for (const s of [-1, 1]) {
    const [a0, a1] = s > 0 ? [1.3, 2.15] : [-2.15, -1.3];
    c.add(part(plate(slice(TORSO, 0.1, 0.3), { a0, a1, off: 0.013 }), M.armor));
    const [b0, b1] = s > 0 ? [0.85, 1.55] : [-1.55, -0.85];
    c.add(part(plate(slice(TORSO, -0.02, 0.11), { a0: b0, a1: b1, off: 0.015 }), M.armor));
  }
  // back: red plate with a gold spine ridge and lat plates
  c.add(part(plate(slice(TORSO, 0.04, 0.44), { a0: Math.PI - 1.0, a1: Math.PI + 1.0, off: 0.014 }), M.armor));
  c.add(part(plate(slice(TORSO, 0.06, 0.42), { a0: Math.PI - 0.09, a1: Math.PI + 0.09, off: 0.021 }), M.plate));
  c.add(part(plate(slice(TORSO, -0.02, 0.1), { a0: Math.PI - 0.7, a1: Math.PI + 0.7, off: 0.016 }), M.armor));
  // collar ring
  c.add(part(plate(slice(TORSO, 0.43, 0.485), { off: 0.0155 }), M.plate)); // (clear of the back plate)

  // reactor: hex core of light in a dark well, two thin concentric rings over it, framed
  // by a raised gold hex ring with bolts
  const reactor = new THREE.Group();
  reactor.position.set(0, 0.3, 0.166);
  c.add(reactor);
  reactor.add(part(hex(0.052, 0.014), M.under, 0, 0, 0));
  const core = part(hex(0.043, 0.012), M.core, 0, 0, 0.004);
  reactor.add(core);
  reactor.add(part(hexRing(0.032, 0.0275, 0.003), M.accent, 0, 0, 0.009));
  reactor.add(part(hexRing(0.019, 0.0155, 0.003), M.accent, 0, 0, 0.009));
  reactor.add(part(hex(0.008, 0.004), M.accent, 0, 0, 0.011));
  reactor.add(part(hexRing(0.066, 0.051, 0.007), M.plate, 0, 0, 0.0));
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    reactor.add(part(new THREE.SphereGeometry(0.0045, 8, 6), M.accent, Math.cos(a) * 0.0585, Math.sin(a) * 0.0585, 0.009));
  }

  const airbrakes: Flap[] = [];
  for (const s of [-1, 1]) {
    const [a0, a1] = s > 0 ? [Math.PI - 1.2, Math.PI - 0.55] : [Math.PI + 0.55, Math.PI + 1.2];
    airbrakes.push(hingedFlap(g, TORSO, 0.17, 0.39, a0, a1, 0.024, M.armor, 1.0, M.plate));
  }
  const d = new Detail(M);
  for (const sd of [-1, 1]) {
    // chest: a seam across each pectoral, fasteners at its corners
    d.line(TORSO, sd * 0.46, 0.405, sd * 0.8, 0.3, 0.022);
    d.line(TORSO, sd * 0.8, 0.3, sd * 1.3, 0.29, 0.022);
    d.studs(TORSO, 0.022, [[sd * 0.5, 0.2], [sd * 1.2, 0.2], [sd * 1.2, 0.405]]);
    // cooling slots over the ribs and high on the back
    for (const y of [0.15, 0.175, 0.2]) d.line(TORSO, sd * 1.52, y, sd * 1.98, y + 0.022, 0.021, 0.007);
    for (const y of [0.335, 0.36, 0.385]) d.line(TORSO, Math.PI + sd * 0.2, y, Math.PI + sd * 0.46, y + 0.012, 0.022, 0.0065);
    d.line(TORSO, Math.PI + sd * 0.5, 0.07, Math.PI + sd * 0.34, 0.3, 0.022);
    d.line(TORSO, Math.PI + sd * 0.34, 0.3, Math.PI + sd * 0.72, 0.42, 0.022);
    d.studs(TORSO, 0.022, [[Math.PI + sd * 0.8, 0.075], [Math.PI + sd * 0.82, 0.415]]);
  }
  d.ring(TORSO, -0.026, 0.006);
  d.addTo(c);
  return { group: g, chest: c, fins: [], chestCore: core, airbrakes };
}

export function buildNeck(M: HeroMaterials): THREE.Group {
  const g = new THREE.Group();
  g.add(part(loft(NECK), M.under));
  // segmented neck rings
  g.add(part(plate(slice(NECK, 0.02, 0.05), { off: 0.006 }), M.armor));
  g.add(part(plate(slice(NECK, 0.065, 0.095), { off: 0.005 }), M.armor));
  const d = new Detail(M);
  d.ring(NECK, 0.054, 0.004);
  d.addTo(g);
  return g;
}

export function buildHead(M: HeroMaterials): THREE.Group {
  const g = new THREE.Group();
  // the helmet is modelled large and scaled so the head is ~1/7.5 of the body's height
  const h = new THREE.Group();
  h.scale.setScalar(0.84);
  g.add(h);
  h.add(core(part(loft(HEAD), M.armor))); // glossy red shell
  // dark seam, then the gold faceplate on top of it
  h.add(part(plate(slice(HEAD, -0.134, 0.07), { a0: -1.1, a1: 1.1, off: 0.004, t: 0.003 }), M.under));
  h.add(part(plate(slice(HEAD, -0.128, 0.064), { a0: -1.05, a1: 1.05, off: 0.006 }), M.plate));
  // red brow plate overlapping the top of the faceplate, and a raised crest over the top
  h.add(part(plate(slice(HEAD, 0.056, 0.104), { a0: -1.18, a1: 1.18, off: 0.012 }), M.armor));
  h.add(part(plate(slice(HEAD, 0.07, 0.15), { a0: -0.09, a1: 0.09, off: 0.019 }), M.plate));
  h.add(part(plate(slice(HEAD, -0.05, 0.15), { a0: Math.PI - 0.11, a1: Math.PI + 0.11, off: 0.008 }), M.plate));

  // faceplate surface is at off 0.013. Eye slits: narrow at the nose, sweeping up and
  // back to a sharp point, set in a dark recess
  const FACE = 0.013;
  for (const s of [-1, 1]) {
    const eye: [number, number][] = [
      [0.1, 0.021],
      [0.13, 0.036],
      [0.56, 0.05],
      [0.74, 0.048],
      [0.6, 0.032],
      [0.2, 0.019],
    ];
    const rim: [number, number][] = [
      [0.07, 0.016],
      [0.11, 0.042],
      [0.56, 0.057],
      [0.8, 0.052],
      [0.62, 0.026],
      [0.2, 0.013],
    ];
    const flip = (pts: [number, number][]) => pts.map(([a, y]) => [a * s, y] as [number, number]);
    h.add(part(decal(HEAD, flip(rim), FACE, 0.0012), M.under));
    h.add(part(decal(HEAD, flip(eye), FACE + 0.0012, 0.0012), M.visor));
    // cheek ridge, running from under the eye down toward the jaw
    const [c0, c1] = s > 0 ? [0.5, 0.64] : [-0.64, -0.5];
    h.add(part(plate(slice(HEAD, -0.09, -0.005), { a0: c0, a1: c1, off: 0.015, t: 0.004 }), M.plate));
  }
  // chin ridge
  h.add(part(plate(slice(HEAD, -0.134, -0.114), { a0: -0.6, a1: 0.6, off: 0.013, t: 0.004 }), M.plate));
  // mouth grille: dark panel in a gold-bronze trim, with three slats
  h.add(part(decal(HEAD, [[-0.4, -0.101], [0.4, -0.101], [0.34, -0.057], [-0.34, -0.057]], FACE, 0.0022), M.accent));
  h.add(part(decal(HEAD, [[-0.33, -0.095], [0.33, -0.095], [0.285, -0.063], [-0.285, -0.063]], FACE + 0.0022, 0.0008), M.under));
  for (const y of [-0.088, -0.079, -0.07]) {
    h.add(part(decal(HEAD, [[-0.27, y], [0.27, y], [0.27, y + 0.0035], [-0.27, y + 0.0035]], FACE + 0.003, 0.0008), M.accent));
  }
  // ear discs
  for (const s of [-1, 1]) {
    h.add(part(new THREE.CylinderGeometry(0.03, 0.034, 0.01, 28).rotateZ(Math.PI / 2), M.plate, s * 0.101, -0.004, -0.008));
    h.add(part(new THREE.CylinderGeometry(0.018, 0.018, 0.012, 24).rotateZ(Math.PI / 2), M.accent, s * 0.104, -0.004, -0.008));
  }
  const d = new Detail(M);
  for (const sd of [-1, 1]) {
    // where the shell's panels meet: over the crown, round the back, along the jaw
    d.line(HEAD, sd * 0.38, 0.108, sd * 0.62, 0.146, 0.001, 0.004);
    d.line(HEAD, sd * 1.3, 0.09, sd * 2.5, 0.06, 0.001, 0.004);
    d.line(HEAD, sd * 2.5, 0.06, sd * 2.7, -0.07, 0.001, 0.004);
    d.line(HEAD, sd * 1.14, -0.105, sd * 1.9, -0.045, 0.001, 0.004);
    // vents beside the mouth and behind the ears
    for (const y of [-0.098, -0.084]) d.line(HEAD, sd * 0.56, y, sd * 0.86, y + 0.012, 0.0148, 0.005);
    for (const y of [-0.048, -0.033]) d.line(HEAD, sd * 2.0, y, sd * 2.34, y, 0.001, 0.0055);
    d.studs(HEAD, 0.019, [[sd * 0.95, 0.082], [sd * 0.93, -0.03]]);
  }
  d.addTo(h);
  return g;
}

/** lames: the shoulder's cap and the two rings under it, each free to turn about the joint */
export function buildUpperArm(M: HeroMaterials, side: number): { group: THREE.Group; lames: THREE.Group[] } {
  const g = new THREE.Group();
  const secs = sided(UPPER_ARM, side);
  // a ball in the joint, small enough to turn freely inside the cap
  g.add(part(loft(slice(secs, -0.312, -0.078)), M.under));
  g.add(part(new THREE.SphereGeometry(0.069, 18, 14), M.under, side * 0.007, -0.004, 0));
  g.add(part(new THREE.CylinderGeometry(0.056, 0.062, 0.08, 16), M.under, side * 0.006, -0.055, 0.002));
  // shoulder guard: a cap and two overlapping lames, like segmented plate armor
  const lames = [0, 1, 2].map(() => new THREE.Group());
  g.add(...lames);
  lames[0].add(part(plate(slice(secs, -0.035, 0.065), { off: 0.014 }), M.armor));
  lames[1].add(part(plate(slice(secs, -0.08, -0.025), { off: 0.021 }), M.armor));
  lames[2].add(part(plate(slice(secs, -0.125, -0.07), { off: 0.028 }), M.armor));
  lames[2].add(part(plate(slice(secs, -0.128, -0.113), { off: 0.036, t: 0.004 }), M.plate)); // gold edge
  lames[0].add(part(new THREE.SphereGeometry(0.03, 18, 8, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.42, 1), M.plate, 0, 0.069, 0)); // boss on top
  const rivets = new Detail(M);
  rivets.studs(secs, 0.022, [[side * 1.2, -0.01], [side * 2.0, -0.01]]);
  rivets.addTo(lames[0]);
  g.add(part(plate(slice(secs, -0.235, -0.135), { off: 0.011 }), M.armor)); // bicep band
  g.add(part(plate(slice(secs, -0.305, -0.245), { a0: Math.PI - 0.95, a1: Math.PI + 0.95, off: 0.011 }), M.plate)); // elbow guard
  const d = new Detail(M);
  d.ring(secs, -0.245);
  for (const y of [-0.205, -0.188, -0.171]) d.line(secs, side * 1.2, y, side * 1.9, y, 0.019, 0.0045);
  d.addTo(g);
  return { group: g, lames };
}

export function buildForearm(M: HeroMaterials, side: number): THREE.Group {
  const g = new THREE.Group();
  g.add(part(loft(FOREARM), M.under));
  // layered gauntlet: red sleeve, a long gold plate over the outside, a smaller one on top
  g.add(part(plate(slice(FOREARM, -0.205, -0.02), { off: 0.011 }), M.armor));
  const [o0, o1] = side > 0 ? [0.35, 2.35] : [-2.35, -0.35];
  g.add(part(plate(slice(FOREARM, -0.19, -0.035), { a0: o0, a1: o1, off: 0.017 }), M.plate));
  const [p0, p1] = side > 0 ? [0.9, 1.9] : [-1.9, -0.9];
  g.add(part(plate(slice(FOREARM, -0.12, -0.05), { a0: p0, a1: p1, off: 0.023 }), M.armor));
  // elbow cap, and a wrist cuff with a gold band
  g.add(part(plate(slice(FOREARM, -0.035, 0.012), { off: 0.013 }), M.armor));
  g.add(part(plate(slice(FOREARM, -0.255, -0.2), { off: 0.012 }), M.armor));
  g.add(part(plate(slice(FOREARM, -0.215, -0.202), { off: 0.016, t: 0.004 }), M.plate));
  const d = new Detail(M);
  d.ring(FOREARM, -0.264);
  d.ring(FOREARM, 0.014, 0.004);
  for (const a of [1.05, 1.4, 1.75]) d.line(FOREARM, side * a, -0.178, side * a, -0.13, 0.025, 0.007);
  d.line(FOREARM, side * 0.45, -0.085, side * 0.85, -0.17, 0.025);
  d.studs(FOREARM, 0.024, [[side * 0.55, -0.05], [side * 2.15, -0.05], [side * 0.55, -0.175], [side * 2.15, -0.175]]);
  d.addTo(g);
  return g;
}

export interface HandHandles {
  group: THREE.Group;
  /** finger segment joints, [finger][segment]; index 4 is the thumb */
  fingers: THREE.Group[][];
  /** where the palm thruster sits; its -Y points out of the palm */
  palm: THREE.Object3D;
}

/** Hand with fingers down (-Y) and the palm facing the body's midline. */
export function buildHand(M: HeroMaterials, side: number): HandHandles {
  const g = new THREE.Group();
  const palmSecs = smooth([
    { y: 0.008, w: 0.018, d: 0.03, n: 2.6 },
    { y: -0.02, w: 0.024, d: 0.044, n: 3.2 },
    { y: -0.07, w: 0.022, d: 0.046, n: 3.2 },
    { y: -0.086, w: 0.017, d: 0.043, n: 3 },
    { y: -0.092, w: 0.002, d: 0.002 },
  ]);
  g.add(core(part(loft(palmSecs), M.plate))); // gold palm
  g.add(part(rbox(0.008, 0.05, 0.08, 0.004), M.armor, side * 0.023, -0.048, 0)); // back-of-hand plate
  // palm emitter (faces -side X)
  const emitter = new THREE.Group();
  emitter.position.set(-side * 0.023, RIG.palmY, 0);
  emitter.add(part(new THREE.TorusGeometry(0.017, 0.0035, 8, 24).rotateY(Math.PI / 2), M.heat));
  emitter.add(part(new THREE.TorusGeometry(0.011, 0.002, 6, 20).rotateY(Math.PI / 2), M.accent));
  emitter.add(part(new THREE.CylinderGeometry(0.014, 0.014, 0.004, 20).rotateZ(Math.PI / 2), M.glow));
  g.add(emitter);
  const palm = new THREE.Object3D();
  palm.position.set(-side * 0.026, RIG.palmY, 0);
  palm.rotation.z = -side * (Math.PI / 2); // -Y out of the palm
  g.add(palm);

  // fingers: index (front, +Z) to little finger, three segments each, then the thumb
  const fingers: THREE.Group[][] = [];
  const specs: [number, number[], number][] = [
    [0.03, [0.038, 0.025, 0.019], 0.0095],
    [0.011, [0.042, 0.027, 0.02], 0.0098],
    [-0.009, [0.039, 0.025, 0.019], 0.0094],
    [-0.028, [0.031, 0.02, 0.016], 0.0085],
  ];
  for (const [z, lens, r] of specs) {
    const chain: THREE.Group[] = [];
    let parent: THREE.Object3D = g;
    let y = -0.088;
    lens.forEach((len, k) => {
      const j = new THREE.Group();
      j.position.set(0, y, k === 0 ? z : 0);
      parent.add(j);
      const rr = r * (1 - k * 0.06);
      const segment = new RoundedBoxGeometry(rr * 1.95, len * 0.94, rr * 1.8, 2, rr * 0.55).translate(0, -len / 2, 0);
      j.add(core(part(segment, M.armor)));
      if (k === 0) j.add(part(rbox(0.012, 0.014, 0.017, 0.004), M.plate, side * 0.006, -0.012, 0)); // knuckle cap
      chain.push(j);
      parent = j;
      y = -len;
    });
    fingers.push(chain);
  }
  // thumb: from the front edge of the palm, angled forward and across
  const thumb: THREE.Group[] = [];
  const t0 = new THREE.Group();
  t0.position.set(-side * 0.008, -0.022, 0.04);
  t0.rotation.set(-0.55, 0, -side * 0.35);
  g.add(t0);
  t0.add(core(part(new THREE.CapsuleGeometry(0.0115, 0.022, 3, 8).translate(0, -0.017, 0), M.armor)));
  const t1 = new THREE.Group();
  t1.position.y = -0.034;
  t0.add(t1);
  t1.add(core(part(new THREE.CapsuleGeometry(0.0105, 0.016, 3, 8).translate(0, -0.013, 0), M.armor)));
  thumb.push(t0, t1);
  fingers.push(thumb);
  const d = new Detail(M);
  d.stud.push(new RoundedBoxGeometry(0.008, 0.013, 0.078, 1, 0.003).translate(side * 0.026, -0.074, 0.001));
  for (const z of [-0.013, 0.013]) d.groove.push(new THREE.BoxGeometry(0.002, 0.034, 0.005).translate(side * 0.0275, -0.04, z));
  d.seam.push(new THREE.BoxGeometry(0.002, 0.004, 0.05).translate(side * 0.0275, -0.018, 0));
  d.addTo(g);
  return { group: g, fingers, palm };
}

export function buildThigh(M: HeroMaterials, side: number): { group: THREE.Group; airbrake: Flap } {
  const g = new THREE.Group();
  g.add(part(loft(THIGH), M.under));
  const [a0, a1] = frontOuter(side, 1.1);
  g.add(part(plate(slice(THIGH, -0.33, -0.03), { a0, a1, off: 0.013 }), M.armor));
  g.add(part(plate(slice(THIGH, -0.3, -0.06), { a0: side * (Math.PI / 2) - 0.11, a1: side * (Math.PI / 2) + 0.11, off: 0.02 }), M.plate));
  g.add(part(plate(slice(THIGH, -0.3, -0.1), { a0: Math.PI - 0.75, a1: Math.PI + 0.75, off: 0.012 }), M.plate)); // hamstring plate
  g.add(part(plate(slice(THIGH, -0.43, -0.355), { a0: -0.9, a1: 0.9, off: 0.018 }), M.plate)); // knee guard
  g.add(part(plate(slice(THIGH, -0.37, -0.315), { a0: -1.0, a1: 1.0, off: 0.024 }), M.armor)); // lame above it
  // inner thigh plate (smaller, red)
  const [i0, i1] = side > 0 ? [-1.9, -0.6] : [0.6, 1.9];
  g.add(part(plate(slice(THIGH, -0.27, -0.08), { a0: i0, a1: i1, off: 0.012 }), M.armor));
  // air brake over the hamstring plate
  const airbrake = hingedFlap(g, THIGH, -0.28, -0.1, Math.PI - 0.55, Math.PI + 0.55, 0.022, M.armor, 0.85, M.plate);
  const d = new Detail(M);
  d.ring(THIGH, -0.39);
  d.line(THIGH, side * 0.25, -0.05, side * 0.25, -0.2, 0.021);
  d.line(THIGH, side * 0.25, -0.2, side * 0.8, -0.27, 0.021);
  d.line(THIGH, side * -0.5, -0.11, side * 0.25, -0.13, 0.021);
  d.studs(THIGH, 0.02, [[side * -0.5, -0.05], [side * 0.9, -0.05], [side * -0.5, -0.305], [side * 0.9, -0.305]]);
  d.studs(THIGH, 0.025, [[-0.65, -0.39], [0.65, -0.39]]);
  d.addTo(g);
  return { group: g, airbrake };
}

export interface ShinHandles {
  group: THREE.Group;
  /** calf air-brake flap (pivots at its top edge) */
  flap: THREE.Group;
}

export function buildShin(M: HeroMaterials): ShinHandles {
  const g = new THREE.Group();
  g.add(part(loft(SHIN), M.under));
  g.add(part(plate(slice(SHIN, -0.21, -0.015), { a0: -1.3, a1: 1.3, off: 0.016 }), M.plate)); // upper shin guard
  g.add(part(plate(slice(SHIN, -0.33, -0.19), { a0: -1.15, a1: 1.15, off: 0.013 }), M.armor)); // lower shin plate, tucked under it
  g.add(part(plate(slice(SHIN, -0.215, -0.2), { a0: -1.25, a1: 1.25, off: 0.021, t: 0.004 }), M.accent)); // trim
  g.add(part(plate(slice(SHIN, -0.3, -0.04), { a0: Math.PI - 1.55, a1: Math.PI + 1.55, off: 0.013 }), M.armor)); // calf
  g.add(part(plate(slice(SHIN, -0.372, -0.31), { off: 0.014 }), M.armor)); // ankle cuff
  const flap = new THREE.Group();
  flap.position.set(0, -0.07, -0.088);
  const f = part(rbox(0.07, 0.15, 0.014, 0.006, 0.8), M.armor, 0, -0.075, -0.004);
  flap.add(f);
  g.add(flap);
  const d = new Detail(M);
  d.ring(SHIN, 0.0);
  d.line(SHIN, 0, -0.04, 0, -0.17, 0.024, 0.005);
  for (const sd of [-1, 1]) {
    d.line(SHIN, sd * 0.95, -0.03, sd * 0.45, -0.17, 0.024);
    for (const y of [-0.27, -0.25, -0.23]) d.line(SHIN, sd * 0.35, y, sd * 0.85, y + 0.012, 0.021, 0.0055);
    d.studs(SHIN, 0.023, [[sd * 1.1, -0.04], [sd * 0.95, -0.185]]);
  }
  d.ring(SHIN, -0.306, 0.004, 0.012);
  d.addTo(g);
  return { group: g, flap };
}

export interface BootHandles {
  group: THREE.Group;
  /** sole thruster anchor; -Y points out of the sole */
  sole: THREE.Object3D;
}

export function buildBoot(M: HeroMaterials): BootHandles {
  const g = new THREE.Group();
  const toForward = (geo: THREE.BufferGeometry) => geo.rotateX(Math.PI / 2);
  g.add(core(part(toForward(loft(BOOT)), M.armor)));
  g.add(part(toForward(plate(slice(BOOT, 0.095, 0.17), { off: 0.006 })), M.plate)); // toe cap
  g.add(part(toForward(plate(slice(BOOT, -0.07, -0.035), { off: 0.006 })), M.plate)); // heel cap
  g.add(part(rbox(0.09, 0.012, 0.22, 0.005), M.under, 0, -0.085, 0.045)); // sole
  g.add(part(new THREE.TorusGeometry(0.03, 0.007, 8, 20).rotateX(Math.PI / 2), M.heat, 0, -0.092, 0.01));
  g.add(part(new THREE.CylinderGeometry(0.025, 0.025, 0.008, 18), M.glow, 0, -0.093, 0.01));
  const sole = new THREE.Object3D();
  sole.position.set(0, -0.094, 0.01);
  g.add(sole);
  const d = new Detail(M);
  // the thruster's own light spills round its rim
  d.seam.push(new THREE.TorusGeometry(0.041, 0.0028, 4, 20).rotateX(Math.PI / 2).translate(0, -0.091, 0.01));
  for (const sd of [-1, 1]) {
    d.seam.push(new THREE.BoxGeometry(0.003, 0.006, 0.12).translate(sd * 0.046, -0.076, 0.05));
    d.stud.push(new THREE.CylinderGeometry(0.014, 0.014, 0.008, 8).rotateZ(Math.PI / 2).translate(sd * 0.052, -0.028, -0.005));
  }
  d.addTo(g);
  return { group: g, sole };
}

// ------------------------------------------------------------------ loadout modules
// Swappable hardware bolted onto the suit (see Loadout.ts). Each is built in its joint's space.

/** Twin booster pack on the back: two thruster pods in a red shell. `nozzles` get flames. */
export function buildBoosterPack(M: HeroMaterials): { group: THREE.Group; nozzles: THREE.Object3D[] } {
  const g = new THREE.Group();
  g.position.set(0, 0.25, -0.15);
  // saddle plate that hugs the back
  g.add(part(rbox(0.2, 0.26, 0.05, 0.02, 0.85), M.armor, 0, 0, -0.012));
  g.add(part(rbox(0.05, 0.22, 0.03, 0.01), M.plate, 0, 0, -0.04));
  const nozzles: THREE.Object3D[] = [];
  for (const s of [-1, 1]) {
    const pod = new THREE.Group();
    pod.position.set(s * 0.095, 0, -0.06);
    pod.rotation.z = s * 0.1;
    pod.rotation.x = 0.12;
    // pod body: a tapered capsule with a gold intake ring and fins
    pod.add(part(new THREE.CylinderGeometry(0.046, 0.054, 0.3, 18), M.armor));
    pod.add(part(new THREE.SphereGeometry(0.046, 18, 9, 0, Math.PI * 2, 0, Math.PI / 2), M.armor, 0, 0.15, 0));
    pod.add(part(new THREE.TorusGeometry(0.05, 0.007, 8, 22).rotateX(Math.PI / 2), M.plate, 0, 0.09, 0));
    pod.add(part(new THREE.TorusGeometry(0.055, 0.006, 8, 22).rotateX(Math.PI / 2), M.plate, 0, -0.1, 0));
    pod.add(part(rbox(0.008, 0.16, 0.05, 0.003), M.accent, s * 0.055, -0.02, -0.01));
    // nozzle bell: dark hot metal flaring out at the bottom
    pod.add(part(new THREE.CylinderGeometry(0.05, 0.036, 0.06, 18, 1, true), M.heat, 0, -0.18, 0));
    pod.add(part(new THREE.CylinderGeometry(0.03, 0.03, 0.01, 14), M.glow, 0, -0.16, 0));
    const n = new THREE.Object3D();
    n.position.y = -0.21;
    pod.add(n);
    nozzles.push(n);
    g.add(pod);
  }
  return { group: g, nozzles };
}

/**
 * Swept wing blade, hinged at the back. Built pointing out along +X (side 1) or -X; the
 * hinge is the group's origin, so rotating it about Y folds it back along the spine.
 */
export function buildWingBlade(M: HeroMaterials, side: number): THREE.Group {
  const g = new THREE.Group();
  const sh = new THREE.Shape();
  // planform in (span, chord): root 0.2 m chord, sweeping back to a 0.06 m tip at 0.62 m
  sh.moveTo(0, 0.06);
  sh.lineTo(0.62, -0.1);
  sh.lineTo(0.64, -0.16);
  sh.lineTo(0.5, -0.15);
  sh.lineTo(0.06, -0.15);
  sh.lineTo(0, -0.12);
  sh.closePath();
  const geo = new THREE.ExtrudeGeometry(sh, { depth: 0.008, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.004, bevelSegments: 1 });
  geo.rotateX(-Math.PI / 2); // lie flat: shape y -> -z (chord runs backward)
  geo.translate(0, -0.004, 0);
  if (side < 0) {
    geo.scale(-1, 1, 1);
    const idx = geo.index;
    if (idx) for (let i = 0; i < idx.count; i += 3) { const t = idx.getX(i); idx.setX(i, idx.getX(i + 2)); idx.setX(i + 2, t); }
  }
  g.add(part(geo, M.armor));
  // gold leading-edge strip and a light strip along the trailing edge
  const le = new THREE.BoxGeometry(0.64, 0.012, 0.012);
  le.rotateY(side * 0.255);
  g.add(part(le, M.plate, side * 0.31, 0, -0.02 + 0.06 - 0.08));
  const strip = new THREE.BoxGeometry(0.4, 0.006, 0.008);
  g.add(part(strip, M.pulse, side * 0.3, 0.006, 0.14 - 0.29));
  // hinge knuckle
  g.add(part(new THREE.CylinderGeometry(0.02, 0.02, 0.05, 12), M.under, 0, 0, -0.04));
  return g;
}

/** Heavy armor: a second, larger pauldron shell over the shoulder. */
export function buildHeavyPauldron(M: HeroMaterials, side: number): THREE.Group {
  const g = new THREE.Group();
  const secs = sided(UPPER_ARM, side);
  g.add(part(plate(slice(secs, -0.06, 0.075), { off: 0.04 }), M.armor));
  g.add(part(plate(slice(secs, -0.11, -0.045), { off: 0.048 }), M.armor));
  g.add(part(plate(slice(secs, -0.112, -0.1), { off: 0.056, t: 0.004 }), M.plate));
  // rivets along the rim
  for (let i = 0; i < 7; i++) {
    const a = -1.3 + (i / 6) * 2.6 + (side > 0 ? Math.PI / 2 : -Math.PI / 2);
    g.add(part(new THREE.SphereGeometry(0.006, 6, 4), M.accent, Math.sin(a) * 0.1 + side * 0.01, -0.09, Math.cos(a) * 0.1));
  }
  return g;
}

/** Heavy armor: thick bracer over the forearm. */
export function buildHeavyBracer(M: HeroMaterials, side: number): THREE.Group {
  const g = new THREE.Group();
  const [o0, o1] = side > 0 ? [0.1, 2.7] : [-2.7, -0.1];
  g.add(part(plate(slice(FOREARM, -0.2, -0.04), { a0: o0, a1: o1, off: 0.034 }), M.armor));
  g.add(part(plate(slice(FOREARM, -0.17, -0.07), { a0: o0 + side * 0.5, a1: o1 - side * 0.5, off: 0.042 }), M.plate));
  return g;
}

/** Heavy armor: a thick plate over the front of the thigh. */
export function buildHeavyThighPlate(M: HeroMaterials, side: number): THREE.Group {
  const g = new THREE.Group();
  const [a0, a1] = frontOuter(side, 0.9);
  g.add(part(plate(slice(THIGH, -0.3, -0.05), { a0, a1, off: 0.034 }), M.armor));
  g.add(part(plate(slice(THIGH, -0.26, -0.09), { a0: a0 + 0.3, a1: a1 - 0.3, off: 0.042 }), M.plate));
  return g;
}

/** Capacitor gauntlet: glowing coil rings and charge cells around the forearm. */
export function buildCapacitor(M: HeroMaterials, side: number): THREE.Group {
  const g = new THREE.Group();
  for (let i = 0; i < 3; i++) {
    const y = -0.075 - i * 0.045;
    const t = new THREE.TorusGeometry(0.056 - i * 0.004, 0.007, 8, 26);
    t.rotateX(Math.PI / 2);
    g.add(part(t, M.pulse, 0, y, 0));
    const c = new THREE.TorusGeometry(0.06 - i * 0.004, 0.004, 6, 26);
    c.rotateX(Math.PI / 2);
    g.add(part(c, M.under, 0, y + 0.012, 0));
  }
  // two charge cells along the outside
  for (const dz of [-0.022, 0.022]) {
    g.add(part(new THREE.CylinderGeometry(0.011, 0.011, 0.13, 10), M.accent, side * 0.062, -0.12, dz));
    g.add(part(new THREE.CylinderGeometry(0.007, 0.007, 0.1, 8), M.glow, side * 0.071, -0.12, dz));
  }
  return g;
}

// ------------------------------------------------------------------ weapons
export interface LauncherHandles {
  /** swings the arm up over the shoulder (rotation.x: 0 = straight up, negative = down the back) */
  arm: THREE.Group;
  /** the box of tubes on the end of the arm; its +Z is where the rockets go */
  pod: THREE.Group;
  /** the rockets in their tubes: hidden once fired */
  rockets: THREE.Group[];
}

/** shoulder to rocket box (m) */
export const LAUNCHER_ARM = 0.185;
/** Rocket launcher folded against the back, one per shoulder: an arm carrying three tubes. In spine space. */
export function buildLauncher(M: HeroMaterials, side: number, parent: THREE.Object3D): LauncherHandles {
  const x = side * 0.2;
  const L = LAUNCHER_ARM;
  parent.add(part(rbox(0.05, 0.07, 0.05, 0.012), M.under, x, 0.4, -0.15)); // the mount
  const arm = new THREE.Group();
  arm.position.set(x, 0.4, -0.178);
  parent.add(arm);
  arm.add(part(new THREE.CylinderGeometry(0.02, 0.02, 0.056, 14).rotateZ(Math.PI / 2), M.accent));
  arm.add(part(rbox(0.024, L, 0.028, 0.006), M.under, 0, L / 2, 0));
  arm.add(part(new THREE.CylinderGeometry(0.0065, 0.0065, L * 0.8, 8), M.stud, side * 0.018, L / 2, 0.004)); // its ram
  const pod = new THREE.Group();
  pod.position.y = L;
  arm.add(pod);
  // a box with a sloped nose guard, open at the front
  const W = 0.096;
  const len = 0.205;
  pod.add(part(rbox(W, 0.088, len, 0.014), M.armor, 0, 0.012, 0));
  pod.add(part(rbox(W * 0.72, 0.012, len * 0.72, 0.004), M.plate, 0, 0.06, -0.012));
  for (const s of [-1, 1]) pod.add(part(rbox(0.008, 0.05, len * 0.6, 0.003), M.accent, s * (W / 2 + 0.002), 0.012, -0.01));
  pod.add(part(rbox(W * 0.9, 0.08, 0.006, 0.002), M.under, 0, 0.012, len / 2));
  pod.add(part(new THREE.BoxGeometry(W * 0.5, 0.004, 0.004), M.glow, 0, 0.068, len / 2 - 0.05));
  const rockets: THREE.Group[] = [];
  for (const [rx, ry] of [[-0.024, -0.008], [0.024, -0.008], [0, 0.032]]) {
    pod.add(part(new THREE.TorusGeometry(0.0185, 0.0035, 6, 18), M.accent, rx, ry, len / 2 + 0.003));
    pod.add(part(new THREE.CylinderGeometry(0.0165, 0.0165, 0.002, 14).rotateX(Math.PI / 2), M.groove, rx, ry, len / 2 + 0.0035));
    const r = new THREE.Group();
    r.position.set(rx, ry, len / 2 + 0.004);
    r.add(part(new THREE.ConeGeometry(0.0145, 0.036, 14).rotateX(Math.PI / 2), M.plate, 0, 0, 0.018));
    r.add(part(new THREE.SphereGeometry(0.0045, 8, 6), M.visor, 0, 0, 0.035));
    pod.add(r);
    rockets.push(r);
  }
  return { arm, pod, rockets };
}

/** Flare dispensers on the small of the back: two blocks of slots. In pelvis space. */
export function buildFlareRacks(M: HeroMaterials): THREE.Group {
  const g = new THREE.Group();
  for (const s of [-1, 1]) {
    const b = new THREE.Group();
    b.position.set(s * 0.082, -0.03, -0.118);
    b.rotation.set(-0.2, s * -0.5, 0);
    b.add(part(rbox(0.066, 0.062, 0.04, 0.008), M.under));
    b.add(part(rbox(0.07, 0.012, 0.044, 0.004), M.accent, 0, 0.032, 0));
    for (let i = 0; i < 3; i++) b.add(part(new THREE.CylinderGeometry(0.0075, 0.0075, 0.004, 10).rotateX(Math.PI / 2), M.seam, (i - 1) * 0.0205, -0.004, -0.021));
    g.add(b);
  }
  return g;
}

// ------------------------------------------------------------------ battle damage
/** Tags every mesh under root with a damage zone (clones geometry that's shared across zones). */
export function tagZone(root: THREE.Object3D, zone: number) {
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    let g = m.geometry;
    if (g.userData.dzone !== undefined && g.userData.dzone !== zone) g = m.geometry = g.clone();
    g.userData.dzone = zone;
    g.setAttribute('dzone', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count).fill(zone), 1));
  });
}
