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
  /** armour grinding along a wall or the road, 0..1 */
  scrape?: number;
  /** the arm cannons turning, 0..1 */
  whirl?: number;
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
  private scrapeGain!: GainNode;
  private scrapeFilter!: BiquadFilterNode;
  private gritGain!: GainNode;
  private whirlGain!: GainNode;
  private whirlFilter!: BiquadFilterNode;
  private chargeGain!: GainNode;
  private chargeOsc!: OscillatorNode;
  private chargeOsc2!: OscillatorNode;
  private lastImpact = 0;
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

    // metal on stone: a screech whose pitch jumps about, over a coarse grinding
    [this.scrapeFilter, this.scrapeGain] = this.noiseLoop('bandpass', 2600, 7);
    [, this.gritGain] = this.noiseLoop('bandpass', 620, 1.1);

    // the cannons' motors: teeth meshing faster and faster
    [this.whirlFilter, this.whirlGain] = this.noiseLoop('bandpass', 300, 9);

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

    const t = s.powered ? s.thrust : 0;
    set(this.rumbleGain.gain, s.powered ? 0.25 + t * 0.22 : 0, 0.04);
    set(this.rumbleFilter.frequency, 150 + t * 140 + (s.boosting ? 350 : 0), 0.08);
    set(this.hissGain.gain, s.powered ? 0.02 + t * 0.025 : 0, 0.04);

    const sc = s.scrape ?? 0;
    const judder = 0.7 + 0.3 * Math.sin(this.time * 71) * Math.sin(this.time * 43);
    set(this.scrapeGain.gain, sc * 1.1 * judder, 0.015);
    set(this.scrapeFilter.frequency, 1900 + sc * 1500 + Math.sin(this.time * 37) * 420 + Math.random() * 300, 0.02);
    set(this.gritGain.gain, sc * 0.75 * judder, 0.015);

    const wh = s.whirl ?? 0;
    set(this.whirlGain.gain, wh * wh * 0.8, 0.03);
    set(this.whirlFilter.frequency, 220 + wh * 640, 0.03);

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
    this.burst('lowpass', 260 + 1540 * Math.exp(-distance / 130), 80, 0.45 + power * 0.4, (0.35 + power * 0.6) * att, 0.004);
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

  /** A rocket kicked out of its tube, then the motor tearing off. */
  /** size: 1 = ordinary; small ones are higher and shorter, a big one is a deep roar */
  rocketLaunch(distance: number, size = 1) {
    const att = Math.min(1.5, size) / (1 + distance / 40);
    const low = 1 / Math.sqrt(size);
    this.burst('lowpass', 900 * low, 200 * low, 0.12, 0.5 * att, 0.002);
    this.tone('triangle', 240 * low, 90 * low, 0.12, 0.3 * att);
    setTimeout(() => {
      this.burst('bandpass', 700 * low, 2600 * low, 0.9 * size, 0.55 * att, 0.03);
      this.burst('lowpass', 500 * low, 120 * low, 0.8 * size, 0.5 * att, 0.02);
    }, 130);
  }

  /** A rocket going off: a crack, a deep thump and a long rumble. */
  rocketBlast(distance: number, power = 1) {
    const att = Math.min(1.5, Math.sqrt(power)) / (1 + distance / 55);
    const low = 1 / Math.sqrt(power);
    // far off, the air has swallowed the crack and the rumble is left
    const crisp = Math.exp(-distance / 130);
    this.burst('highpass', 3500, 900, 0.12, 0.45 * att * crisp, 0.001);
    this.burst('lowpass', (300 + 1900 * crisp) * low, 60, (1.5 - 0.6 * crisp) * Math.sqrt(power), 1.0 * att, 0.003 + 0.05 * (1 - crisp));
    this.tone('sine', 78 * low, 24, 0.7 * Math.sqrt(power), 0.9 * att);
    if (power > 0.6) setTimeout(() => this.burst('lowpass', 260, 50, 1.6 * Math.sqrt(power), 0.4 * att, 0.05), 90);
  }

  /** Flares popping out one after another, and their fizz. */
  flares(distance: number) {
    const att = 1 / (1 + distance / 30);
    for (let i = 0; i < 6; i++) setTimeout(() => this.burst('bandpass', 1500 + Math.random() * 900, 500, 0.09, 0.35 * att, 0.002), i * 28);
    this.burst('highpass', 5200, 3800, 1.6, 0.13 * att, 0.05);
  }

  /** The seeker closing in: quicker and higher as it goes; then one steady note. */
  lockTick(progress: number) {
    this.tone('square', 760 + progress * 520, 760 + progress * 520, 0.045, 0.05);
  }
  lockTone() {
    this.tone('square', 1480, 1480, 0.09, 0.07);
    setTimeout(() => this.tone('square', 1860, 1860, 0.16, 0.07), 95);
  }

  /** A rocket is after you. */
  rocketWarning() {
    this.tone('sawtooth', 1150, 1150, 0.07, 0.09);
    setTimeout(() => this.tone('sawtooth', 860, 860, 0.07, 0.09), 75);
  }

  /** one cannon round */
  round(distance: number) {
    const att = 1 / (1 + distance / 28);
    this.burst('bandpass', 1900 + Math.random() * 400, 380, 0.07, 0.42 * att, 0.001);
    this.tone('square', 190, 70, 0.05, 0.1 * att);
  }
  /** a slice of the beam's scream; they overlap into one */
  beam(distance: number, energy: number) {
    const att = 1 / (1 + distance / 28);
    this.tone('sawtooth', 210 + energy * 160, 200 + energy * 150, 0.13, 0.05 * att);
    this.tone('sine', 1250 + energy * 500, 1230 + energy * 480, 0.12, 0.03 * att);
    this.burst('bandpass', 3400, 2900, 0.12, 0.1 * att, 0.02);
  }
  toss(distance: number) {
    const att = 1 / (1 + distance / 25);
    this.tone('triangle', 380, 760, 0.12, 0.16 * att);
    this.burst('lowpass', 1100, 300, 0.1, 0.35 * att, 0.002);
  }
  /** a shock blast: a crack, then crackling */
  shock(distance: number) {
    const att = 1 / (1 + distance / 50);
    this.tone('sawtooth', 2400, 60, 0.35, 0.3 * att);
    this.tone('sine', 120, 32, 0.5, 0.6 * att);
    this.burst('highpass', 4500, 1500, 0.25, 0.4 * att, 0.001);
    for (let i = 0; i < 7; i++) setTimeout(() => this.burst('bandpass', 2600 + Math.random() * 3000, 900, 0.04, 0.25 * att, 0.001), 90 + i * 55 + Math.random() * 40);
  }
  /** something big swung through the air */
  whoosh(power: number) {
    this.burst('bandpass', 420, 1500 + power * 900, 0.28 + power * 0.15, 0.25 + power * 0.3, 0.07);
  }

  /** fists first into the street */
  slam(power: number) {
    this.tone('sine', 95, 22, 0.9, 0.7 + power * 0.4);
    this.tone('triangle', 60, 26, 0.5, 0.5 * power);
    this.burst('lowpass', 1800, 50, 1.1, 0.9, 0.002);
    for (let i = 0; i < 8; i++) setTimeout(() => this.burst('bandpass', 500 + Math.random() * 1400, 300, 0.09, 0.22 * power, 0.002), 120 + i * 70 + Math.random() * 60);
  }

  /** a tank full of water comes down */
  splash(distance: number) {
    const att = 1 / (1 + distance / 45);
    this.burst('lowpass', 2600, 300, 1.5, 0.8 * att, 0.02);
    this.burst('highpass', 2500, 5000, 0.9, 0.25 * att, 0.05);
    for (let i = 0; i < 5; i++) setTimeout(() => this.burst('bandpass', 500 + Math.random() * 700, 250, 0.07, 0.35 * att, 0.002), i * 45); // staves cracking
  }

  /** the suit letting its heat out through the back */
  vent() {
    this.burst('bandpass', 1500, 700, 0.04, 0.16, 0.001);
    this.burst('highpass', 3400, 5600, 1.3, 0.13, 0.05);
  }

  /** overheated, or empty */
  hiss() {
    this.burst('highpass', 4200, 2200, 0.5, 0.2, 0.01);
    this.tone('square', 240, 160, 0.09, 0.07);
  }
  pick() {
    this.tone('triangle', 620, 880, 0.06, 0.12);
    this.gear();
  }
  /** parts unfolding out of the armor: a servo runs up and they latch home one by one */
  gear() {
    this.tone('sawtooth', 170, 520, 0.17, 0.035);
    this.burst('bandpass', 900, 2600, 0.16, 0.12, 0.03);
    for (const [ms, f] of [[60, 2100], [125, 1700], [205, 1250]]) {
      setTimeout(() => {
        this.burst('bandpass', f * 1.6, f * 0.7, 0.035, 0.3, 0.001);
        this.tone('triangle', f, f * 0.8, 0.04, 0.05);
      }, ms);
    }
  }
  /** a brass case on the pavement */
  shell(distance: number) {
    if (distance < 25) this.ring(2700 + Math.random() * 1300, [1, 1.52, 2.7], 0.16, 0.035 / (1 + distance / 8));
  }

  /** the launchers have nothing to fire */
  dryClick() {
    this.burst('highpass', 2500, 1800, 0.03, 0.15, 0.001);
    this.tone('triangle', 300, 220, 0.06, 0.1);
  }

  /** a shot of theirs, or yours striking armor */
  shotAt(power: number, distance: number) {
    const att = 1 / (1 + distance / 30);
    this.tone('sawtooth', 1300 + power * 300, 180, 0.16, (0.12 + power * 0.08) * att);
    this.burst('bandpass', 2600, 500, 0.18, (0.25 + power * 0.2) * att);
  }
  armorHit(force: number, distance: number) {
    const att = 1 / (1 + distance / 35);
    this.burst('bandpass', 3000, 900, 0.1, (0.25 + force * 0.4) * att, 0.001);
    this.ring(430 + Math.random() * 120, [1, 2.3, 3.7], 0.25, (0.1 + force * 0.12) * att);
  }

  /** a parked car's alarm, for five seconds */
  alarm(distance: number) {
    const gain = 0.05 / (1 + distance / 22);
    for (let i = 0; i < 16; i++) setTimeout(() => this.tone('square', i % 2 ? 640 : 820, i % 2 ? 620 : 800, 0.24, gain), i * 312);
  }

  /** Soft click for menus. */
  click() {
    this.tone('sine', 1400, 900, 0.05, 0.06);
  }

  /** a set of ringing overtones, as a struck piece of metal gives */
  private ring(base: number, parts: number[], dur: number, gain: number) {
    parts.forEach((p, i) => this.tone(i % 2 ? 'triangle' : 'sine', base * p, base * p * 0.985, dur / (1 + i * 0.45), gain / (1 + i * 0.5)));
  }

  /** A car being smashed: the thump, sheet metal folding, and the crunch of bits after it. force 0..1 */
  carCrash(force: number, distance: number) {
    const ctx = this.ctx;
    if (!ctx) return;
    const att = 1 / (1 + distance / 45);
    const k = Math.min(1, force);
    this.tone('sine', 75, 28, 0.4 + k * 0.4, (0.35 + k * 0.6) * att);
    this.burst('lowpass', 1400, 120, 0.35 + k * 0.4, (0.4 + k * 0.6) * att, 0.002);
    this.burst('bandpass', 2300, 700, 0.3 + k * 0.45, (0.3 + k * 0.45) * att, 0.004);
    this.ring(180 + Math.random() * 60, [1, 1.61, 2.37, 3.9], 0.35 + k * 0.3, 0.16 * att);
    for (let i = 0; i < 3 + k * 5; i++) {
      setTimeout(() => this.burst('bandpass', 900 + Math.random() * 2600, 500, 0.08 + Math.random() * 0.1, (0.1 + Math.random() * 0.2) * att * (0.5 + k * 0.5), 0.002), 50 + Math.random() * (250 + k * 500));
    }
  }

  /** A steel pole struck and snapped: a hard clang with a long ring. */
  poleHit(force: number, distance: number) {
    const att = 1 / (1 + distance / 45);
    const k = Math.min(1, force);
    this.burst('bandpass', 3200, 900, 0.16, (0.3 + k * 0.35) * att, 0.001);
    this.tone('sine', 110, 45, 0.25, (0.25 + k * 0.4) * att);
    this.ring(310 + Math.random() * 50, [1, 2.76, 5.4, 8.9], 1.1 + k * 0.6, 0.2 * att);
  }

  private lastClank = 0;
  /** A piece of wreckage hitting the road: small bits tinkle, big ones thud. */
  clank(speed: number, mass: number, distance: number) {
    const ctx = this.ctx;
    if (!ctx || ctx.currentTime - this.lastClank < 0.035) return;
    const v = Math.min(1, speed / 14) / (1 + distance / 28);
    if (v < 0.03) return;
    this.lastClank = ctx.currentTime;
    const heavy = Math.min(1, mass / 500);
    if (heavy > 0.25) this.burst('lowpass', 800, 100, 0.25, 0.55 * v, 0.003);
    this.burst('bandpass', 2600 - heavy * 1500, 900, 0.09, 0.3 * v, 0.001);
    this.ring((720 - heavy * 480) * (0.8 + Math.random() * 0.5), [1, 2.3, 4.1], 0.22, 0.09 * v);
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
