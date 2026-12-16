import * as THREE from 'three';
import {
  AnthropometricSpec,
  BODY_SI,
  BodySiConstants,
  RagdollSegmentSpec,
} from '../types/bodySchema';

export function bodyRestCenterY(b: BodySiConstants = BODY_SI): number {
  return b.floatHeight + b.capsuleRadius + b.capsuleHalfHeight;
}

export function bodyStandingHeight(b: BodySiConstants = BODY_SI): number {
  return bodyRestCenterY(b) + b.capsuleHalfHeight + b.capsuleRadius;
}

export function bodyEyeOffsetY(b: BodySiConstants = BODY_SI): number {
  return b.eyeHeight - bodyRestCenterY(b);
}

/**
 * Keeps Ecctrl `capsuleRadius` (0.30 m) and `floatHeight` (0.15 m) in fixed SI constants
 * and adjusts only `capsuleHalfHeight` so tall/short characters never float or sink.
 */
export function fitBodySiToHeight(heightM: number, base: BodySiConstants = BODY_SI): BodySiConstants {
  const safeHeight = Number.isFinite(heightM) ? Math.max(0.5, heightM) : bodyStandingHeight(base);
  const capsuleRadius = base.capsuleRadius;
  const floatHeight = base.floatHeight;
  const capsuleHalfHeight = Math.max(0.15, (safeHeight - 2 * capsuleRadius - floatHeight) * 0.5);
  const restCenterY = floatHeight + capsuleRadius + capsuleHalfHeight;
  const baseStanding = bodyStandingHeight(base);
  const ratio = safeHeight / baseStanding;
  return Object.freeze({
    capsuleHalfHeight,
    capsuleRadius,
    floatHeight,
    eyeHeight: Math.max(restCenterY + 0.08, base.eyeHeight * ratio),
    firstPersonDistance: base.firstPersonDistance,
    thirdPersonDistance: base.thirdPersonDistance * ratio,
  });
}

export interface ComputedBodyMetrics {
  heightM: number;
  eyeHeightM: number;
  pelvisY: number;
  spineY: number;
  chestY: number;
  neckY: number;
  headY: number;
  shoulderHalfWidth: number;
  hipHalfWidth: number;
  upperArmLen: number;
  lowerArmLen: number;
  handLen: number;
  thighLen: number;
  shankLen: number;
  footHeight: number;
  footLen: number;
  limbRadiusScale: number;
}

/**
 * Computes SI anatomical landmark coordinates (+Y up, +Z forward, feet planted at y = 0)
 * scaled proportionally to `spec.heightM`.
 */
export function computeBodyMetrics(spec: AnthropometricSpec): ComputedBodyMetrics {
  const h = Math.max(0.25, spec.heightM);
  const baseStanding = bodyStandingHeight(BODY_SI);
  const footHeight = h * 0.04114;
  const shankLen = h * 0.24571;
  const thighLen = h * 0.24571;
  const pelvisY = footHeight + shankLen + thighLen;
  const spineY = pelvisY + h * 0.06286;
  const chestY = spineY + h * 0.12;
  const neckY = chestY + h * 0.12571;
  const headY = neckY + h * 0.03886;
  const eyeHeightM = h * (BODY_SI.eyeHeight / baseStanding);
  const unitRatio = h / baseStanding;

  return {
    heightM: h,
    eyeHeightM,
    pelvisY,
    spineY,
    chestY,
    neckY,
    headY,
    shoulderHalfWidth: h * 0.12286 * spec.shoulderScale,
    hipHalfWidth: h * 0.06 * (0.85 + 0.15 * spec.shoulderScale),
    upperArmLen: h * 0.16857,
    lowerArmLen: h * 0.15143,
    handLen: h * 0.06,
    thighLen,
    shankLen,
    footHeight,
    footLen: h * 0.14,
    limbRadiusScale: unitRatio * spec.limbThickness,
  };
}

/**
 * Generates the 13-body Winter biomechanical ragdoll specification.
 * Mass fractions sum to exact 1.000. All joints are 1-DOF revolute hinges
 * compliant with `@khr3/core`'s `decodeJoint` (`freeLin=0, freeAng=1`).
 */
