import * as THREE from 'three';
import type { PropMaterials } from '../world/Props';

/** Boats, cranes, buoys and gulls around the city (painterly look only). landHalf: where the sea begins. */
export function buildHarbor(_scene: THREE.Scene, _landHalf: number, _mats: PropMaterials) {
  return {
    /** t: seconds, for bobbing and sailing */
    update(_t: number, _cam: THREE.Vector3) {},
  };
}
