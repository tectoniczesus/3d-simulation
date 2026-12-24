import { PHONE } from '../core/Phone';
import type { Player } from '../player/Player';

const STATE_LABEL: Record<string, string> = {
  grounded: 'On foot',
  landing: 'Landing',
  rolling: 'Rolling',
  airborne: 'Falling (thrusters off)',
  freefall: 'Freefall (thrusters off)',
  hover: 'Hovering',
  flight: 'Flying',
  ragdoll: 'Ragdoll',
};

const CONTROLS = `
  <div><b>Mouse</b> look / aim where you fly</div>
  <div><b>Space</b> take off · in hover: hold to climb · <b>C</b> descend</div>
  <div><b>W A S D</b> move in hover · <b>hold W</b> to start flying</div>
  <div><b>In flight:</b> steer with the mouse · <b>W</b> more thrust · <b>A/D</b> strafe</div>
  <div><b>Shift</b> boost (break the sound barrier!) · <b>S</b> air brake back to hover</div>
  <div><b>Left click</b> repulsor blast · <b>hold</b> to charge a big one · <b>Right click</b> aim</div>
  <div><b>1</b> repulsor · <b>2</b> cannon (hold; don't let it overheat) · <b>3</b> cutting beam (hold) · <b>4</b> shock grenade · or the <b>mouse wheel</b></div>
  <div><b>Q</b> rockets: look toward a drone and they lock on by themselves · <b>E</b> flares: draw off rockets chasing you</div>
  <div><b>Z</b> kind of rocket: homing · swarm (many small ones) · heavy (slow, huge blast, 3 tubes) · dart (very fast, no flares help) · cluster (scatters bomblets)</div>
  <div><b>T</b> grab a car or a broken drone, <b>T</b> or <b>left click</b> to throw it · <b>X</b> in the air: dive and slam the ground</div>
  <div><b>B</b> drones off / on · rockets and flares refill by themselves · drones can be destroyed, you can't</div>
  <div>Blast the ground to launch yourself · blasts push you back (recoil)</div>
  <div><b>F</b> cut / relight thrusters · <b>Space</b> while falling: relight</div>
  <div><b>Crash or land too hard</b> and you ragdoll · <b>G</b> go limp</div>
  <div><b>Tab</b> suit garage: modules, paint and tuning · crashes damage the suit (stand still to repair)</div>
  <div><b>Space</b> get up / reboot thrusters · <b>R</b> respawn · <b>M</b> sound · <b>V</b> helmet view · <b>H</b> suit display on/off · <b>F3</b> pixel size · <b>F1</b> debug · <b>Esc</b> pause</div>`;

const TOUCH_CONTROLS = `
  <div><b>Left thumb</b> move · push up to fly · <b>push further</b> to boost · pull down to brake</div>
  <div><b>Right thumb</b> slide to look and steer · slide on FIRE to aim while you shoot</div>
  <div><b>UP</b> take off and climb, get up after a crash · <b>DOWN</b> descend</div>
  <div><b>ROCKETS</b> look at a drone, wait for LOCK · <b>TYPE</b> changes the kind · <b>FLARES</b> when a rocket comes</div>
  <div><b>Top weapon button</b> changes what FIRE does · <b>hold FIRE</b> to charge the repulsor</div>`;
/** what the keyboard does on a computer, as buttons on the menu: name, key, back into the game first */
const MENU: [string, string, boolean][] = [
  ['Suit garage', 'Tab', false],
  ['Respawn', 'KeyR', true],
  ['Helmet view', 'KeyV', true],
  ['Drones on / off', 'KeyB', true],
  ['Sound on / off', 'KeyM', true],
];

/** Plain DOM overlay: start/pause screen, crosshair, speed/state readout, messages. */
export class Hud {
  private overlay: HTMLDivElement;
  private stats: HTMLDivElement;
  private message: HTMLDivElement;
  private debug: HTMLDivElement;
  private charge: HTMLDivElement;
  private chargeFill: HTMLDivElement;
  private messageTimer = 0;
  private said = '';
  private wait = 0;
  private fpsFrames = 0;
  private fpsTime = 0;
  private fps = 0;
  showDebug = false;
  /** extra debug lines (render stats, quality level) */
  debugExtra = '';

