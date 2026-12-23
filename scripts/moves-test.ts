// Headless checks of grab and throw, the ground slam, the punch, and breakable tanks and signs.
//   npx tsx scripts/moves-test.ts [parts: signs grab slam punch]
import * as THREE from 'three';
import { CONFIG } from '../src/config';
import { Combat } from '../src/combat/Combat';
import { Moves } from '../src/combat/Moves';
import { BODY_CENTER, Player, type View } from '../src/player/Player';
import { PlayerVisual } from '../src/player/PlayerVisual';
import { SuitDamage } from '../src/player/SuitDamage';

import { Wreckage, type Smash } from '../src/physics/Wreckage';
import { addDressingCollision, buildDressing, dressCity } from '../src/style/Dressing';
import { restyleLayout } from '../src/style/Painterly';
import { buildCityCollision, generateCity } from '../src/world/City';
import { buildPropMeshes } from '../src/world/Props';

let seed = 11;
Math.random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  - ${detail}` : ''}`);
  if (!ok) failures++;
}
const only = process.argv.slice(2);
const part = (n: string) => !only.length || only.includes(n);
const dt = 1 / CONFIG.physicsHz;
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

const layout = generateCity();
restyleLayout(layout);
const extras = dressCity(layout);

function game(drones = 1) {
  const scene = new THREE.Scene();
  const mat = new THREE.MeshStandardMaterial();
  const world = buildCityCollision(layout);
  addDressingCollision(world, extras);
  const props = buildPropMeshes(layout, scene);
  const dressing = buildDressing(scene, layout, extras, { still: mat, wind: mat });
  const wreckage = new Wreckage(scene, world, layout, props, null, { items: extras.items, drawn: dressing.drawn });
  const player = new Player(world, layout.spawn);
  const visual = new PlayerVisual(scene);
  const damage = new SuitDamage(world, visual);
  player.onHit = (v, s) => damage.hit(v, s, player);
  const fight = new Combat(scene, world, { player, visual, damage }, drones, false);
  for (const d of fight.drones) d.downTime = -1e6; // (they come when a test calls them)
  const moves = new Moves(world, fight, wreckage);
  const smashes: Smash[] = [];
  wreckage.onSmash = (s) => smashes.push(s);
  const down = new Set<string>();
  const pressed = new Set<string>();
  const input = { isDown: (k: string) => down.has(k), wasPressed: (k: string) => pressed.has(k) };
  const view: View = { yaw: 0, position: V(0, 0, 0), forward: V(0, 0, -1) };
  const look = (to: THREE.Vector3) => {
    view.position.set(player.pos.x, player.pos.y + BODY_CENTER + 0.5, player.pos.z);
    view.forward.subVectors(to, view.position).normalize();
    view.yaw = Math.atan2(-view.forward.x, -view.forward.z);
  };
  let n = 0;
  const run = (secs: number, each?: () => void | boolean) => {
    for (let i = 0; i < Math.round(secs / dt); i++) {
      player.prevPos.copy(player.pos);
      moves.step(dt, input, view);
      player.step(dt, input, view);
      fight.step(dt, input, view);
      moves.late(dt);
      pressed.clear();
      if (n++ % 2 === 0) {
        moves.frame(dt * 2, player.pos, view);
        visual.update(dt * 2, player, player.pos, view.forward);
        fight.frame(dt * 2, 1, player.pos);
        wreckage.update(dt * 2, player.pos, player.vel, player.state === 'ragdoll', player.pos);
      }
      if (each?.()) return;
    }
  };
  const place = (at: THREE.Vector3) => {
    player.launch(at, V(0, 0, -0.1));
    player.vel.set(0, 0, 0);
    (player as unknown as { state: string }).state = 'hover';
  };
  const press = (k: string) => pressed.add(k);
  /** a drone that just hangs there */
  const target = (i: number, at: THREE.Vector3) => {
    const d = fight.drones[i];
    fight.spawn(d);
    d.player.launch(at, V(0, 0, -0.1));
    d.player.vel.set(0, 0, 0);
    (d.player as unknown as { state: string }).state = 'hover';
    d.pilot.control = () => {};
    return d;
  };
  return { scene, world, wreckage, player, visual, damage, fight, moves, smashes, view, look, run, place, press, down, target };
}

