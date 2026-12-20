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
  under: THREE.MeshPhysicalMaterial; // flexible undersuit / joints
  armor: THREE.MeshPhysicalMaterial; // graphite gunmetal
  plate: THREE.MeshPhysicalMaterial; // pearl-white armor plates
  accent: THREE.MeshPhysicalMaterial; // teal paint stripes
  glow: THREE.MeshStandardMaterial; // chest core, thruster rings
  visor: THREE.MeshStandardMaterial;
  /** light strips with an energy pulse scrolling along them */
  pulse: THREE.MeshStandardMaterial;
  /** metal around the thrusters: glows orange when it gets hot */
  heat: THREE.MeshPhysicalMaterial;
}

export function makeHeroMaterials(): HeroMaterials {
  const M: HeroMaterials = {
    // rubberized gunmetal undersuit and joints
    under: new THREE.MeshPhysicalMaterial({ color: 0x1e2024, metalness: 0.35, roughness: 0.68, sheen: 0.25, sheenColor: 0x6a6460 }),
    // red: paint over metal. Paint is a non-metal coating, so it reflects like lacquer, not
    // chrome; bare steel only shows where the edges are chipped (see addWear)
    armor: new THREE.MeshPhysicalMaterial({
      color: 0x7a1317,
      metalness: 0.22,
      roughness: 0.42,
      clearcoat: 0.55,
      clearcoatRoughness: 0.2,
    }),
    // gold: anodized metal, slightly satin
    plate: new THREE.MeshPhysicalMaterial({
      color: 0xbf903f,
      metalness: 1,
      roughness: 0.33,
      clearcoat: 0.2,
      clearcoatRoughness: 0.3,
    }),
    // trim: darker brushed bronze
    accent: new THREE.MeshPhysicalMaterial({ color: 0x86663a, metalness: 1, roughness: 0.45 }),
    // lights: white with a pale blue edge (kept restrained so they read as lamps, not cartoon glow)
    glow: new THREE.MeshStandardMaterial({ color: 0xeefcff, emissive: 0xa9ecff, emissiveIntensity: 1.2 }),
    visor: new THREE.MeshStandardMaterial({ color: 0xf2fdff, emissive: 0xbff3ff, emissiveIntensity: 1.6 }),
    pulse: new THREE.MeshStandardMaterial({ color: 0xeefcff, emissive: 0xa9ecff, emissiveIntensity: 1.2 }),
    heat: new THREE.MeshPhysicalMaterial({
      color: 0x3a3634,
      metalness: 1,
      roughness: 0.35,
      emissive: 0xff5a14,
      emissiveIntensity: 0,
    }),
  };

  // armor plates are single surfaces: draw both sides
  for (const m of [M.under, M.armor, M.plate, M.accent, M.visor]) m.side = THREE.DoubleSide;

  // surface detail: engraved panels and rivets on the red shell, broad polished
  // plates on the gold, hex weave on the undersuit
  const T = makeArmorTextures();
  if (T) {
    M.armor.normalMap = T.panelNormal;
    M.armor.normalScale.set(0.45, 0.45);
    M.armor.roughnessMap = T.panelRough;
    M.armor.clearcoatNormalMap = T.panelNormal; // the lacquer follows the seams too
    M.armor.clearcoatNormalScale.set(0.5, 0.5);
    M.plate.normalMap = T.plateNormal;
    M.plate.normalScale.set(0.6, 0.6);
    M.plate.roughnessMap = T.plateRough;
    M.accent.normalMap = T.plateNormal;
    M.accent.roughnessMap = T.plateRough;
    M.heat.normalMap = T.panelNormal;
    M.under.normalMap = T.meshNormal;
    M.under.normalScale.set(0.8, 0.8);
    M.pulse.emissiveMap = T.pulse;
  }
  addWear(M.armor, [0.55, 0.56, 0.57]);
  addWear(M.plate, [0.5, 0.48, 0.45]);
  addWear(M.accent, [0.5, 0.48, 0.45]);
  return M;
}

/**
 * Weathering in the shader, driven by the per-vertex "wear" attribute (1 at plate
 * edges, fading to 0 a few cm in): paint chips off the edges to bare, smoother steel,
 * grime collects near seams, and the paint's tone varies slightly across a plate.
 */
