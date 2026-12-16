export type WeaponArchetypeId =
  | 'pistol'
  | 'revolver'
  | 'smg'
  | 'bolt-rifle'
  | 'shotgun'
  | 'rotary-gl'
  | 'rpg';

export type WorkspaceMode = 'workbench' | 'ammo' | 'uv';

export type UvInspectMode = 'pbr' | 'uv-mask' | 'uv-checker' | 'wireframe';

export type OpticAttachmentId =
  | 'iron'
  | 'red-dot'
  | 'holographic'
  | 'zoom-scope'
  | 'thermal-ir';

export type ScopeZoomLevel = 2 | 4 | 8 | 16 | 20;

export type ThermalPaletteId = 'ironbow' | 'white-hot' | 'nv-green';

export type MuzzleAttachmentId = 'standard' | 'compensator' | 'suppressor' | 'tri-lug';

export type UnderbarrelAttachmentId = 'none' | 'laser-lam' | 'angled-grip' | 'vertical-grip';

export type MagazineVariantId = 'standard' | 'extended' | 'drum';

export type PistolChassisId = 'service-9' | 'subcompact-snub' | 'heavy-handcannon';

export type RevolverChassisId = 'snub-nose' | 'magnum-long';

export type SmgChassisId = 'mp5-roller' | 'mac-ingram' | 'thompson-1928';

export type RifleChassisId = 'field-walnut' | 'precision-marksman';

export type GripStyleId = 'ergo-stippled' | 'palm-swell' | 'flared-comp';

export type FinishPresetId = 'parkerized' | 'stainless' | 'blackout' | 'fde-tan';

export type AmmoVariantId = 'ball' | 'tracer' | 'incendiary';

export type ShotgunLoadId = 'slug' | 'buckshot';

export type SightZeroPresetM = 50 | 100 | 150 | 200 | 500;

export type TargetMaterialId = 'steel' | 'wood' | 'concrete';

export type AmmoPayloadId =
  | 'parabellum-9mm'
  | 'acp-45'
  | 'magnum-44'
  | 'spire-556'
  | 'rifle-762'
  | 'hull-12ga'
  | 'grenade-40mm'
  | 'warhead-85mm';

export interface AmmoCrafterSpec {
  payload: AmmoPayloadId;
  radialSides: number; // 4..20 N-gon for hero LOD0 (chains down to 2-gon billboard)
  caliberScale: number; // 0.65..1.75 radial multiplier
  lengthScale: number; // 0.70..1.65 length multiplier
}

export type BvhExplodeMode = 'assembly' | 'bvh-cluster' | 'every-tri';

export interface ModularLoadout {
  finish?: FinishPresetId;
  pistolChassis?: PistolChassisId;
  revolverChassis?: RevolverChassisId;
  smgChassis?: SmgChassisId;
  rifleChassis?: RifleChassisId;
  optic: OpticAttachmentId;
  opticRailSlot: number; // Discrete MIL-STD-1913 slot index (10mm pitch)
  scopeZoom?: ScopeZoomLevel; // 2x | 4x | 8x | 16x | 20x for zoom-scope
  thermalPalette?: ThermalPaletteId; // Ironbow | White-Hot | NV Green for thermal-ir
  muzzle: MuzzleAttachmentId;
  underbarrel: UnderbarrelAttachmentId;
  laserActive?: boolean; // Live raycasted laser beam toggle when LAM is equipped
  magazine: MagazineVariantId;
  gripStyle: GripStyleId; // Shared grip backstrap/heel geometry
  gripRakeDeg: number; // Continuous ergonomic rake angle (8°..18°) coaxial with pistol magwell
  ammoType?: AmmoVariantId; // Ball | Tracer (100% white, -1% / 100ms) | Incendiary
  shotgunLoad?: ShotgunLoadId; // 12ga Rifled Slug vs 8-pellet 00 Buckshot
  zeroDistanceM?: SightZeroPresetM; // 50/100/150m (non-magnified) or 100/200/500m (magnified/thermal)
  zeroElevationMoa?: number; // Fine user sight elevation trim in MOA
  zeroWindageMoa?: number; // Fine user sight windage trim in MOA
  precisionSightIn?: boolean; // Bench-rest zeroing mode (zero random dispersion)
}

