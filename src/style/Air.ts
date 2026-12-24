import * as THREE from 'three';
import { SUNSET_DIR } from './Style';

/** how dark corners and the ground under things get, and how strong the rays of the sun are */
const CONTACT = 1.0;
const RAYS = 0.5;

const FLAT = 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }';

/** Corners, feet, wheels: how much of the open sky does the near surroundings hide? (r), and how far away (g) */
const CORNERS = /* glsl */ `
uniform sampler2D tDepth;
uniform vec2 uSize; // of the depth picture
uniform vec2 uLens; // the projection's scale, x and y
uniform vec2 uRange; // near, far
float zAt(ivec2 p) {
  float d = texelFetch(tDepth, clamp(p, ivec2(0), ivec2(uSize) - 1), 0).r;
  return uRange.x * uRange.y / (uRange.y - (uRange.y - uRange.x) * d);
}
vec3 spot(ivec2 p) {
  float z = zAt(p);
  return vec3(((vec2(p) + 0.5) / uSize * 2.0 - 1.0) / uLens * z, -z);
}
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy) * 2;
  vec3 p = spot(at);
  float z = -p.z;
  gl_FragColor = vec4(0.0, z, 0.0, 1.0);
  if (z > 240.0) return;
  // the way the surface faces: from whichever neighbours lie on the same surface
  vec3 l = p - spot(at - ivec2(1, 0)), r = spot(at + ivec2(1, 0)) - p;
  vec3 d = p - spot(at - ivec2(0, 1)), u = spot(at + ivec2(0, 1)) - p;
  vec3 n = normalize(cross(abs(l.z) < abs(r.z) ? l : r, abs(d.z) < abs(u.z) ? d : u));
  float reach = 1.0 + min(z * 0.03, 2.2);
  float px = min(reach * uLens.y / z * 0.5 * uSize.y, uSize.y * 0.14);
  if (px < 2.5) return;
  float turn = 6.2832 * fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715))));
  float sum = 0.0;
  for (int i = 0; i < 10; i++) {
    float k = (float(i) + 0.5) / 10.0;
    float a = turn + float(i) * 2.39996;
    vec3 v = spot(at + ivec2(vec2(cos(a), sin(a)) * px * sqrt(k))) - p;
    float dd = dot(v, v);
    float f = max(1.0 - dd / (reach * reach), 0.0);
    sum += f * max(dot(v, n) / sqrt(dd + 0.0001) - 0.16 - z * 0.0006, 0.0);
  }
  gl_FragColor.r = (1.0 - exp(-sum * 1.25)) * 0.85 * (1.0 - smoothstep(130.0, 240.0, z));
}`;

/** takes the grain out, without smearing over edges */
const SOFTEN = /* glsl */ `
uniform sampler2D tFrom;
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  float z = texelFetch(tFrom, at, 0).g;
  float sum = 0.0;
  float all = 0.0001;
  for (int y = -2; y < 2; y++)
    for (int x = -2; x < 2; x++) {
      vec2 s = texelFetch(tFrom, at + ivec2(x, y), 0).rg;
      float w = max(1.0 - abs(s.g - z) / (0.12 + z * 0.02), 0.0);
      sum += s.r * w;
      all += w;
    }
  gl_FragColor = vec4(sum / all, z, 0.0, 1.0);
}`;

/** Rays: from every point toward the sun, how much of the way is open sky? Two goes: long steps, then short ones. */
const RAY = /* glsl */ `
uniform sampler2D tFrom;
uniform vec2 uSize; // of this picture
uniform vec2 uSun; // where it stands on the screen
uniform float uStep; // share of the way each step goes
uniform bool uFirst;
void main() {
  vec2 uv = gl_FragCoord.xy / uSize;
  vec2 way = (uSun - uv) * uStep;
  float sum = 0.0;
  for (int i = 0; i < 14; i++) {
    vec2 q = clamp(uv + way * float(i), 0.001, 0.999);
    float v = textureLod(tFrom, q, 0.0).r;
    sum += uFirst ? step(1.0, v) : v;
  }
  sum /= 14.0;
  if (uFirst) {
    vec2 off = (uSun - uv) * vec2(uSize.x / uSize.y, 1.0);
    sum *= exp(-dot(off, off) * 1.5);
  }
  gl_FragColor = vec4(sum, 0.0, 0.0, 1.0);
}`;

