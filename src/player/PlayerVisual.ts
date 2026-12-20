import * as THREE from 'three';
import { CONFIG } from '../config';
import { BODY_CENTER, type Player } from './Player';
import { J } from './Ragdoll';

const UP = new THREE.Vector3(0, 1, 0);
const AXIS_X = new THREE.Vector3(1, 0, 0);
const _v = new THREE.Vector3();
const _center = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _rollQ = new THREE.Quaternion();
const _inv = new THREE.Quaternion();
const _aimQ = new THREE.Quaternion();
const _local = new THREE.Vector3();
const DOWN_Y = new THREE.Vector3(0, -1, 0);

/** A spot that shoots thruster flame along its local -Y axis. */
export interface Nozzle {
  anchor: THREE.Object3D;
  flame: THREE.Group;
  /** -1 left hand, 1 right hand, 0 boot */
  hand: number;
  /** flame currently drawn (the shooting hand's thruster is off) */
  active: boolean;
}

/**
 * The armored hero, built from simple shapes, with procedural poses per state.
 * Local axes: +Y = head, +Z = chest/facing, +X = right.
 */
export class PlayerVisual {
  readonly root = new THREE.Group();
  readonly nozzles: Nozzle[] = [];
  private armL = new THREE.Group();
  private armR = new THREE.Group();
  private legL = new THREE.Group();
  private legR = new THREE.Group();
  private glowLight: THREE.PointLight;
  private runPhase = 0;
  private time = 0;
  private flameAmount = 0;
  /** extra flame right after ignition, decays quickly */
  private ignitionKick = 0;
  private chargeGlow: THREE.Mesh;
  private diamonds: THREE.Mesh[] = [];
  private shoulderL = new THREE.Vector3();

  // ragdoll version of the body (separate meshes placed between the ragdoll joints)
  private ragdollGroup = new THREE.Group();
  private ragTorso = new THREE.Group();
  private ragHead = new THREE.Group();
  private ragBones: { a: number; b: number; mesh: THREE.Object3D }[] = [];
  private wasRagdoll = false;

  constructor(scene: THREE.Scene) {
    const armor = new THREE.MeshStandardMaterial({ color: 0x4a5260, metalness: 0.85, roughness: 0.32 });
    const plate = new THREE.MeshStandardMaterial({ color: 0x9aa6b8, metalness: 0.9, roughness: 0.25 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x1c2028, metalness: 0.6, roughness: 0.5 });
    const glow = new THREE.MeshStandardMaterial({ color: 0x9ff4ff, emissive: 0x38e0ff, emissiveIntensity: 2.2 });

    const box = (w: number, h: number, d: number, mat: THREE.Material, x = 0, y = 0, z = 0) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      m.position.set(x, y, z);
      m.castShadow = true;
      return m;
    };

    // --- torso and head
    const torsoParts = () => {
      const g = new THREE.Group();
      g.add(box(0.5, 0.42, 0.3, armor, 0, 0.3, 0)); // chest
      g.add(box(0.42, 0.26, 0.06, plate, 0, 0.33, 0.16)); // chest plate
      const v1 = box(0.2, 0.035, 0.02, glow, -0.07, 0.3, 0.195);
      v1.rotation.z = -0.55;
      const v2 = box(0.2, 0.035, 0.02, glow, 0.07, 0.3, 0.195);
      v2.rotation.z = 0.55;
      g.add(v1, v2); // glowing V on the chest
      g.add(box(0.36, 0.22, 0.24, dark, 0, 0.0, 0)); // abdomen
      g.add(box(0.4, 0.1, 0.27, armor, 0, -0.1, 0)); // belt
      g.add(box(0.2, 0.14, 0.2, armor, -0.35, 0.47, 0), box(0.2, 0.14, 0.2, armor, 0.35, 0.47, 0)); // shoulders
      g.add(box(0.3, 0.22, 0.1, armor, 0, 0.32, -0.19)); // back pack
      return g;
    };
    const headParts = () => {
      const g = new THREE.Group();
      g.add(box(0.25, 0.28, 0.27, armor));
      g.add(box(0.2, 0.12, 0.04, plate, 0, -0.06, 0.135)); // jaw plate
      g.add(box(0.19, 0.035, 0.02, glow, 0, 0.03, 0.14)); // visor slit
      g.add(box(0.04, 0.1, 0.2, plate, 0, 0.15, -0.01)); // crest
      return g;
    };
    const torso = torsoParts();
    const head = headParts();
    head.position.y = 0.72;
    this.root.add(torso, head);

