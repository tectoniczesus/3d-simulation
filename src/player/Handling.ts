import * as THREE from 'three';
import { BEAM, CANNON, REPULSOR, SHOCK } from '../combat/Arms';
import type { GauntletHandles } from './Gauntlet';
import { RIG, type HeroMaterials } from './HeroModel';
import { Spring, Swivel, type Joint } from './Joint';
import type { Player } from './Player';

/**
 * How the arms handle weapons. An arm that aims bends at the elbow like a real one and swings
 * onto the target on a spring, so it lags, overshoots a hair and settles. A shot kicks the
 * hand back, folds the elbow, lifts the muzzle and turns the chest; the weapon parts in the
 * forearm unfold, spin, slide and glow by themselves. Yours and the drones' alike.
 */

export interface Hand {
  side: number;
  wrist: Joint;
  fingers: THREE.Group[][];
  curl: number;
}

interface Grip {
  /** the elbow (rad): never locked straight, or there would be nothing left to give */
  bend: number;
  /** the hand bent back: 1 = palm along the forearm, 0 = a fist in line with it */
  flex: number;
  /** aimed over the target by this much (rad) */
  loft: number;
  /** forearm turned: 1 = fingertips (or knuckles) up */
  turn: number;
  /** fingers: 0 = spread flat, 1.5 = a fist */
  curl: number;
  /** stays up this long after the shot (s) */
  linger: number;
}
const GRIP: Grip[] = [];
GRIP[REPULSOR] = { bend: 0.52, flex: 0.84, loft: 0, turn: 1, curl: 0.05, linger: 0 };
GRIP[CANNON] = { bend: 0.6, flex: 0, loft: 0, turn: 0.7, curl: 1.5, linger: 0.2 };
GRIP[BEAM] = { bend: 0.36, flex: 0.92, loft: 0, turn: 1, curl: 0.18, linger: 0.15 };
GRIP[SHOCK] = { bend: 0.8, flex: 0, loft: 0.32, turn: 0.5, curl: 1.5, linger: 0.4 };
/** up under a load; and letting go of it */
const CARRY: Grip = { bend: 0.6, flex: 0.95, loft: 0, turn: 0.8, curl: 0.3, linger: 0 };
const THROW: Grip = { bend: 0.1, flex: 0.5, loft: 0.1, turn: 0.8, curl: 0.1, linger: 0 };

interface Kick {
  /** elbow folding, muzzle climbing, hand snapping back (rad/s) */
  elbow: number;
  climb: number;
  wrist: number;
  /** that shoulder thrown back, and the whole chest (rad/s) */
  twist: number;
  back: number;
}
const KICK: Kick[] = [];
KICK[REPULSOR] = { elbow: 36, climb: 4, wrist: 11, twist: 4.6, back: 2.6 };
KICK[CANNON] = { elbow: 11, climb: 1.2, wrist: 0, twist: 0.6, back: 0.3 };
KICK[BEAM] = { elbow: 1.5, climb: 0.3, wrist: 1, twist: 0.12, back: 0.06 };
KICK[SHOCK] = { elbow: 32, climb: 5, wrist: 0, twist: 4, back: 2.2 };

/** elbow to the middle of the palm, hand bent back */
const TO_PALM = RIG.forearm + 0.03;
const HALF_PI = Math.PI / 2;
const { lerp, clamp, smoothstep } = THREE.MathUtils;

const _chestQ = new THREE.Quaternion();
const _inv = new THREE.Quaternion();
const _goal = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _s = new THREE.Vector3();
const _d = new THREE.Vector3();
const _p = new THREE.Vector3();
const _f = new THREE.Vector3();
const _x = new THREE.Vector3();
const _y = new THREE.Vector3();
const _z = new THREE.Vector3();

class Arm {
  /** seconds more it keeps pointing */
  time = 0;
  /** held up by its own spring: pointing, carrying, or on the way back to the body's pose */
  live = false;
  readonly swivel = new Swivel();
  /** the upper arm's hinge axis, in the chest's space */
  readonly hinge = new THREE.Vector3(1, 0, 0);
  grip = GRIP[REPULSOR];
  // the parts in the forearm: how far out, how far kicked back
  readonly gun = new Spring(0, 21, 0.5);
  readonly slide = new Spring(0, 36, 0.7);
  spin = 0;
  turn = 0;

  constructor(
    readonly side: number,
    readonly shoulder: Joint,
    readonly elbow: Joint,
    readonly hand: Hand,
    readonly gear: GauntletHandles,
  ) {}

  wake() {
    if (this.live) return;
    this.live = true;
    this.swivel.q.copy(this.shoulder.obj.quaternion);
    this.swivel.w.copy(this.shoulder.vel);
  }
}

