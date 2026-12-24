import * as THREE from 'three';

/** how many lights reach the picture at once (the ones that matter most from where you look) */
export const GLOW_N = 8;

/**
 * Light from jets, muzzles, rockets and fire on whatever is near: a short list every painted
 * material reads (see Painterly.ts). Real lights in the scene would each cost every pixel
 * something all the time, and would only make things look sunlit.
 */
export const GLOW = {
  uGlowN: { value: 0 },
  /** where, and how far it reaches */
  uGlowP: { value: Array.from({ length: GLOW_N }, () => new THREE.Vector4(0, 0, 0, 1)) },
  uGlowC: { value: Array.from({ length: GLOW_N }, () => new THREE.Vector3()) },
  /** how far the clouds have drifted (their shadows move over the city) */
  uDrift: { value: new THREE.Vector2() },
};

export const G_GLOW = /* glsl */ `
uniform int uGlowN;
uniform vec4 uGlowP[${GLOW_N}];
uniform vec3 uGlowC[${GLOW_N}];
uniform vec2 uDrift;
vec3 pGlows(vec3 w, vec3 n, vec3 base) {
  vec3 sum = vec3(0.0);
  for (int i = 0; i < ${GLOW_N}; i++) {
    if (i >= uGlowN) break;
    vec3 d = uGlowP[i].xyz - w;
    float dd = dot(d, d);
    float q = dd / (uGlowP[i].w * uGlowP[i].w);
    if (q < 1.0) {
      // (flames are big: they reach a little round the corner)
      float side = max((dot(n, d) / sqrt(dd + 0.01) + 0.35) * 0.74, 0.0);
      sum += uGlowC[i] * ((1.0 - q) * (1.0 - q) * side / (1.0 + q * 9.0));
    }
  }
  return sum * (base + 0.07);
}
`;

interface Glow {
  at: THREE.Vector3;
  color: THREE.Vector3;
  reach: number;
  /** a flash dies down over this long (s); 0: a lamp, that shines for this frame only */
  life: number;
  age: number;
  weight: number;
}

export class Glows {
  private all: Glow[] = Array.from({ length: 48 }, () => ({ at: new THREE.Vector3(), color: new THREE.Vector3(), reach: 0, life: 0, age: 0, weight: 0 }));
  private shown: Glow[] = [];

  private free(): Glow | undefined {
    return this.all.find((g) => g.reach === 0);
  }

  /** Something that shines now; to keep shining it has to be called again each frame. */
  lamp(at: THREE.Vector3, r: number, g: number, b: number, reach: number) {
    this.flash(at, r, g, b, reach, 0);
  }

  flash(at: THREE.Vector3, r: number, g: number, b: number, reach: number, life: number) {
    const f = this.free();
    if (!f) return;
    f.at.copy(at);
    f.color.set(r, g, b);
    f.reach = reach;
    f.life = life;
    f.age = 0;
  }

  /** Hand the shaders the lights that matter most from here, and forget what has burnt out. */
  update(dt: number, camera: THREE.Vector3) {
    const S = this.shown;
    S.length = 0;
    for (const g of this.all) {
      if (g.reach === 0) continue;
      const fade = g.life ? Math.max(0, 1 - g.age / g.life) : 1;
      // (too far off to be more than a dot, it isn't worth a place)
      g.weight = (Math.max(g.color.x, g.color.y, g.color.z) * fade * g.reach * g.reach) / (g.at.distanceToSquared(camera) + 60);
      if (g.weight > 0.002) S.push(g);
    }
    S.sort((a, b) => b.weight - a.weight);
    const n = (GLOW.uGlowN.value = Math.min(GLOW_N, S.length));
    for (let i = 0; i < n; i++) {
      const g = S[i];
      let k = 1;
      if (g.life) {
        const t = g.age / g.life;
        // fire flickers as it dies down
        k = (1 - t) * (1 - t) * (t < 0.12 ? 1 : 0.8 + 0.2 * Math.sin(g.age * 61 + g.reach) * Math.sin(g.age * 37));
      }
      GLOW.uGlowP.value[i].set(g.at.x, g.at.y, g.at.z, g.reach);
      GLOW.uGlowC.value[i].copy(g.color).multiplyScalar(k);
    }
    for (const g of this.all) {
      if (g.reach === 0) continue;
      g.age += dt;
      if (g.age >= g.life) g.reach = 0;
    }
    GLOW.uDrift.value.x += dt * 0.011;
    GLOW.uDrift.value.y += dt * 0.006;
  }
}
