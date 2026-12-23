import * as THREE from 'three';
import { CONFIG } from '../config';
import type { Controls } from '../core/Input';
import { J } from '../player/Ragdoll';
import type { Player, Rush, View } from '../player/Player';
import type { Piece, Wreckage } from '../physics/Wreckage';
import { makeRayHit, type World } from '../world/Collision';
import type { Combat, Drone } from './Combat';
import { chest } from './Fighter';

/**
 * Fighting with your own hands. T picks up a car or a broken drone and throws it at whoever
 * you look at, X dives and slams into the ground, Z dashes at a drone and punches it.
 */

const M = CONFIG.moves;
const UP = new THREE.Vector3(0, 1, 0);
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _d = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _hit = makeRayHit();

interface Load {
  piece: Piece | null;
  drone: Drone | null;
  time: number;
  /** where it was picked up, and which way round */
  from: THREE.Vector3;
  rot: THREE.Quaternion;
}
interface Thrown {
  piece: Piece | null;
  drone: Drone | null;
  at: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
}

export class Moves {
  load: Load | null = null;
  private thrown: Thrown[] = [];
  private slamRest = 0;
  private punchRest = 0;
  private punch: { who: Drone | null; rush: Rush; flying: boolean; way: THREE.Vector3; before: number } | null = null;
  private hand = 1;
  private look = 0;
  /** what you could pick up / punch now */
  private near: { at: THREE.Vector3; take: () => Load | null } | null = null;
  private mark: Drone | null = null;
  private diveFrom = 0;
  private readonly player: Player;
  /** where the load is held: moves with the view */
  private readonly grip = new THREE.Vector3();
  /** half the thickness of what is held */
  private thick = 0;
  /** 0 = upright, 1 = lying flat in flight; and how high the hands are over his middle */
  private flat = 0;
  private reach = 0.95;

  // hooks for effects and sound
  onGrab: (at: THREE.Vector3, heavy: boolean) => void = () => {};
  onThrow: (at: THREE.Vector3, dir: THREE.Vector3) => void = () => {};
  /** something thrown hits home (a drone, or a wall next to one) */
  onCrash: (at: THREE.Vector3, car: boolean) => void = () => {};
  onDive: () => void = () => {};
  /** power 0..1 */
  onSlam: (at: THREE.Vector3, power: number) => void = () => {};
  onDash: (at: THREE.Vector3, dir: THREE.Vector3) => void = () => {};
  onPunch: (at: THREE.Vector3, dir: THREE.Vector3) => void = () => {};
  say: (text: string) => void = () => {};

  constructor(
    private world: World,
    private fight: Combat,
    private wreckage: Wreckage,
  ) {
    this.player = fight.hero.player;
    this.player.onSlam = (speed) => this.slam(speed);
  }

  /** Your keys. Call right before your own player steps. */
  step(dt: number, input: Controls, view: View) {
    const p = this.player;
    this.slamRest -= dt;
    this.punchRest -= dt;
    p.fist = !!this.punch || (p.fist && p.aimTime > 0);
    const limp = p.state === 'ragdoll';
    if (limp) this.punch = null;

    // --- grab and throw
    if (this.load) {
      if (limp || (this.load.drone && this.fight.parked(this.load.drone)) || (this.load.piece && !this.wreckage.pieces.includes(this.load.piece))) this.drop();
      else if (this.load.time > M.grab.time && (input.wasPressed('KeyT') || input.wasPressed('Mouse0'))) this.throwIt(view);
    } else {
      // (the trigger has to come up before a gun fires again)
      if (this.fight.handsFull && !input.isDown('Mouse0')) this.fight.handsFull = false;
      if (!limp && !p.rush && input.wasPressed('KeyT')) {
        this.search(view);
        const load = this.near?.take();
        if (load) this.pick(load);
        else this.say('Nothing to grab: get close to a car or a broken drone');
      }
    }

    // --- dive
    if (!limp && !p.rush && !this.load && input.wasPressed('KeyX')) this.dive(view);
    if (p.rush?.slam) {
      this.steerDive(view, dt);
      if (p.rush.time > 7) p.endRush(p.vel, false);
    }

    // --- punch
    if (!limp && !p.rush && !this.load && this.punchRest <= 0 && input.wasPressed('KeyZ')) this.dash(view);
    if (this.punch) this.swing();
  }

