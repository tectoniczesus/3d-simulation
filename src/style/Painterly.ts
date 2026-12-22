/**
 * The painterly look (DESIGN.md): takes the scene the game builds and re-dresses it.
 *
 *  - installPainterlyShaders(): swaps three's physical lighting for flat light bands,
 *    its fog for dithered haze, soft shadows for hard dithered ones, and transparency
 *    for the Bayer pattern. Call before anything renders.
 *  - restyleLayout(): tree and car colours, before the meshes are built
 *  - restyleCity() / restyleHero(): painterly versions of the city's materials
 *  - PainterlySky, PixelPipeline: the sunset sky, and the low-resolution picture blown
 *    up in whole pixels
 *
 * None of this runs in the realistic style, whose code is unchanged.
 */
import * as THREE from 'three';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { FXAAShader } from 'three/examples/jsm/shaders/FXAAShader.js';
import { CONFIG } from '../config';
import { SHATTER_N, type CityLayout, type buildCityMeshes } from '../world/City';
import { WAKE_N } from '../world/Ocean';
import { districtAt, rnd, styleBuilding } from './districts';
import { col, G_CORE, G_FACADE, G_GRADE, G_POOLS, G_SKY, G_STREET, G_WATER } from './glsl';
import { PAL, RESIDENTIAL } from './palette';
import { PIXEL_ROWS, PIXELS, SMOOTH, SUNSET_DIR } from './Style';

type Shader = Parameters<THREE.Material['onBeforeCompile']>[0];
const SUN = `normalize(vec3(${SUNSET_DIR.map((v) => v.toFixed(4)).join(', ')}))`;

/** Replace text that has to be there: if a three update moves it, fail loudly. */
function swap(src: string, find: string, put: string) {
  if (!src.includes(find)) throw new Error(`painterly: shader text not found: ${find}`);
  return src.replace(find, () => put);
}

