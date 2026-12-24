import * as THREE from 'three';
import { CONFIG } from './config';
import { Input } from './core/Input';
import { fillScreen, PHONE } from './core/Phone';
import { buildCityCollision, buildCityMeshes, generateCity, makeSurfaceHeight } from './world/City';
import { GlassBreaker } from './fx/GlassBreaker';
import { Pedestrians } from './world/Pedestrians';
import { Player, BODY_CENTER, type RepulsorShot } from './player/Player';
import { PlayerVisual } from './player/PlayerVisual';
import { FollowCamera } from './camera/FollowCamera';
import { Hud } from './ui/Hud';
import { GameAudio } from './audio/GameAudio';
import { makeRayHit } from './world/Collision';
import { Sun } from './fx/Sun';
import { Contrail, Debris, ImpactFlashes, Particles, Shockwave, VaporCone } from './fx/Effects';
import { GasParticles } from './fx/Exhaust';
import { AdaptiveQuality, LEVELS } from './fx/Quality';
import { addBridgeCollision, buildBridge } from './world/Bridge';
import { WASH } from './world/Props';
import { ALARM, blastFrom, SOUND, stepBlasts } from './world/Blasts';
import { Litter } from './fx/Litter';
import { Glows } from './fx/Glows';
import { applyLoadout, damageTaken, loadLoadout, saveLoadout } from './player/Loadout';
import { SuitDamage } from './player/SuitDamage';
import { DamagePanel } from './ui/DamagePanel';
import { Touch } from './ui/Touch';
import { Visor } from './ui/Visor';
import { Garage } from './ui/Garage';
import { DownwashRings, ImpactDecals } from './fx/Ground';
import { cyclePixels, SMOOTH } from './style/Style';
import { addDressingCollision, buildDressing, dressCity } from './style/Dressing';
import { Fireballs } from './fx/Fireball';
import { installPainterlyShaders, PainterlySky, PixelPipeline, restyleCity, restyleLayout } from './style/Painterly';
import { restyleHero } from './style/hero';
import { buildHarbor } from './style/Harbor';
import { Traffic } from './world/Traffic';
import { Wreckage } from './physics/Wreckage';
import { BEAM_MINE, THEIRS } from './combat/Arms';
import { Moves } from './combat/Moves';
import { BILL, prepareNext, SIGNAL, TANK } from './physics/models';
import { Shards, Streaks } from './fx/Shards';
import { ARMS, BEAM, CANNON, Combat, level, REPULSOR, ROCKETS, SHOCK, SPECS } from './combat/Combat';

const app = document.getElementById('app')!;
installPainterlyShaders(); // the DESIGN.md look: before anything renders

// --- renderer / scene
const renderer = new THREE.WebGLRenderer({ antialias: false });
// render resolution: the screen's own (so big pixels come out even), scaled by the
// adaptive quality
// (a phone's screen has more pixels than its chip can fill: at that size nobody sees the difference)
const BASE_RATIO = PHONE ? Math.min(1.5, window.devicePixelRatio) : window.devicePixelRatio;
renderer.setPixelRatio(BASE_RATIO);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = SMOOTH ? THREE.PCFSoftShadowMap : THREE.BasicShadowMap;
renderer.toneMapping = THREE.NoToneMapping;
renderer.info.autoReset = false; // count every pass of a frame together (reset each frame)
app.appendChild(renderer.domElement);
// if a shader ever fails to compile, say so on screen (objects using it would just
// vanish otherwise), with the GPU's error text, so it can be reported and fixed
renderer.debug.onShaderError = (gl, _program, vs, fs) => {
  const log = [gl.getShaderInfoLog(vs), gl.getShaderInfoLog(fs)].filter((l) => l && l.trim()).join('\n');
  console.error('Shader compile error:\n' + log);
  let box = document.getElementById('shader-error');
  if (!box) {
    box = document.createElement('pre');
    box.id = 'shader-error';
    box.style.cssText =
      'position:fixed;left:8px;bottom:8px;max-width:60vw;max-height:40vh;overflow:auto;margin:0;padding:8px 10px;' +
      'background:rgba(60,0,0,0.85);color:#ffd0d0;font:12px monospace;z-index:1000;white-space:pre-wrap;pointer-events:auto';
    document.body.appendChild(box);
  }
  box.textContent = 'Shader error (please report):\n' + log.slice(0, 1500);
};

const SKY = 0xb9a6d6;
const scene = new THREE.Scene();
scene.matrixWorldAutoUpdate = false; // (see place())
scene.background = new THREE.Color(SKY);
scene.fog = new THREE.Fog(SKY, 260, 2000);

const camera = new THREE.PerspectiveCamera(CONFIG.camera.fov, window.innerWidth / window.innerHeight, 0.1, 3500);

scene.add(new THREE.HemisphereLight(0xdfefff, 0x4a4238, 1.1));

const pixels = new PixelPipeline();

// --- world
const layout = generateCity();
restyleLayout(layout);
// roof gardens and machinery, billboards, signs, grass (see Dressing.ts)
const extras = dressCity(layout);
const world = buildCityCollision(layout);
addDressingCollision(world, extras);
// the harbor bridge out to the island (real scale)
addBridgeCollision(world, layout.landHalf);
const city = buildCityMeshes(layout, scene);
const dressing = buildDressing(scene, layout, extras, city.props.mats);
const bridge = buildBridge(scene, layout.landHalf);
const harbor = buildHarbor(scene, layout.landHalf, city.props.mats);
const traffic = new Traffic(layout, city.props.mats);
// cars and street lights break when something hits them hard enough
const wreckage = new Wreckage(scene, world, layout, city.props, traffic, { items: extras.items, drawn: dressing.drawn });
// windows blown out by shock waves, and the glass raining down
const glass = new GlassBreaker(scene, layout, city.glassUniforms, city.broken, makeSurfaceHeight(layout));
// people on the sidewalks
const people = new Pedestrians(scene, layout, makeSurfaceHeight(layout), CONFIG.city.pedestriansPerBlock);
people.onKnock = (speed, at) => audio.impact(Math.min(speed, 30) * (1 / (1 + at.distanceTo(camera.position) / 30)));

// --- player, camera, HUD, sound
const input = new Input(renderer.domElement);
const player = new Player(world, layout.spawn);
const visual = new PlayerVisual(scene);
// suit loadout (modules, paint, tuning): saved between visits
let loadout = loadLoadout();
applyLoadout(loadout);
visual.applyLoadout(loadout);
const suitDamage = new SuitDamage(world, visual, () => damageTaken);
// the drones, and everyone's rockets and flares
const fight = new Combat(scene, world, { player, visual, damage: suitDamage });
// your own hands: grab and throw, ground slam
const moves = new Moves(world, fight, wreckage);
const skyDome = new PainterlySky();
scene.add(skyDome.mesh);
const cam = new FollowCamera(camera, world);
const audio = new GameAudio();
let paused = true;
const hud = new Hud(app, () => {
  audio.start(); // browsers only allow sound after a click
  if (PHONE) void fillScreen();
  input.requestLock();
});
input.touch = PHONE;
const touch = PHONE ? new Touch(app, input, () => input.unlock()) : null;
if (PHONE) {
  document.body.classList.add('phone');
  // a call, another app, the screen going dark: the fight waits
  document.addEventListener('visibilitychange', () => document.hidden && input.unlock());
}
input.onLockChange = (locked) => {
  if (locked && garage.open) garage.hide(); // back in the game
  paused = !locked;
  hud.setPaused(paused && !garage.open);
  touch?.show(!paused);
};

