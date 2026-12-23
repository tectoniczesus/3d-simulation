import * as THREE from 'three';

/** Axis-aligned box. All city collision is made of these. */
export interface AABB {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

export interface RayHit {
  dist: number;
  point: THREE.Vector3;
  normal: THREE.Vector3;
  /** index into world.boxes, or -1 for the ground plane */
  box: number;
  /** the ground that was hit is the sea */
  water: boolean;
}

export interface Contacts {
  ground: boolean;
  ceiling: boolean;
  wall: boolean;
  /** average horizontal normal of the walls touched this step */
  wallNormal: THREE.Vector3;
  /** highest top (y) of the boxes touched as walls this step (for vaulting small ledges) */
  wallTop: number;
}

export function makeRayHit(): RayHit {
  return { dist: 0, point: new THREE.Vector3(), normal: new THREE.Vector3(), box: -1, water: false };
}

export function makeContacts(): Contacts {
  return { ground: false, ceiling: false, wall: false, wallNormal: new THREE.Vector3(), wallTop: -Infinity };
}

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);

/**
 * Collision world: a list of boxes plus a uniform grid on the XZ plane so
 * we only test boxes near the player / along a ray. Ground is the plane y = 0 on the
 * land (a square of half-size landHalf); outside it is the sea, whose surface is solid
 * at y = WATER_Y.
 */
export const WATER_Y = -0.8;
/** boxes this low can be stepped onto (curbs) */
const STEP_HEIGHT = 0.3;

export class World {
  readonly boxes: AABB[] = [];
  /** half-size of the land square; outside it is open water */
  landHalf = Infinity;

  isWater(x: number, z: number) {
    return Math.abs(x) > this.landHalf || Math.abs(z) > this.landHalf;
  }

  groundY(x: number, z: number) {
    return this.isWater(x, z) ? WATER_Y : 0;
  }
  private grid = new Map<number, number[]>();
  private stamps: number[] = [];
  private stamp = 0;

  constructor(private cellSize = 25) {}

  /** top of the highest box: rays above it can't hit anything but sky */
  maxY = -Infinity;

  addBox(b: AABB): number {
    this.maxY = Math.max(this.maxY, b.maxY);
    const index = this.boxes.length;
    this.boxes.push(b);
    this.stamps.push(0);
    const x0 = Math.floor(b.minX / this.cellSize);
    const x1 = Math.floor(b.maxX / this.cellSize);
    const z0 = Math.floor(b.minZ / this.cellSize);
    const z1 = Math.floor(b.maxZ / this.cellSize);
    for (let x = x0; x <= x1; x++) {
      for (let z = z0; z <= z1; z++) {
        const key = this.key(x, z);
        let cell = this.grid.get(key);
        if (!cell) this.grid.set(key, (cell = []));
        cell.push(index);
      }
    }
    return index;
  }

  private key(x: number, z: number) {
    return (x + 32768) * 65536 + (z + 32768);
  }

  /** Calls fn once for each box whose grid cells overlap the XZ rectangle. */
  query(minX: number, minZ: number, maxX: number, maxZ: number, fn: (b: AABB, i: number) => void) {
    const s = ++this.stamp;
    const x0 = Math.floor(minX / this.cellSize);
    const x1 = Math.floor(maxX / this.cellSize);
    const z0 = Math.floor(minZ / this.cellSize);
    const z1 = Math.floor(maxZ / this.cellSize);
    for (let x = x0; x <= x1; x++) {
      for (let z = z0; z <= z1; z++) {
        const cell = this.grid.get(this.key(x, z));
        if (!cell) continue;
        for (const i of cell) {
          if (this.stamps[i] === s) continue;
          this.stamps[i] = s;
          fn(this.boxes[i], i);
        }
      }
    }
  }

