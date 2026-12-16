import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import type { BuiltBodyRig, GarmentFabricId, GarmentLayerIndex } from '../../types/bodySchema';
import { runLayeredShrinkwrap } from './shrinkwrapSolver';

const _p = new THREE.Vector3();
const _hitPt = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _bary = new THREE.Vector3();

export type GarmentArmFilterMode = 'exclude-all-arms' | 'exclude-hands' | 'exclude-lower-arms' | 'include-all';

/**
 * Extracts a filtered body `BufferGeometry` excluding hanging arm/forearm/hand/finger triangles
 * so torso, hip, shorts, and pants shrinkwrap & skin-weight transfer NEVER snag onto hanging hands in A-pose!
 */
export function buildFilteredBodyTargetGeometry(
  targetBodyMesh: THREE.SkinnedMesh,
  mode: GarmentArmFilterMode = 'exclude-lower-arms'
): THREE.BufferGeometry {
  const src = targetBodyMesh.geometry;
  if (mode === 'include-all' || !targetBodyMesh.skeleton) return src;

  const excludedBoneIndices = new Set<number>();
  const pattern =
    mode === 'exclude-all-arms'
      ? /UpperArm|LowerArm|Forearm|Hand|Thumb|Index|Middle|Ring|Little|Pinky|Finger|Wrist/i
      : mode === 'exclude-hands'
        ? /Hand|Thumb|Index|Middle|Ring|Little|Pinky|Finger|Wrist/i
        : /LowerArm|Forearm|Hand|Thumb|Index|Middle|Ring|Little|Pinky|Finger|Wrist/i;

  targetBodyMesh.skeleton.bones.forEach((b, idx) => {
    if (pattern.test(b.name)) excludedBoneIndices.add(idx);
  });
  if (excludedBoneIndices.size === 0) return src;

  const pos = src.getAttribute('position');
  const nrm = src.getAttribute('normal');
  const skinIdx = src.getAttribute('skinIndex');
  const skinWgt = src.getAttribute('skinWeight');
  const idxAttr = src.getIndex();
  if (!pos || !skinIdx || !skinWgt) return src;

  const isVertExcluded = (vi: number): boolean => {
    let bestSlot = 0;
    let bestW = -1;
    for (let k = 0; k < 4; k++) {
      const w = k === 0 ? skinWgt.getX(vi) : k === 1 ? skinWgt.getY(vi) : k === 2 ? skinWgt.getZ(vi) : skinWgt.getW(vi);
      if (w > bestW) {
        bestW = w;
        bestSlot = k;
      }
    }
    const bIdx = Math.round(
      bestSlot === 0 ? skinIdx.getX(vi) : bestSlot === 1 ? skinIdx.getY(vi) : bestSlot === 2 ? skinIdx.getZ(vi) : skinIdx.getW(vi)
    );
    return excludedBoneIndices.has(bIdx);
  };

  const triCount = idxAttr ? Math.floor(idxAttr.count / 3) : Math.floor(pos.count / 3);
  const keptIndices: number[] = [];
  for (let t = 0; t < triCount; t++) {
    const a = idxAttr ? idxAttr.getX(t * 3) : t * 3;
    const b = idxAttr ? idxAttr.getX(t * 3 + 1) : t * 3 + 1;
    const c = idxAttr ? idxAttr.getX(t * 3 + 2) : t * 3 + 2;
    if (!isVertExcluded(a) && !isVertExcluded(b) && !isVertExcluded(c)) {
      keptIndices.push(a, b, c);
    }
  }
  if (keptIndices.length < 12) return src;

  const filtered = new THREE.BufferGeometry();
  filtered.setAttribute('position', pos);
  if (nrm) filtered.setAttribute('normal', nrm);
  filtered.setAttribute('skinIndex', skinIdx);
  filtered.setAttribute('skinWeight', skinWgt);
  filtered.setIndex(keptIndices);
  return filtered;
}

/**
 * Transfers `skinIndex` and `skinWeight` from a target character's `SkinnedMesh` onto any
 * fitted garment geometry using BVH closest-triangle barycentric interpolation + normalization,
 * so the garment animates cleanly with the target character's skeleton (zero gusset/crease tear).
 */
