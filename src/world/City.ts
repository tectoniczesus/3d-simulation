import * as THREE from 'three';
import { CONFIG } from '../config';
import { World, type AABB } from './Collision';

export interface Building {
  box: AABB;
  color: number;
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
        const palette = glassy ? PALETTE_GLASS : rand() < 0.5 ? PALETTE_BRICK : PALETTE_CONCRETE;
        const color = palette[Math.floor(rand() * palette.length)];

        const w = lot.maxX - lot.minX;
        const d = lot.maxZ - lot.minZ;
        if (h > 55 && rand() < 0.55) {
          // setback tower: wide base + narrower top
          const baseH = h * (0.45 + 0.2 * rand());
          buildings.push({ box: { ...lotBox(lot, 0, baseH) }, color });
          const insetX = w * (0.12 + 0.12 * rand());
          const insetZ = d * (0.12 + 0.12 * rand());
          const top: Rect = {
            minX: lot.minX + insetX,
            maxX: lot.maxX - insetX,
            minZ: lot.minZ + insetZ,
            maxZ: lot.maxZ - insetZ,
          };
          buildings.push({ box: lotBox(top, baseH, h), color });
          addRoofProps(top, h);
        } else {
          buildings.push({ box: lotBox(lot, 0, h), color });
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

  return { buildings, blocks, parks, halfSize, spawn };
}

export function buildCityCollision(layout: CityLayout): World {
  const world = new World(25);
  for (const b of layout.buildings) world.addBox(b.box);
  return world;
}

/** Creates the visible city: instanced building boxes, sidewalks, parks and ground. */
export function buildCityMeshes(layout: CityLayout, scene: THREE.Scene) {
  // Ground (roads)
  const groundSize = layout.halfSize * 2 + 2000;
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(groundSize, groundSize),
    new THREE.MeshStandardMaterial({ color: 0x3b3d42, roughness: 0.95 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  // Flat tiles (sidewalks + parks): visual only, almost no height
  const tileGeo = new THREE.PlaneGeometry(1, 1);
  tileGeo.rotateX(-Math.PI / 2);
  const tiles = new THREE.InstancedMesh(
    tileGeo,
    new THREE.MeshStandardMaterial({ roughness: 0.9 }),
    layout.blocks.length,
  );
  tiles.receiveShadow = true;
  const m = new THREE.Matrix4();
  const c = new THREE.Color();
  const parkSet = new Set(layout.parks);
  layout.blocks.forEach((r, i) => {
    m.makeScale(r.maxX - r.minX, 1, r.maxZ - r.minZ);
    m.setPosition((r.minX + r.maxX) / 2, 0.02, (r.minZ + r.maxZ) / 2);
    tiles.setMatrixAt(i, m);
    tiles.setColorAt(i, c.setHex(parkSet.has(r) ? 0x4f7a3a : 0x77777a));
  });
  scene.add(tiles);

  // Buildings
  const boxGeo = new THREE.BoxGeometry(1, 1, 1);
  boxGeo.translate(0, 0.5, 0);
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.8, metalness: 0.05 });
  const mesh = new THREE.InstancedMesh(boxGeo, mat, layout.buildings.length);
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
  return { ground, tiles, buildings: mesh };
}