// ---------------------------------------------------------------- tanks, billboards, signs
if (part('signs')) {
  const g = game();
  const kinds = { tank: 0, bill: 0, blade: 0 };
  for (const p of layout.props) if (p.kind === 'tank') kinds.tank++;
  for (const i of g.world.signBox.values()) extras.items[i].kind.startsWith('bill') ? kinds.bill++ : kinds.blade++;
  check('there are plenty of tanks, billboards and signs to break', kinds.tank > 5 && kinds.bill > 10 && kinds.blade > 20, JSON.stringify(kinds));

  const boxOf = (kind: 'tank' | 'bill' | 'blade', n: number) => {
    const all: number[] = [];
    if (kind === 'tank') for (const [b, i] of g.world.propBox) layout.props[i].kind === 'tank' && all.push(b);
    else for (const [b, i] of g.world.signBox) extras.items[i].kind.startsWith(kind) && all.push(b);
    return all[n % all.length];
  };
  const mid = (b: number) => {
    const q = g.world.boxes[b];
    return V((q.minX + q.maxX) / 2, (q.minY + q.maxY) / 2, (q.minZ + q.maxZ) / 2);
  };
  for (const kind of ['tank', 'bill', 'blade'] as const) {
    let street = 0;
    let broke = 0;
    let light = 0;
    let base = 0;
    const N = 6;
    for (let n = 0; n < N; n++) {
      const b = boxOf(kind, n * 3 + 1);
      const at = mid(b);
      const from = kind === 'tank' ? at.clone().add(V(10, 0, 4)) : at.clone().add(V(0, 3, 0));
      g.place(at.clone().add(V(0, 40, 0)));
      g.smashes.length = 0;
      g.wreckage.blast(at, from, 0.3);
      if (!g.smashes.length) light++;
      g.wreckage.blast(at, from, 1);
      if (g.smashes.length && g.smashes[0].fresh && g.smashes[0].pieces > 2) broke++;
      const roof = g.world.boxes[b].minY;
      base = Math.max(base, roof);
      g.player.pos.copy(at).setY(at.y + 40);
      g.run(7, () => void g.place(at.clone().add(V(0, 40, 0))));
      const low = g.wreckage.pieces.filter((p) => p.body && p.body.pos.y < 3).length;
      if (low > 2) street++;
      const bad = g.wreckage.pieces.filter((p) => p.body && !Number.isFinite(p.body.pos.x)).length;
      if (bad) check('no piece is lost', false, `${bad}`);
      for (const p of g.wreckage.pieces) p.fade ||= 0.9;
      g.run(0.3, () => void g.place(at.clone().add(V(0, 40, 0))));
    }
    check(`${kind}: a light shot leaves it standing, a full one breaks it`, light === N && broke === N, `light ${light}/${N}, broke ${broke}/${N}`);
    if (kind !== 'tank') check(`${kind}: it comes down to the street`, street >= N - 1, `${street}/${N}`);
  }
  // flying through one
  {
    const b = boxOf('bill', 2);
    const at = mid(b);
    const q = g.world.boxes[b];
    const n = q.maxX - q.minX < q.maxZ - q.minZ ? V(1, 0, 0) : V(0, 0, 1);
    g.smashes.length = 0;
    g.place(at.clone().addScaledVector(n, -12));
    g.player.launch(at.clone().addScaledVector(n, -12), n.clone().multiplyScalar(70));
    g.look(at.clone().addScaledVector(n, 200));
    g.run(0.35);
    const past = g.player.pos.clone().sub(at).dot(n);
    check('you burst through a billboard and fly on', past > 1 && g.smashes.length > 0 && (g.player.state as string) !== 'ragdoll', `${past.toFixed(1)} m past it at ${g.player.speed.toFixed(0)} m/s, ${g.player.state}`);
  }
  // and it mends once you are gone
  {
    const b = boxOf('bill', 4);
    const at = mid(b);
    g.wreckage.blast(at, at.clone().add(V(0, 5, 0)), 1);
    const key = () => {
      let there = false;
      g.world.query(at.x - 1, at.z - 1, at.x + 1, at.z + 1, (_q, i) => void (there ||= i === b));
      return there;
    };
    const gone = !key();
    const far = at.clone().add(V(900, 200, 0));
    for (let i = 0; i < 60 * 45; i++) g.wreckage.update(1 / 60, far, V(0, 0, 0), false, far);
    check('a broken billboard is put back once you are far away', gone && key());
  }
}