  /** After everyone has moved: a drone in your hands goes where you go. */
  late(dt: number) {
    const l = this.load;
    if (l) {
      l.time += dt;
      if (l.drone) {
        const d = l.drone;
        d.stun = 0.6;
        d.downTime = Math.min(d.downTime, 1);
        const p = this.player;
        _a.copy(p.pos).setY(p.pos.y + 0.95).add(this.grip);
        d.player.ragdoll.carry(_b.lerpVectors(l.from, _a, ease(l.time / M.grab.time)), p.vel);
      }
    }
  }

  /** Every frame, before the wrecks move: holds the load, and follows what was thrown. */
  frame(dt: number, at: THREE.Vector3, view: View) {
    const p = this.player;
    const l = this.load;
    if (l) {
      // over your head as you see it, whichever way you look
      _a.crossVectors(view.forward, UP);
      if (_a.lengthSq() < 1e-4) _a.set(Math.cos(view.yaw), 0, -Math.sin(view.yaw));
      _a.normalize();
      _b.crossVectors(_a, view.forward);
      if (l.drone) this.grip.copy(_b).multiplyScalar(0.75).addScaledVector(view.forward, 0.55).addScaledVector(_a, 0.45);
      else {
        // lying flat in flight, the shoulders are ahead of the middle and not above it
        this.flat += ((p.state === 'flight' ? 1 : 0) - this.flat) * (1 - Math.exp(-9 * dt));
        this.reach = 0.95 - 0.42 * this.flat;
        this.grip.copy(_b).multiplyScalar(this.reach + this.thick).addScaledVector(view.forward, 0.5 * this.flat);
      }
      if (l.piece) {
        const b = l.piece.body!;
        const k = ease(l.time / M.grab.time);
        _c.copy(at).setY(at.y + 0.95);
        // it leaves the road where it lay, and ends up in your hands
        b.pos.lerpVectors(l.from, _d.copy(_c).add(this.grip), k);
        _q.setFromRotationMatrix(_m.makeBasis(_c.copy(_a).negate(), _b, view.forward)); // nose ahead
        b.rot.slerpQuaternions(l.rot, _q, k);
        b.vel.copy(p.vel);
      }
      p.hold = (p.hold ?? new THREE.Vector3()).copy(at).setY(at.y + 0.95).addScaledVector(this.grip, 1);
      if (l.piece) p.hold.addScaledVector(_b, -this.thick);
    } else p.hold = null;

    for (let i = this.thrown.length - 1; i >= 0; i--) if (this.follow(this.thrown[i], dt)) this.thrown.splice(i, 1);

    // what your hands could do now
    this.look -= dt;
    if (this.look <= 0) {
      this.look = 0.12;
      if (!l) this.search(view);
      this.mark = l || p.rush ? null : this.target(view);
    }
    const h = this.fight.hints;
    h.length = 0;
    if (p.state !== 'ragdoll' && !p.rush) {
      if (l && l.time > M.grab.time) h.push({ at: _none, key: 'T', text: 'THROW' });
      else if (!l && this.near) h.push({ at: this.near.at, key: 'T', text: 'GRAB' });
      if (this.mark?.alive && this.punchRest <= 0) h.push({ at: chest(this.mark, this.markAt), key: 'Z', text: 'PUNCH' });
    }
    this.fight.ready[0] = l ? 1 : this.near ? 1 : 0;
    this.fight.ready[1] = l ? 0 : THREE.MathUtils.clamp(1 - this.slamRest / M.slam.cooldown, 0, 1);
    this.fight.ready[2] = l ? 0 : THREE.MathUtils.clamp(1 - this.punchRest / M.punch.cooldown, 0, 1);
  }
  private readonly markAt = new THREE.Vector3();

