export {
  PhysicsWorld,
  PhysicsWorld as KolmoWorld,
  KhrCollider,
  KhrCollider as KolmoCollider,
  KhrAssembly,
  BundleSceneHost,
  MountSubtreeSlot,
  useKhrGlb,
  type PhysicsWorldProps,
  type PhysicsWorldProps as KolmoWorldProps,
  type KhrColliderProps,
  type KhrColliderProps as KolmoColliderProps,
  type KhrAssemblyProps,
  type KhrAssemblyHandle,
} from "@khr3/core/react";
export {
  KhrVehicle,
  KhrVehicleJoints,
  solveWheelLoads,
  createComChassisFrame,
  type KhrVehicleProps,
  type KhrVehicleJointsHandle,
} from "@khr3/core/ecctrl";
export {
  KolmoVehicle,
  computeVehicleSpawnY,
  type KolmoVehicleProps,
  type KolmoPanelDetachedEvent,
} from "./KolmoVehicle";
export {
  KolmoPlayer,
  type KolmoPlayerProps,
  type KolmoPilotMode,
  type KolmoPlayerTelemetry,
} from "./KolmoPlayer";
export {
  loadKolmoGlb,
  useKolmoGlb,
  useClonedKolmoBundle,
  composePanelWorldTransform,
  computeDetachedPanelVelocity,
  computeDetachedPanelKinematics,
  exceedsBreakImpulse,
  type Vec3Tuple,
  type QuatTuple,
  type DetachedPanelKinematics,
} from "./sceneLoader";
export {
  getKolmoAssetsBaseUrl,
  hasKolmoRemoteAssets,
  isKolmoAssetFailed,
  loadKolmoGlbManifest,
  logMissingKolmoAssetsOnce,
  markKolmoAssetFailed,
  resetKolmoAssetDiagnosticsForTests,
  resolveKolmoGlbUrl,
} from "./assetUrl";
export { KolmoSandbox, type KolmoSandboxProps } from "./KolmoSandbox";

// Procedural khr3-launchers player tool/loadout slot
export {
  KolmoLauncherSlot,
  type KolmoLauncherSlotProps,
} from "./launchers/KolmoLauncherSlot";
export {
  buildArmoryWeaponRig,
  loadArmoryLauncherBundle,
  type BuildArmoryRigOptions,
  type BuiltStandaloneArmoryRig,
  type LoadArmoryLauncherBundleOptions,
  type LoadedArmoryLauncherBundle,
} from "./launchers/three";
export { WEAPON_ARCHETYPES } from "./launchers/armory/engine/weaponSpecs";
export type {
  ModularLoadout,
  WeaponArchetypeConfig,
  WeaponArchetypeId,
} from "./launchers/armory/types/physicsSchema";

// Procedural KHR Garage CAD vehicle compiler (from threejs-khr-garage)
export { buildProceduralVehicle, type BuiltVehicleRig, type BuildVehicleOptions } from "./garage/vehicleBuilder";
export { rigToKhrBundle, disposeRigBundle } from "./garage/rigBundle";
export {
  ARCHETYPE_SPECS,
  DEFAULT_LOADOUT,
  type VehicleArchetypeId,
  type FinishPresetId,
  type WheelPresetId,
  type VehicleLoadout,
} from "./garage/vehicleSpecs";

// Shared CAD cockpit builders (steering wheels, handlebars, levers, seats, gauge clusters)
export {
  buildSteeringWheelPart,
  buildHandlebarPart,
  buildControlLeverPart,
  buildBucketSeatPart,
  buildBenchSeatPart,
  buildGaugeClusterPart,
  makeIkSocket,
  type SteeringWheelOptions,
  type HandlebarOptions,
  type ControlLeverOptions,
  type BucketSeatOptions,
  type BenchSeatOptions,
  type GaugeClusterOptions,
} from "./cad/cockpitParts";

// Playable Marina & 3D Evolution Arena minigames
export { KolmoMarina, type KolmoMarinaProps, type MarinaSeaStateId } from "./marina/KolmoMarina";
export {
  KolmoEvolutionArena,
  type KolmoEvolutionArenaProps,
} from "./evolution/KolmoEvolutionArena";
export {
  createInitialPopulation,
  breedNextGeneration,
  crossoverGenes,
  mutateGene,
  describeGeneTraits,
  mulberry32,
} from "./evolution/evoGenetics";
export {
  createCourseData,
  buildCourseRangeThreeGroups,
  resolveGridSlotSpawnPose,
  makeSeedForBiome,
  type CourseBiomeId,
  type CourseData,
} from "./evolution/evoCourse";
export {
  createCarAutopilotState,
  stepCarAutopilot,
  finalizeCarResult,
  type CarAutopilotState,
  type CarKinematicsPose,
} from "./evolution/evoAutopilot";
