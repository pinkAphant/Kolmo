import type { PieceKind, PiecePoseJSON, PlacedPiece } from '@khr3/c12';

/** Zoning tiers Kolmo authors onto settlements. `@khr3/c12@0.13` does not export a settlement planner. */
export const SETTLEMENT_TIERS = ["village", "town", "suburb", "city_small", "city_medium"] as const;
export type SettlementTier = (typeof SETTLEMENT_TIERS)[number];

export type C12SkinThemeId = 'rambler' | 'marine' | 'shoji' | 'diner' | 'industrial';
export type InteriorStyleId = 'auto' | 'none' | 'living' | 'marine' | 'diner' | 'workshop';

export type HouseWorkspace = 'build' | 'import' | 'settlement' | 'walk';

export type BuildEditMode = 'structure' | 'furnish';

export type FloorplanCutawayMode = 'full' | 'cutaway' | 'plan';

export type FurnishThemeId =
  | 'auto'
  | 'living'
  | 'diner'
  | 'arcade'
  | 'alchemy'
  | 'airlock'
  | 'kitchen'
  | 'workshop'
  | 'bodega'
  | 'music'
  | 'chaos';

export type OpeningPanelMode = 'hinged' | 'overhead' | 'sash' | 'casement' | 'open';

export type RoofStyle = 'flat' | 'shed' | 'gable';

export interface WallOpeningSpec {
  readonly widthM: number;
  readonly heightM: number;
  readonly sillM: number;
  readonly panelMode: OpeningPanelMode;
}

export const DEFAULT_WALL_OPENING: WallOpeningSpec = Object.freeze({
  widthM: 1.0,
  heightM: 2.1,
  sillM: 0,
  panelMode: 'hinged',
});

export const OPENING_PRESETS: ReadonlyArray<{ id: string; label: string; spec: WallOpeningSpec }> = [
  { id: 'door', label: 'Door 1.0×2.1m', spec: { widthM: 1.0, heightM: 2.1, sillM: 0, panelMode: 'hinged' } },
  { id: 'garage', label: 'Bay 2.4×2.2m', spec: { widthM: 2.4, heightM: 2.2, sillM: 0, panelMode: 'overhead' } },
  { id: 'window-sash', label: 'Sash 1.2×1.1m', spec: { widthM: 1.2, heightM: 1.1, sillM: 0.9, panelMode: 'sash' } },
  { id: 'window-case', label: 'Casement 1.1×1.2m', spec: { widthM: 1.1, heightM: 1.2, sillM: 0.85, panelMode: 'casement' } },
  { id: 'arch', label: 'Open Cutout', spec: { widthM: 1.4, heightM: 2.2, sillM: 0, panelMode: 'open' } },
];

export type SkinCollisionPolicy = 'stock-c12' | 'derived-convex-hull' | 'derived-trimesh';

export interface HousePiece extends PlacedPiece {
  readonly opening?: WallOpeningSpec;
  readonly roofStyle?: RoofStyle;
  readonly collisionPolicy?: SkinCollisionPolicy;
}

export interface PlacedGlbProp {
  readonly id: string;
  /** Filename inside `/public/glb/` (e.g. `"armchair_club_leather.glb"`). */
  readonly file: string;
  /** World-space bottom-grounded position `[x, y, z]` in SI metres. */
  readonly position: readonly [number, number, number];
  /** Yaw rotation around `+Y` in radians. */
  readonly yawRad: number;
  /** Optional uniform scale multiplier (`1` by default). */
  readonly scale?: number;
  /** If true, Scramble / Auto-Furnish preserves this user-pinned prop. */
  readonly pinned?: boolean;
  /** Optional ID of supporting table/counter prop when stacked on a surface. */
  readonly hostId?: string;
}

