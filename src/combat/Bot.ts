import * as THREE from 'three';
import { CONFIG } from '../config';
import type { Controls } from '../core/Input';
import type { View } from '../player/Player';
import { makeRayHit, type World } from '../world/Collision';
import { BEAM, CANNON, REPULSOR, SHOCK } from './Arms';
import { chest, turnToward, type Fighter } from './Fighter';
import { DART, HEAVY, HOMING, SWARM, type Rockets } from './Rockets';

/**
 * How good the drones are. CONFIG.bots.level picks a row (1 = first).
 *   aim: how far off their shots wander (rad); lag: how slowly their aim follows you (1/s, higher = quicker)
 *   gap: seconds between shots; charge: how often they charge one up
 *   rockets: seconds between salvos; flare: how often they answer a rocket with flares, after `react` seconds
 *   boost: how often they come in at full boost; dodge: how often they break away from a rocket
 */
export const LEVELS = [
  { name: 'EASY', aim: 0.06, lag: 3, gap: [1.5, 3.0], charge: 0.1, rockets: 26, flare: 0.35, react: 0.9, boost: 0.5, dodge: 0.3 },
  { name: 'NORMAL', aim: 0.038, lag: 4.5, gap: [0.9, 2.0], charge: 0.25, rockets: 15, flare: 0.6, react: 0.6, boost: 0.65, dodge: 0.55 },
  { name: 'HARD', aim: 0.024, lag: 6.5, gap: [0.4, 1.1], charge: 0.35, rockets: 9, flare: 0.8, react: 0.4, boost: 0.8, dodge: 0.8 },
  { name: 'VERY HARD', aim: 0.015, lag: 9, gap: [0.4, 1.0], charge: 0.45, rockets: 6, flare: 0.92, react: 0.28, boost: 0.9, dodge: 0.95 },
  { name: 'ACE', aim: 0.008, lag: 13, gap: [0.3, 0.7], charge: 0.5, rockets: 4.5, flare: 1, react: 0.18, boost: 1, dodge: 1 },
];
export const level = () => LEVELS[THREE.MathUtils.clamp(Math.round(CONFIG.bots.level), 1, LEVELS.length) - 1];

const _to = new THREE.Vector3();
const _want = new THREE.Vector3();
const _d = new THREE.Vector3();
const _e = new THREE.Vector3();
const _eye = new THREE.Vector3();
const _hit = makeRayHit();
const UP = new THREE.Vector3(0, 1, 0);

/** pass: on his tail (or straight at him), guns out; away: breaking off; duel: circling in hover */
type Plan = 'approach' | 'pass' | 'away' | 'duel';

/** Flies a drone through the very same controls you use: keys, and where it looks. */
export class Bot implements Controls {
  readonly view: View = { yaw: 0, position: new THREE.Vector3(), forward: new THREE.Vector3(0, 0, -1) };
  private down = new Set<string>();
  private pressed = new Set<string>();
  private plan: Plan = 'approach';
  private planTime = 0;
  /** for 'away': where it runs to before it turns round */
  private readonly goal = new THREE.Vector3();
  private think = Math.random() * 0.1;
  private seesHim = false;
  private readonly steer = new THREE.Vector3(0, 0, -1);
  private avoiding = 0;
  private strafe = 1;
  private strafeTime = 0;
  private shotTime = 2 + Math.random() * 2;
  private holdShot = 0;
  private rocketTime: number;
  private reactTime = -1;
  private dodge = 0;
  private boost = false;
  private nod = Math.random() * 100;
  private helpless = 0;
  /** how far behind him it likes to sit (m) */
  private gap = 45;
  private push = 0;

  constructor(
    private me: Fighter,
    private world: World,
    private rockets: Rockets,
  ) {
    this.rocketTime = level().rockets * (0.15 + Math.random() * 0.5);
  }

  isDown(code: string) {
    return this.down.has(code);
  }
  wasPressed(code: string) {
    return this.pressed.has(code);
  }
  private key(code: string, on: boolean) {
    if (on === this.down.has(code)) return;
    if (on) {
      this.down.add(code);
      this.pressed.add(code);
    } else this.down.delete(code);
  }
  private tap(code: string) {
    this.pressed.add(code);
  }
  private release() {
    this.down.clear();
  }

