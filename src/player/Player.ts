import * as THREE from 'three';
import { CONFIG } from '../config';
import type { Controls } from '../core/Input';
import { makeContacts, makeRayHit, type World } from '../world/Collision';
import { WallRun } from './WallRun';
import { WebSwing, findAnchor } from './WebSwing';

export type PlayerState = 'grounded' | 'airborne' | 'diving' | 'swinging' | 'wallrun' | 'zipping';

/** What the player needs to know about the camera. */
export interface View {
  yaw: number;
  position: THREE.Vector3;
  forward: THREE.Vector3;
}

type ZipKind = 'perch' | 'wall' | 'ground';

/** Hand height above the feet, where the web attaches to the body. */
export const HAND_HEIGHT = 1.75;

const UP = new THREE.Vector3(0, 1, 0);
const _wish = new THREE.Vector3();
const _hand = new THREE.Vector3();
const _old = new THREE.Vector3();
const _tmp = new THREE.Vector3();
const _tmp2 = new THREE.Vector3();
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
  readonly contacts = makeContacts();

  readonly zipTarget = new THREE.Vector3();
  readonly zipNormal = new THREE.Vector3();
  zipKind: ZipKind = 'ground';
  private zipSpeed = 0;
  private zipTime = 0;

  private swingRetry = 0;
  /** set after landing/jumping so a held mouse button doesn't instantly re-web */
  private needSwingRepress = false;

  /** time since the state last changed (for animation) */
  stateTime = 0;
  onMessage: (text: string) => void = () => {};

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
    if (this.state !== 'swinging') this.swing.sinceRelease += dt;
    else this.swing.sinceRelease = 0;
    if (input.wasPressed('KeyR')) {
      this.respawn();
      return;
    }
    if (!input.isDown('Mouse0')) this.needSwingRepress = false;
    if (input.wasPressed('Mouse0')) this.swingRetry = 0;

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
    if (this.state === 'wallrun') {
      this.facing.copy(this.wall.normal).negate();
    } else {
      _tmp.set(this.vel.x, 0, this.vel.z);
      if (_tmp.lengthSq() > 1) this.facing.lerp(_tmp.normalize(), Math.min(1, dt * 10)).normalize();
      else if (_wish.lengthSq() > 0.01) this.facing.lerp(_wish, Math.min(1, dt * 10)).normalize();
    }
  }

  // ---------------------------------------------------------------- walking / falling / diving
  private stepFree(dt: number, input: Controls, view: View, wish: THREE.Vector3, sprint: boolean) {
    const P = CONFIG.player;
    const grounded = this.state === 'grounded';

    if (grounded) {
      const speed = sprint ? P.sprintSpeed : P.walkSpeed;
      const dvx = wish.x * speed - this.vel.x;
      const dvz = wish.z * speed - this.vel.z;
      const dl = Math.hypot(dvx, dvz);
      const maxDv = P.groundAccel * dt;
      const k = dl > maxDv ? maxDv / dl : 1;
      this.vel.x += dvx * k;
      this.vel.z += dvz * k;
      if (input.wasPressed('Space')) {
        this.vel.y = P.jumpSpeed;
        this.setState('airborne');
      }
    } else {
      const wl = wish.length();
      if (wl > 0.01) {
        const along = (this.vel.x * wish.x + this.vel.z * wish.z) / wl;
        if (along < P.airControlSpeed) {
          const add = Math.min(P.airAccel * dt, P.airControlSpeed - along);
          this.vel.addScaledVector(wish, add / wl);
        }
      }
    }

    const diving = this.state !== 'grounded' && input.isDown('KeyC');
    this.vel.y -= CONFIG.gravity * (diving ? CONFIG.dive.gravityMult : 1) * dt;
    if (diving) this.vel.addScaledVector(view.forward, CONFIG.dive.steerAccel * dt);
    if (this.state !== 'grounded') {
      const k = diving ? CONFIG.dive.drag : P.airDrag;
      this.vel.multiplyScalar(Math.max(0, 1 - k * this.vel.length() * dt));
    }

    this.pos.addScaledVector(this.vel, dt);
    this.world.resolveCapsule(this.pos, this.vel, P.radius, P.height, this.contacts);

    if (this.contacts.ground && this.vel.y <= 0.01) this.setState('grounded');
    else this.setState(diving ? 'diving' : 'airborne');

    // grab a wall?
    const c = this.contacts;
    if (c.wall && this.wall.cooldown <= 0) {
      const n = c.wallNormal;
      const intoInput = -(wish.x * n.x + wish.z * n.z);
      const intoVel = -(this.vel.x * n.x + this.vel.z * n.z);
      const air = this.state !== 'grounded';
      if ((air && (intoInput > 0.3 || intoVel > 3)) || (!air && sprint && intoInput > 0.5)) {
        this.enterWall(n);
        return;
      }
    }

    this.trySwing(input, view);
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
    const fromGround = this.state === 'grounded';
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
    if (!input.isDown('Mouse0')) {
      this.releaseSwing(false);
      return;
    }
    if (input.wasPressed('Space')) {
      this.releaseSwing(true);
      return;
    }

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
      this.setState('grounded');
    } else if (this.contacts.wall) {
      this.needSwingRepress = true;
      this.enterWall(this.contacts.wallNormal);
    }
  }

  private releaseSwing(jump: boolean) {
    const S = CONFIG.swing;
    this.setState('airborne');
    if (this.vel.y > 0) {
      this.vel.y += S.releaseBoostUp;
      _tmp.set(this.vel.x, 0, this.vel.z);
      if (_tmp.lengthSq() > 1) this.vel.addScaledVector(_tmp.normalize(), S.releaseBoostForward);
    }
    if (jump) {
      this.vel.y = Math.max(this.vel.y, 0) + S.jumpReleaseUp;
      this.needSwingRepress = true;
    }
  }

  // ---------------------------------------------------------------- wall running / climbing
  private enterWall(normal: THREE.Vector3) {
    this.wall.enter(normal);
    this.setState('wallrun');
    // keep some of the upward speed you hit the wall with
    this.vel.y = Math.max(this.vel.y, 0);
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
    if (input.isDown('Space')) {
      // point launch: fling yourself off the target
      this.vel.copy(_tmp2).multiplyScalar(Z.launchSpeed);
      this.vel.y = Z.launchUp;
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
