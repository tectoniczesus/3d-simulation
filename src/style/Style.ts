/**
 * Settings of the game's look (see DESIGN.md): how big its pixels are, and where the
 * sunset sun stands. F3 in the game cycles the pixel size (the choice is remembered).
 */
import { CONFIG } from '../config';

/** Size of the picture's pixels, and about how many rows of them fill the screen. */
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

/** Next pixel size. Reloads the page: thicknesses and distances are built in. */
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
