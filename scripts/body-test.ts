// Headless checks for the body under force: hits, blasts, landings, skids, the dive and tucking in.
// Run with: npx tsx scripts/body-test.ts
import * as THREE from 'three';
import { FollowCamera } from '../src/camera/FollowCamera';
import { CONFIG } from '../src/config';
import { Contrail, ImpactFlashes, Shockwave, VaporCone } from '../src/fx/Effects';
import { BODY_CENTER, Player } from '../src/player/Player';
import { PlayerVisual } from '../src/player/PlayerVisual';
import { J, Ragdoll } from '../src/player/Ragdoll';
import { World } from '../src/world/Collision';

let seed = 1;
Math.random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

const STEP = 1 / CONFIG.physicsHz;
let failed = 0;
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` (${detail})` : ''}`);
  if (!ok) failed++;
};
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const UP = V(0, 1, 0);

class Sim {
  readonly down = new Set<string>();
  readonly player: Player;
  readonly visual = new PlayerVisual(new THREE.Scene());
  readonly cam: FollowCamera;
  constructor(at: THREE.Vector3, world = new World()) {
    this.player = new Player(world, at);
    this.cam = new FollowCamera(new THREE.PerspectiveCamera(), world);
    this.cam.pitch = 0;
    this.cam.update(0, 0, 0, at, 0);
  }
  run(seconds: number, each?: () => void | boolean) {
    const input = { isDown: (c: string) => this.down.has(c), wasPressed: () => false };
    for (let f = 0; f < Math.round(seconds * 60); f++) {
      for (let i = 0; i < CONFIG.physicsHz / 60; i++) {
        this.player.prevPos.copy(this.player.pos);
        this.player.step(STEP, input, this.cam);
      }
      this.cam.update(1 / 60, 0, 0, this.player.pos, this.player.speed);
      this.visual.update(1 / 60, this.player, this.player.pos, this.cam.forward);
      this.visual.root.updateMatrixWorld(true);
      if (each?.()) return;
    }
  }
  /** which way his head leans, seen from above */
  tilt() {
    return UP.clone().applyQuaternion(this.visual.root.quaternion);
  }
  soles() {
    return this.visual.nozzles.filter((n) => n.hand === 0).map((n) => n.anchor.getWorldPosition(V(0, 0, 0)));
  }
}

// ---------------------------------------------------------------- hits
for (const [where, height] of [['standing', 0], ['hovering', 60]] as const) {
  const lean: THREE.Vector3[] = [];
  let left = 0;
  for (const dir of [V(1, 0, 0), V(-1, 0, 0)]) {
    const s = new Sim(V(0, height, 0));
    if (height) s.player.state = 'hover';
    s.run(1);
    const was = s.tilt();
    s.visual.flinch(dir, 0.9, s.player.pos.clone().add(V(-dir.x * 0.25, BODY_CENTER + 0.35, 0)));
    let most = V(0, 0, 0);
    s.run(0.35, () => {
      const t = s.tilt().sub(was);
      if (t.length() > most.length()) most = t;
    });
    lean.push(most);
    s.run(1.5);
    left = Math.max(left, s.tilt().sub(was).length());
  }
  check(`${where}, a hit knocks him over to the side it pushes, and he comes back`, lean[0].x > 0.08 && lean[1].x < -0.08 && lean[0].x < 0.5 && left < 0.09, `${lean.map((l) => l.x.toFixed(2)).join(' / ')}, ${left.toFixed(3)} left`);
}

// ---------------------------------------------------------------- blasts
{
  const s = new Sim(V(0, 200, 0));
  const p = s.player;
  p.state = 'flight';
  p.vel.set(0, 0, -70);
  p.flightDir.set(0, 0, -1);
  s.down.add('KeyW');
  s.run(1);
  const way = p.flightDir.clone();
  p.blow(V(20, 5, 0), false);
  const thrown = p.shaken;
  let off = 0;
  let steady = -1;
  let t = 0;
  s.run(3, () => {
    t += 1 / 60;
    off = Math.max(off, p.flightDir.angleTo(way));
    if (steady < 0 && p.shaken === 0) steady = t;
  });
  check('a blast throws him off course in flight, and he gets steady again', (p.state as string) === 'flight' && thrown > 0.8 && off > 0.1 && off < 0.6 && steady > 0.6 && steady < 1.2 && p.flightDir.angleTo(way) < 0.06, `shaken ${thrown.toFixed(2)}, ${(off * 57.3).toFixed(0)}° off, steady after ${steady.toFixed(2)} s`);
  p.blow(V(1.5, 0, 0), false);
  check('a light shot hardly unsettles him', p.shaken < 0.1, p.shaken.toFixed(2));
}

// ---------------------------------------------------------------- landings
{
  const seen: string[] = [];
  let sunk = 0;
  let float = 0;
  for (const [down, along, want] of [[9, 0, 'crouch'], [18, 0, 'fist'], [9, 16, 'slide']] as const) {
    const s = new Sim(V(0, 0.6, 0));
    s.player.state = 'hover';
    s.down.add('KeyC');
    s.player.vel.set(0, -down, -along);
    let style = '';
    let far = 0;
    s.run(1.6, () => {
      if (s.player.state !== 'landing') return;
      if (!style) far = s.player.pos.z;
      style = s.player.landStyle;
      if (s.player.stateTime < 0.12) return;
      const y = s.soles().map((q) => q.y - s.player.pos.y);
      sunk = Math.min(sunk, ...y);
      float = Math.max(float, Math.min(...y));
    });
    seen.push(`${style}${style === want ? '' : ` (not ${want})`} ${Math.abs(s.player.pos.z - far).toFixed(1)} m`);
  }
  check('soft, hard and running landings are three different ones', seen.every((x) => !x.includes('not')), seen.join(', '));
  check('his boots stay on the ground through them', sunk > -0.06 && float < 0.06, `${(sunk * 100).toFixed(1)} cm in, ${(float * 100).toFixed(1)} cm over`);
}

// ---------------------------------------------------------------- running
{
  const s = new Sim(V(0, 0, 0));
  s.down.add('KeyW').add('ShiftLeft');
  s.run(1.2);
  const forward = s.tilt().z;
  const v = s.player.speed;
  const from = s.player.pos.z;
  s.down.clear();
  let back = -1;
  let t = 0;
  let stop = 0;
  s.run(1.5, () => {
    t += 1 / 60;
    back = Math.max(back, s.tilt().z);
    if (!stop && s.player.speed < 0.2) stop = t;
  });
  const far = Math.abs(s.player.pos.z - from);
  check('he leans into a sprint, and back against it when he stops', forward < -0.08 && back > 0.08, `${forward.toFixed(2)} then ${back.toFixed(2)}`);
  check('from a sprint he skids to a stop', v > 15 && far > 2 && far < 5 && stop < 0.7, `${far.toFixed(1)} m in ${stop.toFixed(2)} s`);
  s.down.add('KeyW');
  s.run(1);
  const at = s.player.pos.z;
  s.down.clear();
  s.run(0.5);
  check('from a walk he just stops', Math.abs(s.player.pos.z - at) < 0.7, `${Math.abs(s.player.pos.z - at).toFixed(2)} m`);
}

// ---------------------------------------------------------------- the dive
{
  const s = new Sim(V(0, 90, 0));
  const p = s.player;
  p.state = 'hover';
  s.run(0.3);
  p.startRush(V(0, -CONFIG.moves.slam.speed, 0), CONFIG.moves.slam.accel);
  let headFirst = 1;
  let last = 1;
  s.run(3, () => {
    if (!p.rush) return true;
    last = s.tilt().y;
    headFirst = Math.min(headFirst, last);
  });
  check('he dives head first and swings round to land on his feet', headFirst < -0.8 && last > 0.75 && (p.state as string) === 'landing', `head ${headFirst.toFixed(2)}, at the ground ${last.toFixed(2)}`);
}

// ---------------------------------------------------------------- knocked out
{
  const world = new World();
  const close = [1, 0].map((muscle) => {
    let sum = 0;
    for (let n = 0; n < 6; n++) {
      const r = new Ragdoll();
      r.muscle = muscle;
      r.start(V(0, 200, 0), new THREE.Quaternion(), V(10, 8, 0), STEP);
      for (let i = 0; i < 120; i++) r.step(STEP, world);
      sum += (r.p[J.haL].distanceTo(r.p[J.head]) + r.p[J.haR].distanceTo(r.p[J.head]) + r.p[J.knL].distanceTo(r.p[J.neck]) + r.p[J.knR].distanceTo(r.p[J.neck])) / 4 / 6;
    }
    return sum;
  });
  check('tumbling through the air he tucks in, a wreck does not', close[0] < close[1] - 0.12, `${close.map((c) => c.toFixed(2)).join(' / ')} m`);
  // his own muscles can't push him along
  const r = new Ragdoll();
  r.start(V(0, 300, 0), new THREE.Quaternion(), V(0, 0, 0), STEP);
  for (let i = 0; i < 240; i++) r.step(STEP, world);
  const drift = Math.hypot(r.p[J.pelvis].x, r.p[J.pelvis].z);
  check('and that does not carry him anywhere', drift < 0.9, `${drift.toFixed(2)} m aside in 2 s`);
}

// ---------------------------------------------------------------- the camera
{
  const s = new Sim(V(0, 300, 0));
  const p = s.player;
  p.state = 'flight';
  p.flightDir.set(0, 0, -1);
  s.down.add('KeyW').add('ShiftLeft');
  s.run(6);
  const far = s.cam.position.distanceTo(p.pos.clone().setY(p.pos.y + CONFIG.camera.targetHeight));
  check('at top speed the camera hangs back and the view is wide', p.speed > 100 && far > 12 && far < 18 && s.cam.camera.fov > 105, `${far.toFixed(1)} m at ${p.speed.toFixed(0)} m/s, ${s.cam.camera.fov.toFixed(0)} degrees`);
}

// ---------------------------------------------------------------- effects round him
{
  // one broken number in a glowing shape and the whole picture goes black
  const scene = new THREE.Scene();
  const cone = new VaporCone(scene);
  new Shockwave(scene);
  new ImpactFlashes(scene);
  new Contrail(scene, 0.1);
  cone.update(1 / 60, V(0, 50, 0), V(0, 0, -115), 1);
  let bad = 0;
  let seen = 0;
  scene.traverse((o) => {
    const g = (o as THREE.Mesh).geometry;
    if (!g) return;
    seen++;
    for (const a of Object.values(g.attributes)) for (const x of (a as THREE.BufferAttribute).array ?? []) if (!Number.isFinite(x)) bad++;
  });
  check('no broken numbers in the effects at speed', seen > 3 && bad === 0, `${bad} in ${seen} shapes`);
}

console.log(failed ? `\n${failed} FAILED` : '\nall good');
process.exit(failed ? 1 : 0);
