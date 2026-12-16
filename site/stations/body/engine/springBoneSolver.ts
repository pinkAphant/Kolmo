import * as THREE from 'three';
import { SpringChainSpec, SpringColliderSpec } from '../types/bodySchema';

export interface SpringBoneRuntimeStats {
  chainCount: number;
  jointCount: number;
  colliderCount: number;
  hasNaN: boolean;
  maxDeflectionDeg: number;
}

export interface SpringBoneStepParams {
  enabled: boolean;
  stiffnessMul: number;
  dragMul: number;
  gravityMul: number;
  windVec?: THREE.Vector3;
}

interface JointRuntime {
  bone: THREE.Bone;
  parent: THREE.Object3D;
  restLocalQuat: THREE.Quaternion;
  boneAxisLocal: THREE.Vector3;
  boneLength: number;
  hitRadius: number;
  stiffness: number;
  dragForce: number;
  gravityPower: number;
  gravityDir: THREE.Vector3;
  currTailWorld: THREE.Vector3;
  prevTailWorld: THREE.Vector3;
  initialized: boolean;
  colliderIndices: number[];
}

interface ColliderRuntime {
  bone: THREE.Object3D;
  spec: SpringColliderSpec;
  worldA: THREE.Vector3;
  worldB: THREE.Vector3;
}

const FIXED_STEP = 1 / 120;
const MAX_DT = 0.1;
const MAX_SUBSTEPS = 16;
const MAX_CONE_RAD = THREE.MathUtils.degToRad(52);

// Module-scope zero-GC scratch math
const _headPos = new THREE.Vector3();
const _parentWorldQ = new THREE.Quaternion();
const _restWorldQ = new THREE.Quaternion();
const _restTailDir = new THREE.Vector3();
const _nextTail = new THREE.Vector3();
const _vel = new THREE.Vector3();
const _toTail = new THREE.Vector3();
const _deltaQ = new THREE.Quaternion();
const _targetLocalQ = new THREE.Quaternion();
const _segVec = new THREE.Vector3();
const _closest = new THREE.Vector3();
const _pushDir = new THREE.Vector3();
const _worldScale = new THREE.Vector3();

export interface SpringBoneSolver {
  step: (rawDt: number, params: SpringBoneStepParams) => void;
  injectImpulse: (worldImpulse: THREE.Vector3) => void;
  reset: () => void;
  getStats: () => SpringBoneRuntimeStats;
}

/**
 * Clean-room, zero-allocation `120 Hz` Verlet + Sphere/Capsule collider solver matching
 * the `VRMC_springBone` 1.0 specification with NaN watchdog and cone clamping.
 */
