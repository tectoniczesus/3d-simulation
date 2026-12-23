import * as THREE from 'three';
import { CONFIG } from './config';
import { Input } from './core/Input';
import { buildCityCollision, buildCityMeshes, generateCity, makeSurfaceHeight } from './world/City';
import { GlassBreaker } from './fx/GlassBreaker';
import { Pedestrians } from './world/Pedestrians';
import { Player, BODY_CENTER } from './player/Player';
import { PlayerVisual } from './player/PlayerVisual';
import { FollowCamera } from './camera/FollowCamera';
import { Hud } from './ui/Hud';
import { GameAudio } from './audio/GameAudio';
import { makeRayHit } from './world/Collision';
import { Sun, SUN_DIR } from './fx/Sun';
import { makeSkyEnvironment } from './player/HeroModel';
import { Beams, Contrail, Debris, ImpactFlashes, Particles, Shockwave, VaporCone } from './fx/Effects';
import { GasParticles } from './fx/Exhaust';
import { ReflectionProbe, SkyDome } from './fx/Reflections';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import type { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { makeAOPass, makeFilmPass } from './fx/PostFX';
import { AdaptiveQuality } from './fx/Quality';
import { addBridgeCollision, buildBridge } from './world/Bridge';
import { WASH } from './world/Props';
import { applyLoadout, loadLoadout, saveLoadout } from './player/Loadout';
import { SuitDamage } from './player/SuitDamage';
import { DamagePanel } from './ui/DamagePanel';
import { Visor } from './ui/Visor';
import { Garage } from './ui/Garage';
import { DownwashRings, ImpactDecals } from './fx/Ground';
import { cyclePixels, PAINTERLY, SMOOTH, toggleStyle } from './style/Style';
import { addDressingCollision, buildDressing, dressCity } from './style/Dressing';
import { Fireballs } from './fx/Fireball';
import { installPainterlyShaders, PainterlySky, PixelPipeline, restyleCity, restyleLayout } from './style/Painterly';
import { restyleHero } from './style/hero';
import { buildHarbor } from './style/Harbor';
import { Traffic } from './world/Traffic';

const app = document.getElementById('app')!;
// the DESIGN.md look (F2 switches back to the original graphics)
if (PAINTERLY) installPainterlyShaders();

// --- renderer / scene
const renderer = new THREE.WebGLRenderer({ antialias: !PAINTERLY });
// render resolution: the screen's pixel ratio (capped), scaled by the adaptive quality
// (painterly: the canvas matches the screen exactly, so its big pixels come out even)
const BASE_RATIO = PAINTERLY ? window.devicePixelRatio : Math.min(window.devicePixelRatio, 1.5);
renderer.setPixelRatio(BASE_RATIO);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = PAINTERLY && !SMOOTH ? THREE.BasicShadowMap : THREE.PCFSoftShadowMap;
renderer.toneMapping = PAINTERLY ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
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

const SKY = PAINTERLY ? 0xb9a6d6 : 0x9cc4e4;
const scene = new THREE.Scene();
scene.background = new THREE.Color(SKY);
scene.fog = new THREE.Fog(SKY, 260, 2000);

const camera = new THREE.PerspectiveCamera(CONFIG.camera.fov, window.innerWidth / window.innerHeight, 0.1, 3500);

scene.add(new THREE.HemisphereLight(0xdfefff, 0x4a4238, 1.1));

// --- post-processing: bloom makes the hottest light (thruster cores, suit lights, sun) glow.
// The scene renders into a multisampled HDR target, then tone mapping happens in OutputPass.
let composer: EffectComposer | null = null;
let bloom: UnrealBloomPass | null = null;
let film: ShaderPass | null = null;
let aoPass: import('three/examples/jsm/postprocessing/Pass.js').Pass | null = null;
const pixels = PAINTERLY ? new PixelPipeline() : null;
if (CONFIG.graphics.bloom && !PAINTERLY) {
  const G = CONFIG.graphics;
  const target = new THREE.WebGLRenderTarget(window.innerWidth, window.innerHeight, { type: THREE.HalfFloatType, samples: 4 });
  composer = new EffectComposer(renderer, target);
  composer.addPass(new RenderPass(scene, camera));
  if (G.ao) {
    aoPass = makeAOPass(scene, camera, window.innerWidth, window.innerHeight, G.aoIntensity);
    composer.addPass(aoPass);
  }
  bloom = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), G.bloomStrength, G.bloomRadius, G.bloomThreshold);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
  if (G.filmLook) {
    film = makeFilmPass();
    composer.addPass(film);
  }
  composer.setSize(window.innerWidth, window.innerHeight);
}

