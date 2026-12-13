import * as THREE from 'three';
import { sampleChainPointAtDistance } from './chainPath.ts';
import type { MeleeVec3, PreviewAction } from './types.ts';

export type MeleeAudioStyle = 'blade' | 'blunt' | 'polearm' | 'chainsaw' | 'shield' | 'knucks' | 'flail';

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

export interface MeleePreviewPose {
  position: MeleeVec3;
  rotation: MeleeVec3;
  smoothTime: number;
  phase: 'windup' | 'strike' | 'recovery' | 'parry' | 'idle';
}

export interface FpsSwingPose {
  position: MeleeVec3;
  rotation: MeleeVec3;
}

export interface MeleeConeTarget {
  id: string;
  position: MeleeVec3;
}

export interface MeleeConeHit {
  id: string;
  distanceM: number;
  dot: number;
  impulse: MeleeVec3;
  damage: number;
}

export interface RadialBlastHit {
  id: string;
  distanceM: number;
  impulse: MeleeVec3;
}

export function getWeaponSwingDuration(kind: string, handedness: '1H' | '2H' = '1H'): number {
  if (kind === 'dagger') return 0.72;
  if (kind === 'heavy_sword' || kind === 'spear' || kind === 'chainsaw' || handedness === '2H') return 1.2;
  return 1.0;
}

export function getMeleeSwingWindow(
  animDuration = 1.0,
  swingStart = DEFAULT_SWING_WINDOW_START,
  swingEnd = DEFAULT_SWING_WINDOW_END,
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
  swingEnd = DEFAULT_SWING_WINDOW_END,
): boolean {
  const { startSec, endSec } = getMeleeSwingWindow(animDuration, swingStart, swingEnd);
  return elapsedSec >= startSec && elapsedSec < endSec;
}

/**
 * Evaluates target local pivot translation, XYZ Euler rotation, and damping smoothTime for
 * idle, parry, and 3-phase swing (windup -> active forward slash -> recovery) preview actions.
 */
export function evaluateMeleePreviewPose(
  action: PreviewAction,
  elapsedSec = 0,
  animDuration = 1.0,
): MeleePreviewPose {
  if (action === 'swing') {
    const dur = Math.max(0.05, animDuration);
    const swingWin = getMeleeSwingWindow(dur);
    if (elapsedSec < swingWin.startSec) {
      return {
        position: [-0.04, 0.05, -0.05],
        rotation: [-0.45, 0.18, 0.22],
        smoothTime: 0.055 * dur,
        phase: 'windup',
      };
    }
    if (elapsedSec < swingWin.endSec) {
      return {
        position: [0, 0.02, 0.04],
        rotation: [1.18, -0.1, -0.12],
        smoothTime: 0.038 * dur,
        phase: 'strike',
      };
    }
    return {
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      smoothTime: 0.09,
      phase: 'recovery',
    };
  }
  if (action === 'parry') {
    return {
      position: [-0.08, 0.05, 0.14],
      rotation: [0.32, 0.46, -0.76],
      smoothTime: 0.085,
      phase: 'parry',
    };
  }
  return {
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    smoothTime: 0.11,
    phase: 'idle',
  };
}

/**
 * Evaluates first-person viewmodel swing offset/rotation at normalized progress `t in [0, 1]`
 * for unarmed punch (`knucks`), heavy overhead smash, or alternating diagonal combo slash.
 */
export function evaluateFpsMeleeSwingPose(
  style: MeleeAudioStyle,
  progress01: number,
  heavy: boolean,
  comboSide: 1 | -1 = 1,
): FpsSwingPose {
  const t = THREE.MathUtils.clamp(progress01, 0, 1);
  if (style === 'knucks') {
    const punch = Math.sin(t * Math.PI);
    return {
      position: [0, heavy ? punch * 0.24 : 0, -punch * (heavy ? 0.58 : 0.42)],
      rotation: [heavy ? 0.45 * punch : -0.25 * punch, 0, 0],
    };
  }
  if (heavy) {
    if (t < 0.32) {
      const w = t / 0.32;
      return {
        position: [0, w * 0.28, 0],
        rotation: [w * 0.95, 0, 0],
      };
    }
    const f = (t - 0.32) / 0.68;
    const easeOut = 1 - Math.pow(1 - f, 3);
    return {
      position: [0, 0.28 - easeOut * 0.52, -Math.sin(f * Math.PI) * 0.32],
      rotation: [0.95 - easeOut * 2.15, 0, 0],
    };
  }
  const arc = Math.sin(t * Math.PI);
  const sweep = (t * 2 - 1) * comboSide;
  return {
    position: [-sweep * 0.32, -arc * 0.14, -arc * 0.28],
    rotation: [-arc * 1.15, sweep * 0.95, sweep * 0.55],
  };
}

/**
 * Resolves melee strike cone contacts and linear impulses against world-space targets.
 */
