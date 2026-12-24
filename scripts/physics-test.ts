// Headless checks for travelling blasts, cars on springs, and litter in the wind.
//   npx tsx scripts/physics-test.ts
import * as THREE from 'three';
import { Litter } from '../src/fx/Litter';
import { Batch } from '../src/world/Batch';
import { ALARM, BLAST, BLAST_AGE, blastFrom, packLean, stepBlasts } from '../src/world/Blasts';
import { buildCityCollision, generateCity, makeSurfaceHeight } from '../src/world/City';
import { Traffic } from '../src/world/Traffic';

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
  if (!ok) failures++;
}
const deg = THREE.MathUtils.radToDeg;
const layout = generateCity();

// ---------------------------------------------------------------- what the shader is told
{
  const read = (x: number) => {
    const f = Math.fround(x) - 16;
    const code = Math.floor(f / 32);
    return [(f % 32) / 31, (((code % 256) - 128) * 0.12) / 127, ((Math.floor(code / 256) - 128) * 0.12) / 127];
  };
  let worst = 0;
  for (let i = 0; i < 2000; i++) {
    const [b, p, r] = [Math.random(), (Math.random() - 0.5) * 0.24, (Math.random() - 0.5) * 0.24];
    const back = read(packLean(b, p, r));
    worst = Math.max(worst, Math.abs(back[0] - b) / 20, Math.abs(back[1] - p), Math.abs(back[2] - r));
  }
  check('brake lights and lean survive the trip to the graphics card', worst < 0.0021 && packLean(1, 9, 9) < 2 ** 24, `off by ${worst.toFixed(4)} at most`);
}

// ---------------------------------------------------------------- blasts
{
  blastFrom(new THREE.Vector3(1, 0, 0), 1);
  for (let i = 0; i < 6; i++) blastFrom(new THREE.Vector3(100 + i, 0, 0), 0.1);
  check('small bangs never push out a big one', BLAST.value.some((b) => b.x === 1 && b.w === 1));
  ALARM.value.z = 3;
  for (let i = 0; i < 400; i++) stepBlasts(1 / 60);
  check('blasts and alarms die away', BLAST.value.every((b) => b.w === 0) && ALARM.value.z === 0 && BLAST_AGE.value.every((a) => a > 5));
}

// ---------------------------------------------------------------- cars on their springs
for (const rate of [30, 143]) {
  const batch = new Batch(new THREE.Scene(), new THREE.MeshStandardMaterial(), [['normal', 3], ['color', 3], ['aKind', 1]]);
  const traffic = new Traffic(layout, { stillBatch: batch });
  const cam = new THREE.Vector3(20, 40, 30);
  const hero = new THREE.Vector3(20, 60, 60);
  let dive = 0;
  let squat = 0;
  let most = 0;
  let wrong = 0;
  let bends = 0;
  let still = 0;
  let waiting = 0;
  let bad = false;
  for (let t = 0; t < 50; t += 1 / rate) {
    traffic.update(1 / rate, t, hero, [], cam);
    for (const v of traffic.vehicles) {
      if (!v.active || Math.hypot(v.x - cam.x, v.z - cam.z) > 100) continue;
      if (!Number.isFinite(v.pitch + v.roll)) bad = true;
      dive = Math.min(dive, v.pitch);
      squat = Math.max(squat, v.pitch);
      most = Math.max(most, Math.abs(v.roll));
      // half way round a bend: turning right (toward -x of the car) it leans to the left
      if (v.cur.junction && v.cur.turn && v.v > 3 && Math.abs(v.u - v.len / 2 - v.cur.l1 - v.cur.arc * 0.7) < 0.6 && v.cur.arc > 6) {
        bends++;
        if (v.roll * (v.cur.turn === 1 ? -1 : 1) < 0) wrong++;
      }
      if (v.v === 0 && v.wait > 4) {
        waiting++;
        still = Math.max(still, Math.abs(v.pitch) + Math.abs(v.roll));
      }
    }
  }
  check(`${rate} fps: noses dip on the brakes, lift pulling away`, deg(dive) < -0.8 && deg(dive) > -6 && deg(squat) > 0.6 && deg(squat) < 4, `${deg(dive).toFixed(1)}° and ${deg(squat).toFixed(1)}°`);
  check(`${rate} fps: they lean out of bends`, bends > 3 && wrong < bends * 0.15 && deg(most) < 6.5 && !bad, `${bends - wrong} of ${bends} looks, at most ${deg(most).toFixed(1)}°`);
  check(`${rate} fps: and stand level once stopped`, waiting > 0 && deg(still) < 0.15, `${deg(still).toFixed(2)}° left`);
}

