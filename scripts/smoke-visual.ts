// Runs the non-WebGL parts of the rendering code (scene building, poses, flames,
// particles, shockwave, camera) through every state, looking for crashes / NaN.
import * as THREE from 'three';
import { CONFIG } from '../src/config';
import { buildCityCollision, buildCityMeshes, generateCity } from '../src/world/City';
import { Player } from '../src/player/Player';
import { PlayerVisual } from '../src/player/PlayerVisual';
import { FollowCamera } from '../src/camera/FollowCamera';
import { SonicBoom, ThrusterParticles } from '../src/fx/Effects';

const layout = generateCity();
const world = buildCityCollision(layout);
const scene = new THREE.Scene();
buildCityMeshes(layout, scene);
const player = new Player(world, layout.spawn);
const visual = new PlayerVisual(scene);
const particles = new ThrusterParticles(scene);
const boom = new SonicBoom(scene);
const cam = new FollowCamera(new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 2000), world);
let booms = 0;
player.onSonicBoom = () => {
  booms++;
  cam.shake(70);
  boom.trigger(player.pos, player.vel.clone().normalize());
};
player.onImpact = (s) => cam.shake(s);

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
  [2.5, () => hold('KeyW')], // -> flight
  [4.0, () => hold('ShiftLeft')], // boost -> sonic boom
  [8.0, () => { let_('ShiftLeft'); let_('KeyW'); hold('KeyS'); }], // brake -> hover
  [10.0, () => { let_('KeyS'); hold('KeyF'); }], // cut thrusters -> fall
  [10.1, () => let_('KeyF')],
  [13.0, () => hold('KeyG')], // ragdoll
  [13.1, () => let_('KeyG')],
  [17.0, () => hold('Space')], // get up / reboot
  [17.1, () => let_('Space')],
];
let t = 0;
const nozzlePos = new THREE.Vector3();
for (let i = 0; i < 20 / dt; i++) {
  for (const [at, fn] of script) if (Math.abs(t - at) < dt / 2) fn();
  player.prevPos.copy(player.pos);
  player.step(dt, input, cam);
  pressed.clear();
  cam.update(dt, i % 240 < 120 ? 0.4 : -0.4, 0, player.pos, player.speed); // weave left/right
  visual.update(dt, player, player.pos);
  for (const n of visual.nozzles) {
    n.anchor.getWorldPosition(nozzlePos);
    particles.emit(nozzlePos, new THREE.Vector3(0, -1, 0), player.vel, 1, visual.flame);
  }
  particles.update(dt);
  boom.update(dt);
  seen.add(player.state);
  for (const v of [cam.camera.position, visual.root.position, player.pos]) {
    if (!Number.isFinite(v.x + v.y + v.z)) throw new Error(`NaN at t=${t.toFixed(2)} in state ${player.state}`);
  }
  t += dt;
}
console.log('states visited:', [...seen].join(', '), `| sonic booms: ${booms}`);
console.log('OK, no runtime errors, no NaN');
