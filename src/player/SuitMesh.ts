import * as THREE from 'three';
import { CONFIG } from '../config';
import { Body } from '../physics/RigidBody';
import type { World } from '../world/Collision';
import type { HeroMaterials } from './HeroModel';

/**
 * The suit as it is drawn: every part of the model baked into one skinned mesh per
 * material, so a whole suit costs a dozen draw calls. Armor plates are cut into jagged
 * shards beforehand. Each shard is its own "bone": while it is on, it follows the joint it
 * is bolted to; torn off, it follows a rigid body with its real mass, and tumbles, slides
 * and comes to rest like anything else in the city.
 *
 * The cut-up model (SuitModel) is made once and shared by every suit.
 */

/** something that moves as one: the frame of a joint, or one shard of a plate */
interface Entry {
  /** the joint it hangs on (index into the bones) */
  bone: number;
  /** optional hardware it belongs to (index into the modules), -1: always worn */
  module: number;
  /** the plate it is a shard of, -1: part of the frame */
  plate: number;
}

interface Shard {
  entry: number;
  /** centre of mass, in the joint's space */
  center: THREE.Vector3;
  /** outermost points about that centre */
  points: Float32Array;
  mass: number;
}

export interface Plate {
  zone: number;
  bone: number;
  module: number;
  /** middle of the plate, in the joint's space */
  center: THREE.Vector3;
  radius: number;
  mass: number;
  /** body the suit can't do without (helmet shell, boots): only goes when the suit is destroyed */
  core: boolean;
  shards: Shard[];
}

export interface SuitModel {
  entries: Entry[];
  plates: Plate[];
  geometry: Map<keyof HeroMaterials, THREE.BufferGeometry>;
}

/** armour is about this heavy: kg per square metre of plate */
const PLATE_WEIGHT = 17;
/** one shard per this much plate (m2) */
const SHARD_AREA = 0.011;
const DIRS: THREE.Vector3[] = [];
for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) if (x || y || z) DIRS.push(new THREE.Vector3(x, y, z).normalize());

const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();
const _w = new THREE.Vector3();
const _s = new THREE.Vector3();
const _q = new THREE.Quaternion();
const ZERO = new Float32Array(16);

/** repeatable noise: the suit always cracks along the same lines */
const hash = (n: number) => {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
};

class Bucket {
  readonly data: Record<string, number[]> = { position: [], normal: [], uv: [], wear: [], pvar: [], dzone: [], skin: [] };
  readonly index: number[] = [];
  count = 0;
}

const SIZE: Record<string, number> = { position: 3, normal: 3, uv: 2, wear: 1, pvar: 1, dzone: 1 };

