import * as THREE from 'three';
import { CONFIG } from '../config';
import type { World } from '../world/Collision';
import type { Player } from './Player';
import { BODY_CENTER } from './Player';
import type { PlayerVisual } from './PlayerVisual';

export const ZONE_NAMES = ['Torso', 'Helmet', 'Left arm', 'Right arm', 'Left leg', 'Right leg', 'Pack'];
const ZONES = 7;
const A = CONFIG.armor;

const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _n = new THREE.Vector3();
const _s = new THREE.Vector3();
const _at = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _vel = new THREE.Vector3();

/**
 * Suit damage. Every hit lands where it lands: a head-first crash takes the helmet and the
 * arms, a hard landing the legs, a blast whatever faced it. It shows on the armor in layers
 * as it builds up:
 *   0.02+ scuffs and scratches through the paint
 *   0.25+ scorched, sooty patches
 *   0.50+ dents; sparks from the joints; damaged thrusters start to sputter and smoke
 *   0.72+ cracks glowing with heat; suit lights stutter (torso/helmet)
 * and each plate has its own strength: hit hard enough, it breaks and its shards are torn
 * off (see SuitMesh), leaving the dark frame bare until the suit has mended itself.
 */
export class SuitDamage {
  readonly zones = new Array<number>(ZONES).fill(0);
  /** set by the last update: what the HUD should say */
  repairing = false;
  /** what each plate can still take */
  private health: number[];
  private time = 0;
  private sparkRest = 0;
  private mendRest = 0;
  /** seconds since the last hit */
  private calm = 0;
  /** destroyed: no more repairs */
  dead = false;

  /** effects hooks (wired to particle systems in main) */
  onSpark: (at: THREE.Vector3, count: number) => void = () => {};
  onSmoke: (at: THREE.Vector3, vel: THREE.Vector3) => void = () => {};
  /** plates torn off by one blow: where, which way they went, how many */
  onBreak: (at: THREE.Vector3, dir: THREE.Vector3, plates: number) => void = () => {};

  /** tough: what the loadout makes of a hit (lower = tougher) */
  constructor(
    private world: World,
    private visual: PlayerVisual,
    private tough: () => number = () => 1,
  ) {
    this.health = visual.suit.model.plates.map(() => this.fresh());
  }

  private fresh() {
    return A.plateHealth * (0.4 + Math.random());
  }

  /** overall suit integrity, 0..1 */
  get integrity() {
    let sum = 0;
    for (let i = 0; i < 6; i++) sum += this.zones[i];
    return 1 - sum / 6;
  }

  /**
   * A hit at `speed` (m/s), moving with `vel` (world) into whatever was hit. The body
   * parts facing that way take most of it.
   */
  hit(vel: THREE.Vector3, speed: number, player: Player) {
    const amount = (Math.max(0, speed - 9) / 70) * this.tough();
    if (amount <= 0.002 || vel.lengthSq() < 1e-6) return;
    this.calm = 0;
    // the direction of the hit, in the body's own frame (+Y head, +Z chest, +X right)
    player.bodyRotation(_q);
    _dir.copy(vel).normalize();
    _v.copy(_dir).applyQuaternion(_q.invert());
    const { x, y, z } = _v;
    const w = [
      0.45 + Math.abs(z) * 0.7, // torso
      Math.max(0, y) * 1.1 + Math.max(0, z) * 0.2, // head
      Math.max(0, -x) + Math.max(0, y) * 0.5 + 0.12, // left arm
      Math.max(0, x) + Math.max(0, y) * 0.5 + 0.12, // right arm
      Math.max(0, -y) * 1.1 + Math.max(0, -x) * 0.45 + 0.08, // left leg
      Math.max(0, -y) * 1.1 + Math.max(0, x) * 0.45 + 0.08, // right leg
      Math.max(0, -z) * 1.2 + 0.05, // pack (on the back)
    ];
    const top = Math.max(...w);
    for (let i = 0; i < ZONES; i++) this.zones[i] = Math.min(1, this.zones[i] + amount * (w[i] / top) * (0.8 + Math.random() * 0.4));
    this.sparks(w.indexOf(top), amount);

    // the plates that got there first take it
    const suit = this.visual.suit;
    const plates = suit.model.plates;
    _at.set(player.pos.x, player.pos.y + BODY_CENTER, player.pos.z);
    let lead = -Infinity;
    const depth = plates.map((_, i) => {
      if (!suit.worn(i)) return -Infinity;
      const d = suit.plateAt(i, _s).sub(_at).dot(_dir);
      lead = Math.max(lead, d);
      return d;
    });
    if (lead === -Infinity) return;
    // hard crashes crush further in, but the far side of the suit holds even at top speed
    const force = Math.min(amount, 0.65 + (amount - 0.65) * 0.2);
    const reach = 0.12 + force * 0.42;
    // whatever was hit throws them back
    _at.addScaledVector(_dir, lead);
    _vel.copy(player.vel).multiplyScalar(0.6);
    this.batter((i) => force * Math.max(0, 1 - (lead - depth[i]) / reach), _vel, _at, _dir.clone().negate(), 2 + speed * 0.1);
  }

