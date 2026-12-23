import * as THREE from 'three';
import { CONFIG } from '../config';
import { World, WATER_Y, type AABB } from './Collision';
import { addGates, type Gates, type Lot } from './Gates';
import { Ocean } from './Ocean';
import { curbBox, lampBox, lampSpots, makeRoadMaterial, makeSidewalks } from './Streets';
import { buildPropMeshes, generateStreetProps, propBoxes, type Prop } from './Props';

export interface Building {
  box: AABB;
  color: number;
  /** facade: 0 brick, 1 concrete (punched windows), 2 glass curtain wall */
  style: number;
  /** parts of one building share its colour: the middle of the whole thing */
  key?: [number, number];
  /** nothing stands on top of it (a floor you fly over, a pillar under another part) */
  bare?: boolean;
}

export interface Rect {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

export interface CityLayout {
  buildings: Building[];
  /** the ways through buildings */
  gates: Gates;
  blocks: Rect[];
  parks: Rect[];
  /** paved squares with a fountain or a monument */
  plazas: Rect[];
  /** trees, cars, traffic lights, street furniture, rooftop and waterfront features */
  props: Prop[];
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

const PALETTE_CONCRETE = [0x9a9a96, 0xb4b0a6, 0x8c8f94, 0xc8c2b4, 0x7d7a74, 0xa89f8e, 0xd2cbbd];
const PALETTE_BRICK = [0x8a4b3c, 0x9c5a44, 0x7a4636, 0xa8705a, 0x6e3b30, 0xb08060];
const PALETTE_GLASS = [0x5a7088, 0x4c6278, 0x6d8496, 0x3f5468, 0x7890a0, 0x55707a];

/**
 * Generates the city as pure data (no rendering) so it can be used by both the game
 * and the headless physics test.
 *
 * Districts: a downtown of supertall towers in the middle, a second high-rise
 * cluster (midtown), low brick and concrete neighbourhoods toward the water, a big
 * park, and a few paved plazas downtown. Tall buildings get a stone podium with a
 * tower set back on it, sometimes a second setback and a spire; low ones get water
 * tanks and machinery on the roof; some glass towers have a helipad.
 */
export function generateCity(cfg = CONFIG.city): CityLayout {
  const rand = mulberry32(cfg.seed);
  const pitch = cfg.blockSize + cfg.streetWidth;
  const n = cfg.blocksPerSide;
  const halfSize = (n * pitch) / 2;
  const buildings: Building[] = [];
  const blocks: Rect[] = [];
  const parks: Rect[] = [];
  const plazas: Rect[] = [];
  const props: Prop[] = [];
  const built: Lot[] = [];

  const smooth = (t: number) => {
    const x = Math.min(Math.max(t, 0), 1);
    return x * x * (3 - 2 * x);
  };
  // high-rise clusters: centre (in units of halfSize), radius, peak height
  const clusters = [
    { x: 0, z: 0, r: 0.55, h: cfg.downtownMaxHeight },
    { x: 0.5, z: -0.52, r: 0.32, h: cfg.downtownMaxHeight * 0.75 },
  ];
  const heightAt = (x: number, z: number) => {
    let h = cfg.edgeMaxHeight;
    for (const c of clusters) {
      const d = Math.hypot(x / halfSize - c.x, z / halfSize - c.z) / c.r;
      h = Math.max(h, THREE.MathUtils.lerp(c.h, cfg.edgeMaxHeight, smooth(d)));
    }
    return h;
  };
  // the big park: a rectangle of blocks off-centre
  const parkX0 = Math.round(n * 0.62);
  const parkZ0 = Math.round(n * 0.18);
  const inBigPark = (bx: number, bz: number) => bx >= parkX0 && bx < parkX0 + 4 && bz >= parkZ0 && bz < parkZ0 + 6;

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
      if (inBigPark(bx, bz) || (distNorm > 0.15 && rand() < cfg.parkChance)) {
        parks.push(block);
        continue;
      }
      if (distNorm > 0.12 && distNorm < 0.5 && rand() < 0.035) {
        plazas.push(block);
        continue;
      }

      const maxH = heightAt(cxB, czB);
      const highrise = maxH > 60;
      built.push({ bx, bz, block, maxH });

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
      if (split < (highrise ? 0.45 : 0.2)) {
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

        const tall = smooth((h - 20) / 120);
        const glassy = rand() < 0.1 + 0.75 * tall;
        const brick = !glassy && rand() < 0.65 - 0.4 * tall;
        const style = glassy ? 2 : brick ? 0 : 1;
        const palette = glassy ? PALETTE_GLASS : brick ? PALETTE_BRICK : PALETTE_CONCRETE;
        const color = palette[Math.floor(rand() * palette.length)];

        const w = lot.maxX - lot.minX;
        const d = lot.maxZ - lot.minZ;
        let top: Rect = lot;
        if (h > 60 && w > 18 && d > 18 && rand() < 0.65) {
          // stone or brick podium, the tower set back on it
          const podH = 9 + Math.floor(rand() * 4) * 3.9;
          const podStyle = rand() < 0.5 ? 0 : 1;
          const podPal = podStyle === 0 ? PALETTE_BRICK : PALETTE_CONCRETE;
          buildings.push({ box: lotBox(lot, 0, podH), color: podPal[Math.floor(rand() * podPal.length)], style: podStyle });
          const ix = Math.min(w * 0.25, 2 + rand() * 5);
          const iz = Math.min(d * 0.25, 2 + rand() * 5);
          top = { minX: lot.minX + ix, maxX: lot.maxX - ix, minZ: lot.minZ + iz, maxZ: lot.maxZ - iz };
          if (h > 110 && rand() < 0.6) {
            // a second setback near the top
            const y1 = h * (0.7 + rand() * 0.12);
            buildings.push({ box: lotBox(top, podH, y1), color, style });
            const jx = (top.maxX - top.minX) * (0.1 + rand() * 0.1);
            const jz = (top.maxZ - top.minZ) * (0.1 + rand() * 0.1);
            top = { minX: top.minX + jx, maxX: top.maxX - jx, minZ: top.minZ + jz, maxZ: top.maxZ - jz };
            buildings.push({ box: lotBox(top, y1, h), color, style });
          } else {
            buildings.push({ box: lotBox(top, podH, h), color, style });
          }
        } else if (h > 45 && rand() < 0.4) {
          // classic setback: wide base + narrower top
          const baseH = h * (0.45 + 0.2 * rand());
          buildings.push({ box: lotBox(lot, 0, baseH), color, style });
          const insetX = w * (0.12 + 0.12 * rand());
          const insetZ = d * (0.12 + 0.12 * rand());
          top = { minX: lot.minX + insetX, maxX: lot.maxX - insetX, minZ: lot.minZ + insetZ, maxZ: lot.maxZ - insetZ };
          buildings.push({ box: lotBox(top, baseH, h), color, style });
        } else {
          buildings.push({ box: lotBox(lot, 0, h), color, style });
        }
        addRoof(top, h, style);
      }
    }
  }

