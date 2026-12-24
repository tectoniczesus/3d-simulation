import * as THREE from 'three';
import { CONFIG } from '../config';
import type { Controls } from '../core/Input';
import { makeContacts, makeRayHit, type World } from '../world/Collision';
import { J, Ragdoll } from './Ragdoll';

export type PlayerState =
  | 'grounded' // walking / running
  | 'landing' // hero landing pose after a powered touchdown
  | 'rolling' // unpowered medium-hard landing
  | 'airborne' // thrusters off, falling
  | 'freefall' // thrusters off, falling fast from high up
  | 'hover' // thrusters holding you in the air
  | 'flight' // fast forward flight
  | 'ragdoll';

/** What the player needs to know about the camera. */
export interface View {
  yaw: number;
  position: THREE.Vector3;
  forward: THREE.Vector3;
}

/** Body center height above the feet. */
export const BODY_CENTER = 0.95;

/** A repulsor shot, for effects and sound. */
export interface RepulsorShot {
  /** what was hit: an index into the world's boxes, -1 for ground or nothing, -2 for something moving, -3 for someone */
  box: number;
  origin: THREE.Vector3;
  end: THREE.Vector3;
  /** surface normal at the hit, or null if it flew off into the sky */
  normal: THREE.Vector3 | null;
  /** 0.35 (tap) .. 1 (full charge) */
  power: number;
  /** -1 left hand, 1 right hand */
  hand: number;
  /** whoever it hit (box is -3 then) */
  victim: unknown;
}

/** Someone in the way of a shot: how far along the ray, and who. */
export interface BodyHit {
  dist: number;
  who: unknown;
}

/** Thrown forward by a dive, instead of flying by hand (see combat/Moves.ts). */
export interface Rush {
  /** the speed it is heading for, and how hard it gets there (m/s^2) */
  vel: THREE.Vector3;
  accel: number;
  time: number;
  /** fastest so far */
  peak: number;
  /** ran into a wall */
  blocked: boolean;
  /** about to hit the ground: swinging round to come down feet first, 0..1 */
  flip: number;
}

const UP = new THREE.Vector3(0, 1, 0);
const DOWN = new THREE.Vector3(0, -1, 0);
const _wish = new THREE.Vector3();
const _preVel = new THREE.Vector3();
const _acc = new THREE.Vector3();
const _tmp = new THREE.Vector3();
const _tmp2 = new THREE.Vector3();
const _up = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _center = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _hit = makeRayHit();
const _part = makeContacts();
const _before = new THREE.Vector3();
const _n = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _qFlight = new THREE.Quaternion();
const _bm = new THREE.Matrix4();
const _bx = new THREE.Vector3();

/** Quaternion for a body whose head points along up and chest along fwd (fwd is made perpendicular). */
function basisQuat(up: THREE.Vector3, fwd: THREE.Vector3, out: THREE.Quaternion) {
  const f = fwd.clone().addScaledVector(up, -fwd.dot(up)).normalize();
  _bx.crossVectors(up, f).normalize();
  _bm.makeBasis(_bx, up, f);
  return out.setFromRotationMatrix(_bm);
}
const _rq = new THREE.Quaternion();
const _prevVelDir = new THREE.Vector3();

/** Rotates unit vector v toward unit vector target by at most maxAngle radians (a true rotation, not a blend). */
function rotateToward(v: THREE.Vector3, target: THREE.Vector3, maxAngle: number) {
  const cos = THREE.MathUtils.clamp(v.dot(target), -1, 1);
  const angle = Math.acos(cos);
  if (angle < 1e-5) return;
  if (angle <= maxAngle) {
    v.copy(target);
    return;
  }
  _axis.crossVectors(v, target);
  if (_axis.lengthSq() < 1e-8) _axis.set(0, 1, 0); // exactly opposite: turn around the vertical
  _rq.setFromAxisAngle(_axis.normalize(), maxAngle);
  v.applyQuaternion(_rq).normalize();
}

export class Player {
  readonly pos = new THREE.Vector3();
  readonly prevPos = new THREE.Vector3();
  readonly vel = new THREE.Vector3();
  /** horizontal direction the body faces */
  readonly facing = new THREE.Vector3(0, 0, -1);
  state: PlayerState = 'airborne';

  readonly ragdoll = new Ragdoll();
  readonly contacts = makeContacts();

  /** direction the body points in flight (head first) */
  readonly flightDir = new THREE.Vector3(0, 0, -1);
  /** bank (roll) angle in flight, radians */
  bank = 0;
  /** air brake flaps, 0 = closed, 1 = fully open */
  airbrake = 0;
  /** thrown off balance by a blast: 1 = badly, 0 = steady */
  shaken = 0;
  /** skidding to a stop on foot, 0..1 */
  skid = 0;
  /** how he comes down hard: in a crouch, with a fist to the ground, or sliding; out of a dive it takes longer */
  landStyle: 'crouch' | 'fist' | 'slide' = 'fist';
  landTime = 0.55;
  /** touchdown: fall speed (m/s) */
  onLand: (impact: number) => void = () => {};
  /** how many g you're pulling in a turn (1 = straight and level) */
  gLoad = 1;
  /** thruster output for effects: ~1 = holding your weight, more = pushing hard */
  thrust = 0;
  boosting = false;
  /** air-braking in flight (S) */
  braking = false;
  /** 0 = head-first flight, 1 = fully flared upright (feet first) for braking */
  brakeBlend = 0;
  /** how far the body leans back from vertical while flaring (radians) */
  brakeLean = 0;
  /** hover started by jumping off the ground (the visual plays a push-off crouch) */
  tookOff = false;
  /** acceleration the hover thrusters are producing (for leaning the body) */
  readonly hoverAccel = new THREE.Vector3();

  /** current thruster output in flight (spools toward the target) */
  private flightThrust = 0;
  /** 0..1 how spooled-up the hover thrusters are (after ignition) */
  private spool = 0;
  /** true while flying too sideways for the lift to hold */
  stalling = false;
  private gustTime = Math.random() * 100;

  // repulsors
  charging = false;
  /** 0..1 while charging */
  charge = 0;
  private repulsorCooldown = 0;
  private nextHand = 1;
  /** where the aiming arm points (and for how much longer), -1/1 = which hand */
  readonly aimTarget = new THREE.Vector3();
  aimTime = 0;
  aimHand = 1;
  onRepulsor: (shot: RepulsorShot) => void = () => {};
  /** called when the thrusters light up (for the ignition burst) */
  onIgnite: () => void = () => {};

  /** above the sound barrier (since the boom) */
  supersonic = false;
  private hoverForwardTime = 0;
  private ragdollHinted = false;

