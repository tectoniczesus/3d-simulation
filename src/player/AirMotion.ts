import * as THREE from 'three';
import type { Hand } from './Handling';
import { Swivel, type Joint } from './Joint';
import type { Player } from './Player';

/** left (his right side, model -X) first in every pair, as the rig is built */
export interface Rig {
  pelvis: Joint;
  spine: Joint;
  neck: Joint;
  shoulders: Joint[];
  elbows: Joint[];
  hips: Joint[];
  knees: Joint[];
  ankles: Joint[];
  hands: Hand[];
}

const _q = new THREE.Quaternion();
const _wob = new THREE.Quaternion();
const _e = new THREE.Euler();
const { clamp, lerp, smoothstep } = THREE.MathUtils;

/** smooth wandering between -1 and 1 */
const drift = (t: number, seed: number) => Math.sin(t + seed) * 0.5 + Math.sin(t * 1.83 + seed * 2.7) * 0.3 + Math.sin(t * 3.11 + seed * 5.1) * 0.2;

/**
 * The body in the air. It turns with weight (starts slowly, swings a little past), and it
 * bends doing so: head and chest go into a turn first, the legs trail, one arm comes out and
 * the other tucks in, hard g folds it up, speed presses it flat and shakes it.
 *
 * Model space: +Y out of the head (ahead, in flight), +Z out of the chest, +X his left.
 */
export class AirMotion {
  private readonly body = new Swivel();
  private flying = false;
  /** how fast the body turns, about its own axes (rad/s), smoothed */
  readonly rate = new THREE.Vector3();
  /** into a turn: -1 to his right .. 1 to his left; and how hard he pulls round, 0..1 */
  steer = 0;
  pull = 0;
  /** floating on the jets: how far off its place the body is (m) */
  readonly sway = new THREE.Vector3();
  private time = Math.random() * 50;

  constructor(private rig: Rig) {}

  /** Turns `q` toward `goal`; powered: hovering or flying (otherwise at `rate` 1/s, no swing). */
  turn(dt: number, q: THREE.Quaternion, goal: THREE.Quaternion, player: Player, rate: number, quick = 0) {
    const flight = player.state === 'flight';
    const air = flight || player.state === 'hover';
    if (air) {
      if (!this.flying) {
        this.body.q.copy(q);
        this.body.w.set(0, 0, 0);
      }
      this.body.step(Math.min(dt, 0.1), goal, quick || (flight ? 15 : 12), quick ? 0.95 : 0.74);
      q.copy(this.body.q);
    } else q.slerp(goal, 1 - Math.exp(-rate * dt));
    this.flying = air;

    const k = 1 - Math.exp(-11 * dt);
    if (air) this.body.w.clampLength(0, quick ? 22 : 9);
    _q.copy(q).invert();
    const w = air ? _w.copy(this.body.w).applyQuaternion(_q) : _w.set(0, 0, 0);
    this.rate.lerp(w, k);
    const fast = flight ? smoothstep(player.speed, 20, 60) : 0;
    this.steer += (clamp(-this.rate.y * 0.26 - this.rate.z * 0.5 - player.bank * 0.25, -1, 1) * fast - this.steer) * k;
    this.pull += (clamp(-this.rate.x * 0.32 + (player.gLoad - 1.3) * 0.08, 0, 1) * fast - this.pull) * k;
  }

  /** Hovering, the jets never quite hold him still: a slow float and tilt on top of it all. */
  float(dt: number, player: Player, root: THREE.Object3D) {
    this.time += dt;
    const t = this.time;
    const on = player.state === 'hover' && !(player.tookOff && player.stateTime < 0.6) ? 1 - smoothstep(player.speed, 2, 14) * 0.6 : 0;
    const k = 1 - Math.exp(-3 * dt);
    this.sway.x += (drift(t * 0.7, 1) * 0.045 * on - this.sway.x) * k;
    this.sway.y += (drift(t * 1.15, 4) * 0.05 * on - this.sway.y) * k;
    this.sway.z += (drift(t * 0.8, 9) * 0.045 * on - this.sway.z) * k;
    root.position.add(this.sway);
    // it leans the way it is about to slide
    if (on > 0) root.quaternion.multiply(_wob.setFromEuler(_e.set(this.sway.z * 0.8, 0, -this.sway.x * 0.8)));
  }

