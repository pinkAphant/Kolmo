import * as THREE from 'three';
import type { GarmentPresetActionId } from '../../types/bodySchema';
import type { QuadMesh } from './quadSubdivider';

function buildCylindricalTubeQuad(
  segU: number,
  segV: number,
  yBot: number,
  yTop: number,
  sampleRing: (v: number, ang: number) => [number, number, number]
): QuadMesh {
  const stride = segU + 1;
  const positions = new Float32Array(stride * (segV + 1) * 3);
  const uvs = new Float32Array(stride * (segV + 1) * 2);
  for (let j = 0; j <= segV; j++) {
    const v = j / segV;
    for (let i = 0; i <= segU; i++) {
      const u = i / segU;
      const ang = u * Math.PI * 2;
      const [x, yOff, z] = sampleRing(v, ang);
      const idx = j * stride + i;
      positions[idx * 3] = x;
      positions[idx * 3 + 1] = THREE.MathUtils.lerp(yBot, yTop, v) + yOff;
      positions[idx * 3 + 2] = z;
      uvs[idx * 2] = u;
      uvs[idx * 2 + 1] = v;
    }
  }
  const quads = new Uint32Array(segU * segV * 4);
  let q = 0;
  for (let j = 0; j < segV; j++) {
    for (let i = 0; i < segU; i++) {
      const a = j * stride + i;
      quads[q++] = a;
      quads[q++] = a + 1;
      quads[q++] = a + stride + 1;
      quads[q++] = a + stride;
    }
  }
  return { positions, uvs, quads };
}

function mergeQuadMeshes(list: readonly QuadMesh[]): QuadMesh {
  let totalVerts = 0;
  let totalQuadIdx = 0;
  for (const m of list) {
    totalVerts += m.positions.length / 3;
    totalQuadIdx += m.quads.length;
  }
  const positions = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const quads = new Uint32Array(totalQuadIdx);
  let vOff = 0;
  let qOff = 0;
  for (const m of list) {
    positions.set(m.positions, vOff * 3);
    uvs.set(m.uvs, vOff * 2);
    for (let k = 0; k < m.quads.length; k++) {
      quads[qOff + k] = m.quads[k] + vOff;
    }
    vOff += m.positions.length / 3;
    qOff += m.quads.length;
  }
  return { positions, uvs, quads };
}

/**
 * Generates clean, saddle-aware parametric quad garment bases wrapped around the canonical
 * SI body (`heightM` tall, `+Y` up, `+Z` forward) with oversize `inflateMm` clearance so
 * XPBD shrinkwrap starts completely outside the body with zero clipping and zero inner-thigh weld!
 */
