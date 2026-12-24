/**
 * A tiny software rasterizer for preview pictures: draws every visible mesh of a scene
 * (instances included) into a buffer of positions, normals and colours, to be shaded by
 * the caller. Slow, but it needs no GPU.
 */
import * as THREE from 'three';
import type { Batch } from '../src/world/Batch';

export interface Hit {
  mesh: THREE.Mesh;
  mat: THREE.MeshStandardMaterial;
  inst: number;
}
export interface Frame {
  W: number;
  H: number;
  /** distance along the view direction; Infinity = sky */
  depth: Float32Array;
  hit: (Hit | null)[];
  /** world position, normal, colour (material x vertex), instance colour, prop kind */
  pos: Float32Array;
  nor: Float32Array;
  col: Float32Array;
  tint: Float32Array;
  kind: Float32Array;
}

export function rasterize(scene: THREE.Scene, cam: THREE.PerspectiveCamera, W: number, H: number, maxInstance = 400): Frame {
  const N = W * H;
  const F: Frame = {
    W, H,
    depth: new Float32Array(N).fill(Infinity),
    hit: new Array(N).fill(null),
    pos: new Float32Array(N * 3), nor: new Float32Array(N * 3), col: new Float32Array(N * 3), tint: new Float32Array(N * 3), kind: new Float32Array(N),
  };
  scene.updateMatrixWorld(true);
  cam.updateMatrixWorld(true);
  const view = cam.matrixWorldInverse;
  const fy = H / 2 / Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2);
  const near = 0.1;
  const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, view));
  const m = new THREE.Matrix4();
  const mi = new THREE.Matrix4();
  const mv = new THREE.Matrix4();
  const nm = new THREE.Matrix3();
  const sphere = new THREE.Sphere();
  const v = new THREE.Vector3();

  // one vertex: view xyz, world xyz, normal xyz, colour rgb, kind
  const S = 13;
  const draw = (hit: Hit, tint: number[]) => {
    const g = hit.mesh.geometry;
    const P = g.getAttribute('position');
    const NN = g.getAttribute('normal');
    const C = hit.mat.vertexColors ? g.getAttribute('color') : undefined;
    const K = g.getAttribute('aKind');
    if (!NN) return;
    const base = hit.mat.color;
    nm.getNormalMatrix(m);
    mv.multiplyMatrices(view, m);
    const vs = new Float32Array(P.count * S);
    for (let i = 0; i < P.count; i++) {
      const o = i * S;
      v.fromBufferAttribute(P, i).applyMatrix4(mv);
      vs[o] = v.x; vs[o + 1] = v.y; vs[o + 2] = -v.z;
      v.fromBufferAttribute(P, i).applyMatrix4(m);
      vs[o + 3] = v.x; vs[o + 4] = v.y; vs[o + 5] = v.z;
      v.fromBufferAttribute(NN, i).applyMatrix3(nm).normalize();
      vs[o + 6] = v.x; vs[o + 7] = v.y; vs[o + 8] = v.z;
      vs[o + 9] = base.r * (C ? C.getX(i) : 1);
      vs[o + 10] = base.g * (C ? C.getY(i) : 1);
      vs[o + 11] = base.b * (C ? C.getZ(i) : 1);
      vs[o + 12] = K ? K.getX(i) : 2;
    }
    const idx = g.index;
    const n = idx ? idx.count : P.count;
    const side = hit.mat.side;
    for (let t = 0; t < n; t += 3) {
      const tri = [0, 1, 2].map((k) => (idx ? idx.getX(t + k) : t + k) * S);
      const inF = tri.map((o) => vs[o + 2] > near);
      const count = +inF[0] + +inF[1] + +inF[2];
      if (!count) continue;
      let poly: Float32Array[] = tri.map((o) => vs.subarray(o, o + S));
      if (count < 3) {
        const out: Float32Array[] = [];
        for (let k = 0; k < 3; k++) {
          const a = poly[k];
          const b = poly[(k + 1) % 3];
          if (a[2] > near) out.push(a);
          if (a[2] > near !== b[2] > near) {
            const f = (near + 1e-4 - a[2]) / (b[2] - a[2]);
            out.push(Float32Array.from(a, (x, j) => x + (b[j] - x) * f));
          }
        }
        poly = out;
      }
      for (let k = 1; k + 1 < poly.length; k++) fill(poly[0], poly[k], poly[k + 1], hit, tint, side);
    }
  };
  const fill = (a: Float32Array, b: Float32Array, c: Float32Array, hit: Hit, tint: number[], side: THREE.Side) => {
    const ax = W / 2 + (a[0] / a[2]) * fy, ay = H / 2 - (a[1] / a[2]) * fy;
    const bx = W / 2 + (b[0] / b[2]) * fy, by = H / 2 - (b[1] / b[2]) * fy;
    const cx = W / 2 + (c[0] / c[2]) * fy, cy = H / 2 - (c[1] / c[2]) * fy;
    const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay); // < 0: facing the camera (y down)
    if (area === 0 || (side === THREE.FrontSide && area > 0) || (side === THREE.BackSide && area < 0)) return;
    const x0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 0.5)), x1 = Math.min(W - 1, Math.floor(Math.max(ax, bx, cx) - 0.5));
    const y0 = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.5)), y1 = Math.min(H - 1, Math.floor(Math.max(ay, by, cy) - 0.5));
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5, py = y + 0.5;
        const wb = ((px - ax) * (cy - ay) - (cx - ax) * (py - ay)) / area;
        const wc = ((bx - ax) * (py - ay) - (px - ax) * (by - ay)) / area;
        const wa = 1 - wb - wc;
        if (wa < 0 || wb < 0 || wc < 0) continue;
        const ia = wa / a[2], ib = wb / b[2], ic = wc / c[2];
        const z = 1 / (ia + ib + ic);
        const i = y * W + x;
        if (z >= F.depth[i]) continue;
        F.depth[i] = z;
        F.hit[i] = hit;
        const at = (k: number) => (a[k] * ia + b[k] * ib + c[k] * ic) * z;
        for (let k = 0; k < 3; k++) {
          F.pos[i * 3 + k] = at(3 + k);
          F.nor[i * 3 + k] = at(6 + k);
          F.col[i * 3 + k] = at(9 + k);
          F.tint[i * 3 + k] = tint[k];
        }
        F.kind[i] = a[12];
      }
  };

  const c = new THREE.Color();
  scene.traverseVisible((o) => {
    const mesh = o as THREE.InstancedMesh;
    const mat = mesh.material as THREE.MeshStandardMaterial;
    if (!mesh.isMesh || Array.isArray(mat) || !(mat as THREE.Material as THREE.MeshStandardMaterial).isMeshStandardMaterial || mat.transparent) return;
    const batch = mesh.userData.batch as Batch | undefined;
    if (batch) {
      const proxies = new Map<number, THREE.Mesh>();
      for (const [shape, copy] of batch.inRange()) {
        let one = proxies.get(shape);
        if (!one) proxies.set(shape, (one = new THREE.Mesh(batch.geometryOf(shape), mat)));
        if (!one.geometry.boundingSphere) one.geometry.computeBoundingSphere();
        batch.matrixOf(copy, m);
        sphere.copy(one.geometry.boundingSphere!).applyMatrix4(m);
        if (!(sphere.radius > 0) || !frustum.intersectsSphere(sphere)) continue;
        if (sphere.radius < 8 && sphere.center.distanceTo(cam.position) > maxInstance) continue;
        batch.colorOf(copy, c);
        draw({ mesh: one, mat, inst: copy }, [c.r, c.g, c.b]);
      }
      return;
    }
    if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
    const count = mesh.isInstancedMesh ? mesh.count : 1;
    for (let k = 0; k < count; k++) {
      m.copy(mesh.matrixWorld);
      let tint = [1, 1, 1];
      if (mesh.isInstancedMesh) {
        mesh.getMatrixAt(k, mi);
        m.multiply(mi);
        if (mesh.instanceColor) {
          mesh.getColorAt(k, c);
          tint = [c.r, c.g, c.b];
        }
      }
      sphere.copy(mesh.geometry.boundingSphere!).applyMatrix4(m);
      if (!(sphere.radius > 0) || !frustum.intersectsSphere(sphere)) continue;
      if (mesh.isInstancedMesh && sphere.radius < 8 && sphere.center.distanceTo(cam.position) > maxInstance) continue;
      draw({ mesh, mat, inst: k }, tint);
    }
  });
  return F;
}
