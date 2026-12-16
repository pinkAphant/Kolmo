import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import type { BuiltBodyRig, WearableBindingMode } from '../types/bodySchema';
import { buildFilteredBodyTargetGeometry, type GarmentArmFilterMode } from './garment/garmentTransfer';

export function selectGarmentBodySlice(
  gBox: THREE.Box3,
  bBox: THREE.Box3,
  bodyH: number
): GarmentArmFilterMode {
  const gSpanY = gBox.max.y - gBox.min.y;
  const maxAbsX = Math.max(Math.abs(gBox.min.x), Math.abs(gBox.max.x));
  const isLowerBodyOrShoes = gBox.min.y < bBox.min.y + bodyH * 0.22 && gBox.max.y < bBox.min.y + bodyH * 0.64;
  if (isLowerBodyOrShoes) return 'exclude-all-arms';
  // Sleeveless tanks / vests / binders: narrower than acromion-deltoid cap -> exclude entire arm
  if (gSpanY > bodyH * 0.10 && maxAbsX < bodyH * 0.15) return 'exclude-all-arms';
  // Short-sleeve jackets/tees -> exclude forearms & hands (keep UpperArm!); Long-sleeve coats -> exclude hands/fingers
  if (maxAbsX < bodyH * 0.34) return 'exclude-lower-arms';
  return 'exclude-hands';
}

const _v = new THREE.Vector3();
const _hit = new THREE.Vector3();
const _nrm = new THREE.Vector3();
const _gNrm = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _e1 = new THREE.Vector3();
const _e2 = new THREE.Vector3();
const _diff = new THREE.Vector3();

/**
 * Conforms an external static/rigged garment geometry (in `rig.skinnedMesh` local bind space!)
 * to ANY target character's actual stature, leg stance (e.g. wide-stance Tripo pants/shoes vs
 * straight-leg MakeHuman/VRM), and torso girth, then enforces strict one-sided BVH clearance.
 */