  function lotBox(r: Rect, y0: number, y1: number): AABB {
    return { minX: r.minX, minY: y0, minZ: r.minZ, maxX: r.maxX, maxY: y1, maxZ: r.maxZ };
  }

  function addRoof(r: Rect, roofY: number, style: number) {
    const w = r.maxX - r.minX;
    const d = r.maxZ - r.minZ;
    const cx = (r.minX + r.maxX) / 2;
    const cz = (r.minZ + r.maxZ) / 2;
    const prop = (kind: Prop['kind'], x: number, z: number, s = 1, h = 0) =>
      props.push({ kind, x, y: roofY, z, yaw: Math.floor(rand() * 4) * (Math.PI / 2), s, v: 0, c: 0, h });
    let busy = false;
    if (roofY > 130 && rand() < 0.55) {
      prop('spire', cx, cz, 1, Math.min(70, roofY * (0.12 + rand() * 0.18))); // spire with aviation lights
      busy = true;
    } else if (style === 2 && roofY > 60 && w > 16 && d > 16 && rand() < 0.4) {
      prop('helipad', cx, cz, Math.min(w, d) * 0.36);
      busy = true;
    }
    if (style !== 2 && roofY < 75 && w > 10 && d > 10 && rand() < 0.45) {
      // a wooden water tank on steel legs, toward a corner
      const x = rand() < 0.5 ? r.minX + 3.5 : r.maxX - 3.5;
      const z = rand() < 0.5 ? r.minZ + 3.5 : r.maxZ - 3.5;
      prop('tank', x, z);
    }
    // AC units and stair huts: little ledges to land on
    const count = Math.floor(rand() * 3);
    for (let i = 0; i < count; i++) {
      const sx = 2 + rand() * 4;
      const sz = 2 + rand() * 4;
      const sh = 0.8 + rand() * 2.7;
      const ww = w - sx - 2;
      const dd = d - sz - 2;
      if (ww <= 0 || dd <= 0) continue;
      const x = r.minX + 1 + rand() * ww;
      const z = r.minZ + 1 + rand() * dd;
      if (busy && Math.abs(x + sx / 2 - cx) < 6 && Math.abs(z + sz / 2 - cz) < 6) continue;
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
    if (b.style < 3 && Math.hypot(cx, cz) < pitch * 2.5 && b.box.maxY > spawnBox.maxY) spawnBox = b.box;
  }
  const spawn = new THREE.Vector3(
    (spawnBox.minX + spawnBox.maxX) / 2,
    spawnBox.maxY + 0.5,
    (spawnBox.minZ + spawnBox.maxZ) / 2,
  );
  // nothing on the spawn roof's middle (so you don't start inside a spire)
  for (let i = props.length - 1; i >= 0; i--) {
    const p = props[i];
    if (Math.abs(p.y - spawnBox.maxY) < 0.01 && Math.abs(p.x - spawn.x) < 8 && Math.abs(p.z - spawn.z) < 8) props.splice(i, 1);
  }

  // some blocks become buildings you can fly through
  const gates = addGates(built, buildings, props, spawnBox);

  const landHalf = halfSize + cfg.waterfront;
  props.push(...generateStreetProps({ blocks, parks, plazas, halfSize, landHalf }, rand));
  return { buildings, gates, blocks, parks, plazas, props, halfSize, landHalf, spawn };
}

export function buildCityCollision(layout: CityLayout): World {
  const world = new World(25);
  world.landHalf = layout.landHalf;
  for (const b of layout.buildings) world.addBox(b.box);
  // raised sidewalks (you step up the curb) and solid lamp posts
  for (const b of layout.blocks) world.addBox(curbBox(b));
  lampSpots(layout).forEach((s, i) => world.lampBox.set(world.addBox(lampBox(s)), i));
  // tree trunks, parked cars, traffic-light poles, tanks, spires, fountains, piers...
  layout.props.forEach((p, i) => {
    for (const b of propBoxes(p)) world.propBox.set(world.addBox(b), i);
  });
  return world;
}

/** How many shock-wave hits the facade shader remembers (broken windows). */
export const SHATTER_N = 48;

/** Uniforms shared by the facade shader and GlassBreaker. */
export interface GlassUniforms {
  /** blast centres (xyz) and radius (w; 0 = unused slot) */
  uShatter: { value: THREE.Vector4[] };
  /** when each blast went off (uGlassTime clock), packed four to a vec4 */
  uShatterT: { value: THREE.Vector4[] };
  uGlassTime: { value: number };
  /** speed of the shock front: windows break as it reaches them */
  uShockSpeed: { value: number };
}

export function makeGlassUniforms(): GlassUniforms {
  return {
    uShatter: { value: Array.from({ length: SHATTER_N }, () => new THREE.Vector4(0, 0, 0, 0)) },
    uShatterT: { value: Array.from({ length: SHATTER_N / 4 }, () => new THREE.Vector4()) },
    uGlassTime: { value: 0 },
    uShockSpeed: { value: CONFIG.flight.shockSpeed },
  };
}

/**
 * What the facade shader needs at every pixel: the world position, the building's box,
 * style and seed, and whether a blast reached it. The facades themselves are drawn by
 * restyleCity (style/Painterly.ts).
 */
function addFacades(mat: THREE.MeshStandardMaterial, glass: GlassUniforms) {
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, glass);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aStyle;
        attribute float aSeed;
        attribute float aBroken;
        varying float vBroken;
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
        vBroken = aBroken;
        vCenter = (fm * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        vSize = vec3(length(fm[0].xyz), length(fm[1].xyz), length(fm[2].xyz));`,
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
  ground.name = 'promenade';
  layer((L - 12) * 2, 0x4d7536, 0.95, 1).name = 'waterfront-park';
  // the street grid: asphalt with lane markings, crosswalks and stop lines
  const street = layer(layout.halfSize * 2 + CONFIG.city.streetWidth, 0x3b3d42, 0.95, 2);
  street.material = makeRoadMaterial(layout);
  (street.material as THREE.MeshStandardMaterial).polygonOffset = true;
  (street.material as THREE.MeshStandardMaterial).polygonOffsetFactor = -2;
  (street.material as THREE.MeshStandardMaterial).polygonOffsetUnits = -8;

  // seawall: the land is a slab standing in the sea, with a railing along the edge
  const wallMat = new THREE.MeshStandardMaterial({ color: 0x8e8a80, roughness: 0.9 });
  const wall = new THREE.Mesh(new THREE.BoxGeometry(L * 2, 6, L * 2), wallMat);
  wall.name = 'seawall';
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
    rail.name = 'railing';
    rail.position.set(x, 1.05, z);
    scene.add(rail);
  }

  // raised sidewalks with curbs (parks are grass inside a paved path), and street lamps
  const tiles = makeSidewalks(layout);
  scene.add(tiles);
  // trees, cars, traffic lights, lamps, street furniture, rooftop and waterfront features
  const props = buildPropMeshes(layout, scene);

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
  // 1 = a blast has broken windows on this building (the shader then checks uShatter)
  const broken = new THREE.InstancedBufferAttribute(new Float32Array(n), 1);
  broken.setUsage(THREE.DynamicDrawUsage);
  boxGeo.setAttribute('aBroken', broken);
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.8, metalness: 0.05 });
  // shock-wave hits that broke windows (see GlassBreaker)
  const glassUniforms = makeGlassUniforms();
  addFacades(mat, glassUniforms);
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
  return {
    ground,
    tiles,
    buildings: mesh,
    ocean,
    props,
    glassUniforms,
    broken,
  };
}

/**
 * Height of the surface you'd land on at (x, z), ignoring buildings: the sea, the
 * road, or the top of a sidewalk (curb height inside a block).
 */
export function makeSurfaceHeight(layout: CityLayout) {
  const cfg = CONFIG.city;
  const pitch = cfg.blockSize + cfg.streetWidth;
  const hw = cfg.streetWidth / 2;
  return (x: number, z: number) => {
    if (Math.abs(x) > layout.landHalf || Math.abs(z) > layout.landHalf) return WATER_Y;
    if (Math.abs(x) > layout.halfSize + hw || Math.abs(z) > layout.halfSize + hw) return 0;
    const qx = x + layout.halfSize;
    const qz = z + layout.halfSize;
    const fx = qx - pitch * Math.round(qx / pitch);
    const fz = qz - pitch * Math.round(qz / pitch);
    return Math.abs(fx) >= hw && Math.abs(fz) >= hw ? cfg.curbHeight : 0;
  };
}