// --- suit garage (Tab): the game pauses and the camera circles the suit
const garage = new Garage(
  app,
  loadout,
  (l) => {
    loadout = l;
    applyLoadout(l);
    visual.applyLoadout(l);
    saveLoadout(l);
  },
  () => closeGarage(true),
  () => audio.click(),
);
function openGarage() {
  garage.show();
  paused = true;
  hud.setPaused(false);
  input.unlock();
}
function closeGarage(fly: boolean) {
  garage.hide();
  hud.setPaused(true); // until the pointer is locked again
  if (fly) {
    audio.start();
    input.requestLock();
  }
}
window.addEventListener('keydown', (e) => {
  if (e.code === 'Tab') {
    e.preventDefault();
    if (garage.open) closeGarage(true);
    else openGarage();
  } else if (e.code === 'Escape' && garage.open) closeGarage(false);
});
const damagePanel = new DamagePanel(app);
const visor = new Visor(app, world, layout);
let helmetView = false;

// --- effects
// thruster gas: glowing hot exhaust, and the spent vapor it leaves hanging in the air
const exhaust = new GasParticles(scene, 900, 'hot', 4, 0);
const spentGas = new GasParticles(scene, 700, 'vapor', 2.2, 0.7);
const sparks = new Particles(scene, 500, 0.35, 'spark', 1.5, 22);
const dust = new Particles(scene, 500, 3.2, 'dust', 1.6, -1.5);
const spray = new Particles(scene, 900, 2.4, 'mist', 1.3, 6);
const contrails = visual.nozzles.map((n) => new Contrail(scene, n.hand === 0 ? 0.32 : 0.2));
const droneTrails = fight.drones.map(() => new Contrail(scene, 0.34));
const vapor = new VaporCone(scene);
const shockwaves = new Shockwave(scene);
const glows = new Glows();
const flashes = new ImpactFlashes(scene, glows);
const fireballs = SMOOTH ? new Fireballs(scene, 160, glows) : null;
const debris = new Debris(scene, world);
const shards = new Shards(scene, world);
const streaks = new Streaks(scene);
const litter = new Litter(scene, world, makeSurfaceHeight(layout));
const smoke = new Particles(scene, 260, 3.4, 'smoke', 0.9, -2.2);
const washRings = new DownwashRings(scene);
const craters = new ImpactDecals(scene);
/** small marks of cannon rounds and the beam */
const scorches = new ImpactDecals(scene, 40);

// --- the painted materials, then the sun's cascaded shadows over the whole city
restyleCity(scene, layout, city);
for (const f of fight.fighters) restyleHero(...f.visual.drawn);
const sun = new Sun(scene, camera);
sun.setupMaterials(scene); // after everything that should receive shadows exists

const _p = new THREE.Vector3();
const _d = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _center = new THREE.Vector3();
const DOWN = new THREE.Vector3(0, -1, 0);
const FLAME = new THREE.Color(2.0, 0.85, 0.22);
const _hit = makeRayHit();
const _abPts: THREE.Vector3[] = [];
let washTimer = 0;
let wakeTimer = 0;
let ringTimer = 0;

// --- blasts travel: far ones are seen first, then heard and felt
const late: { left: number; run: () => void }[] = [];
/** when a bang d metres away reaches you */
function reaches(d: number, run: () => void) {
  if (d < 25) run();
  else late.push({ left: d / SOUND, run });
}
function stepLate(dt: number) {
  for (let i = late.length - 1; i >= 0; i--) {
    if ((late[i].left -= dt) > 0) continue;
    late.splice(i, 1)[0].run();
  }
}
let alarmRest = 0;
const parked = layout.props.filter((p) => p.kind === 'car');
/** cars rock, lamps sway, trees bend and leaves fly as it passes. power: 1 is a rocket */
function wave(at: THREE.Vector3, power: number) {
  blastFrom(at, power);
  litter.gust(at, power);
  if (power < 0.6 || alarmRest > 0) return;
  // now and then it sets off the alarm of a parked car
  let best = 26 * Math.sqrt(power);
  let car = null;
  for (const p of parked) {
    const d = Math.hypot(p.x - at.x, p.y - at.y, p.z - at.z);
    if (d > 7 && d < best && city.props.drawn.get(p)?.set.shown(city.props.drawn.get(p)!.k)) {
      best = d;
      car = p;
    }
  }
  if (!car) return;
  alarmRest = 25;
  ALARM.value.set(car.x, car.z, 5);
  audio.alarm(Math.hypot(car.x - camera.position.x, car.y - camera.position.y, car.z - camera.position.z));
}

