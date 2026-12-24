// Headless checks for how the suit moves: aiming arms, recoil, unfolding weapons, flinching.
import * as THREE from 'three';
import { CONFIG } from '../src/config';
import { BEAM, CANNON, Combat, REPULSOR, SHOCK } from '../src/combat/Combat';
import { BODY_CENTER, Player, type View } from '../src/player/Player';
import { PlayerVisual } from '../src/player/PlayerVisual';
import { SuitDamage } from '../src/player/SuitDamage';
import { World } from '../src/world/Collision';

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
  if (!ok) failures++;
}
const dt = 1 / CONFIG.physicsHz;
const FRAME = 1 / 60;
const deg = THREE.MathUtils.radToDeg;
class Keys {
  down = new Set<string>();
  pressed = new Set<string>();
  isDown = (c: string) => this.down.has(c);
  wasPressed = (c: string) => this.pressed.has(c);
  press(c: string) {
    this.down.add(c);
    this.pressed.add(c);
  }
}

const HOME = new THREE.Vector3(0, 80, 0);
const scene = new THREE.Scene();
const world = new World();
const player = new Player(world, HOME);
const visual = new PlayerVisual(scene);
const damage = new SuitDamage(world, visual);
player.onHit = (v, s) => damage.hit(v, s, player);
const fight = new Combat(scene, world, { player, visual, damage }, 0, false);
player.onRepulsor = (s) => fight.shotLands(s, fight.hero);
const keys = new Keys();
const target = new THREE.Vector3(0, 80, -100);
let broken = '';
/** held still in the air: only the body moves, not the hero */
let pinned = true;
function run(seconds: number, each?: (t: number) => void) {
  let draw = 0;
  for (let t = 0; t < seconds; t += dt) {
    if (pinned) {
      player.pos.copy(HOME);
      player.vel.set(0, 0, 0);
      player.state = 'hover';
    }
    const eye = player.pos.clone().add(new THREE.Vector3(0, BODY_CENTER + 0.5, 0));
    const forward = target.clone().sub(eye).normalize();
    const view: View = { yaw: Math.atan2(-forward.x, -forward.z), position: eye, forward };
    player.prevPos.copy(player.pos);
    player.step(dt, keys, view);
    fight.step(dt, keys, view);
    if (pinned) player.vel.set(0, 0, 0);
    keys.pressed.clear();
    draw += dt;
    if (draw < FRAME) continue;
    visual.update(draw, player, player.pos, view.forward);
    damage.update(draw, player);
    fight.frame(draw, 1, player.pos);
    draw = 0;
    scene.traverse((o) => {
      if (!broken && !Number.isFinite(o.matrixWorld.elements[0] + o.matrixWorld.elements[12] + o.matrixWorld.elements[13])) broken = o.name || o.type;
    });
    each?.(t);
  }
}
const arms = visual.handling.arms;
const RIGHT = arms[0];
const at = (o: THREE.Object3D) => o.getWorldPosition(new THREE.Vector3());
const palm = (hand: number) => visual.nozzles.find((n) => n.hand === hand)!.anchor;
/** which way that weapon points, and how far off the target that is (degrees) */
function off(kind: number, a = RIGHT) {
  const open = kind === REPULSOR || kind === BEAM;
  const o = open ? palm(a.side < 0 ? 1 : -1) : a.elbow.obj;
  const dir = new THREE.Vector3(0, -1, 0).applyQuaternion(o.getWorldQuaternion(new THREE.Quaternion()));
  return deg(dir.angleTo(player.aimTarget.clone().sub(at(a.shoulder.obj))));
}

// ---------------------------------------------------------------- 1. sides
run(1);
check('his right hand is on his right', at(palm(1)).x > 0.1 && at(palm(-1)).x < -0.1, `x ${at(palm(1)).x.toFixed(2)} and ${at(palm(-1)).x.toFixed(2)}, facing -z`);