let installed = false;
export function installPainterlyShaders() {
  if (installed) return;
  installed = true;
  const C = THREE.ShaderChunk as Record<string, string>;
  C.common += G_CORE;

  // lighting: only add up how much sun reaches the surface (N.L x shadow)...
  C.lights_physical_pars_fragment += /* glsl */ `
void RE_Direct_Toon(const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight) {
  reflectedLight.directDiffuse += saturate(dot(geometryNormal, directLight.direction)) * directLight.color;
}
void RE_IndirectDiffuse_Toon(const in vec3 irradiance, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight) {}
void RE_IndirectSpecular_Toon(const in vec3 radiance, const in vec3 irradiance, const in vec3 clearcoatRadiance, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight) {}
#undef RE_Direct
#undef RE_IndirectDiffuse
#undef RE_IndirectSpecular
#define RE_Direct RE_Direct_Toon
#define RE_IndirectDiffuse RE_IndirectDiffuse_Toon
#define RE_IndirectSpecular RE_IndirectSpecular_Toon
#ifndef TOON_BANDS
  #define TOON_BANDS 3
#endif
`;
  // ...then turn it into flat bands. Transparent things become a Bayer pattern of solid pixels.
  C.opaque_fragment =
    /* glsl */ `
#ifdef STANDARD
{
  float tBayer = pBayer(gl_FragCoord.xy);
  vec3 tN = inverseTransformDirection(normal, viewMatrix);
  outgoingLight = pToon(diffuseColor.rgb, reflectedLight.directDiffuse.g, tN, float(TOON_BANDS), tBayer);
  ${SMOOTH ? `vec3 tV = inverseTransformDirection(normalize(vViewPosition), viewMatrix);
  if (metalnessFactor > 0.2) outgoingLight = pMetal(outgoingLight, diffuseColor.rgb, tN, tV, reflectedLight.directDiffuse.g, metalnessFactor, roughnessFactor);` : ''}
  #ifdef TOON_RIM
    // a thin warm edge of light on the hero
    float tRim = 1.0 - saturate(dot(normal, normalize(vViewPosition)));
    ${SMOOTH ? `outgoingLight += ${col(PAL.sun)} * smoothstep(0.55, 0.95, tRim) * smoothstep(-0.5, 0.3, dot(tN, ${SUN})) * 0.55;` : `if (tRim > 0.62 && dot(tN, ${SUN}) > -0.35) outgoingLight = mix(outgoingLight, ${col(PAL.sun)}, 0.6);`}
  #endif
  // (full resolution: lights go brighter than any surface can, which is what blooms)
  ${SMOOTH ? 'outgoingLight = min(outgoingLight, vec3(0.92)) + min(totalEmissiveRadiance, vec3(1.0)) * 1.5;' : 'outgoingLight += min(totalEmissiveRadiance, vec3(1.0));'}
}
#endif
${SMOOTH ? '' : `#ifndef OPAQUE
  if (diffuseColor.a <= pBayer(gl_FragCoord.xy)) discard;
  diffuseColor.a = 1.0;
#endif`}
` + C.opaque_fragment;
  C.fog_fragment = /* glsl */ `
#ifdef USE_FOG
#ifdef STANDARD
  vec3 aDir = inverseTransformDirection(-vViewPosition / length(vViewPosition), viewMatrix);
  gl_FragColor.rgb = pAir(gl_FragColor.rgb, vFogDepth, aDir, cameraPosition.y + aDir.y * length(vViewPosition), pBayer(gl_FragCoord.xy));
#else
  gl_FragColor.rgb = pHaze(gl_FragColor.rgb, vFogDepth, pBayer(gl_FragCoord.xy));
#endif
#endif
`;
  // hard shadows (one texel, no filtering), the edge broken up by a pixel or two of dither
  // (only three's basic shadow code reads `.r`; the filtered kinds don't, and aren't used here)
  C.shadowmap_pars_fragment = swap(
    C.shadowmap_pars_fragment,
    'texture2D( shadowMap, shadowCoord.xy ).r;',
    'texture2D( shadowMap, shadowCoord.xy + ( vec2( pBayer( gl_FragCoord.xy ), pBayer( gl_FragCoord.yx + 1.0 ) ) - 0.5 ) * 1.4 / shadowMapSize ).r;',
  );
}

/**
 * Give a material a painterly fragment shader. Its original hook still runs for the
 * vertex shader and the uniforms (positions, wind, wakes, shattering); only the colour
 * code is ours. `glow` is light the surface gives off.
 */
function repaint(mat: THREE.Material, key: string, declare: string, color: string, vertex?: (v: string) => string) {
  const original = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader: Shader, renderer) => {
    const probe = { ...shader, vertexShader: shader.vertexShader, fragmentShader: shader.fragmentShader } as Shader;
    original.call(mat, probe, renderer);
    shader.vertexShader = vertex ? vertex(probe.vertexShader) : probe.vertexShader;
    let f = swap(shader.fragmentShader, '#include <common>', `#include <common>\n${declare}`);
    f = swap(f, '#include <color_fragment>', `#include <color_fragment>\nvec3 glow = vec3(0.0);\nfloat shine = 0.0;\n${color}`);
    f = swap(f, '#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = shine;\nroughnessFactor = 0.25;');
    shader.fragmentShader = swap(f, '#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += glow;');
  };
  mat.customProgramCacheKey = () => `painterly-${key}`;
  mat.needsUpdate = true;
}

