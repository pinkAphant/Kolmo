import * as THREE from 'three';

// Module-scope scratch math objects (zero per-frame heap allocation)
const _pRoot = new THREE.Vector3();
const _pMid = new THREE.Vector3();
const _pEnd = new THREE.Vector3();
const _vRootMid = new THREE.Vector3();
const _vMidEnd = new THREE.Vector3();
const _vRootTarget = new THREE.Vector3();
const _vPole = new THREE.Vector3();
const _bendAxis = new THREE.Vector3();
const _curDir = new THREE.Vector3();
const _desiredMidDir = new THREE.Vector3();
const _desiredEndDir = new THREE.Vector3();
const _parentWorldQ = new THREE.Quaternion();
const _rootWorldQ = new THREE.Quaternion();
const _midWorldQ = new THREE.Quaternion();
const _deltaQ = new THREE.Quaternion();
const _targetQ = new THREE.Quaternion();
const _localDir = new THREE.Vector3();
const _twistAxis = new THREE.Vector3();
const _qTwist = new THREE.Quaternion();
const _qSwing = new THREE.Quaternion();
const _qSourceDelta = new THREE.Quaternion();
const _qSourceRestInv = new THREE.Quaternion();

/**
 * Exact analytical law-of-cosines 2-bone IK solver (`root -> mid -> end`) with pole-vector
 * bend plane alignment and soft reach clamping (`0.9995 * (L1 + L2)`). Zero GC allocations.
 */
export function solveTwoBoneIk(
  rootBone: THREE.Bone,
  midBone: THREE.Bone,
  endBone: THREE.Bone,
  targetWorldPos: THREE.Vector3,
  poleWorldPos: THREE.Vector3,
  weight = 1.0
): number {
  const w = THREE.MathUtils.clamp(weight, 0, 1);
  if (w <= 1e-4) return 0;

  rootBone.updateWorldMatrix(true, true);
  rootBone.getWorldPosition(_pRoot);
  midBone.getWorldPosition(_pMid);
  endBone.getWorldPosition(_pEnd);

  _vRootMid.subVectors(_pMid, _pRoot);
  _vMidEnd.subVectors(_pEnd, _pMid);
  const len1 = _vRootMid.length();
  const len2 = _vMidEnd.length();
  if (len1 < 1e-5 || len2 < 1e-5) return 0;

  _vRootTarget.subVectors(targetWorldPos, _pRoot);
  const rawDist = _vRootTarget.length();
  if (rawDist < 1e-5) return 0;

  const minReach = Math.abs(len1 - len2) + 1e-4;
  const maxReach = (len1 + len2) * 0.9995;
  const clampedDist = THREE.MathUtils.clamp(rawDist, minReach, maxReach);
  const dirTarget = _vRootTarget.divideScalar(rawDist);

  // Law of cosines for root interior angle alpha
  const cosAlpha = THREE.MathUtils.clamp(
    (len1 * len1 + clampedDist * clampedDist - len2 * len2) / (2 * len1 * clampedDist),
    -1,
    1
  );
  const alpha = Math.acos(cosAlpha);

  // Build bend plane from target direction and pole vector
  _vPole.subVectors(poleWorldPos, _pRoot);
  _vPole.addScaledVector(dirTarget, -_vPole.dot(dirTarget));
  if (_vPole.lengthSq() < 1e-6) {
    _vPole.set(0, 0, -1);
    _vPole.addScaledVector(dirTarget, -_vPole.dot(dirTarget));
    if (_vPole.lengthSq() < 1e-6) _vPole.set(0, 1, 0);
  }
  _vPole.normalize();

  // Desired direction of upper segment (root -> mid) in world space
  _desiredMidDir
    .copy(dirTarget)
    .multiplyScalar(Math.cos(alpha))
    .addScaledVector(_vPole, Math.sin(alpha))
    .normalize();

  // Rotate rootBone so its upper-limb direction aligns with _desiredMidDir
  _curDir.copy(_vRootMid).divideScalar(len1);
  _deltaQ.setFromUnitVectors(_curDir, _desiredMidDir);

  if (rootBone.parent) {
    rootBone.parent.getWorldQuaternion(_parentWorldQ);
    rootBone.getWorldQuaternion(_rootWorldQ);
    _targetQ.copy(_deltaQ).multiply(_rootWorldQ).premultiply(_parentWorldQ.invert()).normalize();
  } else {
    _targetQ.copy(_deltaQ).multiply(rootBone.quaternion).normalize();
  }
  rootBone.quaternion.slerp(_targetQ, w);
  rootBone.updateMatrixWorld(true);

  // Re-evaluate mid & end world positions, then rotate midBone so mid -> end points to target
  midBone.getWorldPosition(_pMid);
  endBone.getWorldPosition(_pEnd);
  _curDir.subVectors(_pEnd, _pMid);
  const curLen2 = _curDir.length();
  if (curLen2 < 1e-5) return 0;
  _curDir.divideScalar(curLen2);

  _desiredEndDir.subVectors(targetWorldPos, _pMid);
  const d2 = _desiredEndDir.length();
  if (d2 < 1e-5) return 0;
  _desiredEndDir.divideScalar(d2);

  // Ensure bend axis stability if nearly antiparallel
  if (_curDir.dot(_desiredEndDir) < -0.999) {
    _bendAxis.crossVectors(_desiredMidDir, _vPole).normalize();
    _deltaQ.setFromAxisAngle(_bendAxis, Math.PI);
  } else {
    _deltaQ.setFromUnitVectors(_curDir, _desiredEndDir);
  }

  if (midBone.parent) {
    midBone.parent.getWorldQuaternion(_parentWorldQ);
    midBone.getWorldQuaternion(_midWorldQ);
    _targetQ.copy(_deltaQ).multiply(_midWorldQ).premultiply(_parentWorldQ.invert()).normalize();
  } else {
    _targetQ.copy(_deltaQ).multiply(midBone.quaternion).normalize();
  }
  midBone.quaternion.slerp(_targetQ, w);
  rootBone.updateMatrixWorld(true);

  endBone.getWorldPosition(_pEnd);
  return _pEnd.distanceTo(targetWorldPos);
}

