import * as THREE from 'three';

export interface BodySiConstants {
  readonly capsuleHalfHeight: number;
  readonly capsuleRadius: number;
  readonly floatHeight: number;
  readonly eyeHeight: number;
  readonly firstPersonDistance: number;
  readonly thirdPersonDistance: number;
}

export const BODY_SI: BodySiConstants = Object.freeze({
  capsuleHalfHeight: 0.5,
  capsuleRadius: 0.3,
  floatHeight: 0.15,
  eyeHeight: 1.62,
  firstPersonDistance: 0.02,
  thirdPersonDistance: 3.2,
});

export const BODY_SOCKET_IDS = Object.freeze([
  'Socket_Hand_R',
  'Socket_Hand_L',
  'Socket_Head',
  'Socket_Back',
  'Socket_Grip_R',
  'Socket_Grip_L',
  'Socket_Holster_Hip',
  'Socket_Back_Sling',
] as const);

export type BodySocketId = (typeof BODY_SOCKET_IDS)[number];

export type WeaponIkAnchorId =
  | 'IK_Palm_Primary'
  | 'IK_Palm_Forend'
  | 'IK_Palm_Secondary'
  | 'IK_Index_Trigger'
  | 'IK_Thumb_Safety'
  | 'Socket_Grip_R'
  | 'Socket_Grip_Offhand_L'
  | 'IK_Thumb_Primary'
  | 'IK_Index_Primary'
  | 'IK_Middle_Primary'
  | 'IK_Ring_Primary'
  | 'IK_Pinky_Primary'
  | 'IK_Little_Primary'
  | 'IK_Thumb_Secondary'
  | 'IK_Index_Secondary'
  | 'IK_Middle_Secondary'
  | 'IK_Ring_Secondary'
  | 'IK_Pinky_Secondary'
  | 'IK_Little_Secondary'
  | 'Socket_Muzzle'
  | 'Socket_Eject'
  | 'Socket_LaserEmitter'
  | 'Socket_AdsEye';

export type BodyWorkspaceMode = 'rig' | 'jiggly' | 'ik' | 'garment' | 'arena';

export type GarmentToolId = 'spray' | 'lasso' | 'polygon' | 'erase';

export type GarmentFabricId = 'spandex' | 'cotton' | 'denim' | 'jacket' | 'armor';

export type GarmentLayerIndex = 0 | 1 | 2 | 3;

export interface GarmentMetadata {
  version: 1;
  id: string;
  name: string;
  layerIndex: GarmentLayerIndex;
  fabric: GarmentFabricId;
  clearanceMm: number;
  inflateMm: number;
  shrinkRatio: number;
  bendStiffness: number;
  thicknessMm: number;
  quadCount: number;
  targetHeightM: number;
  canonicalPose: 'vrm1-apose';
  colorHex: string;
}

export type HeadSourceId = 'math-sculpt' | 'facecap-glb';

export type MathPolyDensity = 'game-6k' | 'sculpt-16k' | 'ultra-36k';

export type ExpressionPresetId = 'neutral' | 'smirk' | 'wink' | 'fierce' | 'laugh' | 'surprise';

export interface ExpressionWeights {
  blinkL: number;
  blinkR: number;
  jawOpen: number;
  jawForward?: number;
  jawLeft?: number;
  jawRight?: number;
  smile: number;
  frown: number;
  browUp: number;
  browAngry: number;
  wideEyes: number;
}

export type GarmentPresetActionId =
  | 'preset-top'
  | 'preset-briefs'
  | 'preset-vest'
  | 'preset-tank'
  | 'preset-cargo-pants'
  | 'preset-denim-shorts'
  | 'preset-crop-jacket';

export type ArmoryArchetypePropId =
  | 'pistol'
  | 'revolver'
  | 'smg'
  | 'shotgun'
  | 'bolt-rifle'
  | 'rotary-gl'
  | 'rpg';

export type TestWeaponPropId = 'none' | ArmoryArchetypePropId | 'custom-glb';

