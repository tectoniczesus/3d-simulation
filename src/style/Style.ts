/**
 * Which look the game renders with:
 *  - 'painterly': low resolution, dithered, flat-shaded sunset city (see DESIGN.md)
 *  - 'realistic': the original graphics, untouched
 *
 * F2 in the game switches between them (the choice is remembered). `?style=realistic`
 * in the address bar, or `graphics.style` in config.ts for the default, work too.
 */
import { CONFIG } from '../config';

export type StyleName = 'painterly' | 'realistic';

const KEY = 'skyline-style';

function readStyle(): StyleName {
  const ok = (s: string | null | undefined): s is StyleName => s === 'painterly' || s === 'realistic';
  if (typeof window !== 'undefined' && typeof location !== 'undefined') {
    const q = new URLSearchParams(location.search).get('style');
    if (ok(q)) return q;
    try {
      const s = localStorage.getItem(KEY);
      if (ok(s)) return s;
    } catch {
      // storage blocked: use the default
    }
  } else if (typeof process !== 'undefined' && process.argv.includes('--realistic')) return 'realistic'; // headless tests
  return CONFIG.graphics.style;
}

export const STYLE = readStyle();
export const PAINTERLY = STYLE === 'painterly';

/** Switch to the other look. Reloads the page: materials and geometry are built per style. */
export function toggleStyle() {
  try {
    localStorage.setItem(KEY, PAINTERLY ? 'realistic' : 'painterly');
  } catch {
    // fall through: the address bar still carries the choice
  }
  const url = new URL(location.href);
  url.searchParams.delete('style');
  if (url.href !== location.href) location.href = url.href;
  else location.reload();
}

/** Size of the painterly look's pixels, and about how many rows of them fill the screen. */
export type PixelSize = 'smooth' | 'fine' | 'chunky';
export const PIXEL_ROWS: Record<PixelSize, number> = { smooth: 1080, fine: 540, chunky: 270 };
const PIXEL_KEY = 'skyline-pixels';

function readPixels(): PixelSize {
  if (typeof window !== 'undefined') {
    try {
      const s = localStorage.getItem(PIXEL_KEY);
      if (s && s in PIXEL_ROWS) return s as PixelSize;
    } catch {
      // storage blocked: use the default
    }
  }
  return CONFIG.graphics.pixels;
}
export const PIXELS = readPixels();
export const SMOOTH = PIXELS === 'smooth';

/** Next pixel size (reloads, like toggleStyle: thicknesses and distances depend on it). */
export function cyclePixels() {
  const all = Object.keys(PIXEL_ROWS) as PixelSize[];
  try {
    localStorage.setItem(PIXEL_KEY, all[(all.indexOf(PIXELS) + 1) % all.length]);
    location.reload();
  } catch {
    // storage blocked: nothing to remember the choice with
  }
}

/** Direction toward the low sunset sun (~26 degrees up). */
export const SUNSET_DIR: [number, number, number] = [-0.6, 0.36, 0.4];
