import { PAINTERLY, SMOOTH } from '../style/Style';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { CONFIG } from '../config';
import type { CityLayout, Rect } from './City';
import type { World } from './Collision';
import { rnd } from '../style/districts';

/**
 * People on the streets. They walk loops around the blocks on the sidewalks, cross
 * at the zebra crossings, stop now and then, and react to the hero:
 *  - stop and turn to watch when he hovers or stands close by
 *  - run away from sonic booms, repulsor blasts and hard landings
 *  - get knocked over if he ploughs into them (and the closest ones by a blast),
 *    lie there a moment, get up and run
 *
 * One instanced mesh draws everyone near the camera. Each body is a few simple parts
 * tagged by limb; the vertex shader swings legs and arms from a per-person walk
 * phase, so animation costs nothing on the CPU.
 */

const enum S {
  Walk,
  Idle,
  Cross,
  Flee,
  Down,
  Watch,
}

interface Person {
  block: number;
  /** position along the loop around the block, and which way round */
  s: number;
  dir: number;
  inset: number;
  speed: number;
  state: S;
  timer: number;
  x: number;
  y: number;
  z: number;
  /** facing (yaw), and the yaw it turns toward */
  yaw: number;
  phase: number;
  scale: number;
  /** crossing the street: from (fx, fz) to (tx, tz), progress 0..1 */
  fx: number;
  fz: number;
  tx: number;
  tz: number;
  t: number;
  /** knocked down: a tumbling body (centre of mass, velocity, orientation, spin) */
  body: Body | null;
  flee: number;
  shirt: THREE.Color;
  pants: THREE.Color;
  skin: THREE.Color;
  hair: THREE.Color;
}

/** A knocked-over person as a rigid body: a capsule from feet to head. */
interface Body {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  rot: THREE.Quaternion;
  spin: THREE.Vector3;
  /** time spent lying still; then getting up (0..1) */
  still: number;
  getUp: number;
  lieRot: THREE.Quaternion;
  liePos: THREE.Vector3;
  airborne: boolean;
}

/** height of the centre of mass above the feet */
const COM = 0.95;
/** half length of the body capsule's core, and its radius */
const HALF = 0.68;
const RAD = 0.2;

const MAX_DRAWN = PAINTERLY ? (SMOOTH ? 300 : 60) : 900;
const DRAW_RANGE = PAINTERLY ? (SMOOTH ? 150 : 100) : 190;

const SHIRTS = [0xb8322c, 0x2c4f8a, 0xe8e4da, 0x2f2f33, 0x4f7a3a, 0xd9a632, 0x7a4a8c, 0x5a6d7a, 0xc56a2a, 0x1f6f6f, 0xa9a9ad, 0x8a2340];
const PANTS = [0x2b3a55, 0x1d1f24, 0x8a7a5a, 0x4a4d52, 0x33415e, 0x6b5a45];
const SKIN = [0xf1d0b5, 0xe0b090, 0xc68d65, 0x9c6a45, 0x6e4a32, 0x4b3326];
const HAIR = [0x1a1410, 0x3b2414, 0x6b4426, 0xb08a52, 0x8a8a8a, 0x2a1a10];

/** A person's body, standing at the origin facing +Z, parts tagged for the shader. */
function bodyGeometry() {
  const parts: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, part: number, mat: number) => {
    const n = g.getAttribute('position').count;
    g.setAttribute('aPart', new THREE.Float32BufferAttribute(new Array(n).fill(part), 1));
    g.setAttribute('aMat', new THREE.Float32BufferAttribute(new Array(n).fill(mat), 1));
    if (g.getAttribute('uv')) g.deleteAttribute('uv');
    parts.push(g);
  };
  // part: 0 body, 1 left leg, 2 right leg, 3 left arm, 4 right arm
  // mat: 0 shirt, 1 trousers, 2 skin, 3 hair, 4 shoes
  for (const [side, legPart, armPart] of [
    [-1, 1, 3],
    [1, 2, 4],
  ]) {
    add(new THREE.CapsuleGeometry(0.068, 0.72, 2, 6).translate(side * 0.095, 0.5, 0), legPart, 1);
    add(new THREE.BoxGeometry(0.11, 0.08, 0.26).translate(side * 0.095, 0.04, 0.035), legPart, 4);
    add(new THREE.CapsuleGeometry(0.056, 0.22, 2, 6).translate(side * 0.235, 1.29, 0), armPart, 0);
    add(new THREE.CapsuleGeometry(0.044, 0.22, 2, 6).translate(side * 0.24, 1.03, 0.01), armPart, 2);
    add(new THREE.SphereGeometry(0.05, 6, 4).scale(0.8, 1.2, 1).translate(side * 0.24, 0.86, 0.015), armPart, 2);
  }
  add(new THREE.BoxGeometry(0.33, 0.18, 0.2).translate(0, 0.93, 0), 0, 1); // hips
  add(new THREE.CapsuleGeometry(0.15, 0.28, 3, 10).scale(1.28, 1, 0.74).translate(0, 1.2, 0), 0, 0); // torso
  add(new THREE.CylinderGeometry(0.045, 0.05, 0.1, 6).translate(0, 1.52, 0), 0, 2); // neck
  add(new THREE.SphereGeometry(0.105, 10, 7).scale(0.92, 1.1, 1).translate(0, 1.645, 0.005), 0, 2); // head
  add(new THREE.SphereGeometry(0.113, 10, 5, 0, Math.PI * 2, 0, Math.PI * 0.55).scale(0.94, 1.05, 1.02).translate(0, 1.66, -0.01), 0, 3);
  add(new THREE.BoxGeometry(0.06, 0.04, 0.03).translate(0, 1.63, 0.1), 0, 2); // nose
  return mergeGeometries(parts)!;
}

