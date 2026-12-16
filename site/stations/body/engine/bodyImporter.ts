import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { attachStandardGltfDecoders } from 'station-khr3';
import { VRM, VRMLoaderPlugin } from '@pixiv/three-vrm';
import type {
  AnthropometricSpec,
  BodySocketId,
  BuiltBodyRig,
  NodeRollConstraintSpec,
  RagdollSegmentId,
  SpringChainSpec,
  SpringColliderSpec,
  VrmHumanoidBoneName,
} from '../types/bodySchema';
import {
  bakeUniformScaleAndOrientation,
  buildRagdollSegmentSpecs,
  computeBodyMetrics,
  type ComputedBodyMetrics,
} from './anthropometrics';
import { generateEcctrlLocomotionClips } from './locomotionClips';
import { retargetEcctrlAnimationLibrary } from './animationLibraryRetargeter';
import { disposeObjectTree } from './materials';
import { buildCanonicalVrmSkeleton } from './vrmSkeleton';
import { partitionSkinnedMeshToRagdoll } from './skinToRigidRagdoll';

function buildHumanoidBoneAliasMap(): Record<string, VrmHumanoidBoneName> {
  const map: Record<string, VrmHumanoidBoneName> = {
    Hips: 'hips', Spine: 'spine', Spine1: 'chest', Spine2: 'upperChest', Neck: 'neck', Head: 'head',
    LeftEye: 'leftEye', RightEye: 'rightEye', Jaw: 'jaw',
    'DEF-spine': 'hips', 'DEF-spine.001': 'spine', 'DEF-spine.002': 'chest', 'DEF-spine.003': 'upperChest',
    'DEF-spine.004': 'neck', 'DEF-neck': 'neck', 'DEF-spine.006': 'head', 'DEF-head': 'head',
    'DEF-eye.L': 'leftEye', 'DEF-eye.R': 'rightEye', 'DEF-jaw': 'jaw',
    J_Bip_C_Hips: 'hips', J_Bip_C_Spine: 'spine', J_Bip_C_Chest: 'chest',
    J_Bip_C_UpperChest: 'upperChest', J_Bip_C_Neck: 'neck', J_Bip_C_Head: 'head',
    J_Adj_L_FaceEye: 'leftEye', J_Adj_R_FaceEye: 'rightEye',
    // MPFB / Unreal game-engine 53-bone rig
    pelvis: 'hips',
    spine_01: 'spine',
    spine_02: 'chest',
    spine_03: 'upperChest',
    neck_01: 'neck',
    head: 'head',
  };

  for (const [side, Cap, S, mpfbS] of [
    ['left', 'Left', 'L', 'l'],
    ['right', 'Right', 'R', 'r'],
  ] as const) {
    map[`${Cap}Shoulder`] = `${side}Shoulder`;
    map[`${Cap}Arm`] = `${side}UpperArm`;
    map[`${Cap}ForeArm`] = `${side}LowerArm`;
    map[`${Cap}Hand`] = `${side}Hand`;
    map[`${Cap}UpLeg`] = `${side}UpperLeg`;
    map[`${Cap}Leg`] = `${side}LowerLeg`;
    map[`${Cap}Foot`] = `${side}Foot`;
    map[`${Cap}ToeBase`] = `${side}Toes`;

    map[`clavicle_${mpfbS}`] = `${side}Shoulder`;
    map[`upperarm_${mpfbS}`] = `${side}UpperArm`;
    map[`lowerarm_${mpfbS}`] = `${side}LowerArm`;
    map[`hand_${mpfbS}`] = `${side}Hand`;
    map[`thigh_${mpfbS}`] = `${side}UpperLeg`;
    map[`calf_${mpfbS}`] = `${side}LowerLeg`;
    map[`foot_${mpfbS}`] = `${side}Foot`;
    map[`ball_${mpfbS}`] = `${side}Toes`;

    map[`DEF-shoulder.${S}`] = `${side}Shoulder`;
    map[`DEF-upper_arm.${S}`] = `${side}UpperArm`;
    map[`DEF-forearm.${S}`] = `${side}LowerArm`;
    map[`DEF-hand.${S}`] = `${side}Hand`;
    map[`DEF-thigh.${S}`] = `${side}UpperLeg`;
    map[`DEF-shin.${S}`] = `${side}LowerLeg`;
    map[`DEF-foot.${S}`] = `${side}Foot`;
    map[`DEF-toe.${S}`] = `${side}Toes`;

    map[`J_Bip_${S}_Shoulder`] = `${side}Shoulder`;
    map[`J_Bip_${S}_UpperArm`] = `${side}UpperArm`;
    map[`J_Bip_${S}_LowerArm`] = `${side}LowerArm`;
    map[`J_Bip_${S}_Hand`] = `${side}Hand`;
    map[`J_Bip_${S}_UpperLeg`] = `${side}UpperLeg`;
    map[`J_Bip_${S}_LowerLeg`] = `${side}LowerLeg`;
    map[`J_Bip_${S}_Foot`] = `${side}Foot`;
    map[`J_Bip_${S}_ToeBase`] = `${side}Toes`;

    const fingers = [
      ['Thumb', 'Thumb', 'thumb', 'thumb', ['Metacarpal', 'Proximal', 'Distal']],
      ['Index', 'Index', 'f_index', 'index', ['Proximal', 'Intermediate', 'Distal']],
      ['Middle', 'Middle', 'f_middle', 'middle', ['Proximal', 'Intermediate', 'Distal']],
      ['Ring', 'Ring', 'f_ring', 'ring', ['Proximal', 'Intermediate', 'Distal']],
      ['Little', 'Pinky', 'f_pinky', 'pinky', ['Proximal', 'Intermediate', 'Distal']],
    ] as const;

    for (const [vrmF, mixF, defF, mpfbF, phalanges] of fingers) {
      phalanges.forEach((ph, i) => {
        const target = `${side}${vrmF}${ph}` as VrmHumanoidBoneName;
        map[`${Cap}Hand${mixF}${i + 1}`] = target;
        map[`DEF-${defF}.0${i + 1}.${S}`] = target;
        map[`J_Bip_${S}_${vrmF}${i + 1}`] = target;
        map[`${mpfbF}_0${i + 1}_${mpfbS}`] = target;
      });
    }
  }
  return map;
}