export function buildAnatomicalGarmentBase(
  preset: GarmentPresetActionId,
  heightM: number,
  inflateMm: number
): QuadMesh {
  const s = heightM / 1.75;
  const inf = inflateMm * 0.001;

  if (preset === 'preset-briefs') {
    return buildCylindricalTubeQuad(24, 10, 1.03 * s, 0.80 * s, (v, ang) => {
      const sinA = Math.sin(ang);
      const cosA = Math.cos(ang);
      const legArch = Math.pow(Math.abs(sinA), 2.2) * 0.095 * s * v;
      const gussetTaper = 1.0 - v * 0.42 * (1 - Math.abs(sinA));
      return [
        sinA * (0.165 * s + inf) * gussetTaper,
        legArch,
        cosA * (0.125 * s + inf) * (1.0 - v * 0.15),
      ];
    });
  }

  if (preset === 'preset-tank') {
    // Ribbed tank top with scooped neckline & underarm arches (y = 1.04..1.43 m)
    return buildCylindricalTubeQuad(32, 12, 1.04 * s, 1.43 * s, (v, ang) => {
      const sinA = Math.sin(ang);
      const cosA = Math.cos(ang);
      const waistPinch = 1.0 - (1 - v) * 0.12 + Math.sin(v * Math.PI) * 0.05;
      // Dip neckline in front/back and underarms at top edge (v > 0.72)
      const scoopDip = v > 0.7 ? -((v - 0.7) / 0.3) * (Math.abs(cosA) > 0.55 ? 0.045 : 0.025) * s : 0;
      return [
        sinA * (0.178 * s + inf) * waistPinch,
        scoopDip,
        cosA * (0.135 * s + inf) * waistPinch,
      ];
    });
  }

  if (preset === 'preset-cargo-pants' || preset === 'preset-denim-shorts') {
    // True bifurcated waistband + separated left & right leg quad cylinders (zero inner-thigh bridging!)
    const isCargo = preset === 'preset-cargo-pants';
    const waistTube = buildCylindricalTubeQuad(28, 6, 0.90 * s, 1.03 * s, (v, ang) => {
      const sinA = Math.sin(ang);
      const cosA = Math.cos(ang);
      const hipFlare = 1.0 + (1 - v) * 0.08;
      return [
        sinA * (0.168 * s + inf) * hipFlare,
        0,
        cosA * (0.128 * s + inf) * hipFlare,
      ];
    });

    const legBotY = isCargo ? 0.14 * s : 0.71 * s;
    const legTopY = 0.91 * s;
    const legSegV = isCargo ? 18 : 7;
    const makeLeg = (sideSign: 1 | -1) =>
      buildCylindricalTubeQuad(18, legSegV, legBotY, legTopY, (v, ang) => {
        // v=0 cuff -> v=1 upper thigh
        const legCx = sideSign * 0.105 * s;
        const rBase = THREE.MathUtils.lerp(isCargo ? 0.068 : 0.084, 0.092, v) * s + inf;
        const cargoBellows = isCargo ? Math.sin(v * Math.PI) * 0.012 * s : 0;
        return [
          legCx + Math.sin(ang) * (rBase + cargoBellows),
          0,
          Math.cos(ang) * (rBase * 1.04 + cargoBellows),
        ];
      });

    return mergeQuadMeshes([waistTube, makeLeg(1), makeLeg(-1)]);
  }

  if (preset === 'preset-crop-jacket') {
    // Cropped jacket body + horizontal T-pose left & right upper-arm short sleeves along ±X
    const torsoShell = buildCylindricalTubeQuad(30, 10, 1.13 * s, 1.41 * s, (v, ang) => {
      const sinA = Math.sin(ang);
      const cosA = Math.cos(ang);
      const neckScoop = v > 0.78 ? -((v - 0.78) / 0.22) * (Math.abs(sinA) < 0.45 ? 0.035 : 0.015) * s : 0;
      const flare = 1.0 + v * 0.05;
      return [
        sinA * (0.188 * s + inf) * flare,
        neckScoop,
        cosA * (0.142 * s + inf) * flare - 0.025 * s,
      ];
    });
    const makeHorizontalSleeve = (sideSign: 1 | -1) =>
      buildCylindricalTubeQuad(16, 6, 0, 1, (v, ang) => {
        const xPos = sideSign * THREE.MathUtils.lerp(0.165, 0.325, v) * s;
        const rArm = THREE.MathUtils.lerp(0.064, 0.056, v) * s + inf;
        return [
          xPos,
          1.388 * s + Math.cos(ang) * rArm - v,
          -0.032 * s + Math.sin(ang) * rArm,
        ];
      });
    return mergeQuadMeshes([torsoShell, makeHorizontalSleeve(1), makeHorizontalSleeve(-1)]);
  }

  // Cylindrical torso wrap for `preset-top` or `preset-vest`
  const segU = 28;
  const segV = preset === 'preset-vest' ? 14 : 8;
  const yBot = preset === 'preset-vest' ? 0.98 * s : 1.19 * s;
  const yTop = preset === 'preset-vest' ? 1.44 * s : 1.38 * s;
  const rx = (preset === 'preset-vest' ? 0.195 : 0.185) * s + inf;
  const rz = (preset === 'preset-vest' ? 0.145 : 0.138) * s + inf;

  return buildCylindricalTubeQuad(segU, segV, yBot, yTop, (v, ang) => {
    const flare = 1.0 + Math.sin(v * Math.PI) * 0.06;
    return [Math.sin(ang) * rx * flare, 0, Math.cos(ang) * rz * flare];
  });
}