// --- game events
player.onMessage = (t) => hud.flash(t);
player.onImpact = (speed) => {
  cam.shake(speed);
  audio.impact(speed);
  // a hard landing sends people running (and flattens anyone right there)
  if (speed > 14) people.scare(player.pos, 10 + speed * 0.6, speed > 30 ? 3 : 0);
};
// boots on the ground: dust kicked up all round, more the harder he comes down
player.onLand = (impact) => {
  if (impact < 3 || world.isWater(player.pos.x, player.pos.z)) return;
  const k = Math.min(1, impact / 22);
  const n = 4 + Math.round(k * 14);
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + Math.random() * 0.4;
    _center.set(player.pos.x + Math.sin(a) * 0.35, player.pos.y + 0.08, player.pos.z + Math.cos(a) * 0.35);
    _v.set(Math.sin(a) * (2 + k * 5) + player.vel.x * 0.4, 0.5 + k, Math.cos(a) * (2 + k * 5) + player.vel.z * 0.4);
    dust.emit(_center, _v, 1, 1, 0.5 + k * 0.3, 1.1 + k * 0.6);
  }
};
// --- suit damage: hits land on the parts that led into them, in layers
/** cars, lights and the like: metal, so no concrete chunks or cracked walls */
const metalAt = (box: number) => box <= -2 || world.propBox.has(box) || world.lampBox.has(box) || world.signBox.has(box);
player.onHit = (vel, speed, brokeThrough) => {
  suitDamage.hit(vel, speed, player);
  // a hard crash leaves a crater (cracked, scorched) in whatever it hit
  if (!brokeThrough && speed > 30 && vel.lengthSq() > 1) {
    _center.set(player.pos.x, player.pos.y + BODY_CENTER, player.pos.z);
    _d.copy(vel).normalize();
    if (world.raycast(_center.addScaledVector(_d, -1.5), _d, 6, _hit) && !metalAt(_hit.box)) {
      craters.place(_hit.point, _hit.normal, Math.min(9, 1.5 + speed / 18));
      debris.burst(_hit.point, _hit.normal, Math.min(24, Math.round(speed / 5)), 6 + speed * 0.12);
      dust.emit(_hit.point, _v.copy(_hit.normal).multiplyScalar(4), Math.min(30, Math.round(speed / 3)), 9, 1.0, 2.6);
    }
  }
};
// --- real impacts: metal, glass, sparks and noise for whatever was smashed
const GLASS_BIT = new THREE.Color(0xbfe0ee);
const STEEL = new THREE.Color(0x4a4d58);
const WOOD = new THREE.Color(0x6a4a32);
const SIGN_BITS = [0xff8a3d, 0x4a4660, 0x7fd0d8, 0xff5a8a, 0xffd27a].map((h) => new THREE.Color(h));
wreckage.onSmash = ({ at, dir, force, kind, color, pieces, fresh }) => {
  const d = at.distanceTo(camera.position);
  const k = Math.min(1, force / 80);
  const back = _d.copy(dir).multiplyScalar(-0.35).setY(0.5);
  reaches(d, () => cam.shake((8 + force * 0.7) / (1 + d / 25)));
  streaks.emit(at, _v.copy(dir).multiplyScalar(6 + force * 0.12).setY(4), 25 + Math.round(k * 130), 16 + force * 0.4, 0.25, 1.0);
  if (kind === TANK) {
    // a barrel full of water bursts; later it's just wood hitting the ground
    shards.burst(at, dir, 12 + Math.round(k * 26), 6 + force * 0.16, WOOD, false, 0.6);
    dust.emit(at, _v.copy(dir).multiplyScalar(3), 8, 7, 0.7, 1.6);
    if (!fresh) return audio.poleHit(k * 0.6, d);
    audio.splash(d);
    for (let i = 0; i < 7; i++) {
      _center.set(at.x + (Math.random() - 0.5) * 3, at.y + (Math.random() - 0.4) * 2.4, at.z + (Math.random() - 0.5) * 3);
      spray.emit(_center, _v.copy(dir).multiplyScalar(5 + Math.random() * 6).setY(1 + Math.random() * 5), 34, 8, 0.9, 2.2);
    }
    return;
  }
  if (kind >= BILL) {
    // a lit sign: glass tubes, sparks and a dying flash
    audio.poleHit(k + 0.1, d);
    if (fresh) audio.glassShatter(0.15 + k * 0.3, d);
    shards.burst(at, dir, 10 + Math.round(k * 34), 6 + force * 0.16, SIGN_BITS[kind % SIGN_BITS.length], false, 0.7);
    shards.burst(at, dir, 10 + Math.round(k * 24), 5 + force * 0.12, GLASS_BIT, true, 0.8);
    if (fresh) {
      flashes.trigger(at, 0.45);
      streaks.emit(at, _v.set(0, 3, 0), 60, 14, 0.3, 1.1);
      if (d < 60) audio.spark();
    }
    return;
  }
  if (kind >= SIGNAL) {
    audio.poleHit(k + 0.2, d);
    shards.burst(at, dir, 5 + Math.round(k * 14), 6 + force * 0.18, STEEL, false, 0.25);
    if (force > 14) shards.burst(at, dir, 14, 5 + force * 0.1, GLASS_BIT, true, 0.3);
    return;
  }
  reaches(d, () => audio.carCrash(k, d));
  if (force > 9) {
    audio.glassShatter(0.12 + k * 0.4, d);
    shards.burst(_center.copy(at).setY(Math.max(at.y, 1)), back, 20 + Math.round(k * 90), 4 + force * 0.12, GLASS_BIT, true, 0.9);
  }
  shards.burst(at, dir, Math.round(k * 46), 5 + force * 0.2, color, false, 0.7);
  shards.burst(at, dir, Math.round(k * 24), 5 + force * 0.2, STEEL, false, 0.7);
  dust.emit(at, _v.copy(dir).multiplyScalar(3), 4 + Math.round(k * 16), 8, 0.7, 1.8);
  people.scare(at, 18 + force * 0.5, force > 40 ? 3.5 : 0);
  // torn right open: the fuel goes up
  if (force > 55 && pieces > 5) {
    fireballs?.blast(_center.copy(at).setY(at.y + 0.4), _v.set(dir.x * 0.4, 1, dir.z * 0.4).normalize(), 0.55 + k * 0.45);
    flashes.trigger(at, 0.9);
    reaches(d, () => audio.blastHit(0.9, d));
    wave(at, 0.8);
    for (let i = 0; i < 14; i++) smoke.emit(at, _v.set(0, 5, 0), 1, 7, 1.6, 3.4);
  }
};
wreckage.onKnock = (speed, at, mass) => {
  audio.clank(speed, mass, at.distanceTo(camera.position));
  if (speed > 5 && mass > 12) streaks.emit(at, _v.set(0, 3, 0), Math.min(16, Math.round(speed)), 9, 0.12, 0.45);
  if (speed > 6 && mass > 200) {
    dust.emit(at, _v.set(0, 1.5, 0), 5, 6, 0.6, 1.4);
    cam.shake((speed * 1.2) / (1 + at.distanceTo(camera.position) / 12));
  }
};
wreckage.onGrind = (at, vel) => streaks.emit(at, _v.copy(vel).multiplyScalar(0.45).setY(2), 4, 6, 0.12, 0.45);
wreckage.onSmoke = (at) => smoke.emit(at, _v.set(0, 2.6, 0), 1, 1.4, 1.4, 3.0);
wreckage.onLiveWire = (at) => {
  streaks.emit(at, _v.set(0, 3.5, 0), 12, 9, 0.15, 0.55);
  if (at.distanceTo(camera.position) < 40) audio.spark();
};
wreckage.onSweep = (at, radius) => people.scare(at, 16, radius);
player.onRespawn = () => suitDamage.repairAll();
suitDamage.onSpark = (at, n) => {
  sparks.emit(at, _v.set(0, 2.5, 0), n, 10, 0.15, 0.55);
  audio.spark();
};
suitDamage.onSmoke = (at, vel) => dust.emit(at, vel, 1, 1.2, 0.7, 1.5);
/** plates coming off, yours or a drone's */
function platesOff(at: THREE.Vector3, dir: THREE.Vector3, plates: number) {
  audio.armorBreak();
  streaks.emit(at, _v.copy(dir).multiplyScalar(7).setY(4), 14 + Math.min(60, plates * 5), 13, 0.2, 0.7);
  shards.burst(at, dir, Math.min(26, 4 + plates * 2), 9, STEEL, false, 0.25);
}
let platesSaid = 0;
suitDamage.onBreak = (at, dir, plates) => {
  platesOff(at, dir, plates);
  if (plates < 3 || performance.now() - platesSaid < 4000) return;
  platesSaid = performance.now();
  hud.flash('Armor breaking up');
};
visual.suit.onKnock = (speed, at, mass) => audio.clank(speed, mass * 5, at.distanceTo(camera.position));
player.onSonicBoom = () => {
  cam.shake(70);
  cam.kick(12);
  hud.flash('SONIC BOOM');
  _center.set(player.pos.x, player.pos.y + BODY_CENTER, player.pos.z);
  shockwaves.trigger(_center, _v.copy(player.vel).normalize(), 48, 0.8);
  audio.sonicBoom();
  wave(_center, 2.2);
  // the boom blows out windows all around, if there are buildings close by
  if (glass.blast(_center, CONFIG.flight.boomShatterRadius, _v, CONFIG.flight.boomShatterNear) > 0) {
    hud.flash('SONIC BOOM - GLASS SHATTERED');
  }
  // people below run for it; the ones right under it are knocked flat
  people.scare(_center, 120, 14);
};
glass.onShatter = (amount, at) => {
  audio.glassShatter(amount, at.distanceTo(camera.position));
  cam.shake(6 + amount * 14);
};
// a puff of pulverised glass out of blown windows, and the tinkle of shards landing
glass.onPane = (at, nx, nz) => dust.emit(at, _d.set(nx * 4, 0.5, nz * 4), 3, 3, 0.8, 2.0);
glass.onLand = (count, at) => audio.glassTinkle(count, at.distanceTo(camera.position));
/** rows of pixels the scene is rendered at */
const viewRows = () => pixels.height;
glass.setViewport(viewRows(), camera.fov);
player.onIgnite = () => {
  visual.ignite();
  audio.ignite();
  cam.shake(8);
};
player.onRepulsor = (shot) => {
  // beam from the actual palm on the model
  visual.muzzle(REPULSOR, shot.hand, shot.end, _p);
  fight.guns.rays.blast(_p, shot.end, shot.power, BEAM_MINE, player.vel);
  if (fireballs) {
    _d.subVectors(shot.end, _p).normalize();
    fireballs.muzzle(_p, _d, shot.power, player.vel);
    shockwaves.trigger(_p, _d, 0.8 + shot.power * 1.6, 0.22);
  }
  audio.repulsor(shot.power);
  visor.shot(shot.hand);
  cam.shake(6 + shot.power * 14);
  shotHits(shot);
  fight.shotLands(shot, fight.hero);
};
/** where a repulsor shot ends, whoever fired it */
function shotHits(shot: RepulsorShot) {
  if (!shot.normal) return;
  const metal = metalAt(shot.box);
  flashes.trigger(shot.end, shot.power);
  if (fireballs) {
    fireballs.blast(_v.copy(shot.end).addScaledVector(shot.normal, 0.4), shot.normal, shot.power);
    if (!metal) craters.place(shot.end, shot.normal, 1.6 + shot.power * 3.4);
  }
  shockwaves.trigger(_v.copy(shot.end).addScaledVector(shot.normal, 0.1), shot.normal, 4 + shot.power * 10, 0.4);
  // sparks fly off the surface, chunks get knocked loose, dust puffs out
  wreckage.blast(shot.end, shot.origin, shot.power);
  for (let i = 0; i < 2; i++) {
    sparks.emit(shot.end, _d.copy(shot.normal).multiplyScalar(10 + shot.power * 10), 12 + shot.power * 30, 26, 0.3, 0.9);
  }
  if (!metal) debris.burst(shot.end, shot.normal, Math.round(3 + shot.power * 12), 8 + shot.power * 10);
  dust.emit(shot.end, _d.copy(shot.normal).multiplyScalar(3), 6 + shot.power * 14, 8, 1.0, 2.2);
  const d = camera.position.distanceTo(shot.end);
  const { power } = shot;
  reaches(d, () => audio.blastHit(power, d));
  if (power > 0.3) wave(shot.end, power * 0.4);
  if (shot.box === -3) audio.armorHit(shot.power, camera.position.distanceTo(shot.end));
  people.scare(shot.end, 25 + shot.power * 25, 2 + shot.power * 4);
}

