import * as THREE from 'three';
import { CONFIG } from '../config';
import { World, type AABB } from './Collision';
import { Ocean } from './Ocean';
import { curbBox, lampBox, lampSpots, makeLamps, makeRoadMaterial, makeSidewalks } from './Streets';
import { reflectable } from '../fx/Reflections';

export interface Building {
  box: AABB;
  color: number;
  /** facade: 0 brick, 1 concrete (punched windows), 2 glass curtain wall */
  style: number;
}

export interface Rect {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

export interface CityLayout {
  buildings: Building[];
  blocks: Rect[];
  parks: Rect[];
  /** half the width of the whole city, in meters */
  halfSize: number;
  /** half the width of the land (city + waterfront park); the sea is beyond */
  landHalf: number;
  spawn: THREE.Vector3;
}

/** Small deterministic random generator so the city is the same every run. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PALETTE_CONCRETE = [0x9a9a96, 0xb4b0a6, 0x8c8f94, 0xc8c2b4, 0x7d7a74];
const PALETTE_BRICK = [0x8a4b3c, 0x9c5a44, 0x7a4636, 0xa8705a];
const PALETTE_GLASS = [0x5a7088, 0x4c6278, 0x6d8496, 0x3f5468, 0x7890a0];

/**
 * Generates the city as pure data (no rendering) so it can be used
 * by both the game and the headless physics test.
 */
export function generateCity(cfg = CONFIG.city): CityLayout {
  const rand = mulberry32(cfg.seed);
  const pitch = cfg.blockSize + cfg.streetWidth;
  const n = cfg.blocksPerSide;
  const halfSize = (n * pitch) / 2;
  const buildings: Building[] = [];
  const blocks: Rect[] = [];
  const parks: Rect[] = [];

  const smooth = (t: number) => {
    const x = Math.min(Math.max(t, 0), 1);
    return x * x * (3 - 2 * x);
  };

  for (let bx = 0; bx < n; bx++) {
    for (let bz = 0; bz < n; bz++) {
      const minX = -halfSize + bx * pitch + cfg.streetWidth / 2;
      const minZ = -halfSize + bz * pitch + cfg.streetWidth / 2;
      const block: Rect = { minX, minZ, maxX: minX + cfg.blockSize, maxZ: minZ + cfg.blockSize };
      blocks.push(block);

      const cxB = (block.minX + block.maxX) / 2;
      const czB = (block.minZ + block.maxZ) / 2;
      const distNorm = Math.hypot(cxB, czB) / halfSize; // 0 center .. ~1.4 corners

      // keep the very center block for buildings (spawn), parks elsewhere
      if (distNorm > 0.15 && rand() < cfg.parkChance) {
        parks.push(block);
        continue;
      }

      const maxH = THREE.MathUtils.lerp(cfg.downtownMaxHeight, cfg.edgeMaxHeight, smooth(distNorm));

      // split the block into 1, 2 or 4 lots
      const inner: Rect = {
        minX: block.minX + cfg.sidewalk,
        minZ: block.minZ + cfg.sidewalk,
        maxX: block.maxX - cfg.sidewalk,
        maxZ: block.maxZ - cfg.sidewalk,
      };
      const split = rand();
      const lots: Rect[] = [];
      const midX = (inner.minX + inner.maxX) / 2;
      const midZ = (inner.minZ + inner.maxZ) / 2;
      const a = cfg.alley / 2;
      if (split < 0.3) {
        lots.push(inner);
      } else if (split < 0.6) {
        if (rand() < 0.5) {
          lots.push({ ...inner, maxX: midX - a }, { ...inner, minX: midX + a });
        } else {
          lots.push({ ...inner, maxZ: midZ - a }, { ...inner, minZ: midZ + a });
        }
      } else {
        lots.push(
          { minX: inner.minX, minZ: inner.minZ, maxX: midX - a, maxZ: midZ - a },
          { minX: midX + a, minZ: inner.minZ, maxX: inner.maxX, maxZ: midZ - a },
          { minX: inner.minX, minZ: midZ + a, maxX: midX - a, maxZ: inner.maxZ },
          { minX: midX + a, minZ: midZ + a, maxX: inner.maxX, maxZ: inner.maxZ },
        );
      }

      for (const lot of lots) {
        let h = maxH * (0.35 + 0.65 * rand());
        if (distNorm < 0.45 && rand() < 0.08) h *= 1.5; // the odd supertall tower
        h = Math.max(h, 8);

        const glassy = rand() < 0.25 + 0.5 * (1 - smooth(distNorm));
        const brick = !glassy && rand() < 0.5;
        const palette = glassy ? PALETTE_GLASS : brick ? PALETTE_BRICK : PALETTE_CONCRETE;
        const style = glassy ? 2 : brick ? 0 : 1;
        const color = palette[Math.floor(rand() * palette.length)];

        const w = lot.maxX - lot.minX;
        const d = lot.maxZ - lot.minZ;
        if (h > 55 && rand() < 0.55) {
          // setback tower: wide base + narrower top
          const baseH = h * (0.45 + 0.2 * rand());
          buildings.push({ box: { ...lotBox(lot, 0, baseH) }, color, style });
          const insetX = w * (0.12 + 0.12 * rand());
          const insetZ = d * (0.12 + 0.12 * rand());
          const top: Rect = {
            minX: lot.minX + insetX,
            maxX: lot.maxX - insetX,
            minZ: lot.minZ + insetZ,
            maxZ: lot.maxZ - insetZ,
          };
          buildings.push({ box: lotBox(top, baseH, h), color, style });
          addRoofProps(top, h);
        } else {
          buildings.push({ box: lotBox(lot, 0, h), color, style });
          addRoofProps(lot, h);
        }
      }
    }
  }

  function lotBox(r: Rect, y0: number, y1: number): AABB {
    return { minX: r.minX, minY: y0, minZ: r.minZ, maxX: r.maxX, maxY: y1, maxZ: r.maxZ };
  }

  // AC units / stair huts on roofs: little ledges to land on and swing from
  function addRoofProps(r: Rect, roofY: number) {
    const count = Math.floor(rand() * 3);
    for (let i = 0; i < count; i++) {
      const sx = 2 + rand() * 4;
      const sz = 2 + rand() * 4;
      const sh = 0.8 + rand() * 2.7;
      const w = r.maxX - r.minX - sx - 2;
      const d = r.maxZ - r.minZ - sz - 2;
      if (w <= 0 || d <= 0) continue;
      const x = r.minX + 1 + rand() * w;
      const z = r.minZ + 1 + rand() * d;
      buildings.push({
        box: { minX: x, minY: roofY, minZ: z, maxX: x + sx, maxY: roofY + sh, maxZ: z + sz },
        color: 0x6e6e6e,
        style: 3, // rooftop machinery: no windows
      });
    }
  }

  // spawn on top of the tallest building near the center
  let spawnBox = buildings[0].box;
  for (const b of buildings) {
    const cx = (b.box.minX + b.box.maxX) / 2;
    const cz = (b.box.minZ + b.box.maxZ) / 2;
    if (Math.hypot(cx, cz) < pitch * 2.5 && b.box.maxY > spawnBox.maxY) spawnBox = b.box;
  }
  const spawn = new THREE.Vector3(
    (spawnBox.minX + spawnBox.maxX) / 2,
    spawnBox.maxY + 0.5,
    (spawnBox.minZ + spawnBox.maxZ) / 2,
  );

  return { buildings, blocks, parks, halfSize, landHalf: halfSize + cfg.waterfront, spawn };
}

export function buildCityCollision(layout: CityLayout): World {
  const world = new World(25);
  world.landHalf = layout.landHalf;
  for (const b of layout.buildings) world.addBox(b.box);
  // raised sidewalks (you step up the curb) and solid lamp posts
  for (const b of layout.blocks) world.addBox(curbBox(b));
  for (const s of lampSpots(layout)) world.addBox(lampBox(s));
  return world;
}

/**
 * Facades, drawn in the building shader from world position (no textures, any size):
 * a grid of floors and bays. Glass towers (style 2) are curtain walls: glass between
 * thin mullions and spandrel bands. Brick and concrete (0, 1) get punched windows with
 * ledges. Every building gets glass storefronts at street level. The glass is smooth
 * and reflects the sky (envMap), each tower has its own tint, and individual panes
 * vary a little (some have blinds down). The grid fades to its average when the
 * windows shrink below a pixel, so distant towers don't shimmer.
 */
function addFacades(mat: THREE.MeshStandardMaterial) {
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aStyle;
        attribute float aSeed;
        varying vec3 vFW;
        varying vec3 vFN;
        varying float vStyle;
        varying float vSeed;
        varying vec3 vCenter;
        varying vec3 vSize;`,
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        mat4 fm = modelMatrix * instanceMatrix;
        vFW = (fm * vec4(transformed, 1.0)).xyz;
        vFN = normalize(mat3(fm) * objectNormal);
        vStyle = aStyle;
        vSeed = aSeed;
        vCenter = (fm * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        vSize = vec3(length(fm[0].xyz), length(fm[1].xyz), length(fm[2].xyz));`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vFW;
        varying vec3 vFN;
        varying float vStyle;
        varying float vSeed;
        varying vec3 vCenter;
        varying vec3 vSize;
        float fHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        // soft-edged box mask, antialiased by the pixel footprint aa
        float fBox(vec2 f, vec2 lo, vec2 hi, vec2 aa) {
          vec2 m = smoothstep(lo - aa, lo + aa, f) * (1.0 - smoothstep(hi - aa, hi + aa, f));
          return m.x * m.y;
        }`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float fWin = 0.0;
        float fRough = 0.06;
        float fMetal = 0.0;
        vec3 fN = normalize(vFN);
        if (abs(fN.y) < 0.5 && vStyle < 2.5) {
          // position across this face, measured from its corner, so a whole number
          // of window bays fits each wall exactly
          bool alongZ = abs(fN.x) > 0.5;
          float W = alongZ ? vSize.z : vSize.x;
          float u = (alongZ ? vFW.z - vCenter.z : vFW.x - vCenter.x) + W * 0.5;
          float h = vFW.y - vCenter.y;
          float topY = vCenter.y + vSize.y;
          bool curtain = vStyle > 1.5;
          float bay = W / max(1.0, floor(W / (curtain ? 1.6 : 3.1) + 0.5));
          float floorH = curtain ? 3.9 : 3.5;
          vec2 cell = vec2(u / bay, h / floorH);
          vec2 id = floor(cell);
          vec2 f = fract(cell);
          vec2 aa = max(fwidth(cell), vec2(1e-4));
          vec2 lo = curtain ? vec2(0.05, 0.2) : vec2(0.22, 0.3);
          vec2 hi = curtain ? vec2(0.95, 0.97) : vec2(0.78, 0.86);
          float win = fBox(f, lo, hi, aa);
          float coverage = (hi.x - lo.x) * (hi.y - lo.y);
          win = mix(win, coverage, smoothstep(0.2, 0.55, max(aa.x, aa.y)));
          // street level: tall shop windows between piers
          float shopW = W / max(1.0, floor(W / 4.6 + 0.5));
          float sf = fBox(vec2(fract(u / shopW), h), vec2(0.07, 0.45), vec2(0.93, 3.9), vec2(fwidth(u / shopW), fwidth(h)));
          if (h < 4.4 && vCenter.y < 0.5) win = sf;
          // no windows in the parapet at the top
          win *= 1.0 - smoothstep(topY - 1.6, topY - 1.2, vFW.y);
          // ledges / floor lines on masonry
          if (!curtain) diffuseColor.rgb *= 1.0 - 0.1 * (1.0 - smoothstep(0.0, 0.06, f.y)) * (1.0 - smoothstep(0.2, 0.55, aa.y));
          // each pane slightly different; some with blinds down
          float r = fHash(id + vec2(vSeed * 13.7 + fN.x * 5.0, fN.z * 3.0));
          float b = fHash(vec2(vSeed, 7.3));
          vec3 tint = b < 0.25 ? vec3(0.05, 0.09, 0.14) : b < 0.5 ? vec3(0.05, 0.1, 0.09) : b < 0.75 ? vec3(0.11, 0.085, 0.06) : vec3(0.12, 0.13, 0.14);
          if (!curtain) tint = vec3(0.045, 0.055, 0.065);
          tint *= 0.8 + 0.4 * r;
          float blinds = step(0.9, r);
          vec3 glass = mix(tint, vec3(0.42, 0.4, 0.36), blinds * 0.8);
          fRough = mix(0.03 + r * 0.05, 0.45, blinds);
          fMetal = curtain ? 0.6 : 0.25;
          fMetal = mix(fMetal, 0.0, blinds);
          diffuseColor.rgb = mix(diffuseColor.rgb, glass, win);
          fWin = win;
        }`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, fRough, fWin);`,
      )
      .replace(
        '#include <metalnessmap_fragment>',
        `#include <metalnessmap_fragment>
        metalnessFactor = mix(metalnessFactor, fMetal, fWin);`,
      )
      .replace(
        '#include <lights_fragment_maps>',
        `#include <lights_fragment_maps>
        // the sky map is only for reflections; ambient light comes from the hemisphere light
        iblIrradiance *= 0.0;`,
      );
  };
  mat.customProgramCacheKey = () => 'city-facades';
}

/** Creates the visible city: instanced building boxes, sidewalks, parks, ground and shore. */
export function buildCityMeshes(layout: CityLayout, scene: THREE.Scene) {
  const L = layout.landHalf;
  // Land: concrete promenade along the shore, a park belt, then the city's asphalt.
  // (Layers are separated with polygon offset instead of height, so they never flicker.)
  const layer = (size: number, color: number, rough: number, offset: number) => {
    const mat = new THREE.MeshStandardMaterial({ color, roughness: rough });
    if (offset) {
      mat.polygonOffset = true;
      mat.polygonOffsetFactor = -offset;
      mat.polygonOffsetUnits = -offset * 4;
    }
    const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size), mat);
    m.rotation.x = -Math.PI / 2;
    m.receiveShadow = true;
    scene.add(m);
    return m;
  };
  const ground = layer(L * 2, 0xa9a59b, 0.85, 0); // promenade
  layer((L - 12) * 2, 0x4d7536, 0.95, 1); // waterfront park
  // the street grid: asphalt with lane markings, crosswalks and stop lines
  const street = layer(layout.halfSize * 2 + CONFIG.city.streetWidth, 0x3b3d42, 0.95, 2);
  street.material = makeRoadMaterial(layout);
  (street.material as THREE.MeshStandardMaterial).polygonOffset = true;
  (street.material as THREE.MeshStandardMaterial).polygonOffsetFactor = -2;
  (street.material as THREE.MeshStandardMaterial).polygonOffsetUnits = -8;

  // seawall: the land is a slab standing in the sea, with a railing along the edge
  const wallMat = new THREE.MeshStandardMaterial({ color: 0x8e8a80, roughness: 0.9 });
  const wall = new THREE.Mesh(new THREE.BoxGeometry(L * 2, 6, L * 2), wallMat);
  wall.position.y = -3.005;
  wall.receiveShadow = true;
  scene.add(wall);
  const railMat = new THREE.MeshStandardMaterial({ color: 0x3a3d42, roughness: 0.4, metalness: 0.7 });
  for (const [x, z, sx, sz] of [
    [0, L - 0.3, L * 2, 0.08],
    [0, -L + 0.3, L * 2, 0.08],
    [L - 0.3, 0, 0.08, L * 2],
    [-L + 0.3, 0, 0.08, L * 2],
  ]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(sx, 0.08, sz), railMat);
    rail.position.set(x, 1.05, z);
    scene.add(rail);
  }

  // raised sidewalks with curbs (parks are grass inside a paved path), and street lamps
  const tiles = makeSidewalks(layout);
  scene.add(tiles);
  const lamps = makeLamps(lampSpots(layout));
  scene.add(lamps.poles, lamps.lenses);

  const m = new THREE.Matrix4();
  const c = new THREE.Color();

  // Buildings
  const boxGeo = new THREE.BoxGeometry(1, 1, 1);
  boxGeo.translate(0, 0.5, 0);
  const n = layout.buildings.length;
  const styles = new Float32Array(n);
  const seeds = new Float32Array(n);
  layout.buildings.forEach((b, i) => {
    styles[i] = b.style;
    seeds[i] = (Math.abs(Math.sin(b.box.minX * 12.9898 + b.box.minZ * 78.233 + b.box.minY)) * 43758.5453) % 1;
  });
  boxGeo.setAttribute('aStyle', new THREE.InstancedBufferAttribute(styles, 1));
  boxGeo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 1));
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.8, metalness: 0.05 });
  addFacades(mat);
  const mesh = new THREE.InstancedMesh(boxGeo, mat, n);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  layout.buildings.forEach((b, i) => {
    const { box } = b;
    m.makeScale(box.maxX - box.minX, box.maxY - box.minY, box.maxZ - box.minZ);
    m.setPosition((box.minX + box.maxX) / 2, box.minY, (box.minZ + box.maxZ) / 2);
    mesh.setMatrixAt(i, m);
    mesh.setColorAt(i, c.setHex(b.color));
  });
  scene.add(mesh);

  const ocean = new Ocean(scene, L);
  // everything here shows up in reflections
  for (const o of [ground, street, wall, tiles, lamps.poles, lamps.lenses, mesh, ocean.mesh]) reflectable(o);
  scene.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && (o as THREE.Mesh).material === railMat) reflectable(o);
  });
  return {
    ground,
    tiles,
    buildings: mesh,
    ocean,
    lamps,
    /** reflections for the glass and the sea */
    setEnvironment(env: THREE.Texture) {
      mat.envMap = env;
      mat.envMapIntensity = 1;
      mat.needsUpdate = true;
      ocean.setEnvironment(env);
    },
  };
}
