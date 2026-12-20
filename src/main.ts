import * as THREE from 'three';
import { CONFIG } from './config';
import { Input } from './core/Input';
import { buildCityCollision, buildCityMeshes, generateCity } from './world/City';
import { Player, HAND_HEIGHT } from './player/Player';
import { findAnchor } from './player/WebSwing';
import { PlayerVisual } from './player/PlayerVisual';
import { FollowCamera } from './camera/FollowCamera';
import { Hud } from './ui/Hud';

const app = document.getElementById('app')!;

// --- renderer / scene
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
app.appendChild(renderer.domElement);

const SKY = 0x9cc4e4;
const scene = new THREE.Scene();
scene.background = new THREE.Color(SKY);
scene.fog = new THREE.Fog(SKY, 150, 900);

const camera = new THREE.PerspectiveCamera(CONFIG.camera.fov, window.innerWidth / window.innerHeight, 0.1, 2500);

scene.add(new THREE.HemisphereLight(0xdfefff, 0x4a4238, 1.1));
const sun = new THREE.DirectionalLight(0xfff1dc, 2.2);
const SUN_DIR = new THREE.Vector3(-0.45, 1, 0.3).normalize();
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
const sc = sun.shadow.camera;
sc.left = -90;
sc.right = 90;
sc.top = 90;
sc.bottom = -90;
sc.near = 1;
sc.far = 600;
sun.shadow.bias = -0.0005;
sun.shadow.normalBias = 0.05;
scene.add(sun, sun.target);

// --- world
const layout = generateCity();
const world = buildCityCollision(layout);
buildCityMeshes(layout, scene);

// --- player, camera, HUD
const input = new Input(renderer.domElement);
const player = new Player(world, layout.spawn);
const visual = new PlayerVisual(scene);
const cam = new FollowCamera(camera, world);
let paused = true;
const hud = new Hud(app, () => input.requestLock());
input.onLockChange = (locked) => {
  paused = !locked;
  hud.setPaused(paused);
};
player.onMessage = (t) => hud.flash(t);
player.onImpact = (speed) => cam.shake(speed);

// marker showing where a web would stick right now
const anchorMarker = new THREE.Mesh(
  new THREE.SphereGeometry(0.5, 12, 8),
  new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.8, depthTest: false }),
);
anchorMarker.renderOrder = 10;
scene.add(anchorMarker);
const _anchor = new THREE.Vector3();
const _anchorN = new THREE.Vector3();
const _hand = new THREE.Vector3();
let anchorFrame = 0;

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});
window.addEventListener('keydown', (e) => {
  if (e.code === 'F1' || e.code === 'Backquote') hud.showDebug = !hud.showDebug;
});

// --- game loop: fixed-step physics, interpolated rendering
const STEP = 1 / CONFIG.physicsHz;
let acc = 0;
let last = performance.now();
const renderPos = new THREE.Vector3();

function frame(now: number) {
  requestAnimationFrame(frame);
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

  // wind buffeting when falling fast
  const fallRumble = player.state === 'freefall' || player.state === 'diving' ? Math.min(1, player.speed / 70) : 0;
  cam.rumble += (fallRumble - cam.rumble) * Math.min(1, dt * 3);

  const [mx, my] = input.consumeMouse();
  cam.update(dt, mx, my, renderPos, player.speed);
  visual.update(dt, player, renderPos);

  // anchor preview (a few times per second is plenty)
  if (++anchorFrame % 4 === 0) {
    const canSwing = player.state !== 'swinging' && player.state !== 'zipping';
    _hand.set(player.pos.x, player.pos.y + HAND_HEIGHT, player.pos.z);
    const side = player.swing.sinceRelease < 2 ? player.swing.lastSide : 0;
    anchorMarker.visible = canSwing && findAnchor(world, _hand, cam.yaw, player.vel, _anchor, _anchorN, side);
    if (anchorMarker.visible) anchorMarker.position.copy(_anchor);
  }
  if (anchorMarker.visible) {
    const d = camera.position.distanceTo(anchorMarker.position);
    anchorMarker.scale.setScalar(Math.max(0.4, d * 0.012));
  }

  // keep the shadow area centered on the player
  sun.target.position.copy(renderPos);
  sun.position.copy(renderPos).addScaledVector(SUN_DIR, 300);

  hud.update(dt, player);
  renderer.render(scene, camera);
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
    unpause() {
      paused = false;
      hud.setPaused(false);
    },
  };
}
