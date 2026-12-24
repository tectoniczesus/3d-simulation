import { PHONE } from '../core/Phone';
import * as THREE from 'three';
import { CONFIG } from '../config';
import type { Player, View } from '../player/Player';
import type { CityLayout } from '../world/City';
import { makeRayHit, type World } from '../world/Collision';
import { CombatHud } from './CombatHud';
import type { Combat } from '../combat/Combat';

/**
 * The helmet display: everything the suit knows, drawn over the picture. Whatever follows
 * something in the picture is drawn anew every frame, on one canvas over the whole screen;
 * each gauge has a small canvas of its own and is redrawn in turn, so many times a second.
 *
 *   left edge     speed and altitude scales, with ground clearance
 *   lower left    repulsors, thrust, air brake
 *   middle        reticle and charge, pitch ladder, flight path, thrust / G brackets, compass
 *   upper left    ring and data sheet of the building you look at
 *   right         suit diagnostics: figure coloured by damage, armor / power / heat bands
 *   lower right   map of the city around you, heading up
 *
 * Every number is real game data. Positions are in units of a 1920x1080 screen.
 */
export interface VisorInput {
  player: Player;
  damage: { zones: number[]; integrity: number; repairing: boolean };
  camera: THREE.PerspectiveCamera;
  yaw: number;
  /** the fight, and how far into the next physics step the picture is */
  combat?: Combat;
  view?: View;
  alpha?: number;
}

const INK = '236,242,255';
const RED = '255,74,92';
const AMBER = '255,184,92';
const ICE = '150,226,255';
const FONT = 'Bahnschrift, "DIN Alternate", "Segoe UI", sans-serif';
const MODE: Record<string, string> = {
  grounded: 'ON FOOT', landing: 'LANDING', rolling: 'ROLLING', airborne: 'THRUSTERS OFF', freefall: 'FREEFALL', hover: 'HOVER', flight: 'FLIGHT', ragdoll: 'OFFLINE',
};
const KEY = 'skyline-hud';
const D2R = Math.PI / 180;
const DOWN = new THREE.Vector3(0, -1, 0);
/** standing about with the thrusters off is normal; falling with them off is not */
const resting = (p: Player) => p.state === 'grounded' || p.state === 'landing' || p.state === 'rolling';
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** The suit from the front, as armor plates: [damage zone, outline], x mirrored for the limbs. */
const PLATES: [number, number[]][] = [
  [1, [-7, 0, 7, 0, 9, 6, 8, 15, 4, 20, -4, 20, -8, 15, -9, 6]], // helmet
  [1, [-6, 9, -1.5, 10, -1.5, 11.5, -6, 11]], // eyes
  [1, [6, 9, 1.5, 10, 1.5, 11.5, 6, 11]],
  [0, [-13, 23, 13, 23, 17, 28, 14, 42, 0, 46, -14, 42, -17, 28]], // chest
  [0, [-11, 46, 0, 49, 11, 46, 9, 58, -9, 58]], // waist
  [0, [-11, 60, 11, 60, 7, 68, 0, 71, -7, 68]], // hips
];
const LIMBS: [number, number, number[]][] = [
  // [zone on the left of the picture, zone on the right, outline of the right-hand one]
  [2, 3, [16, 22, 25, 24, 28, 32, 25, 36, 18, 31]], // shoulder
  [2, 3, [20, 37, 26, 38, 26, 48, 21, 48]], // upper arm
  [2, 3, [21, 50, 28, 50, 29, 65, 23, 66]], // forearm
  [2, 3, [23.5, 68, 29, 67, 29, 74, 25, 75]], // hand
  [4, 5, [1.5, 73, 11.5, 68, 13, 88, 5, 90]], // thigh
  [4, 5, [5, 92, 13, 91, 13, 95, 6, 96]], // knee
  [4, 5, [5.5, 98, 13.5, 97, 12.5, 118, 6.5, 118]], // shin
  [4, 5, [6, 120, 13, 120, 16, 126, 6, 126]], // boot
];

/** A gauge on a canvas of its own, redrawn so many times a second. */
class Pane {
  readonly el = document.createElement('canvas');
  readonly c = this.el.getContext('2d')!;
  /** where it is on the screen (design units) */
  x = 0;
  y = 0;
  w = 1;
  h = 1;
  /** seconds until it is due again (below 0: late) */
  wait = 0;

  constructor(
    readonly rate: number,
    /** shown with the display off, too */
    readonly always: boolean,
    readonly draw: (d: VisorInput) => void,
  ) {}

  /** S: canvas pixels per design unit, r: canvas pixels per pixel of the page */
  fit(x: number, y: number, w: number, h: number, S: number, r: number) {
    // (on whole pixels, or it would be blurred)
    const px = Math.floor(x * S);
    const py = Math.floor(y * S);
    this.x = px / S;
    this.y = py / S;
    this.el.width = Math.ceil(w * S);
    this.el.height = Math.ceil(h * S);
    this.w = this.el.width / S;
    this.h = this.el.height / S;
    const s = this.el.style;
    s.left = `${px / r}px`;
    s.top = `${py / r}px`;
    s.width = `${this.el.width / r}px`;
    s.height = `${this.el.height / r}px`;
    this.wait = 0;
  }
}