  /** back in the fight, fresh */
  reset() {
    this.release();
    this.pressed.clear();
    this.plan = 'approach';
    this.planTime = 0;
    this.rocketTime = level().rockets * (0.15 + Math.random() * 0.5);
    this.shotTime = 1 + Math.random() * 2;
    this.reactTime = -1;
    this.dodge = this.holdShot = 0;
    this.view.forward.copy(this.me.player.flightDir);
  }

  private go(plan: Plan) {
    this.plan = plan;
    this.planTime = 0;
    this.boost = Math.random() < level().boost;
    this.gap = 32 + Math.random() * 34;
  }

  /** Decides what to press for the next physics step. */
  control(dt: number, foe: Fighter) {
    this.pressed.clear();
    const L = level();
    const p = this.me.player;
    if (!this.me.alive) {
      this.release();
      return;
    }
    this.planTime += dt;
    this.shotTime -= dt;
    this.rocketTime -= dt;
    this.dodge -= dt;
    this.nod += dt;
    chest(this.me, _eye);
    this.view.position.copy(_eye).addScaledVector(UP, 0.5);

    if (p.state === 'ragdoll') {
      this.release();
      this.helpless += dt;
      if (this.helpless > 1.2 + L.react && this.me.stun <= 0) this.tap('Space');
      return;
    }
    this.helpless = 0;
    if (!p.powered) {
      // on its feet, or falling: light the thrusters
      this.release();
      if (p.stateTime > 0.35) this.tap('Space');
      return;
    }

    chest(foe, _to).sub(_eye);
    const dist = _to.length();
    this.think -= dt;
    if (this.think <= 0) {
      this.think += 0.1;
      this.seesHim = !this.world.raycast(_eye, _d.copy(_to).divideScalar(dist || 1), Math.max(0, dist - 1.5), _hit);
      this.decide(dist, foe);
      this.watchRockets(L);
    }
    if (this.reactTime > 0) {
      this.reactTime -= dt;
      if (this.reactTime <= 0) this.me.weapons.drop();
    }

    if (p.state === 'hover') this.hover(dt, dist, foe, L);
    else this.fly(dt, dist, foe, L);
    this.shoot(dt, dist, foe, L);
    this.view.yaw = Math.atan2(-this.view.forward.x, -this.view.forward.z);
  }

  private decide(dist: number, foe: Fighter) {
    if (this.plan === 'approach' && dist < 110 && this.seesHim) this.go(foe.player.speed > 45 || Math.random() < 0.35 ? 'pass' : 'duel');
    else if (this.plan === 'pass') {
      // he has stopped: circle him. Too close, or long enough: break off and come again
      if (foe.player.speed < 20 && dist < 70) this.go('duel');
      else if (dist < 14 || this.planTime > 14) this.runTo(foe);
      else if (dist > 190 || (!this.seesHim && this.planTime > 2)) this.go('approach');
    }
    else if (this.plan === 'away' && (this.planTime > 3 || _eye.distanceTo(this.goal) < 25)) this.go('approach');
    else if (this.plan === 'duel' && (dist > 115 || this.planTime > 9 || (!this.seesHim && this.planTime > 3))) this.go('approach');
  }

  private runTo(foe: Fighter) {
    this.go('away');
    const a = Math.atan2(this.me.player.vel.x, this.me.player.vel.z) + (Math.random() - 0.5) * 1.6;
    this.goal.set(foe.player.pos.x + Math.sin(a) * 130, Math.max(25, foe.player.pos.y + 15 + Math.random() * 45), foe.player.pos.z + Math.cos(a) * 130);
  }

  /** Someone fired at it: flares, and hard to one side. */
  private watchRockets(L: (typeof LEVELS)[number]) {
    const r = this.rockets.after(this.me)[0];
    if (!r || this.reactTime > 0 || r.pos.distanceTo(_eye) > 170 || this.dodge > -1.2) return;
    this.dodge = 0;
    if (Math.random() < L.flare) this.reactTime = L.react * (0.6 + Math.random() * 0.8);
    if (Math.random() < L.dodge) {
      this.dodge = 1.3;
      this.goal.copy(r.dir).cross(UP).normalize().multiplyScalar(Math.random() < 0.5 ? 90 : -90).add(_eye);
      this.goal.y += Math.random() * 60 - 10;
      this.goal.y = Math.max(15, this.goal.y);
      this.plan = 'away';
      this.planTime = 2.4;
      this.boost = true;
    }
  }

