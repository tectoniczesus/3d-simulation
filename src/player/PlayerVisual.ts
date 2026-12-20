import * as THREE from 'three';
import { CONFIG } from '../config';
import type { Player } from './Player';
import { J } from './Ragdoll';

const UP = new THREE.Vector3(0, 1, 0);
const _up = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _rollQ = new THREE.Quaternion();
const AXIS_X = new THREE.Vector3(1, 0, 0);
const _center = new THREE.Vector3();

/** Body center height above the feet. */
const CENTER = 0.95;

/**
 * Placeholder hero: simple shapes with procedural poses per state.
 * (Phase 2 will swap this for a rigged, animated model.)
 * Local axes: +Y = head, +Z = facing direction.
 */
export class PlayerVisual {
  readonly root = new THREE.Group();
  readonly rope: THREE.Line;
  private ropeGeo: THREE.BufferGeometry;
  private armL = new THREE.Group();
  private armR = new THREE.Group();
  private legL = new THREE.Group();
  private legR = new THREE.Group();
  private handR = new THREE.Object3D();
  private torso: THREE.Mesh;
  private runPhase = 0;
  private time = 0;

  // ragdoll body (separate meshes placed between the ragdoll's joints)
  private ragdollGroup = new THREE.Group();
  private ragTorso = new THREE.Group();
  private ragHead = new THREE.Group();
  private ragGloveL: THREE.Mesh;
  private ragGloveR: THREE.Mesh;
  private ragBones: { a: number; b: number; mesh: THREE.Mesh }[] = [];
  private wasRagdoll = false;