/** Bakes everything under root that uses the suit's materials. */
export function bakeSuit(root: THREE.Object3D, M: HeroMaterials, bones: THREE.Object3D[], modules: THREE.Object3D[]): SuitModel {
  root.updateMatrixWorld(true);
  const names = new Map(Object.entries(M).map(([k, m]) => [m as THREE.Material, k as keyof HeroMaterials]));
  const boneAt = new Map(bones.map((b, i) => [b, i]));
  const moduleAt = new Map(modules.map((b, i) => [b, i]));
  const entries: Entry[] = [];
  const plates: Plate[] = [];
  const buckets = new Map<keyof HeroMaterials, Bucket>();
  const frames = new Map<string, number>();

  interface Item {
    mesh: THREE.Mesh;
    geo: THREE.BufferGeometry;
    mat: keyof HeroMaterials;
    bone: number;
    module: number;
    zone: number;
    center: THREE.Vector3;
    radius: number;
    plate: number;
  }
  const items: Item[] = [];
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    const mat = mesh.isMesh ? names.get(mesh.material as THREE.Material) : undefined;
    if (!mat || mesh.userData.live) return;
    let bone = -1;
    let module = -1;
    for (let p: THREE.Object3D | null = mesh; p; p = p.parent) {
      if (bone < 0) bone = boneAt.get(p) ?? -1;
      if (module < 0) module = moduleAt.get(p) ?? -1;
    }
    if (bone < 0) throw new Error('suit part without a joint');
    const geo = mesh.geometry.clone().applyMatrix4(_m.copy(bones[bone].matrixWorld).invert().multiply(mesh.matrixWorld));
    geo.computeBoundingSphere();
    items.push({ mesh, geo, mat, bone, module, zone: (mesh.geometry.userData.dzone as number) ?? 0, center: geo.boundingSphere!.center, radius: geo.boundingSphere!.radius, plate: -1 });
  });

  // the plates: outer shells big enough to see go
  const areas: number[] = [];
  for (const it of items) {
    if ((it.mat !== 'armor' && it.mat !== 'plate') || it.radius <= 0.05) continue;
    it.plate = plates.length;
    const area = surfaceArea(it.geo) / 2; // (they have two faces)
    areas.push(area);
    plates.push({ zone: it.zone, bone: it.bone, module: it.module, center: it.center.clone(), radius: it.radius, mass: Math.max(0.05, area * PLATE_WEIGHT), core: !!it.mesh.userData.core, shards: [] });
  }
  // rivets, slots and trim sit on a plate and go with it
  const plateItems = items.filter((i) => i.plate >= 0);
  const onPlate = new Map<Item, Item>();
  for (const it of items) {
    if (it.plate >= 0 || !['armor', 'plate', 'accent', 'groove', 'stud', 'pulse'].includes(it.mat) || it.mesh.userData.core) continue;
    let best = 0.035;
    const mid = middle(it.geo, _v);
    for (const p of plateItems) {
      if (p.bone !== it.bone || p.module !== it.module || p.center.distanceTo(mid) > p.radius + 0.05) continue;
      const pos = p.geo.attributes.position;
      for (let i = 0; i < pos.count; i += 2) {
        const d = Math.hypot(pos.getX(i) - mid.x, pos.getY(i) - mid.y, pos.getZ(i) - mid.z);
        if (d < best) {
          best = d;
          onPlate.set(it, p);
        }
      }
    }
  }

  const frameEntry = (bone: number, module: number) => {
    const k = `${bone},${module}`;
    let e = frames.get(k);
    if (e === undefined) {
      frames.set(k, (e = entries.length));
      entries.push({ bone, module, plate: -1 });
    }
    return e;
  };
  const write = (it: Item, entryOf: (x: number, y: number, z: number, tri: number) => number) => {
    let b = buckets.get(it.mat);
    if (!b) buckets.set(it.mat, (b = new Bucket()));
    const at = it.geo.attributes;
    const idx = it.geo.index;
    const n = idx ? idx.count : at.position.count;
    const seen = new Map<number, number>();
    for (let t = 0; t < n; t += 3) {
      const v = [0, 1, 2].map((k) => (idx ? idx.getX(t + k) : t + k));
      const c = [0, 1, 2].map((e) => (at.position.getComponent(v[0], e) + at.position.getComponent(v[1], e) + at.position.getComponent(v[2], e)) / 3);
      const e = entryOf(c[0], c[1], c[2], t);
      for (const i of v) {
        const key = e * 1e6 + i;
        let k = seen.get(key);
        if (k === undefined) {
          seen.set(key, (k = b.count++));
          for (const name in SIZE) for (let q = 0; q < SIZE[name]; q++) b.data[name].push(name === 'dzone' ? it.zone : at[name] ? at[name].getComponent(i, q) : 0);
          b.data.skin.push(e);
        }
        b.index.push(k);
      }
    }
  };

  // cut the plates up, then hang the small parts on the nearest shard
  for (const it of plateItems) {
    const plate = plates[it.plate];
    const tris = triangles(it.geo);
    const want = THREE.MathUtils.clamp(Math.round(areas[it.plate] / SHARD_AREA), 1, 6);
    const seeds = spread(tris, want, it.plate);
    const ids = seeds.map(() => {
      entries.push({ bone: it.bone, module: it.module, plate: it.plate });
      return entries.length - 1;
    });
    const verts: number[][] = seeds.map(() => []);
    write(it, (x, y, z, t) => {
      let k = 0;
      let bd = Infinity;
      seeds.forEach((s, i) => {
        const d = Math.hypot(s.x - x, s.y - y, s.z - z) + hash(t + i * 7.7 + it.plate * 3.1) * 0.014; // torn, not cut
        if (d < bd) {
          bd = d;
          k = i;
        }
      });
      verts[k].push(x, y, z);
      return ids[k];
    });
    const total = verts.reduce((s, v) => s + v.length, 0);
    seeds.forEach((_, k) => {
      const v = verts[k];
      const center = new THREE.Vector3();
      for (let i = 0; i < v.length; i += 3) center.add(_v.fromArray(v, i));
      center.divideScalar(Math.max(1, v.length / 3));
      const pts: number[] = [];
      for (const d of DIRS) {
        let best = -Infinity;
        let at = 0;
        for (let i = 0; i < v.length; i += 3) {
          const s = (v[i] - center.x) * d.x + (v[i + 1] - center.y) * d.y + (v[i + 2] - center.z) * d.z;
          if (s > best) {
            best = s;
            at = i;
          }
        }
        if (v.length) pts.push(v[at] - center.x, v[at + 1] - center.y, v[at + 2] - center.z);
      }
      plate.shards.push({ entry: ids[k], center, points: new Float32Array(pts.length ? pts : [0, 0, 0]), mass: Math.max(0.03, (plate.mass * v.length) / total) });
    });
  }
  for (const it of items) {
    if (it.plate >= 0) continue;
    const p = onPlate.get(it);
    if (!p) {
      const e = frameEntry(it.bone, it.module);
      write(it, () => e);
      continue;
    }
    const mid = middle(it.geo, _v);
    const s = plates[p.plate].shards.reduce((a, b) => (b.center.distanceToSquared(mid) < a.center.distanceToSquared(mid) ? b : a));
    write(it, () => s.entry);
  }

  const geometry = new Map<keyof HeroMaterials, THREE.BufferGeometry>();
  for (const [mat, b] of buckets) {
    const g = new THREE.BufferGeometry();
    for (const name in SIZE) g.setAttribute(name, new THREE.Float32BufferAttribute(b.data[name], SIZE[name]));
    const skin = new Uint16Array(b.count * 4);
    const weight = new Uint8Array(b.count * 4);
    for (let i = 0; i < b.count; i++) {
      skin[i * 4] = b.data.skin[i];
      weight[i * 4] = 255;
    }
    g.setAttribute('skinIndex', new THREE.BufferAttribute(skin, 4));
    g.setAttribute('skinWeight', new THREE.BufferAttribute(weight, 4, true));
    g.setIndex(b.index);
    geometry.set(mat, g);
  }
  return { entries, plates, geometry };
}