  /**
   * Push a vertical capsule (feet at pos, given radius/height) out of every box
   * and the ground, and cancel the velocity going into what it hit.
   */
  resolveCapsule(pos: THREE.Vector3, vel: THREE.Vector3, r: number, h: number, out: Contacts) {
    out.ground = false;
    out.ceiling = false;
    out.wall = false;
    out.wallNormal.set(0, 0, 0);
    out.wallTop = -Infinity;

    for (let iter = 0; iter < 4; iter++) {
      let moved = false;
      this.query(pos.x - r, pos.z - r, pos.x + r, pos.z + r, (b) => {
        if (pos.y + h < b.minY || pos.y > b.maxY) return;
        // low steps (curbs): stand up onto them instead of being stopped
        const step = b.maxY - pos.y;
        // (not while still rising: a hop clears the lip by itself)
        if (step > 0 && step <= STEP_HEIGHT && b.minY <= pos.y + 0.01 && vel.y <= 0.5) {
          const ox = pos.x - clamp(pos.x, b.minX, b.maxX);
          const oz = pos.z - clamp(pos.z, b.minZ, b.maxZ);
          // (the same reach as a wall contact, so a curb never deflects you into the air)
          if (ox * ox + oz * oz < r * r) {
            pos.y = b.maxY;
            if (vel.y < 0) vel.y = 0;
            out.ground = true;
            moved = true;
            return;
          }
        }
        const y0 = pos.y + r;
        const y1 = pos.y + h - r;
        // closest point between the capsule's core segment and the box
        const cx = clamp(pos.x, b.minX, b.maxX);
        const cz = clamp(pos.z, b.minZ, b.maxZ);
        let sy: number;
        let by: number;
        if (y1 < b.minY) {
          sy = y1;
          by = b.minY;
        } else if (y0 > b.maxY) {
          sy = y0;
          by = b.maxY;
        } else {
          sy = by = Math.max(y0, b.minY);
        }
        const dx = pos.x - cx;
        const dy = sy - by;
        const dz = pos.z - cz;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= r * r) return;

        let nx = 0;
        let ny = 0;
        let nz = 0;
        let pen = 0;
        if (d2 > 1e-10) {
          const d = Math.sqrt(d2);
          nx = dx / d;
          ny = dy / d;
          nz = dz / d;
          pen = r - d;
        } else {
          // core segment is inside the box: push out along the shallowest side
          const options: [number, number, number, number][] = [
            [pos.x - b.minX + r, -1, 0, 0],
            [b.maxX - pos.x + r, 1, 0, 0],
            [pos.z - b.minZ + r, 0, 0, -1],
            [b.maxZ - pos.z + r, 0, 0, 1],
            [b.maxY - pos.y, 0, 1, 0],
            [pos.y + h - b.minY, 0, -1, 0],
          ];
          let best = options[0];
          for (const o of options) if (o[0] < best[0]) best = o;
          [pen, nx, ny, nz] = best;
        }

        pos.x += nx * pen;
        pos.y += ny * pen;
        pos.z += nz * pen;
        const vn = vel.x * nx + vel.y * ny + vel.z * nz;
        if (vn < 0) {
          vel.x -= nx * vn;
          vel.y -= ny * vn;
          vel.z -= nz * vn;
        }
        if (ny > 0.7) out.ground = true;
        else if (ny < -0.7) out.ceiling = true;
        else if (Math.abs(ny) < 0.5) {
          out.wall = true;
          out.wallNormal.x += nx;
          out.wallNormal.z += nz;
          if (b.maxY > out.wallTop) out.wallTop = b.maxY;
        }
        moved = true;
      });
      if (!moved) break;
    }

