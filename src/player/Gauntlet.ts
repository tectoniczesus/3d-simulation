import * as THREE from 'three';
import { part, rbox, type HeroMaterials } from './HeroModel';

/**
 * The weapons folded away in the forearms. In elbow space: the arm runs down -Y, +Z is on
 * top when the arm points at something. Each weapon sits in a group turned round the arm so
 * that its own +Z is straight out of it; Handling.ts moves the parts.
 */
export interface GauntletHandles {
  /** twin cannon: the whole gun rises out of the arm (position.z)... */
  gun: THREE.Group;
  /** ...its barrels slide forward and turn, its slide kicks back */
  barrels: THREE.Group;
  slide: THREE.Group;
  /** where rounds come out */
  muzzle: THREE.Object3D;
  /** his right arm (side -1): claws that flip forward round the hand and shape the beam */
  claws: THREE.Group[];
  /** his right arm: the shock launcher rises on its sledge, and the tube runs back on it */
  sledge: THREE.Group | null;
  tube: THREE.Group | null;
  mouth: THREE.Object3D | null;
}

export function buildGauntlet(M: HeroMaterials, side: number, parent: THREE.Object3D): GauntletHandles {
  const turned = (a: number) => {
    const g = new THREE.Group();
    g.rotation.y = a;
    parent.add(g);
    return g;
  };
  const spot = (o: THREE.Object3D, y: number, z = 0) => {
    const p = new THREE.Object3D();
    p.position.set(0, y, z);
    o.add(p);
    return p;
  };
  const tube = (r0: number, r1: number, len: number, n = 14) => new THREE.CylinderGeometry(r0, r1, len, n);

  // --- cannon, one on each arm: a flat receiver with a red lid, and three turning barrels
  const gun = new THREE.Group();
  turned(side * 0.42).add(gun);
  gun.add(part(rbox(0.054, 0.15, 0.046, 0.008), M.under, 0, -0.105, 0.002));
  gun.add(part(rbox(0.062, 0.078, 0.015, 0.005), M.armor, 0, -0.072, 0.027));
  for (const s of [-1, 1]) {
    gun.add(part(rbox(0.007, 0.11, 0.024, 0.002), M.accent, s * 0.029, -0.108, 0.003));
    for (const y of [-0.06, -0.078, -0.096]) gun.add(part(new THREE.BoxGeometry(0.003, 0.007, 0.015), M.groove, s * 0.033, y, 0.004));
  }
  const slide = new THREE.Group();
  gun.add(slide);
  slide.add(part(rbox(0.04, 0.06, 0.02, 0.005), M.plate, 0, -0.152, 0.028));
  slide.add(part(rbox(0.047, 0.009, 0.023, 0.002), M.accent, 0, -0.128, 0.028));
  const barrels = new THREE.Group();
  gun.add(barrels);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    barrels.add(part(tube(0.0088, 0.0088, 0.18, 10), M.barrel, Math.sin(a) * 0.0152, -0.222, Math.cos(a) * 0.0152));
  }
  for (const y of [-0.202, -0.292]) barrels.add(part(tube(0.0265, 0.0265, 0.014, 9), M.accent, 0, y, 0));
  const muzzle = spot(gun, -0.33);

  const out: GauntletHandles = { gun, barrels, slide, muzzle, claws: [], sledge: null, tube: null, mouth: null };
  if (side > 0) return out;

  // --- beam: three claws round the wrist, one under it and two beside the fingers
  for (const a of [Math.PI, 1.12, -1.12]) {
    const claw = new THREE.Group();
    claw.position.y = -0.214;
    turned(a).add(claw);
    claw.add(part(tube(0.0095, 0.0095, 0.024, 12).rotateZ(Math.PI / 2), M.accent));
    claw.add(part(rbox(0.017, 0.074, 0.013, 0.004), M.barrel, 0, -0.04, 0));
    claw.add(part(rbox(0.014, 0.05, 0.01, 0.003, 0.55).rotateX(0.42), M.accent, 0, -0.094, -0.008));
    claw.add(part(rbox(0.006, 0.066, 0.004, 0.001), M.glow, 0, -0.045, -0.008));
    out.claws.push(claw);
  }

  // --- shock grenades: a short fat tube that runs back on its sledge
  const sledge = (out.sledge = new THREE.Group());
  turned(0.5).add(sledge);
  sledge.add(part(rbox(0.04, 0.14, 0.016, 0.004), M.under, 0, -0.112, -0.012));
  sledge.add(part(rbox(0.05, 0.02, 0.028, 0.004), M.accent, 0, -0.05, -0.004));
  const t = (out.tube = new THREE.Group());
  sledge.add(t);
  t.add(part(tube(0.0255, 0.0255, 0.17, 18), M.under, 0, -0.142, 0.02));
  t.add(part(tube(0.031, 0.031, 0.05, 8), M.armor, 0, -0.092, 0.02));
  t.add(part(tube(0.0305, 0.0305, 0.03, 18), M.accent, 0, -0.214, 0.02));
  t.add(part(new THREE.TorusGeometry(0.0255, 0.0035, 6, 20).rotateX(Math.PI / 2), M.glow, 0, -0.23, 0.02));
  t.add(part(tube(0.0205, 0.0205, 0.003), M.groove, 0, -0.2305, 0.02));
  out.mouth = spot(t, -0.245, 0.02);
  return out;
}
