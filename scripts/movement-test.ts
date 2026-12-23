// Headless checks of how the hero moves: the same frame loop as the game (fixed 120 Hz
// physics, interpolated rendering, the animated body and the follow camera), measured.
// Run with: npx tsx scripts/movement-test.ts
import * as THREE from 'three';
import { CONFIG } from '../src/config';
import { Player, BODY_CENTER } from '../src/player/Player';
import { PlayerVisual } from '../src/player/PlayerVisual';
import { FollowCamera } from '../src/camera/FollowCamera';
import { World } from '../src/world/Collision';
import { J } from '../src/player/Ragdoll';

let seed = 1;
Math.random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

const STEP = 1 / CONFIG.physicsHz;
const deg = 180 / Math.PI;

let failures = 0;
function check(name: string, ok: boolean, detail: string) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  - ${detail}`);
  if (!ok) failures++;
}

/** The game's frame loop around one hero. */
class Sim {
  readonly down = new Set<string>();
  private pressed = new Set<string>();
  readonly player: Player;
  readonly visual = new PlayerVisual(new THREE.Scene());
  readonly cam: FollowCamera;
  readonly renderPos = new THREE.Vector3();
  private acc = 0;
  time = 0;
  readonly soles: THREE.Object3D[];
  constructor(readonly world: World, at: THREE.Vector3) {
    seed = 1;
    this.player = new Player(world, at);
    (this.player as any).gustTime = 0;
    this.cam = new FollowCamera(new THREE.PerspectiveCamera(), world);
    this.cam.pitch = 0;
    this.soles = this.visual.nozzles.filter((n) => n.hand === 0).map((n) => n.anchor);
  }
  hold(...k: string[]) {
    for (const c of k) {
      if (!this.down.has(c)) this.pressed.add(c);
      this.down.add(c);
    }
  }
  release(...k: string[]) {
    for (const c of k) this.down.delete(c);
  }
  run(seconds: number, fps = 60, each?: () => void) {
    const dt = 1 / fps;
    const input = { isDown: (c: string) => this.down.has(c), wasPressed: (c: string) => this.pressed.has(c) };
    for (let f = 0; f < Math.round(seconds * fps); f++) {
      this.acc += dt;
      while (this.acc >= STEP - 1e-9) {
        this.player.prevPos.copy(this.player.pos);
        this.player.step(STEP, input, this.cam);
        this.pressed.clear();
        this.acc -= STEP;
      }
      this.time += dt;
      this.renderPos.lerpVectors(this.player.prevPos, this.player.pos, Math.max(0, this.acc) / STEP);
      this.cam.update(dt, 0, 0, this.renderPos, this.player.speed);
      this.visual.update(dt, this.player, this.renderPos, this.cam.forward);
      this.visual.root.updateMatrixWorld(true);
      each?.();
    }
  }
}

const flat = () => new World();
const at = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** How fast a boot that is on the ground moves over it (m/s), and how often one is down. */
function footSlide(speedKeys: string[], walkSpeed?: number) {
  const s = new Sim(flat(), at(0, 0, 0));
  const P = CONFIG.player;
  const old = P.walkSpeed;
  if (walkSpeed) P.walkSpeed = walkSpeed;
  s.run(0.3);
  s.hold('KeyW', ...speedKeys);
  s.run(1);
  const prev = s.soles.map((o) => o.getWorldPosition(new THREE.Vector3()));
  const w = new THREE.Vector3();
  let slide = 0;
  let n = 0;
  let frames = 0;
  let lowest = 9;
  s.run(3, 120, () => {
    frames++;
    s.soles.forEach((o, i) => {
      o.getWorldPosition(w);
      const y = w.y - s.player.pos.y;
      lowest = Math.min(lowest, y);
      if (y < 0.025 && prev[i].y - s.player.pos.y < 0.025) {
        slide += Math.hypot(w.x - prev[i].x, w.z - prev[i].z) * 120;
        n++;
      }
      prev[i].copy(w);
    });
  });
  const v = Math.hypot(s.player.vel.x, s.player.vel.z);
  P.walkSpeed = old;
  return { v, slide: n ? slide / n : NaN, contact: n / frames, lowest };
}

/** Largest change of any joint (degrees) and of the body's place relative to the hero (m) in one 60 Hz frame. */
function poseJumps(s: Sim) {
  const joints: { obj: THREE.Object3D }[] = (s.visual as any).joints;
  const q = joints.map((j) => j.obj.quaternion.clone());
  const rq = s.visual.root.quaternion.clone();
  const off = s.visual.root.position.clone().sub(s.renderPos);
  const o = new THREE.Vector3();
  const r = { joint: 0, root: 0, move: 0, shown: s.visual.root.visible };
  return {
    r,
    each: () => {
      joints.forEach((j, i) => {
        r.joint = Math.max(r.joint, q[i].angleTo(j.obj.quaternion) * deg);
        q[i].copy(j.obj.quaternion);
      });
      r.root = Math.max(r.root, rq.angleTo(s.visual.root.quaternion) * deg);
      rq.copy(s.visual.root.quaternion);
      o.copy(s.visual.root.position).sub(s.renderPos);
      r.move = Math.max(r.move, o.distanceTo(off));
      off.copy(o);
    },
  };
}

// ---------------------------------------------------------------- on foot
for (const [name, keys, walk] of [
  ['slow walk 2.5 m/s', [], 2.5],
  ['walk 7 m/s', [], undefined],
  ['sprint 16 m/s', ['ShiftLeft'], undefined],
] as const) {
  const r = footSlide([...keys], walk);
  check(`planted feet don't slide, ${name}`, r.slide < r.v * 0.12 && r.contact > 0.08 && r.lowest > -0.03, `boot on ground moves ${r.slide.toFixed(2)} m/s at body speed ${r.v.toFixed(1)}, contact ${(r.contact * 100).toFixed(0)}% per boot-frame, lowest sole ${(r.lowest * 100).toFixed(1)} cm`);
}

