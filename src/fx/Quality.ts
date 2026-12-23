/**
 * Adaptive quality: keeps the frame rate up on whatever machine this runs on.
 *
 * It watches the average frame time. When frames run slow for a while it lowers the
 * render resolution a step; when there's headroom for a good while it steps back up.
 */
export interface QualityLevel {
  name: string;
  /** render resolution, as a fraction of the screen's */
  scale: number;
}

export const LEVELS: QualityLevel[] = [
  { name: 'ultra', scale: 1.0 },
  { name: 'high', scale: 0.85 },
  { name: 'medium', scale: 0.72 },
  { name: 'low', scale: 0.62 },
  { name: 'lowest', scale: 0.52 },
];

export class AdaptiveQuality {
  level = 0;
  private avg = 16.7;
  private slowFor = 0;
  private fastFor = 0;
  private warm = 0;

  constructor(
    private apply: (q: QualityLevel) => void,
    /** aim for this many frames per second */
    private targetFps = 55,
  ) {
    apply(LEVELS[0]);
  }

  /** call once per frame with the real (unclamped) frame time in seconds */
  update(frameSeconds: number) {
    const ms = Math.min(frameSeconds * 1000, 100);
    // ignore the first seconds (shader compiles, loading hitches)
    this.warm += frameSeconds;
    if (this.warm < 3) return;
    this.avg += (ms - this.avg) * 0.05;
    const budget = 1000 / this.targetFps;
    if (this.avg > budget * 1.08) {
      this.slowFor += frameSeconds;
      this.fastFor = 0;
    } else if (this.avg < budget * 0.72) {
      this.fastFor += frameSeconds;
      this.slowFor = 0;
    } else {
      this.slowFor = 0;
      this.fastFor = 0;
    }
    if (this.slowFor > 1.2 && this.level < LEVELS.length - 1) this.set(this.level + 1);
    else if (this.fastFor > 6 && this.level > 0) this.set(this.level - 1);
  }

  private set(i: number) {
    this.level = i;
    this.slowFor = 0;
    this.fastFor = 0;
    // give the new setting a moment before judging it
    this.warm = 2;
    this.apply(LEVELS[i]);
  }
}
