import { CONFIG } from '../config';

/**
 * Suit loadout and tuning.
 *
 * Module slots change the suit you see and how it flies:
 *  - back pack: standard, or a twin booster (harder boost, heavier)
 *  - wing blades: fold out in flight; more lift and grip in turns, a little more drag
 *  - armor: light (quick, fragile), standard, heavy (extra plates: slow, tough)
 *  - gauntlets: standard, or capacitor coils (faster charge, harder blasts)
 * Tuning sliders (-1..1) trim thrust, agility, brakes, stability and hover response.
 *
 * Everything is applied as multipliers on the base CONFIG values, which the physics
 * reads every step, so changes take effect immediately. Saved in localStorage.
 */
export type Pack = 'standard' | 'booster';
export type Armor = 'light' | 'standard' | 'heavy';
export type Gauntlets = 'standard' | 'capacitor';
export type Paint = 'crimson' | 'gunmetal' | 'stealth' | 'arctic' | 'cobalt';

export interface Tuning {
  thrust: number;
  agility: number;
  brakes: number;
  stability: number;
  hover: number;
}

export interface Loadout {
  pack: Pack;
  wings: boolean;
  armor: Armor;
  gauntlets: Gauntlets;
  paint: Paint;
  tune: Tuning;
}

export const DEFAULT_LOADOUT: Loadout = {
  pack: 'standard',
  wings: false,
  armor: 'standard',
  gauntlets: 'standard',
  paint: 'crimson',
  tune: { thrust: 0, agility: 0, brakes: 0, stability: 0, hover: 0 },
};

/** paint schemes: shell, plates, trim (hex) and how glossy the shell is */
export const PAINTS: Record<Paint, { name: string; shell: number; plate: number; accent: number; rough: number }> = {
  crimson: { name: 'Crimson & gold', shell: 0xb3121e, plate: 0xd4af37, accent: 0xa8832c, rough: 0.3 },
  gunmetal: { name: 'Gunmetal', shell: 0x3b3f45, plate: 0xb9bec4, accent: 0x7d838a, rough: 0.34 },
  stealth: { name: 'Stealth', shell: 0x141518, plate: 0x4a3f33, accent: 0x2c2620, rough: 0.55 },
  arctic: { name: 'Arctic', shell: 0xe6e9ec, plate: 0x5f86a8, accent: 0x3e5d78, rough: 0.28 },
  cobalt: { name: 'Cobalt', shell: 0x163c86, plate: 0xc9ced4, accent: 0x8a929b, rough: 0.27 },
};

const KEY = 'skyline.loadout.v1';

export function loadLoadout(): Loadout {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : null;
    if (raw) {
      const v = JSON.parse(raw) as Partial<Loadout>;
      return { ...DEFAULT_LOADOUT, ...v, tune: { ...DEFAULT_LOADOUT.tune, ...(v.tune ?? {}) } };
    }
  } catch {
    /* corrupt or unavailable storage: defaults */
  }
  return structuredClone(DEFAULT_LOADOUT);
}

export function saveLoadout(l: Loadout) {
  try {
    localStorage.setItem(KEY, JSON.stringify(l));
  } catch {
    /* private mode etc. */
  }
}

// the untouched base values, captured once
const BASE_FLIGHT = { ...CONFIG.flight };
const BASE_REPULSOR = { ...CONFIG.repulsor };

/** How much damage hits do (lower = tougher), set by the armor. */
export let damageTaken = 1;

/** Applies a loadout to the live CONFIG. */
export function applyLoadout(l: Loadout) {
  const F = CONFIG.flight;
  const R = CONFIG.repulsor;
  Object.assign(F, BASE_FLIGHT);
  Object.assign(R, BASE_REPULSOR);
  const t = l.tune;
  // weight: armor and pack add mass, which takes the edge off every thruster
  const weight = (l.armor === 'heavy' ? 1.12 : l.armor === 'light' ? 0.92 : 1) * (l.pack === 'booster' ? 1.06 : 1) * (l.wings ? 1.02 : 1);
  const thrust = (1 + 0.25 * t.thrust) / weight;
  F.cruiseThrust *= thrust;
  F.highThrust *= thrust;
  F.boostThrust *= thrust * (l.pack === 'booster' ? 1.3 : 1);
  F.boostSpoolTime *= l.pack === 'booster' ? 0.75 : 1;
  F.hoverMaxAccel *= (1 + 0.15 * t.hover) / Math.sqrt(weight);
  F.hoverSpeed *= 1 + 0.3 * t.hover;
  F.hoverClimb *= 1 + 0.3 * t.hover;
  F.hoverGain *= 1 + 0.4 * t.hover;
  const agile = (1 + 0.35 * t.agility) / Math.sqrt(weight);
  F.turnRateLow *= agile;
  F.turnRateHigh *= agile;
  F.rollRate *= agile;
  F.maxTurnG += 1.5 * t.agility + (l.wings ? 1.5 : 0);
  F.flatTurnG *= l.wings ? 1.25 : 1;
  F.alignCoef *= (l.wings ? 1.35 : 1) * (1 + 0.1 * t.agility);
  F.drag *= l.wings ? 1.06 : 1;
  F.stallMinSpeed += l.wings ? 10 : 0;
  F.brakeDragMult *= 1 + 0.4 * t.brakes;
  F.airbrakeDrag *= 1 + 0.5 * t.brakes;
  F.airbrakeOpenTime *= 1 - 0.3 * t.brakes;
  F.turbulence *= Math.max(0.1, 1 - 0.6 * t.stability);
  F.stallAngleDeg += 6 * t.stability;
  F.spoolTime *= 1 - 0.3 * t.stability;
  F.crashSpeed += l.armor === 'heavy' ? 10 : l.armor === 'light' ? -6 : 0;
  if (l.gauntlets === 'capacitor') {
    R.chargeTime *= 0.72;
    R.recoil *= 1.2;
    R.blastImpulse *= 1.3;
    R.blastRadius *= 1.15;
  }
  damageTaken = l.armor === 'heavy' ? 0.55 : l.armor === 'light' ? 1.45 : 1;
}

/** Stat bars for the garage, 0..1 each. */
export function loadoutStats(l: Loadout) {
  applyLoadout(l);
  const F = CONFIG.flight;
  const top = Math.sqrt(F.boostThrust / F.drag); // terminal speed on boost
  const stats = {
    'Top speed': top / 170,
    Agility: (F.turnRateHigh / 1.3) * 0.35 + (F.maxTurnG / 9) * 0.45,
    Braking: (F.brakeDragMult / 2.2) * 0.35 + (F.airbrakeDrag / 1.4) * 0.25,
    Durability: 0.55 / damageTaken,
    Stability: 1 - F.turbulence / 2.4,
    'Blast power': CONFIG.repulsor.blastImpulse / 40,
  };
  return { stats, topSpeedKmh: Math.round(top * 3.6) };
}
