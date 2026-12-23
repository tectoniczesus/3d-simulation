import type { Building, CityLayout } from '../world/City';
import { BUSINESS, INDUSTRIAL, OLD_TOWN, RESIDENTIAL, WALLS, WATERFRONT } from './palette';

/** Repeatable 0..1 random from a position. */
export function rnd(x: number, z: number, k = 0) {
  const s = Math.sin(x * 12.9898 + z * 78.233 + k * 37.719) * 43758.5453;
  return s - Math.floor(s);
}

const CENTERS: [number, number, number, number][] = [
  // x, z (-1..1 across the city), pull, district
  [0, 0, 1.25, BUSINESS],
  [0.5, -0.52, 1.0, BUSINESS],
  [0.42, 0.5, 1.1, OLD_TOWN],
  [-0.1, 0.62, 0.9, OLD_TOWN],
  [-0.68, 0.55, 1.05, INDUSTRIAL],
  [-0.62, -0.15, 1.0, RESIDENTIAL],
  [-0.3, -0.68, 1.1, RESIDENTIAL],
  [0.8, 0.05, 0.9, RESIDENTIAL],
];

/** Which district a point of the city belongs to. */
export function districtAt(x: number, z: number, halfSize: number) {
  const nx = x / halfSize;
  const nz = z / halfSize;
  if (Math.max(Math.abs(nx), Math.abs(nz)) > 0.9) return WATERFRONT;
  let best = Infinity;
  let d = RESIDENTIAL;
  for (const [cx, cz, pull, id] of CENTERS) {
    const k = Math.hypot(nx - cx, nz - cz) / pull;
    if (k < best) {
      best = k;
      d = id;
    }
  }
  return d;
}

/** District and wall colour of a building. Boxes stacked on one lot share their colour. */
export function styleBuilding(b: Building, layout: CityLayout) {
  const cx = b.key ? b.key[0] : (b.box.minX + b.box.maxX) / 2;
  const cz = b.key ? b.key[1] : (b.box.minZ + b.box.maxZ) / 2;
  const dist = districtAt(cx, cz, layout.halfSize);
  if (b.style > 2.5) return { dist, color: 0x8a84a0 };
  const set = b.style === 2 ? WALLS[dist].tower : WALLS[dist].masonry;
  // the centre of a stack stays put as it steps in, so it keys the colour
  return { dist, color: set[Math.floor(rnd(Math.round(cx * 2), Math.round(cz * 2), b.style) * set.length)] };
}
