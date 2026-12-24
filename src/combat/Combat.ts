import * as THREE from 'three';
import { CONFIG } from '../config';
import type { Controls } from '../core/Input';
import { Fireballs } from '../fx/Fireball';
import { BODY_CENTER, Player, type RepulsorShot, type View } from '../player/Player';
import { DEFAULT_LOADOUT } from '../player/Loadout';
import { PlayerVisual, type Livery } from '../player/PlayerVisual';
import { SuitDamage } from '../player/SuitDamage';
import { makeRayHit, type World } from '../world/Collision';
import { Arms, BEAM, CANNON, Guns, REPULSOR } from './Arms';
import { Bot } from './Bot';
import { chest, rayMeets, type Fighter } from './Fighter';
import { Flares } from './Flares';
import { Rockets, ROCKETS, SPECS } from './Rockets';
import { Weapons } from './Weapons';

export { level, LEVELS } from './Bot';
export type { Fighter } from './Fighter';
export { ROCKETS, SPECS } from './Rockets';
export { ARMS, BEAM, CANNON, REPULSOR, SHOCK } from './Arms';

/** the drones' own paint: dark, with hot eyes, so you can tell them from yourself */
const LIVERY: Livery[] = [
  { shell: 0x3a4152, plate: 0xe08a2e, accent: 0x7a4a22, light: 0xff4a28 },
  { shell: 0x2f4a48, plate: 0xc9ced4, accent: 0x59636b, light: 0xff5a1e },
  { shell: 0x4a2f52, plate: 0xb9a27a, accent: 0x5c4a3c, light: 0xff3a4a },
  { shell: 0x35383f, plate: 0xa8322e, accent: 0x5a2622, light: 0xffa01e },
];
const NAMES = ['KITE', 'WASP', 'HARRIER', 'SHRIKE', 'MERLIN', 'OSPREY'];

const R = CONFIG.rockets;
const B = CONFIG.bots;
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _d = new THREE.Vector3();
const _w = new THREE.Vector3();
const _n = new THREE.Vector3();
const _hit = makeRayHit();
const NO_KEYS: Controls = { isDown: () => false, wasPressed: () => false };

/** what a drone's hit on another drone counts */
const between = () => (B.rivals ? B.feud : B.stray);

export interface Drone extends Fighter {
  pilot: Bot;
  /** seconds since it was destroyed */
  downTime: number;
  /** seconds until it looks round for someone else to fight, and until it can be provoked again */
  foeTime: number;
  calm: number;
  /** who hit it last, and for how long a crash still counts as their doing (s) */
  blame: Fighter | null;
  blameTime: number;
}

/**
 * The fight: you against the drones. Owns the drones, everyone's rockets and flares, who
 * gets hurt by what, and sending in new drones. It runs in the fixed physics step; effects
 * and sound hang on the hooks.
 */
export class Combat {
  readonly hero: Fighter;
  readonly drones: Drone[] = [];
  readonly fighters: Fighter[] = [];
  readonly flares: Flares;
  readonly rockets: Rockets;
  readonly guns: Guns;
  /** drones destroyed by you */
  kills = 0;
  private sent = 0;
  /** something is in your hands: no shooting */
  handsFull = false;
  /** what your hands could do right now, shown beside it (see Moves.ts) */
  readonly hints: { at: THREE.Vector3; key: string; text: string }[] = [];
  /** grab, slam: 0..1, how ready each is */
  readonly ready = [1, 1];
  /** the drone in your hands, if any: you don't aim at that one */
  carried: Fighter | null = null;
  /** B turns the drones on and off */
  active = true;
  private readonly trail: Fireballs | null;

