import * as THREE from 'three';
import {
  assertSceneIdentityWorldScale,
  collectNodeSockets,
  ensureHeadlessFileReader,
  exportKhrGlb,
  type KhrAssetBundle,
  type KhrBodySpec,
  type KhrExportNodeSpec,
  type KhrSocketPose,
} from '@khr3/core';
import {
  bakeFlatNormalsForExport,
  computeSignedGeometryVolume,
} from '../cad/index.ts';
import { buildMeleeWeapon } from './buildMeleeWeapon.ts';
import { MELEE_PRESETS, defaultHandGripsForPreset } from './presets.ts';
import type { Handedness, HandGrip, KolmoParams, MeleeManifest, SourceMode } from './types.ts';

export { computeSignedGeometryVolume };

export interface MeleeMassSummary {
  readonly volumeM3: number;
  readonly massKg: number;
  readonly meshVolumes: readonly { name: string; signedVolumeM3: number; densityKgM3: number }[];
}

const ID_QUAT: [number, number, number, number] = [0, 0, 0, 1];
const _invRoot = new THREE.Matrix4();
const _relMat = new THREE.Matrix4();
const _tmpPt = new THREE.Vector3();

function computeLocalBounds(root: THREE.Object3D): {
  size: [number, number, number];
  center: [number, number, number];
} {
  root.updateMatrixWorld(true);
  _invRoot.copy(root.matrixWorld).invert();
  const box = new THREE.Box3();
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
    let cur: THREE.Object3D | null = obj;
    while (cur && cur !== root) {
      if (!cur.visible) return;
      cur = cur.parent;
    }
    const pos = obj.geometry.getAttribute('position');
    if (!pos || pos.count === 0) return;
    _relMat.multiplyMatrices(_invRoot, obj.matrixWorld);
    for (let i = 0; i < pos.count; i++) {
      box.expandByPoint(_tmpPt.fromBufferAttribute(pos, i).applyMatrix4(_relMat));
    }
  });
  if (box.isEmpty()) {
    return { size: [0.08, 0.4, 0.08], center: [0, 0.2, 0] };
  }
  const s = box.getSize(new THREE.Vector3());
  const c = box.getCenter(new THREE.Vector3());
  return {
    size: [
      Math.max(0.02, Number(s.x.toFixed(4))),
      Math.max(0.05, Number(s.y.toFixed(4))),
      Math.max(0.02, Number(s.z.toFixed(4))),
    ],
    center: [Number(c.x.toFixed(4)), Number(c.y.toFixed(4)), Number(c.z.toFixed(4))],
  };
}

export interface CreateMeleeManifestOptions {
  name: string;
  handedness: Handedness;
  primaryHand: HandGrip;
  offHand: HandGrip | null;
  sourceMode?: SourceMode;
  params?: KolmoParams;
  importedName?: string;
}

/** Creates a schema-valid `khr-melee/v1` manifest describing grip sockets, handedness, and source parameters. */
export function createMeleeManifest(options: CreateMeleeManifestOptions): MeleeManifest {
  const sourceMode = options.sourceMode ?? 'kolmo';
  return {
    schema: 'khr-melee/v1',
    name: options.name,
    convention: { origin: 'primary_palm', tip: '+Y', handle: '-Y', edge: '+Z', flats: '+-X' },
    handedness: options.handedness,
    primaryHand: options.primaryHand,
    offHand: options.handedness === '2H' ? options.offHand : null,
    source:
      sourceMode === 'kolmo'
        ? { mode: 'kolmo', parameters: options.params }
        : { mode: 'glb', importedName: options.importedName ?? 'imported' },
    physicsPreview: options.params?.kind === 'chainsaw' ? 'rapier-velocity-servo-jointed-chain' : undefined,
  };
}

/**
 * Synchronously compiles a `[1, 1, 1]` SI `KhrAssetBundle` melee weapon from a preset id or `KolmoParams` overrides,
 * delegating CoM & principal inertia natively to Rapier WASM from its mass and centered AABB collider,
 * with `Socket_Hand_R` + 10 `IK_*` finger sockets.
 */
