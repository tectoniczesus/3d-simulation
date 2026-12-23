import { billGeometry, bladeGeometry, bladeHeight } from '../style/Dressing';
import { BUS_DIMS, busGeometry, paintedCar, TRUCK_DIMS, truckGeometry, wheelsOf } from '../world/Cars';
import { box, CAR_DIMS, lampGeometry, MATTE, merge, METAL, part, signalGeometry, tankGeometry } from '../world/Props';
import { fracture, type FractureModel, type Seed } from './Fracture';

/**
 * What can be smashed: vehicles 0..6 (types as in Traffic.ts), traffic lights, street lamps,
 * water tanks, billboards (5 pictures) and hanging signs (5 words).
 */
export const SIGNAL = 7;
export const LAMP_POST = 8;
export const TANK = 9;
export const BILL = 10;
export const BLADE = 15;
export const KINDS = 20;
/** thin things bolted to the ground */
export const isPole = (kind: number) => kind === SIGNAL || kind === LAMP_POST;
const BUS = 5;
const TRUCK = 6;

/** pieces with this id stay bolted to the ground (the foot of a pole) */
export const FOOT = 0;

const cache: (FractureModel | undefined)[] = [];

/** The model of a kind of thing, already cut into pieces (made once, then kept). */
export function modelOf(kind: number): FractureModel {
  return (cache[kind] ??= make(kind));
}

function make(kind: number) {
  if (kind === SIGNAL) return signalModel();
  if (kind === LAMP_POST) return lampModel();
  if (kind === TANK) return tankModel();
  if (kind >= BLADE) return bladeModel(kind - BLADE);
  if (kind >= BILL) return billModel(kind - BILL);
  return vehicleModel(kind);
}

/** Makes the next model that isn't ready yet; false when all are. */
export function prepareNext() {
  for (let k = 0; k < KINDS; k++)
    if (!cache[k]) {
      modelOf(k);
      return true;
    }
  return false;
}

/** a wheel comes off whole */
function wheelSeeds(type: number, mass: number): Seed[] {
  const w = wheelsOf(type);
  const out: Seed[] = [];
  for (const s of [-1, 1])
    for (const z of w.z)
      out.push({
        at: [s * w.x, w.r, z],
        mass,
        tough: 1.25,
        whole: (x, y, zz) => Math.abs(s * x - w.x) < w.w / 2 + 0.03 && Math.hypot(y - w.r, zz - z) < w.r + 0.01,
      });
  return out;
}