/**
 * Extracts a painted vertex mask (`mask[v] >= 0.5`) from any body `BufferGeometry` into a
 * standalone inflated garment `BufferGeometry` (never mutating the source body mesh!).
 */
export function extractMaskedGarmentFromBody(
  bodyGeometry: THREE.BufferGeometry,
  mask: Float32Array,
  inflateMm: number
): THREE.BufferGeometry | null {
  const posAttr = bodyGeometry.getAttribute('position');
  const nrmAttr = bodyGeometry.getAttribute('normal');
  const uvAttr = bodyGeometry.getAttribute('uv');
  const idxAttr = bodyGeometry.getIndex();
  if (!posAttr || !nrmAttr) return null;

  const triCount = idxAttr ? Math.floor(idxAttr.count / 3) : Math.floor(posAttr.count / 3);
  const oldToNew = new Map<number, number>();
  const outPos: number[] = [];
  const outUv: number[] = [];
  const outIdx: number[] = [];
  const inf = inflateMm * 0.001;

  const getVert = (origIdx: number): number => {
    const existing = oldToNew.get(origIdx);
    if (existing !== undefined) return existing;
    const next = outPos.length / 3;
    oldToNew.set(origIdx, next);
    outPos.push(
      posAttr.getX(origIdx) + nrmAttr.getX(origIdx) * inf,
      posAttr.getY(origIdx) + nrmAttr.getY(origIdx) * inf,
      posAttr.getZ(origIdx) + nrmAttr.getZ(origIdx) * inf
    );
    outUv.push(uvAttr ? uvAttr.getX(origIdx) : 0, uvAttr ? uvAttr.getY(origIdx) : 0);
    return next;
  };

  for (let t = 0; t < triCount; t++) {
    const a = idxAttr ? idxAttr.getX(t * 3) : t * 3;
    const b = idxAttr ? idxAttr.getX(t * 3 + 1) : t * 3 + 1;
    const c = idxAttr ? idxAttr.getX(t * 3 + 2) : t * 3 + 2;
    if (mask[a] >= 0.5 && mask[b] >= 0.5 && mask[c] >= 0.5) {
      outIdx.push(getVert(a), getVert(b), getVert(c));
    }
  }

  if (outIdx.length < 3) return null;

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(outPos), 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(outUv), 2));
  geo.setIndex(outIdx);
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Applies a 3D spherical spray-paint brush (with optional X-mirror symmetry) to `mask`.
 */
export function applySprayBrushToMask(
  bodyGeometry: THREE.BufferGeometry,
  mask: Float32Array,
  hitPoint: THREE.Vector3,
  radiusM: number,
  erase: boolean,
  mirrorX: boolean,
  posedMesh?: THREE.SkinnedMesh
): number {
  const posAttr = bodyGeometry.getAttribute('position');
  if (!posAttr) return 0;
  const r2 = radiusM * radiusM;
  const val = erase ? 0 : 1;
  let changed = 0;

  const point = new THREE.Vector3();
  const mirrorHit = hitPoint.clone();
  if (posedMesh) {
    posedMesh.updateWorldMatrix(true, false);
    posedMesh.worldToLocal(mirrorHit);
    mirrorHit.x *= -1;
    posedMesh.localToWorld(mirrorHit);
  } else mirrorHit.x *= -1;
  for (let i = 0; i < posAttr.count; i++) {
    if (posedMesh) posedMesh.localToWorld(posedMesh.getVertexPosition(i, point));
    else point.fromBufferAttribute(posAttr, i);
    const hitPrimary = point.distanceToSquared(hitPoint) <= r2;
    const hitMirror = mirrorX && point.distanceToSquared(mirrorHit) <= r2;
    if ((hitPrimary || hitMirror) && mask[i] !== val) {
      mask[i] = val;
      changed++;
    }
  }
  return changed;
}