  /** Aim at him, as well as this level can: a little behind, and never quite steady. */
  private aimAt(dt: number, dist: number, foe: Fighter, L: (typeof LEVELS)[number]) {
    chest(foe, _want).sub(this.view.position).normalize();
    const w = L.aim * (1 + Math.min(1.5, foe.player.speed / 60));
    const t = this.nod;
    _d.crossVectors(_want, UP).normalize();
    _want.addScaledVector(_d, w * (Math.sin(t * 1.9) + Math.sin(t * 3.7 + 1) * 0.6));
    _want.addScaledVector(UP, w * (Math.sin(t * 2.3 + 2) * 0.7 + Math.sin(t * 4.1) * 0.4)).normalize();
    // (close up it can't swing round fast enough)
    turnToward(this.view.forward, _want, (this.view.forward.angleTo(_want) * L.lag + 0.4) * dt * Math.min(1, 0.4 + dist / 40));
  }

  private hover(dt: number, dist: number, foe: Fighter, L: (typeof LEVELS)[number]) {
    this.me.player.quick = CONFIG.bots.speed;
    this.key('KeyS', false);
    this.key('ShiftLeft', false);
    if (this.plan !== 'duel') {
      // back to flying: look where it wants to go, then burst off
      this.heading(foe, _want);
      this.clear(_want, 30);
      turnToward(this.view.forward, _want, 6 * dt);
      if (this.view.forward.angleTo(_want) < 0.3 && this.me.player.stateTime > 0.4) this.tap('ShiftLeft');
      this.key('KeyW', false);
      this.key('KeyA', false);
      this.key('KeyD', false);
      return;
    }
    this.aimAt(dt, dist, foe, L);
    // circle him, now this way, now that
    this.strafeTime -= dt;
    if (this.strafeTime <= 0) {
      this.strafeTime = 0.8 + Math.random() * 1.8;
      this.strafe = Math.random() < 0.15 ? 0 : Math.random() < 0.5 ? -1 : 1;
    }
    const c = this.me.player.contacts;
    if (c.wall) this.strafe = -this.strafe;
    this.key('KeyD', this.strafe > 0);
    this.key('KeyA', this.strafe < 0);
    // (forward only in short presses: held down it would tip over into flight)
    this.push = this.push > 0.5 ? -0.15 : this.push + dt;
    this.key('KeyW', dist > 48 && this.push > 0);
    this.key('KeyS', dist < 24);
    const wish = Math.max(3, foe.player.pos.y + 5 + Math.sin(this.nod * 0.5) * 4) - this.me.player.pos.y;
    this.key('Space', wish > 2);
    this.key('KeyC', wish < -3);
  }

  /** where it would fly if nothing were in the way */
  private heading(foe: Fighter, out: THREE.Vector3) {
    if (this.plan === 'away') out.copy(this.goal).sub(_eye);
    else {
      chest(foe, out);
      const d = out.distanceTo(_eye);
      if (!this.seesHim) out.y += 45 + d * 0.12; // over the roofs
      else out.addScaledVector(foe.player.vel, Math.min(1.5, d / 90)).addScaledVector(UP, Math.min(12, d * 0.05));
      out.sub(_eye);
    }
    return out.normalize();
  }

  private fly(dt: number, dist: number, foe: Fighter, L: (typeof LEVELS)[number]) {
    const p = this.me.player;
    for (const k of ['KeyA', 'KeyD', 'Space', 'KeyC']) this.key(k, false);
    const far = this.plan === 'approach' && dist > 120;
    this.key('ShiftLeft', (far || this.plan === 'away' ? this.boost : false) || dist > 330);
    this.key('KeyW', true);
    this.key('KeyS', this.plan === 'duel');
    // on his tail: as fast as it takes to stay there
    const top = CONFIG.bots.speed;
    p.quick = this.plan === 'pass' ? THREE.MathUtils.clamp((foe.player.speed + (dist - this.gap) * 0.9) / 64, 0.35, top) : top;
    this.avoiding -= dt;
    if (this.plan === 'pass' && this.seesHim && this.avoiding <= 0) {
      // straight at him, guns out
      this.aimAt(dt, dist, foe, L);
      this.steer.copy(this.view.forward);
      if (this.clear(this.steer, p.speed * 0.8 + 6)) return;
    }
    if (this.avoiding <= 0) {
      this.heading(foe, this.steer);
      if (!this.clear(this.steer, p.speed * 1.4 + 14)) this.avoiding = 0.25;
    }
    turnToward(this.view.forward, this.steer, 3.6 * dt);
    if (this.avoiding > 0 && p.speed > 70) this.key('ShiftLeft', false);
  }

