// Headless checks of real impacts: cars, traffic lights and lamp posts breaking when hit.
//   npx tsx scripts/impact-test.ts
import * as THREE from 'three';
import { CONFIG } from '../src/config';
import { buildCityCollision, generateCity } from '../src/world/City';
import { buildPropMeshes } from '../src/world/Props';
import { Traffic } from '../src/world/Traffic';
import { lampSpots } from '../src/world/Streets';
import { Player } from '../src/player/Player';
import { Wreckage, type Smash } from '../src/physics/Wreckage';
import { KINDS, modelOf } from '../src/physics/models';
import { Body } from '../src/physics/RigidBody';
import { World } from '../src/world/Collision';

let seed = 7;
Math.random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  - ${detail}` : ''}`);
  if (!ok) failures++;
}

const layout = generateCity();
const mat = new THREE.MeshStandardMaterial();
const mats = { still: mat, wind: mat };
/** a fresh city, hero and wreckage */
function city(traffic = false) {
  const scene = new THREE.Scene();
  const world = buildCityCollision(layout);
  const props = buildPropMeshes(layout, scene);
  const tr = traffic ? new Traffic(scene, layout, mats) : null;
  const w = new Wreckage(scene, world, layout, props, tr);
  const player = new Player(world, layout.spawn);
  const smashes: Smash[] = [];
  w.onSmash = (s) => smashes.push(s);
  const keys = new Set<string>();
  const input = { isDown: (k: string) => keys.has(k), wasPressed: () => false };
  const view = { yaw: 0, position: new THREE.Vector3(), forward: new THREE.Vector3(0, 0, -1) };
  let t = 0;
  const run = (secs: number, each?: () => void, hero = true) => {
    for (let i = 0; i < Math.round(secs * 60); i++) {
      if (hero) for (let k = 0; k < 2; k++) player.step(1 / 120, input as any, view as any);
      t += 1 / 60;
      tr?.update(1 / 60, t, player.pos, [], player.pos);
      w.update(1 / 60, player.pos, player.vel, player.state === 'ragdoll', player.pos);
      each?.();
    }
  };
  const fly = (from: THREE.Vector3, vel: THREE.Vector3) => {
    player.pos.copy(from);
    player.prevPos.copy(from);
    player.vel.copy(vel);
    (player as any).state = 'flight';
    player.flightDir.copy(vel).normalize();
    view.forward.copy(player.flightDir);
    view.yaw = Math.atan2(-vel.x, -vel.z);
  };
  return { world, w, player, smashes, keys, run, fly, view, tr, props };
}

// ---------------------------------------------------------------- the pieces
{
  const t0 = performance.now();
  const counts: string[] = [];
  let whole = true;
  let slowest = 0;
  for (let k = 0; k < KINDS; k++) {
    const t = performance.now();
    const m = modelOf(k);
    slowest = Math.max(slowest, performance.now() - t);
    counts.push(`${m.frags.length}`);
    // every piece must hold on to the rest
    const ids = new Set([m.frags[0].id]);
    for (let n = 0; n < 40; n++) for (const [a, b] of m.joints) if (ids.has(a) || ids.has(b)) ids.add(a).add(b);
    if (ids.size !== m.frags.length) whole = false;
  }
  const verts = Array.from({ length: KINDS }, (_, k) => modelOf(k).frags.reduce((s, f) => s + f.kind.length, 0) / 3);
  check('every car, bus, truck, light and lamp is cut into pieces that fit together', whole && counts.every((c) => +c >= 6), `pieces ${counts.join(' ')}, triangles ${verts.join(' ')}, ${(performance.now() - t0).toFixed(0)} ms in all, slowest ${slowest.toFixed(0)} ms`);
}