export function buildRagdollSegmentSpecs(
  spec: AnthropometricSpec,
  m: ComputedBodyMetrics,
  isBreakawayMech = false
): RagdollSegmentSpec[] {
  const r = m.limbRadiusScale;
  const s = spec.heightM / bodyStandingHeight(BODY_SI);
  const sw = spec.shoulderScale;

  return [
    {
      id: 'Ragdoll_Pelvis',
      parentId: null,
      vrmBone: 'hips',
      massFraction: 0.142,
      damageMultiplier: 1.0,
      jointAxis: [1, 0, 0],
      limitsRad: [0, 0],
      collider: {
        kind: 'box',
        size: [0.28 * s * sw, 0.17 * s, 0.19 * s],
        offset: [0, 0, 0],
      },
    },
    {
      id: 'Ragdoll_Torso',
      parentId: 'Ragdoll_Pelvis',
      vrmBone: 'spine',
      massFraction: 0.355,
      damageMultiplier: 1.0,
      jointAxis: [1, 0, 0],
      limitsRad: [-0.45, 0.65],
      collider: {
        kind: 'box',
        size: [0.33 * s * sw, 0.41 * s, 0.22 * s],
        offset: [0, 0.205 * s, 0],
      },
    },
    {
      id: 'Ragdoll_Head',
      parentId: 'Ragdoll_Torso',
      vrmBone: 'head',
      massFraction: 0.081,
      damageMultiplier: 4.0,
      jointAxis: [1, 0, 0],
      limitsRad: [-0.6, 0.7],
      breakImpulseNs: isBreakawayMech ? 180 : undefined,
      collider: {
        kind: 'capsule',
        height: 0.07 * s,
        radius: 0.095 * s,
        offset: [0, 0.105 * s, 0],
      },
    },
    {
      id: 'Ragdoll_UpperArm_L',
      parentId: 'Ragdoll_Torso',
      vrmBone: 'leftUpperArm',
      massFraction: 0.028,
      damageMultiplier: 0.65,
      jointAxis: [1, 0, 0],
      limitsRad: [-1.4, 2.4],
      breakImpulseNs: isBreakawayMech ? 180 : undefined,
      collider: {
        kind: 'capsule',
        height: Math.max(0.08, m.upperArmLen - 0.09 * r),
        radius: 0.046 * r,
        offset: [0, -m.upperArmLen * 0.5, 0],
      },
    },
    {
      id: 'Ragdoll_Forearm_L',
      parentId: 'Ragdoll_UpperArm_L',
      vrmBone: 'leftLowerArm',
      massFraction: 0.022,
      damageMultiplier: 0.55,
      jointAxis: [1, 0, 0],
      limitsRad: [0.0, 2.45],
      collider: {
        kind: 'capsule',
        height: Math.max(0.08, m.lowerArmLen + m.handLen * 0.45 - 0.08 * r),
        radius: 0.038 * r,
        offset: [0, -(m.lowerArmLen * 0.52), 0],
      },
    },
    {
      id: 'Ragdoll_UpperArm_R',
      parentId: 'Ragdoll_Torso',
      vrmBone: 'rightUpperArm',
      massFraction: 0.028,
      damageMultiplier: 0.65,
      jointAxis: [1, 0, 0],
      limitsRad: [-1.4, 2.4],
      breakImpulseNs: isBreakawayMech ? 180 : undefined,
      collider: {
        kind: 'capsule',
        height: Math.max(0.08, m.upperArmLen - 0.09 * r),
        radius: 0.046 * r,
        offset: [0, -m.upperArmLen * 0.5, 0],
      },
    },
    {
      id: 'Ragdoll_Forearm_R',
      parentId: 'Ragdoll_UpperArm_R',
      vrmBone: 'rightLowerArm',
      massFraction: 0.022,
      damageMultiplier: 0.55,
      jointAxis: [1, 0, 0],
      limitsRad: [0.0, 2.45],
      collider: {
        kind: 'capsule',
        height: Math.max(0.08, m.lowerArmLen + m.handLen * 0.45 - 0.08 * r),
        radius: 0.038 * r,
        offset: [0, -(m.lowerArmLen * 0.52), 0],
      },
    },
    {
      id: 'Ragdoll_Thigh_L',
      parentId: 'Ragdoll_Pelvis',
      vrmBone: 'leftUpperLeg',
      massFraction: 0.1,
      damageMultiplier: 0.75,
      jointAxis: [1, 0, 0],
      limitsRad: [-1.85, 0.55],
      collider: {
        kind: 'capsule',
        height: Math.max(0.1, m.thighLen - 0.14 * r),
        radius: 0.068 * r,
        offset: [0, -m.thighLen * 0.5, 0],
      },
    },
    {
      id: 'Ragdoll_Shank_L',
      parentId: 'Ragdoll_Thigh_L',
      vrmBone: 'leftLowerLeg',
      massFraction: 0.0465,
      damageMultiplier: 0.6,
      jointAxis: [1, 0, 0],
      limitsRad: [-2.35, 0.0],
      collider: {
        kind: 'capsule',
        height: Math.max(0.1, m.shankLen - 0.11 * r),
        radius: 0.05 * r,
        offset: [0, -m.shankLen * 0.5, 0],
      },
    },
    {
      id: 'Ragdoll_Foot_L',
      parentId: 'Ragdoll_Shank_L',
      vrmBone: 'leftFoot',
      massFraction: 0.0145,
      damageMultiplier: 0.45,
      jointAxis: [1, 0, 0],
      limitsRad: [-0.65, 0.55],
      collider: {
        kind: 'box',
        size: [0.095 * r, m.footHeight, m.footLen],
        offset: [0, -m.footHeight * 0.5, m.footLen * 0.24],
      },
    },
    {
      id: 'Ragdoll_Thigh_R',
      parentId: 'Ragdoll_Pelvis',
      vrmBone: 'rightUpperLeg',
      massFraction: 0.1,
      damageMultiplier: 0.75,
      jointAxis: [1, 0, 0],
      limitsRad: [-1.85, 0.55],
      collider: {
        kind: 'capsule',
        height: Math.max(0.1, m.thighLen - 0.14 * r),
        radius: 0.068 * r,
        offset: [0, -m.thighLen * 0.5, 0],
      },
    },
    {
      id: 'Ragdoll_Shank_R',
      parentId: 'Ragdoll_Thigh_R',
      vrmBone: 'rightLowerLeg',
      massFraction: 0.0465,
      damageMultiplier: 0.6,
      jointAxis: [1, 0, 0],
      limitsRad: [-2.35, 0.0],
      collider: {
        kind: 'capsule',
        height: Math.max(0.1, m.shankLen - 0.11 * r),
        radius: 0.05 * r,
        offset: [0, -m.shankLen * 0.5, 0],
      },
    },
    {
      id: 'Ragdoll_Foot_R',
      parentId: 'Ragdoll_Shank_R',
      vrmBone: 'rightFoot',
      massFraction: 0.0145,
      damageMultiplier: 0.45,
      jointAxis: [1, 0, 0],
      limitsRad: [-0.65, 0.55],
      collider: {
        kind: 'box',
        size: [0.095 * r, m.footHeight, m.footLen],
        offset: [0, -m.footHeight * 0.5, m.footLen * 0.24],
      },
    },
  ];
}

