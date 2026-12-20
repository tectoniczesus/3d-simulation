import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { makeArmorTextures } from './ArmorTextures';

/**
 * Geometry and materials for the armored hero (our own suit design in a hot-rod
 * scheme: candy-red shell, gold plates, white-blue lights). Every body part is built by a
 * function so the same parts can be used both for the animated body and for the ragdoll.
 *
 * Body space: +Y head, +Z chest/facing, +X right; origin at the body center.
 * Limb parts hang down their local -Y from their joint.
 */

/** Joint layout (shared with the animated rig in PlayerVisual). */
export const RIG = {
  shoulderX: 0.36,
  shoulderY: 0.45,
  upperArm: 0.31, // shoulder -> elbow
  forearm: 0.39, // elbow -> palm thruster
  hipX: 0.13,
  hipY: -0.11,
  thigh: 0.4, // hip -> knee
  shin: 0.46, // knee -> sole thruster
  headY: 0.72,
};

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
    // dark gunmetal undersuit and joints
    under: new THREE.MeshPhysicalMaterial({ color: 0x24262b, metalness: 0.8, roughness: 0.42, sheen: 0.3, sheenColor: 0x7a6a60 }),
    // main shell: deep candy-apple red with a glossy lacquer coat
    armor: new THREE.MeshPhysicalMaterial({
      color: 0x8f0d12,
      metalness: 0.7,
      roughness: 0.26,
      clearcoat: 1,
      clearcoatRoughness: 0.04,
    }),
    // plates: polished gold
    plate: new THREE.MeshPhysicalMaterial({
      color: 0xe2ad45,
      metalness: 1,
      roughness: 0.22,
      clearcoat: 0.5,
      clearcoatRoughness: 0.1,
    }),
    // trim stripes: darker brushed gold
    accent: new THREE.MeshPhysicalMaterial({
      color: 0xb07a26,
      metalness: 1,
      roughness: 0.34,
      clearcoat: 0.3,
      clearcoatRoughness: 0.2,
    }),
    // lights: white-hot with a pale blue edge
    glow: new THREE.MeshStandardMaterial({ color: 0xeefcff, emissive: 0xa9ecff, emissiveIntensity: 2 }),
    visor: new THREE.MeshStandardMaterial({ color: 0xf2fdff, emissive: 0xbff3ff, emissiveIntensity: 2.6 }),
    pulse: new THREE.MeshStandardMaterial({ color: 0xeefcff, emissive: 0xa9ecff, emissiveIntensity: 2 }),
    heat: new THREE.MeshPhysicalMaterial({
      color: 0x3a3634,
      metalness: 1,
      roughness: 0.35,
      emissive: 0xff5a14,
      emissiveIntensity: 0,
    }),
  };

  // surface detail: engraved panels and rivets on the red shell, broad polished
  // plates on the gold, hex weave on the undersuit
  const T = makeArmorTextures();
  if (T) {
    M.armor.normalMap = T.panelNormal;
    M.armor.normalScale.set(0.7, 0.7);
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
  return M;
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

function mesh(geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.rotation.set(rx, ry, rz);
  m.castShadow = true;
  return m;
}

/** Flat hexagon facing +Z. */
function hex(r: number, depth: number) {
  const g = new THREE.CylinderGeometry(r, r, depth, 6);
  g.rotateX(Math.PI / 2);
  g.rotateZ(Math.PI / 6);
  return g;
}

// ------------------------------------------------------------------ body parts
export interface TorsoHandles {
  group: THREE.Group;
  /** back fins, pivoting outward when boosting: [left, right] */
  fins: THREE.Group[];
  chestCore: THREE.Object3D;
}

export function buildTorso(M: HeroMaterials): TorsoHandles {
  const g = new THREE.Group();
  // undersuit core fills the gaps between plates
  g.add(mesh(new THREE.CapsuleGeometry(0.17, 0.42, 6, 14), M.under, 0, 0.13, 0));

  // chest shell, tapering to the waist
  g.add(mesh(rbox(0.52, 0.36, 0.3, 0.09, 0.84), M.armor, 0, 0.34, 0));
  // pectoral plates, angled like a V
  g.add(mesh(rbox(0.21, 0.16, 0.05, 0.025), M.plate, -0.115, 0.39, 0.15, 0.08, -0.2, 0.08));
  g.add(mesh(rbox(0.21, 0.16, 0.05, 0.025), M.plate, 0.115, 0.39, 0.15, 0.08, 0.2, -0.08));
  // collar
  g.add(mesh(rbox(0.3, 0.06, 0.22, 0.03), M.accent, 0, 0.52, -0.01));

  // hex chest core with an armored rim and two light chevrons running down from it
  g.add(mesh(hex(0.072, 0.03), M.armor, 0, 0.29, 0.152));
  const core = mesh(hex(0.052, 0.03), M.glow, 0, 0.29, 0.162);
  g.add(core);
  g.add(mesh(rbox(0.12, 0.02, 0.02, 0.008), M.pulse, -0.1, 0.235, 0.15, 0, 0, -0.62));
  g.add(mesh(rbox(0.12, 0.02, 0.02, 0.008), M.pulse, 0.1, 0.235, 0.15, 0, 0, 0.62));
  // ring of tiny bolts around the core
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    g.add(mesh(new THREE.SphereGeometry(0.008, 6, 4), M.plate, Math.cos(a) * 0.064, 0.29 + Math.sin(a) * 0.064, 0.17));
  }

  // side vents on the ribs: dark slats with light behind them
  for (const sd of [-1, 1]) {
    g.add(mesh(rbox(0.03, 0.14, 0.12, 0.01), M.under, sd * 0.245, 0.31, 0.04));
    for (let i = 0; i < 3; i++) g.add(mesh(rbox(0.012, 0.022, 0.1, 0.005), M.armor, sd * 0.262, 0.36 - i * 0.045, 0.04, 0, 0, sd * 0.4));
    g.add(mesh(rbox(0.006, 0.11, 0.08, 0.002), M.pulse, sd * 0.258, 0.315, 0.04));
  }
  // rivets along the collar
  const rivet = new THREE.SphereGeometry(0.011, 8, 6);
  for (let i = -2; i <= 2; i++) g.add(mesh(rivet, M.plate, i * 0.055, 0.495, 0.115));

  // segmented abdomen plates
  for (let i = 0; i < 3; i++) {
    const w = 0.3 - i * 0.02;
    g.add(mesh(rbox(w, 0.07, 0.24 - i * 0.01, 0.03), i === 1 ? M.plate : M.armor, 0, 0.11 - i * 0.075, 0.015));
  }
  // belt with a teal band and a small glowing buckle
  g.add(mesh(rbox(0.38, 0.08, 0.27, 0.035), M.armor, 0, -0.1, 0));
  g.add(mesh(rbox(0.385, 0.02, 0.275, 0.008), M.accent, 0, -0.085, 0));
  g.add(mesh(hex(0.028, 0.02), M.glow, 0, -0.1, 0.138));
  // hip guards
  g.add(mesh(rbox(0.08, 0.15, 0.2, 0.03, 0.8), M.plate, -0.2, -0.16, 0));
  g.add(mesh(rbox(0.08, 0.15, 0.2, 0.03, 0.8), M.plate, 0.2, -0.16, 0));

  // backpack: flight unit with two thruster pods
  g.add(mesh(rbox(0.34, 0.32, 0.12, 0.04, 0.9), M.armor, 0, 0.3, -0.2));
  g.add(mesh(rbox(0.2, 0.2, 0.02, 0.008), M.plate, 0, 0.32, -0.262));
  for (const s of [-1, 1]) {
    g.add(mesh(new THREE.CylinderGeometry(0.045, 0.058, 0.24, 14), M.under, s * 0.11, 0.24, -0.29));
    g.add(mesh(new THREE.TorusGeometry(0.052, 0.008, 6, 18).rotateX(Math.PI / 2), M.accent, s * 0.11, 0.3, -0.29));
    g.add(mesh(new THREE.CylinderGeometry(0.06, 0.05, 0.03, 14), M.heat, s * 0.11, 0.125, -0.29));
    g.add(mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.012, 14), M.glow, s * 0.11, 0.108, -0.29));
  }
  // cooling slats down the spine
  for (let i = 0; i < 4; i++) g.add(mesh(rbox(0.07, 0.014, 0.02, 0.005), M.under, 0, 0.4 - i * 0.04, -0.272));
  // back fins (pivot at their root so they can fan out)
  const fins: THREE.Group[] = [];
  for (const s of [-1, 1]) {
    const pivot = new THREE.Group();
    pivot.position.set(s * 0.13, 0.42, -0.25);
    const fin = mesh(rbox(0.025, 0.26, 0.11, 0.01, 0.5), M.plate, 0, -0.12, -0.02);
    fin.add(mesh(rbox(0.028, 0.16, 0.02, 0.006), M.accent, 0, -0.01, -0.05));
    pivot.add(fin);
    g.add(pivot);
    fins.push(pivot);
  }

  // neck
  g.add(mesh(new THREE.CylinderGeometry(0.07, 0.085, 0.14, 14), M.under, 0, 0.58, 0));
  return { group: g, fins, chestCore: core };
}

