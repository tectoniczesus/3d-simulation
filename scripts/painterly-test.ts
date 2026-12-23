// Checks the painterly look (DESIGN.md) without a browser: every painterly shader is
// type-checked by glsl-cpu.ts exactly as it is patched together, and the palette, dither,
// light bands, pixel grid and districts are checked against the design's numbers.
import * as THREE from 'three';
import { buildCityCollision, buildCityMeshes, generateCity } from '../src/world/City';
import { makeRayHit } from '../src/world/Collision';
import { buildBridge } from '../src/world/Bridge';
import { Pedestrians } from '../src/world/Pedestrians';
import { PlayerVisual } from '../src/player/PlayerVisual';
import { Sun } from '../src/fx/Sun';
import { GasParticles, ThrustPlume } from '../src/fx/Exhaust';
import { Debris, ImpactFlashes, Particles } from '../src/fx/Effects';
import { installPainterlyShaders, PainterlySky, pixelGrid, PixelPipeline, restyleCity, restyleLayout } from '../src/style/Painterly';
import { G_CORE as CORE, G_FACADE } from '../src/style/glsl';
import { G_METAL } from '../src/style/metal';
import { restyleHero } from '../src/style/hero';
import { buildHarbor } from '../src/style/Harbor';
import { Traffic } from '../src/world/Traffic';
import { addDressingCollision, buildDressing, dressCity } from '../src/style/Dressing';
import { FIREBALL_FRAG } from '../src/fx/Fireball';
import { compileGLSL } from './glsl-cpu';