// --- the fight
fight.onShot = (shot, by) => {
  by.visual.muzzle(REPULSOR, shot.hand, shot.end, _p);
  fight.guns.rays.blast(_p, shot.end, shot.power, THEIRS, by.player.vel);
  fireballs?.muzzle(_p, _d.subVectors(shot.end, _p).normalize(), shot.power, by.player.vel);
  audio.shotAt(shot.power, _p.distanceTo(camera.position));
  shotHits(shot);
};
fight.onLaunch = (at, dir, by) => {
  const size = SPECS[by.weapons.firing].size;
  audio.rocketLaunch(at.distanceTo(camera.position), size);
  // the back-blast (eight small ones together must not hide the street)
  const small = Math.min(1, size * size * size);
  dust.emit(at, _v.copy(dir).multiplyScalar(-7).addScaledVector(by.player.vel, 0.6), Math.round(7 * small), 3, 0.4, 0.9);
  fireballs?.muzzle(at, dir, 0.4 * small, by.player.vel);
  if (by.hero) cam.shake(9 * size);
};
fight.rockets.onIgnite = (r) => fireballs?.muzzle(r.pos, _d.copy(r.dir).negate(), 0.8 * Math.min(1, SPECS[r.kind].size ** 3));
fight.onFlares = (at) => audio.flares(at.distanceTo(camera.position));
fight.hero.weapons.onLock = () => audio.lockTone();
fight.onRocket = (kind) => {
  audio.pick();
  hud.flash(`${ROCKETS[kind][0] + ROCKETS[kind].slice(1).toLowerCase()} rockets`);
};
fight.rockets.onOpen = (at) => {
  const d = at.distanceTo(camera.position);
  audio.flares(d);
  flashes.trigger(at, 0.35);
  fireballs?.blast(at, _d.set(0, 1, 0), 0.15);
  streaks.emit(at, _v.set(0, 2, 0), 26, 22, 0.15, 0.5);
};
fight.onBlast = (at, n, _by, box, power) => {
  const d = at.distanceTo(camera.position);
  reaches(d, () => {
    audio.rocketBlast(d, power);
    cam.shake((46 * power) / (1 + d / 22));
  });
  wave(at, power);
  flashes.trigger(at, Math.min(1.6, power));
  const big = Math.sqrt(power);
  fireballs?.blast(_center.copy(at).addScaledVector(n, 0.5), n, power);
  // (a swarm's rings would only get in each other's way)
  if (power > 0.5) shockwaves.trigger(at, n, 15 * power, 0.45 * big);
  streaks.emit(at, _v.copy(n).multiplyScalar(9).setY(6), Math.round(90 * power), 27 * big, 0.25, 1.0);
  for (let i = 0; i < Math.round(9 * power); i++) smoke.emit(at, _v.copy(n).multiplyScalar(3).setY(4), 1, 7 * big, 1.4, 2.8 * big);
  if (box === -9 || box === -3) return; // in the air
  _p.copy(at).addScaledVector(n, 1.5);
  wreckage.blast(at, _p, power);
  if (!metalAt(box)) {
    craters.place(at, n, 6.5 * big);
    debris.burst(at, n, Math.round(18 * power), 17 * big);
    dust.emit(at, _v.copy(n).multiplyScalar(4), Math.round(22 * power), 9, 1.0, 2.4 * big);
  }
  // windows close by
  if (Math.abs(n.y) < 0.5) glass.blast(_p, 11 * power, _d.copy(n).negate(), 4 * big);
  people.scare(at, 55 * big, 7 * power);
};
fight.onHurt = (force) => cam.shake(force < 0.2 ? 3 + force * 25 : 20 + force * 40);
fight.onPick = (kind) => {
  audio.pick();
  hud.flash(ARMS[kind][0] + ARMS[kind].slice(1).toLowerCase());
};
shards.onShell = (at) => audio.shell(at.distanceTo(camera.position));
fight.guns.onEmpty = (_kind, by) => by.hero && audio.hiss();
fight.guns.onFire = (kind, by, at, dir) => {
  const far = at.distanceTo(camera.position);
  if (kind === CANNON) {
    audio.round(far);
    if (by.hero) cam.shake(2.2);
    // flame out of the barrels, a breath of smoke, and the empty case thrown out to the side
    const rays = fight.guns.rays;
    rays.flash(at, dir, 0.42 + Math.random() * 0.25, FLAME, by.player.vel);
    rays.flash(at, dir, 0.22, FLAME, by.player.vel, 1.6);
    glows.flash(at, 2, 1, 0.35, 8, 0.06);
    if (far > 40) return;
    const v = by.player.vel;
    fireballs?.puff(at, v.x + dir.x * 4, v.y + dir.y * 4 + 0.5, v.z + dir.z * 4, 0.02, 0.4, 0.3, 0.1);
    _d.set(-dir.z, 0, dir.x).multiplyScalar(by.arms.hand * (2 + Math.random())).addScaledVector(v, 0.95);
    _d.y += 1.6 + Math.random();
    shards.shell(_p.copy(at).addScaledVector(dir, -0.4), _d);
  } else if (kind === BEAM) {
    audio.beam(far, by.arms.energy);
    if (by.hero) cam.shake(1.5);
  } else audio.toss(far);
};
let chips = 0;
fight.onStrike = (kind, _by, at, n, box) => {
  const metal = metalAt(box);
  const far = at.distanceTo(camera.position);
  _v.copy(n).multiplyScalar(5).setY(n.y * 5 + 2);
  if (kind === CANNON) {
    streaks.emit(at, _v, 7, 11, 0.1, 0.35);
    if (box === -3) audio.armorHit(0.15, far);
    else if (!metal) {
      dust.emit(at, _v.copy(n).multiplyScalar(2.5), 2, 2.5, 0.4, 1.0);
      if (chips++ % 3 === 0) scorches.place(at, n, 0.7);
      if (chips % 2 === 0) debris.burst(at, n, 1, 6);
      // a burst through a window breaks it
      if (chips % 4 === 0 && Math.abs(n.y) < 0.5) glass.blast(_p.copy(at).addScaledVector(n, 0.5), 2.2, _d.copy(n).negate(), 1);
    }
    if (chips % 3 === 0) wreckage.blast(at, _p.copy(at).addScaledVector(n, 2), 0.22);
    people.scare(at, 25, 3);
    return;
  }
  // the beam: a white-hot spot, molten spray, a burnt line across the wall
  streaks.emit(at, _v, 5, 9, 0.15, 0.5);
  if (chips++ % 2 === 0) fireballs?.muzzle(at, n, 0.15);
  if (!metal && chips % 2 === 0) scorches.place(at, n, 0.95);
  if (chips % 3 === 0) smoke.emit(at, _v.copy(n).multiplyScalar(1.5).setY(1.5), 1, 1, 0.6, 1.4);
  if (chips % 4 === 0) {
    wreckage.blast(at, _p.copy(at).addScaledVector(n, 2), 0.35);
    people.scare(at, 25, 3);
    if (!metal && Math.abs(n.y) < 0.5) glass.blast(_p.copy(at).addScaledVector(n, 0.5), 2, _d.copy(n).negate(), 1);
  }
};
fight.guns.onBounce = (at, speed) => audio.clank(Math.min(12, speed), 3, at.distanceTo(camera.position));
fight.onShock = (at) => {
  const d = at.distanceTo(camera.position);
  reaches(d, () => {
    audio.shock(d);
    cam.shake(30 / (1 + d / 20));
  });
  wave(at, 0.7);
  flashes.trigger(at, 0.8, true);
  shockwaves.trigger(at, _d.set(0, 1, 0), CONFIG.arms.shock.radius, 0.45);
  streaks.emit(at, _v.set(0, 3, 0), 70, 34, 0.2, 0.7);
  people.scare(at, 45, 5);
};
fight.onRam = (at, speed, you) => {
  const far = you ? 0 : at.distanceTo(camera.position);
  audio.armorHit(Math.min(1, speed / 60), far);
  if (you) {
    cam.shake(speed);
    audio.impact(speed);
  }
  streaks.emit(at, _v.set(0, 4, 0), 30 + Math.min(80, Math.round(speed)), 12 + speed * 0.15, 0.2, 0.8);
};
fight.onDestroyed = (d, at, left, by) => {
  const far = at.distanceTo(camera.position);
  hud.flash(!by ? `${d.name} crashed` : by.hero ? `${d.name} destroyed` : `${by.name} destroyed ${d.name}`);
  reaches(far, () => {
    audio.rocketBlast(far * 0.6);
    audio.carCrash(0.7, far);
    cam.shake(40 / (1 + far / 30));
  });
  wave(at, 0.8);
  flashes.trigger(at, 1);
  fireballs?.blast(at, _d.set(0, 1, 0), 0.85);
  shockwaves.trigger(at, _d.set(0, 1, 0), 11, 0.4);
  streaks.emit(at, _v.copy(d.player.vel).multiplyScalar(0.6).setY(d.player.vel.y * 0.6 + 6), 150, 24, 0.3, 1.2);
  shards.burst(at, _d.set(0, 0.5, 0), 40, 14, STEEL, false, 0.6);
  if (left === 0) setTimeout(() => hud.flash('All drones down. More on the way'), 1700);
};
// --- your own hands
moves.say = (text) => hud.flash(text);
moves.onGrab = (at, heavy) => {
  audio.clank(heavy ? 14 : 8, heavy ? 900 : 120, 0);
  if (!heavy) return;
  cam.shake(8);
  dust.emit(at, _v.set(0, 2, 0), 10, 6, 0.6, 1.4);
  people.scare(at, 25);
};
moves.onThrow = (at, dir) => {
  audio.whoosh(1);
  cam.shake(12);
  cam.kick(5);
  streaks.emit(at, _v.copy(dir).multiplyScalar(14), 16, 6, 0.15, 0.4);
};
moves.onCrash = (at, car) => {
  const d = at.distanceTo(camera.position);
  reaches(d, () => {
    if (car) audio.rocketBlast(d);
    audio.carCrash(car ? 1 : 0.5, d);
    cam.shake((car ? 45 : 25) / (1 + d / 25));
  });
  wave(at, car ? 1 : 0.4);
  flashes.trigger(at, car ? 1 : 0.6);
  if (car) fireballs?.blast(at, _d.set(0, 1, 0), 0.9);
  shockwaves.trigger(at, _d.set(0, 1, 0), car ? 12 : 7, 0.4);
  streaks.emit(at, _v.set(0, 5, 0), car ? 110 : 60, 22, 0.25, 1.0);
};
moves.onDive = () => {
  audio.whoosh(0.8);
  cam.kick(9);
  visual.ignite();
};
moves.onSlam = (at, power) => {
  _p.copy(at).setY(at.y + 0.1);
  _d.set(0, 1, 0);
  audio.slam(power);
  audio.sonicBoom();
  cam.shake(45 + power * 40);
  cam.kick(8);
  const R = CONFIG.moves.slam.radius * (0.6 + 0.4 * power);
  // two rings: the fast white one, and the wall of dust running after it
  shockwaves.trigger(_p, _d, R, 0.55);
  shockwaves.trigger(_p, _d, R * 0.55, 0.4);
  if (world.isWater(at.x, at.z) && at.y < 0.5) {
    for (let i = 0; i < 10; i++) spray.emit(_p, _v.set((Math.random() - 0.5) * 8, 12 + Math.random() * 10, (Math.random() - 0.5) * 8), 30, 8, 1.0, 2.4);
    city.ocean.addWake(at.x, at.z, 14, 1);
    return;
  }
  wave(_p, 0.9 + power * 0.6);
  flashes.trigger(_p, 0.8);
  craters.place(at, _d, 7 + power * 6);
  debris.burst(_p, _d, 24, 16 + power * 6);
  for (let i = 0; i < 28; i++) {
    const a = (i / 28) * Math.PI * 2;
    _center.set(at.x + Math.sin(a) * 2, at.y + 0.3, at.z + Math.cos(a) * 2);
    dust.emit(_center, _v.set(Math.sin(a) * 19 * power, 2.2, Math.cos(a) * 19 * power), 4, 3.5, 0.9, 2.2);
  }
  streaks.emit(_p, _v.set(0, 8, 0), 70, 20, 0.2, 0.8);
  // windows all round, and everyone on the pavement
  glass.blast(_center.set(at.x, at.y + 3, at.z), R * 0.8, undefined, R * 0.6);
  people.scare(at, 70, R * 0.75);
};
fight.onGone = (at) => {
  for (let i = 0; i < 8; i++) smoke.emit(at, _v.set(0, 2, 0), 1, 2.4, 1.2, 2.4);
};
// a wreck comes down like the lump of metal it is
fight.onWreck = (d, vel, speed) => {
  const far = d.player.pos.distanceTo(camera.position);
  _center.set(d.player.pos.x, d.player.pos.y + BODY_CENTER, d.player.pos.z);
  reaches(far, () => {
    audio.carCrash(Math.min(1, speed / 60), far);
    cam.shake((speed * 0.6) / (1 + far / 18));
  });
  if (!world.raycast(_center, _d.copy(vel).normalize(), 5, _hit)) return;
  streaks.emit(_hit.point, _v.copy(_hit.normal).multiplyScalar(6), 24 + Math.min(70, Math.round(speed)), 13, 0.2, 0.8);
  wave(_hit.point, 0.35);
  if (metalAt(_hit.box) || _hit.water) return;
  craters.place(_hit.point, _hit.normal, Math.min(6, 1.6 + speed / 14));
  debris.burst(_hit.point, _hit.normal, Math.min(14, Math.round(speed / 5)), 9);
  dust.emit(_hit.point, _v.copy(_hit.normal).multiplyScalar(3), Math.min(26, 8 + Math.round(speed / 3)), 8, 0.9, 2.3);
};
for (const d of fight.drones) {
  d.damage.onSpark = (at, n) => streaks.emit(at, _v.set(0, 2.5, 0), n, 9, 0.12, 0.5);
  d.damage.onSmoke = (at, vel) => dust.emit(at, vel, 1, 1.2, 0.7, 1.5);
  d.damage.onBreak = platesOff;
  d.visual.suit.onKnock = visual.suit.onKnock;
  d.player.onIgnite = () => d.visual.ignite();
}