const FACADE_DECL = /* glsl */ `
uniform vec4 uShatter[${SHATTER_N}];
uniform vec4 uShatterT[${SHATTER_N / 4}];
uniform float uGlassTime;
uniform float uShockSpeed;
varying float vBroken;
varying vec3 vFW;
varying vec3 vFN;
varying float vStyle;
varying float vSeed;
varying vec3 vCenter;
varying vec3 vSize;
varying float vDist;
${G_FACADE}`;
const FACADE_COLOR = /* glsl */ `
vec3 fN = floor(normalize(vFN) + 0.5); // (buildings are square to the axes)
// interpolation leaves these a hair different in every pixel, and the hashes below turn a
// hair into noise (speckled windows): round them back to one value per building
float fSeed = floor(vSeed * 4096.0 + 0.5) / 4096.0;
vec3 fC = floor(vCenter * 64.0 + 0.5) / 64.0;
vec3 fS = floor(vSize * 64.0 + 0.5) / 64.0;
float fBroken = 0.0;
if (vBroken > 0.5 && abs(fN.y) < 0.5) {
  // has a shock wave reached this pane? (judged at the pane's centre, facing the blast)
  vec4 pane = pPane(vFW, fN, fC, fS, vStyle, vDist);
  vec3 wc = vec3(vFW.x, fC.y + pane.w, vFW.z);
  if (abs(fN.x) > 0.5) wc.z = fC.z + pane.z; else wc.x = fC.x + pane.z;
  for (int i = 0; i < ${SHATTER_N}; i++) {
    vec4 e = uShatter[i];
    if (e.w <= 0.0) break;
    vec3 dv = e.xyz - wc;
    float dl = length(dv);
    if (dot(dv, fN) > 0.0 && (uGlassTime - uShatterT[i / 4][i - (i / 4) * 4]) * uShockSpeed > dl && dl < e.w * (0.65 + 0.35 * pHash(pane.xy + vec2(float(i) * 1.3, fSeed)))) fBroken = 1.0;
  }
}
diffuseColor.rgb = pFacade(vFW, fN, fC, fS, vec4(vStyle, vDist, fSeed, fBroken), diffuseColor.rgb, fwidth(vFW), normalize(vFW - cameraPosition), pBayer(gl_FragCoord.xy), glow);
${SMOOTH ? 'glow *= 0.78;' : ''}
`;

const OCEAN_DECL = /* glsl */ `
uniform float uTime;
uniform float uLand;
uniform vec4 uWash;
uniform vec4 uWake[${WAKE_N}];
uniform float uWakeS[${WAKE_N}];
uniform vec3 uWakeBox;
varying vec3 vOW;
${G_WATER}`;
const OCEAN_COLOR = /* glsl */ `
vec2 op = vOW.xz;
float foam = 0.0;
// thruster downwash: a churning disc of white water
if (uWash.z > 0.0) {
  float wl = length(op - uWash.xy);
  float fall = 1.0 - smoothstep(0.0, uWash.w, wl);
  foam += fall * uWash.z * (0.45 + 0.75 * pNoise(op * 0.9 + uTime * 2.0));
  foam += step(0.72, sin(wl * 1.6 - uTime * 10.0)) * fall * uWash.z * 0.5;
}
// wake: rings spreading from the track make the V; foam lies along the track itself
if (uWakeBox.z > 0.0 && length(op - uWakeBox.xy) < uWakeBox.z) {
  for (int i = 0; i < ${WAKE_N}; i++) {
    float age = uTime - uWake[i].z;
    if (age < 0.0 || age > 14.0) continue;
    float l = length(op - uWake[i].xy);
    float x = (l - age * uWake[i].w) / (0.8 + age * 0.35);
    float s = uWakeS[i] * exp(-age * 0.28);
    foam += exp(-x * x) * s * 0.7 + (1.0 - smoothstep(0.0, 1.5 + age * 0.9, l)) * s * exp(-age * 0.45) * 1.3;
  }
}
diffuseColor.rgb = pWater(op, max(abs(op.x), abs(op.y)) - uLand, normalize(vOW - cameraPosition), ${SUN}, clamp(foam, 0.0, 1.0), uTime, fwidth(op) * ${(1 + (PIXEL_ROWS[PIXELS] / 270 - 1) * 0.5).toFixed(2)}, pBayer(gl_FragCoord.xy));
`;

const ROAD_DECL = /* glsl */ `
uniform float uPitch;
uniform float uHalf;
uniform float uStreet;
varying vec3 vRW;
${G_STREET}
${G_POOLS}`;
const ROAD_COLOR = `diffuseColor.rgb = pRoad(vRW.xz, uPitch, uHalf, uStreet, fwidth(vRW.xz));
${SMOOTH ? `glow = min(diffuseColor.rgb, vec3(0.26)) * ${col(PAL.window)} * pLamps(vRW.xz, uPitch, uHalf, uStreet) * 1.7;` : ''}`;