export const MIXAMO_TO_VRM_BONE_MAP = buildHumanoidBoneAliasMap();
const VALID_VRM_BONE_SET = new Set<VrmHumanoidBoneName>(Object.values(MIXAMO_TO_VRM_BONE_MAP));

function pointToSegmentDistSq(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const lenSq = abx * abx + aby * aby + abz * abz;
  const t = lenSq < 1e-10 ? 0 : Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / lenSq));
  const dx = px - (ax + abx * t);
  const dy = py - (ay + aby * t);
  const dz = pz - (az + abz * t);
  return dx * dx + dy * dy + dz * dz;
}

/**
 * Detects unrigged static character GLBs exported with +X forward and arms spanning ±Z
 * (e.g. raw Tripo Studio exports) and rotates their geometry -90° around +Y into canonical +Z forward.
 */
function orientStaticCharacterForward(sceneRoot: THREE.Object3D): void {
  let hasSkinned = false;
  const staticMeshes: THREE.Mesh[] = [];
  sceneRoot.traverse((obj) => {
    if ((obj as THREE.SkinnedMesh).isSkinnedMesh) hasSkinned = true;
    else if ((obj as THREE.Mesh).isMesh && (obj as THREE.Mesh).geometry) {
      staticMeshes.push(obj as THREE.Mesh);
    }
  });
  if (hasSkinned || staticMeshes.length === 0) return;

  sceneRoot.updateMatrixWorld(true);
  const fullBox = new THREE.Box3().setFromObject(sceneRoot);
  const spanX = fullBox.max.x - fullBox.min.x;
  const spanY = fullBox.max.y - fullBox.min.y;
  const spanZ = fullBox.max.z - fullBox.min.z;

  // Only reorient T-pose/A-pose humanoids whose arm span lies along Z instead of X (and isn't a stray hip island test)
  if (spanZ > spanX * 1.65 && spanZ > spanY * 0.72 && staticMeshes.length === 1) {
    const rotMinus90Y = new THREE.Matrix4().makeRotationY(-Math.PI / 2);
    const baked = new Set<THREE.BufferGeometry>();
    for (const m of staticMeshes) {
      if (baked.has(m.geometry)) continue;
      baked.add(m.geometry);
      m.geometry.applyMatrix4(rotMinus90Y);
      m.geometry.computeBoundingBox();
      m.geometry.computeBoundingSphere();
    }
    sceneRoot.traverse((obj) => {
      if (obj !== sceneRoot && obj.parent === sceneRoot) {
        const ox = obj.position.x;
        const oz = obj.position.z;
        obj.position.x = -oz;
        obj.position.z = ox;
      }
    });
    sceneRoot.updateMatrixWorld(true);
  }
}