const G_CORE = CORE + G_METAL; // both go into every shader
let failed = 0;
const check = (name: string, ok: boolean, info = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? ` - ${info}` : ''}`);
};

const before = generateCity();
const layout = generateCity();
restyleLayout(layout);
check(
  'restyling only changes colours',
  layout.props.every((p, i) => {
    const q = before.props[i];
    return p.kind === q.kind && p.x === q.x && p.y === q.y && p.z === q.z && p.s === q.s && p.v === q.v;
  }),
);
const originalFog = THREE.ShaderChunk.fog_fragment;
const chunksBefore = { ...THREE.ShaderChunk } as Record<string, string>;
installPainterlyShaders();
check('fog is replaced', THREE.ShaderChunk.fog_fragment !== originalFog);

const scene = new THREE.Scene();
const world = buildCityCollision(layout);
const city = buildCityMeshes(layout, scene);
buildBridge(scene, layout.landHalf);
new Pedestrians(scene, layout, () => 0, 1);
const visual = new PlayerVisual(scene);
const dust = new Particles(scene, 10, 3.2, 'dust', 1, 0);
new Debris(scene, world);
new ImpactFlashes(scene);
const hot = new GasParticles(scene, 10, 'hot', 4, 0);
const plume = new ThrustPlume(0.075, false);
const sky = new PainterlySky();
const extras = dressCity(layout);
buildDressing(scene, layout, extras, city.props.mats);
buildHarbor(scene, layout.landHalf, city.props.mats);
new Traffic(scene, layout, city.props.mats);
restyleCity(scene, layout, city);
restyleHero(...visual.drawn);
new Sun(scene, new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 3500)).setupMaterials(scene);

// ---------------------------------------------------------------- shaders, as assembled
/** what three provides around our code in a fragment shader */
const PIPE = { 'gl_FragCoord': 'const vec4', 'gl_PointCoord': 'const vec2', 'gl_FragColor': 'vec4', cameraPosition: 'const vec3', viewMatrix: 'const mat4', vColor: 'const vec4' };
const tryCompile = (name: string, src: string, given: Record<string, string> = {}) => {
  try {
    compileGLSL(src, { ...PIPE, ...given });
    check(`shader ${name}`, true);
  } catch (e) {
    check(`shader ${name}`, false, (e as Error).message);
  }
};
/** keep only the lines three's preprocessor would, for a set of defines */
const preprocess = (src: string, defs: Record<string, string>) => {
  const on: boolean[] = [];
  return src
    .split('\n')
    .filter((l) => {
      const m = l.match(/^\s*#(ifdef|ifndef|endif|else)\s*(\w*)/);
      if (!m) return on.every(Boolean) && !/^\s*#include/.test(l);
      if (m[1] === 'endif') on.pop();
      else if (m[1] === 'else') on.push(!on.pop());
      else on.push(m[2] in defs === (m[1] === 'ifdef'));
      return false;
    })
    .join('\n')
    .replace(/\b[A-Z_]{4,}\b/g, (w) => defs[w] ?? w);
};

const seen = new Map<string, THREE.Material>();
scene.traverse((o) => {
  const m = (o as THREE.Mesh).material as THREE.Material | undefined;
  if (m && !Array.isArray(m) && Object.prototype.hasOwnProperty.call(m, 'customProgramCacheKey')) seen.set(m.customProgramCacheKey(), m);
});
const lib = THREE.ShaderLib.physical;
for (const key of ['facades', 'road', 'sidewalk', 'grass', 'ocean', 'props', 'props-wind']) {
  const m = seen.get(`painterly-${key}`);
  if (!m) {
    check(`shader ${key}`, false, 'material not found');
    continue;
  }
  const sh = { vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader, uniforms: {} as Record<string, unknown> };
  m.onBeforeCompile(sh as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
  // our two insertions: declarations after <common>, colour code after <color_fragment>
  const f = sh.fragmentShader;
  const decl = f.slice(f.indexOf('#include <common>') + 17, f.indexOf('#include <dithering_pars_fragment>'));
  const body = f.slice(f.indexOf('#include <color_fragment>') + 25, f.indexOf('#include <alphamap_fragment>'));
  tryCompile(key, `${G_CORE}\n${decl}\nvoid main() {\nvec4 diffuseColor = vec4(1.0);\nvec3 totalEmissiveRadiance = vec3(0.0);\n${body}\ntotalEmissiveRadiance += glow;\n}`);
  // everything read is handed a value, and every varying is written by the vertex shader
  const unbound = [...decl.matchAll(/uniform \w+ (\w+)/g)].map((x) => x[1]).filter((u) => !(u in sh.uniforms));
  const v = sh.vertexShader;
  const unset = [...decl.matchAll(/varying (\w+) (\w+);/g)].filter((x) => !new RegExp(`varying ${x[1]} ${x[2]};`).test(v) || !new RegExp(`\\b${x[2]}(\\.\\w+)? = `).test(v)).map((x) => x[2]);
  const csm = 'USE_CSM' in (m.defines ?? {});
  check(`inputs of ${key}`, !unbound.length && !unset.length && csm, `unbound [${unbound}] unset [${unset}] shadows ${csm}`);
}
const lit = { diffuseColor: 'vec4', outgoingLight: 'vec3', normal: 'const vec3', vViewPosition: 'const vec3', totalEmissiveRadiance: 'const vec3', metalnessFactor: 'const float', roughnessFactor: 'const float' };
const opaque = THREE.ShaderChunk.opaque_fragment.replaceAll('reflectedLight.directDiffuse.g', 'sunLit.g');
for (const [name, defs] of [
  ['light bands', { STANDARD: '', OPAQUE: '', TOON_BANDS: '3' }],
  ['light bands, hero', { STANDARD: '', OPAQUE: '', TOON_BANDS: '3', TOON_RIM: '' }],
  ['dithered transparency', {}],
] as [string, Record<string, string>][])
  tryCompile(name, `${G_CORE}\nvoid main() {\n${preprocess(opaque, defs)}\n}`, { ...lit, sunLit: 'const vec3' });
for (const [name, defs] of [['haze', { USE_FOG: '' }], ['haze, city', { USE_FOG: '', STANDARD: '' }]] as [string, Record<string, string>][])
  tryCompile(name, `${G_CORE}\nvoid main() {\n${preprocess(THREE.ShaderChunk.fog_fragment, defs)}\n}`, { vFogDepth: 'const float', vViewPosition: 'const vec3' });
// (these include G_CORE themselves)
for (const [name, o] of [['sky', sky.mesh], ['exhaust puffs', hot.points], ['thruster jet', plume.group.children[0]]] as [string, THREE.Mesh][])
  tryCompile(name, preprocess((o.material as THREE.ShaderMaterial).fragmentShader, {}));
// roofs: everything stands on a roof and inside its edges, and the start is left clear
const roofs = layout.buildings.filter((b) => b.style < 3).map((b) => b.box);
const afloat = extras.items.filter((i) => !/^(blade|escape|cooler)/.test(i.kind) && !roofs.some((b) => Math.abs(b.maxY - i.y) < 0.01 && i.x > b.minX && i.x < b.maxX && i.z > b.minZ && i.z < b.maxZ));
check('roof things stand on roofs', extras.items.length > 1000 && afloat.length === 0, `${extras.items.length} placed, ${extras.boxes.length} solid, ${afloat.length} afloat`);
// ways through buildings: clear air inside, and really there
{
  const w = buildCityCollision(layout);
  addDressingCollision(w, extras);
  const O = layout.gates.openings;
  const kinds = new Set(O.map((o) => o.kind));
  const blocked = O.filter(({ box: b }) => w.boxes.some((q) => q.maxX > b.minX + 0.3 && q.minX < b.maxX - 0.3 && q.maxY > b.minY + 0.3 && q.minY < b.maxY - 0.3 && q.maxZ > b.minZ + 0.3 && q.minZ < b.maxZ - 0.3));
  const near = O.filter(({ box: b }) => Math.hypot((b.minX + b.maxX) / 2 - layout.spawn.x, (b.minZ + b.maxZ) / 2 - layout.spawn.z) < 420);
  // and nothing to crash into for a good way outside
  const ahead = O.filter(({ box: b, axis }) =>
    [-1, 1].some((s) => {
      const from = new THREE.Vector3((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, (b.minZ + b.maxZ) / 2);
      return w.raycast(from, new THREE.Vector3(axis ? 0 : s, 0, axis ? s : 0), 95, makeRayHit());
    }),
  );
  check('the ways out are clear', ahead.length <= O.length * 0.05, `${ahead.length} of ${O.length} face something: ${ahead.map((o) => o.kind)}`);
  check('buildings to fly through, all clear inside', kinds.size === 6 && O.length > 60 && blocked.length === 0 && near.length >= 8, `${O.length} ways through (${[...kinds].join(', ')}), ${near.length} near the start, ${blocked.length} blocked ${blocked.slice(0, 5).map((o) => o.kind)}`);
}
const inWay = extras.boxes.filter((b) => b.minY < layout.spawn.y + 3 && b.maxY > layout.spawn.y - 1 && Math.abs((b.minX + b.maxX) / 2 - layout.spawn.x) < 5 && Math.abs((b.minZ + b.maxZ) / 2 - layout.spawn.z) < 5);
check('the start is clear', inWay.length === 0);
check('the same roofs every run', JSON.stringify(dressCity(generateCity()).boxes) === JSON.stringify(extras.boxes));

const pipe = new PixelPipeline() as unknown as { copy: THREE.ShaderMaterial };
tryCompile('fireball', FIREBALL_FRAG);
tryCompile('upscale', preprocess(pipe.copy.fragmentShader, {}));

// the replaced lighting functions take exactly what three's own take
const sig = (src: string, fn: string) => src.match(new RegExp(`void ${fn}\\s*\\(([^)]*)\\)`))?.[1].replace(/\s+/g, ' ').trim();
const L0 = chunksBefore.lights_physical_pars_fragment;
const L1 = THREE.ShaderChunk.lights_physical_pars_fragment;
for (const fn of ['RE_Direct', 'RE_IndirectDiffuse', 'RE_IndirectSpecular']) {
  const types = (s?: string) => s?.split(',').map((p) => p.trim().replace(/\s\w+$/, '')).join(',');
  check(`${fn} matches three's`, !!sig(L0, `${fn}_Physical`) && types(sig(L0, `${fn}_Physical`)) === types(sig(L1, `${fn}_Toon`)));
}
check('shadow edges are dithered, basic maps only', THREE.ShaderChunk.shadowmap_pars_fragment.split('pBayer( gl_FragCoord.xy )').length === 2);

