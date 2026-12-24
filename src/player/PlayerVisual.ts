import * as THREE from 'three';
import { ThrustPlume } from '../fx/Exhaust';
import type { Glows } from '../fx/Glows';
import { CONFIG } from '../config';
import { BODY_CENTER, type Player } from './Player';
import { J } from './Ragdoll';
import { softDot } from '../fx/Effects';
import {
  RIG,
  buildBoot,
  buildForearm,
  buildHand,
  buildHead,
  buildNeck,
  buildPelvis,
  buildShin,
  buildThigh,
  type Flap,
  buildTorso,
  buildUpperArm,
  makeHeroMaterials,
  type HeroMaterials,
  buildBoosterPack,
  buildWingBlade,
  buildHeavyPauldron,
  buildHeavyBracer,
  buildHeavyThighPlate,
  buildCapacitor,
  buildFlareRacks,
  buildLauncher,
  LAUNCHER_ARM,
  damageUniforms,
  type LauncherHandles,
  tagZone,
} from './HeroModel';
import { AirMotion } from './AirMotion';
import { buildGauntlet } from './Gauntlet';
import { Handling, type Hand } from './Handling';
import { Idle } from './Idle';
import { Joint, Spring } from './Joint';
import { Plates, type HipPlate, type ShoulderGuard } from './Plates';
import { bakeSuit, SuitMesh, type SuitModel } from './SuitMesh';
import { PAINTS, type Loadout } from './Loadout';

const AXIS_X = new THREE.Vector3(1, 0, 0);
const DOWN_Y = new THREE.Vector3(0, -1, 0);
const _v = new THREE.Vector3();
const _center = new THREE.Vector3();
const _shine = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _rollQ = new THREE.Quaternion();
const _leanQ = new THREE.Quaternion();
const _right = new THREE.Vector3();
/** how far a hip can be from its ankle with the knee still a little soft */
const LEG_REACH = RIG.thigh + RIG.shin - 0.022;

/**
 * Where a sprinting boot goes between push-off and landing: [time 0..1, metres ahead of
 * the hip, metres off the ground]. It trails, the heel snaps up behind, the knee drives
 * through high, the shin reaches out and the boot comes down already moving backwards.
 */
const SPRINT_STEP: [number, number, number][] = [
  [0, -0.32, 0],
  [0.04, -0.41, 0.12],
  [0.13, -0.5, 0.31],
  [0.3, -0.36, 0.56],
  [0.48, 0.02, 0.5],
  [0.66, 0.34, 0.42],
  [0.84, 0.47, 0.27],
  [0.95, 0.41, 0.12],
  [1, 0.32, 0],
];
const _step = { x: 0, y: 0 };
/** The point of SPRINT_STEP at time t, on a smooth curve through it. */
function sprintStep(t: number, out: { x: number; y: number }) {
  const P = SPRINT_STEP;
  let i = 0;
  while (i < P.length - 2 && t > P[i + 1][0]) i++;
  const h = P[i + 1][0] - P[i][0];
  const u = (t - P[i][0]) / h;
  const u2 = u * u;
  const u3 = u2 * u;
  const at = (k: 1 | 2) => {
    const slope = (j: number) => (j === 0 ? (P[1][k] - P[0][k]) / P[1][0] : j === P.length - 1 ? (P[j][k] - P[j - 1][k]) / (P[j][0] - P[j - 1][0]) : (P[j + 1][k] - P[j - 1][k]) / (P[j + 1][0] - P[j - 1][0]));
    return (2 * u3 - 3 * u2 + 1) * P[i][k] + (u3 - 2 * u2 + u) * h * slope(i) + (3 * u2 - 2 * u3) * P[i + 1][k] + (u3 - u2) * h * slope(i + 1);
  };
  out.x = at(1);
  out.y = Math.max(0, at(2));
}
const _inv = new THREE.Quaternion();
const _inv4 = new THREE.Matrix4();
const _local = new THREE.Vector3();
const _kick = new THREE.Vector3();
const _hitAt = new THREE.Vector3();
const _look = new THREE.Vector3();

/** A spot that shoots thruster flame along its local -Y axis. */
export interface Nozzle {
  anchor: THREE.Object3D;
  flame: THREE.Group;
  plume: ThrustPlume;
  /** -1 left hand, 1 right hand, 0 boot, 2 booster pack */
  hand: number;
  /** flame currently drawn (the shooting hand's thruster is off) */
  active: boolean;
}

/** One boot's place in the walk cycle. Positions are in the world, so a planted boot stays put. */
class Foot {
  readonly pos = new THREE.Vector3();
  /** height of the ground under it, and how far the sole is above that */
  floor = 0;
  lift = 0;
  /** heel up, standing on the toes (rad) */
  tip = 0;
  planted = true;
  /** progress of a swing or a settling step (1 = done) */
  t = 1;
  /** where in the cycle the swing began, and the boot's place relative to the body then */
  phase0 = 0;
  along0 = 0;
  side0 = 0;
  readonly from = new THREE.Vector3();
  constructor(readonly side: number) {}
}

const smooth = (t: number) => t * t * (3 - 2 * t);
/** a launcher's arm folded down the back (rotation.x) */
const STOWED = -2.72;
const clamp = THREE.MathUtils.clamp;
const UP_Y = new THREE.Vector3(0, 1, 0);

const CHROME = new THREE.MeshPhysicalMaterial({ color: 0xd4d8dc, metalness: 1, roughness: 0.14 });

/**
 * A hydraulic piston between two body parts: the cylinder hangs from one anchor and
 * the chrome rod from the other, each aimed at the other's anchor, so it telescopes
 * as the joint bends.
 */
class Piston {
  /** hidden by default: the sleek suit keeps its hydraulics under the plates */
  private shown = CONFIG.graphics.showHydraulics;
  private sleeve: THREE.Mesh;
  private rod: THREE.Mesh;
  private a = new THREE.Vector3();
  private b = new THREE.Vector3();

  constructor(
    private A: THREE.Object3D,
    private B: THREE.Object3D,
    len: number,
    r: number,
    body: THREE.Material,
  ) {
    const sg = new THREE.CylinderGeometry(r, r * 1.1, len, 12).rotateX(Math.PI / 2).translate(0, 0, len / 2);
    const rg = new THREE.CylinderGeometry(r * 0.5, r * 0.5, len, 8).rotateX(Math.PI / 2).translate(0, 0, len / 2);
    this.sleeve = new THREE.Mesh(sg, body);
    this.rod = new THREE.Mesh(rg, CHROME);
    const cap = new THREE.SphereGeometry(r * 1.25, 10, 8);
    for (const [anchor, m] of [
      [A, this.sleeve],
      [B, this.rod],
    ] as const) {
      m.castShadow = true;
      m.visible = this.shown;
      m.userData.live = true; // (slides about: not baked into the suit)
      anchor.add(m);
      const c = new THREE.Mesh(cap, body);
      c.castShadow = true;
      c.visible = this.shown;
      c.userData.live = true;
      anchor.add(c); // the mounting bolt
    }
  }

  update() {
    if (!this.shown) return;
    this.B.getWorldPosition(this.b);
    this.sleeve.lookAt(this.b);
    this.A.getWorldPosition(this.a);
    this.rod.lookAt(this.a);
  }
}

function anchorAt(parent: THREE.Object3D, x: number, y: number, z: number) {
  const o = new THREE.Object3D();
  o.position.set(x, y, z);
  parent.add(o);
  return o;
}

/**
 * The armored hero (parts in HeroModel.ts) on a jointed rig: pelvis, spine, neck,
 * shoulders/elbows/wrists, fingers, hips/knees/ankles. Every joint is a spring, so
 * poses blend with weight and the body reacts to acceleration and impacts.
 * Local axes: +Y = head, +Z = chest/facing, +X = right.
 */
let model: SuitModel | null = null; // the cut-up suit, shared by everyone who wears one

/** Colours for a suit that isn't out of the Garage. */
export interface Livery {
  shell: number;
  plate: number;
  accent: number;
  /** eyes, reactor and light strips */
  light: number;
}

export class PlayerVisual {
  readonly root = new THREE.Group();
  /** what is actually drawn: hangs in the scene, not on the root */
  readonly suit: SuitMesh;
  readonly damage = damageUniforms();
  /** shoulder launchers, left and right, and how far they are out (0..1) */
  readonly launchers: LauncherHandles[] = [];
  launcherOut = 0;
  /** the launchers' own springs: arm, pod up/down and sideways, and its recoil on the rail (m) */
  private readonly pods = [0, 1].map(() => ({ arm: new Spring(STOWED, 40, 0.6), pitch: new Spring(-Math.PI / 2, 44, 0.7), yaw: new Spring(0, 30, 0.7), kick: new Spring(0, 34, 0.5) }));
  /** what the arms do with the weapons */
  readonly handling: Handling;
  /** the body in the air: weight, trailing legs, arms that steer */
  readonly air: AirMotion;
  /** what he does while nothing happens */
  readonly idle: Idle;
  /** armor that slides and gives way as he bends */
  private readonly plates: Plates;
  private readonly guards: ShoulderGuard[] = [];
  /** letting heat out after a hard run, 0..1 */
  venting = 0;
  /** how many times life size it is drawn (drones, so they can be seen from afar) */
  size = 1;
  /** standing, that much taller (m) */
  private raise = 0;
  readonly nozzles: Nozzle[] = [];
  private M: HeroMaterials;

  // rig
  private pelvis: Joint;
  private spine: Joint;
  private neck: Joint;
  private shoulderL: Joint;
  private shoulderR: Joint;
  private elbowL: Joint;
  private elbowR: Joint;
  private hipL: Joint;
  private hipR: Joint;
  private kneeL: Joint;
  private kneeR: Joint;
  private ankleL: Joint;
  private ankleR: Joint;
  private joints: Joint[] = [];
  private hands: Hand[] = [];
  private chest: THREE.Group;
  private fins: THREE.Group[] = [];
  private flaps: THREE.Group[] = [];
  private airbrakes: { flap: Flap; angle: number; vel: number; seed: number }[] = [];

  private halos: { sprite: THREE.Sprite; base: number; kind: 'thrust' | 'body'; flame?: THREE.Group }[] = [];
  private glowLevel = 1;
  /** suit lights stutter when damaged (set by SuitDamage, 1 = steady) */
  lightFlicker = 1;
  /** per thruster: 1 = healthy, less = damaged (sputters); indexed like nozzles */
  nozzleHealth: number[] = [];

  // loadout hardware
  private spineObj!: THREE.Object3D;
  private shoulderObjs: THREE.Object3D[] = [];
  private elbowObjs: THREE.Object3D[] = [];
  private hipObjs: THREE.Object3D[] = [];
  private neckObj!: THREE.Object3D;
  private pack!: THREE.Group;
  private wings: { g: THREE.Group; side: number }[] = [];
  private heavy: THREE.Group[] = [];
  private coils: THREE.Group[] = [];
  private wingDeploy = 0;
  /** for each damage zone, the object it hangs off (sparks come from there) */
  readonly zoneRoots: THREE.Object3D[] = [];
  /** thruster metal temperature 0..1 (heats under hard thrust, cools slowly) */
  private heat = 0;
  private runPhase = 0;
  private time = 0;