function triangles(g: THREE.BufferGeometry) {
  const p = g.attributes.position;
  const n = g.index ? g.index.count : p.count;
  const out: THREE.Vector3[] = [];
  for (let t = 0; t < n; t += 3) {
    const c = new THREE.Vector3();
    for (let k = 0; k < 3; k++) c.add(_v.fromBufferAttribute(p, g.index ? g.index.getX(t + k) : t + k));
    out.push(c.divideScalar(3));
  }
  return out;
}

function surfaceArea(g: THREE.BufferGeometry) {
  const p = g.attributes.position;
  const n = g.index ? g.index.count : p.count;
  let a = 0;
  const v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  for (let t = 0; t < n; t += 3) {
    for (let k = 0; k < 3; k++) v[k].fromBufferAttribute(p, g.index ? g.index.getX(t + k) : t + k);
    a += v[1].sub(v[0]).cross(v[2].sub(v[0])).length() / 2;
  }
  return a;
}

function middle(g: THREE.BufferGeometry, out: THREE.Vector3) {
  const p = g.attributes.position;
  out.set(0, 0, 0);
  for (let i = 0; i < p.count; i++) out.add(_w.fromBufferAttribute(p, i));
  return out.divideScalar(p.count);
}

/** n points well apart, picked from a list */
function spread(pts: THREE.Vector3[], n: number, seed: number) {
  const out = [pts[Math.floor(hash(seed + 1) * pts.length)]];
  while (out.length < n) {
    let best = pts[0];
    let bd = -1;
    for (const p of pts) {
      const d = Math.min(...out.map((s) => s.distanceToSquared(p))) * (0.6 + 0.4 * hash(p.x * 91 + p.y * 37 + p.z * 53));
      if (d > bd) {
        bd = d;
        best = p;
      }
    }
    out.push(best);
  }
  return out;
}

const ON = 0;
const LOOSE = 1;
const GONE = 2;
/** seconds a plate takes to knit back on */
const REGROW = 0.45;

