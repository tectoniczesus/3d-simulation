import * as THREE from 'three';
import { WATER_Y } from './Collision';

/**
 * The sea around the city: one large plane, shaded in the fragment shader.
 *  - waves: several swells of different length and direction plus wind ripples, as
 *    an animated normal (no heavy geometry); the small ripples fade out in the
 *    distance so the far sea stays calm instead of shimmering
 *  - the sun's highlight breaks up into glitter on the waves, the sky reflects
 *    (strongly at grazing angles, as water does), and the fog blends it into the
 *    horizon
 *  - colour: lighter teal near the seawall, deep blue further out
 *  - foam: churning along the seawall, and the odd whitecap on wave crests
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
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform float uTime;
          uniform float uLand;
          uniform vec4 uWash;
          uniform vec4 uWake[${WAKE_N}];
          uniform float uWakeS[${WAKE_N}];
          uniform vec3 uWakeBox;
          varying vec3 vOW;
          float oHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
          float oNoise(vec2 p) {
            vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
            return mix(mix(oHash(i), oHash(i + vec2(1.0, 0.0)), f.x), mix(oHash(i + vec2(0.0, 1.0)), oHash(i + vec2(1.0, 1.0)), f.x), f.y);
          }
          // one travelling wave: adds its slope to g, returns its height (-1..1)
          float oWave(vec2 p, vec2 dir, float len, float amp, inout vec2 g) {
            float k = 6.2831 / len;
            float ph = dot(normalize(dir), p) * k - uTime * sqrt(9.8 * k);
            g += normalize(dir) * amp * k * cos(ph);
            return sin(ph);
          }
          // slope of value noise (wind ripples)
          vec2 oRipple(vec2 p) {
            float e = 0.15;
            return vec2(oNoise(p + vec2(e, 0.0)) - oNoise(p - vec2(e, 0.0)), oNoise(p + vec2(0.0, e)) - oNoise(p - vec2(0.0, e))) / (2.0 * e);
          }`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          vec2 op = vOW.xz;
          float oDist = length(vOW - cameraPosition);
          float near = 1.0 - smoothstep(40.0, 700.0, oDist);
          vec2 og = vec2(0.0);
          float crest = oWave(op, vec2(1.0, 0.35), 46.0, 0.55, og);
          oWave(op, vec2(0.6, -1.0), 27.0, 0.3, og);
          oWave(op, vec2(-0.8, 0.5), 15.0, 0.14 * (0.4 + 0.6 * near), og);
          oWave(op, vec2(0.2, 1.0), 7.5, 0.06 * near, og);
          og += oRipple(op * 0.45 + uTime * vec2(0.35, 0.2)) * 0.05 * near;
          og += oRipple(op * 1.3 - uTime * vec2(0.5, 0.15)) * 0.025 * near * near;
          // distance out from the seawall
          float shore = max(abs(vOW.x), abs(vOW.z)) - uLand;
          vec3 shallow = vec3(0.05, 0.2, 0.22);
          vec3 deep = vec3(0.015, 0.06, 0.1);
          diffuseColor.rgb = mix(shallow, deep, smoothstep(0.0, 160.0, shore));
          // foam churning against the wall, and the odd whitecap
          float fn = oNoise(op * 0.6 + uTime * vec2(0.3, -0.2)) * 0.6 + oNoise(op * 2.1 - uTime * 0.4) * 0.4;
          float oFoam = (1.0 - smoothstep(0.0, 3.0 + 5.0 * fn, shore)) * smoothstep(0.35, 0.65, fn);
          oFoam += smoothstep(0.88, 1.0, crest) * smoothstep(0.72, 0.85, oNoise(op * 0.25 + uTime * 0.05)) * near * 0.8;
          // thruster downwash: the jets flatten the water into a disc of spray and push
          // ripples outward
          if (uWash.z > 0.0) {
            vec2 wd = op - uWash.xy;
            float wl = length(wd);
            float fall = 1.0 - smoothstep(0.0, uWash.w, wl);
            if (fall > 0.0) {
              vec2 wn = wd / max(wl, 0.01);
              og += wn * sin(wl * 2.2 - uTime * 14.0) * 0.35 * fall * uWash.z;
              float churn = oNoise(op * 1.8 + uTime * 3.0) * 0.6 + oNoise(op * 4.5 - uTime * 5.0) * 0.4;
              oFoam += smoothstep(0.35, 0.75, churn) * fall * fall * uWash.z * 1.3;
            }
          }
          // wake: each point you skimmed over sends out a ring; together the rings make
          // the V behind you. Foam churns along the track itself.
          if (uWakeBox.z > 0.0 && length(op - uWakeBox.xy) < uWakeBox.z) {
            float wf = 0.0;
            vec2 wg = vec2(0.0);
            for (int i = 0; i < ${WAKE_N}; i++) {
              float age = uTime - uWake[i].z;
              if (age < 0.0 || age > 14.0) continue;
              vec2 d = op - uWake[i].xy;
              float l = length(d);
              float rr = age * uWake[i].w;
              float wdt = 0.8 + age * 0.35;
              float x = (l - rr) / wdt;
              if (abs(x) > 3.0 && l > 3.0 + age * 0.9) continue;
              float s = uWakeS[i] * exp(-age * 0.28);
              float band = exp(-x * x);
              wf += band * s * 0.75;
              wg += d / max(l, 0.01) * (-2.0 * x * band / wdt) * s * 0.5;
              // white water churned up right on the track, spreading as it ages
              float track = 1.0 - smoothstep(0.0, 1.5 + age * 0.9, l);
              wf += track * s * exp(-age * 0.45) * 1.4;
            }
            float wn = oNoise(op * 2.6 + uTime * 0.4) * 0.55 + oNoise(op * 7.0) * 0.45;
            oFoam += smoothstep(0.25, 0.9, wf * (0.55 + wn));
            og += wg;
          }
          oFoam = clamp(oFoam, 0.0, 1.0);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.82, 0.86, 0.88), oFoam);`,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
          roughnessFactor = mix(roughnessFactor + (1.0 - near) * 0.06, 0.85, oFoam);`,
        )
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
          vec3 oN = normalize(vec3(-og.x, 1.0, -og.y));
          oN = normalize(mix(oN, vec3(0.0, 1.0, 0.0), oFoam * 0.7));
          normal = normalize((viewMatrix * vec4(oN, 0.0)).xyz);`,
        )
        .replace(
          '#include <lights_fragment_maps>',
          `#include <lights_fragment_maps>
          iblIrradiance *= 0.0;`,
        );
    };
    this.mat.customProgramCacheKey = () => 'ocean';
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(9000, 9000), this.mat);
    this.mesh.rotation.x = -Math.PI / 2;
    this.mesh.position.y = WATER_Y;
    this.mesh.receiveShadow = true;
    scene.add(this.mesh);
  }

  setEnvironment(env: THREE.Texture) {
    this.mat.envMap = env;
    this.mat.envMapIntensity = 1;
    this.mat.needsUpdate = true;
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
