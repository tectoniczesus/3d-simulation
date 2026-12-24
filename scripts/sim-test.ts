// Headless physics test: runs the real player code against the real city with
// scripted inputs and prints what happened. Run with: npm run sim
import * as THREE from 'three';
import { CONFIG } from '../src/config';
import type { Controls } from '../src/core/Input';
import { buildCityCollision, generateCity, makeGlassUniforms, makeSurfaceHeight } from '../src/world/City';
import { GlassBreaker } from '../src/fx/GlassBreaker';
import { Pedestrians } from '../src/world/Pedestrians';
import { Player, type View } from '../src/player/Player';
import { makeRayHit } from '../src/world/Collision';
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

// 3. take off, climb, hover steady
{
  const input = new FakeControls();
  const p = new Player(world, new THREE.Vector3(0, 0, 160));
  run(p, input, 0.3, 0);
  input.hold('Space');
  run(p, input, 3, 0);
  const climbed = p.pos.y;
  input.let('Space');
  run(p, input, 2, 0);
  const y0 = p.pos.y;
  let drift = 0;
  run(p, input, 2, 0, 0, () => (drift = Math.max(drift, Math.abs(p.pos.y - y0))));
  check('takeoff and climb', p.state === 'hover' && climbed > 25, `state ${p.state}, height after 3 s climbing ${climbed.toFixed(1)} m`);
  check('hover holds altitude', drift < 1 && p.speed < 1.5, `drift ${drift.toFixed(2)} m, speed ${p.speed.toFixed(2)} m/s`);

  // 4. hold W: hover -> flight, then level cruise down the street
  input.hold('KeyW');
  let entered = -1;
  run(p, input, 1.5, 0, 0, (t) => entered < 0 && p.state === 'flight' && (entered = t));
  input.let('KeyW');
  const ya = p.pos.y;
  run(p, input, 5, 0, 0);
  check('W in hover starts flight', entered > 0 && entered < 1.2, `flight after ${entered.toFixed(2)} s`);
  check('level cruise', p.state === 'flight' && Math.abs(p.pos.y - ya) < 12 && p.speed > 40 && p.speed < 60, `speed ${p.speed.toFixed(1)} m/s, altitude change ${(p.pos.y - ya).toFixed(1)} m, state ${p.state}`);

}

// 4. turning and braking, above the rooftops
{
  const input = new FakeControls();
  const p = new Player(world, new THREE.Vector3(0, 320, 500));
  input.hold('Space');
  run(p, input, 0.1, 0);
  input.let('Space');
  input.hold('KeyW');
  run(p, input, 1, 0);
  input.let('KeyW');
  run(p, input, 3, 0);
  // turn 90 degrees right: velocity follows the aim, body banks into the turn
  let maxBank = 0;
  let turnTime = -1;
  const startSpeed = p.speed;
  run(p, input, 3, -Math.PI / 2, 0, (t) => {
    maxBank = Math.max(maxBank, Math.abs(p.bank));
    if (turnTime < 0 && p.vel.x / p.speed > 0.95) turnTime = t;
  });
  check('carving turn', turnTime > 0 && turnTime < 2 && p.speed > startSpeed * 0.75 && maxBank > 0.4, `90° turn in ${turnTime.toFixed(2)} s, speed ${startSpeed.toFixed(0)} -> ${p.speed.toFixed(0)} m/s, max bank ${(maxBank * 57.3).toFixed(0)}°`);

  // brake back to hover
  input.hold('KeyS');
  let brakeTime = 0;
  run(p, input, 6, -Math.PI / 2, 0, () => p.state === 'flight' && (brakeTime += dt));
  input.let('KeyS');
  check('S brakes into hover', p.state === 'hover' && brakeTime < 4, `state ${p.state} after ${brakeTime.toFixed(1)} s of braking`);

  // pull up steeply: W climbs, boost climbs much faster (energy: climbing costs speed)
  input.hold('KeyW');
  run(p, input, 1, -Math.PI / 2, 0);
  let y0 = p.pos.y;
  run(p, input, 3, -Math.PI / 2, 1.2);
  const wClimb = p.pos.y - y0;
  input.hold('ShiftLeft');
  y0 = p.pos.y;
  run(p, input, 3, -Math.PI / 2, 1.2);
  const boostClimb = p.pos.y - y0;
  input.let('ShiftLeft');
  check('climb by aiming up', p.state === 'flight' && wClimb > 40 && boostClimb > 150, `W: ${wClimb.toFixed(0)} m in 3 s, boost: ${boostClimb.toFixed(0)} m in 3 s`);

  // level off, then dive at 45 degrees with cruise thrust: gravity adds speed
  run(p, input, 3, -Math.PI / 2, 0);
  input.let('KeyW');
  run(p, input, 3, -Math.PI / 2, 0);
  const levelSpeed = p.speed;
  run(p, input, 3, -Math.PI / 2, -0.8);
  check('diving gains speed', p.speed > levelSpeed + 8, `level ${levelSpeed.toFixed(0)} m/s -> after 3 s dive ${p.speed.toFixed(0)} m/s`);
}

