import * as THREE from 'three';
import { Spring } from './Joint';

const DOWN = new THREE.Vector3(0, -1, 0);
const _d = new THREE.Vector3();
const _by = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _rest = new THREE.Quaternion();
const _swing = new THREE.Quaternion();
const _inv = new THREE.Quaternion();
const { clamp, smoothstep } = THREE.MathUtils;

/** how much of the arm's swing each shoulder lame goes along with, from the cap down */
const FOLLOW = [0.38, 0.68, 0.9];

/** Shoulder armor: a cap and lames over it that fan out one after another as the arm lifts. */
export interface ShoulderGuard {
  side: number;
  shoulder: THREE.Object3D;
  /** groups round the shoulder joint (children of `shoulder`): cap, upper lame, lower lame */
  lames: THREE.Group[];
  /** a heavy shell over it all, if there is one */
  shell?: THREE.Group;
}

/** A plate hanging from its top edge, pushed out by the thigh under it. */
export interface HipPlate {
  side: number;
  pivot: THREE.Group;
  axis: THREE.Vector3;
  thigh: THREE.Object3D;
}

/** The armor that has to give way as the body bends. */
export class Plates {
  private hang: Spring[];
  private angle = 0;

  constructor(
    private guards: ShoulderGuard[],
    private hips: HipPlate[],
  ) {
    this.hang = hips.map(() => new Spring(0, 30, 0.32));
  }

  get moving(): THREE.Object3D[] {
    return [...this.guards.flatMap((g) => g.lames), ...this.hips.map((h) => h.pivot)];
  }

  update(dt: number) {
    for (const g of this.guards) {
      const q = g.shoulder.quaternion;
      _d.copy(DOWN).applyQuaternion(q);
      const up = smoothstep(_d.y, -0.7, 0.5);
      this.turnOf(g.side);
      _inv.copy(q).invert();
      g.lames.forEach((l, i) => this.along(l, FOLLOW[i], up * (0.016 - i * 0.005)));
      if (g.shell) this.along(g.shell, 0.6, up * 0.02);
    }
    this.hips.forEach((h, i) => {
      _d.copy(DOWN).applyQuaternion(h.thigh.quaternion);
      const out = clamp(0.75 * Math.max(0, _d.x * h.side) + 0.42 * Math.max(0, _d.z) + 0.12 * Math.max(0, -_d.z), 0, 0.6);
      h.pivot.quaternion.setFromAxisAngle(h.axis, Math.max(-0.02, this.hang[i].step(Math.min(dt, 0.1), out)));
    });
  }

  /**
   * How the arm got to point along _d (as _axis and angle), leaving out its twist. Reckoned by
   * way of "a little out and ahead", and past straight up it counts on: so the plates can only
   * flip over with the hand down behind the other shoulder, where no arm goes.
   */
  private turnOf(side: number) {
    _by.set(side * 0.35, -0.85, 0.4).normalize();
    _swing.setFromUnitVectors(_by, _d).multiply(_rest.setFromUnitVectors(DOWN, _by));
    let s = _swing.w < 0 ? -1 : 1;
    if (s * _swing.w < 0.5 && s * (side * _swing.z - _swing.x) < 0) s = -s;
    this.angle = 2 * Math.acos(clamp(s * _swing.w, -1, 1));
    _axis.set(_swing.x, _swing.y, _swing.z).multiplyScalar(s);
    if (_axis.lengthSq() < 1e-10) _axis.set(1, 0, 0);
    _axis.normalize();
  }

  /** part of the swing, seen from the arm that has made all of it (and its twist) */
  private along(o: THREE.Object3D, share: number, lift: number) {
    o.quaternion.setFromAxisAngle(_axis, this.angle * share).premultiply(_inv);
    o.position.set(0, lift, 0).applyQuaternion(_inv);
  }
}