  /** time since the state last changed (for animation) */
  stateTime = 0;
  onMessage: (text: string) => void = () => {};
  /** called with the impact speed (m/s) on hard landings / hits, for camera shake */
  onImpact: (speed: number) => void = () => {};
  /** a hit that can damage the suit: the velocity going into it (world space) and the impact speed */
  onHit: (vel: THREE.Vector3, speed: number, brokeThrough?: boolean) => void = () => {};
  /** grinding along a wall, a roof or the road: 0..1, fading out just after contact... */
  scrape = 0;
  /** ...and which way that surface faces */
  readonly scrapeNormal = new THREE.Vector3(0, 1, 0);
  /** called on respawn */
  onRespawn: () => void = () => {};
  /** thruster output, 0..1 (damaged thrusters deliver less) */
  power = 1;
  onSonicBoom: () => void = () => {};
  /** other fighters a shot can hit (set by combat/Combat.ts) */
  findBody: (from: THREE.Vector3, dir: THREE.Vector3, range: number) => BodyHit | null = () => null;
  /** another weapon is in hand: the repulsor doesn't fire */
  disarmed = false;
  /** a faster engine: speed times this, in hover and flight (not at full boost) */
  quick = 1;
  rush: Rush | null = null;
  /** came down out of a dive at this speed */
  onSlam: (speed: number) => void = () => {};
  /** both hands reach for this (something carried) */
  hold: THREE.Vector3 | null = null;
  /** aim assist: the middle of whoever is close enough to the crosshair to be meant */
  assist: (view: View) => THREE.Vector3 | null = () => null;

  constructor(
    private world: World,
    private spawn: THREE.Vector3,
  ) {
    this.respawn();
  }

  get speed() {
    return this.vel.length();
  }

  /** thrusters running? */
  get powered() {
    return this.state === 'hover' || this.state === 'flight';
  }

  respawn() {
    this.rush = null;
    this.shaken = this.skid = 0;
    this.onRespawn();
    this.pos.copy(this.spawn);
    this.prevPos.copy(this.spawn);
    this.vel.set(0, 0, 0);
    this.bank = 0;
    this.setState('airborne');
  }

  /** Puts him in the air at `at`, already flying at `vel`. */
  launch(at: THREE.Vector3, vel: THREE.Vector3) {
    this.pos.copy(at);
    this.prevPos.copy(at);
    this.vel.copy(vel);
    this.flightDir.copy(vel).normalize();
    this.facing.set(vel.x, 0, vel.z).normalize();
    this.bank = 0;
    this.charging = false;
    this.setState('flight');
  }

  private setState(s: PlayerState) {
    if (s === this.state) return;
    const wasPowered = this.powered;
    this.stateTime = 0;
    this.state = s;
    if (!wasPowered && this.powered) {
      this.spool = 0;
      this.flightThrust = 0;
      this.onIgnite();
    }
    this.stalling = false;
    this.tookOff = false;
    if (s !== 'flight') {
      this.brakeBlend = 0;
      this.gLoad = 1;
      this.braking = false;
    }
  }

  step(dt: number, input: Controls, view: View) {
    this.stateTime += dt;
    this.scrape = Math.max(0, this.scrape - dt * 5);
    this.shaken = Math.max(0, this.shaken - dt / CONFIG.flight.shakeTime);
    if (this.state !== 'grounded') this.skid = 0;
    // the suit won't stand on the sea: touching down on water relights the thrusters
    // (standing on a pier is fine)
    if ((this.state === 'grounded' || this.state === 'landing' || this.state === 'rolling') && this.world.isWater(this.pos.x, this.pos.z) && this.pos.y < 0) {
      this.onMessage('Over water: thrusters on');
      this.takeoff();
    }
    // flaps fold away once you're out of flight
    if (this.state !== 'flight') this.airbrake = Math.max(0, this.airbrake - dt / CONFIG.flight.airbrakeCloseTime);
    if (input.wasPressed('KeyR')) {
      this.respawn();
      return;
    }
    if (this.state === 'ragdoll') {
      this.stepRagdoll(dt, input);
      return;
    }
    if (input.wasPressed('KeyG')) {
      this.startRagdoll(this.vel, dt);
      return;
    }

    if (this.rush) {
      this.aimTime -= dt;
      this.stepRush(dt, this.rush);
      return;
    }

    this.updateRepulsor(dt, input, view);
    if ((this.state as PlayerState) === 'ragdoll') return; // a blast can knock you over

    // camera-relative movement input (horizontal, length 0..1)
    const f = (input.isDown('KeyW') ? 1 : 0) - (input.isDown('KeyS') ? 1 : 0);
    const s = (input.isDown('KeyD') ? 1 : 0) - (input.isDown('KeyA') ? 1 : 0);
    const sy = Math.sin(view.yaw);
    const cy = Math.cos(view.yaw);
    _wish.set(-sy * f + cy * s, 0, -cy * f - sy * s);
    if (_wish.lengthSq() > 1) _wish.normalize();

    // F: cut / relight the thrusters
    if (input.wasPressed('KeyF')) {
      if (this.powered) {
        this.bank = 0;
        this.setState('airborne');
        this.onMessage('Thrusters off');
      } else if (this.state === 'airborne' || this.state === 'freefall') {
        this.ignite();
      }
    }

    this.thrust = 0;
    this.boosting = false;
    this.braking = false;
    this.spool = Math.min(1, this.spool + dt / CONFIG.flight.spoolTime);
    switch (this.state) {
      case 'hover':
        this.stepHover(dt, input, view, _wish);
        break;
      case 'flight':
        this.stepFlight(dt, input, view, s);
        break;
      case 'landing':
        this.stepLanding(dt, input, _wish);
        break;
      default:
        this.stepFree(dt, input, _wish);
    }

    // sonic boom when crossing the "sound barrier"
    const sp = this.vel.length();
    if (!this.supersonic && sp > CONFIG.flight.soundBarrier && this.powered) {
      this.supersonic = true;
      this.onSonicBoom();
    } else if (this.supersonic && sp < CONFIG.flight.soundBarrier * 0.9) {
      this.supersonic = false;
    }

    // which way the body faces
    if ((this.state as PlayerState) === 'ragdoll') return; // (state may change inside the steps above)
    if (this.state === 'hover' || this.state === 'landing' || this.aimTime > 0) {
      // hovering (or shooting): face where the camera looks
      _tmp.set(-sy, 0, -cy);
      this.facing.lerp(_tmp, Math.min(1, dt * 8)).normalize();
    } else if (this.state === 'flight') {
      _tmp.set(this.flightDir.x, 0, this.flightDir.z);
      if (_tmp.lengthSq() > 0.01) this.facing.copy(_tmp.normalize());
    } else {
      _tmp.set(this.vel.x, 0, this.vel.z);
      if (_tmp.lengthSq() > 1) this.facing.lerp(_tmp.normalize(), Math.min(1, dt * 10)).normalize();
      else if (_wish.lengthSq() > 0.01) this.facing.lerp(_wish, Math.min(1, dt * 10)).normalize();
    }
  }

  /** Off in a dive. */
  startRush(vel: THREE.Vector3, accel: number): Rush {
    this.bank = 0;
    this.charging = false;
    this.charge = 0;
    if (this.state === 'grounded' || this.state === 'landing' || this.state === 'rolling') this.pos.y += 0.05;
    this.setState('flight');
    this.brakeBlend = 0;
    return (this.rush = { vel: vel.clone(), accel, time: 0, peak: 0, blocked: false, flip: 0 });
  }

