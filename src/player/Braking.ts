import { CONFIG } from '../config';

/**
 * How far the suit travels before it stops if you brake now (S in flight), in meters.
 * Three phases, matching the flight physics:
 *  1. the flare and air brakes swing open (~0.2-0.4 s, skipped if they're open already)
 *  2. drag + leaned-back thrust: decel = a + k v^2 (a = g tan(lean), k = drag with the
 *     flare and air brakes), integrated down to the hover handoff speed:
 *     d = ln((a + k v0^2) / (a + k v1^2)) / (2k)
 *  3. hover brings the last bit to a stop: v1^2 / (2 * hover accel)
 */
export function stoppingDistance(speed: number, brakeBlend = 0) {
  const F = CONFIG.flight;
  const g = CONFIG.gravity;
  const k = F.drag * F.brakeDragMult * (1 + F.airbrakeDrag);
  const a = g * Math.tan(F.brakeLeanMax);
  const v1 = Math.min(speed, F.brakeExitSpeed);
  const swing = (0.17 * speed + 10) * (1 - brakeBlend) * Math.min(1, speed / 20);
  const drag = Math.log((a + k * speed * speed) / (a + k * v1 * v1)) / (2 * k);
  const hover = (v1 * v1) / (2 * F.hoverMaxAccel);
  return swing + drag + hover;
}
