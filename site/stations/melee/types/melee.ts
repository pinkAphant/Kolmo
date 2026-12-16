export type Vec3 = [number, number, number];

export type WeaponKind =
  | 'short_sword'
  | 'long_sword'
  | 'heavy_sword'
  | 'scimitar'
  | 'dagger'
  | 'spear'
  | 'cane'
  | 'crowbar'
  | 'tire_iron'
  | 'mace'
  | 'hatchet'
  | 'chainsaw'
  | 'bright_saber';

export type BladeStyle = 'slab_broadsword' | 'scimitar' | 'dagger' | 'crowbar' | 'hatchet';
export type GuardStyle = 'none' | 'slab' | 'cross' | 'disk';
export type PommelStyle = 'none' | 'ring' | 'disk' | 'ball' | 'hook';

export interface FingerPoints {
  thumb: Vec3;
  index: Vec3;
  middle: Vec3;
  ring: Vec3;
  pinky: Vec3;
}

export interface HandGrip {
  palm: Vec3;
  fingers: FingerPoints;
}

export interface KolmoParams {
  kind: WeaponKind;
  pommelStyle: PommelStyle;
  pommelSize: number;
  gripLength: number;
  gripRadius: number;
  gripRibs: number;
  gripSides: number;
  guardStyle: GuardStyle;
  guardWidth: number;
  guardHeight: number;
  guardDepth: number;
  bladeStyle: BladeStyle;
  bladeLength: number;
  bladeWidth: number;
  bladeThickness: number;
  bladeBevel: number;
  bladeTaper: number;
  bladeCurve: number;
  tipLength: number;
  bladeSegments: number;
  shaftLength: number;
  maceRadius: number;
  spikeLength: number;
  saberColor: string;
  saberIgnited: boolean;
  chainsawLinks: number;
}

export interface ImportedPart {
  id: string;
  name: string;
  triangles: number;
  visible: boolean;
  removed: boolean;
  isGrip: boolean;
  supported: boolean;
  size: Vec3;
}

export interface GlbDiagnosticReport {
  meshCount: number;
  isSingleMesh: boolean;
  totalTriangles: number;
  textureCount: number;
  fileBytes: number;
  sizeM: Vec3;
  lengthM: number;
  longestAxis: 'X' | 'Y' | 'Z';
  recommendedRotationDeg: Vec3;
  siPassed: boolean;
  siMessage: string;
}

export interface GlbImportState {
  url: string | null;
  name: string | null;
  fileBytes: number;
  offset: Vec3;
  rotationDeg: Vec3;
  scale: number;
  parts: ImportedPart[];
  originalTriangles: number;
  diagnostics: GlbDiagnosticReport | null;
  replaceHilt: boolean;
  includeGuard: boolean;
  guillotineEnabled: boolean;
  cutY: number;
  yRange: [number, number];
  status: string;
  error: string | null;
}

export type SourceMode = 'kolmo' | 'glb';
export type Handedness = '1H' | '2H';
export type WorkspaceMode = 'cad' | 'physics' | 'fps';
export type PreviewAction = 'idle' | 'swing' | 'parry';
export type ActiveGizmoTarget =
  | 'none'
  | 'primary_palm'
  | 'offhand_palm'
  | 'primary_thumb'
  | 'primary_index'
  | 'primary_middle'
  | 'primary_ring'
  | 'primary_pinky'
  | 'offhand_thumb'
  | 'offhand_index'
  | 'offhand_middle'
  | 'offhand_ring'
  | 'offhand_pinky';

export interface MeleeManifest {
  schema: 'khr-melee/v1';
  name: string;
  convention: {
    origin: 'primary_palm';
    tip: '+Y';
    handle: '-Y';
    edge: '+Z';
    flats: '+-X';
  };
  handedness: Handedness;
  primaryHand: HandGrip;
  offHand: HandGrip | null;
  source?: {
    mode: SourceMode;
    parameters?: KolmoParams;
    importedName?: string;
  };
  physicsPreview?: 'rapier-velocity-servo-jointed-chain';
}
