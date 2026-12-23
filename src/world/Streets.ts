import * as THREE from 'three';
import { CONFIG } from '../config';
import type { AABB } from './Collision';
import type { CityLayout, Rect } from './City';

/**
 * Streets: the road plane, raised sidewalk slabs with curbs, and where the street lamps
 * stand. Asphalt, markings and paving are drawn from world position in shaders (no
 * textures), so they cost the same for the whole city: see restyleCity in
 * style/Painterly.ts. The materials here only hand over what those shaders read.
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

/** For a ground plane covering the street grid. */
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
  };
  mat.customProgramCacheKey = () => 'city-road';
  return mat;
}

/**
 * Sidewalk slabs, one per block, curb height; parks are marked in aPark.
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