export function conformExternalWearableToBody(
  garmentGeo: THREE.BufferGeometry,
  rig: BuiltBodyRig,
  bindingMode: WearableBindingMode,
  clearanceMm: number,
  authoredHeightM?: number
): void {
  const gPos = garmentGeo.getAttribute('position') as THREE.BufferAttribute;
  if (!gPos || gPos.count === 0 || !rig.skinnedMesh?.geometry) return;

  const bodyMesh = rig.skinnedMesh;
  const bPos = bodyMesh.geometry.getAttribute('position');
  if (!bPos || bPos.count === 0) return;

  const bBox = new THREE.Box3().setFromBufferAttribute(bPos as THREE.BufferAttribute);
  const gBox = new THREE.Box3().setFromBufferAttribute(gPos);
  const bodyH = Math.max(0.4, bBox.max.y - bBox.min.y);

  // 1. Stature + Center-Z alignment: exact authoredHeightM (for khrGarment GLBs) or ~1.66m Tripo space fallback
  const hasAuthoredHeight = typeof authoredHeightM === 'number' && Number.isFinite(authoredHeightM) && authoredHeightM > 0.4;
  const looksBodySpaceAligned = gBox.max.y > 0.10 && gBox.max.y < 2.20 && gBox.min.y > -0.15;
  if (hasAuthoredHeight) {
    const scaleY = bodyH / authoredHeightM;
    if (Math.abs(scaleY - 1) > 1e-4) {
      for (let i = 0; i < gPos.count; i++) {
        gPos.setXYZ(i, gPos.getX(i) * scaleY, bBox.min.y + (gPos.getY(i) - bBox.min.y) * scaleY, gPos.getZ(i) * scaleY);
      }
      gPos.needsUpdate = true;
      garmentGeo.computeBoundingBox();
      gBox.copy(garmentGeo.boundingBox!);
    }
  } else if (looksBodySpaceAligned) {
    const scaleY = bodyH / 1.66;
    // Measure body torso Z center at garment's vertical band so Z offsets (like MPFB +0.056m shift) never split clothes!
    const yLo = THREE.MathUtils.clamp(gBox.min.y * scaleY, bBox.min.y + 0.02, bBox.max.y - 0.05);
    const yHi = THREE.MathUtils.clamp(gBox.max.y * scaleY, yLo + 0.06, bBox.max.y);
    let bMinZ = Infinity;
    let bMaxZ = -Infinity;
    let bCount = 0;
    for (let i = 0; i < bPos.count; i++) {
      const bx = bPos.getX(i);
      const by = bPos.getY(i);
      const bz = bPos.getZ(i);
      if (by >= yLo && by <= yHi && Math.abs(bx) < bodyH * 0.20) {
        if (bz < bMinZ) bMinZ = bz;
        if (bz > bMaxZ) bMaxZ = bz;
        bCount++;
      }
    }
    const bodyCenterZ = bCount > 8 ? (bMinZ + bMaxZ) * 0.5 : (bBox.min.z + bBox.max.z) * 0.5;
    const gCenterZ = (gBox.min.z + gBox.max.z) * 0.5 * scaleY;
    const dz = bodyCenterZ - gCenterZ;

    for (let i = 0; i < gPos.count; i++) {
      gPos.setXYZ(i, gPos.getX(i) * scaleY, bBox.min.y + gPos.getY(i) * scaleY, gPos.getZ(i) * scaleY + dz);
    }
    gPos.needsUpdate = true;
    garmentGeo.computeBoundingBox();
    gBox.copy(garmentGeo.boundingBox!);
  }

  // 2. Bilateral Leg/Foot Stance Alignment (fixes wide A-stance pants/boots on narrower straight-leg rigs & vice-versa!)
  const isLowerBodyOrShoes = gBox.min.y < bBox.min.y + bodyH * 0.22 && gBox.max.y < bBox.min.y + bodyH * 0.64;
  if (isLowerBodyOrShoes) {
    const pelvisY = bBox.min.y + bodyH * 0.49;
    const measureLegAxisX = (attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, y: number): number => {
      const band = 0.045 * bodyH;
      let sum = 0;
      let cnt = 0;
      for (let i = 0; i < attr.count; i++) {
        const py = attr.getY(i);
        const px = Math.abs(attr.getX(i));
        if (Math.abs(py - y) <= band && px > 0.015 * bodyH && px < 0.28 * bodyH) {
          sum += px;
          cnt++;
        }
      }
      return cnt >= 6 ? sum / cnt : 0;
    };

    const sampleBands = 8;
    const gAxisAtBand: number[] = [];
    const bAxisAtBand: number[] = [];
    const bandYs: number[] = [];
    const topLegY = Math.min(gBox.max.y, pelvisY);

    for (let s = 0; s <= sampleBands; s++) {
      const y = THREE.MathUtils.lerp(gBox.min.y + 0.01, Math.max(gBox.min.y + 0.03, topLegY), s / sampleBands);
      bandYs.push(y);
      gAxisAtBand.push(measureLegAxisX(gPos, y));
      bAxisAtBand.push(measureLegAxisX(bPos, y));
    }

    for (let i = 0; i < gPos.count; i++) {
      const gx = gPos.getX(i);
      const gy = gPos.getY(i);
      if (gy >= pelvisY + 0.04 * bodyH || Math.abs(gx) < 0.008) continue;

      const tBand = THREE.MathUtils.clamp(
        ((gy - bandYs[0]) / Math.max(1e-4, bandYs[sampleBands] - bandYs[0])) * sampleBands,
        0,
        sampleBands - 0.001
      );
      const idx0 = Math.floor(tBand);
      const frac = tBand - idx0;
      const gAx = THREE.MathUtils.lerp(gAxisAtBand[idx0], gAxisAtBand[Math.min(sampleBands, idx0 + 1)], frac);
      const bAx = THREE.MathUtils.lerp(bAxisAtBand[idx0], bAxisAtBand[Math.min(sampleBands, idx0 + 1)], frac);
      if (gAx > 0.02 && bAx > 0.02) {
        const sign = gx >= 0 ? 1 : -1;
        const hipFade = 1 - THREE.MathUtils.smoothstep(gy, pelvisY - 0.05 * bodyH, pelvisY + 0.04 * bodyH);
        const shift = sign * (bAx - gAx) * hipFade;
        // Shift each pant leg / boot center cleanly onto the character's actual leg axis without crushing cuff width!
        const innerCrotchGuard = THREE.MathUtils.smoothstep(Math.abs(gx), 0.012, Math.max(0.03, gAx * 0.45));
        gPos.setX(i, gx + shift * innerCrotchGuard);
      }
    }
    gPos.needsUpdate = true;
  }

  // 3. 3-Slice BVH Surface Clearance + Snug Pull (noArms / noLowerArms / noHands)
  const sliceMode = selectGarmentBodySlice(gBox, bBox, bodyH);
  const filteredBody = buildFilteredBodyTargetGeometry(bodyMesh, sliceMode);
  const bvh = new MeshBVH(filteredBody);
  const fbPos = filteredBody.getAttribute('position');
  const fbIdx = filteredBody.getIndex();
  const clearanceM = Math.max(0.002, clearanceMm * 0.001);
  const hitTarget = { point: _hit, distance: 0, faceIndex: 0 };
  const isShoeOnly = gBox.max.y < bBox.min.y + bodyH * 0.14;
  if (isShoeOnly) {
    if (filteredBody !== bodyMesh.geometry) filteredBody.dispose();
    garmentGeo.computeVertexNormals();
    garmentGeo.computeBoundingBox();
    garmentGeo.computeBoundingSphere();
    return;
  }

  const getFaceNormal = (faceIdx: number, out: THREE.Vector3) => {
    const i0 = fbIdx ? fbIdx.getX(faceIdx * 3) : faceIdx * 3;
    const i1 = fbIdx ? fbIdx.getX(faceIdx * 3 + 1) : faceIdx * 3 + 1;
    const i2 = fbIdx ? fbIdx.getX(faceIdx * 3 + 2) : faceIdx * 3 + 2;
    _a.fromBufferAttribute(fbPos, i0);
    _b.fromBufferAttribute(fbPos, i1);
    _c.fromBufferAttribute(fbPos, i2);
    _e1.subVectors(_b, _a);
    _e2.subVectors(_c, _a);
    out.crossVectors(_e1, _e2);
    const l = out.length();
    if (l > 1e-9) out.divideScalar(l);
    else out.set(0, 1, 0);
  };

  // Build welded-position graph so UV seam vertices move strictly together (zero seam splits!)
  const idxAttr = garmentGeo.getIndex();
  const cMap = new Map<string, number>();
  const vertToCanon = new Int32Array(gPos.count);
  const canonMembers: number[][] = [];
  for (let i = 0; i < gPos.count; i++) {
    const key = `${Math.round(gPos.getX(i) * 20000)}_${Math.round(gPos.getY(i) * 20000)}_${Math.round(gPos.getZ(i) * 20000)}`;
    let ci = cMap.get(key);
    if (ci === undefined) {
      ci = canonMembers.length;
      cMap.set(key, ci);
      canonMembers.push([i]);
    } else {
      canonMembers[ci].push(i);
    }
    vertToCanon[i] = ci;
  }
  const cCount = canonMembers.length;
  const canonAdj: number[][] = Array.from({ length: cCount }, () => []);
  if (idxAttr) {
    const triCount = Math.floor(idxAttr.count / 3);
    for (let t = 0; t < triCount; t++) {
      const ca = vertToCanon[idxAttr.getX(t * 3)];
      const cb = vertToCanon[idxAttr.getX(t * 3 + 1)];
      const cc = vertToCanon[idxAttr.getX(t * 3 + 2)];
      if (ca !== cb) { canonAdj[ca].push(cb); canonAdj[cb].push(ca); }
      if (cb !== cc) { canonAdj[cb].push(cc); canonAdj[cc].push(cb); }
      if (cc !== ca) { canonAdj[cc].push(ca); canonAdj[ca].push(cc); }
    }
  }
  const scratch = new Float32Array(cCount * 3);
  const pullStrength = bindingMode === 'shrinkwrap-skin' ? 0.44 : 0.14;
  // Layer outer tops/jackets slightly further out (+6.5mm) so tank hem overlaps jeans waistband cleanly
  const isTopOverBottom = gBox.min.y > bBox.min.y + bodyH * 0.44 && gBox.max.y > bBox.min.y + bodyH * 0.72;
  const effectiveClearanceM = clearanceM + (isTopOverBottom ? 0.0045 : 0.002);

  for (let pass = 0; pass < 3; pass++) {
    garmentGeo.computeVertexNormals();
    const gNrmAttr = garmentGeo.getAttribute('normal');

    for (let c = 0; c < cCount; c++) {
      const rep = canonMembers[c][0];
      _v.fromBufferAttribute(gPos, rep);
      _gNrm.fromBufferAttribute(gNrmAttr, rep);
      const hit = bvh.closestPointToPoint(_v, hitTarget, 0, 0.22 * (bodyH / 1.7));
      if (!hit) continue;
      getFaceNormal(hit.faceIndex, _nrm);
      if (_gNrm.dot(_nrm) < -0.3) continue;

      const sd = _diff.subVectors(_v, _hit).dot(_nrm);
      if (sd < effectiveClearanceM && sd > -0.14) {
        _v.addScaledVector(_nrm, effectiveClearanceM - sd);
        for (const vi of canonMembers[c]) gPos.setXYZ(vi, _v.x, _v.y, _v.z);
      } else if (pass < 2 && sd > effectiveClearanceM * 1.8 && sd < 0.085) {
        _v.addScaledVector(_nrm, -(sd - effectiveClearanceM * 1.4) * pullStrength);
        for (const vi of canonMembers[c]) gPos.setXYZ(vi, _v.x, _v.y, _v.z);
      }
    }

    if (pass < 2 && idxAttr) {
      for (const lambda of [0.28, -0.29]) {
        for (let c = 0; c < cCount; c++) {
          const rep = canonMembers[c][0];
          const nb = canonAdj[c];
          if (nb.length === 0) {
            scratch[c * 3] = gPos.getX(rep);
            scratch[c * 3 + 1] = gPos.getY(rep);
            scratch[c * 3 + 2] = gPos.getZ(rep);
            continue;
          }
          let sx = 0, sy = 0, sz = 0;
          for (let k = 0; k < nb.length; k++) {
            const nRep = canonMembers[nb[k]][0];
            sx += gPos.getX(nRep);
            sy += gPos.getY(nRep);
            sz += gPos.getZ(nRep);
          }
          const inv = 1 / nb.length;
          scratch[c * 3] = gPos.getX(rep) + lambda * (sx * inv - gPos.getX(rep));
          scratch[c * 3 + 1] = gPos.getY(rep) + lambda * (sy * inv - gPos.getY(rep));
          scratch[c * 3 + 2] = gPos.getZ(rep) + lambda * (sz * inv - gPos.getZ(rep));
        }
        for (let c = 0; c < cCount; c++) {
          const nx = scratch[c * 3], ny = scratch[c * 3 + 1], nz = scratch[c * 3 + 2];
          for (const vi of canonMembers[c]) gPos.setXYZ(vi, nx, ny, nz);
        }
      }
    }
  }

  if (filteredBody !== bodyMesh.geometry) filteredBody.dispose();
  gPos.needsUpdate = true;
  garmentGeo.computeVertexNormals();
  garmentGeo.computeBoundingBox();
  garmentGeo.computeBoundingSphere();
}
