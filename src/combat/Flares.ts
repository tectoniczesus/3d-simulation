import * as THREE from 'three';
import { CONFIG } from '../config';
import type { Fireballs } from '../fx/Fireball';
import type { World } from '../world/Collision';
import type { Fighter } from './Fighter';

/** A burning decoy. */
export interface Flare {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  owner: Fighter;
  age: number;
  life: number;
  smoke: number;
}

const MAX = 96;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _d = new THREE.Vector3();

/** "Lighting rockets": bright burning decoys, thrown out in a fan, that draw rockets off. */
export class Flares {
  readonly live: Flare[] = [];
  private mesh: THREE.InstancedMesh;

  constructor(
    scene: THREE.Scene,
    private world: World,
    private trail: Fireballs | null,
  ) {
    // (brighter than white, so they bloom)
    this.mesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), new THREE.MeshBasicMaterial({ color: new THREE.Color(3.4, 2.7, 1.7) }), MAX);
    this.mesh.name = 'flares';
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  /** One charge: a fan of flares, thrown out behind, sideways and down. */
  drop(owner: Fighter, at: THREE.Vector3): Flare[] {
    const v = owner.player.vel;
    const sp = v.length();
    const n = CONFIG.flares.perCharge;
    const back = sp > 5 ? _d.copy(v).divideScalar(-sp).clone() : new THREE.Vector3(0, -0.4, 0);
    const side = new THREE.Vector3(-back.z, 0, back.x);
    if (side.lengthSq() < 0.01) side.set(owner.player.facing.z, 0, -owner.player.facing.x);
    side.normalize();
    const out: Flare[] = [];
    for (let i = 0; i < n; i++) {
      const s = ((i + 0.5) / n) * 2 - 1; // left to right
      const vel = new THREE.Vector3()
        .copy(v)
        .multiplyScalar(0.55)
        .addScaledVector(side, s * 26 + (Math.random() - 0.5) * 5)
        .addScaledVector(back, 6 + Math.random() * 8);
      vel.y += 3 + (1 - Math.abs(s)) * 9 + Math.random() * 3;
      out.push({ pos: at.clone(), vel, owner, age: 0, life: CONFIG.flares.burn * (0.8 + Math.random() * 0.4), smoke: 0 });
    }
    this.live.push(...out);
    while (this.live.length > MAX) this.live.shift();
    return out;
  }

  step(dt: number) {
    for (let i = this.live.length - 1; i >= 0; i--) {
      const f = this.live[i];
      f.age += dt;
      if (f.age > f.life) {
        this.live.splice(i, 1);
        continue;
      }
      f.vel.y -= 7 * dt; // (its own fire holds it up a little)
      f.vel.multiplyScalar(Math.max(0, 1 - 0.9 * dt));
      f.pos.addScaledVector(f.vel, dt);
      const floor = this.world.floorY(f.pos.x, f.pos.z, 0.05, f.pos.y + 0.6, 1.2);
      if (floor !== null && f.pos.y < floor + 0.06) {
        f.pos.y = floor + 0.06;
        f.vel.set(f.vel.x * 0.5, Math.abs(f.vel.y) * 0.3, f.vel.z * 0.5);
      }
      f.smoke -= dt;
      if (this.trail && f.smoke <= 0) {
        f.smoke = 0.045;
        this.trail.puff(f.pos, f.vel.x * 0.15, 1.2, f.vel.z * 0.15, 0, 0.9 + Math.random() * 0.5, 0.75, 0.12);
        if (f.age < f.life * 0.8) this.trail.puff(f.pos, 0, 0, 0, 0, 0.1, 0.7, 1);
      }
    }
  }

  draw() {
    this.mesh.visible = this.live.length > 0;
    this.mesh.count = this.live.length;
    this.live.forEach((f, i) => {
      const end = Math.min(1, (f.life - f.age) * 2.5) * Math.min(1, f.age * 20);
      this.mesh.setMatrixAt(i, _m.compose(f.pos, _q, _s.setScalar((0.12 + Math.random() * 0.07) * end)));
    });
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
