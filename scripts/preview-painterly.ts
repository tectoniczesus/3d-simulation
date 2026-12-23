/**
 * Draws preview pictures of the painterly look on the CPU, from the game's own city data
 * and the real shader source (src/style/glsl.ts, run by glsl-cpu.ts). It has the city,
 * streets, sea, sky, suit, trees, cars, lamps, bridge, light, shadows of buildings, haze
 * and glow, but not people, effects, the suit's fine texture or shadows of small things.
 *
 *   npx tsx scripts/preview-painterly.ts <output folder> [view names] [rows, default 270] [samples per pixel side, default 1]
 */
import * as THREE from 'three';
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG } from '../src/config';
import { generateCity } from '../src/world/City';
import { World, WATER_Y, makeRayHit } from '../src/world/Collision';
import { curbBox } from '../src/world/Streets';
import { buildCityMeshes } from '../src/world/City';
import { buildBridge } from '../src/world/Bridge';
import { Player } from '../src/player/Player';
import { PlayerVisual } from '../src/player/PlayerVisual';
import { col, G_CORE, G_FACADE, G_GRADE, G_POOLS, G_SKY, G_STREET, SUN_GLSL } from '../src/style/glsl';
import { G_METAL } from '../src/style/metal';
import { G_WATER } from '../src/style/water';
import { PROP_COLOR } from '../src/style/propColor';
import { restyleLayout } from '../src/style/Painterly';
import { PAL } from '../src/style/palette';
import { SMOOTH, SUNSET_DIR } from '../src/style/Style';
import { rasterize } from './raster';
import { styleBuilding } from '../src/style/districts';
import { compileGLSL } from './glsl-cpu';

type F = (...a: unknown[]) => number[];
const G = compileGLSL(
  G_CORE + G_METAL + G_SKY + G_FACADE + G_STREET + G_WATER + G_POOLS + G_GRADE +
    `void shadeProp(vec3 vInst, vec4 vColor, float vKind, float uTime, inout vec4 diffuseColor, inout vec3 glow, inout vec3 sh) {
      float shine = 0.0;
      ${PROP_COLOR}
      sh = vec3(shine);
    }
    vec3 heroRim(vec3 c, vec3 n, vec3 v) {
      float tRim = 1.0 - clamp(dot(n, v), 0.0, 1.0);
      return c + ${col(PAL.sun)} * smoothstep(0.55, 0.95, tRim) * smoothstep(-0.5, 0.3, dot(n, ${SUN_GLSL})) * 0.55;
    }`,
) as unknown as Record<string, F>;
const bayer = G.pBayer as unknown as (p: number[]) => number;

const layout = generateCity();
restyleLayout(layout);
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

// the things the rays below don't draw: props, the bridge and the suit
const scene = new THREE.Scene();
const city = buildCityMeshes(layout, scene);
buildBridge(scene, layout.landHalf);
scene.traverse((o) => {
  const mat = (o as THREE.Mesh).material as THREE.Material | undefined;
  if (!mat || Array.isArray(mat)) return;
  const key = Object.prototype.hasOwnProperty.call(mat, 'customProgramCacheKey') ? mat.customProgramCacheKey() : '';
  if (/^(city-|ocean|pedestrian)/.test(key) || ['promenade', 'waterfront-park', 'railing'].includes(o.name)) o.visible = false;
});
const player = new Player(world, layout.spawn);
const visual = new PlayerVisual(scene);
const down = new Set<string>();
const input = { isDown: (c: string) => down.has(c), wasPressed: () => false };
const dt = 1 / CONFIG.physicsHz;
/** pose the suit by playing the game for a moment; camera offset is from the hero */
function pose(flying: boolean) {
  const run = (secs: number, keys: string[], yaw: number) => {
    down.clear();
    keys.forEach((k) => down.add(k));
    for (let i = 0; i < secs / dt; i++) {
      player.prevPos.copy(player.pos);
      const forward = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
      player.step(dt, input, { yaw, position: player.pos.clone().addScaledVector(forward, -6), forward });
      visual.update(dt, player, player.pos);
    }
  };
  if (flying) {
    run(0.8, ['KeyW'], 0.4);
    run(1.2, ['Space'], 0.4);
    run(2.2, ['KeyW'], 0.4);
  } else run(1, [], 0);
  return player.pos;
}