  // ---------------------------------------------------------------- grab and throw
  private search(view: View) {
    const from = chest(this.fight.hero, new THREE.Vector3());
    this.near = null;
    // a drone that can't fight back comes first
    let best = Infinity;
    for (const d of this.fight.drones) {
      if (this.fight.parked(d) || d.player.state !== 'ragdoll' || (d.alive && d.stun <= 0.2)) continue;
      const at = chest(d, _a);
      const far = at.distanceTo(from);
      if (far > M.grab.reach * 1.5 || far > best) continue;
      best = far;
      this.near = {
        at: at.clone(),
        take: () => ({ piece: null, drone: d, time: 0, from: chest(d, new THREE.Vector3()), rot: new THREE.Quaternion() }),
      };
    }
    if (this.near) return;
    const found = this.wreckage.reachable(from, view.forward, M.grab.reach);
    if (!found) return;
    this.near = {
      at: found.at,
      take: () => {
        const piece = this.wreckage.lift(found.what);
        return piece && { piece, drone: null, time: 0, from: piece.body!.pos.clone(), rot: piece.body!.rot.clone() };
      },
    };
  }

  private pick(l: Load) {
    this.load = l;
    this.near = null;
    this.thick = l.piece ? Math.max(0.4, -l.piece.body!.min.y) : 0;
    this.fight.handsFull = true;
    this.fight.carried = l.drone;
    this.player.disarmed = true;
    this.player.quick = l.piece ? M.grab.heavy : 1;
    this.onGrab(l.from, !!l.piece);
  }

  private drop() {
    const l = this.load!;
    this.load = this.fight.carried = null;
    this.player.quick = 1;
    if (l.piece && this.wreckage.pieces.includes(l.piece)) this.wreckage.release(l.piece, this.player.vel, _a.set(0, 0, 0));
  }

  private throwIt(view: View) {
    const l = this.load!;
    const p = this.player;
    const from = l.piece ? l.piece.body!.pos.clone() : l.drone!.player.ragdoll.p[J.neck].clone();
    const meant = this.fight.meant(view);
    const target = p.aimPoint(view, new THREE.Vector3());
    if (meant) target.copy(meant.at);
    // the heavier, the slower; running up to it helps
    const mass = l.piece?.body!.mass ?? 120;
    const speed = M.grab.speed * Math.min(1, 1900 / mass) ** 0.35 + Math.max(0, p.vel.dot(view.forward)) * 0.6;
    // where it (and whoever you mean) will be: the air slows it down, and it drops
    const drag = l.piece ? 0.004 : CONFIG.player.airDrag;
    const aim = target.clone();
    let t = 0;
    for (let i = 0; i < 4; i++) {
      const far = aim.distanceTo(from);
      t = Math.min(3, (Math.exp(drag * far) - 1) / (drag * speed));
      aim.copy(target);
      if (meant) aim.addScaledVector(meant.who.player.vel, t);
    }
    const dir = aim.sub(from).normalize();
    const vel = dir.clone().multiplyScalar(speed);
    vel.y += CONFIG.gravity * t * 0.5;
    this.load = this.fight.carried = null;
    p.quick = 1;
    if (l.piece) this.wreckage.release(l.piece, vel, _a.crossVectors(UP, dir).multiplyScalar(2 + Math.random() * 3).addScaledVector(dir, (Math.random() - 0.5) * 6));
    else {
      l.drone!.player.ragdoll.launch(vel);
      l.drone!.stun = 2.5;
      l.drone!.downTime = Math.min(l.drone!.downTime, 2);
    }
    this.thrown.push({ piece: l.piece, drone: l.drone, at: from.clone(), vel, age: 0 });
    // the arms follow through
    p.fist = false;
    p.aimHand = 1;
    p.aimTime = 0.35;
    p.aimTarget.copy(from).addScaledVector(dir, 60);
    this.onThrow(from, dir);
  }

