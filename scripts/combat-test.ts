// Headless checks for the fight: breakable armor, lock-on, rockets, flares and the drones.
import * as THREE from 'three';
import { CONFIG } from '../src/config';
import { ARMS, Combat, LEVELS, type Drone } from '../src/combat/Combat';
import { BODY_CENTER, Player, type View } from '../src/player/Player';
import { PlayerVisual } from '../src/player/PlayerVisual';
import { SuitDamage } from '../src/player/SuitDamage';
import { buildCityCollision, generateCity } from '../src/world/City';
import { World } from '../src/world/Collision';

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
  if (!ok) failures++;
}
/** `combat-test.ts armor rockets flares guns 1 5` runs only those parts */
const only = process.argv.slice(2);
const part = (name: string) => !only.length || only.includes(name);
const dt = 1 / CONFIG.physicsHz;
// (what a rocket does when it goes for someone; how many do is checked in `accuracy`)
const ACCURACY = CONFIG.rockets.accuracy;
const TRUE = { yours: 1, theirs: 1 };
CONFIG.rockets.accuracy = TRUE;
class Keys {
  down = new Set<string>();
  pressed = new Set<string>();
  isDown = (c: string) => this.down.has(c);
  wasPressed = (c: string) => this.pressed.has(c);
}
const look = (from: THREE.Vector3, to: THREE.Vector3): View => {
  const forward = to.clone().sub(from).normalize();
  return { yaw: Math.atan2(-forward.x, -forward.z), position: from.clone(), forward };
};

function arena(world: World, drones: number, at = new THREE.Vector3(0, 60, 0)) {
  const scene = new THREE.Scene();
  const player = new Player(world, at);
  const visual = new PlayerVisual(scene);
  const damage = new SuitDamage(world, visual);
  player.onHit = (v, s) => damage.hit(v, s, player);
  const fight = new Combat(scene, world, { player, visual, damage }, drones, false);
  const keys = new Keys();
  let draw = 0;
  let view = look(at, new THREE.Vector3(0, 60, -100));
  const step = (aim?: THREE.Vector3) => {
    const eye = player.pos.clone().add(new THREE.Vector3(0, BODY_CENTER + 0.5, 0));
    if (aim) view = look(eye, aim);
    else view.position.copy(eye);
    player.prevPos.copy(player.pos);
    player.step(dt, keys, view);
    fight.step(dt, keys, view);
    keys.pressed.clear();
    draw += dt;
    if (draw >= 1 / 30) {
      visual.update(draw, player, player.pos, view.forward);
      damage.update(draw, player);
      fight.frame(draw, 1, player.pos);
      scene.updateMatrixWorld();
      draw = 0;
    }
  };
  return { scene, player, visual, damage, fight, keys, step, view: () => view };
}
/** a drone held still in the air, for target practice */
function still(a: ReturnType<typeof arena>, i: number, at: THREE.Vector3) {
  const d = a.fight.drones[i];
  a.fight.spawn(d);
  d.player.launch(at, new THREE.Vector3(0, 0, -0.1));
  d.player.vel.set(0, 0, 0);
  d.pilot.control = () => {};
  d.player.step = () => {
    d.player.pos.copy(at);
  };
  return d;
}
const empty = () => new World();

// ---------------------------------------------------------------- 1. breakable armor
if (part('armor')) {
  const a = arena(empty(), 0);
  const lost = (speed: number) => {
    let sum = 0;
    for (let k = 0; k < 6; k++) {
      a.damage.repairAll();
      a.damage.hit(new THREE.Vector3(0, 0, -speed), speed, a.player);
      sum += a.visual.suit.plateOn.filter((on) => !on).length;
    }
    return sum / 6;
  };
  for (let i = 0; i < 60; i++) a.step();
  const [l12, l30, l50, l100] = [12, 30, 50, 100].map(lost);
  const all = a.visual.suit.model.plates.length;
  check('harder crashes tear off more plates', l12 === 0 && l30 >= 0.5 && l50 > l30 && l50 < all * 0.3 && l100 > l50 * 1.5 && l100 < all * 0.75, `12 m/s ${l12}, 30 m/s ${l30.toFixed(1)}, 50 m/s ${l50.toFixed(1)}, 100 m/s ${l100.toFixed(1)} of ${all}`);
  // the pieces are real bodies: they fall, land and come to rest on the ground
  a.damage.repairAll();
  a.player.pos.set(0, 3, 0);
  a.scene.updateMatrixWorld();
  a.damage.shatter(new THREE.Vector3(20, 0, 0), new THREE.Vector3(0, 4, 0), new THREE.Vector3(1, 0, 0), 12);
  const bodies = a.visual.suit.bodies;
  const mass = bodies.reduce((s, b) => s + b.mass, 0);
  for (let i = 0; i < 60 * 8; i++) a.visual.suit.update(1 / 60, empty());
  const under = bodies.filter((b) => b.pos.y < -0.05).length;
  const resting = bodies.filter((b) => b.pos.y < 0.4 && b.vel.length() < 0.5).length;
  const ok = bodies.every((b) => Number.isFinite(b.pos.x + b.rot.x));
  check('torn pieces fall and come to rest', ok && under === 0 && resting > bodies.length * 0.95, `${bodies.length} pieces, ${mass.toFixed(0)} kg; ${resting} at rest, ${under} under the ground`);
  a.damage.repairAll();
  check('repair puts every plate back', a.visual.suit.plateOn.every(Boolean) && a.visual.suit.looseCount === 0);
}