export function buildHead(M: HeroMaterials): THREE.Group {
  const g = new THREE.Group();
  // helmet shell
  const shell = new THREE.SphereGeometry(0.15, 28, 20);
  shell.scale(0.92, 1.06, 1.06);
  g.add(mesh(shell, M.armor));
  // faceplate, narrowing to the jaw
  g.add(mesh(rbox(0.2, 0.21, 0.09, 0.035, 0.72), M.plate, 0, -0.025, 0.1));
  // visor: a glowing band wrapped around the front
  const band = new THREE.CylinderGeometry(0.153, 0.153, 0.032, 28, 1, true, -0.85, 1.7);
  g.add(mesh(band, M.visor, 0, 0.025, 0.012));
  // brow ridge over the visor
  g.add(mesh(rbox(0.21, 0.03, 0.06, 0.012), M.armor, 0, 0.06, 0.125, -0.25));
  // crest
  g.add(mesh(rbox(0.032, 0.07, 0.24, 0.014), M.accent, 0, 0.145, -0.02));
  // ridge plates over the top and back of the helmet
  const ridge = new THREE.SphereGeometry(0.153, 24, 12, -0.35, 0.7, 0.1, Math.PI * 0.6);
  ridge.scale(0.92, 1.06, 1.06);
  g.add(mesh(ridge, M.plate, 0, 0.004, -0.004));
  g.add(mesh(rbox(0.12, 0.04, 0.03, 0.012), M.armor, 0, -0.1, -0.13, 0.3)); // nape guard
  // chin vents
  for (let i = 0; i < 3; i++) g.add(mesh(rbox(0.06 - i * 0.01, 0.007, 0.01, 0.003), M.under, 0, -0.085 - i * 0.017, 0.142));
  // cheek vents
  for (const s of [-1, 1]) {
    g.add(mesh(rbox(0.035, 0.07, 0.06, 0.012), M.under, s * 0.115, -0.07, 0.07, 0, s * 0.4, 0));
    // ear discs
    g.add(mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.02, 16).rotateZ(Math.PI / 2), M.accent, s * 0.14, 0.0, 0));
  }
  return g;
}