// ---------------------------------------------------------------- the physics engine
{
  // a crate dropped at an angle: bounces, tips over, and lies still on the ground
  const world = new World();
  const c = new THREE.BoxGeometry(1, 0.6, 1.8).getAttribute('position').array as Float32Array;
  const b = new Body([c], 200);
  b.pos.set(0, 6, 0);
  b.rot.setFromEuler(new THREE.Euler(0.5, 0.3, 0.8));
  b.vel.set(6, 0, 0);
  let gained = 0;
  let last = Infinity;
  let deepest = 0;
  let secs = 0;
  for (let i = 0; i < 600 && !b.asleep; i++) {
    b.step(1 / 60, world);
    const e = b.energy() + b.mass * CONFIG.gravity * b.pos.y;
    gained = Math.max(gained, e - last);
    last = e;
    for (let k = 0; k < b.points.length; k += 3) deepest = Math.max(deepest, -new THREE.Vector3().fromArray(b.points, k).applyQuaternion(b.rot).add(b.pos).y);
    secs += 1 / 60;
  }
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(b.rot.clone().invert());
  const flat = Math.max(Math.abs(up.x), Math.abs(up.y), Math.abs(up.z));
  check('a dropped crate tumbles and settles flat', b.asleep && flat > 0.995 && deepest < 0.12, `at rest after ${secs.toFixed(1)} s, lying flat to ${((Math.acos(Math.min(1, flat)) * 180) / Math.PI).toFixed(1)} deg, sank at most ${(deepest * 100).toFixed(0)} cm`);
  check('bouncing never makes energy', gained < 200 * 30 * 0.02, `largest gain in a frame ${gained.toFixed(0)} J of ${(200 * 30 * 6).toFixed(0)} J`);
}

/** a parked car with clear road beside it, and which way out from the kerb */
const cars = layout.props.filter((p) => p.kind === 'car' && Math.abs(p.x) < 500 && Math.abs(p.z) < 500 && p.v === 0 && Math.abs(Math.sin(p.yaw)) < 0.2);
const roadSide = (p: { x: number; z: number }) => {
  const near = layout.blocks.reduce((b, c) => (Math.hypot((c.minX + c.maxX) / 2 - p.x, (c.minZ + c.maxZ) / 2 - p.z) < Math.hypot((b.minX + b.maxX) / 2 - p.x, (b.minZ + b.maxZ) / 2 - p.z) ? c : b));
  return Math.sign(p.x - (near.minX + near.maxX) / 2);
};
const boxAt = (w: World, i: number) => {
  let there = false;
  const b = w.boxes[i];
  w.query(b.minX, b.minZ, b.maxX, b.maxZ, (_, k) => (there ||= k === i));
  return there;
};
const resting = (w: Wreckage) => {
  let lowest = 9;
  let moving = 0;
  let nan = 0;
  const v = new THREE.Vector3();
  for (const p of w.pieces) {
    if (!p.body) continue;
    if (!p.body.asleep) moving++;
    if (!Number.isFinite(p.body.pos.x + p.body.rot.x)) nan++;
    for (let i = 0; i < p.body.points.length; i += 3) lowest = Math.min(lowest, v.fromArray(p.body.points, i).applyQuaternion(p.body.rot).add(p.body.pos).y);
  }
  return { lowest, moving, nan, n: w.pieces.length };
};

for (const [speed, name, pieces] of [
  [6, 'bumping', [0, 0]],
  [20, 'a hard knock at 20 m/s', [1, 7]],
  [45, 'a 45 m/s hit', [4, 16]],
  [100, 'a 100 m/s hit', [10, 40]],
] as const) {
  const p = cars[3];
  const c = city();
  const out = roadSide(p);
  c.fly(new THREE.Vector3(p.x + out * 3.2, 0.2, p.z), new THREE.Vector3(-out * speed, 0, 0));
  const before = new THREE.Vector3(-out * speed * CONFIG.impact.heroMass, 0, 0);
  let mom: THREE.Vector3 | null = null;
  let heroAfter = 0;
  c.w.onSmash = (s) => {
    c.smashes.push(s);
    if (mom) return;
    mom = c.w.momentum();
  };
  const step = c.player.step.bind(c.player);
  c.player.step = (...a) => {
    const had = c.smashes.length;
    step(...a);
    if (!had && c.smashes.length) heroAfter = c.player.vel.x;
  };
  const limp = { is: false };
  c.run(0.5, () => (limp.is ||= c.player.state === 'ragdoll'));
  if (pieces[1] === 0) {
    check(`${name} into a parked car leaves it standing`, c.w.pieces.length === 0 && c.smashes.length === 0);
    continue;
  }
  const s = c.smashes[0];
  const m = mom as THREE.Vector3 | null;
  const total = (m?.x ?? 0) + heroAfter * CONFIG.impact.heroMass;
  check(`${name} on a parked car: it comes apart as it should`, !!s && s.pieces >= pieces[0] && s.pieces <= pieces[1], `${s?.pieces} pieces, force ${s?.force.toFixed(0)}, hero ${speed} -> ${Math.abs(heroAfter).toFixed(0)} m/s${limp.is ? ', knocked limp' : ''}`);
  check(`${name}: momentum is handed over, not made up`, Math.abs(total - before.x) < Math.abs(before.x) * 0.08, `hero brought ${before.x.toFixed(0)}, wreck and hero have ${total.toFixed(0)} kg m/s`);
  if (speed === 100) check('hitting a car at 100 m/s wrecks the hero too', limp.is);
  if (speed === 20) check('the car keeps the hero on his feet at 20 m/s', !limp.is);
  c.run(9, undefined, false);
  const r = resting(c.w);
  if (process.env.DBG) for (const q of c.w.pieces) if (q.body && !q.body.asleep) console.log('moving', q.frags.map((f) => f.id).join(), q.body.pos.toArray().map((n) => n.toFixed(2)).join(), 'v', q.body.vel.length().toFixed(2), 'spin', q.body.spin.toArray().map((n) => n.toFixed(2)).join(), q.body.touching, 'knock', q.body.knock.toFixed(2), 'size', q.body.min.toArray().map((n) => n.toFixed(2)).join(), q.body.max.toArray().map((n) => n.toFixed(2)).join());
  check(`${name}: the pieces come to rest on the ground`, r.moving === 0 && r.nan === 0 && r.lowest > -0.12, `${r.n} lying there, ${r.moving} still moving, lowest point ${(r.lowest * 100).toFixed(0)} cm`);
}

