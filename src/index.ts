export {
    ActorSessionTrait,
    ActorTrait,
    AssemblyTrait,
    PersistentPartTrait,
    PilotLink,
    PilotInputTrait,
    type PilotInput,
    PilotedTag,
    Ref,
    TransformTrait,
    VehicleTelemetryTrait,
    VehicleTrait,
    VelocityTrait,
    WorldProvider,
    WorldSessionTrait,
    actorSimQuery,
    assemblySimQuery,
    commitActorSession,
    ensureWorldSession,
    findActorById,
    findPersistentPartById,
    kolmoActions,
    kolmoWorld,
    persistentPartQuery,
    pilotOf,
    pilotedVehicleQuery,
    readPilotTelemetry,
    recordPersistentPartDamage,
    registerPersistentPart,
    removePersistentPart,
    resolveVehicleSockets,
    restorePersistentParts,
    serializePersistentParts,
    transferPersistentPart,
    useActorEntity,
    useAssemblyEntity,
    buildCarVehicleInput,
    buildFlightVehicleInput,
    buildFootMovementInput,
    usePilotDriver,
    usePilotSession,
    useVehicleEntity,
    useWorld,
    vehicleSimQuery,
    type ActorTraitData,
    type AssemblyTraitData,
    type EntityRefHandle,
    type KolmoActionsHandle,
    type KolmoControlMode,
    type KolmoDriverKeys,
    type KolmoPerspectiveMode,
    type PersistentPartRecord,
    type PersistentPartTraitData,
    type PilotInputSources,
    type PilotLiveTelemetry,
    type PilotSessionSnapshot,
    type PilotStick2D,
    type UseActorEntityOptions,
    type UseAssemblyEntityOptions,
    type UsePilotDriverOptions,
    type UseVehicleEntityOptions,
    type VehicleEntityRefHandle,
    type VehicleTraitData,
} from "./ecs/index.ts";
export { KolmoSceneReplay, sanitizeTrackNodeName } from "./replay/index.ts";
export { remix, remixGlb, RemixRecipeSchema, type RemixRecipe } from "./remix.ts";
export { TouchControls, type TouchControlsProps } from "./TouchControls.tsx";
export {
    BODY_MOVE_TUNE,
    BODY_SI,
    BODY_SOCKET_IDS,
    bodyCameraDistance,
    bodyEyeOffsetY,
    bodyRestCenterY,
    bodyStandingHeight,
    type BodyPerspective,
    type BodySiConstants,
    type BodySocketId,
} from "./people/bodySi.ts";
export {
    ACTOR_FLOAT_HEIGHT,
    ACTOR_GROUND_CLEARANCE,
    ACTOR_HALF_HEIGHT,
    ACTOR_RADIUS,
    Actor,
    FINGER_POSE_PRESETS,
    actorHalfHeightForStature,
    applyForearmRollConstraint,
    buildActorIkRig,
    createBodyFingerPoser,
    discoverHumanoidBones,
    discoverVrmHumanoidBones,
    extractWeaponIkAnchors,
    generateHumanoidDrivingClip,
    generateHumanoidLocomotionClips,
    retargetHumanoidClips,
    solveTwoBoneIk,
    stepActorIkAndFingers,
    type ActorIkRig,
    type ActorIkTargetSource,
    type ActorProps,
    type BodyFingerPoser,
    type FingerPoseTag,
    type HumanoidBoneName,
    type StepActorIkOptions,
    type VrmHumanoidBoneName,
    type WeaponIkAnchorId,
} from "./Actor.tsx";
export {
    Vehicle,
    VEHICLE_SPAWN_DAMAGE_GRACE_S,
    computeVehicleContactBounds,
    contactImpulseNs,
    ensureVehicleHeadlights,
    vehicleDamageGraceOpen,
    type VehicleContactBounds,
    type KolmoVehicleHandle,
    type VehicleJointsHandle,
    type VehicleProps,
} from "./Vehicle.tsx";
export { Arcade, ArcadeScreen, type ArcadeProps, type ArcadeScreenProps } from "./Arcade.tsx";
export { Prop, type PropProps } from "./Prop.tsx";
export {
    BreakableJunk,
    registerJunkStrike,
    strikeBreakableJunk,
    type BreakableJunkProps,
    type JunkStrikeImpulse,
} from "./BreakableJunk.tsx";
export { Firearm, SIDEARM_COOLDOWN_S, SIDEARM_RANGE_M, sidearmShotReady, type FirearmProps } from "./Firearm.tsx";
export {
    DiegeticScreen,
    LedMarquee,
    MonoLcdScreen,
    VfdReadout,
    buildVfd14SegmentSvg,
    buildVolumeArcWedgeSvg,
    type DiegeticScreenProps,
    type LedMarqueeProps,
    type MonoLcdScreenProps,
    type VfdReadoutProps,
} from "./DiegeticScreen.tsx";
export {
    ASTEROID_SUIKA_TIERS,
    DEFAULT_SUIKA_TIERS,
    SuikaBody,
    SuikaCannon,
    SuikaMergeArbiter,
    buildSuikaPolyhedronData,
    extractConvexHullVertices,
    getSuikaTierDefinition,
    type SuikaBodyEntry,
    type SuikaBodyProps,
    type SuikaCannonProps,
    type SuikaMergeEvent,
    type SuikaPolyhedronData,
    type SuikaTierDefinition,
} from "./Suika.tsx";
export {
    GENE_WORD,
    compileKolmogorovCarBundle,
    compileKolmogorovRecipeBundle,
    compileKolmogorovSpacecraftBundle,
    exportKolmogorovCarGlb,
    type CarRecipe,
    type CompileKolmogorovCarOptions,
    type VehicleArchetypeId,
    type VehicleLoadout,
} from "./cars/index.ts";
export { C12HingedDoorLeaf, C12SinglePiece, Settlement, type SettlementProps } from "./Settlement.tsx";
export {
    OCEAN_PALETTE,
    WATER_SUN,
    Water,
    createOceanGridGeometry,
    createOceanMaterial,
    type OceanMaterialUniforms,
    type WaterProps,
} from "./OceanWater.tsx";
export { Radar, type RadarProps } from "./RadarView.tsx";
export { Terrain, type TerrainProps } from "./Terrain.tsx";
export {
    createKolmoFacadeTexture,
    createKolmoPaverTexture,
    createKolmoRoadTexture,
    createKolmoTerrainTexture,
    preserveNearestTextures,
    writeDitheredPixel,
} from "./textures.ts";
export { GameInput } from "./gameInput.ts";
export { Hud, type HudProps } from "./Hud.tsx";
export {
    HandheldSlotTrait,
    PlayContext,
    createKolmoRuntimeOverlayStore,
    readKeys,
    SkyTrait,
    useClonedKhrBundle,
    usePlay,
    usePlayBuoyancy,
    useStrictModeDispose,
    type HandheldSlotId,
    type KolmoRuntimeOverlayState,
    type KolmoSky,
    type PlayContextValue,
} from "./playContext.ts";
export {
    useKolmogorovCarBundle,
    useKolmogorovRecipeBundle,
    useKolmogorovSpacecraftBundle,
} from "./carHooks.ts";
export { ECCTRL_EXCLUDE_RAY_USERDATA, shatterGeometryIntoOctants, type ShatterShard } from "./shatter.ts";
export {
    KolmoRadar,
    RADAR_BLIP_PROP_DYNAMIC,
    RADAR_BLIP_PROP_FIXED,
    RADAR_BLIP_SELF,
    RADAR_BLIP_VEHICLE,
    radarFootprintsFromBatches,
    radarRoadFromSpline,
    type RadarBlipKind,
    type RadarFootprintSpec,
    type RadarRoadSpec,
    type RadarSpec,
    type RadarSpecJSON,
    type RadarSplineSource,
} from "./radar.ts";
export {
    C12_DOOR_OPENING_HEIGHT,
    C12_DOOR_OPENING_WIDTH,
    C12_FOUNDATION_PLINTH_DEPTH_M,
    C12_WINDOW_HEIGHT,
    C12_WINDOW_SILL_Y,
    C12_WINDOW_WIDTH,
    createC12PieceGeometry,
    createC12TrianglePrismPoints,
    createC12WindowGlassGeometry,
    type KolmoC12Batch,
    type KolmoC12PieceKind,
} from "./buildings/placement.ts";
export type { SettlementTier } from "./buildings/houseSchema.ts";
export {
    MODULE_METERS,
    PIECE_KINDS,
    SIDE_METERS,
    STORY_METERS,
    addPieceToPlacementIndex,
    buildFootprint,
    canPlace,
    canPlaceWithIndex,
    createPlacementIndex,
    floatToSteps,
    instanceBatches,
    latticePose,
    localSockets,
    mergeBatches,
    nearestYaw,
    poseToFloat,
    snapPose,
    socketFor,
    triangleCorners,
    worldSockets,
    wrapYaw,
    type Building,
    type PieceKind,
    type PiecePose,
    type PlacedPiece,
    type PlacementIndex,
    type Socket,
    type SocketKind,
} from "@khr3/c12";
export { DYADIC_MESH_QUANTUM_M, DYADIC_MESH_STEPS_PER_M, snapToDyadicMeshGrid } from "@khr3/cad/mesh";
export { inspectGameAssembly, admitGameAsset, inspectAndNormalizeSiAsset, validateSiScene, type SiExtentRange, type SiGateOptions, type SiGateResult } from "./gate.ts";
export type { EcctrlHandle } from "@pinkaphant/ecctrl";
export type { EcctrlVehicleHandle } from "@pinkaphant/ecctrl/vehicle";
export type { KhrAssetBundle } from "@khr3/core/bundle";
export type { KolmoAssetBundle, KolmoBodySpec, KolmoSocketPose } from "./cad/bundle.ts";

export { Game, type GameProps } from "./Game.tsx";

export { createRasterPass, rasterSize, type RasterMode } from "./raster.ts";
export { createTerrainResidency, terrainWindow, type ResidentCell, type TerrainCell } from "./terrainResidency.ts";
export { createTerrainWorld, type TerrainWorld, type TerrainWorldOptions, type TerrainWorldTile } from "./terrainWorld.ts";
export { StreamedTerrain, type StreamedTerrainProps } from "./StreamedTerrain.tsx";
export { type WorldChanges, type TerrainStroke } from "./worldEdits.ts";
export { Archetype, RecipeAsset, type RecipeAssetProps, type ArchetypeProps } from "./Archetype.tsx";
export { ARCHETYPE_CATALOG, getArchetype, KOLMO_ARCHETYPES } from "./archetypes.ts";
export * from "./workstation.ts";
export { exportWorkshopGlb } from "./workshopExport.ts";
export { exportWorkshopComponent } from "./workshopComponent.ts";
export { compileAssetRecipe, compileAssetRevision, exportAssetGlb, exportAssetRevision, readAssetInput, readAssetSource, resolveAssetRecipe, isAssetSchema, type AssetRevision, type AssetInput } from "./assetRecipe.ts";
