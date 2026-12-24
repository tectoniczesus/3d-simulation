import { PHONE } from '../core/Phone';

/**
 * Suit damage diagram (bottom right): each body part colored by its damage, with the
 * overall integrity and a REPAIRING note while the suit fixes itself.
 */
export class DamagePanel {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private time = 0;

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

  update(dt: number, damage: { zones: number[]; integrity: number; repairing: boolean }, visible: boolean) {
    const W = this.canvas.width;
    const H = this.canvas.height;
    this.ctx.clearRect(0, 0, W, H);
    if (!visible) return;
    this.time += dt;
    if (PHONE) this.drawDamage(damage, W, 0, H / 640);
    else this.drawDamage(damage, W, H, H / 900);
  }

  /** Little body diagram, each part colored by its damage. */
  private drawDamage(dmg: { zones: number[]; integrity: number; repairing: boolean }, W: number, H: number, S: number) {
    const c = this.ctx;
    const any = dmg.zones.some((z) => z > 0.01);
    // (on phones the buttons have that corner: it goes to the top, beside the pause button)
    const x0 = W - (PHONE ? 190 : 90) * S;
    const y0 = PHONE ? 14 * S : H - 150 * S;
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
    // (from behind, the way you see him; the model's -X side is his right)
    part(3, -27, 25, 10, 40, 4); // left arm
    part(2, 17, 25, 10, 40, 4); // right arm
    part(5, -14, 68, 12, 48, 4); // left leg
    part(4, 2, 68, 12, 48, 4); // right leg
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