{
  // standing: turn on the spot (the camera swings round and a shot turns the body)
  const s = new Sim(flat(), at(0, 0, 0));
  s.run(1);
  const w = new THREE.Vector3();
  const prev = s.soles.map((o) => o.getWorldPosition(new THREE.Vector3()));
  s.cam.yaw = 2.5;
  s.player.aimTime = 9;
  s.player.aimTarget.set(20, 1, 15);
  let drag = 0;
  s.run(1.5, 60, () => {
    s.soles.forEach((o, i) => {
      o.getWorldPosition(w);
      if (w.y < 0.02 && prev[i].y < 0.02) drag += Math.hypot(w.x - prev[i].x, w.z - prev[i].z);
      prev[i].copy(w);
    });
  });
  check('turning on the spot steps round instead of twisting the soles', drag < 0.25, `boots dragged ${(drag * 100).toFixed(0)} cm along the ground during a 145 degree turn`);
}

{
  // walk off a 15 cm curb and back up it
  const w = flat();
  w.addBox({ minX: -5, minY: 0, minZ: -8, maxX: 5, maxY: 0.15, maxZ: 3 });
  const s = new Sim(w, at(0, 0.15, 0));
  s.run(0.5);
  let air = 0;
  let jolt = 0;
  let camJolt = 0;
  let y = s.visual.root.position.y;
  let cy = s.cam.position.y;
  let vcy = 0;
  const each = () => {
    if (s.player.state !== 'grounded') air++;
    jolt = Math.max(jolt, Math.abs(s.visual.root.position.y - y));
    y = s.visual.root.position.y;
    const v = s.cam.position.y - cy;
    camJolt = Math.max(camJolt, Math.abs(v - vcy));
    vcy = v;
    cy = s.cam.position.y;
  };
  s.hold('KeyS');
  s.run(1.2, 60, each); // off the near end (z 3)
  s.release('KeyS');
  s.run(0.4, 60, each);
  s.hold('KeyW');
  s.run(1.2, 60, each); // back up
  check('stepping off and onto a curb stays on the feet', air === 0 && jolt < 0.07, `${air} frames airborne, body moves at most ${(jolt * 100).toFixed(1)} cm up/down in a frame, camera speed change ${(camJolt * 100).toFixed(1)} cm/frame`);
}

