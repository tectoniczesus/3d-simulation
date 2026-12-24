import { PHONE } from '../core/Phone';
import * as THREE from 'three';
import { ARMS, ROCKETS, SPECS, type Combat, type Fighter } from '../combat/Combat';
import { CONFIG } from '../config';
import type { View } from '../player/Player';

const INK = '236,242,255';
const RED = '255,74,92';
const AMBER = '255,184,92';
const ENEMY = '255,140,96';
const ICE = '150,226,255';
const FONT = 'Bahnschrift, "DIN Alternate", "Segoe UI", sans-serif';

const _p = new THREE.Vector3();
const _q = new THREE.Vector3();

/**
 * The fight, drawn over the picture: a frame, health and distance on every drone, the
 * lock-on closing in, where rockets are coming from, and what is left in your racks.
 * Shown even with the suit display off.
 */
export class CombatHud {
  private time = 0;
  /** 0..1, flashes when you are hit; and the way it came from (radians on the screen) */
  private hurt = 0;
  private hurtFrom = new THREE.Vector3();
  private seen = 0;
  /** 0..1, flashes when you hit one */
  private struck = 0;
  private strikes = 0;
  private kill = false;

  private c!: CanvasRenderingContext2D;
  private W = 0;
  private H = 0;

  hit(force: number, from: THREE.Vector3) {
    this.hurt = Math.min(1, Math.max(this.hurt, force < 0.2 ? Math.min(0.5, this.hurt * 0.9 + 0.12) : 0.35 + force * 0.65));
    this.hurtFrom.copy(from);
  }

