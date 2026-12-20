import * as THREE from 'three';
import { CONFIG } from '../config';
import type { Controls } from '../core/Input';
import { makeContacts, makeRayHit, type World } from '../world/Collision';
import { J, Ragdoll } from './Ragdoll';
import { WallRun } from './WallRun';
import { WebSwing, findAnchor } from './WebSwing';

export type PlayerState =
  | 'grounded'
  | 'rolling'
  | 'airborne'
  | 'freefall'
  | 'diving'
  | 'swinging'
  | 'wallrun'
  | 'zipping'
  | 'ragdoll';

/** What the player needs to know about the camera. */
export interface View {
  yaw: number;
  position: THREE.Vector3;
  forward: THREE.Vector3;
}

type ZipKind = 'perch' | 'wall' | 'ground';

/** Hand height above the feet, where the web attaches to the body. */
export const HAND_HEIGHT = 1.75;
/** Body center height above the feet. */
export const BODY_CENTER = 0.95;

const DEG = Math.PI / 180;
const UP = new THREE.Vector3(0, 1, 0);
const DOWN = new THREE.Vector3(0, -1, 0);
const _wish = new THREE.Vector3();
const _hand = new THREE.Vector3();
const _old = new THREE.Vector3();
const _preVel = new THREE.Vector3();
const _tmp = new THREE.Vector3();
const _tmp2 = new THREE.Vector3();
const _up = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _center = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _anchor = new THREE.Vector3();
const _anchorNormal = new THREE.Vector3();
const _hit = makeRayHit();

export class Player {
  readonly pos = new THREE.Vector3();
  readonly prevPos = new THREE.Vector3();
  readonly vel = new THREE.Vector3();
  /** horizontal direction the body faces */
  readonly facing = new THREE.Vector3(0, 0, -1);
  state: PlayerState = 'airborne';

  readonly swing = new WebSwing();
  readonly wall = new WallRun();
  readonly ragdoll = new Ragdoll();
  readonly contacts = makeContacts();

  readonly zipTarget = new THREE.Vector3();
  readonly zipNormal = new THREE.Vector3();
  zipKind: ZipKind = 'ground';
  private zipSpeed = 0;
  private zipTime = 0;

  private swingRetry = 0;
  /** set after landing/jumping so a held mouse button doesn't instantly re-web */
  private needSwingRepress = false;
  /** seconds in the air since last touching the ground (for coyote time) */
  private airTime = 0;
  private jumped = false;
  /** seconds since Space was last pressed (jump buffer / perfect landing) */
  private spaceAge = 99;
  private ragdollHinted = false;

  /** time since the state last changed (for animation) */
  stateTime = 0;
  onMessage: (text: string) => void = () => {};
  /** called with the impact speed (m/s) on hard landings / hits, for camera shake */
  onImpact: (speed: number) => void = () => {};

  constructor(
    private world: World,
    private spawn: THREE.Vector3,
  ) {
    this.respawn();
  }

  get speed() {
    return this.vel.length();
  }

  respawn() {
    this.pos.copy(this.spawn);
    this.prevPos.copy(this.spawn);
    this.vel.set(0, 0, 0);
    this.swing.active = false;
    this.setState('airborne');
  }

  handPos(out: THREE.Vector3) {
    return out.set(this.pos.x, this.pos.y + HAND_HEIGHT, this.pos.z);
  }

  private setState(s: PlayerState) {
    if (s !== this.state) this.stateTime = 0;
    this.state = s;
    if (s !== 'swinging') this.swing.active = false;
  }

