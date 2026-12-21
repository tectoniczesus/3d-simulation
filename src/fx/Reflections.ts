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
 * buildings melt into it) up to a deeper blue overhead, with a layer of drifting
 * cumulus: noise clouds on a plane high above, lit from the sun's side, grey
 * underneath, thinning out toward the horizon. It follows the camera, and shows in
 * reflections.
 */
export class SkyDome {
  readonly mesh: THREE.Mesh;
  private mat: THREE.ShaderMaterial;

  constructor(horizon: THREE.Color, sunDir: THREE.Vector3, radius = 2600) {
    const geo = new THREE.SphereGeometry(radius, 48, 24);
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        horizon: { value: horizon.clone() },
        zenith: { value: new THREE.Color(0x2f66b0) },
        ground: { value: new THREE.Color(0x6f7f8e) },
        sunDir: { value: sunDir.clone().normalize() },
        uTime: { value: 0 },
        uCam: { value: new THREE.Vector3() },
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
        uniform vec3 sunDir;
        uniform float uTime;
        uniform vec3 uCam;
        varying vec3 vDir;
        float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float vn(vec2 p) {
          vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y);
        }
        float fbm(vec2 p) {
          float s = 0.0; float a = 0.5;
          for (int i = 0; i < 5; i++) { s += a * vn(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; }
          return s;
        }
        void main() {
          vec3 d = normalize(vDir);
          float y = d.y;
          vec3 c = y > 0.0 ? mix(horizon, zenith, pow(smoothstep(0.0, 1.0, y), 0.55)) : mix(horizon, ground, smoothstep(0.0, 0.25, -y));
          float sunAmt = max(dot(d, sunDir), 0.0);
          c += vec3(1.0, 0.92, 0.75) * pow(sunAmt, 8.0) * 0.25; // glow around the sun
          if (y > 0.01 && uCam.y < 1350.0) {
            // cloud layer 1400 m up, drifting with the wind
            float t = (1400.0 - uCam.y) / y;
            vec2 p = (uCam.xz + d.xz * t) * 0.00045 + vec2(uTime * 0.004, uTime * 0.0015);
            float base = fbm(p);
            float detail = fbm(p * 3.7 + 4.0);
            float dens = smoothstep(0.5, 0.78, base * 0.75 + detail * 0.35);
            // thickness toward the sun side lights the cloud; the far side and the undersides go grey
            float toward = fbm(p - sunDir.xz * 0.02);
            float lit = clamp(0.55 + (base - toward) * 4.0, 0.0, 1.0);
            vec3 cloud = mix(vec3(0.62, 0.66, 0.72), vec3(1.05, 1.02, 0.97), lit);
            cloud += vec3(1.0, 0.9, 0.7) * pow(sunAmt, 12.0) * 0.6 * (1.0 - dens); // silver lining
            float fade = smoothstep(0.02, 0.22, y);
            c = mix(c, cloud, dens * fade * 0.92);
          }
          gl_FragColor = vec4(c, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -10;
    reflectable(this.mesh);
  }

  update(cameraPosition: THREE.Vector3, time = 0) {
    this.mesh.position.copy(cameraPosition);
    this.mat.uniforms.uTime.value = time;
    this.mat.uniforms.uCam.value.copy(cameraPosition);
  }
}
