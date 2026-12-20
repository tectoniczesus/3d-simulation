// Runs the non-WebGL parts of the rendering code (scene building, poses, camera) through every state.
import * as THREE from 'three';
import { CONFIG } from '../src/config';
import { buildCityCollision, buildCityMeshes, generateCity } from '../src/world/City';
import { Player } from '../src/player/Player';
import { PlayerVisual } from '../src/player/PlayerVisual';
import { FollowCamera } from '../src/camera/FollowCamera';

const layout = generateCity();
const world = buildCityCollision(layout);
const scene = new THREE.Scene();
buildCityMeshes(layout, scene);
const player = new Player(world, layout.spawn);
const visual = new PlayerVisual(scene);
const cam = new FollowCamera(new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 2000), world);
const down = new Set<string>(); const pressed = new Set<string>();
const input = { isDown: (c: string) => down.has(c), wasPressed: (c: string) => pressed.has(c) };
const hold = (c: string) => { if (!down.has(c)) pressed.add(c); down.add(c); };
const seen = new Set<string>();
const dt = 1 / CONFIG.physicsHz;
const script: [number, () => void][] = [
  [0.5, () => { hold('KeyW'); hold('ShiftLeft'); }],    // run off the roof
  [1.0, () => hold('Mouse0')],                          // swing
  [3.0, () => down.delete('Mouse0')],
  [3.2, () => hold('KeyC')],                            // dive
  [4.0, () => { down.delete('KeyC'); hold('Mouse0'); }],
  [5.5, () => { down.delete('Mouse0'); hold('KeyE'); }], // zip
  [5.6, () => down.delete('KeyE')],
];
let t = 0;
for (let i = 0; i < 12 / dt; i++) {
  for (const [at, fn] of script) if (Math.abs(t - at) < dt / 2) fn();
  player.prevPos.copy(player.pos);
  player.step(dt, input, cam);
  pressed.clear();
  cam.update(dt, 0.5, 0, player.pos, player.speed);
  visual.update(dt, player, player.pos);
  seen.add(player.state);
  for (const v of [cam.camera.position, visual.root.position]) if (!Number.isFinite(v.x + v.y + v.z)) throw new Error('NaN at t=' + t);
  t += dt;
}
console.log('scene objects:', scene.children.length, '| states visited:', [...seen].join(', '));
console.log('OK, no runtime errors, no NaN');
