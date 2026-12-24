// Headless traffic check: a few minutes of simulated driving.
//   npx tsx scripts/traffic-test.ts
import * as THREE from 'three';
import { CONFIG } from '../src/config';
import { generateCity } from '../src/world/City';
import { LANES, lightFor, Traffic, TYPES, type Vehicle } from '../src/world/Traffic';
import { Batch } from '../src/world/Batch';
import { paintedCar, busGeometry, truckGeometry } from '../src/world/Cars';

let failed = false;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` - ${detail}` : ''}`);
  if (!ok) failed = true;
}

const layout = generateCity();
const PITCH = CONFIG.city.blockSize + CONFIG.city.streetWidth;
const HW = CONFIG.city.streetWidth / 2;
const half = layout.halfSize;
const newBatch = () => new Batch(new THREE.Scene(), new THREE.MeshStandardMaterial(), [['normal', 3], ['color', 3], ['aKind', 1]]);
const build = (stillBatch = newBatch()) => new Traffic(layout, { stillBatch });

// ---------------------------------------------------------------- models
const tris = TYPES.map((_, t) => (t === 5 ? busGeometry(false) : t === 6 ? truckGeometry(false) : paintedCar(t, false)));
check('model triangles (near)', tris.every((g) => g.index!.count / 3 < 2000), tris.map((g) => g.index!.count / 3).join(' '));
check(
  'models keep their collision sizes',
  tris.every((g, t) => {
    g.computeBoundingBox();
    const s = g.boundingBox!.getSize(new THREE.Vector3());
    // (mirrors stick out a little)
    return s.z < TYPES[t].L + 0.12 && s.x < TYPES[t].W + 0.55 && s.y < TYPES[t].H + 0.1 && g.boundingBox!.min.y > -0.02;
  }),
  tris.map((g) => g.boundingBox!.getSize(new THREE.Vector3()).toArray().map((n) => n.toFixed(2)).join('x')).join(' '),
);

// ---------------------------------------------------------------- driving
const off = (a: number) => Math.abs(a + half - PITCH * Math.round((a + half) / PITCH));
const pose = { x: 0, z: 0, yaw: 0 };
type Box = { x: number; z: number; ax: number; az: number; l: number; w: number; v: Vehicle };
/** do two rectangles on the ground overlap? (separating axes) */
function overlap(a: Box, b: Box) {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  for (const [nx, nz] of [[a.ax, a.az], [-a.az, a.ax], [b.ax, b.az], [-b.az, b.ax]]) {
    const ra = a.l * Math.abs(a.ax * nx + a.az * nz) + a.w * Math.abs(-a.az * nx + a.ax * nz);
    const rb = b.l * Math.abs(b.ax * nx + b.az * nz) + b.w * Math.abs(-b.az * nx + b.ax * nz);
    if (Math.abs(dx * nx + dz * nz) > ra + rb) return false;
  }
  return true;
}

const dt = 1 / 30;
// (at a high frame rate, cars far off only move every other frame)
for (const [rate, SECS] of [[30, 240], [143, 60]]) {
  const dt = 1 / rate;
  const traffic = build();
  const cam = new THREE.Vector3(20, 40, 30);
  const hero = new THREE.Vector3(20, 60, 60); // up in the air: no effect
  let offRoad = 0;
  let offLane = 0;
  let overlaps = 0;
  let reds = 0;
  let crossings = 0;
  let turns = 0;
  let speedSum = 0;
  let samples = 0;
  let maxWait = 0;
  let braked = 0;
  let minActive = 1e9;
  const stillFor = new Map<number, number>();
  let longestStill = 0;
  const notes: string[] = [];
  for (let f = 0; f < SECS * rate; f++) {
    const t = f * dt;
    const wasLink = traffic.vehicles.map((v) => (v.active && !v.cur.junction ? v.cur.key : -1));
    traffic.update(dt, t, hero, [], cam);
    const boxes: Box[] = [];
    let active = 0;
    for (const v of traffic.vehicles) {
      if (!v.active) continue;
      active++;
      if (v.cur.junction && wasLink[v.id] >= 0 && v.hasPrev && v.prev.key === wasLink[v.id]) {
        crossings++;
        if (v.cur.turn) turns++;
        if (lightFor(v.cur.dir, t) === 'red') {
          reds++;
          if (notes.length < 6) notes.push(`red: ${v.id} at t=${t.toFixed(2)} v=${v.v.toFixed(1)}`);
        }
      }
      const p = traffic.pose(v, pose);
      // no corner of the body over a kerb; on the straight, clear of the parked cars
      for (const [f0, s0] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        const x = p.x + (Math.sin(p.yaw) * f0 * v.len) / 2 + (Math.cos(p.yaw) * s0 * v.wid) / 2;
        const z = p.z + (Math.cos(p.yaw) * f0 * v.len) / 2 - (Math.sin(p.yaw) * s0 * v.wid) / 2;
        if ((off(x) > HW && off(z) > HW) || Math.abs(x) > half + HW || Math.abs(z) > half + HW) offRoad++;
      }
      if (!v.cur.junction && v.u > v.len && Math.min(off(p.x), off(p.z)) + v.wid / 2 > HW - 2.1) offRoad++;
      if (!v.cur.junction && v.u > v.len) {
        // the right-hand side of its street, in one of the two lanes
        const d = v.cur.dir;
        const centre = d % 2 === 0 ? p.z : p.x;
        const line = -half + PITCH * Math.round((centre + half) / PITCH);
        const right = (centre - line) * (d === 0 ? 1 : d === 2 ? -1 : d === 1 ? -1 : 1);
        if (Math.abs(right - LANES[v.cur.lane]) > 0.05) {
          offLane++;
          if (notes.length < 6) notes.push(`lane: ${v.id} dir ${d} at ${right.toFixed(2)}`);
        }
      }
      boxes.push({ x: p.x, z: p.z, ax: Math.sin(p.yaw), az: Math.cos(p.yaw), l: v.len / 2, w: v.wid / 2, v });
      speedSum += v.v;
      samples++;
      maxWait = Math.max(maxWait, v.wait);
      if (v.brake > 0.8) braked++;
      const s = v.v < 0.2 ? (stillFor.get(v.id) ?? 0) + dt : 0;
      stillFor.set(v.id, s);
      longestStill = Math.max(longestStill, s);
    }
    if (t > 1) minActive = Math.min(minActive, active);
    for (let i = 0; i < boxes.length && f % Math.round(rate / 30) === 0; i++)
      for (let j = i + 1; j < boxes.length; j++)
        if (overlap(boxes[i], boxes[j])) {
          overlaps++;
          const a = boxes[i].v;
          const b = boxes[j].v;
          const say = (v: Vehicle) => `${v.id}(len ${v.len} ${v.cur.junction ? 'junction' : 'link'} dir ${v.cur.dir} lane ${v.cur.lane} turn ${v.cur.turn}>${v.cur.exitLane} u ${v.u.toFixed(1)} node ${v.cur.node})`;
          if (notes.length < 12) notes.push(`overlap t=${t.toFixed(1)} ${say(a)} ${say(b)}`);
        }
  }
  for (const n of notes) console.log('  ', n);
  check(`plenty of traffic, ${rate} frames a second`, minActive >= 60 && traffic.vehicles.length <= 120, `never fewer than ${minActive} of ${traffic.vehicles.length}`);
  check(`stays on the road, ${rate} frames a second`, offRoad === 0, `${offRoad} frames off`);
  check(`keeps to its lane on the right, ${rate} frames a second`, offLane === 0, `${offLane} frames off`);
  check(`never overlaps another, ${rate} frames a second`, overlaps === 0, `${overlaps} overlapping pairs over ${SECS} s`);
  check(`never runs a red light, ${rate} frames a second`, reds === 0 && crossings > SECS * 2, `${reds} of ${crossings} crossings, ${turns} turns`);
  check(`keeps moving, ${rate} frames a second`, speedSum / samples > 4 && longestStill < 45, `mean ${(speedSum / samples).toFixed(1)} m/s, longest stand ${longestStill.toFixed(0)} s, longest at a line ${maxWait.toFixed(0)} s`);
  check(`brake lights come on, ${rate} frames a second`, braked > 0.05 * samples && braked < 0.7 * samples, `${((100 * braked) / samples).toFixed(0)}% of the time`);
}

// ---------------------------------------------------------------- the hero in the road
{
  const tr = build();
  const c = new THREE.Vector3(20, 40, 30);
  const air = new THREE.Vector3(0, 80, 0);
  tr.update(dt, 0, air, [], c);
  let stops = 0;
  let tried = 0;
  let worst = 0;
  let t = 0;
  for (let round = 0; round < 25; round++) {
    // stand in front of someone moving along a lane, with room to stop
    const v = tr.vehicles.find((q) => q.active && !q.cur.junction && q.v > 6 && q.cur.len - q.u > 14 && Math.hypot(q.x - c.x, q.z - c.z) < 200);
    if (!v) {
      for (let f = 0; f < 90; f++) tr.update(dt, (t += dt), air, [], c);
      continue;
    }
    const at = v.cur.sample(v.u + 13, { x: 0, z: 0 });
    const me = new THREE.Vector3(at.x, 1, at.z);
    tried++;
    let closest = 1e9;
    for (let f = 0; f < 90; f++) {
      tr.update(dt, (t += dt), me, [], c);
      closest = Math.min(closest, Math.hypot(v.x - me.x, v.z - me.z));
    }
    if (v.v < 0.2 && closest > 0.8) stops++;
    worst = Math.max(worst, v.v);
  }
  check('stops for the hero', tried >= 15 && stops === tried, `${stops} of ${tried} stopped short of him (fastest left ${worst.toFixed(1)} m/s)`);
  // and for someone crossing
  const v = tr.vehicles.find((q) => q.active && !q.cur.junction && q.v > 6 && q.cur.len - q.u > 14)!;
  const at = v.cur.sample(v.u + 13, { x: 0, z: 0 });
  for (let f = 0; f < 90; f++) tr.update(dt, (t += dt), air, [at], c);
  check('stops for people crossing', v.v < 0.2 && Math.hypot(v.x - at.x, v.z - at.z) > 0.8, `v ${v.v.toFixed(2)}, ${Math.hypot(v.x - at.x, v.z - at.z).toFixed(1)} m short`);
  for (let f = 0; f < 300; f++) tr.update(dt, (t += dt), air, [], c);
  check('drives on afterwards', v.v > 0.5 || !v.cur.junction);
}

// ---------------------------------------------------------------- flying across the city
{
  const tr = build();
  const c = new THREE.Vector3(-600, 40, 0);
  const h = new THREE.Vector3(-590, 38, 0);
  let low = 1e9;
  let popped = 0;
  const was: boolean[] = [];
  let ms = 0;
  for (let f = 0; f < 600; f++) {
    c.x += 2;
    h.x += 2;
    const before = tr.vehicles.map((v) => (v.active ? [v.x, v.z] : null));
    const t0 = performance.now();
    tr.update(1 / 30, f / 30, h, [], c);
    ms += performance.now() - t0;
    tr.vehicles.forEach((v, i) => {
      const moved = !before[i] || Math.hypot(v.x - before[i]![0], v.z - before[i]![1]) > 5;
      was[i] = v.active;
      // newly placed ahead of the camera and close: seen appearing
      if (f > 0 && v.active && moved && v.x > c.x && Math.hypot(v.x - c.x, v.z - c.z) < 200 && (v.x - c.x) / Math.hypot(v.x - c.x, v.z - c.z) > 0.3) popped++;
    });
    if (f > 60) low = Math.min(low, was.filter(Boolean).length);
  }
  check('traffic follows a fast camera', low >= 55, `never fewer than ${low}, ${(ms / 600).toFixed(2)} ms a frame`);
  check('nothing appears in view', popped === 0, `${popped} seen`);
}

console.log(failed ? '\nTRAFFIC FAILED' : '\nTRAFFIC OK');
process.exit(failed ? 1 : 0);