  onBlast: (at: THREE.Vector3, normal: THREE.Vector3, owner: Fighter, box: number, power: number) => void = () => {};
  /** you changed to another kind of rocket */
  onRocket: (kind: number) => void = () => {};
  /** you took up another weapon */
  onPick: (kind: number) => void = () => {};
  /** a cannon round or beam hits something */
  onStrike: (kind: number, by: Fighter, at: THREE.Vector3, normal: THREE.Vector3, box: number) => void = () => {};
  onShock: (at: THREE.Vector3, by: Fighter) => void = () => {};
  onLaunch: (at: THREE.Vector3, dir: THREE.Vector3, by: Fighter) => void = () => {};
  onFlares: (at: THREE.Vector3, by: Fighter) => void = () => {};
  /** a drone's repulsor went off */
  onShot: (shot: RepulsorShot, by: Fighter) => void = () => {};
  /** the last blow you took (for the display) */
  /** your last hit on a drone (for the display) */
  readonly lastHit = { count: 0, kill: false };
  readonly lastHurt = { count: 0, force: 0, from: new THREE.Vector3() };
  /** you were hit: how hard (0..1), and from where */
  onHurt: (force: number, from: THREE.Vector3) => void = () => {};
  /** by: whose doing it was (null: it flew into something by itself) */
  onDestroyed: (d: Drone, at: THREE.Vector3, left: number, by: Fighter | null) => void = () => {};
  /** you: you are one of the two */
  onRam: (at: THREE.Vector3, speed: number, you: boolean) => void = () => {};
  /** a wreck's last bits burn out */
  onGone: (at: THREE.Vector3) => void = () => {};
  /** what is left of a drone slams into something */
  onWreck: (d: Drone, vel: THREE.Vector3, speed: number) => void = () => {};

  constructor(
    scene: THREE.Scene,
    private world: World,
    hero: { player: Player; visual: PlayerVisual; damage: SuitDamage },
    count = B.count,
    smoke = true,
  ) {
    this.trail = smoke ? new Fireballs(scene, 1400) : null;
    this.flares = new Flares(scene, world, this.trail);
    this.rockets = new Rockets(scene, world, this.flares, this.trail);
    this.guns = new Guns(scene, world, this.trail);
    this.guns.onStrike = (kind, by, at, dir, n, box, victim) => {
      this.onStrike(kind, by, at, n, box);
      if (victim) this.struck(kind, by, at, dir, victim);
    };
    this.guns.onShock = (at, by) => this.shock(at.clone(), by);
    this.rockets.onBlast = (at, n, owner, _hitWho, box, kind) => this.explode(at.clone(), n.clone(), owner, box, kind);
    this.hero = this.enlist({ ...hero, name: 'YOU', hero: true, health: B.health, alive: true, knockRest: 0, size: 1 });
    for (let i = 0; i < count; i++) this.build(scene, i);
  }

  private enlist<T extends Omit<Fighter, 'weapons' | 'arms' | 'stun' | 'foe'>>(f: T): T & Fighter {
    const me = f as T & Fighter;
    me.arms = new Arms();
    me.stun = 0;
    me.foe = null;
    me.weapons = new Weapons(() => me, this.world, this.rockets, this.flares);
    me.weapons.onLaunch = (at, dir) => this.onLaunch(at, dir, me);
    me.weapons.onFlares = (at) => this.onFlares(at, me);
    me.player.findBody = (from, dir, range) => {
      let best: { dist: number; who: Fighter } | null = null;
      for (const o of this.fighters) {
        if (o === me || !o.alive || o === this.carried) continue;
        // your own shots are helped a little; theirs have to be on you
        // (they are drawn bigger far from you; to each other they are always the same size)
        const size = o.hero ? 1 : me.hero ? o.size : B.size;
        const t = rayMeets(o, from, dir, best?.dist ?? range, 0.7 * size, 0);
        if (t >= 0) best = { dist: t, who: o };
      }
      return best;
    };
    if (me.hero) me.player.assist = (view) => this.meant(view)?.at ?? null;
    this.fighters.push(me);
    return me;
  }

  private readonly meantAt = new THREE.Vector3();
  /** Aim assist: the drone nearest the crosshair, if it is near enough and in plain sight. */
  meant(view: View): { who: Drone; at: THREE.Vector3 } | null {
    const R = CONFIG.repulsor;
    let who: Drone | null = null;
    let best = Infinity;
    for (const d of this.drones) {
      if (!d.alive || d === this.carried) continue;
      const far = chest(d, _c).sub(view.position).length();
      const off = _c.angleTo(view.forward) - (0.8 * d.size) / far;
      if (far > R.assistRange || off > R.assistCone || off >= best) continue;
      if (this.world.raycast(view.position, _c.divideScalar(far), far - 1, _hit)) continue;
      best = off;
      who = d;
    }
    return who && { who, at: chest(who, this.meantAt) };
  }