// 5. boost: supersonic -> sonic boom; flying up high to have room
{
  const input = new FakeControls();
  const p = new Player(world, new THREE.Vector3(0, 300, 600));
  let booms = 0;
  p.onSonicBoom = () => booms++;
  input.hold('Space');
  run(p, input, 0.2, 0);
  input.let('Space');
  input.hold('ShiftLeft');
  let maxSpeed = 0;
  run(p, input, 6, 0, 0, () => (maxSpeed = Math.max(maxSpeed, p.speed)));
  check('boost goes supersonic', booms === 1 && maxSpeed > CONFIG.flight.soundBarrier, `top speed ${maxSpeed.toFixed(0)} m/s (${(maxSpeed * 3.6).toFixed(0)} km/h), sonic booms ${booms}, state ${p.state}`);
}

// 6. boosting into a building = crash -> ragdoll; slow bump = bounce
{
  // a tower with a clear 120 m run-up along +x at 30 m up
  const probe = makeRayHit();
  const b = world.boxes.find((b) => {
    if (b.minY !== 0 || b.maxY < 60 || b.minX < 9) return false;
    const o = new THREE.Vector3(b.minX - 121, 31, (b.minZ + b.maxZ) / 2);
    if (insideAnyBox(new THREE.Vector3(b.minX - 120, 30, o.z)) || insideAnyBox(new THREE.Vector3(b.minX - 120, 29, o.z))) return false;
    return world.raycast(o, new THREE.Vector3(1, 0, 0), 130, probe) && world.boxes[probe.box] === b;
  })!;
  const cz = (b.minZ + b.maxZ) / 2;
  const input = new FakeControls();
  const p = new Player(world, new THREE.Vector3(b.minX - 120, 30, cz));
  p.vel.set(20, 0, 0);
  input.hold('Space');
  run(p, input, 0.05, -Math.PI / 2);
  input.let('Space');
  input.hold('ShiftLeft');
  let crashed = false;
  run(p, input, 4, -Math.PI / 2, 0, () => p.state === 'ragdoll' && (crashed = true));
  check('high-speed crash ragdolls', crashed, `state ${p.state}, pos ${fmt(p.pos)}`);

  const q = new Player(world, new THREE.Vector3(b.minX - 8, 30, cz));
  const qi = new FakeControls();
  qi.hold('Space');
  run(q, qi, 0.05, -Math.PI / 2);
  qi.let('Space');
  qi.hold('KeyD'); // hover sideways into the wall (camera faces -z)
  run(q, qi, 2, 0, 0);
  check('slow bump does not ragdoll', q.state === 'hover' && q.pos.x < b.minX, `state ${q.state}, x ${q.pos.x.toFixed(2)} (wall at ${b.minX})`);
}