function vehicleModel(type: number): FractureModel {
  const iron = 0x33363d;
  const seat = 0x4a3a44;
  if (type === BUS) {
    const { L, W, H } = BUS_DIMS;
    const guts = [part(box(W - 0.25, 0.12, L - 0.5, 0, 0.5, 0), iron, MATTE), part(box(1.4, 0.7, 1.2, 0, 0.95, -L / 2 + 0.9), iron, METAL)];
    for (let z = -3.6; z < 4; z += 1.2) for (const s of [-1, 1]) guts.push(part(box(0.85, 0.75, 0.12, s * 0.7, 1.05, z), seat, MATTE), part(box(0.85, 0.1, 0.45, s * 0.7, 0.8, z + 0.25), seat, MATTE));
    const seeds: Seed[] = [];
    for (const z of [-4.6, -2.8, -0.9, 0.9, 2.8, 4.6]) for (const s of [-1, 1]) seeds.push({ at: [s * 1.2, 0.9 + z * 0.02, z], mass: 170, tough: 1.1 }, { at: [s * 1.15, 2.1, z + 0.25 * s], mass: 90 });
    for (const z of [-3.7, 0.2, 3.9]) seeds.push({ at: [0.1, H + 0.1, z], mass: 220 });
    for (const z of [-2.9, 2.9]) seeds.push({ at: [0, 0.3, z], mass: 2300, tough: 2.2 });
    return fracture(merge([busGeometry(false), ...guts]), [...seeds, ...wheelSeeds(type, 90)], 0.8, 0.035);
  }
  if (type === TRUCK) {
    const { L, W, H } = TRUCK_DIMS;
    const card = 0xb98a5a;
    const crates: [number, number, number, number][] = [[-0.5, 1.5, -2.6, 0.85], [0.52, 1.45, -1.7, 0.78], [-0.45, 1.5, -0.6, 0.85], [0.4, 1.4, 0.3, 0.7], [0.45, 2.2, -1.75, 0.6]];
    const guts = [part(box(W - 0.3, 0.14, L - 0.6, 0, 0.72, 0), iron, METAL), part(box(1, 0.7, 1.1, 0, 0.95, L / 2 - 0.9), iron, METAL)];
    for (const [x, y, z, s] of crates) guts.push(part(box(s, s, s, x, y, z), card, MATTE));
    const seeds: Seed[] = [
      { at: [0, 0.9, L / 2], mass: 110 },
      { at: [0, 2.3, L / 2 - 0.6], mass: 70 },
      { at: [-1, 1.4, L / 2 - 1.2], mass: 60 },
      { at: [1, 1.4, L / 2 - 1.2], mass: 60 },
      { at: [-0.6, 2, -L / 2 - 0.2], mass: 60 },
      { at: [0.6, 2, -L / 2 - 0.2], mass: 60 },
      { at: [0, 0.6, 1.9], mass: 1700, tough: 2 },
      { at: [0, 0.6, -1.9], mass: 1500, tough: 2.2 },
    ];
    for (const z of [-2.3, 0.3]) {
      for (const s of [-1, 1]) seeds.push({ at: [s * 1.25, 1.9, z + s * 0.2], mass: 120 });
      seeds.push({ at: [0.15, H + 0.25, z + 0.1], mass: 130 });
    }
    for (const [x, y, z, s] of crates)
      seeds.push({ at: [x, y, z], mass: 35, whole: (a, b, c) => Math.max(Math.abs(a - x), Math.abs(b - y), Math.abs(c - z)) < s / 2 + 0.01 });
    return fracture(merge([truckGeometry(false), ...guts]), [...seeds, ...wheelSeeds(type, 80)], 0.8, 0.035);
  }
  const { L, W, H } = CAR_DIMS[type];
  const van = type === 3;
  const guts = [
    part(box(W - 0.3, 0.08, L - 0.5, 0, 0.3, 0), iron, MATTE),
    part(box(0.75, 0.42, 0.7, 0, 0.52, L / 2 - 0.85), iron, METAL), // engine
    part(box(W - 0.3, 0.07, 0.07, 0, wheelsOf(type).r, wheelsOf(type).z[0]), iron, METAL),
    part(box(W - 0.3, 0.07, 0.07, 0, wheelsOf(type).r, wheelsOf(type).z[1]), iron, METAL),
  ];
  for (const z of van ? [1.0] : [0.15, -0.8]) for (const s of [-1, 1]) guts.push(part(box(0.5, 0.55, 0.12, s * 0.38, 0.78, z), seat, MATTE), part(box(0.5, 0.12, 0.45, s * 0.38, 0.52, z + 0.25), seat, MATTE));
  const k = van ? 1.35 : 1;
  const seeds: Seed[] = [
    { at: [0.05, H * 0.62, L * 0.34], mass: 32 }, // bonnet
    { at: [-0.62, 0.5, L * 0.5], mass: 26 }, // front corners
    { at: [0.66, 0.52, L * 0.49], mass: 26 },
    { at: [0.1, H + 0.1, van ? 0.9 : 0.05], mass: 34 * k }, // roof, front and back
    { at: [-0.1, H + 0.1, -L * 0.24], mass: 30 * k },
    { at: [0, H * 0.7, -L * 0.42], mass: 34 * k }, // boot
    { at: [-0.64, 0.5, -L * 0.51], mass: 24 }, // back corners
    { at: [0.6, 0.48, -L * 0.5], mass: 24 },
    { at: [-W / 2 - 0.05, 0.75, L * 0.1], mass: 36 }, // doors
    { at: [W / 2 + 0.05, 0.72, L * 0.09], mass: 36 },
    { at: [-W / 2 - 0.05, 0.72, -L * 0.17], mass: 34 * k },
    { at: [W / 2 + 0.05, 0.76, -L * 0.16], mass: 34 * k },
    { at: [0, 0.22, L * 0.22], mass: 430, tough: 1.9 }, // floor and engine
    { at: [0, 0.22, -L * 0.2], mass: 330 * k, tough: 2 },
  ];
  return fracture(merge([paintedCar(type, false), ...guts]), [...seeds, ...wheelSeeds(type, 22)], 0.42, 0.025);
}