// ---------------------------------------------------------------- 2. aiming
const NAMES = ['repulsor', 'cannon', 'beam', 'shock'];
const PLACES: [string, THREE.Vector3][] = [
  ['ahead', new THREE.Vector3(0, 80, -100)],
  ['up', new THREE.Vector3(0, 160, -80)],
  ['down', new THREE.Vector3(10, 0, -60)],
  ['left', new THREE.Vector3(-90, 80, -60)],
  ['right', new THREE.Vector3(90, 85, -50)],
];
for (const kind of [REPULSOR, CANNON, BEAM, SHOCK]) {
  let worst = 0;
  let where = '';
  let bend = [9, 0];
  for (const [name, p] of PLACES) {
    target.copy(p);
    fight.hero.arms.reset();
    fight.hero.arms.kind = kind;
    run(1.2);
    keys.press('Mouse0');
    // (looked at while it holds on the target, not in the middle of a kick)
    run(kind === REPULSOR ? 0.6 : 0.5);
    if (kind === CANNON || kind === SHOCK) {
      keys.down.clear();
      run(0.18);
    }
    let miss = off(kind);
    if (kind === SHOCK) miss = Math.abs(miss - deg(0.32)); // (lobbed: held above the target)
    if (miss > worst) {
      worst = miss;
      where = name;
    }
    const b = -RIGHT.elbow.angle.x;
    bend = [Math.min(bend[0], b), Math.max(bend[1], b)];
    keys.down.clear();
    run(0.4);
  }
  check(`${NAMES[kind]}: points at the target, elbow bent`, worst < 9 && bend[0] > 0.12 && bend[1] < 1.4, `at most ${worst.toFixed(1)}° off (${where}), elbow ${deg(bend[0]).toFixed(0)}°..${deg(bend[1]).toFixed(0)}°`);
}

// ---------------------------------------------------------------- 3. swinging up, not snapping up
target.set(0, 80, -100);
fight.hero.arms.kind = CANNON;
run(2);
{
  const start = at(arms[1].gear.muzzle);
  let there = 0;
  let fastest = 0;
  const last = start.clone();
  keys.press('Mouse0');
  run(0.5, (t) => {
    const now = at(arms[1].gear.muzzle);
    fastest = Math.max(fastest, now.distanceTo(last) / FRAME);
    last.copy(now);
    if (!there && off(CANNON, arms[1]) < 10) there = t;
  });
  check('an arm swings onto the target', there > 0.03 && there < 0.25, `there after ${(there * 1000).toFixed(0)} ms, hand up to ${fastest.toFixed(0)} m/s`);
  const both = arms.every((a) => off(CANNON, a) < 12);
  check('both cannons are up while firing', both, arms.map((a) => `${off(CANNON, a).toFixed(0)}°`).join(' and '));
  check('the barrels spin up and get hot', visual.handling.whirl > 0.9 && fight.hero.arms.heat > 0.05, `${(visual.handling.whirl * 100).toFixed(0)}%`);
  keys.down.clear();
  run(3);
  check('and run down again', visual.handling.whirl < 0.02);
}

// ---------------------------------------------------------------- 4. recoil
fight.hero.arms.reset();
fight.hero.arms.kind = REPULSOR;
run(1.2);
keys.press('Mouse0');
run(1.1);
{
  const held = at(palm(1));
  let back = 0;
  let twist = 0;
  const spine = visual.handling.arms[0].shoulder.obj.parent!;
  const yaw = spine.rotation.y;
  keys.down.clear();
  run(0.16, () => {
    back = Math.max(back, at(palm(1)).z - held.z);
    twist = Math.max(twist, Math.abs(spine.rotation.y - yaw));
  });
  run(0.24);
  const after = at(palm(1)).distanceTo(held);
  check('a full blast throws the hand back and turns the chest', back > 0.06 && back < 0.35 && twist > 0.05, `hand ${(back * 100).toFixed(0)} cm back, chest ${deg(twist).toFixed(0)}°`);
  check('and the arm comes back to where it was', after < 0.09, `${(after * 100).toFixed(1)} cm away after 0.4 s`);
}

