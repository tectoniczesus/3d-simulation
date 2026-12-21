import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { CONFIG } from '../config';
import type { CityLayout, Rect } from './City';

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
  /** knocked down: direction of the fall, how far over (0 standing .. 1 flat) */
  fallYaw: number;
  fall: number;
  flee: number;
  shirt: THREE.Color;
  pants: THREE.Color;
  skin: THREE.Color;
  hair: THREE.Color;
}

const MAX_DRAWN = 1400;
const DRAW_RANGE = 260;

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
    add(new THREE.CapsuleGeometry(0.068, 0.72, 4, 8).translate(side * 0.095, 0.5, 0), legPart, 1);
    add(new THREE.BoxGeometry(0.11, 0.08, 0.26).translate(side * 0.095, 0.04, 0.035), legPart, 4);
    add(new THREE.CapsuleGeometry(0.056, 0.22, 4, 8).translate(side * 0.235, 1.29, 0), armPart, 0);
    add(new THREE.CapsuleGeometry(0.044, 0.22, 4, 8).translate(side * 0.24, 1.03, 0.01), armPart, 2);
    add(new THREE.SphereGeometry(0.05, 8, 6).scale(0.8, 1.2, 1).translate(side * 0.24, 0.86, 0.015), armPart, 2);
  }
  add(new THREE.BoxGeometry(0.33, 0.18, 0.2).translate(0, 0.93, 0), 0, 1); // hips
  add(new THREE.CapsuleGeometry(0.15, 0.28, 4, 12).scale(1.28, 1, 0.74).translate(0, 1.2, 0), 0, 0); // torso
  add(new THREE.CylinderGeometry(0.045, 0.05, 0.1, 8).translate(0, 1.52, 0), 0, 2); // neck
  add(new THREE.SphereGeometry(0.105, 14, 10).scale(0.92, 1.1, 1).translate(0, 1.645, 0.005), 0, 2); // head
  add(new THREE.SphereGeometry(0.113, 14, 8, 0, Math.PI * 2, 0, Math.PI * 0.55).scale(0.94, 1.05, 1.02).translate(0, 1.66, -0.01), 0, 3);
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

export class Pedestrians {
  readonly people: Person[] = [];
  readonly mesh: THREE.InstancedMesh;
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

  /** someone got knocked over by the hero (speed of the hit) */
  onKnock: (speed: number, at: THREE.Vector3) => void = () => {};

  constructor(
    scene: THREE.Scene,
    layout: CityLayout,
    private surfaceHeight: (x: number, z: number) => number,
    perBlock = 7,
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
          fallYaw: 0,
          fall: 0,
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

  /** Make everyone within `radius` run from `center`; those within `knock` fall over. */
  scare(center: THREE.Vector3, radius: number, knock = 0) {
    for (const p of this.people) {
      const dx = p.x - center.x;
      const dz = p.z - center.z;
      const d2 = dx * dx + dz * dz + (p.y - center.y) * (p.y - center.y) * 0.3;
      if (d2 > radius * radius) continue;
      if (knock > 0 && d2 < knock * knock && p.state !== S.Down) {
        this.knockDown(p, Math.atan2(dx, dz));
        continue;
      }
      this.startFlee(p, center);
    }
  }

  private startFlee(p: Person, from: { x: number; z: number }) {
    if (p.state === S.Down) {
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

  private knockDown(p: Person, fallYaw: number) {
    p.state = S.Down;
    p.fallYaw = fallYaw;
    p.timer = 2.5 + Math.random() * 2;
    p.flee = 8;
  }

  update(dt: number, hero: THREE.Vector3, heroVel: THREE.Vector3, camPos: THREE.Vector3) {
    const heroSpeed = heroVel.length();
    const hx = heroVel.x;
    const hz = heroVel.z;
    let drawn = 0;
    const range2 = DRAW_RANGE * DRAW_RANGE;
    for (const p of this.people) {
      // --- the hero
      const dx = p.x - hero.x;
      const dz = p.z - hero.z;
      const dh2 = dx * dx + dz * dz;
      const above = hero.y - p.y;
      if (p.state !== S.Down && dh2 < 0.75 * 0.75 && above > -1.6 && above < 1.7 && heroSpeed > 4) {
        // bowled over, thrown the way he was going
        this.knockDown(p, Math.atan2(hx, hz));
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
        case S.Down:
          p.timer -= dt;
          // fall fast, lie still, get up slower
          if (p.timer > 0) p.fall = Math.min(1, p.fall + dt * 3.2);
          else p.fall = Math.max(0, p.fall - dt * 1.6);
          if (p.timer <= 0 && p.fall <= 0) {
            p.state = S.Flee;
            this.startFlee(p, hero);
          }
          break;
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
      const bob = amp > 0 ? Math.abs(Math.sin(p.phase)) * (amp > 0.6 ? 0.06 : 0.025) : 0;
      this.q.setFromAxisAngle(this.axis.set(0, 1, 0), p.yaw);
      if (p.fall > 0) {
        // tip over around the feet, toward the fall direction
        const e = p.fall * p.fall * (3 - 2 * p.fall);
        this.axis.set(Math.cos(p.fallYaw), 0, -Math.sin(p.fallYaw));
        this.q2.setFromAxisAngle(this.axis, e * Math.PI * 0.5);
        this.q.premultiply(this.q2);
      }
      this.v.set(p.x, p.y + bob, p.z);
      this.sc.setScalar(p.scale);
      this.m.compose(this.v, this.q, this.sc);
      this.mesh.setMatrixAt(i, this.m);
      p.shirt.toArray(this.attrs.aShirt.array, i * 3);
      p.pants.toArray(this.attrs.aPants.array, i * 3);
      p.skin.toArray(this.attrs.aSkin.array, i * 3);
      p.hair.toArray(this.attrs.aHair.array, i * 3);
      // limbs flail a little while falling
      this.attrs.aAnim.setXY(i, p.state === S.Down ? p.fall * 2.0 : p.phase, p.state === S.Down ? 0.5 * p.fall : amp);
    }
    this.mesh.count = drawn;
    this.mesh.instanceMatrix.needsUpdate = true;
    for (const a of Object.values(this.attrs)) a.needsUpdate = true;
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