  /** Back to flying by hand. */
  endRush() {
    this.rush = null;
  }

  /** Nothing knocks you out on the way: walls are slid along, cars and signs burst. */
  private stepRush(dt: number, r: Rush) {
    const P = CONFIG.player;
    r.time += dt;
    this.braking = this.stalling = false;
    this.brakeBlend = 0;
    this.boosting = true;
    this.thrust = 3;
    _acc.subVectors(r.vel, this.vel);
    if (_acc.length() > r.accel * dt) _acc.setLength(r.accel * dt);
    this.vel.add(_acc);
    r.peak = Math.max(r.peak, this.vel.length());
    if (this.vel.lengthSq() > 1) this.flightDir.copy(this.vel).normalize();
    _tmp.set(this.flightDir.x, 0, this.flightDir.z);
    if (_tmp.lengthSq() > 0.01) this.facing.copy(_tmp.normalize());
    // head first all the way, and round to the feet in the last moment
    const sp = this.vel.length();
    _tmp.set(this.pos.x, this.pos.y + BODY_CENTER, this.pos.z);
    const left = sp > 20 && this.vel.y < 0 && this.world.raycast(_tmp, this.flightDir, sp * 0.3, _hit) ? _hit.dist / sp : 1;
    r.flip = THREE.MathUtils.clamp(Math.max(r.flip - dt * 6, 1 - (left - 0.06) / 0.2), 0, 1);
    this.clearContacts();
    const steps = this.moveSteps(dt);
    for (let i = 0; i < steps; i++) {
      this.pos.addScaledVector(this.vel, dt / steps);
      _before.copy(this.vel);
      this.world.resolveCapsule(this.pos, this.vel, P.radius, P.height, _part);
      this.addContacts();
      if (_part.broke > 0) {
        this.onImpact(Math.min(30, _part.broke));
        continue;
      }
      if (_part.wall) r.blocked = true;
      if (!_part.ground) continue;
      const speed = Math.max(r.peak * 0.9, _before.length()); // (a car in the way doesn't soften it)
      this.rush = null;
      this.vel.set(0, 0, 0);
      this.touchDown('fist', 0.75);
      this.onSlam(speed);
      return;
    }
  }

  /**
   * How the body should be oriented right now (also used to spawn the ragdoll
   * in the same pose). Local +Y = head, +Z = chest/facing.
   */
  bodyRotation(out: THREE.Quaternion) {
    const v = this.vel;
    const speed = v.length();
    _up.copy(UP);
    _fwd.copy(this.facing);
    switch (this.state) {
      case 'hover': {
        // lean into the thrust, like a helicopter
        const g = CONFIG.gravity;
        _up.set(this.hoverAccel.x / g, 1, this.hoverAccel.z / g);
        const lean = Math.hypot(_up.x, _up.z);
        const maxLean = Math.tan(CONFIG.flight.brakeLeanMin);
        if (lean > maxLean) {
          _up.x *= maxLean / lean;
          _up.z *= maxLean / lean;
        }
        _up.normalize();
        break;
      }
      case 'flight': {
        // superhero pose: head first along the flight direction, chest to the ground, banked into turns
        _up.copy(this.flightDir);
        _fwd.copy(UP).addScaledVector(_up, -UP.dot(_up));
        if (_fwd.lengthSq() < 1e-3) _fwd.copy(this.facing).negate().addScaledVector(_up, -this.facing.dot(_up));
        _fwd.normalize().negate(); // chest faces away from the sky
        _tmp.crossVectors(_up, _fwd);
        _fwd.multiplyScalar(Math.cos(this.bank)).addScaledVector(_tmp, Math.sin(this.bank));
        if (this.brakeBlend > 0.001) {
          // flare: swing upright, chest toward the direction of travel, leaning back
          // so boots and palms fire forward against your motion
          const b = this.brakeBlend * this.brakeBlend * (3 - 2 * this.brakeBlend); // smoothstep
          basisQuat(_up, _fwd, _qFlight);
          _tmp.set(v.x, 0, v.z);
          if (_tmp.lengthSq() < 0.01) _tmp.copy(this.facing);
          _tmp.normalize();
          _up.copy(UP).multiplyScalar(Math.cos(this.brakeLean)).addScaledVector(_tmp, -Math.sin(this.brakeLean));
          _fwd.copy(_tmp).multiplyScalar(Math.cos(this.brakeLean)).addScaledVector(UP, Math.sin(this.brakeLean));
          basisQuat(_up, _fwd, out);
          return out.slerp(_qFlight.clone(), 1 - b).normalize();
        }
        if (this.rush && this.rush.flip > 0) {
          basisQuat(_up, _fwd, _qFlight);
          basisQuat(_up.copy(UP).addScaledVector(this.facing, -0.25).normalize(), _fwd.copy(this.facing), out);
          return out.slerp(_qFlight.clone(), 1 - this.rush.flip).normalize();
        }
        break;
      }
      case 'freefall':
        _up.copy(this.facing); // belly down, head toward where you're going
        _up.y = -0.25;
        _up.normalize();
        _fwd.copy(DOWN);
        break;
      case 'airborne':
        if (speed > 5) _up.set(v.x * 0.15, 1, v.z * 0.15).normalize(); // lean with the fall
        break;
    }
    _fwd.addScaledVector(_up, -_fwd.dot(_up));
    if (_fwd.lengthSq() < 1e-4) _fwd.copy(this.facing).addScaledVector(_up, -this.facing.dot(_up));
    if (_fwd.lengthSq() < 1e-4) _fwd.set(0, 0, 1).addScaledVector(_up, -_up.z);
    _fwd.normalize();
    _right.crossVectors(_up, _fwd).normalize();
    _m.makeBasis(_right, _up, _fwd);
    return out.setFromRotationMatrix(_m);
  }

  // ---------------------------------------------------------------- thrusters
  /** Light the thrusters in the air: moving fast = keep flying, slow = hover. */
  private ignite() {
    const hs = Math.hypot(this.vel.x, this.vel.z);
    if (hs > CONFIG.flight.stallSpeed * 2) {
      this.flightDir.copy(this.vel).normalize();
      this.setState('flight');
    } else {
      this.setState('hover');
    }
  }

  private takeoff() {
    this.vel.y = CONFIG.flight.takeoffSpeed;
    this.pos.y += 0.05;
    this.setState('hover');
    this.tookOff = true;
  }