// the sea: out past the seawall you can't stand on the water; the suit keeps you up
{
  const input = new FakeControls();
  const x = layout.landHalf + 80;
  const p = new Player(world, new THREE.Vector3(x, 0, 0));
  input.hold('Space');
  run(p, input, 1.5, 0);
  input.let('Space');
  input.hold('KeyC');
  let stood = false;
  let minY = Infinity;
  run(p, input, 5, 0, 0, () => {
    if (p.state === 'grounded' || p.state === 'rolling') stood = true;
    minY = Math.min(minY, p.pos.y);
  });
  const hit = { dist: 0, point: new THREE.Vector3(), normal: new THREE.Vector3(), box: -1, water: false };
  const rayWater = world.raycast(new THREE.Vector3(x, 30, 0), new THREE.Vector3(0, -1, 0), 100, hit) && hit.water;
  const hitLand = { ...hit, point: new THREE.Vector3(), normal: new THREE.Vector3() };
  const rayLand = world.raycast(new THREE.Vector3(layout.landHalf - 5, 30, 0), new THREE.Vector3(0, -1, 0), 100, hitLand) && !hitLand.water;
  check(
    'sea: no standing on water',
    !stood && p.state === 'hover' && minY > -0.85 && rayWater && Math.abs(hit.point.y + 0.8) < 1e-6 && rayLand && Math.abs(hitLand.point.y) < 1e-6,
    `state ${p.state}, stood=${stood}, lowest y ${minY.toFixed(2)}, ray hits water at ${hit.point.y.toFixed(2)}, land at ${hitLand.point.y.toFixed(2)}`,
  );
}

// 7. descend with C -> landing
{
  const input = new FakeControls();
  const p = new Player(world, new THREE.Vector3(0, 0, 160));
  input.hold('Space');
  run(p, input, 2, 0);
  input.let('Space');
  input.hold('KeyC');
  let landed = false;
  run(p, input, 4, 0, 0, () => (p.state === 'grounded' || p.state === 'landing') && (landed = true));
  check('C descends and lands', landed && p.pos.y < 0.05, `state ${p.state}, y ${p.pos.y.toFixed(2)}`);
}

// 8. F cuts thrusters -> fall; Space relights mid-air
{
  const input = new FakeControls();
  const p = new Player(world, new THREE.Vector3(0, 200, 160));
  input.hold('Space');
  run(p, input, 0.1, 0);
  input.let('Space');
  run(p, input, 1, 0);
  input.hold('KeyF');
  run(p, input, 2, 0);
  input.let('KeyF');
  const falling = p.state === 'freefall' || p.state === 'airborne';
  const fallSpeed = -p.vel.y;
  input.hold('Space');
  run(p, input, 0.1, 0);
  input.let('Space');
  run(p, input, 3, 0);
  check('F cuts thrusters, Space relights', falling && fallSpeed > 20 && p.state === 'hover' && Math.abs(p.vel.y) < 2, `fell at ${fallSpeed.toFixed(0)} m/s, then ${p.state} at ${p.pos.y.toFixed(0)} m`);
}

// 9. freefall, hard landing -> ragdoll, settle, get up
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

// 10. late save: relight the thrusters during a fast fall and stop before the ground
{
  const input = new FakeControls();
  const p = new Player(world, new THREE.Vector3(0, 250, 160));
  let lit = false;
  let ragdolled = false;
  let minY = Infinity;
  run(p, input, 10, 0, 0, () => {
    if (!lit && p.pos.y < 85) {
      input.hold('Space');
      lit = true;
    } else if (lit) input.let('Space');
    if (p.state === 'ragdoll') ragdolled = true;
    if (lit) minY = Math.min(minY, p.pos.y);
  });
  check('relighting thrusters 85 m up saves you', lit && !ragdolled && p.state === 'hover', `ragdolled=${ragdolled}, lowest point ${minY.toFixed(1)} m, state ${p.state}`);
}

// 11. medium landing with forward speed -> roll that keeps momentum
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

// 12. ragdoll thrown at a building does not go through it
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

// 13. G = go limp, Space in the air = recover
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

// 14. small rooftop box gets vaulted, not climbed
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
  let onTop = false;
  run(p, input, 1.2, -Math.PI / 2, 0, () => {
    if (p.pos.y >= prop.maxY - 0.05 && p.pos.x > prop.minX) onTop = true;
  });
  check('vault over small ledge', onTop, `box height ${(prop.maxY - prop.minY).toFixed(2)} m, got on top=${onTop}`);
}

