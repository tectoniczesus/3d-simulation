import * as THREE from 'three';
import type { Player } from '../player/Player';
import { BODY_CENTER } from '../player/Player';
import type { PlayerVisual } from '../player/PlayerVisual';
import type { SuitDamage } from '../player/SuitDamage';
import type { Arms } from './Arms';
import type { Weapons } from './Weapons';

/** Anyone in the fight: you, or a drone. The same suit, engine and weapons for all. */
export interface Fighter {
  name: string;
  hero: boolean;
  player: Player;
  visual: PlayerVisual;
  damage: SuitDamage;
  /** rockets and flares */
  weapons: Weapons;
  /** what is in its hands */
  arms: Arms;
  /** seconds a shock blast still keeps it down */
  stun: number;
  /** 0..CONFIG.bots.health. The hero's never drops: only his armor suffers. */
  health: number;
  alive: boolean;
  /** drawn (and hit) this much bigger than life */
  size: number;
  /** the one it is after; null: anybody (you choose for yourself) */
  foe: Fighter | null;
  /** seconds until a blast can knock him out again */
  knockRest: number;
}

export const chest = (f: Fighter, out: THREE.Vector3) => out.set(f.player.pos.x, f.player.pos.y + BODY_CENTER, f.player.pos.z);

const _o = new THREE.Vector3();
const _x = new THREE.Vector3();
const _q = new THREE.Quaternion();

/** Turns unit vector v toward unit vector to, by at most `most` radians. */
export function turnToward(v: THREE.Vector3, to: THREE.Vector3, most: number) {
  const a = v.angleTo(to);
  if (a < 1e-4) return;
  if (a <= most) {
    v.copy(to);
    return;
  }
  _x.crossVectors(v, to);
  if (_x.lengthSq() < 1e-8) _x.set(0, 1, 0).addScaledVector(v, -v.y);
  v.applyQuaternion(_q.setFromAxisAngle(_x.normalize(), most)).normalize();
}

/**
 * How far along a ray it passes someone within r (+ grow per metre), or -1.
 */
export function rayMeets(f: Fighter, from: THREE.Vector3, dir: THREE.Vector3, range: number, r: number, grow: number) {
  chest(f, _o).sub(from);
  const t = _o.dot(dir);
  if (t <= 0 || t > range + r) return -1;
  const off = Math.sqrt(Math.max(0, _o.lengthSq() - t * t));
  return off < r + t * grow ? Math.max(0.05, t - 0.3) : -1;
}