export function compileMeleeBundle(presetIdOrParams?: string | Partial<KolmoParams>): KhrAssetBundle {
  const basePreset =
    typeof presetIdOrParams === 'string'
      ? (MELEE_PRESETS.find((p) => p.id === presetIdOrParams || p.params.kind === presetIdOrParams) ?? MELEE_PRESETS[0]!)
      : typeof presetIdOrParams === 'object' && presetIdOrParams !== null && presetIdOrParams.kind
        ? (MELEE_PRESETS.find((p) => p.params.kind === presetIdOrParams.kind) ?? MELEE_PRESETS[0]!)
        : MELEE_PRESETS[0]!;
  const params: KolmoParams =
    typeof presetIdOrParams === 'object' && presetIdOrParams !== null
      ? { ...basePreset.params, ...presetIdOrParams }
      : { ...basePreset.params };

  const { primaryHand: primary, offHand: off } = defaultHandGripsForPreset(params);
  const scene = buildMeleeWeapon(params, primary, off);
  scene.name = `Kolmo_Melee_${params.kind}`;
  scene.updateMatrixWorld(true);
  assertSceneIdentityWorldScale(scene);

  const { size, center } = computeLocalBounds(scene);
  const massSummary = computeMeleeMassProperties(scene);
  const mass = Math.max(0.05, Number(massSummary.massKg.toFixed(4)));

  const sockets: Record<string, [number, number, number]> = {};
  const socketPoses: Record<string, KhrSocketPose> = {};
  scene.traverse((obj) => {
    collectNodeSockets(obj, obj.name, (obj.userData ?? {}) as Record<string, unknown>, sockets, undefined, socketPoses, scene.name);
  });
  const handPos: [number, number, number] = sockets.Socket_Hand_R ?? primary.palm;
  if (!sockets.Socket_Hand_R) sockets.Socket_Hand_R = handPos;
  if (!socketPoses.Socket_Hand_R) {
    socketPoses.Socket_Hand_R = {
      name: 'Socket_Hand_R',
      position: handPos,
      quaternion: ID_QUAT,
      parentPartName: scene.name,
    };
  }
  if (!sockets.grip_primary) sockets.grip_primary = handPos;
  if (!socketPoses.grip_primary) {
    socketPoses.grip_primary = {
      name: 'grip_primary',
      position: handPos,
      quaternion: ID_QUAT,
      parentPartName: scene.name,
    };
  }

  const body: KhrBodySpec = {
    nodeName: scene.name,
    object: scene,
    isKinematic: false,
    hasExplicitMotion: true,
    hasExplicitCom: false,
    hasExplicitInertia: false,
    hasExplicitInertiaOrientation: false,
    mass,
    centerOfMass: [0, 0, 0],
    inertiaDiagonal: [0, 0, 0],
    inertiaOrientation: ID_QUAT,
    linearVelocity: [0, 0, 0],
    angularVelocity: [0, 0, 0],
    gravityFactor: 1,
    localPosition: [0, 0, 0],
    localQuaternion: ID_QUAT,
    colliders: [
      {
        shape: {
          type: 'box',
          size,
        },
        localPosition: center,
        localQuaternion: ID_QUAT,
        friction: 0.65,
        restitution: 0.15,
      },
    ],
    joint: null,
    role: 'melee_root',
  };

  return {
    scene,
    bodies: [body],
    wheels: [],
    propellers: [],
    sockets,
    socketPoses,
    totalDynamicMass: mass,
    centerOfMass: center,
  };
}

export function inferMeleeMaterialDensity(mesh: THREE.Mesh): number {
  const name = mesh.name.toLowerCase();
  if (name.includes('saber_core') || name.includes('saber_glow')) return 0;
  if (name.includes('grip') || name.includes('cane') || name.includes('handle') || name.includes('recoil')) {
    return 680; // hardwood / polymer wrap
  }
  if (name.includes('chainsaw_engine')) {
    return 1850; // hollow magnesium/aluminum engine housing
  }
  return 7850; // 4140 steel
}

