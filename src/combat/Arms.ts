import * as THREE from 'three';
import { CONFIG } from '../config';
import type { Controls } from '../core/Input';
import type { Fireballs } from '../fx/Fireball';
import { Rays } from '../fx/Rays';
import type { View } from '../player/Player';
import { makeRayHit, type World } from '../world/Collision';
import { chest, type Fighter } from './Fighter';

/** what the fire button does (keys 1-4) */
export const ARMS = ['REPULSOR', 'CANNON', 'BEAM', 'SHOCK'] as const;
export const REPULSOR = 0;
export const CANNON = 1;
export const BEAM = 2;
export const SHOCK = 3;

const A = CONFIG.arms;

/** One suit's hand-held weapons: which is up, how hot, how full. */
export class Arms {
  kind = REPULSOR;
  /** cannon: 0 cold .. 1 overheated; then it is jammed until it has cooled */
  heat = 0;
  jammed = false;
  /** beam: 0 empty .. 1 full; run dry it has to fill up a bit first */
  energy = 1;
  dry = false;
  grenades = A.shock.charges;
  recharge = 0;
  /** beam on now: from where to where */
  beaming = false;
  readonly from = new THREE.Vector3();
  readonly to = new THREE.Vector3();
  wait = 0;
  hand = 1;
  burn = 0;

  reset() {
    this.heat = this.wait = this.recharge = 0;
    this.jammed = this.dry = this.beaming = false;
    this.energy = 1;
    this.grenades = A.shock.charges;
  }

  /** how much is left of a weapon, 0..1 */
  left(kind: number) {
    return kind === CANNON ? 1 - this.heat : kind === BEAM ? this.energy : kind === SHOCK ? (this.grenades + this.recharge) / A.shock.charges : 1;
  }
  /** can't fire right now */
  blocked(kind: number) {
    return kind === CANNON ? this.jammed : kind === BEAM ? this.dry : kind === SHOCK ? this.grenades < 1 : false;
  }
}

interface Grenade {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  owner: Fighter;
  age: number;
  smoke: number;
  /** drawn this far off, fading: it came out of the tube on the arm */
  off: THREE.Vector3;
}
interface Tracer {
  from: THREE.Vector3;
  dir: THREE.Vector3;
  far: number;
  gone: number;
  hero: boolean;
}

const MAX_TRACERS = 128;
const MAX_GRENADES = 24;
const TRACER_SPEED = 900;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _v = new THREE.Vector3();
const _w = new THREE.Vector3();
const _aim = new THREE.Vector3();
const _hit = makeRayHit();
/** what shots look like: rounds, energy, and everything the drones fire */
export const MINE = new THREE.Color(3.2, 2.4, 1.1);
export const THEIRS = new THREE.Color(3.4, 0.9, 0.5);
export const BEAM_MINE = new THREE.Color(1.6, 2.8, 3.4);

/** Everyone's cannon rounds, beams and shock grenades: firing, flying, hitting, drawing. */
export class Guns {
  readonly grenades: Grenade[] = [];
  private tracers: Tracer[] = [];
  readonly rays: Rays;
  private grenadeMesh: THREE.InstancedMesh;
  private domes: { m: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>; age: number }[] = [];
  private nextDome = 0;

  /** something was hit: weapon, place, way out of the surface, box (-3 someone), who */
  onStrike: (kind: number, by: Fighter, at: THREE.Vector3, dir: THREE.Vector3, normal: THREE.Vector3, box: number, victim: Fighter | null) => void = () => {};
  onFire: (kind: number, by: Fighter, at: THREE.Vector3, dir: THREE.Vector3) => void = () => {};
  onShock: (at: THREE.Vector3, by: Fighter) => void = () => {};
  onBounce: (at: THREE.Vector3, speed: number) => void = () => {};
  /** tried to fire, nothing left */
  onEmpty: (kind: number, by: Fighter) => void = () => {};

