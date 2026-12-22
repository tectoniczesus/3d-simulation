import * as THREE from 'three';
import { CONFIG } from '../config';
import { makeRayHit, type World } from '../world/Collision';
import type { View } from '../player/Player';

const _hit = makeRayHit();
const _want = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _right = new THREE.Vector3();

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
  /** 0..1 shake amount; decays over time */
  private trauma = 0;
  /** steady shake that doesn't decay (e.g. wind in freefall), 0..1 */
  rumble = 0;
  private time = 0;
  /** aim mode: camera pulls in over the shoulder and zooms a little */
  aiming = false;
  /** look out through the helmet instead of following behind */
  firstPerson = false;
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

  update(dt: number, mouseDX: number, mouseDY: number, playerPos: THREE.Vector3, speed: number) {
    const C = CONFIG.camera;
    this.yaw -= mouseDX * C.sensitivity;
    this.pitch = THREE.MathUtils.clamp(this.pitch - mouseDY * C.sensitivity, -1.45, 1.3);

    const cp = Math.cos(this.pitch);
    this.forward.set(-Math.sin(this.yaw) * cp, Math.sin(this.pitch), -Math.cos(this.yaw) * cp);
    _right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));

    _want.set(playerPos.x, playerPos.y + C.targetHeight, playerPos.z);
    if (!this.initialized) {
      this.target.copy(_want);
      this.initialized = true;
    }
    // follow tightly (fast swinging would otherwise leave the camera behind)
    this.target.lerp(_want, 1 - Math.exp(-30 * dt));

    this.aimBlend += ((this.aiming ? 1 : 0) - this.aimBlend) * (1 - Math.exp(-10 * dt));
    const wantDist =
      (C.distance + Math.min(speed * C.distancePerSpeed, C.maxExtraDistance)) * (1 - 0.45 * this.aimBlend);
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

    const wantFov = Math.min(C.maxFov, C.fov + Math.max(0, speed - 10) * C.fovPerSpeed) - 14 * this.aimBlend;
    this.baseFov += (wantFov - this.baseFov) * (1 - Math.exp(-4 * dt));
    this.fovKick *= Math.exp(-4 * dt);
    this.camera.fov = this.baseFov + this.fovKick;
    this.camera.updateProjectionMatrix();
  }
}
