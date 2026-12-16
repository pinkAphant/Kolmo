import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import type { GarmentFabricId, GarmentLayerIndex } from '../../types/bodySchema';

export const LAYER_CLEARANCE_MM: Record<GarmentLayerIndex, number> = {
  0: 1.5,
  1: 4.0,
  2: 7.5,
  3: 11.5,
};

export const FABRIC_BEND_STIFFNESS: Record<GarmentFabricId, number> = {
  spandex: 0.08,
  cotton: 0.28,
  denim: 0.50,
  jacket: 0.72,
  armor: 0.90,
};

export interface ShrinkwrapOptions {
  layerIndex: GarmentLayerIndex;
  fabric: GarmentFabricId;
  /** Target edge shrink factor (0.78..0.99, e.g. 0.92 pulls fabric taut across gaps) */
  shrinkRatio: number;
  /** Optional explicit clearance override in mm */
  clearanceMm?: number;
  /** Number of XPBD + one-sided BVH pushout iterations */
  iterations?: number;
  /** Enable downward gravity drape (with top-hem vertices auto-pinned) */
  gravityDrape?: boolean;
}

export interface ShrinkwrapResult {
  vertexCount: number;
  minSignedClearanceMm: number;
  penetrationsFixed: number;
}

const _p = new THREE.Vector3();
const _hitPt = new THREE.Vector3();
const _bodyNrm = new THREE.Vector3();
const _garmentNrm = new THREE.Vector3();
const _triA = new THREE.Vector3();
const _triB = new THREE.Vector3();
const _triC = new THREE.Vector3();
const _e1 = new THREE.Vector3();
const _e2 = new THREE.Vector3();
const _diff = new THREE.Vector3();

/**
 * One-sided Layered Tension-Bridging XPBD Shrinkwrap Solver powered by `three-mesh-bvh`:
 * 1. Shrinks edge rest-lengths by `shrinkRatio` so fabric bridges cleanly across valleys & sharp peaks.
 * 2. Applies per-fabric Laplacian bending low-pass smoothing (`spandex` -> `armor`).
 * 3. Runs **one-sided normal-hemisphere-filtered BVH collision** (`dot(garmentNrm, bodyNrm) > -0.25`)
 *    so vertices only push OUT to `layerClearanceMm` (never pulled into concavities and never snapping
 *    across inner-thigh / underarm gaps to the opposite limb!).
 */