  step(dt: number, input: Controls, view: View) {
    this.stateTime += dt;
    this.wall.cooldown -= dt;
    this.swingRetry -= dt;
    this.spaceAge += dt;
    if (input.wasPressed('Space')) this.spaceAge = 0;
    if (this.state !== 'swinging') this.swing.sinceRelease += dt;
    else this.swing.sinceRelease = 0;
    if (input.wasPressed('KeyR')) {
      this.respawn();
      return;
    }
    if (!input.isDown('Mouse0')) this.needSwingRepress = false;
    if (input.wasPressed('Mouse0')) this.swingRetry = 0;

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
    const sprint = input.isDown('ShiftLeft') || input.isDown('ShiftRight');

    if (this.state !== 'zipping' && (input.wasPressed('Mouse2') || input.wasPressed('KeyE'))) {
      if (this.tryZip(view)) return;
    }

    switch (this.state) {
      case 'swinging':
        this.stepSwing(dt, input, _wish);
        break;
      case 'wallrun':
        this.stepWall(dt, input, view, _wish, sprint);
        break;
      case 'zipping':
        this.stepZip(dt, input);
        break;
      default:
        this.stepFree(dt, input, view, _wish, sprint);
    }

    // which way the body faces
    if ((this.state as PlayerState) === 'ragdoll') return; // (state may change inside the steps above)
    if (this.state === 'wallrun') {
      this.facing.copy(this.wall.normal).negate();
    } else {
      _tmp.set(this.vel.x, 0, this.vel.z);
      if (_tmp.lengthSq() > 1) this.facing.lerp(_tmp.normalize(), Math.min(1, dt * 10)).normalize();
      else if (_wish.lengthSq() > 0.01) this.facing.lerp(_wish, Math.min(1, dt * 10)).normalize();
    }
  }