export class Handling {
  /** what is in hand (see ARMS), how hot it is, and is the beam on */
  private kind = REPULSOR;
  private heat = 0;
  private beaming = false;
  readonly arms: Arm[] = [];
  /** the parts sit this much higher, clear of thicker armor */
  lift = 0;
  private hot = 0;
  private time = 0;
  /** seconds since another weapon was taken up, and left of looking at it */
  private taken = 9;
  private show = 0;
  /** seconds left of following a throw through */
  private heave = 0;
  private readonly claws = [0, 1, 2].map(() => new Spring(0, 24, 0.5));
  private readonly sledge = new Spring(0, 21, 0.5);
  private readonly tube = new Spring(0, 15, 0.85);

  constructor(
    private M: HeroMaterials,
    private spine: Joint,
    private neck: Joint,
  ) {}

  add(side: number, shoulder: Joint, elbow: Joint, hand: Hand, gear: GauntletHandles) {
    this.arms.push(new Arm(side, shoulder, elbow, hand, gear));
  }
  /** by hand, as the game counts them: 1 = his right, which is the model's -X side */
  private arm(hand: number) {
    return this.arms[hand > 0 ? 0 : 1];
  }

  /** What this fighter holds: call every step. */
  hold(kind: number, heat: number, beaming: boolean) {
    this.heat = heat;
    this.beaming = beaming;
    if (kind === this.kind) return;
    this.kind = kind;
    this.taken = 0;
    this.show = 0.55;
  }

  /** is this hand busy, so its thruster is off? (until it is most of the way back down) */
  busy(hand: number) {
    const a = this.arm(hand);
    return this.carrying || a.time > 0 || (a.live && a.swivel.off > 0.5) || (this.show > 0 && (hand > 0 || this.kind === CANNON));
  }
  private carrying = false;

  reset() {
    this.heave = this.show = 0;
    this.carrying = false;
    for (const a of this.arms) {
      a.time = 0;
      a.live = false;
      a.elbow.tense = a.hand.wrist.tense = 1;
    }
  }

  /**
   * Where a shot leaves: the weapon's mouth, or, if the arm is still coming up, where that is
   * about to be.
   */
  mouth(kind: number, hand: number, palm: THREE.Object3D, toward: THREE.Vector3, out: THREE.Vector3) {
    const a = this.arm(hand);
    const g = a.gear;
    if (a.live && a.swivel.off < 0.35) return (kind === CANNON ? g.muzzle : kind === SHOCK && g.mouth ? g.mouth : palm).getWorldPosition(out);
    a.shoulder.obj.getWorldPosition(out);
    return out.addScaledVector(_d.subVectors(toward, out).normalize(), 0.55);
  }

  // ---------------------------------------------------------------- every frame
  /** After the body's pose, before its springs: what elbows, hands and chest should do. */
  pose(dt: number, p: Player, flexL: number, flexR: number) {
    this.time += dt;
    this.taken += dt;
    this.heave -= dt;
    this.carrying = p.hold !== null;
    const calm = p.state === 'hover' || (p.state === 'grounded' && p.speed < 4);
    this.show = calm ? this.show - dt : 0;
    for (const a of this.arms) {
      const s = a.side;
      const wrist = a.hand.wrist;
      a.time -= dt;
      const both = this.kind === CANNON || this.heave > 0;
      const g = this.carrying ? CARRY : this.heave > 0 ? THROW : p.disarmed ? GRIP[this.kind] : GRIP[REPULSOR];
      if (p.aimTime > 0 && (both || p.aimHand === -s)) a.time = Math.max(a.time, p.aimTime + g.linger);
      if (a.time > 0 || this.carrying) {
        a.grip = g;
        // a charging hand draws back a little and trembles
        const charge = p.charging && p.aimHand === -s ? p.charge : 0;
        if (!this.carrying) a.elbow.set(-(g.bend + 0.3 * charge));
        a.elbow.tense = 6;
        wrist.set(0.05 + Math.sin(this.time * 97) * 0.05 * charge * charge, -s * HALF_PI * g.turn, s * HALF_PI * g.flex);
        wrist.tense = 3;
        a.hand.curl = g.curl;
        continue;
      }
      a.elbow.tense = wrist.tense = 1;
      wrist.set(0.05, 0, s * HALF_PI * (s < 0 ? flexL : flexR));
      if (this.show > 0 && (s < 0 || this.kind === CANNON)) {
        // took up another weapon: a look at it as it unfolds
        a.shoulder.set(-0.7, 0, s * 0.16);
        a.elbow.set(-1.5);
        a.elbow.tense = 3;
        wrist.set(0.05, -s * 0.6, 0);
        a.hand.curl = 1.4;
      }
    }
    const [l, r] = this.arms;
    if (this.heave > 0) {
      // the whole body goes into a throw
      const k = clamp(this.heave / 0.45, 0, 1);
      this.spine.target.x += 0.7 * k;
      this.neck.target.x -= 0.45 * k;
    } else if (this.carrying && this.wound > 0) {
      // bent back like a bow
      this.wound -= dt;
      this.spine.target.x -= 0.5;
      this.neck.target.x += 0.25;
    } else if (!this.carrying) {
      // the shoulder that shoots goes forward; the free arm balances it, further for the beam
      for (const [a, o] of [[l, r], [r, l]]) {
        if (a.time <= 0 || o.time > 0) continue;
        this.spine.target.y -= a.side * 0.15;
        const k = this.beaming ? 1 : 0.35;
        o.shoulder.target.x += 0.5 * k;
        o.shoulder.target.z += o.side * 0.12 * k;
      }
      if (this.beaming) this.spine.target.x += 0.09;
    }
  }