// ---------------------------------------------------------------- 2. lock-on and rockets
if (part('rockets')) {
  const a = arena(empty(), 2);
  a.player.launch(new THREE.Vector3(0, 60, 0), new THREE.Vector3(0, 0, -30));
  const target = new THREE.Vector3(30, 75, -260);
  const d = still(a, 0, target);
  let t = 0;
  for (; t < 5 && !a.fight.hero.weapons.locked; t += dt) a.step(target);
  check('locks on by itself', a.fight.hero.weapons.target === d && t > 0.7 && t < 1.8, `after ${t.toFixed(2)} s`);
  a.keys.pressed.add('KeyQ');
  let fired = 0;
  a.fight.onLaunch = () => fired++;
  // aim off to one side after firing: the rockets steer by themselves
  let killed = false;
  a.fight.onDestroyed = () => (killed = true);
  const hp = d.health;
  for (let i = 0; i < 4 / dt; i++) a.step(i * dt < 0.5 ? target : target.clone().add(new THREE.Vector3(80, 40, 0)));
  check('a salvo leaves the launchers and hits', fired === CONFIG.rockets.kinds.homing.tubes && d.health < hp * 0.6, `${fired} rockets, health ${hp} -> ${d.health.toFixed(0)}`);
  check('the blasts tear armor off', d.visual.suit.plateOn.some((on) => !on));
  // empty the racks, then see them refill
  for (let k = 0; k < 6; k++) {
    a.keys.pressed.add('KeyQ');
    for (let i = 0; i < 1.2 / dt; i++) a.step(target);
  }
  const left = a.fight.hero.weapons.loaded;
  check('enough rockets destroy a drone', killed && !d.alive && a.fight.kills === 1);
  check('rockets run out', left <= 1, `${left} left`);
  for (let i = 0; i < (CONFIG.rockets.reloadTime * CONFIG.rockets.rack) / dt; i++) a.step(target);
  check('and are made again', a.fight.hero.weapons.loaded === CONFIG.rockets.rack);
}
if (part('rockets')) {
  // no line of sight, no lock
  const w = new World();
  const a = arena(w, 1);
  a.player.launch(new THREE.Vector3(0, 60, 0), new THREE.Vector3(0, 0, -20));
  const target = new THREE.Vector3(0, 60, -200);
  still(a, 0, target);
  w.raycast = () => true;
  for (let i = 0; i < 3 / dt; i++) a.step(target);
  check('no lock through a building', a.fight.hero.weapons.target === null);
}

