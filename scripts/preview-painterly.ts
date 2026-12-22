/**
 * Draws preview pictures of the painterly look on the CPU, from the game's own city data
 * and the real shader source (src/style/glsl.ts, run by glsl-cpu.ts). It has the city,
 * streets, sea, sky, light bands, shadows, haze and dither, but not the hero, trees, cars,
 * people or effects.
 *
 *   npx tsx scripts/preview-painterly.ts <output folder> [view names] [rows, default 270]
 */
import * as THREE from 'three';
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG } from '../src/config';
import { generateCity } from '../src/world/City';
import { World, WATER_Y, makeRayHit } from '../src/world/Collision';
import { curbBox } from '../src/world/Streets';
import { G_CORE, G_FACADE, G_SKY, G_STREET, G_WATER } from '../src/style/glsl';
import { SUNSET_DIR } from '../src/style/Style';
import { styleBuilding } from '../src/style/districts';
import { compileGLSL } from './glsl-cpu';

type F = (...a: unknown[]) => number[];
const G = compileGLSL(G_CORE + G_SKY + G_FACADE + G_STREET + G_WATER) as unknown as Record<string, F>;
const bayer = G.pBayer as unknown as (p: number[]) => number;

const layout = generateCity();
const world = new World(25);
for (const b of layout.buildings) world.addBox(b.box);
const nB = layout.buildings.length;
for (const b of layout.blocks) world.addBox(curbBox(b));
const looks = layout.buildings.map((b) => {
  const s = styleBuilding(b, layout);
  return { dist: s.dist, base: new THREE.Color(s.color).toArray() as number[] };
});
const seeds = layout.buildings.map((b) => (Math.abs(Math.sin(b.box.minX * 12.9898 + b.box.minZ * 78.233 + b.box.minY)) * 43758.5453) % 1);
const parks = new Set(layout.parks);
const plazas = new Set(layout.plazas);
const sun = new THREE.Vector3(...SUNSET_DIR).normalize();
const sunA = sun.toArray();
const pitch = CONFIG.city.blockSize + CONFIG.city.streetWidth;
const hit = makeRayHit();
const shadowHit = makeRayHit();
const L = layout.landHalf;

const VIEWS: Record<string, [number[], number[]]> = {
  // position, look-at
  skyline: [[-330, 150, -420], [200, 70, 200]],
  street: [[32, 9, 150], [30, 14, 0]],
  rooftop: [[250, 75, 330], [520, 25, 620]],
  harbor: [[60, 38, 1190], [-90, 30, 700]],
  sunward: [[260, 120, -100], [-340, 100, 300]],
  homes: [[-590, 26, -170], [-690, 8, -60]],
};

