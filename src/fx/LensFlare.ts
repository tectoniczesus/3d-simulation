import * as THREE from 'three';

/**
 * Camera lens effects for a bright light, drawn as a 2D overlay on top of the 3D view:
 * - veiling glare: light scattered inside the lens lifts the whole frame (lower
 *   contrast) with a bloom around the sun, and lights up smudges of lens dirt
 * - starburst: diffraction spikes from the aperture blades, turning as the camera moves
 * - anamorphic streak: a long, thin blue line through the sun, as with widescreen lenses
 * - ghosts: reflections between lens elements (aperture hexagons, discs, rainbow rings)
 *   mirrored through the centre of the frame; each lags camera moves a little
 *
 * Coordinates: x from -aspect to +aspect, y from -1 to 1 (screen height = 2 units).
 */

// ------------------------------------------------------------------ canvas textures
export function canvasTexture(size: number, draw: (g: CanvasRenderingContext2D, s: number) => void, w = size) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = size;
  draw(c.getContext('2d')!, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function radial(stops: [number, string][]) {
  return (g: CanvasRenderingContext2D, s: number) => {
    const grad = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    for (const [o, c] of stops) grad.addColorStop(o, c);
    g.fillStyle = grad;
    g.fillRect(0, 0, s, s);
  };
}

/** Thin diffraction spikes (no core; the glow supplies that). */
function spikes(count: number, long: number, short: number) {
  return (g: CanvasRenderingContext2D, s: number) => {
    g.translate(s / 2, s / 2);
    g.globalCompositeOperation = 'lighter';
    for (let i = 0; i < count; i++) {
      g.rotate((Math.PI * 2) / count);
      const len = s * (i % 2 ? short : long) * (0.85 + ((i * 37) % 10) / 50);
      const grad = g.createLinearGradient(0, 0, len, 0);
      grad.addColorStop(0, 'rgba(255,250,240,0.9)');
      grad.addColorStop(0.25, 'rgba(255,245,225,0.35)');
      grad.addColorStop(1, 'rgba(255,240,220,0)');
      g.fillStyle = grad;
      g.beginPath();
      g.moveTo(0, -s * 0.004);
      g.lineTo(len, 0);
      g.lineTo(0, s * 0.004);
      g.fill();
    }
  };
}

function hexagon(fill: number, edge: number) {
  return (g: CanvasRenderingContext2D, s: number) => {
    g.translate(s / 2, s / 2);
    g.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
      g.lineTo(Math.cos(a) * s * 0.46, Math.sin(a) * s * 0.46);
    }
    g.closePath();
    const grad = g.createRadialGradient(0, 0, 0, 0, 0, s * 0.46);
    grad.addColorStop(0, `rgba(255,255,255,${fill})`);
    grad.addColorStop(0.8, `rgba(255,255,255,${fill * 1.6})`);
    grad.addColorStop(1, `rgba(255,255,255,${edge})`);
    g.fillStyle = grad;
    g.fill();
  };
}

/** Ring with a red/green/blue split edge, like chromatic aberration in a lens reflection. */
function rainbowRing(g: CanvasRenderingContext2D, s: number) {
  g.globalCompositeOperation = 'lighter';
  const bands: [number, string][] = [
    [0.4, '255,60,40'],
    [0.425, '60,255,80'],
    [0.45, '70,110,255'],
  ];
  for (const [r, rgb] of bands) {
    const grad = g.createRadialGradient(s / 2, s / 2, s * (r - 0.05), s / 2, s / 2, s * (r + 0.03));
    grad.addColorStop(0, `rgba(${rgb},0)`);
    grad.addColorStop(0.6, `rgba(${rgb},0.45)`);
    grad.addColorStop(1, `rgba(${rgb},0)`);
    g.fillStyle = grad;
    g.fillRect(0, 0, s, s);
  }
}

