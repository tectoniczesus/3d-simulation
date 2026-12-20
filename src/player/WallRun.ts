import * as THREE from 'three';
import { CONFIG } from '../config';

const UP = new THREE.Vector3(0, 1, 0);

/**
 * Wall running / climbing state. Input is read relative to the wall:
 * pushing toward the wall climbs up, away climbs down, sideways runs along it.
 */
export class WallRun {
  normal = new THREE.Vector3(1, 0, 0);
  /** time before you may grab a wall again (after jumping off) */
  cooldown = 0;
  /** last frame's climb input, used for the animation */
  climbInput = 0;
  alongInput = 0;

  private right = new THREE.Vector3();

  /** how long we've gone without touching the wall */
  lostTime = 0;

  enter(normal: THREE.Vector3) {
    this.normal.copy(normal);
    this.lostTime = 0;
  }

  /** Horizontal direction along the wall (to your right while facing the wall). */
  wallRight(out: THREE.Vector3) {
    // facing the wall means looking along -normal; right = (-normal) x up = up x normal
    return out.crossVectors(UP, this.normal).normalize();
  }

  /** Moves vel toward the target wall velocity for this step. */
  applyMovement(vel: THREE.Vector3, wish: THREE.Vector3, sprint: boolean, dt: number) {
    const cfg = CONFIG.wall;
    const right = this.wallRight(this.right);
    const along = wish.dot(right);
    const into = -wish.dot(this.normal);
    this.climbInput = into;
    this.alongInput = along;

    const climb = sprint ? cfg.climbSprintSpeed : cfg.climbSpeed;
    const targetUp = into * climb; // W = up, S = down, nothing = cling
    const targetAlong = along * cfg.runSpeed * (sprint ? 1.3 : 1);

    const curAlong = vel.dot(right);
    const maxDv = cfg.accel * dt;
    const newUp = vel.y + THREE.MathUtils.clamp(targetUp - vel.y, -maxDv, maxDv);
    // no sideways input: keep running with the momentum you hit the wall with, fading slowly
    const alongDv = Math.abs(along) < 0.1 ? cfg.runFriction * dt : maxDv;
    const newAlong = curAlong + THREE.MathUtils.clamp(targetAlong - curAlong, -alongDv, alongDv);

    vel.copy(right).multiplyScalar(newAlong);
    vel.y = newUp;
    vel.addScaledVector(this.normal, -cfg.stickForce);
    return targetUp;
  }
}
