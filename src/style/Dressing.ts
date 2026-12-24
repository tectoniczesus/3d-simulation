import * as THREE from 'three';
import { CONFIG } from '../config';
import { Batch } from '../world/Batch';
import type { AABB, World } from '../world/Collision';
import type { CityLayout } from '../world/City';
import { box, ChunkedSet, cyl, LAMP, LEAF, MATTE, merge, METAL, NEON, PAINT, part, GLASS, BEACON, type PropMaterials } from '../world/Props';
import { districtAt, rnd } from './districts';
import { BUSINESS, INDUSTRIAL, OLD_TOWN, PAL, RESIDENTIAL, WATERFRONT } from './palette';

/**
 * What makes the city look lived in: raised roof edges, machinery, sheds,
 * gardens, solar panels, skylights and chimneys on the roofs; lit billboards and
 * vertical signs; grass and flowers in the parks.
 *
 * Everything is placed by hashing positions, so the city's own random sequence, and with
 * it the layout of the city, stays exactly as it was.
 */
type Kind = 'hvac' | 'vents' | 'pipes' | 'shed' | 'dish' | 'skylight' | 'solar' | 'garden' | 'chimney' | 'escape' | 'cooler' | `bill${number}` | `blade${number}`;
interface Item {
  kind: Kind;
  x: number;
  y: number;
  z: number;
  yaw: number;
  s: number;
  c: number;
}
export interface Dressing {
  items: Item[];
  boxes: AABB[];
  /** which of those boxes are signs that can be knocked down: box -> item */
  signs: Map<number, number>;
}

/** footprint (x, z) and height when facing +z; solid = the hero can stand on it or hit it */
const SIZE: Record<string, { w: number; d: number; h: number; solid: boolean }> = {
  hvac: { w: 3.4, d: 2.2, h: 1.5, solid: true },
  vents: { w: 2.6, d: 1.6, h: 1.1, solid: false },
  pipes: { w: 6, d: 1.2, h: 0.6, solid: false },
  shed: { w: 3.2, d: 2.8, h: 2.7, solid: true },
  dish: { w: 1.8, d: 1.8, h: 2.4, solid: false },
  skylight: { w: 3.6, d: 2.2, h: 0.9, solid: true },
  solar: { w: 5.2, d: 4.2, h: 1.1, solid: false },
  garden: { w: 6.4, d: 5.0, h: 1.2, solid: false },
  chimney: { w: 1.6, d: 1.6, h: 8, solid: true },
};
/** what stands on the roofs of each district, most common first */
const MIX: Record<number, Kind[]> = {
  [OLD_TOWN]: ['vents', 'garden', 'shed', 'hvac', 'skylight', 'pipes', 'garden', 'dish'],
  [BUSINESS]: ['hvac', 'hvac', 'pipes', 'vents', 'shed', 'dish', 'solar', 'hvac'],
  [RESIDENTIAL]: ['garden', 'vents', 'solar', 'shed', 'dish', 'skylight', 'garden', 'hvac'],
  [INDUSTRIAL]: ['pipes', 'chimney', 'hvac', 'vents', 'skylight', 'pipes', 'chimney', 'solar'],
  [WATERFRONT]: ['garden', 'solar', 'vents', 'shed', 'hvac', 'garden', 'skylight', 'dish'],
};
const CLOTH = [PAL.red, PAL.neonOrange, 0xe8b84a, 0x5a8fbe, PAL.green, 0xe9ecf2];
const TRIM = [0xf2e2c4, 0xe9ecf2, 0xf4ebe4, 0x8d8798, 0xf2f5f8];
const BILLS = 5;
const BLADES = 5;

