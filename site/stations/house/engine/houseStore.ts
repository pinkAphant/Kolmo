import * as THREE from 'three';
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  SIDE_METRES,
  latticePose,
  planSettlement,
  wrapYaw,
  type PieceKind,
  type SettlementTier,
  type Socket,
} from '@khr3/c12';
import {
  DEFAULT_NODE_PHYSICS_TAG,
  DEFAULT_WALL_OPENING,
  type BuildEditMode,
  type C12SkinThemeId,
  type FloorplanCutawayMode,
  type FurnishThemeId,
  type GlbExportSummary,
  type HousePiece,
  type HouseWorkspace,
  type ImportNormalizeSpec,
  type InteriorStyleId,
  type NodePhysicsTag,
  type PlacedGlbProp,
  type QuarterTurnSteps,
  type RoofStyle,
  type WallOpeningSpec,
} from '../types/houseSchema';
import {
  analyzeFloorplanRooms,
  autoFurnishFloorplan,
  summarizeRoomsForAi,
  type AiDirectorRoomPlan,
} from './autoFurnishEngine';
import { ensureSceneCadAttributes } from './cad/cadOps';
import { attachRgb555CadShader, getSharedRgb555Textures } from './cad/rgb555Materials';
import { clampWallOpening } from './c12Geometries';
import { ensureGlbCatalogLoaded, getGlbCatalogItem } from './glbCatalog';
import { fetchPropGlbBuffer } from './glbPropLoader';
import {
  buildProperCubicRotationMatrix4,
  inspectGlbKhrMetadata,
  normalizeImportedHouseScene,
  type ParsedGltfPhysicsExtract,
} from './houseExporter';
import {
  HOUSE_PRESET_RECIPES,
  createSplineRoad,
  deserializeHouseRecipe,
  evaluatePaperPlacement,
  sameEdgePose,
  snapPaperPose,
} from './houseRecipes';
import { disposeObjectTree } from './dispose';
import { LatestOperationGate } from './asyncOperations';

export { useShallow };

const disposeGroup = disposeObjectTree;

function inferDefaultNodeTag(meshName: string): NodePhysicsTag {
  const lower = meshName.toLowerCase();
  if (/door|gate|shutter|cabdoor/.test(lower)) {
    return {
      ...DEFAULT_NODE_PHYSICS_TAG,
      bodyMode: 'dynamic',
      mass: 24,
      jointKind: 'revolute',
      axis: [0, 1, 0],
      hasLimits: true,
      limits: [0, Number((Math.PI / 2).toFixed(4))],
      driveMode: 'position',
      positionTarget: 0,
      stiffness: 160,
      damping: 18,
      role: 'door',
    };
  }
  if (/window|sash|bay|garage/.test(lower)) {
    return {
      ...DEFAULT_NODE_PHYSICS_TAG,
      bodyMode: 'dynamic',
      mass: 10,
      jointKind: 'prismatic',
      axis: [0, 1, 0],
      hasLimits: true,
      limits: [0, 0.85],
      driveMode: 'position',
      positionTarget: 0,
      stiffness: 200,
      damping: 22,
      role: 'window',
    };
  }
  if (/rotor|blade|mill|fan|wheel/.test(lower)) {
    return {
      ...DEFAULT_NODE_PHYSICS_TAG,
      bodyMode: 'dynamic',
      mass: 14,
      jointKind: 'revolute',
      axis: [0, 0, 1],
      hasLimits: false,
      driveMode: 'velocity',
      velocityTarget: 2.2,
      stiffness: 0,
      damping: 12,
      role: 'rotor',
    };
  }
  if (/vane|swing|chime|pendulum/.test(lower)) {
    const isYaw = /vane/.test(lower);
    return {
      ...DEFAULT_NODE_PHYSICS_TAG,
      bodyMode: 'dynamic',
      mass: 4,
      jointKind: 'revolute',
      axis: isYaw ? [0, 1, 0] : [1, 0, 0],
      hasLimits: !isYaw,
      limits: [-0.85, 0.85],
      driveMode: 'none',
      stiffness: 0,
      damping: 0.6,
      role: isYaw ? 'vane' : 'pendulum',
    };
  }
  return { ...DEFAULT_NODE_PHYSICS_TAG };
}

const MAX_HISTORY = 40;

export interface HouseHistorySnapshot {
  readonly pieces: HousePiece[];
  readonly props: PlacedGlbProp[];
}

function pushHistory(
  stack: readonly HouseHistorySnapshot[],
  pieces: HousePiece[],
  props: PlacedGlbProp[],
): HouseHistorySnapshot[] {
  return [...stack.slice(-(MAX_HISTORY - 1)), { pieces, props }];
}

function wrapAngleRad(rad: number): number {
  let r = rad % (Math.PI * 2);
  if (r > Math.PI) r -= Math.PI * 2;
  if (r <= -Math.PI) r += Math.PI * 2;
  return Number(r.toFixed(5));
}

export interface HouseStoreState {
  workspace: HouseWorkspace;
  walkSource: 'c12' | 'imported';

  buildMode: BuildEditMode;
  cutawayMode: FloorplanCutawayMode;
  activeStorey: number | 'all';

  recipeName: string;
  pieces: HousePiece[];
  props: PlacedGlbProp[];
  undoStack: HouseHistorySnapshot[];
  redoStack: HouseHistorySnapshot[];
  nextPieceSeq: number;
  nextPropSeq: number;

  selectedKind: PieceKind;
  snapSpin: number;
  openingDraft: WallOpeningSpec;
  roofStyle: RoofStyle;
  skinTheme: C12SkinThemeId;
  interiorStyle: InteriorStyleId;
  deleteMode: boolean;
  doorsOpen: boolean;

  selectedCatalogFile: string | null;
  selectedPropId: string | null;
  propSnapDeg: 15 | 30 | 90;
  propDraftYawRad: number;
  furnishTheme: FurnishThemeId;
  scrambleSeed: number;
  furnishBusy: boolean;

  pieceSkins: Partial<Record<PieceKind, THREE.Group>>;
  pieceSkinNames: Partial<Record<PieceKind, string>>;

  settlementTier: SettlementTier;
  settlementSeed: number;
  roadCurveM: number;

  importedRawRoot: THREE.Group | null;
  importedKhrExtract: ParsedGltfPhysicsExtract | null;
  importedEmbeddedRecipe: HousePiece[] | null;
  importedEmbeddedProps: PlacedGlbProp[] | null;
  importedEmbeddedRecipeName: string | null;
  importedScene: THREE.Group | null;
  importedFileName: string | null;
  importedMeshNames: string[];
  importedSizeM: [number, number, number];
  importNormalize: ImportNormalizeSpec;
  nodeTags: Record<string, NodePhysicsTag>;
  selectedNodeName: string | null;