const VIEWS: Record<string, [number[], number[], ('stand' | 'fly')?]> = {
  hero: [[-2.1, 1.5, -2.6], [0, 1.0, 0], 'stand'],
  heroback: [[0.9, 2.6, 5.4], [0.6, 1.3, 0], 'stand'],
  fly: [[-2.4, 1.6, 4.2], [0, 0.4, 0], 'fly'],
  corner: [[20, 5, 60], [40, 6, -30]],
  // position, look-at
  skyline: [[-330, 150, -420], [200, 70, 200]],
  street: [[32, 9, 150], [30, 14, 0]],
  rooftop: [[250, 75, 330], [520, 25, 620]],
  harbor: [[60, 38, 1190], [-90, 30, 700]],
  sunward: [[260, 120, -100], [-340, 100, 300]],
  homes: [[-590, 26, -170], [-690, 8, -60]],
};

/** what opaque_fragment and fog_fragment do with the parts */
const light = (c: number[], glow: number[]) => (SMOOTH ? c.map((v, k) => Math.min(v, 0.92) + Math.min(glow[k], 1) * 1.5) : c.map((v, k) => v + Math.min(glow[k], 1)));
const haze = (c: number[], depth: number, d: THREE.Vector3, y: number, b: number): number[] => (SMOOTH ? G.pAir(c, depth, d.toArray(), y, b) : G.pHaze(c, depth, b));
/** roughly the game's bloom: bright pixels blurred at a few sizes and added back */
function addGlow(c: Float32Array, tmp: Float32Array, W: number, H: number) {
  const src = new Float32Array(c.length);
  for (let i = 0; i < c.length; i += 3) if (0.2126 * c[i] + 0.7152 * c[i + 1] + 0.0722 * c[i + 2] > 0.95) for (let k = 0; k < 3; k++) src[i + k] = c[i + k];
  let from = src;
  for (const r of [1, 2, 5, 11].map((v) => Math.max(1, Math.round((v * H) / 540)))) {
    for (const [step, n, m, stride] of [[1, W, H, W], [W, H, W, 1]]) {
      const out = new Float32Array(c.length);
      for (let j = 0; j < m; j++)
        for (let k = 0; k < 3; k++) {
          let sum = 0;
          const at = (i: number) => (i < 0 || i >= n ? 0 : from[(j * stride + i * step) * 3 + k]);
          for (let i = -r; i <= r; i++) sum += at(i);
          for (let i = 0; i < n; i++) {
            out[(j * stride + i * step) * 3 + k] = sum / (2 * r + 1);
            sum += at(i + r + 1) - at(i - r);
          }
        }
      from = out;
    }
    for (let i = 0; i < c.length; i++) tmp[i] += from[i] * 0.42 * 0.75;
  }
  for (let i = 0; i < c.length; i++) c[i] += tmp[i];
}

