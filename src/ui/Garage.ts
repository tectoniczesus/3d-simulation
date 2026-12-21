import { DEFAULT_LOADOUT, PAINTS, loadoutStats, type Loadout, type Paint, type Tuning } from '../player/Loadout';

type Choice<T extends string> = { value: T; label: string; note: string };

const PACKS: Choice<Loadout['pack']>[] = [
  { value: 'standard', label: 'Standard', note: 'No pack. Lightest back.' },
  { value: 'booster', label: 'Twin booster', note: 'Two extra jets fire on boost: +30% boost thrust, faster spool-up. Heavier.' },
];
const WINGS: Choice<'off' | 'on'>[] = [
  { value: 'off', label: 'Folded off', note: 'Clean back, least drag.' },
  { value: 'on', label: 'Wing blades', note: 'Deploy in flight: more lift and grip in turns (+1.5 G), slightly more drag.' },
];
const ARMORS: Choice<Loadout['armor']>[] = [
  { value: 'light', label: 'Light', note: 'Quick and nimble, but hits hurt 45% more and crashes happen sooner.' },
  { value: 'standard', label: 'Standard', note: 'Balanced.' },
  { value: 'heavy', label: 'Heavy', note: 'Extra plates: takes 45% less damage and survives faster crashes. Slower to turn and climb.' },
];
const GAUNTLETS: Choice<Loadout['gauntlets']>[] = [
  { value: 'standard', label: 'Standard', note: 'Normal repulsors.' },
  { value: 'capacitor', label: 'Capacitor coils', note: 'Charge 28% faster, blasts hit 30% harder (and kick back harder).' },
];
const TUNES: { key: keyof Tuning; label: string; lo: string; hi: string }[] = [
  { key: 'thrust', label: 'Thrust', lo: 'efficient', hi: 'powerful' },
  { key: 'agility', label: 'Agility', lo: 'steady', hi: 'twitchy' },
  { key: 'brakes', label: 'Air brakes', lo: 'gentle', hi: 'grabby' },
  { key: 'stability', label: 'Stability', lo: 'raw', hi: 'damped' },
  { key: 'hover', label: 'Hover', lo: 'soft', hi: 'snappy' },
];

/**
 * The suit garage (Tab): pick modules and paint, trim the tuning, and see what it does
 * to the stats. The suit stands behind the panel and changes as you click.
 */
export class Garage {
  private el: HTMLDivElement;
  open = false;
  private l: Loadout;

  constructor(
    parent: HTMLElement,
    initial: Loadout,
    private onChange: (l: Loadout) => void,
    private onClose: () => void,
    private onClick: () => void = () => {},
  ) {
    this.l = structuredClone(initial);
    this.el = document.createElement('div');
    this.el.className = 'garage';
    parent.appendChild(this.el);
    this.render();
  }

  show() {
    this.open = true;
    this.el.style.display = 'block';
    this.render();
  }

  hide() {
    this.open = false;
    this.el.style.display = 'none';
  }

  private set(mut: (l: Loadout) => void) {
    mut(this.l);
    this.onClick();
    this.onChange(structuredClone(this.l));
    this.render();
  }

  private group<T extends string>(title: string, list: Choice<T>[], cur: T, pick: (v: T) => void) {
    const wrap = document.createElement('div');
    wrap.className = 'g-row';
    wrap.innerHTML = `<div class="g-title">${title}</div>`;
    const btns = document.createElement('div');
    btns.className = 'g-btns';
    for (const c of list) {
      const b = document.createElement('button');
      b.textContent = c.label;
      if (c.value === cur) b.className = 'on';
      b.onclick = () => this.set(() => pick(c.value));
      btns.appendChild(b);
    }
    wrap.appendChild(btns);
    const note = document.createElement('div');
    note.className = 'g-note';
    note.textContent = list.find((c) => c.value === cur)?.note ?? '';
    wrap.appendChild(note);
    return wrap;
  }