// ---------------------------------------------------------------- the kinds of rocket
if (part('kinds')) {
  const you = new THREE.Vector3(0, 80, 0);
  /** one press of a kind at drones held still (or moved by `move`), everyone looked at the first */
  const press = (kind: number, spots: THREE.Vector3[], opt: { flares?: boolean; vel?: THREE.Vector3; secs?: number } = {}) => {
    const a = arena(empty(), spots.length);
    a.player.launch(you.clone(), new THREE.Vector3(0, 0, -10));
    a.player.step = () => {};
    a.player.vel.set(0, 0, 0);
    const ds = spots.map((at, i) => still(a, i, at));
    if (opt.vel) {
      ds[0].player.step = () => {
        ds[0].player.pos.addScaledVector(opt.vel!, dt);
        ds[0].player.vel.copy(opt.vel!);
      };
    }
    const w = a.fight.hero.weapons;
    for (let i = 0; i < 4 / dt && !(w.locked && w.target === ds[0]); i++) a.step(ds[0].player.pos);
    for (let i = 0; i < kind; i++) {
      a.keys.pressed.add('KeyZ');
      a.step(ds[0].player.pos);
    }
    const before = w.loaded;
    let out = 0;
    let blasts = 0;
    let bomblets = 0;
    let first = -1;
    a.fight.onLaunch = () => out++;
    a.fight.onBlast = () => blasts++;
    a.fight.rockets.onOpen = () => (bomblets = a.fight.rockets.live.filter((r) => r.kind === 5).length);
    a.keys.pressed.add('KeyQ');
    let used = 0;
    const secs = opt.secs ?? 6;
    for (let i = 0; i < secs / dt; i++) {
      a.step(ds[0].player.pos);
      used = Math.max(used, before - w.loaded);
      if (opt.flares && out && i % 30 === 0) a.fight.flares.drop(ds[0], ds[0].player.pos);
      if (first < 0 && ds[0].health < CONFIG.bots.health) first = i * dt;
    }
    return { a, w, out, used, blasts, bomblets, first, lost: ds.map((d) => Math.round(CONFIG.bots.health - Math.max(0, d.health))) };
  };
  const far = new THREE.Vector3(0, 85, -150);
  const homing = press(0, [far]);
  const swarm = press(1, [far, new THREE.Vector3(45, 85, -150)]);
  const heavy = press(2, [far, new THREE.Vector3(9, 85, -152)]);
  const dart = press(3, [far]);
  // (bomblets fall where they fall: the middle of several)
  const many = Array.from({ length: 8 }, () => press(4, [far, new THREE.Vector3(10, 86, -152), new THREE.Vector3(-10, 84, -148)], { secs: 4 }));
  const cluster = many[0];
  const mean = [0, 1, 2].map((i) => Math.round(many.reduce((s, c) => s + c.lost[i], 0) / many.length));
  const say = (k: typeof homing) => `${k.out} out of ${k.used} tubes, ${k.lost.join(' and ')} health lost, there after ${k.first.toFixed(1)} s`;
  check('homing rockets do what they always did', homing.out === 2 && homing.used === 2 && homing.lost[0] > 40, say(homing));
  check('a swarm shares itself out between two drones', swarm.out === 8 && swarm.used === 2 && swarm.lost[0] > 12 && swarm.lost[1] > 12, say(swarm));
  check('one heavy rocket destroys a drone, and hurts the one beside it', heavy.out === 1 && heavy.used === 3 && heavy.lost[0] === 100 && heavy.lost[1] > 30 && heavy.first > homing.first, say(heavy));
  check('a dart is there in no time', dart.out === 1 && dart.used === 1 && dart.lost[0] > 30 && dart.first < homing.first * 0.6, say(dart));
  check('a cluster rocket opens and its bomblets go off all around', cluster.out === 1 && cluster.used === 2 && cluster.bomblets === CONFIG.rockets.bomblets && mean[0] > 60 && mean[1] + mean[2] > 16 && many.every((c) => c.lost[1] + c.lost[2] > 0), `${cluster.bomblets} bomblets; health lost by the one aimed at and two 10 m beside it: ${mean.join(', ')} (${many.map((c) => c.lost.join('/')).join(' ')})`);

  let hits = 0;
  for (let i = 0; i < 6; i++) if (press(3, [far.clone()], { vel: new THREE.Vector3(i % 2 ? 50 : -50, 0, 0), flares: true, secs: 2 }).lost[0] > 0) hits++;
  check('a dart leads its target, and flares do not fool it', hits >= 5, `${hits} of 6 crossing at 50 m/s, with flares`);

  // not enough in the tubes for a heavy one
  const w = heavy.w;
  w.kind = 2;
  w.tubes.fill(false);
  w.tubes[0] = w.tubes[1] = true;
  check('a heavy rocket needs three tubes', !w.ready && !w.fire() && w.loaded === 2);

  // the drones have them too
  CONFIG.bots.level = 5;
  const a = arena(empty(), 4, new THREE.Vector3(0, 90, 0));
  const kinds = new Set<number>();
  a.fight.onLaunch = (_at, _d, by) => !by.hero && kinds.add(by.weapons.firing);
  a.player.launch(new THREE.Vector3(0, 90, 0), new THREE.Vector3(0, 0, -20));
  let nan = 0;
  for (let i = 0; i < 100 / dt; i++) {
    if (!a.player.powered && i % 60 === 0) a.keys.pressed.add('Space');
    a.step(new THREE.Vector3(Math.sin(i * 0.002) * 200, 95, Math.cos(i * 0.002) * 200));
    for (const r of a.fight.rockets.live) if (!Number.isFinite(r.pos.x + r.vel.y + r.dir.z)) nan++;
  }
  check('drones fire different kinds as well', kinds.size >= 3 && nan === 0, `kinds ${[...kinds].sort().join(', ')}`);
  CONFIG.bots.level = 3;
}