{
  // coming down on a roof
  const p = cars[5];
  const c = city();
  c.fly(new THREE.Vector3(p.x, 4, p.z), new THREE.Vector3(0, -30, 0));
  c.run(0.4);
  const s = c.smashes[0];
  check('dropping onto a car crushes it where it stands', !!s && s.dir.y < -0.8 && Math.hypot(c.w.pieces.find((q) => q.big)!.body!.pos.x - p.x, c.w.pieces.find((q) => q.big)!.body!.pos.z - p.z) < 1.5, s ? `force ${s.force.toFixed(0)}, ${s.pieces} pieces` : 'nothing broke');
}

for (const kind of ['signal', 'lamp'] as const) {
  const sig = layout.props.filter((p) => p.kind === 'signal' && Math.abs(p.x) < 400 && Math.abs(p.z) < 400);
  const spot = kind === 'signal' ? sig[7] : lampSpots(layout).filter((s) => Math.abs(s.x) < 400 && Math.abs(s.z) < 400 && s.dx !== 0)[4];
  for (const v of [5, 30, 90]) {
    const c = city();
    const y = 1;
    // along the pavement (z), clear of the walls
    c.fly(new THREE.Vector3(spot.x, y, spot.z + 3), new THREE.Vector3(0, 0, -v));
    let after = NaN;
    c.w.onSmash = (s) => c.smashes.push(s);
    c.run(0.35, () => {
      if (Number.isNaN(after) && c.smashes.length) after = c.player.speed;
    });
    const name = kind === 'signal' ? 'traffic light' : 'street lamp';
    if (v === 5) {
      check(`a ${name} holds against a gentle bump`, !c.smashes.length);
      continue;
    }
    c.run(8, undefined, false);
    const r = resting(c.w);
    const s = c.smashes[0];
    const stump = c.w.pieces.filter((q) => !q.body).length;
    check(`a ${name} hit at ${v} m/s snaps and falls`, !!s && r.moving === 0 && r.lowest > -0.15 && stump === 1, `${s?.pieces} pieces, hero keeps ${after.toFixed(0)} m/s, foot still in the ground: ${stump === 1}, lowest ${(r.lowest * 100).toFixed(0)} cm, moving ${r.moving}`);
  }
}

