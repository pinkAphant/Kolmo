import * as THREE from 'three';

export interface BladeSegmentLocal {
  baseLocal: THREE.Vector3;
  tipLocal: THREE.Vector3;
  bladeLengthM: number;
  estimatedMassKg: number;
}

export interface MeleeSwingContactInput {
  prevBase: THREE.Vector3;
  prevTip: THREE.Vector3;
  currBase: THREE.Vector3;
  currTip: THREE.Vector3;
  dt: number;
  dummyWorldMatrix: THREE.Matrix4;
  dummyTorsoHalfExtents: readonly [number, number, number];
  dummyTorsoCenterLocal?: readonly [number, number, number];
  dummyPostRadius: number;
  dummyPostHeight: number;
  dummyPostBaseLocal?: readonly [number, number, number];
  weaponMassKg: number;
  bladeContactRadius?: number;
  substeps?: number;
}

export interface MeleeSwingContactResult {
  hit: boolean;
  hitPart: 'torso' | 'post' | null;
  hitPointWorld: THREE.Vector3 | null;
  normalWorld: THREE.Vector3 | null;
  tipSpeedMps: number;
  impulseNs: number;
  signedTiltTorque: number;
}

export const DEFAULT_SWING_WINDOW_START = 0.14;
export const DEFAULT_SWING_WINDOW_END = 0.38;

export interface MeleeSwingWindow {
  startSec: number;
  endSec: number;
}

export function getWeaponSwingDuration(kind: string, handedness: '1H' | '2H' = '1H'): number {
  if (kind === 'dagger') return 0.72;
  if (kind === 'heavy_sword' || kind === 'spear' || kind === 'chainsaw' || handedness === '2H') return 1.2;
  return 1.0;
}

export function getMeleeSwingWindow(
  animDuration = 1.0,
  swingStart = DEFAULT_SWING_WINDOW_START,
  swingEnd = DEFAULT_SWING_WINDOW_END
): MeleeSwingWindow {
  const dur = Math.max(0.05, animDuration);
  return {
    startSec: swingStart * dur,
    endSec: swingEnd * dur,
  };
}

export function isWithinMeleeSwingWindow(
  elapsedSec: number,
  animDuration = 1.0,
  swingStart = DEFAULT_SWING_WINDOW_START,
  swingEnd = DEFAULT_SWING_WINDOW_END
): boolean {
  const { startSec, endSec } = getMeleeSwingWindow(animDuration, swingStart, swingEnd);
  return elapsedSec >= startSec && elapsedSec < endSec;
}

export interface ChainsawContactInput {
  weaponWorldMatrix: THREE.Matrix4;
  barCenterLocalY: number;
  barStraightLength: number;
  barRadius?: number;
  linkCount?: number;
  chainPhaseM?: number;
  chainSpeedMps: number;
  dt: number;
  dummyWorldMatrix: THREE.Matrix4;
  dummyTorsoHalfExtents: readonly [number, number, number];
  dummyTorsoCenterLocal?: readonly [number, number, number];
  dummyPostRadius: number;
  dummyPostHeight: number;
  dummyPostBaseLocal?: readonly [number, number, number];
  toothContactRadius?: number;
}

export interface ChainsawContactResult {
  hit: boolean;
  hitPart: 'torso' | 'post' | null;
  hitLinkIndex: number;
  hitPointWorld: THREE.Vector3 | null;
  normalWorld: THREE.Vector3 | null;
  chainSpeedMps: number;
  damage: number;
  impulseNs: number;
  signedTiltTorque: number;
}

const _invDummyMat = new THREE.Matrix4();
const _normalMat = new THREE.Matrix3();
const _prevBaseL = new THREE.Vector3();
const _prevTipL = new THREE.Vector3();
const _currBaseL = new THREE.Vector3();
const _currTipL = new THREE.Vector3();
const _segA = new THREE.Vector3();
const _segB = new THREE.Vector3();
const _postA = new THREE.Vector3();
const _postB = new THREE.Vector3();
const _pBlade = new THREE.Vector3();
const _pTarget = new THREE.Vector3();
const _deltaTip = new THREE.Vector3();
const _torsoCenter = new THREE.Vector3();
const _tmpPt = new THREE.Vector3();
const _clamped = new THREE.Vector3();
const _localBox = new THREE.Box3();
const _meshBox = new THREE.Box3();
const _rootInv = new THREE.Matrix4();
const _relMat = new THREE.Matrix4();
const _wepToDummyMat = new THREE.Matrix4();
const _chainPtA = new THREE.Vector3();
const _chainPtB = new THREE.Vector3();
const _chainTanLocal = new THREE.Vector3();
const _chainTanDummy = new THREE.Vector3();