function applySize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  pixels.resize(renderer, camera, scene);
  glass.setViewport(viewRows(), camera.fov);
}
window.addEventListener('resize', applySize);

// adaptive quality: lowers render resolution when frames run slow, and raises it again
// when there's headroom (big pixels render so few that they don't need it)
applySize();
const quality = SMOOTH
  ? new AdaptiveQuality((q) => {
      renderer.setPixelRatio(BASE_RATIO * q.scale);
      applySize();
      if (hud.showDebug) hud.flash(`Quality ${q.name}`);
    }, PHONE ? 42 : 55)
  : null;
window.addEventListener('keydown', (e) => {
  if (e.code === 'F1' || e.code === 'Backquote') hud.showDebug = !hud.showDebug;
  if (e.code === 'F3') {
    e.preventDefault();
    cyclePixels();
  }
  if (e.code === 'KeyH' && !e.repeat) hud.flash(visor.toggle() ? 'Suit display on' : 'Suit display off');
  if (e.code === 'KeyV' && !e.repeat) helmetView = !helmetView;
  if (e.code === 'KeyB' && !e.repeat && !paused) hud.flash(fight.toggle() ? `Drones on (${level().name.toLowerCase()})` : 'Drones off');
  if (e.code === 'KeyM') hud.flash(audio.toggleMute() ? 'Sound off' : 'Sound on');
});