  // feet and balance (see updateFeet)
  private feet = [new Foot(-1), new Foot(1)];
  /** walk cycle, 0..1 = two steps; advances with distance covered, so boots don't slide */
  private cycle = 0;
  private stride = { length: 1, down: 0.5, under: 0.5 };
  private walking = false;
  private sideways = 0;
  /** hips turned away from the chest, to run one way while aiming another (rad) */
  private hipYaw = 0;
  /** 0..1: how much the legs are placed by the feet rather than by the pose springs */
  private legIK = 0;
  private hipDrop = 0;
  private readonly prevFeetAt = new THREE.Vector3();
  /** the body's orientation before leaning */
  private readonly baseQ = new THREE.Quaternion();
  private readonly lean = new THREE.Vector3();
  private readonly accel = new THREE.Vector3();
  private readonly prevVel = new THREE.Vector3();
  /** the whole body rocked by a hit or a blast: a turn about these world axes (rad), and how fast */
  private readonly rock = new THREE.Vector3();
  private readonly rockVel = new THREE.Vector3();
  /** the way he slides or skids along the ground */
  private readonly slideDir = new THREE.Vector3(0, 0, 1);
  /** 0..1: skidding, smoothed; carrying something heavy on foot */
  private skid = 0;
  private burden = 0;
  /** feet further apart, front and back: set for shooting or throwing, 0..1 */
  private brace = 0;
  /** knees giving under a touchdown (m) */
  private crouch = 0;
  private crouchVel = 0;
  private heroDip = 0;
  /** a curb or small drop still being smoothed out (m) */
  private stepOffset = 0;
  private lastY = 0;
  private fallSpeed = 0;
  private prevState = '';
  private getUp = Infinity;
  private readonly lyingPos = new THREE.Vector3();
  private readonly lyingQ = new THREE.Quaternion();
  private flameAmount = 0;
  /** extra flame right after ignition, decays quickly */
  private ignitionKick = 0;

  private pistons: Piston[] = [];

  // body dynamics
  /** pelvis offset (x: sway over the planted foot, y: compression after heel strike) */
  private hipShift = new THREE.Vector2();
  private hipShiftVel = new THREE.Vector2();
  private hipShiftTarget = new THREE.Vector2();
  private strikeTimer = -1;
  private gait = 0;
  /** how far the wanted heading is ahead of the hips (chest and head turn first) */
  private turnLead = 0;
  private lastVel = new THREE.Vector3();
  private hasLastVel = false;
  private breathPhase = 0;
  private effort = 0;
  private lastState = '';

  // joints of the limp body, placed on the ragdoll each frame (the suit is drawn from these then)
  private ragdollGroup = new THREE.Group();
  private ragTorso = new THREE.Group();
  private ragHead = new THREE.Group();
  private ragBones: { a: number; b: number; mesh: THREE.Object3D; len: number }[] = [];
  private wasRagdoll = false;
  private head!: THREE.Object3D;