export function transferSkinWeightsFromBody(
  garmentGeo: THREE.BufferGeometry,
  targetBodyMesh: THREE.SkinnedMesh,
  armFilter: GarmentArmFilterMode = 'exclude-lower-arms'
): void {
  const bodyGeo = buildFilteredBodyTargetGeometry(targetBodyMesh, armFilter);
  const gPos = garmentGeo.getAttribute('position');
  const bPos = bodyGeo.getAttribute('position');
  const bIdx = bodyGeo.getIndex();
  const bSkinIdx = bodyGeo.getAttribute('skinIndex');
  const bSkinWgt = bodyGeo.getAttribute('skinWeight');
  if (!gPos || !bPos || !bSkinIdx || !bSkinWgt) return;

  const bvh = new MeshBVH(bodyGeo);
  const vCount = gPos.count;
  const outIdx = new Uint16Array(vCount * 4);
  const outWgt = new Float32Array(vCount * 4);
  const hitTarget = { point: _hitPt, distance: 0, faceIndex: 0 };

  for (let i = 0; i < vCount; i++) {
    _p.fromBufferAttribute(gPos, i);
    const hit = bvh.closestPointToPoint(_p, hitTarget);
    if (!hit) {
      outIdx[i * 4] = 0;
      outWgt[i * 4] = 1;
      continue;
    }

    const i0 = bIdx ? bIdx.getX(hit.faceIndex * 3) : hit.faceIndex * 3;
    const i1 = bIdx ? bIdx.getX(hit.faceIndex * 3 + 1) : hit.faceIndex * 3 + 1;
    const i2 = bIdx ? bIdx.getX(hit.faceIndex * 3 + 2) : hit.faceIndex * 3 + 2;
    _a.fromBufferAttribute(bPos, i0);
    _b.fromBufferAttribute(bPos, i1);
    _c.fromBufferAttribute(bPos, i2);
    THREE.Triangle.getBarycoord(_hitPt, _a, _b, _c, _bary);

    // Accumulate weighted bone influences across the 3 triangle vertices
    const weightsByBone = new Map<number, number>();
    const verts: Array<[number, number]> = [
      [i0, Math.max(0, _bary.x)],
      [i1, Math.max(0, _bary.y)],
      [i2, Math.max(0, _bary.z)],
    ];
    for (const [vi, bw] of verts) {
      if (bw <= 1e-6) continue;
      for (let k = 0; k < 4; k++) {
        const w =
          k === 0 ? bSkinWgt.getX(vi) : k === 1 ? bSkinWgt.getY(vi) : k === 2 ? bSkinWgt.getZ(vi) : bSkinWgt.getW(vi);
        if (w <= 1e-6) continue;
        const boneIdx = Math.round(
          k === 0 ? bSkinIdx.getX(vi) : k === 1 ? bSkinIdx.getY(vi) : k === 2 ? bSkinIdx.getZ(vi) : bSkinIdx.getW(vi)
        );
        weightsByBone.set(boneIdx, (weightsByBone.get(boneIdx) ?? 0) + w * bw);
      }
    }

    const top4 = Array.from(weightsByBone.entries())
      .sort((x, y) => y[1] - x[1])
      .slice(0, 4);

    let sum = 0;
    for (const [, w] of top4) sum += w;
    if (sum <= 1e-6) {
      outIdx[i * 4] = 0;
      outWgt[i * 4] = 1;
    } else {
      for (let k = 0; k < top4.length; k++) {
        outIdx[i * 4 + k] = top4[k][0];
        outWgt[i * 4 + k] = top4[k][1] / sum;
      }
    }
  }

  garmentGeo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(outIdx, 4));
  garmentGeo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(outWgt, 4));
  if (bodyGeo !== targetBodyMesh.geometry) bodyGeo.dispose();
}

/**
 * Fits an untouched HD garment authored on one character onto ANY other canonical character:
 * 1. Clones HD master (never destroys original!)
 * 2. Scales/centers coarsely to target height
 * 3. Inflates +8 mm and runs layered BVH shrinkwrap
 * 4. Transfers normalized barycentric skin weights from `targetRig.skinnedMesh`
 */
export function fitGarmentToTargetBody(
  hdMasterGeo: THREE.BufferGeometry,
  sourceHeightM: number,
  targetRig: BuiltBodyRig,
  opts: { layerIndex: GarmentLayerIndex; fabric: GarmentFabricId; shrinkRatio: number }
): THREE.BufferGeometry {
  const fitted = hdMasterGeo.clone();
  const scaleRatio = targetRig.anthropometrics.heightM / Math.max(sourceHeightM, 0.5);
  if (Math.abs(scaleRatio - 1) > 1e-4) {
    fitted.scale(scaleRatio, scaleRatio, scaleRatio);
  }

  // Slight oversize inflate (+8 mm) before shrinkwrap so wider shoulders/chests never trap vertices inside
  fitted.computeVertexNormals();
  const pos = fitted.getAttribute('position');
  const nrm = fitted.getAttribute('normal');
  for (let i = 0; i < pos.count; i++) {
    pos.setXYZ(
      i,
      pos.getX(i) + nrm.getX(i) * 0.008,
      pos.getY(i) + nrm.getY(i) * 0.008,
      pos.getZ(i) + nrm.getZ(i) * 0.008
    );
  }
  pos.needsUpdate = true;

  const filteredTarget = buildFilteredBodyTargetGeometry(targetRig.skinnedMesh, 'exclude-lower-arms');
  runLayeredShrinkwrap(fitted, filteredTarget, {
    layerIndex: opts.layerIndex,
    fabric: opts.fabric,
    shrinkRatio: opts.shrinkRatio,
    iterations: 16,
  });

  transferSkinWeightsFromBody(fitted, targetRig.skinnedMesh, 'exclude-lower-arms');
  if (filteredTarget !== targetRig.skinnedMesh.geometry) filteredTarget.dispose();
  return fitted;
}
