import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRM, VRMLoaderPlugin } from '@pixiv/three-vrm';
import {
  cloneKhrBundle,
  disposeKhrBundle,
  ensureHeadlessFileReader,
  exportKhrGlb,
  loadKhrGlb,
  type KhrExportNodeSpec,
  type KhrImplicitShape,
} from 'station-khr3';
import {
  BODY_SOCKET_IDS,
  BuiltBodyRig,
  ExportValidationReport,
  RagdollSegmentId,
  RagdollSegmentSpec,
  VrmHumanoidBoneName,
} from '../types/bodySchema';
import { assertBakedUnitScale } from './anthropometrics';
import { disposeObjectTree } from './materials';
import { partitionSkinnedMeshToRagdoll } from './skinToRigidRagdoll';
import type { ParsedWearableAsset } from './wearableImporter';

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

const VRM_BONE_TO_RAGDOLL_SEG: Partial<Record<VrmHumanoidBoneName, RagdollSegmentId>> = {
  hips: 'Ragdoll_Pelvis',
  spine: 'Ragdoll_Torso',
  chest: 'Ragdoll_Torso',
  upperChest: 'Ragdoll_Torso',
  neck: 'Ragdoll_Head',
  head: 'Ragdoll_Head',
  leftShoulder: 'Ragdoll_UpperArm_L',
  leftUpperArm: 'Ragdoll_UpperArm_L',
  leftLowerArm: 'Ragdoll_Forearm_L',
  leftHand: 'Ragdoll_Forearm_L',
  rightShoulder: 'Ragdoll_UpperArm_R',
  rightUpperArm: 'Ragdoll_UpperArm_R',
  rightLowerArm: 'Ragdoll_Forearm_R',
  rightHand: 'Ragdoll_Forearm_R',
  leftUpperLeg: 'Ragdoll_Thigh_L',
  leftLowerLeg: 'Ragdoll_Shank_L',
  leftFoot: 'Ragdoll_Foot_L',
  rightUpperLeg: 'Ragdoll_Thigh_R',
  rightLowerLeg: 'Ragdoll_Shank_R',
  rightFoot: 'Ragdoll_Foot_R',
};

function patchGlbJson(
  glb: ArrayBuffer,
  mutator: (json: Record<string, unknown>) => void
): ArrayBuffer {
  const view = new DataView(glb);
  if (glb.byteLength < 20 || view.getUint32(0, true) !== GLB_MAGIC) {
    throw new Error('Invalid GLB header');
  }
  const jsonLen = view.getUint32(12, true);
  if (view.getUint32(16, true) !== CHUNK_JSON) {
    throw new Error('Missing JSON chunk');
  }
  const jsonText = new TextDecoder().decode(new Uint8Array(glb, 20, jsonLen));
  const json = JSON.parse(jsonText) as Record<string, unknown>;
  mutator(json);

  const encoded = new TextEncoder().encode(JSON.stringify(json));
  const paddedJsonLen = (encoded.byteLength + 3) & ~3;
  const jsonChunk = new Uint8Array(paddedJsonLen);
  jsonChunk.set(encoded);
  for (let i = encoded.byteLength; i < paddedJsonLen; i++) jsonChunk[i] = 0x20;

  const binOffset = 20 + jsonLen;
  let binPayload: Uint8Array | null = null;
  if (binOffset + 8 <= glb.byteLength && view.getUint32(binOffset + 4, true) === CHUNK_BIN) {
    const binLen = view.getUint32(binOffset, true);
    binPayload = new Uint8Array(glb, binOffset + 8, binLen);
  }

  const totalLen = 12 + 8 + paddedJsonLen + (binPayload ? 8 + binPayload.byteLength : 0);
  const out = new ArrayBuffer(totalLen);
  const outView = new DataView(out);
  const outBytes = new Uint8Array(out);

  outView.setUint32(0, GLB_MAGIC, true);
  outView.setUint32(4, 2, true);
  outView.setUint32(8, totalLen, true);
  outView.setUint32(12, paddedJsonLen, true);
  outView.setUint32(16, CHUNK_JSON, true);
  outBytes.set(jsonChunk, 20);

  if (binPayload) {
    const off = 20 + paddedJsonLen;
    outView.setUint32(off, binPayload.byteLength, true);
    outView.setUint32(off + 4, CHUNK_BIN, true);
    outBytes.set(binPayload, off + 8);
  }
  return out;
}

