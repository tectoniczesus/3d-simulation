import * as THREE from 'three';

/** how fast a blast travels, and its sound (m/s) */
export const SOUND = 340;
const COUNT = 4;
/** seconds until everything stands still again */
const RING = 5;

/** the last few blasts: where (xyz) and how hard (w: 1 a rocket; 0 none), and how long ago */
export const BLAST = { value: Array.from({ length: COUNT }, () => new THREE.Vector4()) };
export const BLAST_AGE = { value: new Array<number>(COUNT).fill(RING) };
/** the parked car whose alarm is going: its place, and seconds left */
export const ALARM = { value: new THREE.Vector3() };

/** A blast spreads out from here: things rock and sway as it reaches them. */
export function blastFrom(at: THREE.Vector3, power: number) {
  // in place of whichever has died down the most
  let k = 0;
  let least = Infinity;
  for (let i = 0; i < COUNT; i++) {
    const left = BLAST.value[i].w * Math.exp(-1.2 * BLAST_AGE.value[i]);
    if (left < least) {
      least = left;
      k = i;
    }
  }
  BLAST.value[k].set(at.x, at.y, at.z, power);
  BLAST_AGE.value[k] = 0;
}

export function stepBlasts(dt: number) {
  for (let i = 0; i < COUNT; i++) {
    BLAST_AGE.value[i] += dt;
    if (BLAST_AGE.value[i] > RING) BLAST.value[i].w = 0;
  }
  ALARM.value.z = Math.max(0, ALARM.value.z - dt);
}

/** what kind of thing a copy is, for the shader (see Batch: the number that goes with each) */
export const PARKED = 2;
export const POLE = 3;
const PACKED = 16;
const LEAN = 0.12;

const byte = (a: number) => Math.round(THREE.MathUtils.clamp(a / LEAN, -1, 1) * 127) + 128;
/** a driving vehicle's number: how hard it brakes (0..1) and how its body leans (rad) */
export const packLean = (brake: number, pitch: number, roll: number) => PACKED + Math.round(THREE.MathUtils.clamp(brake, 0, 1) * 31) + 32 * byte(pitch) + 8192 * byte(roll);

export const SHAKE_DECL = /* glsl */ `
uniform vec4 uBlast[${COUNT}];
uniform float uBlastAge[${COUNT}];
/** the push on something standing at p: it comes with the wave, swings back and forth and dies away */
vec3 blastPush(vec3 p, float swing, float damp) {
  vec3 push = vec3(0.0);
  for (int i = 0; i < ${COUNT}; i++) {
    if (uBlast[i].w <= 0.0) continue;
    vec3 d = p - uBlast[i].xyz;
    float far = length(d);
    float t = uBlastAge[i] - far / ${SOUND.toFixed(1)};
    if (t <= 0.0) continue;
    push += d / max(far, 1.0) * uBlast[i].w / (1.0 + far * far / 330.0) * sin(t * swing) * exp(-damp * t);
  }
  return push;
}`;

/** goes after begin_vertex, in a batch of things standing about */
export const SHAKE_MOVE = /* glsl */ `
#if defined(BATCH) && !defined(WIND)
  if (batchExtra > 1.5) {
    mat3 fr = mat3(instanceMatrix);
    vec3 spot = instanceMatrix[3].xyz;
    float size2 = max(dot(fr[0], fr[0]), 1e-3);
    if (batchExtra > 2.5 && batchExtra < 3.5) {
      // posts whip at the top
      vec3 push = transpose(fr) * blastPush(spot, 8.0, 1.3) / size2;
      transformed.xz += clamp(push.xz * 0.011 * position.y * position.y, -0.6, 0.6);
    } else {
      // cars rock on their springs: the body, not the wheels
      vec3 push = transpose(fr) * blastPush(spot, 10.5, 2.2) / size2;
      vec2 lean = clamp(vec2(push.z * 0.11, push.x * 0.22), -0.17, 0.17);
      float down = (1.0 - smoothstep(1.5, 13.0, distance(spot.xz, uWash.xz))) * uWash.w;
      lean += down * 0.012 * vec2(sin(uTime * 27.0 + spot.x), sin(uTime * 33.0 + spot.z));
      if (batchExtra > ${PACKED - 1}.0) {
        float code = floor((batchExtra - ${PACKED}.0) / 32.0 + 0.001);
        lean += (vec2(mod(code, 256.0), floor(code / 256.0)) - 128.0) * ${(LEAN / 127).toFixed(7)};
      }
      transformed.y += (lean.x * position.z + lean.y * position.x) * smoothstep(0.3, 0.75, position.y);
    }
  }
#endif`;
/** trees, in the same place; hgt: height above the stiff part of the trunk */
export const SWAY_MOVE = /* glsl */ `
          vec3 gale = blastPush(instanceMatrix[3].xyz, 3.4, 0.9);
          if (dot(gale, gale) > 1e-6) {
            mat3 gm = mat3(instanceMatrix);
            transformed += transpose(gm) * vec3(gale.x, -0.1 * length(gale.xz), gale.z) * 0.055 * hgt * hgt / max(dot(gm[0], gm[0]), 1e-3);
            if (aKind > 4.5 && aKind < 5.5) transformed += normal * sin(uTime * 21.0 + position.y * 5.0) * 0.1 * min(1.0, length(gale));
          }`;
/** (vBrake: how bright the brake lights are) */
export const BRAKE_LIGHT = /* glsl */ `
          vBrake = batchExtra < 1.5 ? batchExtra : batchExtra > ${PACKED - 1}.0 ? mod(batchExtra - ${PACKED}.0, 32.0) / 31.0 : 0.0;
          if (uAlarm.z > 0.0 && distance(instanceMatrix[3].xz, uAlarm.xy) < 0.5) vBrake = step(0.5, fract(uAlarm.z * 1.6)) * 1.6;`;