function signalModel(): FractureModel {
  const HEAD = 9;
  const pole = (y: number, mass: number): Seed => ({ at: [0, y, 0], mass });
  const m = fracture(
    signalGeometry(),
    [
      { at: [0, 0.12, 0], mass: 40 },
      pole(0.98, 30),
      pole(2.3, 28),
      pole(3.8, 26),
      pole(5.2, 22),
      { at: [1.9, 5.4, 0], mass: 12 },
      { at: [3.5, 5.5, 0], mass: 10 },
      { at: [5.3, 5.4, 0], mass: 8 },
      { at: [4.9, 4.78, 0], mass: 20, whole: (x, y) => x > 4.45 && x < 5.35 && y < 5.42 },
      { at: [0, 3, 0.24], mass: 20, whole: (x, y, z) => Math.abs(x) < 0.4 && y > 2.32 && y < 3.7 && z > 0.045 },
    ],
    0,
    0.03,
  );
  if (!m.joints.some((j) => j.includes(HEAD))) m.joints.push([2, HEAD]); // bolted to the pole
  return m;
}

/** Four legs, a floor, and a barrel that bursts into staves. */
function tankModel(): FractureModel {
  const seeds: Seed[] = [];
  for (const x of [-1.3, 1.3]) for (const z of [-1.3, 1.3]) seeds.push({ at: [x, 1.2, z], mass: 45 });
  seeds.push({ at: [0, 3.0, 0], mass: 160, tough: 1.3 });
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2;
    // (cut at uneven heights, or it would break like a cake)
    const y = 4.6 + (i % 3) * 0.35;
    seeds.push({ at: [Math.sin(a) * 2, y - 0.9, Math.cos(a) * 2], mass: 42 }, { at: [Math.sin(a + 0.3) * 2, y + 0.75, Math.cos(a + 0.3) * 2], mass: 38 });
  }
  for (const [x, z] of [[-0.8, -0.5], [0.9, -0.3], [0, 0.9]]) seeds.push({ at: [x, 7.1, z], mass: 45 });
  return fracture(tankGeometry(), seeds, 0, 0.09);
}

function billModel(v: number): FractureModel {
  const seeds: Seed[] = [];
  for (let i = 0; i < 6; i++) for (let k = 0; k < 3; k++) seeds.push({ at: [-4.4 + i * 1.76 + (k % 2 ? 0.45 : -0.25), 2.9 + k * 1.8 + (i % 2 ? 0.3 : -0.2), 0.05], mass: 36 });
  for (const x of [-4, 0, 4]) seeds.push({ at: [x, 0.9, -0.5], mass: 50, tough: 1.4 });
  return fracture(billGeometry(v, false), seeds, 0, 0.03);
}

function bladeModel(v: number): FractureModel {
  const h = bladeHeight(v);
  const n = Math.round(h / 1.05);
  const seeds: Seed[] = [];
  for (let i = 0; i < n; i++) seeds.push({ at: [0, ((i + 0.5) / n) * h, i % 2 ? 0.95 : 1.4], mass: 22 });
  return fracture(bladeGeometry(v), seeds, 0, 0.03);
}

function lampModel(): FractureModel {
  return fracture(
    lampGeometry(),
    [
      { at: [0, 0.25, 0], mass: 35 },
      { at: [0, 1.15, 0], mass: 24 },
      { at: [0, 2.6, 0], mass: 22 },
      { at: [0, 4.3, 0], mass: 20 },
      { at: [0, 6, 0], mass: 16 },
      { at: [1.2, 6.95, 0], mass: 9 },
      { at: [1.75, 6.7, 0], mass: 14, whole: (x) => x > 1.38 },
    ],
    0,
    0.02,
  );
}
