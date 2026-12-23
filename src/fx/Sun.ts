import * as THREE from 'three';
import { CSM } from 'three/examples/jsm/csm/CSM.js';
import { CONFIG } from '../config';
import { SMOOTH, SUNSET_DIR } from '../style/Style';

/** Direction toward the sun: low, for long shadows and to catch it in view while flying. */
export const SUN_DIR = new THREE.Vector3(...SUNSET_DIR).normalize();
// plain white at 1: the shaders only read how much sun arrives and pick the colours
const SUN_COLOR = 0xffffff;
const SUN_INTENSITY = 1;

/**
 * The sun: cascaded shadow maps (sharp shadows near you, building shadows all the
 * way to the horizon). The disc in the sky belongs to PainterlySky.
 */
export class Sun {
  private csm: CSM | null = null;
  private light: THREE.DirectionalLight | null = null;
  private lastFov = 0;

  constructor(
    scene: THREE.Scene,
    private camera: THREE.PerspectiveCamera,
  ) {
    const G = CONFIG.graphics;
    if (G.cascadedShadows) {
      this.csm = new CSM({
        camera,
        parent: scene,
        cascades: G.shadowCascades,
        maxFar: G.shadowDistance,
        mode: 'practical',
        shadowMapSize: SMOOTH ? G.shadowMapSize : 1024,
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
        l.shadow.normalBias = (SMOOTH ? 0.07 : 0.12) * (i + 1) * (i + 1); // farther cascades have bigger texels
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

  /** focus: where the hero is */
  update(focus: THREE.Vector3) {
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
  }
}
