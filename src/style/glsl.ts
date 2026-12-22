/**
 * The painterly look's shader functions (DESIGN.md), as plain GLSL functions with no
 * uniforms, derivatives or built-ins of the pipeline: everything comes in as arguments.
 * That keeps them testable: scripts/glsl-cpu.ts type-checks and runs this very source
 * without a GPU (see scripts/preview-painterly.ts, which draws preview pictures).
 *
 * `b` is always the pixel's Bayer value (0..1), `fw` the world size of a pixel along
 * each axis. Colours are linear. All edges are hard; the 4x4 Bayer pattern is the only
 * dither used, and only on gradients and transitions, never on a flat face.
 *
 * At full resolution (SMOOTH) the picture can hold more, so the same functions paint
 * finer: gradients run smooth instead of dithered, and glass, water and metal pick up
 * the sunset (pEnv).
 */
import * as THREE from 'three';
import { PAL } from './palette';
import { SMOOTH, SUNSET_DIR } from './Style';

const f = (n: number) => (Number.isInteger(n) ? n.toFixed(1) : String(+n.toFixed(5)));
/** sRGB hex -> linear vec3 literal */
export function col(hex: number) {
  const c = new THREE.Color(hex);
  return `vec3(${f(c.r)}, ${f(c.g)}, ${f(c.b)})`;
}
/** pick the full-resolution or the big-pixel version of a line of GLSL */
const pick = (smooth: string, pixel: string) => (SMOOTH ? smooth : pixel);
const sun3 = new THREE.Vector3(...SUNSET_DIR).normalize();
export const SUN_GLSL = `vec3(${f(sun3.x)}, ${f(sun3.y)}, ${f(sun3.z)})`;
const sunAz = new THREE.Vector2(SUNSET_DIR[0], SUNSET_DIR[2]).normalize();