  private stepHover(dt: number, input: Controls, view: View, wish: THREE.Vector3) {
    const F = CONFIG.flight;
    const g = CONFIG.gravity;

    // Shift: burst forward into flight in the aim direction
    if (input.wasPressed('ShiftLeft') || input.wasPressed('ShiftRight')) {
      this.flightDir.copy(view.forward);
      this.vel.addScaledVector(view.forward, F.burstSpeed);
      this.setState('flight');
      this.onImpact(12);
      return;
    }
    // holding W for a moment tips you into forward flight
    this.hoverForwardTime = input.isDown('KeyW') ? this.hoverForwardTime + dt : 0;
    if (this.hoverForwardTime > F.hoverToFlightTime) {
      this.hoverForwardTime = 0;
      this.flightDir.copy(view.forward);
      this.setState('flight');
      return;
    }

    // the thrusters steer toward a target velocity (with limited force = momentum)
    const vy = input.isDown('Space') ? F.hoverClimb : input.isDown('KeyC') ? -F.hoverDescend : 0;
    _acc.set(wish.x * F.hoverSpeed * this.quick - this.vel.x, vy * this.quick - this.vel.y, wish.z * F.hoverSpeed * this.quick - this.vel.z);
    _acc.multiplyScalar(F.hoverGain);
    // thrusters spool up after ignition, so the catch isn't instant
    const maxAccel = F.hoverMaxAccel * this.quick * (0.25 + 0.75 * this.spool) * (0.6 + 0.4 * this.power) * (1 - 0.65 * this.shaken);
    if (_acc.length() > maxAccel) _acc.setLength(maxAccel);
    this.hoverAccel.lerp(_acc, Math.min(1, dt * 6));
    this.thrust = Math.min(3, _tmp.copy(_acc).setY(_acc.y + g).length() / g);

    // a little bob so hovering looks alive
    _acc.y += Math.sin(this.stateTime * 2.2) * 0.6;
    this.vel.addScaledVector(_acc, dt);
    this.vel.multiplyScalar(Math.max(0, 1 - F.hoverDrag * this.vel.length() * dt));

    if (this.movePowered(dt)) return;
    const c = this.contacts;
    if (c.ground && this.vel.y <= 0.01 && !input.isDown('Space')) this.landPowered(_preVel);
  }

  private stepFlight(dt: number, input: Controls, view: View, strafe: number) {
    const F = CONFIG.flight;
    const g = CONFIG.gravity;
    const sp = this.vel.length();

    // turn the body toward where you aim, limited by a turn rate (slower at high speed)
    const dot = THREE.MathUtils.clamp(this.flightDir.dot(view.forward), -1, 1);
    const angle = Math.acos(dot);
    // at high speed, whipping the aim far off course yanks the body around faster than
    // your momentum can follow: gentle turns carve, violent ones stall and bleed speed
    const yank = 1 + Math.max(0, angle - F.yankAngle) * F.yankFactor * THREE.MathUtils.clamp((sp - 60) / 40, 0, 1);
    const baseRate = THREE.MathUtils.lerp(F.turnRateLow, F.turnRateHigh, Math.min(1, sp / 120)) * (1 - 0.5 * this.shaken);
    const prevYaw = Math.atan2(this.flightDir.x, this.flightDir.z);
    rotateToward(this.flightDir, view.forward, baseRate * yank * dt);
    let dYaw = Math.atan2(this.flightDir.x, this.flightDir.z) - prevYaw;
    if (dYaw > Math.PI) dYaw -= 2 * Math.PI;
    if (dYaw < -Math.PI) dYaw += 2 * Math.PI;
    const wReq = dYaw / dt; // yaw rate you're asking for
    const cosP = Math.max(0.2, Math.hypot(this.flightDir.x, this.flightDir.z));

    // banked turn: roll toward the bank a coordinated turn at this rate needs
    // (tan(bank) = sideways pull / g); at low speed the bank is just for show
    const h = THREE.MathUtils.clamp((sp - F.bankSpeed) / 30, 0, 1);
    const coordinated = -Math.sign(wReq) * Math.atan(Math.abs(sp * wReq * cosP) / g);
    const casual = -wReq * 0.45;
    const bankTarget = THREE.MathUtils.clamp(THREE.MathUtils.lerp(casual, coordinated, h) + strafe * 0.35, -F.bankMax, F.bankMax);
    // the heavy suit rolls at a limited rate
    const roll = THREE.MathUtils.clamp((bankTarget - this.bank) * 8 * dt, -F.rollRate * dt, F.rollRate * dt);
    this.bank += roll;
    // how hard can you turn right now? Lift tilted by the bank provides the sideways pull
    const sameWay = Math.sign(this.bank) === -Math.sign(wReq);
    const tanB = sameWay ? Math.tan(Math.min(Math.abs(this.bank), F.bankMax)) : 0;
    const aAvail = g * Math.min(F.maxTurnG, F.flatTurnG + tanB);
    const wAvail = aAvail / Math.max(1, sp * cosP);
    // unless you're yanking, the body only turns as fast as the bank lets the path follow
    if (h > 0) {
      const lim = wAvail * 1.1 + (yank - 1) * baseRate * 2 + (1 - h) * baseRate * 2;
      if (Math.abs(wReq) > lim) {
        const yaw = prevYaw + Math.sign(dYaw) * lim * dt;
        const hl = Math.sqrt(Math.max(0, 1 - this.flightDir.y * this.flightDir.y));
        this.flightDir.set(Math.sin(yaw) * hl, this.flightDir.y, Math.cos(yaw) * hl).normalize();
      }
    }

    // thrust along the body
    const braking = input.isDown('KeyS');
    this.braking = braking;
    // the flare takes a moment to swing into (and out of)
    this.brakeBlend = THREE.MathUtils.clamp(this.brakeBlend + (braking ? dt : -dt * 1.5) / F.brakeBlendTime, 0, 1);
    const bb = this.brakeBlend;
    this.brakeLean = THREE.MathUtils.lerp(F.brakeLeanMin, F.brakeLeanMax, THREE.MathUtils.clamp((sp - F.brakeExitSpeed) / 80, 0, 1));
    this.boosting = !braking && (input.isDown('ShiftLeft') || input.isDown('ShiftRight'));
    // air brakes: open with S; in a sharp turn at speed they open partway by themselves,
    // because slowing down tightens the turn (turn rate = pull / speed); boost closes them
    const assist = F.airbrakeTurnAssist * THREE.MathUtils.clamp((angle - 0.5) * 1.2, 0, 1) * THREE.MathUtils.clamp((sp - 50) / 30, 0, 1);
    const abCmd = braking ? 1 : this.boosting ? 0 : assist;
    const abRate = abCmd > this.airbrake ? 1 / F.airbrakeOpenTime : 1 / F.airbrakeCloseTime;
    this.airbrake += THREE.MathUtils.clamp(abCmd - this.airbrake, -abRate * dt, abRate * dt);
    const target = braking ? 0 : this.boosting ? F.boostThrust : input.isDown('KeyW') ? F.highThrust : F.cruiseThrust;
    // thrust spools toward the target instead of jumping (boost takes longer to wind up)
    const spoolTime = target > this.flightThrust && this.boosting ? F.boostSpoolTime : F.spoolTime;
    this.flightThrust += (target - this.flightThrust) * Math.min(1, dt / spoolTime);
    const thrust = this.flightThrust * (1 - 0.5 * this.shaken);
    // reverse thrust while flared: the suit holds you up (g) and the lean turns the
    // rest into braking, g*tan(lean) - exactly what a body leaning that far can push
    const reverse = g / Math.cos(this.brakeLean);
    this.thrust = THREE.MathUtils.lerp(Math.min(3, thrust / F.cruiseThrust), reverse / g, bb);
    _acc.copy(this.flightDir).multiplyScalar(thrust * (1 - bb) * this.power * (this.boosting ? 1 : this.quick * this.quick)); // (drag grows with speed squared)
    if (bb > 0 && sp > 0.5) {
      _tmp.copy(this.vel).divideScalar(sp);
      _acc.addScaledVector(_tmp, -g * Math.tan(this.brakeLean) * bb);
    }

    // strafe and vertical nudges
    _right.crossVectors(this.flightDir, UP);
    if (_right.lengthSq() > 1e-4) _acc.addScaledVector(_right.normalize(), strafe * F.strafeAccel);
    if (input.isDown('Space')) _acc.y += F.verticalAccel;
    if (input.isDown('KeyC')) _acc.y -= F.verticalAccel;

    // gravity: fully felt along your path (dive = speed up, climb = slow down);
    // across your path the suit's lift and thrusters cancel most of it
    const gAlong = -g * this.flightDir.y;
    _tmp2.set(0, -g, 0).addScaledVector(this.flightDir, -gAlong); // gravity across the path
    // (while flared the thrusters carry your weight instead)
    _acc.addScaledVector(_tmp2, (1 - F.gravityComp) * (1 - bb));
    _acc.addScaledVector(this.flightDir, gAlong * F.gravityAlong * (1 - bb));

    // drag: the upright body catches far more air than head-first; extra when stalled
    const k = F.drag * (1 + (F.brakeDragMult - 1) * bb) * (1 + F.airbrakeDrag * this.airbrake) * (this.stalling ? F.stallDragMult : 1);
    _acc.addScaledVector(this.vel, -k * sp);

    // turbulence: smooth random gusts that grow with speed
    this.gustTime += dt;
    const gt = this.gustTime;
    const gust = F.turbulence * (sp / 100) * (this.stalling ? 4 : 1) + 9 * this.shaken * this.shaken;
    _acc.x += (Math.sin(gt * 1.7) + Math.sin(gt * 4.3 + 1.1) * 0.5) * gust;
    _acc.y += (Math.sin(gt * 2.3 + 2.0) + Math.sin(gt * 5.1 + 0.4) * 0.5) * gust;
    _acc.z += (Math.sin(gt * 1.9 + 4.0) + Math.sin(gt * 3.7 + 2.6) * 0.5) * gust;

    _prevVelDir.copy(this.vel).normalize();
    this.vel.addScaledVector(_acc, dt);
    this.applyLift(dt, 1 - bb);
    // g-load from how fast your path is turning; pulling g costs speed
    const vsp = this.vel.length();
    if (vsp > 1) {
      const turn = _tmp.copy(this.vel).divideScalar(vsp).angleTo(_prevVelDir) / dt;
      const n = Math.hypot(1, (vsp * turn) / g);
      this.gLoad += (n - this.gLoad) * Math.min(1, dt * 6);
      this.vel.multiplyScalar(Math.max(0, 1 - F.turnBleed * (this.gLoad - 1) * dt));
    }
    if (this.movePowered(dt)) return;

    const nsp = this.vel.length();
    if (this.contacts.ground && this.vel.y <= 0.01 && nsp < F.brakeExitSpeed * 1.5) {
      this.landPowered(_preVel);
      return;
    }
    if ((braking && nsp < F.brakeExitSpeed) || nsp < F.stallSpeed) {
      this.bank = 0;
      // hand over to hover already pushing against your motion, so the lean carries on smoothly
      _acc.set(-this.vel.x, 0, -this.vel.z).multiplyScalar(F.hoverGain);
      if (_acc.length() > F.hoverMaxAccel) _acc.setLength(F.hoverMaxAccel);
      this.setState('hover');
      this.hoverAccel.copy(_acc);
    }
  }