// ---------------------------------------------------------------- grab and throw
/** a parked car with open road round it */
function parked(n: number) {
  const cars = layout.props.filter((p) => p.kind === 'car' && Math.hypot(p.x, p.z) < layout.halfSize * 0.8);
  return cars[(n * 37) % cars.length];
}
if (part('grab')) {
  let hits = 0;
  let killed = 0;
  let carried = 0;
  let back = 0;
  const N = 8;
  for (let n = 0; n < N; n++) {
    const g = game(1);
    const car = parked(n);
    g.place(V(car.x + 2, 3.2, car.z));
    g.look(V(car.x, 0.5, car.z));
    g.run(0.2);
    g.press('KeyT');
    g.run(0.6);
    const held = g.moves.load?.piece;
    if (held) carried++;
    else continue;
    // fly up with it
    g.look(V(car.x, 400, car.z + 1));
    g.down.add('Space');
    g.run(4, () => void g.look(V(g.player.pos.x + 100, g.player.pos.y, g.player.pos.z)));
    g.down.clear();
    const far = held.body!.pos.distanceTo(g.player.pos);
    if (far < 5 && g.moves.load) back++;
    // a drone crossing 45 m off
    const p = g.player.pos;
    const d = g.target(0, V(p.x + 45, p.y + 4, p.z));
    const side = V(0, 0, n % 2 ? 22 : -22);
    d.player.step = () => {
      if (d.player.state !== 'ragdoll') {
        d.player.vel.copy(side);
        d.player.pos.addScaledVector(side, dt);
      }
    };
    d.player.vel.copy(side);
    const aim = () => void g.look(V(d.player.pos.x, d.player.pos.y + 1, d.player.pos.z));
    aim();
    g.press('KeyT');
    let close = 1e9;
    g.run(2.5, () => {
      aim();
      if (held.body && !g.moves.load) close = Math.min(close, held.body.pos.distanceTo(chestOf(d.player)));
      return !d.alive;
    });
    if (d.health < CONFIG.bots.health) hits++;
    if (!d.alive) killed++;
    if (d.alive) console.log(`      missed by ${close.toFixed(1)}`, !!g.moves.load, g.fight.meant(g.view)?.who === d);
  }
  check('T picks a car up off the road, and it stays in your hands', carried === N && back === N, `${carried}/${N} picked up, ${back}/${N} still held after a climb`);
  check('a thrown car hits a drone flying across, and destroys it', hits >= N - 2 && killed >= N - 3, `${hits}/${N} hit, ${killed}/${N} destroyed`);

  // at the ground: it breaks up, nothing explodes in your own hands
  const g = game(2);
  const car = parked(3);
  g.place(V(car.x + 2, 4, car.z));
  g.look(V(car.x, 0.5, car.z));
  g.press('KeyT');
  g.run(0.5);
  g.smashes.length = 0;
  g.look(V(car.x + 25, 0, car.z + 3));
  g.press('Mouse0');
  g.down.add('Mouse0');
  g.run(0.05);
  const fired = g.player.charging;
  g.run(2);
  g.down.clear();
  g.run(0.1);
  check('left click throws too (and fires nothing), and the car breaks up where it lands', !g.moves.load && !fired && g.smashes.length > 0 && !g.fight.handsFull && (g.player.state as string) !== 'ragdoll', `${g.smashes.length} smashes, ${g.wreckage.pieces.length} pieces, ${g.player.state}`);

  // a drone out cold
  g.place(V(car.x, 90, car.z));
  const a = g.target(0, V(car.x + 5, 90, car.z));
  const b = g.target(1, V(car.x + 40, 92, car.z));
  a.player.startRagdoll(V(0, 0, 0), dt, false);
  a.stun = 3;
  g.look(V(car.x + 40, 92, car.z));
  g.press('KeyT');
  g.run(0.5);
  const got = g.moves.load?.drone === a;
  const near = a.player.pos.distanceTo(g.player.pos);
  g.look(V(b.player.pos.x, b.player.pos.y + 1, b.player.pos.z));
  g.press('KeyT');
  g.run(1.5);
  check('a drone that is out cold can be picked up and thrown at another', got && near < 3 && !b.alive && a.health < CONFIG.bots.health, `held ${got} at ${near.toFixed(1)} m, thrown one ${a.health.toFixed(0)} left, other ${b.health.toFixed(0)} left`);
}

