// Runs the non-WebGL parts of the rendering code (scene building, poses, flames, contrails,
// particles, beams, debris, camera) through every state, looking for crashes / NaN.
import * as THREE from 'three';
import { CONFIG } from '../src/config';
import { buildCityCollision, buildCityMeshes, generateCity } from '../src/world/City';
import { Player } from '../src/player/Player';
import { PlayerVisual } from '../src/player/PlayerVisual';
import { FollowCamera } from '../src/camera/FollowCamera';
import { Sun } from '../src/fx/Sun';
import { GasParticles } from '../src/fx/Exhaust';
import { Contrail, Debris, ImpactFlashes, Particles, Shockwave, VaporCone } from '../src/fx/Effects';
import { Rays } from '../src/fx/Rays';

const layout = generateCity();
const world = buildCityCollision(layout);
const scene = new THREE.Scene();
buildCityMeshes(layout, scene);
const player = new Player(world, layout.spawn);
const visual = new PlayerVisual(scene);
const exhaust = new GasParticles(scene, 600, 'hot', 4, 0);
const spentGas = new GasParticles(scene, 300, 'vapor', 2.2, 0.7);
const sparks = new Particles(scene, 300, 0.3, 'spark', 1.5, 22);
const dust = new Particles(scene, 300, 3, 'dust', 1.6, -1.5);
const contrails = visual.nozzles.map(() => new Contrail(scene, 0.3));
const vapor = new VaporCone(scene);
const shock = new Shockwave(scene);
const rays = new Rays(scene);
const BLUE = new THREE.Color(1, 2, 3);
const flashes = new ImpactFlashes(scene);
const debris = new Debris(scene, world);
const cam = new FollowCamera(new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 3500), world);
const sun = new Sun(scene, cam.camera);
sun.setupMaterials(scene);
let csmMaterials = 0;
scene.traverse((o) => {
  const m = (o as THREE.Mesh).material as THREE.Material | undefined;
  if (m && !Array.isArray(m) && m.defines && 'USE_CSM' in m.defines) csmMaterials++;
});
let booms = 0;
let shots = 0;
let debrisHits = 0;
player.onSonicBoom = () => {
  booms++;
  cam.shake(70);
  cam.kick(12);
  shock.trigger(player.pos, player.vel.clone().normalize(), 48, 0.8);
};
player.onImpact = (s) => cam.shake(s);
player.onIgnite = () => visual.ignite();
player.onRepulsor = (s) => {
  shots++;
  rays.blast(s.origin, s.end, s.power, BLUE, player.vel);
  rays.flash(s.origin, s.end.clone().sub(s.origin).normalize(), 0.5, BLUE, player.vel, 1);
  if (s.normal) {
    debrisHits++;
    flashes.trigger(s.end, s.power);
    shock.trigger(s.end, s.normal, 8, 0.4);
    sparks.emit(s.end, s.normal.clone().multiplyScalar(15), 20, 20, 0.3, 0.9);
    debris.burst(s.end, s.normal, 10, 12);
    dust.emit(s.end, s.normal, 10, 6, 1, 2);
  }
};

const down = new Set<string>();
const pressed = new Set<string>();
const input = { isDown: (c: string) => down.has(c), wasPressed: (c: string) => pressed.has(c) };
const hold = (c: string) => {
  if (!down.has(c)) pressed.add(c);
  down.add(c);
};
const let_ = (c: string) => down.delete(c);
const seen = new Set<string>();
const dt = 1 / CONFIG.physicsHz;
const script: [number, () => void][] = [
  [0.5, () => hold('KeyW')], // walk off the roof
  [0.9, () => { let_('KeyW'); hold('Space'); }], // relight thrusters -> hover
  [1.0, () => let_('Space')],
  [1.5, () => hold('Mouse0')], // charge a blast while hovering
  [2.6, () => let_('Mouse0')],
  [2.8, () => hold('KeyW')], // -> flight
  [4.0, () => hold('ShiftLeft')], // boost -> sonic boom
  [8.0, () => { let_('ShiftLeft'); let_('KeyW'); hold('KeyS'); }], // air brake -> hover
  [10.0, () => { let_('KeyS'); hold('Mouse0'); }], // tap shots
  [10.05, () => let_('Mouse0')],
  [10.5, () => hold('Mouse0')],
  [10.55, () => let_('Mouse0')],
  [11.0, () => hold('KeyF')], // cut thrusters -> fall
  [11.1, () => let_('KeyF')],
  [14.0, () => hold('KeyG')], // ragdoll
  [14.1, () => let_('KeyG')],
  [18.0, () => hold('Space')], // get up / reboot
  [18.1, () => let_('Space')],
];
let t = 0;
const p = new THREE.Vector3();
for (let i = 0; i < 21 / dt; i++) {
  for (const [at, fn] of script) if (Math.abs(t - at) < dt / 2) fn();
  player.prevPos.copy(player.pos);
  player.step(dt, input, cam);
  pressed.clear();
  cam.aiming = player.charging;
  cam.update(dt, i % 240 < 120 ? 0.4 : -0.4, i % 600 < 300 ? 0.1 : -0.1, player.pos, player.speed);
  visual.update(dt, player, player.pos);
  visual.nozzles.forEach((n, k) => {
    n.anchor.getWorldPosition(p);
    if (n.active) {
      exhaust.emit(p, new THREE.Vector3(0, -20, 0), 1, 2, 0.2, 0.4, 0.07, 0.4, player.vel);
      spentGas.emit(p, new THREE.Vector3(0, -5, 0), 1, 1, 0.9, 1.8, 0.2, 1.4, player.vel);
    }
    contrails[k].feed(p, 1, player.speed);
    contrails[k].update(dt, cam.position);
  });
  vapor.update(dt, player.pos, player.vel, 0.5);
  for (const fx of [exhaust, spentGas, sparks, dust, shock, flashes, debris]) fx.update(dt);
  rays.begin(dt);
  rays.end();
  cam.camera.updateMatrixWorld();
  sun.update(player.pos);
  seen.add(player.state);
  for (const v of [cam.camera.position, visual.root.position, player.pos]) {
    if (!Number.isFinite(v.x + v.y + v.z) || !Number.isFinite(cam.camera.fov)) throw new Error(`NaN at t=${t.toFixed(2)} in state ${player.state}`);
  }
  t += dt;
}
// a direct blast against the ground and a wall: exercise sparks / debris bouncing on the city
player.onRepulsor!({ origin: new THREE.Vector3(0, 3, 0), end: new THREE.Vector3(0, 0, 0), normal: new THREE.Vector3(0, 1, 0), power: 1, hand: 1, box: -1, victim: null });
for (let i = 0; i < 4 / dt; i++) for (const fx of [sparks, dust, shock, flashes, debris]) fx.update(dt);
console.log('states visited:', [...seen].join(', '), `| sonic booms: ${booms} | repulsor shots: ${shots} (${debrisHits} hit something)`);
console.log(`cascaded shadows on ${csmMaterials} meshes`);
if (csmMaterials < 3) throw new Error('cascaded shadows were not set up on the city materials');
console.log('OK, no runtime errors, no NaN');
