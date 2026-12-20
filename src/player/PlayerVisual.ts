import * as THREE from 'three';
import { CONFIG } from '../config';
import { BODY_CENTER, type Player } from './Player';
import { J } from './Ragdoll';
import { softDot } from '../fx/Effects';
import {
  RIG,
  buildForearm,
  buildHead,
  buildShin,
  buildThigh,
  buildTorso,
  buildUpperArm,
  makeHeroMaterials,
  type HeroMaterials,
} from './HeroModel';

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
 * The armored hero (parts in HeroModel.ts) on a simple rig: shoulders/elbows,
 * hips/knees, animated back fins and calf flaps, with procedural poses per state.
 * Local axes: +Y = head, +Z = chest/facing, +X = right.
 */
export class PlayerVisual {
  readonly root = new THREE.Group();
  readonly nozzles: Nozzle[] = [];
  private armL = new THREE.Group();
  private armR = new THREE.Group();
  private legL = new THREE.Group();
  private legR = new THREE.Group();
  private elbowL = new THREE.Group();
  private elbowR = new THREE.Group();
  private kneeL = new THREE.Group();
  private kneeR = new THREE.Group();
  private fins: THREE.Group[] = [];
  private flaps: THREE.Group[] = [];
  private halos: { sprite: THREE.Sprite; base: number; kind: 'thrust' | 'body' }[] = [];
  private M: HeroMaterials;
  private glowLevel = 1;
  /** thruster metal temperature 0..1 (heats under hard thrust, cools slowly) */
  private heat = 0;
  private glowLight: THREE.PointLight;
  private runPhase = 0;
  private time = 0;
  private flameAmount = 0;
  /** extra flame right after ignition, decays quickly */
  private ignitionKick = 0;
  private chargeGlow: THREE.Mesh;
  private diamonds: THREE.Mesh[] = [];
  private shoulderL = new THREE.Vector3();

  // ragdoll version of the body (the same parts, placed on the ragdoll joints each frame)
  private ragdollGroup = new THREE.Group();
  private ragTorso = new THREE.Group();
  private ragHead = new THREE.Group();
  private ragBones: { a: number; b: number; mesh: THREE.Object3D; len: number }[] = [];
  private wasRagdoll = false;

  constructor(scene: THREE.Scene) {
    const M = (this.M = makeHeroMaterials());

    // --- torso and head
    const torso = buildTorso(M);
    this.fins = torso.fins;
    const head = buildHead(M);
    head.position.y = RIG.headY;
    this.root.add(torso.group, head);
    this.addHalo(torso.chestCore, 0.3, 'body', 0, 0, 0.03);
    this.addHalo(head, 0.34, 'body', 0, 0.025, 0.17);

    // --- arms: shoulder -> elbow -> palm thruster
    const arm = (side: number, shoulder: THREE.Group, elbow: THREE.Group) => {
      shoulder.position.set(side * RIG.shoulderX, RIG.shoulderY, 0);
      shoulder.add(buildUpperArm(M, side));
      elbow.position.y = -RIG.upperArm;
      elbow.add(buildForearm(M, side));
      shoulder.add(elbow);
      const n = this.addNozzle(elbow, -RIG.forearm, 0.55, side);
      this.addHalo(n, 0.32, 'thrust', 0, -0.03, 0);
    };
    // --- legs: hip -> knee -> sole thruster
    const leg = (side: number, hip: THREE.Group, knee: THREE.Group) => {
      hip.position.set(side * RIG.hipX, RIG.hipY, 0);
      hip.add(buildThigh(M, side));
      knee.position.y = -RIG.thigh;
      const shin = buildShin(M);
      this.flaps.push(shin.flap);
      knee.add(shin.group);
      hip.add(knee);
      const n = this.addNozzle(knee, -RIG.shin, 1, 0);
      this.addHalo(n, 0.42, 'thrust', 0, -0.03, 0);
    };
    arm(-1, this.armL, this.elbowL);
    arm(1, this.armR, this.elbowR);
    leg(-1, this.legL, this.kneeL);
    leg(1, this.legR, this.kneeR);
    this.root.add(this.armL, this.armR, this.legL, this.legR);

    this.glowLight = new THREE.PointLight(0x9fdcff, 0, 9, 2);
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
    const rTorso = buildTorso(M).group;
    rTorso.position.y = -0.225; // the group sits between neck and pelvis, the parts are relative to the body center
    this.ragTorso.add(rTorso);
    this.ragHead.add(buildHead(M));
    const bone = (a: number, b: number, part: THREE.Group, len: number) => {
      this.ragBones.push({ a, b, mesh: part, len });
      this.ragdollGroup.add(part);
    };
    bone(J.shL, J.elL, buildUpperArm(M, -1), RIG.upperArm);
    bone(J.elL, J.haL, buildForearm(M, -1), RIG.forearm);
    bone(J.shR, J.elR, buildUpperArm(M, 1), RIG.upperArm);
    bone(J.elR, J.haR, buildForearm(M, 1), RIG.forearm);
    bone(J.hipL, J.knL, buildThigh(M, -1), RIG.thigh);
    bone(J.knL, J.ftL, buildShin(M).group, RIG.shin);
    bone(J.hipR, J.knR, buildThigh(M, 1), RIG.thigh);
    bone(J.knR, J.ftR, buildShin(M).group, RIG.shin);
    this.ragdollGroup.add(this.ragTorso, this.ragHead);
    this.ragdollGroup.visible = false;
    scene.add(this.ragdollGroup);
  }