/** Horizontal streak: bright thin core, soft falloff to the ends. */
function streak(g: CanvasRenderingContext2D, h: number) {
  const w = h * 16;
  for (let y = 0; y < h; y++) {
    const v = Math.exp(-Math.pow(((y + 0.5) / h - 0.5) * 7, 2));
    const grad = g.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, 'rgba(255,255,255,0)');
    grad.addColorStop(0.35, `rgba(255,255,255,${0.25 * v})`);
    grad.addColorStop(0.5, `rgba(255,255,255,${v})`);
    grad.addColorStop(0.65, `rgba(255,255,255,${0.25 * v})`);
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, y, w, 1);
  }
}

/** Faint smudges, specks and wipe marks on the front lens; only visible in glare. */
function lensDirt(g: CanvasRenderingContext2D, s: number) {
  let seed = 9;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  g.fillStyle = '#000';
  g.fillRect(0, 0, s, s);
  g.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 90; i++) {
    const x = rand() * s;
    const y = rand() * s;
    const r = 4 + Math.pow(rand(), 2) * 50;
    const a = 0.04 + rand() * 0.14;
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `rgba(255,255,255,${a})`);
    grad.addColorStop(0.7, `rgba(255,255,255,${a * 0.6})`);
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }
  // a few wipe marks
  g.lineCap = 'round';
  for (let i = 0; i < 8; i++) {
    g.strokeStyle = `rgba(255,255,255,${0.03 + rand() * 0.04})`;
    g.lineWidth = 6 + rand() * 18;
    const x = rand() * s;
    const y = rand() * s;
    g.beginPath();
    g.moveTo(x, y);
    g.quadraticCurveTo(x + (rand() - 0.5) * 300, y + (rand() - 0.5) * 120, x + (rand() - 0.5) * 400, y + (rand() - 0.5) * 200);
    g.stroke();
  }
}

