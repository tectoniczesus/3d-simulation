// Headless physics test: runs the real player code against the real city with
// scripted inputs and prints what happened. Run with: npm run sim
import * as THREE from 'three';
import { CONFIG } from '../src/config';
import type { Controls } from '../src/core/Input';
import { buildCityCollision, generateCity } from '../src/world/City';
import { Player, type View } from '../src/player/Player';
import { J } from '../src/player/Ragdoll';

const layout = generateCity();
const world = buildCityCollision(layout);
const dt = 1 / CONFIG.physicsHz;

class FakeControls implements Controls {
  down = new Set<string>();
  pressed = new Set<string>();
  hold(code: string) {
    if (!this.down.has(code)) this.pressed.add(code);
    this.down.add(code);
  }
  let(code: string) {
    this.down.delete(code);
  }
  isDown(c: string) {
    return this.down.has(c);
  }
  wasPressed(c: string) {
    return this.pressed.has(c);
  }
}

function makeView(yaw: number, pitch: number, player: Player): View {
  const forward = new THREE.Vector3(
    -Math.sin(yaw) * Math.cos(pitch),
    Math.sin(pitch),
    -Math.cos(yaw) * Math.cos(pitch),
  );
  const position = player.pos.clone().add(new THREE.Vector3(0, 1.9, 0)).addScaledVector(forward, -6);
  return { yaw, position, forward };
}

function run(player: Player, input: FakeControls, seconds: number, yaw: number, pitch = 0, each?: (t: number) => void) {
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i++) {
    player.prevPos.copy(player.pos);
    player.step(dt, input, makeView(yaw, pitch, player));
    input.pressed.clear();
    each?.(i * dt);
  }
}

function insideAnyBox(p: THREE.Vector3) {
  const y = p.y + 0.9;
  return world.boxes.some(
    (b) => p.x > b.minX + 0.05 && p.x < b.maxX - 0.05 && p.z > b.minZ + 0.05 && p.z < b.maxZ - 0.05 && y > b.minY && y < b.maxY,
  );
}

