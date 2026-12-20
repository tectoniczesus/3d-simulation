import type { Player } from '../player/Player';

const STATE_LABEL: Record<string, string> = {
  grounded: 'On foot',
  rolling: 'Rolling',
  airborne: 'In the air',
  freefall: 'Freefall',
  ragdoll: 'Ragdoll',
  diving: 'Diving',
  swinging: 'Swinging',
  wallrun: 'On the wall',
  zipping: 'Web zip',
};

const CONTROLS = `
  <div><b>Mouse</b> look</div>
  <div><b>W A S D</b> move · <b>Shift</b> sprint · <b>Space</b> jump</div>
  <div><b>Hold Left Click</b> web swing (let go to fly)</div>
  <div><b>Space</b> while swinging: launch</div>
  <div><b>Right Click / E</b> web zip to where you aim</div>
  <div><b>Hold Space</b> as a zip lands: point launch</div>
  <div><b>C</b> in the air: dive · on a wall: let go</div>
  <div><b>Run/jump into a wall</b> to climb · <b>Space</b> wall jump</div>
  <div><b>Fall hard and you ragdoll</b> · tap <b>Space</b> just before landing to stick it</div>
  <div><b>G</b> go limp (ragdoll) · <b>Space</b> get up / recover</div>
  <div><b>R</b> respawn · <b>F1</b> debug · <b>Esc</b> pause</div>`;

/** Plain DOM overlay: start/pause screen, crosshair, speed/state readout, messages. */
export class Hud {
  private overlay: HTMLDivElement;
  private stats: HTMLDivElement;
  private message: HTMLDivElement;
  private debug: HTMLDivElement;
  private messageTimer = 0;
  private fpsFrames = 0;
  private fpsTime = 0;
  private fps = 0;
  showDebug = false;

  constructor(parent: HTMLElement, onStart: () => void) {
    parent.insertAdjacentHTML(
      'beforeend',
      `<div class="crosshair"></div>
       <div class="stats"></div>
       <div class="message"></div>
       <div class="debug"></div>
       <div class="overlay">
         <div class="panel">
           <h1>Skyline Swing</h1>
           <p class="sub">Prototype · Phase 1</p>
           <div class="controls">${CONTROLS}</div>
           <button class="play">Click to play</button>
         </div>
       </div>`,
    );
    this.overlay = parent.querySelector('.overlay')!;
    this.stats = parent.querySelector('.stats')!;
    this.message = parent.querySelector('.message')!;
    this.debug = parent.querySelector('.debug')!;
    this.overlay.addEventListener('click', onStart);
  }

  setPaused(paused: boolean) {
    this.overlay.style.display = paused ? 'flex' : 'none';
  }

  flash(text: string) {
    this.message.textContent = text;
    this.message.style.opacity = '1';
    this.messageTimer = 1.5;
  }

  update(dt: number, player: Player) {
    const kmh = Math.round(player.speed * 3.6);
    this.stats.innerHTML =
      `<div class="speed">${kmh}<span> km/h</span></div>` +
      `<div>${STATE_LABEL[player.state]}</div>` +
      `<div>Height ${Math.round(player.pos.y)} m</div>`;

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
        (player.state === 'swinging' ? `\nrope ${player.swing.length.toFixed(1)} m` : '');
    }
  }
}