/** Decide what goes where. Pure data, like the rest of the city. */
export function dressCity(layout: CityLayout): Dressing {
  const items: Item[] = [];
  const boxes: AABB[] = [];
  const signOf = new Map<number, number>();
  const key = (y: number) => Math.round(y * 50);
  // everything already standing on a roof, by the height it stands at
  const taken = new Map<number, { minX: number; maxX: number; minZ: number; maxZ: number }[]>();
  const take = (y: number, r: { minX: number; maxX: number; minZ: number; maxZ: number }) => {
    const k = key(y);
    let a = taken.get(k);
    if (!a) taken.set(k, (a = []));
    a.push(r);
  };
  const around = (x: number, z: number, r: number) => ({ minX: x - r, maxX: x + r, minZ: z - r, maxZ: z + r });
  for (const b of layout.buildings) if (b.box.minY > 1) take(b.box.minY, b.box);
  for (const p of layout.props) if (p.y > 1) take(p.y, around(p.x, p.z, p.kind === 'helipad' ? p.s + 1 : p.kind === 'tank' ? 2.4 : 3));
  take(layout.spawn.y - 0.5, around(layout.spawn.x, layout.spawn.z, 6)); // room to start in
  const free = (y: number, x: number, z: number, hw: number, hd: number) => {
    const a = taken.get(key(y));
    return !a || a.every((r) => x + hw < r.minX || x - hw > r.maxX || z + hd < r.minZ || z - hd > r.maxZ);
  };

  for (const { box: b, style } of layout.buildings) {
    if (style > 2.5) continue;
    const w = b.maxX - b.minX;
    const d = b.maxZ - b.minZ;
    const cx = (b.minX + b.maxX) / 2;
    const cz = (b.minZ + b.maxZ) / 2;
    const y = b.maxY;
    const dist = districtAt(cx, cz, layout.halfSize);
    let n = 0;
    const roll = () => rnd(cx + y * 0.13, cz, ++n);
    const signs = dist === BUSINESS || dist === OLD_TOWN || dist === WATERFRONT;

    // a billboard along one edge, facing out over the street
    if (signs && y > 13 && y < 80 && Math.min(w, d) > 12 && roll() < 0.3) {
      const side = Math.floor(roll() * 4);
      const [ox, oz] = [[0, 1], [1, 0], [0, -1], [-1, 0]][side];
      const x = cx + ox * (w / 2 - 1.4);
      const z = cz + oz * (d / 2 - 1.4);
      const hw = ox ? 1 : 5.4;
      const hd = ox ? 5.4 : 1;
      if (free(y, x, z, hw, hd)) {
        items.push({ kind: `bill${Math.floor(roll() * BILLS)}`, x, y, z, yaw: Math.atan2(ox, oz), s: 1, c: 0xffffff });
        const r = { minX: x - hw, maxX: x + hw, minZ: z - hd, maxZ: z + hd };
        take(y, r);
        signOf.set(boxes.length, items.length - 1);
        boxes.push({ ...r, minX: x - (ox ? 0.35 : hw), maxX: x + (ox ? 0.35 : hw), minZ: z - (ox ? hd : 0.35), maxZ: z + (ox ? hd : 0.35), minY: y, maxY: y + 7.4 });
      }
    }
    // a tall lit sign hanging off a corner, over the pavement
    if (signs && b.minY < 0.5 && y > 15 && roll() < 0.55) {
      const side = Math.floor(roll() * 4);
      const [ox, oz] = [[0, 1], [1, 0], [0, -1], [-1, 0]][side];
      const along = (roll() < 0.5 ? -1 : 1) * ((ox ? d : w) / 2 - 1.5);
      items.push({
        kind: `blade${Math.floor(roll() * BLADES)}`,
        x: cx + ox * (w / 2) + (ox ? 0 : along),
        y: 5.2,
        z: cz + oz * (d / 2) + (ox ? along : 0),
        yaw: Math.atan2(ox, oz),
        s: 1,
        c: 0xffffff,
      });
      const it = items[items.length - 1];
      const mx = it.x + ox * 1.15;
      const mz = it.z + oz * 1.15;
      signOf.set(boxes.length, items.length - 1);
      boxes.push({ minX: mx - (ox ? 0.78 : 0.2), maxX: mx + (ox ? 0.78 : 0.2), minZ: mz - (oz ? 0.78 : 0.2), maxZ: mz + (oz ? 0.78 : 0.2), minY: it.y, maxY: it.y + bladeHeight(+it.kind.slice(-1)) });
    }

    // fire escapes and window coolers on the brick and plaster fronts (bays and storeys as in pGrid)
    if (style < 1.5 && b.minY < 0.5 && y > 12) {
      const factory = dist === INDUSTRIAL;
      for (let side = 0; side < 4; side++) {
        const [ox, oz] = [[0, 1], [1, 0], [0, -1], [-1, 0]][side];
        const len = ox ? d : w;
        const bays = Math.max(1, Math.floor(len / (factory ? 5.4 : 3.6) + 0.5));
        const bay = len / bays;
        const put = (kind: Kind, along: number, h: number) =>
          items.push({ kind, x: cx + ox * (w / 2) + (ox ? 0 : along), y: h, z: cz + oz * (d / 2) + (ox ? along : 0), yaw: Math.atan2(ox, oz), s: 1, c: 0xffffff });
        const floors = Math.min(14, Math.floor((y - 3) / 3.5));
        let stair = -9;
        if (bays >= 3 && y < 55 && roll() < 0.4) {
          stair = 1 + Math.floor(roll() * (bays - 1));
          for (let f = 2; f < floors; f++) put('escape', stair * bay - len / 2, f * 3.5);
        }
        if (dist !== BUSINESS && !factory)
          for (let i = 0; i < 3; i++) {
            const k = Math.floor(roll() * bays);
            const f = 1 + Math.floor(roll() * Math.max(1, floors - 1));
            if (f * 3.5 > 4.4 && Math.abs(k + 0.5 - stair) > 1) put('cooler', (k + 0.5) * bay - len / 2, f * 3.5 + 0.95);
          }
      }
    }

    // the rest: more on bigger roofs, lined up with the building
    const mix = MIX[dist];
    const count = Math.min(9, Math.floor((w * d) / 55 + roll() * 2));
    for (let i = 0; i < count; i++) {
      const kind = mix[Math.floor(roll() ** 1.4 * mix.length)];
      const size = SIZE[kind];
      const turn = Math.floor(roll() * 4);
      const hw = (turn % 2 ? size.d : size.w) / 2;
      const hd = (turn % 2 ? size.w : size.d) / 2;
      // a few tries at finding room
      for (let t = 0; t < 4; t++) {
        const rx = w / 2 - hw - 1.1;
        const rz = d / 2 - hd - 1.1;
        if (rx <= 0 || rz <= 0) break;
        const x = cx + (roll() * 2 - 1) * rx;
        const z = cz + (roll() * 2 - 1) * rz;
        if (!free(y, x, z, hw + 0.5, hd + 0.5)) continue;
        items.push({ kind, x, y, z, yaw: (turn * Math.PI) / 2, s: 1, c: CLOTH[Math.floor(roll() * CLOTH.length)] });
        const r = { minX: x - hw, maxX: x + hw, minZ: z - hd, maxZ: z + hd };
        take(y, r);
        if (size.solid) boxes.push({ ...r, minY: y, maxY: y + size.h });
        break;
      }
    }
  }
  return { items, boxes, signs: signOf };
}

