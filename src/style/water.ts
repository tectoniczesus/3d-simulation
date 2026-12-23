import { col, pick } from './glsl';
import { PAL } from './palette';

/**
 * The sea: broad painted swells in three tones that mirror the sunset, highlight dashes,
 * a glittering sun road, clear shallows and foam washing along the wall, and calm flat
 * tones far away (nothing is drawn smaller than a few pixels, so nothing shimmers).
 */
export const G_WATER = /* glsl */ `
// level of one octave of sliver sizes for a pixel footprint
float pLevel(float x) { return exp2(floor(log2(max(x, 0.01)))); }
// flat slivers of light: q.x runs across the view, q.y into it; size = one cell; share = how many are lit
float pSliver(vec2 q, vec2 size, float share, float time) {
  vec2 g = q / size;
  float row = floor(g.y);
  g.x += pHash(vec2(row, size.y)) * 17.0;
  vec2 id = vec2(floor(g.x), row);
  float h = pHash(id + size);
  if (h > share) return 0.0;
  float r = fract(h * 91.7 + 0.37);
  vec2 f = fract(g) - vec2(0.5, 0.3 + 0.4 * r);
  float x = f.x / (0.24 + 0.24 * fract(r * 7.0));
  float d = abs(f.y) / 0.19 + x * x;
  // each one swells and dies in its own time
  return (1.0 - smoothstep(0.6, 1.15, d)) * smoothstep(-0.7, 0.1, sin(time * (1.1 + r) + r * 40.0));
}
// slivers sized to the pixel: a few pixels long, one or two thick, at any distance and angle
float pSlivers(vec2 p, vec2 turn, vec2 fw, float len, float share, float time) {
  vec2 q = vec2(p.y * turn.x - p.x * turn.y, dot(p, turn));
  float fu = abs(turn.y) * fw.x + abs(turn.x) * fw.y;
  float fv = abs(turn.x) * fw.x + abs(turn.y) * fw.y;
  float wide = pLevel(max(fu * len, len * 0.11));
  float l = log2(max(fv * 1.5, 0.45));
  float deep = exp2(floor(l));
  float t = smoothstep(0.6, 1.0, fract(l));
  float a = pSliver(q, vec2(wide, deep), share, time) * (1.0 - t);
  if (t > 0.0) a = max(a, pSliver(q + 31.7, vec2(wide, deep * 2.0), share, time) * t);
  return a;
}
// shore: metres out from the sea wall; foam: 0..1 from wakes and thruster wash; dir: view direction
vec3 pWater(vec2 p, float shore, vec3 dir, vec3 sun, float foam, float time, vec2 fw, float b) {
  // (fw is widened by the caller: about two and a half real pixels at full resolution)
  float mp = max(fw.x, fw.y);
  float fine = 1.0 - smoothstep(1.2, 4.0, mp); // small waves
  float broad = 1.0 - smoothstep(5.0, 22.0, mp); // swells
  vec2 sd = normalize(sun.xz);
  // swells run across the sunset wind; two slow noises bend them so no stretches look alike
  vec2 q = vec2(p.y * sd.x - p.x * sd.y, dot(p, sd));
  float warp = pNoise(p * 0.016 + time * 0.012);
  float big = pNoise(p * vec2(0.0034, 0.0071) + time * 0.003);
  float s1 = pNoise(vec2(q.x * 0.036, q.y * 0.078 - time * 0.13) + warp * 3.0);
  float s2 = fine > 0.0 ? pNoise(vec2(q.x * 0.13 + q.y * 0.03, q.y * 0.29 - time * 0.34) + warp * 6.0 + s1 * 1.5) : 0.5;
  float near = 1.0 - smoothstep(0.25, 1.0, mp);
  float s3 = near > 0.0 ? pNoise(vec2(q.x * 0.42 - q.y * 0.08, q.y * 0.9 - time * 0.85) + s2 * 2.5) : 0.5;

  vec2 vd = normalize(dir.xz + vec2(0.0001, 0.0));
  float toSun = max(dot(vd, sd), 0.0);
  float flatView = 1.0 - smoothstep(0.45, 0.85, -dir.y); // no glare looking straight down
  float road = pow(toSun, 60.0) * flatView;
  float warm = pow(toSun, 9.0) * flatView;

  // --- body colour: one calm blue, the huge patches only just showing
  vec3 c = mix(${col(PAL.waterMid)}, ${col(PAL.waterDeep)}, 0.4 + 0.22 * (smoothstep(0.3, 0.72, big) - 0.5) * smoothstep(20.0, 260.0, shore));
  // soft-edged waves in three sizes: a lit back, a shaded front
  float soft = 0.05 + min(mp, 6.0) * 0.012;
  float up1 = smoothstep(0.6 - soft, 0.6 + soft, s1) * broad;
  float down1 = (1.0 - smoothstep(0.4 - soft, 0.4 + soft, s1)) * broad;
  float up2 = smoothstep(0.62 - soft, 0.62 + soft, s2) * fine;
  float down2 = (1.0 - smoothstep(0.38 - soft, 0.38 + soft, s2)) * fine;
  c = mix(c, ${col(0x4470a6)}, up1 * 0.32 + up2 * 0.36);
  c = mix(c, ${col(0x152c56)}, down1 * 0.25 + down2 * 0.3);
  float up3 = smoothstep(0.64, 0.74, s3) * near;
  c = mix(c, ${col(0x6890c0)}, up3 * 0.35);
  c = mix(c, ${col(0x172e58)}, (1.0 - smoothstep(0.27, 0.37, s3)) * near * 0.28);
  // crests: short lips lying across the wind, bent and broken by the noises (no closed rings)
  float ridge = sin(q.y * 1.55 - time * 1.5 + s1 * 9.0 + warp * 11.0 + s2 * 2.0);
  float run = smoothstep(0.44, 0.62, s2) * fine * (1.0 - smoothstep(0.5, 2.2, mp));
  float cut = smoothstep(-0.1, 0.6, sin(q.x * 0.55 + warp * 23.0 - s1 * 7.0 + q.y * 0.21)); // into short arcs
  float lip = smoothstep(0.74 - soft, 0.95, ridge) * run * cut;
  c = mix(c, ${col(0x172e58)}, smoothstep(0.55, 0.95, -ridge) * run * 0.22);

  // --- the sky lies on the water: more the flatter you look, tipped by the waves
  float tip = (s1 - 0.5) * 0.12 * broad + (s2 - 0.5) * 0.17 * fine + (s3 - 0.5) * 0.1 * near;
  vec3 wn = normalize(vec3(sd.x * tip, 1.0, sd.y * tip));
  vec3 rf = reflect(dir, wn);
  rf.y = abs(rf.y) + 0.06;
  float fz = pow(1.0 - clamp(-dot(dir, wn), 0.0, 1.0), 3.0);
  c = mix(c, pEnv(normalize(rf)), 0.04 + 0.56 * fz);
  // lips catch the light: rose toward the sunset, pale lilac elsewhere
  c = mix(c, mix(${col(PAL.skyMid)}, ${col(0xf0a088)}, smoothstep(0.02, 0.4, warm)), lip * (0.28 + 0.24 * warm));
  c = mix(c, ${col(PAL.skyMid)}, smoothstep(0.55, 0.72, big) * 0.12 * (1.0 - broad * 0.6));

  // --- shallows: clear green-blue by the wall, sand and rock showing through
  float wob = 0.5;
  if (shore < 48.0) {
    wob = pNoise(p * 0.085 + time * 0.05);
    float depth = smoothstep(2.0, 20.0 + 18.0 * wob, shore);
    vec3 bed = ${col(0x5a9ea6)};
    if (mp < 3.5) {
      float rock = pNoise(p * 0.27 + vec2(wob * 1.5, 0.0));
      bed = mix(bed, ${col(0x356a80)}, smoothstep(0.66, 0.76, rock) * 0.65);
      bed = mix(bed, ${col(0x82c0bc)}, (1.0 - smoothstep(0.24, 0.38, rock)) * 0.5);
    }
    c = mix(mix(bed, c, 0.22 + 0.2 * up2), c, depth);
    c = mix(c, ${col(PAL.waterShallow)}, (1.0 - depth) * depth);
  }

  // --- the sun's road: a warm column, brightest far off, covered in flat slivers
  c = mix(c, ${col(0xff9a5a)}, road * (0.24 + 0.2 * up2 + 0.1 * up1));
  c = mix(c, ${col(0xf7ae82)}, warm * 0.14);
  float horizon = 1.0 - smoothstep(0.015, 0.22, -dir.y);
  c = mix(c, ${col(0xffe2a8)}, pow(toSun, 220.0) * horizon * 0.75);
  if (mp < 45.0) {
    // slivers lie across the view: the nearest two of twelve directions, cross-faded
    float turns = acos(clamp(dot(vd, sd), -1.0, 1.0)) * sign(vd.y * sd.x - vd.x * sd.y + 0.000001) * 1.90986;
    float i = floor(turns);
    float t = smoothstep(0.3, 0.7, turns - i);
    float a0 = i * 0.523599;
    float a1 = a0 + 0.523599;
    vec2 t0 = sd * cos(a0) + vec2(-sd.y, sd.x) * sin(a0);
    vec2 t1 = sd * cos(a1) + vec2(-sd.y, sd.x) * sin(a1);
    float fade = 1.0 - smoothstep(12.0, 45.0, mp);
    float share = 0.02 + 0.05 * up1 + 0.04 * up2; // a few pale dashes everywhere
    float glit = road * 0.8 + warm * 0.1; // many small ones in the road, thinning outward
    float dash = 0.0;
    float spark = 0.0;
    if (t < 1.0) {
      dash = pSlivers(p, t0, fw, 5.5, share, time) * (1.0 - t);
      if (glit > 0.02) spark = pSlivers(p + 57.3, t0, fw, 2.6, glit, time * 2.2) * (1.0 - t);
    }
    if (t > 0.0) {
      dash = max(dash, pSlivers(p, t1, fw, 5.5, share, time) * t);
      if (glit > 0.02) spark = max(spark, pSlivers(p + 57.3, t1, fw, 2.6, glit, time * 2.2) * t);
    }
    c = mix(c, mix(${col(PAL.waterDash)}, ${col(0xffc090)}, smoothstep(0.02, 0.45, warm)), dash * fade * ${pick('0.6', '1.0')} * (1.0 - road));
    c = mix(c, mix(${col(0xffc888)}, ${col(0xfff4cc)}, smoothstep(0.1, 0.7, road)), spark * fade);
  }
  // far out the road stays as a plain glow
  c = mix(c, ${col(0xffbe86)}, road * smoothstep(8.0, 30.0, mp) * 0.45);

  // --- foam: a ragged line at the wall, and broad broken ones washing in and out along it
  float white = 0.0;
  if (shore < 18.0 && mp < 12.0) {
    float n = pNoise(p * 0.085 + vec2(time * 0.05, 0.0)); // long stretches along the shore
    float torn = pNoise(p * 0.75 - time * 0.2);
    float w = mp * 0.3;
    float tide = sin(time * 0.75 + n * 4.0);
    float edge = 0.9 + 1.8 * n + 0.7 * tide;
    white = 1.0 - smoothstep(edge, edge + 0.6 + w, shore);
    float line = 7.5 + 2.6 * tide + 1.4 * (wob - 0.5);
    float thick = 0.3 + 0.55 * torn;
    float broken = smoothstep(0.28, 0.44, n) * smoothstep(0.08, 0.3, torn);
    white = max(white, (1.0 - smoothstep(thick * 0.6, thick + w, abs(shore - line))) * broken * 0.7);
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