export class Visor {
  private canvas = document.createElement('canvas');
  private screen = this.canvas.getContext('2d')!;
  /** the canvas being drawn on */
  private c = this.screen;
  private box = document.createElement('div');
  /** the gauges that float on the glass (they sway in turns), and the ones that stay put */
  private floating = document.createElement('div');
  private fixed = document.createElement('div');
  private left = new Pane(40, false, (d) => {
    this.scales(d.player);
    this.panels(d.player);
  });
  private suit = new Pane(30, false, (d) => this.diagnostics(d));
  private heading = new Pane(72, false, (d) => this.compass(d.yaw));
  private radarPane = new Pane(72, false, (d) => this.radar(d.player, d.yaw));
  private sheet = new Pane(24, false, (d) => this.lockSheet(d));
  private thrust = new Pane(40, false, (d) => {
    const p = d.player;
    this.bracket(-1, p.powered ? p.thrust / 3 : 0, 'THRUST', p.powered ? `${Math.round((p.thrust / 3) * 100)}` : resting(p) ? 'IDLE' : 'CUT', p.boosting || (!p.powered && !resting(p)) ? RED : INK);
  });
  private load = new Pane(40, false, (d) => {
    const g = Math.max(0, d.player.gLoad);
    this.bracket(1, g / 9, 'G LOAD', g.toFixed(1), g > 5 ? RED : g > 2.5 ? AMBER : INK);
  });
  private racks = new Pane(36, true, (d) => {
    if (d.combat) this.fight.bottom(this.c, this.W, this.H, d.combat);
  });
  private panes = [this.left, this.suit, this.heading, this.radarPane, this.sheet, this.thrust, this.load, this.racks];
  private rates = this.panes.reduce((n, p) => n + p.rate, 0);
  private shown = '';
  private S = 1; // canvas pixels per design unit
  private R = 1; // canvas pixels per pixel of the page
  private W = 1920; // design units across (the height is always 1080)
  private time = 0;
  /** 0..1 power-up sweep when the display comes on */
  private boot = 0;
  private heat = 0;
  private lastYaw = 0;
  private sway = 0;
  private fired = [0, 0];
  private map: HTMLCanvasElement;
  private readonly nBuildings: number;
  private hit = makeRayHit();
  private clearance = 0;
  private closing = Infinity; // seconds until something solid is in the way
  private seeing = -1; // the building in the middle of the view
  private feeler = 0;
  private target = { box: -1, seen: -1, dwell: 0, shown: 0, dist: 0, x: 0, y: 0 };
  private dir = new THREE.Vector3();
  private p = new THREE.Vector3();
  private e = new THREE.Euler();
  private fight = new CombatHud();
  private readonly blips: { x: number; z: number; rgb: string; r: number }[] = [];
  on: boolean;