export function addDressingCollision(world: World, d: Dressing) {
  d.boxes.forEach((b, i) => {
    const box = world.addBox(b);
    const sign = d.signs.get(i);
    if (sign !== undefined) world.signBox.set(box, sign);
  });
}

// ------------------------------------------------------------------------------------------
// geometry

/** 3x5 block capitals, one row per digit (bits: left, middle, right) */
const FONT: Record<string, string> = {
  A: '25755', B: '65656', C: '34443', D: '65556', E: '74647', F: '74644', G: '34553', H: '55755', I: '72227', K: '55655', L: '44447',
  M: '57755', N: '65555', O: '75557', P: '75744', R: '65655', S: '34216', T: '72222', U: '55557', V: '55552', X: '55255', Y: '55222', Z: '71247',
};
const quad = (x0: number, y0: number, x1: number, y1: number, z: number, c: number) => part(new THREE.PlaneGeometry(x1 - x0, y1 - y0).translate((x0 + x1) / 2, (y0 + y1) / 2, z), c, NEON);
/** a word in lit blocks; (x, y) is its lower left corner, u the size of one block */
function word(s: string, x: number, y: number, u: number, z: number, c: number) {
  const out: THREE.BufferGeometry[] = [];
  for (const ch of s) {
    const rows = FONT[ch];
    if (rows)
      for (let r = 0; r < 5; r++) {
        const bits = +rows[r];
        for (let a = 0; a < 3; a++) {
          if (!(bits & (4 >> a))) continue;
          let e = a;
          while (e < 2 && bits & (4 >> (e + 1))) e++;
          out.push(quad(x + a * u, y + (4 - r) * u, x + (e + 1) * u, y + (5 - r) * u, z, c));
          a = e;
        }
      }
    x += (rows ? 4 : 2) * u;
  }
  return out;
}
const disc = (x: number, y: number, r: number, z: number, c: number, seg = 28) => part(new THREE.CircleGeometry(r, seg).translate(x, y, z), c, NEON);
const tri = (p: number[], z: number, c: number) => {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([p[0], p[1], z, p[2], p[3], z, p[4], p[5], z], 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
  return part(g, c, NEON);
};

/** The picture on a billboard, 10 x 5 m, lower left corner at (-5, 0). k = gap between its layers. */
function poster(v: number, k: number): THREE.BufferGeometry[] {
  const z = (i: number) => 0.2 + i * k;
  if (v === 0)
    return [ // a mountain trip
      quad(-5, 0, 5, 5, z(0), 0x7a4a8c), quad(-5, 0, 5, 2.4, z(1), 0xd9665a), disc(1.9, 2.5, 1.35, z(2), 0xffd27a),
      tri([-1.2, 0, 2.2, 3.1, 5, 0], z(3), 0x4a3a78), tri([-5, 0, -2.4, 2.4, 1, 0], z(4), 0x362c5e),
      ...word('NORTH', -4.5, 3.2, 0.27, z(5), 0xfff0d0),
    ];
  if (v === 1)
    return [ // a cold drink
      quad(-5, 0, 5, 5, z(0), 0x1f7a8a), quad(-5, 0, 5, 0.7, z(1), 0xf2e2c4), quad(2.1, 0.5, 3.9, 3.7, z(2), 0xff8a3d), quad(2.1, 1.5, 3.9, 2.5, z(3), 0xf2e2c4),
      quad(3.1, 3.7, 3.3, 4.8, z(3), 0xf2e2c4), disc(-0.3, 4.1, 0.28, z(1), 0x7fd0d8), disc(0.7, 3.2, 0.4, z(1), 0x7fd0d8), disc(1.2, 4.3, 0.2, z(1), 0x7fd0d8),
      ...word('FIZZ', -4.5, 1.6, 0.36, z(4), 0xfff0d0),
    ];
  if (v === 2)
    return [ // night radio
      quad(-5, 0, 5, 5, z(0), 0x2a2450), ...[0.5, 1.4, 2.6, 1.8, 3.1, 2.2, 1.2, 0.7].map((h, i) => quad(0.4 + i * 0.55, 2.4 - h * 0.6, 0.75 + i * 0.55, 2.4 + h * 0.6, z(1), i % 2 ? 0xff5a8a : 0xffa04a)),
      ...word('LUNA', -4.6, 2.3, 0.28, z(2), 0x8fe0ff), ...word('RADIO', -4.6, 0.8, 0.2, z(2), 0xff5a8a),
    ];
  if (v === 3)
    return [ // an airline: stripes sweeping up to a disc
      quad(-5, 0, 5, 5, z(0), 0xe8dcc8), tri([-5, 0, 5, 3.4, 5, 0], z(1), 0xc8402e), tri([-5, 0, 5, 2.4, 5, 0], z(2), 0xe88a3a), tri([-5, 0, 5, 1.3, 5, 0], z(3), 0x3a4a7c),
      disc(3.5, 3.95, 0.7, z(2), 0xc8402e), ...word('AVION', -4.5, 3.0, 0.3, z(4), 0x3a4a7c),
    ];
  return [ // a noodle bar
    quad(-5, 0, 5, 5, z(0), 0xb03038), disc(2.8, 1.9, 1.6, z(1), 0xf2e2c4), quad(1.1, 1.9, 4.5, 3.6, z(2), 0xb03038), quad(1.4, 1.75, 4.2, 2.15, z(3), 0xffd27a),
    tri([2.2, 2.1, 3.9, 4.7, 4.1, 4.6], z(4), 0xf2e2c4), tri([2.7, 2.1, 4.4, 4.4, 4.6, 4.3], z(4), 0xf2e2c4),
    ...word('NOMI', -4.5, 2.4, 0.33, z(3), 0xffd27a), ...word('BAR', -4.5, 0.8, 0.22, z(3), 0xf2e2c4),
  ];
}
export function billGeometry(v: number, low: boolean) {
  const g = poster(v, low ? 0.5 : 0.05).map((q) => q.translate(0, 2.2, 0));
  const steel = 0x3a3a4c;
  g.push(part(box(10.5, 5.5, 0.3, 0, 4.7, 0), 0x4a4660, MATTE));
  for (const x of [-4, 0, 4]) {
    g.push(part(box(0.24, 2.3, 0.24, x, 1.1, 0), steel, METAL));
    if (!low) {
      g.push(part(new THREE.BoxGeometry(0.16, 4.6, 0.16).rotateX(-0.42).translate(x, 2.1, -1), steel, METAL));
      // lamps on arms, shining up at the picture
      g.push(part(box(0.08, 0.08, 1.1, x, 1.95, 0.7), steel, METAL), part(box(0.7, 0.14, 0.24, x, 2.0, 1.25), 0xffe7b0, LAMP));
    }
  }
  if (!low) g.push(part(box(10.6, 0.08, 0.7, 0, 1.85, 0.5), steel, METAL));
  return merge(g);
}
const BLADE = [
  ['HOTEL', 0xff5a4a, 0x3a2448], ['CAFE', 0xffc860, 0x4a2a30], ['BOOKS', 0x7fe0c0, 0x23405a], ['CLUB', 0xff6ab0, 0x2c2050], ['PIZZA', 0xffe7b0, 0xa83a30],
] as const;
export const bladeHeight = (v: number) => BLADE[v][0].length * 0.28 * 6 + 0.5;
/** A sign standing out from the wall (+z), its letters one above the other on both sides. */
export function bladeGeometry(v: number) {
  const [text, ink, back] = BLADE[v];
  const u = 0.28;
  const H = bladeHeight(v);
  const g = [part(box(0.3, H, 1.5, 0, H / 2, 1.15), back, MATTE), part(box(0.12, 0.12, 0.6, 0, 0.6, 0.2), 0x3a3a4c, METAL), part(box(0.12, 0.12, 0.6, 0, H - 0.6, 0.2), 0x3a3a4c, METAL)];
  // a lit tube round the edge
  for (const [h, d, y, z] of [[0.09, 1.6, 0, 1.15], [0.09, 1.6, H, 1.15], [H, 0.09, H / 2, 0.38], [H, 0.09, H / 2, 1.92]]) g.push(part(box(0.36, h, d, 0, y, z), ink, NEON));
  for (const s of [1, -1])
    [...text].forEach((ch, i) => {
      for (const q of word(ch, -1.5 * u, H - (i + 1) * u * 6 + 0.1, u, 0.18, ink)) g.push(q.rotateY((s * Math.PI) / 2).translate(0, 0, 1.15));
    });
  return merge(g);
}

function geometry(kind: Exclude<Kind, `bill${number}` | `blade${number}`>): THREE.BufferGeometry {
  const g: THREE.BufferGeometry[] = [];
  const steel = 0x9a96ac;
  const dark = 0x3f3c52;
  switch (kind) {
    case 'hvac':
      g.push(part(box(3.4, 0.16, 2.2, 0, 0.08, 0), dark, MATTE), part(box(3.2, 1.15, 2.0, 0, 0.75, 0), steel, METAL));
      for (const x of [-0.8, 0.8]) {
        g.push(part(cyl(0.68, 0.68, 0.18, 20, x, 1.4, 0), 0xc9c4d6, METAL), part(cyl(0.58, 0.58, 0.02, 20, x, 1.5, 0), dark, MATTE));
        for (const a of [0, Math.PI / 3, -Math.PI / 3]) g.push(part(new THREE.BoxGeometry(1.1, 0.03, 0.2).rotateY(a).translate(x, 1.52, 0), steel, MATTE));
      }
      for (let i = 0; i < 5; i++) g.push(part(box(2.8, 0.08, 0.05, 0, 0.42 + i * 0.16, 1.01), dark, MATTE));
      break;
    case 'vents':
      for (const [x, z, s] of [[-0.9, 0.2, 1], [0, -0.4, 0.8], [0.8, 0.3, 1.1]]) {
        g.push(part(cyl(0.16 * s, 0.16 * s, 0.8 * s, 10, x, 0.4 * s, z), steel, METAL), part(new THREE.SphereGeometry(0.33 * s, 12, 6, 0, 7, 0, Math.PI / 2).translate(x, 0.78 * s, z), 0xc9c4d6, METAL));
      }
      break;
    case 'pipes':
      for (const [z, r] of [[-0.35, 0.16], [0.1, 0.12], [0.45, 0.09]]) {
        g.push(part(new THREE.CylinderGeometry(r, r, 6, 10).rotateZ(Math.PI / 2).translate(0, 0.42, z), z < 0 ? 0xb5795a : steel, METAL));
        for (const x of [-3, 3]) g.push(part(new THREE.SphereGeometry(r * 1.15, 10, 8).translate(x, 0.42, z), steel, METAL), part(cyl(r, r, 0.42, 10, x, 0.21, z), steel, METAL));
      }
      for (const x of [-2, 0, 2]) g.push(part(box(0.14, 0.3, 1.2, x, 0.15, 0), dark, MATTE));
      break;
    case 'shed': // the head of the stairs: a door with a lamp over it
      g.push(part(box(3.0, 2.5, 2.4, 0, 1.25, -0.1), 0xb9aec6, MATTE), part(box(3.3, 0.18, 2.9, 0, 2.58, 0), 0x6a6080, MATTE));
      g.push(part(box(0.95, 1.95, 0.08, -0.5, 0.98, 1.12), 0xffffff, PAINT), part(box(0.5, 0.14, 0.2, -0.5, 2.2, 1.2), 0xffe7b0, LAMP), part(box(0.8, 0.6, 0.06, 0.75, 1.5, 1.12), PAL.window, NEON));
      break;
    case 'dish':
      g.push(part(cyl(0.08, 0.1, 1.5, 8, 0, 0.75, 0), dark, METAL), part(cyl(0.5, 0.6, 0.12, 12, 0, 0.06, 0), dark, MATTE));
      g.push(part(new THREE.SphereGeometry(1.0, 20, 6, 0, Math.PI * 2, 0, 0.85).scale(1, -0.55, 1).translate(0, 0.45, 0).rotateX(0.9).translate(0, 1.6, 0.25), 0xe9ecf2, MATTE));
      g.push(part(new THREE.SphereGeometry(1.0, 20, 6, 0, Math.PI * 2, 0, 0.85).scale(1, 0.55, 1).rotateX(Math.PI).translate(0, 0.45, 0).rotateX(0.9).translate(0, 1.6, 0.25), 0xb7aec8, MATTE));
      g.push(part(new THREE.CylinderGeometry(0.03, 0.03, 0.9, 5).translate(0, 0.45, 0).rotateX(0.9).translate(0, 1.6, 0.25), dark, METAL));
      break;
    case 'skylight': { // lit from the rooms below
      g.push(part(box(3.6, 0.35, 2.2, 0, 0.17, 0), 0xe6dfe8, MATTE));
      for (const s of [1, -1]) {
        for (let i = 0; i < 4; i++)
          g.push(part(new THREE.BoxGeometry(0.76, 0.04, 1.12).rotateX(s * 0.42).translate(-1.26 + i * 0.84, 0.57, s * 0.52), i === (s > 0 ? 1 : 2) ? 0xe0904a : PAL.window, NEON));
      }
      g.push(part(box(3.5, 0.08, 0.1, 0, 0.82, 0), 0xe6dfe8, MATTE));
      break;
    }
    case 'solar':
      for (const z of [-1.4, 0, 1.4]) {
        for (let i = 0; i < 4; i++) g.push(part(new THREE.BoxGeometry(1.18, 0.05, 1.15).rotateX(0.45).translate(-1.86 + i * 1.24, 0.5, z), 0x31457a, GLASS));
        g.push(part(new THREE.BoxGeometry(5.05, 0.04, 1.22).rotateX(0.45).translate(0, 0.47, z - 0.01), 0xd0cce0, METAL));
        for (const x of [-2, 2]) g.push(part(box(0.07, 0.7, 0.07, x, 0.35, z - 0.35), dark, METAL));
      }
      break;
    case 'garden': { // a deck with planters, a table under a parasol and a string of lamps
      for (let i = 0; i < 8; i++) g.push(part(box(0.72, 0.1, 5, -2.8 + i * 0.8, 0.05, 0), i % 2 ? 0xb07a52 : 0xa56f4a, MATTE));
      for (const [x, z, w, d] of [[0, -2.2, 6.2, 0.5], [-2.9, 0.2, 0.5, 4.2]]) {
        g.push(part(box(w, 0.5, d, x, 0.35, z), 0x7a5a66, MATTE));
        const n = Math.round(Math.max(w, d) / 0.55);
        for (let i = 0; i < n; i++) {
          const t = (i + 0.5) / n - 0.5;
          const s = 0.3 + 0.14 * rnd(i, x, 3);
          const px = w > d ? x + t * w : x;
          const pz = w > d ? z : z + t * d;
          g.push(part(new THREE.IcosahedronGeometry(s, 1).scale(1, 1.1, 1).translate(px, 0.75 + s * 0.4, pz), [0x6f9650, 0x86a85a, 0x5a8248][i % 3], MATTE));
          if (i % 2) g.push(part(new THREE.IcosahedronGeometry(0.1, 0).translate(px + 0.1, 0.9 + s, pz + 0.12), CLOTH[i % 3], MATTE));
        }
      }
      g.push(part(cyl(0.05, 0.05, 2.3, 6, 1.0, 1.15, 0.5), 0xe9ecf2, METAL), part(new THREE.ConeGeometry(1.6, 0.6, 8).translate(1.0, 2.45, 0.5), 0xffffff, PAINT));
      g.push(part(cyl(0.55, 0.55, 0.06, 14, 1.0, 0.8, 0.5), 0xe6dfe8, MATTE));
      for (const [x, z] of [[-0.1, 0.5], [2.1, 0.5], [1.0, 1.6]]) g.push(part(box(0.45, 0.5, 0.45, x, 0.35, z), 0xffffff, PAINT));
      for (const x of [-3.05, 3.05]) g.push(part(box(0.09, 2.7, 0.09, x, 1.35, 2.3), dark, MATTE));
      for (let i = 0; i <= 10; i++) {
        const t = i / 5 - 1;
        g.push(part(new THREE.SphereGeometry(0.09, 6, 5).translate(t * 3.05, 2.1 + t * t * 0.55, 2.3), 0xffe7b0, LAMP));
      }
      break;
    }
    case 'escape': { // one storey: a landing with rails, and the stair down to the next
      const iron = 0x3a3450;
      g.push(part(box(4.4, 0.08, 1.15, 0, 0.02, 0.6), iron, METAL));
      for (const h of [0.55, 1.0]) {
        g.push(part(box(4.4, 0.06, 0.06, 0, h, 1.15), iron, METAL));
        for (const x of [-2.17, 2.17]) g.push(part(box(0.06, 0.06, 1.1, x, h, 0.6), iron, METAL));
      }
      for (let i = 0; i <= 8; i++) g.push(part(box(0.05, 1.0, 0.05, -2.17 + i * 0.5425, 0.5, 1.15), iron, METAL));
      for (const z of [0.42, 0.95]) g.push(part(new THREE.BoxGeometry(4.75, 0.09, 0.06).rotateZ(-0.83).translate(0, -1.75, z), iron, METAL));
      for (let i = 1; i < 11; i++) g.push(part(box(0.26, 0.05, 0.5, -1.6 + i * 0.29, -i * 0.318, 0.68), iron, METAL));
      for (const x of [-1.7, 1.7]) g.push(part(new THREE.BoxGeometry(0.06, 1.2, 0.06).rotateX(0.75).translate(x, -0.4, 0.4), iron, METAL));
      break;
    }
    case 'cooler':
      g.push(part(box(0.95, 0.55, 0.6, 0, 0.28, 0.22), 0xd8d2e2, MATTE), part(box(0.75, 0.38, 0.03, 0, 0.28, 0.53), 0x6a6484, MATTE), part(box(1.0, 0.06, 0.66, 0, -0.02, 0.22), 0x6a6484, MATTE));
      break;
    case 'chimney':
      for (let i = 0; i < 5; i++) g.push(part(cyl(0.55 - i * 0.03 - 0.015, 0.55 - i * 0.03, 1.55, 16, 0, 0.6 + i * 1.55, 0), i % 2 ? 0xe6dfe8 : 0xb5503e, MATTE));
      g.push(part(box(1.6, 0.5, 1.6, 0, 0.25, 0), dark, MATTE), part(cyl(0.5, 0.5, 0.18, 16, 0, 7.75, 0), dark, MATTE), part(new THREE.SphereGeometry(0.14, 8, 6).translate(0.45, 7.95, 0), 0xff2014, BEACON));
      break;
  }
  return merge(g);
}

/** A clump of grass; with petals, a clump of flowers. Lit like the ground it grows from. */
function tuft(flowers: boolean) {
  const pos: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  const v = (x: number, y: number, z: number, t: number) => {
    pos.push(x, y, z);
    col.push(t, t, t);
    return pos.length / 3 - 1;
  };
  const both = (a: number, b: number, c: number) => idx.push(a, b, c, a, c, b);
  for (let i = 0; i < (flowers ? 9 : 11); i++) {
    const a = i * 2.4;
    const r = 0.05 + 0.24 * rnd(i, 1);
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    const h = (flowers ? 0.3 : 0.24) + 0.2 * rnd(i, 2);
    const [dx, dz] = [Math.cos(a + 1.3) * 0.035, Math.sin(a + 1.3) * 0.035];
    const [tx, tz] = [x * 1.9, z * 1.9];
    if (flowers) {
      const s = 0.035 + 0.02 * rnd(i, 3);
      both(v(x - dx * 0.5, 0, z - dz * 0.5, 0.05), v(x + dx * 0.5, 0, z + dz * 0.5, 0.05), v(tx, h, tz, 0.05));
      both(v(tx - s, h, tz - s, 0.34), v(tx + s, h + 0.02, tz - s, 0.34), v(tx + s, h, tz + s, 0.34));
      both(v(tx - s, h, tz - s, 0.34), v(tx + s, h, tz + s, 0.34), v(tx - s, h + 0.02, tz + s, 0.34));
    } else both(v(x - dx, 0, z - dz, 0.1), v(x + dx, 0, z + dz, 0.1), v(tx, h, tz, 0.3));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(pos.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aKind', new THREE.Float32BufferAttribute(new Array(pos.length / 3).fill(LEAF), 1));
  g.setIndex(idx);
  return g;
}

/** Builds the meshes. Call before restyleCity, so they get the painterly materials too. */
export function buildDressing(scene: THREE.Scene, layout: CityLayout, d: Dressing, mats: PropMaterials) {
  const sets: ChunkedSet[] = [];
  const still = mats.stillBatch;
  /** sign -> the set that draws it, and its number there */
  const drawn = new Map<Item, { set: ChunkedSet; k: number }>();
  const up = new THREE.Vector3(0, 1, 0);
  const q = new THREE.Quaternion();
  const at = (x: number, y: number, z: number, yaw: number, sx: number, sy: number, sz: number, c: number) => ({
    m: new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), q.setFromAxisAngle(up, yaw), new THREE.Vector3(sx, sy, sz)),
    c: new THREE.Color(c),
  });
  const by = new Map<Kind, Item[]>();
  for (const it of d.items) {
    const a = by.get(it.kind);
    if (a) a.push(it);
    else by.set(it.kind, [it]);
  }
  for (const [kind, list] of by) {
    const placed = list.map((i) => at(i.x, i.y, i.z, i.yaw, i.s, i.s, i.s, i.c));
    const v = +kind.slice(-1);
    const sign = kind.startsWith('bill') || kind.startsWith('blade');
    if (kind.startsWith('bill')) sets.push(new ChunkedSet(still, [[billGeometry(v, false), 180], [billGeometry(v, true), 1000]], placed, 4, 240));
    else if (kind.startsWith('blade')) sets.push(new ChunkedSet(still, [[bladeGeometry(v), 420]], placed, 2, 480));
    else {
      const g = geometry(kind as 'hvac');
      if (kind === 'cooler') sets.push(new ChunkedSet(still, [[g, 110]], placed, 2, 120));
      else sets.push(new ChunkedSet(still, [[g, kind === 'chimney' ? 500 : 210]], placed, kind === 'chimney' ? 4 : 3, 160));
    }
    if (sign) list.forEach((it, k) => drawn.set(it, { set: sets[sets.length - 1], k }));
  }

  // raised edges round every roof, standing a little proud of the wall
  const edges: ReturnType<typeof at>[] = [];
  const T = 0.42;
  for (const { box: b, style } of layout.buildings) {
    if (style > 2.5) continue;
    const w = b.maxX - b.minX;
    const l = b.maxZ - b.minZ;
    const cx = (b.minX + b.maxX) / 2;
    const cz = (b.minZ + b.maxZ) / 2;
    const c = TRIM[districtAt(cx, cz, layout.halfSize)];
    const y = b.maxY + 0.05;
    for (const s of [-1, 1]) {
      edges.push(at(cx, y, cz + s * (l / 2 - 0.07), 0, w + 0.28, 0.8, T, c));
      edges.push(at(cx + s * (w / 2 - 0.07), y, cz, 0, T, 0.8, l + 0.28 - 2 * T, c));
    }
  }
  const edge = new THREE.BoxGeometry(1, 1, 1);
  edge.setAttribute('color', new THREE.BufferAttribute(new Float32Array(edge.attributes.position.count * 3).fill(1), 3));
  const trimMat = new THREE.MeshStandardMaterial({ roughness: 0.9, vertexColors: true });
  trimMat.customProgramCacheKey = () => 'roof-trim';
  const trim = new Batch(scene, trimMat, [['normal', 3], ['color', 3]]);
  sets.push(new ChunkedSet(trim, [[edge, 650]], edges, 3, 240));

  // grass and flowers in the parks
  const grass: ReturnType<typeof at>[] = [];
  const flowers: ReturnType<typeof at>[] = [];
  for (const p of layout.parks) {
    const w = p.maxX - p.minX - 7;
    const l = p.maxZ - p.minZ - 7;
    for (let i = 0; i < 420; i++) {
      // clumps gather round a few spots
      const spot = Math.floor(i / 14);
      const x = p.minX + 3.5 + w * THREE.MathUtils.clamp(rnd(p.minX + spot, p.minZ, 1) + (rnd(p.minX, p.minZ + i, 2) - 0.5) * 0.2, 0, 1);
      const z = p.minZ + 3.5 + l * THREE.MathUtils.clamp(rnd(p.minX + spot, p.minZ, 3) + (rnd(p.minX, p.minZ + i, 4) - 0.5) * 0.2, 0, 1);
      const s = 0.8 + rnd(x, z, 5) * 0.9;
      const bloom = spot % 3 === 0 && i % 2 === 0;
      const c = bloom ? [0xf2f5f8, 0xffc85a, 0xf08ab0, 0xb79af0][spot % 4] : [0x86b060, 0x7fa65a, 0x9ab862][i % 3];
      (bloom ? flowers : grass).push(at(x, CONFIG.city.curbHeight, z, rnd(x, z, 6) * 6.28, s, s, s, c));
    }
  }
  sets.push(new ChunkedSet(mats.windBatch, [[tuft(false), 90]], grass, 0, 70), new ChunkedSet(mats.windBatch, [[tuft(true), 90]], flowers, 0, 70));
  return { sets, drawn, update: (cam: THREE.Vector3) => trim.update(cam) };
}
