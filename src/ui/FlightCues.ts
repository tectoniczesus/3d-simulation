import * as THREE from 'three';
import { CONFIG } from '../config';
import type { Player } from '../player/Player';
import type { World } from '../world/Collision';
import { makeRayHit } from '../world/Collision';
import { BODY_CENTER } from '../player/Player';
import { stoppingDistance } from '../player/Braking';

const _p = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _d = new THREE.Vector3();
const _dv = new THREE.Vector3();
const _g = new THREE.Vector3();
const _hit = makeRayHit();

const PATH_T = 3.5; // seconds of path shown
const PATH_STEP = 0.25;

/**
 * Momentum and braking cues drawn over the view:
 *  - flight-path marker: where your momentum is actually carrying you (not where you aim)
 *  - predicted path: dots along the curve you're carving (velocity + current acceleration),
 *    ending in an impact marker with the time left if it runs into something
 *  - stop point: while braking, where you'll come to a stop, and the distance
 *  - BRAKE / PULL UP warnings when the stopping distance runs out
 *  - thrust and air-brake arcs around the crosshair, and the G you're pulling
 *  - the suit damage diagram (bottom right)
 */
export class FlightCues {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private acc = new THREE.Vector3();
  private lastVel = new THREE.Vector3();
  private hasLast = false;
  private time = 0;
  private gLoad = 0;
  /** 0 none, 1 caution, 2 danger (read by the audio) */
  warning = 0;
  private pts: { x: number; y: number; on: boolean }[] = [];

