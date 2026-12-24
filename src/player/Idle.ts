import * as THREE from 'three';
import type { Rig } from './AirMotion';
import type { Player } from './Player';

const { lerp, smoothstep } = THREE.MathUtils;
/** seconds each gesture takes: trying a gauntlet, loosening the shoulders, looking about */
const LENGTH = [3.4, 2.6, 3.6];
const FIST = 0;
const LOOSEN = 1;
const LOOK = 2;

/** What he does while nothing happens. */
export class Idle {
  private calm = 0;
  private due = 6;
  private act = -1;
  private t = 0;
  private hand = 1;
  /** how far into a gesture he is, 0..1 */
  amount = 0;

  constructor(private rig: Rig) {}

  /** something happened to him */
  wake() {
    this.calm = 0;
    if (this.act >= 0) this.t = Math.max(this.t, LENGTH[this.act] - 0.3);
  }

  /** Bends the joint targets already set for standing or hovering. */
  pose(dt: number, player: Player, busy: boolean) {
    const floating = player.state === 'hover' && player.speed < 3 && player.stateTime > 2;
    const still = !busy && ((player.state === 'grounded' && player.speed < 0.4) || floating);
    this.calm = still ? this.calm + dt : 0;
    if (this.act < 0) {
      this.amount = 0;
      if (this.calm < this.due) return;
      // (in the air the hands are holding him up)
      this.act = floating ? LOOK : Math.floor(Math.random() * 3);
      this.hand = Math.random() < 0.7 ? 0 : 1;
      this.t = 0;
    }
    const len = LENGTH[this.act];
    // called away: let go at once
    this.t = still ? this.t + dt : Math.max(this.t + dt, len - 0.3);
    if (this.t >= len) {
      this.act = -1;
      this.amount = 0;
      this.calm = 0;
      this.due = 6 + Math.random() * 7;
      return;
    }
    const t = this.t;
    const k = (this.amount = smoothstep(t, 0, 0.6) * (1 - smoothstep(t, len - 0.55, len)));
    const { spine, neck, shoulders, elbows, hands } = this.rig;
    if (this.act === FIST) {
      const s = this.hand;
      const side = s ? 1 : -1;
      const sh = shoulders[s].target;
      sh.set(lerp(sh.x, -0.62, k), lerp(sh.y, -side * 0.5, k), lerp(sh.z, side * 0.16, k));
      elbows[s].target.x = lerp(elbows[s].target.x, -1.62, k);
      hands[s].curl = lerp(hands[s].curl, 0.85 + 0.7 * Math.sin((t - 0.5) * 4.6), k);
      neck.target.x += 0.34 * k;
      neck.target.y += side * 0.32 * k;
    } else if (this.act === LOOSEN) {
      const a = t * 4.4;
      for (const s of [0, 1]) {
        const side = s ? 1 : -1;
        shoulders[s].target.x += Math.sin(a) * 0.3 * k;
        shoulders[s].target.z += side * (0.12 + Math.cos(a) * 0.12) * k;
        elbows[s].target.x -= 0.25 * k;
        hands[s].curl = lerp(hands[s].curl, 1.35, k);
      }
      spine.target.x -= 0.07 * k;
      neck.target.z += Math.sin(t * 2.4) * 0.34 * k;
    } else {
      const turn = Math.sin((t / len) * Math.PI * 2);
      neck.target.y += turn * 0.75 * k;
      neck.target.x += Math.sin(t * 1.9) * 0.1 * k;
      spine.target.y += turn * 0.14 * k;
    }
  }
}