/** Shoulder pauldron + upper arm, hanging from the shoulder down to the elbow. */
export function buildUpperArm(M: HeroMaterials, side: number): THREE.Group {
  const g = new THREE.Group();
  const pauldron = new THREE.SphereGeometry(0.13, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.55);
  pauldron.scale(1.05, 0.85, 1.05);
  g.add(mesh(pauldron, M.plate, side * 0.02, -0.01, 0));
  g.add(mesh(rbox(0.05, 0.03, 0.2, 0.012), M.accent, side * 0.03, 0.095, 0, 0, 0, side * -0.45));
  // second, lower layer of the shoulder guard
  const lower = new THREE.SphereGeometry(0.128, 20, 8, 0, Math.PI * 2, Math.PI * 0.42, Math.PI * 0.16);
  lower.scale(1.12, 1.0, 1.1);
  g.add(mesh(lower, M.armor, side * 0.02, -0.03, 0));
  for (const a of [-0.6, 0, 0.6]) g.add(mesh(new THREE.SphereGeometry(0.01, 6, 4), M.accent, side * (0.05 + Math.cos(a) * 0.08), 0.06, Math.sin(a) * 0.08));
  g.add(mesh(new THREE.CapsuleGeometry(0.06, 0.18, 4, 12), M.under, 0, -0.16, 0));
  g.add(mesh(rbox(0.12, 0.17, 0.12, 0.035, 0.88), M.armor, 0, -0.15, 0));
  g.add(mesh(new THREE.SphereGeometry(0.06, 14, 10), M.under, 0, -RIG.upperArm, 0)); // elbow
  return g;
}