  /**
   * Lift: rotates your velocity toward where the body points, faster at higher
   * speed. Rotating doesn't add energy; flying at an angle to your motion costs
   * speed (induced drag, ~ sin^2 of the angle). Past the stall angle lift collapses.
   */
  private applyLift(dt: number, amount = 1) {
    const F = CONFIG.flight;
    const sp = this.vel.length();
    if (sp < 1) {
      this.stalling = false;
      return;
    }
    _tmp.copy(this.vel).divideScalar(sp); // direction of travel
    const cosA = THREE.MathUtils.clamp(_tmp.dot(this.flightDir), -1, 1);
    const aoa = Math.acos(cosA); // angle of attack
    // (no stall while flaring on purpose: the body is meant to be broadside to the air)
    this.stalling = amount > 0.7 && sp > F.stallMinSpeed && aoa > (F.stallAngleDeg * Math.PI) / 180;
    let rate = Math.min(F.alignMax, sp * F.alignCoef) * amount;
    if (this.stalling) rate *= F.stallLiftMult;
    // the suit can only pull so many g: caps how fast lift can bend your path
    const maxBend = (CONFIG.gravity * F.maxTurnG * dt) / sp;
    rotateToward(_tmp, this.flightDir, Math.min(aoa * Math.min(1, rate * dt), maxBend));
    const sin2 = 1 - cosA * cosA;
    const newSpeed = sp * Math.max(0, 1 - F.inducedDrag * sin2 * dt);
    this.vel.copy(_tmp).multiplyScalar(newSpeed);
  }

  /**
   * Moves with collision while the thrusters run. Crashes into things above
   * crashSpeed = ragdoll; softer hits bounce. Returns true if we crashed.
   */
  private movePowered(dt: number): boolean {
    const P = CONFIG.player;
    const F = CONFIG.flight;
    _preVel.copy(this.vel);
    this.clearContacts();
    const steps = this.moveSteps(dt);
    for (let i = 0; i < steps; i++) {
      this.pos.addScaledVector(this.vel, dt / steps);
      _before.copy(this.vel);
      this.world.resolveCapsule(this.pos, this.vel, P.radius, P.height, _part);
      this.addContacts();
      // whatever velocity the collision took away is how hard we hit, and which way
      // the surface faces (works for edges and corners too)
      if (_part.broke > 0) {
        if (this.smashThrough(_part.broke, dt)) return true;
        continue;
      }
      _n.subVectors(this.vel, _before);
      const into = _n.length();
      if (into < 1e-6) continue;
      _n.divideScalar(into);
      const speed = _before.length();

      // a crash needs a real head-on hit: a shallow brush scrapes and slides off
      if (CONFIG.fall.ragdollOnImpact && into > F.crashSpeed && (into > speed * F.crashGraze || into > F.crashHardSpeed)) {
        this.onMessage('Crash!');
        this.startRagdoll(_before, dt);
        return true;
      }
      if (speed > F.scrapeSpeed) {
        const along = this.vel.length();
        if (along > 0) this.vel.multiplyScalar(Math.max(0, along - into * F.scrapeFriction) / along);
        this.scrape = Math.max(this.scrape, Math.min(1, along / 90 + into / 40));
        this.scrapeNormal.copy(_n);
      }
      // the body turns along the surface instead of grinding into it
      if (this.state === 'flight' && this.flightDir.dot(_n) < 0) {
        this.flightDir.addScaledVector(_n, -this.flightDir.dot(_n)).normalize();
      }
      if (into > 3 && _n.y < 0.5) {
        // glance off walls and ceilings
        this.vel.addScaledVector(_n, into * F.bounce);
        this.onImpact(into);
        if (_n.y > -0.5) this.onHit(_before, into);
      }
    }
    return false;
  }