  /** Something in the air: did it meet a drone, or come down? True once it is done. */
  private follow(t: Thrown, dt: number): boolean {
    t.age += dt;
    const was = _a.copy(t.at);
    const gone = t.piece ? !this.wreckage.pieces.includes(t.piece) : this.fight.parked(t.drone!);
    if (gone) {
      // it burst against a wall or the road
      if (t.vel.length() > 25) this.burst(t, t.at.clone(), null);
      return true;
    }
    const now = t.piece ? t.piece.body!.pos : chest(t.drone!, _b);
    const size = t.piece ? t.piece.body!.radius * 0.7 + 1 : 1.8;
    const way = _c.subVectors(now, was);
    const l2 = way.lengthSq() || 1;
    for (const d of this.fight.drones) {
      if (!d.alive || d === t.drone) continue;
      const at = chest(d, _d);
      const k = THREE.MathUtils.clamp(at.clone().sub(was).dot(way) / l2, 0, 1);
      if (at.distanceTo(was.clone().addScaledVector(way, k)) > size) continue;
      const hit = at.clone();
      this.fight.bash(d, M.grab.damage, hit, t.vel.clone().multiplyScalar(0.7), 2);
      if (t.piece) this.wreckage.crack(t.piece, hit, t.vel.clone().normalize().negate(), 70);
      this.burst(t, hit, d);
      return true;
    }
    t.at.copy(now);
    if (t.piece) t.vel.copy(t.piece.body!.vel);
    else {
      const v = t.drone!.player.vel;
      // stopped short: it hit something
      if (t.age > 0.05 && v.length() < t.vel.length() * 0.6 && t.vel.length() > 25) {
        this.burst(t, t.at.clone(), null);
        return true;
      }
      t.vel.copy(v);
    }
    return t.age > 8 || t.vel.lengthSq() < 100;
  }

  /** Whatever was thrown comes to a sudden end; everyone near it gets some of that. */
  private burst(t: Thrown, at: THREE.Vector3, struck: Drone | null) {
    const body = t.drone;
    this.onCrash(at, !body);
    if (body?.alive) this.fight.bash(body, 55, at, t.vel.clone().multiplyScalar(-0.15).setY(4), 1.5);
    for (const d of this.fight.drones) {
      if (!d.alive || d === struck || d === body) continue;
      const c = chest(d, new THREE.Vector3());
      const far = c.distanceTo(at);
      if (far > M.grab.blast) continue;
      const k = 1 - far / M.grab.blast;
      this.fight.bash(d, M.grab.blastDamage * k, c.clone(), c.sub(at).normalize().multiplyScalar(22 * k));
    }
  }

  // ---------------------------------------------------------------- the slam
  private dive(view: View) {
    const p = this.player;
    if (this.slamRest > 0) return;
    const floor = this.world.raycast(chest(this.fight.hero, _a), _b.set(0, -1, 0), M.slam.minHeight + 0.95, _hit);
    if (floor || p.state === 'grounded' || p.state === 'landing') {
      this.say('Fly higher first, then X to slam down');
      return;
    }
    this.diveFrom = p.pos.y;
    p.startRush(this.diveWay(view, _c).multiplyScalar(M.slam.speed), M.slam.accel, true);
    this.onDive();
  }

  /** Where you look, but always down. */
  private diveWay(view: View, out: THREE.Vector3) {
    out.copy(view.forward);
    if (out.y > -0.6) {
      const flat = Math.hypot(out.x, out.z) || 1;
      out.set((out.x / flat) * 0.62, -0.78, (out.z / flat) * 0.62);
    }
    return out.normalize();
  }

  private steerDive(view: View, dt: number) {
    const r = this.player.rush!;
    // against a wall: straight down along it
    if (r.blocked) _c.set(0, -1, 0);
    else this.diveWay(view, _c);
    _d.copy(r.vel).normalize().lerp(_c, 1 - Math.exp(-5 * dt)).normalize();
    r.vel.copy(_d).multiplyScalar(M.slam.speed);
  }

  private slam(speed: number) {
    const S = M.slam;
    const p = this.player;
    this.slamRest = S.cooldown;
    const at = p.pos.clone();
    const power = THREE.MathUtils.clamp(0.45 + (this.diveFrom - at.y) / 70, 0.5, 1) * Math.min(1, speed / (S.speed * 0.6));
    const radius = S.radius * (0.6 + 0.4 * power);
    this.wreckage.heave(at, radius, power);
    for (const d of this.fight.drones) {
      if (this.fight.parked(d)) continue;
      const c = chest(d, new THREE.Vector3());
      const far = c.distanceTo(at);
      if (far > radius) continue;
      const k = power * (1 - (far / radius) ** 2);
      const push = c.clone().sub(at).setY(0).normalize().multiplyScalar(S.push * k);
      push.y = S.push * 0.6 * k;
      this.fight.bash(d, S.damage * k, c, push, 1 + 1.5 * k);
    }
    this.onSlam(at, power);
  }