  /** Reflections for the armor (a prefiltered sky; see makeSkyEnvironment). */
  setEnvironment(env: THREE.Texture) {
    for (const m of [this.M.under, this.M.armor, this.M.plate, this.M.accent]) {
      m.envMap = env;
      m.envMapIntensity = 1.1;
      m.needsUpdate = true;
    }
  }

  /** Soft additive glow around a light (fakes bloom just for the suit). */
  private addHalo(parent: THREE.Object3D, size: number, kind: 'thrust' | 'body', x: number, y: number, z: number) {
    const sprite = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: softDot(), color: 0xbfeeff, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    sprite.position.set(x, y, z);
    sprite.scale.setScalar(size);
    sprite.renderOrder = 6;
    parent.add(sprite);
    this.halos.push({ sprite, base: size, kind });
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
    return anchor;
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
      // knocked out: the suit's lights stutter
      const flick = Math.sin(this.time * 23) + Math.sin(this.time * 7.3) > 0.9 ? 0.05 : 0.45 + Math.random() * 0.25;
      this.glowLevel = flick;
      this.setGlow(flick);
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
    this.bend(dt, player);
    this.aimArm(dt, player);
    this.updateFlames(dt, player);
    this.updateSuit(dt, player);
    this.updateCharge(player);
  }

  /** Fins, flaps, glow strength and halos. */
  private updateSuit(dt: number, player: Player) {
    const k = 1 - Math.exp(-8 * dt);
    // back fins fan out under boost (and trim slightly in normal flight)
    const fin = player.boosting ? 0.6 : player.state === 'flight' ? 0.14 : 0.02;
    const flutter = player.boosting || player.stalling ? Math.sin(this.time * 37) * 0.03 : 0;
    this.fins.forEach((f, i) => {
      const side = i === 0 ? -1 : 1;
      f.rotation.z += (side * (fin + flutter) - f.rotation.z) * k;
      f.rotation.x += ((player.boosting ? -0.25 : 0) - f.rotation.x) * k;
    });
    // calf flaps pop open as air brakes while flaring
    const flap = player.state === 'flight' ? player.brakeBlend * 1.05 : player.state === 'hover' ? 0.12 : 0;
    for (const f of this.flaps) f.rotation.x += (flap + (player.stalling ? Math.random() * 0.15 : 0) - f.rotation.x) * k;

    // suit lights: bright when the thrusters run, dim when they're off
    const target = player.powered ? 1.4 + this.flameAmount * 0.45 + this.ignitionKick : 0.55;
    this.glowLevel += (target - this.glowLevel) * Math.min(1, dt * 6);
    this.setGlow(this.glowLevel);

    // energy flowing along the light strips, faster with more thrust
    const pulseMap = this.M.pulse.emissiveMap;
    if (pulseMap) pulseMap.offset.y -= dt * (0.35 + this.flameAmount * 0.6);

    // nozzle rims heat up orange under hard thrust and take a while to cool
    const hot = player.powered ? THREE.MathUtils.clamp((this.flameAmount - 0.7) / 2.2, 0, 1) : 0;
    this.heat += (hot - this.heat) * Math.min(1, dt * (hot > this.heat ? 0.9 : 0.3));
    this.M.heat.emissiveIntensity = this.heat * this.heat * 3;
    for (const h of this.halos) {
      const mat = h.sprite.material;
      if (h.kind === 'thrust') {
        const n = h.sprite.parent?.children.find((c) => c.type === 'Group') as THREE.Group | undefined;
        const on = n ? n.visible : false;
        const a = this.flameAmount + this.ignitionKick;
        mat.opacity = on ? Math.min(0.9, 0.25 + a * 0.22) : 0;
        h.sprite.scale.setScalar(h.base * (0.8 + a * 0.25) * (0.92 + Math.random() * 0.16));
      } else {
        mat.opacity = 0.22 * this.glowLevel;
        h.sprite.scale.setScalar(h.base * (1 + Math.sin(this.time * 3) * 0.05));
      }
    }
  }