// ---------------------------------------------------------------- the ground slam
if (part('slam')) {
  const g = game(2);
  const car = parked(5);
  let speed = 0;
  g.place(V(car.x + 5, 70, car.z + 1));
  const d = g.target(0, V(car.x + 12, 6, car.z + 5));
  const far = g.target(1, V(car.x + 60, 40, car.z));
  g.look(V(car.x + 5, 0, car.z + 0.9));
  let power = 0;
  g.moves.onSlam = (_at, k) => (power = k);
  g.press('KeyX');
  let t = 0;
  let max = 0;
  g.run(3, () => {
    t += dt;
    speed = Math.max(speed, g.player.speed);
    return power > 0;
  });
  g.run(0.5, () => {
    for (const p of g.wreckage.pieces) if (p.body) max = Math.max(max, p.body.vel.y);
  });
  const loose = g.wreckage.pieces.filter((p) => p.big).length;
  check('X dives and lands on his feet, not knocked out', power > 0.8 && t < 1.6 && (g.player.state as string) === 'landing', `${t.toFixed(2)} s, ${speed.toFixed(0)} m/s, power ${power.toFixed(2)}, ${g.player.state}`);
  check('cars around are thrown up', loose >= 1 && max > 3, `${loose} loose, fastest ${max.toFixed(1)} m/s up, ${g.smashes.length} smashed`);
  check('a drone near is hurt and thrown, a far one is not', d.health < 65 && d.player.pos.distanceTo(V(car.x + 12, 6, car.z + 5)) > 3 && far.health === CONFIG.bots.health, `near ${d.health.toFixed(0)} left, far ${far.health.toFixed(0)} left`);
  g.run(3);
  check('you can walk away from it', ['grounded', 'landing'].includes(g.player.state as string), g.player.state);
  g.press('KeyX');
  g.run(0.1);
  check('no slam from the ground', !g.player.rush);
  // everywhere in the city: never stuck in a wall, always ends
  let ok = 0;
  const spots = 24;
  for (let i = 0; i < spots; i++) {
    const a = i * 2.4;
    const r = 40 + i * 12;
    g.place(V(Math.cos(a) * r, 260, Math.sin(a) * r));
    g.look(V(Math.cos(a) * r + Math.sin(i) * 90, 0, Math.sin(a) * r + Math.cos(i) * 90));
    g.run(2.4); // (the last slam wears off)
    power = 0;
    g.press('KeyX');
    g.run(6, () => power > 0);
    if (power > 0 && (g.player.state as string) !== 'ragdoll' && Number.isFinite(g.player.pos.x) && g.player.pos.y > -1) ok++;
    else console.log('      stuck:', i, power, g.player.state, g.player.pos.toArray().map((v) => v.toFixed(1)).join(' '), 'over water', g.world.isWater(g.player.pos.x, g.player.pos.z));
  }
  check('dives all over the city end in a slam', ok === spots, `${ok}/${spots}`);
}

// ---------------------------------------------------------------- the punch
if (part('punch')) {
  let hit = 0;
  let best = 0;
  const N = 12;
  for (let n = 0; n < N; n++) {
    const g = game(1);
    g.place(V(0, 200, 0));
    const a = n * 0.5;
    const from = V(0, 200, 0);
    const d = g.target(0, from.clone().add(V(Math.sin(a) * 26, n % 5 - 2, Math.cos(a) * 26)));
    const vel = V(Math.cos(a) * 40, 0, -Math.sin(a) * 40).multiplyScalar(n % 2 ? 1 : -1);
    d.player.step = (h: number) => {
      if (d.player.state === 'ragdoll') return;
      d.player.vel.copy(vel);
      d.player.pos.addScaledVector(vel, h);
    };
    g.look(chestOf(d.player));
    g.press('KeyZ');
    let t = 0;
    g.run(1, () => {
      t += dt;
      return d.health < CONFIG.bots.health;
    });
    if (d.health < CONFIG.bots.health) {
      hit++;
      best = Math.max(best, t);
    }
    if (n === 0) {
      g.run(0.05);
      check('the punch sends it flying and leaves you in control', d.player.state === 'ragdoll' && (g.player.state as string) === 'hover' && !g.player.rush && g.damage !== null, `${g.player.state}, ${g.player.speed.toFixed(0)} m/s`);
      d.player.launch(g.player.pos.clone().add(V(12, 0, 0)), V(0, 0, -0.1));
      d.player.step = () => {};
      g.run(0.8);
      g.look(chestOf(d.player));
      g.press('KeyZ');
      g.run(0.6);
      check('a second punch finishes it', !d.alive, `${d.health.toFixed(0)} left`);
    }
  }
  check('Z reaches a drone flying past at 40 m/s', hit >= N - 1, `${hit}/${N}, slowest ${best.toFixed(2)} s`);
  // nobody there: a lunge at a parked car
  const g = game(0);
  const car = parked(2);
  g.place(V(car.x + Math.cos(car.yaw) * 4, 0.6, car.z - Math.sin(car.yaw) * 4));
  g.look(V(car.x, 0.8, car.z));
  g.press('KeyZ');
  g.run(0.6);
  check('punching a car wrecks it, not you', g.smashes.length > 0 && (g.player.state as string) !== 'ragdoll', `${g.smashes.length} smashes, ${g.player.state}`);
}
function chestOf(p: Player) {
  return V(p.pos.x, p.pos.y + BODY_CENTER, p.pos.z);
}

console.log(failures ? `\n${failures} FAILED` : '\nall good');
process.exit(failures ? 1 : 0);