  private build(scene: THREE.Scene, i: number) {
    const player = new Player(this.world, new THREE.Vector3(0, 300, 0));
    player.quick = B.speed;
    const visual = new PlayerVisual(scene);
    visual.applyLoadout({ ...DEFAULT_LOADOUT, armor: i % 2 ? 'standard' : 'heavy', pack: 'booster', wings: i % 2 === 1 });
    visual.applyLivery(LIVERY[i % LIVERY.length]);
    const damage = new SuitDamage(this.world, visual, () => 0.8);
    const d = this.enlist({ player, visual, damage, name: '', hero: false, health: B.health, alive: false, knockRest: 0, size: B.size, downTime: 0, foeTime: 0, calm: 0, blame: null, blameTime: 0 }) as unknown as Drone;
    d.pilot = new Bot(d, this.world, this.rockets);
    player.onHit = (vel, speed) => {
      damage.hit(vel, speed, player);
      if (!d.alive && speed > 12 && !d.visual.suit.gone) this.onWreck(d, vel, speed);
      if (d.alive && speed > 18) this.hurt(d, (speed - 18) * B.crashDamage, chest(d, _a), _d.copy(vel).normalize(), null);
    };
    player.onRepulsor = (shot) => {
      this.onShot(shot, d);
      this.shotLands(shot, d);
    };
    this.drones.push(d);
    this.stow(d);
    // the first ones are on their way as you start
    d.downTime = B.respawn - 3 - i * 5;
  }

  /** out of the world until it is sent in (again) */
  private stow(d: Drone) {
    d.alive = false;
    d.visual.suit.gone = true;
    d.player.vel.set(0, 0, 0);
  }

  parked(d: Drone) {
    return !d.alive && d.visual.suit.gone;
  }

  /** Someone new flies in from out of sight. */
  spawn(d: Drone) {
    const p = this.hero.player.pos;
    const L = Math.min(this.world.landHalf, 1e4) + 120;
    const at = new THREE.Vector3();
    for (let k = 0; k < 12; k++) {
      const a = Math.random() * Math.PI * 2;
      at.set(p.x + Math.sin(a) * B.spawnDistance, 0, p.z + Math.cos(a) * B.spawnDistance);
      if (Math.abs(at.x) < L && Math.abs(at.z) < L) break;
    }
    // well above whatever stands there
    const top = this.world.raycast(_a.set(at.x, 600, at.z), _b.set(0, -1, 0), 700, _hit) ? _hit.point.y : 0;
    at.y = Math.max(top + 30, p.y + 25 + Math.random() * 40);
    d.damage.repairAll();
    d.weapons.reset();
    d.arms.reset();
    d.stun = 0;
    d.visual.suit.gone = false;
    d.visual.reset();
    d.health = B.health;
    d.alive = true;
    d.downTime = 0;
    // (nobody already up there has the same name)
    for (let i = 0; i < NAMES.length; i++) {
      d.name = NAMES[this.sent++ % NAMES.length];
      if (!this.drones.some((o) => o !== d && o.alive && o.name === d.name)) break;
    }
    d.foe = d.blame = null;
    d.foeTime = d.calm = d.blameTime = 0;
    d.player.launch(at, _a.subVectors(p, at).setY(0).setLength(55));
    d.pilot.reset();
  }