export function evaluateMeleeStrikeCone(
  origin: MeleeVec3,
  forward: MeleeVec3,
  targets: readonly MeleeConeTarget[],
  reachM: number,
  impulse: number,
  heavy: boolean,
  minConeDot = 0.35,
): MeleeConeHit[] {
  const fLen = Math.hypot(forward[0], forward[1], forward[2]) || 1;
  const fx = forward[0] / fLen;
  const fy = forward[1] / fLen;
  const fz = forward[2] / fLen;
  const mult = heavy ? 1.85 : 1.0;
  const pushMag = impulse * mult;
  const maxDist = reachM + 0.45;
  const hits: MeleeConeHit[] = [];

  for (const target of targets) {
    const dx = target.position[0] - origin[0];
    const dy = target.position[1] - origin[1];
    const dz = target.position[2] - origin[2];
    const dist = Math.hypot(dx, dy, dz);
    if (dist > maxDist || dist < 1e-4) continue;
    const dot = (dx * fx + dy * fy + dz * fz) / dist;
    if (dot < minConeDot && dist > 1.2) continue;
    const dirX = dx / dist;
    const dirZ = dz / dist;
    hits.push({
      id: target.id,
      distanceM: dist,
      dot,
      impulse: [
        (fx * 0.65 + dirX * 0.35) * pushMag,
        (heavy ? 0.55 : 0.32) * pushMag,
        (fz * 0.65 + dirZ * 0.35) * pushMag,
      ],
      damage: heavy ? 2 : 1,
    });
  }
  return hits;
}

/** Evaluates linear radial falloff blast-wave impulses from an explosive detonation center. */
export function evaluateRadialBlastWave(
  center: MeleeVec3,
  targets: readonly MeleeConeTarget[],
  radiusM = 5.5,
  peakImpulse = 42,
): RadialBlastHit[] {
  const out: RadialBlastHit[] = [];
  const safeRadius = Math.max(1e-3, radiusM);
  for (const target of targets) {
    const dx = target.position[0] - center[0];
    const dy = target.position[1] - center[1] + 0.5;
    const dz = target.position[2] - center[2];
    const dist = Math.hypot(dx, dy, dz);
    if (dist > safeRadius || dist < 1e-4) continue;
    const falloff = (1 - dist / safeRadius) * peakImpulse;
    out.push({
      id: target.id,
      distanceM: dist,
      impulse: [(dx / dist) * falloff, Math.max(0.45, dy / dist) * falloff, (dz / dist) * falloff],
    });
  }
  return out;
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
const _segmentA = new THREE.Vector3();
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
  out2: THREE.Vector3,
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
  outBoxPt: THREE.Vector3,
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

function closestSegmentToBox(
  segmentA: THREE.Vector3,
  segB: THREE.Vector3,
  center: THREE.Vector3,
  half: readonly [number, number, number],
  outSegPt: THREE.Vector3,
  outBoxPt: THREE.Vector3,
): number {
  let lo = 0;
  let hi = 1;
  const phi = 0.38196601125;
  let m1 = lo + (hi - lo) * phi;
  let m2 = hi - (hi - lo) * phi;

  const evalS = (s: number): number => {
    _tmpPt.lerpVectors(segmentA, segB, s);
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
  outSegPt.lerpVectors(segmentA, segB, bestS);
  const midDist = pointToBoxDistSq(outSegPt, center, half, outBoxPt);
  const d0 = pointToBoxDistSq(segmentA, center, half, _clamped);
  const d1 = pointToBoxDistSq(segB, center, half, _clamped);

  if (d0 < midDist && d0 <= d1) {
    outSegPt.copy(segmentA);
    return pointToBoxDistSq(outSegPt, center, half, outBoxPt);
  }
  if (d1 < midDist) {
    outSegPt.copy(segB);
    return pointToBoxDistSq(outSegPt, center, half, outBoxPt);
  }
  return midDist;
}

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
    _segmentA.lerpVectors(_prevBaseL, _currBaseL, alpha);
    _segB.lerpVectors(_prevTipL, _currTipL, alpha);

    const torsoDistSq = closestSegmentToBox(
      _segmentA,
      _segB,
      _torsoCenter,
      input.dummyTorsoHalfExtents,
      _pBlade,
      _pTarget,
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

    const postDistSq = closestPointsSegments(_segmentA, _segB, _postA, _postB, _pBlade, _pTarget);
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
  outTan: THREE.Vector3,
): void {
  const sample = sampleChainPointAtDistance(distance, straight, radius);
  outPos.set(sample.position[0], centerY + sample.position[1], sample.position[2]);
  outTan.set(sample.tangent[0], sample.tangent[1], sample.tangent[2]);
}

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
      _chainTanDummy,
    );

    _segmentA.copy(_chainPtA).applyMatrix4(_wepToDummyMat);
    _segB.copy(_chainPtB).applyMatrix4(_wepToDummyMat);
    _normalMat.getNormalMatrix(_wepToDummyMat);
    _chainTanDummy.copy(_chainTanLocal).multiplyScalar(speedSign).applyMatrix3(_normalMat);

    const torsoDistSq = closestSegmentToBox(
      _segmentA,
      _segB,
      _torsoCenter,
      input.dummyTorsoHalfExtents,
      _pBlade,
      _pTarget,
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

    const postDistSq = closestPointsSegments(_segmentA, _segB, _postA, _postB, _pBlade, _pTarget);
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