// --- world
const layout = generateCity();
if (PAINTERLY) restyleLayout(layout);
// painterly: roof gardens and machinery, billboards, signs, grass (see Dressing.ts)
const extras = PAINTERLY ? dressCity(layout) : null;
const world = buildCityCollision(layout);
if (extras) addDressingCollision(world, extras);
// the harbor bridge out to the island (real scale)
addBridgeCollision(world, layout.landHalf);
const city = buildCityMeshes(layout, scene);
const dressing = extras && buildDressing(scene, layout, extras, city.props.mats);
const bridge = buildBridge(scene, layout.landHalf);
const harbor = PAINTERLY ? buildHarbor(scene, layout.landHalf, city.props.mats) : null;
const traffic = PAINTERLY ? new Traffic(scene, layout, city.props.mats) : null;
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
const suitDamage = new SuitDamage(scene, world, visual);
// sky dome, and a reflection probe that follows the camera: glass, sea and armor
// reflect the real city around you (the plain sky map is the fallback)
const skyDome = PAINTERLY ? new PainterlySky() : new SkyDome(new THREE.Color(SKY), SUN_DIR);
scene.add(skyDome.mesh);
let probe: ReflectionProbe | null = null;
if (PAINTERLY) {
  // flat colours: nothing reflects
} else if (CONFIG.graphics.reflections) {
  probe = new ReflectionProbe(CONFIG.graphics.reflectionSize);
  visual.setEnvironment(probe.texture);
  city.setEnvironment(probe.texture);
  glass.setEnvironment(probe.texture);
} else {
  const skyEnv = makeSkyEnvironment(renderer, SUN_DIR);
  visual.setEnvironment(skyEnv);
  city.setEnvironment(skyEnv);
  glass.setEnvironment(skyEnv);
}
const cam = new FollowCamera(camera, world);
const audio = new GameAudio();
let paused = true;
const hud = new Hud(app, () => {
  audio.start(); // browsers only allow sound after a click
  input.requestLock();
});
input.onLockChange = (locked) => {
  if (locked && garage.open) garage.hide(); // back in the game
  paused = !locked;
  hud.setPaused(paused && !garage.open);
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
  if (document.pointerLockElement) document.exitPointerLock();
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
const vapor = new VaporCone(scene);
const shockwaves = new Shockwave(scene);
const beams = new Beams(scene);
const flashes = new ImpactFlashes(scene);
const fireballs = PAINTERLY && SMOOTH ? new Fireballs(scene) : null;
const debris = new Debris(scene, world);
const washRings = new DownwashRings(scene);
const craters = new ImpactDecals(scene);

// --- sun: cascaded shadows over the whole city, lens flare, glare
if (PAINTERLY) {
  restyleCity(scene, layout, city);
  restyleHero(visual.root);
}
const sun = new Sun(scene, camera, world, !PAINTERLY);
sun.setupMaterials(scene); // after everything that should receive shadows exists

const _p = new THREE.Vector3();
const _d = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _center = new THREE.Vector3();
const DOWN = new THREE.Vector3(0, -1, 0);
const _hit = makeRayHit();
const _heroSphere = new THREE.Sphere(new THREE.Vector3(), 0.55);
const _abPts: THREE.Vector3[] = [];
let washTimer = 0;
let wakeTimer = 0;
let ringTimer = 0;

// --- game events
player.onMessage = (t) => hud.flash(t);
player.onImpact = (speed) => {
  cam.shake(speed);
  audio.impact(speed);
  // a hard landing sends people running (and flattens anyone right there)
  if (speed > 14) people.scare(player.pos, 10 + speed * 0.6, speed > 30 ? 3 : 0);
};
// --- suit damage: hits land on the parts that led into them, in layers
player.onHit = (vel, speed) => {
  suitDamage.hit(vel, speed, player);
  // a hard crash leaves a crater (cracked, scorched) in whatever it hit
  if (speed > 30 && vel.lengthSq() > 1) {
    _center.set(player.pos.x, player.pos.y + BODY_CENTER, player.pos.z);
    _d.copy(vel).normalize();
    if (world.raycast(_center.addScaledVector(_d, -1.5), _d, 6, _hit)) {
      craters.place(_hit.point, _hit.normal, Math.min(9, 1.5 + speed / 18));
      debris.burst(_hit.point, _hit.normal, Math.min(24, Math.round(speed / 5)), 6 + speed * 0.12);
      dust.emit(_hit.point, _v.copy(_hit.normal).multiplyScalar(4), Math.min(30, Math.round(speed / 3)), 9, 1.0, 2.6);
    }
  }
};
player.onRespawn = () => suitDamage.repairAll();
suitDamage.onSpark = (at, n) => {
  sparks.emit(at, _v.set(0, 2.5, 0), n, 10, 0.15, 0.55);
  audio.spark();
};
suitDamage.onSmoke = (at, vel) => dust.emit(at, vel, 1, 1.2, 0.7, 1.5);
suitDamage.onBreak = (at) => {
  audio.armorBreak();
  sparks.emit(at, _v.set(0, 3, 0), 24, 14, 0.2, 0.7);
  hud.flash('Armor plate torn off');
};
player.onSonicBoom = () => {
  cam.shake(70);
  cam.kick(12);
  hud.flash('SONIC BOOM');
  _center.set(player.pos.x, player.pos.y + BODY_CENTER, player.pos.z);
  shockwaves.trigger(_center, _v.copy(player.vel).normalize(), 48, 0.8);
  audio.sonicBoom();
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
const viewRows = () => (pixels ? pixels.height : renderer.domElement.height);
glass.setViewport(viewRows(), camera.fov);
player.onIgnite = () => {
  visual.ignite();
  audio.ignite();
  cam.shake(8);
};
player.onRepulsor = (shot) => {
  // beam from the actual palm on the model
  const hand = visual.nozzles.find((n) => n.hand === shot.hand)!;
  hand.anchor.getWorldPosition(_p);
  beams.fire(_p, shot.end, shot.power);
  if (fireballs) {
    _d.subVectors(shot.end, _p).normalize();
    fireballs.muzzle(_p, _d, shot.power);
    shockwaves.trigger(_p, _d, 0.8 + shot.power * 1.6, 0.22);
  }
  audio.repulsor(shot.power);
  visor.shot(shot.hand);
  cam.shake(6 + shot.power * 14);
  if (!shot.normal) return;
  flashes.trigger(shot.end, shot.power);
  if (fireballs) {
    fireballs.blast(_v.copy(shot.end).addScaledVector(shot.normal, 0.4), shot.normal, shot.power);
    craters.place(shot.end, shot.normal, 1.6 + shot.power * 3.4);
  }
  shockwaves.trigger(_v.copy(shot.end).addScaledVector(shot.normal, 0.1), shot.normal, 4 + shot.power * 10, 0.4);
  // sparks fly off the surface, chunks get knocked loose, dust puffs out
  for (let i = 0; i < 2; i++) {
    sparks.emit(shot.end, _d.copy(shot.normal).multiplyScalar(10 + shot.power * 10), 12 + shot.power * 30, 26, 0.3, 0.9);
  }
  debris.burst(shot.end, shot.normal, Math.round(3 + shot.power * 12), 8 + shot.power * 10);
  dust.emit(shot.end, _d.copy(shot.normal).multiplyScalar(3), 6 + shot.power * 14, 8, 1.0, 2.2);
  audio.blastHit(shot.power, camera.position.distanceTo(shot.end));
  people.scare(shot.end, 25 + shot.power * 25, 2 + shot.power * 4);
};

function applySize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  if (composer) {
    composer.setPixelRatio(renderer.getPixelRatio());
    composer.setSize(window.innerWidth, window.innerHeight);
  }
  pixels?.resize(renderer, camera, scene);
  glass.setViewport(viewRows(), camera.fov);
}
window.addEventListener('resize', applySize);

// adaptive quality: lowers render resolution (and turns AO off) when frames run slow,
// and raises it again when there's headroom
let probeEvery = 2;
const LEVEL_NAMES = ['ultra', 'high', 'high (no AO)', 'medium', 'low', 'lowest'];
// (painterly with big pixels renders so few that it isn't needed)
if (pixels) applySize();
const quality = pixels && !SMOOTH ? null : new AdaptiveQuality((q, i) => {
  renderer.setPixelRatio(BASE_RATIO * q.scale);
  if (aoPass) aoPass.enabled = q.ao;
  probeEvery = q.probeEvery;
  applySize();
  if (hud.showDebug) hud.flash(`Quality ${LEVEL_NAMES[i]}`);
}, PAINTERLY ? 0 : 1);
window.addEventListener('keydown', (e) => {
  if (e.code === 'F1' || e.code === 'Backquote') hud.showDebug = !hud.showDebug;
  if (e.code === 'F2') {
    e.preventDefault();
    toggleStyle();
  }
  if (e.code === 'F3' && PAINTERLY) {
    e.preventDefault();
    cyclePixels();
  }
  if (e.code === 'KeyH' && !e.repeat) hud.flash(visor.toggle() ? 'Suit display on' : 'Suit display off');
  if (e.code === 'KeyV' && !e.repeat) helmetView = !helmetView;
  if (e.code === 'KeyM') hud.flash(audio.toggleMute() ? 'Sound off' : 'Sound on');
});

// --- game loop: fixed-step physics, interpolated rendering
const STEP = 1 / CONFIG.physicsHz;
let acc = 0;
let last = performance.now();
const renderPos = new THREE.Vector3();
let wasBoosting = false;

let frameNo = 0;
function frame(now: number) {
  requestAnimationFrame(frame);
  frameNo++;
  quality?.update((now - last) / 1000);
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;

  if (!paused) {
    acc += dt;
    let steps = 0;
    while (acc >= STEP && steps < 10) {
      player.prevPos.copy(player.pos);
      player.step(STEP, input, cam);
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
  cam.update(dt, mx + (garage.open ? 70 * dt : 0), my, renderPos, speed);
  visual.update(fdt, player, renderPos, cam.forward);
  if (player.state !== 'ragdoll') visual.root.visible = !cam.firstPerson;
  if (!paused) suitDamage.update(fdt, player);
  damagePanel.update(dt, suitDamage, !paused && !garage.open && !visor.on);
  visor.update(dt, { player, damage: suitDamage, camera, yaw: cam.yaw }, !paused && !garage.open);

  // air brakes open at speed: vapor streams off their edges
  if (!paused && player.airbrake > 0.3 && speed > 35) {
    const n = visual.airbrakePoints(_abPts);
    const k = Math.min(1, (speed - 35) / 50) * player.airbrake;
    for (let i = 0; i < n; i++) {
      if (Math.random() > k * 0.9) continue;
      spentGas.emit(_abPts[i], _v.copy(player.vel).multiplyScalar(0.8), 1, 1.0, 0.25, 0.6, 0.08, 0.7, player.vel, fdt);
    }
  }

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

  glass.update(fdt);
  city.props.update(performance.now() / 1000, camera.position);
  dressing?.update(camera.position);
  if (!paused) people.update(fdt, player.pos, player.vel, camera.position);
  if (!paused) traffic?.update(fdt, performance.now() / 1000, player.pos, people.people, camera.position);
  harbor?.update(performance.now() / 1000, camera.position);
  exhaust.update(fdt, camera, viewRows());
  spray.update(fdt);
  city.ocean.update(dt);
  spentGas.update(fdt, camera, viewRows());
  sparks.update(fdt);
  dust.update(fdt);
  shockwaves.update(fdt);
  beams.update(fdt);
  flashes.update(fdt);
  fireballs?.update(fdt);
  debris.update(fdt);
  washRings.update(fdt);
  craters.update(fdt);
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
  });

  _heroSphere.center.set(renderPos.x, renderPos.y + BODY_CENTER, renderPos.z);
  sun.update(dt, renderPos, player.state === 'ragdoll' || cam.firstPerson ? undefined : _heroSphere);

  if (hud.showDebug) {
    const r = renderer.info.render;
    hud.debugExtra = `${quality ? `quality ${LEVEL_NAMES[quality.level]} (render ${renderer.getPixelRatio().toFixed(2)}x)` : `painterly, ${viewRows()} rows`}\ndraw calls ${r.calls} · ${(r.triangles / 1e6).toFixed(2)} M tris`;
  }
  renderer.info.reset(); // (after the line above has read the last frame's counts)
  hud.update(dt, player);
  skyDome.update(camera.position, performance.now() / 1000);
  if (probe && frameNo % probeEvery === 0) probe.update(renderer, scene, camera.position);
  if (film) {
    film.uniforms.uTime.value = performance.now() / 1000;
    film.uniforms.uAspect.value = camera.aspect;
  }
  if (pixels) pixels.render(renderer, scene, camera);
  else if (composer) composer.render(dt);
  else renderer.render(scene, camera);
  sun.renderOverlay(renderer);
}
requestAnimationFrame(frame);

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
    people,
    visual,
    unpause() {
      paused = false;
      hud.setPaused(false);
    },
  };
}