function bodyMaterial() {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82 });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aPart;
        attribute float aMat;
        attribute vec3 aShirt;
        attribute vec3 aPants;
        attribute vec3 aSkin;
        attribute vec3 aHair;
        attribute vec2 aAnim;
        varying vec3 vPCol;
        vec3 pRotX(vec3 v, float a) { float c = cos(a); float s = sin(a); return vec3(v.x, c * v.y - s * v.z, s * v.y + c * v.z); }`,
      )
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
        // legs swing from the hips, arms from the shoulders, opposite to the leg on their side
        float pA = 0.0;
        vec3 pPiv = vec3(0.0);
        if (aPart > 0.5) {
          bool leg = aPart < 2.5;
          float side = (aPart < 1.5 || (aPart > 2.5 && aPart < 3.5)) ? 0.0 : 3.14159;
          pPiv = vec3(0.0, leg ? 0.92 : 1.42, 0.0);
          pA = leg ? aAnim.y * sin(aAnim.x + side) : -0.8 * aAnim.y * sin(aAnim.x + side);
        }
        objectNormal = pRotX(objectNormal, pA);
        vPCol = aMat < 0.5 ? aShirt : aMat < 1.5 ? aPants : aMat < 2.5 ? aSkin : aMat < 3.5 ? aHair : vec3(0.04);`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        transformed = pPiv + pRotX(transformed - pPiv, pA);`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPCol;')
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= vPCol;');
  };
  mat.customProgramCacheKey = () => 'pedestrian';
  return mat;
}

// ------------------------------------------------------------------ painterly people
/*
 * Up close each person is one of five body types (instanced), with hair, hats and bags
 * switched on per person; further off everyone is one very cheap figure. The vertex
 * shader poses the limbs (knees, elbows, head) from the walk phase and a gesture.
 */

/** optional parts: a vertex tagged with one of these is only there if the person has it */
export const enum Opt {
  Short = 1,
  Long = 2,
  Pony = 4,
  Bun = 8,
  Curly = 16,
  Hat = 32,
  Bag = 64,
  Pack = 128,
  Extra = 256,
  Skirt = 512,
  Bare = 1024,
  Trousers = 2048,
  Phone = 4096,
}
/** what a person is doing with their arms and head */
export const enum Pose {
  None,
  Phone,
  Look,
  Panic,
  Wave,
  Point,
  Flail,
  Film,
}
/** colour slots */
const enum Mat {
  Top,
  Bottom,
  Skin,
  Hair,
  Shoe,
  Acc,
  Light,
  Dark,
  Lips,
  Trim,
  Sole,
}
/** which bone a vertex follows: type * 4 + lower segment * 2 + right side */
const BODY = 0;
const LEG = 4;
const SHIN_ = 6;
const ARM = 8;
const FORE = 10;
const HEAD = 12;
const TAIL = 16; // coat tails and skirts, pushed about by the legs

type Ring = [y: number, rx: number, rz: number, z?: number, x?: number];

/** Smooth closed surface through horizontal ellipses, listed bottom to top. */
function tube(rings: Ring[], segs: number, capBottom = true, capTop = true) {
  const pos: number[] = [];
  const idx: number[] = [];
  for (const [y, rx, rz, z = 0, x = 0] of rings)
    for (let c = 0; c < segs; c++) {
      const a = (c / segs) * Math.PI * 2;
      pos.push(x + rx * Math.sin(a), y, z + rz * Math.cos(a));
    }
  for (let r = 0; r < rings.length - 1; r++)
    for (let c = 0; c < segs; c++) {
      const a = r * segs + c;
      const b = r * segs + ((c + 1) % segs);
      idx.push(a, b, a + segs, b, b + segs, a + segs);
    }
  const cap = (r: number, top: boolean) => {
    const [y, , , z = 0, x = 0] = rings[r];
    const centre = pos.length / 3;
    pos.push(x, y, z);
    for (let c = 0; c < segs; c++) {
      const a = r * segs + c;
      const b = r * segs + ((c + 1) % segs);
      if (top) idx.push(centre, a, b);
      else idx.push(centre, b, a);
    }
  };
  if (capBottom) cap(0, false);
  if (capTop) cap(rings.length - 1, true);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

const box = (w: number, h: number, d: number, x: number, y: number, z: number) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);
const ball = (r: number, w: number, h: number, sx: number, sy: number, sz: number, x: number, y: number, z: number) =>
  new THREE.SphereGeometry(r, w, h).scale(sx, sy, sz).translate(x, y, z);

type Add = (g: THREE.BufferGeometry, part: number, mat: Mat, opt?: number) => void;

function assemble(build: (add: Add) => void) {
  const parts: THREE.BufferGeometry[] = [];
  build((g, part, mat, opt = 0) => {
    const n = g.getAttribute('position').count;
    const info = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) info.set([part, mat, opt], i * 3);
    g.setAttribute('aInfo', new THREE.BufferAttribute(info, 3));
    if (g.getAttribute('uv')) g.deleteAttribute('uv');
    parts.push(g);
  });
  return mergeGeometries(parts)!;
}

/** head, face and every hair style a body type can wear */
function addHead(add: Add, hairs: number) {
  add(tube([[1.44, 0.047, 0.047], [1.55, 0.043, 0.044, 0.005]], 8, false, false), BODY, Mat.Skin);
  // skull and jaw: narrower at the chin than at the temples
  add(
    tube(
      [
        [1.515, 0.03, 0.03, 0.045],
        [1.535, 0.066, 0.068, 0.025],
        [1.575, 0.092, 0.098, 0.01],
        [1.63, 0.107, 0.112],
        [1.685, 0.108, 0.113],
        [1.735, 0.092, 0.097, -0.004],
        [1.768, 0.056, 0.06, -0.008],
        [1.778, 0.012, 0.012, -0.008],
      ],
      12,
    ),
    HEAD,
    Mat.Skin,
  );
  for (const s of [-1, 1]) {
    add(box(0.028, 0.02, 0.012, s * 0.038, 1.645, 0.108), HEAD, Mat.Dark); // eyes
    add(box(0.044, 0.01, 0.012, s * 0.04, 1.675, 0.109).rotateZ(0), HEAD, Mat.Hair); // brows
    add(ball(0.022, 5, 3, 0.5, 1.2, 0.8, s * 0.108, 1.63, -0.005), HEAD, Mat.Skin); // ears
  }
  add(new THREE.ConeGeometry(0.018, 0.05, 4).translate(0, 1.618, 0.114), HEAD, Mat.Skin); // nose
  add(box(0.046, 0.011, 0.012, 0, 1.573, 0.101), HEAD, Mat.Lips);

  // hair: a cap over the skull with the hairline higher at the face, plus its style
  const cap = (grow: number, hairline: number, back: number) => {
    const g = new THREE.SphereGeometry(1, 10, 5, 0, Math.PI * 2, 0, Math.PI * 0.62);
    g.scale(0.121 + grow, 0.128 + grow, 0.128 + grow);
    g.translate(0, 1.668, -0.006);
    const p = g.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      // lift the front to the forehead, let the back come down to the neck
      const front = THREE.MathUtils.smoothstep(p.getZ(i), -0.02, 0.09);
      const low = THREE.MathUtils.lerp(back, hairline, front);
      if (p.getY(i) < low) p.setY(i, low);
    }
    g.computeVertexNormals();
    return g;
  };
  if (hairs & Opt.Short) add(cap(0, 1.712, 1.6), HEAD, Mat.Hair, Opt.Short);
  if (hairs & Opt.Long) {
    add(cap(0.006, 1.7, 1.6), HEAD, Mat.Hair, Opt.Long);
    add(tube([[1.44, 0.11, 0.035, -0.085], [1.52, 0.128, 0.05, -0.075], [1.64, 0.122, 0.07, -0.05], [1.7, 0.1, 0.07, -0.04]], 8), HEAD, Mat.Hair, Opt.Long);
    for (const s of [-1, 1]) add(tube([[1.5, 0.014, 0.03, 0, s * 0.114], [1.66, 0.022, 0.055, -0.01, s * 0.108]], 6), HEAD, Mat.Hair, Opt.Long);
  }
  if (hairs & Opt.Pony) {
    add(cap(0.004, 1.71, 1.61), HEAD, Mat.Hair, Opt.Pony);
    add(tube([[1.47, 0.012, 0.012, -0.175], [1.56, 0.04, 0.036, -0.175], [1.65, 0.042, 0.04, -0.15], [1.7, 0.028, 0.028, -0.118]], 6), HEAD, Mat.Hair, Opt.Pony);
    add(ball(0.03, 6, 3, 1, 0.6, 0.8, 0, 1.69, -0.128), HEAD, Mat.Acc, Opt.Pony);
  }
  if (hairs & Opt.Bun) {
    add(cap(0.003, 1.712, 1.61), HEAD, Mat.Hair, Opt.Bun);
    add(ball(0.056, 8, 5, 1, 0.9, 0.9, 0, 1.75, -0.1), HEAD, Mat.Hair, Opt.Bun);
  }
  if (hairs & Opt.Curly) {
    add(cap(0.014, 1.71, 1.6), HEAD, Mat.Hair, Opt.Curly);
    for (const [x, y, z] of [[0, 1.792, 0.02], [0.075, 1.765, 0.035], [-0.075, 1.765, 0.035], [0.11, 1.7, -0.02], [-0.11, 1.7, -0.02], [0, 1.73, -0.095]])
      add(ball(0.043, 5, 3, 1, 1, 1, x, y, z), HEAD, Mat.Hair, Opt.Curly);
  }
}

/** a baseball cap, or a hat with a brim */
function addHat(add: Add, kind: 'cap' | 'brim') {
  if (kind === 'cap') {
    add(new THREE.SphereGeometry(1, 10, 3, 0, Math.PI * 2, 0, Math.PI / 2).scale(0.13, 0.092, 0.136).translate(0, 1.712, -0.006), HEAD, Mat.Acc, Opt.Hat);
    add(box(0.13, 0.014, 0.085, 0, 1.718, 0.162), HEAD, Mat.Acc, Opt.Hat);
  } else {
    add(tube([[1.722, 0.2, 0.21], [1.734, 0.19, 0.2]], 12), HEAD, Mat.Acc, Opt.Hat);
    add(tube([[1.73, 0.128, 0.134], [1.765, 0.122, 0.128]], 12, false, false), HEAD, Mat.Dark, Opt.Hat);
    add(tube([[1.763, 0.122, 0.128], [1.822, 0.108, 0.114], [1.838, 0.05, 0.052]], 12, false, true), HEAD, Mat.Acc, Opt.Hat);
  }
}

interface Style {
  /** shoulder, waist and hip half widths */
  shoulder: number;
  waist: number;
  hip: number;
  sleeve: 'long' | 'short';
  legs: 'trousers' | 'shorts' | 'bare';
  shoe: Mat;
}

/** torso, arms, hands, legs and shoes */
function addFigure(add: Add, st: Style) {
  const { shoulder: sh, waist: w, hip } = st;
  add(
    tube(
      [
        [0.99, w, 0.096],
        [1.09, w * 0.97, 0.092],
        [1.22, (w + sh) * 0.5, 0.108, 0.006],
        [1.34, sh * 0.95, 0.112, 0.008],
        [1.42, sh, 0.098],
        [1.465, sh * 0.72, 0.074],
        [1.49, 0.056, 0.054],
      ],
      12,
      false,
    ),
    BODY,
    Mat.Top,
  );
  // hips and seat
  add(tube([[0.84, hip * 0.62, 0.07], [0.9, hip, 0.108, -0.006], [0.97, hip * 0.97, 0.104], [1.02, w * 1.02, 0.099]], 12), BODY, Mat.Bottom);
  const thighMat = st.legs === 'bare' ? Mat.Skin : Mat.Bottom;
  const shinMat = st.legs === 'trousers' ? Mat.Bottom : Mat.Skin;
  for (const s of [-1, 1]) {
    const side = s > 0 ? 1 : 0;
    const x = s * 0.09;
    add(tube([[0.475, 0.056, 0.058, 0, x], [0.58, 0.062, 0.066, 0, x], [0.76, 0.076, 0.082, 0, x], [0.92, 0.082, 0.088, 0, x]], 7), LEG + side, thighMat);
    if (st.legs === 'shorts') add(tube([[0.56, 0.072, 0.076, 0, x], [0.74, 0.085, 0.09, 0, x], [0.93, 0.089, 0.094, 0, x]], 7), LEG + side, Mat.Bottom);
    add(tube([[0.09, 0.04, 0.044, 0, x], [0.2, 0.044, 0.048, -0.004, x], [0.35, 0.059, 0.065, -0.012, x], [0.48, 0.055, 0.058, 0, x], [0.515, 0.036, 0.04, 0, x]], 7), SHIN_ + side, shinMat);
    // shoe: upper and sole
    add(tube([[0.02, 0.058, 0.125, 0.042, x], [0.062, 0.056, 0.118, 0.038, x], [0.1, 0.048, 0.072, 0.008, x], [0.128, 0.042, 0.052, 0, x]], 8), SHIN_ + side, st.shoe);
    add(tube([[0, 0.059, 0.128, 0.042, x], [0.022, 0.062, 0.132, 0.042, x]], 8), SHIN_ + side, st.shoe === Mat.Sole ? Mat.Dark : Mat.Sole);

    const ax = s * (sh + 0.028);
    const sleeve = st.sleeve === 'long' ? Mat.Top : Mat.Skin;
    add(tube([[1.11, 0.04, 0.042, 0, ax + s * 0.016], [1.25, 0.047, 0.05, 0, ax + s * 0.008], [1.37, 0.056, 0.06, 0, ax], [1.43, 0.045, 0.048, 0, ax - s * 0.012]], 7), ARM + side, sleeve);
    add(ball(0.056, 7, 4, 1, 0.9, 1.05, ax - s * 0.006, 1.405, 0), ARM + side, st.sleeve === 'short' ? Mat.Top : sleeve);
    if (st.sleeve === 'short') add(tube([[1.27, 0.057, 0.06, 0, ax + s * 0.008], [1.37, 0.064, 0.067, 0, ax], [1.425, 0.056, 0.06, 0, ax - s * 0.008]], 7), ARM + side, Mat.Top);
    const fx = ax + s * 0.02;
    add(tube([[0.875, 0.028, 0.03, 0.012, fx + s * 0.006], [1.02, 0.037, 0.04, 0.004, fx], [1.12, 0.042, 0.044, 0, ax + s * 0.016], [1.145, 0.028, 0.03, 0, ax + s * 0.016]], 6), FORE + side, sleeve);
    if (st.sleeve === 'long') add(tube([[0.87, 0.033, 0.035, 0.012, fx + s * 0.006], [0.905, 0.035, 0.037, 0.01, fx + s * 0.005]], 6, false, false), FORE + side, Mat.Trim);
    // hand: palm and thumb
    const hx = fx + s * 0.008;
    add(tube([[0.775, 0.012, 0.022, 0.018, hx], [0.8, 0.018, 0.038, 0.018, hx], [0.85, 0.021, 0.036, 0.014, hx], [0.885, 0.02, 0.024, 0.012, hx]], 6), FORE + side, Mat.Skin);
    add(tube([[0.81, 0.008, 0.009, 0.064, hx - s * 0.012], [0.868, 0.014, 0.015, 0.032, hx - s * 0.006]], 6), FORE + side, Mat.Skin);
  }
  // the phone, in the right hand when they're on it
  add(box(0.018, 0.13, 0.066, sh + 0.03, 0.78, 0.04), FORE + 1, Mat.Dark, Opt.Phone);
  add(box(0.004, 0.11, 0.054, sh + 0.017, 0.78, 0.04), FORE + 1, Mat.Light, Opt.Phone);
}

function addBackpack(add: Add) {
  add(tube([[1.04, 0.1, 0.045, -0.16], [1.1, 0.13, 0.072, -0.17], [1.3, 0.125, 0.07, -0.17], [1.4, 0.08, 0.045, -0.145]], 8), BODY, Mat.Acc, Opt.Pack);
  add(box(0.15, 0.11, 0.03, 0, 1.15, -0.245), BODY, Mat.Trim, Opt.Pack);
  for (const s of [-1, 1]) add(box(0.03, 0.3, 0.012, s * 0.095, 1.29, 0.113), BODY, Mat.Dark, Opt.Pack); // straps
}
/** a bag on a strap across the chest, resting on the left hip */
function addShoulderBag(add: Add, hip: number) {
  add(tube([[0.82, 0.04, 0.1, 0, -hip - 0.075], [0.86, 0.055, 0.125, 0, -hip - 0.078], [1.02, 0.045, 0.11, 0, -hip - 0.06]], 8), BODY, Mat.Acc, Opt.Bag);
  for (const z of [0.119, -0.114]) add(new THREE.BoxGeometry(0.028, 0.52, 0.012).rotateZ(-0.52).translate(-0.045, 1.21, z), BODY, Mat.Trim, Opt.Bag);
}
function addBriefcase(add: Add, x: number) {
  add(box(0.07, 0.22, 0.3, x, 0.66, 0.015), FORE, Mat.Acc, Opt.Bag);
  add(box(0.02, 0.05, 0.1, x, 0.79, 0.015), FORE, Mat.Dark, Opt.Bag);
}

/** The five body types near the camera. */
export const BODIES: { hairs: number; extras: number; geometry: () => THREE.BufferGeometry }[] = [
  {
    // jacket over a light shirt
    hairs: Opt.Short | Opt.Curly,
    extras: Opt.Hat | Opt.Bag | Opt.Pack,
    geometry: () =>
      assemble((add) => {
        addFigure(add, { shoulder: 0.205, waist: 0.14, hip: 0.148, sleeve: 'long', legs: 'trousers', shoe: Mat.Shoe });
        // jacket hem, open collar with the shirt showing
        add(tube([[0.9, 0.16, 0.118], [1.03, 0.146, 0.104]], 12, false, false), BODY, Mat.Top);
        add(tube([[1.25, 0.012, 0.008, 0.117], [1.36, 0.042, 0.01, 0.118], [1.45, 0.056, 0.012, 0.086]], 6), BODY, Mat.Light);
        for (const s of [-1, 1]) add(new THREE.BoxGeometry(0.03, 0.15, 0.012).rotateZ(-s * 0.3).translate(s * 0.052, 1.385, 0.114), BODY, Mat.Trim); // lapels
        add(box(0.014, 0.014, 0.012, 0.01, 1.14, 0.098), BODY, Mat.Dark);
        addHead(add, Opt.Short | Opt.Curly);
        addHat(add, 'cap');
        addBriefcase(add, -0.262);
        addBackpack(add);
      }),
  },
  {
    // long belted coat
    hairs: Opt.Short | Opt.Long | Opt.Bun,
    extras: Opt.Hat | Opt.Bag | Opt.Extra,
    geometry: () =>
      assemble((add) => {
        addFigure(add, { shoulder: 0.198, waist: 0.14, hip: 0.15, sleeve: 'long', legs: 'trousers', shoe: Mat.Shoe });
        add(tube([[0.52, 0.215, 0.16], [0.75, 0.2, 0.146], [0.92, 0.18, 0.132], [1.04, 0.148, 0.108]], 12, false, false), TAIL, Mat.Top);
        add(tube([[1.015, 0.156, 0.114], [1.07, 0.152, 0.11]], 10, false, false), BODY, Mat.Trim); // belt
        for (let i = 0; i < 3; i++) add(box(0.02, 0.02, 0.012, 0.028, 1.14 + i * 0.09, 0.113 + (i ? 0.01 : 0)), BODY, Mat.Dark); // buttons
        // scarf
        add(tube([[1.44, 0.088, 0.086, 0.008], [1.5, 0.064, 0.064, 0.004], [1.52, 0.05, 0.05]], 10, false, false), BODY, Mat.Acc, Opt.Extra);
        add(box(0.06, 0.24, 0.02, 0.045, 1.32, 0.122), BODY, Mat.Acc, Opt.Extra);
        addHead(add, Opt.Short | Opt.Long | Opt.Bun);
        addHat(add, 'brim');
        addShoulderBag(add, 0.17);
      }),
  },
  {
    // dress
    hairs: Opt.Long | Opt.Pony | Opt.Bun,
    extras: Opt.Hat | Opt.Bag,
    geometry: () =>
      assemble((add) => {
        addFigure(add, { shoulder: 0.172, waist: 0.112, hip: 0.146, sleeve: 'short', legs: 'bare', shoe: Mat.Acc });
        add(tube([[0.54, 0.245, 0.2], [0.72, 0.215, 0.168], [0.9, 0.18, 0.134], [0.97, 0.152, 0.118], [1.02, 0.12, 0.104]], 12, false, false), TAIL, Mat.Top);
        add(tube([[0.985, 0.122, 0.104], [1.035, 0.122, 0.102]], 10, false, false), BODY, Mat.Light); // sash
        add(tube([[1.385, 0.012, 0.006, 0.108], [1.43, 0.04, 0.01, 0.1], [1.47, 0.052, 0.014, 0.072]], 6), BODY, Mat.Skin); // neckline
        addHead(add, Opt.Long | Opt.Pony | Opt.Bun);
        addHat(add, 'brim');
        addShoulderBag(add, 0.2);
      }),
  },
  {
    // sweater and slim trousers
    hairs: Opt.Pony | Opt.Long | Opt.Curly | Opt.Bun,
    extras: Opt.Pack | Opt.Bag | Opt.Extra,
    geometry: () =>
      assemble((add) => {
        addFigure(add, { shoulder: 0.176, waist: 0.12, hip: 0.146, sleeve: 'long', legs: 'trousers', shoe: Mat.Sole });
        add(tube([[0.975, 0.14, 0.114], [1.04, 0.128, 0.103]], 10, false, false), BODY, Mat.Trim); // ribbed hem
        add(tube([[1.46, 0.068, 0.066], [1.515, 0.05, 0.05]], 10, false, false), BODY, Mat.Trim); // collar
        add(tube([[1.215, 0.153, 0.111, 0.006], [1.27, 0.164, 0.115, 0.007]], 10, false, false), BODY, Mat.Light, Opt.Extra); // chest stripe
        addHead(add, Opt.Pony | Opt.Long | Opt.Curly | Opt.Bun);
        addShoulderBag(add, 0.17);
        addBackpack(add);
      }),
  },
  {
    // t-shirt and shorts
    hairs: Opt.Short | Opt.Curly | Opt.Pony,
    extras: Opt.Hat | Opt.Pack | Opt.Extra,
    geometry: () =>
      assemble((add) => {
        addFigure(add, { shoulder: 0.198, waist: 0.132, hip: 0.146, sleeve: 'short', legs: 'shorts', shoe: Mat.Sole });
        add(tube([[0.955, 0.156, 0.114], [1.05, 0.14, 0.102]], 12, false, false), BODY, Mat.Top);
        add(box(0.13, 0.09, 0.012, 0, 1.28, 0.117), BODY, Mat.Light); // a plain printed patch
        for (const s of [-1, 1]) add(tube([[0.1, 0.047, 0.05, 0, s * 0.09], [0.17, 0.05, 0.053, 0, s * 0.09]], 7, false, false), SHIN_ + (s > 0 ? 1 : 0), Mat.Light); // socks
        addHead(add, Opt.Short | Opt.Curly | Opt.Pony);
        addHat(add, 'cap');
        addBackpack(add);
        // headphones
        for (const s of [-1, 1]) add(ball(0.04, 6, 4, 0.6, 1.1, 1, s * 0.122, 1.635, -0.004), HEAD, Mat.Dark, Opt.Extra);
        add(new THREE.TorusGeometry(0.128, 0.012, 3, 8, Math.PI).translate(0, 1.66, -0.004), HEAD, Mat.Dark, Opt.Extra);
      }),
  },
];

/** Everyone further away: a few boxes with the same colours and movement. */
export function farGeometry() {
  return assemble((add) => {
    const limb = (rt: number, rb: number, y0: number, y1: number, x: number) =>
      tube([[y0, rb, rb, 0, x], [y1, rt, rt, 0, x]], 4, true, false);
    for (const s of [-1, 1]) {
      const side = s > 0 ? 1 : 0;
      add(limb(0.095, 0.072, 0.48, 0.94, s * 0.095), LEG + side, Mat.Bottom);
      add(limb(0.072, 0.064, 0, 0.5, s * 0.095), SHIN_ + side, Mat.Bottom, Opt.Trousers);
      add(limb(0.064, 0.052, 0, 0.5, s * 0.095), SHIN_ + side, Mat.Skin, Opt.Bare);
      add(limb(0.07, 0.055, 1.12, 1.44, s * 0.235), ARM + side, Mat.Top);
      add(limb(0.052, 0.04, 0.8, 1.13, s * 0.25), FORE + side, Mat.Skin);
    }
    add(tube([[0.9, 0.17, 0.11], [1.1, 0.15, 0.1], [1.4, 0.23, 0.13], [1.5, 0.08, 0.07]], 6), BODY, Mat.Top);
    add(tube([[0.54, 0.23, 0.18], [1.03, 0.15, 0.11]], 6, false, false), TAIL, Mat.Top, Opt.Skirt);
    add(ball(0.112, 6, 4, 1, 1.1, 1, 0, 1.64, 0), HEAD, Mat.Skin);
    add(new THREE.SphereGeometry(0.13, 6, 3, 0, Math.PI * 2, 0, Math.PI * 0.55).translate(0, 1.67, -0.02), HEAD, Mat.Hair, Opt.Short);
    add(box(0.26, 0.34, 0.13, 0, 1.22, -0.17), BODY, Mat.Acc, Opt.Pack);
  });
}

const POSE_DECL = /* glsl */ `
attribute vec3 aInfo;
attribute vec4 aAnim;
attribute vec4 aAcc;
uniform float uPTime;
vec3 pRotX(vec3 v, float a) { float c = cos(a); float s = sin(a); return vec3(v.x, c * v.y - s * v.z, s * v.y + c * v.z); }
vec3 pRotY(vec3 v, float a) { float c = cos(a); float s = sin(a); return vec3(c * v.x + s * v.z, v.y, c * v.z - s * v.x); }
vec3 pRotZ(vec3 v, float a) { float c = cos(a); float s = sin(a); return vec3(c * v.x - s * v.y, s * v.x + c * v.y, v.z); }
`;

/**
 * Poses one vertex p (with normal n). Angles about X: positive swings a hanging limb
 * backward; about Z: positive swings it toward +X.
 */
const POSE = /* glsl */ `
{
  float part = aInfo.x;
  int type = int(part / 4.0 + 0.01);
  float lower = mod(floor(part / 2.0), 2.0);
  float right = mod(part, 2.0);
  float sx = right * 2.0 - 1.0;
  float phase = aAnim.x;
  float amp = aAnim.y;
  float kind = floor(aAnim.z + 0.5);
  float w = aAnim.w;
  float run = smoothstep(0.55, 0.8, amp);
  float t = uPTime + phase;
  // the leg on this side
  float leg = phase + right * 3.14159;
  float swing = amp * sin(leg);
  if (type == 1) {
    if (lower > 0.5) {
      // the knee folds as the leg comes through, and gives a little on landing
      float knee = amp * (max(0.0, -cos(leg)) * (1.5 + run * 0.7) + 0.12 * max(0.0, sin(leg)));
      p = vec3(p.x, 0.5, 0.0) + pRotX(p - vec3(p.x, 0.5, 0.0), knee);
      n = pRotX(n, knee);
    }
    p = vec3(p.x, 0.92, 0.0) + pRotX(p - vec3(p.x, 0.92, 0.0), swing);
    n = pRotX(n, swing);
  }
  if (type == 4) {
    // coats and skirts follow the legs, more toward the hem
    float both = mix(sin(phase), sin(phase + 3.14159), smoothstep(-0.12, 0.12, p.x)) * amp;
    p = vec3(p.x, 0.98, 0.0) + pRotX(p - vec3(p.x, 0.98, 0.0), both * 0.75 * clamp((0.98 - p.y) / 0.35, 0.0, 1.0));
  }
  if (type == 2) {
    float out1 = 0.04 * sx; // arms hang just clear of the body
    float fwd = -0.8 * swing + 0.02 * sin(t * 1.3);
    float bend = -(0.16 + amp * 0.45 + run * 0.9 + max(0.0, -sin(leg)) * -amp * 0.3);
    float bendZ = 0.0;
    float f = fwd; float o = out1; float b = bend;
    if (kind == 1.0) { // phone
      if (right > 0.5) { f = -0.35; b = -1.55; o = -0.08; } else { f = 0.0; b = -0.15; }
    } else if (kind == 3.0) { // running for it, hands in the air
      f = -2.55 + 0.35 * sin(t * 2.0 + right * 3.0);
      o = sx * (0.35 + 0.15 * sin(t * 3.0));
      b = -0.55 - 0.3 * sin(t * 4.0 + right * 2.0);
    } else if (kind == 4.0 && right > 0.5) { // waving
      f = -0.25; o = 2.3; b = -0.15; bendZ = 0.45 + 0.5 * sin(uPTime * 8.0 + phase);
    } else if (kind == 5.0 && right > 0.5) { // pointing up at him
      f = -2.05 + 0.04 * sin(t * 2.0); o = -0.12; b = -0.08;
    } else if (kind == 6.0) { // thrown: flailing
      f = -1.4 + 1.2 * sin(phase + right * 2.0);
      o = sx * (1.2 + 0.6 * cos(phase * 0.7));
      b = -0.6;
    } else if (kind == 7.0) { // filming him
      f = right > 0.5 ? -1.2 : -1.05; o = -sx * 0.2; b = -1.05;
    }
    f = mix(fwd, f, w); o = mix(out1, o, w); b = mix(bend, b, w); bendZ *= w;
    if (lower > 0.5) {
      vec3 el = vec3(sx * abs(p.x), 1.125, 0.0);
      el.x = p.x;
      p = el + pRotZ(pRotX(p - el, b), bendZ);
      n = pRotZ(pRotX(n, b), bendZ);
    }
    vec3 sh = vec3(sx * 0.2, 1.4, 0.0);
    p = sh + pRotZ(pRotX(p - sh, f), o);
    n = pRotZ(pRotX(n, f), o);
  }
  if (type == 3) {
    float yaw = 0.06 * sin(t * 0.7);
    float nod = 0.0;
    if (kind == 1.0) nod = 0.42 * w;
    else if (kind == 2.0) yaw += w * 0.95 * sin(uPTime * 0.9 + phase);
    else if (kind == 3.0) yaw += w * 0.8 * max(0.0, sin(uPTime * 2.3 + phase));
    else if (kind >= 4.0 && kind != 6.0) nod = -0.28 * w; // looking up at him
    vec3 neck = vec3(0.0, 1.5, 0.0);
    p = neck + pRotY(pRotX(p - neck, nod), yaw);
    n = pRotY(pRotX(n, nod), yaw);
  }
  // the upper body leans into a walk or a run
  if (type != 1 && type != 4 && p.y > 0.9) {
    float lean = amp * 0.05 + run * 0.14;
    vec3 hips = vec3(0.0, 0.95, 0.0);
    p = hips + pRotX(p - hips, lean);
    n = pRotX(n, lean);
  }
  // parts this person hasn't got collapse to nothing
  if (aInfo.z > 0.5 && mod(floor(aAcc.w / aInfo.z), 2.0) < 0.5) p = vec3(0.0);
}
`;

const pTime = { value: 0 };

function poseVertices(shader: Parameters<THREE.Material['onBeforeCompile']>[0], colours: boolean) {
  shader.uniforms.uPTime = pTime;
  let v = shader.vertexShader.replace(
    '#include <common>',
    `#include <common>
    ${POSE_DECL}
    ${colours ? 'attribute vec3 aShirt;\nattribute vec3 aPants;\nattribute vec3 aSkin;\nattribute vec3 aHair;\nvarying vec3 vPCol;' : ''}`,
  );
  if (colours) {
    v = v.replace(
      '#include <beginnormal_vertex>',
      `#include <beginnormal_vertex>
      vec3 pPos = vec3(position);
      {
        vec3 p = pPos; vec3 n = objectNormal;
        ${POSE}
        pPos = p; objectNormal = n;
      }
      float m = floor(aInfo.y + 0.5);
      vPCol = m == 0.0 ? aShirt : m == 1.0 ? aPants : m == 2.0 ? aSkin : m == 3.0 ? aHair : m == 4.0 ? vec3(0.035, 0.028, 0.026)
        : m == 5.0 ? aAcc.rgb : m == 6.0 ? vec3(0.78, 0.74, 0.68) : m == 7.0 ? vec3(0.018, 0.012, 0.02)
        : m == 8.0 ? aSkin * vec3(0.72, 0.38, 0.38) : m == 9.0 ? aShirt * 0.55 : vec3(0.62, 0.6, 0.58);`,
    ).replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed = pPos;');
  } else {
    v = v.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      {
        vec3 p = transformed; vec3 n = vec3(0.0, 1.0, 0.0);
        ${POSE}
        transformed = p;
      }`,
    );
  }
  shader.vertexShader = v;
}

