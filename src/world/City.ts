import * as THREE from 'three';
import { CONFIG } from '../config';
import { World, WATER_Y, type AABB } from './Collision';
import { Ocean } from './Ocean';
import { curbBox, lampBox, lampSpots, makeRoadMaterial, makeSidewalks } from './Streets';
import { buildPropMeshes, generateStreetProps, propBoxes, type Prop } from './Props';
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

  const landHalf = halfSize + cfg.waterfront;
  props.push(...generateStreetProps({ blocks, parks, plazas, halfSize, landHalf }, rand));
  return { buildings, blocks, parks, plazas, props, halfSize, landHalf, spawn };
}

export function buildCityCollision(layout: CityLayout): World {
  const world = new World(25);
  world.landHalf = layout.landHalf;
  for (const b of layout.buildings) world.addBox(b.box);
  // raised sidewalks (you step up the curb) and solid lamp posts
  for (const b of layout.blocks) world.addBox(curbBox(b));
  for (const s of lampSpots(layout)) world.addBox(lampBox(s));
  // tree trunks, parked cars, traffic-light poles, tanks, spires, fountains, piers...
  for (const p of layout.props) for (const b of propBoxes(p)) world.addBox(b);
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
 * Facades, drawn in the building shader from world position (no textures, any size):
 *  - glass towers (style 2): mirror-coated curtain walls between aluminium mullions,
 *    with dark spandrel glass between floors
 *  - brick (0) and concrete (1): punched windows with stone sills and lintels, rain
 *    streaks, brick coursing up close, a darker stone base storey and a cornice
 *  - shop windows at street level
 *  - behind every window a room (interior mapping): walls, floor, ceiling lights,
 *    a desk, seen in the right perspective as you move; some have blinds down,
 *    about half have the lights on
 *  - windows inside a shock-wave hit (uShatter) are broken out: a dark hole into the
 *    room with jagged glass left in the frame
 * The grid fades to its average when windows shrink below a pixel, so distant
 * towers don't shimmer.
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
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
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
        float fHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float fNoise(vec2 p) {
          vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(fHash(i), fHash(i + vec2(1.0, 0.0)), f.x), mix(fHash(i + vec2(0.0, 1.0)), fHash(i + vec2(1.0, 1.0)), f.x), f.y);
        }
        // soft-edged box mask, antialiased by the pixel footprint aa
        float fBox(vec2 f, vec2 lo, vec2 hi, vec2 aa) {
          vec2 m = smoothstep(lo - aa, lo + aa, f) * (1.0 - smoothstep(hi - aa, hi + aa, f));
          return m.x * m.y;
        }
        // light coming out of a room seen through a window: p0 = entry point on the
        // window (x across, y up, z = 0), d = view direction (z into the room)
        vec3 fRoom(vec3 p0, vec3 d, vec3 size, float rnd, float lit) {
          vec3 dd = vec3(abs(d.x) < 1e-4 ? 1e-4 : d.x, abs(d.y) < 1e-4 ? 1e-4 : d.y, max(d.z, 1e-4));
          float tx = dd.x > 0.0 ? (size.x - p0.x) / dd.x : -p0.x / dd.x;
          float ty = dd.y > 0.0 ? (size.y - p0.y) / dd.y : -p0.y / dd.y;
          float tz = (size.z - p0.z) / dd.z;
          float t = min(min(tx, ty), tz);
          vec3 hp = p0 + dd * t;
          vec3 wallC = mix(vec3(0.78, 0.75, 0.69), vec3(0.62, 0.68, 0.74), step(0.5, fract(rnd * 3.7))) * (0.75 + 0.35 * fract(rnd * 7.3));
          vec3 col;
          if (t == ty) {
            if (dd.y < 0.0) {
              col = fract(rnd * 3.1) > 0.5
                ? vec3(0.36, 0.22, 0.12) * (0.8 + 0.2 * fNoise(hp.xz * vec2(9.0, 0.7)))
                : vec3(0.2, 0.21, 0.23) * (0.9 + 0.1 * fNoise(hp.xz * 6.0));
            } else {
              vec2 cp = fract(hp.xz / vec2(1.6, 1.8));
              float panel = fBox(cp, vec2(0.3), vec2(0.7), vec2(0.03));
              col = vec3(0.8) + panel * lit * vec3(5.0, 4.7, 4.2);
            }
          } else if (t == tx) {
            col = wallC * 0.8;
          } else {
            col = wallC;
            float pic = fBox(vec2(hp.x / size.x, hp.y / size.y), vec2(0.36, 0.38), vec2(0.64, 0.62), vec2(0.01));
            col = mix(col, vec3(0.18, 0.24, 0.3) * (0.5 + fract(rnd * 13.0)), pic * step(0.3, fract(rnd * 5.7)));
          }
          // a desk partway into the room
          float tdz = (size.z * 0.42 - p0.z) / dd.z;
          if (tdz > 0.0 && tdz < t) {
            vec3 dp = p0 + dd * tdz;
            if (dp.y < 0.78 && dp.x > size.x * 0.15 && dp.x < size.x * 0.85) {
              col = vec3(0.17, 0.15, 0.13) * (0.8 + 0.4 * fract(rnd * 17.0));
              hp = dp;
            }
          }
          // daylight reaches the front of the room; lit rooms are brighter
          float light = mix(0.12, 0.3, lit) * mix(1.0, 0.4, clamp(hp.z / size.z, 0.0, 1.0));
          return col * light;
        }`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float fWin = 0.0;
        float fRough = 0.06;
        float fMetal = 0.0;
        float fSeeIn = 0.0;
        vec3 fInterior = vec3(0.0);
        vec3 fN = normalize(vFN);
        if (abs(fN.y) < 0.5 && vStyle < 2.5) {
          // position across this face, from its corner; a whole number of bays per wall
          bool alongZ = abs(fN.x) > 0.5;
          vec3 T = alongZ ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
          float W = alongZ ? vSize.z : vSize.x;
          float u = (alongZ ? vFW.z - vCenter.z : vFW.x - vCenter.x) + W * 0.5;
          float h = vFW.y - vCenter.y;
          float topY = vCenter.y + vSize.y;
          bool curtain = vStyle > 1.5;
          bool street = h < 4.4 && vCenter.y < 0.5;
          float bay = W / max(1.0, floor(W / (curtain ? 1.6 : 3.1) + 0.5));
          float floorH = curtain ? 3.9 : 3.5;
          float shopW = W / max(1.0, floor(W / 4.6 + 0.5));
          // the window cell this pixel is in, and the opening inside it
          vec2 cell = street ? vec2(u / shopW, h / 4.4) : vec2(u / bay, h / floorH);
          vec2 id = floor(cell);
          if (street) id.y = -1.0;
          vec2 f = fract(cell);
          if (street) f.y = cell.y;
          vec2 aa = max(fwidth(cell), vec2(1e-4));
          vec2 lo = street ? vec2(0.07, 0.1) : curtain ? vec2(0.05, 0.2) : vec2(0.24, 0.3);
          vec2 hi = street ? vec2(0.93, 0.89) : curtain ? vec2(0.95, 0.97) : vec2(0.76, 0.84);
          float farF = smoothstep(0.2, 0.55, max(aa.x, aa.y));
          float win = mix(fBox(f, lo, hi, aa), (hi.x - lo.x) * (hi.y - lo.y), farF);
          win *= 1.0 - smoothstep(topY - 1.6, topY - 1.2, vFW.y); // parapet
          float r = fHash(id + vec2(vSeed * 13.7 + fN.x * 5.0, fN.z * 3.0));

          // --- the wall around the windows
          vec3 base = diffuseColor.rgb;
          if (!curtain) {
            if (vStyle < 0.5) {
              // brick coursing, running bond (fades out with distance)
              vec2 bp = vec2(u, h) / vec2(0.24, 0.075);
              bp.x += 0.5 * mod(floor(bp.y), 2.0);
              vec2 baa = max(fwidth(bp), vec2(1e-4));
              float mortar = 1.0 - fBox(fract(bp), vec2(0.05, 0.12), vec2(0.95, 0.88), baa);
              vec3 brickC = base * (0.78 + 0.44 * fHash(floor(bp) + vSeed));
              base = mix(mix(brickC, vec3(0.5, 0.48, 0.45), mortar), base, smoothstep(0.15, 0.45, max(baa.x, baa.y)));
            } else {
              base *= 0.9 + 0.2 * fNoise(vec2(u, h) * 0.6);
            }
            if (!street) {
              // stone sill under each window, lintel over it, rain streaks below the sill
              float sill = fBox(f, vec2(lo.x - 0.03, lo.y - 0.05), vec2(hi.x + 0.03, lo.y), aa);
              float lintel = fBox(f, vec2(lo.x - 0.02, hi.y), vec2(hi.x + 0.02, hi.y + 0.04), aa);
              base = mix(base, vec3(0.72, 0.7, 0.66), max(sill, lintel) * 0.8 * (1.0 - farF));
              float streak = (1.0 - smoothstep(0.0, 0.3, lo.y - f.y)) * step(f.y, lo.y - 0.05) * step(lo.x, f.x) * step(f.x, hi.x) * fNoise(vec2(u * 6.0, h * 0.3));
              base *= 1.0 - 0.3 * streak * (1.0 - farF);
            } else {
              base *= 0.7; // stone base storey
            }
            // cornice at the top with a shadow line under it
            float cornice = smoothstep(topY - 1.25, topY - 1.15, vFW.y) * (1.0 - smoothstep(topY - 0.95, topY - 0.85, vFW.y));
            float shade = smoothstep(topY - 1.45, topY - 1.32, vFW.y) * (1.0 - smoothstep(topY - 1.3, topY - 1.25, vFW.y));
            base = mix(base, vec3(0.7, 0.68, 0.64), cornice);
            base *= 1.0 - 0.35 * shade;
          } else {
            // aluminium mullions; dark spandrel glass between floors
            base = mix(vec3(0.55, 0.57, 0.6), vec3(0.035, 0.04, 0.05), (1.0 - step(lo.y, f.y)) * (1.0 - farF * 0.5));
          }

          // --- the glass
          float b = fHash(vec2(vSeed, 7.3));
          vec3 tint = b < 0.25 ? vec3(0.05, 0.09, 0.14) : b < 0.5 ? vec3(0.05, 0.1, 0.09) : b < 0.75 ? vec3(0.11, 0.085, 0.06) : vec3(0.12, 0.13, 0.14);
          vec3 glassCol = curtain ? tint * 3.2 : vec3(0.012);
          float gMetal = curtain ? 0.85 : 0.0;
          float gRough = 0.025 + r * 0.04;
          float blinds = (r > 0.82 && !street) ? step(mix(lo.y, hi.y, fract(r * 9.1)), f.y) : 0.0;

          // broken by a shock wave? (whole panes, judged at the pane's centre, facing the blast)
          vec3 wcen = vFW;
          float cu = (id.x + 0.5) * (street ? shopW : bay) - W * 0.5;
          if (alongZ) wcen.z = vCenter.z + cu; else wcen.x = vCenter.x + cu;
          wcen.y = vCenter.y + (street ? 2.2 : (id.y + 0.5) * floorH);
          float broken = 0.0;
          float cracked = 0.0;
          // (only buildings a blast reached look through the list)
          for (int i = 0; i < ${SHATTER_N}; i++) {
            if (vBroken < 0.5) break;
            vec4 e = uShatter[i];
            if (e.w <= 0.0) break;
            vec3 dv = e.xyz - wcen;
            float dist = length(dv);
            // the shock front spreads out from the boom: panes go as it reaches them
            if (dot(dv, fN) > 0.0 && (uGlassTime - uShatterT[i / 4][i - (i / 4) * 4]) * uShockSpeed > dist) {
              float reach = e.w * (0.65 + 0.35 * fHash(id + vec2(float(i) * 1.3, vSeed)));
              if (dist < reach) broken = 1.0;
              else if (dist < reach * 1.4) cracked = 1.0;
            }
          }
          if (broken > 0.5) {
            // jagged glass left in the frame
            vec2 fe = min(f - lo, hi - f) / (hi - lo);
            float jag = 0.04 + 0.14 * fNoise(f * vec2(23.0, 17.0) + id * 3.1);
            broken = step(jag, min(fe.x, fe.y));
          }
          float crack = 0.0;
          if (cracked > 0.5 && broken < 0.5 && farF < 0.9) {
            // spider-web cracks from an impact point: radial lines and broken rings
            vec2 dims = (hi - lo) * vec2(street ? shopW : bay, street ? 4.4 : floorH);
            vec2 ip = (vec2(fHash(id + 1.7 + vSeed), fHash(id + 3.1 + vSeed)) * 0.6 + 0.2) * dims;
            vec2 pw = (f - lo) / (hi - lo) * dims - ip;
            float rr = length(pw);
            float a = (atan(pw.y, pw.x) / 6.2832 + 0.5) * 11.0;
            float sector = floor(a);
            float wob = (fNoise(vec2(rr * 9.0, sector * 7.0)) - 0.5) * 0.35;
            float fa = fract(a + wob);
            float dRad = min(fa, 1.0 - fa) * (6.2832 / 11.0) * rr;
            float k = floor(log(max(rr, 1e-3) / 0.06) / 0.55 + 0.5);
            float rk = 0.06 * exp(k * 0.55) * (0.85 + 0.3 * fHash(vec2(sector, k)));
            float dRing = abs(rr - rk) + step(0.55, fHash(vec2(sector * 1.3, k + 0.7))) * 10.0;
            float lw = max(0.004, fwidth(rr) * 0.7);
            crack = 1.0 - smoothstep(lw * 0.4, lw, min(dRad, dRing));
            crack *= clamp(0.008 / lw, 0.15, 1.0);   // thin lines fade with distance
            crack = max(crack, 1.0 - smoothstep(0.03, 0.06, rr)); // crushed spot at the impact
          }

          // --- the room behind
          if (win > 0.0 && farF < 0.6) {
            vec3 V = normalize(vFW - cameraPosition);
            vec3 d = vec3(dot(V, T), V.y, -dot(V, fN));
            float roomW = street ? shopW : curtain ? bay * 3.0 : bay;
            float roomH = street ? 4.4 : floorH;
            vec3 size = vec3(roomW, roomH, curtain ? 7.0 : 5.0);
            vec3 p0 = vec3(mod(u, roomW), street ? h : mod(h, floorH), 0.0);
            float rid = fHash(vec2(floor(u / roomW), id.y) + vec2(vSeed * 3.1 + fN.x * 1.7, fN.z * 2.9));
            float lit = step(0.5, rid) * (1.0 - broken);
            fInterior = fRoom(p0, d, size, rid, lit);
          }
          fInterior = mix(fInterior, vec3(0.045), smoothstep(0.0, 0.6, farF));
          fInterior = mix(fInterior, vec3(0.16, 0.15, 0.135), blinds * (1.0 - broken));
          float cosV = abs(dot(normalize(cameraPosition - vFW), fN));
          float fres = 0.04 + 0.96 * pow(1.0 - cosV, 5.0);
          float transmit = broken > 0.5 ? 0.7 : (curtain ? 0.3 : 0.8) * (1.0 - fres);
          if (broken > 0.5) {
            glassCol = vec3(0.005);
            gMetal = 0.0;
            gRough = 1.0;
          }
          // cracks catch the light: white, rough lines that block the view inside
          glassCol = mix(glassCol, vec3(0.75, 0.8, 0.8), crack);
          gRough = mix(gRough, 0.6, crack);
          gMetal = mix(gMetal, 0.0, crack);
          transmit *= 1.0 - crack;
          diffuseColor.rgb = mix(base, glassCol, win);
          fRough = gRough;
          fMetal = gMetal;
          fWin = win;
          fSeeIn = win * transmit;
        } else if (fN.y > 0.5) {
          // roofs: membrane sheets with seams, tar patches, water stains, a lighter
          // parapet band round the edge; gravel on older buildings
          vec2 rp = vFW.xz;
          vec2 rel = rp - vCenter.xz;
          float edge = min(vSize.x * 0.5 - abs(rel.x), vSize.z * 0.5 - abs(rel.y));
          float n1 = fNoise(rp * 0.15 + vSeed * 17.0);
          float n2 = fNoise(rp * 1.3);
          float n3 = fNoise(rp * 9.0);
          float tone = 0.8 + 0.2 * fHash(vec2(vSeed, 3.3));
          vec3 roof = vStyle > 2.5
            ? diffuseColor.rgb * (0.85 + 0.25 * n2)
            : mix(vec3(0.33, 0.33, 0.34), vec3(0.42, 0.41, 0.39), n1) * tone;
          if (vStyle < 0.5) roof = mix(roof, vec3(0.38, 0.36, 0.33) * (0.8 + 0.4 * n3), 0.6); // gravel
          vec2 sp = rp / vec2(1.0, 6.0);
          vec2 saa = max(fwidth(sp), vec2(1e-4));
          float seam = 1.0 - smoothstep(0.0, saa.x * 1.5 + 0.02, abs(fract(sp.x) - 0.5) * 2.0 - 0.96);
          roof *= 1.0 - 0.12 * seam * (1.0 - smoothstep(0.1, 0.4, saa.x)) * step(vStyle, 2.5);
          roof *= 1.0 - 0.35 * smoothstep(0.6, 0.85, fNoise(rp * 0.4 + 9.0)) * step(vStyle, 2.5); // tar patches
          roof *= 0.85 + 0.15 * smoothstep(0.0, 4.0, edge);                                     // dirt at the parapet
          roof = mix(roof, vec3(0.62, 0.6, 0.56) * (0.9 + 0.2 * n2), (1.0 - smoothstep(0.4, 0.5, edge)) * step(vStyle, 2.5));
          diffuseColor.rgb = roof;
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
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        totalEmissiveRadiance += fInterior * fSeeIn;`,
      )
      .replace(
        '#include <lights_fragment_maps>',
        `#include <lights_fragment_maps>
        // the reflection map is only for reflections; ambient light comes from the hemisphere light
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
  // everything here shows up in reflections
  for (const o of [ground, street, wall, tiles, mesh, ocean.mesh]) reflectable(o);
  scene.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && (o as THREE.Mesh).material === railMat) reflectable(o);
  });
  return {
    ground,
    tiles,
    buildings: mesh,
    ocean,
    props,
    glassUniforms,
    broken,
    /** reflections for the glass and the sea */
    setEnvironment(env: THREE.Texture) {
      mat.envMap = env;
      mat.envMapIntensity = 1;
      mat.needsUpdate = true;
      ocean.setEnvironment(env);
    },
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
