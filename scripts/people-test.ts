// Checks the people and the hero suit without a browser: body variants and their triangle
// budgets, no NaN through walking, fleeing and being knocked down, and that the suit's
// joints and damage zones are as PlayerVisual expects. Add --realistic for that look.
import * as THREE from 'three';
import { buildCityCollision, generateCity, makeSurfaceHeight } from '../src/world/City';
import { BODIES, farGeometry, lookOf, Opt, Pedestrians } from '../src/world/Pedestrians';
import { PlayerVisual } from '../src/player/PlayerVisual';
import { buildHead, makeHeroMaterials, RIG } from '../src/player/HeroModel';
import { restyleHero } from '../src/style/hero';
import { installPainterlyShaders } from '../src/style/Painterly';
import { G_CORE } from '../src/style/glsl';
import { G_METAL } from '../src/style/metal';
import { PAINTERLY } from '../src/style/Style';
import { compileGLSL } from './glsl-cpu';

let failed = 0;
const check = (name: string, ok: boolean, info = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? ` - ${info}` : ''}`);
};
const triangles = (g: THREE.BufferGeometry) => (g.index ? g.index.count : g.attributes.position.count) / 3;
const finite = (a: ArrayLike<number>) => Array.from(a).every(Number.isFinite);

// ---------------------------------------------------------------- bodies
if (PAINTERLY) {
  const near = BODIES.map((b) => b.geometry());
  const counts = near.map(triangles);
  check('five body types', near.length === 5);
  check('near bodies are 1000 to 2500 triangles', counts.every((n) => n >= 1000 && n <= 2500), counts.join(', '));
  const far = farGeometry();
  check('the far figure is much cheaper', triangles(far) < 300, `${triangles(far)}`);
  check('no NaN in the bodies', [...near, far].every((g) => finite(g.attributes.position.array) && finite(g.attributes.normal.array)));
  // whatever a person can be given has to exist on their body
  check(
    'every hair style and accessory has geometry',
    BODIES.every((b, i) => {
      const tags = new Set<number>();
      const info = near[i].attributes.aInfo;
      for (let v = 0; v < info.count; v++) tags.add(info.getZ(v));
      return Object.values([Opt.Short, Opt.Long, Opt.Pony, Opt.Bun, Opt.Curly, Opt.Hat, Opt.Bag, Opt.Pack, Opt.Extra]).every((o) => !((b.hairs | b.extras) & o) || tags.has(o));
    }),
  );
  const looks = Array.from({ length: 2000 }, (_, i) => lookOf(i));
  check('all body types are used', new Set(looks.map((l) => l.body)).size === BODIES.length);
  check('people differ', new Set(looks.map((l) => `${l.body}/${l.show}`)).size > 30 && new Set(looks.map((l) => l.height.toFixed(2))).size > 8);
  check('a person looks the same every time', JSON.stringify(lookOf(7)) === JSON.stringify(lookOf(7)));
}

// ---------------------------------------------------------------- walking, fleeing, knocked down
const layout = generateCity();
const scene = new THREE.Scene();
const people = new Pedestrians(scene, layout, makeSurfaceHeight(layout), 3, buildCityCollision(layout));
const first = people.people[0];
const at = () => new THREE.Vector3(first.x, first.y + 1.5, first.z + 6);
const still = new THREE.Vector3();
const meshes = () => scene.children.filter((o) => (o as THREE.InstancedMesh).isInstancedMesh) as THREE.InstancedMesh[];
let bad = 0;
let maxDraws = 0;
const run = (secs: number, hero: THREE.Vector3, vel = still, cam = hero) => {
  for (let t = 0; t < secs; t += 1 / 30) {
    people.update(1 / 30, hero, vel, cam);
    let draws = 0;
    for (const m of meshes()) {
      if (!m.count) continue;
      draws += m.castShadow ? 2 : 1;
      if (!finite((m.instanceMatrix.array as Float32Array).subarray(0, m.count * 16))) bad++;
      for (const a of Object.values(m.geometry.attributes))
        if ((a as THREE.InstancedBufferAttribute).isInstancedBufferAttribute && !finite((a.array as Float32Array).subarray(0, m.count * a.itemSize))) bad++;
    }
    maxDraws = Math.max(maxDraws, draws);
    if (people.people.some((p) => ![p.x, p.y, p.z, p.yaw, p.phase].every(Number.isFinite))) bad++;
  }
};
const far = new THREE.Vector3(0, 300, 0);
run(5, far, still, at());
people.scare(new THREE.Vector3(first.x, 0, first.z), 60);
run(4, far, still, at());
people.scare(new THREE.Vector3(first.x + 1, 0, first.z), 40, 12);
const down = people.people.filter((p) => p.body).length;
run(1, far, still, at());
run(20, far, still, at());
check('people are knocked down and get up', down > 0 && people.people.filter((p) => p.body).length < down, `${down} down`);
run(6, at(), still); // the hero hovering: they stop to look
check('no NaN walking, fleeing, knocked down or watching', bad === 0, `${bad}`);
check('at most 12 draw calls for the crowd, shadows included', maxDraws > 0 && maxDraws <= 12, `${maxDraws}`);
if (PAINTERLY) check('nobody is drawn twice', meshes().reduce((n, m) => n + m.count, 0) <= people.people.length);

// ---------------------------------------------------------------- the suit
const vscene = new THREE.Scene();
const visual = new PlayerVisual(vscene);
restyleHero(visual.root);
check(
  'rig joints unchanged',
  JSON.stringify(RIG) === JSON.stringify({ waistY: 0.03, hipX: 0.1, hipY: -0.11, thigh: 0.4, shin: 0.36, soleY: -0.088, shoulderX: 0.228, shoulderY: 0.42, upperArm: 0.29, forearm: 0.26, palmY: -0.047, neckY: 0.47, headY: 0.22 }),
);
// the plates SuitDamage can knock off, per zone: as before the fine detail was added
check('damage zones keep their plates', visual.zonePlates.map((z) => z.length).join() === '21,8,18,18,18,18,10,0', visual.zonePlates.map((z) => z.length).join());
let untagged = 0;
let nan = 0;
vscene.traverse((o) => {
  const m = o as THREE.Mesh;
  if (!m.isMesh) return;
  if (!finite(m.geometry.attributes.position.array)) nan++;
  const mat = m.material as THREE.Material;
  if (mat.customProgramCacheKey().startsWith('hero-') && !m.geometry.attributes.dzone) untagged++;
});
check('no NaN in the suit', nan === 0);
check('every armoured mesh has a damage zone', untagged === 0, `${untagged}`);
const head = buildHead(makeHeroMaterials());
let detail = 0;
head.traverse((o) => {
  const m = o as THREE.Mesh;
  if (m.isMesh && /hero-(groove|stud)/.test((m.material as THREE.Material).customProgramCacheKey())) detail++;
});
check('fine detail only in the painterly look', PAINTERLY ? detail > 0 : detail === 0);

// ---------------------------------------------------------------- the metal shader still compiles
if (PAINTERLY) {
  installPainterlyShaders();
  try {
    compileGLSL(G_CORE + G_METAL, {});
    check('metal shader compiles', true);
  } catch (e) {
    check('metal shader compiles', false, (e as Error).message);
  }
}
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