// ---------------------------------------------------------------- leaves and paper
{
  const world = buildCityCollision(layout);
  const surface = makeSurfaceHeight(layout);
  const litter = new Litter(new THREE.Scene(), world, surface);
  // over the middle of a crossing
  const b = layout.blocks[40];
  const hero = new THREE.Vector3(b.maxX + 9, 40, b.maxZ + 9);
  const air = { wash: new THREE.Vector4(), hero, vel: new THREE.Vector3() };
  const run = (s: number, each?: () => void) => {
    for (let t = 0; t < s; t += 1 / 60) {
      litter.update(1 / 60, air);
      each?.();
    }
  };
  const up = () => litter.awake.reduce((n, a) => n + a, 0);
  run(1.5);
  const p = litter.pos;
  const at = (i: number) => p.subarray(i * 3, i * 3 + 3);
  const all = Array.from({ length: litter.count }, (_, i) => i);
  const laid = all.filter((i) => p[i * 3] < 1e5);
  const flat = laid.every((i) => Math.abs(at(i)[1] - surface(at(i)[0], at(i)[2])) < 0.03);
  check('leaves lie on the street and pavement, and stay put', laid.length > 480 && flat && up() === 0, `${laid.length} of ${litter.count}`);
  // hovering low over them
  hero.y = 4;
  air.wash.set(hero.x, 0, hero.z, 0.9);
  const before = laid.filter((i) => Math.hypot(at(i)[0] - hero.x, at(i)[2] - hero.z) < 5).length;
  let high = 0;
  run(2.5, () => (high = Math.max(high, ...laid.map((i) => at(i)[1]))));
  const after = laid.filter((i) => Math.hypot(at(i)[0] - hero.x, at(i)[2] - hero.z) < 5).length;
  check('the jets blow them away', before > 0 && after < before && high > 0.6 && high < 9, `${before} under him, then ${after}; up to ${high.toFixed(1)} m high`);
  air.wash.w = 0;
  hero.y = 40;
  litter.gust(new THREE.Vector3(hero.x, 1, hero.z), 1);
  const thrown = up();
  high = 0;
  run(0.8, () => (high = Math.max(high, ...laid.map((i) => at(i)[1]))));
  run(16);
  const inside = laid.filter((i) => {
    let hit = false;
    const [x, y, z] = at(i);
    world.query(x, z, x, z, (q) => (hit ||= x > q.minX + 0.05 && x < q.maxX - 0.05 && z > q.minZ + 0.05 && z < q.maxZ - 0.05 && y < q.maxY - 0.1 && y > q.minY));
    return hit;
  }).length;
  check('a blast throws them up, and they settle again', thrown > 10 && high > 1.2 && high < 14 && up() < 3 && inside === 0, `${thrown} thrown, ${high.toFixed(1)} m high, ${up()} still moving after 16 s, ${inside} inside walls`);
  const t0 = performance.now();
  litter.gust(new THREE.Vector3(hero.x, 1, hero.z), 2);
  run(2);
  console.log(`      (${((performance.now() - t0) / 120).toFixed(3)} ms a frame with everything in the air)`);
  check('nothing goes missing', p.every(Number.isFinite));
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll physics checks passed');
process.exit(failures ? 1 : 0);