/** Forearm gauntlet + hand, from the elbow down to the palm thruster. */
export function buildForearm(M: HeroMaterials, side: number): THREE.Group {
  const g = new THREE.Group();
  g.add(mesh(rbox(0.14, 0.27, 0.14, 0.04, 1.12), M.plate, 0, -0.15, 0));
  g.add(mesh(rbox(0.152, 0.028, 0.152, 0.012), M.accent, 0, -0.04, 0));
  g.add(mesh(rbox(0.016, 0.15, 0.022, 0.006), M.pulse, side * 0.074, -0.16, 0)); // light strip
  // outer housing with a mini emitter
  g.add(mesh(rbox(0.04, 0.12, 0.07, 0.015), M.armor, side * 0.08, -0.13, -0.035));
  g.add(mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.02, 10).rotateZ(Math.PI / 2), M.glow, side * 0.102, -0.1, -0.035));
  // top plate seam bolts
  for (const y of [-0.08, -0.22]) g.add(mesh(new THREE.SphereGeometry(0.009, 6, 4), M.armor, 0, y, 0.074));
  g.add(mesh(rbox(0.12, 0.05, 0.13, 0.02), M.armor, 0, -0.27, 0)); // wrist cuff
  g.add(mesh(rbox(0.105, 0.08, 0.11, 0.03), M.armor, 0, -0.33, 0)); // hand
  g.add(mesh(rbox(0.09, 0.05, 0.03, 0.012), M.under, 0, -0.335, 0.065)); // knuckles
  // palm emitter
  g.add(mesh(new THREE.TorusGeometry(0.042, 0.009, 8, 20).rotateX(Math.PI / 2), M.heat, 0, -0.372, 0));
  g.add(mesh(new THREE.CylinderGeometry(0.034, 0.034, 0.012, 18), M.glow, 0, -0.374, 0));
  return g;
}

export function buildThigh(M: HeroMaterials, side: number): THREE.Group {
  const g = new THREE.Group();
  g.add(mesh(new THREE.CapsuleGeometry(0.075, 0.26, 4, 12), M.under, 0, -0.2, 0));
  g.add(mesh(rbox(0.175, 0.34, 0.185, 0.05, 0.82), M.armor, 0, -0.19, 0.005));
  g.add(mesh(rbox(0.02, 0.24, 0.1, 0.008), M.accent, side * 0.087, -0.18, 0));
  g.add(mesh(rbox(0.06, 0.12, 0.012, 0.005), M.plate, 0, -0.14, 0.098));
  g.add(mesh(rbox(0.018, 0.09, 0.008, 0.004), M.pulse, 0, -0.14, 0.106));
  // outer thigh vents
  for (let i = 0; i < 3; i++) g.add(mesh(rbox(0.012, 0.014, 0.09, 0.004), M.under, side * 0.097, -0.27 - i * 0.03, 0));
  // rear hamstring plate
  g.add(mesh(rbox(0.13, 0.2, 0.03, 0.012, 0.85), M.plate, 0, -0.22, -0.095));
  g.add(mesh(new THREE.SphereGeometry(0.072, 14, 10), M.under, 0, -RIG.thigh, 0)); // knee
  return g;
}

export interface ShinHandles {
  group: THREE.Group;
  /** calf air-brake flap (pivots at its top edge) */
  flap: THREE.Group;
}

export function buildShin(M: HeroMaterials): ShinHandles {
  const g = new THREE.Group();
  g.add(mesh(rbox(0.12, 0.1, 0.05, 0.02), M.plate, 0, -0.03, 0.085, -0.25)); // knee cap
  g.add(mesh(rbox(0.15, 0.3, 0.16, 0.045, 0.82), M.plate, 0, -0.18, 0));
  g.add(mesh(rbox(0.16, 0.024, 0.17, 0.01), M.accent, 0, -0.32, 0));
  // boot
  g.add(mesh(rbox(0.16, 0.12, 0.25, 0.04), M.armor, 0, -0.395, 0.035));
  g.add(mesh(rbox(0.14, 0.055, 0.08, 0.02), M.plate, 0, -0.405, 0.15)); // toe cap
  g.add(mesh(new THREE.TorusGeometry(0.075, 0.012, 8, 22).rotateX(Math.PI / 2), M.heat, 0, -0.452, 0)); // nozzle rim
  g.add(mesh(new THREE.CylinderGeometry(0.06, 0.07, 0.02, 18), M.glow, 0, -0.455, 0)); // sole thruster ring
  // ankle pistons
  for (const sd of [-1, 1]) {
    g.add(mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.16, 8), M.plate, sd * 0.078, -0.27, -0.02));
    g.add(mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.07, 8), M.under, sd * 0.078, -0.21, -0.02));
  }
  // heel thruster housing
  g.add(mesh(rbox(0.1, 0.08, 0.06, 0.02), M.under, 0, -0.38, -0.1));
  g.add(mesh(new THREE.CylinderGeometry(0.022, 0.026, 0.02, 12).rotateX(Math.PI / 2), M.glow, 0, -0.38, -0.132));
  // calf flap
  const flap = new THREE.Group();
  flap.position.set(0, -0.07, -0.085);
  const f = mesh(rbox(0.11, 0.19, 0.022, 0.008, 0.8), M.armor, 0, -0.095, -0.004);
  f.add(mesh(rbox(0.05, 0.12, 0.006, 0.003), M.pulse, 0, 0, -0.012));
  flap.add(f);
  g.add(flap);
  return { group: g, flap };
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