export function createSpringBoneSolver(
  root: THREE.Object3D,
  chains: readonly SpringChainSpec[],
  colliders: readonly SpringColliderSpec[]
): SpringBoneSolver {
  const boneByName = new Map<string, THREE.Bone>();
  root.traverse((obj) => {
    if ((obj as THREE.Bone).isBone) {
      boneByName.set(obj.name, obj as THREE.Bone);
    }
  });

  const colliderRuntimes: ColliderRuntime[] = [];
  const colliderIndexById = new Map<string, number>();

  for (const col of colliders) {
    const bone = boneByName.get(col.boneName) ?? root.getObjectByName(col.boneName);
    if (!bone) continue;
    colliderIndexById.set(col.id, colliderRuntimes.length);
    colliderRuntimes.push({
      bone,
      spec: col,
      worldA: new THREE.Vector3(),
      worldB: new THREE.Vector3(),
    });
  }

  const joints: JointRuntime[] = [];
  root.updateMatrixWorld(true);

  for (const chain of chains) {
    const colIndices = chain.colliderIds
      .map((id) => colliderIndexById.get(id))
      .filter((idx): idx is number => idx !== undefined);

    for (let i = 0; i < chain.joints.length; i++) {
      const jSpec = chain.joints[i];
      const bone = boneByName.get(jSpec.boneName);
      if (!bone || !bone.parent) continue;

      const nextSpec = chain.joints[i + 1];
      const nextBone = nextSpec ? boneByName.get(nextSpec.boneName) : null;
      const axisLocal = new THREE.Vector3();
      let boneLength = 0.08;
      if (nextBone && nextBone.position.lengthSq() > 1e-6) {
        boneLength = nextBone.position.length();
        axisLocal.copy(nextBone.position).divideScalar(boneLength);
      } else if (bone.position.lengthSq() > 1e-6) {
        boneLength = Math.max(0.05, bone.position.length());
        axisLocal.copy(bone.position).normalize();
      } else {
        axisLocal.set(0, -1, 0);
      }

      const currTailWorld = new THREE.Vector3();
      bone.getWorldPosition(_headPos);
      bone.getWorldQuaternion(_restWorldQ);
      currTailWorld.copy(axisLocal).applyQuaternion(_restWorldQ).multiplyScalar(boneLength).add(_headPos);

      joints.push({
        bone,
        parent: bone.parent,
        restLocalQuat: bone.quaternion.clone(),
        boneAxisLocal: axisLocal,
        boneLength,
        hitRadius: jSpec.hitRadius,
        stiffness: jSpec.stiffness,
        dragForce: jSpec.dragForce,
        gravityPower: jSpec.gravityPower,
        gravityDir: new THREE.Vector3(...jSpec.gravityDir).normalize(),
        currTailWorld,
        prevTailWorld: currTailWorld.clone(),
        initialized: true,
        colliderIndices: colIndices,
      });
    }
  }

  let acc = 0;
  let hasNaN = false;
  let maxDeflectionDeg = 0;

  const updateColliders = () => {
    for (let i = 0; i < colliderRuntimes.length; i++) {
      const c = colliderRuntimes[i];
      const s = c.spec.shape;
      c.worldA.set(s.offset[0], s.offset[1], s.offset[2]).applyMatrix4(c.bone.matrixWorld);
      if (s.kind === 'capsule') {
        c.worldB.set(s.tail[0], s.tail[1], s.tail[2]).applyMatrix4(c.bone.matrixWorld);
      }
    }
  };

  const reset = () => {
    acc = 0;
    hasNaN = false;
    maxDeflectionDeg = 0;
    for (let i = 0; i < joints.length; i++) {
      joints[i].bone.quaternion.copy(joints[i].restLocalQuat);
    }
    root.updateMatrixWorld(true);
    for (let i = 0; i < joints.length; i++) {
      const j = joints[i];
      j.bone.getWorldPosition(_headPos);
      j.bone.getWorldQuaternion(_restWorldQ);
      j.currTailWorld.copy(j.boneAxisLocal).applyQuaternion(_restWorldQ).multiplyScalar(j.boneLength).add(_headPos);
      j.prevTailWorld.copy(j.currTailWorld);
      j.initialized = true;
    }
  };

  const injectImpulse = (worldImpulse: THREE.Vector3) => {
    for (let i = 0; i < joints.length; i++) {
      joints[i].prevTailWorld.sub(worldImpulse);
    }
  };

  const stepSingle = (h: number, params: SpringBoneStepParams) => {
    root.updateMatrixWorld(true);
    updateColliders();
    maxDeflectionDeg = 0;

    for (let i = 0; i < joints.length; i++) {
      const j = joints[i];
      j.bone.getWorldPosition(_headPos);
      j.parent.getWorldQuaternion(_parentWorldQ);
      _restWorldQ.copy(_parentWorldQ).multiply(j.restLocalQuat);
      _restTailDir.copy(j.boneAxisLocal).applyQuaternion(_restWorldQ).normalize();

      const drag = THREE.MathUtils.clamp(j.dragForce * params.dragMul, 0.02, 0.98);
      const stiff = Math.max(0.01, j.stiffness * params.stiffnessMul);
      const grav = j.gravityPower * params.gravityMul;

      // Verlet integration
      _vel.subVectors(j.currTailWorld, j.prevTailWorld).multiplyScalar(1 - drag);
      _nextTail.copy(j.currTailWorld).add(_vel);
      // Restoring stiffness force toward rest orientation
      _nextTail.addScaledVector(_restTailDir, stiff * j.boneLength * h * 18.0);
      // Gravity & optional wind
      _nextTail.addScaledVector(j.gravityDir, grav * 9.81 * h * h * 1.4);
      if (params.windVec) {
        _nextTail.addScaledVector(params.windVec, h * h * 6.0);
      }

      // Length constraint (project onto sphere of radius boneLength)
      _toTail.subVectors(_nextTail, _headPos);
      const dist = _toTail.length();
      if (!Number.isFinite(dist) || dist < 1e-6) {
        hasNaN = true;
        reset();
        return;
      }
      _nextTail.copy(_headPos).addScaledVector(_toTail, j.boneLength / dist);

      // Sphere & Capsule collider pushout
      for (let ci = 0; ci < j.colliderIndices.length; ci++) {
        const col = colliderRuntimes[j.colliderIndices[ci]];
        const shape = col.spec.shape;
        col.bone.getWorldScale(_worldScale);
        const minDist = shape.radius * Math.max(_worldScale.x, _worldScale.y, _worldScale.z) + j.hitRadius;

        if (shape.kind === 'sphere') {
          _closest.copy(col.worldA);
        } else {
          _segVec.subVectors(col.worldB, col.worldA);
          const segLenSq = _segVec.lengthSq();
          const t =
            segLenSq > 1e-8
              ? THREE.MathUtils.clamp(_pushDir.subVectors(_nextTail, col.worldA).dot(_segVec) / segLenSq, 0, 1)
              : 0;
          _closest.copy(col.worldA).addScaledVector(_segVec, t);
        }

        _pushDir.subVectors(_nextTail, _closest);
        const cd = _pushDir.length();
        if (cd < minDist) {
          if (cd > 1e-6) _pushDir.divideScalar(cd);
          else _pushDir.copy(_restTailDir);
          _nextTail.copy(_closest).addScaledVector(_pushDir, minDist);
          // Re-enforce bone length after pushout
          _toTail.subVectors(_nextTail, _headPos);
          const d2 = _toTail.length();
          if (d2 > 1e-6) {
            _nextTail.copy(_headPos).addScaledVector(_toTail, j.boneLength / d2);
          }
        }
      }

      // Compute rotation from rest direction to actual tail direction + cone clamp
      _toTail.subVectors(_nextTail, _headPos).normalize();
      const angle = Math.acos(THREE.MathUtils.clamp(_restTailDir.dot(_toTail), -1, 1));
      if (angle > MAX_CONE_RAD) {
        _deltaQ.setFromUnitVectors(_restTailDir, _toTail);
        _targetLocalQ.identity().slerp(_deltaQ, MAX_CONE_RAD / angle);
        _toTail.copy(_restTailDir).applyQuaternion(_targetLocalQ).normalize();
        _nextTail.copy(_headPos).addScaledVector(_toTail, j.boneLength);
      }

      const deflDeg = THREE.MathUtils.radToDeg(Math.min(angle, MAX_CONE_RAD));
      if (deflDeg > maxDeflectionDeg) maxDeflectionDeg = deflDeg;

      j.prevTailWorld.copy(j.currTailWorld);
      j.currTailWorld.copy(_nextTail);

      _deltaQ.setFromUnitVectors(_restTailDir, _toTail);
      _targetLocalQ
        .copy(_deltaQ)
        .multiply(_restWorldQ)
        .premultiply(_parentWorldQ.invert())
        .normalize();

      if (
        !Number.isFinite(_targetLocalQ.x) ||
        !Number.isFinite(_targetLocalQ.y) ||
        !Number.isFinite(_targetLocalQ.z) ||
        !Number.isFinite(_targetLocalQ.w)
      ) {
        hasNaN = true;
        reset();
        return;
      }

      j.bone.quaternion.copy(_targetLocalQ);
      j.bone.updateMatrixWorld(true);
    }
  };

  const step = (rawDt: number, params: SpringBoneStepParams) => {
    if (!params.enabled) {
      reset();
      return;
    }
    const dt = THREE.MathUtils.clamp(rawDt, 0, MAX_DT);
    acc += dt;
    let steps = 0;
    while (acc >= FIXED_STEP && steps < MAX_SUBSTEPS) {
      stepSingle(FIXED_STEP, params);
      acc -= FIXED_STEP;
      steps++;
    }
  };

  return {
    step,
    injectImpulse,
    reset,
    getStats: () => ({
      chainCount: chains.length,
      jointCount: joints.length,
      colliderCount: colliderRuntimes.length,
      hasNaN,
      maxDeflectionDeg,
    }),
  };
}