  /**
   * Something broke against us and took `lost` m/s with it. A hard enough hit knocks the
   * hero out too, still carrying whatever speed is left; else the suit pays for it and he
   * flies on through. Returns true if he went limp.
   */
  private smashThrough(lost: number, dt: number): boolean {
    this.onHit(_before, lost * 1.4, true);
    this.onImpact(lost);
    if (!CONFIG.fall.ragdollOnImpact || lost <= CONFIG.flight.crashSpeed) return false;
    this.onMessage('Crash!');
    this.startRagdoll(this.vel, dt);
    return true;
  }

  /** How many pieces to cut this step's movement into so nothing thin is skipped over. */
  private moveSteps(dt: number) {
    return Math.max(1, Math.ceil((this.vel.length() * dt) / CONFIG.player.maxMoveStep));
  }

  private clearContacts() {
    const c = this.contacts;
    c.ground = c.ceiling = c.wall = false;
    c.wallNormal.set(0, 0, 0);
    c.wallTop = -Infinity;
    c.broke = c.carryX = c.carryZ = 0;
  }

  /** Folds one piece of a move's contacts into the step's. */
  private addContacts() {
    const c = this.contacts;
    c.ground ||= _part.ground;
    c.ceiling ||= _part.ceiling;
    c.carryX = _part.carryX;
    c.carryZ = _part.carryZ;
    if (!_part.wall) return;
    c.wall = true;
    c.wallNormal.copy(_part.wallNormal);
    c.wallTop = Math.max(c.wallTop, _part.wallTop);
  }

  /** The floor under a point, for placing the feet (null: nothing within reach). */
  floorAt(x: number, z: number, fromY: number, drop: number) {
    return this.world.floorY(x, z, 0.06, fromY, drop);
  }

  /** Touchdown with thrusters on: soft = land, harder = hero landing. */
  private landPowered(preVel: THREE.Vector3) {
    const impact = Math.max(0, -preVel.y);
    const F = CONFIG.flight;
    this.bank = 0;
    this.onLand(impact);
    if (impact > F.heroLandingSpeed) {
      this.onImpact(impact * 0.8);
      this.onHit(preVel, impact * 0.6);
      if (Math.hypot(preVel.x, preVel.z) > F.slideSpeed) this.touchDown('slide', 0.62);
      else if (impact > F.fistSpeed) this.touchDown('fist', F.heroLandingTime);
      else this.touchDown('crouch', 0.42);
    } else {
      this.setState('grounded');
    }
  }

  private touchDown(style: Player['landStyle'], time: number) {
    this.landStyle = style;
    this.landTime = time;
    this.setState('landing');
  }

  private stepLanding(dt: number, input: Controls, wish: THREE.Vector3) {
    const P = CONFIG.player;
    if (input.wasPressed('Space') && this.stateTime > 0.15) {
      this.takeoff();
      return;
    }
    if (this.stateTime > CONFIG.flight.heroLandingCancel && wish.lengthSq() > 0.01) {
      this.setState('grounded'); // run straight out of the crouch
      return;
    }
    // (sliding, the boots grip little by little)
    const grip = this.landStyle === 'slide' ? 2 + 5 * (this.stateTime / this.landTime) : 10;
    this.vel.x *= Math.max(0, 1 - dt * grip);
    this.vel.z *= Math.max(0, 1 - dt * grip);
    this.grind(Math.hypot(this.vel.x, this.vel.z));
    this.vel.y -= CONFIG.gravity * dt;
    this.pos.addScaledVector(this.vel, dt);
    this.world.resolveCapsule(this.pos, this.vel, P.radius, P.height, this.contacts);
    if (!this.contacts.ground) {
      // (if what he came down on gives way, he drops the last bit still in his crouch)
      if (this.world.floorY(this.pos.x, this.pos.z, P.radius, this.pos.y, P.vaultHeight) === null) this.setState('airborne');
    } else if (this.stateTime > this.landTime) this.setState('grounded');
  }

  /** Metal soles over asphalt, at this speed: sparks and noise. */
  private grind(speed: number) {
    if (speed < 5) return;
    this.scrape = Math.max(this.scrape, Math.min(0.55, speed / 30));
    this.scrapeNormal.set(0, 1, 0);
  }

  // ---------------------------------------------------------------- repulsors
  private updateRepulsor(dt: number, input: Controls, view: View) {
    const R = CONFIG.repulsor;
    this.repulsorCooldown -= dt;
    this.aimTime -= dt;
    if (this.disarmed) {
      this.charging = false;
      this.charge = 0;
      return;
    }
    if (input.wasPressed('Mouse0')) {
      this.charging = true;
      this.charge = 0;
    }
    if (!this.charging) return;
    this.charge = Math.min(1, this.charge + dt / R.chargeTime);
    if (this.charge > 0.15) {
      // charging: the right hand aims at the crosshair
      this.aimHand = 1;
      this.aimTime = 0.3;
      this.aimPoint(view, this.aimTarget);
    }
    if (!input.isDown('Mouse0') && this.repulsorCooldown <= 0) {
      this.charging = false;
      const power = this.charge < 0.15 ? 0.35 : 0.35 + 0.65 * this.charge;
      this.fireRepulsor(power, view);
    }
  }

  /** The point under the crosshair (or far away along it). */
  aimPoint(view: View, out: THREE.Vector3) {
    const range = CONFIG.repulsor.range;
    const wall = this.world.shoot(view.position, view.forward, range, _hit) ? _hit.dist : Infinity;
    const body = this.findBody(view.position, view.forward, Math.min(wall, range));
    if (body) return out.copy(view.position).addScaledVector(view.forward, body.dist);
    // (not when you aim at something right in front of you: blasting yourself off the ground)
    const meant = wall > 14 ? this.assist(view) : null;
    if (meant) return out.copy(meant);
    if (wall < Infinity) return out.copy(_hit.point);
    return out.copy(view.position).addScaledVector(view.forward, CONFIG.repulsor.range);
  }