// --- game loop: fixed-step physics, interpolated rendering
const STEP = 1 / CONFIG.physicsHz;
let acc = 0;
let last = performance.now();
const renderPos = new THREE.Vector3();
let wasBoosting = false;
const _air = { wash: WASH.value, hero: renderPos, vel: player.vel };
let venting = false;

function frame(now: number) {
  requestAnimationFrame(frame);
  quality?.update((now - last) / 1000);
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;

  if (!paused) {
    acc += dt;
    let steps = 0;
    while (acc >= STEP && steps < 10) {
      player.prevPos.copy(player.pos);
      moves.step(STEP, input, cam);
      player.step(STEP, input, cam);
      if (fight.step(STEP, input, cam).empty) audio.dryClick();
      moves.late(STEP);
      input.clearEdges();
      acc -= STEP;
      steps++;
    }
    if (steps === 10) acc = 0;
  }
  renderPos.lerpVectors(player.prevPos, player.pos, paused ? 1 : acc / STEP);
  const fdt = paused ? 0 : dt; // effects freeze while paused
  const speed = player.speed;

  // camera: wind buffeting when falling / boosting / stalling, a punch when boost kicks in
  const buffet = player.state === 'freefall' || player.boosting ? Math.min(1, speed / 90) : 0;
  cam.rumble += (Math.max(buffet, player.stalling ? 0.9 : 0) - cam.rumble) * Math.min(1, dt * 3);
  if (player.boosting && !wasBoosting) {
    cam.kick(6);
    cam.shake(10);
  }
  wasBoosting = player.boosting;
  cam.aiming = input.isDown('Mouse2') || (player.charging && player.charge > 0.15);

  const [mx, my] = input.consumeMouse();
  // the camera leans a little with the hero's bank in fast turns
  cam.roll = player.state === 'flight' ? -player.bank * 0.28 * THREE.MathUtils.smoothstep(speed, 30, 70) : 0;
  // in the garage the camera slowly circles the suit
  // through the helmet: not while the suit is limp or on show in the garage
  cam.firstPerson = helmetView && player.state !== 'ragdoll' && !garage.open;
  // a drone within reach keeps the view narrow; holding fire swings it after the one you mean
  cam.fighting = fight.drones.some((d) => d.alive && d.player.pos.distanceToSquared(player.pos) < 350 * 350);
  if (!paused && fight.hero.arms.kind !== SHOCK && input.isDown('Mouse0') && player.state !== 'ragdoll') {
    const meant = fight.meant(cam);
    const own = Math.min(1, Math.hypot(mx, my) / 60); // your own hand comes first
    if (meant) cam.pullTo(meant.at, (1 - Math.exp(-CONFIG.repulsor.assistPull * dt)) * (1 - own));
  }
  cam.update(dt, mx + (garage.open ? 70 * dt : 0), my, renderPos, speed);
  if (!paused) moves.frame(fdt, renderPos, cam);
  visual.update(fdt, player, renderPos, cam.forward);
  if (player.state !== 'ragdoll') visual.root.visible = !cam.firstPerson;
  visual.suit.hidden = cam.firstPerson;
  if (!paused) suitDamage.update(fdt, player);
  if (!paused) fightFrame(fdt);
  damagePanel.update(dt, suitDamage, !paused && !garage.open && !visor.on);
  const seen = { player, damage: suitDamage, camera, yaw: cam.yaw, combat: fight, view: cam, alpha: acc / STEP };
  if (paused && idle === 40) visor.prime(seen);
  else visor.update(dt, seen, !paused && !garage.open);

  // air brakes open at speed: vapor streams off their edges
  if (!paused && player.airbrake > 0.3 && speed > 35) {
    const n = visual.airbrakePoints(_abPts);
    const k = Math.min(1, (speed - 35) / 50) * player.airbrake;
    for (let i = 0; i < n; i++) {
      if (Math.random() > k * 0.9) continue;
      spentGas.emit(_abPts[i], _v.copy(player.vel).multiplyScalar(0.8), 1, 1.0, 0.25, 0.6, 0.08, 0.7, player.vel, fdt);
    }
  }

  // after a hard run the back opens and lets the heat out
  if (!paused && visual.venting > 0) {
    if (!venting) audio.vent();
    _v.set(0, 0, -1).applyQuaternion(visual.root.quaternion).multiplyScalar(2.6).addScaledVector(player.vel, 0.9);
    for (let i = 0; i < 2; i++) {
      if (Math.random() < visual.venting) spentGas.emit(visual.vent(i, _p), _v, 1, 0.8, 0.35, 0.8, 0.07, 0.62, player.vel, fdt);
    }
  }
  venting = visual.venting > 0;

  // thruster exhaust from each active nozzle (hands and boots)
  const flame = visual.flame;
  for (const n of visual.nozzles) {
    if (!n.active || paused) continue;
    n.anchor.getWorldPosition(_p);
    n.anchor.getWorldQuaternion(_q);
    _d.set(0, -1, 0).applyQuaternion(_q);
    // hot exhaust mostly rides along with you and dies quickly, so jets stay short at any speed
    const count = Math.floor(flame * 1.4 + Math.random() * 1.8);
    _v.copy(_d).multiplyScalar(8 + flame * 3).addScaledVector(player.vel, 0.92);
    const life = 0.24 / (1 + speed / 35);
    _p.addScaledVector(_d, 0.08);
    exhaust.emit(_p, _v, count, 1.4, life * 0.6, life, 0.07, 0.42, player.vel, fdt);
    // spent gas: leaves the jet's tip slower than you, so it hangs behind as a trail,
    // swells, slows down, rises a little and thins out
    if (Math.random() < (0.45 + flame * 0.15) / (1 + speed / 60)) {
      _p.addScaledVector(_d, 0.35 + flame * 0.1);
      _v.copy(_d).multiplyScalar(4 + flame * 2).addScaledVector(player.vel, 0.55);
      spentGas.emit(_p, _v, 1, 1.2, 0.9, 1.8, 0.18, 1.3 + flame * 0.3, player.vel, fdt);
    }
  }

  // thruster downwash: the jets push on whatever is below you
  WASH.value.w = 0;
  if (player.powered && !paused && player.state !== 'ragdoll') {
    _p.set(renderPos.x, renderPos.y + 0.2, renderPos.z);
    const below = world.raycast(_p, DOWN, 28, _hit);
    if (below) {
      // strongest hovering low (the jets point down), weaker in fast flight
      const facing = player.state === 'flight' ? 0.35 + 0.65 * player.brakeBlend : 1;
      const ws = Math.max(0, 1 - _hit.dist / 24) * Math.min(1, player.thrust / 1.2) * facing;
      washTimer -= dt;
      wakeTimer -= dt;
      ringTimer -= dt;
      if (_hit.water) {
        city.ocean.setWash(_hit.point.x, _hit.point.z, ws, 5 + _hit.dist * 0.6);
        // wake: rings spread at a third of your speed, which draws the classic ~19.5 deg V
        const hs = Math.hypot(player.vel.x, player.vel.z);
        if (_hit.dist < 14 && hs > 10 && wakeTimer <= 0) {
          wakeTimer = 0.1;
          city.ocean.addWake(_hit.point.x, _hit.point.z, hs * 0.33, (1 - _hit.dist / 14) * Math.min(1, hs / 25));
        } else if (_hit.dist < 10 && hs <= 10 && ws > 0.2 && wakeTimer <= 0) {
          wakeTimer = 0.45; // hovering: ripple rings spreading out from under you
          city.ocean.addWake(_hit.point.x, _hit.point.z, 4.5, ws * 0.6);
        }
      } else if (ws > 0.05) {
        // trees bend away, people get pushed back (and knocked over right underneath)
        WASH.value.set(_hit.point.x, _hit.point.y, _hit.point.z, ws);
        if (washTimer <= 0 && ws > 0.3) {
          washTimer = 0.3;
          people.scare(_hit.point, 5 + 12 * ws, ws > 0.75 && _hit.dist < 5 ? 2.2 : 0);
        }
      }
      if (ws > 0.25 && ringTimer <= 0) {
        ringTimer = 0.35 - ws * 0.15;
        washRings.spawn(_hit.point, ws, _hit.water);
      }
    }
    // dust (or spray) blown off the ground right below
    if (below && _hit.dist < 12) {
      const k = (1 - _hit.dist / 12) * Math.min(2, player.thrust);
      const count = Math.floor(k * 3 + Math.random());
      for (let i = 0; i < count; i++) {
        const a = Math.random() * Math.PI * 2;
        const r = 0.5 + Math.random();
        _v.set(_hit.point.x + Math.cos(a) * r, _hit.point.y + 0.2, _hit.point.z + Math.sin(a) * r);
        _d.set(Math.cos(a), 0.15, Math.sin(a)).multiplyScalar(8 + Math.random() * 8 * k);
        if (_hit.water) {
          // over the sea the jets blow up a ring of spray instead of dust
          _d.y += 3 + Math.random() * 5 * k;
          spray.emit(_v, _d, 2, 3, 0.7, 1.5);
        } else {
          dust.emit(_v, _d, 1, 2, 0.8, 1.6);
        }
      }
      // skimming low and fast over the water kicks up a rooster tail behind you
      if (_hit.water && speed > 20 && _hit.dist < 8) {
        const s = (1 - _hit.dist / 8) * Math.min(1, (speed - 20) / 40);
        const n = Math.floor(s * 6 + Math.random());
        for (let i = 0; i < n; i++) {
          _v.set(_hit.point.x + (Math.random() - 0.5) * 2, _hit.point.y + 0.1, _hit.point.z + (Math.random() - 0.5) * 2);
          _d.set(player.vel.x * 0.25 + (Math.random() - 0.5) * 6, 6 + Math.random() * 10 * s, player.vel.z * 0.25 + (Math.random() - 0.5) * 6);
          spray.emit(_v, _d, 1, 2, 0.9, 1.8, player.vel);
        }
      }
    }
  }

  // contrails: vapor trails from hands and boots at speed
  const trailStrength = THREE.MathUtils.smoothstep(speed, 40, 100) * (player.powered ? 1 : 0.5);
  visual.nozzles.forEach((n, i) => {
    n.anchor.getWorldPosition(_p);
    // hard turns pull vapor off the hands, like wingtip vortices
    const pull = n.hand !== 0 ? THREE.MathUtils.smoothstep(player.gLoad, 2.5, 5) * THREE.MathUtils.smoothstep(speed, 35, 60) : 0;
    contrails[i].feed(_p, Math.max(trailStrength * (n.hand === 0 ? 1 : 0.7), pull), speed);
    contrails[i].update(fdt, camera.position);
  });

  // vapor cone: strongest right around the sound barrier
  const sb = CONFIG.flight.soundBarrier;
  const x = (speed - sb * 0.97) / 12;
  _center.set(renderPos.x, renderPos.y + BODY_CENTER, renderPos.z);
  vapor.update(fdt, _center, player.vel, player.powered ? Math.exp(-x * x) : 0);

  if (!paused) {
    stepLate(fdt);
    stepBlasts(fdt);
    alarmRest -= fdt;
    _air.hero = renderPos;
    _air.vel = player.vel;
    litter.update(fdt, _air);
  }
  glass.update(fdt);
  if (!paused) people.update(fdt, player.pos, player.vel, camera.position);
  if (!paused) traffic.update(fdt, performance.now() / 1000, player.pos, people.people, camera.position);
  if (!paused) {
    wreckage.update(fdt, player.pos, player.vel, player.state === 'ragdoll', camera.position);
    scrapeAlong(fdt);
  }
  harbor.update(performance.now() / 1000);
  // (after everything that drives, sails or breaks)
  city.props.update(performance.now() / 1000, camera.position);
  dressing.update(camera.position);
  exhaust.update(fdt, camera, viewRows());
  spray.update(fdt);
  city.ocean.update(dt);
  spentGas.update(fdt, camera, viewRows());
  sparks.update(fdt);
  dust.update(fdt);
  smoke.update(fdt);
  shards.update(fdt);
  streaks.update(fdt);
  shockwaves.update(fdt);
  flashes.update(fdt);
  fireballs?.update(fdt);
  debris.update(fdt);
  washRings.update(fdt);
  craters.update(fdt);
  scorches.update(fdt);
  bridge.update(performance.now() / 1000);

  audio.update(dt, {
    speed: paused ? 0 : speed,
    thrust: player.thrust,
    powered: player.powered && !paused,
    boosting: player.boosting,
    stalling: player.stalling,
    charging: player.charging && !paused,
    charge: player.charge,
    airbrake: paused ? 0 : player.airbrake,
    scrape: paused ? 0 : player.scrape * Math.min(1, speed / 25),
    whirl: paused ? 0 : visual.handling.whirl,
  });

  sun.update(renderPos);

  if (hud.showDebug) {
    const r = renderer.info.render;
    hud.debugExtra = `${quality ? `quality ${LEVELS[quality.level].name} (render ${renderer.getPixelRatio().toFixed(2)}x)` : `${viewRows()} rows`}\ndraw calls ${r.calls} · ${(r.triangles / 1e6).toFixed(2)} M tris`;
  }
  renderer.info.reset(); // (after the line above has read the last frame's counts)
  hud.update(dt, player);
  if (!paused) touch?.update(dt, fight);
  skyDome.update(camera.position, performance.now() / 1000);
  // (not on the very first frame: three only knows how many lights there are after it, and
  // would build the shadows' shaders for none)
  shine();
  glows.update(fdt, camera.position);
  if (frames++ === 1) warmUp();
  place();
  // (a breath of it from fast flight on, more at the speed of sound)
  pixels.rush = paused ? 0 : THREE.MathUtils.smoothstep(speed, 70, 260);
  pixels.render(renderer, scene, camera);
  // behind the start menu: cut the cars and lights into their pieces, ready for the first crash
  if (paused && ++idle % 6 === 0) prepareNext();
}
/**
 * Works out where everything is that can be seen. (Left to itself three goes through every
 * object there is, five suits' worth of hidden joints included; the suits do their own.)
 */