// ------------------------------------------------------------------ overlay
function additive(map: THREE.Texture | null, color: number) {
  return new THREE.MeshBasicMaterial({
    map,
    color,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
}

interface Ghost {
  mesh: THREE.Mesh;
  /** position along the line from the sun (0) through the frame centre (1) and beyond */
  t: number;
  size: number;
  strength: number;
  /** how fast it catches up with camera moves (lower = more trailing) */
  follow: number;
  pos: THREE.Vector2;
}

export class LensFlare {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 10);
  private quad = new THREE.PlaneGeometry(1, 1);
  private glare: THREE.Mesh;
  private glareMat: THREE.ShaderMaterial;
  private glow: THREE.Mesh;
  private stars: THREE.Mesh[] = [];
  private streaks: THREE.Mesh[] = [];
  private halo: THREE.Mesh;
  private ghosts: Ghost[] = [];
  private time = 0;
  private lastYaw = 0;
  private lastPitch = 0;
  private spin = 0;
  private sun = new THREE.Vector2();
  /** overall strength this frame (0 = nothing to draw) */
  intensity = 0;

  constructor() {
    const glowTex = canvasTexture(128, radial([
      [0, 'rgba(255,255,255,1)'],
      [0.15, 'rgba(255,255,255,0.55)'],
      [0.5, 'rgba(255,255,255,0.1)'],
      [1, 'rgba(255,255,255,0)'],
    ]));
    const softTex = canvasTexture(128, radial([
      [0, 'rgba(255,255,255,0.5)'],
      [0.6, 'rgba(255,255,255,0.25)'],
      [0.85, 'rgba(255,255,255,0.08)'],
      [1, 'rgba(255,255,255,0)'],
    ]));
    const hexTex = canvasTexture(128, hexagon(0.12, 0.5));
    const hexSolid = canvasTexture(128, hexagon(0.3, 0.45));
    const ringTex = canvasTexture(256, rainbowRing);
    const starA = canvasTexture(512, spikes(12, 0.5, 0.3));
    const starB = canvasTexture(512, spikes(18, 0.36, 0.22));
    const streakTex = canvasTexture(32, streak, 512);
    const dirtTex = canvasTexture(512, lensDirt);

    // veiling glare (full screen): uniform haze + bloom around the sun + lit-up lens dirt
    this.glareMat = new THREE.ShaderMaterial({
      uniforms: {
        sunPos: { value: new THREE.Vector2() },
        aspect: { value: 1 },
        intensity: { value: 0 },
        dirt: { value: dirtTex },
        color: { value: new THREE.Color(0xfff0d8) },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = vec4(position.xy * 2.0, 0.0, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform vec2 sunPos;
        uniform float aspect;
        uniform float intensity;
        uniform sampler2D dirt;
        uniform vec3 color;
        varying vec2 vUv;
        void main() {
          vec2 p = vec2((vUv.x * 2.0 - 1.0) * aspect, vUv.y * 2.0 - 1.0);
          float d = length(p - sunPos);
          float bloom = exp(-d * d * 3.0) * 0.8 + 0.25 / (1.0 + d * d * 5.0);
          float lift = 0.14;
          float dirtAmt = texture2D(dirt, vUv * vec2(aspect, 1.0) * 0.6).r;
          float g = intensity * (lift + bloom + dirtAmt * (0.6 + bloom * 3.0));
          gl_FragColor = vec4(color * g, 1.0);
        }`,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.glare = new THREE.Mesh(this.quad, this.glareMat);
    this.glare.frustumCulled = false;
    this.glare.renderOrder = 0;
    this.scene.add(this.glare);

    const add = (mat: THREE.Material, order: number) => {
      const m = new THREE.Mesh(this.quad, mat);
      m.renderOrder = order;
      m.frustumCulled = false;
      this.scene.add(m);
      return m;
    };

    // ghosts, mirrored through the frame centre (t = 1) and beyond
    const ghostDefs: [THREE.Texture, number, number, number, number, number][] = [
      // texture, t, size, color, strength, follow
      [hexTex, 0.28, 0.09, 0x7fd0ff, 0.5, 14],
      [softTex, 0.45, 0.05, 0xffc070, 0.6, 18],
      [hexSolid, 0.62, 0.16, 0x86ff9a, 0.32, 9],
      [hexTex, 0.82, 0.24, 0xa28cff, 0.35, 7],
      [softTex, 1.08, 0.07, 0xff8a60, 0.55, 16],
      [ringTex, 1.3, 0.62, 0xffffff, 0.45, 5],
      [hexTex, 1.5, 0.13, 0x5fe0ff, 0.45, 11],
      [hexSolid, 1.72, 0.32, 0xffd28a, 0.22, 6],
      [softTex, 1.95, 0.42, 0x6f9bff, 0.25, 4],
      [hexTex, 2.25, 0.18, 0xd08cff, 0.3, 8],
    ];
    for (const [tex, t, size, color, strength, follow] of ghostDefs) {
      this.ghosts.push({ mesh: add(additive(tex, color), 2), t, size, strength, follow, pos: new THREE.Vector2() });
    }

    // halo ring around the sun
    this.halo = add(additive(ringTex, 0xfff0e0), 3);
    // the sun's own glow
    this.glow = add(additive(glowTex, 0xfff4e0), 4);
    // starburst: two layers turning against each other for a sparkle
    this.stars.push(add(additive(starA, 0xfff6ea), 5), add(additive(starB, 0xffe8d0), 5));
    // anamorphic streaks: a sharp blue line and a wider, fainter haze line
    this.streaks.push(add(additive(streakTex, 0x5fa8ff), 6), add(additive(streakTex, 0x3a6dff), 6));
  }

  /**
   * sunNdc: sun position in normalized device coordinates (x, y in -1..1; z > 1 means behind).
   * visibility: 0..1 how much of the sun isn't blocked. facing: dot(view direction, sun direction).
   */
  update(dt: number, camera: THREE.PerspectiveCamera, sunNdc: THREE.Vector3, visibility: number, facing: number, yaw: number, pitch: number) {
    this.time += dt;
    const aspect = camera.aspect;
    this.camera.left = -aspect;
    this.camera.right = aspect;
    this.camera.updateProjectionMatrix();

    const inFront = sunNdc.z < 1 && facing > 0;
    const sx = sunNdc.x * aspect;
    const sy = sunNdc.y;
    // fade as the sun leaves the frame (it still glows in from just outside)
    const off = Math.max(0, Math.max(Math.abs(sunNdc.x), Math.abs(sunNdc.y)) - 1);
    const onScreen = inFront ? Math.max(0, 1 - off * 1.6) : 0;
    const I = (this.intensity = visibility * onScreen);
    this.sun.set(sx, sy);

    // veiling glare grows steeply as you look right into it
    const veil = visibility * Math.pow(Math.max(0, facing), 18);
    this.glareMat.uniforms.sunPos.value.copy(this.sun);
    this.glareMat.uniforms.aspect.value = aspect;
    this.glareMat.uniforms.intensity.value = veil * 0.55;
    this.glare.visible = veil > 0.002;

    const visible = I > 0.002;
    this.glow.visible = this.halo.visible = visible;
    for (const m of [...this.stars, ...this.streaks]) m.visible = visible;
    for (const g of this.ghosts) g.mesh.visible = visible;
    if (!visible) {
      for (const g of this.ghosts) g.pos.set(sx + (0 - sx) * g.t, sy + (0 - sy) * g.t);
      return;
    }
    const centered = 1 - Math.min(1, Math.hypot(sunNdc.x, sunNdc.y) / 1.4); // 1 = sun mid-frame
    const flick = 0.94 + Math.sin(this.time * 21) * 0.03 + Math.random() * 0.03;

    const place = (m: THREE.Mesh, x: number, y: number, w: number, h: number, opacity: number, rot = 0) => {
      m.position.set(x, y, -1);
      m.scale.set(w, h, 1);
      m.rotation.z = rot;
      (m.material as THREE.MeshBasicMaterial).opacity = Math.min(1, opacity);
    };
    place(this.glow, sx, sy, 0.55, 0.55, I * flick);
    place(this.halo, sx, sy, 1.1 + centered * 0.3, 1.1 + centered * 0.3, I * 0.18);

    // starburst turns with camera motion (and creeps slowly on its own)
    let dYaw = yaw - this.lastYaw;
    if (dYaw > Math.PI) dYaw -= Math.PI * 2;
    if (dYaw < -Math.PI) dYaw += Math.PI * 2;
    this.spin += dYaw * 0.8 + (pitch - this.lastPitch) * 0.5 + dt * 0.03;
    this.lastYaw = yaw;
    this.lastPitch = pitch;
    const starSize = 0.9 + centered * 0.5;
    place(this.stars[0], sx, sy, starSize, starSize, I * 0.85 * flick, this.spin);
    place(this.stars[1], sx, sy, starSize * 0.8, starSize * 0.8, I * 0.55 * flick, -this.spin * 1.4 + 0.2);

    // anamorphic streak spans the frame, stronger when the sun is in view
    const sw = aspect * (2.6 + centered * 1.6);
    place(this.streaks[0], sx, sy, sw, 0.035 + centered * 0.015, I * 0.9 * flick);
    place(this.streaks[1], sx, sy, sw * 1.3, 0.16, I * 0.28);

    // ghosts: on the line from the sun through the centre, each easing toward its spot
    for (const g of this.ghosts) {
      const tx = sx + (0 - sx) * g.t;
      const ty = sy + (0 - sy) * g.t;
      const k = 1 - Math.exp(-g.follow * dt);
      g.pos.x += (tx - g.pos.x) * k;
      g.pos.y += (ty - g.pos.y) * k;
      const sz = g.size * (0.85 + centered * 0.4);
      // ghosts are brightest when the sun is off-centre (longer reflection paths) but on screen
      place(g.mesh, g.pos.x, g.pos.y, sz, sz, I * g.strength * (0.5 + (1 - centered) * 0.7));
    }
  }

  render(renderer: THREE.WebGLRenderer) {
    if (this.intensity < 0.002 && !this.glare.visible) return;
    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.render(this.scene, this.camera);
    renderer.autoClear = autoClear;
  }
}