{
  // a thrown car takes a traffic light with it, and both are wrecked
  const c = city();
  const sig = layout.props.filter((p) => p.kind === 'signal' && Math.abs(p.x) < 400 && Math.abs(p.z) < 400)[7];
  const p = layout.props.filter((q) => q.kind === 'car').reduce((a, b) => (Math.hypot(b.x - sig.x, b.z - sig.z) < Math.hypot(a.x - sig.x, a.z - sig.z) ? b : a));
  const box = [...c.world.propBox].find(([, i]) => layout.props[i] === p)![0];
  c.player.pos.set(sig.x + 30, 0, sig.z);
  const to = new THREE.Vector3(sig.x - p.x, 0, sig.z - p.z);
  const d = to.length();
  to.normalize();
  const w = c.w as any;
  w.smash(w.thingAt(box), new THREE.Vector3(p.x, 0.7, p.z).addScaledVector(to, -2), to, 0, 10);
  const thrown = c.w.pieces.find((q) => q.big)!.body!;
  thrown.vel.copy(to).multiplyScalar(20).setY(3);
  thrown.spin.set(0, 0, 0);
  c.run(4, undefined, false);
  check('a car thrown at a traffic light knocks it down', c.smashes.some((s) => s.kind === 7) && c.smashes[0].kind < 5, `car thrown ${d.toFixed(0)} m, then: ${c.smashes.slice(1).map((s) => (s.kind === 7 ? 'light' : s.kind === 8 ? 'lamp' : `car (${s.force.toFixed(0)})`)).join(', ')}`);
}

{
  // moving traffic is solid, breaks, and leaves the lane
  const c = city(true);
  const k = layout.blocks[Math.floor(layout.blocks.length / 2)];
  c.player.pos.set((k.minX + k.maxX) / 2, 30, k.maxZ + 9);
  c.run(4, () => {
    c.player.pos.set((k.minX + k.maxX) / 2, 30, k.maxZ + 9);
    c.player.vel.set(0, 0, 0);
  });
  const v = c.tr!.vehicles.filter((q) => q.active && q.type < 5 && Math.hypot(q.x - c.player.pos.x, q.z - c.player.pos.z) < 55)[0];
  const pose = c.tr!.pose(v, { x: 0, z: 0, yaw: 0 });
  const id = v.id;
  const side = new THREE.Vector3(Math.cos(pose.yaw), 0, -Math.sin(pose.yaw));
  const at = new THREE.Vector3(pose.x, 0.3, pose.z).addScaledVector(side, 2.4);
  const hit = { dist: 0, point: new THREE.Vector3(), normal: new THREE.Vector3(), box: 0, water: false };
  const seen = c.world.shoot(at.clone().setY(0.8).addScaledVector(side, 3), side.clone().negate(), 20, hit) && (hit as any).mover?.owner === v;
  c.fly(at, side.clone().multiplyScalar(-60));
  c.run(0.2);
  const s = c.smashes[0];
  check('a driving car is solid: shots hit it, and flying into it wrecks it', seen && !!s && s.kind === v.type && s.pieces > 5 && c.w.pieces.length > 5, `car ${id}: ${s?.pieces} pieces, seen by a shot ${seen}`);
  c.run(6, undefined, false);
  const r = resting(c.w);
  check('...and its pieces settle', r.nan === 0 && r.moving <= 1 && r.lowest > -0.15, `${r.n} pieces, ${r.moving} moving, lowest ${(r.lowest * 100).toFixed(0)} cm`);
}

{
  // a full repulsor shot throws a parked car
  const p = cars[8];
  const c = city();
  const out = roadSide(p);
  c.player.pos.set(p.x + out * 12, 0, p.z);
  c.run(0.05, undefined, false);
  c.w.blast(new THREE.Vector3(p.x + out * 0.9, 0.8, p.z), new THREE.Vector3(p.x + out * 12, 1.4, p.z), 1);
  const v = c.w.momentum().length() / 1400;
  check('a full repulsor blast wrecks and throws a car', c.smashes[0]?.pieces > 5 && v > 5 && v < 14, `${c.smashes[0]?.pieces} pieces, thrown at ${v.toFixed(1)} m/s`);
}