/**
 * What the finished picture tells about the air and the light in it: soft shadow where things
 * meet, and the sun's rays between the buildings. Both only read the depth of the picture.
 */
export class Air {
  private half = this.target(THREE.RGFormat);
  private soft = this.target(THREE.RGFormat);
  private rayA = this.target(THREE.RedFormat);
  private rayB = this.target(THREE.RedFormat);
  readonly corners = this.soft.texture;
  readonly rays = this.rayB.texture;
  /** how much of each to put into the picture */
  readonly amount = new THREE.Vector2(CONTACT, 0);

  private built = false;
  private depthSize = new THREE.Vector2();
  private raySize = new THREE.Vector2();
  private sun = new THREE.Vector2();
  private lens = new THREE.Vector2();
  private range = new THREE.Vector2();
  private cornersMat: THREE.ShaderMaterial;
  private softenMat: THREE.ShaderMaterial;
  private rayMats: THREE.ShaderMaterial[];

  constructor(depth: THREE.Texture) {
    const mat = (fragmentShader: string, uniforms: Record<string, unknown>) =>
      new THREE.ShaderMaterial({
        vertexShader: FLAT,
        fragmentShader,
        uniforms: Object.fromEntries(Object.entries(uniforms).map(([k, value]) => [k, { value }])),
        depthTest: false,
        depthWrite: false,
        blending: THREE.NoBlending,
      });
    this.cornersMat = mat(CORNERS, { tDepth: depth, uSize: this.depthSize, uLens: this.lens, uRange: this.range });
    this.softenMat = mat(SOFTEN, { tFrom: this.half.texture });
    this.rayMats = [
      mat(RAY, { tFrom: depth, uSize: this.raySize, uSun: this.sun, uStep: 1 / 14, uFirst: true }),
      mat(RAY, { tFrom: this.rayA.texture, uSize: this.raySize, uSun: this.sun, uStep: 1 / 196, uFirst: false }),
    ];
  }

  private target(format: THREE.PixelFormat) {
    return new THREE.WebGLRenderTarget(4, 4, { format, type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: false });
  }

  setSize(w: number, h: number) {
    this.depthSize.set(w, h);
    for (const t of [this.half, this.soft]) t.setSize(Math.ceil(w / 2), Math.ceil(h / 2));
    for (const t of [this.rayA, this.rayB]) t.setSize(Math.ceil(w / 4), Math.ceil(h / 4));
    this.raySize.set(this.rayA.width, this.rayA.height);
  }

  /** draw(material, target): fills the target with it */
  render(camera: THREE.PerspectiveCamera, draw: (m: THREE.ShaderMaterial, to: THREE.WebGLRenderTarget) => void) {
    const P = camera.projectionMatrix.elements;
    this.lens.set(P[0], P[5]);
    this.range.set(camera.near, camera.far);
    draw(this.cornersMat, this.half);
    draw(this.softenMat, this.soft);
    // the sun: in front of you, and not too far out of the picture?
    _s.set(...SUNSET_DIR).normalize().transformDirection(camera.matrixWorldInverse);
    const ahead = -_s.z;
    this.amount.y = RAYS * THREE.MathUtils.smoothstep(ahead, 0.25, 0.75);
    // (the first time in any case, so it isn't built the moment the sun comes into view)
    if (this.amount.y <= 0 && this.built) return;
    this.built = true;
    this.sun.set(((_s.x / ahead) * P[0] + 1) / 2, ((_s.y / ahead) * P[5] + 1) / 2);
    draw(this.rayMats[0], this.rayA);
    draw(this.rayMats[1], this.rayB);
  }
}
const _s = new THREE.Vector3();