  /** Bends a direction round whatever is in the way. True if it was clear already. */
  private clear(dir: THREE.Vector3, look: number): boolean {
    const p = this.me.player;
    const free = (d: THREE.Vector3) => {
      let best = this.world.raycast(_eye, d, look, _hit) ? _hit.dist : look;
      // a body's width either side
      _e.crossVectors(d, UP).normalize().multiplyScalar(1.6);
      for (const s of [-1, 1]) {
        const o = _eye.clone().addScaledVector(_e, s);
        if (this.world.raycast(o, d, best, _hit)) best = Math.min(best, _hit.dist);
      }
      return best;
    };
    // what it is flying at now matters as much as where it wants to go
    const sp = p.speed;
    const ahead = sp > 12 ? free(_d.copy(p.vel).divideScalar(sp)) : look;
    if (free(dir) >= look && ahead >= look * 0.75) return true;
    const base = dir.clone();
    let score = -Infinity;
    for (const [yaw, up] of [[0, 0], [0, 0.6], [0, 1.4], [0.6, 0.2], [-0.6, 0.2], [1.2, 0.3], [-1.2, 0.3], [0.5, 1], [-0.5, 1], [2, 0.4], [-2, 0.4], [0, 4]]) {
      const c = base.clone().applyAxisAngle(UP, yaw);
      c.addScaledVector(UP, up).normalize();
      const s = free(c) / look - c.angleTo(base) * 0.22 - (sp > 12 ? c.angleTo(_d) * 0.08 : 0);
      if (s > score) {
        score = s;
        dir.copy(c);
      }
    }
    return false;
  }

  private shoot(dt: number, dist: number, foe: Fighter, L: (typeof LEVELS)[number]) {
    const w = this.me.weapons;
    chest(foe, _want).sub(this.view.position).normalize();
    const off = this.view.forward.angleTo(_want);
    const on = this.seesHim && foe.player.state !== 'ragdoll';
    if (this.holdShot > 0) {
      this.holdShot -= dt;
      this.key('Mouse0', this.holdShot > 0);
      return;
    }
    if (on && this.shotTime <= 0 && dist < 190 && off < 0.2 && this.me.player.disarmed === (this.me.arms.kind !== REPULSOR)) {
      this.shotTime = THREE.MathUtils.lerp(L.gap[0], L.gap[1], Math.random());
      // whatever suits the distance
      const arms = this.me.arms;
      const r = Math.random();
      const can = (kind: number) => !arms.blocked(kind) && arms.left(kind) > 0.4;
      if (r < 0.42 && dist < 170 && can(CANNON)) {
        arms.kind = CANNON;
        this.holdShot = 0.5 + Math.random() * 0.9;
      } else if (r < 0.7 && dist < 125 && can(BEAM)) {
        arms.kind = BEAM;
        this.holdShot = 0.5 + Math.random() * 0.7;
      } else if (r < 0.8 && dist > 20 && dist < 110 && can(SHOCK)) {
        arms.kind = SHOCK;
        this.holdShot = 0.03;
      } else {
        arms.kind = REPULSOR;
        this.holdShot = Math.random() < L.charge ? 0.5 + Math.random() * 0.5 : 0.03;
      }
      this.key('Mouse0', true);
    }
    if (on && w.locked && w.target === foe && this.rocketTime <= 0 && dist > 35 && this.rockets.after(foe).length < 4) {
      this.rocketTime = L.rockets * (0.7 + Math.random() * 0.6);
      // mostly the ordinary ones
      const r = Math.random();
      w.kind = r < 0.55 ? HOMING : r < 0.77 ? SWARM : r < 0.93 ? DART : HEAVY;
      if (!w.ready) w.kind = HOMING;
      w.fire();
    }
  }
}