const WALK_DECL = /* glsl */ `
varying vec3 vSW;
varying vec3 vSN;
varying vec3 vSC;
varying vec3 vSS;
varying float vPark;
${G_STREET}
${G_POOLS}`;
const WALK_COLOR = `diffuseColor.rgb = pPave(vSW.xz, vSW.xz - vSC.xz, vSS.xz * 0.5, vPark, abs(vSN.y) > 0.5, fwidth(vSW.xz));
${SMOOTH ? `vec2 inn = vSS.xz * 0.5 - abs(vSW.xz - vSC.xz);
float wIn = min(inn.x, inn.y);
if (vPark < 0.5) diffuseColor.rgb *= mix(1.0, 0.74, smoothstep(1.4, 3.1, wIn)); // dusk gathers at the walls
glow = diffuseColor.rgb * ${col(PAL.window)} * pLamps(vSW.xz, vSS.x + ${CONFIG.city.streetWidth.toFixed(1)}, HALF_CITY, ${CONFIG.city.streetWidth.toFixed(1)}) * 0.95;
// shop windows spill light on the pavement
if (vPark < 0.5) glow += diffuseColor.rgb * ${col(PAL.neonOrange)} * smoothstep(0.6, 3.0, wIn) * smoothstep(0.42, 0.62, pNoise(vSW.xz * 0.19)) * 0.75;` : ''}`;

const PROP_DECL = /* glsl */ `
varying float vKind;
varying vec3 vLeafP;
varying vec3 vInst;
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
} else {
  diffuseColor.rgb = max(diffuseColor.rgb, ${col(PAL.ink)}); // nothing is black
  shine = pk == 0 ? 0.5 : pk == 4 ? 0.55 : 0.0;
}
`;

const CAR_COLORS = [0xe9ecf2, 0xe8c9b5, 0xc8402e, 0x4d5a7c, 0x7482a4, 0xe8b84a, 0x7fb8e0, 0x5fa56a, 0xb7aec8, 0x8b4a2e];
const GREENS = [0x7fa65a, 0x6f9650, 0x8fae5e];

/** Autumn trees and painted cars. Changes the layout's colours only, never positions. */
export function restyleLayout(layout: CityLayout) {
  for (const p of layout.props) {
    const r = rnd(p.x, p.z, 1);
    const r2 = rnd(p.x, p.z, 2);
    if (p.kind === 'tree' || p.kind === 'oak') {
      const green = districtAt(p.x, p.z, layout.halfSize) === RESIDENTIAL ? 0.55 : 0.35;
      p.c = r < green ? GREENS[Math.floor(r2 * GREENS.length)] : PAL.autumn[Math.floor(r2 * PAL.autumn.length)];
    } else if (p.kind === 'pine') p.c = 0x86a878;
    else if (p.kind === 'car' && p.v !== 4) p.c = CAR_COLORS[Math.floor(r * CAR_COLORS.length)];
    else if (p.kind === 'hydrant') p.c = PAL.red;
    else if (p.kind === 'bin') p.c = PAL.green;
  }
}