function crowdMaterials() {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82 });
  mat.onBeforeCompile = (shader) => {
    poseVertices(shader, true);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPCol;')
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= vPCol;');
  };
  mat.customProgramCacheKey = () => 'crowd';
  // the shadow has to walk too
  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  depth.onBeforeCompile = (shader) => poseVertices(shader, false);
  depth.customProgramCacheKey = () => 'crowd-depth';
  return { mat, depth };
}

/** closer than this a person gets a full body */
const NEAR = 42;
const MAX_NEAR = 60;
const ACCENTS = [0x7a2e2a, 0x23405f, 0x3f4a2e, 0xc9a24a, 0x2b2b30, 0x8b6a4a, 0xd8d0c0, 0x5a3a6a, 0x1f5f66];

/** How one person looks: fixed for them, picked from their number. */
export function lookOf(i: number) {
  const r = (salt: number) => rnd(i, salt, 17);
  const body = Math.floor(r(1) * BODIES.length);
  const b = BODIES[body];
  const hairs = [Opt.Short, Opt.Long, Opt.Pony, Opt.Bun, Opt.Curly].filter((h) => b.hairs & h);
  let hair = hairs[Math.floor(r(2) * hairs.length)];
  const hat = b.extras & Opt.Hat && r(3) < 0.3;
  if (hat && (hair === Opt.Bun || hair === Opt.Curly)) hair = hairs[0]; // nothing pokes through a hat
  let show = hair as number;
  if (hat) show |= Opt.Hat;
  if (b.extras & Opt.Pack && r(4) < 0.3) show |= Opt.Pack;
  else if (b.extras & Opt.Bag && r(5) < 0.45) show |= Opt.Bag;
  if (b.extras & Opt.Extra && r(6) < 0.4) show |= Opt.Extra;
  // the far figure: skirt or coat, bare or covered shins, hair, backpack
  const far = Opt.Short | (show & Opt.Pack) | (body === 1 || body === 2 ? Opt.Skirt : 0) | (body === 2 || body === 4 ? Opt.Bare : Opt.Trousers);
  return {
    body,
    show,
    far,
    height: 0.93 + r(7) * 0.12,
    width: 0.9 + r(8) * 0.22,
    acc: new THREE.Color(ACCENTS[Math.floor(r(9) * ACCENTS.length)]),
    /** what they tend to do when standing about, and when he's there to look at */
    idle: [Pose.Phone, Pose.Look, Pose.None][Math.floor(r(10) * 3)],
    watch: [Pose.Wave, Pose.Point, Pose.Film, Pose.None][Math.floor(r(11) * 4)],
    panics: r(12) < 0.55,
    pose: Pose.None as Pose,
    weight: 0,
  };
}

