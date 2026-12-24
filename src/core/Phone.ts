/**
 * Is this a phone or tablet (fingers, no mouse)? `?phone` in the address says yes on any
 * machine, `?phone=no` never.
 */
function detect() {
  if (typeof window === 'undefined' || typeof location === 'undefined' || !window.matchMedia) return false;
  const asked = new URLSearchParams(location.search).get('phone');
  if (asked !== null) return asked !== 'no';
  return navigator.maxTouchPoints > 0 && window.matchMedia('(pointer: coarse)').matches;
}
export const PHONE = detect();

/** The whole screen, held sideways, where the browser lets a page ask for it (iPhones don't). */
export async function fillScreen() {
  try {
    if (!document.fullscreenElement) await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    await (screen.orientation as unknown as { lock?: (o: string) => Promise<void> }).lock?.('landscape');
  } catch {
    // it plays in the page then
  }
}
