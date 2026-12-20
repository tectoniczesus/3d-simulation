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
  /** thruster output for effects: ~1 = holding your weight, more = pushing hard */
  thrust = 0;
  boosting = false;
  /** acceleration the hover thrusters are producing (for leaning the body) */
  readonly hoverAccel = new THREE.Vector3();

  private supersonic = false;
  private hoverForwardTime = 0;
  private ragdollHinted = false;

  /** time since the state last changed (for animation) */
  stateTime = 0;
  onMessage: (text: string) => void = () => {};
  /** called with the impact speed (m/s) on hard landings / hits, for camera shake */
  onImpact: (speed: number) => void = () => {};
  onSonicBoom: () => void = () => {};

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
    this.pos.copy(this.spawn);
    this.prevPos.copy(this.spawn);
    this.vel.set(0, 0, 0);
    this.bank = 0;
    this.setState('airborne');
  }

  private setState(s: PlayerState) {
    if (s !== this.state) this.stateTime = 0;
    this.state = s;
  }

  step(dt: number, input: Controls, view: View) {
    this.stateTime += dt;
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
    switch (this.state) {
      case 'hover':
        this.stepHover(dt, input, view, _wish);
        break;
      case 'flight':
        this.stepFlight(dt, input, view, s);
        break;
      case 'landing':
        this.stepLanding(dt, input);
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
    if (this.state === 'hover' || this.state === 'landing') {
      // hovering: face where the camera looks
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
        if (lean > 0.5) {
          _up.x *= 0.5 / lean;
          _up.z *= 0.5 / lean;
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
    _acc.set(wish.x * F.hoverSpeed - this.vel.x, vy - this.vel.y, wish.z * F.hoverSpeed - this.vel.z);
    _acc.multiplyScalar(F.hoverGain);
    if (_acc.length() > F.hoverMaxAccel) _acc.setLength(F.hoverMaxAccel);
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
    const turnRate = THREE.MathUtils.lerp(F.turnRateLow, F.turnRateHigh, Math.min(1, sp / 120));
    const dot = THREE.MathUtils.clamp(this.flightDir.dot(view.forward), -1, 1);
    const angle = Math.acos(dot);
    const prevYaw = Math.atan2(this.flightDir.x, this.flightDir.z);
    if (angle > 1e-4) {
      const t = Math.min(1, (turnRate * dt) / angle);
      this.flightDir.lerp(view.forward, t).normalize();
    }
    // bank into turns
    let dYaw = Math.atan2(this.flightDir.x, this.flightDir.z) - prevYaw;
    if (dYaw > Math.PI) dYaw -= 2 * Math.PI;
    if (dYaw < -Math.PI) dYaw += 2 * Math.PI;
    const bankTarget = THREE.MathUtils.clamp((-dYaw / dt) * 0.45 + strafe * 0.35, -1.2, 1.2);
    this.bank += (bankTarget - this.bank) * Math.min(1, dt * 5);

    // thrust along the body
    const braking = input.isDown('KeyS');
    this.boosting = !braking && (input.isDown('ShiftLeft') || input.isDown('ShiftRight'));
    const thrust = braking ? 0 : this.boosting ? F.boostThrust : input.isDown('KeyW') ? F.highThrust : F.cruiseThrust;
    this.thrust = braking ? 0.3 : Math.min(3, thrust / F.cruiseThrust);
    _acc.copy(this.flightDir).multiplyScalar(thrust);

    // strafe and vertical nudges
    _right.crossVectors(this.flightDir, UP);
    if (_right.lengthSq() > 1e-4) _acc.addScaledVector(_right.normalize(), strafe * F.strafeAccel);
    if (input.isDown('Space')) _acc.y += F.verticalAccel;
    if (input.isDown('KeyC')) _acc.y -= F.verticalAccel;

    // gravity, mostly cancelled by the suit
    _acc.y -= g * (1 - F.gravityComp);

    // lift: the faster you go, the more your velocity is pulled toward where the body points.
    // Part of the sideways slip turns into forward speed, so turns carve instead of skid.
    const vPar = this.vel.dot(this.flightDir);
    _tmp.copy(this.vel).addScaledVector(this.flightDir, -vPar); // slip
    const slip = _tmp.length();
    const align = Math.min(F.alignMax, sp * F.alignCoef);
    _acc.addScaledVector(_tmp, -align);
    if (vPar > 0) _acc.addScaledVector(this.flightDir, slip * align * F.liftRedirect);

    // drag (air brake when holding S)
    const k = F.drag * (braking ? F.brakeDragMult : 1);
    _acc.addScaledVector(this.vel, -k * sp);

    this.vel.addScaledVector(_acc, dt);
    if (this.movePowered(dt)) return;

    const nsp = this.vel.length();
    if (this.contacts.ground && this.vel.y <= 0.01 && nsp < F.brakeExitSpeed * 1.5) {
      this.landPowered(_preVel);
      return;
    }
    if ((braking && nsp < F.brakeExitSpeed) || nsp < F.stallSpeed) {
      this.bank = 0;
      this.setState('hover');
    }
  }

  /**
   * Moves with collision while the thrusters run. Crashes into things above
   * crashSpeed = ragdoll; softer hits bounce. Returns true if we crashed.
   */
  private movePowered(dt: number): boolean {
    const P = CONFIG.player;
    const F = CONFIG.flight;
    _preVel.copy(this.vel);
    this.pos.addScaledVector(this.vel, dt);
    this.world.resolveCapsule(this.pos, this.vel, P.radius, P.height, this.contacts);
    const c = this.contacts;
    let into = 0;
    if (c.wall) {
      const n = c.wallNormal;
      into = Math.max(into, -(_preVel.x * n.x + _preVel.z * n.z));
    }
    if (c.ground) into = Math.max(into, -_preVel.y);
    if (c.ceiling) into = Math.max(into, _preVel.y);

    if (CONFIG.fall.ragdollOnImpact && into > F.crashSpeed) {
      this.onMessage('Crash!');
      this.startRagdoll(_preVel, dt);
      return true;
    }
    if (c.wall && into > 3) {
      // glance off the wall
      this.vel.addScaledVector(c.wallNormal, into * F.bounce);
      this.onImpact(into);
    }
    if (c.ceiling && into > 3) this.vel.y -= into * F.bounce;
    return false;
  }

  /** Touchdown with thrusters on: soft = land, harder = hero landing. */
  private landPowered(preVel: THREE.Vector3) {
    const impact = Math.max(0, -preVel.y);
    this.bank = 0;
    if (impact > CONFIG.flight.heroLandingSpeed) {
      this.onImpact(impact * 0.8);
      this.setState('landing');
    } else {
      this.setState('grounded');
    }
  }

  private stepLanding(dt: number, input: Controls) {
    const P = CONFIG.player;
    if (input.wasPressed('Space') && this.stateTime > 0.15) {
      this.takeoff();
      return;
    }
    this.vel.x *= Math.max(0, 1 - dt * 10);
    this.vel.z *= Math.max(0, 1 - dt * 10);
    this.vel.y -= CONFIG.gravity * dt;
    this.pos.addScaledVector(this.vel, dt);
    this.world.resolveCapsule(this.pos, this.vel, P.radius, P.height, this.contacts);
    if (!this.contacts.ground) this.setState('airborne');
    else if (this.stateTime > CONFIG.flight.heroLandingTime) this.setState('grounded');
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
    this.pos.addScaledVector(this.vel, dt);
    this.world.resolveCapsule(this.pos, this.vel, P.radius, P.height, this.contacts);
    const c = this.contacts;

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
      if (ledge > 0.05 && ledge <= P.vaultHeight && (intoInput > 0.3 || intoVel > 2)) {
        this.pos.y = c.wallTop + 0.02;
        this.pos.addScaledVector(n, -0.25);
        this.vel.x = _preVel.x;
        this.vel.z = _preVel.z;
        this.vel.y = Math.max(this.vel.y, 1);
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
    const maxDv = P.groundAccel * dt;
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

    if (F.ragdollOnImpact && impact >= F.ragdollSpeed) {
      this.startRagdoll(preVel, dt);
      return true;
    }
    if (impact >= F.rollSpeed) {
      this.onImpact(impact * 0.4);
      if (hs > 6) {
        // roll: turn part of the fall into forward speed
        _tmp.set(preVel.x, 0, preVel.z).normalize();
        const out = Math.min(hs + impact * 0.25, CONFIG.player.sprintSpeed * 2);
        this.vel.x = _tmp.x * out;
        this.vel.z = _tmp.z * out;
        this.setState('rolling');
      } else {
        this.setState('landing');
      }
      return false;
    }
    this.setState('grounded');
    return false;
  }

  // ---------------------------------------------------------------- ragdoll
  startRagdoll(vel: THREE.Vector3, dt: number) {
    this.bodyRotation(_q);
    _center.set(this.pos.x, this.pos.y + BODY_CENTER, this.pos.z);
    this.ragdoll.start(_center, _q, vel, dt);
    this.onImpact(vel.length());
    this.ragdollHinted = false;
    this.bank = 0;
    this.setState('ragdoll');
  }

  private stepRagdoll(dt: number, input: Controls) {
    const R = CONFIG.ragdoll;
    this.ragdoll.step(dt, this.world);
    const pel = this.ragdoll.p[J.pelvis];
    this.pos.set(pel.x, pel.y - BODY_CENTER, pel.z);
    this.ragdoll.velocity(this.vel, dt);
    if (this.ragdoll.impact > 10) this.onImpact(this.ragdoll.impact * 0.5);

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