type Looks = ReturnType<typeof lookOf>;

interface Batch {
  mesh: THREE.InstancedMesh;
  attrs: THREE.InstancedBufferAttribute[];
  count: number;
}

/** Draws the painterly people: five near body types and one far one. */
class Crowd {
  readonly batches: Batch[];
  private mats = crowdMaterials();

  constructor(scene: THREE.Scene) {
    this.batches = [...BODIES.map((b) => this.batch(scene, b.geometry(), MAX_NEAR, true)), this.batch(scene, farGeometry(), MAX_DRAWN, false)];
  }

  private batch(scene: THREE.Scene, geo: THREE.BufferGeometry, max: number, near: boolean): Batch {
    const attrs = (
      [
        ['aShirt', 3],
        ['aPants', 3],
        ['aSkin', 3],
        ['aHair', 3],
        ['aAcc', 4],
        ['aAnim', 4],
      ] as const
    ).map(([name, size]) => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(max * size), size);
      a.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute(name, a);
      return a;
    });
    const mesh = new THREE.InstancedMesh(geo, this.mats.mat, max);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.castShadow = near;
    mesh.receiveShadow = true;
    mesh.customDepthMaterial = this.mats.depth;
    scene.add(mesh);
    return { mesh, attrs, count: 0 };
  }

  begin(dt: number) {
    pTime.value = (pTime.value + dt) % 3600;
    for (const b of this.batches) b.count = 0;
  }

  add(p: Person, look: Looks, m: THREE.Matrix4, dist2: number, amp: number) {
    let b = dist2 < NEAR * NEAR ? this.batches[look.body] : this.batches[BODIES.length];
    if (b.count >= b.mesh.instanceMatrix.count) b = this.batches[BODIES.length];
    const i = b.count++;
    const far = b === this.batches[BODIES.length];
    b.mesh.setMatrixAt(i, m);
    const [shirt, pants, skin, hair, acc, anim] = b.attrs;
    p.shirt.toArray(shirt.array, i * 3);
    p.pants.toArray(pants.array, i * 3);
    p.skin.toArray(skin.array, i * 3);
    p.hair.toArray(hair.array, i * 3);
    look.acc.toArray(acc.array, i * 4);
    const phone = look.weight > 0.4 && (look.pose === Pose.Phone || look.pose === Pose.Film) ? Opt.Phone : 0;
    acc.array[i * 4 + 3] = (far ? look.far : look.show) | phone;
    anim.setXYZW(i, p.phase, amp, look.pose, look.weight);
  }

  end() {
    for (const b of this.batches) {
      b.mesh.count = b.count;
      b.mesh.visible = b.count > 0;
      if (!b.count) continue;
      b.mesh.instanceMatrix.needsUpdate = true;
      for (const a of b.attrs) a.needsUpdate = true;
    }
  }
}

