export * from "./schema.js";
export * from "./runtime.js";
export * from "./launcherParts.js";
export * from "./inertia.js";
export * from "./launcherKhr.js";
export * from "./recipes.js";

// Zero-dependency pure-TypeScript armory schemas, weapon catalog, ballistics, 240Hz mechanism solver & WebAudio synth
export * from "./armory/types/physicsSchema.js";
export {
  WEAPON_ARCHETYPES,
  WEAPON_CATALOG,
  DEFAULT_LOADOUT,
  DEFAULT_AMMO_CRAFTER,
  DEFAULT_TUNING,
  IMPORTED_ROLE_SPECS,
  RECEIVER_COLLIDER_SPECS,
  resolveActivePresetLabel,
  getAllArchetypeJoints,
  computePrincipalInertiaDiagonal,
  buildKhr6DofJoint,
  buildKhrPhysicsManifest,
  type WeaponCategoryId,
  type WeaponCatalogPreset,
  type ImportedRoleSpec,
} from "./armory/engine/weaponSpecs.js";
export {
  RANGE_FLOOR_Y,
  RANGE_BACKSTOP_Z,
  GRAVITY_MPS2,
  MOA_TO_RAD,
  NON_MAGNIFIED_ZERO_PRESETS,
  MAGNIFIED_ZERO_PRESETS,
  RANGE_TARGETS_CONFIG,
  DEFAULT_RANGE_TARGETS,
  isMagnifiedOrThermalOptic,
  getSightZeroPresets,
  getDefaultZeroForOptic,
  getTargetStandHeight,
  getZeroTargetIndex,
  getZeroTargetBullseye,
  computeWeaponBarrelBallistics,
  computeTargetWorldAabb,
  intersectSegmentAabb,
  sweepProjectileStep,
  type RangeTargetSpec,
  type BallisticTargetAabb,
  type SegmentHitResult,
  type ProjectileSweepHit,
  type BarrelBallisticSpec,
} from "./armory/engine/ballistics.js";
export {
  FIXED_DT,
  STEP_30FPS_DT,
  SUBSTEPS_PER_30FPS_FRAME,
  MAX_CATCHUP_STEPS,
  stepMulberry32,
  createSeededRng,
  computeEffectiveMagCapacity,
  computeProjectileMuzzleSpeed,
  stepProjectileLuminosity,
  stepSpringJoint,
  resetSimEvents,
  createEmptySimEvents,
  createInitialSimState,
  triggerSimFire,
  triggerSimRack,
  triggerSimReload,
  integrateProjectileStep,
  stepFixedArmorySim,
  stepSimFrame30Fps,
  advanceFixedSimulation,
  type SpringJointState,
  type SimProjectile,
  type TargetPlateSimState,
  type SimStepEvents,
  type FixedArmorySimState,
  type ShotSpawnOrigin,
} from "./armory/engine/simSolver.js";
export { validateJointGraph } from "./armory/engine/jointGraph.js";
export { audioSynth } from "./armory/engine/audioSynth.js";
