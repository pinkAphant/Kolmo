import { loadKhrGlb, type KhrAssetBundle } from "@khr3/core";
import type * as THREE from "three";
import {
  DEFAULT_LOADOUT,
  DEFAULT_TUNING,
  WEAPON_ARCHETYPES,
} from "./armory/engine/weaponSpecs.js";
import {
  buildAmmoLodsGlbBuffer,
  buildTaggedExternalKhrGlbBuffer,
  buildWeaponKhrGlbBuffer,
  exportAmmoLodsGlb,
  exportCustomCadGlb,
  exportTaggedExternalGlb,
  exportWeaponKhrGlb,
  patchGlbJsonChunk,
  validateGlbBinary,
  type GlbValidationOptions,
} from "./armory/engine/glbPhysicsExporter.js";
import {
  createAmmoBillboardResources,
  createArmoryMaterials,
  disposeObject3DResources,
  disposeTrimSheetBundle,
  getTrimSheetBundle,
  type ArmoryMaterials,
  type TrimSheetAtlasBundle,
} from "./armory/engine/materials.js";
import {
  buildAmmoLodChain,
  buildWeaponRig,
  countObjectTriangles,
  enumerateImportedSegments,
  inferImportedRoleFromName,
  type BuiltWeaponRig,
  type EnumeratedImportedSegment,
  type ExplodableAssemblyPart,
} from "./armory/engine/proceduralGeometry.js";
import type {
  CustomCadPartSpec,
  ExportForwardAxis,
  GlbValidationReport,
  IkAnchorId,
  ModularLoadout,
  PartOffsetsMap,
  PhysicsTuning,
  WeaponArchetypeConfig,
  WeaponArchetypeId,
} from "./armory/types/physicsSchema.js";

export * from "./index.js";
export {
  buildWeaponRig,
  buildAmmoLodChain,
  countObjectTriangles,
  enumerateImportedSegments,
  inferImportedRoleFromName,
  createArmoryMaterials,
  createAmmoBillboardResources,
  disposeObject3DResources,
  disposeTrimSheetBundle,
  getTrimSheetBundle,
  buildWeaponKhrGlbBuffer,
  exportWeaponKhrGlb,
  exportCustomCadGlb,
  buildAmmoLodsGlbBuffer,
  exportAmmoLodsGlb,
  buildTaggedExternalKhrGlbBuffer,
  exportTaggedExternalGlb,
  patchGlbJsonChunk,
  validateGlbBinary,
  type ArmoryMaterials,
  type TrimSheetAtlasBundle,
  type BuiltWeaponRig,
  type EnumeratedImportedSegment,
  type ExplodableAssemblyPart,
  type GlbValidationOptions,
};
export {
  verifyWeaponRigContacts,
  verifyAllArchetypeAssemblies,
  findCoplanarZFightingOverlaps,
  type ContactAuditEntry,
  type CoplanarOverlapEntry,
  type RigAssemblyAuditReport,
} from "./armory/engine/assemblyVerifier.js";
export {
  buildSegmentedUploadedScene,
  buildAutoRiggedTags,
  splitGeometryIntoConnectedIslands,
  partitionFusedGeometryAnatomically,
  inferSpatialImportedRole,
  type SegmentedImportedScene,
} from "./armory/engine/meshSegmenter.js";
export {
  ORTHO_CAPTURE_SCOPES,
  captureWeaponSideBlueprint,
  simplifyClosedLoop,
  type OrthoCaptureScope,
  type OrthoBlueprintResult,
} from "./armory/engine/orthoExtruder.js";

export interface BuildArmoryRigOptions {
  readonly loadout?: Partial<ModularLoadout>;
  readonly customCadPart?: CustomCadPartSpec | null;
}

export interface BuiltStandaloneArmoryRig {
  readonly archetypeId: WeaponArchetypeId;
  readonly archetype: WeaponArchetypeConfig;
  readonly loadout: ModularLoadout;
  readonly root: THREE.Group;
  readonly rig: BuiltWeaponRig;
  readonly materials: ArmoryMaterials;
  readonly ikNodes: Record<IkAnchorId, THREE.Object3D>;
  dispose(): void;
}

/**
 * Synchronously builds a standalone procedural 3D Three.js launcher rig (`+Z` muzzle forward, SI `[1,1,1]`)
 * with full modular attachments (`optic`, `muzzle`, `underbarrel`, `magazine`, `gripStyle`, `finish`)
 * and `IK_*` / `Socket_*` anchor empties.
 */
export function buildArmoryWeaponRig(
  archetypeId: WeaponArchetypeId,
  options?: BuildArmoryRigOptions,
): BuiltStandaloneArmoryRig {
  const loadout: ModularLoadout = { ...DEFAULT_LOADOUT, ...options?.loadout };
  const materials = createArmoryMaterials(loadout.finish ?? "parkerized");
  const rig = buildWeaponRig(archetypeId, loadout, materials, options?.customCadPart ?? null);
  let disposed = false;
  return {
    archetypeId,
    archetype: WEAPON_ARCHETYPES[archetypeId],
    loadout,
    root: rig.root,
    rig,
    materials,
    ikNodes: rig.ikNodes,
    dispose() {
      if (disposed) return;
      disposed = true;
      rig.dispose();
      materials.dispose();
    },
  };
}

export interface LoadArmoryLauncherBundleOptions {
  readonly loadout?: Partial<ModularLoadout>;
  readonly tuning?: Partial<PhysicsTuning>;
  readonly ikOffsets?: Partial<Record<IkAnchorId, [number, number, number]>>;
  readonly partOffsets?: PartOffsetsMap;
  readonly customCadPart?: CustomCadPartSpec | null;
  /** `"-Z"` aligns muzzle with Three.js camera `-Z` forward (1st-person `<HeldItem>` view-model); `"+Z"` matches glTF/VRM character hand forward. */
  readonly forwardAxis?: ExportForwardAxis;
}

export interface LoadedArmoryLauncherBundle {
  readonly archetypeId: WeaponArchetypeId;
  readonly archetype: WeaponArchetypeConfig;
  readonly loadout: ModularLoadout;
  readonly forwardAxis: ExportForwardAxis;
  readonly buffer: ArrayBuffer;
  readonly validation: GlbValidationReport;
  readonly bundle: KhrAssetBundle;
}

/**
 * Generates a validated `KHR_physics_rigid_bodies` + `KHR_implicit_shapes` `.glb` for any of the 7
 * modular launcher archetypes and decodes it via `@khr3/core` `loadKhrGlb` into a ready-to-mount `KhrAssetBundle`.
 */
export async function loadArmoryLauncherBundle(
  archetypeId: WeaponArchetypeId,
  options?: LoadArmoryLauncherBundleOptions,
): Promise<LoadedArmoryLauncherBundle> {
  const loadout: ModularLoadout = { ...DEFAULT_LOADOUT, ...options?.loadout };
  const tuning: PhysicsTuning = { ...DEFAULT_TUNING, ...options?.tuning };
  const forwardAxis: ExportForwardAxis = options?.forwardAxis ?? "-Z";
  const { buffer, validation } = await buildWeaponKhrGlbBuffer(
    archetypeId,
    loadout,
    tuning,
    options?.ikOffsets,
    options?.partOffsets,
    options?.customCadPart ?? null,
    forwardAxis,
  );
  const bundle = await loadKhrGlb(buffer.slice(0));
  return {
    archetypeId,
    archetype: WEAPON_ARCHETYPES[archetypeId],
    loadout,
    forwardAxis,
    buffer,
    validation,
    bundle,
  };
}
