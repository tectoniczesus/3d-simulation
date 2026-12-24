import { PHONE } from '../core/Phone';
import * as THREE from 'three';
import { CSM } from 'three/examples/jsm/csm/CSM.js';
import { CONFIG } from '../config';
import { GLOW } from './Glows';
import { SMOOTH, SUNSET_DIR } from '../style/Style';

/** Direction toward the sun: low, for long shadows and to catch it in view while flying. */
export const SUN_DIR = new THREE.Vector3(...SUNSET_DIR).normalize();
// plain white at 1: the shaders only read how much sun arrives and pick the colours
const SUN_COLOR = 0xffffff;
const SUN_INTENSITY = 1;
/** a tower this much closer to the sun can still throw its shadow into the map (m) */
const TOWARD_SUN = 430;
/** two maps are blended over this share of the distance where they meet */
const BLEND = 0.12;
/** the far edge of the last map fades out over this share of it */
const LAST_BLEND = 0.25;
/**
 * Whose turn it is to be drawn again, frame by frame. The sharp map round you is drawn every
 * frame, and one of the others with it: the further out, the less a shadow moves on the screen.
 */
const TURNS = [1, 2, 1, 3, 1, 2];

/** the part of the view one shadow map covers, seen from the sun */
interface Box {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  /** nearest to the sun */
  z: number;
}

const _toSun = new THREE.Matrix4();
const _fromSun = new THREE.Matrix4();
const _view = new THREE.Matrix4();
const _c = new THREE.Vector3();
const _p = new THREE.Vector3();
const _o = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

/**
 * The sun: cascaded shadow maps (very sharp shadows round you, sharp ones near you, building
 * shadows all the way to the horizon). The disc in the sky belongs to PainterlySky.
 */
export class Sun {
  private csm: CSM | null = null;
  private light: THREE.DirectionalLight | null = null;
  private fov = 0;
  private turn = 0;
  /** per map: how deep into the view it reaches (from, to), and what it covered when last drawn */
  private reach: [number, number][] = [];
  private drawn: (Box | null)[] = [];
  /** half as wide as this (m) */
  private half: number[] = [];
  private box: Box = { x0: 0, x1: 0, y0: 0, y1: 0, z: 0 };
  /** (for tests) how often each map has been drawn */
  readonly count: number[] = [];

  constructor(
    scene: THREE.Scene,
    private camera: THREE.PerspectiveCamera,
  ) {
    const G = CONFIG.graphics;
    _fromSun.lookAt(_o, SUN_DIR.clone().negate(), UP);
    _toSun.copy(_fromSun).invert();
    if (G.cascadedShadows) {
      const far = G.shadowDistance;
      const ends = [...G.shadowSplits, far];
      // (CSM brings the lights and the shader; where the maps go is worked out here)
      this.csm = new CSM({
        camera,
        parent: scene,
        cascades: ends.length,
        maxFar: far,
        mode: 'custom',
        customSplitsCallback: (_n, _near, _far, target) => target.push(...ends.map((e) => e / far)),
        shadowMapSize: SMOOTH ? G.shadowMapSize : 1024,
        lightDirection: SUN_DIR.clone().negate(),
        lightIntensity: SUN_INTENSITY,
      });
      this.csm.fade = true; // blend between cascades instead of a visible seam
      const C = THREE.ShaderChunk as Record<string, string>;
      const margin = 'margin = 0.25 * pow( closestEdge, 2.0 );';
      if (!C.lights_fragment_begin.includes(margin)) throw new Error('sun: the shader of the shadow maps has changed');
      C.lights_fragment_begin = C.lights_fragment_begin.replace(
        margin,
        `margin = ( UNROLLED_LOOP_INDEX == CSM_CASCADES - 1 && linearDepth >= cascadeCenter ? ${LAST_BLEND.toFixed(3)} : ${BLEND.toFixed(3)} ) * closestEdge;`,
      );
      this.reach = ends.map((e, i) => [i ? ends[i - 1] * (1 - BLEND / 2) : camera.near, e * (1 + (i === ends.length - 1 ? LAST_BLEND : BLEND) / 2)]);
      this.csm.lights.forEach((l, i) => {
        l.color.set(SUN_COLOR);
        // (Batch.ts draws simpler shapes into the far ones; a phone has one map less)
        l.shadow.camera.userData.cascade = PHONE && i ? i + 1 : i;
        l.shadow.autoUpdate = false;
        this.drawn.push(null);
        this.count.push(0);
      });
    } else {
      // fallback: one shadow map that follows you
      const sun = (this.light = new THREE.DirectionalLight(SUN_COLOR, SUN_INTENSITY));
      sun.castShadow = true;
      sun.shadow.mapSize.set(2048, 2048);
      const sc = sun.shadow.camera;
      sc.left = sc.bottom = -90;
      sc.right = sc.top = 90;
      sc.near = 1;
      sc.far = 600;
      sun.shadow.bias = -0.0005;
      sun.shadow.normalBias = 0.05;
      scene.add(sun, sun.target);
    }
  }