export type ArmProstheticId = 'standard' | 'bionic-hand' | 'robot-pincher';
export type LegProstheticId = 'standard' | 'running-blade' | 'titanium-prosthetic' | 'peg-leg';

export interface LimbProstheticsSpec {
  leftArm: ArmProstheticId;
  rightArm: ArmProstheticId;
  leftLeg: LegProstheticId;
  rightLeg: LegProstheticId;
}

export type FingerName = 'Thumb' | 'Index' | 'Middle' | 'Ring' | 'Pinky';

export type FingerPoseTag =
  | 'relaxed'
  | 'pistol_grip'
  | 'trigger_ready'
  | 'forend_pump'
  | 'forend_vertical'
  | 'forend_angled'
  | 'launcher_grip'
  | 'open_palm';

export type EcctrlAnimClipName =
  | 'Idle_Loop'
  | 'Walk_Loop'
  | 'Jog_Fwd_Loop'
  | 'Jump_Start'
  | 'Jump_Loop'
  | 'Jump_Fall'
  | 'Jump_Land';

export const VRM_REQUIRED_BONES = [
  'hips',
  'spine',
  'head',
  'leftUpperArm',
  'leftLowerArm',
  'leftHand',
  'rightUpperArm',
  'rightLowerArm',
  'rightHand',
  'leftUpperLeg',
  'leftLowerLeg',
  'leftFoot',
  'rightUpperLeg',
  'rightLowerLeg',
  'rightFoot',
] as const;

export const VRM_OPTIONAL_CORE_BONES = [
  'chest',
  'upperChest',
  'neck',
  'leftEye',
  'rightEye',
  'jaw',
  'leftShoulder',
  'rightShoulder',
  'leftToes',
  'rightToes',
] as const;

export const VRM_FINGER_BONES = [
  'leftThumbMetacarpal',
  'leftThumbProximal',
  'leftThumbDistal',
  'leftIndexProximal',
  'leftIndexIntermediate',
  'leftIndexDistal',
  'leftMiddleProximal',
  'leftMiddleIntermediate',
  'leftMiddleDistal',
  'leftRingProximal',
  'leftRingIntermediate',
  'leftRingDistal',
  'leftLittleProximal',
  'leftLittleIntermediate',
  'leftLittleDistal',
  'rightThumbMetacarpal',
  'rightThumbProximal',
  'rightThumbDistal',
  'rightIndexProximal',
  'rightIndexIntermediate',
  'rightIndexDistal',
  'rightMiddleProximal',
  'rightMiddleIntermediate',
  'rightMiddleDistal',
  'rightRingProximal',
  'rightRingIntermediate',
  'rightRingDistal',
  'rightLittleProximal',
  'rightLittleIntermediate',
  'rightLittleDistal',
] as const;

export type VrmHumanoidBoneName =
  | (typeof VRM_REQUIRED_BONES)[number]
  | (typeof VRM_OPTIONAL_CORE_BONES)[number]
  | (typeof VRM_FINGER_BONES)[number];

export interface AnthropometricSpec {
  heightM: number;
  scaleMultiplier?: number;
  totalMassKg: number;
  shoulderScale: number;
  limbThickness: number;
  use2DofGimbals: boolean;
  prosthetics?: LimbProstheticsSpec;
}

export interface SpringColliderSpec {
  id: string;
  name: string;
  boneName: string;
  shape:
    | { kind: 'sphere'; offset: [number, number, number]; radius: number }
    | { kind: 'capsule'; offset: [number, number, number]; tail: [number, number, number]; radius: number };
}

export interface SpringJointSpec {
  boneName: string;
  hitRadius: number;
  stiffness: number;
  dragForce: number;
  gravityPower: number;
  gravityDir: [number, number, number];
}

export interface SpringChainSpec {
  id: string;
  name: string;
  centerBoneName?: string;
  colliderIds: string[];
  joints: SpringJointSpec[];
}

export interface NodeRollConstraintSpec {
  targetBoneName: string;
  sourceBoneName: string;
  rollAxis: 'X' | 'Y' | 'Z';
  weight: number;
}

