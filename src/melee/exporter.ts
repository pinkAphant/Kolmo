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
  computePolyhedralMassProperties,
  computeSignedGeometryVolume,
  type PolyhedralMassResult,
} from '../cad/index.ts';
import { buildMeleeWeapon } from './buildMeleeWeapon.ts';
import { MELEE_PRESETS, defaultHandGripsForPreset } from './presets.ts';
import type { Handedness, HandGrip, KolmoParams, MeleeManifest, SourceMode } from './types.ts';

export { computeSignedGeometryVolume, type PolyhedralMassResult };

const ID_QUAT: [number, number, number, number] = [0, 0, 0, 1];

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
 * complete with polyhedral mass/CoM/principal inertia and `Socket_Hand_R` + 10 `IK_*` finger sockets.
 */
export function compileMeleeBundle(presetIdOrParams?: string | Partial<KolmoParams>): KhrAssetBundle {
  const basePreset =
    typeof presetIdOrParams === 'string'
      ? (MELEE_PRESETS.find((p) => p.id === presetIdOrParams || p.params.kind === presetIdOrParams) ?? MELEE_PRESETS[0]!)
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

  const box = new THREE.Box3().setFromObject(scene);
  const size = new THREE.Vector3(0.08, 0.4, 0.08);
  const center = new THREE.Vector3(0, 0.2, 0);
  if (!box.isEmpty()) {
    box.getSize(size);
    box.getCenter(center);
  }

  const polyMass = computeMeleeMassProperties(scene);
  const mass = Math.max(0.05, Number(polyMass.massKg.toFixed(4)));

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
    mass,
    centerOfMass: polyMass.centerOfMass,
    inertiaDiagonal: polyMass.inertiaDiagonal,
    inertiaOrientation: polyMass.inertiaOrientation,
    linearVelocity: [0, 0, 0],
    angularVelocity: [0, 0, 0],
    gravityFactor: 1,
    localPosition: [0, 0, 0],
    localQuaternion: ID_QUAT,
    colliders: [
      {
        shape: {
          type: 'box',
          size: [
            Math.max(0.02, Number(size.x.toFixed(4))),
            Math.max(0.05, Number(size.y.toFixed(4))),
            Math.max(0.02, Number(size.z.toFixed(4))),
          ],
        },
        localPosition: [center.x, center.y, center.z],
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
    centerOfMass: polyMass.centerOfMass,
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

export function computeMeleeMassProperties(root: THREE.Object3D): PolyhedralMassResult {
  return computePolyhedralMassProperties(root, inferMeleeMaterialDensity);
}

/**
 * Exports a built melee weapon group to a binary `.glb` carrying `KHR_physics_rigid_bodies`
 * + `KHR_implicit_shapes` and canonical `Socket_*` / `IK_*` hand sockets.
 * Temporarily strips internal `_cadBary` / `_cadEdge` shader attributes during glTF serialization.
 */
export async function exportMeleeKhrGlb(
  root: THREE.Object3D,
  params: KolmoParams,
  manifest?: MeleeManifest,
): Promise<ArrayBuffer> {
  ensureHeadlessFileReader();
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const size = new THREE.Vector3(0.08, 0.4, 0.08);
  const center = new THREE.Vector3(0, 0.2, 0);
  if (!box.isEmpty()) {
    box.getSize(size);
    box.getCenter(center);
  }
  const nodeName = root.name || `KHR_Melee_${params.kind}`;
  if (!root.name) root.name = nodeName;
  const polyMass = computeMeleeMassProperties(root);
  const spec: KhrExportNodeSpec = {
    nodeName,
    motion: {
      isKinematic: false,
      mass: Math.max(0.05, Number(polyMass.massKg.toFixed(4))),
      centerOfMass: polyMass.centerOfMass,
      inertiaDiagonal: polyMass.inertiaDiagonal,
      inertiaOrientation: polyMass.inertiaOrientation,
    },
    collider: {
      shape: {
        type: 'box',
        size: [
          Math.max(0.02, Number(size.x.toFixed(4))),
          Math.max(0.05, Number(size.y.toFixed(4))),
          Math.max(0.02, Number(size.z.toFixed(4))),
        ],
      },
      friction: 0.65,
      restitution: 0.15,
    },
    extras: {
      weaponRole: 'melee_root',
      ...(manifest ? { khrMelee: manifest } : {}),
    },
  };

  // Detach internal CAD shader attributes during GLB serialization, then restore cleanly
  const detached: Array<{
    geo: THREE.BufferGeometry;
    bary?: THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
    edge?: THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
  }> = [];
  const seen = new Set<THREE.BufferGeometry>();
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.geometry || seen.has(obj.geometry)) return;
    seen.add(obj.geometry);
    const bary = obj.geometry.getAttribute('_cadBary');
    const edge = obj.geometry.getAttribute('_cadEdge');
    if (bary || edge) {
      detached.push({ geo: obj.geometry, bary, edge });
      if (bary) obj.geometry.deleteAttribute('_cadBary');
      if (edge) obj.geometry.deleteAttribute('_cadEdge');
    }
  });

  try {
    return await exportKhrGlb(root, [spec], manifest ? { khrMelee: manifest } : undefined);
  } finally {
    for (const item of detached) {
      if (item.bary) item.geo.setAttribute('_cadBary', item.bary);
      if (item.edge) item.geo.setAttribute('_cadEdge', item.edge);
    }
  }
}