{
  // running up to a chest-high box hops it
  const w = flat();
  w.addBox({ minX: -5, minY: 0, minZ: -9, maxX: 5, maxY: 1.2, maxZ: -6 });
  const s = new Sim(w, at(0, 0, 0));
  s.run(0.3);
  let jolt = 0;
  let y = s.player.pos.y;
  let top = false;
  s.hold('KeyW');
  s.run(1.4, 120, () => {
    jolt = Math.max(jolt, s.player.pos.y - y);
    y = s.player.pos.y;
    if (y >= 1.15 && s.player.pos.z < -6) top = true;
  });
  check('low obstacles are hopped, not teleported over', top && jolt < 0.15, `got on top ${top}, largest rise in one frame ${(jolt * 100).toFixed(0)} cm`);
}

{
  // shooting while moving: the body faces the camera, so the legs side-step and back-pedal
  const out: string[] = [];
  let ok = true;
  for (const key of ['KeyD', 'KeyS']) {
    const s = new Sim(flat(), at(0, 0, 0));
    s.run(0.3);
    s.player.aimTarget.set(0, 1.5, -50);
    s.hold(key);
    const hold = () => (s.player.aimTime = 1);
    hold();
    s.run(1, 60, hold);
    const knees = [(s.visual as any).kneeL.obj, (s.visual as any).kneeR.obj] as THREE.Object3D[];
    const prev = s.soles.map((o) => o.getWorldPosition(new THREE.Vector3()));
    const w = new THREE.Vector3();
    const k0 = new THREE.Vector3();
    let close = 9, slide = 0, n = 0;
    s.run(3, 120, () => {
      hold();
      close = Math.min(close, knees[0].getWorldPosition(k0).distanceTo(knees[1].getWorldPosition(w)));
      s.soles.forEach((o, i) => {
        o.getWorldPosition(w);
        if (w.y < 0.025 && prev[i].y < 0.025) { slide += Math.hypot(w.x - prev[i].x, w.z - prev[i].z) * 120; n++; }
        prev[i].copy(w);
      });
    });
    const mean = slide / n;
    if (close < 0.09 || mean > 1) ok = false;
    out.push(`${key === 'KeyD' ? 'sideways' : 'backwards'}: knees at least ${(close * 100).toFixed(0)} cm apart, planted boot ${mean.toFixed(2)} m/s`);
  }
  check('side-stepping and back-pedalling keep the legs apart and planted', ok, out.join('; '));
}