  /** After the springs: swings the arms that hold something up onto their goal, moves the parts. */
  aim(dt: number, p: Player, root: THREE.Object3D, chest: THREE.Object3D) {
    _chestQ.multiplyQuaternions(root.quaternion, chest.quaternion);
    _inv.copy(_chestQ).invert();
    for (const a of this.arms) {
      const up = a.time > 0 || this.carrying;
      if (!up && !a.live) continue;
      const joint = a.shoulder.obj;
      a.wake();
      if (up) {
        const g = a.grip;
        // from the shoulder, seen from the chest
        _s.copy(joint.position).applyQuaternion(chest.quaternion).add(chest.position).multiply(root.scale).applyQuaternion(root.quaternion).add(root.position);
        _d.subVectors(p.hold ?? p.aimTarget, _s).applyQuaternion(_inv);
        let rise = g.loft + (g.flex > 0.4 ? (1 - g.flex) * HALF_PI : 0);
        if (this.carrying) {
          // hands apart under the load, elbows bent as much as it takes
          _d.x += a.side * 0.4;
          const A = RIG.upperArm;
          const far = clamp(_d.length(), 0.2, A + TO_PALM - 0.004);
          const bend = Math.PI - Math.acos(clamp((A * A + TO_PALM * TO_PALM - far * far) / (2 * A * TO_PALM), -1, 1));
          rise = bend - Math.acos(clamp((A * A + far * far - TO_PALM * TO_PALM) / (2 * A * far), -1, 1));
          a.elbow.force(-bend, 0, 0, 1 - Math.exp(-28 * dt));
        } else {
          // kicked, the hand comes straight back: the elbow sinks and the forearm tips up
          rise += (-a.elbow.angle.x - g.bend) * 0.5;
          const shake = this.beaming ? 0.012 : p.charging ? 0.012 * p.charge * p.charge : 0.002;
          const far = _d.length();
          _d.x += Math.sin(this.time * 83 + a.side) * shake * far;
          _d.y += Math.sin(this.time * 67 + a.side * 2) * shake * far;
        }
        if (_d.lengthSq() < 0.01) _d.set(0, 0, 1);
        _d.normalize();
        // never through his own chest
        _d.x = a.side * Math.max(a.side * _d.x, -0.55);
        if (Math.abs(_d.y) < 0.8) _d.z = Math.max(_d.z, -0.2);
        this.point(a, _d.normalize(), rise, -a.elbow.angle.x, _goal);
        a.swivel.step(dt, _goal, this.carrying ? 42 : this.heave > 0 ? 22 : 34, 0.66);
      } else {
        a.swivel.step(dt, _goal.copy(joint.quaternion), 15, 0.8);
        if (a.swivel.off < 0.03 && a.swivel.w.lengthSq() < 0.1) {
          a.live = false;
          continue;
        }
      }
      joint.quaternion.copy(a.swivel.q);
    }
    this.parts(dt);
  }

  /**
   * The upper arm's rotation (in the chest's space) that sends the forearm along d, tipped up
   * by `rise`, with the elbow bent by `bend` and hanging the way elbows hang.
   */
  private point(a: Arm, d: THREE.Vector3, rise: number, bend: number, out: THREE.Quaternion) {
    const s = a.side;
    // down and a little out; reaching down it goes back, reaching up it goes wide
    if (d.y < 0) _p.set(s * 0.6, 0, -0.8);
    else _p.set(s * 0.85, 0, 0.5);
    _p.lerp(_y.set(s * 0.45, -1, -0.1), 1 - smoothstep(Math.abs(d.y), 0.35, 0.92));
    _p.addScaledVector(d, -_p.dot(d)).normalize();
    const cr = Math.cos(rise);
    const sr = Math.sin(rise);
    _f.copy(d).multiplyScalar(cr).addScaledVector(_p, -sr); // the forearm
    _p.multiplyScalar(cr).addScaledVector(d, sr); // square to it, to the elbow's side
    const cb = Math.cos(bend);
    const sb = Math.sin(bend);
    _y.copy(_f).multiplyScalar(-cb).addScaledVector(_p, -sb); // back up the upper arm
    _z.copy(_f).multiplyScalar(sb).addScaledVector(_p, -cb);
    a.hinge.copy(_x.crossVectors(_y, _z));
    out.setFromRotationMatrix(_m.makeBasis(_x, _y, _z));
  }

