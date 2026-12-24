import * as THREE from 'three';
import { CONFIG } from '../config';
import { makeRayHit, type World } from '../world/Collision';
import type { View } from '../player/Player';

const _hit = makeRayHit();
const _want = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _right = new THREE.Vector3();
const _aim = new THREE.Vector3();

/**
 * Third-person over-the-shoulder camera. Mouse controls yaw/pitch; distance
 * and field of view grow with speed; pulls in when a building is in the way.
 */
export class FollowCamera implements View {
  yaw = 0;
  pitch = -0.15;
  readonly position = new THREE.Vector3();
  readonly forward = new THREE.Vector3(0, 0, -1);
  private target = new THREE.Vector3();
  private distance = CONFIG.camera.distance;
  private initialized = false;
  private lastWant = new THREE.Vector3();
  /** a sudden step up or down still being smoothed out (m), and the climb rate last frame */
  private stepOffset = 0;
  private lastY = 0;
  private lastVy = 0;
  /** how far the camera is still pulled in from where it wants to be (m) */
  private pull = 0;
  /** 0..1 shake amount; decays over time */
  private trauma = 0;
  /** steady shake that doesn't decay (e.g. wind in freefall), 0..1 */
  rumble = 0;
  private time = 0;
  /** aim mode: camera pulls in over the shoulder and zooms a little */
  aiming = false;
  /** look out through the helmet instead of following behind */
  firstPerson = false;
  /** there is a fight on: keep the view narrow enough to see who is out there */
  fighting = false;
  /** roll the view this much (radians) to lean with the hero in banked turns */
  roll = 0;
  private rollNow = 0;
  private aimBlend = 0;
  /** extra field of view that snaps in and decays (boost / sonic boom punch) */
  private fovKick = 0;
  private baseFov = CONFIG.camera.fov;

  kick(degrees: number) {
    this.fovKick = Math.max(this.fovKick, degrees);
  }

  /** Add camera shake from an impact of the given speed (m/s). */
  shake(impactSpeed: number) {
    this.trauma = Math.min(1, this.trauma + impactSpeed / 50);
  }

  constructor(
    readonly camera: THREE.PerspectiveCamera,
    private world: World,
  ) {}

  /** Points the camera (used on respawn). */
  setYaw(yaw: number) {
    this.yaw = yaw;
  }

  /** Swings the view toward a place by a share of the way (aim assist). */
  pullTo(at: THREE.Vector3, share: number) {
    _dir.subVectors(at, this.position).normalize();
    let yaw = Math.atan2(-_dir.x, -_dir.z) - this.yaw;
    yaw -= Math.round(yaw / (Math.PI * 2)) * Math.PI * 2;
    this.yaw += yaw * share;
    this.pitch += (Math.asin(THREE.MathUtils.clamp(_dir.y, -1, 1)) - this.pitch) * share;
  }

