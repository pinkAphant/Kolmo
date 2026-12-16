import {
  PIECE_KINDS,
  SETTLEMENT_TIERS,
  planSettlement,
  poseToFloat,
  socketFor,
  type PieceKind,
  type SettlementTier,
  type Socket,
} from '@khr3/c12';
import { disposeKhrBundle } from 'station-khr3';
import type {
  C12SkinThemeId,
  HouseRecipeJSON,
  InteriorStyleId,
  NodePhysicsTag,
  WallOpeningSpec,
} from '../types/houseSchema';
import { exportC12HouseGlb, exportImportedHouseGlb } from './houseExporter';
import {
  buildSlabElevationIndices,
  canSnapOpenSocket,
  createSplineRoad,
  deserializeHouseRecipe,
  paperWorldSockets,
  serializeHouseRecipe,
  snapPaperPose,
} from './houseRecipes';
import { useHouseStore } from './houseStore';
import { recipeToJsonFile, type HouseRecipeFile } from './recipeFiles';

export type RecipeValidationResult =
  | { readonly valid: true; readonly recipe: HouseRecipeJSON; readonly pieceCount: number }
  | { readonly valid: false; readonly errors: readonly string[] };

export interface ExposedSocketInfo {
  readonly index: number;
  readonly pieceId: string;
  readonly kind: Socket['kind'];
  readonly position: [number, number, number];
  readonly socketYaw: number;
  readonly snapCenter: [number, number, number];
  readonly snapYaw: number;
  readonly yawStep: number;
  readonly socket: Socket;
}

export function listCompatibleSockets(targetKind?: PieceKind): ExposedSocketInfo[] {
  const { pieces, selectedKind, snapSpin } = useHouseStore.getState();
  const kind = targetKind ?? selectedKind;
  const needed = socketFor(kind);
  const out: ExposedSocketInfo[] = [];
  const seenKeys = new Set<string>();
  const slabIndices = buildSlabElevationIndices(pieces);

  for (const p of pieces) {
    // Ground pads only snap onto ground-level (y = 0) foundation/street edges
    if (
      (kind === 'FoundationSquare' || kind === 'FoundationTriangle' || kind === 'Street') &&
      p.kind !== 'FoundationSquare' &&
      p.kind !== 'FoundationTriangle' &&
      p.kind !== 'Street'
    ) {
      continue;
    }
    for (const sock of paperWorldSockets(p.kind, p.pose)) {
      if (sock.kind !== needed) continue;
      const pose = snapPaperPose(kind, sock, snapSpin);
      if (!canSnapOpenSocket(pieces, kind, pose, slabIndices)) continue;
      const { position, yaw: socketYaw } = poseToFloat({ pos: sock.mid, yaw: sock.yaw });
      const snapped = poseToFloat(pose);
      const posKey = `${snapped.position[0].toFixed(3)}:${snapped.position[1].toFixed(3)}:${snapped.position[2].toFixed(3)}`;
      const dedupe =
        sock.kind === 'top' || sock.kind === 'cell'
          ? posKey
          : kind === 'Wall' || kind === 'Doorway' || kind === 'DoorLeaf'
            ? `${posKey}:${pose.yaw % 6}`
            : `${posKey}:${pose.yaw}`;
      if (seenKeys.has(dedupe)) continue;
      seenKeys.add(dedupe);

      out.push({
        index: out.length,
        pieceId: p.id,
        kind: sock.kind,
        position,
        socketYaw,
        snapCenter: snapped.position,
        snapYaw: snapped.yaw,
        yawStep: sock.yaw,
        socket: sock,
      });
    }
  }
  return out;
}

