import * as THREE from 'three';
import { CSM } from 'three/examples/jsm/csm/CSM.js';
import { CONFIG } from '../config';
import { makeRayHit, type World } from '../world/Collision';
import { LensFlare, canvasTexture, radial } from './LensFlare';
import { REFLECT_LAYER } from './Reflections';
import { PAINTERLY, SMOOTH, SUNSET_DIR } from '../style/Style';

/** Direction toward the sun. */
/** Direction toward the sun: ~32 degrees up, low enough for long shadows and to catch it in view while flying. */
export const SUN_DIR = (PAINTERLY ? new THREE.Vector3(...SUNSET_DIR) : new THREE.Vector3(-0.6, 0.45, 0.4)).normalize();
// painterly: plain white at 1, because the shaders only read how much sun arrives and pick the colours
const SUN_COLOR = PAINTERLY ? 0xffffff : 0xfff1dc;
const SUN_INTENSITY = PAINTERLY ? 1 : 2.2;
const SUN_DISTANCE = 3000; // inside the camera's far plane so depth tests (occlusion) work

/**
 * The sun: cascaded shadow maps (sharp shadows near you, building shadows all the
 * way to the horizon), a sun disc in the sky, and camera lens effects (LensFlare.ts)
 * that fade as buildings or the hero block the sun.
 */
export class Sun {
  private csm: CSM | null = null;
  private light: THREE.DirectionalLight | null = null;
  private anchor = new THREE.Object3D();
  private flare: LensFlare | null = null;
  private visibility = 0; // 0 = sun completely hidden, 1 = in clear view
  private time = 0;
  private lastFov = 0;
  private hit = makeRayHit();

  constructor(
    scene: THREE.Scene,
    private camera: THREE.PerspectiveCamera,
    private world: World,
    hasScreen: boolean,
  ) {
    const hasDom = typeof document !== 'undefined';
    const G = CONFIG.graphics;
    if (G.cascadedShadows) {
      this.csm = new CSM({
        camera,
        parent: scene,
        cascades: G.shadowCascades,
        maxFar: G.shadowDistance,
        mode: 'practical',
        shadowMapSize: PAINTERLY && !SMOOTH ? 1024 : G.shadowMapSize,
        lightDirection: SUN_DIR.clone().negate(),
        lightIntensity: SUN_INTENSITY,
        lightNear: 1,
        lightFar: 5000,
        lightMargin: 400, // keeps you (high above the city) inside every cascade's depth range
        shadowBias: -0.0002,
      });
      this.csm.fade = true; // blend between cascades instead of a visible seam
      this.csm.lights.forEach((l, i) => {
        l.color.set(SUN_COLOR);
        l.shadow.normalBias = (PAINTERLY ? (SMOOTH ? 0.07 : 0.12) : 0.03) * (i + 1) * (i + 1); // farther cascades have bigger texels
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

    // sun disc + flare, both riding on an anchor kept at a fixed distance from the camera
    scene.add(this.anchor);
    if (!hasDom || !hasScreen) return; // headless tests: shadows only
    const disc = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: canvasTexture(128, radial([
          [0, 'rgba(255,255,250,1)'],
          [0.3, 'rgba(255,248,225,1)'],
          [0.42, 'rgba(255,230,180,0.35)'],
          [1, 'rgba(255,210,150,0)'],
        ])),
        fog: false,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    disc.scale.setScalar(260);
    disc.layers.enable(REFLECT_LAYER); // the sun shows in reflections too
    this.anchor.add(disc);

    if (G.lensFlare) this.flare = new LensFlare();
  }

  /** Every material that should receive the cascaded shadows must be patched once. */
  setupMaterials(root: THREE.Object3D) {
    const csm = this.csm;
    if (!csm) return;
    const done = new Set<THREE.Material>();
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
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
            csmHook.call(m, shader, renderer);
          };
        }
      }
    });
  }

  /** occluder: a sphere around the hero, who can block the sun too */
  update(dt: number, focus: THREE.Vector3, occluder?: THREE.Sphere) {
    this.time += dt;
    if (this.csm) {
      // the cascades depend on the camera's field of view, which changes with speed
      if (Math.abs(this.camera.fov - this.lastFov) > 0.5) {
        this.csm.updateFrustums();
        this.lastFov = this.camera.fov;
      }
      this.csm.update();
    } else if (this.light) {
      this.light.target.position.copy(focus);
      this.light.position.copy(focus).addScaledVector(SUN_DIR, 300);
    }

    this.anchor.position.copy(this.camera.position).addScaledVector(SUN_DIR, SUN_DISTANCE);

    if (!this.flare) return;
    // how much of the sun is blocked (buildings, or the hero's own body)? Several rays
    // around the sun's disc give a fraction, so the flare fades across edges.
    const cam = this.camera.position;
    _side.crossVectors(SUN_DIR, UP).normalize();
    _upv.crossVectors(_side, SUN_DIR).normalize();
    let open = 0;
    for (const [a, b] of RAY_OFFSETS) {
      _dir.copy(SUN_DIR).addScaledVector(_side, a * SUN_RADIUS).addScaledVector(_upv, b * SUN_RADIUS).normalize();
      _ray.set(cam, _dir);
      const building = this.world.raycast(cam, _dir, 2000, this.hit) && this.hit.box >= 0;
      const body = occluder ? _ray.intersectsSphere(occluder) : false;
      if (!building && !body) open++;
    }
    const target = open / RAY_OFFSETS.length;
    this.visibility += (target - this.visibility) * Math.min(1, dt * 12);

    _p.copy(this.anchor.position).project(this.camera);
    const fwd = this.camera.getWorldDirection(_fwd);
    const yaw = Math.atan2(fwd.x, fwd.z);
    const pitch = Math.asin(THREE.MathUtils.clamp(fwd.y, -1, 1));
    this.flare.update(dt, this.camera, _p, this.visibility, fwd.dot(SUN_DIR), yaw, pitch);
  }

  /** Draw the lens effects on top of the rendered frame. */
  renderOverlay(renderer: THREE.WebGLRenderer) {
    this.flare?.render(renderer);
  }
}

const UP = new THREE.Vector3(0, 1, 0);
const SUN_RADIUS = 0.012; // angular radius used for the blocking test (radians)
const RAY_OFFSETS: [number, number][] = [
  [0, 0],
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [0.7, 0.7],
  [-0.7, -0.7],
];
const _side = new THREE.Vector3();
const _upv = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _ray = new THREE.Ray();
const _dir = new THREE.Vector3();
const _p = new THREE.Vector3();