/** Bayer matrix, noise, flat light bands and haze: goes into every shader. */
export const G_CORE = /* glsl */ `
float pBayer2(vec2 a) { a = floor(a); return fract(a.x * 0.5 + a.y * a.y * 0.75); }
// 4x4 Bayer matrix, one cell per pixel: 1/32 .. 31/32
float pBayer(vec2 fc) { return pBayer2(0.5 * fc) * 0.25 + pBayer2(fc) + 0.03125; }
// x (0..1) cut into n flat steps; w = share of each step that dithers into the next
float pSteps(float x, float n, float w, float b) {
  ${pick('if (n > 0.0) return x;', '')}
  float q = x * n;
  float r = clamp((fract(q) - 1.0 + w) / max(w, 0.001), 0.0, 1.0);
  return (floor(q) + (r > b ? 1.0 : 0.0)) / n;
}
// hard threshold whose edge breaks up over a width w
float pCut(float x, float edge, float w, float b) { return ${pick('smoothstep(edge - w * 0.5, edge + w * 0.5, x + b * 0.0001)', 'x > edge + (b - 0.5) * w ? 1.0 : 0.0')}; }
float pHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float pNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 g = fract(p);
  g = g * g * (3.0 - 2.0 * g);
  return mix(mix(pHash(i), pHash(i + vec2(1.0, 0.0)), g.x), mix(pHash(i + vec2(0.0, 1.0)), pHash(i + vec2(1.0, 1.0)), g.x), g.y);
}
/*
 * Light in flat bands. sun = N.L x shadow. Lit: lighter and warmer; mid: the colour
 * itself; shadow: shifted to lilac, never black, with a little shape left in it from
 * the sky (tops lighter, sides away from the sun darker).
 */
vec3 pToon(vec3 base, float sun, vec3 n, float bands, float b) {
  float s = sun + (b - 0.5) * 0.08;
  vec3 lit = base * vec3(1.4, 1.1, 0.78) + vec3(0.05, 0.02, 0.0);
  float az = dot(n.xz, vec2(${f(sunAz.x)}, ${f(sunAz.y)}));
  float fill = ${pick('0.88 + 0.26 * n.y + 0.14 * az', 'n.y > 0.55 ? 1.12 : (az > 0.05 ? 0.95 : 0.76)')};
  vec3 dark = (base * vec3(0.44, 0.4, 0.62) + ${col(PAL.fill)} * 0.055) * fill;
  ${pick('if (bands < 9.0) return mix(mix(dark, base, smoothstep(0.08, 0.24, sun)), lit, smoothstep(0.52, 0.7, sun));', '')}
  if (bands < 2.5) return s > 0.3 ? mix(base, lit, 0.6) : dark;
  if (s > 0.62) return lit;
  if (bands > 3.5 && s > 0.47) return mix(base, lit, 0.45);
  if (s > 0.16) return base;
  return dark;
}
/* Distance haze: the far city turns to flat lilac shapes, in dithered steps. */
vec3 pHaze(vec3 c, float d, float b) {
  float t = clamp((d - 110.0) / 1750.0, 0.0, 1.0);
  float k = pSteps(0.95 * pow(t, 0.72), 10.0, 0.4, b);
  return mix(c, mix(${col(PAL.farCity)}, ${col(PAL.haze)}, smoothstep(600.0, 1700.0, d)), k);
}
/* The sky's colour right at the horizon, where sea, haze and sky all meet. */
vec3 pHorizon(vec3 dir) {
  vec2 az = normalize(dir.xz + vec2(0.0001, 0.0));
  float a = acos(clamp(dot(az, ${SUN_GLSL}.xz), -1.0, 1.0));
  float glow = clamp(1.0 - a / 0.62, 0.0, 1.0);
  return mix(${col(PAL.skyHorizon)}, ${col(0xffd2a0)}, glow * glow * 0.75) + ${col(0xffc58e)} * exp(-a * 11.0) * 0.55;
}
/* The same with a direction: the air glows peach toward the sun, and lies thicker near the ground. */
vec3 pAir(vec3 c, float d, vec3 dir, float height, float b) {
  float t = clamp((d - 90.0) / 1750.0, 0.0, 1.0);
  float k = min(0.95 * pow(t, 0.72) * mix(1.12, 0.82, smoothstep(0.0, 190.0, height)), 0.96);
  vec3 air = mix(${col(PAL.farCity)}, ${col(PAL.haze)}, smoothstep(600.0, 1700.0, d));
  float to = max(dot(normalize(dir.xz + vec2(0.0001, 0.0)), vec2(${f(sunAz.x)}, ${f(sunAz.y)})), 0.0);
  air = mix(air, ${col(0xf6bd8e)}, pow(to, 4.0) * 0.72);
  c = mix(c, air, pSteps(k, 10.0, 0.4, b));
  // the last stretch melts into the sky, so the world has no visible end
  return mix(c, pHorizon(dir), smoothstep(1100.0, 3100.0, d));
}
/* What a mirror sees: the sunset sky, a hard horizon, the dusky city below. */
vec3 pEnv(vec3 r) {
  float y = max(r.y, 0.0);
  vec3 sky = y < 0.28 ? mix(${col(0xffc58e)}, ${col(PAL.skyMid)}, y / 0.28) : mix(${col(PAL.skyMid)}, ${col(PAL.skyTop)}, (y - 0.28) / 0.72);
  float to = max(dot(r, ${SUN_GLSL}), 0.0);
  sky += ${col(PAL.sun)} * (pow(to, 5.0) * 0.45 + pow(to, 60.0) * 1.6);
  vec3 low = mix(${col(0x6a5e90)}, ${col(PAL.ink)}, clamp(-r.y * 1.5, 0.0, 1.0));
  return mix(low, sky, smoothstep(-0.05, 0.04, r.y));
}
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

/** Sunset sky: dithered gradient, brushed streaks up high, puffy clouds near the horizon. */
export const G_SKY = /* glsl */ `
float pNoise3(vec3 p) {
  float i = floor(p.z);
  float g = fract(p.z);
  g = g * g * (3.0 - 2.0 * g);
  return mix(pNoise(p.xy + i * 37.17), pNoise(p.xy + (i + 1.0) * 37.17), g);
}
float pPuff(vec3 q) {
  return ${pick('pNoise3(q) * 0.55 + pNoise3(q * 2.1 + 5.3) * 0.28 + pNoise3(q * 4.6 + 9.1) * 0.17', 'pNoise3(q) * 0.62 + pNoise3(q * 2.1 + 5.3) * 0.38')};
}
vec3 pSky(vec3 d, vec3 sun, float time, float b) {
  float y = d.y;
  ${pick('if (y <= 0.0) return pHorizon(d);', `if (y < -0.004) return ${col(PAL.haze)};`)}
  // gradient: peach at the horizon, lilac, violet overhead
  float g = pSteps(clamp(pow(max(y, 0.0), 0.62) * 1.18, 0.0, 1.0), 12.0, 1.0, b);
  vec3 c = g < 0.42 ? mix(${col(PAL.skyHorizon)}, ${col(PAL.skyMid)}, g / 0.42) : mix(${col(PAL.skyMid)}, ${col(PAL.skyTop)}, (g - 0.42) / 0.58);
  // the sun's glow: a few wide dithered rings
  float a = acos(clamp(dot(d, sun), -1.0, 1.0));
  float glow = pSteps(clamp(1.0 - a / 0.62, 0.0, 1.0), 6.0, 1.0, b);
  c = mix(c, ${col(0xffd2a0)}, glow * glow * 0.75);
  vec2 az = d.xz / max(length(d.xz), 0.001);
  // long brushed streaks high up, drifting slowly
  float up = smoothstep(0.17, 0.3, y) * (1.0 - smoothstep(0.62, 0.85, y));
  float st = pNoise3(vec3(az * 1.7 + time * 0.002, y * 26.0)) * 0.6 + pNoise3(vec3(az * 4.6 - time * 0.003, y * 58.0)) * 0.4;
  ${pick(`{
    // full resolution: finer, wind-combed wisps with soft ends
    vec3 w = vec3(az * 2.6 + time * 0.002, y * 21.0);
    w += (pNoise3(w * 0.7 + 3.0) - 0.5) * 1.3;
    st = pNoise3(w) * 0.5 + pNoise3(w * vec3(2.3, 2.3, 2.9)) * 0.3 + pNoise3(w * vec3(5.1, 5.1, 7.3)) * 0.2;
  }`, '')}
  float streak = ${pick('smoothstep(0.47, 0.66, st * up)', 'pCut(st * up, 0.53, 0.09, b)')};
  c = mix(c, mix(${col(PAL.streak)}, ${col(PAL.skyMid)}, ${pick('smoothstep(0.32, 0.56, y)', 'step(0.45, y)')}), streak * ${pick('0.8', '0.85')});
  // stacked puffs near the horizon, flat underneath, lit from the sun's side
  float h = y - 0.015;
  if (h > 0.0 && h < 0.24) {
    vec3 q = vec3(az * 4.2 + time * 0.0016, y * 13.0);
    float cover = 0.5 + h * 1.15 + smoothstep(0.03, 0.0, h) * 0.3;
    ${pick('/* billows: smaller lumps on the big shapes, pushed about by a swirl */ q.xy += (vec2(pNoise3(q * 1.3 + 11.0), pNoise3(q * 1.3 + 23.0)) - 0.5) * 0.5;', '')}
    float dens = pPuff(q)${pick(' + (pNoise3(q * 9.5 + 2.0) - 0.5) * 0.09 + (pNoise3(q * 21.0) - 0.5) * 0.035', '')};
    ${pick(`{
      vec2 side = sun.xz - az * dot(sun.xz, az);
      float over = pPuff(q + vec3(side * 0.32, 0.42));
      float body = smoothstep(cover - 0.004, cover + 0.035, dens);
      float litUp = smoothstep(-0.035, 0.075, dens - over);
      vec3 shade = mix(${col(PAL.cloudShade)}, ${col(PAL.skyMid)}, 0.45);
      vec3 puff = mix(shade, ${col(PAL.cloudLight)}, litUp);
      // thin edges catch the sun
      puff = mix(puff, ${col(0xffe9c4)}, (1.0 - smoothstep(cover, cover + 0.1, dens)) * (0.35 + 0.65 * smoothstep(1.4, 0.2, a)));
      c = mix(c, puff, body * smoothstep(0.24, 0.2, h) * 0.95);
      dens = 0.0;
    }`, '')}
    if (dens > cover + (b - 0.5) * 0.045) {
      // toward the sun and upward the cloud thins out: that side is lit
      vec2 side = sun.xz - az * dot(sun.xz, az);
      float over = pPuff(q + vec3(side * 0.32, 0.42));
      c = over + (b - 0.5) * 0.06 < dens - 0.02 ? ${col(PAL.cloudLight)} : mix(${col(PAL.cloudShade)}, ${col(PAL.skyMid)}, 0.42);
    }
  }
  // the sun itself: a hard-edged disc
  ${pick(`c += ${col(0xffc58e)} * exp(-a * 11.0) * 0.55;
  c = mix(c, ${col(0xfff6dc)} * 2.4, smoothstep(0.047, 0.042, a));`, `if (a < 0.05) c = ${col(PAL.skySun)};
  if (a < 0.038) c = ${col(0xfff6dc)};`)}
  return c;
}
`;

const D = {
  // per district: old town, business, residential, industrial, waterfront
  dark: [0x4a3440, 0x2e3a55, 0x5e5584, 0x3f4252, 0x3f6288],
  light: [0x8a6a72, 0x7284b0, 0x9a90c4, 0x7c8496, 0xb4d2e4],
  trim: [0xf2e2c4, 0xe9ecf2, 0xf4ebe4, 0x5a5f70, 0xf2f5f8],
  roof: [0x5a3a2e, 0x4a5270, 0x8f7fa3, 0x6e7480, 0x7f9db2],
};
const byDistrict = (a: number[]) =>
  `(dist < 0.5 ? ${col(a[0])} : dist < 1.5 ? ${col(a[1])} : dist < 2.5 ? ${col(a[2])} : dist < 3.5 ? ${col(a[3])} : ${col(a[4])})`;

/** Last touches on the finished full-resolution picture (after the glow is added). */
export const G_GRADE = /* glsl */ `
vec3 pGrade(vec3 c, vec2 uv) {
  // lights brighter than the screen fade toward white and keep their hue
  float m = max(c.r, max(c.g, c.b));
  if (m > 1.0) c = mix(c / m, vec3(1.0), clamp((m - 1.0) * 0.3, 0.0, 1.0));
  // a little more contrast and colour
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = max(mix(vec3(l), c, 1.1), vec3(0.0));
  c = mix(c, c * c * (3.0 - 2.0 * c), 0.12);
  vec2 q = uv - 0.5;
  return clamp(c * (1.0 - 0.34 * smoothstep(0.16, 0.6, dot(q, q))), 0.0, 1.0);
}
`;

/** Building facades: big painted shapes, block windows, a cornice, shopfronts, roofs. */
export const G_FACADE = /* glsl */ `
vec3 pTrim(float dist) { return ${byDistrict(D.trim)}; }
vec3 pPaneDark(float dist) { return ${byDistrict(D.dark)}; }
vec3 pPaneLight(float dist) { return ${byDistrict(D.light)}; }
vec3 pAccent(float r) {
  return r < 0.22 ? ${col(PAL.red)} : r < 0.42 ? ${col(PAL.green)} : r < 0.6 ? ${col(PAL.neonOrange)} : r < 0.8 ? ${col(0x5a8fbe)} : ${col(0xe8b84a)};
}
// window bay width and storey height, in whole numbers per wall
vec2 pGrid(float len, float style, float dist) {
  float want = dist > 2.5 && dist < 3.5 ? 5.4 : 3.6;
  return vec2(len / max(1.0, floor(len / want + 0.5)), style > 1.5 ? 3.9 : 3.5);
}
// the window cell a point is in (xy) and how far along the wall and up its centre is (zw)
vec4 pPane(vec3 w, vec3 n, vec3 c, vec3 s, float style, float dist) {
  bool alongZ = abs(n.x) > 0.5;
  float len = alongZ ? s.z : s.x;
  float u = (alongZ ? w.z - c.z : w.x - c.x) + len * 0.5;
  vec2 g = pGrid(len, style, dist);
  vec2 id = floor(vec2(u, w.y - c.y) / g);
  return vec4(id, (id.x + 0.5) * g.x - len * 0.5, (id.y + 0.5) * g.y);
}
vec3 pRoof(vec3 w, vec3 c, vec3 s, float style, float dist, float seed, vec3 base, float mp) {
  vec2 rel = abs(w.xz - c.xz);
  float edge = min(s.x * 0.5 - rel.x, s.z * 0.5 - rel.y);
  vec3 r = ${byDistrict(D.roof)};
  if (style > 2.5) return base;
  r *= 0.86 + 0.28 * fract(seed * 7.7);
  // a couple of big brushed patches, or sawtooth sheds in the industrial district
  if (dist > 2.5 && dist < 3.5) r *= fract(w.x / 7.0) < 0.5 ? 1.18 : 0.86;
  else if (mp < 1.2) r *= pNoise(vec2(w.x * 0.09, w.z * 0.35) + seed * 40.0) > 0.58 ? 1.14 : 1.0;
  if (${pick('true', 'false')}) {
    // felt laid in long strips, each a shade off its neighbour, with a lapped seam
    float strip = s.x > s.z ? w.z - c.z : w.x - c.x;
    float run = s.x > s.z ? w.x - c.x : w.z - c.z;
    float sid = floor(strip / 2.1);
    if (mp < 0.5) {
      float near = 1.0 - smoothstep(0.1, 0.5, mp);
      r *= 1.0 + (pHash(vec2(sid, seed * 31.0)) - 0.5) * 0.16 * near;
      float seam = abs(fract(strip / 2.1) - 0.5) * 2.1;
      if (seam > 1.0) r *= 1.0 - 0.22 * (1.0 - smoothstep(0.03, 0.12, mp));
      if (abs(fract(run / 9.0 + pHash(vec2(sid, 3.0))) - 0.5) * 9.0 < 0.05) r *= 1.0 - 0.22 * (1.0 - smoothstep(0.03, 0.12, mp));
      // patches where it was mended, and shallow puddles holding the sky
      vec2 pi = floor(w.xz / 3.7);
      vec2 pf = abs(fract(w.xz / 3.7) - 0.5);
      if (pHash(pi + seed * 13.0) > 0.9 && pf.x < 0.3 && pf.y < 0.22) r *= mix(1.0, 0.8, near);
      float wet = pNoise(w.xz * 0.21 + seed * 70.0) + 0.12 * pNoise(w.xz * 1.3);
      r = mix(r, r * 0.6 + ${col(PAL.skyMid)} * 0.16, smoothstep(0.86, 0.9, wet) * near);
    }
    // dusk and grime gather along the raised edge
    r *= mix(vec3(0.66, 0.62, 0.76), vec3(1.0), smoothstep(0.2, 2.6, edge));
    return r;
  }
  return edge < 0.9 ? mix(r, pTrim(dist), 0.55) : r;
}
/*
 * w: world position, n: normal, c: centre of the box's base, s: its size.
 * info: style, district, seed, broken (1 = this pane was shattered).
 * view: direction from the camera to this point.
 * glow comes back as light the wall gives off itself (lit windows).
 */