/**
 * Extracts the local-space blade/striking segment from `Socket_Blade`/`Socket_Guard`
 * up to the weapon's `+Y` tip (`Box3.max.y`) plus an SI mass estimate from overall volume.
 */
export function extractBladeSegmentLocal(weaponRoot: THREE.Object3D): BladeSegmentLocal {
  weaponRoot.updateMatrixWorld(true);
  _rootInv.copy(weaponRoot.matrixWorld).invert();
  _localBox.makeEmpty();

  weaponRoot.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.visible || !obj.geometry) return;
    if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox();
    if (!obj.geometry.boundingBox) return;
    _meshBox.copy(obj.geometry.boundingBox);
    _relMat.multiplyMatrices(_rootInv, obj.matrixWorld);
    _meshBox.applyMatrix4(_relMat);
    _localBox.union(_meshBox);
  });

  const socketBlade = weaponRoot.getObjectByName('Socket_Blade');
  const socketGuard = weaponRoot.getObjectByName('Socket_Guard');
  const baseY = socketBlade?.position.y ?? socketGuard?.position.y ?? 0;
  const tipY = _localBox.isEmpty() ? baseY + 0.2 : Math.max(baseY + 0.05, _localBox.max.y);
  const bladeLengthM = Math.max(0.05, tipY - baseY);
  const estimatedMassKg = THREE.MathUtils.clamp(0.42 + bladeLengthM * 1.15, 0.35, 3.8);

  return {
    baseLocal: new THREE.Vector3(0, baseY, 0),
    tipLocal: new THREE.Vector3(0, tipY, 0),
    bladeLengthM,
    estimatedMassKg,
  };
}

function closestPointsSegments(
  p1: THREE.Vector3,
  q1: THREE.Vector3,
  p2: THREE.Vector3,
  q2: THREE.Vector3,
  out1: THREE.Vector3,
  out2: THREE.Vector3
): number {
  const d1x = q1.x - p1.x;
  const d1y = q1.y - p1.y;
  const d1z = q1.z - p1.z;
  const d2x = q2.x - p2.x;
  const d2y = q2.y - p2.y;
  const d2z = q2.z - p2.z;
  const rx = p1.x - p2.x;
  const ry = p1.y - p2.y;
  const rz = p1.z - p2.z;

  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;

  let s = 0;
  let t = 0;

  if (a <= 1e-12 && e <= 1e-12) {
    out1.copy(p1);
    out2.copy(p2);
    return p1.distanceToSquared(p2);
  }
  if (a <= 1e-12) {
    t = THREE.MathUtils.clamp(f / e, 0, 1);
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= 1e-12) {
      s = THREE.MathUtils.clamp(-c / a, 0, 1);
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = a * e - b * b;
      if (denom > 1e-12) {
        s = THREE.MathUtils.clamp((b * f - c * e) / denom, 0, 1);
      }
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = THREE.MathUtils.clamp(-c / a, 0, 1);
      } else if (t > 1) {
        t = 1;
        s = THREE.MathUtils.clamp((b - c) / a, 0, 1);
      }
    }
  }

  out1.set(p1.x + d1x * s, p1.y + d1y * s, p1.z + d1z * s);
  out2.set(p2.x + d2x * t, p2.y + d2y * t, p2.z + d2z * t);
  return out1.distanceToSquared(out2);
}

function pointToBoxDistSq(
  pt: THREE.Vector3,
  center: THREE.Vector3,
  half: readonly [number, number, number],
  outBoxPt: THREE.Vector3
): number {
  const cx = THREE.MathUtils.clamp(pt.x, center.x - half[0], center.x + half[0]);
  const cy = THREE.MathUtils.clamp(pt.y, center.y - half[1], center.y + half[1]);
  const cz = THREE.MathUtils.clamp(pt.z, center.z - half[2], center.z + half[2]);
  outBoxPt.set(cx, cy, cz);
  const dx = pt.x - cx;
  const dy = pt.y - cy;
  const dz = pt.z - cz;
  return dx * dx + dy * dy + dz * dz;
}

/**
 * Closest distance squared between a line segment `[segA, segB]` and an axis-aligned box
 * centered at `center` with `half` extents (convex 1D ternary/golden refinement).
 */
