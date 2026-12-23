import { col, pick } from './glsl';
import { PAL } from './palette';

/**
 * The sea: broad painted swells in three tones that mirror the sunset, highlight dashes,
 * a glittering sun road, clear shallows and foam washing along the wall, and calm flat
 * tones far away (nothing is drawn smaller than a few pixels, so nothing shimmers).
 */
export const G_WATER = /* glsl */ `
// one layer of short dashes on wandering rows; k scales it up with distance
float pDash(vec2 p, float k, float time, float share) {
  vec2 q = p / k;
  q.y += 2.4 * pNoise(q * vec2(0.055, 0.09));
  float row = floor(q.y / 2.6);
  float x = q.x + pHash(vec2(row, 3.0)) * 19.0 + time * (0.25 + 0.35 * pHash(vec2(row, 8.0))) / k;
  float id = floor(x / 9.0);
  float r = pHash(vec2(id, row) + k * 0.37);
  if (r > share) return 0.0;
  float life = fract(time * 0.07 + r * 91.0);
  float len = (2.0 + 5.0 * fract(r * 47.0)) * sin(life * 3.1416);
  float fx = fract(x / 9.0) * 9.0 - 1.0;
  float fy = fract(q.y / 2.6) * 2.6 - 1.0 - 0.8 * fract(r * 13.0);
  if (fx <= 0.0 || fx >= len) return 0.0;
  // pointed ends, like a stroke of a flat brush
  float thick = 0.62 * min(1.0, 0.35 + 1.6 * min(fx, len - fx) / len);
  return 1.0 - smoothstep(thick * 0.3, thick * 0.5 + 0.03, abs(fy - 0.31));
}
// dashes of the size that suits the pixel, cross-faded from one size to the next (no rings)
float pDashes(vec2 p, float mp, float time, float share) {
  float l = max(0.0, log2(max(mp, 0.01) * 2.4));
  float k = exp2(floor(l));
  float t = smoothstep(0.55, 1.0, fract(l));
  float a = pDash(p, k, time, share) * (1.0 - t);
  if (t > 0.0) a = max(a, pDash(p + 71.3, k * 2.0, time, share) * t);
  return a;
}
// shore: metres out from the sea wall; foam: 0..1 from wakes and thruster wash; dir: view direction
vec3 pWater(vec2 p, float shore, vec3 dir, vec3 sun, float foam, float time, vec2 fw, float b) {
  // (fw is widened by the caller: about two and a half real pixels at full resolution)
  float mp = max(fw.x, fw.y);
  float fine = 1.0 - smoothstep(1.8, 6.0, mp); // small swells
  float broad = 1.0 - smoothstep(7.0, 30.0, mp); // long swells
  // long uneven crests, bent by a slow warp so that no two stretches look alike
  float warp = pNoise(p * 0.011 + time * 0.012);
  vec2 q = vec2(p.x * 0.8 + p.y * 0.6, p.y * 0.8 - p.x * 0.6);
  float s1 = pNoise(vec2(q.x * 0.058 - time * 0.13, q.y * 0.014) + warp * 2.6);
  float s2 = fine > 0.0 ? pNoise(vec2(q.x * 0.21 - time * 0.36, q.y * 0.045 + time * 0.04) + warp * 5.0) : 0.5;
  // ragged, brushed edges up close (not round blobs)
  if (mp < 2.0) s2 += (pNoise(vec2(q.x * 0.9 - time * 0.7, q.y * 0.21)) - 0.5) * 0.22 * (1.0 - smoothstep(0.6, 2.0, mp));
  float swell = 0.5 + (s1 - 0.5) * 0.72 * broad + (s2 - 0.5) * 0.56 * fine;
  // huge soft patches: the only thing left to see from very high up
  float patch1 = pNoise(p * vec2(0.0034, 0.0071) + vec2(time * 0.003, warp * 0.9));

  vec2 vd = normalize(dir.xz + vec2(0.0001, 0.0));
  vec2 sd = normalize(sun.xz);
  float toSun = max(dot(vd, sd), 0.0);
  float flatView = 1.0 - smoothstep(0.45, 0.85, -dir.y); // no glare looking straight down
  float road = pow(toSun, 70.0) * flatView;
  float warm = pow(toSun, 9.0) * flatView;

  // --- three tones: trough, body, crest
  float soft = 0.014 + min(mp, 6.0) * 0.007;
  float crest = smoothstep(0.585 - soft, 0.585 + soft, swell);
  float trough = 1.0 - smoothstep(0.415 - soft, 0.415 + soft, swell);
  vec3 c = mix(${col(PAL.waterMid)}, ${col(PAL.waterDeep)}, 0.28 + 0.5 * smoothstep(0.34, 0.68, patch1) * smoothstep(20.0, 260.0, shore));
  c = mix(c, ${col(0x17305a)}, trough * 0.6);
  c = mix(c, ${col(0x4a78b0)}, crest * 0.65);
  // thin strokes along the small swells, lighter on one side and darker on the other
  float stroke = smoothstep(0.64, 0.64 + soft * 2.0, s2) * fine;
  float shade = (1.0 - smoothstep(0.34 - soft * 2.0, 0.34, s2)) * fine;
  c = mix(c, ${col(0x5f8cc0)}, stroke * 0.42);
  c = mix(c, ${col(0x142a52)}, shade * 0.32);

  // --- the sky lies on the water: more the flatter you look, lilac on the faces of the swells
  vec2 sw = vec2((s1 - 0.5) * broad, (s2 - 0.5) * fine * 1.25);
  vec3 wn = normalize(vec3(sw.x * 0.2 + sw.y * 0.14, 1.0, sw.y * 0.2 - sw.x * 0.1));
  vec3 rf = reflect(dir, wn);
  rf.y = abs(rf.y) + 0.06;
  float fz = pow(1.0 - clamp(-dot(dir, wn), 0.0, 1.0), 3.0);
  c = mix(c, pEnv(normalize(rf)), 0.04 + 0.58 * fz);
  // crests toward the sunset turn rose and peach, their backs stay blue
  c = mix(c, ${col(0xe89a86)}, max(crest, stroke * 0.7) * (0.12 + 0.55 * warm) * (0.25 + 0.75 * fz));
  c = mix(c, ${col(PAL.skyMid)}, smoothstep(0.55, 0.7, patch1) * 0.16 * (1.0 - broad * 0.5));

  // close up: short brush strokes riding on the swells
  if (mp < 0.8) {
    float s3 = pNoise(vec2(q.x * 0.85 - time * 0.9, q.y * 0.26) + s2 * 3.0);
    float near = 1.0 - smoothstep(0.2, 0.8, mp);
    c = mix(c, c * 1.22 + ${col(PAL.skyMid)} * 0.05, smoothstep(0.66, 0.7, s3) * near);
    c = mix(c, c * 0.8, (1.0 - smoothstep(0.29, 0.33, s3)) * near);
  }

  // --- shallows: clear green-blue by the wall, sand and rock showing through
  float wob = pNoise(p * 0.085 + time * 0.05);
  if (shore < 48.0) {
    float depth = smoothstep(2.0, 20.0 + 18.0 * wob, shore);
    vec3 bed = ${col(0x5a9ea6)};
    if (mp < 3.5) {
      float rock = pNoise(p * 0.23) + 0.4 * pNoise(p * 0.71);
      bed = mix(bed, ${col(0x356a80)}, smoothstep(0.8, 0.88, rock) * 0.8);
      // light wobbling over the bottom in a loose net
      float net = abs(pNoise(p * 0.42 + vec2(time * 0.22, wob * 2.0)) - 0.5);
      bed = mix(bed, ${col(0xa8d8cc)}, (1.0 - smoothstep(0.015, 0.05, net)) * (1.0 - smoothstep(0.7, 3.5, mp)) * 0.42);
    }
    c = mix(mix(bed, c, 0.18), c, depth);
    c = mix(c, ${col(PAL.waterShallow)}, (1.0 - depth) * depth);
  }

  // --- the sun's road: a warm column broken into glitter by the swells
  c = mix(c, ${col(0xff9a5a)}, road * (0.2 + 0.4 * crest + 0.1 * (1.0 - trough)));
  c = mix(c, ${col(0xf7ae82)}, warm * 0.14);

  // --- highlight dashes catching the sunset
  if (mp < 40.0) {
    float fade = 1.0 - smoothstep(8.0, 36.0, mp);
    float d = pDashes(vec2(p.x + p.y * 0.15, p.y), mp, time, 0.12 + 0.2 * crest + warm * 0.2 + road * 0.55);
    vec3 dc = mix(${col(PAL.waterDash)}, ${col(0xffc090)}, smoothstep(0.02, 0.45, warm));
    dc = mix(dc, ${col(0xfff0c0)}, smoothstep(0.05, 0.6, road));
    c = mix(c, dc, d * fade * ${pick('(0.55 + 0.45 * max(road, crest))', '1.0')});
    // twinkling points in the road
    if (road > 0.02 && mp < 8.0) {
      float cs = 1.3 * max(0.6, exp2(ceil(log2(max(mp, 0.01) * 2.4))));
      vec2 g = p / cs;
      g.y += 0.5 * floor(g.x);
      vec2 id = floor(g);
      float h = pHash(id);
      if (h > 1.0 - road * 0.4) {
        float tw = smoothstep(0.55, 1.0, sin(time * (1.5 + 2.0 * fract(h * 31.0)) + h * 190.0));
        vec2 f = fract(g) - 0.5;
        float star = 1.0 - smoothstep(0.2, 0.34, abs(f.x) * 0.7 + abs(f.y));
        c = mix(c, ${col(0xfff6dc)}, star * tw);
      }
    }
  }
  // far out the road stays as a plain glow
  c = mix(c, ${col(0xffbe86)}, road * smoothstep(8.0, 30.0, mp) * 0.45);

  // --- foam: a ragged line at the wall and two more that wash in and out
  float white = 0.0;
  if (shore < 22.0 && mp < 12.0) {
    float n = pNoise(p * 0.21 + vec2(time * 0.09, 0.0));
    float n2 = pNoise(p * 0.9 - time * 0.2);
    float w = max(0.0, mp * 0.3);
    float tide = sin(time * 0.75 + n * 5.0);
    white = 1.0 - smoothstep(0.9 + 1.1 * n + 0.7 * tide, 1.5 + 1.1 * n + 0.7 * tide + w, shore);
    float l1 = 5.2 + 2.4 * tide + 2.4 * (n - 0.5);
    white = max(white, (1.0 - smoothstep(0.22, 0.4 + w, abs(shore - l1))) * smoothstep(0.24, 0.4, n2));
    float l2 = 11.0 + 3.2 * sin(time * 0.75 - 1.6 + n * 5.0) + 3.5 * (wob - 0.5);
    white = max(white, (1.0 - smoothstep(0.14, 0.3 + w, abs(shore - l2))) * smoothstep(0.42, 0.56, n2) * 0.7);
    white *= 1.0 - smoothstep(6.0, 12.0, mp);
  }
  // and whatever the suit churned up, torn into lacy patches
  if (foam > 0.0) {
    float lace = pNoise(p * 0.8 + time * 0.4) * 0.6 + pNoise(p * 2.3 - time * 0.7) * 0.4;
    white = max(white, smoothstep(0.32, 0.6, foam * (0.1 + 1.6 * lace)));
  }
  return ${pick(`mix(c, ${col(PAL.foam)}, white * 0.92)`, `white > b * 0.9 + 0.08 ? ${col(PAL.foam)} : c`)};
}
`;
