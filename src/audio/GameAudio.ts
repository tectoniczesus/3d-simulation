/**
 * All game sound is synthesized live with the Web Audio API (no sound files):
 * looping filtered noise for wind and thrusters, short envelopes for blasts.
 * Browsers only allow audio after a click, so call start() from the click handler.
 */
export interface AudioState {
  speed: number;
  /** thruster output: 0 off, ~1 hover, up to 3 boost */
  thrust: number;
  powered: boolean;
  boosting: boolean;
  stalling: boolean;
  charging: boolean;
  charge: number;
  /** air brakes open, 0..1 */
  airbrake?: number;
  /** collision warning: 0 none, 1 caution, 2 pull up / brake now */
  warning?: number;
}

export class GameAudio {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private noise!: AudioBuffer;
  private windGain!: GainNode;
  private windFilter!: BiquadFilterNode;
  private roarGain!: GainNode;
  private roarFilter!: BiquadFilterNode;
  private rumbleGain!: GainNode;
  private rumbleFilter!: BiquadFilterNode;
  private hissGain!: GainNode;
  private chargeGain!: GainNode;
  private chargeOsc!: OscillatorNode;
  private chargeOsc2!: OscillatorNode;
  private lastImpact = 0;
  private warnTimer = 0;
  private lastSpark = 0;
  private time = 0;
  muted = false;
  private volume = 0.7;

  start() {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = (this.ctx = new AC());

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 4;
    comp.connect(ctx.destination);
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : this.volume;
    this.master.connect(comp);

    // 2 s of white noise, shared by every noise sound
    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

    // wind: band-passed noise whose pitch and volume rise with speed
    [this.windFilter, this.windGain] = this.noiseLoop('bandpass', 500, 0.8);
    // low air roar under the wind
    [this.roarFilter, this.roarGain] = this.noiseLoop('lowpass', 160, 0.7);
    // thruster rumble + hiss
    [this.rumbleFilter, this.rumbleGain] = this.noiseLoop('lowpass', 220, 1.2);
    const [, hiss] = this.noiseLoop('highpass', 3200, 0.7);
    this.hissGain = hiss;

    // repulsor charge whine: two detuned saws
    this.chargeGain = ctx.createGain();
    this.chargeGain.gain.value = 0;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 2400;
    this.chargeGain.connect(lp).connect(this.master);
    this.chargeOsc = ctx.createOscillator();
    this.chargeOsc.type = 'sawtooth';
    this.chargeOsc2 = ctx.createOscillator();
    this.chargeOsc2.type = 'sawtooth';
    this.chargeOsc2.detune.value = 14;
    this.chargeOsc.connect(this.chargeGain);
    this.chargeOsc2.connect(this.chargeGain);
    this.chargeOsc.start();
    this.chargeOsc2.start();
  }

  private noiseLoop(type: BiquadFilterType, freq: number, q: number): [BiquadFilterNode, GainNode] {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    src.loopStart = Math.random();
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.value = 0;
    src.connect(f).connect(g).connect(this.master);
    src.start(0, Math.random() * 1.5);
    return [f, g];
  }

