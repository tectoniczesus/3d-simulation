import { PHONE } from '../core/Phone';
import * as THREE from 'three';

/**
 * Everything that shares a material, drawn in one go.
 *
 * Trees, cars, lamps, benches, roof edges and so on come in some sixty shapes and tens of
 * thousands of copies. As ordinary instanced meshes, one per shape and patch of city, they
 * cost about a thousand draw calls a frame (the picture and every shadow map), and each call
 * keeps the processor busy for several microseconds. Here all shapes share one vertex buffer
 * and all copies one data texture; the graphics card gets a short list of
 * "this shape, copies 1200 to 1260" and works through it by itself.
 *
 * Which patches are near enough (and in which detail) is settled once a frame in update();
 * which of those are in view is settled separately for the picture and for each shadow map.
 * Cars that drive and boats that sail are patches of one copy, placed anew as they go.
 */

/** copies in one row of the data texture (four texels each) */
const ROW = 256;
/** the most entries the draw list of one pass can have */
const MAX_DRAWS = 2048;

const HEADER = /* glsl */ `
#define USE_INSTANCING
#define USE_INSTANCING_COLOR
uniform highp sampler2D uCopies;
uniform highp usampler2D uFirst;
#ifndef GL_ANGLE_multi_draw
uniform int uDraw;
#define gl_DrawID uDraw
#endif
mat4 instanceMatrix;
vec3 instanceColor;
float batchExtra;
void batchFetch() {
  int i = int(texelFetch(uFirst, ivec2(gl_DrawID, 0), 0).r) + gl_InstanceID;
  ivec2 at = ivec2((i % ${ROW}) * 4, i / ${ROW});
  vec4 a = texelFetch(uCopies, at, 0);
  vec4 b = texelFetch(uCopies, at + ivec2(1, 0), 0);
  vec4 c = texelFetch(uCopies, at + ivec2(2, 0), 0);
  vec4 d = texelFetch(uCopies, at + ivec2(3, 0), 0);
  instanceMatrix = mat4(vec4(a.xyz, 0.0), vec4(b.xyz, 0.0), vec4(c.xyz, 0.0), vec4(d.xyz, 1.0));
  instanceColor = vec3(a.w, b.w, c.w);
  batchExtra = d.w;
}
`;

interface MultiDraw {
  multiDrawElementsInstancedWEBGL(mode: number, counts: Int32Array, co: number, type: number, offsets: Int32Array, oo: number, instances: Int32Array, io: number, n: number): void;
}

/** what one pass (the picture, or one shadow map) draws */
class DrawList {
  n = 0;
  triangles = 0;
  readonly counts = new Int32Array(MAX_DRAWS);
  readonly offsets = new Int32Array(MAX_DRAWS);
  readonly copies = new Int32Array(MAX_DRAWS);
  readonly first = new THREE.DataTexture(new Uint32Array(MAX_DRAWS), MAX_DRAWS, 1, THREE.RedIntegerFormat, THREE.UnsignedIntType);

  constructor() {
    this.first.needsUpdate = true;
  }
}

/** a patch of copies of one thing */
export interface Patch {
  /** its shapes, simpler and simpler, and how far out each is drawn (m) */
  levels: { shape: number; range: number }[];
  first: number;
  count: number;
  /** middle and half width of the patch's square, for the distance */
  x: number;
  z: number;
  half: number;
  /** goes into this many of the sun's shadow maps, starting with the sharpest */
  casts: number;
  /** something that moves, and isn't about just now */
  away?: boolean;
  /** how far it reaches from its own middle */
  reach?: number;
}

/** on a small screen things look as good from half as far: how far each shape is drawn, and the last one */
const NEAR = PHONE ? 0.45 : 1;
const LAST = PHONE ? 0.7 : 1;

const _m = new THREE.Matrix4();
const _b = new THREE.Box3();
const _frustum = new THREE.Frustum();
const _noDraws = { value: null as THREE.Texture | null };

