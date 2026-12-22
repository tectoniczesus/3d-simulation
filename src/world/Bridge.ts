import { PAINTERLY } from '../style/Style';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { World, AABB } from './Collision';
import { WATER_Y } from './Collision';

/**
 * The harbor bridge: a real-scale suspension bridge running out from the end of the
 * city's central avenue to an island across the bay. Our own design (steel-blue towers
 * with stepped art-deco setbacks, a string of white lights on the cables), with the
 * proportions of the great suspension bridges:
 *   main span 1,100 m, side spans 300 m, towers 210 m above the water,
 *   deck 27 m wide with a 7.5 m stiffening truss, 31 m above the water at mid-span,
 *   main cables 0.92 m thick, suspender ropes every 15 m.
 */
export const BRIDGE = {
  x: 0, // centerline (the avenue at x = 0)
  side: 300,
  main: 1100,
  towerH: 210,
  deckY: 28, // road surface at the towers
  crown: 3, // the main span rises this much more at its middle
  width: 27,
  truss: 7.5,
  cableX: 20, // the cable planes (and tower legs) either side of the centerline, outside the road
  cableR: 0.46,
  hanger: 15,
};

export function bridgeLayout(landHalf: number) {
  const z0 = landHalf; // shore anchorage
  const t1 = z0 + BRIDGE.side; // first tower
  const t2 = t1 + BRIDGE.main; // second tower
  const z1 = t2 + BRIDGE.side; // island anchorage
  return { z0, t1, t2, z1, island: { z: z1 + 230, r: 260, h: 12 } };
}

/** Road height along the bridge (approach ramps up from the shore, crowned main span). */
function deckHeight(z: number, L: ReturnType<typeof bridgeLayout>) {
  const B = BRIDGE;
  if (z <= L.z0) return 0;
  if (z < L.t1) {
    // ramp from the promenade up to the towers, eased at both ends
    const u = (z - L.z0) / (L.t1 - L.z0);
    return B.deckY * (u * u * (3 - 2 * u)) * 0.85 + B.deckY * 0.15 * u;
  }
  if (z <= L.t2) {
    const u = ((z - L.t1) / (L.t2 - L.t1)) * 2 - 1;
    return B.deckY + B.crown * (1 - u * u);
  }
  if (z < L.z1) {
    const u = (z - L.t2) / (L.z1 - L.t2);
    return B.deckY - (B.deckY - L.island.h) * (u * u * (3 - 2 * u));
  }
  return L.island.h;
}

/** Height of the main cable along the bridge. */
function cableHeight(z: number, L: ReturnType<typeof bridgeLayout>) {
  const B = BRIDGE;
  if (z <= L.t1) {
    // side span: from the shore anchorage up to the tower saddle, sagging a little
    const u = (z - L.z0) / (L.t1 - L.z0);
    const straight = 18 + (B.towerH - 18) * u;
    return straight - 22 * Math.sin(u * Math.PI);
  }
  if (z <= L.t2) {
    const u = ((z - L.t1) / (L.t2 - L.t1)) * 2 - 1;
    // a parabola: the shape a cable takes when it carries an evenly spread load
    const low = B.deckY + B.crown + 3.5;
    return low + (B.towerH - low) * u * u;
  }
  const u = (z - L.t2) / (L.z1 - L.t2);
  const straight = B.towerH + (L.island.h + 18 - B.towerH) * u;
  return straight - 22 * Math.sin(u * Math.PI);
}