export interface KhrHouseApi {
  readonly pieceKinds: readonly PieceKind[];
  readonly settlementTiers: readonly SettlementTier[];
  getRecipe: () => HouseRecipeJSON;
  saveRecipe: () => HouseRecipeFile;
  validateRecipe: (recipe: HouseRecipeJSON | string) => RecipeValidationResult;
  loadRecipe: (recipe: HouseRecipeJSON | string) => { pieceCount: number };
  listSockets: (kind?: PieceKind) => Omit<ExposedSocketInfo, 'socket'>[];
  setOpening: (patch: Partial<WallOpeningSpec>) => WallOpeningSpec;
  setSkinTheme: (skinTheme: C12SkinThemeId) => void;
  setInteriorStyle: (interiorStyle: InteriorStyleId) => void;
  snapPiece: (
    kind: PieceKind,
    socketIndex?: number,
    spin?: number,
  ) => { ok: boolean; reason: string; pieceCount: number };
  placeGroundPad: (
    xM: number,
    zM: number,
    kind?: 'FoundationSquare' | 'FoundationTriangle' | 'Street',
    spin?: number,
  ) => { ok: boolean; pieceCount: number };
  setNodePhysics: (nodeName: string, patch: Partial<NodePhysicsTag>) => void;
  importGlbBytes: (
    bytes: ArrayBuffer | Uint8Array,
    fileName?: string,
  ) => Promise<{ meshNames: string[]; sizeM: [number, number, number] }>;
  planRoadSettlement: (
    tier?: SettlementTier,
    seed?: number,
    curveM?: number,
  ) => { buildingCount: number; streetCount: number; pieceCount: number };
  scrambleFurnish: (theme?: string) => Promise<{ propCount: number }>;
  exportGlb: () => Promise<{ byteLength: number; bodyCount: number; jointCount: number; buffer: ArrayBuffer }>;
}

