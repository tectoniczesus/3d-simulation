import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { CONFIG } from '../config';
import type { AABB } from './Collision';
import type { CityLayout, Rect } from './City';

/**
 * Streets: asphalt with painted markings, raised sidewalks with curbs and paving, and
 * street lamps. Everything is drawn from world position in shaders (no textures), so
 * it costs the same for the whole city. Markings follow the street grid:
 *  - double yellow centre line, dashed white lane lines, solid edge lines
 *  - zebra crosswalks at every intersection, and stop lines on the approaching lanes
 *  - worn lane centres, patched asphalt, manhole covers
 */

/** Pole + arm + lamp head, as boxes for collision (a lamp post is solid). */
export interface LampSpot {
  x: number;
  z: number;
  /** direction the arm reaches out over the road */
  dx: number;
  dz: number;
}

/** Lamp posts along every block's curb, arms reaching out over the street. */
export function lampSpots(layout: CityLayout): LampSpot[] {
  const spots: LampSpot[] = [];
  const inset = 0.6;
  for (const b of layout.blocks) {
    const w = b.maxX - b.minX;
    const d = b.maxZ - b.minZ;
    for (const t of [0.22, 0.78]) {
      spots.push({ x: b.minX + w * t, z: b.minZ + inset, dx: 0, dz: -1 });
      spots.push({ x: b.minX + w * t, z: b.maxZ - inset, dx: 0, dz: 1 });
      spots.push({ x: b.minX + inset, z: b.minZ + d * t, dx: -1, dz: 0 });
      spots.push({ x: b.maxX - inset, z: b.minZ + d * t, dx: 1, dz: 0 });
    }
  }
  return spots;
}

export function lampBox(s: LampSpot): AABB {
  const r = 0.12;
  return { minX: s.x - r, maxX: s.x + r, minY: 0, maxY: 6.8, minZ: s.z - r, maxZ: s.z + r };
}

/** Sidewalk slab of a block (collision + visuals). */
export function curbBox(b: Rect): AABB {
  return { minX: b.minX, maxX: b.maxX, minY: 0, maxY: CONFIG.city.curbHeight, minZ: b.minZ, maxZ: b.maxZ };
}

const SHADER_NOISE = /* glsl */ `
  float sHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float sNoise(vec2 p) {
    vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(sHash(i), sHash(i + vec2(1.0, 0.0)), f.x), mix(sHash(i + vec2(0.0, 1.0)), sHash(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  float sFbm(vec2 p) { return sNoise(p) * 0.5 + sNoise(p * 2.13 + 1.7) * 0.3 + sNoise(p * 4.37 + 3.1) * 0.2; }
  // antialiased band: 1 where |x - c| < hw
  float sLine(float x, float c, float hw) {
    float aa = max(fwidth(x), 1e-4);
    return 1.0 - smoothstep(hw - aa, hw + aa, abs(x - c));
  }
`;