/** Collision: the road deck (in short level steps), tower legs, anchorages, the island. */
export function bridgeBoxes(landHalf: number): AABB[] {
  const L = bridgeLayout(landHalf);
  const B = BRIDGE;
  const boxes: AABB[] = [];
  const hw = B.width / 2;
  const step = 4;
  for (let z = L.z0; z < L.z1; z += step) {
    const y = deckHeight(z + step / 2, L);
    boxes.push({ minX: B.x - hw, minY: y - 1.2, minZ: z, maxX: B.x + hw, maxY: y, maxZ: z + step });
  }
  // railings: low walls either side of the road
  for (const s of [-1, 1]) {
    for (let z = L.z0; z < L.z1; z += 20) {
      const y = Math.max(deckHeight(z, L), deckHeight(z + 20, L));
      boxes.push({ minX: B.x + s * hw - (s > 0 ? 0.4 : 0), minY: y - 1, minZ: z, maxX: B.x + s * hw + (s < 0 ? 0.4 : 0), maxY: y + 1.2, maxZ: z + 20 });
    }
  }
  for (const tz of [L.t1, L.t2]) {
    for (const s of [-1, 1]) {
      const cx = B.x + s * B.cableX;
      boxes.push({ minX: cx - 5, minY: WATER_Y - 30, minZ: tz - 6, maxX: cx + 5, maxY: B.towerH + 4, maxZ: tz + 6 });
    }
    // the pier the tower stands on
    boxes.push({ minX: B.x - 30, minY: WATER_Y - 30, minZ: tz - 12, maxX: B.x + 30, maxY: 6, maxZ: tz + 12 });
  }
  // anchorages: big concrete blocks the cables are tied into
  // (either side of the road, which runs between them)
  for (const s of [-1, 1]) {
    const cx = B.x + s * 20.5;
    boxes.push({ minX: cx - 6, minY: -2, minZ: L.z0 - 6, maxX: cx + 6, maxY: 20, maxZ: L.z0 + 14 });
    boxes.push({ minX: cx - 6, minY: L.island.h - 2, minZ: L.z1 - 14, maxX: cx + 6, maxY: L.island.h + 20, maxZ: L.z1 + 6 });
  }
  // island: a flat top you can land on (the square inside the round island)
  const I = L.island;
  const r = I.r * 0.72;
  boxes.push({ minX: B.x - r, minY: WATER_Y - 5, minZ: I.z - r, maxX: B.x + r, maxY: I.h, maxZ: I.z + r });
  return boxes;
}

export function addBridgeCollision(world: World, landHalf: number) {
  for (const b of bridgeBoxes(landHalf)) world.addBox(b);
}

// ------------------------------------------------------------------ meshes
function tinted(g: THREE.BufferGeometry, c: number) {
  const col = new THREE.Color(c);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set([col.r, col.g, col.b], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g.index ? g.toNonIndexed() : g;
}

function boxAt(w: number, h: number, d: number, x: number, y: number, z: number, c: number) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  return tinted(g, c);
}

/** A thin bar between two points (truss members, suspender ropes). */
function bar(a: THREE.Vector3, b: THREE.Vector3, t: number, c: number) {
  const len = a.distanceTo(b);
  const g = new THREE.BoxGeometry(t, len, t);
  const m = new THREE.Matrix4().compose(
    a.clone().add(b).multiplyScalar(0.5),
    new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize()),
    new THREE.Vector3(1, 1, 1),
  );
  g.applyMatrix4(m);
  return tinted(g, c);
}

const STEEL = 0x56677a;
const STEEL_DARK = 0x3c4856;
const CONCRETE = 0x8f8c86;
const ROAD = 0x2e3034;

// painterly: nothing thinner than a pixel or two, so ropes are thick and railings go
const ROPE = PAINTERLY ? 0.5 : 0.16;
const CABLE = PAINTERLY ? 1.6 : 1;

