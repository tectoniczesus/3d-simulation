// Headless checks for the loadout, suit damage, braking cues, bridge and wake/downwash.
import * as THREE from 'three';
import { CONFIG } from '../src/config';
import { buildCityCollision, generateCity } from '../src/world/City';
import { Player, type View } from '../src/player/Player';
import { PlayerVisual } from '../src/player/PlayerVisual';
import { SuitDamage } from '../src/player/SuitDamage';
import { DEFAULT_LOADOUT, applyLoadout, damageTaken, loadoutStats, type Loadout } from '../src/player/Loadout';
import { World, makeRayHit } from '../src/world/Collision';
import { BRIDGE, addBridgeCollision, bridgeLayout, buildBridge } from '../src/world/Bridge';
import { Ocean } from '../src/world/Ocean';
import { DAMAGE } from '../src/player/HeroModel';
import { stoppingDistance } from '../src/player/Braking';

let failures = 0;
function check(name: string, ok: boolean, detail: string) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  — ${detail}`);
  if (!ok) failures++;
}
const dt = 1 / CONFIG.physicsHz;
const lo = (patch: Partial<Loadout>): Loadout => ({ ...structuredClone(DEFAULT_LOADOUT), ...patch });

class Keys {
  down = new Set<string>();
  pressed = new Set<string>();
  hold(c: string) {
    if (!this.down.has(c)) this.pressed.add(c);
    this.down.add(c);
  }
  let(c: string) {
    this.down.delete(c);
  }
  isDown(c: string) {
    return this.down.has(c);
  }
  wasPressed(c: string) {
    return this.pressed.has(c);
  }
}
const view = (p: Player, pitch = 0): View => {
  const forward = new THREE.Vector3(0, Math.sin(pitch), -Math.cos(pitch));
  return { yaw: 0, position: p.pos.clone().add(new THREE.Vector3(0, 1.9, 6)), forward };
};
function run(p: Player, k: Keys, seconds: number, pitch = 0, each?: () => void) {
  for (let i = 0; i < Math.round(seconds / dt); i++) {
    p.prevPos.copy(p.pos);
    p.step(dt, k, view(p, pitch));
    k.pressed.clear();
    each?.();
  }
}

// an empty world (open ground, far from anything) for clean flight measurements
function openWorld() {
  const w = new World(25);
  w.landHalf = 1e6;
  w.addBox({ minX: -5, minY: 0, minZ: -5, maxX: 5, maxY: 300, maxZ: 5 }); // a tower to start from
  return w;
}
/** take off from 300 m up and fly level north with the given keys for `secs`; returns top speed */
function flyTop(keys: string[], secs: number) {
  const w = openWorld();
  const p = new Player(w, new THREE.Vector3(0, 300.5, 0));
  const k = new Keys();
  run(p, k, 0.5);
  k.hold('Space');
  run(p, k, 0.3);
  k.let('Space');
  k.hold('KeyW');
  run(p, k, 1.2, 0.05);
  for (const key of keys) k.hold(key);
  let top = 0;
  run(p, k, secs, 0.05, () => (top = Math.max(top, p.speed)));
  return { top, p, k, w };
}

// ---------------------------------------------------------------- 1. loadout
{
  applyLoadout(lo({}));
  const base = { ...CONFIG.flight };
  const baseR = { ...CONFIG.repulsor };
  applyLoadout(lo({ pack: 'booster', armor: 'heavy', wings: true, gauntlets: 'capacitor', tune: { thrust: 1, agility: 1, brakes: 1, stability: 1, hover: 1 } }));
  const changed = CONFIG.flight.boostThrust !== base.boostThrust && CONFIG.flight.crashSpeed === base.crashSpeed + 10 && CONFIG.repulsor.chargeTime < baseR.chargeTime && damageTaken < 1;
  applyLoadout(lo({ pack: 'booster', armor: 'heavy' }));
  applyLoadout(lo({}));
  const same = Object.keys(base).every((key) => (CONFIG.flight as Record<string, unknown>)[key] === (base as Record<string, unknown>)[key]) && CONFIG.repulsor.chargeTime === baseR.chargeTime && damageTaken === 1;
  const sStd = loadoutStats(lo({}));
  const sBoost = loadoutStats(lo({ pack: 'booster' }));
  const sHeavy = loadoutStats(lo({ armor: 'heavy' }));
  applyLoadout(lo({}));
  check(
    'loadout changes the suit, and resets cleanly',
    changed && same && sBoost.topSpeedKmh > sStd.topSpeedKmh && sHeavy.stats.Durability > sStd.stats.Durability && sHeavy.stats.Agility < sStd.stats.Agility,
    `modules applied: ${changed}, back to stock exactly: ${same}, top speed ${sStd.topSpeedKmh} -> booster ${sBoost.topSpeedKmh} km/h, durability ${sStd.stats.Durability.toFixed(2)} -> heavy ${sHeavy.stats.Durability.toFixed(2)}`,
  );
}

// ---------------------------------------------------------------- 2. loadout in the air
{
  applyLoadout(lo({}));
  const std = flyTop(['ShiftLeft'], 10).top;
  applyLoadout(lo({ pack: 'booster' }));
  const boost = flyTop(['ShiftLeft'], 10).top;
  applyLoadout(lo({ armor: 'heavy' }));
  const heavy = flyTop(['ShiftLeft'], 10).top;
  applyLoadout(lo({}));
  check(
    'booster pack flies faster, heavy armor slower',
    boost > std * 1.08 && heavy < std,
    `boost top speed: stock ${(std * 3.6).toFixed(0)} km/h, twin booster ${(boost * 3.6).toFixed(0)}, heavy armor ${(heavy * 3.6).toFixed(0)}`,
  );
}

// ---------------------------------------------------------------- 3. braking cue accuracy
{
  // the HUD's stop-point estimate vs. actually braking from ~95 m/s
  applyLoadout(lo({}));
  const { p, k } = flyTop(['ShiftLeft'], 6);
  k.let('ShiftLeft');
  k.let('KeyW');
  run(p, k, 0.05, 0.05);
  const v0 = p.speed;
  const predicted = stoppingDistance(v0, p.brakeBlend);
  const start = p.pos.clone();
  k.hold('KeyS');
  let tt = 0;
  let actual = -1;
  run(p, k, 6, 0.05, () => {
    if (actual >= 0) return;
    tt += dt;
    if (p.speed < 3) actual = Math.hypot(p.pos.x - start.x, p.pos.z - start.z); // stopped (S would now back up)
  });
  const ratio = actual / predicted;
  check('stop-point cue matches real braking', ratio > 0.85 && ratio < 1.2, `from ${(v0 * 3.6).toFixed(0)} km/h: predicted ${predicted.toFixed(0)} m, actually stopped in ${actual.toFixed(0)} m (${tt.toFixed(1)} s)`);
}

// ---------------------------------------------------------------- 4. suit damage
{
  applyLoadout(lo({}));
  const layout = generateCity();
  const world = buildCityCollision(layout);
  const scene = new THREE.Scene();
  const visual = new PlayerVisual(scene);
  visual.applyLoadout(lo({}));
  const dmg = new SuitDamage(scene, world, visual);
  let breaks = 0;
  let sparks = 0;
  dmg.onBreak = () => breaks++;
  dmg.onSpark = () => sparks++;
  const p = new Player(world, layout.spawn);
  const k = new Keys();
  run(p, k, 1); // standing on the spawn roof
  // a hard landing hurts the legs, a head-first hit the helmet and arms
  dmg.hit(new THREE.Vector3(0, -45, 0), 45, p);
  const legsFirst = dmg.zones[4] > dmg.zones[1] * 2 && dmg.zones[5] > dmg.zones[1] * 2;
  dmg.repairAll();
  dmg.hit(new THREE.Vector3(0, 60, 0), 60, p);
  const headFirst = dmg.zones[1] > dmg.zones[4] * 2 && dmg.zones[2] > dmg.zones[4];
  // layered build-up: several big crashes, plates come off; thrusters lose power
  for (let i = 0; i < 4; i++) dmg.hit(new THREE.Vector3(0, -80, 0), 80, p);
  dmg.update(dt, p);
  const hidden = visual.zonePlates.flat().filter((m) => !m.visible).length;
  const shaderGetsIt = DAMAGE.value[4] > 0.8;
  const power = p.power;
  // standing still: the suit repairs itself and the plates come back
  for (let i = 0; i < 15 / dt; i++) dmg.update(dt, p);
  const after = Math.max(...dmg.zones);
  const back = visual.zonePlates.flat().filter((m) => !m.visible).length;
  check(
    'layered suit damage and repair',
    legsFirst && headFirst && hidden > 0 && breaks > 0 && sparks > 0 && shaderGetsIt && power < 0.85 && after < 0.2 && back === 0,
    `landing hits legs: ${legsFirst}, head-first hits helmet/arms: ${headFirst}, plates torn off: ${hidden} (${breaks} pieces), thruster power ${(power * 100).toFixed(0)}%, after 15 s standing: worst zone ${(after * 100).toFixed(0)}%, plates missing ${back}`,
  );
  // heavy armor shrugs off the same crash better
  dmg.repairAll();
  applyLoadout(lo({ armor: 'heavy' }));
  dmg.hit(new THREE.Vector3(0, -50, 0), 50, p);
  const heavyLeg = dmg.zones[4];
  dmg.repairAll();
  applyLoadout(lo({}));
  dmg.hit(new THREE.Vector3(0, -50, 0), 50, p);
  const stdLeg = dmg.zones[4];
  check('heavy armor takes less damage', heavyLeg < stdLeg * 0.75, `same 50 m/s landing: standard leg ${(stdLeg * 100).toFixed(0)}%, heavy ${(heavyLeg * 100).toFixed(0)}%`);

  // modules show on the suit
  visual.applyLoadout(lo({ pack: 'booster', wings: true, armor: 'heavy', gauntlets: 'capacitor', paint: 'cobalt' }));
  let meshes = 0;
  visual.root.traverseVisible((o) => {
    if ((o as THREE.Mesh).isMesh) meshes++;
  });
  visual.applyLoadout(lo({}));
  let stock = 0;
  visual.root.traverseVisible((o) => {
    if ((o as THREE.Mesh).isMesh) stock++;
  });
  const packJets = visual.nozzles.filter((n) => n.hand === 2).length;
  check('loadout hardware appears on the suit', meshes > stock + 20 && packJets === 2, `${stock} visible parts stock, ${meshes} fully kitted, ${packJets} booster jets`);

  // ---------------------------------------------------------------- 5. bridge
  addBridgeCollision(world, layout.landHalf);
  const L = bridgeLayout(layout.landHalf);
  const hit = makeRayHit();
  const mid = (L.t1 + L.t2) / 2;
  const deckOk = world.raycast(new THREE.Vector3(BRIDGE.x, 100, mid), new THREE.Vector3(0, -1, 0), 200, hit) && Math.abs(hit.point.y - (BRIDGE.deckY + BRIDGE.crown)) < 1;
  const deckY = hit.point.y;
  const towerOk = world.raycast(new THREE.Vector3(BRIDGE.x + 60, 150, L.t1), new THREE.Vector3(-1, 0, 0), 100, hit);
  const islandOk = world.raycast(new THREE.Vector3(BRIDGE.x, 100, L.island.z), new THREE.Vector3(0, -1, 0), 200, hit) && Math.abs(hit.point.y - L.island.h) < 0.5;
  // land on the deck and walk along it
  const walker = new Player(world, new THREE.Vector3(BRIDGE.x + 3, deckY + 2, mid));
  const wk = new Keys();
  run(walker, wk, 1);
  wk.hold('KeyW');
  let minY = Infinity;
  const walk = (seconds: number) => {
    for (let i = 0; i < Math.round(seconds / dt); i++) {
      walker.prevPos.copy(walker.pos);
      walker.step(dt, wk, { yaw: Math.PI, position: walker.pos.clone().add(new THREE.Vector3(0, 1.9, -6)), forward: new THREE.Vector3(0, 0, 1) });
      wk.pressed.clear();
      minY = Math.min(minY, walker.pos.y);
    }
  };
  walk(8);
  const walked = walker.pos.z - mid;
  // nothing from the city is in the way of the approach road
  const approachClear = !world.raycast(new THREE.Vector3(BRIDGE.x, 1.2, layout.halfSize - 10), new THREE.Vector3(0, 0, 1), L.z0 - layout.halfSize + 30, hit) || hit.dist > L.z0 - layout.halfSize + 8;
  // the road runs through both towers between their legs (all lanes)
  let throughTowers = true;
  for (const tz of [L.t1, L.t2])
    for (const x of [-12, -6, 0, 6, 12]) {
      const o = new THREE.Vector3(BRIDGE.x + x, BRIDGE.deckY + 1.5, tz - 40);
      if (world.raycast(o, new THREE.Vector3(0, 0, 1), 80, hit)) throughTowers = false;
    }
  const scene2 = new THREE.Scene();
  const b = buildBridge(scene2, layout.landHalf);
  let tris = 0;
  scene2.traverse((o) => {
    const g = (o as THREE.Mesh).geometry;
    if (g) tris += g.attributes.position.count / 3;
  });
  b.update(1);
  check(
    'real-scale harbor bridge',
    deckOk && towerOk && islandOk && throughTowers && walked > 30 && minY > deckY - 1.5 && approachClear && L.t2 - L.t1 === 1100,
    `main span ${L.t2 - L.t1} m, towers ${BRIDGE.towerH} m, deck at ${deckY.toFixed(1)} m mid-span, walked ${walked.toFixed(0)} m along it (lowest ${minY.toFixed(1)} m), island top ${islandOk}, road clear through the towers ${throughTowers}, approach clear ${approachClear}, ${(tris / 1000).toFixed(0)}k triangles`,
  );
}

// ---------------------------------------------------------------- 6. ocean wake bookkeeping
{
  const scene = new THREE.Scene();
  const ocean = new Ocean(scene, 1000);
  const box = (ocean as unknown as { uWakeBox: { value: THREE.Vector3 } }).uWakeBox.value;
  ocean.update(0.1);
  const none = box.z < 0;
  for (let i = 0; i < 20; i++) {
    ocean.addWake(1500 + i * 4, 0, 13, 1);
    ocean.update(0.1);
  }
  const live = box.z > 40;
  for (let i = 0; i < 160; i++) ocean.update(0.1);
  const gone = box.z < 0;
  check('sea wake rings appear and fade', none && live && gone, `none at first: ${none}, wake area radius after skimming ${live ? 'set' : 'missing'}, faded after 16 s: ${gone}`);
}

// ---------------------------------------------------------------- 7. shader patches
// Runs each patched material's onBeforeCompile on three's real shader source, expands the
// #includes, and checks the injected code landed, braces balance, and what it uses exists.
{
  const scene = new THREE.Scene();
  const layout = generateCity();
  const cityMeshes = (await import('../src/world/City')).buildCityMeshes(layout, scene);
  const visual = new PlayerVisual(scene);
  const mats = new Map<string, THREE.Material>();
  const grab = (root: THREE.Object3D) =>
    root.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | undefined;
      if (m && !Array.isArray(m) && m.customProgramCacheKey !== THREE.Material.prototype.customProgramCacheKey) mats.set(m.customProgramCacheKey(), m);
    });
  grab(scene);
  grab(visual.root);
  void cityMeshes;
  const expand = (src: string): string => src.replace(/#include <(\w+)>/g, (_, n: string) => expand((THREE.ShaderChunk as Record<string, string>)[n] ?? `MISSING_CHUNK_${n}`));
  const results: string[] = [];
  let ok = true;
  for (const [key, needles, lib] of [
    ['hero-finish-dmg', ['dentAmt', 'uDmg[int(dzone', 'totalEmissiveRadiance += vec3(1.0, 0.32, 0.06) * crack'], 'physical'],
    ['ocean', ['uWakeBox', 'uWash.z > 0.0', 'track * s'], 'standard'],
    ['props-wind', ['uWash.w > 0.0', 'transpose(im)'], 'standard'],
  ] as [string, string[], string][]) {
    const m = mats.get(key);
    if (!m) {
      ok = false;
      results.push(`${key}: material not found`);
      continue;
    }
    const sh = { vertexShader: THREE.ShaderLib[lib].vertexShader, fragmentShader: THREE.ShaderLib[lib].fragmentShader, uniforms: {} as Record<string, unknown> };
    m.onBeforeCompile(sh as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
    const vs = expand(sh.vertexShader);
    const fs = expand(sh.fragmentShader);
    const all = vs + fs;
    const missing = needles.filter((n) => !all.includes(n));
    // three's own chunks open and close some braces in different #if branches, so compare
    // the counts with the unpatched shader's
    const diff = (src: string) => {
      const t = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      return [(t.match(/{/g)?.length ?? 0) - (t.match(/}/g)?.length ?? 0), (t.match(/\(/g)?.length ?? 0) - (t.match(/\)/g)?.length ?? 0)].join();
    };
    const baseV = diff(expand(THREE.ShaderLib[lib].vertexShader));
    const baseF = diff(expand(THREE.ShaderLib[lib].fragmentShader));
    const bal = (t: string) => diff(t) === (t === vs ? baseV : baseF);
    // every uniform the patch reads is declared, and handed a value
    const used = [...new Set((all.match(/\bu[A-Z]\w*/g) ?? []))];
    const undeclared = used.filter((u) => !new RegExp(`uniform\\s+\\w+\\s+${u}\\b`).test(all));
    const unbound = used.filter((u) => !(u in sh.uniforms) && !['uv'].includes(u));
    const chunkMiss = /MISSING_CHUNK/.test(all);
    const good = !missing.length && bal(vs) && bal(fs) && !undeclared.length && !unbound.length && !chunkMiss;
    if (!good) ok = false;
    results.push(`${key}: ${good ? 'ok' : `missing [${missing}] balanced ${bal(vs)}/${bal(fs)} undeclared [${undeclared}] unbound [${unbound}]`}`);
  }
  check('shader patches apply cleanly', ok, results.join(' · '));
}

console.log(failures === 0 ? '\nALL FEATURES PASS' : `\n${failures} FEATURE CHECKS FAILED`);
if (failures) process.exitCode = 1;