// repulsor: recoil, charging, and the "repulsor jump"
{
  const input = new FakeControls();
  const p = new Player(world, new THREE.Vector3(0, 0, 160));
  const shots: { power: number; hit: boolean }[] = [];
  p.onRepulsor = (s) => shots.push({ power: s.power, hit: s.normal !== null });
  input.hold('Space');
  run(p, input, 2, 0);
  input.let('Space');
  run(p, input, 2, 0);
  // tap fire forward while hovering
  input.hold('Mouse0');
  run(p, input, 0.05, 0);
  input.let('Mouse0');
  run(p, input, 1 / 120, 0);
  const tapBack = p.vel.z;
  run(p, input, 2, 0);
  // charged shot
  input.hold('Mouse0');
  run(p, input, 1.1, 0);
  input.let('Mouse0');
  run(p, input, 1 / 120, 0);
  const chargedBack = p.vel.z;
  check('repulsor recoil (tap < charged)', shots.length === 2 && tapBack > 3 && chargedBack > tapBack * 2, `tap pushed back ${tapBack.toFixed(1)} m/s, charged ${chargedBack.toFixed(1)} m/s, powers ${shots.map((s) => s.power.toFixed(2)).join(' / ')}`);

  // land, then blast the ground at your feet
  input.hold('KeyC');
  run(p, input, 4, 0);
  input.let('KeyC');
  run(p, input, 0.5, 0);
  const onGround = p.state === 'grounded';
  input.hold('Mouse0');
  run(p, input, 1.1, 0, -1.45);
  input.let('Mouse0');
  let maxY = 0;
  run(p, input, 2, 0, -1.45, () => (maxY = Math.max(maxY, p.pos.y)));
  check('repulsor jump off the ground', onGround && shots[2]?.hit && maxY > 2.5, `was grounded=${onGround}, shot hit=${shots[2]?.hit}, rose to ${maxY.toFixed(1)} m`);
}

// banked turn: a sharp (but not violent) turn at high speed rolls in steeply, pulls g,
// opens the air brakes partway to tighten up, and doesn't stall
{
  const input = new FakeControls();
  const p = new Player(world, new THREE.Vector3(0, 400, 600));
  input.hold('Space');
  run(p, input, 0.1, 0);
  input.let('Space');
  input.hold('ShiftLeft');
  run(p, input, 5, 0);
  input.let('ShiftLeft');
  input.hold('KeyW');
  run(p, input, 0.3, 0);
  const before = p.speed;
  let maxBank = 0;
  let maxG = 0;
  let maxBrake = 0;
  let stalled = false;
  let bankAt = -1;
  let yaw = 0;
  // keep the aim 50 degrees to the right of the current heading (sharp, but no yank)
  for (let i = 0; i < 360; i++) {
    yaw = Math.atan2(-p.vel.x, -p.vel.z) - 0.87;
    run(p, input, 1 / 120, yaw, 0, () => {
      maxBank = Math.max(maxBank, Math.abs(p.bank));
      maxG = Math.max(maxG, p.gLoad);
      maxBrake = Math.max(maxBrake, p.airbrake);
      if (p.stalling) stalled = true;
      if (bankAt < 0 && Math.abs(p.bank) > 1.0) bankAt = i / 120;
    });
  }
  check(
    'banked turn at speed',
    maxBank > 1.1 && maxG > 3 && !stalled && maxBrake > 0.2 && bankAt > 0.1,
    `speed ${before.toFixed(0)} -> ${p.speed.toFixed(0)} m/s, bank ${(maxBank * 57.3).toFixed(0)}° (60° reached after ${bankAt.toFixed(2)} s), ${maxG.toFixed(1)} g, air brakes ${(maxBrake * 100).toFixed(0)}%, stalled=${stalled}`,
  );

  // S opens the air brakes fully, and they add drag
  input.let('KeyW');
  input.hold('KeyS');
  run(p, input, 0.3, yaw);
  const open = p.airbrake;
  input.let('KeyS');
  run(p, input, 0.5, yaw);
  check('S opens air brakes', open > 0.95 && p.airbrake < 0.4, `open ${(open * 100).toFixed(0)}% after 0.3 s, ${(p.airbrake * 100).toFixed(0)}% 0.5 s after letting go`);
}

// stall: whipping the aim around at boost speed bleeds speed
{
  const input = new FakeControls();
  const p = new Player(world, new THREE.Vector3(0, 400, 600));
  input.hold('Space');
  run(p, input, 0.1, 0);
  input.let('Space');
  input.hold('ShiftLeft');
  run(p, input, 5, 0);
  const before = p.speed;
  let stalled = false;
  run(p, input, 1.2, Math.PI * 0.85, 0, () => p.stalling && (stalled = true));
  check('hard turn at speed stalls', stalled && p.speed < before * 0.8, `speed ${before.toFixed(0)} -> ${p.speed.toFixed(0)} m/s, stalled=${stalled}`);
}