export type WeaponSemanticRole =
  | 'slide_blowback'
  | 'pump_action'
  | 'hammer'
  | 'trigger'
  | 'trigger_bar'
  | 'sear'
  | 'chamber_breech'
  | 'magazine_well';

export type JointAxisIndex = 0 | 1 | 2;

export interface WeaponJointSpec {
  id: string;
  nodeName: string;
  connectedNodeName: string;
  semanticRole: WeaponSemanticRole;
  jointType: 'prismatic' | 'revolute';
  axis: [JointAxisIndex];
  limits: {
    min: number;
    max: number;
    stiffness: number;
    damping: number;
  };
  drive: {
    type: 'linear' | 'angular';
    mode: 'force';
    positionTarget: number;
    velocityTarget: number;
    stiffness: number;
    damping: number;
  };
  massKg: number;
  colliderShape: 'box' | 'capsule' | 'cylinder';
  colliderExtents: [number, number, number];
}

export type IkAnchorId =
  | 'IK_Palm_Primary'
  | 'IK_Index_Trigger'
  | 'IK_Thumb_Safety'
  | 'IK_Palm_Forend'
  | 'Socket_Muzzle'
  | 'Socket_Eject'
  | 'Socket_LaserEmitter';

export type WeaponSocketId =
  | 'Socket_Optic_Rail'
  | 'Socket_Muzzle'
  | 'Socket_Magazine'
  | 'Socket_Underbarrel'
  | 'Socket_Grip_Primary'
  | 'Socket_Handguard_L'
  | 'Socket_Eject'
  | 'Socket_LaserEmitter';

export interface VacantSocketPreviewSpec {
  id: 'Socket_Optic_Rail' | 'Socket_Muzzle' | 'Socket_Underbarrel' | 'Socket_Magazine';
  label: string;
  mountKind: SpatialMountKind;
  position: [number, number, number];
  size: [number, number, number];
}

export interface SiBoundsGateReport {
  passed: boolean;
  lengthM: number;
  sizeM: [number, number, number];
  minM: number;
  maxM: number;
  message: string;
}

export interface IkAnchorSpec {
  id: IkAnchorId;
  label: string;
  color: string;
  defaultLocalPos: [number, number, number];
  parentNode: 'Receiver' | 'Pump_Action' | 'Trigger_Revolute';
}

export type MovablePartId =
  | 'Trigger_Revolute'
  | 'Standard_GripAssembly'
  | 'OpticMount'
  | 'Slide_Blowback'
  | 'Pump_Action'
  | 'Chamber_Breech'
  | 'Magazine_Well'
  | 'MuzzleMount'
  | 'UnderbarrelMount'
  | 'CustomCadPart';

export type PartOffsetsMap = Partial<Record<MovablePartId, [number, number, number]>>;

export type GizmoTransformMode = 'translate' | 'scale';

export type SpatialMountKind =
  | 'bottom-rail'
  | 'top-rail'
  | 'muzzle'
  | 'grip'
  | 'magazine'
  | 'body'
  | 'mechanism'
  | 'ammo-part'
  | 'imported-segment';

export type UploadedSegmentationMode = 'original' | 'islands' | 'anatomical';

export type ImportedRoleId =
  | 'untagged'
  | 'receiver_body'
  | 'slide_bolt'
  | 'pump_forend'
  | 'trigger'
  | 'magazine'
  | 'hinged_door'
  | 'wheel_shapecast'
  | 'bottom_rail'
  | 'top_rail'
  | 'muzzle'
  | 'grip'
  | 'barrel'
  | 'static_part';