  /** The one drone d goes for: near ones first, not all on the same one, and somebody always on you. */
  private chooseFoe(d: Drone, dt: number) {
    if (!B.rivals) {
      d.foe = this.hero;
      d.blameTime -= dt;
      return;
    }
    d.foeTime -= dt;
    d.calm -= dt;
    d.blameTime -= dt;
    const fit = (f: Fighter) => f.alive && f !== d && f !== this.carried;
    if (d.foe && fit(d.foe) && d.foeTime > 0) return;
    const others = this.drones.filter((o) => o !== d && o.alive);
    const after = (f: Fighter) => others.filter((o) => o.foe === f).length;
    let foe = this.hero;
    // (one that has strayed comes back to you)
    if (after(foe) > 0 && d.player.pos.distanceTo(foe.player.pos) < B.spawnDistance) {
      let best = Infinity;
      for (const f of this.fighters) {
        if (!fit(f)) continue;
        const score = f.player.pos.distanceTo(d.player.pos) / 150 + after(f) * 0.8 + Math.random() + (f === d.foe ? 0.6 : 0);
        if (score < best) {
          best = score;
          foe = f;
        }
      }
    }
    d.foe = foe;
    d.foeTime = THREE.MathUtils.lerp(B.foeTime[0], B.foeTime[1], Math.random());
  }

  /** Hit by someone it wasn't fighting: it may turn on them. */
  private provoke(d: Drone, by: Fighter) {
    if (!B.rivals || by === d || by === d.foe || !by.alive || d.calm > 0) return;
    d.calm = 2.5;
    if (Math.random() > B.grudge) return;
    if (d.foe === this.hero && !this.drones.some((o) => o !== d && o.alive && o.foe === this.hero)) return;
    d.foe = by;
    d.foeTime = B.foeTime[0];
  }

  /** B: call the drones off, or back in. */
  toggle() {
    this.active = !this.active;
    this.drones.forEach((d, i) => {
      if (!this.active) this.stow(d);
      else d.downTime = B.respawn - 1 - i * 3;
    });
    if (!this.active) this.rockets.live.length = 0;
    return this.active;
  }

  // ---------------------------------------------------------------- every physics step
  /** Your keys, then everyone else. Call right after your own player has stepped. */
  step(dt: number, input: Controls, view: View): { fired: boolean; empty: boolean } {
    const said = { fired: false, empty: false };
    const up = this.hero.player.state !== 'ragdoll';
    if (up && input.wasPressed('KeyQ')) {
      said.fired = this.hero.weapons.fire();
      said.empty = !said.fired && !this.hero.weapons.ready;
    }
    if (up && input.wasPressed('KeyE')) this.hero.weapons.drop();
    if (input.wasPressed('KeyZ')) {
      const w = this.hero.weapons;
      w.kind = (w.kind + 1) % ROCKETS.length;
      this.onRocket(w.kind);
    }
    const arms = this.hero.arms;
    for (let i = 0; i < 4; i++) if (input.wasPressed(`Digit${i + 1}`)) this.pick(i);
    if (input.wasPressed('WheelDown')) this.pick((arms.kind + 1) % 4);
    if (input.wasPressed('WheelUp')) this.pick((arms.kind + 3) % 4);
    this.guns.operate(this.hero, this.handsFull ? NO_KEYS : input, view, dt);
    if (this.handsFull) this.hero.player.disarmed = true;
    for (const f of this.fighters) {
      f.knockRest -= dt;
      f.stun -= dt;
    }
    this.hero.weapons.step(dt, view, this.carried ? this.fighters.filter((f) => f !== this.carried) : this.fighters);
    for (const d of this.drones) {
      if (!d.alive) {
        d.downTime += dt;
        if (d.downTime > 7 && !d.visual.suit.gone) {
          d.visual.suit.gone = true;
          this.onGone(chest(d, _a));
        }
        if (this.active && d.downTime > B.respawn) this.spawn(d);
      }
      if (this.parked(d)) continue;
      if (d.alive) this.chooseFoe(d, dt);
      d.pilot.control(dt, d.foe ?? this.hero);
      d.player.prevPos.copy(d.player.pos);
      d.player.step(dt, d.pilot, d.pilot.view);
      if (d.alive) {
        d.weapons.step(dt, d.pilot.view, this.fighters);
        this.guns.operate(d, d.pilot, d.pilot.view, dt);
        this.ram(this.hero, d, dt);
        for (const o of this.drones) {
          if (o === d || !B.rivals) break;
          if (o.alive) this.ram(o, d, dt);
        }
      }
    }
    this.flares.step(dt);
    this.guns.step(dt, this.fighters);
    this.rockets.step(dt, this.fighters);
    return said;
  }

