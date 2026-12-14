export {
  VESSEL_CATALOG,
  VESSEL_IDS,
  createVesselRig,
  disposeVesselRig,
  type VesselCatalogEntry,
} from "./vessels/registry.ts";

export {
  VESSEL_PART_CATALOG,
  type PartVariantOption,
  type SocketPartCatalog,
} from "./vessels/partCatalog.ts";

export {
  DEFAULT_PALETTE,
  HARLEQUIN_KIT_SWATCHES,
  applyVesselFinishMode,
  createHarlequinMaterialCache,
  inferHarlequinSlotKey,
  vesselMaterials,
  type VesselMaterialSlot,
  type VesselMaterials,
} from "./vessels/materials.ts";

export {
  VesselAssembly,
  applyAssemblyExplodeFactor,
  flatGeometry,
  setAssemblyExploded,
  type AddPartOptions,
} from "./vessels/assembly.ts";

export {
  addModularHull,
  buildHullLoft,
  buildHullWaterMaskGeometry,
  createMarineHullSurface,
  resampleHullStations,
  stationOutline,
  stationSection,
  type AddModularHullOptions,
  type HullLoft,
  type HullPanel,
  type HullPieceZone,
  type HullStation,
  type MarineHullSurface,
} from "./vessels/hullLoft.ts";

export {
  addKitBenchSeat,
  addKitBucketSeat,
  addKitHBitt,
  addKitHandlebar,
  addKitHelmStation,
  addKitHydroRudder,
  addKitOutboardMotor,
  addKitPortlight,
  addKitPwcSaddle,
  addKitTowingWinch,
  makeKitPropellerGeometry,
} from "./vessels/kitParts.ts";

export {
  addOpenDoor,
  addStairFlight,
  deckWithHoles,
  rectangle,
  wallXY,
  wallYZ,
} from "./vessels/interiors.ts";

export {
  convexCell,
  convexGeometry,
  shapedBoardVertices,
} from "./vessels/primitives.ts";

export {
  assemblyCoincidentTriangles,
  type CoincidentTriangle,
} from "./vessels/diagnostics.ts";

export { compositeMassProperties } from "../cad/index.ts";

export {
  WATER_DT,
  WATER_GRAVITY,
  buildRigSolver,
  equilibriumLocalWaterline,
  initialVesselPosition,
  measureNozzleSubmersion,
  readBodyPose,
  rigHydroCells,
  sampleNozzleSubmersions,
  surfaceHeight,
  transformedDraft,
  type MutableVesselPose,
  type PoseBody,
  type VesselPose,
  type VesselQuaternion,
} from "./vesselPhysics.ts";

export {
  computeSingleRudderLocalForce,
  evaluateHydrofoilCoefficients,
  stepHydrodynamicRudders,
  type HydroRudderStepStats,
  type RudderRigidBodyLike,
} from "./hydroRudder.ts";

export {
  createAssemblyManifest,
  serializeAssemblyManifest,
} from "./manifest.ts";

export {
  compileVesselBundle,
  exportAndValidateVesselKhrGlb,
  vesselRigToKhrBundle,
  type KhrVesselGateReport,
} from "./khrAuthoring.ts";

export type {
  CollisionCell,
  DisplacementCell,
  HydroRudderSpec,
  MassItem,
  MassProperties,
  PartActuation,
  PartRole,
  Socket,
  ThrusterSpec,
  VesselAnchors,
  VesselFamily,
  VesselFinishMode,
  VesselId,
  VesselKitTag,
  VesselLoadout,
  VesselPart,
  VesselRig,
  VesselSpec,
  WalkSurface,
} from "./vessels/types.ts";