vec3 pFacade(vec3 w, vec3 n, vec3 c, vec3 s, vec4 info, vec3 base, vec3 fw, vec3 view, float b, inout vec3 glow) {
  float style = info.x;
  float dist = info.y;
  float seed = info.z;
  if (abs(n.y) > 0.5) return pRoof(w, c, s, style, dist, seed, base, max(fw.x, fw.z));
  if (style > 2.5) return base;
  bool alongZ = abs(n.x) > 0.5;
  float len = alongZ ? s.z : s.x;
  float u = (alongZ ? w.z - c.z : w.x - c.x) + len * 0.5;
  float h = w.y - c.y;
  float top = s.y - h;
  float mpx = alongZ ? fw.z : fw.x;
  float mp = max(mpx, fw.y);
  bool rich = ${pick('true', 'false')};
  float side = n.x * 1.7 + n.z * 2.9;
  bool tall = s.y > 42.0;
  vec3 trim = pTrim(dist);
  vec3 paneD = pPaneDark(dist);
  vec3 paneL = pPaneLight(dist);

  // --- the wall: a few big painted shapes
  vec3 wall = base;
  if (tall) {
    // wide vertical bands, and a darker foot with a brushed edge
    float n1 = max(2.0, floor(len / 11.0 + 0.5));
    float k = fract(u / len * n1);
    wall *= k < 0.34 ? 1.13 : 1.0;
    float foot = s.y * 0.3 + pNoise(vec2(floor(u * 0.5), seed * 50.0)) * s.y * 0.12;
    if (h < foot) wall *= vec3(0.86, 0.84, 0.94);
  } else {
    // horizontal belts
    if (h < s.y * 0.38) wall *= vec3(0.9, 0.86, 0.9);
  }
  // brush strokes: along the height on towers, along the street on low buildings
  if (mp < 0.9) {
    float br = tall ? pNoise(vec2(u * 0.75, h * 0.055) + seed * 31.0) : pNoise(vec2(u * 0.11, h * 1.1) + seed * 31.0);
    wall *= br > 0.68 ? 1.08 : br < 0.3 ? 0.92 : 1.0;
  }
  // close up: courses of brick on the old walls, wide panel joints on the others
  if (rich && style < 1.5 && mp < 0.05) {
    bool brick = dist < 0.5 || (dist > 2.5 && dist < 3.5);
    vec2 bs = brick ? vec2(0.52, 0.19) : vec2(2.4, 1.17);
    vec2 bp = vec2(u, h) / bs;
    bp.x += 0.5 * mod(floor(bp.y), 2.0);
    float near = 1.0 - smoothstep(0.02, 0.05, mp);
    wall *= 1.0 + (pHash(floor(bp) + seed) - 0.5) * (brick ? 0.24 : 0.07) * near;
    vec2 jt = min(fract(bp), 1.0 - fract(bp)) * bs;
    if (min(jt.x, jt.y) < (brick ? 0.013 : 0.022)) wall *= mix(1.0, 0.8, near);
  }
  // corners and feet of buildings sink into dusk
  if (rich && c.y < 0.5) wall *= mix(vec3(0.7, 0.66, 0.8), vec3(1.0), smoothstep(-1.0, min(14.0, s.y * 0.5), h));

  // --- street level: shopfronts, awnings, dark doorways
  if (c.y < 0.5 && h < 4.4 && s.y > 7.0) {
    vec3 stone = mix(wall, paneD, 0.38);
    if (mp > 0.7) return stone;
    float sw = len / max(1.0, floor(len / 5.2 + 0.5));
    float sid = floor(u / sw);
    float x = u - sid * sw;
    float r = pHash(vec2(sid + side, seed * 91.0));
    float r2 = fract(r * 17.3);
    if (h > 3.75) return h > 4.0 ? trim : wall * 0.7;
    if (dist > 2.5 && dist < 3.5) {
      // roller doors in painted strips
      if (x > 0.6 && x < sw - 0.6 && h < 3.4) return mix(r < 0.5 ? ${col(0x8b4a2e)} : ${col(0x6e7480)}, paneD, fract(h / 0.9) < 0.5 ? 0.0 : 0.25);
      return stone;
    }
    vec3 accent = pAccent(r2);
    if (r > 0.3 && h > 2.75 && x > 0.3 && x < sw - 0.3) return (fract(x / 1.3) < 0.5 ? accent : trim) * (rich ? mix(0.72, 1.05, smoothstep(2.75, 3.6, h)) : 1.0);
    if (abs(x - sw * 0.5) < 0.8 && r < 0.3 && h < 2.7) return ${col(PAL.ink)};
    if (x > 0.55 && x < sw - 0.55 && h > 0.6 && h < 2.75 && r > 0.3) {
      if (r > 0.52) {
        glow = mix(${col(PAL.neonOrange)}, ${col(PAL.window)}, pCut(h, 1.35, 1.1, b));
        // goods in the window, and a bar across it
        if (rich && h < 1.0 + 0.55 * pHash(vec2(floor(x / 0.55), sid + seed))) glow *= vec3(0.62, 0.42, 0.4);
        if (rich && (abs(h - 2.25) < 0.05 || abs(fract(x / 1.6) - 0.5) < 0.03)) glow *= 0.35;
        return vec3(0.0);
      }
      return h < 1.6 ? paneD : mix(paneD, paneL, 0.4);
    }
    return stone;
  }

  // --- cornice: one light band along the top, with its shadow under it
  float cor = clamp(s.y * 0.035, 0.9, 2.4);
  if (top < cor) return trim;
  if (top < cor * 1.6 + 0.2) return wall * vec3(0.72, 0.68, 0.8);

  // --- windows: one block of colour each
  vec2 g = pGrid(len, style, dist);
  // far away, windows are painted in bigger blocks (two by two) so they stay readable
  if (min(g.x / max(mpx, 0.0001), g.y / max(fw.y, 0.0001)) < 4.5) g *= 2.0;
  vec2 cell = vec2(u, h) / g;
  vec2 id = floor(cell);
  vec2 q = cell - id;
  float r = pHash(id + vec2(seed * 57.0 + side, side * 3.0));
  bool curtain = style > 1.5;
  bool office = dist > 0.5 && dist < 1.5;
  vec2 lo = vec2(0.25, 0.27);
  vec2 hi = vec2(0.75, 0.83);
  float kind = fract(seed * 13.3);
  if (curtain) {
    if (kind < 0.4) { lo = vec2(0.17, 0.0); hi = vec2(0.83, 0.86); }
    else if (kind < 0.7) { lo = vec2(0.0, 0.3); hi = vec2(1.0, 0.94); }
    else { lo = vec2(0.12, 0.2); hi = vec2(0.88, 0.9); }
  } else if (dist > 2.5 && dist < 3.5) {
    lo = vec2(0.14, 0.4);
    hi = vec2(0.86, 0.84);
  } else if (dist > 1.5 && dist < 2.5) {
    lo = vec2(0.27, 0.2);
    hi = vec2(0.73, 0.84);
  }
  bool inside = q.x > lo.x && q.x < hi.x && q.y > lo.y && q.y < hi.y;
  // panes smaller than a few pixels dissolve into one flat tone for the whole wall
  float px = min(g.x * (hi.x - lo.x) / max(mpx, 0.0001), g.y * (hi.y - lo.y) / max(fw.y, 0.0001));
  float share = (hi.x - lo.x) * (hi.y - lo.y);
  vec3 flatTone = mix(wall, paneD, share * (curtain ? 0.75 : 0.5));
  if ((px - 1.7) / 0.8 < b) return flatTone;

  if (inside) {
    if (info.w > 0.5) {
      // shattered: a dark hole with pale splinters left in the frame
      vec2 e = min(q - lo, hi - q) / (hi - lo);
      return min(e.x, e.y) < 0.05 + 0.16 * pHash(floor(q * 9.0) + id) ? ${col(PAL.waterDash)} : ${col(PAL.ink)};
    }
    // lit rooms: warm, a little deeper in tone toward the sill (dithered)
    float lit = curtain ? 0.13 : (dist > 2.5 && dist < 3.5 ? 0.08 : 0.2);
    if (r > 1.0 - lit) {
      glow = mix(${col(0xf2a45c)}, ${col(PAL.window)}, px > 5.0 ? pCut(q.y, 0.45, 0.35, b) : 1.0);
      if (rich) {
        // every room its own lamp: warmer, paler or dimmer, some with curtains or a shelf
        float r3 = fract(r * 91.7);
        glow *= mix(vec3(1.0, 0.78, 0.6), vec3(1.0, 1.05, 1.2), r3) * (0.62 + 0.5 * fract(r * 37.1));
        vec2 e = (q - lo) / (hi - lo);
        if (px > 7.0 && !curtain) {
          if (r3 > 0.45 && abs(e.x - 0.5) > 0.27) glow *= vec3(0.62, 0.42, 0.38);
          if (abs(e.x - 0.5) < 0.035 || abs(e.y - 0.62) < 0.03) glow *= 0.25;
        }
        if (px > 9.0 && curtain && e.y < 0.2 + 0.25 * pHash(vec2(floor(e.x * 5.0), id.y + id.x * 7.0))) glow *= vec3(0.5, 0.36, 0.36);
      }
      return vec3(0.0);
    }
    vec3 pane = r < 0.28 ? mix(paneD, paneL, 0.35) : paneD;
    // big towers: one broad brushed sweep of reflected sky down the glass
    if (curtain) {
      float sweep = pNoise(vec2(u * 0.075 + h * 0.03, seed * 23.0 + side));
      if (sweep > 0.6) pane = mix(paneD, paneL, 0.85);
    }
    if (rich) {
      // glass mirrors the sunset; every pane hangs a hair out of true, so the picture breaks up
      vec3 tilt = vec3(pHash(id + seed) - 0.5, pHash(id + seed + 7.0) - 0.5, pHash(id + seed + 3.0) - 0.5) * (curtain ? 0.05 : 0.09);
      vec3 rf = reflect(view, normalize(n + tilt));
      float fz = pow(1.0 - clamp(-dot(view, n), 0.0, 1.0), 3.0);
      // low down, the street's other side stands in the way of the sky
      float open = smoothstep(4.0, 55.0, w.y + rf.y * 60.0);
      vec3 mir = mix(mix(paneD, ${col(0x6a5e90)}, 0.5), pEnv(rf), open);
      pane = mix(pane, mir, clamp((curtain ? 0.42 : 0.2) + 0.6 * fz, 0.0, 0.9));
      glow += ${col(PAL.sun)} * pow(max(dot(rf, ${SUN_GLSL}), 0.0), 90.0) * open * 0.9;
      vec2 e = (q - lo) / (hi - lo);
      if (px > 8.0 && !curtain && (abs(e.x - 0.5) < 0.04 || abs(e.y - 0.62) < 0.03)) pane = mix(wall, trim, 0.6) * 0.8;
      if (px > 8.0 && !curtain && e.x < 0.1) pane *= 0.7;
    }
    // the top of the opening sits in shadow
    if (px > 7.0 && q.y > hi.y - 0.12) pane *= 0.62;
    return pane;
  }
  // a painted frame around each opening
  if (rich && !curtain && px > 8.0) {
    vec2 out2 = max(lo - q, q - hi) * g;
    float o = max(out2.x, out2.y);
    if (o < 0.14) return mix(wall, trim, 0.62);
    // a string course every third storey, with its shadow
    float sc = mod(h, g.y * 3.0);
    if (id.y > 0.5 && sc < 0.3) return mix(wall, trim, 0.4);
    if (id.y > 0.5 && sc > g.y * 3.0 - 0.22) return wall * 0.8;
  }
  // homes: balconies as painted boxes on every other bay
  if (dist > 1.5 && dist < 2.5 && !curtain && mp < 0.35) {
    if (mod(id.x + floor(seed * 9.0), 2.0) < 0.5 && id.y > 0.5 && q.x > 0.08 && q.x < 0.92) {
      if (q.y < 0.2 && q.y > 0.03) return mix(trim, pAccent(fract(seed * 5.1)), 0.3);
    }
  }
  // sills on old masonry, steel lines on the towers
  if (!curtain && mp < 0.2 && q.x > lo.x - 0.05 && q.x < hi.x + 0.05 && q.y > lo.y - 0.12 && q.y < lo.y) return mix(wall, trim, 0.7);
  if (office && curtain && q.y >= hi.y && kind > 0.4) return mix(wall, trim, 0.35);
  return wall;
}
`;

/** Streets, sidewalks, parks and squares. */
export const G_STREET = /* glsl */ `
// painted brush strokes: long along the first axis, a step lighter or darker
float pBrush(vec2 p, float l, float w) {
  float n = pNoise(vec2(p.x / l, p.y / w));
  return n > 0.68 ? 1.1 : n < 0.3 ? 0.9 : 1.0;
}
vec3 pGrass(vec2 p, float mp) {
  vec3 c = ${col(PAL.grass)};
  float n = pNoise(p * 0.07);
  c *= n > 0.58 ? vec3(1.18, 1.12, 0.9) : n < 0.36 ? vec3(0.78, 0.84, 0.9) : vec3(1.0);
  if (mp < 0.6) c *= pBrush(vec2(p.x + p.y, p.y - p.x), 3.2, 0.7);
  // fallen leaves gather in patches
  if (mp < 0.16) {
    vec2 li = floor(p * 2.6);
    float lr = pHash(li);
    if (lr > 1.35 - pNoise(p * 0.16 + 40.0)) {
      // one small pointed leaf, turned any way, somewhere in its cell
      vec2 lp = (fract(p * 2.6) - 0.5 - (vec2(pHash(li + 5.0), pHash(li + 9.0)) - 0.5) * 0.4) / 2.6;
      float la = lr * 97.0;
      lp = vec2(lp.x * cos(la) + lp.y * sin(la), lp.y * cos(la) - lp.x * sin(la));
      if (abs(lp.y) < 0.055 * (1.0 - pow(abs(lp.x) / 0.11, 1.6)) && abs(lp.x) < 0.11) c = mix(c, fract(lr * 31.0) > 0.5 ? ${col(PAL.autumn[0])} : ${col(PAL.autumn[2])}, 1.0 - smoothstep(0.06, 0.16, mp));
    }
  }
  return c;
}
vec3 pRoad(vec2 p, float pitch, float halfCity, float street, vec2 fw) {
  vec2 q = p + halfCity;
  vec2 f = q - pitch * floor(q / pitch + 0.5);
  float hw = street * 0.5;
  bool inX = abs(f.x) < hw;
  bool inZ = abs(f.y) < hw;
  vec3 c = ${col(PAL.road)};
  float mp = max(fw.x, fw.y);
  if (inX == inZ) return mp < 0.8 ? c * pBrush(p, 5.0, 2.2) : c;
  float across = inX ? f.x : f.y;
  float along = inX ? p.y : p.x;
  float pa = inX ? fw.x : fw.y; // pixel size across the road
  float toCross = (inX ? abs(f.y) : abs(f.x)) - hw;
  // strokes run along the road
  if (pa < 0.7) c *= pBrush(vec2(along, across), 16.0, 1.1);
  // markings are painted thick, and dropped (not thinned) once they'd be under a pixel
  float t = max(0.17, pa * 0.55);
  if (pa > 0.75) return c;
  bool line = false;
  if (toCross > 4.9) {
    line = abs(across) < t;
    line = line || (abs(abs(across) - 4.6) < t * 0.8 && fract(along / 9.0) < 0.45);
    line = line || abs(abs(across) - hw + 0.6) < t * 0.7;
  }
  // bold crosswalks
  if (toCross > 0.5 && toCross < 4.1 && abs(across) < hw - 0.7) line = fract(across / 1.7) < 0.55;
  return line ? ${col(PAL.paint)} : c;
}
// kind: 0 sidewalk, 1 park, 2 square. rel: position from the block's centre
vec3 pPave(vec2 p, vec2 rel, vec2 halfSize, float kind, bool top, vec2 fw) {
  if (!top) return ${col(PAL.curb)};
  float edge = min(halfSize.x - abs(rel.x), halfSize.y - abs(rel.y));
  float mp = max(fw.x, fw.y);
  if (edge < 0.38) return ${col(PAL.curb)};
  if (kind > 0.5 && kind < 1.5 && edge > 2.8) return pGrass(p, mp);
  vec3 c = kind > 0.5 ? ${col(PAL.plaza)} : ${col(PAL.sidewalk)};
  if (kind > 1.5) {
    // squares: big two-tone rings
    float r = length(rel);
    if (fract(r / 6.0) < 0.5) c *= vec3(0.86, 0.82, 0.88);
  } else if (mp < 0.7) {
    // big slabs, each a step lighter or darker
    float s = pHash(floor(p / 3.0));
    c *= s > 0.7 ? 1.07 : s < 0.25 ? 0.92 : 1.0;
  }
  return c;
}
`;

/** Light from the street lamps and shop windows, falling on the ground. */
export const G_POOLS = /* glsl */ `
// lamps stand along every block at 22% and 78% of each side, reaching over the kerb
float pLamps(vec2 p, float pitch, float halfCity, float street) {
  vec2 a = mod(p + halfCity, pitch) - street * 0.5; // from the block's corner
  float len = pitch - street;
  vec2 along = min(abs(a - len * 0.22), abs(a - len * 0.78));
  vec2 off = min(abs(a + 1.15), abs(a - len - 1.15));
  float d = min(length(vec2(along.x, off.y)), length(vec2(along.y, off.x)));
  float k = max(0.0, 1.0 - d / 7.5);
  return k * k;
}
`;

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

/** Thruster jet: flat layers of colour with a ragged, dithered edge. */
export const G_PLUME = /* glsl */ `
vec4 pPlume(vec3 ro, vec3 rd, float t0, float t1, float nozzleR, float power, float boost, float time, float seed, float b) {
  float best = 9.0;
  float at = 0.0;
  for (int i = 0; i < 14; i++) {
    vec3 p = ro + rd * mix(t0, t1, (float(i) + 0.5) / 14.0);
    float a = clamp(-p.y, 0.0, 1.0);
    float wob = pNoise(vec2(a * 5.0 - time * 14.0, seed)) - 0.5;
    float r = length(p.xz / nozzleR + wob * a * 1.2);
    // the flame's radius: as wide as the nozzle, swelling, then closing to a point
    float e = (1.0 + a * 1.5) * sqrt(max(0.0, 1.0 - a)) * (0.85 + 0.35 * wob);
    float k = r / max(e, 0.001);
    if (k < best) { best = k; at = a; }
  }
  ${pick(`{
    // full resolution: gas glows through soft layers, white-hot in the middle
    float ht = (1.0 - best) * (1.2 - at) + power * 0.06;
    if (boost > 0.3) ht += 0.35 * boost * pow(0.5 + 0.5 * cos(at * 27.0 - 1.0), 6.0) * (1.0 - smoothstep(0.3, 0.6, best)) * (1.0 - at);
    vec3 g = mix(${col(0xe0552a)}, ${col(PAL.neonOrange)}, smoothstep(0.02, 0.2, ht));
    g = mix(g, ${col(PAL.window)}, smoothstep(0.18, 0.42, ht));
    g = mix(g, ${col(0xfff6dc)}, smoothstep(0.42, 0.7, ht));
    return vec4(g * (1.0 + 1.5 * smoothstep(0.15, 0.8, ht)), (1.0 - smoothstep(0.3, 1.1, best)) * (1.0 - 0.85 * smoothstep(0.5, 1.0, at)));
  }`, '')}
  float edge = best + (b - 0.5) * 0.35;
  if (edge > 1.0) return vec4(0.0);
  float heat = (1.0 - best) * (1.15 - at) + power * 0.06;
  if (boost > 0.3 && fract(at * 4.5 - 0.1) < 0.28 && best < 0.45 && at < 0.8) heat += 0.4;
  vec3 c = heat > 0.55 ? ${col(0xfff6dc)} : heat > 0.3 ? ${col(PAL.window)} : heat > 0.1 ? ${col(PAL.neonOrange)} : ${col(0xb5452e)};
  return vec4(c, 1.0);
}
`;