  update(dt: number, mouseDX: number, mouseDY: number, playerPos: THREE.Vector3, speed: number) {
    const C = CONFIG.camera;
    this.yaw -= mouseDX * C.sensitivity;
    this.pitch = THREE.MathUtils.clamp(this.pitch - mouseDY * C.sensitivity, -1.45, 1.3);

    const cp = Math.cos(this.pitch);
    this.forward.set(-Math.sin(this.yaw) * cp, Math.sin(this.pitch), -Math.cos(this.yaw) * cp);
    _right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));

    _want.set(playerPos.x, playerPos.y + C.targetHeight, playerPos.z);
    const y = _want.y;
    if (!this.initialized || this.lastWant.distanceToSquared(_want) > 100) {
      this.target.copy(_want);
      this.lastWant.copy(_want);
      this.lastY = y;
      this.lastVy = 0;
      this.stepOffset = 0;
      this.initialized = true;
    }
    if (dt > 0) {
      // a curb, a landing stop or getting up moves you in one frame: take it gently
      const dy = y - this.lastY;
      this.lastY = y;
      const jump = dy - this.lastVy * dt;
      if (speed < 25 && Math.abs(jump) > 0.08 && Math.abs(jump) < 1.5 && Math.abs(jump) / dt > 5) {
        this.stepOffset -= jump;
        this.lastVy = 0;
      } else this.lastVy = dy / dt;
      this.stepOffset *= Math.exp(-C.stepEase * dt);
      _want.y += this.stepOffset;
      // follow tightly, the same at any frame rate: the exact answer for a target that
      // moved in a straight line during the frame
      // (it may trail behind him only so far, or he shrinks to a dot at top speed)
      const follow = Math.max(C.follow, speed / C.maxTrail);
      const e = Math.exp(-follow * dt);
      _aim.subVectors(_want, this.lastWant).multiplyScalar((1 - e) / (follow * dt));
      this.target.sub(this.lastWant).multiplyScalar(e).add(_want).sub(_aim);
      this.lastWant.copy(_want);
    }

    this.aimBlend += ((this.aiming ? 1 : 0) - this.aimBlend) * (1 - Math.exp(-10 * dt));
    const wantDist =
      Math.max(C.minDistance, C.distance - speed * C.closerPerSpeed) * (1 - 0.45 * this.aimBlend);
    this.distance += (wantDist - this.distance) * (1 - Math.exp(-3 * dt));

    // desired camera spot: behind and over the right shoulder
    _want
      .copy(this.target)
      .addScaledVector(this.forward, -this.distance)
      .addScaledVector(_right, C.shoulderOffset * (1 + 0.4 * this.aimBlend));
    _dir.subVectors(_want, this.target);
    const len = _dir.length();
    _dir.divideScalar(len);
    let d = len;
    if (this.world.raycast(this.target, _dir, len + 0.3, _hit)) d = Math.max(0.3, _hit.dist - 0.3);
    // pull in at once (never look through a wall), ease back out
    this.pull = Math.max(Math.max(0, len - d), this.pull * Math.exp(-C.pullOutRate * dt));
    d = Math.max(0.3, len - this.pull);
    this.position.copy(this.target).addScaledVector(_dir, d);
    if (this.position.y < 0.3) this.position.y = 0.3;

    // at the eyes (raised a touch and forward, clear of the shoulders when flying flat)
    if (this.firstPerson) this.position.set(playerPos.x, playerPos.y + 1.7, playerPos.z).addScaledVector(this.forward, 0.25);

    this.camera.position.copy(this.position);
    _want.copy(this.position).add(this.forward);
    this.camera.lookAt(_want);
    this.rollNow += (this.roll - this.rollNow) * (1 - Math.exp(-3 * dt));
    if (Math.abs(this.rollNow) > 1e-4) this.camera.rotateZ(this.rollNow);

    // shake: smooth noise, strength = trauma squared (small hits barely shake)
    this.time += dt;
    this.trauma = Math.max(0, this.trauma - dt * 1.6);
    const amt = Math.max(this.trauma * this.trauma, this.rumble * 0.25);
    if (amt > 0.001) {
      const t = this.time * 32;
      const n = (a: number, b: number) => Math.sin(t * a + b) * 0.6 + Math.sin(t * a * 1.7 + b * 2.3) * 0.4;
      this.camera.rotateX(n(1.0, 0.3) * 0.05 * amt);
      this.camera.rotateY(n(0.9, 1.7) * 0.05 * amt);
      this.camera.rotateZ(n(0.7, 4.1) * 0.08 * amt);
    }

    const wantFov = Math.min(this.fighting ? C.fightFov : C.maxFov, C.fov + Math.max(0, speed - 10) * C.fovPerSpeed) - 14 * this.aimBlend;
    this.baseFov += (wantFov - this.baseFov) * (1 - Math.exp(-4 * dt));
    this.fovKick *= Math.exp(-4 * dt);
    this.camera.fov = this.baseFov + this.fovKick;
    this.camera.updateProjectionMatrix();
  }
}