/** One suit's own copy: which pieces are on, which are tumbling about. */
export class SuitMesh {
  readonly group = new THREE.Group();
  readonly meshes: THREE.SkinnedMesh[] = [];
  /** drawn from the limp body's joints instead of the live ones */
  limp = false;
  /** look out through the helmet: the worn suit isn't drawn (loose pieces are) */
  hidden = false;
  /** nothing left but bits: the frame isn't drawn either */
  gone = false;
  /** drawn this much bigger than life (the joints are scaled already; the limp body and loose pieces are done here) */
  size = 1;
  /** share of the shards that become real pieces when plates tear off (the rest are lost in the blast) */
  keep = 1;
  /** per plate: still bolted on? */
  readonly plateOn: boolean[];
  private state: Uint8Array;
  private grow: Float32Array;
  /** every shard's body, made beforehand: a shattering suit needs them all at once */
  private ready = new Map<Shard, Body>();
  private loose: { shard: Shard; body: Body; life: number }[] = [];
  /** a loose piece knocking against something: speed (m/s), place, mass (kg) */
  onKnock: (speed: number, at: THREE.Vector3, mass: number) => void = () => {};

  constructor(
    readonly model: SuitModel,
    M: HeroMaterials,
    private bones: THREE.Object3D[],
    private ragBones: THREE.Object3D[],
    private modules: THREE.Object3D[],
  ) {
    const n = model.entries.length;
    this.state = new Uint8Array(n);
    this.grow = new Float32Array(n).fill(1);
    this.plateOn = model.plates.map(() => true);
    for (const p of model.plates) for (const s of p.shards) this.ready.set(s, new Body([s.points], s.mass, 0.32, 0.45));
    const skeleton = new THREE.Skeleton(new Array(n).fill(undefined) as unknown as THREE.Bone[], new Array(n).fill(0).map(() => new THREE.Matrix4()));
    // (the matrices come from the joints and the loose pieces, not from bones)
    skeleton.update = () => {
      this.fill(skeleton.boneMatrices as Float32Array);
      if (skeleton.boneTexture) skeleton.boneTexture.needsUpdate = true;
    };
    for (const [mat, geo] of model.geometry) {
      const mesh = new THREE.SkinnedMesh(geo, M[mat]);
      mesh.name = `suit-${mat}`;
      mesh.bind(skeleton, new THREE.Matrix4());
      mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 11);
      mesh.castShadow = mat === 'armor' || mat === 'plate' || mat === 'under';
      this.meshes.push(mesh);
      this.group.add(mesh);
    }
    this.group.name = 'suit';
  }

  get looseCount() {
    return this.loose.length;
  }
  /** (for tests) the pieces in the air or on the ground */
  get bodies() {
    return this.loose.map((l) => l.body);
  }

  /** is this plate part of the loadout and still on? */
  worn(i: number) {
    const m = this.model.plates[i].module;
    return this.plateOn[i] && (m < 0 || this.modules[m].visible);
  }

  private joint(bone: number) {
    return (this.limp ? this.ragBones : this.bones)[bone];
  }
  private readonly scaled = new THREE.Matrix4();
  private place(joint: THREE.Object3D) {
    const k = this.size;
    if (!this.limp || k === 1) return joint.matrixWorld;
    const c = this.group.position;
    return this.scaled.makeScale(k, k, k).setPosition(c.x * (1 - k), c.y * (1 - k), c.z * (1 - k)).multiply(joint.matrixWorld);
  }

  /** where a plate is now */
  plateAt(i: number, out: THREE.Vector3) {
    const p = this.model.plates[i];
    return out.copy(p.center).applyMatrix4(this.place(this.joint(p.bone)));
  }

  /**
   * Tears a plate off: it breaks into its shards, which keep the suit's speed and are flung
   * away from `from` (the place of the blow) and along `dir`, at about `kick` m/s.
   */
  tear(i: number, vel: THREE.Vector3, from: THREE.Vector3, dir: THREE.Vector3, kick: number) {
    if (!this.plateOn[i]) return;
    this.plateOn[i] = false;
    const p = this.model.plates[i];
    const worn = p.module < 0 || this.modules[p.module].visible;
    const joint = this.place(this.joint(p.bone));
    joint.decompose(_v, _q, _s);
    const rot = _q.clone();
    for (const s of p.shards) {
      if (!worn || Math.random() > this.keep) {
        this.state[s.entry] = GONE;
        continue;
      }
      const b = this.ready.get(s)!;
      b.reset();
      b.rot.copy(rot);
      b.pos.copy(s.center).applyMatrix4(joint);
      _w.subVectors(b.pos, from);
      const d = _w.length();
      if (d < 0.02) _w.set(Math.random() - 0.5, Math.random() - 0.3, Math.random() - 0.5);
      _w.normalize().addScaledVector(dir, 0.55);
      _w.x += (Math.random() - 0.5) * 0.7;
      _w.y += (Math.random() - 0.3) * 0.7;
      _w.z += (Math.random() - 0.5) * 0.7;
      // light bits fly further
      const k = (kick * (0.45 + Math.random() * 0.8)) / (1 + d * 0.8) / Math.sqrt(0.55 + s.mass);
      b.vel.copy(vel).addScaledVector(_w, k);
      b.spin.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(8 + kick * 2);
      this.state[s.entry] = LOOSE;
      this.loose.push({ shard: s, body: b, life: 11 + Math.random() * 6 });
    }
    while (this.loose.length > CONFIG.armor.maxLoose) this.state[this.loose.shift()!.shard.entry] = GONE;
  }

  /** The plate knits itself back on (at once, or over a moment). */
  mend(i: number, now = false) {
    if (this.plateOn[i]) return;
    this.plateOn[i] = true;
    for (const s of this.model.plates[i].shards) {
      const k = this.loose.findIndex((l) => l.shard === s);
      if (k >= 0) this.loose.splice(k, 1);
      this.state[s.entry] = ON;
      this.grow[s.entry] = now ? 1 : 0.001;
    }
  }

  /** A shove on every loose piece near a blast. */
  shove(at: THREE.Vector3, radius: number, speed: number) {
    for (const { body } of this.loose) {
      _w.subVectors(body.pos, at);
      const d = _w.length();
      if (d > radius) continue;
      _w.normalize().y += 0.4;
      body.push(_w.multiplyScalar(speed * body.mass * (1 - d / radius)), _v.copy(body.pos).addScaledVector(DIRS[Math.floor(Math.random() * 26)], 0.03));
    }
  }

  update(dt: number, world: World) {
    for (let i = 0; i < this.grow.length; i++) if (this.grow[i] < 1) this.grow[i] = Math.min(1, this.grow[i] + dt / REGROW);
    for (let i = this.loose.length - 1; i >= 0; i--) {
      const l = this.loose[i];
      l.life -= dt;
      if (l.life <= 0 || l.body.pos.y < -3 || !Number.isFinite(l.body.pos.x)) {
        this.state[l.shard.entry] = GONE;
        this.loose.splice(i, 1);
        continue;
      }
      l.body.step(dt, world);
      if (l.body.knock > 2.5) this.onKnock(l.body.knock, l.body.knockAt, l.body.mass);
    }
    // pieces lying about are far from the suit: don't leave them out with it
    for (const m of this.meshes) m.frustumCulled = !this.loose.length;
  }

  private fill(out: Float32Array) {
    const E = this.model.entries;
    for (let i = 0; i < E.length; i++) {
      const e = E[i];
      if (this.state[i] === LOOSE) continue;
      if (this.state[i] === GONE || this.hidden || this.gone || (e.module >= 0 && !this.modules[e.module].visible)) {
        out.set(ZERO, i * 16);
        continue;
      }
      const m = this.joint(e.bone);
      if (!m.visible) {
        out.set(ZERO, i * 16);
        continue;
      }
      const g = this.grow[i];
      const at = this.place(m);
      if (g >= 1) out.set(at.elements, i * 16);
      else {
        // growing out of the middle of the plate
        const c = this.model.plates[e.plate].center;
        const k = g * g * (3 - 2 * g);
        _m.makeScale(k, k, k).setPosition(c.x * (1 - k), c.y * (1 - k), c.z * (1 - k)).premultiply(at);
        out.set(_m.elements, i * 16);
      }
    }
    for (const { shard, body, life } of this.loose) {
      const k = Math.min(1, life) * this.size;
      const c = shard.center;
      _v.copy(c).multiplyScalar(-k).applyQuaternion(body.rot).add(body.pos);
      _m.compose(_v, body.rot, _s.setScalar(k));
      out.set(_m.elements, shard.entry * 16);
    }
  }
}