export class Batch {
  readonly mesh: THREE.Mesh;
  /** patches of things, in the order they were added */
  readonly patches: Patch[] = [];
  private geo = new THREE.BufferGeometry();
  private shapes: THREE.BufferGeometry[] = [];
  private shapeStart: number[] = [];
  private shapeCount: number[] = [];
  private data: Float32Array<ArrayBuffer> = new Float32Array(ROW * 16);
  private used = 0;
  private copies = { value: null as THREE.DataTexture | null };
  private first = _noDraws;
  /** per patch: 0 out of range, 1 the finest shape, 2 the next... */
  private lod = new Uint8Array(0);
  private boxes = new Float32Array(0);
  private built = 0;
  private uploaded = false;
  private picture = new DrawList();
  private shadow = new Map<THREE.Camera, DrawList>();
  private multi: MultiDraw | null | undefined;
  private slots = new WeakMap<WebGLProgram, WebGLUniformLocation | null>();
  /** hidden copies and where they belong */
  private hidden = new Map<number, Float32Array>();
  /** copies moved since the last update(): from, to */
  private movedFrom = Infinity;
  private movedTo = -1;

  /**
   * material: gets the copies' positions and colours as if it were drawn instanced.
   * attributes: what every shape has to bring besides its positions.
   */
  constructor(
    scene: THREE.Object3D,
    readonly material: THREE.Material,
    private attributes: [name: string, size: number][],
    depthPatch?: (shader: THREE.WebGLProgramParametersWithUniforms) => void,
  ) {
    this.first = { value: this.picture.first };
    this.wire(material);
    const depth = new THREE.MeshDepthMaterial();
    depth.defines = { ...material.defines };
    if (depthPatch) depth.onBeforeCompile = depthPatch;
    this.wire(depth);
    const kind = depthPatch ? material.customProgramCacheKey() : 'plain';
    depth.customProgramCacheKey = () => `batch-depth-${kind}`;

    this.geo.setDrawRange(0, 0); // (three draws nothing itself: it only gets everything ready)
    this.geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
    const mesh = (this.mesh = new THREE.Mesh(this.geo, material));
    mesh.name = 'batch';
    mesh.frustumCulled = false;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.customDepthMaterial = depth;
    mesh.userData.batch = this;
    mesh.onBeforeRender = (_r, _s, camera) => this.aim(this.picture, camera, -1);
    mesh.onAfterRender = (r) => this.draw(r, this.picture);
    mesh.onBeforeShadow = (_r, _o, _c, camera) => this.aim(this.listOf(camera), camera, camera.userData.cascade ?? 0);
    mesh.onAfterShadow = (r, _o, _c, camera) => this.draw(r, this.listOf(camera));
    scene.add(mesh);
  }

  private listOf(camera: THREE.Camera) {
    let l = this.shadow.get(camera);
    if (!l) this.shadow.set(camera, (l = new DrawList()));
    return l;
  }

  /** Let a material read its copies from the data texture. */
  private wire(mat: THREE.Material) {
    const own = mat.onBeforeCompile;
    mat.defines = { ...mat.defines, BATCH: '' };
    (mat as THREE.ShaderMaterial).extensions = { clipCullDistance: false, multiDraw: true };
    mat.onBeforeCompile = (shader, renderer) => {
      own.call(mat, shader, renderer);
      shader.uniforms.uCopies = this.copies;
      shader.uniforms.uFirst = this.first;
      shader.vertexShader = HEADER + shader.vertexShader.replace('void main() {', 'void main() {\nbatchFetch();');
    };
  }

  /** A shape to draw copies of. The same geometry is only kept once. */
  shape(g: THREE.BufferGeometry): number {
    const i = this.shapes.indexOf(g);
    return i >= 0 ? i : this.shapes.push(g) - 1;
  }