  // ---------------------------------------------------------------- what happens to them
  /** It went off (power 1: a full blast, or one round, one grenade, one pulse of the beam). */
  fired(kind: number, hand: number, power: number) {
    const a = this.arm(hand);
    const K = KICK[kind];
    const k = Math.pow(power, 0.6);
    a.wake();
    a.swivel.w.addScaledVector(a.hinge, -K.climb * k);
    a.swivel.w.y += (Math.random() - 0.5) * K.climb * 0.5 * k;
    a.elbow.vel.x -= K.elbow * k * (0.85 + Math.random() * 0.3);
    a.hand.wrist.vel.z += a.side * K.wrist * k;
    this.spine.vel.y += a.side * K.twist * k;
    this.spine.vel.x -= K.back * k;
    this.neck.vel.x += K.back * 0.7 * k;
    this.neck.vel.y -= a.side * K.twist * 0.5 * k;
    if (kind === CANNON) a.slide.x = 1;
    else if (kind === SHOCK) this.tube.x = 1;
  }

  /** Swings back before a throw, for this long (s). */
  windUp(time: number) {
    this.wound = time;
  }
  private wound = 0;
  /** in the middle of a throw */
  get heaving() {
    return this.wound > 0 || this.heave > 0;
  }

  /** Let go of a load, that way. */
  threw() {
    this.heave = 0.45;
    this.wound = 0;
    this.carrying = false;
    for (const a of this.arms) a.time = 0.45;
  }

  /** The parts in the forearms: out, back in, turning, kicking, glowing. */
  parts(dt: number) {
    const lift = this.lift;
    for (const a of this.arms) {
      const g = a.gear;
      const out = a.gun.step(dt, this.kind === CANNON ? 1 : 0);
      const back = a.slide.step(dt, 0);
      g.gun.position.set(0, 0.009 * back, lerp(-0.004, 0.077 + lift, out));
      g.barrels.position.y = 0.13 * (1 - out);
      g.slide.position.y = 0.034 * back;
      // the barrels wind up at once and run down slowly
      const want = this.kind === CANNON && a.time > 0 ? 46 : 0;
      a.spin += (want - a.spin) * (1 - Math.exp(-(want > a.spin ? 10 : 1.7) * dt));
      a.turn = (a.turn + a.spin * dt) % (Math.PI * 2);
      g.barrels.rotation.y = a.turn;
    }
    const right = this.arm(1);
    const g = right.gear;
    const on = this.kind === BEAM;
    g.claws.forEach((c, i) => {
      // one after the other: open like a flower, closed round the hand to fire
      const x = this.claws[i].step(dt, on && this.taken > i * 0.06 ? (right.time > 0 ? 1 : 0.84) : !on && this.taken < i * 0.05 ? 0.84 : 0);
      c.rotation.x = lerp(-3.06, 0.04, x) + (this.beaming ? Math.sin(this.time * 61 + i * 2) * 0.035 : 0);
      c.position.z = lerp(0.024, 0.056 + lift, clamp(x * 1.7, 0, 1.1));
    });
    g.sledge!.position.z = lerp(-0.012, 0.068 + lift, this.sledge.step(dt, this.kind === SHOCK ? 1 : 0));
    g.tube!.position.y = 0.055 * this.tube.step(dt, 0);

    // hot metal: quick to glow, slow to cool
    this.hot += (this.heat - this.hot) * (1 - Math.exp(-(this.heat > this.hot ? 8 : 0.7) * dt));
    // (dull red, then orange, then yellow)
    this.M.barrel.emissive.setRGB(1, 0.05 + 0.4 * this.hot * this.hot, 0.05 * this.hot * this.hot);
    this.M.barrel.emissiveIntensity = this.hot * this.hot * 2.2;
  }

  /** the parts that move by themselves (for baking the suit) */
  get moving(): THREE.Object3D[] {
    return this.arms.flatMap(({ gear: g }) => [g.gun, g.barrels, g.slide, ...g.claws, ...(g.sledge ? [g.sledge, g.tube!] : [])]);
  }
  /** how fast the cannons turn, 0..1 (for the sound) */
  get whirl() {
    return Math.max(this.arms[0].spin, this.arms[1].spin) / 46;
  }
}