function place() {
  for (const o of scene.children) if (o.visible && !o.userData.placed) o.updateMatrixWorld();
}
let frames = 0;
let idle = 0;
/** everything that burns throws its light around: jets, rocket motors, flares, burning wrecks */
function shine() {
  visual.shine(glows, 0.75, 1.15, 1.5);
  for (const d of fight.drones) {
    if (d.alive) d.visual.shine(glows, 1.5, 0.75, 0.4);
    else if (!d.visual.suit.gone && d.downTime < 4) glows.lamp(_center.copy(d.player.pos).setY(d.player.pos.y + BODY_CENTER), 1.7, 0.75, 0.25, 9);
  }
  for (const r of fight.rockets.live) if (r.speed > 0) glows.lamp(r.pos, 2.2, 1.1, 0.4, 11);
  for (const f of fight.flares.live) glows.lamp(f.pos, 1.8, 1.3, 0.75, 12);
}
/** Draws everything once, hidden effects too, so nothing has to be built in the middle of a crash. */
function warmUp() {
  const was: [THREE.Object3D, boolean, boolean][] = [];
  scene.traverse((o) => {
    if ((o as THREE.Light).isLight) return;
    was.push([o, o.visible, o.frustumCulled]);
    o.visible = true;
    o.frustumCulled = false;
  });
  scene.updateMatrixWorld();
  pixels.render(renderer, scene, camera);
  for (const [o, visible, culled] of was) {
    o.visible = visible;
    o.frustumCulled = culled;
  }
}
requestAnimationFrame(frame);