  private pick(kind: number) {
    if (this.hero.arms.kind === kind) return;
    this.hero.arms.kind = kind;
    this.onPick(kind);
  }

  /** You, or another drone, and drone d fly into each other. */
  private ram(who: Fighter, d: Drone, dt: number) {
    const h = who.player;
    const b = d.player;
    if (h.state === 'ragdoll' && b.state === 'ragdoll') return;
    // where they were nearest during the step
    _a.subVectors(b.pos, h.pos);
    _b.subVectors(b.vel, h.vel);
    const t = THREE.MathUtils.clamp(_a.dot(_b) / (_b.lengthSq() || 1), 0, dt);
    _a.addScaledVector(_b, -t);
    const gap = _a.length();
    if (gap > 1.3) return;
    _n.copy(gap > 0.05 ? _a : _b).normalize(); // from the first to it
    const into = -_b.dot(_n);
    if (into < 1) return;
    // equal weights, not much bounce
    const j = into * 0.7;
    const spH = h.vel.clone();
    h.vel.addScaledVector(_n, -j);
    b.vel.addScaledVector(_n, j);
    const at = chest(who, _c).lerp(chest(d, _w), 0.5).clone();
    if (into < 6) return;
    this.onRam(at, into, who.hero);
    who.damage.hit(spH.lengthSq() > 1 ? spH : _n, into * 0.7, h);
    const push = _n.clone();
    d.visual.flinch(push, Math.min(1, into / 30), at);
    who.visual.flinch(_w.copy(push).negate(), Math.min(1, into / 40), at);
    if (!who.hero) this.hurt(who as Drone, into * B.ramDamage * between(), at, push.clone().negate(), d);
    this.hurt(d, into * B.ramDamage * (who.hero ? 1 : between()), at, push, who);
    if (d.alive && into > 28) b.blow(_d.set(0, 1, 0), true);
  }

  // ---------------------------------------------------------------- who gets hurt
  /** A repulsor shot found someone (call for your own shots; drones' come here by themselves). */
  shotLands(shot: RepulsorShot, by: Fighter) {
    by.visual.handling.fired(REPULSOR, shot.hand, shot.power);
    const f = shot.victim as Fighter | null;
    if (!f || !f.alive) return;
    const dir = _d.subVectors(shot.end, shot.origin).normalize().clone();
    const power = shot.power * THREE.MathUtils.mapLinear(THREE.MathUtils.clamp(shot.end.distanceTo(shot.origin), B.shotRange[0], B.shotRange[1]), B.shotRange[0], B.shotRange[1], 1, 0.25);
    f.player.blow(_a.copy(dir).multiplyScalar(power * 9), !f.hero && power > 0.95);
    f.damage.strike(shot.end, dir, (f.hero ? B.fury : 0.9) * power, 0.35 + power * 0.45, f.player.vel);
    f.visual.flinch(dir, 0.25 + power * 0.7, shot.end);
    if (f.hero) this.hurtYou(power * 0.5, shot.origin);
    else this.hurt(f as Drone, B.shotDamage * power * (by.hero ? 1 : between()), shot.end, dir, by);
  }

  /** A cannon round or the beam found someone. */
  private struck(kind: number, by: Fighter, at: THREE.Vector3, dir: THREE.Vector3, f: Fighter) {
    if (!f.alive) return;
    const C = CONFIG.arms.cannon;
    const L = CONFIG.arms.beam;
    const far = THREE.MathUtils.clamp((at.distanceTo(by.player.pos) - C.fade[0]) / (C.fade[1] - C.fade[0]), 0, 1);
    const amount = kind === CANNON ? C.damage * (1 - far * 0.67) : L.damage * L.tick;
    // (health points to armor: what kills a drone strips a good part of its plates)
    f.damage.strike(at, dir, (amount / 26) * (f.hero ? B.fury : 1), kind === BEAM ? 0.45 : 0.3, f.player.vel);
    f.player.vel.addScaledVector(dir, amount * 0.06);
    f.visual.flinch(dir, amount * 0.035, at);
    if (f.hero) this.hurtYou(amount * 0.03, by.player.pos);
    else this.hurt(f as Drone, amount * (by.hero ? 1 : between()), at, dir, by);
  }