  constructor(
    scene: THREE.Scene,
    private world: World,
    private trail: Fireballs | null,
  ) {
    this.rays = new Rays(scene);
    this.grenadeMesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), new THREE.MeshBasicMaterial(), MAX_GRENADES);
    this.grenadeMesh.name = 'grenades';
    for (let i = 0; i < MAX_GRENADES; i++) this.grenadeMesh.setColorAt(i, MINE);
    this.grenadeMesh.frustumCulled = false;
    this.grenadeMesh.count = 0;
    this.grenadeMesh.visible = false;
    scene.add(this.grenadeMesh);
    for (let i = 0; i < 4; i++) {
      const m = new THREE.Mesh(
        new THREE.IcosahedronGeometry(1, 4) as THREE.BufferGeometry,
        new THREE.MeshBasicMaterial({ color: new THREE.Color(0.5, 1.5, 2.4), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true }),
      );
      m.visible = false;
      scene.add(m);
      this.domes.push({ m, age: 9 });
    }
  }

  /** The fire button, for whichever weapon is up (the repulsor is the player's own). */
  operate(f: Fighter, input: Controls, view: View, dt: number) {
    const a = f.arms;
    const p = f.player;
    a.wait -= dt;
    const beamed = a.beaming;
    a.beaming = false;
    const up = p.state !== 'ragdoll' && f.alive;
    const held = up && input.isDown('Mouse0');
    const pressed = up && input.wasPressed('Mouse0');
    p.disarmed = a.kind !== REPULSOR;

    if (a.kind === CANNON && held && !a.jammed) {
      if (a.wait <= 0) this.round(f, view);
    } else {
      if (a.kind === CANNON && pressed) this.onEmpty(CANNON, f);
      a.heat = Math.max(0, a.heat - dt / A.cannon.coolTime);
      if (a.heat < 0.35) a.jammed = false;
    }

    if (a.kind === BEAM && held && !a.dry && (beamed || pressed || a.energy > 0.15)) this.beam(f, view, dt);
    else {
      if (a.kind === BEAM && pressed) this.onEmpty(BEAM, f);
      a.energy = Math.min(1, a.energy + dt / A.beam.fillTime);
      if (a.energy > 0.3) a.dry = false;
    }

    if (a.kind === SHOCK && pressed) {
      if (a.grenades >= 1 && a.wait <= 0) this.toss(f, view);
      else if (a.grenades < 1) this.onEmpty(SHOCK, f);
    }
    if (a.grenades < A.shock.charges) {
      a.recharge += dt / A.shock.reloadTime;
      if (a.recharge >= 1) {
        a.recharge = 0;
        a.grenades++;
      }
    }
    f.visual.handling.hold(a.kind, a.kind === CANNON ? a.heat : a.kind === BEAM ? 1 - a.energy : 0, a.beaming);
  }

  private point(f: Fighter, hand: number, at: THREE.Vector3) {
    const p = f.player;
    p.aimHand = hand;
    p.aimTime = Math.max(p.aimTime, 0.3);
    p.aimTarget.copy(at);
  }

  /** Follows a shot to what it hits. */
  private trace(f: Fighter, from: THREE.Vector3, dir: THREE.Vector3, range: number) {
    const wall = this.world.shoot(from, dir, range, _hit);
    const far = wall ? _hit.dist : range;
    const body = f.player.findBody(from, dir, far);
    if (body) return { far: body.dist, box: -3, normal: dir.clone().negate(), victim: body.who as Fighter };
    return { far, box: wall ? _hit.box : -9, normal: wall ? _hit.normal.clone() : null, victim: null };
  }

  private round(f: Fighter, view: View) {
    const C = A.cannon;
    const a = f.arms;
    a.wait = 1 / C.rate;
    a.heat += 1 / (C.rate * C.heatTime);
    if (a.heat >= 1) {
      a.heat = 1;
      a.jammed = true;
      this.onEmpty(CANNON, f);
    }
    a.hand = -a.hand;
    f.player.aimPoint(view, _aim);
    this.point(f, a.hand, _aim);
    // (from the shoulder line, not the palm: the arm may still be coming up)
    const y = view.yaw;
    const from = new THREE.Vector3(f.player.pos.x + Math.cos(y) * a.hand * 0.4, f.player.pos.y + 1.3, f.player.pos.z - Math.sin(y) * a.hand * 0.4);
    const dir = _aim.clone().sub(from).normalize();
    dir.x += (Math.random() - 0.5) * 2 * C.spread;
    dir.y += (Math.random() - 0.5) * 2 * C.spread;
    dir.z += (Math.random() - 0.5) * 2 * C.spread;
    dir.normalize();
    const t = this.trace(f, from, dir, C.range);
    const end = from.clone().addScaledVector(dir, t.far);
    f.player.vel.addScaledVector(dir, -C.recoil);
    f.visual.muzzle(CANNON, a.hand, end, _v);
    if (_v.distanceTo(from) > 3) _v.copy(from);
    if (this.tracers.length < MAX_TRACERS) this.tracers.push({ from: _v.clone(), dir: end.clone().sub(_v).normalize(), far: end.distanceTo(_v), gone: 0, hero: f.hero });
    this.onFire(CANNON, f, _v, dir);
    f.visual.handling.fired(CANNON, a.hand, 1);
    if (t.normal) this.onStrike(CANNON, f, end, dir, t.normal, t.box, t.victim);
  }

  private beam(f: Fighter, view: View, dt: number) {
    const B = A.beam;
    const a = f.arms;
    a.energy -= dt / B.lasts;
    if (a.energy <= 0) {
      a.energy = 0;
      a.dry = true;
      this.onEmpty(BEAM, f);
      return;
    }
    f.player.aimPoint(view, _aim);
    this.point(f, 1, _aim);
    const y = view.yaw;
    const from = new THREE.Vector3(f.player.pos.x + Math.cos(y) * 0.4, f.player.pos.y + 1.3, f.player.pos.z - Math.sin(y) * 0.4);
    const dir = _aim.clone().sub(from).normalize();
    const t = this.trace(f, from, dir, B.range);
    a.beaming = true;
    a.from.copy(from);
    a.to.copy(from).addScaledVector(dir, t.far);
    a.burn -= dt;
    if (a.burn > 0) return;
    a.burn += B.tick;
    this.onFire(BEAM, f, from, dir);
    f.visual.handling.fired(BEAM, 1, 1);
    if (t.normal) this.onStrike(BEAM, f, a.to.clone(), dir, t.normal, t.box, t.victim);
  }

  private toss(f: Fighter, view: View) {
    const S = A.shock;
    const a = f.arms;
    a.grenades--;
    a.wait = 0.45;
    f.player.aimPoint(view, _aim);
    this.point(f, 1, _aim);
    const from = chest(f, new THREE.Vector3()).addScaledVector(view.forward, 0.8);
    from.y += 0.5;
    const dir = _aim.clone().sub(from);
    // thrown high enough to arrive
    const time = Math.min(1.4, dir.length() / S.speed);
    dir.normalize().multiplyScalar(S.speed);
    dir.y += S.gravity * time * 0.5;
    // (it flies from the chest, clear of any wall, but is seen to leave the tube)
    const off = f.visual.muzzle(SHOCK, 1, _aim, new THREE.Vector3()).sub(from);
    if (off.length() > 3) off.set(0, 0, 0);
    this.grenades.push({ pos: from.clone(), vel: dir.add(f.player.vel), owner: f, age: 0, smoke: 0, off });
    if (this.grenades.length > MAX_GRENADES) this.grenades.shift();
    this.onFire(SHOCK, f, _v.addVectors(from, off), view.forward);
    f.visual.handling.fired(SHOCK, 1, 1);
  }

  step(dt: number, fighters: Fighter[]) {
    const S = A.shock;
    for (let i = this.grenades.length - 1; i >= 0; i--) {
      const g = this.grenades[i];
      g.age += dt;
      g.vel.y -= S.gravity * dt;
      const sp = g.vel.length();
      _v.copy(g.vel).divideScalar(sp || 1);
      let near = false;
      for (const f of fighters) {
        if (!f.alive || f === g.owner || (!CONFIG.bots.rivals && f.hero === g.owner.hero)) continue;
        if (chest(f, _w).distanceTo(g.pos) < S.fuse + sp * dt) near = true;
      }
      if (near || g.age > S.time) {
        this.grenades.splice(i, 1);
        this.flash(g.pos);
        this.onShock(g.pos, g.owner);
        continue;
      }
      if (sp > 0.5 && this.world.shoot(g.pos, _v, sp * dt + 0.12, _hit)) {
        g.pos.copy(_hit.point).addScaledVector(_hit.normal, 0.13);
        const into = g.vel.dot(_hit.normal);
        g.vel.addScaledVector(_hit.normal, -1.5 * into).multiplyScalar(0.75);
        if (-into > 3) this.onBounce(g.pos, -into);
      } else g.pos.addScaledVector(g.vel, dt);
      g.smoke -= dt;
      if (this.trail && g.smoke <= 0) {
        g.smoke = 0.035;
        this.trail.puff(g.pos, 0, 0.3, 0, 0, 0.45, 0.4, -0.3);
      }
    }
  }

  /** the blue dome of a shock blast */
  private flash(at: THREE.Vector3) {
    const d = this.domes[this.nextDome];
    this.nextDome = (this.nextDome + 1) % this.domes.length;
    d.age = 0;
    d.m.position.copy(at);
    d.m.visible = true;
  }

  draw(dt: number, fighters: Fighter[]) {
    this.rays.begin(dt);
    // tracers race to where they hit
    for (let i = this.tracers.length - 1; i >= 0; i--) {
      const t = this.tracers[i];
      t.gone += TRACER_SPEED * Math.min(dt, 0.05);
      if (t.gone > t.far + 14) {
        this.tracers.splice(i, 1);
        continue;
      }
      const head = Math.min(t.gone, t.far);
      const len = Math.max(0.01, Math.min(14, head) - Math.max(0, t.gone - t.far));
      _v.copy(t.from).addScaledVector(t.dir, head);
      _w.copy(_v).addScaledVector(t.dir, -len);
      this.rays.tracer(_w, _v, 0.11, t.hero ? MINE : THEIRS);
    }

    this.grenades.forEach((g, i) => {
      // beats faster and faster
      const beat = 0.75 + 0.35 * Math.sin(g.age * g.age * 14);
      _v.copy(g.pos).addScaledVector(g.off, Math.exp(-g.age * 11));
      this.grenadeMesh.setMatrixAt(i, _m.compose(_v, _q.identity(), _s.setScalar(0.17 * beat + 0.04)));
      this.grenadeMesh.setColorAt(i, g.owner.hero ? BEAM_MINE : THEIRS);
    });
    const n = (this.grenadeMesh.count = this.grenades.length);
    this.grenadeMesh.visible = n > 0;
    if (n) this.grenadeMesh.instanceMatrix.needsUpdate = this.grenadeMesh.instanceColor!.needsUpdate = true;

    this.wisp -= dt;
    fighters.forEach((f, i) => {
      if (f.arms.kind === CANNON) this.smoulder(f);
      const p = f.player;
      if (p.charging && p.charge > 0.1 && f.alive) {
        f.visual.muzzle(REPULSOR, p.aimHand, p.aimTarget, _v);
        this.rays.orb(_v, 0.14 + p.charge * 0.3, p.charge, f.hero ? BEAM_MINE : THEIRS);
      }
      if (!f.arms.beaming) return;
      f.visual.muzzle(BEAM, 1, f.arms.to, _v);
      if (_v.distanceTo(f.arms.from) > 3) _v.copy(f.arms.from);
      const w = (0.34 + Math.random() * 0.05) * (f.hero ? 1 : 1.4);
      this.rays.beam(_v, f.arms.to, w, 0.85 + Math.random() * 0.2, f.hero ? BEAM_MINE : THEIRS, i / 7);
    });
    this.rays.end();
    if (this.wisp < 0) this.wisp = 0.045;

    for (const d of this.domes) {
      if (!d.m.visible) continue;
      d.age += dt;
      const k = d.age / 0.45;
      if (k >= 1) {
        d.m.visible = false;
        continue;
      }
      d.m.scale.setScalar(A.shock.radius * (1 - (1 - k) * (1 - k) * (1 - k)));
      d.m.material.opacity = 0.3 * (1 - k) * (1 - k);
    }
  }

  /** hot barrels smoke once they stop */
  private wisp = 0;
  private smoulder(f: Fighter) {
    if (!this.trail || this.wisp > 0 || f.arms.heat < 0.3 || f.arms.wait > 0) return;
    for (const hand of [-1, 1]) {
      f.visual.muzzle(CANNON, hand, f.player.aimTarget, _v);
      const v = f.player.vel;
      this.trail.puff(_v, v.x * 0.7, v.y * 0.7 + 1.2, v.z * 0.7, 0, 0.5 + f.arms.heat * 0.7, 0.16 + f.arms.heat * 0.24, -0.5);
    }
  }
}