// ---------------------------------------------------------------- your lock, on real drones that dodge
if (part('accuracy')) {
  // hundreds of each kind, from you at a drone and from a drone at you, both on the move
  CONFIG.rockets.accuracy = ACCURACY;
  const volley = (mine: boolean, kind: number, speed: number) => {
    let hit = 0;
    let n = 0;
    for (let round = 0; round < 5; round++) {
      const a = arena(empty(), 1);
      const from = new THREE.Vector3(0, 300, 0);
      const d = still(a, 0, from);
      a.player.launch(from.clone(), new THREE.Vector3(0, 0, -1));
      const [me, him] = mine ? [a.fight.hero, d] : [d, a.fight.hero];
      const at = new THREE.Vector3(0, 310, -170);
      const go = new THREE.Vector3(speed * (round % 2 ? 1 : -1), 0, -speed * 0.3);
      me.player.step = () => {
        me.player.state = 'hover';
        me.player.pos.copy(from);
        me.player.vel.set(0, 0, 0);
      };
      him.player.step = () => {
        him.player.state = 'hover';
        at.addScaledVector(go, dt);
        him.player.pos.copy(at);
        him.player.vel.copy(go);
      };
      const seen = new Set<object>();
      a.fight.rockets.onBlast = (p, _n, _o, _h, _b, k) => {
        if (p.distanceTo(him.player.pos) < CONFIG.rockets.kinds[(['homing', 'swarm', 'heavy', 'dart', 'cluster', 'bomblet'] as const)[k]].radius) k === 5 ? seen.add(p) : hit++;
      };
      let opened = 0;
      a.fight.rockets.onOpen = () => opened++;
      const shots = kind === 4 ? 10 : 60;
      for (let i = 0; i < shots; i++) a.fight.rockets.launch(me, from.clone().add(new THREE.Vector3(0, 1 + (i % 6), 0)), at.clone().sub(from).normalize(), him, Math.random() * 6.28, kind);
      n += shots;
      for (let i = 0; i < 8 / dt && a.fight.rockets.live.length; i++) a.step(at);
      if (seen.size) hit += Math.min(shots, Math.ceil(seen.size / 8));
    }
    return [hit, n];
  };
  for (const mine of [true, false]) {
    let hit = 0;
    let n = 0;
    const each: string[] = [];
    for (const kind of [0, 1, 2, 3, 4]) {
      const [h, m] = volley(mine, kind, 30);
      hit += h;
      n += m;
      each.push(`${h}/${m}`);
    }
    check(`about 4 in 100 of ${mine ? 'your' : 'their'} rockets hit`, hit / n > 0.015 && hit / n < 0.07, `${((hit / n) * 100).toFixed(1)}% of ${n} (homing, swarm, heavy, dart, cluster: ${each.join(', ')})`);
  }
  CONFIG.rockets.accuracy = TRUE;
}
if (part('lock')) {
  CONFIG.bots.level = 3;
  const layout = generateCity();
  const city = buildCityCollision(layout);
  const mid = layout.blocks[Math.floor(layout.blocks.length / 2)];
  const street = mid.maxX + CONFIG.city.streetWidth / 2;
  /** you hover and keep the crosshair on one drone (a quarter second behind), firing whenever it is locked */
  const duel = (world: World, at: THREE.Vector3, secs: number) => {
    const a = arena(world, 4, at.clone());
    a.player.launch(at.clone(), new THREE.Vector3(0, 0, -1));
    a.player.step = () => {
      // (nothing knocks you over here)
      a.player.state = 'hover';
      a.player.pos.copy(at);
      a.player.vel.set(0, 0, 0);
    };
    const w = a.fight.hero.weapons;
    const aim = at.clone().add(new THREE.Vector3(0, 0, -100));
    let on: (typeof a.fight.drones)[number] | null = null;
    let looked = 0;
    let right = 0;
    let wrong = 0;
    let fired = 0;
    let hit = 0;
    a.fight.onLaunch = (_at, _d, by) => by.hero && fired++;
    a.fight.onBlast = (p, _n, by) => by.hero && a.fight.drones.some((d) => d.alive && d.player.pos.distanceTo(p) < 7) && hit++;
    for (let i = 0; i < secs / dt; i++) {
      if (!on || !on.alive || on.player.pos.distanceTo(at) > 240) {
        on = a.fight.drones.filter((d) => d.alive && d.player.pos.distanceTo(at) < 240).sort((p, q) => p.player.pos.distanceTo(at) - q.player.pos.distanceTo(at))[0] ?? null;
      }
      if (on) {
        aim.lerp(on.player.pos, 1 - Math.exp(-dt / 0.25));
        looked++;
        if (w.locked) w.target === on ? right++ : wrong++;
        if (w.locked && w.loaded >= 2 && i % 12 === 0) a.keys.pressed.add('KeyQ');
      }
      a.step(aim);
    }
    return { right: right / looked, wrong: wrong / looked, fired, hit: hit / Math.max(1, fired) };
  };
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  const say = (r: ReturnType<typeof duel>) => `locked on the one you look at ${pct(r.right)} of the time, on another ${pct(r.wrong)}; ${pct(r.hit)} of ${r.fired} rockets hit`;
  const open = duel(empty(), new THREE.Vector3(0, 150, 0), 150);
  const town = duel(city, new THREE.Vector3(street, 45, 150), 150);
  check('in the open your lock holds and about half your rockets hit or more', open.right > 0.6 && open.wrong < 0.1 && open.hit > 0.38, say(open));
  check('between buildings a good part of them hit, not all', town.wrong < 0.1 && town.hit > 0.22 && town.hit < 0.8, say(town));
}

if (part('lock')) {
  // fire pressed before the seeker is done: they wait for it, then go for him
  const a = arena(empty(), 1);
  a.player.launch(new THREE.Vector3(0, 60, 0), new THREE.Vector3(0, 0, -20));
  const at = new THREE.Vector3(20, 70, -150);
  const d = still(a, 0, at);
  const w = a.fight.hero.weapons;
  for (let i = 0; i < 3 / dt && w.lock < 0.4; i++) a.step(at);
  const early = w.lock;
  const guided: boolean[] = [];
  a.fight.onLaunch = (_at, _d, by) => by.hero && guided.push(a.fight.rockets.live.at(-1)!.target === d);
  a.keys.pressed.add('KeyQ');
  for (let i = 0; i < 2 / dt; i++) a.step(at);
  check('rockets fired a moment too early wait for the lock', early < 1 && guided.length === 2 && guided.every(Boolean), `pressed at ${Math.round(early * 100)}%, ${guided.length} rockets, ${guided.filter(Boolean).length} guided`);
}