function closestSegmentToBox(
  segA: THREE.Vector3,
  segB: THREE.Vector3,
  center: THREE.Vector3,
  half: readonly [number, number, number],
  outSegPt: THREE.Vector3,
  outBoxPt: THREE.Vector3
): number {
  let lo = 0;
  let hi = 1;
  const phi = 0.38196601125;
  let m1 = lo + (hi - lo) * phi;
  let m2 = hi - (hi - lo) * phi;

  const evalS = (s: number): number => {
    _tmpPt.lerpVectors(segA, segB, s);
    return pointToBoxDistSq(_tmpPt, center, half, _clamped);
  };

  let f1 = evalS(m1);
  let f2 = evalS(m2);
  for (let i = 0; i < 16; i++) {
    if (f1 < f2) {
      hi = m2;
      m2 = m1;
      f2 = f1;
      m1 = lo + (hi - lo) * phi;
      f1 = evalS(m1);
    } else {
      lo = m1;
      m1 = m2;
      f1 = f2;
      m2 = hi - (hi - lo) * phi;
      f2 = evalS(m2);
    }
  }

  const bestS = 0.5 * (lo + hi);
  outSegPt.lerpVectors(segA, segB, bestS);
  const midDist = pointToBoxDistSq(outSegPt, center, half, outBoxPt);
  const d0 = pointToBoxDistSq(segA, center, half, _clamped);
  const d1 = pointToBoxDistSq(segB, center, half, _clamped);

  if (d0 < midDist && d0 <= d1) {
    outSegPt.copy(segA);
    return pointToBoxDistSq(outSegPt, center, half, outBoxPt);
  }
  if (d1 < midDist) {
    outSegPt.copy(segB);
    return pointToBoxDistSq(outSegPt, center, half, outBoxPt);
  }
  return midDist;
}

/**
 * Sweeps the world-space blade edge segment `[prevBase -> prevTip]` to `[currBase -> currTip]`
 * across `substeps` against the Range Dummy's torso OBB and post capsule in world space.
 */
export function stepMeleeSwingContact(input: MeleeSwingContactInput): MeleeSwingContactResult {
  const safeDt = Math.max(input.dt, 1e-4);
  _deltaTip.subVectors(input.currTip, input.prevTip);
  const tipSpeedMps = _deltaTip.length() / safeDt;

  const substeps = Math.max(1, input.substeps ?? 8);
  const bladeRadius = input.bladeContactRadius ?? 0.012;
  const torsoRadiusSq = bladeRadius * bladeRadius;
  const postContactR = input.dummyPostRadius + bladeRadius;
  const postContactRSq = postContactR * postContactR;

  _invDummyMat.copy(input.dummyWorldMatrix).invert();
  _prevBaseL.copy(input.prevBase).applyMatrix4(_invDummyMat);
  _prevTipL.copy(input.prevTip).applyMatrix4(_invDummyMat);
  _currBaseL.copy(input.currBase).applyMatrix4(_invDummyMat);
  _currTipL.copy(input.currTip).applyMatrix4(_invDummyMat);

  const tc = input.dummyTorsoCenterLocal ?? [0, 0.52, 0];
  _torsoCenter.set(tc[0], tc[1], tc[2]);

  const pb = input.dummyPostBaseLocal ?? [0, 0, 0];
  _postA.set(pb[0], pb[1], pb[2]);
  _postB.set(pb[0], pb[1] + input.dummyPostHeight, pb[2]);

  for (let step = 1; step <= substeps; step++) {
    const alpha = step / substeps;
    _segA.lerpVectors(_prevBaseL, _currBaseL, alpha);
    _segB.lerpVectors(_prevTipL, _currTipL, alpha);

    const torsoDistSq = closestSegmentToBox(
      _segA,
      _segB,
      _torsoCenter,
      input.dummyTorsoHalfExtents,
      _pBlade,
      _pTarget
    );

    if (torsoDistSq <= torsoRadiusSq) {
      const normalLocal = _pBlade.clone().sub(_pTarget);
      if (normalLocal.lengthSq() < 1e-10) {
        normalLocal.subVectors(_prevTipL, _currTipL);
        if (normalLocal.lengthSq() < 1e-10) normalLocal.set(0, 0, -1);
      }
      normalLocal.normalize();

      const hitPointWorld = _pTarget.clone().applyMatrix4(input.dummyWorldMatrix);
      _normalMat.getNormalMatrix(input.dummyWorldMatrix);
      const normalWorld = normalLocal.clone().applyMatrix3(_normalMat).normalize();

      const velLocalZ = (_currTipL.z - _prevTipL.z) / safeDt;
      const impulseNs = Math.max(0.05, input.weaponMassKg * tipSpeedMps * 0.85);
      const sign = Math.abs(velLocalZ) > 0.05 ? Math.sign(velLocalZ) : -Math.sign(normalLocal.z || -1);
      const leverArm = Math.max(0.2, _pTarget.y);
      const signedTiltTorque = sign * impulseNs * leverArm;

      return {
        hit: true,
        hitPart: 'torso',
        hitPointWorld,
        normalWorld,
        tipSpeedMps,
        impulseNs,
        signedTiltTorque,
      };
    }

    const postDistSq = closestPointsSegments(_segA, _segB, _postA, _postB, _pBlade, _pTarget);
    if (postDistSq <= postContactRSq) {
      const normalLocal = _pBlade.clone().sub(_pTarget);
      if (normalLocal.lengthSq() < 1e-10) normalLocal.set(0, 0, -1);
      normalLocal.normalize();

      const surfaceLocal = _pTarget.clone().addScaledVector(normalLocal, input.dummyPostRadius);
      const hitPointWorld = surfaceLocal.applyMatrix4(input.dummyWorldMatrix);
      _normalMat.getNormalMatrix(input.dummyWorldMatrix);
      const normalWorld = normalLocal.clone().applyMatrix3(_normalMat).normalize();

      const velLocalZ = (_currTipL.z - _prevTipL.z) / safeDt;
      const impulseNs = Math.max(0.05, input.weaponMassKg * tipSpeedMps * 0.72);
      const sign = Math.abs(velLocalZ) > 0.05 ? Math.sign(velLocalZ) : -Math.sign(normalLocal.z || -1);
      const leverArm = Math.max(0.12, _pTarget.y);
      const signedTiltTorque = sign * impulseNs * leverArm;

      return {
        hit: true,
        hitPart: 'post',
        hitPointWorld,
        normalWorld,
        tipSpeedMps,
        impulseNs,
        signedTiltTorque,
      };
    }
  }

  return {
    hit: false,
    hitPart: null,
    hitPointWorld: null,
    normalWorld: null,
    tipSpeedMps,
    impulseNs: 0,
    signedTiltTorque: 0,
  };
}