export function createKhrHouseApi(): KhrHouseApi {
  return {
    pieceKinds: PIECE_KINDS,
    settlementTiers: SETTLEMENT_TIERS,
    getRecipe: () => {
      const s = useHouseStore.getState();
      return serializeHouseRecipe(s.recipeName, s.pieces, s.props);
    },
    saveRecipe: () => {
      const s = useHouseStore.getState();
      return recipeToJsonFile(s.recipeName, s.pieces, s.props);
    },
    validateRecipe: (recipe) => {
      try {
        const raw = typeof recipe === 'string' ? JSON.parse(recipe) : recipe;
        const parsed = deserializeHouseRecipe(raw);
        return {
          valid: true,
          recipe: serializeHouseRecipe(parsed.name, parsed.pieces, parsed.props),
          pieceCount: parsed.pieces.length,
        };
      } catch (error) {
        return { valid: false, errors: [error instanceof Error ? error.message : String(error)] };
      }
    },
    loadRecipe: (recipe) => {
      useHouseStore
        .getState()
        .loadRecipeJsonText(typeof recipe === 'string' ? recipe : JSON.stringify(recipe));
      return { pieceCount: useHouseStore.getState().pieces.length };
    },
    listSockets: (kind) =>
      listCompatibleSockets(kind).map(
        ({ index, pieceId, kind: sk, position, socketYaw, snapCenter, snapYaw, yawStep }) => ({
          index,
          pieceId,
          kind: sk,
          position,
          socketYaw,
          snapCenter,
          snapYaw,
          yawStep,
        }),
      ),
    setOpening: (patch) => {
      useHouseStore.getState().updateOpeningDraft(patch);
      return useHouseStore.getState().openingDraft;
    },
    setSkinTheme: (skinTheme) => {
      useHouseStore.getState().setSkinTheme(skinTheme);
    },
    setInteriorStyle: (interiorStyle) => {
      useHouseStore.getState().setInteriorStyle(interiorStyle);
    },
    snapPiece: (kind, socketIndex = 0, spin = 0) => {
      useHouseStore.setState({ selectedKind: kind, snapSpin: ((spin % 12) + 12) % 12 });
      const sockets = listCompatibleSockets(kind);
      const target = sockets[socketIndex];
      if (!target) {
        return {
          ok: false,
          reason: `No socket at index ${socketIndex} for ${kind}.`,
          pieceCount: useHouseStore.getState().pieces.length,
        };
      }
      const res = useHouseStore.getState().snapPieceAtSocket(target.socket);
      return { ...res, pieceCount: useHouseStore.getState().pieces.length };
    },
    placeGroundPad: (xM, zM, kind = 'FoundationSquare', spin = 0) => {
      useHouseStore.setState({ selectedKind: kind, snapSpin: ((spin % 12) + 12) % 12 });
      const res = useHouseStore.getState().placeOnGroundGrid(xM, zM);
      return { ok: res.ok, pieceCount: useHouseStore.getState().pieces.length };
    },
    setNodePhysics: (nodeName, patch) => {
      useHouseStore.getState().updateNodeTag(nodeName, patch);
    },
    importGlbBytes: async (bytes, fileName = 'ai_import.glb') => {
      const ab = bytes instanceof Uint8Array ? bytes.slice().buffer : bytes;
      await useHouseStore.getState().ingestGlbBuffer(ab, fileName);
      const s = useHouseStore.getState();
      return { meshNames: s.importedMeshNames, sizeM: s.importedSizeM };
    },
    planRoadSettlement: (tier = 'village', seed = 42, curveM = 18) => {
      useHouseStore.setState({
        workspace: 'settlement',
        settlementTier: tier,
        settlementSeed: seed,
        roadCurveM: curveM,
      });
      const res = planSettlement(createSplineRoad(720, curveM), tier, seed);
      return {
        buildingCount: res.buildings.length,
        streetCount: res.streets.length,
        pieceCount: res.pieces.length,
      };
    },
    scrambleFurnish: async (theme) => {
      if (theme) {
        useHouseStore.getState().setFurnishTheme(theme as Parameters<ReturnType<typeof useHouseStore.getState>['setFurnishTheme']>[0]);
      }
      await useHouseStore.getState().scrambleFurnish();
      return { propCount: useHouseStore.getState().props.length };
    },
    exportGlb: async () => {
      const s = useHouseStore.getState();
      const res =
        s.workspace === 'import' && s.importedScene
          ? await exportImportedHouseGlb(s.importedScene, s.nodeTags)
          : await exportC12HouseGlb(s.recipeName, s.pieces, s.pieceSkins, {
              skinTheme: s.skinTheme,
              interiorStyle: s.interiorStyle,
              props: s.props,
            });
      try {
        if (!res.summary.valid) {
          throw new Error(res.summary.reasons.join('; ') || 'GLB semantic validation failed.');
        }
        s.setLastExport(res.summary, `Validated ${(res.summary.byteLength / 1024).toFixed(1)} KB`);
        return {
          byteLength: res.summary.byteLength,
          bodyCount: res.summary.bodyCount,
          jointCount: res.summary.jointCount,
          buffer: res.buffer,
        };
      } finally {
        disposeKhrBundle(res.bundle);
      }
    },
  };
}

interface ModelContextLike {
  registerTool?: (tool: {
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
    execute: (args: Record<string, unknown>) => Promise<unknown> | unknown;
  }) => void;
}

declare global {
  interface Window {
    khrHouse?: KhrHouseApi;
  }
}