export type RagdollSegmentId =
  | 'Ragdoll_Pelvis'
  | 'Ragdoll_Torso'
  | 'Ragdoll_Head'
  | 'Ragdoll_UpperArm_L'
  | 'Ragdoll_Forearm_L'
  | 'Ragdoll_UpperArm_R'
  | 'Ragdoll_Forearm_R'
  | 'Ragdoll_Thigh_L'
  | 'Ragdoll_Shank_L'
  | 'Ragdoll_Foot_L'
  | 'Ragdoll_Thigh_R'
  | 'Ragdoll_Shank_R'
  | 'Ragdoll_Foot_R';

export interface RagdollColliderDef {
  kind: 'box' | 'capsule' | 'sphere';
  size?: [number, number, number];
  height?: number;
  radius?: number;
  offset: [number, number, number];
}

export interface RagdollSegmentSpec {
  id: RagdollSegmentId;
  parentId: RagdollSegmentId | null;
  vrmBone: VrmHumanoidBoneName;
  massFraction: number;
  damageMultiplier: number;
  jointAxis: [number, number, number];
  limitsRad: [number, number];
  breakImpulseNs?: number;
  collider: RagdollColliderDef;
}

export type WearableBindingMode =
  | 'weight-transfer'
  | 'shrinkwrap-skin'
  | 'socket-rigid'
  | 'surface-pin';

export type KhrPhysicsTagKind =
  | 'none'
  | 'holster-snap'
  | 'hinge-open-close'
  | 'armor-collider';

export type KhrFxTagKind =
  | 'none'
  | 'smoke'
  | 'sparkles'
  | 'jetpack-exhaust';

export interface WearableAttachmentTag {
  bindingMode: WearableBindingMode;
  targetBone: VrmHumanoidBoneName;
  offset: [number, number, number];
  rotationDeg: [number, number, number];
  scale: number;
  clearanceMm: number;
  khrPhysics: {
    kind: KhrPhysicsTagKind;
    massKg: number;
    snapStiffness?: number;
    hingeAxis?: [number, number, number];
    hingeLimitsDeg?: [number, number];
  };
  khrFx: {
    kind: KhrFxTagKind;
    localOrigin: [number, number, number];
    rate: number;
  };
}

export interface WardrobeManifestEntry {
  id: string;
  file: string;
  name: string;
  tag: WearableAttachmentTag;
}

export interface WardrobeManifest {
  version: 1;
  targetSkeleton: 'vrm1-55bone';
  entries: WardrobeManifestEntry[];
}

export interface ExportValidationReport {
  format: 'khr-ragdoll-glb' | 'vrm-1.0-actor';
  valid: boolean;
  byteSize: number;
  bodyCount: number;
  jointCount: number;
  springChainCount: number;
  clipCount: number;
  errors: string[];
  warnings: string[];
}

export interface BuiltBodyRig {
  label: string;
  anthropometrics: AnthropometricSpec;
  root: THREE.Group;
  skinnedMesh: THREE.SkinnedMesh;
  skeleton: THREE.Skeleton;
  bones: Partial<Record<VrmHumanoidBoneName, THREE.Bone>>;
  springBonesByName: Map<string, THREE.Bone>;
  sockets: Record<BodySocketId, THREE.Object3D>;
  ragdollRoot: THREE.Group;
  ragdollNodes: Map<RagdollSegmentId, THREE.Group>;
  ragdollSpecs: RagdollSegmentSpec[];
  springChains: SpringChainSpec[];
  springColliders: SpringColliderSpec[];
  rollConstraints: NodeRollConstraintSpec[];
  clips: THREE.AnimationClip[];
  expressionTargets?: THREE.Mesh[];
  personGeneU32?: number;
  headMode?: HeadSourceId;
  polyDensity?: MathPolyDensity;
  quadCountEstimate?: number;
  triangleCount?: number;
  setWireframe?: (wire: boolean) => void;
  dispose: () => void;
}