  // ---------------------------------------------------------------- the punch
  /** The drone you would punch: near, ahead, and nothing in between. */
  private target(view: View): Drone | null {
    const from = chest(this.fight.hero, new THREE.Vector3());
    let who: Drone | null = null;
    let best = Infinity;
    for (const d of this.fight.drones) {
      if (!d.alive) continue;
      const far = chest(d, _a).distanceTo(from);
      if (far > M.punch.reach) continue;
      const off = _b.subVectors(_a, view.position).angleTo(view.forward);
      if (off > M.punch.cone && far > 5) continue;
      const score = far * (0.4 + off);
      if (score >= best) continue;
      _b.subVectors(_a, from).normalize();
      if (this.world.raycast(from, _b, far - 1, _hit)) continue;
      best = score;
      who = d;
    }
    return who;
  }

  private dash(view: View) {
    const p = this.player;
    const who = this.target(view);
    const before = p.vel.length();
    const flying = p.state === 'flight';
    const from = chest(this.fight.hero, new THREE.Vector3());
    const way = who ? chest(who, new THREE.Vector3()).sub(from).normalize() : view.forward.clone();
    // (no one there: a short lunge, good enough for a parked car)
    const vel = who ? way.clone().multiplyScalar(M.punch.speed).add(who.player.vel) : way.clone().multiplyScalar(Math.max(44, p.vel.dot(way)));
    this.hand = -this.hand;
    this.punch = { who, rush: p.startRush(vel, M.punch.accel, false), flying, way, before };
    p.fist = true;
    this.aim(from, way);
    this.onDash(from, way);
  }

  private aim(from: THREE.Vector3, way: THREE.Vector3) {
    const p = this.player;
    p.aimHand = this.hand;
    p.aimTime = 0.3;
    p.aimTarget.copy(from).addScaledVector(way, 40);
  }

  private swing() {
    const u = this.punch!;
    const p = this.player;
    if (p.rush !== u.rush) {
      this.punch = null; // knocked out of it
      return;
    }
    const from = chest(this.fight.hero, new THREE.Vector3());
    const d = u.who;
    if (d && d.alive) {
      const to = chest(d, new THREE.Vector3()).sub(from);
      const far = to.length();
      if (far > 0.1) u.way.copy(to).divideScalar(far);
      this.aim(from, u.way);
      if (far < 2.4) {
        const at = chest(d, new THREE.Vector3()).addScaledVector(u.way, -0.4);
        const keep = d.player.vel.clone();
        this.fight.bash(d, M.punch.damage, at, u.way.clone().multiplyScalar(M.punch.push).add(_a.set(0, 6, 0)), 1.2);
        this.end(keep.multiplyScalar(0.7).addScaledVector(u.way, 6));
        this.onPunch(at, u.way);
        return;
      }
      u.rush.vel.copy(u.way).multiplyScalar(M.punch.speed).add(d.player.vel);
    }
    if (u.rush.blocked || u.rush.time > (d ? M.punch.time : 0.2)) {
      const v = p.vel.clone();
      v.setLength(Math.min(v.length(), Math.max(28, u.before)));
      this.end(v);
    }
  }

  private end(vel: THREE.Vector3) {
    this.player.endRush(vel, !this.punch!.flying);
    this.punch = null;
    this.punchRest = M.punch.cooldown;
  }
}

const _m = new THREE.Matrix4();
/** (a hint about what is in your hands has no place in the city) */
const _none = new THREE.Vector3(NaN, 0, 0);
const ease = (t: number) => {
  const k = THREE.MathUtils.clamp(t, 0, 1);
  return k * k * (3 - 2 * k);
};