// ---------------------------------------------------------------- 3. flares
if (part('flares')) {
  const hits = (flares: boolean) => {
    let n = 0;
    for (let k = 0; k < 24; k++) {
      const a = arena(empty(), 1);
      a.player.launch(new THREE.Vector3(0, 80, 0), new THREE.Vector3(0, 0, -60));
      a.keys.down.add('KeyW');
      const d = still(a, 0, new THREE.Vector3(0, 90, 170));
      const aim = () => a.player.pos.clone().add(new THREE.Vector3(0, 10, -100));
      a.step(aim());
      a.fight.rockets.launch(d, d.player.pos.clone(), new THREE.Vector3(0, 0, -1), a.fight.hero, k);
      let hit = false;
      a.fight.onHurt = () => (hit = true);
      for (let i = 0; i < 6 / dt; i++) {
        if (flares && i === Math.round(0.6 / dt)) a.keys.pressed.add('KeyE');
        a.step(aim());
      }
      if (hit) n++;
    }
    return n;
  };
  // (rockets that fly true, so it is the flares that make the difference)
  const wander = CONFIG.rockets.wander;
  CONFIG.rockets.wander = 0;
  const [without, withF] = [hits(false), hits(true)];
  CONFIG.rockets.wander = wander;
  check('flares draw rockets off', without >= 14 && withF <= 7, `of 24 rockets ${without} hit without flares, ${withF} with`);
  // the drones have them too, and use them when a rocket comes
  CONFIG.bots.level = LEVELS.length;
  let answered = 0;
  for (let k = 0; k < 8; k++) {
    const b = arena(empty(), 1);
    b.player.launch(new THREE.Vector3(0, 80, 0), new THREE.Vector3(0, 0, -20));
    const d = b.fight.drones[0];
    b.fight.spawn(d);
    d.player.pos.set(0, 90, -240);
    b.fight.onFlares = (_at, by) => by === d && (answered |= 1 << k);
    for (let i = 0; i < 2 / dt; i++) b.step(d.player.pos);
    b.fight.rockets.launch(b.fight.hero, b.player.pos.clone().add(new THREE.Vector3(0, 3, 0)), d.player.pos.clone().sub(b.player.pos).normalize(), d, k);
    for (let i = 0; i < 3 / dt; i++) b.step(d.player.pos);
  }
  const times = answered.toString(2).split('1').length - 1;
  check('drones answer rockets with flares', times >= 6, `${times} of 8 times (top level)`);
  CONFIG.bots.level = 1;
  const a = arena(empty(), 0);
  let used = 0;
  a.fight.onFlares = () => used++;
  for (let k = 0; k < 6; k++) {
    a.keys.pressed.add('KeyE');
    for (let i = 0; i < 0.5 / dt; i++) a.step();
  }
  const out = a.fight.hero.weapons.charges;
  for (let i = 0; i < (CONFIG.flares.reloadTime * 3) / dt; i++) a.step();
  check('flares are limited and recharge', used === CONFIG.flares.charges && out === 0 && a.fight.hero.weapons.charges === CONFIG.flares.charges, `${used} charges, then none, full again after ${CONFIG.flares.reloadTime * 3} s`);
}

// ---------------------------------------------------------------- how often rockets hit, and what else they hit
if (part('miss')) {
  const layout = generateCity();
  const city = buildCityCollision(layout);
  const k = layout.blocks[Math.floor(layout.blocks.length / 2)];
  const street = k.maxX + CONFIG.city.streetWidth / 2;
  const N = 40;
  const chase = (world: World, y: number, speed: number) => {
    const got = { hit: 0, wall: 0, other: 0 };
    for (let n = 0; n < N; n++) {
      const a = arena(world, 1);
      const at = new THREE.Vector3(street, y, 150);
      const d = still(a, 0, new THREE.Vector3(street, y + 6, 290));
      a.player.launch(at, new THREE.Vector3(0, 0, -Math.max(speed, 0.1)));
      a.player.step = () => {
        a.player.vel.set(Math.sin(a.fight.hero.weapons.reload + n) * speed * 0.1, 0, -speed);
        a.player.pos.addScaledVector(a.player.vel, dt);
        a.player.pos.x = street;
      };
      let end = '';
      a.fight.onHurt = () => (end = 'hit');
      a.fight.onBlast = (_at, _n, _by, box) => (end ||= box >= 0 ? 'wall' : 'other');
      for (let i = 0; i < 10; i++) a.step(d.player.pos);
      a.fight.rockets.launch(d, d.player.pos.clone(), new THREE.Vector3(0, 0, -1), a.fight.hero, n * 1.7);
      for (let i = 0; i < 7 / dt && a.fight.rockets.live.length; i++) a.step(d.player.pos);
      got[(end || 'other') as 'hit']++;
    }
    return got;
  };
  const pc = (g: { hit: number; wall: number; other: number }) => `${Math.round((g.hit / N) * 100)}% hit, ${Math.round((g.wall / N) * 100)}% into a building, ${Math.round((g.other / N) * 100)}% elsewhere`;
  const fast = chase(city, 25, 35);
  const hovering = chase(city, 25, 0);
  const open = chase(empty(), 200, 45);
  check('flying between buildings, most rockets miss and hit one', fast.hit <= N * 0.25 && fast.wall >= N * 0.6, pc(fast));
  check('hovering between buildings, about half do', hovering.hit >= N * 0.3 && hovering.wall >= N * 0.2, pc(hovering));
  check('in the open they miss a good part of the time', open.hit >= N * 0.2 && open.hit <= N * 0.7, pc(open));
}