// ---------------------------------------------------------------- state changes
{
  const s = new Sim(flat(), at(0, 0, 0));
  s.run(0.5);
  const m = poseJumps(s);
  const go = (t: number) => s.run(t, 60, m.each);
  const parts: string[] = [];
  const part = (name: string) => {
    parts.push(`${name} ${m.r.joint.toFixed(0)}/${m.r.root.toFixed(0)}deg/${(m.r.move * 100).toFixed(0)}cm`);
    worst.joint = Math.max(worst.joint, m.r.joint);
    worst.root = Math.max(worst.root, m.r.root);
    worst.move = Math.max(worst.move, m.r.move);
    m.r.joint = m.r.root = m.r.move = 0;
  };
  const worst = { joint: 0, root: 0, move: 0 };
  s.hold('KeyW'); go(0.8); part('start');
  s.hold('ShiftLeft'); go(0.8); part('sprint');
  s.release('KeyW', 'ShiftLeft'); go(0.8); part('stop');
  s.hold('Space'); go(1.2); s.release('Space'); go(1); part('takeoff');
  s.hold('KeyC'); go(1.5); s.release('KeyC'); go(1); part('landing');
  s.hold('Space'); go(2); s.release('Space'); s.hold('ShiftLeft'); go(2); part('boost');
  s.release('ShiftLeft'); s.hold('KeyS'); go(2); s.release('KeyS'); go(1); part('brake');
  s.hold('ShiftLeft'); go(1.5); s.release('ShiftLeft'); s.hold('KeyF'); go(0.6); s.release('KeyF'); part('cut');
  console.log('      ' + parts.join(', '));
  // (at 16 m/s a pinned boot itself sweeps the hip round by 20-35 degrees a frame)
  check('no pose snaps between states', worst.joint < 40 && worst.root < 20 && worst.move < 0.14, `worst per 60 Hz frame: joint ${worst.joint.toFixed(0)} deg, body turn ${worst.root.toFixed(0)} deg, body shift ${(worst.move * 100).toFixed(0)} cm`);
}

{
  // landing knees: the harder the touchdown, the deeper the dip
  const dips = [4, 12, 22].map((h) => {
    const s = new Sim(flat(), at(0, h / 8, 0));
    s.player.vel.y = -h / 2;
    let dip = 0;
    const pelvis = (s.visual as any).pelvis.obj as THREE.Object3D;
    const p = new THREE.Vector3();
    s.run(1, 60, () => (dip = Math.max(dip, BODY_CENTER - (pelvis.getWorldPosition(p).y - s.player.pos.y))));
    return dip;
  });
  check('knees absorb a landing in proportion to its speed', dips[0] > 0.02 && dips[1] > dips[0] + 0.03 && dips[2] > dips[1] + 0.03 && dips[2] < 0.55, `hips sink ${dips.map((d) => (d * 100).toFixed(0) + ' cm').join(' / ')} at about 3 / 8 / 13 m/s`);
}

// ---------------------------------------------------------------- walls and speed
function hitWall(speed: number, angleDeg: number, roof = false) {
  const w = flat();
  if (roof) w.addBox({ minX: -50, minY: 0, minZ: -2000, maxX: 50, maxY: 40, maxZ: 2000 });
  else w.addBox({ minX: 10, minY: 0, minZ: -2000, maxX: 30, maxY: 300, maxZ: 2000 });
  const a = angleDeg / deg;
  const dir = roof ? at(0, -Math.sin(a), -Math.cos(a)) : at(Math.sin(a), 0, -Math.cos(a));
  const start = roof ? at(0, 40 + Math.sin(a) * 6 + 0.1, 0) : at(10 - Math.sin(a) * 6 - 0.5, 100, 0);
  const s = new Sim(w, start);
  const p = s.player;
  p.state = 'flight';
  (p as any).flightThrust = CONFIG.flight.highThrust;
  p.flightDir.copy(dir);
  p.vel.copy(dir).multiplyScalar(speed);
  s.cam.yaw = roof ? 0 : -a;
  s.cam.pitch = roof ? -a : 0;
  s.hold('KeyW');
  let ragdoll = false;
  let through = false;
  s.run(Math.min(1, 16 / (speed * Math.sin(a))) + 0.15, 60, () => {
    if (p.state === 'ragdoll') ragdoll = true;
    if (!roof && p.pos.x > 10) through = true;
    if (roof && p.pos.y < 38.5) through = true;
  });
  return { ragdoll, through, speed: p.speed };
}
{
  const out: string[] = [];
  let ok = true;
  for (const [spd, a, roof, want] of [
    [60, 15, false, false], [125, 12, false, false], [125, 22, false, false], [60, 40, false, false],
    [125, 20, true, false], [60, 75, false, true], [125, 60, false, true], [90, 90, false, true], [110, 70, true, true],
  ] as const) {
    const r = hitWall(spd, a, roof);
    if (r.ragdoll !== want || r.through) ok = false;
    out.push(`${roof ? 'roof' : 'wall'} ${spd}@${a}: ${r.ragdoll ? 'crash' : `slides, ${r.speed.toFixed(0)} m/s`}${r.through ? ' WENT THROUGH' : ''}`);
  }
  check('glancing hits scrape and slide, head-on hits crash', ok, out.join('; '));
  const g = hitWall(125, 15);
  check('scraping costs speed', g.speed < 118 && g.speed > 70, `125 m/s at 15 degrees leaves ${g.speed.toFixed(0)} m/s`);
}
{
  const out: string[] = [];
  let ok = true;
  for (const spd of [126, 160, 200]) {
    for (const thick of [0.1, 0.4]) {
      for (const off of [0, 0.37, 0.71]) {
        const w = flat();
        w.addBox({ minX: 20, minY: 0, minZ: -50, maxX: 20 + thick, maxY: 100, maxZ: 50 });
        const p = new Player(w, at(8 - off, 30, 0));
        p.state = 'hover';
        p.vel.set(spd, 0, 0);
        const input = { isDown: () => false, wasPressed: () => false };
        for (let i = 0; i < 40; i++) p.step(STEP, input, { yaw: 0, position: p.pos, forward: at(0, 0, -1) });
        if (p.pos.x > 20) {
          ok = false;
          out.push(`${spd} m/s through ${thick} m`);
        }
      }
    }
  }
  check('nothing tunnels through thin walls up to 200 m/s', ok, ok ? '18 of 18 stopped' : out.join(', '));
}

