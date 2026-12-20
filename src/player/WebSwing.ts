import * as THREE from 'three';
import { CONFIG } from '../config';
import { makeRayHit, type World } from '../world/Collision';

const DEG = Math.PI / 180;
const ELEVATIONS = [28, 40, 52, 64, 76].map((d) => d * DEG);
const YAW_OFFSETS = [-60, -42, -25, -10, 0, 10, 25, 42, 60].map((d) => d * DEG);

const _dir = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _velDir = new THREE.Vector3();
const _hit = makeRayHit();

/**
 * Picks where a web should stick: casts a fan of rays up and ahead and
 * scores each hit (distance, angle, how well it lines up with where you're going).
 */
export function findAnchor(
  world: World,
  hand: THREE.Vector3,
  camYaw: number,
  vel: THREE.Vector3,
  out: THREE.Vector3,
  outNormal: THREE.Vector3,
  /** side of the last web (-1 left, 1 right, 0 none): we prefer the other side */
  lastSide = 0,
): boolean {
  const cfg = CONFIG.swing;
  const rightX = Math.cos(camYaw);
  const rightZ = -Math.sin(camYaw);
  _velDir.set(vel.x, 0, vel.z);
  const hSpeed = _velDir.length();
  if (hSpeed > 1e-3) _velDir.divideScalar(hSpeed);

  let bestScore = -Infinity;
  let found = false;
  for (const elev of ELEVATIONS) {
    for (const yawOff of YAW_OFFSETS) {
      const yaw = camYaw + yawOff;
      const c = Math.cos(elev);
      _dir.set(-Math.sin(yaw) * c, Math.sin(elev), -Math.cos(yaw) * c);
      if (!world.raycast(hand, _dir, cfg.maxRange, _hit)) continue;
      if (_hit.box === -1) continue; // the ground is not an anchor
      if (_hit.point.y - hand.y < cfg.minAnchorAbove) continue;

      _fwd.set(_dir.x, 0, _dir.z).normalize();
      let score = 0;
      score -= Math.abs(_hit.dist - cfg.idealDistance) / cfg.idealDistance;
      score -= Math.abs(elev - cfg.idealElevationDeg * DEG) / (45 * DEG);
      score -= Math.abs(yawOff) / (90 * DEG);
      if (hSpeed > 3) score += 0.3 * _fwd.dot(_velDir);
      // alternate left/right so repeated swings don't drift you into one side of the street
      const lateral = (_hit.point.x - hand.x) * rightX + (_hit.point.z - hand.z) * rightZ;
      const side = lateral > 2 ? 1 : lateral < -2 ? -1 : 0;
      if (lastSide !== 0 && side === lastSide) score -= cfg.sameSidePenalty;
      if (score > bestScore) {
        bestScore = score;
        out.copy(_hit.point);
        outNormal.copy(_hit.normal);
        found = true;
      }
    }
  }

  if (!found && cfg.skyHook) {
    out.set(hand.x - Math.sin(camYaw) * 25, hand.y + 35, hand.z - Math.cos(camYaw) * 25);
    outNormal.set(0, -1, 0);
    found = true;
  }
  return found;
}

/** Rope state while swinging. */
export class WebSwing {
  /** where the web visibly sticks to the building */
  attachPoint = new THREE.Vector3();
  /**
   * the pendulum pivot used by the physics: pushed out from the wall toward the
   * street, so the bottom of the swing is in the open instead of inside the wall
   */
  anchor = new THREE.Vector3();
  length = 0;
  targetLength = 0;
  active = false;
  /** which side of the camera the last web went (-1 left, 1 right) */
  lastSide = 0;
  /** seconds since the last web was released (side preference fades after a while) */
  sinceRelease = 99;
  /** countdown to the next "is a building cutting the web?" check */
  losTimer = 0;
  blockedChecks = 0;

  attach(
    point: THREE.Vector3,
    normal: THREE.Vector3,
    hand: THREE.Vector3,
    vel: THREE.Vector3,
    fromGround: boolean,
    camYaw: number,
  ) {
    const cfg = CONFIG.swing;
    const lateral = (point.x - hand.x) * Math.cos(camYaw) - (point.z - hand.z) * Math.sin(camYaw);
    this.lastSide = lateral > 2 ? 1 : lateral < -2 ? -1 : 0;
    this.attachPoint.copy(point);
    this.anchor.copy(point);
    if (Math.abs(normal.y) < 0.5) {
      // don't push the pivot past the player (or it would pull you back toward the wall's far side)
      const playerOut = (hand.x - point.x) * normal.x + (hand.z - point.z) * normal.z;
      const out = Math.max(0, Math.min(cfg.pivotOffset, playerOut));
      this.anchor.x += normal.x * out;
      this.anchor.z += normal.z * out;
    }
    // squeeze the pivot's sideways offset (relative to travel direction) so the swing
    // arc mostly follows where you're going instead of yanking you across the street
    let dx = vel.x;
    let dz = vel.z;
    let dl = Math.hypot(dx, dz);
    if (dl < 3) {
      dx = -Math.sin(camYaw);
      dz = -Math.cos(camYaw);
      dl = 1;
    }
    dx /= dl;
    dz /= dl;
    const ox = this.anchor.x - hand.x;
    const oz = this.anchor.z - hand.z;
    const lat = -ox * dz + oz * dx; // offset along the left/right axis (-dz, dx)
    const squeeze = lat * (1 - cfg.lateralFactor);
    this.anchor.x -= -dz * squeeze;
    this.anchor.z -= dx * squeeze;
    this.length = this.anchor.distanceTo(hand);
    this.targetLength = this.length * (fromGround ? cfg.groundReelFactor : cfg.airReelFactor);
    this.active = true;
    this.losTimer = CONFIG.swing.lineOfSightInterval;
    this.blockedChecks = 0;
  }

  /** Shortens the rope over time, and keeps the bottom of the arc off the street. */
  updateLength(dt: number, handHeightAboveFeet: number) {
    const cfg = CONFIG.swing;
    const maxForClearance = this.anchor.y - cfg.groundClearance - handHeightAboveFeet;
    const target = Math.max(3, Math.min(this.targetLength, maxForClearance));
    if (this.length > target) this.length = Math.max(target, this.length - cfg.reelSpeed * dt);
  }

  /**
   * Keeps the hand within rope length of the anchor (position-based: the
   * caller derives velocity from how far the player actually moved).
   */
  constrain(hand: THREE.Vector3, pos: THREE.Vector3) {
    const dx = hand.x - this.anchor.x;
    const dy = hand.y - this.anchor.y;
    const dz = hand.z - this.anchor.z;
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (len <= this.length || len < 1e-6) return;
    // only correct part of the stretch each step: the web gives a little, like an elastic line
    const k = ((len - this.length) / len) * CONFIG.swing.ropeStiffness;
    pos.x -= dx * k;
    pos.y -= dy * k;
    pos.z -= dz * k;
  }
}
