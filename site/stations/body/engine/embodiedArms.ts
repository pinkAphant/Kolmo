import * as THREE from 'three';
import { damp3, dampQ } from 'maath/easing';
import type { BuiltBodyRig, FingerPoseTag, WeaponIkAnchorId } from '../types/bodySchema';
import type { BodyFingerPoser } from './fingerPoser';
import { applyForearmRollConstraint, solveTwoBoneIk } from './ikSolver';

export interface EmbodiedRollBones {
  readonly left?: THREE.Bone;
  readonly right?: THREE.Bone;
  readonly axis: 'X' | 'Y' | 'Z';
}

export type EmbodiedArmPose = (
  primaryAnchor: THREE.Object3D | null,
  supportAnchor: THREE.Object3D | null,
  twoHanded: boolean,
  poleRightWorld: THREE.Vector3,
  poleLeftWorld: THREE.Vector3,
  poseTag: FingerPoseTag,
  triggerSqueeze: number,
  dt?: number,
  anchors?: Partial<Record<WeaponIkAnchorId, THREE.Object3D>>
) => void;

const _supportOffset = new THREE.Vector3();
const _primaryPosition = new THREE.Vector3();
const _supportPosition = new THREE.Vector3();
const _primaryQuaternion = new THREE.Quaternion();
const _supportQuaternion = new THREE.Quaternion();
const _parentQuaternion = new THREE.Quaternion();
const _targetQuaternion = new THREE.Quaternion();
const _axisY = new THREE.Vector3(0, 1, 0);
const _axisZ = new THREE.Vector3(0, 0, 1);
const _rightGripOffset = new THREE.Quaternion()
  .setFromAxisAngle(_axisZ, Math.PI * 0.5)
  .multiply(new THREE.Quaternion().setFromAxisAngle(_axisY, -Math.PI * 0.5));
const _leftGripOffset = new THREE.Quaternion()
  .setFromAxisAngle(_axisZ, -Math.PI * 0.5)
  .multiply(new THREE.Quaternion().setFromAxisAngle(_axisY, Math.PI * 0.5));

export function resolveGripQuaternion(
  anchorWorld: THREE.Quaternion,
  side: 'left' | 'right',
  out: THREE.Quaternion,
  restHandWorld?: THREE.Quaternion
): THREE.Quaternion {
  out.copy(anchorWorld).multiply(side === 'right' ? _rightGripOffset : _leftGripOffset);
  if (restHandWorld) out.multiply(restHandWorld);
  return out.normalize();
}

export function resolveSupportPalmPosition(
  primaryWorld: THREE.Vector3,
  primaryQuaternion: THREE.Quaternion,
  twoHanded: boolean,
  out: THREE.Vector3
): THREE.Vector3 {
  _supportOffset.set(
    twoHanded ? 0.04 : 0.07,
    twoHanded ? -0.02 : -0.025,
    twoHanded ? 0.04 : 0.025
  );
  return out.copy(_supportOffset).applyQuaternion(primaryQuaternion).add(primaryWorld);
}

function poseArm(
  upperArm: THREE.Bone | undefined,
  lowerArm: THREE.Bone | undefined,
  hand: THREE.Bone | undefined,
  targetPosition: THREE.Vector3,
  targetQuaternion: THREE.Quaternion,
  side: 'left' | 'right',
  poleWorld: THREE.Vector3,
  rollBone: THREE.Bone | undefined,
  rollAxis: 'X' | 'Y' | 'Z',
  restHandWorld?: THREE.Quaternion
): number {
  if (!upperArm || !lowerArm || !hand) return 0;
  const reachError = solveTwoBoneIk(upperArm, lowerArm, hand, targetPosition, poleWorld, 1);
  if (hand.parent) {
    resolveGripQuaternion(targetQuaternion, side, _targetQuaternion, restHandWorld);
    hand.parent.getWorldQuaternion(_parentQuaternion);
    _targetQuaternion.premultiply(_parentQuaternion.invert()).normalize();
    hand.quaternion.copy(_targetQuaternion);
    hand.updateMatrixWorld(true);
  }
  if (rollBone) applyForearmRollConstraint(rollBone, hand, rollAxis, 0.5);
  return reachError;
}

/** Creates a reusable, allocation-free weapon-grip poser with smooth `maath/easing` IK blending. */
export function createEmbodiedArmPoser(
  rig: BuiltBodyRig,
  fingerPoser: BodyFingerPoser,
  rollBones: EmbodiedRollBones
): EmbodiedArmPose {
  const bones = rig.bones;
  rig.root.updateMatrixWorld(true);
  const restRightHandWorld = bones.rightHand?.getWorldQuaternion(new THREE.Quaternion());
  const restLeftHandWorld = bones.leftHand?.getWorldQuaternion(new THREE.Quaternion());
  const smoothPrimaryPos = new THREE.Vector3();
  const smoothSupportPos = new THREE.Vector3();
  const smoothPrimaryQuat = new THREE.Quaternion();
  const smoothSupportQuat = new THREE.Quaternion();
  let initialized = false;

  return (
    primaryAnchor,
    supportAnchor,
    twoHanded,
    poleRightWorld,
    poleLeftWorld,
    poseTag,
    triggerSqueeze,
    dt = 0,
    anchors
  ) => {
    if (!primaryAnchor) {
      initialized = false;
      return;
    }
    primaryAnchor.getWorldPosition(_primaryPosition);
    primaryAnchor.getWorldQuaternion(_primaryQuaternion);

    if (supportAnchor) {
      supportAnchor.getWorldPosition(_supportPosition);
      supportAnchor.getWorldQuaternion(_supportQuaternion);
    } else {
      resolveSupportPalmPosition(_primaryPosition, _primaryQuaternion, twoHanded, _supportPosition);
      _supportQuaternion.copy(_primaryQuaternion);
    }

    if (!initialized || dt <= 0) {
      smoothPrimaryPos.copy(_primaryPosition);
      smoothSupportPos.copy(_supportPosition);
      smoothPrimaryQuat.copy(_primaryQuaternion);
      smoothSupportQuat.copy(_supportQuaternion);
      initialized = true;
    } else {
      damp3(smoothPrimaryPos, _primaryPosition, 0.04, dt);
      damp3(smoothSupportPos, _supportPosition, 0.04, dt);
      dampQ(smoothPrimaryQuat, _primaryQuaternion, 0.04, dt);
      dampQ(smoothSupportQuat, _supportQuaternion, 0.04, dt);
    }

    poseArm(
      bones.rightUpperArm,
      bones.rightLowerArm,
      bones.rightHand,
      smoothPrimaryPos,
      smoothPrimaryQuat,
      'right',
      poleRightWorld,
      rollBones.right,
      rollBones.axis,
      restRightHandWorld
    );
    const supportReachError = poseArm(
      bones.leftUpperArm,
      bones.leftLowerArm,
      bones.leftHand,
      smoothSupportPos,
      smoothSupportQuat,
      'left',
      poleLeftWorld,
      rollBones.left,
      rollBones.axis,
      restLeftHandWorld
    );
    if (supportReachError > 0.025) {
      resolveSupportPalmPosition(smoothPrimaryPos, smoothPrimaryQuat, twoHanded, _supportPosition);
      poseArm(
        bones.leftUpperArm,
        bones.leftLowerArm,
        bones.leftHand,
        _supportPosition,
        smoothPrimaryQuat,
        'left',
        poleLeftWorld,
        rollBones.left,
        rollBones.axis,
        restLeftHandWorld
      );
    }
    fingerPoser.apply(poseTag, triggerSqueeze, 1, anchors);
  };
}