  physicsDebug: boolean;
  pilotKind: 'male' | 'female';
  manifestOpen: boolean;
  recipeModalOpen: boolean;
  lastExport: GlbExportSummary | null;
  statusMessage: string | null;

  setWorkspace: (ws: HouseWorkspace) => void;
  setBuildMode: (mode: BuildEditMode) => void;
  setCutawayMode: (mode: FloorplanCutawayMode) => void;
  cycleCutawayMode: () => void;
  setActiveStorey: (storey: number | 'all') => void;

  setSelectedKind: (kind: PieceKind) => void;
  cycleSnapSpin: (delta?: number) => void;
  updateOpeningDraft: (patch: Partial<WallOpeningSpec>) => void;
  setRoofStyle: (roofStyle: RoofStyle) => void;
  setSkinTheme: (skinTheme: C12SkinThemeId) => void;
  setInteriorStyle: (interiorStyle: InteriorStyleId) => void;
  setDeleteMode: (deleteMode: boolean) => void;
  toggleDoorsOpen: () => void;

  setSelectedCatalogFile: (file: string | null) => void;
  selectProp: (propId: string | null) => void;
  setPropSnapDeg: (deg: 15 | 30 | 90) => void;
  rotatePropDraftOrSelected: (deltaSteps?: number) => void;
  placeCatalogProp: (
    file: string,
    position: [number, number, number],
    yawRad: number,
    hostId?: string,
  ) => PlacedGlbProp;
  movePlacedProp: (
    id: string,
    position: [number, number, number],
    yawRad?: number,
    hostId?: string | null,
  ) => void;
  togglePinProp: (id: string) => void;
  duplicateProp: (id: string) => void;
  removePropById: (id: string) => void;
  clearProps: (keepPinned?: boolean) => void;

  setFurnishTheme: (theme: FurnishThemeId) => void;
  scrambleFurnish: () => Promise<void>;
  runAiDirectorFurnish: (promptText: string) => Promise<void>;
  applyCatalogGlbAsSkin: (file: string, targetKind?: PieceKind) => Promise<void>;

  snapPieceAtSocket: (socket: Socket) => { ok: boolean; reason: string };
  placeOnGroundGrid: (xM: number, zM: number) => { ok: boolean; reason: string };
  clickExistingPiece: (id: string) => void;
  removePieceById: (id: string) => void;
  undo: () => void;
  redo: () => void;

  bindSkinFileToKind: (kind: PieceKind, file: File) => Promise<void>;
  bindImportedToSelectedKind: () => void;
  clearSkinForKind: (kind: PieceKind) => void;

  loadPresetRecipe: (presetId: string) => void;
  loadRecipeJsonText: (jsonText: string) => void;
  setRecipeName: (recipeName: string) => void;
  clearPieces: () => void;

  setSettlementTier: (tier: SettlementTier) => void;
  setSettlementSeed: (seed: number) => void;
  rerollSettlementSeed: () => void;
  setRoadCurveM: (curveM: number) => void;

  ingestImportFile: (file: File) => Promise<void>;
  ingestGlbBuffer: (buffer: ArrayBuffer, fileName?: string) => Promise<void>;
  updateImportNormalize: (patch: Partial<ImportNormalizeSpec>) => void;
  rotateImportAxis90: (axisIdx: 0 | 1 | 2) => void;
  selectImportedNode: (nodeName: string | null) => void;
  updateNodeTag: (nodeName: string, patch: Partial<NodePhysicsTag>) => void;
  restoreEmbeddedRecipeToBuild: () => boolean;
  bakeSettlementIntoBuild: () => void;
  clearImportedScene: () => void;

  togglePhysicsDebug: () => void;
  setPilotKind: (kind: 'male' | 'female') => void;
  setManifestOpen: (open: boolean) => void;
  setRecipeModalOpen: (open: boolean) => void;
  setLastExport: (summary: GlbExportSummary | null, statusMessage?: string | null) => void;
  setStatusMessage: (statusMessage: string | null) => void;
}

const DEFAULT_PRESET = HOUSE_PRESET_RECIPES[2] ?? HOUSE_PRESET_RECIPES[0];
const INITIAL_PIECES = DEFAULT_PRESET.build();
const importOperationGate = new LatestOperationGate();
const fileCompileGate = new LatestOperationGate();
const furnishOperationGate = new LatestOperationGate();
const skinOperationGates = new Map<PieceKind, LatestOperationGate>();

function skinGateFor(kind: PieceKind): LatestOperationGate {
  let gate = skinOperationGates.get(kind);
  if (!gate) {
    gate = new LatestOperationGate();
    skinOperationGates.set(kind, gate);
  }
  return gate;
}

function cloneMaterialWithTextures(material: THREE.Material): THREE.Material {
  const cloned = material.clone();
  for (const [key, value] of Object.entries(cloned)) {
    if (value && typeof value === 'object' && (value as THREE.Texture).isTexture) {
      (cloned as unknown as Record<string, unknown>)[key] = (value as THREE.Texture).clone();
    }
  }
  return cloned;
}

function decorateSkinRootForCad(root: THREE.Group, kind: PieceKind, heightM: number): void {
  const isTopDatumSlab =
    kind === 'FoundationSquare' ||
    kind === 'FoundationTriangle' ||
    kind === 'Floor' ||
    kind === 'FloorTriangle' ||
    kind === 'Street';
  if (isTopDatumSlab && heightM > 0.01) {
    for (const child of root.children) {
      child.position.y -= heightM;
    }
  }
  ensureSceneCadAttributes(root);
  const { albedoMap, roughnessMap } = getSharedRgb555Textures();
  const seen = new Set<THREE.Material>();
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    obj.castShadow = true;
    obj.receiveShadow = true;
    const list = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of list) {
      if (!m || seen.has(m)) continue;
      seen.add(m);
      m.shadowSide = THREE.FrontSide;
      if (m instanceof THREE.MeshStandardMaterial) {
        if (!m.map) {
          m.map = albedoMap;
          m.roughnessMap = roughnessMap;
        }
        attachRgb555CadShader(m, { inkStrength: 0.24 });
      }
    }
  });
}

