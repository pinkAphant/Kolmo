import * as THREE from 'three';
import { ExpressionWeights, VrmHumanoidBoneName } from '../types/bodySchema';
import { ComputedBodyMetrics } from './anthropometrics';

export interface CanonicalSkeletonOptions {
  armDx?: number;
  armDy?: number;
  shoulderWorldY?: number;
  pelvisWorldY?: number;
}

/**
 * Registers the canonical 55-bone VRM 1.0 humanoid hierarchy (+ `leftForearmRoll`/`rightForearmRoll`)
 * on `parent` in `+Y` up, `+Z` forward SI metres.
 */
export function buildCanonicalVrmSkeleton(
  parent: THREE.Object3D,
  m: ComputedBodyMetrics,
  armDx = 0,
  armDy = -1,
  opts?: CanonicalSkeletonOptions
): {
  bones: Partial<Record<VrmHumanoidBoneName, THREE.Bone>>;
  orderedBones: THREE.Bone[];
  boneIndexMap: Map<THREE.Bone, number>;
  registerBone: (
    name: string,
    host: THREE.Object3D,
    x: number,
    y: number,
    z: number,
    vrmKey?: VrmHumanoidBoneName
  ) => THREE.Bone;
} {
  const h = m.heightM;
  const bones: Partial<Record<VrmHumanoidBoneName, THREE.Bone>> = {};
  const orderedBones: THREE.Bone[] = [];
  const boneIndexMap = new Map<THREE.Bone, number>();

  const registerBone = (
    name: string,
    host: THREE.Object3D,
    x: number,
    y: number,
    z: number,
    vrmKey?: VrmHumanoidBoneName
  ): THREE.Bone => {
    const b = new THREE.Bone();
    b.name = name;
    b.position.set(x, y, z);
    host.add(b);
    boneIndexMap.set(b, orderedBones.length);
    orderedBones.push(b);
    if (vrmKey) bones[vrmKey] = b;
    return b;
  };

  const pelvisY = opts?.pelvisWorldY ?? m.pelvisY;
  const spineY = Math.max(pelvisY + 0.045 * h, m.spineY);
  const chestY = Math.max(spineY + 0.08 * h, m.chestY);
  const upperChestY = chestY + (m.neckY - chestY) * 0.55;

  const hips = registerBone('hips', parent, 0, pelvisY, 0, 'hips');
  const spine = registerBone('spine', hips, 0, spineY - pelvisY, 0, 'spine');
  const chest = registerBone('chest', spine, 0, chestY - spineY, 0, 'chest');
  const upperChest = registerBone('upperChest', chest, 0, upperChestY - chestY, 0, 'upperChest');
  const neck = registerBone('neck', upperChest, 0, m.neckY - upperChestY, 0, 'neck');
  registerBone('head', neck, 0, m.headY - m.neckY, 0, 'head');

  const defaultShoulderOffset = (m.neckY - chestY) * 0.32;
  const shoulderY =
    opts?.shoulderWorldY !== undefined ? opts.shoulderWorldY - upperChestY : defaultShoulderOffset;

  for (const side of ['left', 'right'] as const) {
    const sign = side === 'left' ? 1 : -1;
    const sh = registerBone(`${side}Shoulder`, upperChest, sign * m.shoulderHalfWidth * 0.42, shoulderY, 0, `${side}Shoulder`);
    const up = registerBone(`${side}UpperArm`, sh, sign * m.shoulderHalfWidth * 0.58, 0, 0, `${side}UpperArm`);
    const lo = registerBone(`${side}LowerArm`, up, sign * armDx * m.upperArmLen, armDy * m.upperArmLen, 0, `${side}LowerArm`);
    registerBone(`${side}ForearmRoll`, lo, sign * armDx * m.lowerArmLen * 0.5, armDy * m.lowerArmLen * 0.5, 0);
    const hand = registerBone(`${side}Hand`, lo, sign * armDx * m.lowerArmLen, armDy * m.lowerArmLen, 0, `${side}Hand`);

    const palmX = sign * armDx * 0.031 * h;
    const palmY = armDy * 0.031 * h;
    const fingerSpecs: Array<[string, [string, string, string], [number, number, number], number]> = [
      ['Thumb', ['Metacarpal', 'Proximal', 'Distal'], [sign * -0.01 * h, armDy * 0.0125 * h, 0.015 * h], 0.0125 * h],
      ['Index', ['Proximal', 'Intermediate', 'Distal'], [palmX, palmY, 0.0137 * h], 0.0137 * h],
      ['Middle', ['Proximal', 'Intermediate', 'Distal'], [palmX, palmY + armDy * 0.0023 * h, 0.0046 * h], 0.0148 * h],
      ['Ring', ['Proximal', 'Intermediate', 'Distal'], [palmX, palmY + armDy * 0.0011 * h, -0.0046 * h], 0.0137 * h],
      ['Little', ['Proximal', 'Intermediate', 'Distal'], [palmX, palmY - armDy * 0.0023 * h, -0.0125 * h], 0.0108 * h],
    ];
    for (const [fName, [p0, p1, p2], off, seg] of fingerSpecs) {
      const k0 = `${side}${fName}${p0}` as VrmHumanoidBoneName;
      const k1 = `${side}${fName}${p1}` as VrmHumanoidBoneName;
      const k2 = `${side}${fName}${p2}` as VrmHumanoidBoneName;
      const b0 = registerBone(k0, hand, off[0], off[1], off[2], k0);
      const b1 = registerBone(k1, b0, sign * armDx * seg, armDy * seg, 0, k1);
      registerBone(k2, b1, sign * armDx * seg * 0.85, armDy * seg * 0.85, 0, k2);
    }

    const uLeg = registerBone(`${side}UpperLeg`, hips, sign * m.hipHalfWidth, 0, 0, `${side}UpperLeg`);
    const lLeg = registerBone(`${side}LowerLeg`, uLeg, 0, -m.thighLen, 0, `${side}LowerLeg`);
    const foot = registerBone(`${side}Foot`, lLeg, 0, -m.shankLen, 0, `${side}Foot`);
    registerBone(`${side}Toes`, foot, 0, -m.footHeight * 0.5, m.footLen * 0.55, `${side}Toes`);
  }

  return { bones, orderedBones, boneIndexMap, registerBone };
}

