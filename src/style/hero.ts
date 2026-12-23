import * as THREE from 'three';

/** The hero keeps the suit's own colours, in flat bands with a warm rim; no glow sprites. */
export function restyleHero(...roots: THREE.Object3D[]) {
  for (const root of roots)
    root.traverse((o) => {
      if ((o as THREE.Sprite).isSprite) o.layers.disableAll();
      const mat = (o as THREE.Mesh).material as THREE.Material | undefined;
      if (mat instanceof THREE.MeshStandardMaterial) mat.defines = { ...mat.defines, TOON_RIM: '' };
    });
}