/**
 * `VRMC_node_constraint` rollConstraint runtime equivalent: extracts twist rotation of `sourceBone`
 * around `rollAxis` and applies `weight` (default 0.5) relative to `targetBone`'s rest quaternion
 * (e.g. `leftForearmRoll` / `rightForearmRoll`) with zero cumulative frame-to-frame drift.
 */
export function applyForearmRollConstraint(
  targetBone: THREE.Bone,
  sourceBone: THREE.Bone,
  rollAxis: 'X' | 'Y' | 'Z' = 'Y',
  weight = 0.5
): number {
  const w = THREE.MathUtils.clamp(weight, 0, 1);
  if (rollAxis === 'X') _twistAxis.set(1, 0, 0);
  else if (rollAxis === 'Y') _twistAxis.set(0, 1, 0);
  else _twistAxis.set(0, 0, 1);

  let restQuat = targetBone.userData.__restRollQuat as THREE.Quaternion | undefined;
  if (!restQuat) {
    restQuat = targetBone.quaternion.clone();
    targetBone.userData.__restRollQuat = restQuat;
  }
  let restSourceQuat = sourceBone.userData.__restSourceRollQuat as THREE.Quaternion | undefined;
  if (!restSourceQuat) {
    restSourceQuat = sourceBone.quaternion.clone();
    sourceBone.userData.__restSourceRollQuat = restSourceQuat;
  }

  // Swing-twist decomposition of sourceBone delta rotation relative to rest pose around _twistAxis
  _qSourceDelta.copy(_qSourceRestInv.copy(restSourceQuat).invert()).multiply(sourceBone.quaternion);
  const dot = _qSourceDelta.x * _twistAxis.x + _qSourceDelta.y * _twistAxis.y + _qSourceDelta.z * _twistAxis.z;
  _qTwist.set(_twistAxis.x * dot, _twistAxis.y * dot, _twistAxis.z * dot, _qSourceDelta.w);
  const len = _qTwist.length();
  if (len < 1e-6) {
    targetBone.quaternion.copy(restQuat);
    return 0;
  }
  _qTwist.normalize();
  if (_qTwist.w < 0) _qTwist.set(-_qTwist.x, -_qTwist.y, -_qTwist.z, -_qTwist.w);

  const twistAngle = 2 * Math.acos(THREE.MathUtils.clamp(_qTwist.w, -1, 1));
  const sign = _qTwist.x * _twistAxis.x + _qTwist.y * _twistAxis.y + _qTwist.z * _twistAxis.z >= 0 ? 1 : -1;
  const distributed = sign * twistAngle * w;

  _qSwing.setFromAxisAngle(_twistAxis, distributed);
  targetBone.quaternion.copy(restQuat).multiply(_qSwing).normalize();
  _localDir.set(0, 0, 0);
  return distributed;
}