  constructor(scene: THREE.Scene) {
    const suit = new THREE.MeshStandardMaterial({ color: 0x1f8a8c, roughness: 0.5 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x1b1e2b, roughness: 0.6 });
    const accent = new THREE.MeshStandardMaterial({ color: 0xff8a1f, roughness: 0.4, emissive: 0x401800 });
    const eyeMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xaaffff, emissiveIntensity: 0.6 });

    this.torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.24, 0.45, 4, 10), suit);
    this.torso.position.y = 0.2;
    const belt = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.25, 0.08, 12), accent);
    belt.position.y = -0.05;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.19, 16, 12), dark);
    head.position.y = 0.72;
    const eyeGeo = new THREE.BoxGeometry(0.09, 0.05, 0.04);
    const eyeL = new THREE.Mesh(eyeGeo, eyeMat);
    eyeL.position.set(-0.07, 0.74, 0.16);
    eyeL.rotation.z = 0.25;
    const eyeR = new THREE.Mesh(eyeGeo, eyeMat);
    eyeR.position.set(0.07, 0.74, 0.16);
    eyeR.rotation.z = -0.25;
    const chest = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.06, 0.03), accent);
    chest.position.set(0, 0.38, 0.24);

    const limb = (len: number, r: number, mat: THREE.Material) => {
      const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, len, 4, 8), mat);
      m.position.y = -len / 2 - r / 2;
      m.castShadow = true;
      return m;
    };
    this.armL.position.set(-0.33, 0.45, 0);
    this.armR.position.set(0.33, 0.45, 0);
    this.armL.add(limb(0.5, 0.08, suit));
    this.armR.add(limb(0.5, 0.08, suit));
    const gloveGeo = new THREE.SphereGeometry(0.09, 8, 6);
    const gloveL = new THREE.Mesh(gloveGeo, dark);
    gloveL.position.y = -0.66;
    const gloveR = new THREE.Mesh(gloveGeo, dark);
    gloveR.position.y = -0.66;
    this.armL.add(gloveL);
    this.armR.add(gloveR);
    this.handR.position.y = -0.7;
    this.armR.add(this.handR);

    this.legL.position.set(-0.13, -0.12, 0);
    this.legR.position.set(0.13, -0.12, 0);
    this.legL.add(limb(0.62, 0.1, dark));
    this.legR.add(limb(0.62, 0.1, dark));

    for (const m of [this.torso, belt, head, chest]) m.castShadow = true;
    this.root.add(this.torso, belt, head, eyeL, eyeR, chest, this.armL, this.armR, this.legL, this.legR);
    scene.add(this.root);

    // --- ragdoll version of the same body
    const rt = new THREE.Mesh(this.torso.geometry, suit);
    const rBelt = belt.clone();
    rBelt.position.y = -0.275;
    const rChest = chest.clone();
    rChest.position.set(0, 0.155, 0.24);
    this.ragTorso.add(rt, rBelt, rChest);
    const rHead = head.clone();
    rHead.position.set(0, 0, 0);
    const rEyeL = eyeL.clone();
    rEyeL.position.set(-0.07, 0.02, 0.16);
    const rEyeR = eyeR.clone();
    rEyeR.position.set(0.07, 0.02, 0.16);
    this.ragHead.add(rHead, rEyeL, rEyeR);
    const bone = (a: number, b: number, len: number, r: number, mat: THREE.Material) => {
      const mesh = new THREE.Mesh(new THREE.CapsuleGeometry(r, len, 4, 8), mat);
      mesh.castShadow = true;
      this.ragBones.push({ a, b, mesh });
      this.ragdollGroup.add(mesh);
    };
    bone(J.shL, J.elL, 0.25, 0.08, suit);
    bone(J.elL, J.haL, 0.25, 0.075, suit);
    bone(J.shR, J.elR, 0.25, 0.08, suit);
    bone(J.elR, J.haR, 0.25, 0.075, suit);
    bone(J.hipL, J.knL, 0.3, 0.1, dark);
    bone(J.knL, J.ftL, 0.28, 0.09, dark);
    bone(J.hipR, J.knR, 0.3, 0.1, dark);
    bone(J.knR, J.ftR, 0.28, 0.09, dark);
    this.ragGloveL = new THREE.Mesh(gloveGeo, dark);
    this.ragGloveR = new THREE.Mesh(gloveGeo, dark);
    for (const m of [rt, rHead, this.ragGloveL, this.ragGloveR]) m.castShadow = true;
    this.ragdollGroup.add(this.ragTorso, this.ragHead, this.ragGloveL, this.ragGloveR);
    this.ragdollGroup.visible = false;
    scene.add(this.ragdollGroup);

    this.ropeGeo = new THREE.BufferGeometry();
    this.ropeGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    this.rope = new THREE.Line(this.ropeGeo, new THREE.LineBasicMaterial({ color: 0xf2f2f2 }));
    this.rope.frustumCulled = false;
    this.rope.visible = false;
    scene.add(this.rope);
  }

  update(dt: number, player: Player, renderPos: THREE.Vector3) {
    if (player.state === 'ragdoll') {
      this.root.visible = false;
      this.rope.visible = false;
      this.ragdollGroup.visible = true;
      this.updateRagdoll(player);
      this.wasRagdoll = true;
      return;
    }
    if (this.wasRagdoll) {
      // getting up: start from the way the ragdoll was lying and rotate upright
      this.wasRagdoll = false;
      this.root.visible = true;
      this.ragdollGroup.visible = false;
      player.ragdoll.torsoRotation(this.root.quaternion);
    }

    _center.set(renderPos.x, renderPos.y + CENTER, renderPos.z);
    player.bodyRotation(_q);
    if (player.state === 'rolling') {
      // forward roll: spin around the shoulder axis and duck low
      const t = Math.min(1, player.stateTime / CONFIG.fall.rollDuration);
      _q.multiply(_rollQ.setFromAxisAngle(AXIS_X, t * Math.PI * 2));
      _center.y -= 0.45 * Math.sin(Math.PI * t);
      this.root.quaternion.copy(_q);
    } else {
      this.root.quaternion.slerp(_q, 1 - Math.exp(-14 * dt));
    }
    this.root.position.copy(_center);

    this.time += dt;
    this.pose(dt, player);
    this.updateRope(player);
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
      _up.subVectors(b, a).normalize();
      bone.mesh.quaternion.setFromUnitVectors(UP, _up);
    }
    this.ragGloveL.position.copy(p[J.haL]);
    this.ragGloveR.position.copy(p[J.haR]);
  }

  private pose(dt: number, player: Player) {
    const k = 1 - Math.exp(-14 * dt);
    const set = (g: THREE.Group, x: number, z = 0) => {
      g.rotation.x += (x - g.rotation.x) * k;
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
        set(this.armL, s * 0.9, -0.1);
        set(this.armR, -s * 0.9, 0.1);
        break;
      }
      case 'swinging':
        set(this.armR, -Math.PI + 0.15, 0.25); // reaching up the web
        set(this.armL, 0.4, -0.7);
        set(this.legL, 0.5);
        set(this.legR, -0.2);
        break;
      case 'wallrun': {
        const climbing = Math.abs(player.wall.climbInput) + Math.abs(player.wall.alongInput) > 0.1;
        if (climbing) this.runPhase += dt * 9;
        const s = Math.sin(this.runPhase);
        set(this.armL, -2.4 + s * 0.6, -0.3);
        set(this.armR, -2.4 - s * 0.6, 0.3);
        set(this.legL, -0.9 - s * 0.5);
        set(this.legR, -0.9 + s * 0.5);
        break;
      }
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
      case 'diving':
        set(this.armL, 0.2, -0.15);
        set(this.armR, 0.2, 0.15);
        set(this.legL, 0.1);
        set(this.legR, 0.1);
        break;
      case 'zipping':
        set(this.armL, -1.5, -0.1);
        set(this.armR, -1.5, 0.1);
        set(this.legL, 0.4);
        set(this.legR, 0.6);
        break;
      default: {
        // airborne: tuck if going up, spread if falling
        const up = player.vel.y > 0;
        set(this.armL, up ? -0.6 : -0.2, -1.2);
        set(this.armR, up ? -0.6 : -0.2, 1.2);
        set(this.legL, up ? -1.0 : -0.3);
        set(this.legR, up ? 0.3 : 0.2);
      }
    }
  }

  private updateRope(player: Player) {
    let target: THREE.Vector3 | null = null;
    if (player.state === 'swinging') target = player.swing.attachPoint;
    else if (player.state === 'zipping') target = player.zipTarget;
    this.rope.visible = target !== null;
    if (!target) return;
    this.root.updateMatrixWorld(true);
    const hand = this.handR.getWorldPosition(_up);
    const arr = this.ropeGeo.attributes.position as THREE.BufferAttribute;
    arr.setXYZ(0, hand.x, hand.y, hand.z);
    arr.setXYZ(1, target.x, target.y, target.z);
    arr.needsUpdate = true;
  }
}