    const gy = this.groundY(pos.x, pos.z);
    if (pos.y < gy) {
      pos.y = gy;
      if (vel.y < 0) vel.y = 0;
      out.ground = true;
    }
    if (out.wall) {
      out.wallNormal.y = 0;
      if (out.wallNormal.lengthSq() < 1e-6) out.wall = false;
      else out.wallNormal.normalize();
    }
  }

  /**
   * Top of the highest thing to stand on under (x, z) within radius r, no higher than
   * fromY and no more than drop below it. Null if there is nothing that near.
   */
  floorY(x: number, z: number, r: number, fromY: number, drop: number): number | null {
    let best = -Infinity;
    const gy = this.groundY(x, z);
    if (gy <= fromY + 1e-3) best = gy;
    this.query(x - r, z - r, x + r, z + r, (b) => {
      if (b.maxY > fromY + 1e-3 || b.maxY <= best) return;
      const ox = x - clamp(x, b.minX, b.maxX);
      const oz = z - clamp(z, b.minZ, b.maxZ);
      if (ox * ox + oz * oz < r * r) best = b.maxY;
    });
    return best >= fromY - drop ? best : null;
  }

  /**
   * Push a sphere out of every box and the ground (used by the ragdoll).
   * Returns true if it touched something; outNormal = the last push direction.
   */
  resolveSphere(p: THREE.Vector3, r: number, outNormal: THREE.Vector3): boolean {
    let touched = false;
    this.query(p.x - r, p.z - r, p.x + r, p.z + r, (b) => {
      const cx = clamp(p.x, b.minX, b.maxX);
      const cy = clamp(p.y, b.minY, b.maxY);
      const cz = clamp(p.z, b.minZ, b.maxZ);
      const dx = p.x - cx;
      const dy = p.y - cy;
      const dz = p.z - cz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= r * r) return;
      if (d2 > 1e-10) {
        const d = Math.sqrt(d2);
        outNormal.set(dx / d, dy / d, dz / d);
        p.addScaledVector(outNormal, r - d);
      } else {
        // center inside the box: leave through the nearest face
        const opts: [number, number, number, number][] = [
          [p.x - b.minX, -1, 0, 0],
          [b.maxX - p.x, 1, 0, 0],
          [p.y - b.minY, 0, -1, 0],
          [b.maxY - p.y, 0, 1, 0],
          [p.z - b.minZ, 0, 0, -1],
          [b.maxZ - p.z, 0, 0, 1],
        ];
        let best = opts[0];
        for (const o of opts) if (o[0] < best[0]) best = o;
        outNormal.set(best[1], best[2], best[3]);
        p.addScaledVector(outNormal, best[0] + r);
      }
      touched = true;
    });
    const gy = this.groundY(p.x, p.z);
    if (p.y < gy + r) {
      p.y = gy + r;
      outNormal.set(0, 1, 0);
      touched = true;
    }
    return touched;
  }

  /** Ray against all boxes and the ground. dir must be normalized. */
  raycast(o: THREE.Vector3, dir: THREE.Vector3, maxDist: number, out: RayHit): boolean {
    let best = maxDist;
    let hit = false;
    let bestAxis = -1;
    let bestBox = -1;
    // only the stretch of the ray that's below the tallest box and above the ground
    // can hit a box: gather candidates along that part only
    let reach = maxDist;
    if (dir.y > 1e-6) reach = Math.min(reach, Math.max(0, (this.maxY - o.y) / dir.y + 1));
    else if (dir.y < -1e-6) reach = Math.min(reach, Math.max(0, (o.y - WATER_Y) / -dir.y + 1));
    const ex = o.x + dir.x * reach;
    const ez = o.z + dir.z * reach;
    const od = [o.x, o.y, o.z];
    const dd = [dir.x, dir.y, dir.z];

    this.query(Math.min(o.x, ex), Math.min(o.z, ez), Math.max(o.x, ex), Math.max(o.z, ez), (b, i) => {
      const mins = [b.minX, b.minY, b.minZ];
      const maxs = [b.maxX, b.maxY, b.maxZ];
      let tmin = 0;
      let tmax = best;
      let axis = -1;
      for (let a = 0; a < 3; a++) {
        if (Math.abs(dd[a]) < 1e-9) {
          if (od[a] < mins[a] || od[a] > maxs[a]) return;
          continue;
        }
        let t1 = (mins[a] - od[a]) / dd[a];
        let t2 = (maxs[a] - od[a]) / dd[a];
        if (t1 > t2) [t1, t2] = [t2, t1];
        if (t1 > tmin) {
          tmin = t1;
          axis = a;
        }
        if (t2 < tmax) tmax = t2;
        if (tmin > tmax) return;
      }
      if (axis === -1) return; // ray starts inside this box: ignore it
      if (tmin < best) {
        best = tmin;
        bestAxis = axis;
        bestBox = i;
        hit = true;
      }
    });

    let water = false;
    if (dir.y < -1e-9) {
      // land (y = 0) where the ray comes down over land, else the sea surface
      for (const [gy, wantWater] of [
        [0, false],
        [WATER_Y, true],
      ] as const) {
        const t = (gy - o.y) / dir.y;
        if (t < 0 || t >= best) continue;
        if (this.isWater(o.x + dir.x * t, o.z + dir.z * t) !== wantWater) continue;
        best = t;
        bestAxis = 1;
        bestBox = -1;
        water = wantWater;
        hit = true;
        break;
      }
    }

    if (!hit) return false;
    out.dist = best;
    out.box = bestBox;
    out.water = bestBox === -1 && water;
    out.point.copy(o).addScaledVector(dir, best);
    out.normal.set(0, 0, 0);
    if (bestBox === -1) out.normal.y = 1;
    else {
      const comp = bestAxis === 0 ? 'x' : bestAxis === 1 ? 'y' : 'z';
      out.normal[comp] = dd[bestAxis] > 0 ? -1 : 1;
    }
    return true;
  }
}
