import * as THREE from 'three';
import { CONFIG } from '../config';
import type { View } from '../player/Player';
import { makeRayHit, type World } from '../world/Collision';
import { chest, type Fighter } from './Fighter';
import type { Flares } from './Flares';
import type { Rockets } from './Rockets';

const R = CONFIG.rockets;
const F = CONFIG.flares;
const _c = new THREE.Vector3();
const _d = new THREE.Vector3();
const _at = new THREE.Vector3();
const _hit = makeRayHit();

/** One suit's rockets and flares, and the computer that locks on by itself. */
export class Weapons {
  /** tubes with a rocket in them: left 0-2, right 3-5 */
  readonly tubes: boolean[] = new Array<boolean>(R.rack).fill(true);
  /** 0..1 towards the next rocket / the next charge of flares */
  reload = 0;
  charges = F.charges;
  recharge = 0;

  target: Fighter | null = null;
  /** 0..1; at 1 it is locked */
  lock = 0;
  private lost = 0;
  private look = Math.random() * 0.1;
  private salvo: { wait: number; side: number }[] = [];
  private wait = 0;
  private flareWait = 0;
  private nextSide = 1;
  private armed = 0;
  /** where a rocket goes that has nothing to lock on to */
  private readonly point = new THREE.Vector3();

  onLaunch: (at: THREE.Vector3, dir: THREE.Vector3) => void = () => {};
  onFlares: (at: THREE.Vector3) => void = () => {};
  onLock: () => void = () => {};

  constructor(
    private me: () => Fighter,
    private world: World,
    private rockets: Rockets,
    private flares: Flares,
  ) {}

  get loaded() {
    return this.tubes.filter(Boolean).length;
  }
  get locked() {
    return this.target !== null && this.lock >= 1;
  }

  reset() {
    this.tubes.fill(true);
    this.charges = F.charges;
    this.reload = this.recharge = this.lock = 0;
    this.target = null;
    this.salvo.length = 0;
  }

  /** Fires a salvo: at the locked target, or straight at what you aim at. False: nothing to fire. */
  fire(): boolean {
    if (this.wait > 0 || this.salvo.length || !this.loaded) return false;
    const n = Math.min(R.salvo, this.loaded);
    for (let i = 0; i < n; i++) {
      this.salvo.push({ wait: i * R.salvoGap, side: this.nextSide });
      this.nextSide = -this.nextSide;
    }
    this.wait = R.cooldown;
    this.armed = 1.6;
    return true;
  }

  /** Throws out a charge of flares. False: none left. */
  drop(): boolean {
    if (this.charges <= 0 || this.flareWait > 0) return false;
    this.charges--;
    this.flareWait = F.cooldown;
    const me = this.me();
    this.flares.drop(me, chest(me, _at));
    this.onFlares(_at);
    return true;
  }

  step(dt: number, view: View, fighters: Fighter[]) {
    const me = this.me();
    this.wait -= dt;
    this.flareWait -= dt;
    this.armed -= dt;
    if (this.loaded < R.rack && !this.salvo.length) {
      this.reload += dt / R.reloadTime;
      if (this.reload >= 1) {
        this.reload = 0;
        this.tubes[this.tubes.indexOf(false)] = true;
      }
    }
    if (this.charges < F.charges) {
      this.recharge += dt / F.reloadTime;
      if (this.recharge >= 1) {
        this.recharge = 0;
        this.charges++;
      }
    }
    const up = me.player.state !== 'ragdoll';
    if (!up) {
      this.salvo.length = 0;
      this.lock = Math.max(0, this.lock - dt);
    }
    this.look -= dt;
    if (this.look <= 0) {
      this.look += 0.1;
      if (up) this.seek(0.1, view, fighters);
    }

    // the launchers come up when there is something to shoot at
    const visual = me.visual;
    const aim = this.target && this.lock > 0.3 ? chest(this.target, _c) : this.armed > 0 ? this.point.copy(view.position).addScaledVector(view.forward, 300) : null;
    if (aim && up) (visual.launcherAim ??= new THREE.Vector3()).copy(aim);
    else visual.launcherAim = null;
    this.tubes.forEach((full, i) => (visual.launchers[i < 3 ? 0 : 1].rockets[i % 3].visible = full));

    if (this.salvo.length && visual.launcherOut > 0.9) {
      for (const s of this.salvo) s.wait -= dt;
      while (this.salvo.length && this.salvo[0].wait <= 0) this.launch(this.salvo.shift()!.side, view);
    }
  }

  private launch(side: number, view: View) {
    const me = this.me();
    const first = side < 0 ? 0 : 3;
    let i = [0, 1, 2].map((k) => first + k).find((k) => this.tubes[k]);
    if (i === undefined) i = this.tubes.indexOf(true);
    if (i < 0) return;
    this.tubes[i] = false;
    const real = i < 3 ? -1 : 1;
    me.visual.tube(real, i % 3, _at, _d);
    let target: Fighter | THREE.Vector3 | null = this.locked ? this.target : null;
    if (!target) {
      // unguided: at whatever is under the crosshair
      const far = this.world.shoot(view.position, view.forward, 500, _hit) ? _hit.dist : 500;
      target = view.position.clone().addScaledVector(view.forward, far);
    }
    this.rockets.launch(me, _at, _d, target, Math.random() * Math.PI * 2);
    this.onLaunch(_at, _d);
    me.visual.launched(real);
  }

  /** Auto-lock: picks whoever is nearest the crosshair and in plain sight, and holds on. */
  private seek(dt: number, view: View, fighters: Fighter[]) {
    const me = this.me();
    const angle = (f: Fighter) => {
      chest(f, _c).sub(view.position);
      return _c.angleTo(view.forward);
    };
    const sees = (f: Fighter) => {
      if (!f.alive || f === me || (me.foe && f !== me.foe)) return false;
      chest(f, _c);
      const d = _d.subVectors(_c, view.position).length();
      return d < R.lockRange && !this.world.raycast(view.position, _d.divideScalar(d), d - 1, _hit);
    };
    // (it is after someone else now)
    if (this.target && me.foe && this.target !== me.foe) {
      this.target = null;
      this.lock = 0;
    }
    const t = this.target;
    if (t) {
      const held = t.alive && angle(t) < R.keepCone && sees(t);
      this.lost = held ? 0 : this.lost + dt;
      if (!t.alive || this.lost > R.loseTime) {
        this.target = null;
        this.lock = 0;
      } else if (held) {
        const was = this.lock;
        this.lock = Math.min(1, this.lock + dt / R.lockTime);
        if (was < 1 && this.lock >= 1) this.onLock();
      }
    }
    // looking straight at someone else: go for them instead
    let best: Fighter | null = null;
    let ba = this.target ? Math.min(R.lockCone, angle(this.target) - 0.12) : R.lockCone;
    for (const f of fighters) {
      if (f === this.target || f === me) continue;
      const a = f.alive ? angle(f) : 9;
      if (a < ba && sees(f)) {
        ba = a;
        best = f;
      }
    }
    if (best) {
      this.target = best;
      this.lock = this.lost = 0;
    }
  }
}