  /** Every material that should receive the cascaded shadows must be patched once. */
  setupMaterials(root: THREE.Object3D) {
    const csm = this.csm;
    const done = new Set<THREE.Material>();
    // three draws all shadows with one material, and has to look its shader up again each time
    // the next thing is instanced or skinned and the last one wasn't: give each kind its own
    const depth = new Map<string, THREE.MeshDepthMaterial>();
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      if (!mesh.customDepthMaterial) {
        const g = mesh.geometry;
        const many = mesh as unknown as THREE.InstancedMesh;
        const kind = [many.isInstancedMesh, !!many.instanceColor, (mesh as unknown as THREE.SkinnedMesh).isSkinnedMesh, g.attributes.color?.itemSize === 4, !!g.attributes.tangent].join();
        let m = depth.get(kind);
        if (!m) depth.set(kind, (m = new THREE.MeshDepthMaterial()));
        mesh.customDepthMaterial = m;
      }
      if (!csm) return;
      for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        if (done.has(m) || m.userData.noShadowSetup) continue;
        done.add(m);
        if (m instanceof THREE.MeshStandardMaterial || m instanceof THREE.MeshPhongMaterial || m instanceof THREE.MeshLambertMaterial) {
          // CSM replaces the material's shader hook: keep any hook it already had
          const prev = m.onBeforeCompile;
          csm.setupMaterial(m);
          const csmHook = m.onBeforeCompile;
          m.onBeforeCompile = (shader, renderer) => {
            prev.call(m, shader, renderer);
            Object.assign(shader.uniforms, GLOW); // (light from jets and fire)
            csmHook.call(m, shader, renderer);
          };
        }
      }
    });
  }

  /** The view angle decides how wide the maps are, and so how fine: in steps, or they'd shimmer. */
  private widen() {
    const fov = Math.ceil(this.camera.fov / 6) * 6;
    if (fov === this.fov) return;
    this.fov = fov;
    const up = Math.tan((fov * Math.PI) / 360);
    const corner = up * Math.hypot(1, this.camera.aspect);
    this.csm!.lights.forEach((light, i) => {
      const [from, to] = this.reach[i];
      // the longest line that fits into this part of the view; a little more, for the maps that wait their turn
      const r = (Math.max(2 * to * corner, Math.hypot((from + to) * corner, to - from)) / 2) * (i ? 1.05 : 1);
      this.half[i] = r;
      const s = light.shadow;
      const c = s.camera;
      c.left = c.bottom = -r;
      c.right = c.top = r;
      c.near = 1;
      c.far = TOWARD_SUN + r * 2.4;
      c.updateProjectionMatrix();
      // how far a shadow may start from what throws it: about a texel
      const texel = (r * 2) / s.mapSize.x;
      s.normalBias = texel * 1.1;
      s.bias = -(texel * 0.55) / (c.far - c.near);
      s.radius = i ? 1 : 1.4;
      this.drawn[i] = null;
    });
  }

  /** What map i would have to cover right now. */
  private cover(i: number): Box {
    const b = this.box;
    b.x0 = b.y0 = Infinity;
    b.x1 = b.y1 = b.z = -Infinity;
    const up = Math.tan((this.camera.fov * Math.PI) / 360);
    for (const d of this.reach[i])
      for (const sx of [-1, 1])
        for (const sy of [-1, 1]) {
          _p.set(sx * d * up * this.camera.aspect, sy * d * up, -d).applyMatrix4(_view);
          b.x0 = Math.min(b.x0, _p.x);
          b.x1 = Math.max(b.x1, _p.x);
          b.y0 = Math.min(b.y0, _p.y);
          b.y1 = Math.max(b.y1, _p.y);
          b.z = Math.max(b.z, _p.z);
        }
    return b;
  }

  /** focus: where the hero is */
  update(focus: THREE.Vector3) {
    if (this.csm) {
      this.widen();
      this.camera.updateMatrixWorld();
      _view.multiplyMatrices(_toSun, this.camera.matrixWorld);
      const turn = TURNS[this.turn++ % TURNS.length];
      this.csm.lights.forEach((light, i) => {
        const b = this.cover(i);
        const was = this.drawn[i];
        // (a map that no longer covers its part of the view, after a quick turn, doesn't wait)
        if (i && i !== turn && was && b.x0 >= was.x0 && b.x1 <= was.x1 && b.y0 >= was.y0 && b.y1 <= was.y1) return;
        const r = this.half[i];
        // in whole texels, or the edges of the shadows crawl as you move
        const texel = (r * 2) / light.shadow.mapSize.x;
        _c.set(Math.floor((b.x0 + b.x1) / 2 / texel) * texel, Math.floor((b.y0 + b.y1) / 2 / texel) * texel, b.z + TOWARD_SUN);
        this.drawn[i] = { x0: _c.x - r, x1: _c.x + r, y0: _c.y - r, y1: _c.y + r, z: b.z };
        light.position.copy(_c.applyMatrix4(_fromSun));
        light.target.position.copy(_c).sub(SUN_DIR);
        light.shadow.needsUpdate = true;
        this.count[i]++;
      });
    } else if (this.light) {
      this.light.target.position.copy(focus);
      this.light.position.copy(focus).addScaledVector(SUN_DIR, 300);
    }
  }
}