  /**
   * How the body should be oriented right now (also used to spawn the ragdoll
   * in the same pose). Local +Y = head, +Z = facing.
   */
  bodyRotation(out: THREE.Quaternion) {
    const v = this.vel;
    const speed = v.length();
    _center.set(this.pos.x, this.pos.y + BODY_CENTER, this.pos.z);
    _up.copy(UP);
    _fwd.copy(this.facing);
    switch (this.state) {
      case 'swinging':
        _up.subVectors(this.swing.anchor, _center).normalize();
        _fwd.copy(v);
        break;
      case 'diving':
        if (speed > 5) {
          _up.copy(v).normalize(); // head first
          _fwd.copy(DOWN);
        }
        break;
      case 'freefall':
        _up.copy(this.facing); // belly down, head toward where you're going
        _up.y = -0.25;
        _up.normalize();
        _fwd.copy(DOWN);
        break;
      case 'zipping':
        _fwd.copy(v);
        break;
      case 'airborne':
        if (speed > 5) _up.set(v.x * 0.15, 1, v.z * 0.15).normalize(); // lean into the jump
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

  // ---------------------------------------------------------------- walking / falling / diving
  private stepFree(dt: number, input: Controls, view: View, wish: THREE.Vector3, sprint: boolean) {
    const P = CONFIG.player;
    const F = CONFIG.fall;

    if (this.state === 'grounded' || this.state === 'rolling') {
      this.groundMove(dt, wish, sprint);
      if (input.wasPressed('Space')) this.jump();
    } else {
      // coyote time: jump shortly after running off a ledge
      if (input.wasPressed('Space') && this.airTime < P.coyoteTime && !this.jumped) this.jump();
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

    const diving = inAir && input.isDown('KeyC');
    this.vel.y -= CONFIG.gravity * (diving ? CONFIG.dive.gravityMult : 1) * dt;
    if (diving) this.vel.addScaledVector(view.forward, CONFIG.dive.steerAccel * dt);
    if (inAir) {
      const k = diving ? CONFIG.dive.drag : P.airDrag;
      this.vel.multiplyScalar(Math.max(0, 1 - k * this.vel.length() * dt));
    }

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
      this.airTime = 0;
      this.jumped = false;
    } else {
      this.airTime += dt;
      if (diving) this.setState('diving');
      else if (this.state === 'freefall' ? this.vel.y < -8 : this.shouldFreefall()) this.setState('freefall');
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
      // hop over small ledges (rooftop boxes) instead of climbing them
      const ledge = c.wallTop - this.pos.y;
      if (ledge > 0.05 && ledge <= P.vaultHeight && (intoInput > 0.3 || intoVel > 2)) {
        this.pos.y = c.wallTop + 0.02;
        this.pos.addScaledVector(n, -0.25);
        this.vel.x = _preVel.x;
        this.vel.z = _preVel.z;
        this.vel.y = Math.max(this.vel.y, 1);
        return;
      }
      if (this.wall.cooldown <= 0) {
        const air = this.state !== 'grounded' && this.state !== 'rolling';
        if ((air && (intoInput > 0.3 || intoVel > 3)) || (!air && sprint && intoInput > 0.5)) {
          this.enterWall(n, Math.max(0, intoVel));
          return;
        }
      }
    }

    this.trySwing(input, view);
  }

  private groundMove(dt: number, wish: THREE.Vector3, sprint: boolean) {
    const P = CONFIG.player;
    const F = CONFIG.fall;
    const speed = sprint ? P.sprintSpeed : P.walkSpeed;
    const hs = Math.hypot(this.vel.x, this.vel.z);
    const wl = wish.length();
    const rolling = this.state === 'rolling';

    if (hs > speed + 0.5 && (wl > 0.1 || rolling)) {
      // carrying more speed than you can run (from a swing or a roll): keep it,
      // fading gradually, and steer gently toward your input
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

  private jump() {
    this.vel.y = CONFIG.player.jumpSpeed;
    this.jumped = true;
    this.spaceAge = 99;
    this.setState('airborne');
  }

  private shouldFreefall() {
    const F = CONFIG.fall;
    if (this.vel.y > -F.freefallSpeed) return false;
    _tmp.set(this.pos.x, this.pos.y + 0.1, this.pos.z);
    const below = this.world.raycast(_tmp, DOWN, F.freefallMinHeight, _hit) ? _hit.dist : Infinity;
    return below >= F.freefallMinHeight;
  }

  /**
   * Touchdown from the air. Soft = land, medium = roll (keeps momentum),
   * very hard = ragdoll, unless Space was tapped just before ("perfect landing").
   * Returns true if we went ragdoll.
   */
  private land(preVel: THREE.Vector3, dt: number): boolean {
    const F = CONFIG.fall;
    const impact = Math.max(0, -preVel.y);
    const perfect = this.spaceAge < F.perfectLandingWindow;
    const hs = Math.hypot(preVel.x, preVel.z);

    if (F.ragdollOnImpact && impact >= F.ragdollSpeed && !perfect) {
      this.startRagdoll(preVel, dt);
      return true;
    }
    if (impact >= F.rollSpeed) {
      this.onImpact(impact * (perfect ? 0.6 : 0.4));
      this.spaceAge = 99; // that Space press was for the landing, not a jump
      if (perfect && impact >= F.ragdollSpeed) this.onMessage('Perfect landing!');
      if (hs > 6 || impact >= F.ragdollSpeed) {
        // roll: turn part of the fall into forward speed
        _tmp.set(preVel.x, 0, preVel.z);
        if (hs < 0.1) _tmp.copy(this.facing);
        _tmp.normalize();
        const out = Math.min(hs + impact * 0.25, CONFIG.player.sprintSpeed * 2);
        this.vel.x = _tmp.x * out;
        this.vel.z = _tmp.z * out;
        this.setState('rolling');
      } else {
        this.setState('grounded');
      }
      return false;
    }
    this.setState('grounded');
    if (this.spaceAge < CONFIG.player.jumpBuffer) this.jump();
    return false;
  }

  // ---------------------------------------------------------------- ragdoll
  startRagdoll(vel: THREE.Vector3, dt: number) {
    this.bodyRotation(_q);
    _center.set(this.pos.x, this.pos.y + BODY_CENTER, this.pos.z);
    this.ragdoll.start(_center, _q, vel, dt);
    this.onImpact(vel.length());
    this.ragdollHinted = false;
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
      // still falling: catch yourself in the air
      this.pos.set(pel.x, pel.y - BODY_CENTER, pel.z);
      this.world.resolveCapsule(this.pos, this.vel, P.radius, P.height, this.contacts);
      this.setState('airborne');
      this.jumped = true;
    }
    this.prevPos.copy(this.pos);
    this.spaceAge = 99;
  }

  // ---------------------------------------------------------------- web swinging
  private trySwing(input: Controls, view: View): boolean {
    if (!input.isDown('Mouse0') || this.needSwingRepress || this.swingRetry > 0) return false;
    this.swingRetry = CONFIG.swing.retryInterval;
    this.handPos(_hand);
    const side = this.swing.sinceRelease < 2 ? this.swing.lastSide : 0;
    if (!findAnchor(this.world, _hand, view.yaw, this.vel, _anchor, _anchorNormal, side)) {
      if (input.wasPressed('Mouse0')) this.onMessage('No building in range to web');
      return false;
    }
    const fromGround = this.state === 'grounded' || this.state === 'rolling';
    this.swing.attach(_anchor, _anchorNormal, _hand, this.vel, fromGround, view.yaw);
    this.setState('swinging');
    this.swing.active = true;
    // small push in the direction you look, along the swing arc
    _tmp.set(-Math.sin(view.yaw), 0, -Math.cos(view.yaw));
    this.vel.addScaledVector(_tmp, CONFIG.swing.attachBoost);
    return true;
  }

  private stepSwing(dt: number, input: Controls, wish: THREE.Vector3) {
    const S = CONFIG.swing;
    const P = CONFIG.player;
    const F = CONFIG.fall;
    if (!input.isDown('Mouse0')) {
      this.releaseSwing(false);
      return;
    }
    if (input.wasPressed('Space')) {
      this.releaseSwing(true);
      return;
    }

    // did a building get between you and the web?
    this.swing.losTimer -= dt;
    if (this.swing.losTimer <= 0) {
      this.swing.losTimer = S.lineOfSightInterval;
      this.handPos(_hand);
      _tmp.subVectors(this.swing.attachPoint, _hand);
      const dist = _tmp.length();
      const blocked = dist > 2 && this.world.raycast(_hand, _tmp.divideScalar(dist), dist - 1.5, _hit);
      this.swing.blockedChecks = blocked ? this.swing.blockedChecks + 1 : 0;
      // blocked twice in a row (not just grazing a corner): the web snaps
      if (this.swing.blockedChecks >= 2) {
        this.onMessage('Web snapped!');
        this.needSwingRepress = true;
        this.setState('airborne');
        return;
      }
    }

    _preVel.copy(this.vel);
    _old.copy(this.pos);
    this.vel.y -= CONFIG.gravity * dt;

    // rope direction (hand -> anchor)
    this.handPos(_hand);
    const rope = _tmp.subVectors(this.swing.anchor, _hand).normalize();
    // steering: input along the swing arc
    const wr = wish.dot(rope);
    _tmp2.copy(wish).addScaledVector(rope, -wr);
    this.vel.addScaledVector(_tmp2, S.pumpAccel * dt);
    // assist: keep the swing going the way you're already moving
    const vr = this.vel.dot(rope);
    _tmp2.copy(this.vel).addScaledVector(rope, -vr);
    const vt = _tmp2.length();
    if (vt > 1 && _hand.y < this.swing.anchor.y) this.vel.addScaledVector(_tmp2, (S.assistAccel * dt) / vt);
    // drag
    this.vel.multiplyScalar(Math.max(0, 1 - S.drag * this.vel.length() * dt));

    this.pos.addScaledVector(this.vel, dt);
    this.swing.updateLength(dt, HAND_HEIGHT);
    this.handPos(_hand);
    this.swing.constrain(_hand, this.pos);
    this.world.resolveCapsule(this.pos, this.vel, P.radius, P.height, this.contacts);

    // position-based velocity: whatever the rope and walls did becomes the new velocity
    this.vel.subVectors(this.pos, _old).divideScalar(dt);
    if (this.vel.length() > S.maxSpeed) this.vel.setLength(S.maxSpeed);

    if (this.contacts.ground) {
      this.needSwingRepress = true;
      this.land(_preVel, dt);
    } else if (this.contacts.wall) {
      const n = this.contacts.wallNormal;
      const into = -(_preVel.x * n.x + _preVel.z * n.z);
      this.needSwingRepress = true;
      if (F.ragdollOnImpact && into > F.wallSplatSpeed) {
        this.onMessage('Splat!');
        this.startRagdoll(_preVel, dt);
      } else {
        this.enterWall(n, Math.max(0, into));
      }
    }
  }

  private releaseSwing(jump: boolean) {
    const S = CONFIG.swing;
    this.setState('airborne');
    this.jumped = true;
    const sp = this.vel.length();
    if (sp > 5) {
      // letting go while rising at about 35 degrees carries you furthest: reward it
      const angle = Math.asin(THREE.MathUtils.clamp(this.vel.y / sp, -1, 1));
      const x = (angle - S.releaseBestAngleDeg * DEG) / (S.releaseAngleWidthDeg * DEG);
      const bonus = S.releaseBonus * Math.exp(-x * x);
      this.vel.multiplyScalar((sp + bonus) / sp);
      if (bonus > S.releaseBonus * 0.85 && sp > 20) this.onMessage('Perfect release!');
    }
    if (this.vel.y > 0) this.vel.y += S.releaseBoostUp;
    if (jump) {
      this.vel.y = Math.max(this.vel.y, 0) + S.jumpReleaseUp;
      this.needSwingRepress = true;
    }
  }

  // ---------------------------------------------------------------- wall running / climbing
  private enterWall(normal: THREE.Vector3, intoSpeed = 0) {
    const W = CONFIG.wall;
    this.wall.enter(normal);
    this.setState('wallrun');
    // hitting the wall fast turns some of that speed into running up it
    this.vel.y = Math.min(Math.max(this.vel.y, 0) + intoSpeed * W.impactToClimb, W.maxEntryClimb);
  }

  private stepWall(dt: number, input: Controls, view: View, wish: THREE.Vector3, sprint: boolean) {
    const W = CONFIG.wall;
    const P = CONFIG.player;
    const n = this.wall.normal;

    if (input.wasPressed('Space')) {
      // wall jump: away from the wall + up + whatever sideways input you give
      const right = this.wall.wallRight(_tmp);
      const along = wish.dot(right);
      this.vel.copy(n).multiplyScalar(W.jumpOut).addScaledVector(UP, W.jumpUp);
      this.vel.addScaledVector(right, along * W.runSpeed);
      // looking away from the wall? jump the way you look
      _tmp2.set(-Math.sin(view.yaw), 0, -Math.cos(view.yaw));
      if (_tmp2.dot(n) > 0.3) this.vel.addScaledVector(_tmp2, W.jumpOut * 0.5);
      this.wall.cooldown = W.cooldown;
      this.jumped = true;
      this.spaceAge = 99;
      this.setState('airborne');
      return;
    }
    if (input.wasPressed('KeyC')) {
      this.vel.copy(n).multiplyScalar(3);
      this.wall.cooldown = W.cooldown;
      this.setState('airborne');
      return;
    }

    const targetUp = this.wall.applyMovement(this.vel, wish, sprint, dt);
    this.pos.addScaledVector(this.vel, dt);
    this.world.resolveCapsule(this.pos, this.vel, P.radius, P.height, this.contacts);

    if (!this.contacts.wall) {
      // small grace period so a single step without contact doesn't drop you
      this.wall.lostTime += dt;
      if (this.wall.lostTime < 0.08) return;
      if (this.vel.y > 1) {
        // climbed past the top: pop up and over onto the roof
        this.vel.y = Math.max(this.vel.y, W.topPopUp);
        this.vel.addScaledVector(n, -W.topPopIn);
      }
      this.wall.cooldown = 0.2;
      this.jumped = true;
      this.setState('airborne');
      return;
    }
    this.wall.lostTime = 0;
    this.wall.normal.copy(this.contacts.wallNormal);

    if (this.contacts.ground && targetUp <= 0) {
      this.setState('grounded');
      return;
    }
    if (this.trySwing(input, view)) return;
  }

  // ---------------------------------------------------------------- web zip
  private tryZip(view: View): boolean {
    const Z = CONFIG.zip;
    if (!this.world.raycast(view.position, view.forward, Z.range + 15, _hit)) {
      this.onMessage('Nothing to zip to');
      return false;
    }
    this.handPos(_hand);
    if (_hit.point.distanceTo(_hand) > Z.range) {
      this.onMessage('Too far to zip');
      return false;
    }
    const n = _hit.normal;
    const r = CONFIG.player.radius;
    if (_hit.box === -1) {
      this.zipKind = 'ground';
      this.zipTarget.copy(_hit.point);
    } else {
      const box = this.world.boxes[_hit.box];
      if (n.y > 0.5) {
        this.zipKind = 'perch';
        this.zipTarget.copy(_hit.point);
      } else if (box.maxY - _hit.point.y < Z.perchSnap) {
        // close to the top edge: land on the roof just past the edge
        this.zipKind = 'perch';
        this.zipTarget.set(_hit.point.x - n.x * (r + 0.8), box.maxY, _hit.point.z - n.z * (r + 0.8));
      } else {
        this.zipKind = 'wall';
        this.zipTarget.copy(_hit.point).addScaledVector(n, r - 0.02);
        this.zipTarget.y -= HAND_HEIGHT * 0.5;
      }
    }
    if (this.zipTarget.distanceTo(this.pos) < 1.5) return false;
    this.zipNormal.copy(n);
    this.zipSpeed = Math.max(Z.startSpeed, this.vel.length());
    this.zipTime = 0;
    this.setState('zipping');
    return true;
  }

  private stepZip(dt: number, input: Controls) {
    const Z = CONFIG.zip;
    const P = CONFIG.player;
    this.zipTime += dt;
    const d = _tmp.subVectors(this.zipTarget, this.pos);
    const dist = d.length();
    this.zipSpeed = Math.min(Z.maxSpeed, this.zipSpeed + Z.accel * dt);
    if (dist <= this.zipSpeed * dt + 0.05 || this.zipTime > Z.maxTime) {
      this.arriveZip(input, d.normalize());
      return;
    }
    d.divideScalar(dist);
    this.vel.copy(d).multiplyScalar(this.zipSpeed);
    this.pos.addScaledVector(this.vel, dt);
    this.world.resolveCapsule(this.pos, this.vel, P.radius, P.height, this.contacts);
    // something in the way?
    if (this.vel.dot(d) < this.zipSpeed * 0.3) {
      if (dist < 3) this.arriveZip(input, d);
      else this.setState('airborne');
    }
  }

  private arriveZip(input: Controls, dir: THREE.Vector3) {
    const Z = CONFIG.zip;
    const P = CONFIG.player;
    this.pos.copy(this.zipTarget);
    this.world.resolveCapsule(this.pos, this.vel, P.radius, P.height, this.contacts);
    _tmp2.set(dir.x, 0, dir.z);
    if (_tmp2.lengthSq() > 1e-6) _tmp2.normalize();
    this.jumped = true;
    if (input.isDown('Space')) {
      // point launch: fling yourself off the target
      this.vel.copy(_tmp2).multiplyScalar(Z.launchSpeed);
      this.vel.y = Z.launchUp;
      this.spaceAge = 99;
      this.setState('airborne');
      return;
    }
    if (this.zipKind === 'wall') {
      this.vel.set(0, 0, 0);
      _tmp.set(this.zipNormal.x, 0, this.zipNormal.z).normalize();
      this.enterWall(_tmp);
    } else {
      this.vel.copy(_tmp2).multiplyScalar(2);
      this.setState('airborne');
    }
  }
}