export interface SerializedPlacedPiece {
  readonly id: string;
  readonly kind: PieceKind;
  readonly pose: PiecePoseJSON;
  readonly opening?: WallOpeningSpec;
  readonly roofStyle?: RoofStyle;
  readonly collisionPolicy?: SkinCollisionPolicy;
}

export interface HouseRecipeJSON {
  readonly version: 1;
  readonly name: string;
  readonly pieces: readonly SerializedPlacedPiece[];
  readonly props?: readonly PlacedGlbProp[];
}

export type ColliderShapeKind = 'box' | 'sphere' | 'cylinder' | 'capsule' | 'convexHull' | 'trimesh';
export type JointKindChoice = 'none' | 'revolute' | 'prismatic' | 'fixed';
export type JointDriveChoice = 'none' | 'position' | 'velocity';

export interface NodePhysicsTag {
  enabled: boolean;
  bodyMode: 'static' | 'dynamic';
  mass: number;
  colliderKind: ColliderShapeKind;
  jointKind: JointKindChoice;
  connectedNodeName: string;
  axis: [number, number, number];
  hasLimits: boolean;
  limits: [number, number];
  driveMode: JointDriveChoice;
  positionTarget: number;
  velocityTarget: number;
  stiffness: number;
  damping: number;
  maxForce?: number;
  role: string;
}

const DEFAULT_TAG_AXIS = Object.freeze([0, 1, 0]) as unknown as [number, number, number];
const DEFAULT_TAG_LIMITS = Object.freeze([0, Number((Math.PI / 2).toFixed(4))]) as unknown as [number, number];

export const DEFAULT_NODE_PHYSICS_TAG: NodePhysicsTag = Object.freeze<NodePhysicsTag>({
  enabled: true,
  bodyMode: 'static',
  mass: 12,
  colliderKind: 'box',
  jointKind: 'none',
  connectedNodeName: 'Structure_Static',
  axis: DEFAULT_TAG_AXIS,
  hasLimits: true,
  limits: DEFAULT_TAG_LIMITS,
  driveMode: 'none',
  positionTarget: 0,
  velocityTarget: 0,
  stiffness: 160,
  damping: 18,
  role: '',
});

/** Creates a fresh mutable `NodePhysicsTag` cloning `axis` and `limits` tuples from `DEFAULT_NODE_PHYSICS_TAG`. */
export function cloneDefaultNodePhysicsTag(overrides?: Partial<NodePhysicsTag>): NodePhysicsTag {
  const merged = overrides ? { ...DEFAULT_NODE_PHYSICS_TAG, ...overrides } : { ...DEFAULT_NODE_PHYSICS_TAG };
  return {
    ...merged,
    axis: Array.isArray(merged.axis) ? ([...merged.axis] as [number, number, number]) : merged.axis,
    limits: Array.isArray(merged.limits) ? ([...merged.limits] as [number, number]) : merged.limits,
  };
}

export type QuarterTurnSteps = 0 | 1 | 2 | 3;

export interface ImportNormalizeSpec {
  rot90: [QuarterTurnSteps, QuarterTurnSteps, QuarterTurnSteps];
  /** Target horizontal footprint span in 3.0m C12 modules (`0` preserves native SI meter scale). */
  targetModules: number;
}

export interface CollisionPolicySummary {
  readonly pieceId: string;
  readonly policy: SkinCollisionPolicy | 'authored';
}

export interface GlbExportSummary {
  readonly byteLength: number;
  readonly valid: boolean;
  readonly reasons: readonly string[];
  readonly extensionsUsed: readonly string[];
  readonly bodyCount: number;
  readonly jointCount: number;
  readonly colliderCount: number;
  readonly collisionPolicies: readonly CollisionPolicySummary[];
  readonly manifestJson: string;
}

export interface SettlementSummary {
  readonly tier: SettlementTier;
  readonly seed: number;
  readonly buildingCount: number;
  readonly streetCount: number;
  readonly pieceCount: number;
  readonly drawCalls: number;
}