// ---------------------------------------------------------------- ragdoll
{
  let back = 0;
  let samples = 0;
  let rest = 0;
  let worstBack = 0;
  let settled = 0;
  const up = new THREE.Vector3(), right = new THREE.Vector3(), d = new THREE.Vector3(), f = new THREE.Vector3(), m = new THREE.Vector3();
  for (let run = 0; run < 12; run++) {
    const w = flat();
    w.addBox({ minX: -1, minY: 0, minZ: -9, maxX: 1, maxY: 1, maxZ: -7 });
    const s = new Sim(w, at(0, 4 + run * 2, 0));
    seed = 100 + run * 977;
    const p = s.player;
    p.vel.set((run % 3) * 4 - 4, 0, -3 - run * 3);
    p.startRagdoll(p.vel, STEP);
    const j = p.ragdoll.p;
    s.run(5, 60, () => {
      right.subVectors(j[J.shR], j[J.shL]).normalize();
      for (const [a, b, c, sign] of [
        [J.hipL, J.knL, J.ftL, 1], [J.hipR, J.knR, J.ftR, 1], [J.shL, J.elL, J.haL, -1], [J.shR, J.elR, J.haR, -1],
      ]) {
        d.subVectors(j[c], j[a]).normalize();
        f.crossVectors(d, right);
        if (f.length() < 0.5) continue;
        f.normalize().multiplyScalar(sign);
        m.subVectors(j[b], j[a]);
        m.addScaledVector(d, -m.dot(d));
        const bend = -m.dot(f); // how far the joint is bent the wrong way (m)
        samples++;
        if (bend > 0.03) back++;
        worstBack = Math.max(worstBack, bend);
      }
    });
    if (p.ragdoll.stillTime > 0.5) settled++;
    rest = Math.max(rest, p.ragdoll.maxSpeed);
  }
  void up;
  check('knees and elbows never bend backwards', back / samples < 0.01 && worstBack < 0.12, `${((100 * back) / samples).toFixed(1)}% of joint-frames bent the wrong way, worst ${(worstBack * 100).toFixed(0)} cm`);
  check('ragdoll comes to rest without shaking', settled === 12 && rest < 0.05, `${settled} of 12 settled, fastest joint after 5 s ${rest.toFixed(2)} m/s`);
}
{
  const s = new Sim(flat(), at(0, 6, 0));
  s.player.vel.set(3, 0, -5);
  s.player.startRagdoll(s.player.vel, STEP);
  s.run(3);
  const j = s.player.ragdoll.p;
  const head = j[J.head].clone();
  const hips = j[J.pelvis].clone();
  s.hold('Space');
  s.run(1 / 60);
  const neck = (s.visual as any).neckObj as THREE.Object3D;
  const pel = (s.visual as any).pelvis.obj as THREE.Object3D;
  const h2 = neck.localToWorld(at(0, 0.22, 0));
  const p2 = pel.localToWorld(at(0, -0.05, 0));
  const first = Math.max(h2.distanceTo(head), p2.distanceTo(hips));
  const m = poseJumps(s);
  s.run(1.2, 60, m.each);
  const tilt = at(0, 1, 0).applyQuaternion(s.visual.root.quaternion).angleTo(at(0, 1, 0)) * deg;
  check('getting up starts where the body lay and rises smoothly', first < 0.4 && m.r.move < 0.09 && m.r.root < 12 && tilt < 8, `first frame: head/hips ${(first * 100).toFixed(0)} cm from where they lay; then at most ${(m.r.move * 100).toFixed(0)} cm and ${m.r.root.toFixed(0)} deg per frame; ${tilt.toFixed(0)} deg off upright after 1.2 s`);
}

