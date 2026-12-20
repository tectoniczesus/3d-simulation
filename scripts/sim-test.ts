// Headless physics test: runs the real player code against the real city with
// scripted inputs and prints what happened. Run with: npm run sim
import * as THREE from 'three';
import { CONFIG } from '../src/config';
import type { Controls } from '../src/core/Input';
import { buildCityCollision, generateCity } from '../src/world/City';
import { Player, type View } from '../src/player/Player';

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

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