let failures = 0;
function check(name: string, ok: boolean, detail: string) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  — ${detail}`);
  if (!ok) failures++;
}
const fmt = (v: THREE.Vector3) => `(${v.x.toFixed(1)}, ${v.y.toFixed(1)}, ${v.z.toFixed(1)})`;

console.log(`city: ${layout.buildings.length} boxes, half size ${layout.halfSize} m, spawn ${fmt(layout.spawn)}`);

// 1. spawn on the roof and settle
{
  const input = new FakeControls();
  const p = new Player(world, layout.spawn);
  run(p, input, 1, 0);
  check('lands on spawn roof', p.state === 'grounded' && Math.abs(p.pos.y - (layout.spawn.y - 0.5)) < 0.2, `state=${p.state} pos=${fmt(p.pos)}`);
}

// 2. walk along the street, then into buildings: never ends up inside a box
{
  const input = new FakeControls();
  const p = new Player(world, new THREE.Vector3(0, 0, 0));
  input.hold('KeyW');
  input.hold('ShiftLeft');
  let inside = 0;
  run(p, input, 3, 0, 0, () => insideAnyBox(p.pos) && inside++);
  const ranDist = Math.abs(p.pos.z);
  run(p, input, 4, Math.PI / 2, 0, () => insideAnyBox(p.pos) && inside++); // turn left, run into a building
  check('street running', ranDist > 40, `ran ${ranDist.toFixed(1)} m in 3 s`);
  check('no clipping into buildings', inside === 0, `steps inside a box: ${inside}, final ${fmt(p.pos)} state=${p.state}`);
}

// 3. swing chain down the street
{
  const input = new FakeControls();
  const p = new Player(world, new THREE.Vector3(0, 40, 200));
  p.vel.set(0, 0, -15);
  let attaches = 0;
  let maxSpeed = 0;
  let minY = Infinity;
  let streetHits = 0;
  let inside = 0;
  let last = p.state;
  const start = p.pos.clone();
  const t0Phase = 1.4; // hold
  for (let cycle = 0; cycle < 8; cycle++) {
    input.hold('Mouse0');
    input.hold('KeyW');
    run(p, input, t0Phase, 0, 0, () => {
      if (p.state === 'swinging' && last !== 'swinging') attaches++;
      if (p.state === 'grounded' && p.pos.y < 1) streetHits++;
      if (insideAnyBox(p.pos)) inside++;
      last = p.state;
      maxSpeed = Math.max(maxSpeed, p.speed);
      minY = Math.min(minY, p.pos.y);
    });
    input.let('Mouse0');
    run(p, input, 0.45, 0, 0, () => {
      if (p.state === 'grounded' && p.pos.y < 1) streetHits++;
      if (insideAnyBox(p.pos)) inside++;
      last = p.state;
      minY = Math.min(minY, p.pos.y);
    });
  }
  const traveled = start.distanceTo(p.pos);
  check('swing chain attaches', attaches >= 5, `attached ${attaches}/8 times`);
  check('swing chain travels', traveled > 200, `traveled ${traveled.toFixed(0)} m in ${(8 * 1.85).toFixed(1)} s, max speed ${maxSpeed.toFixed(1)} m/s`);
  check('swing chain never hits the street', streetHits === 0 && minY > 1, `street steps ${streetHits}, min height ${minY.toFixed(1)} m, end ${fmt(p.pos)} ${p.state}`);
  check('swing no clipping', inside === 0, `steps inside a box: ${inside}`);
}

// 4. dive then swing: speed carries over
{
  const input = new FakeControls();
  const p = new Player(world, new THREE.Vector3(0, 150, 300));
  input.hold('KeyC');
  run(p, input, 2.2, 0, -0.6);
  const diveSpeed = p.speed;
  input.let('KeyC');
  input.hold('Mouse0');
  let maxSwing = 0;
  let attached = false;
  run(p, input, 1.5, 0, 0, () => {
    if (p.state === 'swinging') attached = true;
    maxSwing = Math.max(maxSwing, p.speed);
  });
  check('dive builds speed', diveSpeed > 45, `dive speed ${diveSpeed.toFixed(1)} m/s at height ${p.pos.y.toFixed(0)}`);
  check('dive into swing keeps speed', attached && maxSwing > 35, `attached=${attached}, max swing speed ${maxSwing.toFixed(1)} m/s, state ${p.state}`);
}

// 5. wall climb: run at a building, climb to the top, end up on the roof
{
  // pick a tall-ish building next to the x=0 street
  const b = world.boxes
    .filter((b) => b.minY === 0 && Math.abs(b.minX - (CONFIG.city.streetWidth / 2 + CONFIG.city.sidewalk)) < 0.5 && b.maxY > 30 && b.maxY < 90)
    .sort((a, b) => Math.abs(a.minZ) - Math.abs(b.minZ))[0];
  const input = new FakeControls();
  const startZ = (b.minZ + b.maxZ) / 2;
  const p = new Player(world, new THREE.Vector3(b.minX - 6, 0, startZ));
  input.hold('KeyW');
  input.hold('ShiftLeft');
  let wallTime = 0;
  // yaw so that forward = +x: forward = (-sin(yaw), 0, -cos(yaw)) -> yaw = -PI/2
  run(p, input, 12, -Math.PI / 2, 0, () => p.state === 'wallrun' && (wallTime += dt));
  const onRoof = p.pos.y > b.maxY - 0.5 && p.pos.x > b.minX;
  check('wall climb to roof', wallTime > 1 && onRoof, `building height ${b.maxY.toFixed(0)} m, wall time ${wallTime.toFixed(1)} s, end ${fmt(p.pos)} ${p.state}`);

  // 6. zip from the street to a wall high up, then cling
  const q = new Player(world, new THREE.Vector3(b.minX - 30, 0, startZ));
  const zin = new FakeControls();
  run(q, zin, 0.3, -Math.PI / 2, 0);
  zin.hold('KeyE');
  // camera looks up the wall
  let zipped = false;
  run(q, zin, 0.05, -Math.PI / 2, 0.5);
  zin.let('KeyE');
  run(q, zin, 3, -Math.PI / 2, 0.5, () => q.state === 'zipping' && (zipped = true));
  check('zip to wall then cling', zipped && q.state === 'wallrun' && q.pos.y > 5, `end ${fmt(q.pos)} ${q.state}`);
}


// 7. freefall, hard landing -> ragdoll, settle, get up
{
  const input = new FakeControls();
  const p = new Player(world, new THREE.Vector3(0, 200, 160));
  let freefall = false;
  let ragdolled = false;
  let jointBelowGround = 0;
  let maxStretch = 0;
  const rest = p.ragdoll.p.map(() => 0);
  void rest;
  run(p, input, 10, 0, 0, () => {
    if (p.state === 'freefall') freefall = true;
    if (p.state === 'ragdoll') {
      ragdolled = true;
      for (const j of p.ragdoll.p) if (j.y < 0.05) jointBelowGround++;
      maxStretch = Math.max(maxStretch, p.ragdoll.p[J.shL].distanceTo(p.ragdoll.p[J.elL]) / 0.33 - 1);
    }
  });
  check('freefall when falling from high up', freefall, `freefall seen=${freefall}`);
  check('hard landing ragdolls', ragdolled && p.state === 'ragdoll', `state ${p.state}`);
  check('ragdoll stays above ground and holds together', jointBelowGround === 0 && maxStretch < 0.15, `joints below ground: ${jointBelowGround}, max bone stretch ${(maxStretch * 100).toFixed(0)}%`);
  check('ragdoll settles', p.ragdoll.stillTime > 1, `still for ${p.ragdoll.stillTime.toFixed(1)} s, pelvis y ${p.ragdoll.p[J.pelvis].y.toFixed(2)}`);
  input.hold('Space');
  run(p, input, 0.5, 0);
  check('Space gets up from ragdoll', p.state === 'grounded' && p.pos.y < 0.1, `state ${p.state} pos ${fmt(p.pos)}`);
}

// 8. perfect landing: Space just before a hard impact -> no ragdoll
{
  const input = new FakeControls();
  const p = new Player(world, new THREE.Vector3(0, 120, 160));
  p.vel.set(0, 0, -10);
  let ragdolled = false;
  let pressed = false;
  run(p, input, 8, 0, 0, () => {
    if (!pressed && p.pos.y < 3 && p.vel.y < -20) {
      input.hold('Space');
      pressed = true;
    }
    if (p.state === 'ragdoll') ragdolled = true;
  });
  check('perfect landing avoids ragdoll', pressed && !ragdolled, `pressed=${pressed}, ragdolled=${ragdolled}, state ${p.state}`);
}

// 9. medium landing with forward speed -> roll that keeps momentum
{
  const input = new FakeControls();
  const p = new Player(world, new THREE.Vector3(0, 12, 160));
  p.vel.set(0, 0, -18);
  input.hold('KeyW');
  let rolled = false;
  let speedAfterRoll = 0;
  run(p, input, 2, 0, 0, () => {
    if (p.state === 'rolling') {
      rolled = true;
      speedAfterRoll = Math.max(speedAfterRoll, Math.hypot(p.vel.x, p.vel.z));
    }
  });
  check('medium landing rolls and keeps speed', rolled && speedAfterRoll > 18, `rolled=${rolled}, speed during roll ${speedAfterRoll.toFixed(1)} m/s, end ${p.state}`);
}

// 10. ragdoll thrown at a building does not go through it
{
  const b = world.boxes.find((b) => b.minY === 0 && b.maxY > 40 && b.minX > 9 && b.minX < 14)!;
  const p = new Player(world, new THREE.Vector3(b.minX - 15, 20, (b.minZ + b.maxZ) / 2));
  p.vel.set(60, 2, 0);
  p.startRagdoll(p.vel, dt);
  let inside = 0;
  const input = new FakeControls();
  run(p, input, 3, 0, 0, () => {
    for (const j of p.ragdoll.p) if (j.x > b.minX + 0.05 && j.y > 0.05 && j.y < b.maxY - 0.05 && j.z > b.minZ + 0.05 && j.z < b.maxZ - 0.05) inside++;
  });
  check('ragdoll collides with walls', inside === 0, `joint-steps inside the building: ${inside}, pelvis ${fmt(p.ragdoll.p[J.pelvis])}`);
}

// 11. G = go limp, Space in the air = recover
{
  const input = new FakeControls();
  const p = new Player(world, new THREE.Vector3(0, 150, 160));
  input.hold('KeyG');
  run(p, input, 1, 0);
  const limp = p.state === 'ragdoll';
  input.let('KeyG');
  input.hold('Space');
  run(p, input, 0.1, 0);
  check('G ragdolls, Space recovers mid-air', limp && p.state !== 'ragdoll' && p.pos.y > 50, `limp=${limp}, state ${p.state}, height ${p.pos.y.toFixed(0)}`);
}

// 12. small rooftop box gets vaulted, not climbed
{
  const prop = world.boxes.find((b) => b.minY > 10 && b.maxY - b.minY < 1.3 && b.maxX - b.minX > 2.5)!;
  const roof = world.boxes.find((b) => b.maxY === prop.minY && b.minX <= prop.minX && b.maxX >= prop.maxX && b.minZ <= prop.minZ && b.maxZ >= prop.maxZ)!;
  const cz = (prop.minZ + prop.maxZ) / 2;
  const startX = Math.max(roof.minX + 1, prop.minX - 5);
  const p = new Player(world, new THREE.Vector3(startX, prop.minY + 0.05, cz));
  const input = new FakeControls();
  run(p, input, 0.3, -Math.PI / 2);
  input.hold('KeyW');
  input.hold('ShiftLeft');
  let climbed = false;
  let onTop = false;
  run(p, input, 1.2, -Math.PI / 2, 0, () => {
    if (p.state === 'wallrun') climbed = true;
    if (p.pos.y >= prop.maxY - 0.05 && p.pos.x > prop.minX) onTop = true;
  });
  check('vault over small ledge', onTop && !climbed, `box height ${(prop.maxY - prop.minY).toFixed(2)} m, got on top=${onTop}, wall-climbed=${climbed}`);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