// flare braking from boost speed: keeps altitude, smooth body handoff to hover, ends upright
{
  const input = new FakeControls();
  const p = new Player(world, new THREE.Vector3(0, 400, 600));
  input.hold('Space');
  run(p, input, 0.1, 0);
  input.let('Space');
  input.hold('ShiftLeft');
  run(p, input, 5, 0);
  input.let('ShiftLeft');
  const v0 = p.speed;
  const y0 = p.pos.y;
  input.hold('KeyS');
  const q = new THREE.Quaternion();
  const prev = new THREE.Quaternion();
  p.bodyRotation(prev);
  let maxJump = 0;
  let t = 0;
  let stopTime = -1;
  let minY = y0;
  run(p, input, 5, 0, 0, () => {
    t += 1 / CONFIG.physicsHz;
    p.bodyRotation(q);
    if (stopTime < 0 && p.state === 'hover') {
      stopTime = t;
      maxJump = q.angleTo(prev); // the flight -> hover handoff must not pop
    }
    prev.copy(q);
    minY = Math.min(minY, p.pos.y);
  });
  input.let('KeyS');
  run(p, input, 2, 0);
  p.bodyRotation(q);
  const tilt = new THREE.Vector3(0, 1, 0).applyQuaternion(q).angleTo(new THREE.Vector3(0, 1, 0));
  check(
    'flare brake from boost',
    stopTime > 0 && stopTime < 3.5 && y0 - minY < 15 && maxJump < 0.03 && tilt < 0.08,
    `${v0.toFixed(0)} m/s -> hover in ${stopTime.toFixed(2)} s, dropped ${(y0 - minY).toFixed(1)} m, body jump at handoff ${(maxJump * 57.3).toFixed(1)}°, tilt after ${(tilt * 57.3).toFixed(1)}°`,
  );
}

// glass: a shock wave beside a tower blows out windows; the shards fall and settle on the street
{
  const b = layout.buildings.filter((x) => x.style <= 2 && x.box.minY < 0.5).sort((u, v) => v.box.maxY - u.box.maxY)[0];
  const uniforms = makeGlassUniforms();
  const shatter = uniforms.uShatter.value;
  const broken = new THREE.InstancedBufferAttribute(new Float32Array(layout.buildings.length), 1);
  const surface = makeSurfaceHeight(layout);
  const glass = new GlassBreaker(new THREE.Scene(), layout, uniforms, broken, surface);
  let sounds = 0;
  glass.onShatter = () => sounds++;
  const cz = (b.box.minZ + b.box.maxZ) / 2;
  const at = new THREE.Vector3(b.box.minX - 9, 30, cz);
  const amount = glass.blast(at, 55);
  const missed = glass.blast(new THREE.Vector3(0, 600, 0), 24) + glass.blast(new THREE.Vector3((b.box.minX + b.box.maxX) / 2, b.box.maxY + 30, cz), 40, undefined, 18);
  const g = glass as unknown as { pos: Float32Array; rest: Uint8Array; alive: Uint8Array; mesh: THREE.InstancedMesh; gCount: number };
  // the front reaches the near panes first: shards appear over time, not all at once
  glass.update(0.02);
  const early = g.mesh.count;
  let maxN = 0;
  let maxGlitter = 0;
  for (let t = 0; t < 10; t += 1 / 60) {
    glass.update(1 / 60);
    maxN = Math.max(maxN, g.mesh.count);
    maxGlitter = Math.max(maxGlitter, g.gCount);
  }
  const n = maxN;
  let settled = 0;
  let wrong = 0;
  let airborne = 0;
  for (let i = 0; i < g.mesh.count; i++) {
    if (!g.alive[i]) continue;
    if (g.rest[i] === 0) airborne++;
    if (g.rest[i] !== 1) continue;
    settled++;
    const x = g.pos[i * 3];
    const z = g.pos[i * 3 + 2];
    if (Math.abs(g.pos[i * 3 + 1] - surface(x, z) - 0.004) > 1e-3) wrong++;
  }
  check(
    'sonic boom shatters glass',
    amount > 0 && missed === 0 && sounds === 1 && n > 50 && early < n * 0.5 && shatter[0].w === 55 && broken.getX(layout.buildings.indexOf(b)) === 1 && settled > 50 && airborne === 0 && wrong === 0 && maxGlitter > n,
    `${n} shards (${early} in the first 20 ms: the front spreads), ${settled} lying on the street after 10 s, ${airborne} still falling, ${wrong} misplaced, ${maxGlitter} glitter; booms in open sky / 30 m above a tower broke ${missed}`,
  );
}