// ---------------------------------------------------------------- 5. weapons unfold and fold away
const reach = (o: THREE.Object3D) => {
  // how far off the middle of the forearm it is
  const p = RIGHT.elbow.obj.worldToLocal(at(o));
  return Math.hypot(p.x, p.z);
};
fight.hero.arms.kind = REPULSOR;
run(1.5);
const away = [reach(RIGHT.gear.muzzle), reach(RIGHT.gear.mouth!), RIGHT.gear.claws[0].rotation.x];
fight.hero.arms.kind = CANNON;
run(1);
const gun = reach(RIGHT.gear.muzzle);
fight.hero.arms.kind = SHOCK;
run(1);
const tube = reach(RIGHT.gear.mouth!);
const gunAgain = reach(RIGHT.gear.muzzle);
fight.hero.arms.kind = BEAM;
run(1);
check('weapons rise out of the forearm', gun > away[0] + 0.05 && tube > away[1] + 0.05 && RIGHT.gear.claws[0].rotation.x > away[2] + 2, `cannon ${(gun * 100).toFixed(0)} cm out, shock tube ${(tube * 100).toFixed(0)} cm`);
check('and only the one in use', Math.abs(gunAgain - away[0]) < 0.004 && away[0] < 0.02 && away[1] < 0.03);

// ---------------------------------------------------------------- 6. launchers
{
  const l = visual.launchers[0];
  keys.press('KeyQ');
  let kicked = 0;
  run(0.9, () => {
    const p = l.pod.position.clone();
    kicked = Math.max(kicked, Math.hypot(p.z, p.y - 0.185));
  });
  keys.down.clear();
  check('the rocket box runs back when it fires', kicked > 0.015 && kicked < 0.12 && fight.rockets.live.length > 0, `${(kicked * 100).toFixed(1)} cm`);
  run(3);
}

// ---------------------------------------------------------------- 7. hits
{
  run(1);
  const spine = visual.handling.arms[0].shoulder.obj.parent!;
  const was = spine.quaternion.clone();
  let bent = 0;
  visual.flinch(new THREE.Vector3(0, 0, 1), 0.8, player.pos.clone().add(new THREE.Vector3(0.2, 1.3, -0.2)));
  run(0.3, () => (bent = Math.max(bent, spine.quaternion.angleTo(was))));
  run(1.6);
  const left = spine.quaternion.angleTo(was);
  check('a hit folds him up and he recovers', deg(bent) > 8 && deg(bent) < 60 && deg(left) < 4, `${deg(bent).toFixed(0)}°, then ${deg(left).toFixed(1)}°`);
}

// ---------------------------------------------------------------- 8. carrying
{
  const load = player.pos.clone().add(new THREE.Vector3(0, 1.9, 0));
  player.hold = load;
  run(1);
  const gaps = [1, -1].map((h) => at(palm(h)).sub(load).add(new THREE.Vector3(-h * 0.4, 0, 0)).length());
  check('both palms are under the load', gaps.every((g) => g < 0.12), gaps.map((g) => `${(g * 100).toFixed(0)} cm`).join(' and '));
  player.hold = null;
  visual.handling.threw();
  let fastest = 0;
  const last = at(palm(1));
  run(0.45, () => {
    const now = at(palm(1));
    fastest = Math.max(fastest, now.distanceTo(last) / FRAME);
    last.copy(now);
  });
  check('a throw goes through the whole arm', fastest > 1.5, `hand up to ${fastest.toFixed(1)} m/s`);
  run(1.5);
}

// ---------------------------------------------------------------- 9. all at once, moving, then limp
pinned = false;
player.launch(HOME, new THREE.Vector3(0, 0, -60));
keys.down.add('KeyW');
for (let i = 0; i < 24; i++) {
  fight.hero.arms.kind = i % 4;
  target.set(Math.sin(i) * 100, 80 + Math.cos(i * 1.7) * 60, player.pos.z - 80);
  if (i % 2) keys.press('Mouse0');
  else keys.down.delete('Mouse0');
  if (i % 5 === 0) keys.press('KeyQ');
  visual.flinch(new THREE.Vector3(Math.sin(i * 2), 0.2, Math.cos(i * 3)).normalize(), 1);
  run(0.22);
}
keys.down.clear();
player.launch(HOME.clone(), new THREE.Vector3(30, -70, 0));
player.state = 'ragdoll';
run(3);
check('nothing ever comes apart', !broken, broken || 'all joints finite through a wild fight and a fall');

console.log(failures ? `\n${failures} check(s) failed` : '\nAll motion checks passed');
process.exit(failures ? 1 : 0);
