export { boxMassProperties, computeSignedGeometryVolume, integrateObjectMassProperties, volumeCentroid, type MassIntegrationOptions, type MeshMassProperties } from "@khr3/cad/mass";
export * from "@khr3/core";
export * from "@khr3/cad";
export * from "@khr3/cad/mesh";
export * from "@khr3/cad/fittings";
export { makeHeadlight } from "./headlight.ts";
export * from "./workshopSchema.ts";
export * from "./presentation.ts";
export * from "../cars/garage/wheelStyles.ts";
export * from "@khr3/cad/mechanics";
export * from "@khr3/cad/fabrication";
export * from "@khr3/cad/finish";
export {
    type GltfNodeJson,
    type GltfAccessorJson,
    type GltfBufferViewJson,
    type GltfMeshJson,
    type GltfRootJson,
    patchLegacyGlbJsonChunk as patchGlbJsonChunk,
    finiteNumberArray,
    nearScalar,
    validateExpectedPayload,
    parseRawGlbJsonDocument,
    extractGlbJsonManifest,
    validateRawGlbJointReferences,
} from "@khr3/core/glb";
// Keep Kolmo's public mesh signatures where the asset format extends KHR3.
export { faceNormal, type Vec2, type Vec3, type ShellFace } from "@khr3/cad/mesh";
export {
    implicitCollider,
    primitiveCollider,
    profileSolid,
    panelCells,
    taggedPanel as panelSolid,
    type ControlSurface,
    type PanelSolid,
    type ProfileSolidResult,
} from "@khr3/cad";
export { type CadParamDescriptor } from "./workshopSchema.ts";
export {
    DEFAULT_DRACO_DECODER_PATH,
    DEFAULT_KTX2_TRANSCODER_PATH,
    KHR_BUNDLE_USERDATA_KEY,
    attachStandardGltfDecoders,
    bodyPoseMatrix,
    captureSubtreeOrigins,
    claimBundleMount,
    cloneKhrBundle,
    cloneScene,
    computeRelativePose,
    configureSharedKtx2Renderer,
    createKhrGltfPlugin,
    disposeKhrBundle,
    disposeSceneGpuResources,
    exportJointKind,
    exportSceneToRawGlb,
    extractKhrBundleFromGltf,
    extractMeshColliderShape,
    loadKhrGlb,
    registerBundleResources,
    registerMountedSubtree,
    releaseBundleMount,
    restoreSubtreeOrigin,
    roundHull,
    scaleColliderShape,
    type KhrAssetBundle,
    type KhrBodySpec,
    type KhrColliderGeometry,
    type KhrColliderShape,
    type KhrColliderSpec,
    type KhrJointSpec,
    type KhrLoadedBundle,
    type KhrMeshColliderGeometry,
    type KhrTriggerSpec,
    type LoadKhrGlbOptions,
    type SubtreeOrigin,
    type UseKhrGlbOptions,
} from "@khr3/core/bundle";
export { exportKhrGlb } from "@khr3/core";
export {
    GLB_BIN_CHUNK,
    GLB_JSON_CHUNK,
    GLB_MAGIC,
    decodeJointConstraints,
    decodeJointDrives,
    decodeMotion,
    decodePhysicsMaterial,
    decodeShape,
    packJsonToGlb,
    parseGlbJson,
    validateDocument,
    validateGlbHeader,
    validateKhrGlb,
    type KhrGlbValidationResult,
    type MutableGltfJson,
    type RawGltfJson,
} from "@khr3/core/glb";
export {
    decomposeTaperedCapsule,
    roundHullMassProperties,
    taperedCapsuleMassProperties,
    taperedCylinderMassProperties,
    type PrincipalMassProps,
    type TaperedCapsuleMassProps,
    type TaperedCapsuleParts,
} from "@khr3/cad/mass";
export { ensureHeadlessFileReader } from "@khr3/core/headless";
export * from "./export.ts";
export * from "./bundle.ts";
export {
    readKolmoBundle,
    assetMetadataOptions,
    registerVehicleExtensions,
    exportVehicleGlb,
    wheelExtras,
    type VehicleExportNode,
    type VehicleWheelExport,
    type VehicleThrusterExport,
} from "./vehicleGlb.ts";
export { STARTER_CAR_DOCUMENT } from "./carDocument.ts";
export {
    CAR_YAML_RECIPE, lowerKolmoRecipe, parseKolmoRecipe,
    DEFAULT_CAD_ARCHETYPES,
    FASTBACK_OVERRIDE_RECIPE_YAML,
    KOLMO_V1_SCHEMA,
    ROVER_KIT_RECIPE_YAML,
    ROVER_KIT_SCHEMA_YAML,
    STARTER_DECLARATIVE_SCHEMAS,
    TURRET_RIG_RECIPE_YAML,
    TURRET_RIG_SCHEMA_YAML,
    compileWithSchema,
    createDeclarativeSchemaAdapter,
    findDefaultArchetype,
    listSchemaArchetypes,
    lowerWithSchema,
    parseCadData,
    parseDeclarativeSchema,
    type ArchetypeEntry,
    type CadLengthUnit,
    type CadSchemaAdapter,
    type CadSchemaInput,
    type CompileWithSchemaOptions,
    type CompiledSchemaResult,
    type DeclarativeArchetypeSpec,
    type DeclarativeBodySpec,
    type DeclarativeCadSchema,
    type DeclarativeHandleSpec,
    type DeclarativeJointSpec,
    type DeclarativeMaterialSpec,
    type DeclarativeParamObjectSpec,
    type DeclarativeParamSpec,
    type DeclarativeParamTupleSpec,
    type DeclarativeParamUnit,
    type DeclarativeSocketSpec,
    type DeclarativeSolidSpec,
    type DeclarativeTriggerSpec,
    type LowerWithSchemaOptions,
    type LoweredSchemaResult,
    type StarterSchemaKit,
} from "./schemaAgnostic.ts";
export {
    ASC2KHR_PRESETS,
    EMOJI_MACROS,
    compileAsc2Khr,
    compileAsc2KhrWithReport,
    expandEmojiMacrosToAscii,
    type EmojiMacroDef,
} from "./asc2khr.ts";
export {
    analyzeAsciiShapeField,
    buildPoissonInflatedManifold,
    computeManifoldMetrics,
    exactEdt2D,
    extractMarchingSquaresContours,
    solvePoissonInflation2D,
    splitGraphemes,
    type Asc2KhrComponentReport,
    type Asc2KhrOptions,
    type Asc2KhrReport,
    type ManifoldMetrics,
    type RasterField,
} from "@khr3/cad/ascii";
export { bakeKolmoCad, compileKolmoCad, initRapier } from "./compile.ts";
