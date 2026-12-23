import * as THREE from 'three';
import type { CityLayout } from './City';
import type { PropMaterials } from './Props';

/** Moving traffic (painterly look only). */
export class Traffic {
  constructor(_scene: THREE.Scene, _layout: CityLayout, _mats: PropMaterials) {}

  /**
   * dt: seconds since the last frame; t: the clock the traffic lights run on (their 24 s
   * cycle is in propColor.ts); hero: where to brake; people: who may be crossing
   */
  update(_dt: number, _t: number, _hero: THREE.Vector3, _people: readonly { x: number; z: number }[], _cam: THREE.Vector3) {}
}