  /** Adds copies one after another; returns the number of the first. extra: for the material, see move(). */
  add(items: { m: THREE.Matrix4; c: THREE.Color }[], extra = 0): number {
    const first = this.used;
    this.used += items.length;
    if (this.used * 16 > this.data.length) {
      const bigger = new Float32Array(Math.ceil((this.used * 1.5) / ROW) * ROW * 16);
      bigger.set(this.data);
      this.data = bigger;
    }
    items.forEach((it, k) => {
      const e = it.m.elements;
      this.data.set([e[0], e[1], e[2], it.c.r, e[4], e[5], e[6], it.c.g, e[8], e[9], e[10], it.c.b, e[12], e[13], e[14], extra], (first + k) * 16);
    });
    return first;
  }

  /** Something that drives or sails about. Returns its number, for move(); until then it isn't drawn. */
  mover(versions: [shape: THREE.BufferGeometry, range: number][], casts: number, color: THREE.Color): number {
    let reach = 0;
    for (const [g] of versions) {
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) reach = Math.max(reach, Math.hypot(p.getX(i), p.getY(i), p.getZ(i)));
    }
    const first = this.add([{ m: _m.identity(), c: color }]);
    const levels = versions.map(([g, range]) => ({ shape: this.shape(g), range }));
    return this.patches.push({ levels, first, count: 1, x: 0, z: 0, half: 0, casts, away: true, reach }) - 1;
  }

  /** Put it somewhere (null: away with it). extra: for its material, like how hard it brakes. */
  move(k: number, m: THREE.Matrix4 | null, extra = 0) {
    const p = this.patches[k];
    p.away = !m;
    if (!m) return;
    const e = m.elements;
    const d = this.data;
    const o = p.first * 16;
    d[o] = e[0];
    d[o + 1] = e[1];
    d[o + 2] = e[2];
    d[o + 4] = e[4];
    d[o + 5] = e[5];
    d[o + 6] = e[6];
    d[o + 8] = e[8];
    d[o + 9] = e[9];
    d[o + 10] = e[10];
    d[o + 12] = p.x = e[12];
    d[o + 13] = e[13];
    d[o + 14] = p.z = e[14];
    d[o + 15] = extra;
    if (p.first < this.movedFrom) this.movedFrom = p.first;
    if (p.first > this.movedTo) this.movedTo = p.first;
    if (k < this.built) this.boxRound(k, p);
  }

  private boxRound(k: number, p: Patch) {
    const o = p.first * 16;
    for (let a = 0; a < 3; a++) {
      this.boxes[k * 6 + a] = this.data[o + 12 + a] - p.reach!;
      this.boxes[k * 6 + 3 + a] = this.data[o + 12 + a] + p.reach!;
    }
  }

  /** where copy i stands (for tests and previews) */
  matrixOf(i: number, out: THREE.Matrix4) {
    const d = this.data;
    const o = i * 16;
    return out.set(d[o], d[o + 4], d[o + 8], d[o + 12], d[o + 1], d[o + 5], d[o + 9], d[o + 13], d[o + 2], d[o + 6], d[o + 10], d[o + 14], 0, 0, 0, 1);
  }

  colorOf(i: number, out: THREE.Color) {
    return out.setRGB(this.data[i * 16 + 3], this.data[i * 16 + 7], this.data[i * 16 + 11]);
  }

  geometryOf(shape: number) {
    return this.shapes[shape];
  }

  /** is it there, and not taken away? */
  shown(i: number) {
    return !this.hidden.has(i);
  }

  /** Take one copy away, or put it back. */
  show(i: number, on: boolean) {
    const o = i * 16;
    if (on) {
      const was = this.hidden.get(i);
      if (!was) return;
      this.data.set(was, o);
      this.hidden.delete(i);
    } else {
      if (this.hidden.has(i)) return;
      this.hidden.set(i, this.data.slice(o, o + 16));
      for (const k of [0, 1, 2, 4, 5, 6, 8, 9, 10]) this.data[o + k] = 0;
    }
    const tex = this.copies.value;
    if (!tex || !this.uploaded) return; // (it all goes up in one piece the first time)
    tex.addUpdateRange(o, 16);
    tex.needsUpdate = true;
  }

  /** One vertex buffer of all shapes, one texture of all copies, a box round every patch. */
  private build() {
    this.built = this.patches.length;
    let verts = 0;
    let idx = 0;
    for (const g of this.shapes) {
      verts += g.attributes.position.count;
      idx += g.index!.count;
    }
    const index = new Uint32Array(idx);
    const arrays = [['position', 3] as [string, number], ...this.attributes].map(([name, size]) => ({ name, size, a: new Float32Array(verts * size) }));
    let v = 0;
    let i = 0;
    this.shapeStart = [];
    this.shapeCount = [];
    const bounds: THREE.Box3[] = [];
    for (const g of this.shapes) {
      for (const { name, size, a } of arrays) {
        const from = g.attributes[name];
        if (!from || from.itemSize !== size) throw new Error(`batch: a shape has no ${name}`);
        for (let k = 0; k < from.count; k++) for (let e = 0; e < size; e++) a[(v + k) * size + e] = from.getComponent(k, e);
      }
      const from = g.index!.array;
      for (let k = 0; k < from.length; k++) index[i + k] = from[k] + v;
      this.shapeStart.push(i * 4);
      this.shapeCount.push(from.length);
      v += g.attributes.position.count;
      i += from.length;
      g.computeBoundingBox();
      bounds.push(g.boundingBox!);
    }
    for (const { name, size, a } of arrays) this.geo.setAttribute(name, new THREE.BufferAttribute(a, size));
    this.geo.setIndex(new THREE.BufferAttribute(index, 1));

    this.copies.value?.dispose();
    const rows = Math.max(1, Math.ceil(this.used / ROW));
    const tex = new THREE.DataTexture(this.data.subarray(0, rows * ROW * 16), ROW * 4, rows, THREE.RGBAFormat, THREE.FloatType);
    tex.needsUpdate = true;
    this.copies.value = tex;
    this.uploaded = false;

    this.lod = new Uint8Array(this.patches.length);
    this.boxes = new Float32Array(this.patches.length * 6);
    const all = new THREE.Box3();
    this.patches.forEach((p, k) => {
      if (p.reach) return this.boxRound(k, p);
      all.makeEmpty();
      for (let c = p.first; c < p.first + p.count; c++) {
        this.matrixOf(c, _m);
        for (const { shape } of p.levels) all.union(_b.copy(bounds[shape]).applyMatrix4(_m));
      }
      all.expandByScalar(0.5); // (leaves in the wind)
      this.boxes.set([all.min.x, all.min.y, all.min.z, all.max.x, all.max.y, all.max.z], k * 6);
    });
  }

  /** Which patches are near enough, and in how much detail. */
  update(cam: THREE.Vector3) {
    if (this.built !== this.patches.length) this.build();
    // what moved goes up to the graphics card, row by row
    const tex = this.copies.value!;
    if (this.uploaded && this.movedTo >= 0) {
      for (let r = Math.floor(this.movedFrom / ROW); r * ROW <= this.movedTo; r++) {
        const from = Math.max(this.movedFrom, r * ROW);
        tex.addUpdateRange(from * 16, (Math.min(this.movedTo + 1, (r + 1) * ROW) - from) * 16);
      }
      tex.needsUpdate = true;
    }
    this.movedFrom = Infinity;
    this.movedTo = -1;
    const ps = this.patches;
    for (let k = 0; k < ps.length; k++) {
      const p = ps[k];
      // distance to the nearest point of the patch's square
      const dx = Math.max(0, Math.abs(p.x - cam.x) - p.half);
      const dz = Math.max(0, Math.abs(p.z - cam.z) - p.half);
      const d2 = dx * dx + dz * dz;
      const l = p.levels;
      let lod = 0;
      for (let i = 0; i < l.length && !p.away; i++) {
        const range = l[i].range * (i === l.length - 1 ? LAST : NEAR);
        if (d2 < range * range) {
          lod = i + 1;
          break;
        }
      }
      this.lod[k] = lod;
    }
  }

  /** The draw list of one pass: every patch in range and in view. cascade: -1 for the picture. */
  private aim(list: DrawList, camera: THREE.Camera, cascade: number) {
    _m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_m, camera.coordinateSystem, camera.reversedDepth);
    this.first.value = list.first;
    const first = list.first.image.data as Uint32Array;
    const { counts, offsets, copies } = list;
    const planes = _frustum.planes;
    const B = this.boxes;
    let n = 0;
    let lastShape = -1;
    let lastEnd = -1;
    list.triangles = 0;
    patches: for (let k = 0; k < this.built; k++) {
      const lod = this.lod[k];
      if (!lod) continue;
      const p = this.patches[k];
      if (cascade >= p.casts) continue;
      const o = k * 6;
      for (let i = 0; i < 6; i++) {
        const { normal: a, constant } = planes[i];
        if (a.x * (a.x > 0 ? B[o + 3] : B[o]) + a.y * (a.y > 0 ? B[o + 4] : B[o + 1]) + a.z * (a.z > 0 ? B[o + 5] : B[o + 2]) + constant < 0) continue patches;
      }
      // (the further out a shadow map reaches, the less detail its texels can hold)
      const shape = p.levels[Math.min(p.levels.length, cascade < 0 ? lod : Math.max(lod, cascade + (PHONE ? 2 : 1))) - 1].shape;
      list.triangles += (this.shapeCount[shape] / 3) * p.count;
      if (shape === lastShape && p.first === lastEnd) copies[n - 1] += p.count;
      else {
        if (n === MAX_DRAWS) break;
        counts[n] = this.shapeCount[shape];
        offsets[n] = this.shapeStart[shape];
        copies[n] = p.count;
        first[n++] = p.first;
      }
      lastShape = shape;
      lastEnd = p.first + p.count;
    }
    list.n = n;
    list.first.needsUpdate = true;
  }

  /** three has just set everything up for this mesh: draw the whole list. */
  private draw(renderer: THREE.WebGLRenderer, list: DrawList) {
    this.uploaded = true;
    if (!list.n) return;
    const gl = renderer.getContext() as WebGL2RenderingContext;
    if (this.multi === undefined) this.multi = gl.getExtension('WEBGL_multi_draw') as MultiDraw | null;
    if (this.multi) this.multi.multiDrawElementsInstancedWEBGL(gl.TRIANGLES, list.counts, 0, gl.UNSIGNED_INT, list.offsets, 0, list.copies, 0, list.n);
    else {
      // (an old browser: one by one, still without setting everything up each time)
      const program = gl.getParameter(gl.CURRENT_PROGRAM) as WebGLProgram;
      let slot = this.slots.get(program);
      if (slot === undefined) this.slots.set(program, (slot = gl.getUniformLocation(program, 'uDraw')));
      for (let i = 0; i < list.n; i++) {
        gl.uniform1i(slot, i);
        gl.drawElementsInstanced(gl.TRIANGLES, list.counts[i], gl.UNSIGNED_INT, list.offsets[i], list.copies[i]);
      }
    }
    renderer.info.render.triangles += list.triangles;
  }

  /** (for previews) every copy the last update() put in range: its shape and number */
  *inRange(): Generator<[shape: number, copy: number]> {
    for (let k = 0; k < this.built; k++) {
      const p = this.patches[k];
      const lod = this.lod[k];
      if (lod) for (let i = 0; i < p.count; i++) yield [p.levels[lod - 1].shape, p.first + i];
    }
  }
}
