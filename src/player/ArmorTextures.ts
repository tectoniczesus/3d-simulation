import * as THREE from 'three';

/**
 * Procedural surface detail for the armor, painted on canvases at startup (no image
 * files): height maps of panel seams are turned into normal maps, plus brushed
 * roughness maps and an energy-pulse strip.
 */
export interface ArmorTextures {
  panelNormal: THREE.Texture;
  panelRough: THREE.Texture;
  plateNormal: THREE.Texture;
  plateRough: THREE.Texture;
  meshNormal: THREE.Texture;
  pulse: THREE.Texture;
}

/** Deterministic random so the suit looks the same every time. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function canvas(size: number) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  return [c, c.getContext('2d', { willReadFrequently: true })!] as const;
}

/** Height map (grey = flat, dark = groove, light = raised) -> tangent-space normal map. */
function heightToNormal(src: HTMLCanvasElement, strength: number): THREE.Texture {
  const s = src.width;
  const h = src.getContext('2d')!.getImageData(0, 0, s, s).data;
  const [out, g] = canvas(s);
  const img = g.createImageData(s, s);
  const H = (x: number, y: number) => h[(((y + s) % s) * s + ((x + s) % s)) * 4] / 255;
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const dx = (H(x - 1, y) - H(x + 1, y)) * strength;
      const dy = (H(x, y + 1) - H(x, y - 1)) * strength; // canvas y runs down, texture v runs up
      const len = Math.hypot(dx, dy, 1);
      const i = (y * s + x) * 4;
      img.data[i] = ((dx / len) * 0.5 + 0.5) * 255;
      img.data[i + 1] = ((dy / len) * 0.5 + 0.5) * 255;
      img.data[i + 2] = ((1 / len) * 0.5 + 0.5) * 255;
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return finish(out, false);
}

function finish(c: HTMLCanvasElement, srgb: boolean) {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Split a rectangle into smaller panels, like armor plating. */
function panels(rand: () => number, x: number, y: number, w: number, h: number, minSize: number, out: number[][]) {
  if ((w < minSize * 2 && h < minSize * 2) || (rand() < 0.18 && w < minSize * 4)) {
    out.push([x, y, w, h]);
    return;
  }
  if (w > h ? w >= minSize * 2 : h < minSize * 2) {
    const cut = Math.round(w * (0.3 + rand() * 0.4));
    panels(rand, x, y, cut, h, minSize, out);
    panels(rand, x + cut, y, w - cut, h, minSize, out);
  } else {
    const cut = Math.round(h * (0.3 + rand() * 0.4));
    panels(rand, x, y, w, cut, minSize, out);
    panels(rand, x, y + cut, w, h - cut, minSize, out);
  }
}

function paintPanels(size: number, minPanel: number, seed: number) {
  const rand = rng(seed);
  const [height, hg] = canvas(size);
  const [rough, rg] = canvas(size);
  hg.fillStyle = 'rgb(128,128,128)';
  hg.fillRect(0, 0, size, size);
  // roughness: mid value with fine brushed streaks (the material's roughness is multiplied by this)
  rg.fillStyle = 'rgb(205,205,205)';
  rg.fillRect(0, 0, size, size);
  for (let i = 0; i < size * 3; i++) {
    const v = 175 + rand() * 70;
    rg.strokeStyle = `rgba(${v},${v},${v},0.25)`;
    rg.lineWidth = 1;
    const y = rand() * size;
    const x = rand() * size;
    rg.beginPath();
    rg.moveTo(x, y);
    rg.lineTo(x + 20 + rand() * 80, y + (rand() - 0.5) * 2);
    rg.stroke();
  }

  const list: number[][] = [];
  panels(rand, 0, 0, size, size, minPanel, list);
  for (const [x, y, w, h] of list) {
    // each panel sits at a slightly different height, which reads as layered plates
    const lift = 120 + rand() * 22;
    hg.fillStyle = `rgb(${lift},${lift},${lift})`;
    hg.fillRect(x + 2, y + 2, w - 4, h - 4);
    // engraved seam around it
    hg.strokeStyle = 'rgb(35,35,35)';
    hg.lineWidth = 2.5;
    hg.strokeRect(x + 1, y + 1, w - 2, h - 2);
    rg.strokeStyle = 'rgb(255,255,255)'; // grime in the seams = rougher
    rg.lineWidth = 3;
    rg.strokeRect(x + 1, y + 1, w - 2, h - 2);
  }
  return { height, rough };
}

/** Hexagonal weave for the flexible undersuit. */
function paintMesh(size: number) {
  const [c, g] = canvas(size);
  g.fillStyle = 'rgb(140,140,140)';
  g.fillRect(0, 0, size, size);
  g.strokeStyle = 'rgb(60,60,60)';
  g.lineWidth = 2;
  const r = size / 24;
  const w = Math.sqrt(3) * r;
  for (let row = -1; row < size / (1.5 * r) + 1; row++) {
    for (let col = -1; col < size / w + 1; col++) {
      const cx = col * w + (row % 2 ? w / 2 : 0);
      const cy = row * 1.5 * r;
      g.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = Math.PI / 6 + (i * Math.PI) / 3;
        g.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
      }
      g.closePath();
      g.stroke();
    }
  }
  return c;
}

/** Bright band on a dim strip; scrolled along light strips to show energy flowing. */
function paintPulse() {
  const [c, g] = canvas(128);
  const grad = g.createLinearGradient(0, 0, 0, 128);
  grad.addColorStop(0, 'rgb(90,90,90)');
  grad.addColorStop(0.42, 'rgb(110,110,110)');
  grad.addColorStop(0.5, 'rgb(255,255,255)');
  grad.addColorStop(0.58, 'rgb(110,110,110)');
  grad.addColorStop(1, 'rgb(90,90,90)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  return finish(c, true);
}

let cached: ArmorTextures | null | undefined;

/** Returns null where there is no DOM (headless tests). */
export function makeArmorTextures(): ArmorTextures | null {
  if (cached !== undefined) return cached;
  if (typeof document === 'undefined') return (cached = null);
  // few, big panels: slots and fasteners are real geometry (Detail in HeroModel.ts)
  const red = paintPanels(512, 120, 7);
  const gold = paintPanels(512, 110, 21);
  return (cached = {
    panelNormal: heightToNormal(red.height, 6),
    panelRough: finish(red.rough, false),
    plateNormal: heightToNormal(gold.height, 4),
    plateRough: finish(gold.rough, false),
    meshNormal: heightToNormal(paintMesh(256), 5),
    pulse: paintPulse(),
  });
}