function toKhrImplicitShape(seg: RagdollSegmentSpec): KhrImplicitShape {
  const c = seg.collider;
  if (c.kind === 'box' && c.size) {
    return { type: 'box', size: [c.size[0], c.size[1], c.size[2]] };
  }
  if (c.kind === 'sphere') {
    return { type: 'sphere', radius: c.radius ?? 0.06 };
  }
  const rad = c.radius ?? 0.05;
  return {
    type: 'capsule',
    height: c.height ?? 0.16,
    radiusTop: rad,
    radiusBottom: rad,
  };
}

/**
 * Exports a `@khr3/core`-legal rigid 13-body (or 17-body with 2-DOF gimbals + tagged KHR wearables)
 * `KHR_physics_rigid_bodies` + `KHR_implicit_shapes` ragdoll `.glb` and round-trip validates it.
 */
export async function exportBodyRagdollGlb(
  rig: BuiltBodyRig,
  wearables: readonly ParsedWearableAsset[] = []
): Promise<{ buffer: ArrayBuffer; validation: ExportValidationReport }> {
  ensureHeadlessFileReader();
  const errors: string[] = [];
  const warnings: string[] = [];

  // Re-partition live root when wearables/garments are mounted so skin-bound gear is included cleanly
  const rebuilt = partitionSkinnedMeshToRagdoll(rig.root, rig.skinnedMesh, rig.bones, rig.ragdollSpecs, rig.sockets);
  const exportRoot = rebuilt.ragdollRoot;
  exportRoot.updateMatrixWorld(true);

  const scaleErrors = assertBakedUnitScale(exportRoot);
  errors.push(...scaleErrors);

  const specs: KhrExportNodeSpec[] = [];
  const totalMass = rig.anthropometrics.totalMassKg;
  const useGimbals = rig.anthropometrics.use2DofGimbals;
  const gimbalTargets = new Set(['Ragdoll_UpperArm_L', 'Ragdoll_UpperArm_R', 'Ragdoll_Thigh_L', 'Ragdoll_Thigh_R']);

  for (const seg of rig.ragdollSpecs) {
    const node = exportRoot.getObjectByName(seg.id);
    if (!node) {
      errors.push(`Missing ragdoll node "${seg.id}"`);
      continue;
    }

    const colNodeName = `${seg.id}_Col`;
    const colNode = new THREE.Object3D();
    colNode.name = colNodeName;
    colNode.position.set(seg.collider.offset[0], seg.collider.offset[1], seg.collider.offset[2]);
    node.add(colNode);

    let parentConnName: string | null = seg.parentId;
    if (useGimbals && seg.parentId && gimbalTargets.has(seg.id)) {
      const parentObj = node.parent;
      if (parentObj) {
        const gimbalName = `${seg.id}_Gimbal`;
        const gimbal = new THREE.Group();
        gimbal.name = gimbalName;
        gimbal.position.copy(node.position);
        node.position.set(0, 0, 0);
        parentObj.add(gimbal);
        gimbal.add(node);

        specs.push({
          nodeName: gimbalName,
          motion: { mass: 0.25 },
          collider: {
            shape: { type: 'sphere', radius: 0.035 },
            friction: 0.5,
            restitution: 0.05,
            collisionSystems: ['ragdoll_hub'],
            notCollideWithSystems: ['ragdoll_limb', 'ragdoll_hub'],
          },
          joint: {
            connectedNodeName: seg.parentId,
            kind: 'revolute',
            axis: [0, 0, 1],
            limits: [-1.1, 1.1],
            enableCollision: false,
          },
        });
        parentConnName = gimbalName;
      }
    }

    const bodySpec: KhrExportNodeSpec = {
      nodeName: seg.id,
      motion: {
        mass: Number((totalMass * seg.massFraction).toFixed(4)),
      },
      extras: {
        damageMultiplier: seg.damageMultiplier,
        vrmBone: seg.vrmBone,
        ...(seg.breakImpulseNs !== undefined
          ? { breakaway: { breakImpulseNs: seg.breakImpulseNs } }
          : {}),
      },
    };

    if (parentConnName) {
      bodySpec.joint = {
        connectedNodeName: parentConnName,
        kind: 'revolute',
        axis: seg.jointAxis,
        limits: seg.limitsRad,
        enableCollision: false,
      };
    }

    specs.push(bodySpec);
    specs.push({
      nodeName: colNodeName,
      collider: {
        shape: toKhrImplicitShape(seg),
        friction: 0.65,
        restitution: 0.08,
        collisionSystems: ['ragdoll_limb'],
        notCollideWithSystems: ['ragdoll_hub'],
      },
    });
  }

  // Attach KHR_physics_rigid_bodies & FX metadata for tagged wearables
  wearables.forEach((w, idx) => {
    const phys = w.tag.khrPhysics;
    const fx = w.tag.khrFx;
    if (phys.kind === 'none' && fx.kind === 'none') return;

    const hostSegId = VRM_BONE_TO_RAGDOLL_SEG[w.tag.targetBone] ?? 'Ragdoll_Torso';
    const hostNode = exportRoot.getObjectByName(hostSegId);
    if (!hostNode) return;

    const wNodeName = `Wearable_KHR_${idx}_${w.name.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
    const wNode = new THREE.Group();
    wNode.name = wNodeName;
    wNode.position.set(...w.tag.offset);
    hostNode.add(wNode);

    const wExtras: Record<string, unknown> = {
      wearableId: w.id,
      bindingMode: w.tag.bindingMode,
      ...(fx.kind !== 'none'
        ? {
            khrFx: {
              schema: '@khr3/body.fx.v1',
              kind: fx.kind,
              localOrigin: fx.localOrigin,
              rate: fx.rate,
            },
          }
        : {}),
    };

    if (phys.kind === 'armor-collider') {
      specs.push({
        nodeName: wNodeName,
        collider: {
          shape: { type: 'box', size: [0.16, 0.16, 0.12] },
          friction: 0.7,
          restitution: 0.05,
          collisionSystems: ['ragdoll_limb'],
          notCollideWithSystems: ['ragdoll_hub'],
        },
        extras: wExtras,
      });
    } else if (phys.kind === 'holster-snap' || phys.kind === 'hinge-open-close') {
      const colSubName = `${wNodeName}_Col`;
      const colSub = new THREE.Object3D();
      colSub.name = colSubName;
      wNode.add(colSub);

      specs.push({
        nodeName: wNodeName,
        motion: { mass: Math.max(0.05, phys.massKg) },
        joint:
          phys.kind === 'holster-snap'
            ? {
                connectedNodeName: hostSegId,
                kind: 'fixed',
                enableCollision: false,
              }
            : {
                connectedNodeName: hostSegId,
                kind: 'revolute',
                axis: phys.hingeAxis ?? [1, 0, 0],
                limits: [
                  THREE.MathUtils.degToRad(phys.hingeLimitsDeg?.[0] ?? -15),
                  THREE.MathUtils.degToRad(phys.hingeLimitsDeg?.[1] ?? 65),
                ],
                enableCollision: false,
              },
        extras: {
          ...wExtras,
          ...(phys.kind === 'holster-snap'
            ? { breakaway: { breakImpulseNs: Math.max(10, (phys.snapStiffness ?? 1200) * 0.05) } }
            : {}),
        },
      });
      specs.push({
        nodeName: colSubName,
        collider: {
          shape: { type: 'box', size: [0.08, 0.08, 0.06] },
          friction: 0.5,
          restitution: 0.1,
          collisionSystems: ['ragdoll_gear'],
          notCollideWithSystems: ['ragdoll_limb', 'ragdoll_hub'],
        },
      });
    } else if (fx.kind !== 'none') {
      specs.push({
        nodeName: wNodeName,
        extras: wExtras,
      });
    }
  });

  for (const sid of BODY_SOCKET_IDS) {
    if (exportRoot.getObjectByName(sid)) {
      specs.push({ nodeName: sid, extras: { socketId: sid } });
    }
  }

  let buffer: ArrayBuffer;
  try {
    buffer = await exportKhrGlb(exportRoot, specs, {
      generator: 'threejs-khr-body',
      label: rig.label,
      heightM: rig.anthropometrics.heightM,
      totalMassKg: totalMass,
    });
  } finally {
    disposeObjectTree(exportRoot);
  }

  let bodyCount = 0;
  let jointCount = 0;
  try {
    const bundle = await loadKhrGlb(buffer.slice(0));
    bodyCount = bundle.bodies.length;
    jointCount = bundle.bodies.filter((b) => b.joint !== null).length;
    const cloned = cloneKhrBundle(bundle);
    for (const sid of BODY_SOCKET_IDS) {
      if (!bundle.sockets[sid]) {
        warnings.push(`Socket "${sid}" not present in exported ragdoll bundle`);
      }
    }
    disposeKhrBundle(cloned);
    disposeKhrBundle(bundle);
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }

  return {
    buffer,
    validation: {
      format: 'khr-ragdoll-glb',
      valid: errors.length === 0,
      byteSize: buffer.byteLength,
      bodyCount,
      jointCount,
      springChainCount: 0,
      clipCount: 0,
      errors,
      warnings,
    },
  };
}

/**
 * Exports a VRM 1.0 `.vrm` / `.glb` Actor preserving equipped wearables, PBR materials,
 * `VRMC_vrm`, `VRMC_springBone`, `VRMC_node_constraint`, sockets, and 7 Ecctrl locomotion clips.
 */
export async function exportBodyVrmGlb(
  rig: BuiltBodyRig
): Promise<{ buffer: ArrayBuffer; validation: ExportValidationReport }> {
  ensureHeadlessFileReader();
  const errors: string[] = [];
  const warnings: string[] = [];

  rig.root.updateMatrixWorld(true);
  const scaleErrors = assertBakedUnitScale(rig.root);
  errors.push(...scaleErrors);

  const matSwaps: Array<{
    mat: THREE.MeshStandardMaterial;
    map: THREE.Texture | null;
    normalMap: THREE.Texture | null;
    rough: THREE.Texture | null;
    metal: THREE.Texture | null;
  }> = [];
  if (typeof document === 'undefined') {
    rig.root.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (!m.isMesh || !m.material) return;
      const list = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of list) {
        if (
          mat instanceof THREE.MeshStandardMaterial &&
          (mat.map || mat.normalMap || mat.roughnessMap || mat.metalnessMap)
        ) {
          matSwaps.push({
            mat,
            map: mat.map,
            normalMap: mat.normalMap,
            rough: mat.roughnessMap,
            metal: mat.metalnessMap,
          });
          mat.map = null;
          mat.normalMap = null;
          mat.roughnessMap = null;
          mat.metalnessMap = null;
        }
      }
    });
  }

  const exporter = new GLTFExporter();
  let rawBuf: ArrayBuffer;
  try {
    const res = await exporter.parseAsync(rig.root, {
      binary: true,
      trs: true,
      onlyVisible: true,
      animations: rig.clips,
    });
    if (!(res instanceof ArrayBuffer)) {
      throw new Error('GLTFExporter did not return binary ArrayBuffer');
    }
    rawBuf = res;
  } finally {
    for (const s of matSwaps) {
      s.mat.map = s.map;
      s.mat.normalMap = s.normalMap;
      s.mat.roughnessMap = s.rough;
      s.mat.metalnessMap = s.metal;
    }
  }

  const patched = patchGlbJson(rawBuf, (gltf) => {
    const nodes = (gltf.nodes as Array<Record<string, unknown>>) ?? [];
    const nodeIdxByName = new Map<string, number>();
    nodes.forEach((n, idx) => {
      if (typeof n.name === 'string') nodeIdxByName.set(n.name, idx);
    });

    const extensionsUsed = new Set<string>((gltf.extensionsUsed as string[]) ?? []);
    const rootExt = ((gltf.extensions as Record<string, unknown>) ?? {});

    const humanBones: Record<string, { node: number }> = {};
    for (const [vrmKey, boneObj] of Object.entries(rig.bones) as Array<[VrmHumanoidBoneName, THREE.Bone]>) {
      if (!boneObj) continue;
      const idx = nodeIdxByName.get(boneObj.name);
      if (idx !== undefined) {
        humanBones[vrmKey] = { node: idx };
      }
    }

    const expressionPresets: Record<string, unknown> = {};
    if (rig.expressionTargets && rig.expressionTargets.length > 0) {
      const bindSingle = (morphName: string) => {
        const out: Array<{ node: number; index: number; weight: number }> = [];
        for (const targetMesh of rig.expressionTargets!) {
          const meshNodeIdx = nodeIdxByName.get(targetMesh.name);
          const dict = targetMesh.morphTargetDictionary;
          if (meshNodeIdx !== undefined && dict && dict[morphName] !== undefined) {
            out.push({ node: meshNodeIdx, index: dict[morphName], weight: 1.0 });
          }
        }
        return out;
      };
      const bindPair = (mA: string, mB: string) => [...bindSingle(mA), ...bindSingle(mB)];
      const addPreset = (vrmPreset: string, binds: Array<{ node: number; index: number; weight: number }>) => {
        if (binds.length > 0) {
          expressionPresets[vrmPreset] = {
            morphTargetBinds: binds,
            isBinary: false,
            overrideBlink: 'none',
            overrideLookAt: 'none',
            overrideMouth: 'none',
          };
        }
      };
      addPreset('blinkLeft', bindSingle('eyeBlink_L'));
      addPreset('blinkRight', bindSingle('eyeBlink_R'));
      addPreset('blink', bindPair('eyeBlink_L', 'eyeBlink_R'));
      addPreset('aa', bindSingle('jawOpen'));
      addPreset('happy', bindPair('mouthSmile_L', 'mouthSmile_R'));
      addPreset('sad', bindPair('mouthFrown_L', 'mouthFrown_R'));
      addPreset('angry', bindPair('browDown_L', 'browDown_R'));
      addPreset('surprised', bindPair('eyeWide_L', 'eyeWide_R'));
    }

    extensionsUsed.add('VRMC_vrm');
    rootExt.VRMC_vrm = {
      specVersion: '1.0',
      meta: {
        name: rig.label,
        version: '1.0.0',
        authors: ['KHR Body Workbench'],
        licenseUrl: 'https://vrm.dev/licenses/1.0/',
        avatarPermission: 'everyone',
        commercialUsage: 'personalProfit',
        creditNotation: 'unnecessary',
        allowRedistribution: true,
        modification: 'allowModificationRedistribution',
      },
      humanoid: { humanBones },
      firstPerson: {},
      ...(humanBones.leftEye && humanBones.rightEye
        ? {
            lookAt: {
              type: 'bone',
              offsetFromHeadBone: [0, 0.1, 0.06],
              rangeMapHorizontalInner: { inputMaxValue: 90, outputScale: 10 },
              rangeMapHorizontalOuter: { inputMaxValue: 90, outputScale: 10 },
              rangeMapVerticalDown: { inputMaxValue: 90, outputScale: 10 },
              rangeMapVerticalUp: { inputMaxValue: 90, outputScale: 10 },
            },
          }
        : {}),
      ...(Object.keys(expressionPresets).length > 0
        ? { expressions: { preset: expressionPresets } }
        : {}),
    };

    if (rig.springChains.length > 0) {
      const collidersJson: Array<Record<string, unknown>> = [];
      const colIdxById = new Map<string, number>();
      for (const col of rig.springColliders) {
        const nIdx = nodeIdxByName.get(col.boneName);
        if (nIdx === undefined) continue;
        colIdxById.set(col.id, collidersJson.length);
        collidersJson.push({
          node: nIdx,
          shape:
            col.shape.kind === 'sphere'
              ? { sphere: { offset: col.shape.offset, radius: col.shape.radius } }
              : { capsule: { offset: col.shape.offset, tail: col.shape.tail, radius: col.shape.radius } },
        });
      }

      const colliderGroupsJson: Array<Record<string, unknown>> = [];
      const springsJson: Array<Record<string, unknown>> = [];

      for (const chain of rig.springChains) {
        const groupCols = chain.colliderIds
          .map((cid) => colIdxById.get(cid))
          .filter((i): i is number => i !== undefined);

        let groupIdx: number | null = null;
        if (groupCols.length > 0) {
          groupIdx = colliderGroupsJson.length;
          colliderGroupsJson.push({ name: `${chain.name}_Colliders`, colliders: groupCols });
        }

        const jointsJson = chain.joints
          .map((j) => {
            const nIdx = nodeIdxByName.get(j.boneName);
            if (nIdx === undefined) return null;
            return {
              node: nIdx,
              hitRadius: j.hitRadius,
              stiffness: j.stiffness,
              dragForce: j.dragForce,
              gravityPower: j.gravityPower,
              gravityDir: j.gravityDir,
            };
          })
          .filter((x): x is NonNullable<typeof x> => x !== null);

        if (jointsJson.length >= 2) {
          const centerIdx = chain.centerBoneName ? nodeIdxByName.get(chain.centerBoneName) : undefined;
          springsJson.push({
            name: chain.name,
            joints: jointsJson,
            ...(groupIdx !== null ? { colliderGroups: [groupIdx] } : {}),
            ...(centerIdx !== undefined ? { center: centerIdx } : {}),
          });
        }
      }

      if (springsJson.length > 0) {
        extensionsUsed.add('VRMC_springBone');
        rootExt.VRMC_springBone = {
          specVersion: '1.0',
          colliders: collidersJson,
          colliderGroups: colliderGroupsJson,
          springs: springsJson,
        };
      }
    }

    let addedConstraint = false;
    for (const rc of rig.rollConstraints) {
      const targetIdx = nodeIdxByName.get(rc.targetBoneName);
      const sourceIdx = nodeIdxByName.get(rc.sourceBoneName);
      if (targetIdx === undefined || sourceIdx === undefined) continue;
      const targetNode = nodes[targetIdx];
      const nExt = ((targetNode.extensions as Record<string, unknown>) ?? {});
      nExt.VRMC_node_constraint = {
        specVersion: '1.0',
        constraint: {
          roll: {
            source: sourceIdx,
            rollAxis: rc.rollAxis,
            weight: rc.weight,
          },
        },
      };
      targetNode.extensions = nExt;
      addedConstraint = true;
    }
    if (addedConstraint) extensionsUsed.add('VRMC_node_constraint');

    for (const sid of BODY_SOCKET_IDS) {
      const idx = nodeIdxByName.get(sid);
      if (idx !== undefined) {
        const extras = ((nodes[idx].extras as Record<string, unknown>) ?? {});
        extras.socketId = sid;
        nodes[idx].extras = extras;
      }
    }

    gltf.extensions = rootExt;
    gltf.extensionsUsed = Array.from(extensionsUsed);
  });

  let springChainCount = 0;
  let clipCount = 0;
  try {
    const loader = new GLTFLoader();
    loader.register((parser) => new VRMLoaderPlugin(parser));
    const parsed = await loader.parseAsync(patched.slice(0), '');
    const vrm = parsed.userData?.vrm as VRM | undefined;
    if (!vrm) {
      errors.push('VRMLoaderPlugin did not produce a VRM instance');
    } else {
      if (!vrm.humanoid) errors.push('Exported VRM missing humanoid');
      springChainCount = vrm.springBoneManager?.joints.size ?? 0;
    }
    clipCount = parsed.animations.length;
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }

  return {
    buffer: patched,
    validation: {
      format: 'vrm-1.0-actor',
      valid: errors.length === 0,
      byteSize: patched.byteLength,
      bodyCount: 0,
      jointCount: 0,
      springChainCount,
      clipCount,
      errors,
      warnings,
    },
  };
}

export function triggerBinaryDownload(buffer: ArrayBuffer, filename: string, mime = 'model/gltf-binary'): void {
  const blob = new Blob([buffer], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}
