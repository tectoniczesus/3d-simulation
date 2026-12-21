import * as THREE from 'three';
import type { World } from '../world/Collision';
import type { Player } from './Player';
import type { PlayerVisual } from './PlayerVisual';
import { DAMAGE, DAMAGE_TIME } from './HeroModel';
import { damageTaken } from './Loadout';

export const ZONE_NAMES = ['Torso', 'Helmet', 'Left arm', 'Right arm', 'Left leg', 'Right leg', 'Pack'];
const ZONES = 7;

const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _n = new THREE.Vector3();
const _s = new THREE.Vector3();

interface Piece {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  axis: THREE.Vector3;
  spin: number;
  r: number;
  life: number;
}

/**
 * Layered suit damage. Every hit lands on the parts of the body that led into it (a
 * head-first crash takes the helmet and arms, a hard landing the legs) and builds up in
 * layers, each visible on the armor:
 *   0.02+ scuffs and scratches through the paint
 *   0.25+ scorched, sooty patches
 *   0.50+ dents; sparks from the joints; damaged thrusters start to sputter and smoke
 *   0.72+ cracks glowing with heat; suit lights stutter (torso/helmet)
 *   0.80+ armor plates break off and tumble away
 * The suit repairs itself slowly, and quickly while you stand still on the ground.
 */
export class SuitDamage {
  readonly zones = new Array(ZONES).fill(0);
  /** set by the last update: what the HUD should say */
  repairing = false;
  private brokenLive: THREE.Mesh[][] = [];
  private brokenRag: THREE.Mesh[][] = [];
  private pieces: Piece[] = [];
  private time = 0;
  private hitCooldown = 0;

  /** effects hooks (wired to particle systems in main) */
  onSpark: (at: THREE.Vector3, count: number) => void = () => {};
  onSmoke: (at: THREE.Vector3, vel: THREE.Vector3) => void = () => {};
  onBreak: (at: THREE.Vector3) => void = () => {};

  constructor(
    private scene: THREE.Scene,
    private world: World,
    private visual: PlayerVisual,
  ) {
    for (let i = 0; i < ZONES; i++) {
      this.brokenLive.push([]);
      this.brokenRag.push([]);
    }
  }

  /** overall suit integrity, 0..1 */
  get integrity() {
    let sum = 0;
    for (let i = 0; i < 6; i++) sum += this.zones[i];
    return 1 - sum / 6;
  }

  /**
   * A hit at `speed` (m/s), moving with `vel` (world) into whatever was hit. The body
   * parts facing that way take most of it.
   */
  hit(vel: THREE.Vector3, speed: number, player: Player) {
    const amount = (Math.max(0, speed - 9) / 70) * damageTaken;
    if (amount <= 0.002) return;
    // the direction of the hit, in the body's own frame (+Y head, +Z chest, +X right)
    player.bodyRotation(_q);
    _v.copy(vel).normalize().applyQuaternion(_q.invert());
    const x = _v.x;
    const y = _v.y;
    const z = _v.z;
    const w = [
      0.45 + Math.abs(z) * 0.7, // torso
      Math.max(0, y) * 1.1 + Math.max(0, z) * 0.2, // head
      Math.max(0, -x) + Math.max(0, y) * 0.5 + 0.12, // left arm
      Math.max(0, x) + Math.max(0, y) * 0.5 + 0.12, // right arm
      Math.max(0, -y) * 1.1 + Math.max(0, -x) * 0.45 + 0.08, // left leg
      Math.max(0, -y) * 1.1 + Math.max(0, x) * 0.45 + 0.08, // right leg
      Math.max(0, -z) * 1.2 + 0.05, // pack (on the back)
    ];
    const top = Math.max(...w);
    for (let i = 0; i < ZONES; i++) {
      const add = amount * (w[i] / top) * (0.8 + Math.random() * 0.4);
      this.zones[i] = Math.min(1, this.zones[i] + add);
    }
    // a burst of sparks off the hardest-hit part
    if (amount > 0.05 && this.hitCooldown <= 0) {
      this.hitCooldown = 0.15;
      const zi = w.indexOf(top);
      this.visual.zoneRoots[zi]?.getWorldPosition(_s);
      this.onSpark(_s, Math.min(40, Math.round(amount * 60)));
    }
    this.breakPlates();
  }

  /** the suit is good as new (respawn) */
  repairAll() {
    this.zones.fill(0);
    this.restorePlates(1);
  }

  /** Plates come off past 0.8 damage: up to 4 per zone. */
  private breakPlates() {
    const rag = this.visual.ragdollShown;
    for (let z = 0; z < ZONES; z++) {
      const d = this.zones[z];
      const want = d >= 0.8 ? Math.min(4, 1 + Math.floor((d - 0.8) / 0.067)) : 0;
      for (const [list, broken, shown] of [
        [this.visual.zonePlates[z], this.brokenLive[z], !rag],
        [this.visual.ragZonePlates[z], this.brokenRag[z], rag],
      ] as [THREE.Mesh[], THREE.Mesh[], boolean][]) {
        while (broken.length < Math.min(want, list.length)) {
          const intact = list.filter((m) => m.visible);
          if (!intact.length) break;
          const m = intact[Math.floor(Math.random() * intact.length)];
          m.visible = false;
          broken.push(m);
          // the visible body sheds a real piece
          if (shown && m.parent && this.pieces.length < 24) this.spawnPiece(m);
        }
      }
    }
  }

