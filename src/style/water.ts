import { col, pick } from './glsl';
import { PAL } from './palette';

/** The sea: two flat blues, short slow highlight dashes, dithered foam. */
export const G_WATER = /* glsl */ `
// one layer of short dashes on a grid of rows; k scales it up with distance
float pDash(vec2 p, float k, float time, float share) {
  vec2 q = p / k;
  float row = floor(q.y / 2.6);
  float x = q.x + pHash(vec2(row, 3.0)) * 19.0 + time * (0.25 + 0.35 * pHash(vec2(row, 8.0)));
  float id = floor(x / 9.0);
  float r = pHash(vec2(id, row) + k);
  if (r > share) return 0.0;
  float life = fract(time * 0.07 + r * 91.0);
  float len = (2.0 + 5.0 * fract(r * 47.0)) * sin(life * 3.1416);
  float fx = fract(x / 9.0) * 9.0;
  float fy = fract(q.y / 2.6) * 2.6;
  return fx > 1.0 && fx < 1.0 + len && fy > 1.0 && fy < 1.62 ? 1.0 : 0.0;
}
// shore: metres out from the sea wall; foam: 0..1 from wakes and thruster wash; dir: view direction
vec3 pWater(vec2 p, float shore, vec3 dir, vec3 sun, float foam, float time, vec2 fw, float b) {
  float big = pNoise(p * vec2(0.006, 0.013) + time * 0.004);
  vec3 c = mix(${col(PAL.waterMid)}, ${col(PAL.waterDeep)}, pCut(big + smoothstep(60.0, 500.0, shore) * 0.25, 0.6, ${pick('0.16', '0.05')}, b));
  float wob = pNoise(p * 0.09 + time * 0.05);
  c = mix(${col(PAL.waterShallow)}, c, pCut(shore, 9.0 + wob * 14.0, 3.0, b));
  // highlight dashes: always at least a couple of pixels thick, thicker (and fewer) far away
  float mp = max(fw.x, fw.y);
  float k = exp2(max(0.0, ceil(log2(max(mp, 0.01) * 2.4))));
  vec2 vd = normalize(dir.xz + vec2(0.0001, 0.0));
  vec2 sd = normalize(sun.xz);
  float path = smoothstep(0.93, 0.995, dot(vd, sd)); // the sun's road across the water
  ${pick(`{
    // slow swells tilt the surface; at a low angle it mirrors the sunset
    vec2 sw = vec2(pNoise(p * 0.055 + time * 0.11) + 0.5 * pNoise(p * 0.21 - time * 0.2), pNoise(p * 0.055 + 31.0 - time * 0.09) + 0.5 * pNoise(p * 0.21 + 57.0 + time * 0.17)) - 0.75;
    vec3 wn = normalize(vec3(sw.x * 0.22, 1.0, sw.y * 0.22));
    vec3 rf = reflect(dir, wn);
    rf.y = abs(rf.y);
    float fz = pow(1.0 - clamp(-dot(dir, wn), 0.0, 1.0), 3.0);
    c *= 0.9 + 0.3 * (sw.x + sw.y);
    c = mix(c, pEnv(rf), 0.05 + 0.7 * fz);
  }`, '')}
  if (k < 40.0) {
    float d = pDash(vec2(p.x + p.y * 0.15, p.y), k, time, 0.2 + path * 0.45);
    if (d > 0.5) c = path > 0.3 ? ${col(PAL.skySun)} : (shore < 200.0 ? ${col(PAL.waterDash)} : mix(c, ${col(PAL.waterDash)}, 0.55));
  } else ${pick(`c = mix(c, ${col(PAL.skySun)}, path * 0.5)`, `if (path * 0.55 > b) c = ${col(PAL.skySun)}`)};
  // foam at the waterline, and whatever the suit churned up
  float edge = 1.0 - smoothstep(0.0, 2.0 + 3.5 * wob, shore);
  float fo = max(foam, edge * (0.55 + 0.6 * pNoise(p * 0.5 + time * 0.25)));
  return ${pick(`mix(c, ${col(PAL.foam)}, smoothstep(0.3, 0.75, fo) * 0.9)`, `fo > b * 0.9 + 0.08 ? ${col(PAL.foam)} : c`)};
}
`;