function render(name: string, W = 480, H = 270) {
  const [pos, look] = VIEWS[name];
  const cam = new THREE.PerspectiveCamera(CONFIG.camera.fov, W / H, 0.1, 3500);
  cam.position.fromArray(pos);
  cam.lookAt(new THREE.Vector3().fromArray(look));
  cam.updateMatrixWorld();
  const o = cam.position;
  const fwd = cam.getWorldDirection(new THREE.Vector3());
  const ray = (x: number, y: number) =>
    new THREE.Vector3((x / W) * 2 - 1, 1 - (y / H) * 2, 0.5).unproject(cam).sub(o).normalize();
  const px = Buffer.alloc(W * H * 3);
  const c = new THREE.Color();
  const n = new THREE.Vector3();
  const p = new THREE.Vector3();
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const d = ray(x + 0.5, y + 0.5);
      const b = bayer([x + 0.5, H - y - 0.5]);
      let rgb: number[];
      let t = Infinity;
      let box = -1;
      if (world.raycast(o, d, 3200, hit) && hit.box >= 0) {
        t = hit.dist;
        box = hit.box;
        n.copy(hit.normal);
      }
      const land = d.y < 0 ? -o.y / d.y : Infinity;
      const onLand = land < t && Math.max(Math.abs(o.x + d.x * land), Math.abs(o.z + d.z * land)) < L;
      const sea = d.y < 0 ? (WATER_Y - o.y) / d.y : Infinity;
      if (onLand) {
        t = land;
        box = -2;
        n.set(0, 1, 0);
      } else if (sea < t && sea < 3400) {
        t = sea;
        box = -3;
        n.set(0, 1, 0);
      }
      if (t === Infinity) rgb = G.pSky(d.toArray(), sunA, 3, b);
      else {
        p.copy(o).addScaledVector(d, t);
        // footprint of the pixel: where the neighbouring rays meet the same plane
        const foot = [0, 0, 0];
        for (const [ax, ay] of [[1, 0], [0, 1]]) {
          const d2 = ray(x + 0.5 + ax, y + 0.5 + ay);
          const t2 = (n.dot(p) - n.dot(o)) / n.dot(d2);
          foot[0] += Math.abs(o.x + d2.x * t2 - p.x);
          foot[1] += Math.abs(o.y + d2.y * t2 - p.y);
          foot[2] += Math.abs(o.z + d2.z * t2 - p.z);
        }
        const P = p.toArray() as number[];
        const N = n.toArray() as number[];
        const glow = [0, 0, 0];
        let base: number[];
        if (box === -3) {
          const shore = Math.max(Math.abs(p.x), Math.abs(p.z)) - L;
          base = G.pWater([p.x, p.z], shore, d.toArray(), sunA, 0, 3, [foot[0], foot[2]], b);
        } else if (box === -2) {
          const a = Math.max(Math.abs(p.x), Math.abs(p.z));
          if (a < layout.halfSize + CONFIG.city.streetWidth / 2) base = G.pRoad([p.x, p.z], pitch, layout.halfSize, CONFIG.city.streetWidth, [foot[0], foot[2]]);
          else if (a < L - 12) base = G.pGrass([p.x, p.z], Math.max(foot[0], foot[2])) as number[];
          else base = new THREE.Color(0xd9c7b0).toArray();
        } else if (box < nB) {
          const bb = layout.buildings[box];
          const q = bb.box;
          base = G.pFacade(
            P,
            N,
            [(q.minX + q.maxX) / 2, q.minY, (q.minZ + q.maxZ) / 2],
            [q.maxX - q.minX, q.maxY - q.minY, q.maxZ - q.minZ],
            [bb.style, looks[box].dist, seeds[box], 0],
            looks[box].base,
            foot,
            b,
            glow,
          );
        } else {
          const r = layout.blocks[box - nB];
          const kind = parks.has(r) ? 1 : plazas.has(r) ? 2 : 0;
          const hx = (r.maxX - r.minX) / 2;
          const hz = (r.maxZ - r.minZ) / 2;
          base = G.pPave([p.x, p.z], [p.x - r.minX - hx, p.z - r.minZ - hz], [hx, hz], kind, n.y > 0.5, [foot[0], foot[2]]);
        }
        let s = Math.max(0, n.dot(sun));
        if (s > 0 && t < 700 && world.raycast(p.clone().addScaledVector(n, 0.05), sun, 1200, shadowHit) && shadowHit.box >= 0) s = 0;
        rgb = G.pToon(base, s, N, 3, b).map((v, k) => v + glow[k]);
        rgb = G.pHaze(rgb, t * d.dot(fwd), b);
      }
      if (rgb.some((v) => !Number.isFinite(v))) throw new Error(`NaN at ${x},${y} in ${name}`);
      c.setRGB(Math.min(1, rgb[0]), Math.min(1, rgb[1]), Math.min(1, rgb[2]));
      const hex = c.getHex();
      px.writeUIntBE(hex, (y * W + x) * 3, 3);
    }
  }
  return { px, W, H };
}

/** minimal PNG writer, scaled up by whole pixels */
function png({ px, W, H }: { px: Buffer; W: number; H: number }, k = 2) {
  const w = W * k;
  const h = H * k;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) px.copy(raw, y * (w * 3 + 1) + 1 + x * 3, (Math.floor(y / k) * W + Math.floor(x / k)) * 3, (Math.floor(y / k) * W + Math.floor(x / k)) * 3 + 3);
  const table = Array.from({ length: 256 }, (_, n) => {
    for (let j = 0; j < 8; j++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n >>> 0;
  });
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    let crc = 0xffffffff;
    for (const b of body) crc = table[(crc ^ b) & 255] ^ (crc >>> 8);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const out = process.argv[2] ?? '.';
const rows = Number(process.argv[4] ?? 270);
for (const name of process.argv[3] ? process.argv[3].split(',') : Object.keys(VIEWS)) {
  const t0 = performance.now();
  writeFileSync(join(out, `preview-${name}.png`), png(render(name, Math.round((rows * 16) / 9), rows), rows > 400 ? 1 : 2));
  console.log(`${name}: ${((performance.now() - t0) / 1000).toFixed(1)} s`);
}