  /** Bends the pose (joint targets already set for hover or flight). */
  bend(player: Player) {
    const { pelvis, spine, neck, shoulders, elbows, hips, knees, ankles, hands } = this.rig;
    const flight = player.state === 'flight';
    if (!flight && player.state !== 'hover') return;
    const w = this.rate;
    const x = clamp(w.x, -4, 4);
    const y = clamp(w.y, -5, 5);
    const z = clamp(w.z, -4, 4);
    if (!flight) {
      // turning on the spot: chest first, hips and legs after
      spine.target.y += y * 0.05;
      pelvis.target.y -= y * 0.07;
      for (const s of [0, 1]) {
        const side = s ? 1 : -1;
        shoulders[s].target.z += side * Math.abs(y) * 0.05;
        hips[s].target.y -= y * 0.05;
        hips[s].target.x -= side * y * 0.05;
      }
      return;
    }
    const open = 1 - player.brakeBlend;
    const speed = player.speed;
    // slow, he hangs on spread arms and loose legs; fast, everything is pressed flat
    const slow = (1 - smoothstep(speed, 28, 95)) * (player.boosting ? 0.3 : 1) * open;
    const t = this.time;
    const shake = open * (0.004 + 0.016 * Math.min(1.4, (speed / 120) ** 2)) * (player.boosting ? 1.4 : 1) + player.airbrake * 0.012 * Math.min(1, speed / 60);
    const pull = this.pull * open;
    spine.target.x -= pull * 0.24 + clamp(-x, -1, 1) * 0.07 * open;
    spine.target.z += z * 0.09 * open;
    spine.target.y += y * 0.04 * open;
    neck.target.x -= pull * 0.25;
    neck.target.z += z * 0.12 * open;
    // the eyes stay on the horizon
    neck.target.y -= clamp(player.bank, -1.2, 1.2) * 0.3 * open;
    pelvis.target.y -= y * 0.05 * open;
    pelvis.target.x += pull * 0.1;
    for (const s of [0, 1]) {
      const side = s ? 1 : -1;
      const inside = Math.max(0, side * this.steer) * open;
      const outside = Math.max(0, -side * this.steer) * open;
      const j = (f: number, seed: number) => Math.sin(t * f + seed + s * 2.3) * shake;
      shoulders[s].target.x += pull * 0.22 - side * y * 0.07 * open + slow * -0.1 + j(71, 0) - inside * 0.35;
      shoulders[s].target.z += side * (slow * 0.24 + pull * 0.1 + outside * 0.27 + inside * 0.04) + j(83, 1);
      shoulders[s].target.y += side * (inside - outside) * 0.25;
      elbows[s].target.x -= slow * 0.22 + pull * 0.3 + inside * 0.45;
      hips[s].target.x += pull * 0.2 + clamp(-x, -1, 1) * 0.1 * open - side * y * 0.05 * open + j(59, 2);
      hips[s].target.z += side * (slow * 0.03 + pull * 0.02) - z * 0.1 * open + j(67, 3);
      knees[s].target.x += pull * (s ? 0.4 : 0.2) + slow * (s ? 0.26 : 0.12) + outside * 0.12 + Math.abs(j(47, 4)) * 2;
      ankles[s].target.x += -pull * 0.3 - slow * 0.12;
      // the soles steer: they swing the tail out of the turn
      ankles[s].target.z += clamp(this.steer * 0.25 - z * 0.1, -0.35, 0.35) * open;
      hands[s].curl = lerp(hands[s].curl, 1.1, pull * 0.8);
    }
  }
}
const _w = new THREE.Vector3();
