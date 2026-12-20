// Debug helper: prints the player's state changes during a scripted swing chain.
import * as THREE from 'three';
import { CONFIG } from '../src/config';
import { buildCityCollision, generateCity } from '../src/world/City';
import { Player } from '../src/player/Player';
const layout = generateCity(); const world = buildCityCollision(layout); const dt = 1/CONFIG.physicsHz;
const down = new Set<string>(); const pressed = new Set<string>();
const input = { isDown:(c:string)=>down.has(c), wasPressed:(c:string)=>pressed.has(c) };
const hold=(c:string)=>{ if(!down.has(c)) pressed.add(c); down.add(c); };
const p = new Player(world, new THREE.Vector3(0, 40, 200)); p.vel.set(0,0,-15);
let last = '';
const msgs: string[] = []; p.onMessage = (m) => msgs.push(t.toFixed(2) + ' ' + m);
const f = (v:THREE.Vector3)=>`(${v.x.toFixed(1)},${v.y.toFixed(1)},${v.z.toFixed(1)})`;
let t=0;
for (let cycle=0; cycle<8; cycle++) {
  for (const [ms, mouse] of [[1.4,true],[0.45,false]] as const) {
    if (mouse) hold('Mouse0'); else down.delete('Mouse0'); hold('KeyW');
    for (let i=0;i<Math.round(ms/dt);i++) {
      const view = { yaw:0, position: p.pos.clone().add(new THREE.Vector3(0,1.9,6)), forward: new THREE.Vector3(0,0,-1) };
      p.step(dt, input, view); pressed.clear(); t+=dt;
      if (p.state!==last || i%40===0) { console.log(t.toFixed(2), p.state.padEnd(9), f(p.pos), 'v', f(p.vel), p.state==='swinging'? 'anchor '+f(p.swing.anchor)+' L '+p.swing.length.toFixed(1):''); last=p.state; }
    }
  }
}
console.log('messages:', msgs);