  /** A shock grenade goes off: everyone near drops out of the sky for a while. */
  private shock(at: THREE.Vector3, by: Fighter) {
    const S = CONFIG.arms.shock;
    this.onShock(at, by);
    for (const f of this.fighters) {
      chest(f, _c);
      f.visual.suit.shove(at, S.radius, 7);
      const d = _c.distanceTo(at);
      if (d > S.radius || !f.alive || f === by) continue;
      const near = 1 - d / S.radius;
      const dir = _d.subVectors(_c, at).normalize().clone();
      const push = _a.copy(dir).multiplyScalar(8 * near);
      f.visual.flinch(dir, 0.4 + near * 0.6);
      if (f.hero) {
        const out = near > 0.6 && f.knockRest <= 0;
        if (out) f.knockRest = R.knockRest;
        f.damage.strike(_c, dir, 0.25 * near, 1, f.player.vel);
        f.player.blow(push, out);
        this.hurtYou(0.3 + near * 0.5, at);
      } else {
        const drops = by.hero || B.rivals;
        if (drops) f.stun = Math.max(f.stun, S.stun * (by.hero ? 1 : 0.4));
        f.player.blow(push, drops);
        this.hurt(f as Drone, S.damage * (0.5 + near * 0.5) * (by.hero ? 1 : between()), _b.copy(_c).addScaledVector(dir, -0.45), dir, by);
      }
    }
  }

  /** A rocket goes off. */
  private explode(at: THREE.Vector3, normal: THREE.Vector3, owner: Fighter, box: number, kind: number) {
    const S = SPECS[kind];
    // how it compares to an ordinary rocket: what it does to armor and to someone's balance
    const hard = THREE.MathUtils.clamp(S.damage / B.rocketDamage, 0.2, 1.4);
    this.onBlast(at, normal, owner, box, S.power);
    for (const f of this.fighters) {
      chest(f, _c);
      f.visual.suit.shove(at, S.radius, 16 * S.power);
      const d = _c.distanceTo(at);
      if (d > S.radius || (!f.alive && this.parked(f as Drone))) continue;
      const near = 1 - d / S.radius;
      const dir = _d.subVectors(_c, at).normalize().clone();
      const push = _a.copy(dir).multiplyScalar(S.push * near);
      push.y += 5 * near * Math.min(1, hard);
      if (!f.alive) {
        f.player.blow(push, false);
        continue;
      }
      // direct hits go off a body's length away
      const force = Math.min(1, near * 1.3) * (f === owner ? 0.5 : 1);
      const felt = force * hard;
      const out = felt > R.knockOut && f.knockRest <= 0;
      if (out) f.knockRest = R.knockRest;
      f.damage.strike(_b.copy(_c).addScaledVector(dir, -0.45), dir, (f.hero ? B.fury : 0.85) * felt, 0.5 + Math.min(1.2, felt) * 1.1, f.player.vel);
      f.visual.flinch(dir, 0.15 + Math.min(1.2, felt) * 1.05);
      f.player.blow(push, out);
      if (f.hero) this.hurtYou(Math.min(1, felt), at);
      else this.hurt(f as Drone, S.damage * force * (owner.hero ? 1 : between()), at, dir, owner);
    }
  }

  private hurtYou(force: number, from: THREE.Vector3) {
    this.lastHurt.count++;
    this.lastHurt.force = force;
    this.lastHurt.from.copy(from);
    this.onHurt(force, from);
  }

  /** Hit with a car or the ground itself: hurts, breaks armor and sends it flying. */
  bash(d: Drone, amount: number, at: THREE.Vector3, push: THREE.Vector3, stun = 0) {
    if (this.parked(d)) return;
    const dir = push.clone().normalize();
    if (d.alive) {
      d.damage.strike(at, dir, Math.min(1.2, amount / 55), 0.7 + amount * 0.006, d.player.vel);
      d.stun = Math.max(d.stun, stun);
    }
    d.player.blow(push, d.alive);
    this.hurt(d, amount, at, dir, this.hero);
  }