// people: stay on the sidewalks (or on a crossing), cross streets, get bowled over, run from blasts
{
  const surface = makeSurfaceHeight(layout);
  const people = new Pedestrians(new THREE.Scene(), layout, surface, 7, world);
  const far = new THREE.Vector3(0, 5000, 0);
  const still = new THREE.Vector3();
  const blocks0 = people.people.map((p) => p.block);
  let off = 0;
  let maxStep = 0;
  const prev = people.people.map((p) => [p.x, p.z]);
  for (let t = 0; t < 60; t += 1 / 30) {
    people.update(1 / 30, far, still, far);
    people.people.forEach((p, i) => {
      // (far from everything they move less often, so further at a time)
      const step = Math.hypot(p.x - prev[i][0], p.z - prev[i][1]);
      maxStep = Math.max(maxStep, Math.hypot(p.x, p.z) < 295 ? step : step / 4);
      prev[i][0] = p.x;
      prev[i][1] = p.z;
      if (p.state === 2) return; // crossing the street
      const r = layout.blocks[p.block];
      const edge = Math.min(p.x - r.minX, r.maxX - p.x, p.z - r.minZ, r.maxZ - p.z);
      if (edge < 1.0 || edge > CONFIG.city.sidewalk) off++;
      if (Math.abs(p.y - CONFIG.city.curbHeight) > 1e-6) off++;
    });
  }
  const moved = people.people.filter((p, i) => p.block !== blocks0[i]).length;
  // fly through someone at 20 m/s
  const target = people.people[0];
  target.state = 0;
  // run into them along the sidewalk (the way they're facing)
  const hv = new THREE.Vector3(Math.sin(target.yaw), 0, Math.cos(target.yaw)).multiplyScalar(20);
  const hero = new THREE.Vector3(target.x, target.y + 0.5, target.z).addScaledVector(hv, -0.3 / 20);
  let knocked = 0;
  people.onKnock = () => knocked++;
  people.update(1 / 60, hero, hv, hero);
  const down = (target.state as number) === 4;
  // (someone right beside them can go down too: one knock each)
  const fallen = people.people.filter((p) => p.body).length;
  let peakH = 0;
  let thrown = 0;
  const x0 = target.x;
  const z0 = target.z;
  for (let t = 0; t < 4; t += 1 / 60) {
    people.update(1 / 60, far, still, far);
    if (target.body) peakH = Math.max(peakH, target.body.pos.y - target.y);
    thrown = Math.max(thrown, Math.hypot(target.x - x0, target.z - z0));
  }
  for (let t = 0; t < 20; t += 1 / 30) people.update(1 / 30, far, still, far);
  const back = target.body === null && [0, 1, 2, 3].includes(target.state as number); // walking, pausing, crossing or running
  const r0 = layout.blocks[target.block];
  const edge0 = Math.min(target.x - r0.minX, r0.maxX - target.x, target.z - r0.minZ, r0.maxZ - target.z);
  const upAgain = back && ((target.state as number) === 2 || (edge0 >= 1.0 && edge0 <= CONFIG.city.sidewalk));
  // a blast: the crowd around it runs
  const c = new THREE.Vector3(people.people[200].x, 1, people.people[200].z);
  people.scare(c, 40, 0);
  const near = people.people.filter((p) => Math.hypot(p.x - c.x, p.z - c.z) < 35);
  const fleeing = near.filter((p) => p.state === 3 || p.state === 2).length;
  check(
    'people walk the sidewalks',
    people.people.length > 2000 && off === 0 && moved > 100 && maxStep < 0.4 && down && knocked === fallen && thrown > 2 && upAgain && fleeing === near.length,
    `${people.people.length} people, ${off} off the sidewalk, ${moved} crossed to another block in 60 s, bowled over: ${down}, thrown ${thrown.toFixed(1)} m (COM up to ${peakH.toFixed(2)} m), back on the sidewalk: ${upAgain}, ${fleeing}/${near.length} ran from a blast`,
  );
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