export function autoRigStaticCharacterScene(
  sceneRoot: THREE.Object3D,
  m: ComputedBodyMetrics
): {
  skinnedMesh: THREE.SkinnedMesh;
  skeleton: THREE.Skeleton;
  bones: Partial<Record<VrmHumanoidBoneName, THREE.Bone>>;
  strippedIslands: number;
  rollAxis: 'X' | 'Y';
} {
  sceneRoot.updateMatrixWorld(true);
  const fullBox = new THREE.Box3().setFromObject(sceneRoot);
  const heightM = Math.max(0.4, fullBox.max.y - fullBox.min.y);
  const bodyDepth = Math.max(0.15, fullBox.max.z - fullBox.min.z);

  const staticMeshes: THREE.Mesh[] = [];
  sceneRoot.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh && !(mesh as THREE.SkinnedMesh).isSkinnedMesh && mesh.geometry) {
      staticMeshes.push(mesh);
    }
  });

  let strippedIslands = 0;
  const keptMeshes = staticMeshes.filter((mesh) => {
    const b = new THREE.Box3().setFromObject(mesh);
    const cy = ((b.min.y + b.max.y) * 0.5 - fullBox.min.y) / heightM;
    const spanZ = b.max.z - b.min.z;
    const spanY = b.max.y - b.min.y;
    if (staticMeshes.length > 1 && cy > 0.36 && cy < 0.60 && spanZ > spanY * 2.1 && spanZ > bodyDepth * 0.42) {
      mesh.visible = false;
      strippedIslands++;
      return false;
    }
    return true;
  });
  const activeMeshes = keptMeshes.length > 0 ? keptMeshes : staticMeshes;

  const isWideTPose = Math.max(0.3, fullBox.max.x - fullBox.min.x) > heightM * 0.78;
  const armDx = isWideTPose ? 1.0 : 0.64;
  const armDy = isWideTPose ? 0.0 : -0.77;

  // Measure actual outer-arm Y centroid on T-pose static meshes so shoulder/elbow pivots sit dead-center inside the mesh arms
  let measuredShoulderY: number | undefined;
  if (isWideTPose) {
    const pProbe = new THREE.Vector3();
    let armYSum = 0;
    let armYCount = 0;
    for (const mesh of activeMeshes) {
      const pos = mesh.geometry.getAttribute('position');
      if (!pos) continue;
      for (let i = 0; i < pos.count; i++) {
        pProbe.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
        const absX = Math.abs(pProbe.x);
        if (absX > heightM * 0.18 && absX < heightM * 0.42 && pProbe.y > heightM * 0.62) {
          armYSum += pProbe.y;
          armYCount++;
        }
      }
    }
    if (armYCount >= 16) {
      measuredShoulderY = armYSum / armYCount;
    }
  }

  const { bones, orderedBones, registerBone } = buildCanonicalVrmSkeleton(sceneRoot, m, armDx, armDy, {
    shoulderWorldY: measuredShoulderY,
  });
  registerBone('leftEye', bones.head!, 0.018 * heightM, 0.063 * heightM, 0.035 * heightM, 'leftEye');
  registerBone('rightEye', bones.head!, -0.018 * heightM, 0.063 * heightM, 0.035 * heightM, 'rightEye');
  registerBone('jaw', bones.head!, 0, 0.026 * heightM, 0.011 * heightM, 'jaw');
  sceneRoot.updateMatrixWorld(true);

  const coreBoneKeys: Array<[VrmHumanoidBoneName, VrmHumanoidBoneName | null, -1 | 0 | 1]> = [
    ['hips', 'spine', 0],
    ['spine', 'chest', 0],
    ['chest', 'upperChest', 0],
    ['upperChest', 'neck', 0],
    ['neck', 'head', 0],
    ['head', null, 0],
    ['leftShoulder', 'leftUpperArm', 1],
    ['leftUpperArm', 'leftLowerArm', 1],
    ['leftLowerArm', 'leftHand', 1],
    ['leftHand', 'leftMiddleDistal', 1],
    ['rightShoulder', 'rightUpperArm', -1],
    ['rightUpperArm', 'rightLowerArm', -1],
    ['rightLowerArm', 'rightHand', -1],
    ['rightHand', 'rightMiddleDistal', -1],
    ['leftUpperLeg', 'leftLowerLeg', 1],
    ['leftLowerLeg', 'leftFoot', 1],
    ['leftFoot', 'leftToes', 1],
    ['rightUpperLeg', 'rightLowerLeg', -1],
    ['rightLowerLeg', 'rightFoot', -1],
    ['rightFoot', 'rightToes', -1],
  ];

  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const segments = coreBoneKeys.map(([k0, k1, sideSign]) => {
    const b0 = bones[k0]!;
    const idx = orderedBones.indexOf(b0);
    b0.getWorldPosition(vA);
    if (k1 && bones[k1]) bones[k1]!.getWorldPosition(vB);
    else vB.copy(vA).add(new THREE.Vector3(0, 0.1 * heightM, 0));
    return { idx, sideSign, ax: vA.x, ay: vA.y, az: vA.z, bx: vB.x, by: vB.y, bz: vB.z };
  });

  const outPos: number[] = [];
  const outNrm: number[] = [];
  const outUv: number[] = [];
  const outSkinIdx: number[] = [];
  const outSkinWgt: number[] = [];
  const materials: THREE.Material[] = [];
  const merged = new THREE.BufferGeometry();

  const pTmp = new THREE.Vector3();
  const nTmp = new THREE.Vector3();
  const nMat = new THREE.Matrix3();
  const sideGuardM = 0.012 * heightM;

  for (const mesh of activeMeshes) {
    const g = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    const pos = g.getAttribute('position');
    const nrm = g.getAttribute('normal');
    const uv = g.getAttribute('uv');
    nMat.getNormalMatrix(mesh.matrixWorld);

    const startVert = outPos.length / 3;
    for (let i = 0; i < pos.count; i++) {
      pTmp.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      nTmp.fromBufferAttribute(nrm, i).applyMatrix3(nMat).normalize();
      outPos.push(pTmp.x, pTmp.y, pTmp.z);
      outNrm.push(nTmp.x, nTmp.y, nTmp.z);
      outUv.push(uv ? uv.getX(i) : 0, uv ? uv.getY(i) : 0);

      let best0 = 0, d0 = Infinity, best1 = 0, d1 = Infinity;
      for (let si = 0; si < segments.length; si++) {
        const seg = segments[si];
        // Prevent contralateral leg/arm bleed across sagittal midline
        if (seg.sideSign === 1 && pTmp.x < -sideGuardM) continue;
        if (seg.sideSign === -1 && pTmp.x > sideGuardM) continue;

        const dSq = pointToSegmentDistSq(pTmp.x, pTmp.y, pTmp.z, seg.ax, seg.ay, seg.az, seg.bx, seg.by, seg.bz);
        if (dSq < d0) { d1 = d0; best1 = best0; d0 = dSq; best0 = seg.idx; }
        else if (dSq < d1) { d1 = dSq; best1 = seg.idx; }
      }
      const w0 = 1 / (d0 + 0.0006);
      const w1 = 1 / (d1 + 0.0028);
      const wSum = w0 + w1;
      outSkinIdx.push(best0, best1, 0, 0);
      outSkinWgt.push(w0 / wSum, w1 / wSum, 0, 0);
    }

    const srcMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    materials.push(
      srcMat
        ? srcMat.clone()
        : new THREE.MeshStandardMaterial({ color: 0xd4d4d8, roughness: 0.68, metalness: 0.04, flatShading: false })
    );
    merged.addGroup(startVert, pos.count, materials.length - 1);
    mesh.visible = false;
    g.dispose();
  }

  merged.setAttribute('position', new THREE.BufferAttribute(new Float32Array(outPos), 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(outNrm), 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(outUv), 2));
  merged.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(outSkinIdx), 4));
  merged.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Float32Array(outSkinWgt), 4));
  merged.computeBoundingBox();
  merged.computeBoundingSphere();

  const skinnedMesh = new THREE.SkinnedMesh(merged, materials.length === 1 ? materials[0] : materials);
  skinnedMesh.name = 'AutoRigged_SkinnedMesh';
  skinnedMesh.castShadow = true;
  skinnedMesh.receiveShadow = true;
  skinnedMesh.frustumCulled = false;

  const skeleton = new THREE.Skeleton(orderedBones);
  sceneRoot.add(skinnedMesh);
  sceneRoot.updateMatrixWorld(true);
  skinnedMesh.bind(skeleton, sceneRoot.matrixWorld);

  return {
    skinnedMesh,
    skeleton,
    bones,
    strippedIslands,
    rollAxis: isWideTPose ? 'X' : 'Y',
  };
}