  private fireRepulsor(power: number, view: View) {
    const R = CONFIG.repulsor;
    this.repulsorCooldown = R.cooldown;
    // taps alternate hands, charged shots come from the right
    const hand = power > 0.4 ? 1 : this.nextHand;
    if (power <= 0.4) this.nextHand = -this.nextHand;
    const origin = new THREE.Vector3(
      this.pos.x + Math.cos(view.yaw) * hand * 0.45,
      this.pos.y + 1.35,
      this.pos.z - Math.sin(view.yaw) * hand * 0.45,
    );
    const target = this.aimPoint(view, new THREE.Vector3());
    const dir = target.sub(origin).normalize();
    let end: THREE.Vector3;
    let normal: THREE.Vector3 | null = null;
    let box = -1;
    if (this.world.shoot(origin, dir, R.range, _hit)) {
      end = _hit.point.clone();
      normal = _hit.normal.clone();
      box = _hit.box;
    } else {
      end = origin.clone().addScaledVector(dir, R.range);
    }
    const body = this.findBody(origin, dir, origin.distanceTo(end));
    if (body) {
      end = origin.clone().addScaledVector(dir, body.dist);
      normal = dir.clone().negate();
      box = -3;
    }

    // recoil: every shot pushes you the other way
    const onGround = this.state === 'grounded' || this.state === 'landing' || this.state === 'rolling';
    this.vel.addScaledVector(dir, -R.recoil * power * (onGround ? 0.5 : 1));

    // a blast close by throws you away from it (aim at your feet to launch yourself)
    if (normal) {
      _center.set(this.pos.x, this.pos.y + BODY_CENTER, this.pos.z);
      const radius = R.blastRadius * (0.5 + power);
      const d = _center.distanceTo(end);
      if (d < radius) {
        const push = R.blastImpulse * power * (1 - d / radius);
        _tmp.subVectors(_center, end);
        if (_tmp.lengthSq() < 1e-6) _tmp.copy(normal);
        this.vel.addScaledVector(_tmp.normalize(), push);
        this.onImpact(push);
      }
    }
    if (onGround && this.vel.y > 3) this.setState('airborne');

    this.aimTarget.copy(end);
    this.aimHand = hand;
    this.aimTime = 0.45;
    this.onRepulsor({ origin, end, normal, power, hand, box, victim: body?.who ?? null });
  }

  // ---------------------------------------------------------------- on foot / unpowered falling
  private stepFree(dt: number, input: Controls, wish: THREE.Vector3) {
    const P = CONFIG.player;
    const F = CONFIG.fall;
    const sprint = input.isDown('ShiftLeft') || input.isDown('ShiftRight');

    if (this.state === 'grounded' || this.state === 'rolling') {
      if (input.wasPressed('Space')) {
        this.takeoff();
        return;
      }
      this.groundMove(dt, wish, sprint);
    } else {
      if (input.wasPressed('Space')) {
        this.ignite();
        return;
      }
      const freefall = this.state === 'freefall';
      const accel = freefall ? F.freefallSteer : P.airAccel;
      const cap = freefall ? F.freefallMaxHorizontal : P.airControlSpeed;
      const wl = wish.length();
      if (wl > 0.01) {
        const along = (this.vel.x * wish.x + this.vel.z * wish.z) / wl;
        if (along < cap) {
          const add = Math.min(accel * dt, cap - along);
          this.vel.addScaledVector(wish, add / wl);
        }
      }
    }
    const inAir = this.state !== 'grounded' && this.state !== 'rolling';

    this.vel.y -= CONFIG.gravity * dt;
    if (inAir) this.vel.multiplyScalar(Math.max(0, 1 - P.airDrag * this.vel.length() * dt));

    _preVel.copy(this.vel);
    this.clearContacts();
    const steps = this.moveSteps(dt);
    for (let i = 0; i < steps; i++) {
      this.pos.addScaledVector(this.vel, dt / steps);
      _before.copy(this.vel);
      this.world.resolveCapsule(this.pos, this.vel, P.radius, P.height, _part);
      this.addContacts();
      if (_part.broke > 0 && this.smashThrough(_part.broke, dt)) return;
    }
    const c = this.contacts;
    // standing on a car: ride along with it
    this.pos.x += c.carryX * dt;
    this.pos.z += c.carryZ * dt;

    // running off a curb or a small step: stay on your feet instead of "falling" for a few frames
    if (!inAir && !c.ground && this.vel.y <= 0) {
      const floor = this.world.floorY(this.pos.x, this.pos.z, P.radius, this.pos.y, P.stepDown);
      if (floor !== null) {
        this.pos.y = floor;
        this.vel.y = 0;
        c.ground = true;
      }
    }

    if (c.ground && this.vel.y <= 0.01) {
      if (inAir) {
        if (this.land(_preVel, dt)) return;
      } else if (this.state === 'rolling' && this.stateTime > F.rollDuration) {
        this.setState('grounded');
      }
    } else {
      if (this.state === 'freefall' ? this.vel.y < -8 : this.shouldFreefall()) this.setState('freefall');
      else this.setState('airborne');
    }

    if (c.wall) {
      const n = c.wallNormal;
      const intoVel = -(_preVel.x * n.x + _preVel.z * n.z);
      const intoInput = -(wish.x * n.x + wish.z * n.z);
      if (F.ragdollOnImpact && intoVel > F.wallSplatSpeed) {
        this.onMessage('Splat!');
        this.startRagdoll(_preVel, dt);
        return;
      }
      // hop over small ledges (rooftop boxes)
      const ledge = c.wallTop - this.pos.y;
      if (!inAir && ledge > 0.05 && ledge <= P.stepDown && (intoInput > 0.3 || intoVel > 2)) {
        // a curb or kerb-high lip: just step up onto it (the body and camera ease the rise)
        this.pos.y = c.wallTop + 0.005;
        this.pos.addScaledVector(n, -0.08);
        this.vel.x = _preVel.x;
        this.vel.z = _preVel.z;
      } else if (ledge > 0.05 && ledge <= P.vaultHeight && (intoInput > 0.3 || intoVel > 2)) {
        // a real jump, just high enough, keeping the speed you came in with
        this.vel.x = _preVel.x;
        this.vel.z = _preVel.z;
        const forward = -(this.vel.x * n.x + this.vel.z * n.z);
        if (forward < P.hopMinSpeed) this.vel.addScaledVector(n, forward - P.hopMinSpeed);
        this.vel.y = Math.max(this.vel.y, Math.sqrt(2 * CONFIG.gravity * (ledge + P.hopClearance)));
        this.setState('airborne');
      }
    }
  }