/** Asphalt with lane markings, for a ground plane covering the street grid. */
export function makeRoadMaterial(layout: CityLayout) {
  const cfg = CONFIG.city;
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uPitch = { value: cfg.blockSize + cfg.streetWidth };
    shader.uniforms.uHalf = { value: layout.halfSize };
    shader.uniforms.uStreet = { value: cfg.streetWidth };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vRW;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvRW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uPitch;
        uniform float uHalf;
        uniform float uStreet;
        varying vec3 vRW;
        ${SHADER_NOISE}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec2 rp = vRW.xz;
        vec2 q = rp + uHalf;
        // offset from the nearest street centre lines (x: streets running along z)
        vec2 f = q - uPitch * floor(q / uPitch + 0.5);
        float hw = uStreet * 0.5;
        bool inX = abs(f.x) < hw;
        bool inZ = abs(f.y) < hw;
        // asphalt: speckled, patched, darker oil and lighter worn tracks in the lanes
        float n = sFbm(rp * 0.35);
        float grain = sNoise(rp * 9.0);
        vec3 asphalt = vec3(0.085, 0.088, 0.095) * (0.8 + 0.35 * n + 0.15 * grain);
        float patchN = sNoise(floor(rp / 3.5) * 1.7);
        asphalt *= patchN > 0.86 ? 0.78 : 1.0;
        float rRough = 0.92 - 0.1 * grain;
        vec3 paint = vec3(0.0);
        float paintA = 0.0;
        if (inX != inZ) {
          float across = inX ? f.x : f.y;
          float along = inX ? rp.y : rp.x;
          float toCross = (inX ? abs(f.y) : abs(f.x)) - hw; // distance to the intersection
          // two lanes each way: centres 2.3 m and 6.6 m from the middle of the road
          float aa2 = abs(across);
          float toLane = min(abs(aa2 - 2.3), abs(aa2 - 6.6));
          // tyre tracks (smoother, a touch lighter) with oil drips between them
          float track = 1.0 - smoothstep(0.2, 0.6, abs(toLane - 0.85));
          asphalt *= 1.0 + 0.08 * track;
          rRough -= 0.12 * track;
          asphalt *= 1.0 - 0.25 * (1.0 - smoothstep(0.0, 0.45, toLane)) * sNoise(rp * 1.3);
          // manhole covers in the inner lanes
          float mh = length(vec2(aa2 - 2.3, mod(along + 7.0, 31.0) - 15.5));
          float cover = 1.0 - smoothstep(0.34, 0.36, mh);
          asphalt = mix(asphalt, vec3(0.06, 0.058, 0.055) * (0.8 + 0.4 * sNoise(rp * 30.0)), cover);
          rRough = mix(rRough, 0.55, cover);
          bool openRoad = toCross > 4.8;
          // double yellow centre line
          float yellow = (sLine(across, 0.17, 0.06) + sLine(across, -0.17, 0.06)) * (openRoad ? 1.0 : 0.0);
          // dashed lane lines and solid edge lines
          float dash = sLine(abs(across), 4.6, 0.075) * step(fract(along / 9.0), 0.45) * (toCross > 6.0 ? 1.0 : 0.0);
          float edge = sLine(abs(across), hw - 0.55, 0.075) * (openRoad ? 1.0 : 0.0);
          // zebra crosswalk, then a stop line across the lanes heading into the intersection
          float zebra = step(0.6, toCross) * (1.0 - step(3.9, toCross)) * step(fract(across / 1.1), 0.55) * (1.0 - step(hw - 0.8, abs(across)));
          float approach = (inX ? f.y : f.x) * across;
          float stopL = sLine(toCross, 4.55, 0.22) * step(0.0, approach) * step(0.35, abs(across)) * (1.0 - step(hw - 0.4, abs(across)));
          float white = clamp(dash + edge + zebra + stopL, 0.0, 1.0);
          // paint is worn: scuffed by traffic, and fades out where lines are thinner than a pixel
          float wear = smoothstep(0.15, 0.45, sNoise(rp * 2.5) * 0.7 + grain * 0.3);
          float far = 1.0 - smoothstep(0.08, 0.3, fwidth(across));
          paint = yellow > 0.0 ? vec3(0.75, 0.52, 0.08) : vec3(0.78, 0.78, 0.75);
          paintA = clamp(max(yellow, white) * wear * mix(0.35, 1.0, far), 0.0, 1.0);
        }
        diffuseColor.rgb = mix(asphalt, paint, paintA);
        rRough = mix(rRough, 0.62, paintA);`,
      )
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = rRough;');
  };
  mat.customProgramCacheKey = () => 'city-road';
  return mat;
}

/**
 * Sidewalk slabs (one per block, curb height): paving slabs with joints, a granite
 * curb along the edge, and grass inside park blocks with a paved path around them.
 */
export function makeSidewalks(layout: CityLayout) {
  const blocks = layout.blocks;
  const parkSet = new Set(layout.parks);
  const geo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const park = new Float32Array(blocks.length);
  blocks.forEach((b, i) => (park[i] = parkSet.has(b) ? 1 : 0));
  geo.setAttribute('aPark', new THREE.InstancedBufferAttribute(park, 1));
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85 });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aPark;
        varying vec3 vSW;
        varying vec3 vSN;
        varying vec3 vSC;
        varying vec3 vSS;
        varying float vPark;`,
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        mat4 sm = modelMatrix * instanceMatrix;
        vSW = (sm * vec4(transformed, 1.0)).xyz;
        vSN = normalize(mat3(sm) * objectNormal);
        vSC = (sm * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        vSS = vec3(length(sm[0].xyz), length(sm[1].xyz), length(sm[2].xyz));
        vPark = aPark;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vSW;
        varying vec3 vSN;
        varying vec3 vSC;
        varying vec3 vSS;
        varying float vPark;
        ${SHADER_NOISE}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec3 curb = vec3(0.42, 0.42, 0.41) * (0.85 + 0.3 * sNoise(vSW.xz * 6.0 + vSW.y * 4.0));
        float sRough = 0.75;
        if (abs(vSN.y) > 0.5) {
          vec2 rel = vSW.xz - vSC.xz;
          float edge = min(vSS.x * 0.5 - abs(rel.x), vSS.z * 0.5 - abs(rel.y));
          // paving slabs 1.5 m, each a slightly different shade, with dark joints
          vec2 t = vSW.xz / 1.5;
          vec2 tf = fract(t);
          vec2 aa = max(fwidth(t), vec2(1e-4));
          vec2 j = smoothstep(vec2(0.0), aa * 1.5 + 0.015, tf) * (1.0 - smoothstep(1.0 - aa * 1.5 - 0.015, vec2(1.0), tf));
          float joint = mix(1.0 - j.x * j.y, 0.12, smoothstep(0.15, 0.5, max(aa.x, aa.y)));
          float shade = 0.85 + 0.25 * sHash(floor(t));
          vec3 paving = vec3(0.36, 0.355, 0.34) * shade * (0.9 + 0.2 * sNoise(vSW.xz * 3.0));
          paving *= 1.0 - joint * 0.45;
          vec3 c = paving;
          // grass in parks, inside a paved path
          if (vPark > 0.5 && edge > 2.6) {
            float g = sFbm(vSW.xz * 0.4);
            c = mix(vec3(0.12, 0.2, 0.06), vec3(0.2, 0.3, 0.1), g) * (0.85 + 0.3 * sNoise(vSW.xz * 5.0));
            sRough = 0.95;
          }
          // granite curb stones along the street edge
          float isCurb = 1.0 - smoothstep(0.3, 0.34, edge);
          diffuseColor.rgb = mix(c, curb * 1.15, isCurb);
        } else {
          diffuseColor.rgb = curb;
        }`,
      )
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = sRough;');
  };
  mat.customProgramCacheKey = () => 'city-sidewalk';
  const mesh = new THREE.InstancedMesh(geo, mat, blocks.length);
  const m = new THREE.Matrix4();
  blocks.forEach((b, i) => {
    const box = curbBox(b);
    m.makeScale(box.maxX - box.minX, box.maxY, box.maxZ - box.minZ);
    m.setPosition((box.minX + box.maxX) / 2, 0, (box.minZ + box.maxZ) / 2);
    mesh.setMatrixAt(i, m);
  });
  mesh.receiveShadow = true;
  return mesh;
}

/** Street lamps: a tapered pole, a curved arm and a lamp head with a warm lens. */
export function makeLamps(spots: LampSpot[]) {
  const H = 6.6;
  const base = new THREE.CylinderGeometry(0.16, 0.2, 0.5, 10).translate(0, 0.25 + CONFIG.city.curbHeight, 0);
  const pole = new THREE.CylinderGeometry(0.06, 0.09, H, 8).translate(0, H / 2 + CONFIG.city.curbHeight, 0);
  // arm: curves out from the top of the pole along +X
  const top = H + CONFIG.city.curbHeight;
  const curve = new THREE.QuadraticBezierCurve3(
    new THREE.Vector3(0, top - 0.5, 0),
    new THREE.Vector3(0, top + 0.25, 0),
    new THREE.Vector3(1.6, top + 0.1, 0),
  );
  const arm = new THREE.TubeGeometry(curve, 10, 0.045, 6, false);
  const head = new THREE.CylinderGeometry(0.16, 0.32, 0.22, 12).translate(1.75, top, 0);
  const metal = mergeGeometries([base, pole, arm, head])!;
  const lens = new THREE.CylinderGeometry(0.27, 0.27, 0.03, 12).translate(1.75, top - 0.12, 0);

  const metalMat = new THREE.MeshStandardMaterial({ color: 0x2b2e33, roughness: 0.45, metalness: 0.75 });
  const lensMat = new THREE.MeshStandardMaterial({ color: 0xfff3dc, emissive: 0xffd9a0, emissiveIntensity: 0.6, roughness: 0.3 });
  const poles = new THREE.InstancedMesh(metal, metalMat, spots.length);
  const lenses = new THREE.InstancedMesh(lens, lensMat, spots.length);
  const m = new THREE.Matrix4();
  spots.forEach((s, i) => {
    // arm points along +X in the geometry: turn it to face the road
    m.makeRotationY(Math.atan2(-s.dz, s.dx));
    m.setPosition(s.x, 0, s.z);
    poles.setMatrixAt(i, m);
    lenses.setMatrixAt(i, m);
  });
  poles.castShadow = true;
  poles.receiveShadow = true;
  return { poles, lenses };
}