/**
 * Applies ARKit / VRM expression morph weights cleanly onto any imported character mesh
 * that carries `morphTargetDictionary` and `morphTargetInfluences`.
 */
export function applyExpressionWeightsToMeshes(
  meshes: readonly THREE.Mesh[] | undefined,
  w: ExpressionWeights
): void {
  if (!meshes || meshes.length === 0) return;

  for (const m of meshes) {
    const dict = m.morphTargetDictionary;
    const inf = m.morphTargetInfluences;
    if (!dict || !inf) continue;

    const setWeight = (keys: string[], val: number) => {
      const clamped = Math.max(0, Math.min(1, val));
      for (const k of keys) {
        const idx = dict[k];
        if (idx !== undefined) inf[idx] = clamped;
      }
    };

    setWeight(['eyeBlink_L', 'eyeBlinkLeft', 'blinkLeft', 'Blink_L'], w.blinkL);
    setWeight(['eyeBlink_R', 'eyeBlinkRight', 'blinkRight', 'Blink_R'], w.blinkR);
    setWeight(['jawOpen', 'aa', 'A', 'Mouth_Open'], w.jawOpen);
    setWeight(['jawForward'], w.jawForward ?? 0);
    setWeight(['jawLeft'], w.jawLeft ?? 0);
    setWeight(['jawRight'], w.jawRight ?? 0);
    setWeight(['mouthSmile_L', 'mouthSmileLeft', 'happy', 'Joy'], w.smile);
    setWeight(['mouthSmile_R', 'mouthSmileRight'], w.smile);
    setWeight(['mouthFrown_L', 'mouthFrownLeft', 'sad', 'Sorrow'], w.frown);
    setWeight(['mouthFrown_R', 'mouthFrownRight'], w.frown);
    setWeight(['browInnerUp', 'browOuterUp_L', 'browOuterUp_R'], w.browUp);
    setWeight(['browDown_L', 'browDownLeft', 'angry', 'Angry'], w.browAngry);
    setWeight(['browDown_R', 'browDownRight'], w.browAngry);
    setWeight(['eyeWide_L', 'eyeWideLeft', 'surprised', 'Surprised'], w.wideEyes);
    setWeight(['eyeWide_R', 'eyeWideRight'], w.wideEyes);
  }
}