  /**
   * A blow at a point: a blast or a shot. amount: 1 = about what a crash at 80 m/s does;
   * it fades to nothing at `radius` (m).
   */
  strike(at: THREE.Vector3, dir: THREE.Vector3, amount: number, radius: number, vel: THREE.Vector3) {
    amount *= this.tough();
    if (amount <= 0.002) return;
    this.calm = 0;
    const suit = this.visual.suit;
    const plates = suit.model.plates;
    const near = new Array<number>(ZONES).fill(0);
    const force = plates.map((p, i) => {
      if (!suit.worn(i)) return 0;
      const f = Math.max(0, 1 - Math.max(0, suit.plateAt(i, _s).distanceTo(at) - p.radius * 0.5) / radius);
      near[p.zone] = Math.max(near[p.zone], f);
      return f;
    });
    let top = 0;
    for (let z = 0; z < ZONES; z++) {
      this.zones[z] = Math.min(1, this.zones[z] + amount * near[z] * near[z] * 0.7);
      if (near[z] > near[top]) top = z;
    }
    this.sparks(top, amount);
    this.batter((i) => amount * force[i], vel, at, dir, 3 + amount * 9);
  }

  private batter(force: (i: number) => number, vel: THREE.Vector3, from: THREE.Vector3, dir: THREE.Vector3, kick: number) {
    const suit = this.visual.suit;
    let torn = 0;
    suit.model.plates.forEach((p, i) => {
      if (p.core || !suit.worn(i)) return;
      const f = force(i);
      if (f <= 0) return;
      // thick plates hold on longer
      this.health[i] -= f / (0.75 + p.mass * 0.45);
      if (this.health[i] > 0) return;
      suit.tear(i, vel, from, dir, kick);
      torn++;
    });
    if (torn) this.onBreak(from, dir, torn);
  }

  /** a burst of sparks off the hardest-hit part */
  private sparks(zone: number, amount: number) {
    if (amount <= 0.05 || this.sparkRest > 0) return;
    this.sparkRest = 0.15;
    this.onSpark(this.visual.zonePoint(zone, _s), Math.min(40, Math.round(amount * 60)));
  }

  /** The whole suit goes: every plate, helmet and boots too. */
  shatter(vel: THREE.Vector3, from: THREE.Vector3, dir: THREE.Vector3, kick: number) {
    this.dead = true;
    this.zones.fill(1);
    this.visual.suit.model.plates.forEach((_, i) => this.visual.suit.tear(i, vel, from, dir, kick * (0.6 + Math.random() * 0.7)));
  }

  /** the suit is good as new (respawn) */
  repairAll() {
    this.dead = false;
    this.zones.fill(0);
    this.visual.suit.model.plates.forEach((_, i) => {
      this.visual.suit.mend(i, true);
      this.health[i] = this.fresh();
    });
  }

  update(dt: number, player: Player) {
    this.time += dt;
    this.visual.damage.time.value = this.time;
    this.sparkRest -= dt;
    this.mendRest -= dt;
    this.calm += dt;
    this.visual.suit.update(dt, this.world);

    // self-repair: slow in the air, fast standing still
    const still = (player.state === 'grounded' || player.state === 'hover') && player.speed < 1.5;
    this.repairing = !this.dead && still && this.zones.some((z) => z > 0.01);
    const rate = player.state === 'ragdoll' || this.dead ? 0 : still ? A.repairStill : this.calm > A.calmAfter ? A.repairCalm : A.repairMoving;
    for (let i = 0; i < ZONES; i++) {
      this.zones[i] = Math.max(0, this.zones[i] - rate * dt);
      this.visual.damage.zones.value[i] = this.zones[i];
    }
    // plates knit back on one by one, once their part of the suit is well enough
    if (rate > 0 && this.mendRest <= 0) {
      const plates = this.visual.suit.model.plates;
      const start = Math.floor(Math.random() * plates.length);
      for (let k = 0; k < plates.length; k++) {
        const i = (start + k) % plates.length;
        if (this.visual.suit.plateOn[i] || this.zones[plates[i].zone] > 0.5) continue;
        this.visual.suit.mend(i);
        this.health[i] = this.fresh();
        this.mendRest = still ? 0.07 : 0.3;
        break;
      }
    }

    // sparks from badly damaged joints
    for (let i = 0; i < ZONES; i++) {
      const d = this.zones[i];
      if (d < 0.5 || (i === 6 && !this.visual.packOn)) continue;
      if (Math.random() < (d - 0.45) * 4 * dt * 3) {
        this.visual.zonePoint(i, _s);
        _s.x += (Math.random() - 0.5) * 0.2;
        _s.y += (Math.random() - 0.5) * 0.2;
        _s.z += (Math.random() - 0.5) * 0.2;
        this.onSpark(_s, 3 + Math.floor(Math.random() * 6));
      }
    }

    // suit lights stutter when the core systems (torso, helmet) are hurt
    const core = Math.max(this.zones[0], this.zones[1]);
    this.visual.lightFlicker = this.dead ? 0 : core > 0.6 && Math.random() < (core - 0.55) * 0.5 ? 0.15 + Math.random() * 0.4 : 1;

    // thrusters: hands hang off the arms, boots off the legs, the pack is its own zone
    let sum = 0;
    let n = 0;
    this.visual.nozzles.forEach((noz, i) => {
      const zone = noz.hand === -1 ? 2 : noz.hand === 1 ? 3 : noz.hand === 2 ? 6 : noz === this.visual.nozzles.find((m) => m.hand === 0) ? 4 : 5;
      const hp = 1 - Math.max(0, this.zones[zone] - 0.35) * 1.35;
      this.visual.nozzleHealth[i] = hp;
      if (noz.hand !== 2) {
        sum += hp;
        n++;
      }
      // a damaged thruster trails smoke
      if (noz.active && hp < 0.75 && Math.random() < (0.8 - hp) * 0.8) {
        noz.anchor.getWorldPosition(_s);
        _n.set(0, -1, 0).applyQuaternion(noz.anchor.getWorldQuaternion(_q)).multiplyScalar(4).addScaledVector(player.vel, 0.5);
        this.onSmoke(_s, _n);
      }
    });
    player.power = 0.5 + 0.5 * (n ? sum / n : 1);
  }
}
