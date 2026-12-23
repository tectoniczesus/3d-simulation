import * as THREE from 'three';
import { WATER_Y } from './Collision';

/**
 * The sea around the city: one large plane. It keeps track of the thruster downwash and
 * the wake left on the water; restyleCity (style/Painterly.ts) draws it all with pWater.
 */
export const WAKE_N = 28;

export class Ocean {
  readonly mesh: THREE.Mesh;
  private mat: THREE.MeshStandardMaterial;
  private uTime = { value: 0 };
  /** thruster downwash on the water: x, z, strength 0..1, radius */
  private uWash = { value: new THREE.Vector4(0, 0, 0, 10) };
  /** wake: rings spreading from points you passed over (x, z, time, spread speed) */
  private uWake = { value: Array.from({ length: WAKE_N }, () => new THREE.Vector4(0, 0, -1e4, 0)) };
  private uWakeS = { value: new Array(WAKE_N).fill(0) };
  /** a circle around all live wake points (x, z, radius): fragments outside skip the loop */
  private uWakeBox = { value: new THREE.Vector3(0, 0, -1) };
  private wakeNext = 0;

  constructor(scene: THREE.Scene, landHalf: number) {
    this.mat = new THREE.MeshStandardMaterial({ color: 0x0b3346, roughness: 0.07, metalness: 0 });
    const uTime = this.uTime;
    const uLand = { value: landHalf };
    this.mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = uTime;
      shader.uniforms.uLand = uLand;
      shader.uniforms.uWash = this.uWash;
      shader.uniforms.uWake = this.uWake;
      shader.uniforms.uWakeS = this.uWakeS;
      shader.uniforms.uWakeBox = this.uWakeBox;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vOW;')
        .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvOW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    };
    this.mat.customProgramCacheKey = () => 'ocean';
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(9000, 9000), this.mat);
    this.mesh.rotation.x = -Math.PI / 2;
    this.mesh.position.y = WATER_Y;
    this.mesh.receiveShadow = true;
    scene.add(this.mesh);
  }

  update(dt: number) {
    this.uTime.value += dt;
    this.uWash.value.z = Math.max(0, this.uWash.value.z - dt * 4); // fades unless kept up
    // bounding circle of the live wake points
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    const now = this.uTime.value;
    let live = false;
    for (const w of this.uWake.value) {
      const age = now - w.z;
      if (age < 0 || age > 14) continue;
      const r = age * w.w + 4 + age;
      minX = Math.min(minX, w.x - r);
      maxX = Math.max(maxX, w.x + r);
      minZ = Math.min(minZ, w.y - r);
      maxZ = Math.max(maxZ, w.y + r);
      live = true;
    }
    if (live) this.uWakeBox.value.set((minX + maxX) / 2, (minZ + maxZ) / 2, Math.hypot(maxX - minX, maxZ - minZ) / 2);
    else this.uWakeBox.value.z = -1;
  }

  /** Thrusters blowing down on the water at (x, z). */
  setWash(x: number, z: number, strength: number, radius: number) {
    this.uWash.value.set(x, z, Math.min(1, strength), radius);
  }

  /** Leaves a wake point: rings spread from it at `spread` m/s. */
  addWake(x: number, z: number, spread: number, strength: number) {
    const i = this.wakeNext;
    this.wakeNext = (this.wakeNext + 1) % WAKE_N;
    this.uWake.value[i].set(x, z, this.uTime.value, spread);
    this.uWakeS.value[i] = Math.min(1, strength);
  }
}