export const useHouseStore = create<HouseStoreState>()((set, get) => ({
  workspace: 'build',
  walkSource: 'c12',

  buildMode: 'structure',
  cutawayMode: 'full',
  activeStorey: 'all',

  recipeName: DEFAULT_PRESET.name,
  pieces: INITIAL_PIECES,
  props: [],
  undoStack: [],
  redoStack: [],
  nextPieceSeq: INITIAL_PIECES.length + 1,
  nextPropSeq: 1,

  selectedKind: 'FoundationTriangle',
  snapSpin: 0,
  openingDraft: DEFAULT_WALL_OPENING,
  roofStyle: 'gable',
  skinTheme: DEFAULT_PRESET.recommendedSkin,
  interiorStyle: DEFAULT_PRESET.recommendedInterior,
  deleteMode: false,
  doorsOpen: false,

  selectedCatalogFile: null,
  selectedPropId: null,
  propSnapDeg: 15,
  propDraftYawRad: 0,
  furnishTheme: 'auto',
  scrambleSeed: 101,
  furnishBusy: false,

  pieceSkins: {},
  pieceSkinNames: {},

  settlementTier: 'village',
  settlementSeed: 42,
  roadCurveM: 18,

  importedRawRoot: null,
  importedKhrExtract: null,
  importedEmbeddedRecipe: null,
  importedEmbeddedProps: null,
  importedEmbeddedRecipeName: null,
  importedScene: null,
  importedFileName: null,
  importedMeshNames: [],
  importedSizeM: [0, 0, 0],
  importNormalize: { rot90: [0, 0, 0], targetModules: 1 },
  nodeTags: {},
  selectedNodeName: null,

  physicsDebug: false,
  pilotKind: 'male',
  manifestOpen: false,
  recipeModalOpen: false,
  lastExport: null,
  statusMessage: null,

  setWorkspace: (workspace) =>
    set((s) => ({
      workspace,
      walkSource:
        workspace === 'walk'
          ? s.workspace === 'import' && s.importedScene
            ? 'imported'
            : s.walkSource === 'imported' && s.importedScene
              ? 'imported'
              : 'c12'
          : workspace === 'import'
            ? 'imported'
            : workspace === 'build'
              ? 'c12'
              : s.walkSource,
      statusMessage: null,
    })),

  setBuildMode: (buildMode) =>
    set((s) => ({
      buildMode,
      deleteMode: false,
      ...(buildMode === 'furnish' && s.cutawayMode === 'full' ? { cutawayMode: 'cutaway' as const } : null),
      ...(buildMode === 'structure' ? { selectedCatalogFile: null, selectedPropId: null } : null),
    })),

  setCutawayMode: (cutawayMode) => set({ cutawayMode }),
  cycleCutawayMode: () =>
    set((s) => ({
      cutawayMode: s.cutawayMode === 'full' ? 'cutaway' : s.cutawayMode === 'cutaway' ? 'plan' : 'full',
    })),
  setActiveStorey: (activeStorey) => set({ activeStorey }),

  setSelectedKind: (selectedKind) =>
    set({ selectedKind, buildMode: 'structure', deleteMode: false, selectedCatalogFile: null }),
  cycleSnapSpin: (delta = 1) => set((s) => ({ snapSpin: (s.snapSpin + delta + 12) % 12 })),
  updateOpeningDraft: (patch) =>
    set((s) => ({ openingDraft: clampWallOpening({ ...s.openingDraft, ...patch }) })),
  setRoofStyle: (roofStyle) => set({ roofStyle }),
  setSkinTheme: (skinTheme) => set({ skinTheme, lastExport: null }),
  setInteriorStyle: (interiorStyle) => set({ interiorStyle, lastExport: null }),
  setDeleteMode: (deleteMode) =>
    set((s) => ({
      deleteMode,
      ...(deleteMode ? { selectedCatalogFile: null, selectedPropId: null } : null),
    })),
  toggleDoorsOpen: () => set((s) => ({ doorsOpen: !s.doorsOpen })),

  setSelectedCatalogFile: (file) =>
    set((s) => ({
      buildMode: 'furnish',
      deleteMode: false,
      selectedCatalogFile: s.selectedCatalogFile === file ? null : file,
      selectedPropId: null,
    })),

  selectProp: (selectedPropId) =>
    set((s) => ({
      selectedPropId,
      ...(selectedPropId ? { selectedCatalogFile: null, deleteMode: false } : null),
    })),

  setPropSnapDeg: (propSnapDeg) => set({ propSnapDeg }),

  rotatePropDraftOrSelected: (deltaSteps = 1) => {
    const s = get();
    const stepRad = (s.propSnapDeg * Math.PI) / 180;
    if (s.selectedPropId && !s.selectedCatalogFile) {
      const target = s.props.find((p) => p.id === s.selectedPropId);
      if (!target) return;
      const nextYaw = wrapAngleRad(target.yawRad + deltaSteps * stepRad);
      s.movePlacedProp(target.id, [...target.position] as [number, number, number], nextYaw, target.hostId);
      return;
    }
    set({ propDraftYawRad: wrapAngleRad(s.propDraftYawRad + deltaSteps * stepRad) });
  },

  placeCatalogProp: (file, position, yawRad, hostId) => {
    const s = get();
    const id = `prop_${s.nextPropSeq}`;
    const created: PlacedGlbProp = {
      id,
      file,
      position: [
        Number(position[0].toFixed(4)),
        Number(position[1].toFixed(4)),
        Number(position[2].toFixed(4)),
      ],
      yawRad: wrapAngleRad(yawRad),
      ...(hostId ? { hostId } : null),
    };
    const nextProps = [...s.props, created];
    const meta = getGlbCatalogItem(file);
    set({
      undoStack: pushHistory(s.undoStack, s.pieces, s.props),
      redoStack: [],
      props: nextProps,
      nextPropSeq: s.nextPropSeq + 1,
      lastExport: null,
      statusMessage: `Placed ${meta?.label ?? file} (${nextProps.length} items)`,
    });
    return created;
  },

  movePlacedProp: (id, position, yawRad, hostId) =>
    set((s) => {
      const existing = s.props.find((p) => p.id === id);
      if (!existing) return {};
      const nextPos: [number, number, number] = [
        Number(position[0].toFixed(4)),
        Number(position[1].toFixed(4)),
        Number(position[2].toFixed(4)),
      ];
      const nextYaw = yawRad !== undefined ? wrapAngleRad(yawRad) : existing.yawRad;
      const dx = nextPos[0] - existing.position[0];
      const dy = nextPos[1] - existing.position[1];
      const dz = nextPos[2] - existing.position[2];
      const dYaw = nextYaw - existing.yawRad;
      const cosD = Math.cos(dYaw);
      const sinD = Math.sin(dYaw);

      const nextHostId = hostId === null ? undefined : hostId !== undefined ? hostId : existing.hostId;

      const nextProps = s.props.map((p) => {
        if (p.id === id) {
          const updated: PlacedGlbProp = {
            id: p.id,
            file: p.file,
            position: nextPos,
            yawRad: nextYaw,
            ...(p.scale !== undefined ? { scale: p.scale } : null),
            ...(p.pinned ? { pinned: true } : null),
            ...(nextHostId ? { hostId: nextHostId } : null),
          };
          return updated;
        }
        // Carry any stacked tabletop items along with their host surface!
        if (p.hostId === id) {
          const rx = p.position[0] - existing.position[0];
          const rz = p.position[2] - existing.position[2];
          const rotX = rx * cosD + rz * sinD;
          const rotZ = -rx * sinD + rz * cosD;
          return {
            ...p,
            position: [
              Number((existing.position[0] + dx + rotX).toFixed(4)),
              Number((p.position[1] + dy).toFixed(4)),
              Number((existing.position[2] + dz + rotZ).toFixed(4)),
            ] as const,
            yawRad: wrapAngleRad(p.yawRad + dYaw),
          };
        }
        return p;
      });

      return {
        undoStack: pushHistory(s.undoStack, s.pieces, s.props),
        redoStack: [],
        props: nextProps,
        lastExport: null,
      };
    }),

  togglePinProp: (id) =>
    set((s) => {
      const target = s.props.find((p) => p.id === id);
      if (!target) return {};
      const nextPinned = !target.pinned;
      const nextProps = s.props.map((p) => (p.id === id ? { ...p, pinned: nextPinned } : p));
      return {
        undoStack: pushHistory(s.undoStack, s.pieces, s.props),
        redoStack: [],
        props: nextProps,
        statusMessage: nextPinned ? 'Pinned item (preserved during Scramble)' : 'Unpinned item',
      };
    }),

  duplicateProp: (id) =>
    set((s) => {
      const target = s.props.find((p) => p.id === id);
      if (!target) return {};
      const meta = getGlbCatalogItem(target.file);
      const shiftM = Math.max(0.28, (meta?.widthM ?? 0.5) * 0.65);
      const copyId = `prop_${s.nextPropSeq}`;
      const c = Math.cos(target.yawRad);
      const sn = Math.sin(target.yawRad);
      const copy: PlacedGlbProp = {
        ...target,
        id: copyId,
        position: [
          Number((target.position[0] + shiftM * c).toFixed(4)),
          target.position[1],
          Number((target.position[2] - shiftM * sn).toFixed(4)),
        ],
        pinned: false,
      };
      const nextProps = [...s.props, copy];
      return {
        undoStack: pushHistory(s.undoStack, s.pieces, s.props),
        redoStack: [],
        props: nextProps,
        nextPropSeq: s.nextPropSeq + 1,
        selectedPropId: copyId,
        selectedCatalogFile: null,
        lastExport: null,
        statusMessage: `Duplicated ${meta?.label ?? target.file}`,
      };
    }),

  removePropById: (id) =>
    set((s) => {
      if (!s.props.some((p) => p.id === id)) return {};
      const nextProps = s.props
        .filter((p) => p.id !== id)
        .map((p) => (p.hostId === id ? { ...p, hostId: undefined } : p));
      return {
        undoStack: pushHistory(s.undoStack, s.pieces, s.props),
        redoStack: [],
        props: nextProps,
        selectedPropId: s.selectedPropId === id ? null : s.selectedPropId,
        lastExport: null,
        statusMessage: `${nextProps.length} interior items`,
      };
    }),

  clearProps: (keepPinned = true) =>
    set((s) => {
      const remaining = keepPinned ? s.props.filter((p) => p.pinned) : [];
      if (remaining.length === s.props.length) return {};
      return {
        undoStack: pushHistory(s.undoStack, s.pieces, s.props),
        redoStack: [],
        props: remaining,
        selectedPropId: remaining.some((p) => p.id === s.selectedPropId) ? s.selectedPropId : null,
        lastExport: null,
        statusMessage:
          remaining.length > 0
            ? `Cleared unpinned items (${remaining.length} pinned kept)`
            : 'Cleared all interior items',
      };
    }),

  setFurnishTheme: (furnishTheme) => set({ furnishTheme }),

  scrambleFurnish: async () => {
    const token = furnishOperationGate.begin();
    set({ furnishBusy: true, statusMessage: 'Solving room layout…' });
    try {
      const catalog = await ensureGlbCatalogLoaded();
      if (!furnishOperationGate.isCurrent(token)) return;
      const s = get();
      const nextSeed = (((s.scrambleSeed * 1664525 + 1013904223) >>> 0) % 999983) + 1;
      const seqBase = s.nextPropSeq;
      const res = autoFurnishFloorplan(s.pieces, catalog, {
        seed: nextSeed,
        theme: s.furnishTheme,
        skinTheme: s.skinTheme,
        existingProps: s.props,
        nextIdPrefix: `prop_s${seqBase}`,
      });
      set({
        furnishBusy: false,
        buildMode: 'furnish',
        cutawayMode: s.cutawayMode === 'full' ? 'cutaway' : s.cutawayMode,
        scrambleSeed: nextSeed,
        undoStack: pushHistory(s.undoStack, s.pieces, s.props),
        redoStack: [],
        props: res.props,
        nextPropSeq: seqBase + res.placedCount + 1,
        selectedPropId: null,
        selectedCatalogFile: null,
        lastExport: null,
        statusMessage:
          res.rooms.length === 0
            ? 'Place 3m floor pads first to furnish rooms'
            : `Scrambled ${res.placedCount} GLB items across ${res.rooms.length} room${res.rooms.length === 1 ? '' : 's'}${
                res.preservedPinnedCount > 0 ? ` · ${res.preservedPinnedCount} pinned kept` : ''
              }`,
      });
    } catch (err) {
      if (furnishOperationGate.isCurrent(token)) {
        set({
          furnishBusy: false,
          statusMessage: `Auto-furnish failed: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }
  },

  runAiDirectorFurnish: async (promptText) => {
    const token = furnishOperationGate.begin();
    set({ furnishBusy: true, statusMessage: 'AI Director curating room ensembles…' });
    try {
      const catalog = await ensureGlbCatalogLoaded();
      if (!furnishOperationGate.isCurrent(token)) return;
      const s = get();
      const { rooms } = analyzeFloorplanRooms(s.pieces, s.skinTheme);
      if (rooms.length === 0) {
        set({ furnishBusy: false, statusMessage: 'Place 3m floor pads first before running AI Director' });
        return;
      }

      const response = await fetch('/api/ai-furnish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: promptText.trim(),
          theme: s.furnishTheme,
          rooms: summarizeRoomsForAi(rooms),
        }),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        error?: string;
        conceptTitle?: string;
        rooms?: AiDirectorRoomPlan[];
      };

      if (!furnishOperationGate.isCurrent(token)) return;

      if (!response.ok) {
        throw new Error(payload.error || `AI Director request failed (${response.status})`);
      }

      const cur = get();
      const nextSeed = (((cur.scrambleSeed * 1664525 + 1013904223) >>> 0) % 999983) + 1;
      const seqBase = cur.nextPropSeq;
      const solved = autoFurnishFloorplan(cur.pieces, catalog, {
        seed: nextSeed,
        theme: cur.furnishTheme,
        skinTheme: cur.skinTheme,
        existingProps: cur.props,
        aiRoomPlans: payload.rooms ?? [],
        nextIdPrefix: `prop_ai${seqBase}`,
      });

      set({
        furnishBusy: false,
        buildMode: 'furnish',
        cutawayMode: cur.cutawayMode === 'full' ? 'cutaway' : cur.cutawayMode,
        scrambleSeed: nextSeed,
        undoStack: pushHistory(cur.undoStack, cur.pieces, cur.props),
        redoStack: [],
        props: solved.props,
        nextPropSeq: seqBase + solved.placedCount + 1,
        selectedPropId: null,
        selectedCatalogFile: null,
        lastExport: null,
        statusMessage: `${payload.conceptTitle || 'AI Interior'} · ${solved.placedCount} items in ${solved.rooms.length} room${
          solved.rooms.length === 1 ? '' : 's'
        }`,
      });
    } catch (err) {
      if (furnishOperationGate.isCurrent(token)) {
        set({
          furnishBusy: false,
          statusMessage: `AI Director error: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }
  },

  applyCatalogGlbAsSkin: async (file, targetKind) => {
    const meta = getGlbCatalogItem(file);
    const kind = targetKind ?? meta?.skinPieceKind ?? get().selectedKind;
    const gate = skinGateFor(kind);
    const token = gate.begin();
    let loadedScene: THREE.Group | null = null;
    try {
      set({ statusMessage: `Binding ${file} to ${kind}…` });
      const buffer = await fetchPropGlbBuffer(file);
      if (!gate.isCurrent(token)) return;
      const loader = new GLTFLoader();
      const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
        loader.parse(buffer.slice(0), '/glb/', (res) => resolve(res), (err) => reject(err));
      });
      loadedScene = gltf.scene;
      if (!gate.isCurrent(token)) {
        disposeGroup(loadedScene);
        loadedScene = null;
        return;
      }
      // Preserve native 1:1 SI scale for C12 3m catalog skins (`targetModules: 0`), else fit to 1 C12 module
      const isNativeC12 = Boolean(meta?.skinPieceKind);
      const normalized = normalizeImportedHouseScene(loadedScene, {
        rot90: [0, 0, 0],
        targetModules: isNativeC12 ? 0 : 1,
      });
      disposeGroup(loadedScene, { disposeTextures: false });
      loadedScene = null;
      if (!gate.isCurrent(token)) {
        disposeGroup(normalized.root);
        return;
      }
      decorateSkinRootForCad(normalized.root, kind, normalized.sizeM[1]);
      const prev = get().pieceSkins[kind];
      set((s) => ({
        pieceSkins: { ...s.pieceSkins, [kind]: normalized.root },
        pieceSkinNames: { ...s.pieceSkinNames, [kind]: file },
        lastExport: null,
        statusMessage: `Bound ${meta?.label ?? file} to ${kind}`,
      }));
      disposeGroup(prev);
    } catch (err) {
      disposeGroup(loadedScene);
      if (gate.isCurrent(token)) {
        set({ statusMessage: `Skin load failed: ${err instanceof Error ? err.message : String(err)}` });
      }
    }
  },

  snapPieceAtSocket: (socket) => {
    const s = get();
    const pose = snapPaperPose(s.selectedKind, socket, s.snapSpin);
    const { duplicate, replaceIds } = evaluatePaperPlacement(s.pieces, s.selectedKind, pose);
    if (duplicate) {
      set({ statusMessage: `${s.selectedKind} already placed here` });
      return { ok: false, reason: 'duplicate' };
    }

    let seq = s.nextPieceSeq;
    const replaceSet = new Set(replaceIds);
    const nextPieces: HousePiece[] = s.pieces.filter((p) => !replaceSet.has(p.id));
    const opening =
      s.selectedKind === 'Doorway' || s.selectedKind === 'DoorLeaf'
        ? clampWallOpening(s.openingDraft)
        : undefined;
    const roofStyle =
      (s.selectedKind === 'Roof' || s.selectedKind === 'RoofTriangle') && s.roofStyle !== 'flat'
        ? s.roofStyle
        : undefined;

    nextPieces.push({
      id: `p_${seq++}`,
      kind: s.selectedKind,
      pose,
      ...(opening ? { opening } : null),
      ...(roofStyle ? { roofStyle } : null),
    });

    if (s.selectedKind === 'Doorway' && s.openingDraft.panelMode !== 'open') {
      const leafPose = snapPaperPose('DoorLeaf', socket, s.snapSpin);
      const filtered = nextPieces.filter(
        (p) => !(p.kind === 'DoorLeaf' && sameEdgePose(p.pose, leafPose)),
      );
      filtered.push({
        id: `p_${seq++}`,
        kind: 'DoorLeaf',
        pose: leafPose,
        opening: clampWallOpening(s.openingDraft),
      });
      set({
        undoStack: pushHistory(s.undoStack, s.pieces, s.props),
        redoStack: [],
        pieces: filtered,
        nextPieceSeq: seq,
        lastExport: null,
        statusMessage: `${filtered.length} pieces`,
      });
      return { ok: true, reason: '' };
    }

    set({
      undoStack: pushHistory(s.undoStack, s.pieces, s.props),
      redoStack: [],
      pieces: nextPieces,
      nextPieceSeq: seq,
      lastExport: null,
      statusMessage: `${nextPieces.length} pieces`,
    });
    return { ok: true, reason: '' };
  },

  placeOnGroundGrid: (xM, zM) => {
    const s = get();
    if (
      s.selectedKind !== 'FoundationSquare' &&
      s.selectedKind !== 'FoundationTriangle' &&
      s.selectedKind !== 'Street'
    ) {
      return { ok: false, reason: 'Select Square Pad, Tri Pad, or Street to place on open ground' };
    }
    const groundKind = s.selectedKind;
    const xSteps = Math.round(xM / SIDE_METRES) * 12;
    const zSteps = Math.round(zM / SIDE_METRES) * 12;
    const pose = latticePose(xSteps, zSteps, wrapYaw(s.snapSpin));
    const { duplicate } = evaluatePaperPlacement(s.pieces, groundKind, pose);
    if (duplicate) return { ok: false, reason: 'duplicate' };

    const seq = s.nextPieceSeq;
    const nextPieces: HousePiece[] = [...s.pieces, { id: `p_${seq}`, kind: groundKind, pose }];
    set({
      undoStack: pushHistory(s.undoStack, s.pieces, s.props),
      redoStack: [],
      pieces: nextPieces,
      nextPieceSeq: seq + 1,
      lastExport: null,
      statusMessage: `${nextPieces.length} pieces`,
    });
    return { ok: true, reason: '' };
  },

  clickExistingPiece: (id) => {
    const s = get();
    if (s.deleteMode) {
      s.removePieceById(id);
      return;
    }
    const hit = s.pieces.find((p) => p.id === id);
    if (!hit) return;

    if (
      (s.selectedKind === 'Doorway' || s.selectedKind === 'Wall') &&
      (hit.kind === 'Wall' || hit.kind === 'Doorway' || hit.kind === 'DoorLeaf')
    ) {
      let seq = s.nextPieceSeq;
      const targetPose = {
        pos: hit.pose.pos,
        yaw: wrapYaw(hit.pose.yaw + (s.snapSpin % 2 !== 0 ? 6 : 0)),
      };
      const stripped = s.pieces.filter(
        (p) =>
          p.id !== hit.id &&
          !((p.kind === 'Wall' || p.kind === 'Doorway' || p.kind === 'DoorLeaf') && sameEdgePose(p.pose, targetPose)),
      );
      if (s.selectedKind === 'Wall') {
        stripped.push({ id: `p_${seq++}`, kind: 'Wall', pose: targetPose });
      } else {
        const opening = clampWallOpening(s.openingDraft);
        stripped.push({ id: `p_${seq++}`, kind: 'Doorway', pose: targetPose, opening });
        if (opening.panelMode !== 'open') {
          stripped.push({ id: `p_${seq++}`, kind: 'DoorLeaf', pose: targetPose, opening });
        }
      }
      set({
        undoStack: pushHistory(s.undoStack, s.pieces, s.props),
        redoStack: [],
        pieces: stripped,
        nextPieceSeq: seq,
        lastExport: null,
        statusMessage: s.selectedKind === 'Doorway' ? 'Updated cutout wall' : 'Replaced with solid wall',
      });
      return;
    }

    if (
      (s.selectedKind === 'Roof' || s.selectedKind === 'RoofTriangle') &&
      hit.kind === s.selectedKind
    ) {
      const yawStep = s.selectedKind === 'Roof' ? 3 : 4;
      const nextPose = { pos: hit.pose.pos, yaw: wrapYaw(hit.pose.yaw + yawStep * s.snapSpin) };
      const nextPieces = s.pieces.map((p) =>
        p.id === hit.id
          ? {
              id: p.id,
              kind: p.kind,
              pose: nextPose,
              ...(s.roofStyle !== 'flat' ? { roofStyle: s.roofStyle } : null),
            }
          : p,
      );
      set({
        undoStack: pushHistory(s.undoStack, s.pieces, s.props),
        redoStack: [],
        pieces: nextPieces,
        lastExport: null,
        statusMessage: `Updated ${s.roofStyle} roof`,
      });
    }
  },

  removePieceById: (id) =>
    set((s) => {
      const target = s.pieces.find((p) => p.id === id);
      if (!target) return {};
      const next = s.pieces.filter((p) => {
        if (p.id === id) return false;
        if (target.kind === 'Doorway' && p.kind === 'DoorLeaf' && sameEdgePose(p.pose, target.pose)) {
          return false;
        }
        return true;
      });
      return {
        undoStack: pushHistory(s.undoStack, s.pieces, s.props),
        redoStack: [],
        pieces: next,
        lastExport: null,
        statusMessage: `${next.length} pieces`,
      };
    }),

  undo: () =>
    set((s) => {
      if (s.undoStack.length === 0) return {};
      const prev = s.undoStack[s.undoStack.length - 1];
      return {
        pieces: prev.pieces,
        props: prev.props,
        selectedPropId: prev.props.some((p) => p.id === s.selectedPropId) ? s.selectedPropId : null,
        undoStack: s.undoStack.slice(0, -1),
        redoStack: [...s.redoStack, { pieces: s.pieces, props: s.props }],
        lastExport: null,
        statusMessage: `Undo (${prev.pieces.length} pcs · ${prev.props.length} items)`,
      };
    }),

  redo: () =>
    set((s) => {
      if (s.redoStack.length === 0) return {};
      const next = s.redoStack[s.redoStack.length - 1];
      return {
        pieces: next.pieces,
        props: next.props,
        selectedPropId: next.props.some((p) => p.id === s.selectedPropId) ? s.selectedPropId : null,
        undoStack: [...s.undoStack, { pieces: s.pieces, props: s.props }],
        redoStack: s.redoStack.slice(0, -1),
        lastExport: null,
        statusMessage: `Redo (${next.pieces.length} pcs · ${next.props.length} items)`,
      };
    }),

  bindSkinFileToKind: async (kind, file) => {
    if (!/\.(glb|gltf)$/i.test(file.name)) {
      set({ statusMessage: 'Drop .glb or .gltf' });
      return;
    }
    const gate = skinGateFor(kind);
    const token = gate.begin();
    let loadedScene: THREE.Group | null = null;
    try {
      const buffer = await file.arrayBuffer();
      const name = file.name;
      const payload = name.toLowerCase().endsWith('.gltf')
        ? new TextDecoder('utf-8').decode(buffer)
        : buffer.slice(0);
      const loader = new GLTFLoader();
      const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
        loader.parse(payload, '', (res) => resolve(res), (err) => reject(err));
      });
      loadedScene = gltf.scene;
      if (!gate.isCurrent(token)) {
        disposeGroup(loadedScene);
        loadedScene = null;
        return;
      }
      const normalized = normalizeImportedHouseScene(loadedScene, { rot90: [0, 0, 0], targetModules: 1 });
      disposeGroup(loadedScene, { disposeTextures: false });
      loadedScene = null;
      if (!gate.isCurrent(token)) {
        disposeGroup(normalized.root);
        return;
      }
      decorateSkinRootForCad(normalized.root, kind, normalized.sizeM[1]);
      const prev = get().pieceSkins[kind];
      set((s) => ({
        pieceSkins: { ...s.pieceSkins, [kind]: normalized.root },
        pieceSkinNames: { ...s.pieceSkinNames, [kind]: name },
        lastExport: null,
        statusMessage: `Bound ${name} to ${kind}`,
      }));
      disposeGroup(prev);
    } catch (err) {
      disposeGroup(loadedScene);
      if (gate.isCurrent(token)) {
        set({ statusMessage: `Skin load failed: ${err instanceof Error ? err.message : String(err)}` });
      }
    }
  },

  bindImportedToSelectedKind: () => {
    const s = get();
    if (!s.importedScene) return;
    skinGateFor(s.selectedKind).invalidate();
    const cloned = s.importedScene.clone(true);
    cloned.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry = obj.geometry.clone();
        obj.material = Array.isArray(obj.material)
          ? obj.material.map(cloneMaterialWithTextures)
          : cloneMaterialWithTextures(obj.material);
      }
    });
    const prev = s.pieceSkins[s.selectedKind];
    set({
      pieceSkins: { ...s.pieceSkins, [s.selectedKind]: cloned },
      pieceSkinNames: { ...s.pieceSkinNames, [s.selectedKind]: s.importedFileName ?? 'custom.glb' },
      workspace: 'build',
      walkSource: 'c12',
      lastExport: null,
      statusMessage: `Bound ${s.importedFileName ?? 'asset'} to ${s.selectedKind}`,
    });
    disposeGroup(prev);
  },

  clearSkinForKind: (kind) => {
    skinGateFor(kind).invalidate();
    const prev = get().pieceSkins[kind];
    set((s) => {
      const nextSkins = { ...s.pieceSkins };
      const nextNames = { ...s.pieceSkinNames };
      delete nextSkins[kind];
      delete nextNames[kind];
      return {
        pieceSkins: nextSkins,
        pieceSkinNames: nextNames,
        lastExport: null,
        statusMessage: `Restored CAD shell for ${kind}`,
      };
    });
    disposeGroup(prev);
  },

  loadPresetRecipe: (presetId) => {
    const preset = HOUSE_PRESET_RECIPES.find((r) => r.id === presetId);
    if (!preset) return;
    const built = preset.build();
    set((s) => ({
      undoStack: pushHistory(s.undoStack, s.pieces, s.props),
      redoStack: [],
      recipeName: preset.name,
      pieces: built,
      props: [],
      nextPieceSeq: built.length + 1,
      selectedPropId: null,
      selectedCatalogFile: null,
      skinTheme: preset.recommendedSkin,
      interiorStyle: preset.recommendedInterior,
      deleteMode: false,
      walkSource: 'c12',
      lastExport: null,
      statusMessage: `${preset.name} (${built.length} pieces)`,
    }));
  },

  loadRecipeJsonText: (jsonText) => {
    const parsed = deserializeHouseRecipe(JSON.parse(jsonText));
    set((s) => ({
      undoStack: pushHistory(s.undoStack, s.pieces, s.props),
      redoStack: [],
      recipeName: parsed.name,
      pieces: parsed.pieces,
      props: parsed.props,
      nextPieceSeq: parsed.pieces.length + 1,
      nextPropSeq: s.nextPropSeq + parsed.props.length + 1,
      selectedPropId: null,
      selectedCatalogFile: null,
      walkSource: 'c12',
      lastExport: null,
      statusMessage:
        parsed.props.length > 0
          ? `${parsed.name} (${parsed.pieces.length} pcs · ${parsed.props.length} items)`
          : `${parsed.name} (${parsed.pieces.length} pieces)`,
    }));
  },

  setRecipeName: (recipeName) => set({ recipeName, lastExport: null }),

  clearPieces: () =>
    set((s) => ({
      undoStack: pushHistory(s.undoStack, s.pieces, s.props),
      redoStack: [],
      recipeName: 'C12 Structure',
      pieces: [],
      props: [],
      nextPieceSeq: 1,
      selectedPropId: null,
      selectedCatalogFile: null,
      deleteMode: false,
      lastExport: null,
      statusMessage: 'Click anywhere on grid to place 3m pads',
    })),

  setSettlementTier: (settlementTier) => set({ settlementTier }),
  setSettlementSeed: (settlementSeed) => set({ settlementSeed }),
  rerollSettlementSeed: () =>
    set((s) => ({ settlementSeed: (((s.settlementSeed * 1664525 + 1013904223) >>> 0) % 9999) + 1 })),
  setRoadCurveM: (roadCurveM) => set({ roadCurveM }),

  ingestGlbBuffer: async (buffer, fileName = 'imported.glb') => {
    const token = importOperationGate.begin();
    let scene: THREE.Group | null = null;
    let normalizedRoot: THREE.Group | null = null;
    try {
      const inspected = await inspectGlbKhrMetadata(buffer.slice(0), inferDefaultNodeTag);
      scene = inspected.scene;
      const { khr } = inspected;
      if (!importOperationGate.isCurrent(token)) {
        disposeGroup(scene);
        scene = null;
        return;
      }

      let embeddedRecipe: HousePiece[] | null = null;
      let embeddedProps: PlacedGlbProp[] | null = null;
      let embeddedName: string | null = null;
      if (khr.c12Recipe) {
        try {
          const parsed = deserializeHouseRecipe(khr.c12Recipe);
          if (parsed.pieces.length > 0) {
            embeddedRecipe = parsed.pieces;
            embeddedProps = parsed.props;
            embeddedName = parsed.name;
          }
        } catch {
          // Ignore malformed non-C12 extras
        }
      }

      const hasAuthoredKhr =
        khr.authoredTagsBySource.size > 0 || Boolean(khr.embeddedNodeTags) || Boolean(embeddedRecipe);
      const normSpec: ImportNormalizeSpec = {
        rot90: [0, 0, 0],
        targetModules: hasAuthoredKhr ? 0 : 1,
      };
      const normalized = normalizeImportedHouseScene(scene, normSpec, khr.preservedPivots);
      normalizedRoot = normalized.root;
      const tags: Record<string, NodePhysicsTag> = {};
      for (const name of normalized.meshNames) {
        tags[name] = inferDefaultNodeTag(name);
      }
      for (const [srcObj, authoredTag] of khr.authoredTagsBySource) {
        const mappedName = normalized.sourceToName.get(srcObj);
        if (mappedName) {
          let connected = authoredTag.connectedNodeName;
          if (connected && connected !== 'Structure_Static') {
            const targetObj = scene.getObjectByName(connected);
            if (targetObj) {
              const directTarget = normalized.sourceToName.get(targetObj);
              if (directTarget) {
                connected = directTarget;
              } else {
                const candidates = new Set<string>();
                targetObj.traverse((sub) => {
                  const candidate = normalized.sourceToName.get(sub);
                  if (candidate) candidates.add(candidate);
                });
                if (candidates.size > 1) {
                  throw new Error(
                    `Joint target "${authoredTag.connectedNodeName}" maps to multiple meshes; select an explicit mesh target.`,
                  );
                }
                if (candidates.size === 1) connected = candidates.values().next().value!;
              }
            }
            if (!normalized.meshNames.includes(connected)) connected = 'Structure_Static';
          }
          tags[mappedName] = { ...authoredTag, connectedNodeName: connected || 'Structure_Static' };
        }
      }
      for (const [name, tag] of Object.entries(khr.embeddedNodeTags ?? {})) {
        if (!normalized.meshNames.includes(name)) {
          throw new Error(`Embedded physics metadata references unknown mesh "${name}".`);
        }
        tags[name] = tag;
      }

      if (!importOperationGate.isCurrent(token)) {
        disposeGroup(scene);
        disposeGroup(normalizedRoot, { disposeTextures: false });
        scene = null;
        normalizedRoot = null;
        return;
      }
      const prev = get();
      set({
        workspace: 'import',
        walkSource: 'imported',
        importedRawRoot: scene,
        importedKhrExtract: khr,
        importedEmbeddedRecipe: embeddedRecipe,
        importedEmbeddedProps: embeddedProps,
        importedEmbeddedRecipeName: embeddedName,
        importedScene: normalized.root,
        importedFileName: fileName,
        importedMeshNames: normalized.meshNames,
        importedSizeM: normalized.sizeM,
        importNormalize: normSpec,
        lastExport: null,
        nodeTags: tags,
        selectedNodeName: normalized.meshNames[0] ?? null,
        statusMessage: embeddedRecipe
          ? `${fileName} (${normalized.meshNames.length} nodes · C12 recipe embedded)`
          : `${fileName} (${normalized.meshNames.length} nodes)`,
      });
      scene = null;
      normalizedRoot = null;
      disposeGroup(prev.importedRawRoot);
      disposeGroup(prev.importedScene, { disposeTextures: false });
    } catch (error) {
      disposeGroup(scene);
      disposeGroup(normalizedRoot, { disposeTextures: false });
      throw error;
    }
  },

  ingestImportFile: async (file) => {
    if (!/\.(glb|gltf)$/i.test(file.name)) {
      set({ statusMessage: 'Drop .glb or .gltf' });
      return;
    }
    const fileToken = fileCompileGate.begin();
    try {
      set({ statusMessage: `Loading ${file.name}…` });
      const buffer = await file.arrayBuffer();
      if (!fileCompileGate.isCurrent(fileToken)) return;
      await get().ingestGlbBuffer(buffer, file.name);
    } catch (err) {
      if (fileCompileGate.isCurrent(fileToken)) {
        set({ statusMessage: `Import failed: ${err instanceof Error ? err.message : String(err)}` });
      }
    }
  },

  updateImportNormalize: (patch) => {
    const s = get();
    if (!s.importedRawRoot) return;
    const prevRotMat = buildProperCubicRotationMatrix4(s.importNormalize.rot90);
    const nextSpec: ImportNormalizeSpec = { ...s.importNormalize, ...patch };
    const nextRotMat = buildProperCubicRotationMatrix4(nextSpec.rot90);
    const deltaRot = new THREE.Matrix4().multiplyMatrices(nextRotMat, prevRotMat.clone().invert());

    const normalized = normalizeImportedHouseScene(
      s.importedRawRoot,
      nextSpec,
      s.importedKhrExtract?.preservedPivots,
    );

    const nextTags: Record<string, NodePhysicsTag> = { ...s.nodeTags };
    if (patch.rot90) {
      for (const [nodeName, tag] of Object.entries(nextTags)) {
        if (tag.jointKind === 'revolute' || tag.jointKind === 'prismatic') {
          const ax = new THREE.Vector3(...tag.axis).applyMatrix4(deltaRot).normalize();
          nextTags[nodeName] = {
            ...tag,
            axis: [
              Number(ax.x.toFixed(5)),
              Number(ax.y.toFixed(5)),
              Number(ax.z.toFixed(5)),
            ],
          };
        }
      }
    }

    set({
      importNormalize: nextSpec,
      importedScene: normalized.root,
      importedMeshNames: normalized.meshNames,
      importedSizeM: normalized.sizeM,
      nodeTags: nextTags,
      lastExport: null,
    });
    disposeGroup(s.importedScene, { disposeTextures: false });
  },

  rotateImportAxis90: (axisIdx) => {
    const s = get();
    const nextRot: [QuarterTurnSteps, QuarterTurnSteps, QuarterTurnSteps] = [...s.importNormalize.rot90];
    nextRot[axisIdx] = ((nextRot[axisIdx] + 1) % 4) as QuarterTurnSteps;
    s.updateImportNormalize({ rot90: nextRot });
  },

  selectImportedNode: (selectedNodeName) => set({ selectedNodeName }),

  updateNodeTag: (nodeName, patch) =>
    set((s) => ({
      lastExport: null,
      nodeTags: {
        ...s.nodeTags,
        [nodeName]: { ...(s.nodeTags[nodeName] ?? DEFAULT_NODE_PHYSICS_TAG), ...patch },
      },
    })),

  restoreEmbeddedRecipeToBuild: () => {
    const s = get();
    if (!s.importedEmbeddedRecipe || s.importedEmbeddedRecipe.length === 0) return false;
    const restored = s.importedEmbeddedRecipe;
    const restoredProps = s.importedEmbeddedProps ?? [];
    const name = s.importedEmbeddedRecipeName ?? s.recipeName;
    set({
      undoStack: pushHistory(s.undoStack, s.pieces, s.props),
      redoStack: [],
      recipeName: name,
      pieces: restored,
      props: restoredProps,
      nextPieceSeq: restored.length + 1,
      nextPropSeq: s.nextPropSeq + restoredProps.length + 1,
      selectedPropId: null,
      selectedCatalogFile: null,
      workspace: 'build',
      walkSource: 'c12',
      lastExport: null,
      statusMessage:
        restoredProps.length > 0
          ? `Restored ${name} (${restored.length} C12 pcs · ${restoredProps.length} items)`
          : `Restored ${name} (${restored.length} C12 pieces)`,
    });
    return true;
  },

  bakeSettlementIntoBuild: () => {
    const s = get();
    const plan = planSettlement(createSplineRoad(720, s.roadCurveM), s.settlementTier, s.settlementSeed);
    const MAX_EDITABLE_PIECES = 1200;
    const sliced: HousePiece[] = plan.pieces.slice(0, MAX_EDITABLE_PIECES).map((p, idx) => ({
      id: `p_${idx + 1}`,
      kind: p.kind,
      pose: p.pose,
    }));
    const truncated = plan.pieces.length > MAX_EDITABLE_PIECES;
    set({
      undoStack: pushHistory(s.undoStack, s.pieces, s.props),
      redoStack: [],
      recipeName: `${s.settlementTier}_${s.settlementSeed}`,
      pieces: sliced,
      props: [],
      nextPieceSeq: sliced.length + 1,
      selectedPropId: null,
      selectedCatalogFile: null,
      workspace: 'build',
      walkSource: 'c12',
      lastExport: null,
      statusMessage: truncated
        ? `Loaded ${sliced.length} settlement pieces into Build (capped from ${plan.pieces.length})`
        : `Loaded ${sliced.length} settlement pieces into Build & Walk`,
    });
  },

  clearImportedScene: () => {
    fileCompileGate.invalidate();
    importOperationGate.invalidate();
    const s = get();
    set({
      importedRawRoot: null,
      importedKhrExtract: null,
      importedEmbeddedRecipe: null,
      importedEmbeddedProps: null,
      importedEmbeddedRecipeName: null,
      importedScene: null,
      importedFileName: null,
      importedMeshNames: [],
      importedSizeM: [0, 0, 0],
      nodeTags: {},
      selectedNodeName: null,
      lastExport: null,
      walkSource: 'c12',
      workspace: 'build',
      statusMessage: null,
    });
    disposeGroup(s.importedRawRoot);
    disposeGroup(s.importedScene, { disposeTextures: false });
  },

  togglePhysicsDebug: () => set((s) => ({ physicsDebug: !s.physicsDebug })),
  setPilotKind: (pilotKind) => set({ pilotKind }),
  setManifestOpen: (manifestOpen) => set({ manifestOpen }),
  setRecipeModalOpen: (recipeModalOpen) => set({ recipeModalOpen }),
  setLastExport: (lastExport, statusMessage = null) => set({ lastExport, statusMessage }),
  setStatusMessage: (statusMessage) => set({ statusMessage }),
}));