  toggleMute() {
    this.muted = !this.muted;
    if (this.ctx) this.master.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime, 0.05);
    return this.muted;
  }

  /** Call every frame with the current state of the hero. */
  update(dt: number, s: AudioState) {
    const ctx = this.ctx;
    if (!ctx) return;
    this.time += dt;
    const now = ctx.currentTime;
    const set = (p: AudioParam, v: number, tc = 0.06) => p.setTargetAtTime(v, now, tc);

    const sp = s.speed;
    const w = Math.min(1, Math.max(0, (sp - 4) / 120));
    const gusty = 1 + Math.sin(this.time * 1.3) * 0.12 + Math.sin(this.time * 3.1) * 0.08;
    // open air brakes catch the air: a deep buffeting roar that grows with speed
    const ab = (s.airbrake ?? 0) * Math.min(1, sp / 70);
    const buffet = 1 + Math.sin(this.time * 17) * 0.18 * ab + Math.sin(this.time * 29) * 0.12 * ab;
    set(this.windGain.gain, (w * w * 0.9 + (s.stalling ? 0.25 : 0) + ab * 0.5) * gusty * buffet);
    set(this.windFilter.frequency, 350 + sp * 16 + (s.stalling ? 400 : 0) - ab * 500);
    set(this.roarGain.gain, w * 0.8 + ab * 0.7);
    set(this.roarFilter.frequency, 90 + sp * 2.5 - ab * 40);

    // collision warning tone: slow beeps for caution, fast for pull-up
    const warn = s.warning ?? 0;
    if (warn > 0) {
      this.warnTimer -= dt;
      if (this.warnTimer <= 0) {
        this.warnTimer = warn >= 2 ? 0.16 : 0.5;
        this.tone('square', warn >= 2 ? 1250 : 880, warn >= 2 ? 1250 : 880, 0.07, 0.05);
      }
    } else this.warnTimer = 0;

    const t = s.powered ? s.thrust : 0;
    set(this.rumbleGain.gain, s.powered ? 0.25 + t * 0.22 : 0, 0.04);
    set(this.rumbleFilter.frequency, 150 + t * 140 + (s.boosting ? 350 : 0), 0.08);
    set(this.hissGain.gain, s.powered ? 0.02 + t * 0.025 : 0, 0.04);

    set(this.chargeGain.gain, s.charging ? 0.02 + s.charge * 0.06 : 0, 0.03);
    set(this.chargeOsc.frequency, 180 + s.charge * 700);
    set(this.chargeOsc2.frequency, 181 + s.charge * 706);
  }

  // ------------------------------------------------------------------ one-shot sounds
  /** Filtered noise burst: filter sweeps from f0 to f1, volume from gain to 0. */
  private burst(type: BiquadFilterType, f0: number, f1: number, dur: number, gain: number, attack = 0.005) {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(f0, now);
    f.frequency.exponentialRampToValueAtTime(Math.max(20, f1), now + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(gain, now + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(now, Math.random() * 1.5);
    src.stop(now + dur + 0.05);
  }

  /** Pitched sweep (oscillator) with a quick envelope. */
  private tone(type: OscillatorType, f0: number, f1: number, dur: number, gain: number) {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, now);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), now + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(gain, now + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    o.connect(g).connect(this.master);
    o.start(now);
    o.stop(now + dur + 0.05);
  }

  ignite() {
    this.burst('bandpass', 900, 160, 0.45, 0.6, 0.02);
    this.tone('sine', 120, 55, 0.35, 0.35);
  }

  sonicBoom() {
    this.burst('lowpass', 2500, 50, 1.6, 1.0, 0.003);
    this.tone('sine', 60, 24, 0.9, 0.9);
    this.burst('highpass', 4000, 1500, 0.25, 0.3);
  }

  repulsor(power: number) {
    this.tone('sawtooth', 1500 + power * 400, 160, 0.18 + power * 0.15, 0.14 + power * 0.1);
    this.burst('bandpass', 3000, 400, 0.2 + power * 0.2, 0.3 + power * 0.3);
    if (power > 0.5) this.tone('sine', 140, 40, 0.4, 0.5 * power);
  }

  /** Blast landing somewhere: quieter with distance. */
  blastHit(power: number, distance: number) {
    const att = 1 / (1 + distance / 35);
    this.burst('lowpass', 1800, 80, 0.45 + power * 0.4, (0.35 + power * 0.6) * att, 0.004);
    this.tone('sine', 90, 30, 0.35, 0.5 * power * att);
  }

  /**
   * Windows blowing out: a sharp crack, a hiss of breaking glass, then a shower of
   * little high pings as the pieces rain down and hit the street.
   * amount 0..1 (how much glass), distance in metres.
   */
  glassShatter(amount: number, distance: number) {
    const ctx = this.ctx;
    if (!ctx) return;
    const att = 1 / (1 + distance / 40);
    const k = Math.min(1, amount);
    this.burst('highpass', 5200, 1800, 0.35 + k * 0.5, (0.25 + k * 0.45) * att, 0.002);
    this.burst('bandpass', 3200, 900, 0.9 + k * 0.8, (0.12 + k * 0.25) * att, 0.01);
    const now = ctx.currentTime;
    const pings = 8 + Math.round(k * 34);
    for (let i = 0; i < pings; i++) {
      // falling shards land over a couple of seconds
      const t = now + 0.05 + Math.pow(Math.random(), 0.7) * (0.6 + k * 1.9);
      const o = ctx.createOscillator();
      o.type = 'sine';
      const f = 2600 + Math.random() * 5200;
      o.frequency.setValueAtTime(f, t);
      o.frequency.exponentialRampToValueAtTime(f * 0.93, t + 0.12);
      const g = ctx.createGain();
      const v = (0.02 + Math.random() * 0.05) * att;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(v, t + 0.002);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05 + Math.random() * 0.12);
      o.connect(g).connect(this.master);
      o.start(t);
      o.stop(t + 0.25);
    }
  }

  private lastTinkle = 0;
  /** Shards landing on the street: a few high pings (rate-limited). */
  glassTinkle(count: number, distance: number) {
    const ctx = this.ctx;
    if (!ctx || ctx.currentTime - this.lastTinkle < 0.03) return;
    this.lastTinkle = ctx.currentTime;
    const att = 1 / (1 + distance / 25);
    const now = ctx.currentTime;
    for (let i = 0; i < Math.min(4, count); i++) {
      const t = now + Math.random() * 0.03;
      const o = ctx.createOscillator();
      o.type = 'triangle';
      const f = 3000 + Math.random() * 5500;
      o.frequency.setValueAtTime(f, t);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime((0.015 + Math.random() * 0.03) * att, t + 0.002);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.04 + Math.random() * 0.1);
      o.connect(g).connect(this.master);
      o.start(t);
      o.stop(t + 0.2);
    }
  }

  /** Thud of hitting something (rate-limited so a tumbling ragdoll doesn't machine-gun). */
  /** An armor plate tearing off: a metallic clang and a scrape. */
  armorBreak() {
    this.tone('triangle', 620, 300, 0.4, 0.22);
    this.tone('triangle', 931, 455, 0.3, 0.12);
    this.burst('bandpass', 3500, 900, 0.3, 0.3);
  }

  /** Electrical crackle from damaged systems. */
  spark() {
    const ctx = this.ctx;
    if (!ctx || ctx.currentTime - this.lastSpark < 0.12) return;
    this.lastSpark = ctx.currentTime;
    this.burst('highpass', 5000, 2500, 0.06 + Math.random() * 0.05, 0.1);
  }

  /** Soft click for menus. */
  click() {
    this.tone('sine', 1400, 900, 0.05, 0.06);
  }

  impact(speed: number) {
    const ctx = this.ctx;
    if (!ctx || speed < 6 || ctx.currentTime - this.lastImpact < 0.09) return;
    this.lastImpact = ctx.currentTime;
    const k = Math.min(1, speed / 60);
    this.tone('sine', 85, 32, 0.25 + k * 0.2, 0.2 + k * 0.6);
    this.burst('lowpass', 700, 90, 0.2 + k * 0.25, 0.15 + k * 0.5);
  }
}