export function buildBridge(scene: THREE.Scene, landHalf: number) {
  const L = bridgeLayout(landHalf);
  const B = BRIDGE;
  const steel: THREE.BufferGeometry[] = [];
  const concrete: THREE.BufferGeometry[] = [];
  const lights: THREE.BufferGeometry[] = [];
  const red: THREE.BufferGeometry[] = [];
  const hw = B.width / 2;
  const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

  // --- deck: road slab, sidewalks, stiffening truss under it, railings, lamps
  const seg = 10;
  for (let z = L.z0; z < L.z1; z += seg) {
    const ya = deckHeight(z, L);
    const yb = deckHeight(z + seg, L);
    const ym = (ya + yb) / 2;
    const pitch = Math.atan2(yb - ya, seg);
    const slab = new THREE.BoxGeometry(B.width, 0.9, seg + 0.05);
    slab.rotateX(-pitch);
    slab.translate(B.x, ym - 0.45, z + seg / 2);
    steel.push(tinted(slab, ROAD));
    // lane lines and sidewalk strips (raised a hair above the slab)
    for (const lx of [-6.5, 0, 6.5]) {
      if ((z / seg) % 2 === 0 || lx === 0) {
        const line = new THREE.BoxGeometry(lx === 0 ? 0.35 : 0.2, 0.03, lx === 0 ? seg : seg * 0.5);
        line.rotateX(-pitch);
        line.translate(B.x + lx, ym + 0.01, z + seg / 2);
        steel.push(tinted(line, lx === 0 ? 0xd8b23a : 0xd8d8d0));
      }
    }
    for (const s of [-1, 1]) {
      const walk = new THREE.BoxGeometry(2.6, 0.25, seg + 0.05);
      walk.rotateX(-pitch);
      walk.translate(B.x + s * (hw - 1.3), ym + 0.1, z + seg / 2);
      steel.push(tinted(walk, 0x77746e));
    }
    // over the water: the truss, its posts and diagonals, and a railing on top
    if (z >= L.z0 + 30 && z < L.z1 - 30) {
      for (const s of [-1, 1]) {
        const x = B.x + s * (hw - 0.3);
        steel.push(bar(v(x, ya - B.truss, z), v(x, yb - B.truss, z + seg), 0.6, STEEL_DARK)); // bottom chord
        steel.push(bar(v(x, ya - 0.6, z), v(x, ya - B.truss, z), 0.45, STEEL)); // post
        steel.push(bar(v(x, (z / seg) % 2 ? ya - 0.6 : ya - B.truss, z), v(x, (z / seg) % 2 ? yb - B.truss : yb - 0.6, z + seg), 0.35, STEEL)); // diagonal
        if (PAINTERLY) continue;
        steel.push(bar(v(x, ya + 1.1, z), v(x, yb + 1.1, z + seg), 0.12, STEEL_DARK)); // railing
        steel.push(bar(v(x, ya, z), v(x, ya + 1.1, z), 0.1, STEEL_DARK));
      }
      // cross beams under the road
      steel.push(bar(v(B.x - hw, ya - B.truss, z), v(B.x + hw, ya - B.truss, z), 0.4, STEEL_DARK));
    }
    // road lamps every 50 m, alternating sides
    if (Math.round(z - L.z0) % 50 === 0) {
      const s = Math.round((z - L.z0) / 50) % 2 ? 1 : -1;
      const x = B.x + s * (hw - 0.6);
      steel.push(bar(v(x, ya, z), v(x, ya + 9, z), 0.22, STEEL_DARK));
      steel.push(bar(v(x, ya + 9, z), v(x - s * 1.8, ya + 9.3, z), 0.16, STEEL_DARK));
      lights.push(boxAt(0.7, 0.2, 0.4, x - s * 1.9, ya + 9.15, z, 0xffffff));
    }
  }

  // --- towers: two legs with stepped setbacks, tied by portal struts; a pier below
  for (const tz of [L.t1, L.t2]) {
    concrete.push(boxAt(60, 30, 24, B.x, WATER_Y - 22 + 15 - 0.5, tz, CONCRETE));
    concrete.push(boxAt(56, 4, 20, B.x, 5, tz, 0x9b978f));
    for (const s of [-1, 1]) {
      const cx = B.x + s * B.cableX;
      // stepped leg: each tier a little slimmer (the setbacks catch the light)
      const tiers = [
        [7, 0, 70, 10, 9],
        [70, 0, 130, 8.6, 8],
        [130, 0, 180, 7.4, 7],
        [180, 0, B.towerH, 6.4, 6.2],
      ];
      for (const [y0, , y1, w, d] of tiers) {
        steel.push(boxAt(w, y1 - y0, d, cx, (y0 + y1) / 2, tz, STEEL));
        // vertical fluting: recessed dark grooves on the faces
        for (const f of [-0.25, 0.25]) {
          steel.push(boxAt(0.5, y1 - y0 - 3, 0.2, cx + f * w, (y0 + y1) / 2, tz + d / 2 + 0.05, STEEL_DARK));
          steel.push(boxAt(0.5, y1 - y0 - 3, 0.2, cx + f * w, (y0 + y1) / 2, tz - d / 2 - 0.05, STEEL_DARK));
        }
        steel.push(boxAt(w + 0.8, 1.2, d + 0.8, cx, y1 - 0.6, tz, STEEL_DARK)); // cornice at each setback
      }
      // saddle cap where the cable rides over the top
      steel.push(boxAt(5, 4, 8, cx, B.towerH + 2, tz, STEEL_DARK));
      red.push(boxAt(0.9, 0.9, 0.9, cx, B.towerH + 4.6, tz, 0xff2010));
    }
    // portal struts between the legs: a deep one under the road, then three above it
    for (const [y, h] of [
      [B.deckY - B.truss - 3, 6],
      [98, 7],
      [150, 6],
      [B.towerH - 6, 8],
    ]) {
      steel.push(boxAt(B.cableX * 2 - 6, h, 5, B.x, y, tz, STEEL));
      steel.push(boxAt(B.cableX * 2 - 6, 0.6, 5.6, B.x, y - h / 2, tz, STEEL_DARK));
    }
  }

  // --- main cables (0.92 m), suspender ropes, and the necklace of lights along them
  for (const s of [-1, 1]) {
    const x = B.x + s * B.cableX;
    const pts: THREE.Vector3[] = [];
    for (let z = L.z0 + 4; z <= L.z1 - 4; z += 10) pts.push(v(x, cableHeight(z, L), z));
    const curve = new THREE.CatmullRomCurve3(pts);
    steel.push(tinted(new THREE.TubeGeometry(curve, pts.length * 2, B.cableR * CABLE, 8, false), STEEL_DARK));
    for (let z = L.z0 + 30; z < L.z1 - 30; z += B.hanger) {
      if (Math.abs(z - L.t1) < 8 || Math.abs(z - L.t2) < 8) continue;
      const top = cableHeight(z, L);
      const bot = deckHeight(z, L) - 1.2;
      if (top - bot > 1.5) steel.push(bar(v(x, top, z), v(x, bot, z), ROPE, STEEL_DARK));
      // outrigger floor beam: carries the deck out to the cable plane
      if (s > 0) steel.push(bar(v(B.x - B.cableX - 0.6, bot - 0.3, z), v(B.x + B.cableX + 0.6, bot - 0.3, z), 0.7, STEEL));
    }
    for (let z = L.z0 + 20; z < L.z1 - 20; z += 25) {
      const g = new THREE.SphereGeometry(0.55, 6, 4);
      g.translate(x, cableHeight(z, L) + 0.6, z);
      lights.push(tinted(g, 0xffffff));
    }
  }

  // --- anchorages
  for (const s of [-1, 1]) {
    const cx = B.x + s * 20.5;
    concrete.push(boxAt(12, 22, 20, cx, 9, L.z0 + 4, CONCRETE));
    concrete.push(boxAt(13, 1.5, 21, cx, 20.5, L.z0 + 4, 0x9b978f));
    concrete.push(boxAt(12, 22, 20, cx, L.island.h + 9, L.z1 - 4, CONCRETE));
    concrete.push(boxAt(13, 1.5, 21, cx, L.island.h + 20.5, L.z1 - 4, 0x9b978f));
  }

  // --- island: grassy mesa with rocky shores
  const I = L.island;
  const isl = new THREE.CylinderGeometry(I.r * 0.92, I.r, I.h - WATER_Y + 6, 40, 3);
  isl.translate(B.x, (I.h + WATER_Y - 6) / 2, I.z);
  {
    const pos = isl.attributes.position;
    const col = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      const x = pos.getX(i) - B.x;
      const z = pos.getZ(i) - I.z;
      const a = Math.atan2(z, x);
      // a ragged shoreline
      const k = 1 + 0.06 * Math.sin(a * 5) + 0.04 * Math.sin(a * 13 + 1);
      if (y < I.h - 0.1) {
        pos.setX(i, B.x + x * k);
        pos.setZ(i, I.z + z * k);
      }
      const c = new THREE.Color(y > I.h - 0.1 ? 0x56703c : y > 2 ? 0x77705f : 0x8c8370);
      col.set([c.r, c.g, c.b], i * 3);
    }
    isl.setAttribute('color', new THREE.BufferAttribute(col, 3));
    isl.computeVertexNormals();
  }
  concrete.push(isl.toNonIndexed());

  const mk = (list: THREE.BufferGeometry[], mat: THREE.Material, shadow: boolean) => {
    for (const g of list) {
      for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'color') g.deleteAttribute(k);
      if (!g.attributes.normal) g.computeVertexNormals();
    }
    const geo = mergeGeometries(list, false)!;
    const m = new THREE.Mesh(geo, mat);
    m.name = 'bridge';
    m.castShadow = shadow;
    m.receiveShadow = shadow;
    m.frustumCulled = true;
    scene.add(m);
    return m;
  };
  const steelMesh = mk(steel, new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.55, roughness: 0.5 }), true);
  const concreteMesh = mk(concrete, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92 }), true);
  const lightMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff1d6, emissiveIntensity: 3.5 });
  mk(lights, lightMat, false);
  const redMat = new THREE.MeshStandardMaterial({ color: 0xff2010, emissive: 0xff1a08, emissiveIntensity: 6 });
  mk(red, redMat, false);
  for (const m of [steelMesh, concreteMesh]) m.userData.noAO = false;

  return {
    /** aviation beacons on the tower tops blink */
    update(t: number) {
      redMat.emissiveIntensity = Math.sin(t * 2.2) > 0.2 ? 8 : 0.4;
    },
    layout: L,
  };
}
