import { col, SUN_GLSL } from './glsl';
import { PAL } from './palette';

/** Polished surfaces (needs G_CORE before it). Goes into every lit shader. */
export const G_METAL = /* glsl */ `
/* Polished metal and lacquer over the flat bands. v: toward the camera. */
vec3 pMetal(vec3 c, vec3 base, vec3 n, vec3 v, float sun, float metal, float rough) {
  vec3 r = reflect(-v, n);
  float k = metal * (1.0 - rough * 0.75);
  float edge = 1.0 - clamp(dot(n, v), 0.0, 1.0);
  float lit = smoothstep(0.05, 0.3, sun);
  float sky = smoothstep(-0.06, 0.04, r.y);
  // what faces the ground goes deep and keeps its own hue: no grey-lilac wash over it
  vec3 o = c * (1.0 - 0.34 * k * (1.0 - sky));
  // the sky is reflected above the horizon only, tinted by the lacquer
  o = mix(o, base * pEnv(r) * 1.7 + c * 0.4, 0.5 * k * sky);
  // a hard-edged strip of sunset along the horizon, strongest toward the sun
  float strip = sky * (1.0 - smoothstep(0.2, 0.27, r.y));
  float toward = max(dot(r.xz, ${SUN_GLSL}.xz), 0.0);
  o += (base * 0.85 + vec3(0.025, 0.02, 0.015)) * ${col(0xffc58e)} * strip * k * (0.2 + 0.7 * toward) * (0.55 + 0.45 * lit);
  // the sun itself: a crisp spot with a little spill, and a thin rim where the surface turns away
  float s = max(dot(r, ${SUN_GLSL}), 0.0);
  // (small and dimmer on satin paint, or a whole flat panel such as a wing lights up at once)
  float spot = smoothstep(0.972, 0.99, s) * (1.0 - rough);
  o += ${col(PAL.lamp)} * (spot + pow(s, mix(48.0, 24.0, rough)) * 0.22) * lit * k;
  return o + pEnv(r) * smoothstep(0.62, 0.95, edge) * 0.22 * k;
}
`;