/** Painterly materials for everything buildCityMeshes and the bridge made. */
export function restyleCity(scene: THREE.Object3D, layout: CityLayout, city: ReturnType<typeof buildCityMeshes>) {
  // buildings: district palettes
  const n = layout.buildings.length;
  const dist = new Float32Array(n);
  const c = new THREE.Color();
  layout.buildings.forEach((b, i) => {
    const s = styleBuilding(b, layout);
    dist[i] = s.dist;
    city.buildings.setColorAt(i, c.setHex(s.color));
  });
  city.buildings.instanceColor!.needsUpdate = true;
  city.buildings.geometry.setAttribute('aDist', new THREE.InstancedBufferAttribute(dist, 1));

  // squares get their own paving (parks are already marked)
  const plazas = new Set(layout.plazas);
  const park = city.tiles.geometry.getAttribute('aPark') as THREE.InstancedBufferAttribute;
  layout.blocks.forEach((b, i) => plazas.has(b) && park.setX(i, 2));
  park.needsUpdate = true;

  const done = new Set<THREE.Material>();
  scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    const mat = mesh.material as THREE.MeshStandardMaterial | undefined;
    if (!mesh.isMesh || !mat || Array.isArray(mat)) return;
    if (o.name === 'railing') o.visible = false; // thinner than a pixel
    if (done.has(mat)) return;
    done.add(mat);
    if (o.name === 'promenade') mat.color.setHex(PAL.plaza);
    if (o.name === 'seawall') mat.color.setHex(0x8f9cb8);
    if (o.name === 'waterfront-park') {
      repaint(mat, 'grass', `varying vec3 vGW;\n${G_STREET}`, 'diffuseColor.rgb = pGrass(vGW.xz, max(fwidth(vGW.x), fwidth(vGW.z)));', (v) =>
        swap(
          swap(v, '#include <common>', '#include <common>\nvarying vec3 vGW;'),
          '#include <worldpos_vertex>',
          '#include <worldpos_vertex>\nvGW = (modelMatrix * vec4(transformed, 1.0)).xyz;',
        ),
      );
    }
    const key = Object.prototype.hasOwnProperty.call(mat, 'customProgramCacheKey') ? mat.customProgramCacheKey() : '';
    if (key === 'city-facades') {
      repaint(mat, 'facades', FACADE_DECL, FACADE_COLOR, (v) =>
        swap(swap(v, 'attribute float aBroken;', 'attribute float aBroken;\nattribute float aDist;\nvarying float vDist;'), 'vBroken = aBroken;', 'vBroken = aBroken;\nvDist = aDist;'),
      );
    } else if (key === 'city-road') repaint(mat, 'road', ROAD_DECL, ROAD_COLOR);
    else if (key === 'city-sidewalk') repaint(mat, 'sidewalk', WALK_DECL, WALK_COLOR.replace('HALF_CITY', layout.halfSize.toFixed(1)));
    else if (key === 'ocean') repaint(mat, 'ocean', OCEAN_DECL, OCEAN_COLOR);
    else if (key === 'props' || key === 'props-wind') repaint(mat, key, PROP_DECL, PROP_COLOR, (v) => swap(swap(v, 'varying float vKind;', 'varying float vKind;\nvarying vec3 vLeafP;'), 'vKind = aKind;', 'vKind = aKind;\nvLeafP = position;'));
    else if (key === 'pedestrian' || o.name === 'debris') mat.defines = { ...mat.defines, TOON_BANDS: 2 };
    else if (o.name === 'bridge') mat.defines = { ...mat.defines, TOON_BANDS: 4 };
  });
}

/** The hero keeps the suit's own colours, in flat bands with a warm rim; no glow sprites. */
export function restyleHero(...roots: THREE.Object3D[]) {
  for (const root of roots)
    root.traverse((o) => {
      if ((o as THREE.Sprite).isSprite) o.layers.disableAll();
      const mat = (o as THREE.Mesh).material as THREE.Material | undefined;
      if (mat instanceof THREE.MeshStandardMaterial) mat.defines = { ...mat.defines, TOON_RIM: '' };
    });
}