  draw(
    c: CanvasRenderingContext2D,
    W: number,
    H: number,
    dt: number,
    camera: THREE.PerspectiveCamera,
    fight: Combat,
    view: View,
    alpha: number,
    blips: { x: number; z: number; rgb: string; r: number }[],
  ) {
    this.c = c;
    this.W = W;
    this.H = H;
    this.time += dt;
    this.hurt = Math.max(0, this.hurt - dt * 1.1);
    if (fight.lastHurt.count !== this.seen) {
      this.seen = fight.lastHurt.count;
      this.hit(fight.lastHurt.force, fight.lastHurt.from);
    }
    this.struck = Math.max(0, this.struck - dt * 3.5);
    if (fight.lastHit.count !== this.strikes) {
      this.strikes = fight.lastHit.count;
      this.struck = 1;
      this.kill = fight.lastHit.kill;
    }
    const me = fight.hero;
    const w = me.weapons;
    for (const d of fight.drones) {
      if (!d.alive || d === fight.carried) continue;
      fight.at(d, alpha, _p);
      blips.push({ x: _p.x, z: _p.z, rgb: RED, r: 5 });
      this.drone(d, _p, camera, w.target === d ? w.lock : -1);
    }
    // aim assist: a shot now goes there
    const aim = fight.meant(view);
    if (aim) {
      const s = this.onScreen(fight.at(aim.who, alpha, _p), camera, { x: 0, y: 0 });
      if (s) {
        c.beginPath();
        // (round it, not over it)
        c.arc(s.x, s.y, Math.max(20, this.frame(s.far, camera, aim.who.size) * 0.9), 0, 7);
        this.line(ICE, 1, 2.5);
      }
    }
    this.hands(fight, camera);
    if (this.struck > 0) {
      const g = 12 + (1 - this.struck) * 8;
      for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        this.path([W / 2 + sx * g, H / 2 + sy * g, W / 2 + sx * (g + 14), H / 2 + sy * (g + 14)]);
        this.line(this.kill ? RED : INK, Math.min(1, this.struck * 2), 3.5);
      }
    }
    const rockets = fight.incoming();
    for (const r of rockets) blips.push({ x: r.pos.x, z: r.pos.z, rgb: AMBER, r: 3 });
    this.incoming(rockets.slice(0, 4).map((r) => r.pos), camera, me.player.pos, w.charges);
    if (this.hurt > 0) this.hurtArc(camera);
  }

  /** the bottom of the screen, which doesn't move: racks, weapons, moves, score */
  bottom(c: CanvasRenderingContext2D, W: number, H: number, fight: Combat) {
    this.c = c;
    this.W = W;
    this.H = H;
    this.moves(fight);
    this.racks(fight.hero.weapons, fight);
  }

  private line(rgb: string, a: number, w = 2) {
    const c = this.c;
    c.strokeStyle = `rgba(30,16,60,${a * 0.42})`;
    c.lineWidth = w + 2.5;
    c.stroke();
    c.strokeStyle = `rgba(${rgb},${a})`;
    c.lineWidth = w;
    c.stroke();
  }
  private path(pts: number[], close = false) {
    const c = this.c;
    c.beginPath();
    c.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) c.lineTo(pts[i], pts[i + 1]);
    if (close) c.closePath();
  }
  private text(s: string, x: number, y: number, size: number, rgb = INK, a = 0.95, align: CanvasTextAlign = 'left', weight = 600) {
    const c = this.c;
    c.font = `${weight} ${size}px ${FONT}`;
    c.textAlign = align;
    c.lineWidth = 3;
    c.strokeStyle = `rgba(24,16,44,${a * 0.6})`;
    c.strokeText(s, x, y);
    c.fillStyle = `rgba(${rgb},${a})`;
    c.fillText(s, x, y);
  }

  /** Where a place is on the screen; behind you or outside it: null, and dir says which way. */
  private onScreen(at: THREE.Vector3, camera: THREE.PerspectiveCamera, dir: { x: number; y: number }): { x: number; y: number; far: number } | null {
    _q.copy(at).applyMatrix4(camera.matrixWorldInverse);
    const far = _q.length();
    const behind = _q.z > -0.1;
    const l = Math.hypot(_q.x, _q.y) || 1;
    dir.x = _q.x / l;
    dir.y = -_q.y / l;
    _q.applyMatrix4(camera.projectionMatrix);
    if (behind || Math.abs(_q.x) > 0.96 || Math.abs(_q.y) > 0.94) return null;
    return { x: (_q.x * 0.5 + 0.5) * this.W, y: (0.5 - _q.y * 0.5) * this.H, far };
  }

  /** half the height of the frame round a drone (px) */
  private frame(far: number, camera: THREE.PerspectiveCamera, size: number) {
    const f = this.H / 2 / Math.tan((camera.fov * Math.PI) / 360);
    return THREE.MathUtils.clamp(((1.3 * size) / far) * f, 24, 200);
  }

  private drone(d: Fighter, at: THREE.Vector3, camera: THREE.PerspectiveCamera, lock: number) {
    const c = this.c;
    const dir = { x: 0, y: 0 };
    const s = this.onScreen(at, camera, dir);
    const hp = d.health / CONFIG.bots.health;
    if (!s) {
      // off the screen: an arrow on a wide ring round the crosshair, so you know where to turn
      const r = this.H * 0.36;
      const x = this.W / 2 + dir.x * r * 1.25;
      const y = this.H / 2 + dir.y * r;
      const a = Math.atan2(dir.y, dir.x);
      c.save();
      c.translate(x, y);
      c.rotate(a);
      this.path([16, 0, -8, -10, -3, 0, -8, 10], true);
      c.fillStyle = `rgba(${RED},0.9)`;
      c.fill();
      this.line(INK, 0.6, 1);
      c.restore();
      this.text(`${Math.round(at.distanceTo(camera.position))}`, x - dir.x * 26, y - dir.y * 26 + 5, 14, INK, 0.85, 'center');
      return;
    }
    // corner frame, as big as it looks, never tiny
    const h = this.frame(s.far, camera, d.size);
    const w = h * 0.8;
    const rgb = lock >= 1 ? RED : ENEMY;
    const k = Math.min(12, h * 0.4);
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      this.path([s.x + sx * (w - k), s.y + sy * h, s.x + sx * w, s.y + sy * h, s.x + sx * w, s.y + sy * (h - k)]);
      this.line(rgb, 1, 3);
    }
    // health over it, name and distance under it
    const bw = 58;
    const by = s.y - h - 14;
    c.fillStyle = 'rgba(30,20,52,0.6)';
    c.fillRect(s.x - bw / 2 - 1, by - 1, bw + 2, 7);
    c.fillStyle = `rgba(${hp < 0.35 ? RED : hp < 0.7 ? AMBER : INK},0.95)`;
    c.fillRect(s.x - bw / 2, by, bw * hp, 5);
    this.text(`${d.name}  ${Math.round(s.far)} M`, s.x, s.y + h + (lock < 0 ? 18 : 26), 14, INK, 0.95, 'center');

    if (lock < 0) return;
    // the seeker: a turning diamond that closes in, then snaps shut
    const r = h * 0.9 + 16 + (1 - lock) * 90;
    c.save();
    c.translate(s.x, s.y);
    c.rotate(lock >= 1 ? 0 : (1 - lock) * 2.4);
    for (let i = 0; i < 4; i++) {
      c.rotate(Math.PI / 2);
      this.path([-13, -r + 13, 0, -r, 13, -r + 13]);
      this.line(lock >= 1 ? RED : AMBER, 0.95, lock >= 1 ? 3.5 : 2.2);
    }
    c.restore();
    if (lock >= 1) this.text('LOCK', s.x, by - 10, 18, Math.sin(this.time * 16) > -0.3 ? '255,120,130' : INK, 1, 'center', 700);
  }

  private incoming(at: THREE.Vector3[], camera: THREE.PerspectiveCamera, me: THREE.Vector3, charges: number) {
    if (!at.length) return;
    const c = this.c;
    const x = this.W / 2;
    const y = this.H / 2;
    const near = Math.min(...at.map((p) => p.distanceTo(me)));
    const blink = 0.5 + 0.5 * Math.sin(this.time * (near < 90 ? 32 : 18));
    for (const p of at) {
      const dir = { x: 0, y: 0 };
      const s = this.onScreen(p, camera, dir);
      if (s) {
        // you can see it coming
        this.path([s.x, s.y - 15, s.x + 15, s.y, s.x, s.y + 15, s.x - 15, s.y], true);
        this.line(AMBER, 0.95, 2.5);
        this.text(`${Math.round(p.distanceTo(me))}`, s.x + 20, s.y + 5, 14, AMBER);
      }
      const a = Math.atan2(dir.y, dir.x);
      c.beginPath();
      c.arc(x, y, 118, a - 0.24, a + 0.24);
      this.line(RED, 0.5 + 0.5 * blink, 7);
      this.path([x + Math.cos(a) * 146, y + Math.sin(a) * 146, x + Math.cos(a - 0.09) * 130, y + Math.sin(a - 0.09) * 130, x + Math.cos(a + 0.09) * 130, y + Math.sin(a + 0.09) * 130], true);
      c.fillStyle = `rgba(${RED},${0.5 + 0.5 * blink})`;
      c.fill();
    }
    const ty = y + 196;
    this.text('ROCKET', x, ty, 27, RED, 0.45 + 0.55 * blink, 'center', 700);
    this.text(charges > 0 ? `${Math.round(near)} M   ${PHONE ? 'USE FLARES' : 'E: FLARES'}` : `${Math.round(near)} M   NO FLARES, TURN HARD`, x, ty + 22, 15, INK, 0.95, 'center');
  }

  /** what your hands could do: beside the car or drone itself */
  private hands(fight: Combat, camera: THREE.PerspectiveCamera) {
    if (PHONE) return; // (the button lights up)
    const c = this.c;
    const chip = (key: string, text: string, x: number, y: number, a = 1) => {
      this.path([x, y - 13, x + 22, y - 13, x + 22, y + 9, x, y + 9], true);
      c.fillStyle = `rgba(30,20,52,${0.55 * a})`;
      c.fill();
      this.line(ICE, 0.9 * a, 1.5);
      this.text(key, x + 11, y + 4, 15, ICE, a, 'center', 700);
      this.text(text, x + 29, y + 4, 14, INK, a);
    };
    for (const h of fight.hints) {
      if (Number.isNaN(h.at.x)) {
        chip(h.key, h.text, this.W / 2 + 34, this.H / 2 + 34);
        continue;
      }
      const s = this.onScreen(h.at, camera, { x: 0, y: 0 });
      if (s) chip(h.key, h.text, s.x - 11, s.y);
    }
  }

  /** how ready each move is */
  private moves(fight: Combat) {
    const c = this.c;
    ['T GRAB', 'X SLAM'].forEach((name, i) => {
      const x = this.W / 2 - 49 + i * 98;
      const y = this.H - 62 - 76;
      const v = fight.ready[i];
      this.text(name, x, y, 13, v >= 1 ? INK : AMBER, v >= 1 ? 0.95 : 0.6, 'center');
      if (v > 0 && v < 1) {
        c.fillStyle = `rgba(${AMBER},0.9)`;
        c.fillRect(x - 30, y + 4, 60 * v, 2);
      }
    });
  }

  /** bottom middle: rockets, flares, score */
  private racks(w: Fighter['weapons'], fight: Combat) {
    const c = this.c;
    const y = this.H - 62;
    const x = this.W / 2;
    const plate = (px: number, name: string, key: string) => {
      const pts = [px - 100, y - 30, px + 86, y - 30, px + 100, y - 16, px + 100, y + 32, px - 100, y + 32];
      this.path(pts, true);
      c.fillStyle = 'rgba(30,20,52,0.36)';
      c.fill();
      this.path([px + 40, y - 30, px + 86, y - 30, px + 100, y - 16, px + 100, y + 32, px + 20, y + 32]);
      this.line(INK, 0.6, 1.5);
      this.text(name, px - 88, y - 12, 15);
      this.text(key, px + 88, y - 11, 15, ICE, 0.95, 'right');
    };
    plate(x - 110, ROCKETS[w.kind], 'Q');
    this.text('Z', x - 146 + 20, y - 11, 13, ICE, 0.8);
    this.text('TYPE', x - 114, y - 11, 11, INK, 0.7);
    const n = w.tubes.length;
    const loaded = w.loaded;
    // the ones the next press will use
    const next = w.ready ? Math.min(loaded, SPECS[w.kind].tubes) : 0;
    for (let i = 0; i < n; i++) {
      const px = x - 198 + i * 27 + 8;
      const full = i < loaded;
      this.path([px, y - 2, px + 7, y + 6, px + 7, y + 22, px - 7, y + 22, px - 7, y + 6], true);
      c.fillStyle = full ? `rgba(${w.locked ? RED : INK},${w.ready ? (i >= loaded - next ? 1 : 0.6) : 0.4})` : `rgba(${INK},0.18)`;
      c.fill();
      if (full && i >= loaded - next) {
        c.fillStyle = `rgba(${ICE},0.95)`;
        c.fillRect(px - 7, y + 25, 14, 3);
      }
      if (i === loaded) {
        // the next one being made
        c.fillStyle = `rgba(${AMBER},0.9)`;
        c.fillRect(px - 7, y + 22 - 16 * w.reload, 14, 16 * w.reload);
      }
    }
    plate(x + 110, 'FLARES', 'E');
    const m = CONFIG.flares.charges;
    for (let i = 0; i < m; i++) {
      const px = x + 22 + i * 54 + 22;
      const v = i < w.charges ? 1 : i === w.charges ? w.recharge : 0;
      c.fillStyle = `rgba(${INK},0.2)`;
      c.fillRect(px - 20, y + 4, 44, 14);
      c.fillStyle = `rgba(${v >= 1 ? INK : AMBER},0.95)`;
      c.fillRect(px - 20, y + 4, 44 * v, 14);
    }
    // the hand weapons: 1-4
    const arms = fight.hero.arms;
    const w4 = 98;
    ARMS.forEach((name, i) => {
      const px = x - 2 * w4 + i * w4 - 2;
      const py = y - 66;
      const on = arms.kind === i;
      const stuck = arms.blocked(i);
      this.path([px, py, px + w4 - 14, py, px + w4 - 5, py + 9, px + w4 - 5, py + 28, px, py + 28], true);
      c.fillStyle = on ? 'rgba(236,242,255,0.26)' : 'rgba(30,20,52,0.36)';
      c.fill();
      if (on) this.line(INK, 0.9, 1.6);
      this.text(`${i + 1}`, px + 6, py + 16, 13, ICE, on ? 1 : 0.7);
      this.text(name, px + 18, py + 16, 13, stuck ? RED : INK, on ? 1 : 0.7);
      const v = arms.left(i);
      c.fillStyle = `rgba(${INK},0.2)`;
      c.fillRect(px + 6, py + 21, w4 - 18, 3);
      c.fillStyle = `rgba(${stuck ? RED : v < 0.35 ? AMBER : INK},${on ? 1 : 0.7})`;
      c.fillRect(px + 6, py + 21, (w4 - 18) * v, 3);
    });
    const up = fight.drones.filter((d) => d.alive).length;
    this.text(fight.active ? `DESTROYED ${fight.kills}   IN THE AIR ${up}` : 'DRONES OFF (B)', x, y + 52, 14, INK, 0.85, 'center');
  }

  /** a red arc on the side the blow came from */
  private hurtArc(camera: THREE.PerspectiveCamera) {
    const c = this.c;
    const dir = { x: 0, y: 0 };
    this.onScreen(this.hurtFrom, camera, dir);
    const a = Math.atan2(dir.y, dir.x);
    const r = this.H * 0.42;
    c.beginPath();
    c.arc(this.W / 2, this.H / 2, r, a - 0.45, a + 0.45);
    c.lineWidth = 16 * this.hurt;
    c.strokeStyle = `rgba(${RED},${this.hurt * 0.75})`;
    c.stroke();
    const g = c.createRadialGradient(this.W / 2, this.H / 2, this.H * 0.42, this.W / 2, this.H / 2, this.W * 0.6);
    g.addColorStop(0, `rgba(${RED},0)`);
    g.addColorStop(1, `rgba(${RED},${0.42 * this.hurt})`);
    c.fillStyle = g;
    c.fillRect(0, 0, this.W, this.H);
  }
}