  constructor(parent: HTMLElement) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'cues';
    parent.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d')!;
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  private resize() {
    const r = Math.min(1.5, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(window.innerWidth * r);
    this.canvas.height = Math.round(window.innerHeight * r);
  }

  /** Projects a world point; returns false if it's behind the camera. */
  private project(v: THREE.Vector3, cam: THREE.Camera, out: { x: number; y: number }) {
    _p.copy(v).project(cam);
    if (_p.z > 1 || _p.z < -1) return false;
    out.x = (_p.x * 0.5 + 0.5) * this.canvas.width;
    out.y = (-_p.y * 0.5 + 0.5) * this.canvas.height;
    return true;
  }

  update(
    dt: number,
    cam: THREE.PerspectiveCamera,
    player: Player,
    world: World,
    damage: { zones: number[]; integrity: number; repairing: boolean },
    visible: boolean,
  ) {
    const c = this.ctx;
    const W = this.canvas.width;
    const H = this.canvas.height;
    const S = H / 900; // UI scale
    c.clearRect(0, 0, W, H);
    this.warning = 0;
    if (!visible) return;
    this.time += dt;

    // smoothed acceleration from the change in velocity
    if (this.hasLast && dt > 0) {
      _dv.subVectors(player.vel, this.lastVel).divideScalar(dt);
      if (_dv.length() > 200) _dv.setLength(200);
      this.acc.lerp(_dv, Math.min(1, dt * 6));
    }
    this.lastVel.copy(player.vel);
    this.hasLast = true;

    const sp = player.speed;
    const flying = player.state === 'flight' || player.state === 'hover' || player.state === 'airborne' || player.state === 'freefall';
    const g = CONFIG.gravity;
    // G load: the push you feel, besides gravity (turning, braking)
    const feel = _a.copy(this.acc);
    feel.y += g;
    this.gLoad += (feel.length() / g - this.gLoad) * Math.min(1, dt * 4);

    const cx = W / 2;
    const cy = H / 2;
    const scr = { x: 0, y: 0 };

    if (flying && sp > 8) {
      // --- predicted path, and where it runs into something
      const o = _a.set(player.pos.x, player.pos.y + BODY_CENTER, player.pos.z);
      let impactT = -1;
      let impactNormalY = 0;
      this.pts.length = 0;
      const accel = player.state === 'flight' ? this.acc : _g.set(0, player.powered ? 0 : -g, 0);
      for (let t = PATH_STEP; t <= PATH_T + 1e-6; t += PATH_STEP) {
        _b.copy(o).addScaledVector(player.vel, t).addScaledVector(accel, 0.5 * t * t);
        const prevT = t - PATH_STEP;
        _p.copy(o).addScaledVector(player.vel, prevT).addScaledVector(accel, 0.5 * prevT * prevT);
        _d.subVectors(_b, _p);
        const len = _d.length();
        if (len > 1e-3 && world.raycast(_p, _d.divideScalar(len), len, _hit)) {
          impactT = prevT + (_hit.dist / len) * PATH_STEP;
          impactNormalY = _hit.normal.y;
          _b.copy(_hit.point);
          const on = this.project(_b, cam, scr);
          this.pts.push({ x: scr.x, y: scr.y, on });
          break;
        }
        const on = this.project(_b, cam, scr);
        this.pts.push({ x: scr.x, y: scr.y, on });
      }
      for (let i = 0; i < this.pts.length - (impactT >= 0 ? 1 : 0); i++) {
        const q = this.pts[i];
        if (!q.on) continue;
        const k = 1 - i / (PATH_T / PATH_STEP);
        c.fillStyle = `rgba(150, 235, 255, ${0.25 + 0.45 * k})`;
        c.beginPath();
        c.arc(q.x, q.y, (2 + 2.5 * k) * S, 0, Math.PI * 2);
        c.fill();
      }

      // --- stopping distance if you brake now (see Braking.ts)
      const dStop = stoppingDistance(sp, player.brakeBlend);
      const tStop = (2 * dStop) / Math.max(sp, 1); // rough
      const dImpact = impactT >= 0 ? impactT * sp : Infinity;

      // --- warnings
      const caution = impactT >= 0 && sp > 20 && (impactT < 3 || dStop > dImpact * 0.8);
      const danger = impactT >= 0 && sp > 20 && (impactT < 1.4 || (dStop > dImpact && impactT < 2.5));
      this.warning = danger ? 2 : caution ? 1 : 0;
      if (impactT >= 0) {
        const last = this.pts[this.pts.length - 1];
        if (last?.on) {
          const col = danger ? '255, 70, 60' : caution ? '255, 190, 60' : '150, 235, 255';
          c.strokeStyle = `rgba(${col}, 0.95)`;
          c.lineWidth = 2.5 * S;
          const r = 10 * S;
          c.beginPath();
          c.moveTo(last.x - r, last.y - r);
          c.lineTo(last.x + r, last.y + r);
          c.moveTo(last.x + r, last.y - r);
          c.lineTo(last.x - r, last.y + r);
          c.stroke();
          c.fillStyle = `rgba(${col}, 0.95)`;
          c.font = `${Math.round(12 * S)}px ui-monospace, Consolas, monospace`;
          c.textAlign = 'left';
          c.fillText(`${impactT.toFixed(1)}s`, last.x + r + 4 * S, last.y + 4 * S);
        }
      }
      if (this.warning > 0) {
        const blink = danger ? Math.sin(this.time * 18) > -0.3 : true;
        if (blink) {
          const msg = impactNormalY > 0.6 ? 'PULL UP' : 'BRAKE';
          c.textAlign = 'center';
          c.font = `bold ${Math.round((danger ? 30 : 22) * S)}px system-ui, sans-serif`;
          c.fillStyle = danger ? 'rgba(255, 70, 60, 0.95)' : 'rgba(255, 190, 60, 0.9)';
          c.fillText(danger ? msg : `${msg}?`, cx, cy - 70 * S);
          c.font = `${Math.round(12 * S)}px ui-monospace, Consolas, monospace`;
          c.fillText(`stop ${Math.round(dStop)} m · obstacle ${Math.round(dImpact)} m`, cx, cy - 50 * S);
        }
      }

      // --- stop point while braking
      if (player.braking || player.airbrake > 0.4) {
        _b.copy(o).addScaledVector(_d.copy(player.vel).normalize(), Math.min(dStop, 2000));
        if (this.project(_b, cam, scr)) {
          const r = 13 * S;
          c.strokeStyle = 'rgba(255, 220, 120, 0.9)';
          c.lineWidth = 2 * S;
          c.beginPath();
          // bracket: a square with its corners only
          for (const [sx, sy] of [
            [-1, -1],
            [1, -1],
            [1, 1],
            [-1, 1],
          ]) {
            c.moveTo(scr.x + sx * r, scr.y + sy * r * 0.4);
            c.lineTo(scr.x + sx * r, scr.y + sy * r);
            c.lineTo(scr.x + sx * r * 0.4, scr.y + sy * r);
          }
          c.stroke();
          c.fillStyle = 'rgba(255, 220, 120, 0.95)';
          c.font = `${Math.round(12 * S)}px ui-monospace, Consolas, monospace`;
          c.textAlign = 'center';
          c.fillText(`STOP ${Math.round(dStop)} m · ${tStop.toFixed(1)} s`, scr.x, scr.y + r + 14 * S);
        }
      }

      // --- flight-path marker: a ring with wings and a fin, where the momentum points
      _b.copy(o).addScaledVector(_d.copy(player.vel).normalize(), 300);
      if (this.project(_b, cam, scr)) {
        const r = 7 * S;
        c.strokeStyle = 'rgba(160, 255, 190, 0.95)';
        c.lineWidth = 2 * S;
        c.beginPath();
        c.arc(scr.x, scr.y, r, 0, Math.PI * 2);
        c.moveTo(scr.x - r, scr.y);
        c.lineTo(scr.x - r * 2.6, scr.y);
        c.moveTo(scr.x + r, scr.y);
        c.lineTo(scr.x + r * 2.6, scr.y);
        c.moveTo(scr.x, scr.y - r);
        c.lineTo(scr.x, scr.y - r * 2);
        c.stroke();
      }

      // --- thrust (left) and air brake (right) arcs around the crosshair, and G
      const R = 34 * S;
      c.lineWidth = 3 * S;
      c.strokeStyle = 'rgba(255, 255, 255, 0.15)';
      c.beginPath();
      c.arc(cx, cy, R, Math.PI * 0.65, Math.PI * 1.35);
      c.stroke();
      c.beginPath();
      c.arc(cx, cy, R, -Math.PI * 0.35, Math.PI * 0.35);
      c.stroke();
      const th = Math.min(1, player.thrust / 3) * player.power;
      c.strokeStyle = player.boosting ? 'rgba(255, 170, 80, 0.9)' : 'rgba(150, 235, 255, 0.8)';
      c.beginPath();
      c.arc(cx, cy, R, Math.PI * 1.35 - th * Math.PI * 0.7, Math.PI * 1.35);
      c.stroke();
      if (player.airbrake > 0.01) {
        c.strokeStyle = 'rgba(255, 220, 120, 0.9)';
        c.beginPath();
        c.arc(cx, cy, R, Math.PI * 0.35 - player.airbrake * Math.PI * 0.7, Math.PI * 0.35);
        c.stroke();
      }
      if (player.state === 'flight' && this.gLoad > 1.6) {
        c.fillStyle = this.gLoad > 5 ? 'rgba(255, 120, 80, 0.95)' : 'rgba(255, 255, 255, 0.8)';
        c.font = `${Math.round(12 * S)}px ui-monospace, Consolas, monospace`;
        c.textAlign = 'center';
        c.fillText(`${this.gLoad.toFixed(1)} G`, cx, cy + R + 16 * S);
      }
    }

    this.drawDamage(damage, W, H, S);
  }

  /** Little body diagram, each part colored by its damage. */
  private drawDamage(dmg: { zones: number[]; integrity: number; repairing: boolean }, W: number, H: number, S: number) {
    const c = this.ctx;
    const any = dmg.zones.some((z) => z > 0.01);
    const x0 = W - 90 * S;
    const y0 = H - 150 * S;
    const col = (d: number) => {
      // green -> yellow -> orange -> red as damage builds
      const h = 120 * (1 - Math.min(1, d * 1.15));
      return `hsla(${h}, 85%, ${55 - d * 10}%, ${any ? 0.85 : 0.35})`;
    };
    const part = (z: number, x: number, y: number, w: number, h: number, r = 4) => {
      c.fillStyle = col(dmg.zones[z]);
      c.beginPath();
      c.roundRect(x0 + x * S, y0 + y * S, w * S, h * S, r * S);
      c.fill();
    };
    part(1, -9, 0, 18, 20, 7); // helmet
    part(0, -15, 23, 30, 42, 6); // torso
    part(2, -27, 25, 10, 40, 4); // left arm (screen left)
    part(3, 17, 25, 10, 40, 4); // right arm
    part(4, -14, 68, 12, 48, 4); // left leg
    part(5, 2, 68, 12, 48, 4); // right leg
    if (dmg.zones[6] > 0.01) part(6, -10, 30, 20, 8, 3); // pack
    c.textAlign = 'center';
    c.font = `${Math.round(11 * S)}px ui-monospace, Consolas, monospace`;
    c.fillStyle = any ? 'rgba(255,255,255,0.85)' : 'rgba(255,255,255,0.35)';
    c.fillText(`SUIT ${Math.round(dmg.integrity * 100)}%`, x0, y0 + 132 * S);
    if (dmg.repairing) {
      c.fillStyle = `rgba(150, 235, 255, ${0.6 + 0.4 * Math.sin(this.time * 6)})`;
      c.fillText('REPAIRING', x0, y0 + 146 * S);
    }
  }
}
