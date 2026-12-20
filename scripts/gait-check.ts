import * as THREE from 'three';
import { CONFIG } from '../src/config';
import { buildCityCollision, generateCity } from '../src/world/City';
import { Player } from '../src/player/Player';
import { PlayerVisual } from '../src/player/PlayerVisual';
const layout = generateCity(); const world = buildCityCollision(layout);
const scene = new THREE.Scene();
const v = new PlayerVisual(scene);
const p = new Player(world, new THREE.Vector3(0, 0, 200));
const down = new Set<string>(), pressed = new Set<string>();
const input = { isDown: (c: string) => down.has(c), wasPressed: (c: string) => pressed.has(c) };
const view = { yaw: 0, position: p.pos, forward: new THREE.Vector3(0, 0, -1) };
const dt = 1 / CONFIG.physicsHz;
const soles = v.nozzles.filter((n) => n.hand === 0).map((n) => n.anchor);
const w = new THREE.Vector3();
let minPel = 0, maxPelX = -1, minPelX = 1, minSole = 9, maxSole = -9, nan = false;
const step = (n: number, measure: boolean) => {
  for (let i = 0; i < n; i++) {
    p.step(dt, input, view); pressed.clear(); v.update(dt, p, p.pos, view.forward);
    if (!measure) continue;
    // body center relative to standing height, in the body's sideways axis
    const local = v.root.position.clone().sub(p.pos).sub(new THREE.Vector3(0, 0.95, 0));
    minPel = Math.min(minPel, local.y);
    maxPelX = Math.max(maxPelX, local.x); minPelX = Math.min(minPelX, local.x);
    for (const s of soles) { s.getWorldPosition(w); minSole = Math.min(minSole, w.y - p.pos.y); maxSole = Math.max(maxSole, w.y - p.pos.y); }
    v.root.traverse((o) => { if (!Number.isFinite(o.position.x + o.quaternion.x)) nan = true; });
  }
};
step(120, false);
down.add('KeyW'); step(60, false); step(240, true);
console.log(`walking: pelvis sway x ${(minPelX * 100).toFixed(1)}..${(maxPelX * 100).toFixed(1)} cm, deepest drop ${(minPel * 100).toFixed(1)} cm, soles ${(minSole * 100).toFixed(1)}..${(maxSole * 100).toFixed(1)} cm above ground, NaN ${nan}`);
let tris = 0; v.root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) tris += (m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position.count) / 3; });
console.log('triangles (animated body):', Math.round(tris));
