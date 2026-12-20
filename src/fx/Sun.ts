import * as THREE from 'three';
import { CSM } from 'three/examples/jsm/csm/CSM.js';
import { Lensflare, LensflareElement } from 'three/examples/jsm/objects/Lensflare.js';
import { CONFIG } from '../config';
import { makeRayHit, type World } from '../world/Collision';

/** Direction toward the sun. */
/** Direction toward the sun: ~32 degrees up, low enough for long shadows and to catch it in view while flying. */
export const SUN_DIR = new THREE.Vector3(-0.6, 0.45, 0.4).normalize();
const SUN_COLOR = 0xfff1dc;
const SUN_INTENSITY = 2.2;
const SUN_DISTANCE = 3000; // inside the camera's far plane so depth tests (occlusion) work

function canvasTexture(size: number, draw: (g: CanvasRenderingContext2D, s: number) => void) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  draw(c.getContext('2d')!, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function radial(stops: [number, string][]) {
  return (g: CanvasRenderingContext2D, s: number) => {
    const grad = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    for (const [o, c] of stops) grad.addColorStop(o, c);
    g.fillStyle = grad;
    g.fillRect(0, 0, s, s);
  };
}

/** Bright core with long thin rays (the "star" you see looking at the sun). */
function starburst(g: CanvasRenderingContext2D, s: number) {
  radial([
    [0, 'rgba(255,255,255,1)'],
    [0.08, 'rgba(255,250,235,0.95)'],
    [0.25, 'rgba(255,225,170,0.25)'],
    [1, 'rgba(255,200,140,0)'],
  ])(g, s);
  g.translate(s / 2, s / 2);
  g.globalCompositeOperation = 'lighter';
  const rays = 14;
  for (let i = 0; i < rays; i++) {
    g.rotate((Math.PI * 2) / rays + (i % 2) * 0.07);
    const len = s * (i % 2 ? 0.32 : 0.48);
    const grad = g.createLinearGradient(0, 0, len, 0);
    grad.addColorStop(0, 'rgba(255,245,225,0.55)');
    grad.addColorStop(1, 'rgba(255,245,225,0)');
    g.fillStyle = grad;
    g.beginPath();
    g.moveTo(0, -s * 0.006);
    g.lineTo(len, 0);
    g.lineTo(0, s * 0.006);
    g.fill();
  }
}

/** Soft ring (lens reflection). */
function ring(g: CanvasRenderingContext2D, s: number) {
  radial([
    [0, 'rgba(255,255,255,0)'],
    [0.62, 'rgba(255,255,255,0)'],
    [0.8, 'rgba(255,255,255,0.35)'],
    [0.9, 'rgba(255,255,255,0.12)'],
    [1, 'rgba(255,255,255,0)'],
  ])(g, s);
}

/** Hexagonal aperture ghost. */
function hexagon(g: CanvasRenderingContext2D, s: number) {
  g.translate(s / 2, s / 2);
  g.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    g.lineTo(Math.cos(a) * s * 0.46, Math.sin(a) * s * 0.46);
  }
  g.closePath();
  const grad = g.createRadialGradient(0, 0, 0, 0, 0, s * 0.46);
  grad.addColorStop(0, 'rgba(255,255,255,0.12)');
  grad.addColorStop(0.85, 'rgba(255,255,255,0.3)');
  grad.addColorStop(1, 'rgba(255,255,255,0.45)');
  g.fillStyle = grad;
  g.fill();
}

/**
 * The sun: cascaded shadow maps (sharp shadows near you, building shadows all the
 * way to the horizon), a sun disc in the sky, an animated lens flare whose ghosts
 * slide across the screen as you turn, and a full-screen glare when you look into
 * it, blocked by buildings in the way.
 */
export class Sun {
  private csm: CSM | null = null;
  private light: THREE.DirectionalLight | null = null;
  private anchor = new THREE.Object3D();
  private flare: { el: LensflareElement; base: number; pulse: number; phase: number }[] = [];
  private glare: HTMLDivElement | null = null;
  private visibility = 0; // 0 = sun hidden behind a building, 1 = in clear view
  private time = 0;
  private lastFov = 0;
  private hit = makeRayHit();

