import { ARMS, ROCKETS, type Combat } from '../combat/Combat';
import { CONFIG } from '../config';
import type { Input } from '../core/Input';

/** how far the thumb moves the stick (px); past FAR times that, forward: boost */
const REACH = 46;
const FAR = 1.5;
/** a finger turns the view this much more than a mouse */
const TURN = 2.3;

type Key = { el: HTMLDivElement; label: HTMLSpanElement; fill: HTMLElement; said: string; full: number; off: boolean };

/**
 * Playing with two thumbs: a stick wherever the left one lands (forward, back, sideways; far
 * forward is boost), the right half turns the view, and buttons for the rest. Every button
 * presses the key it stands for, so the game itself knows nothing of fingers. A finger that
 * slides off a button turns the view as well: you can aim while you fire.
 */
export class Touch {
  private el = document.createElement('div');
  private base = document.createElement('div');
  private knob = document.createElement('div');
  private stick = -1;
  private x0 = 0;
  private y0 = 0;
  private keys: Record<string, Key> = {};
  private wait = 0;

  constructor(
    parent: HTMLElement,
    private input: Input,
    onPause: () => void,
  ) {
    this.el.className = 'touch';
    const move = this.zone('t-move');
    const look = this.zone('t-look');
    this.base.className = 't-stick';
    this.base.innerHTML = '<i>BOOST</i>';
    this.knob.className = 't-knob';
    this.base.append(this.knob);
    this.el.append(this.base);

    move.addEventListener('pointerdown', (e) => {
      if (this.stick >= 0) return;
      this.stick = e.pointerId;
      move.setPointerCapture(e.pointerId);
      this.x0 = e.clientX;
      this.y0 = e.clientY;
      this.base.style.left = `${e.clientX}px`;
      this.base.style.top = `${e.clientY}px`;
      this.base.style.bottom = 'auto';
      this.base.classList.add('held');
    });
    move.addEventListener('pointermove', (e) => e.pointerId === this.stick && this.steer(e.clientX - this.x0, e.clientY - this.y0));
    const drop = (e: PointerEvent) => {
      if (e.pointerId === this.stick) this.letGo();
    };
    move.addEventListener('pointerup', drop);
    move.addEventListener('pointercancel', drop);
    this.turns(look);

    this.key('fire', 'FIRE', 'Mouse0');
    this.key('rocket', 'ROCKETS', 'KeyQ');
    this.key('kind', 'TYPE', 'KeyZ');
    this.key('flare', 'FLARES', 'KeyE');
    this.key('arm', 'WEAPON', 'WheelDown');
    this.key('up', 'UP', 'Space');
    this.key('down', 'DOWN', 'KeyC');
    this.key('grab', 'GRAB', 'KeyT');
    this.key('slam', 'SLAM', 'KeyX');
    const pause = document.createElement('div');
    pause.className = 't-key t-pause';
    pause.innerHTML = '<span>II</span>';
    pause.addEventListener('click', onPause);
    this.el.append(pause);
    // (no long-press menus, no zooming by double tap)
    for (const k of ['contextmenu', 'touchstart', 'touchmove'] as const) this.el.addEventListener(k, (e) => e.target !== pause && !pause.contains(e.target as Node) && e.preventDefault(), { passive: false });
    parent.append(this.el);
    this.show(false);
  }

  show(on: boolean) {
    this.el.style.display = on ? 'block' : 'none';
    if (on) return;
    this.letGo();
    for (const k of Object.values(this.keys)) k.el.classList.remove('held');
  }

  private zone(name: string) {
    const z = document.createElement('div');
    z.className = name;
    this.el.append(z);
    return z;
  }

  /** a finger sliding over this turns the view */
  private turns(el: HTMLElement) {
    const at = new Map<number, [number, number]>();
    el.addEventListener('pointerdown', (e) => {
      el.setPointerCapture(e.pointerId);
      at.set(e.pointerId, [e.clientX, e.clientY]);
    });
    el.addEventListener('pointermove', (e) => {
      const p = at.get(e.pointerId);
      if (!p) return;
      this.input.look((e.clientX - p[0]) * TURN, (e.clientY - p[1]) * TURN);
      p[0] = e.clientX;
      p[1] = e.clientY;
    });
    const end = (e: PointerEvent) => at.delete(e.pointerId);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }

  private key(name: string, text: string, code: string) {
    const el = document.createElement('div');
    el.className = `t-key t-${name}`;
    el.innerHTML = `<b></b><span>${text}</span>`;
    el.addEventListener('pointerdown', () => {
      this.input.press(code);
      el.classList.add('held');
    });
    const up = () => {
      this.input.release(code);
      el.classList.remove('held');
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    this.turns(el);
    this.el.append(el);
    this.keys[name] = { el, label: el.querySelector('span')!, fill: el.querySelector('b')!, said: text, full: -1, off: false };
  }

  private hold(code: string, on: boolean) {
    if (on) this.input.press(code);
    else this.input.release(code);
  }

  private steer(x: number, y: number) {
    const l = Math.hypot(x, y);
    const k = Math.min(1, l / REACH);
    // eight ways, with a dead middle
    const ux = l ? x / l : 0;
    const uy = l ? y / l : 0;
    const on = k > 0.3;
    const boost = -y > REACH * FAR && -uy > 0.7;
    this.hold('KeyW', on && uy < -0.38);
    this.hold('KeyS', on && uy > 0.38);
    this.hold('KeyA', on && ux < -0.38);
    this.hold('KeyD', on && ux > 0.38);
    this.hold('ShiftLeft', boost);
    this.base.classList.toggle('boost', boost);
    this.knob.style.transform = `translate(${ux * k * REACH}px, ${uy * k * REACH}px)`;
  }

  private letGo() {
    this.stick = -1;
    this.steer(0, 0);
    this.base.classList.remove('held');
    this.base.style.left = this.base.style.top = this.base.style.bottom = '';
  }

  private say(name: string, text: string, full: number, off = false) {
    const k = this.keys[name];
    if (k.said !== text) k.label.textContent = k.said = text;
    const f = Math.round(full * 20) / 20;
    if (k.full !== f) k.fill.style.transform = `scaleY(${(k.full = f)})`;
    if (k.off !== off) k.el.classList.toggle('off', (k.off = off));
  }

  /** what is left of everything, on the buttons themselves */
  update(dt: number, fight: Combat) {
    this.wait -= dt;
    if (this.wait > 0) return;
    this.wait = 0.1;
    const { weapons: w, arms } = fight.hero;
    this.say('rocket', `${ROCKETS[w.kind]}\n${w.loaded}/${w.tubes.length}`, (w.loaded + w.reload) / w.tubes.length, !w.ready);
    this.keys.rocket.el.classList.toggle('lock', w.locked);
    this.say('flare', `FLARES\n${w.charges}`, (w.charges + w.recharge) / CONFIG.flares.charges, w.charges < 1);
    this.say('arm', ARMS[arms.kind], arms.left(arms.kind), arms.blocked(arms.kind));
    const hold = fight.hints.find((h) => h.key === 'T');
    this.say('grab', hold?.text ?? 'GRAB', fight.ready[0], !hold);
    this.say('slam', 'SLAM', fight.ready[1], fight.ready[1] < 1);
  }
}