/** Sunset sky dome, following the camera. */
export class PainterlySky {
  readonly mesh: THREE.Mesh;
  private mat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 } },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      varying vec3 vDir;
      ${G_CORE}
      ${G_SKY}
      void main() {
        gl_FragColor = vec4(pSky(normalize(vDir), ${SUN}, uTime, pBayer(gl_FragCoord.xy)), 1.0);
      }`,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });

  constructor() {
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(2600, 48, 24), this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -10;
  }

  update(camera: THREE.Vector3, time: number) {
    this.mesh.position.copy(camera);
    this.mat.uniforms.uTime.value = time;
  }
}

/** Internal picture size and whole-number upscale for a screen of w x h device pixels. */
export function pixelGrid(w: number, h: number, rows = PIXEL_ROWS[PIXELS]) {
  const scale = Math.max(1, Math.round(h / rows));
  return { scale, width: Math.ceil(w / scale), height: Math.ceil(h / scale) };
}

/** threshold: surfaces never pass 0.92, so only lights, the sun and hot highlights glow */
const BLOOM = { strength: 0.42, radius: 0.55, threshold: 0.95 };

/** Renders the scene small, then copies it to the screen with every pixel an even square. */
export class PixelPipeline {
  height = 270;
  private target = new THREE.WebGLRenderTarget(480, 270, {
    type: THREE.HalfFloatType,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    generateMipmaps: false,
    samples: SMOOTH ? 4 : 0, // smooth edges only at full resolution; big pixels stay crisp
  });
  /** glow around lights, at full resolution only (big pixels stay flat) */
  private bloom = SMOOTH ? new UnrealBloomPass(new THREE.Vector2(480, 270), BLOOM.strength, BLOOM.radius, BLOOM.threshold) : null;
  private copy = new THREE.ShaderMaterial({
    uniforms: { tPicture: { value: this.target.texture }, uScale: { value: 4 }, uSize: { value: new THREE.Vector2(480, 270) } },
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: /* glsl */ `
      uniform sampler2D tPicture;
      uniform float uScale;
      uniform vec2 uSize;
      ${SMOOTH ? G_GRADE : ''}
      void main() {
        vec3 c = texelFetch(tPicture, ivec2(gl_FragCoord.xy / uScale), 0).rgb;
        ${SMOOTH ? 'c = pGrade(c, gl_FragCoord.xy / uSize);' : ''}
        gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
        ${SMOOTH ? 'gl_FragColor = sRGBTransferOETF(gl_FragColor);' : '#include <colorspace_fragment>'}
        ${SMOOTH ? '/* under one step of the screen: keeps the smooth sky from banding */ gl_FragColor.rgb += (fract(52.9829 * fract(dot(gl_FragCoord.xy, vec2(0.06711, 0.00584)))) - 0.5) / 255.0;' : ''}
      }`,
    depthTest: false,
    depthWrite: false,
  });
  /**
   * Edge smoothing on the finished picture, at full resolution only. The multisampling
   * above only sees the outlines of meshes; roof trims, road lines and window frames are
   * painted inside the shaders and need this.
   */
  private finished = SMOOTH ? new THREE.WebGLRenderTarget(480, 270, { depthBuffer: false }) : null;
  private fxaa = SMOOTH
    ? new THREE.ShaderMaterial({
        uniforms: { tDiffuse: { value: this.finished!.texture }, resolution: { value: new THREE.Vector2(1 / 480, 1 / 270) } },
        vertexShader: FXAAShader.vertexShader,
        fragmentShader: FXAAShader.fragmentShader,
        depthTest: false,
        depthWrite: false,
      })
    : null;
  private quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.copy);
  private screen = new THREE.Scene();
  private screenCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  constructor() {
    this.quad.frustumCulled = false;
    this.screen.add(this.quad);
  }

  /** Call after the renderer's own size changes. */
  resize(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, scene: THREE.Object3D) {
    const buf = renderer.getDrawingBufferSize(new THREE.Vector2());
    const g = pixelGrid(buf.x, buf.y);
    this.height = g.height;
    this.target.setSize(g.width, g.height);
    this.copy.uniforms.uScale.value = g.scale;
    this.copy.uniforms.uSize.value.copy(buf);
    this.bloom?.setSize(g.width, g.height);
    this.finished?.setSize(g.width, g.height);
    this.fxaa?.uniforms.resolution.value.set(1 / g.width, 1 / g.height);
    camera.aspect = g.width / g.height;
    camera.updateProjectionMatrix();
    // three sizes point sprites for the canvas, not for the picture we render into
    scene.traverse((o) => {
      const m = (o as THREE.Points).material;
      if (!(m instanceof THREE.PointsMaterial)) return;
      m.userData.size ??= m.size;
      m.size = m.userData.size * (g.height / buf.y);
    });
  }

  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) {
    renderer.setRenderTarget(this.target);
    renderer.render(scene, camera);
    this.bloom?.render(renderer, this.target, this.target, 0, false);
    // (the copy converts to screen colours itself, so it can go to a target first)
    this.quad.material = this.copy;
    renderer.setRenderTarget(this.finished);
    renderer.render(this.screen, this.screenCam);
    if (!this.fxaa) return;
    this.quad.material = this.fxaa;
    renderer.setRenderTarget(null);
    renderer.render(this.screen, this.screenCam);
  }
}