  constructor(parent: HTMLElement, onStart: () => void) {
    parent.insertAdjacentHTML(
      'beforeend',
      `<div class="crosshair"></div>
       <div class="charge"><div></div></div>
       <div class="stats"></div>
       <div class="message"></div>
       <div class="debug"></div>
       <div class="overlay">
         <div class="panel">
           <h1>Skyline Flight</h1>
           <p class="sub">Prototype · jet suit</p>
           <div class="controls">${PHONE ? TOUCH_CONTROLS : CONTROLS}</div>
           <button class="play">${PHONE ? 'Tap' : 'Click'} to play</button>
           ${PHONE ? `<div class="menu">${MENU.map(([name], i) => `<button data-i="${i}">${name}</button>`).join('')}</div>` : ''}
         </div>
       </div>`,
    );
    this.overlay = parent.querySelector('.overlay')!;
    this.stats = parent.querySelector('.stats')!;
    this.message = parent.querySelector('.message')!;
    this.debug = parent.querySelector('.debug')!;
    this.charge = parent.querySelector('.charge')!;
    this.chargeFill = this.charge.querySelector('div')!;
    this.overlay.addEventListener('click', onStart);
    this.overlay.querySelectorAll<HTMLButtonElement>('.menu button').forEach((b) =>
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        const [, code, play] = MENU[Number(b.dataset.i)];
        if (play) onStart();
        window.dispatchEvent(new KeyboardEvent('keydown', { code }));
        window.dispatchEvent(new KeyboardEvent('keyup', { code }));
      }),
    );
  }

  setPaused(paused: boolean) {
    this.overlay.style.display = paused ? 'flex' : 'none';
  }

  flash(text: string) {
    this.message.textContent = text;
    this.message.style.opacity = '1';
    this.messageTimer = 1.5;
  }

  private readout(player: Player) {
    const kmh = Math.round(player.speed * 3.6);
    const text =
      `<div class="speed">${kmh}<span> km/h</span></div>` +
      (player.speed > 60 ? `<div class="mach">Mach ${(player.speed / 110).toFixed(2)}</div>` : '') +
      `<div>${STATE_LABEL[player.state]}${player.boosting ? ' · BOOST' : ''}${player.stalling ? ' <span class="stall">STALL</span>' : ''}</div>` +
      (player.gLoad > 1.5 ? `<div class="gload${player.gLoad > 5 ? ' high' : ''}">${player.gLoad.toFixed(1)} G</div>` : '') +
      (player.airbrake > 0.1 ? `<div class="airbrake">AIR BRAKE ${Math.round(player.airbrake * 100)}%</div>` : '') +
      `<div>Height ${Math.round(player.pos.y)} m</div>`;
    if (text === this.said) return;
    this.said = text;
    this.stats.innerHTML = text;
  }

  update(dt: number, player: Player) {
    // (twenty times a second is as fast as anyone reads)
    this.wait -= dt;
    if (this.wait <= 0) {
      this.wait = 0.05;
      this.readout(player);
    }

    const charging = player.charging && player.charge > 0.15;
    this.charge.style.opacity = charging ? '1' : '0';
    if (charging) {
      this.chargeFill.style.width = `${Math.round(player.charge * 100)}%`;
      this.charge.classList.toggle('full', player.charge >= 1);
    }

    if (this.messageTimer > 0) {
      this.messageTimer -= dt;
      if (this.messageTimer <= 0) this.message.style.opacity = '0';
    }

    this.fpsFrames++;
    this.fpsTime += dt;
    if (this.fpsTime >= 0.5) {
      this.fps = Math.round(this.fpsFrames / this.fpsTime);
      this.fpsFrames = 0;
      this.fpsTime = 0;
    }
    this.debug.style.display = this.showDebug ? 'block' : 'none';
    if (this.showDebug) {
      const p = player.pos;
      const v = player.vel;
      this.debug.textContent =
        `FPS ${this.fps}\n` +
        `pos ${p.x.toFixed(1)} ${p.y.toFixed(1)} ${p.z.toFixed(1)}\n` +
        `vel ${v.x.toFixed(1)} ${v.y.toFixed(1)} ${v.z.toFixed(1)}\n` +
        `state ${player.state}` +
        `\nthrust ${player.thrust.toFixed(2)} · bank ${Math.round(player.bank * 57.3)}°` +
        (this.debugExtra ? `\n${this.debugExtra}` : '');
    }
  }
}