  constructor(scene: THREE.Scene) {
    const M = (this.M = makeHeroMaterials(this.damage));
    const joint = (obj: THREE.Object3D, k: number, zeta: number) => {
      const j = new Joint(obj, k, zeta);
      this.joints.push(j);
      return j;
    };

    // --- pelvis -> legs
    const pelvisObj = new THREE.Group();
    const waist = buildPelvis(M);
    pelvisObj.add(waist.group);
    this.root.add(pelvisObj);
    this.pelvis = joint(pelvisObj, 220, 0.8);

    const leg = (side: number) => {
      const hip = new THREE.Group();
      hip.position.set(side * RIG.hipX, RIG.hipY, 0);
      this.hipObjs.push(hip);
      const thigh = buildThigh(M, side);
      hip.add(thigh.group);
      this.addAirbrake(thigh.airbrake, M);
      const knee = new THREE.Group();
      knee.position.y = -RIG.thigh;
      const shin = buildShin(M);
      this.flaps.push(shin.flap);
      knee.add(shin.group);
      const ankle = new THREE.Group();
      ankle.position.y = -RIG.shin;
      const boot = buildBoot(M);
      ankle.add(boot.group);
      knee.add(ankle);
      hip.add(knee);
      pelvisObj.add(hip);
      this.addNozzle(boot.sole, 0.6, 0);
      this.addHalo(boot.sole, 0.3, 'thrust', 0, -0.02, 0);
      // hydraulics: outside of the knee, and both sides of the ankle
      this.pistons.push(new Piston(anchorAt(hip, side * 0.104, -0.25, -0.01), anchorAt(knee, side * 0.088, -0.08, -0.01), 0.16, 0.012, M.under));
      for (const sd of [-1, 1]) {
        this.pistons.push(new Piston(anchorAt(knee, sd * 0.074, -0.2, -0.03), anchorAt(ankle, sd * 0.062, 0.005, -0.03), 0.11, 0.008, M.under));
      }
      const h = joint(hip, 110, 0.5);
      const k = joint(knee, 130, 0.5);
      const a = joint(ankle, 200, 0.7);
      k.minX = -0.05;
      k.maxX = 2.5;
      // inertia: legs swing back when you accelerate forward, out when you accelerate sideways
      h.inertia = [0, 0, 0.05, 0, 0, 0, -0.04, 0, 0];
      k.inertia = [0, 0.05, 0.03, 0, 0, 0, 0, 0, 0]; // knees give under upward pushes (landings)
      return [h, k, a];
    };
    [this.hipL, this.kneeL, this.ankleL] = leg(-1);
    [this.hipR, this.kneeR, this.ankleR] = leg(1);

    // --- spine -> chest, neck/head, arms
    const spineObj = new THREE.Group();
    spineObj.position.y = RIG.waistY;
    this.spineObj = spineObj;
    const torso = buildTorso(M);
    this.chest = torso.chest;
    this.fins = torso.fins;
    for (const f of torso.airbrakes) this.addAirbrake(f, M);
    spineObj.add(torso.group);
    this.root.add(spineObj);
    this.spine = joint(spineObj, 170, 0.55);
    this.spine.inertia = [0, 0.012, -0.025, 0, 0, 0, 0.007, 0, 0]; // chest lags behind, slumps on landing (rigid sideways)
    this.addHalo(torso.chestCore, 0.24, 'body', 0, 0, 0.02);

    const neckObj = new THREE.Group();
    neckObj.position.y = RIG.neckY;
    this.neckObj = neckObj;
    neckObj.add(buildNeck(M));
    const head = (this.head = buildHead(M));
    head.position.y = RIG.headY;
    neckObj.add(head);
    spineObj.add(neckObj);
    this.neck = joint(neckObj, 140, 0.6);
    for (const sd of [-1, 1]) {
      this.pistons.push(new Piston(anchorAt(spineObj, sd * 0.032, 0.49, -0.065), anchorAt(head, sd * 0.032, -0.085, -0.07), 0.1, 0.0075, M.under));
    }
    this.neck.inertia = [0, 0.015, -0.02, 0, 0, 0, 0.015, 0, 0];
    this.handling = new Handling(M, this.spine, this.neck);
    this.addHalo(head, 0.22, 'body', 0, 0.03, 0.11);

    const arm = (side: number) => {
      const shoulder = new THREE.Group();
      shoulder.position.set(side * RIG.shoulderX, RIG.shoulderY, 0);
      const upper = buildUpperArm(M, side);
      shoulder.add(upper.group);
      this.guards.push({ side, shoulder, lames: upper.lames });
      this.shoulderObjs.push(shoulder);
      const elbow = new THREE.Group();
      elbow.position.y = -RIG.upperArm;
      this.elbowObjs.push(elbow);
      elbow.add(buildForearm(M, side));
      const gear = buildGauntlet(M, side, elbow);
      const wrist = new THREE.Group();
      wrist.position.y = -RIG.forearm;
      const hand = buildHand(M, side);
      wrist.add(hand.group);
      elbow.add(wrist);
      shoulder.add(elbow);
      spineObj.add(shoulder);
      this.addNozzle(hand.palm, 0.4, -side);
      this.addHalo(hand.palm, 0.24, 'thrust', 0, -0.015, 0);
      this.pistons.push(new Piston(anchorAt(shoulder, 0, -0.16, -0.1), anchorAt(elbow, 0, -0.07, -0.084), 0.13, 0.01, M.under));
      const s = joint(shoulder, 90, 0.45);
      const e = joint(elbow, 110, 0.5);
      const w = joint(wrist, 240, 0.8);
      e.minX = -2.4;
      e.maxX = 0.05;
      s.inertia = [0, 0, 0.06, 0, 0, 0, -0.05, 0, 0];
      e.inertia = [0, 0.02, 0.03, 0, 0, 0, 0, 0, 0];
      const h: Hand = { side, wrist: w, fingers: hand.fingers, curl: 0.5 };
      this.hands.push(h);
      this.handling.add(side, s, e, h, gear);
      return [s, e];
    };
    [this.shoulderL, this.elbowL] = arm(-1);
    [this.shoulderR, this.elbowR] = arm(1);
    this.plates = new Plates(this.guards, waist.plates.map((p, i): HipPlate => ({ ...p, side: i ? 1 : -1, thigh: this.hipObjs[i] })));
    const rig = {
      pelvis: this.pelvis,
      spine: this.spine,
      neck: this.neck,
      shoulders: [this.shoulderL, this.shoulderR],
      elbows: [this.elbowL, this.elbowR],
      hips: [this.hipL, this.hipR],
      knees: [this.kneeL, this.kneeR],
      ankles: [this.ankleL, this.ankleR],
      hands: this.hands,
    };
    this.air = new AirMotion(rig);
    this.idle = new Idle(rig);

    scene.add(this.root);

    pelvisObj.add(buildFlareRacks(M));
    for (const side of [-1, 1]) this.launchers.push(buildLauncher(M, side, spineObj));
    this.buildModules(M);
    this.tagZones(pelvisObj);
    this.nozzleHealth = this.nozzles.map(() => 1);
    this.handling.parts(0); // (folded away)

    // --- everything above is only a pattern: bake it, and draw the baked suit
    const modules = [this.pack, ...this.wings.map((w) => w.g), ...this.heavy, ...this.coils];
    const bones = [
      pelvisObj,
      spineObj,
      this.chest,
      neckObj,
      head,
      ...this.shoulderObjs,
      ...this.elbowObjs,
      ...this.hipObjs,
      ...this.joints.map((j) => j.obj),
      ...this.hands.flatMap((h) => h.fingers.flat()),
      ...this.airbrakes.map((b) => b.flap.pivot),
      ...this.flaps,
      ...this.fins,
      ...this.wings.map((w) => w.g),
      ...this.launchers.flatMap((l) => [l.arm, l.pod, ...l.rockets]),
      ...this.handling.moving,
      ...this.plates.moving,
      ...this.guards.map((g) => g.shell!),
    ].filter((b, i, all) => all.indexOf(b) === i);
    model ??= bakeSuit(this.root, M, bones, modules);
    const mats = new Set<THREE.Material>(Object.values(M));
    const parts: THREE.Mesh[] = [];
    this.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && mats.has(m.material as THREE.Material) && !m.userData.live) parts.push(m);
    });
    for (const m of parts) {
      m.removeFromParent();
      m.geometry.dispose();
    }
    this.suit = new SuitMesh(model, M, bones, this.buildLimpBody(bones), modules);
    scene.add(this.suit.group);
    scene.add(this.ragdollGroup);
    this.ragdollGroup.visible = false; // (only worked out while it's in use)
    this.root.userData.placed = true;
  }

  /** everything of this suit that carries materials */
  get drawn(): THREE.Object3D[] {
    return [this.root, this.suit.group];
  }

  /** is there a booster pack to damage? */
  get packOn() {
    return this.pack.visible;
  }

  /** Where damage zone z is now (sparks come from there). */
  zonePoint(z: number, out: THREE.Vector3) {
    if (!this.suit.limp) return (this.zoneRoots[z] ?? this.spineObj).getWorldPosition(out);
    const p = [this.ragTorso, this.ragHead, ...[1, 3, 5, 7].map((i) => this.ragBones[i].mesh), this.ragTorso][z];
    return p.getWorldPosition(out);
  }

  /** Loadout hardware: built once, shown or hidden by applyLoadout. */
  private buildModules(M: HeroMaterials) {
    const pack = buildBoosterPack(M);
    this.pack = pack.group;
    this.spineObj.add(pack.group);
    for (const n of pack.nozzles) {
      this.addNozzle(n, 0.85, 2);
      this.addHalo(n, 0.3, 'thrust', 0, 0, 0);
    }
    for (const side of [-1, 1]) {
      const hinge = new THREE.Group();
      hinge.position.set(side * 0.11, 0.34, -0.17);
      hinge.add(buildWingBlade(M, side));
      this.spineObj.add(hinge);
      this.wings.push({ g: hinge, side });
    }
    this.shoulderObjs.forEach((sh, i) => {
      const g = (this.guards[i].shell = buildHeavyPauldron(M, i === 0 ? -1 : 1));
      sh.add(g);
      this.heavy.push(g);
    });
    this.elbowObjs.forEach((el, i) => {
      const side = i === 0 ? -1 : 1;
      const b = buildHeavyBracer(M, side);
      el.add(b);
      this.heavy.push(b);
      const c = buildCapacitor(M, side);
      el.add(c);
      this.coils.push(c);
    });
    this.hipObjs.forEach((h, i) => {
      const g = buildHeavyThighPlate(M, i === 0 ? -1 : 1);
      h.add(g);
      this.heavy.push(g);
    });
  }

  /** Damage zones: 0 torso, 1 head, 2/3 arms, 4/5 legs, 6 back pack and wings. */
  private tagZones(pelvisObj: THREE.Object3D) {
    tagZone(pelvisObj, 0);
    tagZone(this.spineObj, 0);
    tagZone(this.neckObj, 1);
    tagZone(this.shoulderObjs[0], 2);
    tagZone(this.shoulderObjs[1], 3);
    tagZone(this.hipObjs[0], 4);
    tagZone(this.hipObjs[1], 5);
    tagZone(this.pack, 6);
    for (const w of this.wings) tagZone(w.g, 6);
    for (const l of this.launchers) tagZone(l.arm, 6);
    this.zoneRoots.push(this.spineObj, this.neckObj, this.elbowObjs[0], this.elbowObjs[1], this.hipObjs[0].children.find((c) => c.position.y < 0) ?? this.hipObjs[0], this.hipObjs[1].children.find((c) => c.position.y < 0) ?? this.hipObjs[1], this.pack);
  }

  /** World positions on the open air brakes (vapor streams off them). */
  airbrakePoints(out: THREE.Vector3[]) {
    let n = 0;
    for (const b of this.airbrakes) {
      if (b.angle < 0.1) continue;
      if (!out[n]) out[n] = new THREE.Vector3();
      b.flap.tip.getWorldPosition(out[n++]);
    }
    return n;
  }

  /** Where the steam comes out: under the two flaps on his back. */
  vent(i: number, out: THREE.Vector3): THREE.Vector3 {
    return this.airbrakes[2 + i].flap.tip.getWorldPosition(out);
  }

  /** Shows the loadout's hardware on the suit and paints it. */
  applyLoadout(l: Loadout) {
    this.pack.visible = l.pack === 'booster';
    for (const w of this.wings) w.g.visible = l.wings;
    for (const h of this.heavy) h.visible = l.armor === 'heavy';
    for (const c of this.coils) c.visible = l.gauntlets === 'capacitor';
    this.handling.lift = l.armor === 'heavy' || l.gauntlets === 'capacitor' ? 0.02 : 0;
    const P = PAINTS[l.paint];
    this.M.armor.color.setHex(P.shell);
    this.M.armor.roughness = P.rough;
    this.M.plate.color.setHex(P.plate);
    this.M.accent.color.setHex(P.accent);
    // light armor: a slimmer build
    const slim = l.armor === 'light' ? 0.97 : 1;
    this.root.scale.set(slim, 1, slim);
  }

  /** Paints it in colours of its own. */
  applyLivery(c: Livery) {
    this.M.armor.color.setHex(c.shell);
    this.M.plate.color.setHex(c.plate);
    this.M.accent.color.setHex(c.accent);
    for (const m of [this.M.glow, this.M.core, this.M.visor, this.M.pulse, this.M.seam]) m.emissive.setHex(c.light);
    for (const m of [this.M.glow, this.M.core, this.M.visor, this.M.pulse]) m.color.setHex(c.light);
  }

  /** The limp body's joints: for each live joint, the one to draw its parts on instead. */
  private buildLimpBody(bones: THREE.Object3D[]): THREE.Object3D[] {
    const node = (parent: THREE.Object3D, x = 0, y = 0, z = 0) => anchorAt(parent, x, y, z);
    // torso: pelvis + chest + neck in one piece, centered between the neck and pelvis joints
    const pelvis = node(this.ragTorso, 0, -0.225, 0);
    const spine = node(pelvis, 0, RIG.waistY, 0);
    const neck = node(spine, 0, RIG.neckY, 0);
    const bone = (a: number, b: number, len: number) => {
      const g = new THREE.Group();
      this.ragBones.push({ a, b, mesh: g, len });
      this.ragdollGroup.add(g);
      return g;
    };
    const fore = RIG.forearm - RIG.palmY;
    const limbs = [
      bone(J.shL, J.elL, RIG.upperArm),
      bone(J.elL, J.haL, fore),
      bone(J.shR, J.elR, RIG.upperArm),
      bone(J.elR, J.haR, fore),
      bone(J.hipL, J.knL, RIG.thigh),
      bone(J.knL, J.ftL, RIG.shin),
      bone(J.hipR, J.knR, RIG.thigh),
      bone(J.knR, J.ftR, RIG.shin),
    ];
    this.ragdollGroup.add(this.ragTorso, this.ragHead);
    const map = new Map<THREE.Object3D, THREE.Object3D>([
      [this.pelvis.obj, pelvis],
      [this.spineObj, spine],
      [this.neckObj, neck],
      [this.head, this.ragHead],
      [this.shoulderObjs[0], limbs[0]],
      [this.elbowObjs[0], limbs[1]],
      [this.shoulderObjs[1], limbs[2]],
      [this.elbowObjs[1], limbs[3]],
      [this.hipObjs[0], limbs[4]],
      [this.kneeL.obj, limbs[5]],
      [this.hipObjs[1], limbs[6]],
      [this.kneeR.obj, limbs[7]],
    ]);
    // whatever hangs on those: the same way, folded up and half-curled
    const limp = (o: THREE.Object3D): THREE.Object3D => {
      const known = map.get(o);
      if (known) return known;
      const n = new THREE.Object3D();
      n.position.copy(o.position);
      n.quaternion.copy(o.quaternion);
      const hand = this.hands.find((h) => h.fingers.flat().includes(o as THREE.Group));
      if (hand) n.rotation.z += -hand.side * 0.6;
      const wing = this.wings.find((w) => w.g === o);
      if (wing) n.rotation.set(0.25, wing.side * 0.35, wing.side * -1.45);
      const l = this.launchers.find((k) => k.arm === o || k.pod === o);
      if (l) n.rotation.x = l.arm === o ? STOWED : -Math.PI / 2 - STOWED;
      limp(o.parent!).add(n);
      map.set(o, n);
      return n;
    };
    // (the groups in between don't move, but they do have a place)
    map.set(this.root, this.ragdollGroup);
    return bones.map(limp);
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
    this.halos.push({ sprite, base: size, kind, flame: this.nozzles.find((n) => n.anchor === parent)?.flame });
  }

  /** An armor flap that opens into the airflow, pushed by its own hydraulic ram. */
  private addAirbrake(flap: Flap, M: HeroMaterials) {
    this.airbrakes.push({ flap, angle: 0, vel: 0, seed: Math.random() * 10 });
    this.pistons.push(new Piston(flap.base, flap.tip, flap.ram, 0.0065, M.under));
  }

  /** A gas jet (see ThrustPlume) shooting down the anchor's -Y. */
  private addNozzle(anchor: THREE.Object3D, size: number, hand: number) {
    const plume = new ThrustPlume(0.075 * size, CONFIG.graphics.heatHaze);
    anchor.add(plume.group);
    this.nozzles.push({ anchor, flame: plume.group, plume, hand, active: false });
  }

  /** Somewhere else all of a sudden: no getting up, no lurching limbs. */
  reset() {
    this.wasRagdoll = false;
    this.suit.limp = this.ragdollGroup.visible = false;
    this.getUp = Infinity;
    this.hasLastVel = false;
    this.root.visible = true;
    this.handling.reset();
  }

  /** Thrusters just lit: flare the flames for a moment. */
  ignite() {
    this.ignitionKick = 1;
  }

  /** 0 = off, ~1 = hovering, 3 = full boost. Read by the particle effects. */
  get flame() {
    return this.flameAmount;
  }

  /**
   * look: where the player is looking (camera forward); the head turns toward it.
   */
  update(dt: number, player: Player, renderPos: THREE.Vector3, look?: THREE.Vector3) {
    this.time += dt;
    if (player.state === 'ragdoll') {
      this.root.visible = false;
      this.suit.limp = this.ragdollGroup.visible = true;
      this.updateRagdoll(player);
      this.suit.group.position.copy(this.ragTorso.position);
      this.wasRagdoll = true;
      this.flameAmount = 0;
      this.launcherOut = 0;
      this.handling.reset();
      for (const n of this.nozzles) n.active = false;
      this.hasLastVel = false;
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
      this.suit.limp = this.ragdollGroup.visible = false;
      this.startGetUp(player);
    }

    _center.set(renderPos.x, renderPos.y + BODY_CENTER, renderPos.z);
    player.bodyRotation(_q);
    this.landings(dt, player, renderPos);
    if (player.state === 'rolling') {
      // forward roll: spin around the shoulder axis and duck low
      const t = Math.min(1, player.stateTime / CONFIG.fall.rollDuration);
      _q.multiply(_rollQ.setFromAxisAngle(AXIS_X, t * Math.PI * 2));
      _center.y -= 0.45 * Math.sin(Math.PI * t);
      this.baseQ.copy(_q);
    } else {
      const grounded = player.state === 'grounded';
      if (grounded) {
        // turn-in inertia: the heavy hips and feet come round slowly, while the chest and
        // head lead (see turnLead in pose)
        _v.set(0, 0, 1).applyQuaternion(this.baseQ);
        _local.set(0, 0, 1).applyQuaternion(_q);
        let err = Math.atan2(_local.x, _local.z) - Math.atan2(_v.x, _v.z);
        if (err > Math.PI) err -= Math.PI * 2;
        if (err < -Math.PI) err += Math.PI * 2;
        this.turnLead = THREE.MathUtils.clamp(err, -1.3, 1.3);
      } else {
        this.turnLead = 0;
      }
      // cutting the thrusters: the body comes upright over a moment rather than whipping round
      const falling = player.state === 'airborne' || player.state === 'freefall';
      this.air.turn(dt, this.baseQ, _q, player, grounded ? 4.5 : falling ? Math.min(12, 3 + player.stateTime * 18) : 12, player.rush && player.rush.flip > 0 ? 34 : undefined);
    }
    this.leanBody(dt, player);
    const onFeet = player.state === 'grounded' || player.state === 'landing';
    this.raise += ((onFeet ? BODY_CENTER * (this.size - 1) : 0) - this.raise) * (1 - Math.exp(-12 * dt));
    // lean about the feet, then sink into landings, the push-off and curbs
    _center.y -= BODY_CENTER;
    _v.set(0, BODY_CENTER + this.raise, 0).applyQuaternion(_leanQ);
    _center.add(_v);
    this.root.position.copy(_center);
    this.root.position.y += this.stepOffset - this.crouchDepth(player);
    if (this.getUp < CONFIG.motion.getUpTime) this.getUp += dt;
    this.air.float(dt, player, this.root);
    this.updateFeet(dt, player, renderPos);

    this.pose(dt, player);
    this.headLook(player, look);
    this.breathe(dt, player);
    this.simulate(dt, player);
    // pelvis sway / compression moves the whole body (feet are compensated in the pose)
    _v.set(this.hipShift.x, this.hipShift.y, 0).applyQuaternion(this.root.quaternion);
    this.root.position.add(_v);
    this.risingFromRagdoll();
    this.placeLegs(player);
    this.handling.aim(dt, player, this.root, this.spineObj);
    this.plates.update(dt);
    this.updateLaunchers(dt);
    this.updateHands(dt);
    this.updateFlames(dt, player);
    this.updateSuit(dt, player);
    // hydraulic rams follow the joints and flaps as they ended up this frame
    this.root.updateMatrixWorld(true);
    for (const pst of this.pistons) pst.update();
    this.suit.group.position.copy(this.root.position);
    this.lastState = player.state;
  }

  // ---------------------------------------------------------------- body physics
  /** Springs toward the pose, kicked by changes in the body's velocity (inertia). */
  private simulate(dt: number, player: Player) {
    // how much the body's velocity changed this frame, in body space
    if (this.hasLastVel && dt > 0) {
      _kick.subVectors(player.vel, this.lastVel);
      _inv.copy(this.root.quaternion).invert();
      _kick.applyQuaternion(_inv);
      if (_kick.length() > 25) _kick.setLength(25);
      // touchdown: a jolt up through the legs, scaled by how hard you came down
      const landed =
        (player.state === 'grounded' || player.state === 'landing') && this.lastState !== player.state && this.lastState !== 'rolling';
      const scale = landed ? 1.6 : 1;
      for (const j of this.joints) j.kick(_kick, scale);
    }
    this.lastVel.copy(player.vel);
    this.hasLastVel = true;

    // a beat after each heel strike the pelvis drops (fast) and recovers (slow, overdamped)
    if (this.strikeTimer >= 0) {
      this.strikeTimer -= dt;
      if (this.strikeTimer < 0) this.hipShiftVel.y -= 0.95 * this.gait;
    }
    {
      const steps = Math.max(1, Math.ceil(dt / (1 / 120)));
      const h = dt / steps;
      for (let i = 0; i < steps; i++) {
        // sideways: soft spring, so the upper body's mass visibly travels across
        this.hipShiftVel.x += (90 * (this.hipShiftTarget.x - this.hipShift.x) - 2 * Math.sqrt(90) * 0.7 * this.hipShiftVel.x) * h;
        // vertical: like a hydraulic damper, slow to come back up
        this.hipShiftVel.y += (150 * (this.hipShiftTarget.y - this.hipShift.y) - 2 * Math.sqrt(150) * 1.2 * this.hipShiftVel.y) * h;
        this.hipShift.addScaledVector(this.hipShiftVel, h);
      }
      if (this.hipShift.y < -0.07) {
        this.hipShift.y = -0.07;
        this.hipShiftVel.y = Math.max(0, this.hipShiftVel.y);
      }
    }

    // stiffer while running and rolling (quick, athletic), looser in the air
    const st = player.state;
    const pushing = player.tookOff && player.stateTime < CONFIG.motion.takeoffTime;
    const stiffness = st === 'rolling' ? 5 : st === 'grounded' ? 3 : pushing ? 3.5 : st === 'landing' ? 2.2 : st === 'freefall' ? 0.8 : 1;
    const steps = Math.max(1, Math.ceil(dt / (1 / 120)));
    const h = dt / steps;
    for (let i = 0; i < steps; i++) for (const j of this.joints) j.step(h, stiffness);
    for (const j of this.joints) j.apply();
  }

  /** The head (and a little of the chest) turns toward where you're looking. */
  private headLook(player: Player, look?: THREE.Vector3) {
    if (!look) return;
    if (!player.powered && player.state !== 'grounded' && player.state !== 'landing') return;
    _inv.copy(this.root.quaternion).invert();
    _look.copy(look).applyQuaternion(_inv);
    const { x, y, z } = _look;
    const flat = Math.hypot(x, z);
    const a = Math.atan2(x, z);
    // (looking out along his own spine, as in flight, there is no left and right round it, and
    // nobody can look straight behind)
    const yaw = clamp(a, -1.2, 1.2) * THREE.MathUtils.smoothstep(flat, 0.2, 0.55) * (1 - THREE.MathUtils.smoothstep(Math.abs(a), 2.3, 3));
    const pitch = clamp(Math.atan2(y, flat), -0.6, 0.95);
    this.neck.target.y += yaw * 0.75;
    this.neck.target.x += -pitch * 0.7;
    this.neck.target.z -= Math.asin(clamp(x, -1, 1)) * 0.6 * Math.max(0, y);
    this.spine.target.y += yaw * 0.07; // locked core: the neck does most of the turning
  }

  /** Breathing: slow at rest, faster after effort (boosting, landing, running). */
  private breathe(dt: number, player: Player) {
    const exert =
      player.boosting || player.state === 'landing' ? 1 : player.state === 'grounded' ? Math.min(1, player.speed / 14) : 0.2;
    this.effort += (exert - this.effort) * Math.min(1, dt * (exert > this.effort ? 1.5 : 0.15));
    this.breathPhase += dt * Math.PI * 2 * (0.22 + this.effort * 0.5);
    const b = Math.sin(this.breathPhase) * (0.6 + this.effort * 0.6);
    this.chest.scale.set(1 + b * 0.007, 1 + b * 0.004, 1 + b * 0.014);
    this.neck.target.x += -b * 0.015;
  }

  // ---------------------------------------------------------------- poses
  /** Sets every joint's target for the current state (the springs then move toward them). */
  private pose(dt: number, player: Player) {
    const L = THREE.MathUtils.lerp;
    // relaxed defaults; each state overrides
    this.pelvis.set(0);
    this.spine.set(0.03);
    this.neck.set(-0.03);
    for (const h of this.hands) h.curl = 0.5;
    let flexL = 0;
    let flexR = 0;

    switch (player.state) {
      case 'grounded': {
        const hs = Math.hypot(player.vel.x, player.vel.z);
        // arms and hips swing in time with the feet (see updateFeet)
        this.runPhase = this.cycle * Math.PI * 2;
        const run = clamp((hs - 7) / 9, 0, 1);
        const amp = Math.min(hs / 7, 1) * (0.75 + 0.3 * run);
        const s = Math.cos(this.runPhase) * amp;
        this.gait = Math.min(1, hs / 2.5);
        // idle weight shift when standing still
        const idle = 1 - Math.min(1, hs / 2);
        const sway = Math.sin(this.time * 0.6) * 0.035 * idle;
        // lateral hip sway: shift over the planted foot (right foot is planted while
        // the left swings forward, i.e. while sin(phase) > 0)
        const onLeft = Math.cos((this.cycle - this.stride.down / 2) * Math.PI * 2);
        this.hipShiftTarget.set(-onLeft * 0.035 * this.gait * (1 - 0.4 * run) + sway * 0.4, 0);

        this.pelvis.set(0, s * 0.12, sway);
        this.spine.set(0.04 + amp * 0.1, -s * 0.18, -sway * 0.6);
        this.neck.set(-0.04 - amp * 0.1, s * 0.1, sway * 0.3);
        // (the legs are placed by the feet: placeLegs)
        // arms held ~12 degrees out so the gauntlets clear the hip plates; heavy swing
        // (sprinting: elbows bent near a right angle, fists driving from hip to chin)
        const swing = 0.35 + 0.5 * run;
        this.shoulderL.set(s * swing + 0.15 * run, 0, -0.22);
        this.shoulderR.set(-s * swing + 0.15 * run, 0, 0.22);
        this.elbowL.set(-0.3 - amp * 0.35 - run * (1.0 - s * 0.25));
        this.elbowR.set(-0.3 - amp * 0.35 - run * (1.0 + s * 0.25));
        for (const h of this.hands) h.curl = L(0.45, 1.25, Math.min(1, hs / 10));
        if (this.skid > 0.01) {
          // digging the heels in: arms thrown out, chest forward over the knees
          const k = this.skid;
          const w = Math.sin(this.time * 17) * 0.08;
          this.pelvis.target.multiplyScalar(1 - k);
          this.spine.target.set(L(this.spine.target.x, 0.42, k), L(this.spine.target.y, 0.2, k), 0);
          this.neck.target.x = L(this.neck.target.x, -0.2, k);
          this.shoulderL.target.set(L(this.shoulderL.target.x, 0.35 + w, k), 0, L(-0.22, -1.0, k));
          this.shoulderR.target.set(L(this.shoulderR.target.x, -0.5 - w, k), 0, L(0.22, 0.85, k));
          this.elbowL.target.x = L(this.elbowL.target.x, -0.6, k);
          this.elbowR.target.x = L(this.elbowR.target.x, -0.9, k);
        }
        break;
      }
      case 'hover': {
        // the palms steer: arms angle so their thrust pushes the way you're accelerating
        _inv.copy(this.root.quaternion).invert();
        _local.copy(player.hoverAccel).applyQuaternion(_inv);
        const g = 30;
        const fwd = THREE.MathUtils.clamp(_local.z / g, -0.8, 0.8);
        const side = THREE.MathUtils.clamp(_local.x / g, -0.8, 0.8);
        const bob = Math.sin(this.time * 2.2) * 0.04;
        // lift-off: a quick crouch, a straight-legged push, then settle
        const T = CONFIG.motion.takeoffTime;
        const takeoff = player.tookOff && player.stateTime < T;
        this.spine.set(0.04 - fwd * 0.15, 0, -side * 0.1);
        this.shoulderL.set(0.12 + fwd * 1.0 + bob, 0, -0.32 - side * 0.8);
        this.shoulderR.set(0.12 + fwd * 1.0 - bob, 0, 0.32 - side * 0.8);
        this.elbowL.set(-0.22);
        this.elbowR.set(-0.22);
        flexL = flexR = 1; // palms out, thrusters firing
        for (const h of this.hands) h.curl = 0.12;
        if (takeoff && player.stateTime < T * 0.4) {
          this.hipL.set(-1.0, 0, -0.07);
          this.hipR.set(-0.85, 0, 0.07);
          this.kneeL.set(1.7);
          this.kneeR.set(1.5);
          this.ankleL.set(-0.6);
          this.ankleR.set(-0.6);
          this.spine.set(0.32);
          this.shoulderL.set(0.5, 0, -0.35);
          this.shoulderR.set(0.5, 0, 0.35);
        } else if (takeoff) {
          this.hipL.set(0.08, 0, -0.04);
          this.hipR.set(0.02, 0, 0.04);
          this.kneeL.set(0.04);
          this.kneeR.set(0.04);
          this.ankleL.set(0.45);
          this.ankleR.set(0.45);
        } else {
          // small corrections: the thrusters never hold you perfectly still
          const n1 = Math.sin(this.time * 1.7) * 0.6 + Math.sin(this.time * 3.3 + 1) * 0.4;
          const n2 = Math.sin(this.time * 2.1 + 2) * 0.6 + Math.sin(this.time * 4.1) * 0.4;
          this.shoulderL.target.x += n1 * 0.05;
          this.shoulderR.target.x += n2 * 0.05;
          this.shoulderL.target.z += n2 * 0.035;
          this.shoulderR.target.z += n1 * 0.035;
          // one leg a touch more bent than the other: relaxed, not robotic
          const hL = 0.06 + fwd * 0.4;
          const hR = 0.16 + fwd * 0.4;
          this.hipL.set(hL + n2 * 0.04, 0, -0.05 - side * 0.2);
          this.hipR.set(hR + n1 * 0.04, 0, 0.05 - side * 0.2);
          this.kneeL.set(0.2 + n1 * 0.07);
          this.kneeR.set(0.42 + n2 * 0.07);
          // ankles counter the hip + knee bend so the soles keep firing downward
          this.ankleL.set(-(hL + 0.2) * 0.85);
          this.ankleR.set(-(hR + 0.42) * 0.85);
        }
        break;
      }
      case 'flight': {
        const b = player.brakeBlend * player.brakeBlend * (3 - 2 * player.brakeBlend);
        const spread = player.boosting ? 0.07 : 0.22;
        const wob = Math.sin(this.time * 9) * 0.03 + (player.stalling ? Math.sin(this.time * 31) * 0.15 : 0);
        // flare: palms aimed along your motion, soles turned forward
        const armBrake = player.brakeLean - Math.PI / 2 - 0.1;
        const shake = Math.sin(this.time * 23) * 0.04 * b;
        this.spine.set(L(-0.12, 0.15, b), 0, -player.bank * 0.12);
        this.shoulderL.set(L(0.13 + wob, armBrake + shake, b), 0, L(-spread, -0.45, b));
        this.shoulderR.set(L(0.13 - wob, armBrake - shake, b), 0, L(spread, 0.45, b));
        this.elbowL.set(L(-0.06, -0.18, b));
        this.elbowR.set(L(-0.06, -0.18, b));
        flexL = flexR = 1;
        for (const h of this.hands) h.curl = 0.15;
        this.hipL.set(L(0.03 + wob, -0.35 + shake, b), 0, L(-0.02, -0.1, b));
        this.hipR.set(L(0.08 - wob, -0.2 - shake, b), 0, L(0.02, 0.1, b));
        this.kneeL.set(L(0.05, 0.3, b));
        this.kneeR.set(L(0.12, 0.42, b));
        this.ankleL.set(L(0.25, -0.35, b));
        this.ankleR.set(L(0.25, -0.35, b));
        if (player.rush) {
          // the slam: one fist ahead of him, then feet down, knees up and the fist drawn back
          const f = smooth(player.rush.flip);
          flexL = L(1, 0.2, f);
          flexR = 0;
          this.spine.set(L(-0.08, 0.35, f), L(-0.25, 0.3, f), 0);
          this.neck.set(L(-0.3, 0.2, f));
          this.shoulderR.set(L(-2.85, 0.9, f), 0, L(0.1, 0.55, f));
          this.elbowR.set(L(-0.1, -1.7, f));
          this.shoulderL.set(L(0.2, -0.5, f), 0, L(-0.25, -0.9, f));
          this.elbowL.set(L(-0.1, -0.5, f));
          this.hipL.set(L(0.03, -1.3, f), 0, -0.08);
          this.kneeL.set(L(0.1, 1.5, f));
          this.hipR.set(L(0.12, -0.35, f), 0, 0.08);
          this.kneeR.set(L(0.3, 1.1, f));
          this.hands[1].curl = 1.6;
        }
        break;
      }
      case 'landing':
        if (player.landStyle === 'crouch') {
          // both boots down, sunk into the knees, arms dropping after him
          this.spine.set(0.45);
          this.neck.set(-0.35);
          this.shoulderL.set(0.1, 0, -0.55);
          this.shoulderR.set(-0.25, 0, 0.5);
          this.elbowL.set(-0.5);
          this.elbowR.set(-0.7);
          for (const h of this.hands) h.curl = 0.6;
          break;
        }
        if (player.landStyle === 'slide') {
          // side on, leaning back against it: a hand trailing over the ground, one out ahead
          this.pelvis.set(0, 0.15, 0);
          this.spine.set(0.5, 0.3, 0);
          this.neck.set(-0.3, -0.2);
          this.shoulderR.set(0.55, 0, 0.6);
          this.elbowR.set(-0.12);
          this.shoulderL.set(-0.75, 0, -0.6);
          this.elbowL.set(-0.75);
          this.hands[1].curl = 0.2;
          this.hands[0].curl = 0.5;
          break;
        }
        // hero landing: one knee down, fist to the ground, other arm out for balance
        this.spine.set(0.55, 0.1, 0);
        this.neck.set(-0.45);
        this.hipL.set(-1.5, 0, -0.08);
        this.kneeL.set(1.6);
        this.ankleL.set(-0.1);
        this.hipR.set(0.65, 0, 0.05);
        this.kneeR.set(1.05);
        this.ankleR.set(0.7);
        this.shoulderR.set(-0.45, 0, 0.12);
        this.elbowR.set(-0.25);
        this.shoulderL.set(0.45, 0, -0.95);
        this.elbowL.set(-0.4);
        this.hands[1].curl = 1.6; // fist on the ground
        this.hands[0].curl = 0.35;
        break;
      case 'freefall': {
        // skydiver arch: back arched, arms spread and bent, knees bent, flailing a bit
        const w = Math.sin(this.time * 13) * 0.18;
        const w2 = Math.sin(this.time * 11 + 1.3) * 0.18;
        this.spine.set(-0.3);
        this.neck.set(-0.55);
        this.shoulderL.set(-0.45 + w, 0, -1.85 + w2);
        this.shoulderR.set(-0.45 - w2, 0, 1.85 - w);
        this.elbowL.set(-0.9);
        this.elbowR.set(-0.9);
        this.hipL.set(0.7 + w2, 0, -0.35);
        this.hipR.set(0.7 - w, 0, 0.35);
        this.kneeL.set(1.1);
        this.kneeR.set(1.0);
        this.ankleL.set(0.4);
        this.ankleR.set(0.4);
        for (const h of this.hands) h.curl = 0.3;
        break;
      }
      case 'rolling':
        this.spine.set(1.0);
        this.neck.set(0.8);
        this.shoulderL.set(-1.3, 0, -0.3);
        this.shoulderR.set(-1.3, 0, 0.3);
        this.elbowL.set(-1.6);
        this.elbowR.set(-1.6);
        this.hipL.set(-1.8);
        this.hipR.set(-1.6);
        this.kneeL.set(2.3);
        this.kneeR.set(2.3);
        this.ankleL.set(0.5);
        this.ankleR.set(0.5);
        for (const h of this.hands) h.curl = 1.3;
        break;
      default: {
        // falling with thrusters off: arms out for balance, legs cycling a little
        const up = player.vel.y > 0;
        const w = Math.sin(this.time * 6) * 0.15;
        this.spine.set(up ? 0.1 : -0.1);
        this.neck.set(-0.2);
        this.shoulderL.set(up ? -0.6 : -0.2, 0, -1.2 + w);
        this.shoulderR.set(up ? -0.6 : -0.2, 0, 1.2 - w);
        this.elbowL.set(-0.45);
        this.elbowR.set(-0.45);
        this.hipL.set((up ? -1.0 : -0.3) + w, 0, -0.06);
        this.hipR.set((up ? 0.3 : 0.2) - w, 0, 0.06);
        this.kneeL.set(up ? 1.2 : 0.5);
        this.kneeR.set(up ? 0.5 : 0.7);
        this.ankleL.set(0.2);
        this.ankleR.set(0.2);
        for (const h of this.hands) h.curl = 0.4;
      }
    }
    if (player.state !== 'grounded') {
      this.hipShiftTarget.set(0, 0);
      this.gait = 0;
    }
    if (this.getUp < CONFIG.motion.getUpTime * 0.6) {
      // pushing up off the ground: down on one knee, a hand under you
      this.spine.set(0.6);
      this.neck.set(-0.3);
      this.hipL.set(-1.5, 0, -0.08);
      this.kneeL.set(1.8);
      this.ankleL.set(-0.3);
      this.hipR.set(0.2, 0, 0.08);
      this.kneeR.set(1.7);
      this.ankleR.set(0.6);
      this.shoulderL.set(-0.5, 0, -0.45);
      this.shoulderR.set(-0.7, 0, 0.3);
      this.elbowL.set(-0.5);
      this.elbowR.set(-0.2);
    }
    if (player.state === 'landing') {
      // keep the feet planted while the pelvis sways and sinks: bend the knees by the
      // amount that shortens the leg by the drop, tilt the legs against the sway
      const drop = Math.max(0, -this.hipShift.y);
      const kx = Math.sqrt(2 * drop * 5.28);
      for (const [h, k, a] of [
        [this.hipL, this.kneeL, this.ankleL],
        [this.hipR, this.kneeR, this.ankleR],
      ]) {
        k.target.x += kx;
        h.target.x -= 0.47 * kx;
        a.target.x -= 0.53 * kx;
        h.target.z -= this.hipShift.x / 0.82;
        a.target.z += this.hipShift.x / 0.82;
      }
    }
    // locked torso core: the solid chest and back plates allow far less twist and side bend
    this.spine.target.y *= 0.35;
    this.spine.target.z *= 0.35;
    this.pelvis.target.y += this.hipYaw;
    // turn-in inertia: chest and head turn toward the new heading before the hips
    this.spine.target.y += this.turnLead * 0.3;
    this.neck.target.y += this.turnLead * 0.55;
    this.air.bend(player);
    if (player.shaken > 0.01 && (player.state === 'hover' || player.state === 'flight')) {
      // thrown about: arms out to catch himself, legs kicking for balance
      const k = Math.min(1, player.shaken * 1.4) * (player.state === 'hover' ? 1 : 0.7);
      const t = this.time * 11;
      [this.shoulderL, this.shoulderR].forEach((s, i) => {
        const side = i ? 1 : -1;
        s.target.x += (-0.35 + Math.sin(t + i * 2.1) * 0.5) * k;
        s.target.z += side * (0.75 + Math.sin(t * 0.8 + i) * 0.25) * k;
      });
      this.elbowL.target.x -= (0.5 + Math.sin(t * 1.1) * 0.3) * k;
      this.elbowR.target.x -= (0.5 + Math.cos(t * 1.1) * 0.3) * k;
      const kick = Math.sin(t * 0.9) * 0.4;
      this.hipL.target.x += (-0.3 + kick) * k;
      this.hipR.target.x += (-0.3 - kick) * k;
      this.kneeL.target.x += (0.7 - kick) * k;
      this.kneeR.target.x += (0.7 + kick) * k;
      this.spine.target.x += 0.2 * k;
    }
    this.idle.pose(dt, player, player.charging || this.handling.busy(1) || this.handling.busy(-1));

    // weapons and loads; a hand that has neither bends back so its thruster points along the arm
    this.handling.pose(dt, player, flexL, flexR);
  }

  // ---------------------------------------------------------------- balance and feet
  /** Touchdowns bend the knees in proportion to their speed; curbs are smoothed over. */
  private landings(dt: number, player: Player, renderPos: THREE.Vector3) {
    const M = CONFIG.motion;
    const st = player.state;
    const onFeet = st === 'grounded' || st === 'landing';
    const wasOnFeet = this.prevState === 'grounded' || this.prevState === 'landing';
    if (onFeet && !wasOnFeet && this.prevState !== 'rolling' && this.prevState !== 'ragdoll' && this.prevState !== '') {
      const impact = Math.max(0, this.fallSpeed);
      if (st === 'landing') {
        const low = player.landStyle === 'crouch' ? 0.06 + impact * 0.018 : player.landStyle === 'slide' ? 0.34 : 0.34 + impact * 0.005;
        this.heroDip = clamp(low, player.landStyle === 'crouch' ? 0.16 : M.heroDipMin, M.heroDipMax);
      }
      // (a spring kicked at this speed bottoms out at the dip we want)
      else this.crouchVel += Math.min(M.landDipMax, impact * M.landDipPerSpeed) * M.kneeSpring * Math.E;
    }
    const dy = renderPos.y - this.lastY;
    if (onFeet && wasOnFeet && Math.abs(dy) > 0.04 && Math.abs(dy) < 0.45) this.stepOffset -= dy;
    this.stepOffset *= Math.exp(-M.stepSmooth * dt);
    const n = Math.max(1, Math.ceil(dt * 120));
    for (let i = 0; i < n; i++) {
      const h = dt / n;
      this.crouchVel += (-M.kneeSpring * M.kneeSpring * this.crouch - 2 * M.kneeSpring * this.crouchVel) * h;
      this.crouch += this.crouchVel * h;
    }
    this.lastY = renderPos.y;
    this.fallSpeed = -player.vel.y;
    this.prevState = st;
  }

  /** How far the body is sunk right now: knees, the hero landing, the push-off. */
  private crouchDepth(player: Player) {
    const M = CONFIG.motion;
    let d = this.crouch;
    if (player.state === 'landing') {
      // drop fast (not instantly), hold, then rise
      const t = Math.min(1, player.stateTime / player.landTime);
      d += this.heroDip * smooth(Math.min(1, player.stateTime / 0.09)) * (t < 0.6 ? 1 : 1 - smooth((t - 0.6) / 0.4));
      this.crouch = Math.min(this.crouch, 0.05);
    }
    if (player.state === 'grounded') d += 0.13 * this.skid + 0.07 * this.burden;
    if (player.tookOff && player.stateTime < M.takeoffTime) d += M.takeoffDip * Math.sin((Math.PI * player.stateTime) / M.takeoffTime);
    return d;
  }

  /** On foot the whole body leans into speeding up, stopping and turning. */
  private leanBody(dt: number, player: Player) {
    const M = CONFIG.motion;
    if (dt > 0) {
      _v.subVectors(player.vel, this.prevVel).divideScalar(dt).setY(0);
      if (_v.lengthSq() > 120 * 120) _v.setLength(120);
      this.accel.lerp(_v, 1 - Math.exp(-14 * dt));
    }
    this.prevVel.copy(player.vel);
    _v.set(0, 0, 0);
    if (player.state === 'grounded') {
      _v.copy(this.accel).multiplyScalar(M.leanPerAccel);
      const hs = Math.hypot(player.vel.x, player.vel.z);
      if (hs > 0.1) {
        const run = clamp((hs - 7) / 9, 0, 1);
        // (skidding he leans back against it)
        const lean = M.sprintLean * run * (1 - this.skid) - 0.16 * this.skid;
        _v.x += (player.vel.x / hs) * lean;
        _v.z += (player.vel.z / hs) * lean;
      }
      if (_v.length() > M.leanMax) _v.setLength(M.leanMax);
    }
    if (player.state === 'landing' && player.landStyle === 'slide') _v.copy(this.slideDir).multiplyScalar(-0.3 * (1 - smooth(Math.min(1, player.stateTime / player.landTime))));
    this.lean.lerp(_v, 1 - Math.exp(-M.leanRate * dt));
    const a = this.lean.length();
    if (a > 1e-4) _leanQ.setFromAxisAngle(_local.crossVectors(UP_Y, this.lean).normalize(), a);
    else _leanQ.identity();
    this.sway(dt, player);
    const r = this.rock.length();
    if (r > 1e-4) _leanQ.premultiply(_q.setFromAxisAngle(_local.copy(this.rock).divideScalar(r), r));
    this.root.quaternion.multiplyQuaternions(_leanQ, this.baseQ);
  }

  /** Rocked off balance, the body swings back like something heavy on a spring. */
  private sway(dt: number, player: Player) {
    const S = player.state === 'ragdoll' ? 0 : player.shaken * player.shaken;
    const n = Math.max(1, Math.ceil(dt * 120));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      const t = this.time * 7;
      this.rockVel.x += (Math.sin(t) + Math.sin(t * 1.7 + 2)) * 16 * S * h;
      this.rockVel.y += Math.sin(t * 0.8 + 4) * 10 * S * h;
      this.rockVel.z += (Math.sin(t * 1.2 + 1) + Math.sin(t * 2.1)) * 16 * S * h;
      this.rockVel.addScaledVector(this.rock, -85 * h).multiplyScalar(Math.max(0, 1 - 8 * h));
      this.rock.addScaledVector(this.rockVel, h);
    }
    this.rock.clampLength(0, player.state === 'grounded' || player.state === 'landing' ? 0.3 : 0.6);
  }

  /** Shoves the whole body over that way (world), 1 = about 12 degrees; at: where from his middle. */
  shove(dir: THREE.Vector3, force: number, at?: THREE.Vector3) {
    _v.set(0, 0.7, 0);
    if (at && this.lastState !== 'grounded' && this.lastState !== 'landing') _v.multiplyScalar(0.4).add(_local.copy(at).clampLength(0, 0.8));
    this.rockVel.addScaledVector(_v.cross(dir), 4.6 * force).clampLength(0, 6);
  }

  /** Took hold of something: down into the knees for it, then up with it. */
  took(heavy: boolean) {
    this.idle.wake();
    this.crouchVel += heavy ? 5.5 : 2.5;
    this.spine.vel.x += heavy ? 9 : 4;
    this.neck.vel.x -= heavy ? 5 : 2;
  }

  /** The whole body follows a throw through, that way. */
  threw(dir: THREE.Vector3) {
    this.handling.threw();
    this.shove(dir, 1.1);
    this.crouchVel += 2.2;
    // the hips drive it: one leg steps in, the other pushes off behind
    this.hipL.vel.x -= 8;
    this.kneeL.vel.x += 6;
    this.hipR.vel.x += 6;
    this.kneeR.vel.x += 3;
    this.pelvis.vel.y += 4;
  }

  /**
   * Where each boot is. A planted boot is pinned to the spot on the ground; the cycle
   * moves with the distance covered, so the other one arrives just as this one lifts.
   * Standing, the boots step (one at a time) to wherever the body has turned or drifted.
   */
  private updateFeet(dt: number, player: Player, at: THREE.Vector3) {
    const M = CONFIG.motion;
    const moved = Math.hypot(at.x - this.prevFeetAt.x, at.z - this.prevFeetAt.z);
    const mx = at.x - this.prevFeetAt.x;
    const mz = at.z - this.prevFeetAt.z;
    this.prevFeetAt.copy(at);
    const ground = Math.hypot(player.vel.x, player.vel.z);
    if (ground > 2) this.slideDir.set(player.vel.x / ground, 0, player.vel.z / ground);
    this.skid += ((player.state === 'grounded' ? player.skid : 0) - this.skid) * (1 - Math.exp(-14 * dt));
    const set = player.state !== 'grounded' ? 0 : this.handling.heaving ? 1 : player.aimTime > 0 || player.charging ? 0.4 : 0;
    this.brace += (set - this.brace) * (1 - Math.exp(-(set > this.brace ? 16 : 4) * dt));
    this.burden += ((player.hold && player.quick < 1 ? 1 : 0) - this.burden) * (1 - Math.exp(-6 * dt));
    // shooting on the move: the hips turn to run the way you're going while the chest
    // stays on the target (backwards: back-pedal)
    let twist = 0;
    if (player.state === 'grounded' && player.aimTime > 0 && Math.hypot(player.vel.x, player.vel.z) > 0.6) {
      _v.set(player.vel.x, 0, player.vel.z).applyQuaternion(_q.copy(this.baseQ).invert());
      twist = Math.atan2(_v.x, _v.z);
      if (Math.abs(twist) > Math.PI * 0.55) twist -= Math.sign(twist) * Math.PI;
      twist = clamp(twist, -M.hipTwist, M.hipTwist);
    }
    this.hipYaw += (twist - this.hipYaw) * (1 - Math.exp(-12 * dt));
    // the hips' right, on the flat
    _right.set(1, 0, 0).applyAxisAngle(UP_Y, this.hipYaw).applyQuaternion(this.baseQ).setY(0).normalize();

    // sliding: both boots stay down and go along, one dug in ahead; crouched: planted wide
    const crouched = player.state === 'landing';
    const kneels = crouched && player.landStyle === 'fist';
    if (crouched || (player.state === 'grounded' && this.skid > 0.35)) {
      const slides = player.state === 'grounded' || player.landStyle === 'slide';
      const k = crouched && this.legIK === 0 ? 1 : 1 - Math.exp(-13 * dt);
      for (const f of this.feet) {
        const ahead = slides ? (f.side > 0 ? 0.42 : -0.2) : kneels ? (f.side < 0 ? 0.3 : -0.46) : -f.side * 0.14;
        const sx = slides ? this.slideDir.x : -_right.z;
        const sz = slides ? this.slideDir.z : _right.x;
        const wide = M.footApart * (slides || kneels ? 1.25 : 1.35);
        if (moved < 2) {
          f.pos.x += mx;
          f.pos.z += mz;
        }
        f.pos.x += (at.x + _right.x * f.side * wide + sx * ahead - f.pos.x) * k;
        f.pos.z += (at.z + _right.z * f.side * wide + sz * ahead - f.pos.z) * k;
        f.floor = player.floorAt(f.pos.x, f.pos.z, at.y + 0.45, 0.9) ?? at.y;
        // down on one knee: that boot stands on its toes, and comes flat again as he rises
        const up = kneels ? 1 - smooth(clamp((player.stateTime / player.landTime - 0.6) / 0.4, 0, 1)) : 0;
        f.tip = f.side > 0 ? up * 0.95 : 0;
        f.lift = f.lift * (1 - k) + (f.side > 0 ? up * 0.1 * k : 0);
        f.planted = true;
        f.t = 1;
      }
      this.legIK = Math.min(1, this.legIK + dt / M.legBlendTime);
      this.walking = false;
      this.hipDrop *= Math.exp(-14 * dt);
      this.root.position.y -= this.hipDrop * this.legIK;
      return;
    }

    if (player.state !== 'grounded') {
      // follow along under the body, ready for the next touchdown
      for (const f of this.feet) {
        f.pos.set(at.x + _right.x * f.side * M.footApart, at.y, at.z + _right.z * f.side * M.footApart);
        f.floor = at.y;
        f.lift = 0;
        f.planted = true;
        f.t = 1;
      }
      this.legIK = 0;
      this.walking = false;
      this.hipDrop = 0;
      return;
    }
    this.legIK = Math.min(1, this.legIK + dt / M.legBlendTime);
    for (const f of this.feet) f.tip *= Math.exp(-14 * dt);

    const hs = Math.hypot(player.vel.x, player.vel.z);
    const run = clamp((hs - 7) / 9, 0, 1);
    const walking = hs > 0.6 && moved < 2;
    const dx = walking ? player.vel.x / hs : 0;
    const dz = walking ? player.vel.z / hs : 0;
    let apart = M.footApart * this.size;
    if (walking) {
      const cadence =
        hs < 7 ? THREE.MathUtils.lerp(M.cadenceWalk, M.cadenceRun, hs / 7) : THREE.MathUtils.lerp(M.cadenceRun, M.cadenceSprint, run);
      const length = (2 * hs) / cadence;
      // side-stepping: shorter, wider steps so one leg doesn't swing through the other
      const sideways = (this.sideways = Math.abs(dx * _right.x + dz * _right.z));
      apart += M.sideApart * sideways;
      const down = Math.min(M.stanceShare, (M.stanceLength * (1 - M.sideShorten * sideways)) / length);
      const under = down * length; // ground covered while a boot is down
      this.stride.length = length;
      this.stride.down = down;
      this.stride.under = under;
      if (!this.walking) {
        // setting off: a dip to push off from, stand on the left, swing the right
        this.crouchVel += Math.min(1.1, this.accel.length() * 0.02);
        this.cycle = down / 2;
        const r = this.feet[1];
        this.liftOff(r, this.cycle + 0.5, at, dx, dz, apart);
        this.feet[0].planted = true;
      }
      this.cycle = (this.cycle + moved / length) % 1;
      this.feet.forEach((f, i) => {
        const q = (this.cycle + i * 0.5) % 1;
        const homeX = at.x + _right.x * f.side * apart;
        const homeZ = at.z + _right.z * f.side * apart;
        // a boot in the air stays there until the cycle comes round, even as the speed changes
        if (f.planted ? q < down : q < f.phase0) {
          if (!f.planted) {
            f.planted = true;
            const along = under * (0.5 - q / down);
            f.pos.x = homeX + dx * along;
            f.pos.z = homeZ + dz * along;
            if (hs > 2) this.strikeTimer = 0.045;
          }
          f.lift = 0;
          f.t = 1;
          // never let a pinned boot fall out of reach (hard turns)
          const ox = f.pos.x - homeX;
          const oz = f.pos.z - homeZ;
          const o = Math.hypot(ox, oz);
          if (o > 0.56) {
            f.pos.x = homeX + (ox / o) * 0.56;
            f.pos.z = homeZ + (oz / o) * 0.56;
          }
        } else {
          if (f.planted) this.liftOff(f, q, at, dx, dz, apart);
          const span = Math.max(0.05, 1 - f.phase0);
          const t = clamp((q - f.phase0) / span, 0, 1);
          f.t = t;
          // relative to the body: leaves backwards, comes through, reaches ahead and pulls back
          const reach = under / 2;
          const slope = -Math.min(1.2, length * span * 0.3) * (1 - 0.85 * this.sideways);
          const t2 = t * t;
          const t3 = t2 * t;
          let along = (2 * t3 - 3 * t2 + 1) * f.along0 + (t3 - 2 * t2 + t) * slope + (-2 * t3 + 3 * t2) * reach + (t3 - t2) * slope;
          if (run > 0) {
            // sprinting: the boot follows a sprinter's loop instead (joined on smoothly at push-off)
            sprintStep(t, _step);
            const from = (f.along0 - SPRINT_STEP[0][1]) * (1 - smooth(Math.min(1, t * 3)));
            along += (_step.x + from + (reach - SPRINT_STEP[SPRINT_STEP.length - 1][1]) * t2 - along) * run * (1 - this.sideways);
          }
          const side = f.side0 * (1 - smooth(t));
          f.pos.x = homeX + dx * along + _right.x * side;
          f.pos.z = homeZ + dz * along + _right.z * side;
          // up fast and down steeply, so the sole never skims the ground while still travelling
          f.lift = M.liftWalk * Math.min(1, hs / 2) * Math.sqrt(Math.sin(Math.PI * t)) * (1.15 - 0.35 * t);
          if (run > 0) {
            sprintStep(t, _step);
            f.lift += (_step.y - f.lift) * run;
          }
        }
      });
    } else {
      let busy = false;
      for (const f of this.feet) if (f.t < 1) busy = true;
      if (this.walking) {
        // stopping: boots in the air come down where they belong
        for (const f of this.feet) if (!f.planted) this.startStep(f);
        busy = true;
      }
      for (const f of this.feet) {
        // standing ready: one boot a little ahead of the other
        const ahead = -f.side * (M.idleStagger + 0.17 * this.brace);
        const homeX = at.x + _right.x * f.side * M.footApart - _right.z * ahead;
        const homeZ = at.z + _right.z * f.side * M.footApart + _right.x * ahead;
        const off = Math.hypot(f.pos.x - homeX, f.pos.z - homeZ);
        if (f.t >= 1) {
          const other = this.feet[f.side < 0 ? 1 : 0];
          const farther =
            off >= Math.hypot(other.pos.x - (at.x - _right.x * f.side * M.footApart - _right.z * -ahead), other.pos.z - (at.z - _right.z * f.side * M.footApart + _right.x * -ahead));
          if (off > M.stepTrigger && ((!busy && farther) || off > 0.45)) {
            this.startStep(f);
            busy = true;
          }
        }
        if (f.t < 1) {
          f.t = Math.min(1, f.t + dt / M.stepTime);
          const e = smooth(f.t);
          f.pos.x = THREE.MathUtils.lerp(f.from.x, homeX, e);
          f.pos.z = THREE.MathUtils.lerp(f.from.z, homeZ, e);
          f.lift = f.from.y * (1 - e) + 0.08 * Math.sqrt(Math.max(0, Math.sin(Math.PI * f.t)));
          f.planted = f.t >= 1;
        }
      }
    }
    this.walking = walking;

    // ground under each boot, and how low the hips must go for both legs to reach
    let need = walking ? run * M.runCrouch + THREE.MathUtils.lerp(M.stepBounce, M.sprintBounce, run) * Math.min(1, hs / 7) * (0.5 + 0.5 * Math.cos((this.cycle - this.stride.down / 2) * Math.PI * 4)) : 0;
    for (const f of this.feet) {
      const floor = player.floorAt(f.pos.x, f.pos.z, at.y + 0.45, 0.9) ?? at.y;
      f.floor += (floor - f.floor) * (f.planted ? 1 : 1 - Math.exp(-30 * dt));
      const S = this.size;
      _v.set(f.side * RIG.hipX * S, RIG.hipY * S, 0).applyQuaternion(this.root.quaternion).add(this.root.position);
      const h = Math.min(0.6, Math.hypot(f.pos.x - _v.x, f.pos.z - _v.z));
      const v = _v.y - (f.floor + f.lift - RIG.soleY * S);
      const reach = v - Math.sqrt(Math.max(0, LEG_REACH * LEG_REACH * S * S - h * h));
      need = Math.max(need, reach * (f.planted ? 1 : f.t * f.t));
    }
    need = Math.min(need, 0.45);
    this.hipDrop += (need - this.hipDrop) * (1 - Math.exp(-(need > this.hipDrop ? 45 : 14) * dt));
    this.root.position.y -= this.hipDrop * this.legIK;
  }

  private liftOff(f: Foot, phase: number, at: THREE.Vector3, dx: number, dz: number, apart: number) {
    const ox = f.pos.x - at.x - _right.x * f.side * apart;
    const oz = f.pos.z - at.z - _right.z * f.side * apart;
    f.planted = false;
    f.phase0 = phase % 1;
    f.along0 = clamp(ox * dx + oz * dz, -0.55, 0.55);
    f.side0 = clamp(ox * _right.x + oz * _right.z, -0.25, 0.25);
  }

  private startStep(f: Foot) {
    f.from.set(f.pos.x, f.lift, f.pos.z);
    f.t = 0;
    f.planted = false;
  }

  /** Two-bone reach from each hip to its boot (overrides the leg springs on foot). */
  private placeLegs(player: Player) {
    if (this.legIK <= 0 || (player.state !== 'grounded' && player.state !== 'landing') || this.getUp < CONFIG.motion.getUpTime * 0.7) return;
    const a = RIG.thigh;
    const b = RIG.shin;
    // how far the body tips forward, so the soles can stay flat
    _v.set(0, 1, 0).applyQuaternion(this.root.quaternion);
    _local.set(0, 0, 1).applyQuaternion(this.baseQ);
    const tip = Math.asin(clamp(_v.dot(_local), -1, 1));
    this.feet.forEach((f, i) => {
      const hip = i === 0 ? this.hipL : this.hipR;
      const knee = i === 0 ? this.kneeL : this.kneeR;
      const ankle = i === 0 ? this.ankleL : this.ankleR;
      _local.set(f.pos.x, f.floor + f.lift - RIG.soleY * this.size, f.pos.z);
      this.pelvis.obj.worldToLocal(_local).sub(hip.obj.position);
      const len = _local.length();
      // (never quite straight: the knee angle jumps about near full stretch)
      const D = clamp(len, Math.abs(a - b) + 0.12, a + b - 0.01);
      const z = Math.asin(clamp(_local.x / len, -0.6, 0.6));
      const x = Math.atan2(-_local.z, -_local.y) - Math.acos(clamp((a * a + D * D - b * b) / (2 * a * D), -1, 1));
      const bend = Math.acos(clamp((D * D - a * a - b * b) / (2 * a * b), -1, 1));
      // swinging: toe hangs after push-off
      const toe = f.planted ? f.tip : Math.min(1, f.lift * 5) * 0.7 * (1 - f.t);
      const w = this.legIK;
      hip.force(x, 0, z, w);
      knee.force(bend, 0, 0, w);
      ankle.force(-(x + bend) - tip - this.pelvis.angle.x + toe, 0, -z, w);
    });
  }

  /** Take the pose the ragdoll was lying in, to rise from it. */
  private startGetUp(player: Player) {
    const p = player.ragdoll.p;
    player.ragdoll.torsoRotation(this.lyingQ);
    this.lyingPos.copy(p[J.pelvis]).sub(_v.set(0, -0.05, 0).applyQuaternion(this.lyingQ));
    this.getUp = 0;
    this.baseQ.copy(player.bodyRotation(_q));
    this.lean.set(0, 0, 0);
    this.accel.set(0, 0, 0);
    this.crouch = this.crouchVel = this.stepOffset = 0;
    _inv.copy(this.lyingQ).invert();
    const dir = (a: number, b: number, out: THREE.Vector3) => out.subVectors(p[b], p[a]).applyQuaternion(_inv).normalize();
    const limb = (top: Joint, mid: Joint, a: number, b: number, c: number, sign: number) => {
      dir(a, b, _v);
      dir(b, c, _local);
      top.force(clamp(Math.atan2(-_v.z, -_v.y), -2.6, 2.6), 0, Math.asin(clamp(_v.x, -1, 1)), 1);
      mid.force(sign * Math.min(2.3, _v.angleTo(_local)), 0, 0, 1);
    };
    limb(this.hipL, this.kneeL, J.hipL, J.knL, J.ftL, 1);
    limb(this.hipR, this.kneeR, J.hipR, J.knR, J.ftR, 1);
    limb(this.shoulderL, this.elbowL, J.shL, J.elL, J.haL, -1);
    limb(this.shoulderR, this.elbowR, J.shR, J.elR, J.haR, -1);
    this.pelvis.force(0, 0, 0, 1);
    this.spine.force(0, 0, 0, 1);
    dir(J.neck, J.head, _v);
    this.neck.force(Math.atan2(_v.z, _v.y), 0, -Math.asin(clamp(_v.x, -1, 1)), 1);
    this.ankleL.force(0, 0, 0, 1);
    this.ankleR.force(0, 0, 0, 1);
  }

  private risingFromRagdoll() {
    const T = CONFIG.motion.getUpTime;
    if (this.getUp >= T) return;
    const t = this.getUp / T;
    // roll over first, then stand
    _q.copy(this.root.quaternion);
    this.root.quaternion.slerpQuaternions(this.lyingQ, _q, smooth(Math.min(1, t / 0.8)));
    _v.copy(this.root.position);
    this.root.position.lerpVectors(this.lyingPos, _v, smooth(t));
  }

  /** Fingers close toward each hand's curl amount. */
  private updateHands(dt: number) {
    const k = 1 - Math.exp(-14 * dt);
    for (const h of this.hands) {
      h.fingers.forEach((chain, f) => {
        const thumb = f === 4;
        chain.forEach((seg, i) => {
          const amount = h.curl * (thumb ? 0.6 : [0.9, 1.15, 0.85][i]);
          // base of the thumb swings across the palm as the hand closes
          const z = thumb && i === 0 ? -h.side * (0.35 + amount * 0.7) : -h.side * amount;
          seg.rotation.z += (z - seg.rotation.z) * k;
        });
      });
    }
  }

  /** what the launchers point at (null: folded away) */
  launcherAim: THREE.Vector3 | null = null;
  /** The launchers swing up over the shoulders on stiff rams and train on the target. */
  private updateLaunchers(dt: number) {
    this.launcherOut = clamp(this.launcherOut + (this.launcherAim ? dt : -dt) / CONFIG.rockets.deployTime, 0, 1);
    const k = smooth(this.launcherOut);
    let pitch = -Math.PI / 2;
    let yaw = 0;
    if (this.launcherAim && k > 0) {
      this.spineObj.updateWorldMatrix(true, false);
      _local.copy(this.launcherAim).applyMatrix4(_inv4.copy(this.spineObj.matrixWorld).invert()).normalize();
      // (rotation.x turns +Z toward -Y); lying flat in flight, that is straight up along the body
      pitch = clamp(Math.atan2(-_local.y, _local.z), -1.9, 0.45);
      yaw = clamp(Math.atan2(_local.x, Math.hypot(_local.y, _local.z)), -0.7, 0.7);
    }
    this.launchers.forEach((l, i) => {
      const S = this.pods[i];
      // up beside the head standing; laid back over the shoulder when aiming along the body
      const arm = S.arm.step(dt, THREE.MathUtils.lerp(STOWED, clamp(pitch * 0.42, -0.72, 0), k));
      l.arm.rotation.x = arm;
      l.pod.rotation.set(S.pitch.step(dt, THREE.MathUtils.lerp(-Math.PI / 2, pitch, k)) - arm, S.yaw.step(dt, yaw * k), 0);
      // fired, the whole box runs back on its rail
      l.pod.position.set(0, 0, -S.kick.step(dt, 0)).applyQuaternion(l.pod.quaternion).y += LAUNCHER_ARM;
    });
  }

  /** A rocket left that shoulder's launcher. */
  launched(side: number) {
    const S = this.pods[side < 0 ? 0 : 1];
    S.kick.v += 3.2;
    S.pitch.v -= 7;
    S.arm.v -= 3.5;
    // it leans on the shoulder under it
    this.spine.vel.y += side * 2.2;
    this.spine.vel.x -= 1.8;
    this.neck.vel.z -= side * 1.5;
    (side < 0 ? this.shoulderL : this.shoulderR).vel.x += 2.5;
  }

  /**
   * Hit at `at`, going `dir` (world): what was hit gives way, the head and the limbs whip after
   * it. force 1 = nearly knocked out.
   */
  flinch(dir: THREE.Vector3, force: number, at?: THREE.Vector3) {
    if (this.suit.limp) return;
    this.idle.wake();
    _inv.copy(this.root.quaternion).invert();
    _kick.copy(dir).applyQuaternion(_inv).multiplyScalar(Math.min(1.2, force));
    const { x, z } = _kick;
    // off centre it turns him round
    let turn = (Math.random() - 0.5) * force;
    if (at) {
      _local.subVectors(at, this.root.position).applyQuaternion(_inv);
      turn = clamp((_local.z * x - _local.x * z) * 3, -1, 1);
    }
    const any = () => 0.6 + Math.random() * 0.8;
    this.shove(dir, Math.min(1.2, force) * 0.9, at && _hitAt.subVectors(at, this.root.position));
    // (from his middle: which side, how high; the shoulder, arm or leg that caught it is thrown back)
    const sideHit = at ? clamp(_local.x / 0.25, -1, 1) : 0;
    const high = at ? clamp((_local.y + 0.05) / 0.35, -1, 1) : 0;
    const share = (side: number, up: number) => 1 + 1.1 * Math.max(0, side * sideHit) * Math.max(0, up);
    this.spine.vel.x += z * 9;
    this.spine.vel.z -= x * 8;
    this.spine.vel.y += turn * 9;
    this.pelvis.vel.x -= z * 4;
    this.pelvis.vel.y += turn * 4;
    this.neck.vel.x -= z * 9;
    this.neck.vel.z += x * 9;
    this.neck.vel.y -= turn * 6;
    for (const [s, e, side] of [[this.shoulderL, this.elbowL, -1], [this.shoulderR, this.elbowR, 1]] as const) {
      const k = share(side, high);
      s.vel.x += z * 13 * any() * k;
      s.vel.z += side * force * 5 * any() - x * 6 * k;
      e.vel.x -= force * 7 * any() * k;
    }
    for (const [h, k, side] of [[this.hipL, this.kneeL, -1], [this.hipR, this.kneeR, 1]] as const) {
      h.vel.x += z * 8 * any() * share(side, -high);
      h.vel.z -= x * 4;
      k.vel.x += force * 7 * any();
    }
  }

  /**
   * Where a shot of that weapon and hand leaves (see ARMS), on its way to `toward`.
   */
  muzzle(kind: number, hand: number, toward: THREE.Vector3, out: THREE.Vector3) {
    return this.handling.mouth(kind, hand, this.nozzles.find((n) => n.hand === hand)!.anchor, toward, out);
  }

  /** Mouth of a tube: where a rocket leaves, and which way. */
  tube(side: number, i: number, at: THREE.Vector3, dir: THREE.Vector3) {
    const l = this.launchers[side < 0 ? 0 : 1];
    l.rockets[i].getWorldPosition(at);
    return dir.set(0, 0, 1).applyQuaternion(l.pod.getWorldQuaternion(_q));
  }

  // ---------------------------------------------------------------- suit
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
    // air brakes: the flaps follow the suit's air brake setting on stiff hydraulics, and
    // buffet in the airflow when open at speed
    const ab = player.airbrake;
    const buffet = ab * Math.min(1, player.speed / 80) + (player.stalling ? 0.6 : 0);
    // in between they trim: the ones on the inside of a turn lift, more so the harder he pulls,
    // and the ones on the back open a crack to let the heat out after a hard run
    const { steer, pull } = this.air;
    const eased = player.powered && !player.boosting && this.flameAmount < 1.7;
    this.venting = eased && this.heat > (this.venting ? 0.32 : 0.55) ? this.heat : 0;
    const trim = (i: number, most: number) => Math.max(0, (i % 2 ? 1 : -1) * steer) * most + pull * most * 0.3;
    this.airbrakes.forEach((b, bi) => {
      const crack = bi < 2 ? trim(bi, 0.4) : Math.max(trim(bi, 0.3), this.venting * 0.3);
      const target = Math.max(ab * b.flap.max, crack) + Math.sin(this.time * 41 + b.seed) * 0.025 * buffet + Math.sin(this.time * 23 + b.seed * 2) * 0.02 * buffet;
      const n = Math.max(1, Math.ceil(dt * 120));
      for (let i = 0; i < n; i++) {
        b.vel += (420 * (target - b.angle) - 2 * Math.sqrt(420) * 0.75 * b.vel) * (dt / n);
        b.angle = Math.max(0, b.angle + b.vel * (dt / n));
      }
      b.flap.pivot.quaternion.setFromAxisAngle(b.flap.axis, b.angle);
    });
    // calf flaps open with them (and sit slightly open while hovering)
    const flap = Math.max(ab * 1.05, player.state === 'hover' ? 0.12 : 0);
    this.flaps.forEach((f, i) => (f.rotation.x += (flap + trim(i, 0.55) + (player.stalling ? Math.random() * 0.15 : 0) - f.rotation.x) * k));

    // suit lights: bright when the thrusters run, dim when they're off
    const target = player.powered ? 1.4 + this.flameAmount * 0.45 + this.ignitionKick : 0.55;
    this.glowLevel += (target - this.glowLevel) * Math.min(1, dt * 6);
    this.setGlow(this.glowLevel * this.lightFlicker);

    // wing blades: folded down the back, swing out once you're flying at speed
    if (this.wings[0].g.visible) {
      const want = player.state === 'flight' && player.speed > 22 ? (player.airbrake > 0.5 ? 0.55 : 1) : 0;
      this.wingDeploy += (want - this.wingDeploy) * Math.min(1, dt * 3.5);
      const d = THREE.MathUtils.smoothstep(this.wingDeploy, 0, 1);
      const flutter = d * Math.sin(this.time * 31) * 0.01 * Math.min(1, player.speed / 90);
      for (const w of this.wings) {
        w.g.rotation.set(THREE.MathUtils.lerp(0.25, 0.05, d), w.side * THREE.MathUtils.lerp(0.35, -0.25, d), w.side * (THREE.MathUtils.lerp(-1.45, 0.08, d) + flutter));
      }
    }

    // energy flowing along the light strips, faster with more thrust
    const pulseMap = this.M.pulse.emissiveMap;
    if (pulseMap) pulseMap.offset.y -= dt * (0.35 + this.flameAmount * 0.6);

    // nozzle rims heat up orange under hard thrust and take a while to cool
    const hot = player.powered ? THREE.MathUtils.clamp((this.flameAmount - 0.7) / 2.2, 0, 1) : 0;
    this.heat += (hot - this.heat) * Math.min(1, dt * (hot > this.heat ? 0.9 : this.venting ? 0.7 : 0.3));
    this.M.heat.emissiveIntensity = this.heat * this.heat * 3;
    for (const h of this.halos) {
      const mat = h.sprite.material;
      if (h.kind === 'thrust') {
        const on = h.flame?.visible ?? false;
        const a = this.flameAmount + this.ignitionKick;
        mat.opacity = on ? Math.min(0.9, 0.25 + a * 0.22) : 0;
        h.sprite.scale.setScalar(h.base * (0.8 + a * 0.25) * (0.92 + Math.random() * 0.16));
      } else {
        mat.opacity = 0.07 * this.glowLevel;
        h.sprite.scale.setScalar(h.base * (1 + Math.sin(this.time * 3) * 0.05));
      }
    }
  }

  private setGlow(level: number) {
    this.M.glow.emissiveIntensity = 1.0 * level;
    this.M.pulse.emissiveIntensity = 1.1 * level;
    // the eyes stay lit; the reactor breathes on a slow sine and brightens with thrust
    this.M.visor.emissiveIntensity = 3.2 + level * 0.5;
    this.M.core.emissiveIntensity = (2.6 + level * 0.7) * (1 + 0.14 * Math.sin(this.time * 2.4));
  }

  private updateFlames(dt: number, player: Player) {
    this.ignitionKick = Math.max(0, this.ignitionKick - dt * 3.5);
    const target = player.powered ? Math.max(0.35, player.thrust) : 0;
    this.flameAmount += (target - this.flameAmount) * Math.min(1, dt * 12);
    const a = this.flameAmount + this.ignitionKick * 1.6;
    const on = a > 0.05 && player.powered;
    const packOn = this.pack.visible && player.boosting && player.state === 'flight';
    for (let ni = 0; ni < this.nozzles.length; ni++) {
      const n = this.nozzles[ni];
      // the hand that's aiming a blast isn't thrusting; the pack only lights on boost
      n.active = on && !((n.hand === 1 || n.hand === -1) && this.handling.busy(n.hand)) && (n.hand !== 2 || packOn);
      // a damaged thruster sputters: drops out for a moment now and then
      const hp = this.nozzleHealth[ni] ?? 1;
      if (n.active && hp < 0.7 && Math.random() < (0.7 - hp) * 0.35) n.active = false;
      n.flame.visible = n.active;
      if (!n.active) continue;
      // turbulent flicker, different for every nozzle
      const ph = n.anchor.id * 1.7;
      const flicker = 0.85 + Math.sin(this.time * 47 + ph) * 0.07 + Math.sin(this.time * 31 + ph * 2) * 0.05 + Math.random() * 0.12;
      // compact, hot jets: length grows gently with thrust and is capped
      const len = Math.min(0.85, (0.2 + a * 0.15) * flicker * (player.boosting ? 1.3 : 1)) * (n.hand === 2 ? 1.5 : 1);
      const width = 0.8 + a * 0.1 + this.ignitionKick * 0.6;
      const power = (0.55 + a * 0.4) * flicker;
      n.plume.set(len, power, player.boosting ? 1 : 0, width, this.time);
    }
  }

  /** The light of the jets on the suit and whatever is near, flickering with them. */
  shine(glows: Glows, r: number, g: number, b: number) {
    let lit = 0;
    for (const n of this.nozzles) if (n.active) lit++;
    if (!lit) return;
    const k = Math.min(1, 0.45 + this.flameAmount * 0.35) * (0.88 + Math.random() * 0.12) * Math.min(1, lit / 2);
    _shine.set(0, -1.1, 0).applyQuaternion(this.root.quaternion).add(this.root.position);
    glows.lamp(_shine, r * k, g * k, b * k, 9 + this.flameAmount * 3);
  }

  // ---------------------------------------------------------------- ragdoll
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