export interface BodyImportTransform {
  readonly rotation: readonly [number, number, number];
  readonly scale: number;
}

export async function importBodyAsset(
  name: string,
  buffer: ArrayBuffer,
  anthropometrics: AnthropometricSpec,
  transform?: BodyImportTransform
): Promise<BuiltBodyRig> {
  await MeshoptDecoder.ready;
  const loader = new GLTFLoader();
  attachStandardGltfDecoders(loader);
  loader.register((parser) => new VRMLoaderPlugin(parser));

  const gltf = await loader.parseAsync(buffer.slice(0), '');
  const vrm = gltf.userData?.vrm as VRM | undefined;
  const sceneRoot = (vrm?.scene ?? gltf.scene) as THREE.Group;
  const animations = gltf.animations;
  const isVrm0 = Boolean(vrm && vrm.meta?.metaVersion === '0');

  // Preserve native glTF meter dimensions (1.0x) unless user explicitly sets `scaleMultiplier`
  const userMul = anthropometrics.scaleMultiplier ?? 1.0;
  sceneRoot.updateMatrixWorld(true);
  const preBox = new THREE.Box3().setFromObject(sceneRoot);
  const rawSpanY = Math.max(preBox.max.y - preBox.min.y, 1e-4);
  // Auto-convert centimeter exports (> 25 units tall) into SI meters; otherwise keep 1.0x native meters
  const unitFix = rawSpanY > 25 ? 0.01 : 1.0;
  const scaleFactor = (transform?.scale ?? unitFix) * userMul;
  if (transform) {
    sceneRoot.quaternion.premultiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(...transform.rotation)));
  }

  bakeUniformScaleAndOrientation(sceneRoot, scaleFactor, isVrm0, animations);
  orientStaticCharacterForward(sceneRoot);

  sceneRoot.updateMatrixWorld(true);
  const groundedBox = new THREE.Box3().setFromObject(sceneRoot);
  if (Number.isFinite(groundedBox.min.y)) {
    sceneRoot.position.x -= (groundedBox.min.x + groundedBox.max.x) * 0.5;
    sceneRoot.position.y -= groundedBox.min.y;
    sceneRoot.position.z -= (groundedBox.min.z + groundedBox.max.z) * 0.5;
    sceneRoot.updateMatrixWorld(true);
  }

  const finalBox = new THREE.Box3().setFromObject(sceneRoot);
  const measuredHeightM = Number(Math.max(0.25, finalBox.max.y - finalBox.min.y).toFixed(4));
  const effectiveAnthro: AnthropometricSpec = {
    ...anthropometrics,
    heightM: measuredHeightM,
    scaleMultiplier: userMul,
  };

  let bones: Partial<Record<VrmHumanoidBoneName, THREE.Bone>> = {};
  const springBonesByName = new Map<string, THREE.Bone>();

  if (vrm?.humanoid) {
    for (const boneKey of VALID_VRM_BONE_SET) {
      const node = vrm.humanoid.getRawBoneNode(boneKey);
      if (node && (node as THREE.Bone).isBone) bones[boneKey] = node as THREE.Bone;
    }
  } else {
    sceneRoot.traverse((obj) => {
      if (!(obj as THREE.Bone).isBone) return;
      const clean = obj.name.replace(/^mixamorig:?/i, '');
      const mapped = MIXAMO_TO_VRM_BONE_MAP[clean] ?? MIXAMO_TO_VRM_BONE_MAP[obj.name] ?? (clean as VrmHumanoidBoneName);
      if (VALID_VRM_BONE_SET.has(mapped) && !bones[mapped]) bones[mapped] = obj as THREE.Bone;
    });
  }

  const expressionTargets: THREE.Mesh[] = [];
  let skinnedMesh: THREE.SkinnedMesh | null = null;
  let maxVerts = -1;
  let totalTriangles = 0;

  const forceNearestAlbedo = /kolmo/i.test(name);
  sceneRoot.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (mesh.material) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const mat of mats) {
        const std = mat as THREE.MeshStandardMaterial;
        if (std.map && (forceNearestAlbedo || std.map.magFilter === THREE.NearestFilter)) {
          std.map.magFilter = THREE.NearestFilter;
          std.map.minFilter = THREE.NearestFilter;
          std.map.generateMipmaps = false;
          std.map.needsUpdate = true;
        }
      }
    }
    if (mesh.geometry) {
      const tris = mesh.geometry.index
        ? Math.round(mesh.geometry.index.count / 3)
        : Math.round((mesh.geometry.getAttribute('position')?.count ?? 0) / 3);
      totalTriangles += tris;
    }
    if (mesh.morphTargetDictionary && Object.keys(mesh.morphTargetDictionary).length > 0) {
      expressionTargets.push(mesh);
    }
    if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) {
      const vc = mesh.geometry?.getAttribute('position')?.count ?? 0;
      if (vc > maxVerts) { maxVerts = vc; skinnedMesh = mesh as THREE.SkinnedMesh; }
    }
  });

  const m = computeBodyMetrics(effectiveAnthro);
  let skeleton: THREE.Skeleton;
  const rollConstraints: NodeRollConstraintSpec[] = [];

  if (!skinnedMesh) {
    const auto = autoRigStaticCharacterScene(sceneRoot, m);
    skinnedMesh = auto.skinnedMesh;
    skeleton = auto.skeleton;
    bones = auto.bones;
    rollConstraints.push(
      { targetBoneName: 'leftForearmRoll', sourceBoneName: 'leftHand', rollAxis: auto.rollAxis, weight: 0.5 },
      { targetBoneName: 'rightForearmRoll', sourceBoneName: 'rightHand', rollAxis: auto.rollAxis, weight: 0.5 }
    );
  } else {
    skeleton = (skinnedMesh as THREE.SkinnedMesh).skeleton ?? new THREE.Skeleton(Object.values(bones).filter((b): b is THREE.Bone => Boolean(b)));
  }

  const root = new THREE.Group();
  root.name = `ImportedBody_${name.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  root.add(sceneRoot);
  root.updateMatrixWorld(true);

  const ensureSocket = (
    id: BodySocketId,
    host: THREE.Object3D | undefined,
    localOff: [number, number, number]
  ): THREE.Object3D => {
    const existing = root.getObjectByName(id);
    if (existing) {
      existing.scale.set(1, 1, 1);
      existing.userData.socketId = id;
      return existing;
    }
    const sock = new THREE.Object3D();
    sock.name = id;
    sock.position.set(localOff[0], localOff[1], localOff[2]);
    sock.scale.set(1, 1, 1);
    sock.userData.socketId = id;
    (host ?? root).add(sock);
    return sock;
  };

  const h = effectiveAnthro.heightM;
  const backHost = bones.upperChest ?? bones.chest ?? bones.spine;
  const sockets: Record<BodySocketId, THREE.Object3D> = {
    Socket_Hand_R: ensureSocket('Socket_Hand_R', bones.rightHand, [-0.025 * h, -0.01 * h, 0.015 * h]),
    Socket_Hand_L: ensureSocket('Socket_Hand_L', bones.leftHand, [0.025 * h, -0.01 * h, 0.015 * h]),
    Socket_Head: ensureSocket('Socket_Head', bones.head, [0, 0.045 * h, 0.045 * h]),
    Socket_Back: ensureSocket('Socket_Back', backHost, [0, 0.012 * h, -0.08 * h]),
    Socket_Grip_R: ensureSocket('Socket_Grip_R', bones.rightHand, [-m.handLen * 0.45, -0.012 * h, 0.012 * h]),
    Socket_Grip_L: ensureSocket('Socket_Grip_L', bones.leftHand, [m.handLen * 0.45, -0.012 * h, 0.012 * h]),
    Socket_Holster_Hip: ensureSocket('Socket_Holster_Hip', bones.hips, [-(m.hipHalfWidth * 1.25), 0.015 * h, 0.02 * h]),
    Socket_Back_Sling: ensureSocket('Socket_Back_Sling', backHost, [0, 0.02 * h, -0.095 * h]),
  };

  const ragdollSpecs = buildRagdollSegmentSpecs(effectiveAnthro, m, effectiveAnthro.use2DofGimbals);
  const { ragdollRoot, ragdollNodes } = partitionSkinnedMeshToRagdoll(root, skinnedMesh, bones, ragdollSpecs, sockets);

  const springChains: SpringChainSpec[] = [];
  const springColliders: SpringColliderSpec[] = [
    { id: 'col_head', name: 'HeadSphere', boneName: bones.head?.name ?? 'head', shape: { kind: 'sphere', offset: [0, 0.055 * h, 0], radius: 0.065 * h } },
    { id: 'col_chest', name: 'ChestCapsule', boneName: bones.chest?.name ?? 'chest', shape: { kind: 'capsule', offset: [0, 0.01 * h, 0], tail: [0, 0.12 * h, 0], radius: 0.088 * h } },
    { id: 'col_hips', name: 'HipsSphere', boneName: bones.hips?.name ?? 'hips', shape: { kind: 'sphere', offset: [0, 0.01 * h, 0], radius: 0.08 * h } },
  ];
  if (vrm?.springBoneManager) {
    let cIdx = 0;
    for (const joint of vrm.springBoneManager.joints) {
      const b = joint.bone as THREE.Bone;
      springBonesByName.set(b.name, b);
      springChains.push({
        id: `vrm_spring_${cIdx++}`,
        name: b.name,
        colliderIds: ['col_head', 'col_chest', 'col_hips'],
        joints: [{
          boneName: b.name,
          hitRadius: joint.settings.hitRadius ?? 0.02,
          stiffness: joint.settings.stiffness ?? 1.0,
          dragForce: joint.settings.dragForce ?? 0.4,
          gravityPower: joint.settings.gravityPower ?? 0.5,
          gravityDir: [joint.settings.gravityDir.x, joint.settings.gravityDir.y, joint.settings.gravityDir.z],
        }],
      });
    }
  }

  const resolvedClips =
    animations.length > 0
      ? animations
      : (await retargetEcctrlAnimationLibrary(root, bones)) ?? generateEcctrlLocomotionClips(bones);

  return {
    label: name,
    anthropometrics: effectiveAnthro,
    root,
    skinnedMesh,
    skeleton,
    bones,
    springBonesByName,
    sockets,
    ragdollRoot,
    ragdollNodes: ragdollNodes as Map<RagdollSegmentId, THREE.Group>,
    ragdollSpecs,
    springChains,
    springColliders,
    rollConstraints,
    clips: resolvedClips,
    expressionTargets: expressionTargets.length > 0 ? expressionTargets : undefined,
    triangleCount: totalTriangles,
    setWireframe: (wire: boolean) => {
      root.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh || !mesh.material) return;
        const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const mat of list) (mat as THREE.MeshStandardMaterial).wireframe = wire;
      });
    },
    dispose: () => {
      disposeObjectTree(root);
      disposeObjectTree(ragdollRoot);
    },
  };
}