function addWear(mat: THREE.MeshPhysicalMaterial, bare: [number, number, number]) {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    prev.call(mat, shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float wear;\nvarying float vWear;\nvarying vec2 vWearUv;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWear = wear;\nvWearUv = uv;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying float vWear;
        varying vec2 vWearUv;
        float wHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float wNoise(vec2 p) {
          vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(wHash(i), wHash(i + vec2(1.0, 0.0)), f.x), mix(wHash(i + vec2(0.0, 1.0)), wHash(i + vec2(1.0, 1.0)), f.x), f.y);
        }
        float wFbm(vec2 p) { return wNoise(p) * 0.55 + wNoise(p * 2.7 + 3.1) * 0.3 + wNoise(p * 6.3 + 7.7) * 0.15; }`,
      )
      .replace(
        '#include <metalnessmap_fragment>',
        `#include <metalnessmap_fragment>
        float wN = wFbm(vWearUv * 34.0);
        float chip = smoothstep(0.64, 0.7, vWear * 0.72 + wN * 0.5);
        float grime = smoothstep(0.15, 1.0, vWear) * (1.0 - chip) * (0.45 + 0.55 * wFbm(vWearUv * 8.0));
        diffuseColor.rgb *= 0.9 + 0.2 * wFbm(vWearUv * 2.2);
        diffuseColor.rgb *= 1.0 - grime * 0.35;
        roughnessFactor = mix(roughnessFactor, 0.8, grime * 0.45);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(${bare.join(', ')}), chip);
        metalnessFactor = mix(metalnessFactor, 1.0, chip);
        roughnessFactor = mix(roughnessFactor, 0.26, chip);`,
      )
      .replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\n#ifdef USE_CLEARCOAT\nmaterial.clearcoat *= 1.0 - chip;\n#endif');
  };
  mat.customProgramCacheKey = () => 'hero-wear';
}

// ------------------------------------------------------------------ shape helpers
/** Rounded (beveled) box; bottomScale < 1 narrows it toward -Y (tapered armor). */
function rbox(w: number, h: number, d: number, r: number, bottomScale = 1) {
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
  const ch = Math.min(0.006, (y1 - y0) * 0.2); // chamfer size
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
  const strip = (A: Float32Array, B: Float32Array) => {
    const parts: THREE.BufferGeometry[] = [];
    for (const loop of loops) {
      const n = loop.length;
      const pos = new Float32Array(n * 2 * 3);
      const uv = new Float32Array(n * 2 * 2);
      const wear = new Float32Array(n * 2).fill(1);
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
  const geo = mergeGeometries([
    surface(outer, faceWear),
    surface(inner, () => 0.5),
    ...strip(outer, rim), // chamfer
    ...strip(rim, inner), // side wall
  ]);
  return geo!;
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
  { y: -0.03, w: 0.145, d: 0.105 },
  { y: 0.05, w: 0.148, d: 0.108 },
  { y: 0.14, w: 0.168, d: 0.114, z: 0.006 },
  { y: 0.24, w: 0.195, d: 0.124, z: 0.014 },
  { y: 0.32, w: 0.207, d: 0.126, z: 0.014 },
  { y: 0.39, w: 0.198, d: 0.118, z: 0.006 },
  { y: 0.44, w: 0.15, d: 0.098 },
  { y: 0.475, w: 0.08, d: 0.068 },
  { y: 0.5, w: 0.062, d: 0.058 },
]);

const PELVIS = smooth([
  { y: -0.205, w: 0.04, d: 0.045 },
  { y: -0.18, w: 0.12, d: 0.095 },
  { y: -0.11, w: 0.163, d: 0.114, z: -0.006 },
  { y: -0.03, w: 0.158, d: 0.11 },
  { y: 0.05, w: 0.146, d: 0.105 },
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
  { y: 0.025, w: 0.08, d: 0.08, x: 0.008 },
  { y: -0.045, w: 0.079, d: 0.077, x: 0.01 },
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
  { y: 0.0, w: 0.09, d: 0.095, z: -0.005 },
  { y: -0.08, w: 0.088, d: 0.09, z: 0.005 },
  { y: -0.2, w: 0.078, d: 0.08, z: 0.01 },
  { y: -0.31, w: 0.064, d: 0.066, z: 0.005 },
  { y: -0.39, w: 0.056, d: 0.058 },
  { y: -0.42, w: 0.035, d: 0.035 },
  { y: -0.432, w: 0.002, d: 0.002 },
]);

const SHIN = smooth([
  { y: 0.042, w: 0.002, d: 0.002 },
  { y: 0.035, w: 0.045, d: 0.045 },
  { y: 0.0, w: 0.058, d: 0.06 },
  { y: -0.08, w: 0.058, d: 0.066, z: -0.012 },
  { y: -0.17, w: 0.053, d: 0.06, z: -0.012 },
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
  shoulderX: 0.215,
  shoulderY: 0.42, // above the waist
  upperArm: 0.29, // shoulder -> elbow
  forearm: 0.26, // elbow -> wrist
  palmY: -0.047, // wrist -> palm center
  neckY: 0.47, // above the waist
  headY: 0.22, // neck joint -> head center
};

// ------------------------------------------------------------------ parts
function part(geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0) {
  if (!geo.attributes.wear) geo.setAttribute('wear', new THREE.BufferAttribute(new Float32Array(geo.attributes.position.count), 1));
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
  const geo = plate(slice(secs, y0, y1), { a0, a1, off, t }).translate(-hinge.x, -hinge.y, -hinge.z);
  pivot.add(part(geo, mat));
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

export function buildPelvis(M: HeroMaterials): THREE.Group {
  const g = new THREE.Group();
  g.add(part(loft(PELVIS), M.under));
  g.add(part(plate(slice(PELVIS, -0.045, 0.02), { off: 0.013 }), M.armor)); // belt
  g.add(part(plate(slice(PELVIS, -0.03, -0.018), { off: 0.016 }), M.accent)); // belt trim
  g.add(part(plate(slice(PELVIS, -0.175, -0.05), { a0: -0.55, a1: 0.55, off: 0.012 }), M.plate)); // front plate
  for (const s of [-1, 1]) {
    const [a0, a1] = s > 0 ? [0.95, 2.05] : [-2.05, -0.95];
    g.add(part(plate(slice(PELVIS, -0.15, -0.05), { a0, a1, off: 0.015 }), M.armor)); // hip plates
  }
  g.add(part(plate(slice(PELVIS, -0.165, -0.05), { a0: Math.PI - 0.85, a1: Math.PI + 0.85, off: 0.012 }), M.armor));
  g.add(part(hex(0.024, 0.012), M.glow, 0, -0.012, 0.128)); // buckle light
  return g;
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
  // chest plate: hugs the pecs and wraps under the arms
  c.add(part(plate(slice(TORSO, 0.155, 0.44), { a0: -1.35, a1: 1.35, off: 0.014 }), M.armor));
  // segmented abdomen bands (gold)
  for (let i = 0; i < 3; i++) {
    // each band overlaps the one below it, like shingles
    const y0 = -0.005 + i * 0.048;
    c.add(part(plate(slice(TORSO, y0, y0 + 0.055), { a0: -0.95 + i * 0.03, a1: 0.95 - i * 0.03, off: 0.012 + (2 - i) * 0.004 }), M.plate));
  }
  // rib plates under the arms
  for (const s of [-1, 1]) {
    const [a0, a1] = s > 0 ? [1.3, 2.1] : [-2.1, -1.3];
    c.add(part(plate(slice(TORSO, 0.02, 0.29), { a0, a1, off: 0.013 }), M.armor));
    // rib vents with light behind the slats
    const vx = s * 0.222;
    c.add(part(rbox(0.006, 0.1, 0.07, 0.002), M.pulse, vx, 0.205, 0.01));
    for (let i = 0; i < 3; i++) c.add(part(rbox(0.014, 0.016, 0.085, 0.005), M.under, vx + s * 0.004, 0.24 - i * 0.035, 0.01));
  }
  // back plate with a gold spine ridge
  c.add(part(plate(slice(TORSO, 0.04, 0.44), { a0: Math.PI - 1.0, a1: Math.PI + 1.0, off: 0.014 }), M.armor));
  c.add(part(plate(slice(TORSO, 0.06, 0.42), { a0: Math.PI - 0.1, a1: Math.PI + 0.1, off: 0.021 }), M.plate));
  // collar ring
  c.add(part(plate(slice(TORSO, 0.43, 0.485), { off: 0.011 }), M.plate));

  // hex chest core with a rim, bolts, and light chevrons running down to the abs
  c.add(part(hex(0.06, 0.02), M.plate, 0, 0.3, 0.152));
  const core = part(hex(0.044, 0.02), M.glow, 0, 0.3, 0.16);
  c.add(core);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    c.add(part(new THREE.SphereGeometry(0.0065, 6, 4), M.armor, Math.cos(a) * 0.053, 0.3 + Math.sin(a) * 0.053, 0.163));
  }
  for (const s of [-1, 1]) {
    const strip = part(rbox(0.1, 0.014, 0.014, 0.006), M.pulse, s * 0.075, 0.215, 0.148);
    strip.rotation.set(0, s * 0.35, s * 0.62);
    c.add(strip);
  }

  // backpack flight unit
  g.add(part(rbox(0.26, 0.28, 0.08, 0.03, 0.9), M.armor, 0, 0.29, -0.165));
  g.add(part(rbox(0.16, 0.18, 0.015, 0.006), M.plate, 0, 0.31, -0.207));
  for (let i = 0; i < 4; i++) g.add(part(rbox(0.06, 0.011, 0.014, 0.004), M.under, 0, 0.38 - i * 0.03, -0.216));
  for (const s of [-1, 1]) {
    g.add(part(new THREE.CylinderGeometry(0.038, 0.048, 0.22, 16), M.under, s * 0.088, 0.22, -0.215));
    g.add(part(new THREE.TorusGeometry(0.044, 0.007, 6, 18).rotateX(Math.PI / 2), M.accent, s * 0.088, 0.27, -0.215));
    g.add(part(new THREE.CylinderGeometry(0.05, 0.042, 0.026, 16), M.heat, s * 0.088, 0.1, -0.215));
    g.add(part(new THREE.CylinderGeometry(0.034, 0.034, 0.01, 16), M.glow, s * 0.088, 0.085, -0.215));
  }
  const fins: THREE.Group[] = [];
  for (const s of [-1, 1]) {
    const pivot = new THREE.Group();
    pivot.position.set(s * 0.11, 0.41, -0.19);
    const fin = part(rbox(0.022, 0.24, 0.1, 0.009, 0.5), M.plate, 0, -0.11, -0.02);
    fin.add(part(rbox(0.024, 0.15, 0.018, 0.005), M.accent, 0, -0.01, -0.045));
    pivot.add(fin);
    g.add(pivot);
    fins.push(pivot);
  }
  const airbrakes: Flap[] = [];
  for (const s of [-1, 1]) {
    const [a0, a1] = s > 0 ? [Math.PI - 1.2, Math.PI - 0.55] : [Math.PI + 0.55, Math.PI + 1.2];
    airbrakes.push(hingedFlap(g, TORSO, 0.17, 0.39, a0, a1, 0.024, M.armor, 1.0, M.plate));
  }
  return { group: g, chest: c, fins, chestCore: core, airbrakes };
}

export function buildNeck(M: HeroMaterials): THREE.Group {
  const g = new THREE.Group();
  g.add(part(loft(NECK), M.under));
  // segmented neck rings
  g.add(part(plate(slice(NECK, 0.02, 0.05), { off: 0.006 }), M.armor));
  g.add(part(plate(slice(NECK, 0.065, 0.095), { off: 0.005 }), M.armor));
  return g;
}

export function buildHead(M: HeroMaterials): THREE.Group {
  const g = new THREE.Group();
  g.add(part(loft(HEAD), M.armor)); // helmet shell
  // faceplate (gold), narrowing to the chin, with a raised brow and a wrap-around visor band
  g.add(part(plate(slice(HEAD, -0.128, 0.064), { a0: -1.05, a1: 1.05, off: 0.006 }), M.plate));
  g.add(part(plate(slice(HEAD, 0.05, 0.066), { a0: -1.0, a1: 1.0, off: 0.012 }), M.armor));
  g.add(part(plate(slice(HEAD, 0.021, 0.045), { a0: -0.98, a1: 0.98, off: 0.011 }), M.visor));
  // crest running from the brow over the top to the back
  g.add(part(plate(slice(HEAD, -0.06, 0.15), { a0: Math.PI - 0.13, a1: Math.PI + 0.13, off: 0.008 }), M.plate));
  // chin vents
  for (let i = 0; i < 3; i++) g.add(part(rbox(0.05 - i * 0.01, 0.006, 0.01, 0.003), M.under, 0, -0.085 - i * 0.014, 0.118 - i * 0.008));
  // ear pieces
  for (const s of [-1, 1]) {
    g.add(part(new THREE.CylinderGeometry(0.034, 0.038, 0.014, 18).rotateZ(Math.PI / 2), M.plate, s * 0.1, 0.0, -0.005));
    g.add(part(new THREE.CylinderGeometry(0.014, 0.014, 0.016, 12).rotateZ(Math.PI / 2), M.glow, s * 0.104, 0.0, -0.005));
  }
  return g;
}

export function buildUpperArm(M: HeroMaterials, side: number): THREE.Group {
  const g = new THREE.Group();
  const secs = sided(UPPER_ARM, side);
  g.add(part(loft(secs), M.under));
  // shoulder guard: a cap and two overlapping lames, like segmented plate armor
  g.add(part(plate(slice(secs, -0.035, 0.065), { off: 0.014 }), M.armor));
  g.add(part(plate(slice(secs, -0.08, -0.025), { off: 0.021 }), M.armor));
  g.add(part(plate(slice(secs, -0.125, -0.07), { off: 0.028 }), M.armor));
  g.add(part(plate(slice(secs, -0.128, -0.113), { off: 0.036, t: 0.004 }), M.plate)); // gold edge
  g.add(part(plate(slice(secs, -0.235, -0.135), { off: 0.011 }), M.armor)); // bicep band
  g.add(part(plate(slice(secs, -0.305, -0.245), { a0: Math.PI - 0.95, a1: Math.PI + 0.95, off: 0.011 }), M.plate)); // elbow guard
  return g;
}

export function buildForearm(M: HeroMaterials, side: number): THREE.Group {
  const g = new THREE.Group();
  g.add(part(loft(FOREARM), M.under));
  g.add(part(plate(slice(FOREARM, -0.21, -0.015), { off: 0.013 }), M.plate)); // gauntlet
  g.add(part(plate(slice(FOREARM, -0.255, -0.205), { off: 0.012 }), M.armor)); // wrist cuff
  g.add(part(plate(slice(FOREARM, -0.03, 0.005), { off: 0.012 }), M.armor)); // elbow cuff
  // light strip and a small housing on the outside of the forearm
  g.add(part(rbox(0.008, 0.12, 0.016, 0.004), M.pulse, side * 0.072, -0.1, 0));
  g.add(part(rbox(0.024, 0.07, 0.05, 0.01), M.armor, side * 0.064, -0.1, -0.03));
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
  g.add(part(loft(palmSecs), M.armor));
  g.add(part(rbox(0.008, 0.05, 0.08, 0.004), M.plate, side * 0.023, -0.048, 0)); // back-of-hand plate
  // palm emitter (faces -side X)
  const emitter = new THREE.Group();
  emitter.position.set(-side * 0.023, RIG.palmY, 0);
  emitter.add(part(new THREE.TorusGeometry(0.022, 0.005, 8, 20).rotateY(Math.PI / 2), M.heat));
  emitter.add(part(new THREE.CylinderGeometry(0.018, 0.018, 0.006, 18).rotateZ(Math.PI / 2), M.glow));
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
      j.add(part(new THREE.CapsuleGeometry(r * (1 - k * 0.06), len - r, 3, 8).translate(0, -len / 2, 0), k === 0 ? M.armor : M.armor));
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
  t0.add(part(new THREE.CapsuleGeometry(0.0115, 0.022, 3, 8).translate(0, -0.017, 0), M.armor));
  const t1 = new THREE.Group();
  t1.position.y = -0.034;
  t0.add(t1);
  t1.add(part(new THREE.CapsuleGeometry(0.0105, 0.016, 3, 8).translate(0, -0.013, 0), M.armor));
  thumb.push(t0, t1);
  fingers.push(thumb);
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
  g.add(part(rbox(0.012, 0.08, 0.006, 0.003), M.pulse, 0, -0.15, 0.104)); // light strip
  for (let i = 0; i < 3; i++) g.add(part(rbox(0.01, 0.012, 0.07, 0.004), M.under, side * 0.095, -0.24 - i * 0.026, 0));
  // air brake over the hamstring plate
  const airbrake = hingedFlap(g, THIGH, -0.28, -0.1, Math.PI - 0.55, Math.PI + 0.55, 0.022, M.armor, 0.85, M.plate);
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
  g.add(part(plate(slice(SHIN, -0.33, -0.015), { a0: -1.35, a1: 1.35, off: 0.013 }), M.plate)); // shin guard
  g.add(part(plate(slice(SHIN, -0.3, -0.04), { a0: Math.PI - 1.55, a1: Math.PI + 1.55, off: 0.013 }), M.armor)); // calf
  g.add(part(plate(slice(SHIN, -0.372, -0.31), { off: 0.014 }), M.armor)); // ankle cuff
  const flap = new THREE.Group();
  flap.position.set(0, -0.07, -0.088);
  const f = part(rbox(0.07, 0.15, 0.014, 0.006, 0.8), M.armor, 0, -0.075, -0.004);
  f.add(part(rbox(0.03, 0.09, 0.004, 0.002), M.pulse, 0, 0, -0.008));
  flap.add(f);
  g.add(flap);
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
  g.add(part(toForward(loft(BOOT)), M.armor));
  g.add(part(toForward(plate(slice(BOOT, 0.095, 0.17), { off: 0.006 })), M.plate)); // toe cap
  g.add(part(toForward(plate(slice(BOOT, -0.07, -0.035), { off: 0.006 })), M.plate)); // heel cap
  g.add(part(rbox(0.09, 0.012, 0.22, 0.005), M.under, 0, -0.085, 0.045)); // sole
  g.add(part(new THREE.TorusGeometry(0.03, 0.007, 8, 20).rotateX(Math.PI / 2), M.heat, 0, -0.092, 0.01));
  g.add(part(new THREE.CylinderGeometry(0.025, 0.025, 0.008, 18), M.glow, 0, -0.093, 0.01));
  const sole = new THREE.Object3D();
  sole.position.set(0, -0.094, 0.01);
  g.add(sole);
  return { group: g, sole };
}

/**
 * A small sky to reflect in the armor: blue above, bright haze at the horizon,
 * dark city-colored ground below, and the sun. Prefiltered for PBR reflections.
 */
export function makeSkyEnvironment(renderer: THREE.WebGLRenderer, sunDir: THREE.Vector3): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = new THREE.Scene();
  const geo = new THREE.SphereGeometry(10, 48, 24);
  const cols: number[] = [];
  const zenith = new THREE.Color(0x4f86c6);
  const horizon = new THREE.Color(0xe4eef6);
  const ground = new THREE.Color(0x3b3833);
  const groundHaze = new THREE.Color(0x8d8a84);
  const c = new THREE.Color();
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const t = pos.getY(i) / 10;
    if (t >= 0) c.copy(horizon).lerp(zenith, Math.pow(t, 0.5));
    else c.copy(groundHaze).lerp(ground, Math.pow(-t, 0.4));
    cols.push(c.r, c.g, c.b);
  }
  geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  env.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide })));
  const sun = new THREE.Mesh(new THREE.SphereGeometry(0.7, 16, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(30, 27, 22) }));
  sun.position.copy(sunDir).multiplyScalar(9);
  env.add(sun);
  const tex = pmrem.fromScene(env, 0.01).texture;
  pmrem.dispose();
  return tex;
}