export interface ImportedPartTag {
  segmentId: string;
  originalName: string;
  customName: string;
  role: ImportedRoleId;
  triCount: number;
  bboxSizeM: [number, number, number];
}

export type ImportedPartTagsMap = Record<string, ImportedPartTag>;

export interface InspectablePartMeta {
  partKey: string;
  displayName: string;
  subtitle: string;
  mountKind: SpatialMountKind;
  movablePartId?: MovablePartId;
  importedSegmentId?: string;
  triCount: number;
  anchorBias?: 'top' | 'bottom' | 'front' | 'side';
}

export type CadMaterialKey =
  | 'slideSteel'
  | 'receiverShell'
  | 'darkGunmetal'
  | 'polymerGrip'
  | 'machinedRail'
  | 'internalMechanism';

export interface CustomCadPartSpec {
  id: string;
  name: string;
  outerZY: [number, number][]; // Exact SI meters [z, y]
  holesZY: [number, number][][]; // Exact SI meters cutout holes [z, y]
  widthX: number; // Extrusion thickness along X in SI meters
  bevel: number; // Edge chamfer in SI meters
  materialKey: CadMaterialKey;
  mode: 'standalone' | 'attach-receiver';
}

export interface WeaponArchetypeConfig {
  id: WeaponArchetypeId;
  name: string;
  shortName: string;
  caliberLabel: string;
  magCapacity: number;
  fireRateHz: number;
  manualCycleRequired: boolean;
  defaultBlowbackImpulse: number;
  railLengthM: number;
  railPos: [number, number, number];
  underRailPos: [number, number, number] | null;
  underRailLengthM: number;
  muzzlePos: [number, number, number];
  joints: WeaponJointSpec[];
  anchors: IkAnchorSpec[];
}

export interface PhysicsTuning {
  stiffnessScale: number;
  dampingScale: number;
  blowbackImpulse: number;
  timeScale: number;
  simPaused: boolean;
  xrayReceiver: boolean;
  showIkAnchors: boolean;
  uvInspectMode: UvInspectMode;
  showBvhBounds: boolean;
  bvhDepth: number; // 1..6
  explodeMode: BvhExplodeMode;
  explodeAmount: number; // 0..1
  ammoRadialSides: number; // 4..20
}

export interface SimTelemetry {
  magAmmo: number;
  magCapacity: number;
  chambered: boolean;
  needsPump: boolean;
  slideMm: number;
  hammerDeg: number;
  triggerDeg: number;
  magMm: number;
  breechDeg: number;
  activeCasings: number;
  lod0Casings: number;
  lod1Casings: number;
  lod2Casings: number;
  totalFired: number;
  reloadState:
    | 'ready'
    | 'dropping'
    | 'inserting'
    | 'racking'
    | 'swing-out'
    | 'ejecting'
    | 'loading'
    | 'closing';
}

export interface BvhStats {
  totalTriangles: number;
  totalClusters: number;
  maxDepth: number;
  sourceLabel: string;
}

export type ExportForwardAxis = '+Z' | '-Z';

export interface GlbValidationReport {
  valid: boolean;
  errors: string[];
  warnings: string[];
  stats: {
    byteSize: number;
    nodes: number;
    meshes: number;
    triangles: number;
    joints: number;
    shapes: number;
    textures: number;
  };
}

export type CameraPresetView = 'iso' | 'right' | 'left' | 'top' | 'grip' | 'ammo' | 'ads';

export interface LabCommandHandle {
  fireOnce: () => void;
  setFullAuto: (active: boolean) => void;
  rackAction: () => void;
  reloadAction: () => void;
  stepFrame30Fps: () => void;
  triggerSlowMoInspect: () => void;
  clearCasings: () => void;
  resetCamera: (view: CameraPresetView) => void;
  resetIkOffsets: () => void;
  getIkWorldOffsets: () => Record<IkAnchorId, [number, number, number]>;
  focusImportedSegment: (segmentId: string) => void;
}