function sampleCapsuleChainPoint(
  distance: number,
  straight: number,
  radius: number,
  centerY: number,
  outPos: THREE.Vector3,
  outTan: THREE.Vector3
): void {
  const half = straight * 0.5;
  const arc = Math.PI * radius;
  const perimeter = straight * 2 + arc * 2;
  let rem = ((distance % perimeter) + perimeter) % perimeter;
  let y = 0;
  let z = 0;
  let dy = 0;
  let dz = 0;

  if (rem < straight) {
    y = -half + rem;
    z = radius;
    dy = 1;
  } else if ((rem -= straight) < arc) {
    const angle = rem / radius;
    y = half + Math.sin(angle) * radius;
    z = Math.cos(angle) * radius;
    dy = Math.cos(angle);
    dz = -Math.sin(angle);
  } else if ((rem -= arc) < straight) {
    y = half - rem;
    z = -radius;
    dy = -1;
  } else {
    rem -= straight;
    const angle = rem / radius;
    y = -half - Math.sin(angle) * radius;
    z = -Math.cos(angle) * radius;
    dy = -Math.cos(angle);
    dz = Math.sin(angle);
  }

  outPos.set(0, centerY + y, z);
  const len = Math.hypot(dy, dz) || 1;
  outTan.set(0, dy / len, dz / len);
}

/**
 * Tests all `N` chain-link segments around a chainsaw's guide-bar capsule loop against
 * a target OBB (`torso`) and cylindrical post (`post`), computing tangential cutting
 * impulse and continuous damage when the chain is spinning (`|chainSpeedMps| > 0.05`).
 */
