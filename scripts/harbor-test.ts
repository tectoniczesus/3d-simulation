// Checks the harbour (src/style/Harbor.ts) without a browser: through hours of sailing every
// boat stays on the water, clear of the land, the bridge, the piers, the dock, the buoys and
// each other; the drawing stays in budget; nothing is NaN; its two little shaders type-check.
import * as THREE from 'three';
import { BOAT_SIZE, boatPose, buildHarbor, buoySpots, DOCK, GULL_FRAG, harborFleet, WAKE_FRAG, type Pose } from '../src/style/Harbor';
import { BRIDGE, bridgeLayout } from '../src/world/Bridge';
import { generateCity } from '../src/world/City';
import { buildPropMeshes } from '../src/world/Props';
import { G_CORE } from '../src/style/glsl';
import { compileGLSL } from './glsl-cpu';

let failed = 0;
const check = (name: string, ok: boolean, info = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? ` - ${info}` : ''}`);
};

const layout = generateCity();
const L = layout.landHalf;
const fleet = harborFleet(L);
const bridge = bridgeLayout(L);
const piers = layout.props.filter((p) => p.kind === 'pier');
const lights = layout.props.filter((p) => p.kind === 'lighthouse');
check('there is a mixed fleet', new Set(fleet.map((b) => b.kind)).size === 5 && fleet.length > 30, `${fleet.length} boats`);
check('the city has piers and a lighthouse to avoid', piers.length === 8 && lights.length === 1);

// ---------------------------------------------------------------- places a boat must not be
/** how far (metres) a point is from anything solid in the sea; below 0 = inside */
function clearance(x: number, z: number) {
  let d = Math.max(Math.abs(x), Math.abs(z)) - L; // land
  // the bridge: deck, towers and their piers, out to the island
  const bz = Math.max(bridge.z0 - z, z - bridge.z1, 0);
  d = Math.min(d, Math.hypot(Math.max(Math.abs(x - BRIDGE.x) - 32, 0), bz) - 1);
  d = Math.min(d, Math.hypot(x - BRIDGE.x, z - bridge.island.z) - bridge.island.r * 1.1);
  for (const p of piers) {
    const s = Math.sin(p.yaw), c = Math.cos(p.yaw);
    const along = (x - p.x) * s + (z - p.z) * c;
    const across = (x - p.x) * c - (z - p.z) * s;
    d = Math.min(d, Math.hypot(Math.max(Math.abs(along) - p.s / 2, 0), Math.max(Math.abs(across) - 6.4, 0)));
  }
  for (const p of lights) d = Math.min(d, Math.hypot(x - p.x, z - p.z) - 4);
  return d;
}
/** distance from a point to the dock (west side) */
const dockGap = (x: number, z: number) => Math.hypot(Math.max(-(L + DOCK.far) - x, x - -(L + DOCK.near), 0), Math.max(Math.abs(z) - DOCK.half, 0));

/** distance between two boats' keels */
function keelGap(a: number[], b: number[]) {
  const pt = (px: number, pz: number, s: number[]) => {
    const dx = s[2] - s[0], dz = s[3] - s[1];
    const t = Math.min(1, Math.max(0, ((px - s[0]) * dx + (pz - s[1]) * dz) / (dx * dx + dz * dz)));
    return Math.hypot(px - s[0] - dx * t, pz - s[1] - dz * t);
  };
  const side = (p: number, q: number, s: number[]) => (s[2] - s[0]) * (q - s[1]) - (s[3] - s[1]) * (p - s[0]);
  if (side(a[0], a[1], b) * side(a[2], a[3], b) < 0 && side(b[0], b[1], a) * side(b[2], b[3], a) < 0) return 0;
  return Math.min(pt(a[0], a[1], b), pt(a[2], a[3], b), pt(b[0], b[1], a), pt(b[2], b[3], a));
}

const buoys = buoySpots(L);
check('buoys are afloat in open water', buoys.length >= 20 && buoys.every((b) => clearance(b.x, b.z) > 2 && dockGap(b.x, b.z) > 3), `${buoys.length} buoys`);

const pose: Pose = { x: 0, z: 0, yaw: 0 };
const keels = fleet.map(() => [0, 0, 0, 0]);
let shore = Infinity, dock = Infinity, between = Infinity, buoyGap = Infinity, jump = 0, finite = true;
const last: ([number, number, number] | null)[] = fleet.map(() => null);
const STEP = 1;
for (let t = 0; t <= 3 * 3600; t += STEP) {
  fleet.forEach((boat, i) => {
    boatPose(boat, t, pose);
    const { hl, hw } = BOAT_SIZE[boat.kind];
    finite &&= Number.isFinite(pose.x + pose.z + pose.yaw);
    const fx = Math.sin(pose.yaw), fz = Math.cos(pose.yaw);
    const k = keels[i];
    k[0] = pose.x - fx * (hl - hw); k[1] = pose.z - fz * (hl - hw);
    k[2] = pose.x + fx * (hl - hw); k[3] = pose.z + fz * (hl - hw);
    for (const e of [-hl, -hl / 2, 0, hl / 2, hl]) {
      const x = pose.x + fx * e, z = pose.z + fz * e;
      shore = Math.min(shore, clearance(x, z) - hw);
      if (boat.loop) dock = Math.min(dock, dockGap(x, z) - hw);
    }
    const was = last[i];
    if (was) {
      const turn = Math.abs(Math.atan2(Math.sin(pose.yaw - was[2]), Math.cos(pose.yaw - was[2])));
      // no teleporting, and never turning on the spot
      jump = Math.max(jump, Math.hypot(pose.x - was[0], pose.z - was[1]) - boat.speed * STEP, turn - 0.6);
    }
    last[i] = [pose.x, pose.z, pose.yaw];
  });
  for (let i = 0; i < fleet.length; i++) {
    const hi = BOAT_SIZE[fleet[i].kind];
    for (let j = i + 1; j < fleet.length; j++) {
      const hj = BOAT_SIZE[fleet[j].kind];
      if (Math.abs(keels[i][0] - keels[j][0]) > 300 || Math.abs(keels[i][1] - keels[j][1]) > 300) continue;
      between = Math.min(between, keelGap(keels[i], keels[j]) - hi.hw - hj.hw);
    }
    if (t % 2 === 0)
      for (const b of buoys) {
        const k = keels[i];
        if (Math.abs(k[0] - b.x) > 200 || Math.abs(k[1] - b.z) > 200) continue;
        buoyGap = Math.min(buoyGap, keelGap(k, [b.x - 0.1, b.z, b.x + 0.1, b.z]) - hi.hw - 1.6);
      }
  }
}
check('every boat stays on the water, clear of land, bridge and piers', shore > 5, `closest ${shore.toFixed(1)} m`);
check('moving boats stay off the dock', dock > 5, `closest ${dock.toFixed(1)} m`);
check('boats never run into each other', between > 3, `closest ${between.toFixed(1)} m`);
check('boats pass the buoys', buoyGap > 0.5, `closest ${buoyGap.toFixed(1)} m`);
check('boats sail smoothly', jump < 0.01, jump.toFixed(3));
check('positions are numbers', finite);

// ---------------------------------------------------------------- what is drawn
const scene = new THREE.Scene();
const props = buildPropMeshes(layout, new THREE.Scene());
const harbor = buildHarbor(scene, L, props.mats);
let calls = 0, tris = 0;
const meshes: THREE.Mesh[] = [];
scene.traverse((o) => {
  const m = o as THREE.Mesh & Partial<THREE.InstancedMesh>;
  if (!m.isMesh) return;
  meshes.push(m);
  calls++;
  const g = m.geometry;
  tris += ((g.index ? g.index.count : g.attributes.position.count) / 3) * (m.isInstancedMesh ? m.count! : 1);
});
// (boats and buoys are drawn with the city's other solid things)
const batch = props.mats.stillBatch;
const afloat = batch.patches.filter((p) => p.reach);
for (const p of afloat) tris += batch.geometryOf(p.levels[0].shape).index!.count / 3;
check('every boat and buoy is drawn', afloat.length === fleet.length + buoySpots(L).length && afloat.every((p) => !p.away), `${afloat.length}`);
check('only a few draw calls', calls <= 6, `${calls}`);
check('well inside the triangle budget', tris < 300_000, `${Math.round(tris)}`);
let nan = 0;
const scan = (a: ArrayLike<number>) => {
  for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) nan++;
};
const place = new THREE.Matrix4();
let apart = 0;
for (const t of [0, 17.3, 999, 86_400.5]) {
  for (let i = 0; i < 4; i++) harbor.update(t); // (each boat has its turn)
  afloat.slice(0, fleet.length).forEach((p) => {
    batch.matrixOf(p.first, place);
    scan(place.elements);
    // drawn where it sails
    let near = Infinity;
    for (const b of fleet) {
      boatPose(b, t, pose);
      near = Math.min(near, Math.hypot(place.elements[12] - pose.x, place.elements[14] - pose.z));
    }
    apart = Math.max(apart, near);
  });
  for (const m of meshes) {
    for (const a of Object.values(m.geometry.attributes)) scan((a as THREE.BufferAttribute).array);
    const inst = m as THREE.InstancedMesh;
    if (inst.isInstancedMesh) scan(inst.instanceMatrix.array);
  }
}
check('nothing is NaN', nan === 0, `${nan}`);
check('boats are drawn where they sail', apart < 0.01, `${apart.toFixed(3)} m off`);

for (const [name, src, given] of [
  ['wake foam', WAKE_FRAG, { uTime: 'const float', uFoamColor: 'const vec3', vFoam: 'const float', vW: 'const vec3', cameraPosition: 'const vec3' }],
  ['gulls', GULL_FRAG, { uBody: 'const vec3', uWing: 'const vec3', uEnd: 'const vec3', vTip: 'const float' }],
] as const) {
  // (the little compiler has no discard: drop that line)
  const body = src.replace(/^\s*(uniform|varying|#include|if .*discard).*$/gm, '');
  try {
    compileGLSL(G_CORE + body, { ...given, gl_FragColor: 'vec4' });
    check(`shader ${name}`, true);
  } catch (e) {
    check(`shader ${name}`, false, (e as Error).message);
  }
}

console.log(failed ? `\n${failed} FAILED` : '\nHARBOUR OK');
process.exit(failed ? 1 : 0);