/**
 * Integrates total closed solid volume and mass from visible meshes using exact signed geometry volume
 * and material density. Rapier WASM natively computes CoM and principal inertia from the colliders + mass.
 */
export function computeMeleeMassProperties(root: THREE.Object3D): MeleeMassSummary {
  root.updateMatrixWorld(true);
  _invRoot.copy(root.matrixWorld).invert();
  const meshVolumes: { name: string; signedVolumeM3: number; densityKgM3: number }[] = [];
  let volumeM3 = 0;
  let totalMass = 0;

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
    let cur: THREE.Object3D | null = obj;
    while (cur && cur !== root) {
      if (!cur.visible) return;
      cur = cur.parent;
    }
    _relMat.multiplyMatrices(_invRoot, obj.matrixWorld);
    const scaleDet = _relMat.determinant();
    const signedVol = computeSignedGeometryVolume(obj.geometry) * scaleDet;
    const density = inferMeleeMaterialDensity(obj);
    meshVolumes.push({ name: obj.name || 'UnnamedMesh', signedVolumeM3: signedVol, densityKgM3: density });
    if (density > 0 && signedVol > 0) {
      volumeM3 += signedVol;
      totalMass += signedVol * density;
    }
  });

  return {
    volumeM3,
    massKg: totalMass > 1e-9 ? Number(totalMass.toFixed(4)) : 0.5,
    meshVolumes,
  };
}

/**
 * Exports a built melee weapon group to a binary `.glb` carrying `KHR_physics_rigid_bodies`
 * + `KHR_implicit_shapes` and canonical `Socket_*` / `IK_*` hand sockets.
 * Mounts the centered AABB collider on a temporary child node, sanitizes geometries/materials
 * via `src/cad/export.ts`, and restores the live scene cleanly in `finally`.
 */
export async function exportMeleeKhrGlb(
  root: THREE.Object3D,
  params: KolmoParams,
  manifest?: MeleeManifest,
): Promise<ArrayBuffer> {
  ensureHeadlessFileReader();
  root.updateMatrixWorld(true);
  const { size, center } = computeLocalBounds(root);
  const nodeName = root.name || `KHR_Melee_${params.kind}`;
  if (!root.name) root.name = nodeName;
  const massSummary = computeMeleeMassProperties(root);
  const mass = Math.max(0.05, Number(massSummary.massKg.toFixed(4)));

  let colNodeName = `${nodeName}_Col`;
  let suffix = 2;
  while (root.getObjectByName(colNodeName)) {
    colNodeName = `${nodeName}_Col_${suffix++}`;
  }

  const colNode = new THREE.Object3D();
  colNode.name = colNodeName;
  colNode.position.set(center[0], center[1], center[2]);
  root.add(colNode);

  const specs: KhrExportNodeSpec[] = [
    {
      nodeName,
      motion: {
        isKinematic: false,
        mass,
      },
      extras: {
        weaponRole: 'melee_root',
        ...(manifest ? { khrMelee: manifest } : {}),
      },
    },
    {
      nodeName: colNodeName,
      collider: {
        shape: {
          type: 'box',
          size,
        },
        friction: 0.65,
        restitution: 0.15,
      },
    },
  ];

  // Snapshot live meshes so bakeFlatNormalsForExport never permanently mutates the caller's scene
  const savedMeshes: Array<{
    mesh: THREE.Mesh;
    geometry: THREE.BufferGeometry;
    material: THREE.Material | THREE.Material[];
  }> = [];
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.geometry) {
      savedMeshes.push({ mesh: obj, geometry: obj.geometry, material: obj.material });
    }
  });

  const baked = bakeFlatNormalsForExport(root, {
    sanitizeMaterials: true,
    stripProceduralTextures: true,
  });

  try {
    return await exportKhrGlb(root, specs, manifest ? { khrMelee: manifest } : undefined);
  } finally {
    root.remove(colNode);
    for (const saved of savedMeshes) {
      saved.mesh.geometry = saved.geometry;
      saved.mesh.material = saved.material;
    }
    for (const geo of baked.geometries) geo.dispose();
    for (const mat of baked.materials) mat.dispose();
  }
}