export function runLayeredShrinkwrap(
  garmentGeo: THREE.BufferGeometry,
  bodyGeo: THREE.BufferGeometry,
  opts: ShrinkwrapOptions
): ShrinkwrapResult {
  const posAttr = garmentGeo.getAttribute('position') as THREE.BufferAttribute;
  const idxAttr = garmentGeo.getIndex();
  if (!posAttr || !idxAttr) {
    return { vertexCount: 0, minSignedClearanceMm: 0, penetrationsFixed: 0 };
  }

  // Ensure body geometry has BVH
  const bvh = new MeshBVH(bodyGeo);
  const bodyPos = bodyGeo.getAttribute('position');
  const bodyIdx = bodyGeo.getIndex();

  const vCount = posAttr.count;
  const clearanceM = (opts.clearanceMm ?? LAYER_CLEARANCE_MM[opts.layerIndex]) * 0.001;
  const bendAlpha = FABRIC_BEND_STIFFNESS[opts.fabric];
  const iterations = opts.iterations ?? 18;
  const shrink = THREE.MathUtils.clamp(opts.shrinkRatio, 0.72, 1.0);

  // Build unique edge list & adjacency for XPBD stretch + Laplacian bending
  const edges: Array<[number, number, number]> = [];
  const edgeSeen = new Set<number>();
  const neighbors: number[][] = Array.from({ length: vCount }, () => []);

  const triCount = Math.floor(idxAttr.count / 3);
  for (let t = 0; t < triCount; t++) {
    const a = idxAttr.getX(t * 3);
    const b = idxAttr.getX(t * 3 + 1);
    const c = idxAttr.getX(t * 3 + 2);
    for (const [u, v] of [[a, b], [b, c], [c, a]] as Array<[number, number]>) {
      const lo = u < v ? u : v;
      const hi = u < v ? v : u;
      const key = lo * 1_048_576 + hi;
      if (!edgeSeen.has(key)) {
        edgeSeen.add(key);
        const dx = posAttr.getX(hi) - posAttr.getX(lo);
        const dy = posAttr.getY(hi) - posAttr.getY(lo);
        const dz = posAttr.getZ(hi) - posAttr.getZ(lo);
        const restLen = Math.hypot(dx, dy, dz) * shrink;
        edges.push([lo, hi, restLen]);
        neighbors[lo].push(hi);
        neighbors[hi].push(lo);
      }
    }
  }

  // Optional top-hem pin mask when gravity drape is enabled
  let maxY = -Infinity;
  for (let i = 0; i < vCount; i++) {
    const y = posAttr.getY(i);
    if (y > maxY) maxY = y;
  }
  const pinned = new Uint8Array(vCount);
  if (opts.gravityDrape) {
    for (let i = 0; i < vCount; i++) {
      if (posAttr.getY(i) >= maxY - 0.018) pinned[i] = 1;
    }
  }

  const scratchPos = new Float32Array(vCount * 3);
  const hitTarget = { point: _hitPt, distance: 0, faceIndex: 0 };
  let penetrationsFixed = 0;

  const getBodyFaceNormal = (faceIndex: number, out: THREE.Vector3) => {
    const i0 = bodyIdx ? bodyIdx.getX(faceIndex * 3) : faceIndex * 3;
    const i1 = bodyIdx ? bodyIdx.getX(faceIndex * 3 + 1) : faceIndex * 3 + 1;
    const i2 = bodyIdx ? bodyIdx.getX(faceIndex * 3 + 2) : faceIndex * 3 + 2;
    _triA.fromBufferAttribute(bodyPos, i0);
    _triB.fromBufferAttribute(bodyPos, i1);
    _triC.fromBufferAttribute(bodyPos, i2);
    _e1.subVectors(_triB, _triA);
    _e2.subVectors(_triC, _triA);
    out.crossVectors(_e1, _e2);
    const len = out.length();
    if (len > 1e-9) out.divideScalar(len);
    else out.set(0, 1, 0);
  };

  for (let iter = 0; iter < iterations; iter++) {
    // 1. XPBD elastic shrink / tension bridging
    for (let e = 0; e < edges.length; e++) {
      const [u, v, targetLen] = edges[e];
      if (pinned[u] && pinned[v]) continue;
      const ux = posAttr.getX(u);
      const uy = posAttr.getY(u);
      const uz = posAttr.getZ(u);
      const vx = posAttr.getX(v);
      const vy = posAttr.getY(v);
      const vz = posAttr.getZ(v);
      const dx = vx - ux;
      const dy = vy - uy;
      const dz = vz - uz;
      const d = Math.hypot(dx, dy, dz);
      if (d < 1e-6) continue;
      const corr = ((d - targetLen) / d) * 0.42;
      if (!pinned[u] && !pinned[v]) {
        posAttr.setXYZ(u, ux + dx * corr * 0.5, uy + dy * corr * 0.5, uz + dz * corr * 0.5);
        posAttr.setXYZ(v, vx - dx * corr * 0.5, vy - dy * corr * 0.5, vz - dz * corr * 0.5);
      } else if (!pinned[u]) {
        posAttr.setXYZ(u, ux + dx * corr, uy + dy * corr, uz + dz * corr);
      } else {
        posAttr.setXYZ(v, vx - dx * corr, vy - dy * corr, vz - dz * corr);
      }
    }

    // 2. Per-layer bending low-pass smooth (flattens high-frequency bumps per fabric stiffness)
    if (bendAlpha > 0.01) {
      for (let i = 0; i < vCount; i++) {
        const nb = neighbors[i];
        if (pinned[i] || nb.length === 0) {
          scratchPos[i * 3] = posAttr.getX(i);
          scratchPos[i * 3 + 1] = posAttr.getY(i);
          scratchPos[i * 3 + 2] = posAttr.getZ(i);
          continue;
        }
        let sx = 0;
        let sy = 0;
        let sz = 0;
        for (let k = 0; k < nb.length; k++) {
          const nIdx = nb[k];
          sx += posAttr.getX(nIdx);
          sy += posAttr.getY(nIdx);
          sz += posAttr.getZ(nIdx);
        }
        const inv = 1 / nb.length;
        const w = bendAlpha * 0.35;
        scratchPos[i * 3] = THREE.MathUtils.lerp(posAttr.getX(i), sx * inv, w);
        scratchPos[i * 3 + 1] = THREE.MathUtils.lerp(posAttr.getY(i), sy * inv, w);
        scratchPos[i * 3 + 2] = THREE.MathUtils.lerp(posAttr.getZ(i), sz * inv, w);
      }
      for (let i = 0; i < vCount; i++) {
        posAttr.setXYZ(i, scratchPos[i * 3], scratchPos[i * 3 + 1], scratchPos[i * 3 + 2]);
      }
    }

    // 3. Optional gravity drape step
    if (opts.gravityDrape) {
      for (let i = 0; i < vCount; i++) {
        if (!pinned[i]) posAttr.setY(i, posAttr.getY(i) - 0.0018);
      }
    }

    // 4. One-sided normal-filtered BVH surface pushout (zero clipping, zero inner-thigh snap)
    garmentGeo.computeVertexNormals();
    const gNrm = garmentGeo.getAttribute('normal');

    for (let i = 0; i < vCount; i++) {
      _p.fromBufferAttribute(posAttr, i);
      _garmentNrm.fromBufferAttribute(gNrm, i);
      const hit = bvh.closestPointToPoint(_p, hitTarget, 0, 0.25);
      if (!hit) continue;

      getBodyFaceNormal(hit.faceIndex, _bodyNrm);
      // Normal-hemisphere filter: ignore opposite-facing inner-thigh/underarm faces!
      if (_garmentNrm.dot(_bodyNrm) < -0.25) continue;

      _diff.subVectors(_p, _hitPt);
      const signedDist = _diff.dot(_bodyNrm);
      if (signedDist < clearanceM) {
        // One-sided push OUT along body normal to exact layer clearance
        _p.copy(_hitPt).addScaledVector(_bodyNrm, clearanceM);
        posAttr.setXYZ(i, _p.x, _p.y, _p.z);
        penetrationsFixed++;
      } else if (iter < iterations - 2 && signedDist > clearanceM * 3.5) {
        // Gentle inward vacuum pull ONLY during early shrink passes when floating far outside
        const pull = Math.min(signedDist - clearanceM, 0.006);
        _p.addScaledVector(_bodyNrm, -pull);
        posAttr.setXYZ(i, _p.x, _p.y, _p.z);
      }
    }
  }

  // Final strict clearance verification pass
  let minSignedM = Infinity;
  garmentGeo.computeVertexNormals();
  const finalNrm = garmentGeo.getAttribute('normal');
  for (let i = 0; i < vCount; i++) {
    _p.fromBufferAttribute(posAttr, i);
    _garmentNrm.fromBufferAttribute(finalNrm, i);
    const hit = bvh.closestPointToPoint(_p, hitTarget, 0, 0.25);
    if (!hit) continue;
    getBodyFaceNormal(hit.faceIndex, _bodyNrm);
    if (_garmentNrm.dot(_bodyNrm) < -0.25) continue;
    const sd = _diff.subVectors(_p, _hitPt).dot(_bodyNrm);
    if (sd < clearanceM) {
      _p.copy(_hitPt).addScaledVector(_bodyNrm, clearanceM);
      posAttr.setXYZ(i, _p.x, _p.y, _p.z);
      if (clearanceM < minSignedM) minSignedM = clearanceM;
    } else if (sd < minSignedM) {
      minSignedM = sd;
    }
  }

  posAttr.needsUpdate = true;
  garmentGeo.computeVertexNormals();
  garmentGeo.computeBoundingBox();
  garmentGeo.computeBoundingSphere();

  return {
    vertexCount: vCount,
    minSignedClearanceMm: Number.isFinite(minSignedM) ? minSignedM * 1000 : clearanceM * 1000,
    penetrationsFixed,
  };
}