  private groundMove(dt: number, wish: THREE.Vector3, sprint: boolean) {
    const P = CONFIG.player;
    const F = CONFIG.fall;
    const speed = sprint ? P.sprintSpeed : P.walkSpeed;
    const hs = Math.hypot(this.vel.x, this.vel.z);
    const wl = wish.length();
    const rolling = this.state === 'rolling';

    if (wl > 0.1 && hs <= speed + 0.5 && !rolling) this.skid = Math.max(0, this.skid - dt * 3);
    if (hs > speed + 0.5 && (wl > 0.1 || rolling)) {
      // carrying more speed than you can run: keep it, fading gradually, steer gently
      const friction = rolling ? F.rollFriction : P.momentumFriction;
      const newSpeed = Math.max(speed, hs - friction * dt);
      _tmp.set(this.vel.x / hs, 0, this.vel.z / hs);
      if (wl > 0.1) _tmp.lerp(_tmp2.copy(wish).divideScalar(wl), Math.min(1, 3 * dt)).normalize();
      this.vel.x = _tmp.x * newSpeed;
      this.vel.z = _tmp.z * newSpeed;
      return;
    }
    const dvx = wish.x * speed - this.vel.x;
    const dvz = wish.z * speed - this.vel.z;
    const dl = Math.hypot(dvx, dvz);
    // stopping or turning back at a run: the boots lose their grip and he skids
    const against = wl < 0.1 || (this.vel.x * wish.x + this.vel.z * wish.z) / (hs * wl || 1) < -0.2;
    const skids = !rolling && against && hs > P.skidSpeed;
    this.skid = THREE.MathUtils.clamp(this.skid + (skids ? dt * 9 : hs > 3 && against ? 0 : -dt * 7), 0, 1);
    if (skids) this.grind(hs);
    const maxDv = (skids ? P.skidDecel : P.groundAccel) * dt;
    const k = dl > maxDv ? maxDv / dl : 1;
    this.vel.x += dvx * k;
    this.vel.z += dvz * k;
  }

  private shouldFreefall() {
    const F = CONFIG.fall;
    if (this.vel.y > -F.freefallSpeed) return false;
    _tmp.set(this.pos.x, this.pos.y + 0.1, this.pos.z);
    const below = this.world.raycast(_tmp, DOWN, F.freefallMinHeight, _hit) ? _hit.dist : Infinity;
    return below >= F.freefallMinHeight;
  }

  /**
   * Unpowered touchdown. Soft = land, medium = roll (keeps momentum) or a hard
   * crouch, very hard = ragdoll. Returns true if we went ragdoll.
   */
  private land(preVel: THREE.Vector3, dt: number): boolean {
    const F = CONFIG.fall;
    const impact = Math.max(0, -preVel.y);
    const hs = Math.hypot(preVel.x, preVel.z);

    this.onLand(impact);
    if (F.ragdollOnImpact && impact >= F.ragdollSpeed) {
      this.startRagdoll(preVel, dt);
      return true;
    }
    if (impact >= F.rollSpeed) {
      this.onImpact(impact * 0.4);
      this.onHit(preVel, impact * 0.5);
      if (hs > 6) {
        // roll: turn part of the fall into forward speed
        _tmp.set(preVel.x, 0, preVel.z).normalize();
        const out = Math.min(hs + impact * 0.25, CONFIG.player.sprintSpeed * 2);
        this.vel.x = _tmp.x * out;
        this.vel.z = _tmp.z * out;
        this.setState('rolling');
      } else this.touchDown('fist', CONFIG.flight.heroLandingTime);
      return false;
    }
    this.setState('grounded');
    return false;
  }

  /** A blast throws you: how much speed it gives you, and whether it knocks you out. */
  blow(push: THREE.Vector3, out: boolean) {
    if (this.state === 'ragdoll') {
      this.ragdoll.push(push);
      return;
    }
    this.vel.add(push);
    if (this.powered && !this.rush) {
      // off balance: the thrusters point the wrong way for a moment
      const k = Math.min(1, push.length() / CONFIG.flight.shakePush);
      this.shaken = Math.max(this.shaken, k);
      if (this.state === 'flight' && k > 0.1) rotateToward(this.flightDir, _tmp.copy(push).normalize(), 0.3 * k);
    }
    if (this.state === 'grounded' && push.y > 2) {
      this.pos.y += 0.05;
      this.setState('airborne');
    }
    if (!out) return;
    this.startRagdoll(this.vel, 1 / CONFIG.physicsHz, false);
    this.ragdoll.tumble(_tmp.crossVectors(UP, push).multiplyScalar(0.3).clampLength(0, 7));
  }

  // ---------------------------------------------------------------- ragdoll
  /** ran: he ran into something (not blown over), which hurts the suit */
  startRagdoll(vel: THREE.Vector3, dt: number, ran = true) {
    this.bodyRotation(_q);
    _center.set(this.pos.x, this.pos.y + BODY_CENTER, this.pos.z);
    this.ragdoll.start(_center, _q, vel, dt);
    if (ran) {
      this.onImpact(vel.length());
      this.onHit(vel, vel.length());
    }
    this.rush = null;
    this.ragdollHinted = false;
    this.bank = 0;
    this.charging = false;
    this.aimTime = 0;
    this.setState('ragdoll');
  }

  private stepRagdoll(dt: number, input: Controls) {
    const R = CONFIG.ragdoll;
    this.ragdoll.step(dt, this.world);
    const pel = this.ragdoll.p[J.pelvis];
    this.pos.set(pel.x, pel.y - BODY_CENTER, pel.z);
    this.ragdoll.velocity(this.vel, dt);
    // armour sliding along the road
    if (this.speed > 9 && this.world.floorY(pel.x, pel.z, 0.05, pel.y, 0.45) !== null) {
      this.scrape = Math.max(this.scrape, Math.min(0.8, this.speed / 60));
      this.scrapeNormal.set(0, 1, 0);
    }
    if (this.ragdoll.impact > 10) {
      this.onImpact(this.ragdoll.impact * 0.5);
      // tumbling: knocks land wherever (random direction)
      _tmp.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).setLength(this.ragdoll.impact);
      this.onHit(_tmp, this.ragdoll.impact * 0.5);
    }

    if (!this.ragdollHinted && this.ragdoll.stillTime > R.settleHint) {
      this.ragdollHinted = true;
      this.onMessage('Press Space to get up');
    }
    if ((input.wasPressed('Space') || input.wasPressed('KeyG')) && this.ragdoll.time > R.getUpDelay) {
      this.recoverFromRagdoll();
    }
  }

  private recoverFromRagdoll() {
    const P = CONFIG.player;
    const pel = this.ragdoll.p[J.pelvis];
    // standing up: find the floor under the pelvis
    _tmp.set(pel.x, pel.y + 0.5, pel.z);
    if (this.world.raycast(_tmp, DOWN, 2.5, _hit)) {
      this.pos.set(pel.x, _hit.point.y, pel.z);
      this.vel.set(0, 0, 0);
      this.world.resolveCapsule(this.pos, this.vel, P.radius, P.height, this.contacts);
      this.setState('grounded');
    } else {
      // still falling: the thrusters reboot and catch you
      this.pos.set(pel.x, pel.y - BODY_CENTER, pel.z);
      this.world.resolveCapsule(this.pos, this.vel, P.radius, P.height, this.contacts);
      this.onMessage('Thrusters rebooted');
      this.setState('hover');
    }
    this.prevPos.copy(this.pos);
  }
}