// ---------------------------------------------------------------- the look itself
const G = compileGLSL(G_CORE + G_FACADE) as unknown as Record<string, (...a: unknown[]) => number[] & number>;
const cells = new Set<number>();
for (let x = 0; x < 4; x++) for (let y = 0; y < 4; y++) cells.add(G.pBayer([x + 0.5, y + 0.5]));
check('dither: 16 distinct levels, repeating every 4 pixels', cells.size === 16 && G.pBayer([1.5, 2.5]) === G.pBayer([481.5, 266.5]));

const base = new THREE.Color(0xb7aec8).toArray();
const [LIT, MID, SHADE] = [0.744, 0.447, 0].map((s) => G.pToon(base, s, [0, 0, 1], 3, 0.5));
const lum = (c: number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
check('light bands: lit is lighter and warmer, mid is the colour itself', lum(LIT) > lum(MID) && LIT[0] / LIT[2] > MID[0] / MID[2] && MID.every((v, i) => Math.abs(v - base[i]) < 1e-9));
check('light bands: shadow is darker, bluer and not black', lum(SHADE) < lum(MID) * 0.7 && SHADE[0] / SHADE[2] < MID[0] / MID[2] && lum(G.pToon([0, 0, 0], 0, [0, -1, 0], 3, 0.5)) > 0.004);
// the flat faces of the city (its four sides and the ground) must come out solid
const sun = new THREE.Vector3(-0.6, 0.36, 0.4).normalize();
const solid = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]].every((n) => {
  const s = Math.max(0, sun.dot(new THREE.Vector3(...(n as [number, number, number]))));
  return new Set([...cells].map((b) => G.pToon(base, s, n, 3, b).join())).size === 1;
});
check('flat faces are never dithered', solid);
check('haze: nothing close up, nearly all of the far city', G.pHaze(base, 60, 0.03).every((v, i) => v === base[i]) && Math.abs(G.pHaze([0, 0, 0], 1900, 0.5)[2] - new THREE.Color(0xb9a6d6).b * 0.9) < 0.06);