export function stepChainsawContact(input: ChainsawContactInput): ChainsawContactResult {
  const speed = Math.abs(input.chainSpeedMps);
  const safeDt = Math.max(input.dt, 1e-4);
  if (speed <= 0.05) {
    return {
      hit: false,
      hitPart: null,
      hitLinkIndex: -1,
      hitPointWorld: null,
      normalWorld: null,
      chainSpeedMps: speed,
      damage: 0,
      impulseNs: 0,
      signedTiltTorque: 0,
    };
  }

  const straight = Math.max(0.05, input.barStraightLength);
  const radius = Math.max(0.008, input.barRadius ?? 0.047);
  const linkCount = Math.max(6, Math.round(input.linkCount ?? 24));
  const perimeter = straight * 2 + 2 * Math.PI * radius;
  const pitch = perimeter / linkCount;
  const phase = input.chainPhaseM ?? 0;
  const toothRadius = input.toothContactRadius ?? 0.018;
  const torsoRadiusSq = toothRadius * toothRadius;
  const postContactR = input.dummyPostRadius + toothRadius;
  const postContactRSq = postContactR * postContactR;

  _invDummyMat.copy(input.dummyWorldMatrix).invert();
  _wepToDummyMat.multiplyMatrices(_invDummyMat, input.weaponWorldMatrix);

  const tc = input.dummyTorsoCenterLocal ?? [0, 0.52, 0];
  _torsoCenter.set(tc[0], tc[1], tc[2]);

  const pb = input.dummyPostBaseLocal ?? [0, 0, 0];
  _postA.set(pb[0], pb[1], pb[2]);
  _postB.set(pb[0], pb[1] + input.dummyPostHeight, pb[2]);

  const speedSign = Math.sign(input.chainSpeedMps) || 1;

  for (let i = 0; i < linkCount; i++) {
    sampleCapsuleChainPoint(phase + i * pitch, straight, radius, input.barCenterLocalY, _chainPtA, _chainTanLocal);
    sampleCapsuleChainPoint(
      phase + (i + 1) * pitch,
      straight,
      radius,
      input.barCenterLocalY,
      _chainPtB,
      _chainTanDummy
    );

    _segA.copy(_chainPtA).applyMatrix4(_wepToDummyMat);
    _segB.copy(_chainPtB).applyMatrix4(_wepToDummyMat);
    _normalMat.getNormalMatrix(_wepToDummyMat);
    _chainTanDummy.copy(_chainTanLocal).multiplyScalar(speedSign).applyMatrix3(_normalMat);

    const torsoDistSq = closestSegmentToBox(
      _segA,
      _segB,
      _torsoCenter,
      input.dummyTorsoHalfExtents,
      _pBlade,
      _pTarget
    );
    if (torsoDistSq <= torsoRadiusSq) {
      const normalLocal = _pBlade.clone().sub(_pTarget);
      if (normalLocal.lengthSq() < 1e-10) normalLocal.set(0, 0, -1);
      normalLocal.normalize();

      const hitPointWorld = _pTarget.clone().applyMatrix4(input.dummyWorldMatrix);
      _normalMat.getNormalMatrix(input.dummyWorldMatrix);
      const normalWorld = normalLocal.clone().applyMatrix3(_normalMat).normalize();

      const damage = speed * safeDt * 22.0;
      const impulseNs = Math.max(0.08, 0.42 * speed * Math.max(safeDt, 0.016) * 14.0);
      const sign = Math.abs(_chainTanDummy.z) > 0.05 ? Math.sign(_chainTanDummy.z) : -Math.sign(normalLocal.z || -1);
      const leverArm = Math.max(0.2, _pTarget.y);
      const signedTiltTorque = sign * impulseNs * leverArm;

      return {
        hit: true,
        hitPart: 'torso',
        hitLinkIndex: i,
        hitPointWorld,
        normalWorld,
        chainSpeedMps: speed,
        damage,
        impulseNs,
        signedTiltTorque,
      };
    }

    const postDistSq = closestPointsSegments(_segA, _segB, _postA, _postB, _pBlade, _pTarget);
    if (postDistSq <= postContactRSq) {
      const normalLocal = _pBlade.clone().sub(_pTarget);
      if (normalLocal.lengthSq() < 1e-10) normalLocal.set(0, 0, -1);
      normalLocal.normalize();

      const surfaceLocal = _pTarget.clone().addScaledVector(normalLocal, input.dummyPostRadius);
      const hitPointWorld = surfaceLocal.applyMatrix4(input.dummyWorldMatrix);
      _normalMat.getNormalMatrix(input.dummyWorldMatrix);
      const normalWorld = normalLocal.clone().applyMatrix3(_normalMat).normalize();

      const damage = speed * safeDt * 18.0;
      const impulseNs = Math.max(0.06, 0.36 * speed * Math.max(safeDt, 0.016) * 12.0);
      const sign = Math.abs(_chainTanDummy.z) > 0.05 ? Math.sign(_chainTanDummy.z) : -Math.sign(normalLocal.z || -1);
      const leverArm = Math.max(0.12, _pTarget.y);
      const signedTiltTorque = sign * impulseNs * leverArm;

      return {
        hit: true,
        hitPart: 'post',
        hitLinkIndex: i,
        hitPointWorld,
        normalWorld,
        chainSpeedMps: speed,
        damage,
        impulseNs,
        signedTiltTorque,
      };
    }
  }

  return {
    hit: false,
    hitPart: null,
    hitLinkIndex: -1,
    hitPointWorld: null,
    normalWorld: null,
    chainSpeedMps: speed,
    damage: 0,
    impulseNs: 0,
    signedTiltTorque: 0,
  };
}