    // --- arms (hand thrusters in the palms) and legs (boot thrusters)
    const arm = (side: number, group: THREE.Group) => {
      group.position.set(side * 0.36, 0.45, 0);
      group.add(box(0.13, 0.3, 0.13, dark, 0, -0.17, 0)); // upper arm
      group.add(box(0.16, 0.3, 0.16, armor, 0, -0.48, 0)); // gauntlet
      group.add(box(0.12, 0.12, 0.12, plate, 0, -0.68, 0)); // hand
      const palm = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.02, 10), glow);
      palm.position.y = -0.745;
      group.add(palm);
      this.addNozzle(group, -0.75, 0.55, side);
    };
    const leg = (side: number, group: THREE.Group) => {
      group.position.set(side * 0.13, -0.15, 0);
      group.add(box(0.17, 0.38, 0.18, armor, 0, -0.2, 0)); // thigh
      group.add(box(0.16, 0.34, 0.17, dark, 0, -0.55, 0)); // shin
      group.add(box(0.12, 0.1, 0.04, plate, 0, -0.5, 0.1)); // knee plate
      group.add(box(0.19, 0.13, 0.26, armor, 0, -0.78, 0.03)); // boot
      const ring = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 0.03, 12), glow);
      ring.position.y = -0.855;
      group.add(ring);
      this.addNozzle(group, -0.86, 1, 0);
    };
    arm(-1, this.armL);
    arm(1, this.armR);
    leg(-1, this.legL);
    leg(1, this.legR);
    this.root.add(this.armL, this.armR, this.legL, this.legR);

    this.glowLight = new THREE.PointLight(0x5ae8ff, 0, 9, 2);
    this.glowLight.position.y = -1.0;
    this.root.add(this.glowLight);
    scene.add(this.root);

    // ball of energy that grows in the palm while charging a repulsor blast
    this.chargeGlow = new THREE.Mesh(
      new THREE.SphereGeometry(1, 16, 12),
      new THREE.MeshBasicMaterial({ color: 0xaef6ff, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    this.chargeGlow.visible = false;
    scene.add(this.chargeGlow);

    // --- ragdoll body: same parts, placed on the ragdoll joints each frame
    const rTorso = torsoParts();
    rTorso.position.y = -0.225; // the group sits between neck and pelvis, the parts are relative to the body center
    this.ragTorso.add(rTorso);
    this.ragHead.add(headParts());
    const bone = (a: number, b: number, w: number, len: number, mat: THREE.Material) => {
      const m = box(w, len, w, mat);
      this.ragBones.push({ a, b, mesh: m });
      this.ragdollGroup.add(m);
    };
    bone(J.shL, J.elL, 0.13, 0.32, dark);
    bone(J.elL, J.haL, 0.16, 0.36, armor);
    bone(J.shR, J.elR, 0.13, 0.32, dark);
    bone(J.elR, J.haR, 0.16, 0.36, armor);
    bone(J.hipL, J.knL, 0.17, 0.4, armor);
    bone(J.knL, J.ftL, 0.17, 0.42, dark);
    bone(J.hipR, J.knR, 0.17, 0.4, armor);
    bone(J.knR, J.ftR, 0.17, 0.42, dark);
    this.ragdollGroup.add(this.ragTorso, this.ragHead);
    this.ragdollGroup.visible = false;
    scene.add(this.ragdollGroup);
  }

  /** Flame cones (outer blue + inner white core) pointing down the limb's -Y. */
  private addNozzle(parent: THREE.Group, y: number, size: number, hand: number) {
    const anchor = new THREE.Object3D();
    anchor.position.y = y;
    parent.add(anchor);
    const flame = new THREE.Group();
    const cone = (r: number, color: number, opacity: number) => {
      const g = new THREE.ConeGeometry(r, 1, 12, 1, true);
      g.rotateX(Math.PI); // tip pointing down -Y
      g.translate(0, -0.5, 0); // base at the nozzle
      const m = new THREE.Mesh(
        g,
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
      );
      m.renderOrder = 5;
      return m;
    };
    flame.add(cone(0.075 * size, 0x2fa8ff, 0.65), cone(0.035 * size, 0xe8fbff, 0.9));
    // shock diamonds: bright knots inside the exhaust, shown when boosting
    const dGeo = new THREE.SphereGeometry(0.045 * size, 8, 6);
    for (const f of [0.22, 0.45, 0.68]) {
      const d = new THREE.Mesh(
        dGeo,
        new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }),
      );
      d.position.y = -f;
      d.visible = false;
      flame.add(d);
      this.diamonds.push(d);
    }
    flame.visible = false;
    anchor.add(flame);
    this.nozzles.push({ anchor, flame, hand, active: false });
  }

  /** Thrusters just lit: flare the flames for a moment. */
  ignite() {
    this.ignitionKick = 1;
  }

  /** 0 = off, ~1 = hovering, 3 = full boost. Read by the particle effects. */
  get flame() {
    return this.flameAmount;
  }

  update(dt: number, player: Player, renderPos: THREE.Vector3) {
    this.time += dt;
    if (player.state === 'ragdoll') {
      this.root.visible = false;
      this.ragdollGroup.visible = true;
      this.updateRagdoll(player);
      this.wasRagdoll = true;
      this.flameAmount = 0;
      return;
    }
    if (this.wasRagdoll) {
      // getting up: start from the way the ragdoll was lying and rotate upright
      this.wasRagdoll = false;
      this.root.visible = true;
      this.ragdollGroup.visible = false;
      player.ragdoll.torsoRotation(this.root.quaternion);
    }

    _center.set(renderPos.x, renderPos.y + BODY_CENTER, renderPos.z);
    player.bodyRotation(_q);
    if (player.state === 'rolling') {
      // forward roll: spin around the shoulder axis and duck low
      const t = Math.min(1, player.stateTime / CONFIG.fall.rollDuration);
      _q.multiply(_rollQ.setFromAxisAngle(AXIS_X, t * Math.PI * 2));
      _center.y -= 0.45 * Math.sin(Math.PI * t);
      this.root.quaternion.copy(_q);
    } else {
      this.root.quaternion.slerp(_q, 1 - Math.exp(-(player.state === 'flight' ? 8 : 12) * dt));
    }
    if (player.state === 'landing') {
      // crouch down into the landing, then rise
      const t = Math.min(1, player.stateTime / CONFIG.flight.heroLandingTime);
      _center.y -= 0.42 * (t < 0.7 ? 1 : 1 - (t - 0.7) / 0.3);
    }
    this.root.position.copy(_center);

    this.pose(dt, player);
    this.aimArm(dt, player);
    this.updateFlames(dt, player);
    this.updateCharge(player);
  }

  /** The shooting arm points at the target (overrides the pose for that arm). */
  private aimArm(dt: number, player: Player) {
    if (player.aimTime <= 0) return;
    const arm = player.aimHand > 0 ? this.armR : this.armL;
    this.root.updateMatrixWorld(true);
    arm.getWorldPosition(this.shoulderL);
    _local.subVectors(player.aimTarget, this.shoulderL);
    _inv.copy(this.root.quaternion).invert();
    _local.applyQuaternion(_inv).normalize();
    _aimQ.setFromUnitVectors(DOWN_Y, _local);
    arm.quaternion.slerp(_aimQ, 1 - Math.exp(-30 * dt));
  }

  private updateCharge(player: Player) {
    const show = player.charging && player.charge > 0.15 && player.state !== 'ragdoll';
    this.chargeGlow.visible = show;
    if (!show) return;
    const hand = this.nozzles.find((n) => n.hand === 1)!;
    hand.anchor.getWorldPosition(this.chargeGlow.position);
    const pulse = 1 + Math.sin(this.time * 30) * 0.12;
    this.chargeGlow.scale.setScalar((0.05 + player.charge * 0.2) * pulse);
  }

  private updateFlames(dt: number, player: Player) {
    this.ignitionKick = Math.max(0, this.ignitionKick - dt * 3.5);
    const target = player.powered ? Math.max(0.35, player.thrust) : 0;
    this.flameAmount += (target - this.flameAmount) * Math.min(1, dt * 12);
    const a = this.flameAmount + this.ignitionKick * 1.6;
    const on = a > 0.05 && player.powered;
    for (const n of this.nozzles) {
      // the hand that's aiming a blast isn't thrusting
      n.active = on && !(n.hand !== 0 && player.aimTime > 0 && n.hand === player.aimHand);
      n.flame.visible = n.active;
      if (!n.active) continue;
      // turbulent flicker, different for every nozzle
      const ph = n.anchor.id * 1.7;
      const flicker = 0.85 + Math.sin(this.time * 47 + ph) * 0.07 + Math.sin(this.time * 31 + ph * 2) * 0.05 + Math.random() * 0.12;
      // compact, hot jets: length grows gently with thrust and is capped
      const len = Math.min(0.9, (0.18 + a * 0.16) * flicker * (player.boosting ? 1.25 : 1));
      const width = 0.75 + a * 0.12 + this.ignitionKick * 0.5;
      n.flame.scale.set(width, len, width);
    }
    for (const d of this.diamonds) {
      d.visible = on && player.boosting;
      if (d.visible) d.scale.setScalar(0.8 + Math.random() * 0.5);
    }
    this.glowLight.intensity = on ? 2 + a * 4 : 0;
  }

  private pose(dt: number, player: Player) {
    const k = 1 - Math.exp(-12 * dt);
    const aiming = player.aimTime > 0 ? (player.aimHand > 0 ? this.armR : this.armL) : null;
    const set = (g: THREE.Group, x: number, z = 0) => {
      if (g === aiming) return;
      g.rotation.x += (x - g.rotation.x) * k;
      g.rotation.y += (0 - g.rotation.y) * k;
      g.rotation.z += (z - g.rotation.z) * k;
    };
    switch (player.state) {
      case 'grounded': {
        const hs = Math.hypot(player.vel.x, player.vel.z);
        this.runPhase += dt * (4 + hs * 0.9);
        const amp = Math.min(hs / 7, 1) * (hs > 10 ? 1.1 : 0.7);
        const s = Math.sin(this.runPhase) * amp;
        set(this.legL, -s);
        set(this.legR, s);
        set(this.armL, s * 0.9, -0.12);
        set(this.armR, -s * 0.9, 0.12);
        break;
      }
      case 'hover': {
        // the palms steer: they angle so their flames push you the way you're accelerating
        _inv.copy(this.root.quaternion).invert();
        _local.copy(player.hoverAccel).applyQuaternion(_inv);
        const g = 30;
        const fwd = THREE.MathUtils.clamp(_local.z / g, -0.8, 0.8); // + = accelerating forward
        const side = THREE.MathUtils.clamp(_local.x / g, -0.8, 0.8); // + = accelerating right
        const bob = Math.sin(this.time * 2.2) * 0.05;
        set(this.armL, 0.15 + fwd * 1.1 + bob, -0.38 - side * 0.9);
        set(this.armR, 0.15 + fwd * 1.1 - bob, 0.38 - side * 0.9);
        if (player.tookOff && player.stateTime < 0.35) {
          // takeoff: knees bent from the push
          set(this.legL, -0.7);
          set(this.legR, -0.5);
        } else {
          set(this.legL, 0.1 + fwd * 0.5, -0.06 - side * 0.25);
          set(this.legR, 0.22 + fwd * 0.5, 0.06 - side * 0.25);
        }
        break;
      }
      case 'flight': {
        // head-first pose: arms back along the body (palms push backwards), tighter when boosting
        const spread = player.boosting ? 0.08 : 0.28;
        const wob = Math.sin(this.time * 9) * 0.03 + (player.stalling ? Math.sin(this.time * 31) * 0.15 : 0);
        // flare pose: palms aimed along your motion (in the body's frame that's
        // lean - 90 degrees), legs straight out front so the boots fire forward too
        const b = player.brakeBlend * player.brakeBlend * (3 - 2 * player.brakeBlend);
        const armBrake = player.brakeLean - Math.PI / 2 - 0.1;
        const shake = Math.sin(this.time * 23) * 0.04 * b; // buffeting against the air
        const L = THREE.MathUtils.lerp;
        set(this.armL, L(0.12 + wob, armBrake + shake, b), L(-spread, -0.45, b));
        set(this.armR, L(0.12 - wob, armBrake - shake, b), L(spread, 0.45, b));
        set(this.legL, L(0.05 + wob, -0.3 + shake, b), L(-0.04, -0.12, b));
        set(this.legR, L(0.12 - wob, -0.18 - shake, b), L(0.04, 0.12, b));
        break;
      }
      case 'landing':
        // hero landing: one knee down, fist to the ground, other arm out
        set(this.legL, -1.5);
        set(this.legR, 0.7);
        set(this.armR, -0.35, 0.15);
        set(this.armL, 0.5, -0.9);
        break;
      case 'freefall': {
        // skydiver arch: arms spread toward the head, knees bent, a bit of flailing
        const w = Math.sin(this.time * 13) * 0.18;
        const w2 = Math.sin(this.time * 11 + 1.3) * 0.18;
        set(this.armL, -0.5 + w, -1.9 + w2);
        set(this.armR, -0.5 - w2, 1.9 - w);
        set(this.legL, 0.7 + w2, -0.35);
        set(this.legR, 0.7 - w, 0.35);
        break;
      }
      case 'rolling':
        set(this.armL, -1.3, -0.3);
        set(this.armR, -1.3, 0.3);
        set(this.legL, -1.7);
        set(this.legR, -1.5);
        break;
      default: {
        // falling with thrusters off: arms out for balance
        const up = player.vel.y > 0;
        set(this.armL, up ? -0.6 : -0.2, -1.2);
        set(this.armR, up ? -0.6 : -0.2, 1.2);
        set(this.legL, up ? -1.0 : -0.3);
        set(this.legR, up ? 0.3 : 0.2);
      }
    }
  }

  private updateRagdoll(player: Player) {
    const p = player.ragdoll.p;
    player.ragdoll.torsoRotation(_q);
    this.ragTorso.position.addVectors(p[J.neck], p[J.pelvis]).multiplyScalar(0.5);
    this.ragTorso.quaternion.copy(_q);
    this.ragHead.position.copy(p[J.head]);
    this.ragHead.quaternion.copy(_q);
    for (const bone of this.ragBones) {
      const a = p[bone.a];
      const b = p[bone.b];
      bone.mesh.position.addVectors(a, b).multiplyScalar(0.5);
      _v.subVectors(b, a).normalize();
      bone.mesh.quaternion.setFromUnitVectors(UP, _v);
    }
  }
}