  constructor(
    scene: THREE.Scene,
    private camera: THREE.PerspectiveCamera,
    private world: World,
    app: HTMLElement | null,
  ) {
    const hasDom = typeof document !== 'undefined';
    const G = CONFIG.graphics;
    if (G.cascadedShadows) {
      this.csm = new CSM({
        camera,
        parent: scene,
        cascades: G.shadowCascades,
        maxFar: G.shadowDistance,
        mode: 'practical',
        shadowMapSize: G.shadowMapSize,
        lightDirection: SUN_DIR.clone().negate(),
        lightIntensity: SUN_INTENSITY,
        lightNear: 1,
        lightFar: 5000,
        lightMargin: 400, // keeps you (high above the city) inside every cascade's depth range
        shadowBias: -0.0002,
      });
      this.csm.fade = true; // blend between cascades instead of a visible seam
      this.csm.lights.forEach((l, i) => {
        l.color.set(SUN_COLOR);
        l.shadow.normalBias = 0.03 * (i + 1) * (i + 1); // farther cascades have bigger texels
      });
    } else {
      // fallback: one shadow map that follows you
      const sun = (this.light = new THREE.DirectionalLight(SUN_COLOR, SUN_INTENSITY));
      sun.castShadow = true;
      sun.shadow.mapSize.set(2048, 2048);
      const sc = sun.shadow.camera;
      sc.left = sc.bottom = -90;
      sc.right = sc.top = 90;
      sc.near = 1;
      sc.far = 600;
      sun.shadow.bias = -0.0005;
      sun.shadow.normalBias = 0.05;
      scene.add(sun, sun.target);
    }

    // sun disc + flare, both riding on an anchor kept at a fixed distance from the camera
    scene.add(this.anchor);
    if (!hasDom || !app) return; // headless tests: shadows only
    const disc = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: canvasTexture(128, radial([
          [0, 'rgba(255,255,250,1)'],
          [0.3, 'rgba(255,248,225,1)'],
          [0.42, 'rgba(255,230,180,0.35)'],
          [1, 'rgba(255,210,150,0)'],
        ])),
        fog: false,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    disc.scale.setScalar(260);
    this.anchor.add(disc);

    if (G.lensFlare) {
      const lf = new Lensflare();
      const add = (tex: THREE.Texture, size: number, dist: number, color: number, pulse = 0) => {
        const el = new LensflareElement(tex, size, dist, new THREE.Color(color));
        lf.addElement(el);
        this.flare.push({ el, base: size, pulse, phase: Math.random() * 10 });
      };
      const star = canvasTexture(512, starburst);
      const glow = canvasTexture(128, radial([
        [0, 'rgba(255,255,255,0.7)'],
        [0.4, 'rgba(255,255,255,0.18)'],
        [1, 'rgba(255,255,255,0)'],
      ]));
      const ringTex = canvasTexture(256, ring);
      const hex = canvasTexture(128, hexagon);
      add(star, 520, 0, 0xffffff, 0.06);
      add(glow, 900, 0, 0xffe2b0, 0.03);
      add(hex, 70, 0.25, 0x66c8ff);
      add(hex, 110, 0.42, 0x88ff99);
      add(glow, 60, 0.55, 0xffc070);
      add(hex, 160, 0.7, 0x9a8cff);
      add(ringTex, 340, 0.88, 0xffd6a0, 0.05);
      add(hex, 90, 1.0, 0x5fe0ff);
      add(glow, 220, 1.2, 0x7fa8ff);
      this.anchor.add(lf);
    }

    // screen glare when staring into the sun
    this.glare = document.createElement('div');
    this.glare.className = 'sun-glare';
    app.appendChild(this.glare);
  }

  /** Every material that should receive the cascaded shadows must be patched once. */
  setupMaterials(root: THREE.Object3D) {
    const csm = this.csm;
    if (!csm) return;
    const done = new Set<THREE.Material>();
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        if (done.has(m)) continue;
        done.add(m);
        if (m instanceof THREE.MeshStandardMaterial || m instanceof THREE.MeshPhongMaterial || m instanceof THREE.MeshLambertMaterial) {
          csm.setupMaterial(m);
        }
      }
    });
  }

  update(dt: number, focus: THREE.Vector3) {
    this.time += dt;
    if (this.csm) {
      // the cascades depend on the camera's field of view, which changes with speed
      if (Math.abs(this.camera.fov - this.lastFov) > 0.5) {
        this.csm.updateFrustums();
        this.lastFov = this.camera.fov;
      }
      this.csm.update();
    } else if (this.light) {
      this.light.target.position.copy(focus);
      this.light.position.copy(focus).addScaledVector(SUN_DIR, 300);
    }

    this.anchor.position.copy(this.camera.position).addScaledVector(SUN_DIR, SUN_DISTANCE);

    // is the sun blocked by a building? (fade rather than pop)
    const blocked = this.world.raycast(this.camera.position, SUN_DIR, 2000, this.hit) && this.hit.box >= 0;
    this.visibility += ((blocked ? 0 : 1) - this.visibility) * Math.min(1, dt * 8);

    // shimmer: the flare breathes a little, like heat haze in front of the lens
    for (const f of this.flare) {
      const w = 1 + Math.sin(this.time * 1.7 + f.phase) * f.pulse + Math.sin(this.time * 4.3 + f.phase * 2) * f.pulse * 0.5;
      f.el.size = f.base * w;
    }

    // glare: how directly you look at the sun
    if (this.glare) {
      const fwd = this.camera.getWorldDirection(_dir);
      const facing = Math.max(0, fwd.dot(SUN_DIR));
      const g = Math.pow(facing, 12) * this.visibility;
      this.glare.style.opacity = (g * 0.55).toFixed(3);
      // centre the glare on the sun's spot on screen
      _p.copy(this.anchor.position).project(this.camera);
      this.glare.style.setProperty('--x', `${((_p.x + 1) * 50).toFixed(1)}%`);
      this.glare.style.setProperty('--y', `${((1 - _p.y) * 50).toFixed(1)}%`);
    }
  }
}

const _dir = new THREE.Vector3();
const _p = new THREE.Vector3();