/** Drones, rockets and flares: drawing, exhaust and the beeps in your ear. */
let beep = 0;
function fightFrame(dt: number) {
  fight.frame(dt, acc / STEP, camera.position);
  fight.drones.forEach((d, i) => {
    const p = d.player;
    const near = p.pos.distanceTo(camera.position);
    if (d.alive && near < 260) {
      for (const n of d.visual.nozzles) {
        if (!n.active) continue;
        n.anchor.getWorldPosition(_p);
        _d.set(0, -1, 0).applyQuaternion(n.anchor.getWorldQuaternion(_q));
        _v.copy(_d).multiplyScalar(9).addScaledVector(p.vel, 0.92);
        exhaust.emit(_p.addScaledVector(_d, 0.08), _v, 1, 1.4, 0.1, 0.2, 0.07 * d.size, 0.42 * d.size, p.vel, dt);
      }
    }
    _p.set(p.pos.x, p.pos.y + BODY_CENTER - 0.4, p.pos.z);
    droneTrails[i].feed(_p, d.alive ? 0.25 + 0.75 * THREE.MathUtils.smoothstep(p.speed, 25, 90) : 0, p.speed);
    droneTrails[i].update(dt, camera.position);
    // a falling wreck burns
    if (!d.alive && !d.visual.suit.gone && Math.random() < dt * 26) {
      _p.y += 0.4;
      smoke.emit(_p, _v.copy(p.vel).multiplyScalar(0.25).setY(2.5), 1, 1.6, 0.9, 2.2);
      if (d.downTime < 4) fight.fire(_p);
    }
  });
  beep -= dt;
  if (beep > 0) return;
  const w = fight.hero.weapons;
  const chased = fight.incoming()[0];
  if (chased) {
    audio.rocketWarning();
    beep = THREE.MathUtils.clamp(chased.pos.distanceTo(player.pos) / 400, 0.17, 0.5);
  } else if (w.target && !w.locked) {
    audio.lockTick(w.lock);
    beep = 0.2 - w.lock * 0.12;
  }
}

/** Armour grinding along a wall, a roof or the road: a shower of sparks and a trail of dust. */
let grindLeft = 0;
function scrapeAlong(dt: number) {
  const s = player.scrape * Math.min(1, player.speed / 25);
  if (s < 0.05) return;
  const n = player.scrapeNormal;
  // the point on the surface the suit is rubbing against
  _center.set(player.pos.x, player.pos.y + (player.state === 'ragdoll' ? 0.6 : BODY_CENTER), player.pos.z);
  if (!world.raycast(_center, _d.copy(n).negate(), 1.7, _hit)) return;
  grindLeft += dt * (90 + s * 330);
  // (boots skidding over the road: a few sparks, mostly dust)
  const soles = player.state === 'grounded' || player.state === 'landing';
  const count = Math.min(24, Math.floor(grindLeft));
  grindLeft -= count;
  // thrown back off the wall, half carried along
  _v.copy(player.vel).multiplyScalar(0.5).addScaledVector(n, 5 + s * 6);
  if (soles) {
    if (Math.random() < 0.35) streaks.emit(_hit.point, _v, 1, 4, 0.1, 0.35, player.vel);
    if (Math.random() < 60 * dt) dust.emit(_hit.point, _v.copy(player.vel).multiplyScalar(0.35).setY(0.9), 2, 1.5, 0.45, 1.1);
    return;
  }
  streaks.emit(_hit.point, _v, count, 10 + s * 12, 0.2, 0.7, player.vel);
  if (Math.random() < s * 0.8) dust.emit(_hit.point, _v.copy(player.vel).multiplyScalar(0.15).addScaledVector(n, 2.5), 1, 3, 0.5, 1.2);
  cam.shake(3 + s * 6);
}

// Dev hooks so the game can be driven from the browser console / automated tests.
if (import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>).game = {
    player,
    cam,
    input,
    world,
    layout,
    scene,
    dressing,
    traffic,
    wreckage,
    litter,
    wave,
    people,
    visual,
    fight,
    moves,
    audio,
    renderer,
    sun,
    pixels,
    unpause() {
      paused = false;
      hud.setPaused(false);
    },
  };
}