// ---------------------------------------------------------------- aim assist
if (part('assist')) {
  const at = new THREE.Vector3(0, 60, -90);
  const tries = (off: number) => {
    const a = arena(empty(), 1);
    a.player.launch(new THREE.Vector3(0, 60, 0), new THREE.Vector3(0, 0, -1));
    const d = still(a, 0, at);
    a.player.onRepulsor = (s) => a.fight.shotLands(s, a.fight.hero);
    const aim = new THREE.Vector3(Math.tan(off) * 90, 60 + BODY_CENTER, -90);
    for (let i = 0; i < 5; i++) a.step(aim);
    a.keys.pressed.add('Mouse0');
    for (let i = 0; i < 30; i++) a.step(aim);
    return d.health < CONFIG.bots.health;
  };
  const deg = [0, 3, 7, 14, 25].map((g) => tries((g * Math.PI) / 180));
  check('shots near a drone go for it, wild ones do not', deg.join() === 'true,true,false,false,false', `0, 3, 7, 14, 25 degrees off: ${deg.map((h) => (h ? 'hit' : 'miss')).join(', ')}`);
}

// ---------------------------------------------------------------- 4. repulsors hit drones
if (part('guns')) {
  const a = arena(empty(), 1);
  a.player.launch(new THREE.Vector3(0, 60, 0), new THREE.Vector3(0, 0, -5));
  const target = new THREE.Vector3(3, 62, -60);
  const d = still(a, 0, target);
  a.player.onRepulsor = (s) => a.fight.shotLands(s, a.fight.hero);
  let shots = 0;
  while (d.alive && shots < 40) {
    a.keys.pressed.add('Mouse0');
    a.keys.down.add('Mouse0');
    for (let i = 0; i < 0.9 / dt; i++) a.step(new THREE.Vector3(3, 62 + BODY_CENTER, -60));
    a.keys.down.delete('Mouse0');
    for (let i = 0; i < 0.4 / dt; i++) a.step(new THREE.Vector3(3, 62 + BODY_CENTER, -60));
    shots++;
  }
  check('charged repulsor shots destroy a drone', !d.alive && shots >= 3 && shots <= 6, `${shots} shots`);
  check('a destroyed drone shatters completely', d.visual.suit.plateOn.every((on) => !on) && d.visual.suit.looseCount > 60, `${d.visual.suit.looseCount} pieces`);
}

// ---------------------------------------------------------------- rockets beside you
if (part('beside')) {
  // fired at full speed, a rocket stays in sight beside you
  const a = arena(empty(), 1);
  still(a, 0, new THREE.Vector3(0, 900, 0));
  const v = 126;
  const pos = new THREE.Vector3(0, 200, 0);
  a.fight.hero.player.vel.set(0, 0, -v);
  a.fight.rockets.launch(a.fight.hero, pos.clone(), new THREE.Vector3(0, 0, -1), null, 0);
  const r = a.fight.rockets.live[0];
  const gaps: number[] = [];
  for (let i = 1; i <= 3 / dt; i++) {
    a.fight.rockets.step(dt, a.fight.fighters);
    pos.z -= v * dt;
    if (i % 120 === 0) gaps.push(pos.z - r.pos.z);
  }
  check('a rocket fired at sonic speed flies beside you', gaps[0] > 4 && gaps[2] < 45, `${gaps.map((g) => g.toFixed(0)).join(', ')} m ahead after 1, 2, 3 s`);
}

