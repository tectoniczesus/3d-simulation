import * as THREE from 'three';

/** Objects on this layer show up in reflections (the city, the sea, the sky, the sun). */
export const REFLECT_LAYER = 2;

/** Put an object (and everything under it) in reflections as well as the main view. */
export function reflectable(o: THREE.Object3D) {
  o.traverse((c) => c.layers.enable(REFLECT_LAYER));
}

/**
 * A reflection probe that travels with the camera: a cube map of the city around you,
 * used as the environment for glass, the sea and the armor, so they reflect the
 * actual buildings and not just the sky.
 *
 * To stay cheap it renders one cube face per frame (a full refresh every 6 frames),
 * at low resolution, of the reflection layer only (no hero, no particles), and reuses
 * the frame's shadow maps. When a full cube is done the renderer re-filters it for
 * rough reflections (PMREM) on its next use.
 */
export class ReflectionProbe {
  readonly target: THREE.WebGLCubeRenderTarget;
  private cubeCamera: THREE.CubeCamera;
  private face = 0;
  private primed = false;

  constructor(size = 320) {
    this.target = new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType });
    this.cubeCamera = new THREE.CubeCamera(1, 2800, this.target);
    for (const c of this.cubeCamera.children) c.layers.set(REFLECT_LAYER);
  }

  get texture() {
    return this.target.texture;
  }

  update(renderer: THREE.WebGLRenderer, scene: THREE.Scene, position: THREE.Vector3) {
    const autoShadows = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false;
    if (!this.primed) {
      // first time: the whole cube at once
      this.cubeCamera.position.copy(position);
      this.cubeCamera.update(renderer, scene);
      this.primed = true;
      this.target.texture.needsPMREMUpdate = true;
    } else {
      // move the probe only at the start of a cycle, so all six faces agree
      if (this.face === 0) {
        this.cubeCamera.position.copy(position);
        this.cubeCamera.updateMatrixWorld(true);
      }
      const prevTarget = renderer.getRenderTarget();
      const prevFace = renderer.getActiveCubeFace();
      const prevMip = renderer.getActiveMipmapLevel();
      renderer.setRenderTarget(this.target, this.face);
      renderer.render(scene, this.cubeCamera.children[this.face] as THREE.Camera);
      renderer.setRenderTarget(prevTarget, prevFace, prevMip);
      this.face = (this.face + 1) % 6;
      if (this.face === 0) this.target.texture.needsPMREMUpdate = true;
    }
    renderer.shadowMap.autoUpdate = autoShadows;
  }
}

/**
 * Sky dome: a gradient from a hazy horizon (exactly the fog colour, so distant
 * buildings melt into it) up to a deeper blue overhead. It follows the camera.
 */
export class SkyDome {
  readonly mesh: THREE.Mesh;

  constructor(horizon: THREE.Color, radius = 2600) {
    const geo = new THREE.SphereGeometry(radius, 48, 24);
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        horizon: { value: horizon.clone() },
        zenith: { value: new THREE.Color(0x2f66b0) },
        ground: { value: new THREE.Color(0x6f7f8e) },
      },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 horizon;
        uniform vec3 zenith;
        uniform vec3 ground;
        varying vec3 vDir;
        void main() {
          float y = vDir.y;
          vec3 c = y > 0.0 ? mix(horizon, zenith, pow(smoothstep(0.0, 1.0, y), 0.55)) : mix(horizon, ground, smoothstep(0.0, 0.25, -y));
          gl_FragColor = vec4(c, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -10;
    reflectable(this.mesh);
  }

  update(cameraPosition: THREE.Vector3) {
    this.mesh.position.copy(cameraPosition);
  }
}