export class Pedestrians {
  readonly people: Person[] = [];
  /** the realistic look's one mesh */
  readonly mesh!: THREE.InstancedMesh;
  /** the painterly look's bodies, and how each person looks */
  readonly crowd: Crowd | null = null;
  readonly looks: Looks[] = [];
  private rects: Rect[];
  private grid = new Map<string, number>();
  private pitch: number;
  private attrs: Record<'aShirt' | 'aPants' | 'aSkin' | 'aHair' | 'aAnim', THREE.InstancedBufferAttribute>;
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private q2 = new THREE.Quaternion();
  private v = new THREE.Vector3();
  private sc = new THREE.Vector3();
  private axis = new THREE.Vector3();
  private offset = new THREE.Matrix4().makeTranslation(0, -COM, 0);
  private tick = 0;

  /** someone got knocked over by the hero (speed of the hit) */
  onKnock: (speed: number, at: THREE.Vector3) => void = () => {};

  constructor(
    scene: THREE.Scene,
    layout: CityLayout,
    private surfaceHeight: (x: number, z: number) => number,
    perBlock = 7,
    private world?: World,
  ) {
    const cfg = CONFIG.city;
    this.pitch = cfg.blockSize + cfg.streetWidth;
    this.rects = layout.blocks;
    const parks = new Set(layout.parks);
    this.rects.forEach((b, i) => this.grid.set(this.key(b.minX, b.minZ), i));

    const pick = <T>(a: T[]) => a[Math.floor(Math.random() * a.length)];
    this.rects.forEach((b, block) => {
      const n = parks.has(b) ? Math.ceil(perBlock * 0.6) : perBlock;
      for (let k = 0; k < n; k++) {
        const inset = 1.3 + Math.random() * 1.3;
        const p: Person = {
          block,
          s: Math.random() * this.perimeter(block, inset),
          dir: Math.random() < 0.5 ? 1 : -1,
          inset,
          speed: 1.1 + Math.random() * 0.55,
          state: Math.random() < 0.15 ? S.Idle : S.Walk,
          timer: Math.random() * 6,
          x: 0,
          y: 0,
          z: 0,
          yaw: 0,
          phase: Math.random() * 6.28,
          scale: 0.92 + Math.random() * 0.16,
          fx: 0,
          fz: 0,
          tx: 0,
          tz: 0,
          t: 0,
          body: null,
          flee: 0,
          shirt: new THREE.Color(pick(SHIRTS)).multiplyScalar(0.8 + Math.random() * 0.4),
          pants: new THREE.Color(pick(PANTS)),
          skin: new THREE.Color(pick(SKIN)),
          hair: new THREE.Color(pick(HAIR)),
        };
        if (Math.random() < 0.12) p.hair.copy(p.skin); // shaved heads
        this.place(p);
        p.yaw = this.headingYaw(p);
        this.people.push(p);
      }
    });

    if (PAINTERLY) {
      this.crowd = new Crowd(scene);
      for (let i = 0; i < this.people.length; i++) this.looks.push(lookOf(i));
      this.attrs = {} as Pedestrians['attrs'];
      return;
    }

    const geo = bodyGeometry();
    const mk = (size: number) => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(MAX_DRAWN * size), size);
      a.setUsage(THREE.DynamicDrawUsage);
      return a;
    };
    this.attrs = { aShirt: mk(3), aPants: mk(3), aSkin: mk(3), aHair: mk(3), aAnim: mk(2) };
    for (const [k, a] of Object.entries(this.attrs)) geo.setAttribute(k, a);
    this.mesh = new THREE.InstancedMesh(geo, bodyMaterial(), MAX_DRAWN);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    scene.add(this.mesh);
  }

  private key(minX: number, minZ: number) {
    return `${Math.round(minX / this.pitch)},${Math.round(minZ / this.pitch)}`;
  }

  private perimeter(block: number, inset: number) {
    const b = this.rects[block];
    return 2 * (b.maxX - b.minX - 2 * inset + (b.maxZ - b.minZ - 2 * inset));
  }

  /** point on the loop around `block` at distance s (corner (minX, minZ) = 0, then +x, +z, -x, -z) */
  private loopPoint(block: number, inset: number, s: number, out: { x: number; z: number }) {
    const b = this.rects[block];
    const x0 = b.minX + inset;
    const z0 = b.minZ + inset;
    const w = b.maxX - b.minX - 2 * inset;
    const d = b.maxZ - b.minZ - 2 * inset;
    const P = 2 * (w + d);
    s = ((s % P) + P) % P;
    if (s < w) {
      out.x = x0 + s;
      out.z = z0;
    } else if (s < w + d) {
      out.x = x0 + w;
      out.z = z0 + s - w;
    } else if (s < 2 * w + d) {
      out.x = x0 + w - (s - w - d);
      out.z = z0 + d;
    } else {
      out.x = x0;
      out.z = z0 + d - (s - 2 * w - d);
    }
  }

  private place(p: Person) {
    this.loopPoint(p.block, p.inset, p.s, p);
    p.y = this.surfaceHeight(p.x, p.z);
  }

  private tmp = { x: 0, z: 0 };
  private headingYaw(p: Person) {
    this.loopPoint(p.block, p.inset, p.s + p.dir * 0.3, this.tmp);
    return Math.atan2(this.tmp.x - p.x, this.tmp.z - p.z);
  }

  /** distance along the loop to the next corner, the way this person is walking */
  private toCorner(p: Person) {
    const b = this.rects[p.block];
    const w = b.maxX - b.minX - 2 * p.inset;
    const d = b.maxZ - b.minZ - 2 * p.inset;
    const P = 2 * (w + d);
    const s = ((p.s % P) + P) % P;
    const corners = [0, w, w + d, 2 * w + d, P];
    if (p.dir > 0) {
      for (const c of corners) if (c > s + 1e-6) return c - s;
    } else {
      for (let i = corners.length - 1; i >= 0; i--) if (corners[i] < s - 1e-6) return s - corners[i];
    }
    return Infinity;
  }

  /**
   * Make everyone within `radius` run from `center`; those within `knock` are thrown
   * by the blast (harder the closer they are).
   */
  scare(center: THREE.Vector3, radius: number, knock = 0) {
    for (const p of this.people) {
      const dx = p.x - center.x;
      const dz = p.z - center.z;
      const dy = p.y + COM - center.y;
      const d2 = dx * dx + dz * dz + dy * dy * 0.3;
      if (d2 > radius * radius) continue;
      if (knock > 0 && d2 < knock * knock && !p.body) {
        const d = Math.sqrt(d2) || 1;
        const k = 1 - d / knock;
        const push = 3 + k * 9;
        this.v.set(dx / d, 0, dz / d).multiplyScalar(push);
        this.v.y = 1.5 + k * 5;
        this.knockDown(p, this.v);
        continue;
      }
      this.startFlee(p, center);
    }
  }

  private startFlee(p: Person, from: { x: number; z: number }) {
    if (p.body) {
      p.flee = Math.max(p.flee, 1);
      return;
    }
    p.flee = 6 + Math.random() * 5;
    if (p.state === S.Cross) return; // keep going across the street
    // run whichever way round the block takes you away
    this.loopPoint(p.block, p.inset, p.s + 1, this.tmp);
    const away = (this.tmp.x - p.x) * (p.x - from.x) + (this.tmp.z - p.z) * (p.z - from.z);
    p.dir = away >= 0 ? 1 : -1;
    p.state = S.Flee;
  }

  /** Thrown with velocity `vel`: becomes a tumbling body until they get up again. */
  private knockDown(p: Person, vel: THREE.Vector3) {
    p.state = S.Down;
    p.flee = 8;
    const sp = vel.length();
    // the push catches the body above its centre of mass: it pitches over that way
    const spin = new THREE.Vector3(vel.z, 0, -vel.x).normalize().multiplyScalar(2 + sp * 0.35);
    spin.x += (Math.random() - 0.5) * sp * 0.2;
    spin.y += (Math.random() - 0.5) * sp * 0.3;
    spin.z += (Math.random() - 0.5) * sp * 0.2;
    p.body = {
      pos: new THREE.Vector3(p.x, p.y + COM, p.z),
      vel: vel.clone(),
      rot: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.yaw),
      spin,
      still: 0,
      getUp: 0,
      lieRot: new THREE.Quaternion(),
      liePos: new THREE.Vector3(),
      airborne: true,
    };
  }

  private axisV = new THREE.Vector3();
  private nrm = new THREE.Vector3();
  /** Rigid-body step for a thrown person; returns true when they're back on their feet. */
  private stepBody(p: Person, b: Body, dt: number) {
    if (b.getUp > 0 || b.still > 2.2 + (p.scale - 0.92) * 10) {
      // get up: from lying to standing, facing the way the body lay
      if (b.getUp === 0) {
        b.lieRot.copy(b.rot);
        b.liePos.copy(b.pos);
        const ax = this.axisV.set(0, 1, 0).applyQuaternion(b.rot);
        p.yaw = Math.atan2(-ax.x, -ax.z);
      }
      b.getUp = Math.min(1, b.getUp + dt / 1.1);
      const e = b.getUp * b.getUp * (3 - 2 * b.getUp);
      this.q2.setFromAxisAngle(this.axis.set(0, 1, 0), p.yaw);
      b.rot.slerpQuaternions(b.lieRot, this.q2, e);
      const gy = this.surfaceHeight(b.liePos.x, b.liePos.z);
      b.pos.set(b.liePos.x, b.liePos.y + (gy + COM - b.liePos.y) * e, b.liePos.z);
      return b.getUp >= 1;
    }
    const g = CONFIG.gravity;
    b.vel.y -= g * dt;
    b.vel.multiplyScalar(Math.exp(-dt * 0.05 * b.vel.length())); // air drag on a person
    b.pos.addScaledVector(b.vel, dt);
    const w = b.spin.length();
    if (w > 1e-4) {
      this.q.setFromAxisAngle(this.axisV.copy(b.spin).divideScalar(w), w * dt);
      b.rot.premultiply(this.q);
    }
    // walls: bounce off buildings (hit by the hero hard enough, people hit walls)
    let support = false;
    if (this.world && this.world.resolveSphere(b.pos, RAD + 0.1, this.nrm)) {
      const vn = b.vel.dot(this.nrm);
      if (this.nrm.y > 0.5) {
        support = true; // lying on something (a curb edge, a step)
        if (vn < 0) b.vel.addScaledVector(this.nrm, vn < -4 ? -vn * 1.25 : -vn);
      } else {
        if (vn < 0) b.vel.addScaledVector(this.nrm, -vn * 1.3); // bounced off a wall
        b.spin.multiplyScalar(0.7);
      }
    }
    // the ground: the lowest end of the body capsule
    const ax = this.axisV.set(0, 1, 0).applyQuaternion(b.rot);
    const reach = Math.abs(ax.y) * HALF + RAD;
    const gy = this.surfaceHeight(b.pos.x, b.pos.z);
    if (b.pos.y - reach < gy) {
      support = true;
      b.pos.y = gy + reach;
      if (b.vel.y < 0) b.vel.y = b.vel.y < -4 ? -b.vel.y * 0.25 : 0;
    }
    b.airborne = !support && b.pos.y - reach > gy + 0.02;
    if (support) {
      // friction: slide to a stop
      const f = Math.exp(-dt * 5);
      b.vel.x *= f;
      b.vel.z *= f;
      // gravity topples the body onto the ground: turn its axis toward horizontal
      const tilt = Math.abs(ax.y);
      if (tilt > 0.02) {
        this.v.set(ax.x, 0, ax.z);
        if (this.v.lengthSq() < 1e-6) this.v.set(Math.sin(p.yaw), 0, Math.cos(p.yaw));
        this.v.normalize();
        // (whichever end is up, it keeps falling the way it leans)
        const torqueAxis = this.nrm.crossVectors(ax, this.v).normalize();
        b.spin.addScaledVector(torqueAxis, dt * 14 * tilt);
      }
      b.spin.multiplyScalar(Math.exp(-dt * 4));
    }
    const moving = b.vel.lengthSq() + b.spin.lengthSq() * 0.2;
    if (!b.airborne && moving < 0.5 && Math.abs(ax.y) < 0.25) b.still += dt;
    p.x = b.pos.x;
    p.z = b.pos.z;
    p.y = this.surfaceHeight(p.x, p.z);
    return false;
  }

  /** After getting up off the street: head back to the nearest sidewalk. */
  private returnToSidewalk(p: Person) {
    let best = 0;
    let bestD = Infinity;
    this.rects.forEach((r, i) => {
      const dx = Math.max(r.minX - p.x, 0, p.x - r.maxX);
      const dz = Math.max(r.minZ - p.z, 0, p.z - r.maxZ);
      const d = dx * dx + dz * dz;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    const r = this.rects[best];
    const x0 = r.minX + p.inset;
    const x1 = r.maxX - p.inset;
    const z0 = r.minZ + p.inset;
    const z1 = r.maxZ - p.inset;
    let tx = Math.min(x1, Math.max(x0, p.x));
    let tz = Math.min(z1, Math.max(z0, p.z));
    if (tx > x0 && tx < x1 && tz > z0 && tz < z1) {
      // inside the loop (on the grass of a park): out to the nearest side
      const opts = [tx - x0, x1 - tx, tz - z0, z1 - tz];
      const m = Math.min(...opts);
      if (m === opts[0]) tx = x0;
      else if (m === opts[1]) tx = x1;
      else if (m === opts[2]) tz = z0;
      else tz = z1;
    }
    p.block = best;
    p.fx = p.x;
    p.fz = p.z;
    p.tx = tx;
    p.tz = tz;
    p.t = 0;
    p.state = S.Cross;
    if (Math.hypot(tx - p.x, tz - p.z) < 0.05) this.endCrossing(p);
  }

  update(dt: number, hero: THREE.Vector3, heroVel: THREE.Vector3, camPos: THREE.Vector3) {
    const heroSpeed = heroVel.length();
    const hx = heroVel.x;
    const hz = heroVel.z;
    let drawn = 0;
    const range2 = DRAW_RANGE * DRAW_RANGE;
    const outer = dt;
    this.tick = (this.tick + 1) % 4;
    this.crowd?.begin(outer);
    for (let pi = 0; pi < this.people.length; pi++) {
      const p = this.people[pi];
      // people far from the camera (and the hero) aren't drawn: step them every 4th frame
      let dt = outer;
      const fx = p.x - camPos.x;
      const fz = p.z - camPos.z;
      const hx2 = p.x - hero.x;
      const hz2 = p.z - hero.z;
      if (p.state !== S.Down && fx * fx + fz * fz > 300 * 300 && hx2 * hx2 + hz2 * hz2 > 300 * 300) {
        if ((pi & 3) !== this.tick) continue;
        dt = outer * 4;
      }
      // --- the hero
      const dx = p.x - hero.x;
      const dz = p.z - hero.z;
      const dh2 = dx * dx + dz * dz;
      const above = hero.y - p.y;
      if (p.state !== S.Down && dh2 < 0.8 * 0.8 && above > -1.6 && above < 1.7 && heroSpeed > 4) {
        // bowled over, thrown the way he was going
        // momentum: a 200 kg armoured suit into an 75 kg person; up and away
        const k = Math.min(1, 28 / heroSpeed);
        this.v.set(hx * 0.7 * k, 0, hz * 0.7 * k);
        this.v.y = Math.min(9, 1.5 + heroSpeed * 0.12) + Math.max(0, heroVel.y * 0.3);
        this.knockDown(p, this.v);
        this.v.set(p.x, p.y + 1, p.z);
        this.onKnock(heroSpeed, this.v);
      } else if (p.state !== S.Down && p.state !== S.Flee && dh2 < 14 * 14 && above < 10 && heroSpeed > 22) {
        this.startFlee(p, hero); // something just screamed past
      } else if ((p.state === S.Walk || p.state === S.Idle) && dh2 < 16 * 16 && above < 14 && heroSpeed < 4 && Math.random() < dt * 2) {
        p.state = S.Watch; // stop and look at him
        p.timer = 3 + Math.random() * 4;
      }

      // --- move
      let amp = 0;
      let targetYaw = p.yaw;
      switch (p.state) {
        case S.Walk:
        case S.Flee: {
          const run = p.state === S.Flee;
          const sp = run ? p.speed * 3.6 : p.speed;
          const step = sp * dt;
          const toCorner = this.toCorner(p);
          // arriving at a corner: sometimes cross the street to the next block
          if (step >= toCorner && Math.random() < (run ? 0.5 : 0.3)) {
            p.s += p.dir * toCorner;
            this.place(p);
            if (this.startCrossing(p)) break;
          }
          p.s += p.dir * step;
          this.place(p);
          targetYaw = this.headingYaw(p);
          p.phase += dt * sp * (run ? 3.0 : 4.4);
          amp = run ? 0.85 : 0.42;
          if (run) {
            p.flee -= dt;
            if (p.flee <= 0) p.state = S.Walk;
          } else {
            p.timer -= dt;
            if (p.timer <= 0) {
              p.timer = 4 + Math.random() * 14;
              if (Math.random() < 0.25) {
                p.state = S.Idle;
                p.timer = 1.5 + Math.random() * 4;
              }
            }
          }
          break;
        }
        case S.Idle:
          p.timer -= dt;
          if (p.timer <= 0) {
            p.state = S.Walk;
            p.timer = 4 + Math.random() * 10;
            if (Math.random() < 0.3) p.dir = -p.dir;
          }
          targetYaw = this.headingYaw(p);
          break;
        case S.Watch:
          p.timer -= dt;
          targetYaw = Math.atan2(hero.x - p.x, hero.z - p.z);
          if (p.timer <= 0 || dh2 > 30 * 30) p.state = S.Walk;
          break;
        case S.Cross: {
          const len = Math.hypot(p.tx - p.fx, p.tz - p.fz);
          const sp = p.flee > 0 ? p.speed * 3.6 : p.speed * 1.1;
          p.t += (sp * dt) / len;
          const t = Math.min(1, p.t);
          p.x = p.fx + (p.tx - p.fx) * t;
          p.z = p.fz + (p.tz - p.fz) * t;
          p.y = this.surfaceHeight(p.x, p.z);
          targetYaw = Math.atan2(p.tx - p.fx, p.tz - p.fz);
          p.phase += dt * sp * (p.flee > 0 ? 3.0 : 4.4);
          amp = p.flee > 0 ? 0.85 : 0.42;
          if (p.flee > 0) p.flee -= dt;
          if (t >= 1) this.endCrossing(p);
          break;
        }
        case S.Down: {
          const b = p.body!;
          if (this.stepBody(p, b, dt)) {
            p.body = null;
            p.state = S.Walk;
            this.returnToSidewalk(p);
            p.flee = 6 + Math.random() * 4;
          }
          targetYaw = p.yaw;
          if (b.airborne) {
            p.phase += dt * 14; // flailing
            amp = 0.9;
          }
          break;
        }
      }
      // turn smoothly toward where they're heading
      let dy = targetYaw - p.yaw;
      dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      p.yaw += dy * Math.min(1, dt * (p.state === S.Flee ? 12 : 6));

      // --- draw the ones near the camera
      const cx = p.x - camPos.x;
      const cz = p.z - camPos.z;
      if (drawn >= MAX_DRAWN || cx * cx + cz * cz > range2) continue;
      const i = drawn++;
      const look = this.looks[pi];
      const bob = amp > 0 && !p.body ? Math.abs(Math.sin(p.phase)) * (amp > 0.6 ? 0.06 : 0.025) : 0;
      this.sc.setScalar(p.scale);
      if (look) this.sc.set(p.scale * look.width, p.scale * look.height, p.scale * look.width);
      if (p.body) {
        // body frame: centre of mass at b.pos, feet COM below it along the body axis
        this.m.compose(p.body.pos, p.body.rot, this.sc);
        this.m.multiply(this.offset);
      } else {
        this.q.setFromAxisAngle(this.axis.set(0, 1, 0), p.yaw);
        this.v.set(p.x, p.y + bob, p.z);
        this.m.compose(this.v, this.q, this.sc);
      }
      if (this.crowd) {
        this.gesture(p, look, outer);
        this.crowd.add(p, look, this.m, cx * cx + cz * cz + (p.y - camPos.y) ** 2, amp);
        continue;
      }
      this.mesh.setMatrixAt(i, this.m);
      p.shirt.toArray(this.attrs.aShirt.array, i * 3);
      p.pants.toArray(this.attrs.aPants.array, i * 3);
      p.skin.toArray(this.attrs.aSkin.array, i * 3);
      p.hair.toArray(this.attrs.aHair.array, i * 3);
      this.attrs.aAnim.setXY(i, p.phase, amp);
    }
    if (this.crowd) {
      this.crowd.end();
      return;
    }
    this.mesh.count = drawn;
    this.mesh.instanceMatrix.needsUpdate = true;
    for (const a of Object.values(this.attrs)) a.needsUpdate = true;
  }

  /** Arms and head to match what they're doing; eases out of one gesture before the next. */
  private gesture(p: Person, look: Looks, dt: number) {
    let want = Pose.None;
    if (p.state === S.Down) want = p.body?.airborne ? Pose.Flail : Pose.None;
    else if (p.state === S.Watch) want = look.watch;
    else if (p.state === S.Idle) want = look.idle;
    else if (p.flee > 0 && look.panics) want = Pose.Panic;
    if (want !== look.pose) {
      look.weight -= dt * 6;
      if (look.weight <= 0) {
        look.weight = 0;
        look.pose = want;
      }
    } else look.weight = Math.min(1, look.weight + dt * 4);
  }

  /** At a corner: walk straight on (the way we came along the side) across the street to the next block. */
  private startCrossing(p: Person) {
    this.loopPoint(p.block, p.inset, p.s - p.dir * 0.3, this.tmp);
    const hx = Math.round(Math.sign(p.x - this.tmp.x));
    const hz = Math.round(Math.sign(p.z - this.tmp.z));
    if (Math.abs(hx) + Math.abs(hz) !== 1) return false;
    const b = this.rects[p.block];
    const nb = this.grid.get(this.key(b.minX + hx * this.pitch, b.minZ + hz * this.pitch));
    if (nb === undefined) return false;
    const gap = CONFIG.city.streetWidth + 2 * p.inset;
    p.fx = p.x;
    p.fz = p.z;
    p.tx = p.x + hx * gap;
    p.tz = p.z + hz * gap;
    p.t = 0;
    p.block = nb;
    p.state = S.Cross;
    return true;
  }

  private endCrossing(p: Person) {
    // find where on the new block's loop we arrived, and keep going the same way
    const b = this.rects[p.block];
    const w = b.maxX - b.minX - 2 * p.inset;
    const d = b.maxZ - b.minZ - 2 * p.inset;
    const lx = p.tx - (b.minX + p.inset);
    const lz = p.tz - (b.minZ + p.inset);
    let s: number;
    if (Math.abs(lz) < 0.01) s = lx;
    else if (Math.abs(lx - w) < 0.01) s = w + lz;
    else if (Math.abs(lz - d) < 0.01) s = w + d + (w - lx);
    else s = 2 * w + d + (d - lz);
    p.s = s;
    const hx = p.tx - p.fx;
    const hz = p.tz - p.fz;
    p.dir = 1;
    this.place(p);
    this.loopPoint(p.block, p.inset, p.s + 0.3, this.tmp);
    if ((this.tmp.x - p.x) * hx + (this.tmp.z - p.z) * hz <= 0) p.dir = -1;
    p.state = p.flee > 0 ? S.Flee : S.Walk;
    p.timer = 4 + Math.random() * 10;
  }
}
