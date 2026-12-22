import * as THREE from 'three';
import { PAINTERLY } from '../style/Style';

/** Soft radial texture drawn once on a canvas. */
function canvasTexture(size: number, draw: (c: CanvasRenderingContext2D, s: number) => void) {
  if (typeof document === 'undefined') return null;
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  draw(cv.getContext('2d')!, size);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/**
 * Downwash rings: the thruster blast hitting the ground pushes a ring of dust and grit
 * outward. Each ring grows and thins as it spreads.
 */
export class DownwashRings {
  private rings: { m: THREE.Mesh; t: number; life: number; r0: number; r1: number; a: number }[] = [];
  private next = 0;

  constructor(scene: THREE.Scene, count = 8) {
    const tex = canvasTexture(128, (c, s) => {
      const g = c.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
      g.addColorStop(0, 'rgba(255,255,255,0)');
      g.addColorStop(0.55, 'rgba(255,255,255,0)');
      g.addColorStop(0.8, 'rgba(255,255,255,0.9)');
      g.addColorStop(0.9, 'rgba(255,255,255,0.4)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = g;
      c.fillRect(0, 0, s, s);
      // grit: speckle the ring so it reads as dust, not a clean circle
      for (let i = 0; i < 900; i++) {
        const a = Math.random() * Math.PI * 2;
        const r = (0.62 + Math.random() * 0.33) * (s / 2);
        c.fillStyle = `rgba(255,255,255,${Math.random() * 0.5})`;
        c.fillRect(s / 2 + Math.cos(a) * r, s / 2 + Math.sin(a) * r, 2, 2);
      }
    });
    const geo = new THREE.PlaneGeometry(2, 2);
    geo.rotateX(-Math.PI / 2);
    for (let i = 0; i < count; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: 0xb8ad9a, map: tex, transparent: true, opacity: 0, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, fog: true });
      const m = new THREE.Mesh(geo, mat);
      m.visible = false;
      m.userData.noAO = true;
      m.renderOrder = 2;
      scene.add(m);
      this.rings.push({ m, t: 0, life: 0, r0: 1, r1: 1, a: 0 });
    }
  }

  spawn(at: THREE.Vector3, strength: number, water: boolean) {
    const r = this.rings[this.next];
    this.next = (this.next + 1) % this.rings.length;
    r.m.position.set(at.x, at.y + 0.06, at.z);
    r.t = 0;
    r.life = 0.9 + strength * 0.4;
    r.r0 = 1.2;
    r.r1 = 5 + strength * 9;
    r.a = (water ? 0.55 : 0.4) * Math.min(1, strength);
    (r.m.material as THREE.MeshBasicMaterial).color.setHex(water ? 0xf2f6f8 : PAINTERLY ? 0xcfc8dc : 0xb8ad9a);
    r.m.visible = true;
  }

  update(dt: number) {
    for (const r of this.rings) {
      if (!r.m.visible) continue;
      r.t += dt;
      const u = r.t / r.life;
      if (u >= 1) {
        r.m.visible = false;
        continue;
      }
      const e = 1 - (1 - u) * (1 - u); // fast at first, slowing as it spreads
      r.m.scale.setScalar(r.r0 + (r.r1 - r.r0) * e);
      (r.m.material as THREE.MeshBasicMaterial).opacity = r.a * (1 - u) * Math.min(1, u * 8);
    }
  }
}

/**
 * Impact craters: a hard crash leaves a cracked, scorched star in the ground or wall,
 * sized by the impact, that fades after a while.
 */
export class ImpactDecals {
  private items: { m: THREE.Mesh; age: number }[] = [];
  private next = 0;

  constructor(scene: THREE.Scene, count = 12) {
    const tex = canvasTexture(256, (c, s) => {
      const h = s / 2;
      // scorched, crushed center
      const g = c.createRadialGradient(h, h, 0, h, h, h * 0.5);
      g.addColorStop(0, 'rgba(10,9,8,0.95)');
      g.addColorStop(0.5, 'rgba(25,22,20,0.75)');
      g.addColorStop(1, 'rgba(40,36,32,0)');
      c.fillStyle = g;
      c.fillRect(0, 0, s, s);
      // radial cracks, forking as they run out
      c.strokeStyle = 'rgba(8,7,6,0.9)';
      c.lineCap = 'round';
      const crack = (x: number, y: number, a: number, len: number, w: number, depth: number) => {
        let px = x;
        let py = y;
        const steps = 7;
        for (let i = 0; i < steps; i++) {
          a += (Math.random() - 0.5) * 0.6;
          const nx = px + Math.cos(a) * (len / steps);
          const ny = py + Math.sin(a) * (len / steps);
          c.lineWidth = w * (1 - i / steps) + 0.5;
          c.beginPath();
          c.moveTo(px, py);
          c.lineTo(nx, ny);
          c.stroke();
          px = nx;
          py = ny;
          if (depth > 0 && Math.random() < 0.25) crack(px, py, a + (Math.random() - 0.5) * 1.4, len * 0.45, w * 0.6, depth - 1);
        }
      };
      for (let i = 0; i < 11; i++) {
        const a = (i / 11) * Math.PI * 2 + Math.random() * 0.4;
        crack(h + Math.cos(a) * h * 0.18, h + Math.sin(a) * h * 0.18, a, h * (0.45 + Math.random() * 0.4), 4, 2);
      }
      // a ring of crushed rubble at the rim
      for (let i = 0; i < 300; i++) {
        const a = Math.random() * Math.PI * 2;
        const r = h * (0.22 + Math.random() * 0.18);
        c.fillStyle = `rgba(${30 + Math.random() * 40},${28 + Math.random() * 35},${25 + Math.random() * 30},${0.5 + Math.random() * 0.5})`;
        c.fillRect(h + Math.cos(a) * r, h + Math.sin(a) * r, 2 + Math.random() * 3, 2 + Math.random() * 3);
      }
    });
    const geo = new THREE.PlaneGeometry(1, 1);
    for (let i = 0; i < count; i++) {
      const mat = new THREE.MeshStandardMaterial({
        map: tex,
        transparent: true,
        depthWrite: false,
        roughness: 0.95,
        polygonOffset: true,
        polygonOffsetFactor: -4,
      });
      const m = new THREE.Mesh(geo, mat);
      m.visible = false;
      m.receiveShadow = true;
      m.userData.noAO = true;
      scene.add(m);
      this.items.push({ m, age: 0 });
    }
  }

  place(at: THREE.Vector3, normal: THREE.Vector3, size: number) {
    const it = this.items[this.next];
    this.next = (this.next + 1) % this.items.length;
    it.age = 0;
    it.m.visible = true;
    it.m.position.copy(at).addScaledVector(normal, 0.03);
    it.m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
    it.m.rotateZ(Math.random() * Math.PI * 2);
    it.m.scale.setScalar(size);
    (it.m.material as THREE.MeshStandardMaterial).opacity = 1;
  }

  update(dt: number) {
    for (const it of this.items) {
      if (!it.m.visible) continue;
      it.age += dt;
      // stay a good while, then fade over 10 s
      const o = 1 - Math.max(0, (it.age - 50) / 10);
      if (o <= 0) it.m.visible = false;
      else (it.m.material as THREE.MeshStandardMaterial).opacity = o;
    }
  }
}