function render(name: string, W = 480, H = 270, ss = 1) {
  W *= ss;
  H *= ss;
  const lamps = (base: number[], glow: number[], k: number) => {
    const l = G.pLamps([p.x, p.z], pitch, layout.halfSize, CONFIG.city.streetWidth) as unknown as number;
    const w = new THREE.Color(PAL.window).toArray();
    for (let q = 0; q < 3; q++) glow[q] += base[q] * w[q] * l * k;
  };
  const [pos0, look0, stance] = VIEWS[name];
  const at = stance ? pose(stance === 'fly') : new THREE.Vector3();
  visual.root.visible = !!stance;
  const pos = [pos0[0] + at.x, pos0[1] + at.y, pos0[2] + at.z];
  const look = [look0[0] + at.x, look0[1] + at.y, look0[2] + at.z];
  const cam = new THREE.PerspectiveCamera(CONFIG.camera.fov, W / H, 0.1, 3500);
  cam.position.fromArray(pos);
  cam.lookAt(new THREE.Vector3().fromArray(look));
  cam.updateMatrixWorld();
  const o = cam.position;
  const fwd = cam.getWorldDirection(new THREE.Vector3());
  const ray = (x: number, y: number) =>
    new THREE.Vector3((x / W) * 2 - 1, 1 - (y / H) * 2, 0.5).unproject(cam).sub(o).normalize();
  city.props.update(3, o);
  const R = rasterize(scene, cam, W, H, 260);
  const glows = new Float32Array(W * H * 3);
  const linear = new Float32Array(W * H * 3);
  const vz = new THREE.Vector3();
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
      const ri = y * W + x;
      const solid = R.hit[ri];
      const rd = R.depth[ri] / d.dot(fwd);
      if (solid && rd < t) {
        const tint = [...R.tint.subarray(ri * 3, ri * 3 + 3)];
        const base = [...R.col.subarray(ri * 3, ri * 3 + 3)];
        const N = [...R.nor.subarray(ri * 3, ri * 3 + 3)];
        const len = Math.hypot(N[0], N[1], N[2]) || 1;
        n.set(N[0] / len, N[1] / len, N[2] / len);
        if (solid.mat.side === THREE.DoubleSide && n.dot(d) > 0) n.negate();
        n.toArray(N);
        p.fromArray(R.pos, ri * 3);
        const glow = [0, 0, 0];
        let metal = solid.mat.metalness;
        let rough = solid.mat.roughness;
        let diffuse = [...base.map((v, k) => v * tint[k]), 1];
        const kind = R.kind[ri];
        if (solid.mesh.geometry.getAttribute('aKind')) {
          if (kind > 0.5 && !(kind > 4.5 && kind < 5.5)) diffuse = [...base, 1];
          const sh = [0, 0, 0];
          G.shadeProp(tint, diffuse.slice(), kind, 3, diffuse, glow, sh);
          metal = sh[0];
          rough = 0.25;
        } else {
          const e = solid.mat.emissive;
          const k = solid.mat.emissiveIntensity;
          glow[0] = e.r * k; glow[1] = e.g * k; glow[2] = e.b * k;
        }
        let s = Math.max(0, n.dot(sun));
        if (s > 0 && rd < 700 && world.raycast(p.clone().addScaledVector(n, 0.05), sun, 1200, shadowHit) && shadowHit.box >= 0) s = 0;
        const V = vz.copy(d).negate().toArray();
        rgb = G.pToon(diffuse.slice(0, 3), s, N, 3, b);
        if (SMOOTH && metal > 0.2) rgb = G.pMetal(rgb, diffuse.slice(0, 3), N, V, s, metal, rough);
        let up: THREE.Object3D | null = solid.mesh;
        while (up && up !== visual.root) up = up.parent;
        if (SMOOTH && up) rgb = G.heroRim(rgb, N, V);
        rgb = light(rgb, glow);
        rgb = haze(rgb, R.depth[ri], d, p.y, b);
      } else if (t === Infinity) rgb = G.pSky(d.toArray(), sunA, 3, b);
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
          base = [0, 0, 0];
          if (a < layout.halfSize + CONFIG.city.streetWidth / 2) base = G.pRoad([p.x, p.z], pitch, layout.halfSize, CONFIG.city.streetWidth, [foot[0], foot[2]]);
          if (SMOOTH && a < layout.halfSize + CONFIG.city.streetWidth / 2) lamps(base, glow, 1.7);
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
            d.toArray(),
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
        if (SMOOTH && box >= nB) lamps(base, glow, 0.95);
        let s = Math.max(0, n.dot(sun));
        if (s > 0 && t < 700 && world.raycast(p.clone().addScaledVector(n, 0.05), sun, 1200, shadowHit) && shadowHit.box >= 0) s = 0;
        rgb = light(G.pToon(base, s, N, 3, b), glow);
        rgb = haze(rgb, t * d.dot(fwd), d, p.y, b);
      }
      if (rgb.some((v) => !Number.isFinite(v))) throw new Error(`NaN at ${x},${y} in ${name}`);
      linear.set(rgb, ri * 3);
    }
  }
  if (SMOOTH) addGlow(linear, glows, W, H);
  const w = Math.floor(W / ss);
  const h = Math.floor(H / ss);
  const px = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let sum = [0, 0, 0];
      for (let k = 0; k < ss * ss; k++) {
        const i = ((y * ss + Math.floor(k / ss)) * W + x * ss + (k % ss)) * 3;
        for (let q = 0; q < 3; q++) sum[q] += linear[i + q] / (ss * ss);
      }
      if (SMOOTH) sum = G.pGrade(sum, [(x + 0.5) / w, 1 - (y + 0.5) / h]);
      c.setRGB(Math.min(1, sum[0]), Math.min(1, sum[1]), Math.min(1, sum[2]));
      px.writeUIntBE(c.getHex(), (y * w + x) * 3, 3);
    }
  return { px, W: w, H: h };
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
const samples = Number(process.argv[5] ?? 1);
for (const name of process.argv[3] ? process.argv[3].split(',') : Object.keys(VIEWS)) {
  const t0 = performance.now();
  writeFileSync(join(out, `preview-${name}.png`), png(render(name, Math.round((rows * 16) / 9), rows, samples), rows > 300 ? 1 : 2));
  console.log(`${name}: ${((performance.now() - t0) / 1000).toFixed(1)} s`);
}