// ---------------------------------------------------------------- the other hand weapons
if (part('arms')) {
  const at = new THREE.Vector3(3, 62, -50);
  const mid = at.clone().setY(62 + BODY_CENTER);
  const range = (k: number) => {
    const a = arena(empty(), 1);
    a.player.launch(new THREE.Vector3(0, 60, 0), new THREE.Vector3(0, 0, -1));
    const d = still(a, 0, at);
    let repulsor = 0;
    a.player.onRepulsor = () => repulsor++;
    a.keys.pressed.add(`Digit${k + 1}`);
    a.step(mid);
    return { a, d, repulsor: () => repulsor };
  };
  for (const k of [1, 2]) {
    const { a, d, repulsor } = range(k);
    let t = 0;
    a.keys.pressed.add('Mouse0');
    a.keys.down.add('Mouse0');
    for (; t < 8 && d.alive; t += dt) a.step(mid);
    check(`${ARMS[k].toLowerCase()} destroys a drone`, !d.alive && t > 0.8 && t < 4 && repulsor() === 0, `in ${t.toFixed(1)} s of fire`);
    // held on and on, it gives out, then comes back
    let stopped = -1;
    for (let i = 0; i < 6 / dt && stopped < 0; i++) {
      a.step(new THREE.Vector3(0, 300, 0));
      if (a.fight.hero.arms.blocked(k)) stopped = i * dt;
    }
    a.keys.down.delete('Mouse0');
    let back = 0;
    for (; back < 10 && a.fight.hero.arms.left(k) < 0.99; back += dt) a.step(mid);
    check(`${ARMS[k].toLowerCase()} is limited and recovers`, stopped >= 0 && !a.fight.hero.arms.blocked(k) && back > 1 && back < 8, `gives out, full again after ${back.toFixed(1)} s`);
  }
  {
    const { a, d } = range(3);
    let shocks = 0;
    a.fight.onShock = () => shocks++;
    delete (d.player as { step?: unknown }).step; // (it has to be able to fall)
    for (let i = 0; i < 6; i++) {
      a.keys.pressed.add('Mouse0');
      a.keys.down.add('Mouse0');
      for (let j = 0; j < 0.2 / dt; j++) a.step(mid);
      a.keys.down.delete('Mouse0');
      for (let j = 0; j < 0.3 / dt; j++) a.step(mid);
      if (i === 1) check('a shock grenade knocks a drone out of the air', d.player.state === 'ragdoll' && d.stun > 0 && d.health < CONFIG.bots.health, `state ${d.player.state}, health ${d.health.toFixed(0)}`);
    }
    for (let i = 0; i < 3 / dt; i++) a.step(mid);
    check('shock grenades run out', shocks === CONFIG.arms.shock.charges, `${shocks} went off`);
  }
  {
    // the drones use everything
    CONFIG.bots.level = 3;
    const a = arena(empty(), 4, new THREE.Vector3(0, 80, 0));
    const used: Record<string, number> = {};
    const add = (k: string) => (used[k] = (used[k] ?? 0) + 1);
    a.fight.guns.onFire = (kind, by) => !by.hero && add(ARMS[kind]);
    a.fight.onShot = () => add('REPULSOR');
    a.fight.onLaunch = () => add('ROCKETS');
    a.player.launch(new THREE.Vector3(0, 80, 0), new THREE.Vector3(0, 0, -20));
    for (let i = 0; i < 60 / dt; i++) {
      // (you get knocked down, and get up again)
      if (!a.player.powered && i % 60 === 0) a.keys.pressed.add('Space');
      a.step(new THREE.Vector3(Math.sin(i * 0.002) * 200, 90, Math.cos(i * 0.002) * 200));
    }
    check('drones use every weapon', Object.keys(used).length === 5, JSON.stringify(used));
  }
}

// ---------------------------------------------------------------- drones against each other
if (part('gang')) {
  // all of them are after you, whatever happens
  CONFIG.bots.level = 3;
  const a = arena(empty(), CONFIG.bots.count, new THREE.Vector3(0, 150, 0));
  a.player.launch(new THREE.Vector3(0, 150, 0), new THREE.Vector3(0, 0, -5));
  let astray = 0;
  let hurt = 0;
  let shot = 0;
  a.fight.onHurt = () => hurt++;
  a.fight.onDestroyed = (_d, _at, _left, who) => who && !who.hero && shot++;
  for (let i = 0; i < 90 / dt; i++) {
    if (!a.player.powered && i % 60 === 0) a.keys.pressed.add('Space');
    a.step(new THREE.Vector3(0, 150, -300));
    for (const d of a.fight.drones) if (d.alive && (!d.foe?.hero || (d.weapons.target && !d.weapons.target.hero))) astray++;
  }
  check('all the drones attack you, never each other', astray === 0 && hurt > 40, `you were hit ${hurt} times in 90 s, ${shot} drones lost to a stray shot`);
}
if (part('feud')) {
  CONFIG.bots.rivals = true;
  const layout = generateCity();
  CONFIG.bots.level = 3;
  const a = arena(buildCityCollision(layout), CONFIG.bots.count, layout.spawn);
  const at = new THREE.Vector3(0, 150, 0);
  a.player.launch(at, new THREE.Vector3(0, 0, -5));
  let onYou = 0;
  let onOthers = 0;
  let nobody = 0;
  let steps = 0;
  let locks = 0;
  let hurt = 0;
  const by = { drones: 0, you: 0, crash: 0 };
  a.fight.onHurt = () => hurt++;
  a.fight.onDestroyed = (d, _at, _left, who) => {
    if (who === d) failures++;
    by[!who ? 'crash' : who.hero ? 'you' : 'drones']++;
  };
  const T = 120;
  let up = 0;
  // you hang in the air and never shoot
  for (let i = 0; i < T / dt; i++) {
    if (!a.player.powered && i % 60 === 0) a.keys.pressed.add('Space');
    a.step(new THREE.Vector3(0, 150, -300));
    const live = a.fight.drones.filter((d) => d.alive);
    up += live.length;
    if (!live.length) continue;
    steps++;
    const you = live.filter((d) => d.foe === a.fight.hero).length;
    onYou += you;
    onOthers += live.length - you;
    if (!you) nobody++;
    if (live.some((d) => d.weapons.locked && !d.weapons.target!.hero)) locks++;
  }
  const share = onYou / (onYou + onOthers);
  check('drones attack each other as well as you', share > 0.3 && share < 0.7, `${(share * 100).toFixed(0)}% of the time after you, the rest after each other`);
  check('there is nearly always one after you', nobody / steps < 0.05 && hurt > 20, `${((nobody / steps) * 100).toFixed(1)}% of the time none, you were hit ${hurt} times`);
  check('they lock rockets on each other and shoot each other down', locks > 0 && by.drones >= 2, `${by.drones} shot down by drones, ${by.crash} crashed, in ${T} s, ${(up / (T / dt)).toFixed(1)} in the air on average`);
  check('only your own kills count', a.fight.kills === by.you && by.you === 0, `${a.fight.kills} counted`);
  CONFIG.bots.rivals = false;
}