export function installHouseWebMcp(): () => void {
  if (typeof window === 'undefined') return () => {};
  const api = createKhrHouseApi();
  window.khrHouse = api;

  const ctx =
    ((navigator as unknown as { modelContext?: ModelContextLike }).modelContext ??
      (document as unknown as { modelContext?: ModelContextLike }).modelContext) ||
    null;

  const register = (tool: {
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
    execute: (args: Record<string, unknown>) => Promise<unknown> | unknown;
  }) => {
    try {
      ctx?.registerTool?.(tool);
    } catch {
      // A duplicate tool during HMR must not prevent later registrations.
    }
  };

  register({
    name: 'c12_get_recipe',
    description: 'Return the current C12 house recipe JSON.',
    inputSchema: { type: 'object', properties: {} },
    execute: () => api.getRecipe(),
  });
  register({
    name: 'c12_save_recipe',
    description: 'Serialize the current house as a downloadable C12 JSON recipe file payload.',
    inputSchema: { type: 'object', properties: {} },
    execute: () => api.saveRecipe(),
  });
  const recipeInput = {
    type: 'object',
    required: ['recipe'],
    properties: {
      recipe: {
        anyOf: [{ type: 'object' }, { type: 'string' }],
        description: 'C12 recipe object or JSON text.',
      },
    },
  };
  register({
    name: 'c12_validate_recipe',
    description: 'Validate and canonicalize a C12 recipe without changing the current house.',
    inputSchema: recipeInput,
    execute: (args) => api.validateRecipe(args.recipe as HouseRecipeJSON | string),
  });
  register({
    name: 'c12_load_recipe',
    description: 'Atomically validate and load a C12 recipe object or JSON string.',
    inputSchema: recipeInput,
    execute: (args) => api.loadRecipe(args.recipe as HouseRecipeJSON | string),
  });
  register({
    name: 'c12_list_sockets',
    description: 'List open 3m C12 sockets for a PieceKind.',
    inputSchema: {
      type: 'object',
      properties: { kind: { type: 'string', enum: [...PIECE_KINDS] } },
    },
    execute: (args) => api.listSockets(args.kind as PieceKind | undefined),
  });
  register({
    name: 'c12_snap_piece',
    description: 'Snap a 3m C12 piece onto a socket index.',
    inputSchema: {
      type: 'object',
      required: ['kind'],
      properties: {
        kind: { type: 'string', enum: [...PIECE_KINDS] },
        socketIndex: { type: 'number' },
        spin: { type: 'number' },
      },
    },
    execute: (args) =>
      api.snapPiece(
        args.kind as PieceKind,
        typeof args.socketIndex === 'number' ? args.socketIndex : 0,
        typeof args.spin === 'number' ? args.spin : 0,
      ),
  });
  register({
    name: 'khr_set_node_physics',
    description: 'Configure KHR_physics_rigid_bodies collider/joint/drive on an imported mesh node.',
    inputSchema: {
      type: 'object',
      required: ['nodeName'],
      properties: {
        nodeName: { type: 'string' },
        bodyMode: { type: 'string', enum: ['static', 'dynamic'] },
        mass: { type: 'number' },
        jointKind: { type: 'string', enum: ['none', 'revolute', 'prismatic', 'fixed'] },
        axis: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
        driveMode: { type: 'string', enum: ['none', 'position', 'velocity'] },
        positionTarget: { type: 'number' },
        velocityTarget: { type: 'number' },
        stiffness: { type: 'number' },
        damping: { type: 'number' },
      },
    },
    execute: (args) => {
      const { nodeName, ...patch } = args;
      api.setNodePhysics(String(nodeName), patch as Partial<NodePhysicsTag>);
      return { ok: true };
    },
  });
  register({
    name: 'c12_scramble_furnish',
    description: 'Automatically furnish all rooms of the active C12 floorplan using the 3,268-GLB spatial solver.',
    inputSchema: {
      type: 'object',
      properties: {
        theme: { type: 'string' },
      },
    },
    execute: async (args) => api.scrambleFurnish(typeof args.theme === 'string' ? args.theme : undefined),
  });
  register({
    name: 'khr_export_glb',
    description: 'Export and validate a binary KHR_physics_rigid_bodies .glb for the active house.',
    inputSchema: { type: 'object', properties: {} },
    execute: async () => {
      const { byteLength, bodyCount, jointCount } = await api.exportGlb();
      return { byteLength, bodyCount, jointCount };
    },
  });

  return () => {
    if (window.khrHouse === api) delete window.khrHouse;
  };
}
