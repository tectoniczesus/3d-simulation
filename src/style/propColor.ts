import type { Prop } from '../world/Props';
import { col } from './glsl';
import { PAL } from './palette';
import { SMOOTH } from './Style';

/** Painterly colours of everything drawn with the prop material (see the vertex kinds in Props.ts). */
export const PROP_DECL = /* glsl */ `
varying float vKind;
varying vec3 vLeafP;
varying vec3 vInst;
varying float vBrake;
uniform float uTime;
`;
export const PROP_COLOR = /* glsl */ `
int pk = int(vKind + 0.5);
if (pk == 5) {
  // leaves: two flat tones of the tree's colour, light clumps over dark
  float leafT = vColor.g / max(vInst.g, 0.02);
  // up close, dabs of lighter and darker leaves; they melt together with distance
  vec2 lq = vec2(vLeafP.x + vLeafP.z * 0.62, vLeafP.y + vLeafP.z * 0.47 - vLeafP.x * 0.3);
  float lfw = max(fwidth(lq.x), fwidth(lq.y));
  float ln = pNoise(lq * 4.3) * 0.6 + pNoise(lq * 9.7 + 3.0) * 0.4;
  float leafDab = 1.0 + (smoothstep(0.52, 0.6, ln) * 0.26 - smoothstep(0.46, 0.38, ln) * 0.24) * (1.0 - smoothstep(0.05, 0.16, lfw));
  diffuseColor.rgb = vInst * ${SMOOTH ? 'mix(vec3(0.5, 0.46, 0.6), vec3(1.25, 1.18, 1.0), smoothstep(0.05, 0.3, leafT)) * leafDab' : '(leafT > 0.17 ? 1.12 : 0.74)'};
} else if (pk == 1) {
  diffuseColor.rgb = ${col(0x2e3a55)};
  shine = 1.0;
} else if (pk == 3) {
  glow = diffuseColor.r > diffuseColor.g * 3.0 ? ${col(PAL.red)} : ${col(PAL.lamp)};
  diffuseColor.rgb = vec3(0.0);
} else if (pk >= 6 && pk <= 8) {
  // traffic lights: 24 s cycle, the two directions half a cycle apart
  float t = mod(uTime + (vInst.r > 0.5 ? 12.0 : 0.0), 24.0);
  int on = t < 10.0 ? 8 : t < 12.5 ? 7 : 6;
  vec3 lampC = pk == 6 ? ${col(0xff5a40)} : pk == 7 ? ${col(PAL.window)} : ${col(0x7fe09a)};
  if (pk == on) glow = lampC;
  diffuseColor.rgb = pk == on ? vec3(0.0) : ${col(PAL.ink)};
} else if (pk == 9) {
  glow = ${col(0xff5a40)} * step(0.7, fract(uTime * 0.6 + vInst.g * 0.3));
  diffuseColor.rgb = ${col(PAL.red)};
} else if (pk == 10) {
  // lit signs: a little unevenness between them, and now and then one flickers
  glow = diffuseColor.rgb * 0.72;
  diffuseColor.rgb *= 0.25;
} else if (pk == 11) {
  // the second colour of a vehicle: dark over light paint, cream over dark
  float lum = dot(vInst, vec3(0.21, 0.72, 0.07));
  diffuseColor.rgb = mix(vInst, lum > 0.25 ? ${col(PAL.ink)} : ${col(0xf2e2c4)}, 0.74);
  shine = 0.45;
} else if (pk == 12) {
  // tail lights: a low glow, much hotter while braking
  glow = ${col(PAL.red)} * (0.75 + 1.8 * vBrake);
  diffuseColor.rgb = vec3(0.0);
} else {
  diffuseColor.rgb = max(diffuseColor.rgb, ${col(PAL.ink)}); // nothing is black
  shine = pk == 0 ? 0.5 : pk == 4 ? 0.55 : 0.0;
}
`;

export const CAR_COLORS = [0xe9ecf2, 0xe8c9b5, 0xc8402e, 0x4d5a7c, 0x7482a4, 0xe8b84a, 0x7fb8e0, 0x5fa56a, 0xb7aec8, 0x8b4a2e];

/** paint of a parked car; r: 0..1, fixed for this car */
export function vehicleColor(p: Prop, r: number) {
  return p.v === 4 ? p.c : CAR_COLORS[Math.floor(r * CAR_COLORS.length)];
}