{
  // lots of wrecks: the count stays bounded, and far away the city mends itself
  const c = city();
  const hit = cars.slice(0, 26);
  let slow = 0;
  for (const p of hit) {
    const box = [...c.world.propBox].find(([, i]) => layout.props[i] === p)![0];
    const w = c.w as any;
    c.player.pos.set(p.x + 20, 0, p.z);
    const t = performance.now();
    w.smash(w.thingAt(box), new THREE.Vector3(p.x, 0.8, p.z), new THREE.Vector3(1, 0, 0), 9000, 80);
    slow = Math.max(slow, performance.now() - t);
    for (let i = 0; i < 12; i++) c.w.update(1 / 60, c.player.pos, c.player.vel, false, new THREE.Vector3(p.x, 5, p.z));
  }
  const most = c.w.pieces.length;
  const box = [...c.world.propBox].find(([, i]) => layout.props[i] === hit[0])![0];
  const goneNow = !boxAt(c.world, box);
  const far = new THREE.Vector3(5000, 0, 5000);
  for (let i = 0; i < 60 * 45; i += 6) c.w.update(0.1, far, new THREE.Vector3(), false, far);
  check('wreckage stays within bounds and the city mends far away', most < CONFIG.impact.maxPieces + 45 && goneNow && boxAt(c.world, box) && c.w.pieces.length === 0, `at most ${most} pieces, slowest break ${slow.toFixed(0)} ms, ${c.w.pieces.length} left after mending`);
}

{
  // sixty hits from anywhere at any speed: everything always comes to rest, on the ground
  let restless = 0;
  let sunk = 0;
  let longest = 0;
  const c = city();
  for (let n = 0; n < 60; n++) {
    const p = cars[n % cars.length];
    const box = [...c.world.propBox].find(([, i]) => layout.props[i] === p)![0];
    c.player.pos.set(p.x + 20, 0, p.z);
    const a = Math.random() * 6.28;
    const f = 12 + Math.random() * 90;
    const w = c.w as any;
    if (n && w.thingAt(box).broken) continue;
    w.smash(w.thingAt(box), new THREE.Vector3(p.x + Math.cos(a), 0.3 + Math.random(), p.z + Math.sin(a) * 2), new THREE.Vector3(-Math.cos(a), 0.3 * Math.random(), -Math.sin(a)).normalize(), f * 180, f);
    let t = 0;
    for (; t < 9 && c.w.pieces.some((q) => q.body && !q.body.asleep); t += 1 / 60) c.w.update(1 / 60, c.player.pos, c.player.vel, false, c.player.pos);
    longest = Math.max(longest, t);
    const r = resting(c.w);
    restless += r.moving;
    if (r.lowest < -0.12 || r.nan) sunk++;
    if (process.env.DBG) for (const q of c.w.pieces) if (q.body && !q.body.asleep) console.log('moving', q.frags.map((f) => f.id).join(), 'v', q.body.vel.length().toFixed(2), 'spin', q.body.spin.toArray().map((n) => n.toFixed(2)).join(), 'y', q.body.pos.y.toFixed(2), q.body.touching, 'knock', q.body.knock.toFixed(2));
    for (const q of c.w.pieces.slice()) (c.w as any).remove(q);
  }
  check('sixty random smashes: every piece settles on the ground', restless === 0 && sunk === 0, `${restless} restless, ${sunk} sank, longest ${longest.toFixed(1)} s`);
}

{
  // scraping along a wall: sparks and sound are fed, and stop afterwards
  const w = new World();
  w.addBox({ minX: 2, minY: 0, minZ: -400, maxX: 20, maxY: 90, maxZ: 400 });
  const p = new Player(w, new THREE.Vector3(0, 40, 200));
  p.pos.set(0, 40, 200);
  (p as any).state = 'flight';
  p.flightDir.set(0.2, 0, -1).normalize();
  p.vel.copy(p.flightDir).multiplyScalar(80);
  const view = { yaw: 0, position: new THREE.Vector3(), forward: p.flightDir.clone() };
  let most = 0;
  let frames = 0;
  const keys = { isDown: (k: string) => k === 'KeyW', wasPressed: () => false };
  for (let i = 0; i < 180; i++) {
    p.step(1 / 120, keys as any, view as any);
    most = Math.max(most, p.scrape);
    if (p.scrape > 0.1) frames++;
  }
  view.forward.set(-1, 0, 0);
  for (let i = 0; i < 90; i++) p.step(1 / 120, keys as any, view as any);
  check('grinding along a wall throws sparks for as long as it lasts', most > 0.6 && frames > 30 && p.scrape === 0 && p.scrapeNormal.x < -0.9, `strength ${most.toFixed(2)}, ${(frames / 120).toFixed(2)} s of 1.5 s, after leaving ${p.scrape.toFixed(2)}`);
}

console.log(failures ? `${failures} FAILED` : 'ALL PASS');
process.exit(failures ? 1 : 0);