  constructor(
    parent: HTMLElement,
    private world: World,
    private layout: CityLayout,
  ) {
    this.canvas.className = 'visor';
    this.box.className = 'visor-panes';
    this.floating.append(this.left.el, this.suit.el, this.heading.el, this.radarPane.el, this.sheet.el);
    this.fixed.append(this.thrust.el, this.load.el);
    this.box.append(this.floating, this.fixed, this.racks.el);
    // underneath the menus, which come later in the page
    parent.insertBefore(this.canvas, parent.querySelector('.message'));
    parent.insertBefore(this.box, parent.querySelector('.message'));
    this.nBuildings = layout.buildings.length;
    this.map = this.drawMap();
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(KEY);
    } catch {
      // storage blocked: use the default
    }
    // (on a phone nobody could read it, and the buttons say what is in the racks)
    this.on = !PHONE && saved !== 'off';
    if (PHONE) this.racks.el.style.display = 'none';
    const fit = () => {
      const r = Math.min(1.5, window.devicePixelRatio || 1);
      this.canvas.width = Math.round(window.innerWidth * r);
      this.canvas.height = Math.round(window.innerHeight * r);
      // narrow windows: shrink so the two sides never meet
      this.S = Math.min(this.canvas.height / (PHONE ? 640 : 1080), this.canvas.width / (PHONE ? 1000 : 1500));
      this.W = this.canvas.width / this.S;
      this.R = r;
      const { W, H, S } = this;
      this.left.fit(0, 44, 560, H - 44, S, r);
      this.suit.fit(W - 384, 128, 384, 570, S, r);
      this.heading.fit(W / 2 - 290, 20, 580, 104, S, r);
      this.radarPane.fit(W - 346, H - 356, 346, 356, S, r);
      this.sheet.fit(W / 2 - 524, 164, 276, 120, S, r);
      this.thrust.fit(W / 2 - 510, H / 2 - 122, 212, 304, S, r);
      this.load.fit(W / 2 + 298, H / 2 - 122, 212, 304, S, r);
      this.racks.fit(W / 2 - 232, H - 156, 464, 156, S, r);
    };
    fit();
    window.addEventListener('resize', fit);
  }

  toggle() {
    this.on = !this.on;
    this.boot = 0;
    try {
      localStorage.setItem(KEY, this.on ? 'on' : 'off');
    } catch {
      // storage blocked: it just won't be remembered
    }
    return this.on;
  }

  /** a repulsor went off: flash that hand's panel */
  shot(hand: number) {
    this.fired[hand < 0 ? 0 : 1] = 1;
  }

  private get H() {
    return this.canvas.height / this.S;
  }

  update(dt: number, d: VisorInput, visible: boolean) {
    const shown = visible ? (this.on ? 'on' : 'fight') : 'off';
    if (shown !== this.shown) {
      this.shown = shown;
      document.body.classList.toggle('visor-on', this.on);
      this.canvas.style.display = this.box.style.display = visible ? 'block' : 'none';
      this.floating.style.display = this.fixed.style.display = this.on ? 'block' : 'none';
      for (const p of this.panes) p.wait = 0;
    }
    if (!visible) return;
    this.time += dt;
    this.boot = Math.min(1, this.boot + dt / 1.1);
    this.sense(dt, d);
    const c = (this.c = this.screen);
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.canvas.width, this.canvas.height);
    c.setTransform(this.S, 0, 0, this.S, 0, 0);
    c.lineJoin = 'round';
    this.blips.length = 0;
    if (d.combat) this.fight.draw(c, this.W, this.H, dt, d.camera, d.combat, d.view!, d.alpha ?? 1, this.blips);
    if (this.on) this.follow(dt, d);
    this.refresh(dt, d); // (the fight is always shown)
  }

  /**
   * Behind the start menu: the whole display once, and one of every kind of line, shape and
   * letter there is. The browser builds each kind the first time it is drawn, which takes
   * up to a tenth of a second, and that is not to happen in the middle of a fight.
   */
  prime(d: VisorInput) {
    this.boot = 1; // (all of it, not just starting up)
    this.update(0, d, true);
    for (const p of this.panes) {
      p.wait = 0;
      this.refresh(1 / this.rates, d);
    }
    const c = (this.c = this.screen);
    for (const a of [1, 0.4])
      for (const turned of [0, 0.3]) {
        c.save();
        c.translate(this.W / 2, 200 + a * 200);
        c.rotate(turned);
        for (const w of [1, 2.5, 7, 16]) {
          for (const dash of [[], [9, 6]]) {
            c.setLineDash(dash);
            c.lineWidth = w;
            c.strokeStyle = `rgba(${INK},${a})`;
            this.path([-300, 0, -200, 40, -120, -30]);
            c.stroke();
            this.path([-13, -30, 0, -40, 13, -30, 0, -10], true);
            c.stroke();
            for (const r of [6, 44, 118, 300]) {
              this.arc(0, 0, r, 0.2, 1.3);
              c.stroke();
              this.arc(0, 0, r, 0, 7);
              c.stroke();
            }
          }
          c.setLineDash([]);
        }
        c.fillStyle = `rgba(${INK},${a})`;
        c.fillRect(20.3, 30.7, 44 * a, 5);
        this.path([16, 0, -8, -10, -3, 0, -8, 10], true);
        c.fill();
        this.path([16, 0, 90, -10, 100, 40, -8, 50], true);
        c.fill();
        this.arc(0, 0, 5, 0, 7);
        c.fill();
        this.arc(0, 0, 90, 0, 7);
        c.fill();
        for (const s of [11, 13, 14, 15, 18, 20, 27, 34]) for (const weight of [600, 700]) this.text('0123456789 MKH%', -200, s * 6, s, INK, a, 'center', weight);
        const g = c.createRadialGradient(0, 0, 100, 0, 0, 400);
        g.addColorStop(0, `rgba(${INK},0)`);
        g.addColorStop(1, `rgba(${INK},${a})`);
        c.fillStyle = g;
        c.fillRect(-400, -200, 800, 400);
        this.arc(0, 0, 80, 0, 7);
        c.clip();
        c.drawImage(this.map, -200, -200, 400, 400);
        c.fillStyle = `rgba(${INK},${a})`;
        c.fillRect(-50, -50, 60, 70);
        this.arc(20, 20, 5, 0, 7);
        c.fill();
        c.restore();
      }
    this.boot = 0;
  }

  /** what has to keep up with the picture */
  private follow(dt: number, d: VisorInput) {
    const c = this.c;
    // instruments lag a little behind quick turns, as if they float on the glass
    const turn = Math.atan2(Math.sin(d.yaw - this.lastYaw), Math.cos(d.yaw - this.lastYaw)) / Math.max(dt, 0.004);
    this.lastYaw = d.yaw;
    this.sway += (THREE.MathUtils.clamp(turn * 9, -26, 26) - this.sway) * Math.min(1, dt * 6);
    const sway = `translateX(${((this.sway * this.S) / this.R).toFixed(1)}px)`;
    if (this.floating.style.transform !== sway) this.floating.style.transform = sway;

    this.centre(d);
    c.save();
    c.translate(this.sway, 0);
    this.lock(d);
    c.restore();
    this.warnings(d.player, d.damage.integrity);
  }

  /** redraw the gauges that are due, the latest first, no more a frame than it takes to keep up */
  private refresh(dt: number, d: VisorInput) {
    for (const p of this.panes) p.wait -= dt;
    for (let n = Math.ceil(this.rates * dt); n > 0; n--) {
      let next: Pane | null = null;
      for (const p of this.panes) if ((this.on || p.always) && p.wait <= 0 && (!next || p.wait * p.rate < next.wait * next.rate)) next = p;
      if (!next) break;
      next.wait = Math.max(-0.5 / next.rate, next.wait) + 1 / next.rate;
      const c = (this.c = next.c);
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.clearRect(0, 0, next.el.width, next.el.height);
      c.setTransform(this.S, 0, 0, this.S, -next.x * this.S, -next.y * this.S);
      c.lineJoin = 'round';
      next.draw(d);
    }
    this.c = this.screen;
  }

  // ------------------------------------------------------------------ what the suit senses
  /** (three feelers: below, ahead, and what you look at; one of them a frame) */
  private sense(dt: number, d: VisorInput) {
    const p = d.player;
    const sp = p.speed;
    const turn = this.feeler;
    this.feeler = (turn + 1) % 3;
    if (turn === 0) {
      this.p.copy(p.pos);
      this.p.y += 0.3;
      this.clearance = this.world.raycast(this.p, DOWN, 600, this.hit) ? Math.max(0, this.hit.dist - 0.3) : p.pos.y;
    } else if (turn === 1) {
      this.closing = Infinity;
      if (!resting(p) && p.state !== 'ragdoll' && sp > 25) {
        this.dir.copy(p.vel).divideScalar(sp);
        this.p.copy(p.pos).addScaledVector(this.dir, 1.5);
        this.p.y += 1;
        if (this.world.raycast(this.p, this.dir, sp * 2, this.hit)) this.closing = this.hit.dist / sp;
      }
    } else {
      d.camera.getWorldDirection(this.dir);
      this.seeing = this.world.raycast(d.camera.position, this.dir, 900, this.hit) && this.hit.box >= 0 && this.hit.box < this.nBuildings ? this.hit.box : -1;
    }
    const work = p.powered ? p.thrust / 3 : 0;
    this.heat += (clamp01(work * 0.8 + (p.charging ? p.charge * 0.35 : 0) + (sp > CONFIG.flight.soundBarrier ? 0.15 : 0)) - this.heat) * Math.min(1, dt * 0.7);
    for (const i of [0, 1]) this.fired[i] = Math.max(0, this.fired[i] - dt * 1.4);

    // the building in the middle of the view; it has to stay there a moment to be picked
    const t = this.target;
    const seen = this.seeing;
    t.dwell = seen === t.seen ? t.dwell + dt : 0;
    t.seen = seen;
    if (seen !== t.box) {
      // let go slowly, pick up after a short look (at once when aiming)
      t.shown = Math.max(0, t.shown - dt * 2.5);
      if (t.shown === 0) t.box = seen >= 0 && t.dwell > (p.charging ? 0.05 : 0.45) ? seen : -1;
    } else if (t.box >= 0) t.shown = Math.min(1, t.shown + dt * 3);
    if (t.box >= 0) {
      const b = this.layout.buildings[t.box].box;
      this.p.set((b.minX + b.maxX) / 2, Math.min(b.maxY - 2, Math.max(b.minY, d.camera.position.y)), (b.minZ + b.maxZ) / 2);
      t.dist = Math.hypot(Math.max(b.minX - p.pos.x, 0, p.pos.x - b.maxX), Math.max(b.minZ - p.pos.z, 0, p.pos.z - b.maxZ));
      this.p.project(d.camera);
      if (this.p.z < 1) {
        const x = (this.p.x * 0.5 + 0.5) * this.W;
        const y = (0.5 - this.p.y * 0.5) * this.H;
        const k = t.shown < 0.05 ? 1 : Math.min(1, dt * 10);
        t.x += (x - t.x) * k;
        t.y += (y - t.y) * k;
      } else t.shown = 0;
    }
  }

  // ------------------------------------------------------------------ drawing helpers
  /** stroke the current path: a wide faint pass first, for a glow that costs almost nothing */
  private line(rgb: string, a: number, w = 1.5) {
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
  private arc(x: number, y: number, r: number, a0: number, a1: number) {
    this.c.beginPath();
    this.c.arc(x, y, r, a0, a1);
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
  /** text running along a circle, read from inside the left half */
  private arcText(s: string, x: number, y: number, r: number, from: number, size: number, rgb = INK, a = 0.9) {
    const c = this.c;
    c.font = `600 ${size}px ${FONT}`;
    let ang = from;
    for (const ch of s) {
      const w = c.measureText(ch).width + size * 0.16;
      ang += w / 2 / r;
      c.save();
      c.translate(x + Math.cos(ang) * r, y + Math.sin(ang) * r);
      c.rotate(ang + Math.PI / 2);
      this.text(ch, 0, 0, size, rgb, a, 'center');
      c.restore();
      ang += w / 2 / r;
    }
  }
  /** a curved gauge made of small blocks, filling from the bottom up */
  private band(x: number, y: number, r: number, w: number, a0: number, a1: number, n: number, v: number, rgb: string) {
    const c = this.c;
    const step = (a1 - a0) / n;
    for (let i = 0; i < n; i++) {
      const on = (i + 0.5) / n < v * this.boot;
      c.beginPath();
      c.arc(x, y, r, a0 + step * i, a0 + step * (i + 0.62), step < 0);
      c.lineWidth = w;
      c.strokeStyle = on ? `rgba(${rgb},0.92)` : `rgba(${INK},0.2)`;
      c.stroke();
    }
  }
  private glass(pts: number[], a = 0.3) {
    this.path(pts, true);
    this.c.fillStyle = `rgba(30,20,52,${a})`;
    this.c.fill();
  }

  // ------------------------------------------------------------------ left: speed and altitude
  private scales(p: Player) {
    const kmh = p.speed * 3.6;
    const top = 90;
    const bot = 470;
    const x = 96;
    const mach = CONFIG.flight.soundBarrier * 3.6;
    // speed: a fixed scale, 0 at the bottom
    const full = 700;
    const Y = (v: number) => bot - (bot - top) * Math.min(1, v / full) * this.boot;
    this.path([x, top - 16, x, bot + 10]);
    this.line(RED, 0.9, 2);
    for (let v = 0; v <= full; v += 25) {
      const big = v % 100 === 0;
      this.path([x - (big ? 34 : 12), Y(v), x, Y(v)]);
      this.line(RED, big ? 0.85 : 0.45, big ? 1.8 : 1.2);
      if (big) this.text(String(v), x + 10, Y(v) + 5, 15, INK, 0.9);
    }
    this.text('SPD', x - 34, top - 26, 17);
    this.text('KM/H', x + 4, top - 26, 13, INK, 0.85);
    const m = Y(mach);
    this.path([x + 44, m, x + 58, m - 7, x + 58, m + 7], true);
    this.c.fillStyle = `rgba(${INK},0.9)`;
    this.c.fill();
    this.text('M1', x + 64, m + 6, 16, INK, kmh > mach ? 1 : 0.7);
    this.marker(x, Y(kmh), Math.round(kmh).toString(), kmh > mach ? RED : INK);

    // altitude: the scale slides past the marker
    const t2 = 560;
    const b2 = 990;
    const mid = 740;
    const x2 = 112;
    const alt = p.pos.y;
    const k = 1.5; // units per metre
    this.path([x2 - 14, t2 - 14, x2 + 44, t2 - 14, x2 + 54, t2 - 2]);
    this.line(INK, 0.8);
    this.text('ALT', x2 - 8, t2 - 24, 17);
    this.text('M', x2 + 30, t2 - 24, 13, INK, 0.85);
    this.c.save();
    this.c.beginPath();
    this.c.rect(0, t2 - 6, 260, (b2 - t2) * this.boot + 6);
    this.c.clip();
    this.path([x2, t2, x2, b2]);
    this.line(INK, 0.9, 2.5);
    for (let v = Math.ceil((alt - (b2 - mid) / k) / 5) * 5; v <= alt + (mid - t2) / k; v += 5) {
      if (v < 0) continue; // nothing below sea level
      const y = mid - (v - alt) * k;
      const big = v % 50 === 0;
      this.path([x2, y, x2 + (big ? 22 : v % 10 === 0 ? 13 : 7), y]);
      this.line(INK, big ? 1 : 0.75, big ? 2 : 1.4);
      if (big) this.text(String(v), x2 + 28, y + 5, 15, INK, 0.9);
    }
    // what's under you: solid from there down
    const gy = mid + this.clearance * k;
    if (gy < b2) {
      this.c.fillStyle = `rgba(${RED},0.4)`;
      this.c.fillRect(x2 - 14, gy, 12, b2 - gy);
    }
    this.c.restore();
    this.marker(x2, mid, Math.round(alt).toString(), INK);
    const low = this.clearance < 15 && p.speed > 25;
    this.text('CLEAR', x2 + 78, mid + 34, 14, INK, 0.9);
    this.text(`${Math.round(this.clearance)} M`, x2 + 128, mid + 34, 16, low ? RED : INK);
    const climb = p.vel.y;
    if (Math.abs(climb) > 1) {
      const s = Math.sign(climb);
      this.path([x2 + 84, mid - 28 + 6 * s, x2 + 90, mid - 28 - 6 * s, x2 + 96, mid - 28 + 6 * s], true);
      this.c.fillStyle = `rgba(${climb < -20 ? RED : INK},0.9)`;
      this.c.fill();
      this.text(`${Math.abs(climb).toFixed(0)} M/S`, x2 + 104, mid - 22, 16, climb < -20 ? RED : INK);
    }
  }
  /** boxed value on a scale, with a lead-in from the edge of the glass */
  private marker(x: number, y: number, s: string, rgb: string) {
    const pts = [x - 16, y, x - 4, y - 19, x + 60, y - 19, x + 70, y - 9, x + 70, y + 9, x + 60, y + 19, x - 4, y + 19];
    this.glass(pts, 0.72);
    this.path(pts, true);
    this.line(rgb, 1, 2);
    this.path([18, y, x - 16, y]);
    this.line(rgb, 0.8, 2);
    this.text(s, x + 58, y + 8, 23, rgb, 1, 'right');
  }

  // ------------------------------------------------------------------ lower left: systems
  private panels(p: Player) {
    const x = 290;
    let y = this.H - 262;
    const hot = (i: number) => p.charging && (p.aimHand < 0 ? 0 : 1) === i;
    const row = (name: string, note: string, v: number, state: string, rgb: string, flash = 0) => {
      const w = 232;
      const pts = [x - 12, y - 20, x + w - 16, y - 20, x + w, y - 6, x + w, y + 25, x - 12, y + 25];
      this.glass(pts, 0.34);
      if (flash > 0) {
        this.path(pts, true);
        this.c.fillStyle = `rgba(${RED},${flash * 0.55})`;
        this.c.fill();
      }
      this.path([x + w - 60, y - 20, x + w - 16, y - 20, x + w, y - 6, x + w, y + 25, x + w - 96, y + 25]);
      this.line(INK, 0.6, 1.5);
      this.text(name, x, y - 1, 16);
      const nw = this.c.measureText(name).width;
      this.text(note, x + nw + 8, y - 1, 12, INK, 0.8);
      for (let i = 0; i < 14; i++) {
        const on = (i + 0.5) / 14 < v * this.boot;
        this.c.fillStyle = on ? `rgba(${rgb},0.95)` : `rgba(${INK},0.26)`;
        this.c.fillRect(x + i * 9, y + 7, 5, 11);
      }
      this.text(state, x + w - 10, y + 18, 15, rgb, 0.95, 'right');
      y += 55;
    };
    const off = !p.powered && p.state === 'ragdoll';
    for (const i of [0, 1]) {
      const v = hot(i) ? p.charge : 1 - this.fired[i];
      const full = hot(i) && p.charge >= 1;
      row(i ? 'REPULSOR R' : 'REPULSOR L', hot(i) ? 'CHARGING' : 'PALM', off ? 0 : v, off ? 'OFF' : full ? 'MAX' : hot(i) ? `${Math.round(v * 100)}%` : this.fired[i] > 0 ? 'CYCLE' : 'READY', full || this.fired[i] > 0 || off ? RED : hot(i) ? AMBER : INK, this.fired[i]);
    }
    row('THRUST', p.boosting ? 'BOOST' : 'MAIN', p.powered ? p.thrust / 3 : 0, p.powered ? `${Math.round((p.thrust / 3) * 100)}%` : resting(p) ? 'IDLE' : 'CUT', p.boosting || (!p.powered && !resting(p)) ? RED : INK);
    row('AIR BRAKE', 'FLAPS', p.airbrake, p.airbrake > 0.05 ? `${Math.round(p.airbrake * 100)}%` : 'SHUT', p.airbrake > 0.05 ? AMBER : INK);
  }

  // ------------------------------------------------------------------ middle
  private centre(d: VisorInput) {
    const c = this.c;
    const p = d.player;
    const x = this.W / 2;
    const y = this.H / 2;
    const b = this.boot;
    const air = !resting(p) && p.state !== 'ragdoll';
    this.e.setFromQuaternion(d.camera.quaternion, 'YXZ');
    const f = this.H / 2 / Math.tan((d.camera.fov * D2R) / 2);

    // pitch ladder, true to the horizon behind it
    if (air) {
      c.save();
      c.translate(x, y);
      c.rotate(this.e.z);
      for (let deg = -80; deg <= 80; deg += 10) {
        const off = deg * D2R - this.e.x;
        if (Math.abs(off) > 1.2) continue;
        const ry = -Math.tan(off) * f;
        const fade = clamp01((300 - Math.abs(ry)) / 90) * b * (deg === 0 ? 0.95 : 0.85);
        if (fade <= 0) continue;
        const near = 172;
        const far = deg === 0 ? 330 : 214;
        const tick = deg === 0 ? 0 : -Math.sign(deg) * -9;
        if (deg < 0) c.setLineDash([9, 6]);
        this.path([-far, ry + tick, -far, ry, -near, ry]);
        this.line(INK, fade, 2);
        this.path([near, ry, far, ry, far, ry + tick]);
        this.line(INK, fade, 2);
        c.setLineDash([]);
        if (deg !== 0) {
          this.text(String(Math.abs(deg)), far + 8, ry + 5, 14, INK, fade);
          this.text(String(Math.abs(deg)), -far - 8, ry + 5, 14, INK, fade, 'right');
        }
      }
      c.restore();
      // where you are really going (it drifts away from the reticle in turns)
      if (p.speed > 8) {
        this.p.copy(d.camera.position).addScaledVector(p.vel, 1000 / p.speed).project(d.camera);
        if (this.p.z < 1 && Math.abs(this.p.x) < 0.7 && Math.abs(this.p.y) < 0.8) {
          const vx = (this.p.x * 0.5 + 0.5) * this.W;
          const vy = (0.5 - this.p.y * 0.5) * this.H;
          this.arc(vx, vy, 9, 0, 7);
          this.line(ICE, 0.95, 2);
          this.path([vx - 24, vy, vx - 9, vy]);
          this.line(ICE, 0.95, 2);
          this.path([vx + 9, vy, vx + 24, vy]);
          this.line(ICE, 0.95, 2);
          this.path([vx, vy - 9, vx, vy - 18]);
          this.line(ICE, 0.95, 2);
        }
      }
    }

    // reticle: four darts round a broken ring; the ring fills as a blast charges
    const q = p.charging ? p.charge : 0;
    const r = 17 - q * 4;
    const spin = this.time * (0.3 + q * 5);
    for (let i = 0; i < 4; i++) {
      this.arc(x, y, r, spin + (i * Math.PI) / 2 + 0.25, spin + ((i + 1) * Math.PI) / 2 - 0.25);
      this.line(q >= 1 ? RED : INK, 0.95, 2);
      c.save();
      c.translate(x, y);
      c.rotate((i * Math.PI) / 2);
      const out = r + 7 + (1 - b) * 60;
      this.path([out, 0, out + 14, -4, out + 10, 0, out + 14, 4], true);
      c.fillStyle = `rgba(${RED},0.95)`;
      c.fill();
      c.restore();
    }
    c.fillStyle = `rgba(${INK},1)`;
    c.fillRect(x - 1.5, y - 1.5, 3, 3);
    if (q > 0.02) {
      this.arc(x, y, 44, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * q);
      this.line(q >= 1 ? RED : AMBER, 0.95, 5);
      this.text(q >= 1 ? 'MAX' : `${Math.round(q * 100)}`, x, y + 72, 17, q >= 1 ? RED : AMBER, 1, 'center');
    }
  }

  /** thrust on the left of the reticle, G load on the right, with wings to the instruments */
  private bracket(s: number, v: number, label: string, value: string, rgb: string) {
    const x = this.W / 2;
    const y = this.H / 2;
    const b = this.boot;
    const R = 380;
    const mid = s < 0 ? Math.PI : 0;
    const h = 0.3;
    for (const rr of [R, R + 20]) {
      this.arc(x, y, rr, mid - h * b, mid + h * b);
      this.line(INK, 0.85, 1.8);
    }
    const n = 16;
    for (let i = 0; i <= n; i++) {
      const a = mid + s * (h - (2 * h * i) / n) * b;
      const long = i % 4 === 0 ? 20 : 9;
      this.path([x + Math.cos(a) * (R + 20), y + Math.sin(a) * (R + 20), x + Math.cos(a) * (R + 20 - long), y + Math.sin(a) * (R + 20 - long)]);
      this.line(i / n <= v ? rgb : INK, i / n <= v ? 1 : 0.7, i / n <= v ? 2.5 : 1.2);
    }
    const ly = y + Math.sin(h) * R + 30;
    const lx = x + s * (Math.cos(h) * R + 8);
    this.text(label, lx, ly, 14, INK, 0.9, 'center');
    this.text(value, lx, ly + 23, 21, rgb, 1, 'center');
    const e0 = x + s * (R + 34);
    const e1 = x + s * (R + 34 + 90 * b);
    this.path([e0, y, e0 + s * 12, y + 5, e1 - s * 10, y + 5, e1, y - 1, e1 - s * 34, y - 1]);
    this.line(INK, 0.9, 1.8);
  }

  private compass(yaw: number) {
    const x = this.W / 2;
    const y = 58;
    const deg = (((-yaw / D2R) % 360) + 360) % 360;
    const k = 5.2; // units per degree
    const half = 260 * this.boot;
    for (let a = Math.ceil((deg - half / k) / 5) * 5; a <= deg + half / k; a += 5) {
      const px = x + (a - deg) * k;
      const fade = clamp01((half - Math.abs(px - x)) / 90);
      const n = ((a % 360) + 360) % 360;
      const big = n % 15 === 0;
      this.path([px, y, px, y + (big ? 13 : 7)]);
      this.line(INK, fade * (big ? 1 : 0.75), 1.8);
      if (n % 45 === 0) this.text(['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][n / 45], px, y - 8, 18, n === 0 ? RED : INK, fade, 'center');
      else if (big) this.text(String(n).padStart(3, '0'), px, y - 7, 13, INK, fade * 0.85, 'center');
    }
    this.path([x, y + 18, x - 8, y + 31, x + 8, y + 31], true);
    this.c.fillStyle = `rgba(${RED},1)`;
    this.c.fill();
    this.text(String(Math.round(deg) % 360).padStart(3, '0'), x, y + 53, 20, INK, 1, 'center');
  }

  // ------------------------------------------------------------------ upper left: target
  private lock(d: VisorInput) {
    const t = this.target;
    const a = t.shown * this.boot;
    if (a <= 0.02 || t.box < 0 || d.player.state === 'ragdoll') return;
    const b = this.layout.buildings[t.box];
    const c = this.c;
    const x = THREE.MathUtils.clamp(t.x - this.sway, 300, this.W - 560);
    const y = THREE.MathUtils.clamp(t.y, 190, this.H - 190);
    const hot = d.player.charging;
    const wide = Math.max(b.box.maxX - b.box.minX, b.box.maxZ - b.box.minZ);
    const f = this.H / 2 / Math.tan((d.camera.fov * D2R) / 2);
    const r = THREE.MathUtils.clamp(((wide * 0.5) / Math.max(20, t.dist + wide * 0.5)) * f, 64, 128) * (1.6 - 0.6 * a);
    // a thick broken ring that turns, and a fine one round it
    for (let i = 0; i < 3; i++) {
      const s = this.time * (hot ? 1.6 : 0.35) + (i * Math.PI * 2) / 3;
      c.beginPath();
      c.arc(x, y, r, s, s + 1.65);
      c.lineWidth = 9;
      c.strokeStyle = `rgba(${RED},${a * (hot ? 0.85 : 0.5)})`;
      c.stroke();
    }
    this.arc(x, y, r + 15, 0, 7);
    this.line(INK, a * 0.45, 1.2);
    for (let i = 0; i < 4; i++) {
      const s = Math.PI / 4 + (i * Math.PI) / 2;
      this.path([x + Math.cos(s) * (r + 10), y + Math.sin(s) * (r + 10), x + Math.cos(s) * (r + 32), y + Math.sin(s) * (r + 32)]);
      this.line(RED, a * 0.9, 2.5);
    }
    // joined to its data sheet by a line
    const from = [this.W / 2 - 520 + 268, 168 + 112 * 0.6];
    const len = Math.hypot(x - from[0], y - from[1]);
    if (len > r + 30) {
      const k = (len - r - 15) / len;
      this.path([from[0], from[1], from[0] + 18, from[1], from[0] + (x - from[0]) * k, from[1] + (y - from[1]) * k]);
      this.line(INK, a * 0.6);
    }
  }

  /** what the suit knows about the building in the ring, always in the same place */
  private lockSheet(d: VisorInput) {
    const t = this.target;
    const a = t.shown * this.boot;
    if (a <= 0.02 || t.box < 0 || d.player.state === 'ragdoll') return;
    const b = this.layout.buildings[t.box];
    const hot = d.player.charging;
    const tall = b.box.maxY - b.box.minY;
    const px = this.W / 2 - 520;
    const py = 168;
    const w = 268;
    const h = 112;
    this.glass([px, py, px + w - 26, py, px + w, py + 26, px + w, py + h, px, py + h], 0.4 * a);
    this.path([px + w - 120, py, px + w - 26, py, px + w, py + 26, px + w, py + h, px + w - 60, py + h]);
    this.line(INK, a * 0.8, 1.8);
    const kind = b.style > 1.5 ? 'GLASS' : b.style > 0.5 ? 'CONCRETE' : 'BRICK';
    this.text(tall > 90 ? 'TOWER' : tall > 35 ? 'HIGH-RISE' : 'BUILDING', px + 12, py + 28, 25, RED, a);
    this.text(hot ? 'TARGET' : 'IN VIEW', px + w - 34, py + 26, 13, INK, a * 0.85, 'right');
    const cell = (i: number, k: string, v: string) => {
      const cx = px + 12 + (i % 2) * 130;
      const cy = py + 54 + Math.floor(i / 2) * 36;
      this.text(k, cx, cy, 13, INK, a * 0.85);
      this.text(v, cx, cy + 18, 18, INK, a);
    };
    cell(0, 'RANGE', `${Math.round(t.dist)} M`);
    cell(1, 'ROOF', `${Math.round(b.box.maxY)} M`);
    cell(2, 'FACE', kind);
    const over = d.player.pos.y - b.box.maxY;
    cell(3, over >= 0 ? 'ABOVE IT BY' : 'CLIMB', `${Math.round(Math.abs(over))} M`);
  }

  // ------------------------------------------------------------------ right: the suit
  private diagnostics(d: VisorInput) {
    const c = this.c;
    const p = d.player;
    const x = this.W + 34;
    const y = 372;
    const b = this.boot;
    const deg = (a: number) => a * D2R;
    // the fan
    c.beginPath();
    c.arc(x, y, 372, deg(145), deg(215));
    c.lineTo(x, y - 60);
    c.lineTo(x, y + 60);
    c.closePath();
    c.fillStyle = 'rgba(30,20,52,0.34)';
    c.fill();
    this.arc(x, y, 372, deg(180 - 35 * b), deg(180 + 35 * b));
    this.line(INK, 0.85, 2);
    this.arc(x, y, 262, deg(180 - 35 * b), deg(180 + 35 * b));
    this.line(INK, 0.5);
    for (const s of [145, 215]) {
      const a = deg(s);
      this.path([x + Math.cos(a) * 372, y + Math.sin(a) * 372, x + Math.cos(a) * 236, y + Math.sin(a) * 236]);
      this.line(INK, 0.7);
    }
    this.arcText('SUIT DIAGNOSTICS', x, y, 382, deg(185), 17);
    const I = d.damage.integrity;
    const good = (v: number) => (v < 0.35 ? RED : v < 0.7 ? AMBER : INK);
    const bands: [string, number, string][] = [
      ['ARMOR', I, good(I)],
      ['POWER', p.powered || resting(p) ? p.power : 0, p.powered || resting(p) ? good(p.power) : RED],
      ['HEAT', this.heat, this.heat > 0.75 ? RED : this.heat > 0.5 ? AMBER : INK],
    ];
    bands.forEach(([name, v, rgb], i) => {
      const r = 350 - i * 33;
      this.band(x, y, r, 15, deg(152), deg(199), 34, v, rgb);
      this.arcText(name, x, y, r - 5, deg(201), 14, rgb, 1);
    });

    // the figure, plate by plate
    const s = 1.72;
    const fx = x - 146;
    const fy = y - 122;
    const plate = (zone: number, pts: number[], flip: number) => {
      const dm = d.damage.zones[zone];
      const rgb = dm > 0.6 ? RED : dm > 0.2 ? AMBER : INK;
      this.path(pts.map((v, i) => (i % 2 ? fy + v * s : fx + v * flip * s)), true);
      c.fillStyle = `rgba(${rgb},${0.16 + dm * 0.5})`;
      c.fill();
      c.strokeStyle = `rgba(${rgb},${dm > 0.6 ? 0.65 + 0.35 * Math.sin(this.time * 9) : 0.9})`;
      c.lineWidth = 1.4;
      c.stroke();
    };
    c.save();
    c.beginPath();
    c.rect(fx - 80, fy - 6, 160, 232 * b);
    c.clip();
    for (const [z, pts] of PLATES) plate(z, pts, 1);
    for (const [zl, zr, pts] of LIMBS) {
      plate(zl, pts, -1);
      plate(zr, pts, 1);
    }
    // the reactor, and a scan line running down the figure
    const glow = 0.7 + 0.3 * Math.sin(this.time * 3);
    this.arc(fx, fy + 33 * s, 6, 0, 7);
    c.fillStyle = `rgba(${p.powered || resting(p) ? ICE : RED},${glow})`;
    c.fill();
    const scan = fy + ((this.time * 0.32) % 1) * 126 * s;
    this.path([fx - 58, scan, fx + 58, scan]);
    c.strokeStyle = `rgba(${ICE},0.55)`;
    c.lineWidth = 1.5;
    c.stroke();
    c.restore();
    this.text(`${Math.round(I * 100)}%`, fx + 82, fy + 14, 24, good(I), 1, 'right');
    if (d.damage.repairing) this.text('REPAIRING', fx + 82, fy + 32, 12, ICE, glow, 'right');

    // mode plate under the fan
    const my = y + 252;
    const mw = 250;
    const mx = this.W - mw - 24;
    const pts = [mx, my, mx + mw, my, mx + mw, my + 34, mx + 34, my + 34];
    this.glass(pts, 0.42);
    this.path(pts, true);
    this.line(INK, 0.75);
    this.text('MODE', mx + 34, my + 23, 14, INK, 0.85);
    this.text(MODE[p.state] ?? p.state.toUpperCase(), mx + mw - 12, my + 24, 20, p.powered || resting(p) ? INK : RED, 1, 'right');
    const mach = p.speed / CONFIG.flight.soundBarrier;
    if (mach > 0.55) this.text(`MACH ${mach.toFixed(2)}`, mx + mw - 12, my + 57, 19, mach > 1 ? RED : INK, 1, 'right');
  }

  // ------------------------------------------------------------------ lower right: map
  /** the whole city from above, drawn once */
  private drawMap() {
    const m = document.createElement('canvas');
    m.width = m.height = 1536;
    const c = m.getContext('2d')!;
    const L = this.layout.landHalf;
    const k = m.width / (L * 2);
    c.scale(k, k);
    c.translate(L, L);
    c.fillStyle = 'rgba(120,110,170,0.42)';
    c.fillRect(-L, -L, L * 2, L * 2);
    const rect = (r: { minX: number; minZ: number; maxX: number; maxZ: number }, s: string) => {
      c.fillStyle = s;
      c.fillRect(r.minX, r.minZ, r.maxX - r.minX, r.maxZ - r.minZ);
    };
    for (const r of this.layout.blocks) rect(r, 'rgba(34,24,62,0.55)');
    for (const r of this.layout.parks) rect(r, 'rgba(120,214,160,0.45)');
    // taller is brighter; the low parts first, so towers sit on top
    for (const b of [...this.layout.buildings].sort((p, q) => p.box.maxY - q.box.maxY)) rect(b.box, `rgba(${INK},${0.16 + 0.6 * clamp01(b.box.maxY / 180)})`);
    return m;
  }

  private radar(p: Player, yaw: number) {
    const c = this.c;
    const R = 132;
    const x = this.W - R - 44;
    const y = this.H - R - 52;
    const range = 260 + p.speed * 2.4; // metres to the rim
    c.save();
    c.beginPath();
    c.arc(x, y, R * this.boot, 0, 7);
    c.fillStyle = 'rgba(38,44,92,0.62)';
    c.fill();
    c.clip();
    c.translate(x, y);
    c.rotate(yaw);
    c.scale(R / range, R / range);
    const L = this.layout.landHalf;
    c.drawImage(this.map, -L - p.pos.x, -L - p.pos.z, L * 2, L * 2);
    // the building picked by the ring
    if (this.target.box >= 0) {
      const b = this.layout.buildings[this.target.box].box;
      c.fillStyle = `rgba(${RED},${0.9 * this.target.shown})`;
      c.fillRect(b.minX - p.pos.x, b.minZ - p.pos.z, b.maxX - b.minX, b.maxZ - b.minZ);
    }
    c.restore();
    // drones and rockets: held at the rim when they are further off
    for (const b of this.blips) {
      const dx = ((b.x - p.pos.x) * R) / range;
      const dz = ((b.z - p.pos.z) * R) / range;
      const l = Math.hypot(dx, dz);
      const k = l > R - 5 ? (R - 5) / l : 1;
      const bx = x + (dx * Math.cos(yaw) - dz * Math.sin(yaw)) * k;
      const by = y + (dx * Math.sin(yaw) + dz * Math.cos(yaw)) * k;
      c.beginPath();
      c.arc(bx, by, b.r, 0, 7);
      c.fillStyle = `rgba(${b.rgb},${k < 1 ? 0.65 : 1})`;
      c.fill();
    }
    // sweep, rings, ticks and north
    c.beginPath();
    c.moveTo(x, y);
    const a = this.time * 1.4;
    c.arc(x, y, R * this.boot, a, a + 0.5);
    c.closePath();
    c.fillStyle = `rgba(${ICE},0.12)`;
    c.fill();
    this.arc(x, y, R * this.boot, 0, 7);
    this.line(INK, 0.9, 2);
    this.arc(x, y, R / 2, 0, 7);
    this.line(INK, 0.28, 1);
    for (let i = 0; i < 36; i++) {
      const t = i * 10 * D2R + yaw;
      const big = i % 9 === 0;
      this.path([x + Math.cos(t) * (R + 5), y + Math.sin(t) * (R + 5), x + Math.cos(t) * (R + (big ? 15 : 9)), y + Math.sin(t) * (R + (big ? 15 : 9))]);
      this.line(INK, big ? 0.9 : 0.4, big ? 2 : 1);
    }
    const n = yaw - Math.PI / 2;
    this.text('N', x + Math.cos(n) * (R + 25), y + Math.sin(n) * (R + 25) + 6, 17, RED, 1, 'center');
    this.path([x, y - 11, x + 8, y + 9, x, y + 4, x - 8, y + 9], true);
    c.fillStyle = `rgba(${RED},1)`;
    c.fill();
    this.line(INK, 0.9, 1.2);
    this.text(`${Math.round(range / 10) * 10} M`, x + R - 4, y + R + 22, 14, INK, 0.9, 'right');
  }

  // ------------------------------------------------------------------ warnings
  private warnings(p: Player, integrity: number) {
    const c = this.c;
    const soon = this.closing < 1.7;
    const weak = integrity < 0.4;
    const blink = 0.55 + 0.45 * Math.sin(this.time * 14);
    if (soon || weak || p.stalling) {
      // red creeps in from the edges of the glass
      const g = c.createRadialGradient(this.W / 2, this.H / 2, this.H * 0.45, this.W / 2, this.H / 2, this.W * 0.62);
      g.addColorStop(0, `rgba(${RED},0)`);
      g.addColorStop(1, `rgba(${RED},${(soon ? 0.5 : 0.26) * blink})`);
      c.fillStyle = g;
      c.fillRect(0, 0, this.W, this.H);
    }
    const tell = p.stalling ? ['STALL', 'ADD THRUST'] : soon ? ['PULL UP', `IMPACT ${this.closing.toFixed(1)} S`] : weak ? ['SUIT CRITICAL', 'STAND STILL TO REPAIR'] : null;
    if (!tell) return;
    const x = this.W / 2;
    const y = this.H / 2 - 178;
    const w = 150;
    const pts = [x - w, y - 30, x + w, y - 30, x + w + 18, y, x + w, y + 30, x - w, y + 30, x - w - 18, y];
    this.path(pts, true);
    c.fillStyle = `rgba(90,10,34,${0.5 + 0.25 * blink})`;
    c.fill();
    this.line(RED, 0.6 + 0.4 * blink, 2.5);
    this.text(tell[0], x, y + 4, 28, INK, 1, 'center', 700);
    this.text(tell[1], x, y + 21, 13, INK, 0.85, 'center');
  }
}
