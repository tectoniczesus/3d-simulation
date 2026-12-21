import * as THREE from 'three';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';

/**
 * Ambient occlusion (GTAO): soft contact shadows where things meet: the foot of
 * every building, window reveals, under people, between the hero's plates.
 * Effects (glowing jets, smoke, the sky, glass bits) are left out of it, and it runs
 * at half resolution to stay cheap.
 */
export function makeAOPass(scene: THREE.Scene, camera: THREE.PerspectiveCamera, w: number, h: number, intensity: number) {
  const ao = new GTAOPass(scene, camera, w / 2, h / 2);
  ao.updateGtaoMaterial({ radius: 1.6, distanceExponent: 1.5, thickness: 2, scale: 1.1, samples: 12, distanceFallOff: 1 });
  ao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 12 });
  ao.blendIntensity = intensity;
  // keep effects out of the occlusion: points, lines, shader effects, transparent bits
  const pass = ao as unknown as { _overrideVisibility: () => void; _visibilityCache: THREE.Object3D[] };
  pass._overrideVisibility = () => {
    scene.traverse((o) => {
      if (!o.visible) return;
      const mesh = o as THREE.Mesh;
      const mat = mesh.material as THREE.Material | undefined;
      const skip =
        (o as THREE.Points).isPoints ||
        (o as THREE.Line).isLine ||
        (o as THREE.Sprite).isSprite ||
        o.userData.noAO ||
        (mat && !Array.isArray(mat) && (mat.transparent || (mat as THREE.ShaderMaterial).isShaderMaterial));
      if (skip) {
        o.visible = false;
        pass._visibilityCache.push(o);
      }
    });
  };
  const setSize = ao.setSize.bind(ao);
  ao.setSize = (width: number, height: number) => setSize(Math.max(1, width / 2), Math.max(1, height / 2));
  return ao;
}

/**
 * The camera look, after tone mapping: a little lens fringing toward the edges,
 * a soft vignette, cool shadows / warm highlights with a touch more contrast and
 * saturation, and fine moving film grain.
 */
export function makeFilmPass() {
  return new ShaderPass({
    uniforms: {
      tDiffuse: { value: null },
      uTime: { value: 0 },
      uAspect: { value: 1 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D tDiffuse;
      uniform float uTime;
      uniform float uAspect;
      varying vec2 vUv;
      float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
      void main() {
        vec2 c = vUv - 0.5;
        float r2 = dot(c, c);
        // lateral chromatic aberration, growing toward the corners
        vec2 off = c * r2 * 0.014;
        vec3 col = vec3(texture2D(tDiffuse, vUv + off).r, texture2D(tDiffuse, vUv).g, texture2D(tDiffuse, vUv - off).b);
        float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
        // split toning: cool shadows, warm highlights
        col *= mix(vec3(0.97, 1.0, 1.035), vec3(1.0), smoothstep(0.0, 0.45, l));
        col *= mix(vec3(1.0), vec3(1.035, 1.01, 0.965), smoothstep(0.55, 1.0, l));
        // a touch of contrast and saturation
        col = mix(col, col * col * (3.0 - 2.0 * col), 0.18);
        col = mix(vec3(dot(col, vec3(0.2126, 0.7152, 0.0722))), col, 1.07);
        // vignette
        vec2 vc = c * vec2(uAspect, 1.0) / max(uAspect, 1.0);
        col *= 1.0 - 0.3 * smoothstep(0.2, 0.75, length(vc));
        // film grain, stronger in the shadows
        float g = hash(vUv * 1013.0 + fract(uTime * 7.31) * vec2(97.0, 41.0)) - 0.5;
        col += g * 0.03 * (1.0 - 0.7 * l);
        gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      }
    `,
  });
}