  private render() {
    const l = this.l;
    const el = this.el;
    el.innerHTML = `<h2>Suit garage</h2><div class="g-sub">Changes apply live · saved automatically</div>`;
    el.appendChild(this.group('Back pack', PACKS, l.pack, (v) => (l.pack = v)));
    el.appendChild(this.group('Wings', WINGS, l.wings ? 'on' : 'off', (v) => (l.wings = v === 'on')));
    el.appendChild(this.group('Armor', ARMORS, l.armor, (v) => (l.armor = v)));
    el.appendChild(this.group('Gauntlets', GAUNTLETS, l.gauntlets, (v) => (l.gauntlets = v)));

    // paint swatches
    const paint = document.createElement('div');
    paint.className = 'g-row';
    paint.innerHTML = `<div class="g-title">Paint · ${PAINTS[l.paint].name}</div>`;
    const sw = document.createElement('div');
    sw.className = 'g-btns';
    for (const key of Object.keys(PAINTS) as Paint[]) {
      const P = PAINTS[key];
      const b = document.createElement('button');
      b.className = `swatch${key === l.paint ? ' on' : ''}`;
      b.title = P.name;
      const hex = (n: number) => `#${n.toString(16).padStart(6, '0')}`;
      b.style.background = `linear-gradient(135deg, ${hex(P.shell)} 55%, ${hex(P.plate)} 55%)`;
      b.onclick = () => this.set((x) => (x.paint = key));
      sw.appendChild(b);
    }
    paint.appendChild(sw);
    el.appendChild(paint);

    // tuning sliders
    const tune = document.createElement('div');
    tune.className = 'g-row';
    tune.innerHTML = `<div class="g-title">Tuning</div>`;
    for (const t of TUNES) {
      const row = document.createElement('label');
      row.className = 'g-tune';
      const v = l.tune[t.key];
      row.innerHTML = `<span class="g-tl">${t.label}</span><span class="g-lo">${t.lo}</span><input type="range" min="-100" max="100" step="5" value="${Math.round(v * 100)}"><span class="g-hi">${t.hi}</span><span class="g-val">${v > 0 ? '+' : ''}${Math.round(v * 100)}</span>`;
      const input = row.querySelector('input')!;
      input.oninput = () => {
        l.tune[t.key] = Number(input.value) / 100;
        row.querySelector('.g-val')!.textContent = `${l.tune[t.key] > 0 ? '+' : ''}${input.value}`;
        this.onChange(structuredClone(l));
        this.renderStats();
      };
      tune.appendChild(row);
    }
    el.appendChild(tune);

    const stats = document.createElement('div');
    stats.className = 'g-row g-stats';
    el.appendChild(stats);
    this.renderStats();

    const foot = document.createElement('div');
    foot.className = 'g-foot';
    const reset = document.createElement('button');
    reset.textContent = 'Reset';
    reset.onclick = () => this.set((x) => Object.assign(x, structuredClone(DEFAULT_LOADOUT)));
    const fly = document.createElement('button');
    fly.className = 'fly';
    fly.textContent = 'Fly  (Tab)';
    fly.onclick = () => this.onClose();
    foot.append(reset, fly);
    el.appendChild(foot);
  }

  private renderStats() {
    const box = this.el.querySelector('.g-stats');
    if (!box) return;
    const { stats, topSpeedKmh } = loadoutStats(this.l);
    this.onChange(structuredClone(this.l)); // loadoutStats applied it; make sure the live one wins
    box.innerHTML =
      `<div class="g-title">Performance · top speed ~${topSpeedKmh} km/h</div>` +
      Object.entries(stats)
        .map(([k, v]) => {
          const pct = Math.round(Math.max(0.04, Math.min(1, v)) * 100);
          return `<div class="g-stat"><span>${k}</span><div class="g-bar"><div style="width:${pct}%"></div></div></div>`;
        })
        .join('');
  }
}
