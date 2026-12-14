export {
  ARCHETYPE_SPECS,
  DEFAULT_LOADOUT,
  HARLEQUIN_PALETTE,
  PAINT_ROLE_OPTIONS,
  resolvePanelColor,
  type ArchetypeSpec,
  type ChassisColliderBox,
  type EcctrlPropellerMeta,
  type EcctrlWheelMeta,
  type ExportForwardAxis,
  type FinishPresetId,
  type FlightEnvironmentMode,
  type GarageMode,
  type GlbValidationReport,
  type ImportGateConfig,
  type KhrJointSpec,
  type MassSummary,
  type PaintPartEntry,
  type PartOffsetMap,
  type VehicleArchetypeId,
  type VehicleLoadout,
  type VehicleSemanticRole,
  type WheelPresetId,
  type WheelPuckSpec,
} from './vehicleSpecs.ts';

export {
  buildProceduralVehicle,
  type BuiltVehicleRig,
  type VacantSocketPreview,
} from './vehicleBuilder.ts';

export {
  aircraftRigToKhrBundle,
  aircraftRigToKhrBundle as rigToKhrBundle,
  buildEcctrlSceneTune,
  compileAircraftBundle,
  exportVehicleGlb,
  exportVehicleGlb as exportAircraftGlb,
} from './glbExporter.ts';

export {
  validateFlightKhrBuffer,
  type FlightSceneTune,
} from './glbExporter.ts';

export {
  DEFAULT_WHEEL_PUCK,
  WHEEL_LIBRARY_PRESETS,
  buildWheelPuckGroup,
} from '../cad/index.ts';

export {
  SpatialVertexIndex,
  buildArchStripSolid,
  buildChamferBox,
  buildLoftedCenterSolid,
  buildQuadShellMesh,
  buildSharedShellOffsetMap,
  computeUnitFaceNormal,
  computeUnitThicknessOffset,
  ensureOutwardWinding,
  evaluateNaca4,
  loftClosedSectionRings,
  mirrorFaceX,
  mirrorFacesX,
  qMm,
  revolveProfile,
  snapVec3,
  sweepTube,
  translateFaces,
  type SharedShellOffsets,
  type ShellFace,
  type TransformOpts,
  type Vec3,
} from '../cad/index.ts';

export {
  buildCompoundCollidersFromObject,
  computeCompositeMass,
  disposeMaterialResources,
  disposeObjectTree,
  integrateObjectMassProperties,
  measureMeshMassProperties,
  volumeCentroid,
  type MassIntegrationOptions,
  type MeasuredMeshMassProperties,
  type MeshMassProperties,
  type PartMassItem,
} from '../cad/index.ts';

export { countObjectRawTris } from '../cad/index.ts';

export {
  applyRgb555ShaderToScene,
  attachRgb555CadShader,
  createCraftMaterials,
  getRgb555SurfaceTextures,
  quantizeRgb555BayerByte,
  syncRgb555DitherStyle,
  type CadShaderOptions,
  type CraftMaterialPalette,
} from './craftMaterials.ts';

export {
  HULL_ROW_COUNT,
  HULL_STRIPS,
  beginHullAudit,
  buildHullStationBulkhead,
  buildIndexedCraftHull,
  endHullAudit,
  evaluateHullRing,
  extractHullPanel,
  type HullCoverageReport,
  type HullPatchRange,
  type HullStationSpec,
  type IndexedCraftHull,
} from './craftHull.ts';



export {
  buildAeroPodAssembly,
  buildAirfoilTailSurface,
  buildArticulatedRotorAssembly,
  buildDeLavalBellNozzle,
  buildDetailedCockpit,
  buildNacaWingWithNestedFlap,
  buildOleoGearStrut,
  buildSkidCasterBracket,
  buildTubularSkidGear,
  type AirfoilStationSpec,
  type WingWithFlapResult,
} from './aeroParts.ts';

export type {
  ArchetypeGeometryResult,
  VehicleBuildContext,
} from './buildContext.ts';

export { buildHelicopterArchetype } from './archetypes/buildHelicopter.ts';
export { buildQuadDroneArchetype } from './archetypes/buildQuadDrone.ts';
export { buildPropPlaneArchetype } from './archetypes/buildPropPlane.ts';
export { buildSupersonicJetArchetype } from './archetypes/buildSupersonicJet.ts';
export { buildStarfighterArchetype } from './archetypes/buildStarfighter.ts';
export { buildJetpackArchetype } from './archetypes/buildJetpack.ts';