  private setGlow(level: number) {
    this.M.glow.emissiveIntensity = 1.4 * level;
    this.M.visor.emissiveIntensity = 1.6 + level;
    this.M.pulse.emissiveIntensity = 1.8 * level;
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

  /** Elbows (negative = forearm forward) and knees (positive = shin back) for each state. */
  private bend(dt: number, player: Player) {
    const k = 1 - Math.exp(-12 * dt);
    const aiming = player.aimTime > 0 ? (player.aimHand > 0 ? this.elbowR : this.elbowL) : null;
    const set = (g: THREE.Group, x: number) => {
      const t = g === aiming ? 0 : x; // the shooting arm locks straight
      g.rotation.x += (t - g.rotation.x) * k;
    };
    let eL = 0;
    let eR = 0;
    let kL = 0;
    let kR = 0;
    switch (player.state) {
      case 'grounded': {
        const hs = Math.hypot(player.vel.x, player.vel.z);
        const amp = Math.min(hs / 7, 1);
        const s = Math.sin(this.runPhase);
        eL = eR = -0.25 - amp * 0.9;
        // the knee folds while that leg swings forward through the air
        kL = 0.1 + Math.max(0, -Math.cos(this.runPhase)) * 1.3 * amp + Math.max(0, s) * 0.2 * amp;
        kR = 0.1 + Math.max(0, Math.cos(this.runPhase)) * 1.3 * amp + Math.max(0, -s) * 0.2 * amp;
        break;
      }
      case 'hover': {
        const takeoff = player.tookOff && player.stateTime < 0.35;
        eL = eR = -0.25 + Math.sin(this.time * 2.2) * 0.04;
        kL = takeoff ? 1.3 : 0.22;
        kR = takeoff ? 1.0 : 0.38;
        break;
      }
      case 'flight': {
        const b = player.brakeBlend;
        eL = eR = -0.05 - b * 0.15;
        kL = 0.04 + b * 0.25;
        kR = 0.1 + b * 0.35;
        break;
      }
      case 'landing':
        eL = -0.5;
        eR = -0.25;
        kL = 1.6; // front leg: thigh forward, shin straight down
        kR = 1.0; // back leg: knee on the ground, shin trailing behind
        break;
      case 'freefall':
        eL = eR = -0.9;
        kL = 1.1 + Math.sin(this.time * 9) * 0.15;
        kR = 1.0 - Math.sin(this.time * 8) * 0.15;
        break;
      case 'rolling':
        eL = eR = -1.6;
        kL = kR = 2.3;
        break;
      default:
        eL = eR = -0.4;
        kL = player.vel.y > 0 ? 1.2 : 0.4;
        kR = player.vel.y > 0 ? 0.4 : 0.6;
    }
    set(this.elbowL, eL);
    set(this.elbowR, eR);
    set(this.kneeL, kL);
    set(this.kneeR, kR);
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
      _v.subVectors(b, a);
      const len = _v.length();
      bone.mesh.position.copy(a);
      bone.mesh.quaternion.setFromUnitVectors(DOWN_Y, _v.divideScalar(len || 1));
      bone.mesh.scale.set(1, len / bone.len, 1);
    }
  }
}