/**
 * Bakes any non-identity scale (and optional 180-deg Y flip for VRM 0.0 -> +Z) directly
 * into mesh geometry vertex attributes, bone rest translations, and AnimationClip position
 * tracks so every node in the tree satisfies `@khr3/core`'s `[1, 1, 1]` scale invariant.
 */
function normalizeNestedNodeScales(root: THREE.Object3D): void {
  root.updateMatrixWorld(true);
  const unit = new THREE.Vector3(1, 1, 1);
  const records: Array<{
    node: THREE.Object3D;
    originalWorld: THREE.Matrix4;
    scaleFreeWorld: THREE.Matrix4;
  }> = [];
  const byNode = new Map<THREE.Object3D, (typeof records)[number]>();
  const originalGeometries = new Set<THREE.BufferGeometry>();

  root.traverse((node) => {
    const record = {
      node,
      originalWorld: node.matrixWorld.clone(),
      scaleFreeWorld: new THREE.Matrix4().compose(
        node.getWorldPosition(new THREE.Vector3()),
        node.getWorldQuaternion(new THREE.Quaternion()),
        unit
      ),
    };
    records.push(record);
    byNode.set(node, record);
    const mesh = node as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    originalGeometries.add(mesh.geometry);
    mesh.geometry = mesh.geometry.clone();
    const bake = record.scaleFreeWorld.clone().invert().multiply(record.originalWorld);
    mesh.geometry.applyMatrix4(bake);
    mesh.geometry.computeBoundingBox();
    mesh.geometry.computeBoundingSphere();
  });

  const local = new THREE.Matrix4();
  for (const record of records) {
    if (record.node === root) {
      record.node.position.setFromMatrixPosition(record.scaleFreeWorld);
      record.node.quaternion.setFromRotationMatrix(record.scaleFreeWorld);
      record.node.scale.copy(unit);
      continue;
    }
    const parent = byNode.get(record.node.parent ?? root);
    if (!parent) continue;
    local.copy(parent.scaleFreeWorld).invert().multiply(record.scaleFreeWorld);
    local.decompose(record.node.position, record.node.quaternion, record.node.scale);
  }
  for (const geometry of originalGeometries) geometry.dispose();
  root.updateMatrixWorld(true);
}

