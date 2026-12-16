import * as THREE from 'three';
import { BVHLoader } from 'three/examples/jsm/loaders/BVHLoader.js';
import { retargetClip } from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { BuiltBodyRig, VrmHumanoidBoneName } from '../types/bodySchema';
import { MIXAMO_TO_VRM_BONE_MAP } from './bodyImporter';

export interface RetargetedBvhMotion {
  readonly clip: THREE.AnimationClip;
  readonly mappedBoneCount: number;
  readonly sourceBoneCount: number;
}

const EXTRA_BVH_ALIASES: Record<string, VrmHumanoidBoneName> = {
  root: 'hips', hip: 'hips', pelvis: 'hips', abdomen: 'spine', chest: 'chest',
  lclavicle: 'leftShoulder', rclavicle: 'rightShoulder',
  lcollar: 'leftShoulder', rcollar: 'rightShoulder',
  lupperarm: 'leftUpperArm', rupperarm: 'rightUpperArm',
  lshldr: 'leftUpperArm', rshldr: 'rightUpperArm',
  lforearm: 'leftLowerArm', rforearm: 'rightLowerArm',
  lhand: 'leftHand', rhand: 'rightHand',
  lthigh: 'leftUpperLeg', rthigh: 'rightUpperLeg',
  lcalf: 'leftLowerLeg', rcalf: 'rightLowerLeg',
  lshin: 'leftLowerLeg', rshin: 'rightLowerLeg',
  lfoot: 'leftFoot', rfoot: 'rightFoot',
  ltoe0: 'leftToes', rtoe0: 'rightToes',
  lthumb1: 'leftThumbMetacarpal', lthumb2: 'leftThumbProximal',
  rthumb1: 'rightThumbMetacarpal', rthumb2: 'rightThumbProximal',
  lindex1: 'leftIndexProximal', lindex2: 'leftIndexIntermediate',
  rindex1: 'rightIndexProximal', rindex2: 'rightIndexIntermediate',
  lmid1: 'leftMiddleProximal', lmid2: 'leftMiddleIntermediate',
  rmid1: 'rightMiddleProximal', rmid2: 'rightMiddleIntermediate',
  lring1: 'leftRingProximal', lring2: 'leftRingIntermediate',
  rring1: 'rightRingProximal', rring2: 'rightRingIntermediate',
  lpinky1: 'leftLittleProximal', lpinky2: 'leftLittleIntermediate',
  rpinky1: 'rightLittleProximal', rpinky2: 'rightLittleIntermediate',
};

const normalizedAliases = new Map<string, VrmHumanoidBoneName>();
for (const [alias, bone] of Object.entries(MIXAMO_TO_VRM_BONE_MAP)) {
  normalizedAliases.set(normalizeBoneName(alias), bone);
}
for (const [alias, bone] of Object.entries(EXTRA_BVH_ALIASES)) {
  normalizedAliases.set(alias, bone);
}

function normalizeBoneName(name: string): string {
  return name
    .replace(/^mixamorig[:\s._-]*/i, '')
    .replace(/^bip\d+\s*/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function sourceBoneToVrmName(name: string): VrmHumanoidBoneName | undefined {
  return normalizedAliases.get(normalizeBoneName(name));
}

function firstHipMotionY(clip: THREE.AnimationClip, hipName: string): number {
  const track = clip.tracks.find((candidate) =>
    candidate.name === `${hipName}.position` || candidate.name === `.bones[${hipName}].position`
  );
  return track && Math.abs(track.values[1]) > 1e-6 ? Math.abs(track.values[1]) : 1;
}

export function retargetBvhToBody(
  fileName: string,
  text: string,
  rig: BuiltBodyRig
): RetargetedBvhMotion {
  const { skeleton, clip } = new BVHLoader().parse(text);
  const names: Record<string, string> = {};
  let sourceHip: THREE.Bone | undefined;

  for (const sourceBone of skeleton.bones) {
    const vrmName = sourceBoneToVrmName(sourceBone.name);
    if (!vrmName) continue;
    const targetBone = rig.bones[vrmName];
    if (!targetBone) continue;
    names[targetBone.name] = sourceBone.name;
    if (vrmName === 'hips') sourceHip = sourceBone;
  }

  sourceHip ??= rig.bones.hips ? skeleton.bones[0] : undefined;
  const mappedBoneCount = Object.keys(names).length;
  if (!sourceHip || mappedBoneCount < 2) {
    throw new Error('BVH does not contain enough recognizable humanoid bones for this character.');
  }

  rig.root.updateMatrixWorld(true);
  sourceHip.updateMatrixWorld(true);
  const targetHipY = rig.bones.hips!.getWorldPosition(new THREE.Vector3()).y;
  const scale = targetHipY / firstHipMotionY(clip, sourceHip.name);
  const retargeted = retargetClip(rig.skinnedMesh, skeleton, clip, {
    hip: sourceHip.name,
    hipInfluence: new THREE.Vector3(0, 1, 0),
    names,
    scale: Number.isFinite(scale) && scale > 0 ? scale : 1,
  });

  for (const track of retargeted.tracks) {
    track.name = track.name.replace(/^\.bones\[([^\]]+)\]/, '$1');
  }
  retargeted.name = fileName.replace(/\.bvh$/i, '');
  rig.skeleton.pose();
  rig.root.updateMatrixWorld(true);

  return { clip: retargeted, mappedBoneCount, sourceBoneCount: skeleton.bones.length };
}

export interface BodyMotionSource {
  readonly fileName: string;
  readonly text: string;
}

export function addBvhMotion(rig: BuiltBodyRig, source: BodyMotionSource): RetargetedBvhMotion {
  const result = retargetBvhToBody(source.fileName, source.text, rig);
  rig.clips = rig.clips.filter((clip) => clip.name !== result.clip.name);
  rig.clips.push(result.clip);
  return result;
}