  /** Takes health off a drone; at nothing left it comes apart. by: who did it (null: a crash). */
  hurt(d: Drone, amount: number, at: THREE.Vector3, dir: THREE.Vector3, by: Fighter | null) {
    if (!d.alive) return;
    d.health -= amount;
    const dead = d.health <= 0;
    if (by && by !== d) {
      d.blame = by;
      d.blameTime = 5;
      if (!dead) this.provoke(d, by);
    }
    // knocked into a wall by someone: theirs too
    const whose = dead && d.blameTime > 0 ? d.blame : by === d ? null : by;
    if (whose?.hero) {
      this.lastHit.count++;
      this.lastHit.kill = dead;
    }
    if (!dead) return;
    const from = at.clone();
    const way = dir.clone();
    d.health = 0;
    d.alive = false;
    d.downTime = 0;
    if (whose?.hero) this.kills++;
    d.damage.shatter(d.player.vel, from, way, 13);
    d.player.blow(way.multiplyScalar(5).setY(3), true);
    this.onDestroyed(d, chest(d, _c).clone(), this.drones.filter((o) => o.alive).length, whose);
  }

  // ---------------------------------------------------------------- every frame
  private readonly spot = new THREE.Vector3();
  /** Poses the drones and draws rockets and flares. alpha: how far into the next physics step. */
  frame(dt: number, alpha: number, camera: THREE.Vector3) {
    for (const d of this.drones) {
      const parked = this.parked(d);
      // (dead or out cold, nothing tucks in)
      d.player.ragdoll.muscle = d.alive && d.stun <= 0 && d !== this.carried ? 1 : 0;
      d.visual.suit.group.visible = !parked || d.visual.suit.looseCount > 0;
      // (nothing to pose while it waits its turn)
      if (parked) {
        d.visual.root.visible = false;
        d.damage.update(dt, d.player);
        continue;
      }
      this.spot.lerpVectors(d.player.prevPos, d.player.pos, alpha);
      // the further off, the bigger, so it never shrinks to a dot (a wreck stays as it was)
      if (d.alive) d.size = THREE.MathUtils.clamp(B.size * Math.pow(this.spot.distanceTo(camera) / 28, 0.78), B.size, B.farSize);
      d.visual.suit.size = d.visual.size = d.size;
      d.visual.root.scale.setScalar(d.size);
      if (d.player.state !== 'ragdoll') d.visual.root.visible = true;
      d.visual.update(dt, d.player, this.spot, d.pilot.view.forward);
      d.damage.update(dt, d.player);
      // from far away the finest parts can't be seen, and the shadow is a dot
      const far = this.spot.distanceTo(camera);
      d.visual.suit.keep = far < 50 ? 0.6 : far < 120 ? 0.4 : 0.2;
      for (const m of d.visual.suit.meshes) {
        const n = m.name;
        m.visible = far < 900 && (far < 60 || (n !== 'suit-groove' && n !== 'suit-stud' && n !== 'suit-seam' && n !== 'suit-heat' && n !== 'suit-barrel'));
        m.castShadow = far < 60 && (n === 'suit-armor' || n === 'suit-plate' || n === 'suit-under');
      }
    }
    this.flares.draw();
    this.rockets.draw(camera);
    this.guns.draw(dt, this.fighters);
    this.trail?.update(dt);
  }

  /** a lick of flame off something burning */
  fire(at: THREE.Vector3) {
    this.trail?.puff(at, (Math.random() - 0.5) * 2, 2, (Math.random() - 0.5) * 2, 0, 0.35 + Math.random() * 0.3, 0.9, 0.9);
  }

  /** rockets on their way to you, nearest first */
  incoming() {
    return this.rockets.after(this.hero);
  }
  /** middle of a drone's body as drawn */
  at(f: Fighter, alpha: number, out: THREE.Vector3) {
    out.lerpVectors(f.player.prevPos, f.player.pos, alpha);
    out.y += BODY_CENTER;
    return out;
  }
}