  private restorePlates(below: number) {
    for (let z = 0; z < ZONES; z++) {
      if (this.zones[z] >= below) continue;
      for (const m of this.brokenLive[z]) m.visible = true;
      for (const m of this.brokenRag[z]) m.visible = true;
      this.brokenLive[z].length = 0;
      this.brokenRag[z].length = 0;
    }
  }

  private spawnPiece(src: THREE.Mesh) {
    src.updateWorldMatrix(true, false);
    const mesh = new THREE.Mesh(src.geometry, src.material);
    src.matrixWorld.decompose(mesh.position, mesh.quaternion, mesh.scale);
    mesh.castShadow = true;
    this.scene.add(mesh);
    const bs = src.geometry.boundingSphere!;
    // the geometry's center may be well off the mesh origin: pivot about it
    _v.copy(bs.center).applyQuaternion(mesh.quaternion);
    const vel = new THREE.Vector3((Math.random() - 0.5) * 7, 3 + Math.random() * 4, (Math.random() - 0.5) * 7);
    this.pieces.push({
      mesh,
      vel,
      axis: new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize(),
      spin: (Math.random() - 0.5) * 24,
      r: Math.max(0.04, bs.radius * 0.5),
      life: 9,
    });
    mesh.getWorldPosition(_s);
    this.onBreak(_s);
  }

  update(dt: number, player: Player) {
    this.time += dt;
    DAMAGE_TIME.value = this.time;
    this.hitCooldown -= dt;

    // self-repair: slow in the air, fast standing still on the ground
    const still = (player.state === 'grounded' || player.state === 'hover') && player.speed < 1.5;
    this.repairing = still && this.zones.some((z) => z > 0.01);
    const rate = player.state === 'ragdoll' ? 0 : still ? 0.09 : 0.008;
    for (let i = 0; i < ZONES; i++) this.zones[i] = Math.max(0, this.zones[i] - rate * dt);
    this.restorePlates(0.55);
    for (let i = 0; i < ZONES; i++) DAMAGE.value[i] = this.zones[i];

    // sparks from badly damaged joints
    for (let i = 0; i < ZONES; i++) {
      const d = this.zones[i];
      if (d < 0.5 || !this.visual.zoneRoots[i]?.visible) continue;
      if (Math.random() < (d - 0.45) * 4 * dt * 3) {
        this.visual.zoneRoots[i].getWorldPosition(_s);
        _s.x += (Math.random() - 0.5) * 0.2;
        _s.y += (Math.random() - 0.5) * 0.2;
        _s.z += (Math.random() - 0.5) * 0.2;
        this.onSpark(_s, 3 + Math.floor(Math.random() * 6));
      }
    }

    // suit lights stutter when the core systems (torso, helmet) are hurt
    const core = Math.max(this.zones[0], this.zones[1]);
    this.visual.lightFlicker = core > 0.6 && Math.random() < (core - 0.55) * 0.5 ? 0.15 + Math.random() * 0.4 : 1;

    // thrusters: hands hang off the arms, boots off the legs, the pack is its own zone
    let sum = 0;
    let n = 0;
    this.visual.nozzles.forEach((noz, i) => {
      const zone = noz.hand === -1 ? 2 : noz.hand === 1 ? 3 : noz.hand === 2 ? 6 : noz === this.visual.nozzles.find((m) => m.hand === 0) ? 4 : 5;
      const hp = 1 - Math.max(0, this.zones[zone] - 0.35) * 1.35;
      this.visual.nozzleHealth[i] = hp;
      if (noz.hand !== 2) {
        sum += hp;
        n++;
      }
      // a damaged thruster trails smoke
      if (noz.active && hp < 0.75 && Math.random() < (0.8 - hp) * 0.8) {
        noz.anchor.getWorldPosition(_s);
        _n.set(0, -1, 0).applyQuaternion(noz.anchor.getWorldQuaternion(_q)).multiplyScalar(4).addScaledVector(player.vel, 0.5);
        this.onSmoke(_s, _n);
      }
    });
    player.power = 0.5 + 0.5 * (n ? sum / n : 1);

    // pieces of armor tumbling away
    for (let i = this.pieces.length - 1; i >= 0; i--) {
      const p = this.pieces[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.scene.remove(p.mesh);
        this.pieces.splice(i, 1);
        continue;
      }
      p.vel.y -= 30 * dt;
      p.mesh.position.addScaledVector(p.vel, dt);
      if (this.world.resolveSphere(p.mesh.position, p.r, _n)) {
        const vn = p.vel.dot(_n);
        if (vn < 0) p.vel.addScaledVector(_n, -vn * 1.3);
        p.vel.multiplyScalar(0.6);
        p.spin *= 0.6;
      }
      p.mesh.quaternion.premultiply(_q.setFromAxisAngle(p.axis, p.spin * dt));
      if (p.life < 1) p.mesh.scale.multiplyScalar(1 - dt * 2);
    }
  }
}