export function bakeUniformScaleAndOrientation(
  root: THREE.Object3D,
  scaleFactor: number,
  flip180Y = false,
  clips: THREE.AnimationClip[] = []
): void {
  normalizeNestedNodeScales(root);
  const mat = new THREE.Matrix4().makeScale(scaleFactor, scaleFactor, scaleFactor);
  if (flip180Y) {
    mat.premultiply(new THREE.Matrix4().makeRotationY(Math.PI));
  }

  const skinnedMeshes: THREE.SkinnedMesh[] = [];
  const bakedGeos = new Set<THREE.BufferGeometry>();

  root.traverse((obj) => {
    if (obj !== root) {
      obj.position.multiplyScalar(scaleFactor);
      if (flip180Y && obj.parent === root) {
        obj.position.x = -obj.position.x;
        obj.position.z = -obj.position.z;
      }
    }
    obj.scale.set(1, 1, 1);

    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh && mesh.geometry && !bakedGeos.has(mesh.geometry)) {
      bakedGeos.add(mesh.geometry);
      mesh.geometry.applyMatrix4(mat);
      mesh.geometry.computeBoundingBox();
      mesh.geometry.computeBoundingSphere();
    }
    if ((obj as THREE.SkinnedMesh).isSkinnedMesh) {
      skinnedMeshes.push(obj as THREE.SkinnedMesh);
    }
  });

  root.updateMatrixWorld(true);

  for (const sm of skinnedMeshes) {
    if (sm.skeleton) {
      sm.skeleton.calculateInverses();
      sm.bind(sm.skeleton, sm.matrixWorld);
      sm.computeBoundingBox();
      sm.computeBoundingSphere();
    }
  }

  for (const clip of clips) {
    for (const track of clip.tracks) {
      if (track.name.endsWith('.position')) {
        for (let i = 0; i < track.values.length; i += 3) {
          track.values[i] *= flip180Y ? -scaleFactor : scaleFactor;
          track.values[i + 1] *= scaleFactor;
          track.values[i + 2] *= flip180Y ? -scaleFactor : scaleFactor;
        }
      }
    }
  }
}

/**
 * Verifies every Object3D in a scene subtree has local AND world scale within `eps` of [1,1,1].
 */
export function assertBakedUnitScale(root: THREE.Object3D, eps = 1e-4): string[] {
  const errors: string[] = [];
  const ws = new THREE.Vector3();
  root.updateMatrixWorld(true);
  root.traverse((obj) => {
    obj.getWorldScale(ws);
    if (
      Math.abs(obj.scale.x - 1) > eps ||
      Math.abs(obj.scale.y - 1) > eps ||
      Math.abs(obj.scale.z - 1) > eps ||
      Math.abs(ws.x - 1) > eps ||
      Math.abs(ws.y - 1) > eps ||
      Math.abs(ws.z - 1) > eps
    ) {
      errors.push(
        `Node "${obj.name}" has non-unit scale local=[${obj.scale.toArray().join(',')}] world=[${ws.toArray().join(',')}]`
      );
    }
  });
  return errors;
}