const grids = [[1920, 1080], [2560, 1440], [1366, 768], [3840, 2160], [1536, 864], [1280, 600]].map(([w, h]) => ({ w, h, ...pixelGrid(w, h, 270) }));
check(
  'chunky pixel grid: 180-360 rows, whole-number pixels, screen covered',
  grids.every((g) => g.height >= 180 && g.height <= 360 && Number.isInteger(g.scale) && g.width * g.scale >= g.w && g.height * g.scale >= g.h),
  grids.map((g) => `${g.w}x${g.h}: ${g.width}x${g.height} x${g.scale}`).join(', '),
);
const full = [[1920, 1080], [2560, 1440], [1366, 768]].every(([w, h]) => pixelGrid(w, h).scale === 1);
check('smooth (the default) renders every screen pixel', full);
const dists = city.buildings.geometry.getAttribute('aDist').array as Float32Array;
check('all five districts are in the city', new Set(dists).size === 5, [0, 1, 2, 3, 4].map((d) => dists.filter((v) => v === d).length).join(' / '));
check('particles stay soft-free: normal blending', (dust.points.material as THREE.Material).blending === THREE.NormalBlending);

console.log(failed ? `\n${failed} FAILED` : '\nPAINTERLY OK');
process.exit(failed ? 1 : 0);
