import { col, SUN_GLSL } from './glsl';
import { PAL } from './palette';

/** Polished surfaces (needs G_CORE before it). Goes into every lit shader. */
export const G_METAL = /* glsl */ `
/* Polished metal and lacquer over the flat bands. v: toward the camera. */
vec3 pMetal(vec3 c, vec3 base, vec3 n, vec3 v, float sun, float metal, float rough) {
  vec3 r = reflect(-v, n);
  float k = metal * (1.0 - rough * 0.75);
  float edge = pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 4.0);
  vec3 env = pEnv(r);
  vec3 o = mix(c, base * env * 2.1 + c * 0.25, 0.62 * k) + env * edge * 0.4 * k;
  float hot = pow(max(dot(r, ${SUN_GLSL}), 0.0), mix(90.0, 14.0, rough));
  return o + ${col(PAL.lamp)} * hot * smoothstep(0.05, 0.3, sun) * k * 1.3;
}
`;