// ---------------------------------------------------------------- 5. the real thing, over the city
{
  const layout = generateCity();
  for (const lv of [1, 3, LEVELS.length]) {
    if (!part(`${lv}`)) continue;
    CONFIG.bots.level = lv;
    const world = buildCityCollision(layout);
    const a = arena(world, CONFIG.bots.count, layout.spawn);
    const seen = new Set<string>();
    let shots = 0;
    let rockets = 0;
    let flares = 0;
    let hurt = 0;
    let crashes = 0;
    let shotDown = 0;
    let nan = 0;
    let far = 0;
    let n = 0;
    let respawned = 0;
    let pace = 0;
    let stuck = 0;
    a.fight.onShot = () => shots++;
    let guns = 0;
    a.fight.guns.onFire = (_k, by) => !by.hero && guns++;
    a.fight.onLaunch = (_at, _d, by) => !by.hero && rockets++;
    a.fight.onFlares = (_at, by) => !by.hero && flares++;
    a.fight.onHurt = () => hurt++;
    a.fight.onDestroyed = (_d, _at, _left, who) => (who ? shotDown++ : crashes++);
    const was = new Map<Drone, boolean>();
    // you: flying a big loop round the middle of the city, now and then firing a rocket
    let time = 0;
    for (let i = 0; i < 90 / dt; i++, time += dt) {
      const g = time * 0.28;
      a.keys.down.add('KeyW');
      if (a.player.state === 'hover' && i % 40 === 0) a.keys.pressed.add('ShiftLeft');
      if ((a.player.state === 'ragdoll' || a.player.state === 'grounded' || a.player.state === 'airborne') && i % 60 === 0) a.keys.pressed.add('Space');
      if (i % Math.round(9 / dt) === 0) a.keys.pressed.add('KeyQ');
      a.step(new THREE.Vector3(Math.cos(g) * 160, 150 + Math.sin(g * 2) * 15, Math.sin(g) * 160));
      for (const d of a.fight.drones) {
        if (d.alive && was.get(d) === false) respawned++;
        was.set(d, d.alive);
        if (!d.alive) continue;
        seen.add(d.player.state);
        const p = d.player.pos;
        if (!Number.isFinite(p.x + p.y + p.z + d.player.vel.x)) nan++;
        n++;
        pace += d.player.speed;
        if (p.distanceTo(a.player.pos) > 450) far++;
        if (d.player.state === 'ragdoll' && d.player.stateTime > 8) stuck++;
      }
    }
    const name = LEVELS[lv - 1].name;
    check(`${name}: drones fly, hover, shoot and fire rockets`, seen.has('flight') && shots > 0 && shots + guns > 40 && rockets >= 3, `states ${[...seen].join('/')}, ${shots} repulsor shots, ${guns} cannon rounds and beam burns, ${rockets} rockets, ${flares} flares, ${(pace / n).toFixed(0)} m/s on average, you were hit ${hurt} times`);
    check(`${name}: they stay in the fight`, nan === 0 && far / n < 0.15 && stuck === 0, `${((far / n) * 100).toFixed(1)}% of the time more than 450 m away, ${nan} NaN, ${stuck} stuck`);
    check(`${name}: they don't fly themselves to bits`, crashes <= 8, `${crashes} crashed and ${shotDown} shot down in 90 s (${a.fight.drones.length} drones, ${respawned} sent in)`);
  }
}
console.log(failures ? `${failures} FAILED` : 'all combat checks passed');
if (failures) process.exit(1);