// ---------------------------------------------------------------- frame rate and camera
{
  const script = (fps: number) => {
    const s = new Sim(flat(), at(0, 0, 0));
    s.run(0.5, fps);
    s.hold('KeyW'); s.run(1, fps);
    s.release('KeyW'); s.run(0.5, fps);
    s.hold('Space'); s.run(1, fps); s.release('Space');
    s.hold('ShiftLeft'); s.run(3, fps);
    const pelvisToCam = s.cam.position.distanceTo(s.renderPos);
    const pose = (s.visual as any).joints.map((j: { obj: THREE.Object3D }) => j.obj.quaternion.clone()) as THREE.Quaternion[];
    return { pos: s.player.pos.clone(), cam: pelvisToCam, pose, root: s.visual.root.quaternion.clone() };
  };
  const a = script(30), b = script(60), c = script(144);
  const posErr = Math.max(a.pos.distanceTo(b.pos), c.pos.distanceTo(b.pos));
  const camErr = Math.max(Math.abs(a.cam - b.cam), Math.abs(c.cam - b.cam));
  const poseErr = Math.max(...b.pose.map((q, i) => Math.max(q.angleTo(a.pose[i]), q.angleTo(c.pose[i])))) * deg;
  // key presses land on frame boundaries, so allow a step or two of difference
  check('same result at 30, 60 and 144 fps', posErr < 0.6 && camErr < 0.3 && poseErr < 6, `position differs ${posErr.toFixed(3)} m, camera distance ${camErr.toFixed(2)} m, pose ${poseErr.toFixed(1)} deg`);
}
{
  // a lamp post passing between the camera and the hero mustn't make the view pop back and forth
  const w = flat();
  w.addBox({ minX: 0.8, minY: 0, minZ: 3.9, maxX: 1.1, maxY: 6, maxZ: 4.2 });
  const s = new Sim(w, at(-4, 0, 0));
  s.run(0.5);
  let out = 0;
  let prev = s.cam.position.distanceTo(s.renderPos);
  s.hold('KeyD');
  s.run(1.3, 60, () => {
    const d = s.cam.position.distanceTo(s.renderPos);
    out = Math.max(out, d - prev);
    prev = d;
  });
  check('camera eases back out after something passes in front', out < 0.6, `largest outward jump ${out.toFixed(2)} m in a frame`);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
