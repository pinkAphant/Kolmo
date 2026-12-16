import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { audioSynth } from '../engine/audioSynth';
import {
  getDefaultZeroForOptic,
  getSightZeroPresets,
} from '../engine/ballistics';
import {
  DEFAULT_AMMO_CRAFTER,
  DEFAULT_LOADOUT,
  DEFAULT_TUNING,
  IMPORTED_ROLE_SPECS,
  WEAPON_ARCHETYPES,
  type WeaponCatalogPreset,
} from '../engine/weaponSpecs';
import type {
  AmmoCrafterSpec,
  BvhStats,
  CustomCadPartSpec,
  ExportForwardAxis,
  GizmoTransformMode,
  GlbValidationReport,
  IkAnchorId,
  ImportedPartTagsMap,
  ImportedRoleId,
  ModularLoadout,
  MovablePartId,
  PartOffsetsMap,
  PhysicsTuning,
  UploadedSegmentationMode,
  WeaponArchetypeId,
  WorkspaceMode,
} from '../types/physicsSchema';

export { useShallow };

export interface UploadedGlbAsset {
  name: string;
  buffer: ArrayBuffer;
}

interface TransformSnapshot {
  offsets: PartOffsetsMap;
  scales: PartOffsetsMap;
}

const ARCHETYPE_DEFAULT_PAYLOAD: Record<WeaponArchetypeId, AmmoCrafterSpec['payload']> = {
  pistol: 'parabellum-9mm',
  revolver: 'magnum-44',
  smg: 'parabellum-9mm',
  shotgun: 'hull-12ga',
  'bolt-rifle': 'rifle-762',
  'rotary-gl': 'grenade-40mm',
  rpg: 'warhead-85mm',
};

export interface ArmoryStoreState {
  workspace: WorkspaceMode;
  archetypeId: WeaponArchetypeId;
  loadout: ModularLoadout;
  ammoSpec: AmmoCrafterSpec;
  tuning: PhysicsTuning;
  dockCollapsed: boolean;
  adsMode: boolean;
  muted: boolean;
  statusMessage: string | null;
  exportForwardAxis: ExportForwardAxis;
  lastValidation: GlbValidationReport | null;
  bvhStats: BvhStats | null;
  lodTriCounts: { lod0: number; lod1: number; lod2: number };

  uploadedGlb: UploadedGlbAsset | null;
  uploadedSegmentationMode: UploadedSegmentationMode;
  importedPartTags: ImportedPartTagsMap;
  selectedImportedSegmentId: string | null;
  ghostOtherSegments: boolean;

  customCadPart: CustomCadPartSpec | null;
  partOffsets: PartOffsetsMap;
  partScales: PartOffsetsMap;
  undoStack: TransformSnapshot[];
  redoStack: TransformSnapshot[];
  selectedPart: MovablePartId | null;
  selectedIkAnchor: IkAnchorId | null;
  moveGizmoEnabled: boolean;
  gizmoMode: GizmoTransformMode;

  setWorkspace: (ws: WorkspaceMode) => void;
  selectArchetype: (id: WeaponArchetypeId) => void;
  selectPreset: (preset: WeaponCatalogPreset) => void;
  updateLoadout: (patch: Partial<ModularLoadout>) => void;
  updateAmmoSpec: (patch: Partial<AmmoCrafterSpec>) => void;
  updateTuning: (patch: Partial<PhysicsTuning>) => void;
  setAdsMode: (adsMode: boolean) => void;
  toggleAds: () => void;
  setDockCollapsed: (dockCollapsed: boolean) => void;
  toggleDock: () => void;
  toggleMute: () => void;
  toggleSlowMo: () => void;
  toggleSimPause: () => void;
  setStatusMessage: (statusMessage: string | null) => void;
  setExportForwardAxis: (exportForwardAxis: ExportForwardAxis) => void;
  setLastValidation: (lastValidation: GlbValidationReport | null) => void;
  setBvhStats: (bvhStats: BvhStats | null) => void;
  setLodTriCounts: (lodTriCounts: { lod0: number; lod1: number; lod2: number }) => void;

  selectPart: (id: MovablePartId | null) => void;
  selectPartGizmo: (id: MovablePartId, mode: GizmoTransformMode) => void;
  setGizmoMode: (gizmoMode: GizmoTransformMode) => void;
  setMoveGizmoEnabled: (moveGizmoEnabled: boolean) => void;
  toggleMoveGizmo: () => void;
  selectIkAnchor: (id: IkAnchorId | null) => void;
  updatePartOffset: (id: MovablePartId, offset: [number, number, number]) => void;
  updatePartScale: (id: MovablePartId, scale: [number, number, number]) => void;
  resetPartOffsets: (id?: MovablePartId) => void;
  undoPartOffset: () => void;
  redoPartOffset: () => void;
  applyCustomCad: (spec: CustomCadPartSpec) => void;
  clearCustomCad: () => void;

  initImportedTags: (tags: ImportedPartTagsMap) => void;
  setUploadedSegmentationMode: (mode: UploadedSegmentationMode) => void;
  autoRigImportedParts: () => void;
  assignImportedRole: (segmentId: string, role: ImportedRoleId) => void;
  renameImportedSegment: (segmentId: string, customName: string) => void;
  setSelectedImportedSegmentId: (segmentId: string | null) => void;
  toggleGhostOtherSegments: () => void;
  uploadGlbFile: (file: File) => Promise<void>;
  clearUploadedGlb: () => void;
  handleUploadError: (msg: string) => void;
}

export const useArmoryStore = create<ArmoryStoreState>()((set, get) => ({
  workspace: 'workbench',
  archetypeId: 'pistol',
  loadout: DEFAULT_LOADOUT,
  ammoSpec: DEFAULT_AMMO_CRAFTER,
  tuning: DEFAULT_TUNING,
  dockCollapsed: typeof window !== 'undefined' && window.innerHeight <= 450,
  adsMode: false,
  muted: false,
  statusMessage: null,
  exportForwardAxis: '+Z',
  lastValidation: null,
  bvhStats: null,
  lodTriCounts: { lod0: 0, lod1: 0, lod2: 0 },

  uploadedGlb: null,
  uploadedSegmentationMode: 'islands',
  importedPartTags: {},
  selectedImportedSegmentId: null,
  ghostOtherSegments: false,

  customCadPart: null,
  partOffsets: {},
  partScales: {},
  undoStack: [],
  redoStack: [],
  selectedPart: null,
  selectedIkAnchor: null,
  moveGizmoEnabled: false,
  gizmoMode: 'translate',

  setWorkspace: (workspace) =>
    set((s) => ({
      workspace,
      statusMessage: null,
      ...(workspace === 'ammo'
        ? { adsMode: false, selectedPart: null, selectedIkAnchor: null }
        : null),
      tuning: s.tuning,
    })),

  selectArchetype: (archetypeId) =>
    set((s) => ({
      archetypeId,
      statusMessage: null,
      selectedIkAnchor: null,
      selectedPart: null,
      moveGizmoEnabled: false,
      partOffsets: {},
      partScales: {},
      undoStack: [],
      redoStack: [],
      loadout: { ...s.loadout, opticRailSlot: 0 },
      ammoSpec: { ...s.ammoSpec, payload: ARCHETYPE_DEFAULT_PAYLOAD[archetypeId] },
      tuning: {
        ...s.tuning,
        blowbackImpulse: WEAPON_ARCHETYPES[archetypeId].defaultBlowbackImpulse,
      },
    })),

  selectPreset: (preset) =>
    set((s) => {
      const mergedLoadout: ModularLoadout = {
        ...s.loadout,
        opticRailSlot: 0,
        ...preset.loadoutPatch,
      };
      const validZeros = getSightZeroPresets(mergedLoadout.optic);
      if (!mergedLoadout.zeroDistanceM || !validZeros.includes(mergedLoadout.zeroDistanceM)) {
        mergedLoadout.zeroDistanceM = getDefaultZeroForOptic(mergedLoadout.optic);
      }
      return {
        archetypeId: preset.archetypeId,
        statusMessage: null,
        selectedIkAnchor: null,
        selectedPart: null,
        moveGizmoEnabled: false,
        partOffsets: {},
        partScales: {},
        undoStack: [],
        redoStack: [],
        loadout: mergedLoadout,
        ammoSpec: { ...s.ammoSpec, payload: ARCHETYPE_DEFAULT_PAYLOAD[preset.archetypeId] },
        tuning: {
          ...s.tuning,
          blowbackImpulse: WEAPON_ARCHETYPES[preset.archetypeId].defaultBlowbackImpulse,
        },
      };
    }),

  updateLoadout: (patch) =>
    set((s) => {
      const next: ModularLoadout = { ...s.loadout, ...patch };
      if (patch.optic && patch.zeroDistanceM === undefined) {
        const validZeros = getSightZeroPresets(patch.optic);
        if (!next.zeroDistanceM || !validZeros.includes(next.zeroDistanceM)) {
          next.zeroDistanceM = getDefaultZeroForOptic(patch.optic);
        }
      }
      return { loadout: next };
    }),

  updateAmmoSpec: (patch) =>
    set((s) => ({
      ammoSpec: { ...s.ammoSpec, ...patch },
      tuning:
        patch.radialSides !== undefined
          ? { ...s.tuning, ammoRadialSides: patch.radialSides }
          : s.tuning,
    })),

  updateTuning: (patch) => set((s) => ({ tuning: { ...s.tuning, ...patch } })),

  setAdsMode: (adsMode) => set({ adsMode }),
  toggleAds: () => set((s) => ({ adsMode: !s.adsMode })),
  setDockCollapsed: (dockCollapsed) => set({ dockCollapsed }),
  toggleDock: () => set((s) => ({ dockCollapsed: !s.dockCollapsed })),

  toggleMute: () =>
    set((s) => {
      const next = !s.muted;
      audioSynth.muted = next;
      return { muted: next };
    }),

  toggleSlowMo: () =>
    set((s) => {
      const enteringSlowMo = s.tuning.timeScale >= 0.3;
      return {
        tuning: {
          ...s.tuning,
          simPaused: false,
          xrayReceiver: enteringSlowMo,
          timeScale: enteringSlowMo ? 0.15 : 1.0,
        },
      };
    }),

  toggleSimPause: () =>
    set((s) => ({
      tuning: {
        ...s.tuning,
        simPaused: !s.tuning.simPaused,
      },
    })),

  setStatusMessage: (statusMessage) => set({ statusMessage }),
  setExportForwardAxis: (exportForwardAxis) => set({ exportForwardAxis }),
  setLastValidation: (lastValidation) => set({ lastValidation }),
  setBvhStats: (bvhStats) => set({ bvhStats }),
  setLodTriCounts: (lodTriCounts) => set({ lodTriCounts }),

  selectPart: (id) =>
    set((s) => ({
      selectedPart: id,
      selectedIkAnchor: id ? null : s.selectedIkAnchor,
      moveGizmoEnabled: Boolean(id),
    })),

  selectPartGizmo: (id, mode) =>
    set((s) => {
      if (s.moveGizmoEnabled && s.selectedPart === id && s.gizmoMode === mode) {
        return { selectedPart: null, moveGizmoEnabled: false };
      }
      return {
        selectedIkAnchor: null,
        selectedPart: id,
        gizmoMode: mode,
        moveGizmoEnabled: true,
      };
    }),

  setGizmoMode: (gizmoMode) => set({ gizmoMode }),
  setMoveGizmoEnabled: (moveGizmoEnabled) =>
    set((s) => ({
      moveGizmoEnabled,
      selectedPart: moveGizmoEnabled ? s.selectedPart : null,
    })),

  toggleMoveGizmo: () =>
    set((s) => {
      const next = !s.moveGizmoEnabled;
      return { moveGizmoEnabled: next, selectedPart: next ? s.selectedPart : null };
    }),

  selectIkAnchor: (id) =>
    set((s) => ({
      selectedIkAnchor: id,
      selectedPart: id ? null : s.selectedPart,
      moveGizmoEnabled: id ? false : s.moveGizmoEnabled,
    })),

  updatePartOffset: (id, offset) => {
    const s = get();
    const cur = s.partOffsets[id] ?? [0, 0, 0];
    if (
      Math.abs(cur[0] - offset[0]) < 1e-5 &&
      Math.abs(cur[1] - offset[1]) < 1e-5 &&
      Math.abs(cur[2] - offset[2]) < 1e-5
    ) {
      return;
    }
    set({
      undoStack: [...s.undoStack.slice(-31), { offsets: s.partOffsets, scales: s.partScales }],
      redoStack: [],
      partOffsets: { ...s.partOffsets, [id]: offset },
    });
  },

  updatePartScale: (id, scale) => {
    const s = get();
    const cur = s.partScales[id] ?? [1, 1, 1];
    if (
      Math.abs(cur[0] - scale[0]) < 1e-4 &&
      Math.abs(cur[1] - scale[1]) < 1e-4 &&
      Math.abs(cur[2] - scale[2]) < 1e-4
    ) {
      return;
    }
    set({
      undoStack: [...s.undoStack.slice(-31), { offsets: s.partOffsets, scales: s.partScales }],
      redoStack: [],
      partScales: { ...s.partScales, [id]: scale },
    });
  },

  resetPartOffsets: (id) => {
    const s = get();
    if (!id) {
      if (Object.keys(s.partOffsets).length === 0 && Object.keys(s.partScales).length === 0) {
        return;
      }
      set({
        undoStack: [...s.undoStack.slice(-31), { offsets: s.partOffsets, scales: s.partScales }],
        redoStack: [],
        partOffsets: {},
        partScales: {},
      });
      return;
    }
    if (!(id in s.partOffsets) && !(id in s.partScales)) return;
    const nextOffsets = { ...s.partOffsets };
    const nextScales = { ...s.partScales };
    delete nextOffsets[id];
    delete nextScales[id];
    set({
      undoStack: [...s.undoStack.slice(-31), { offsets: s.partOffsets, scales: s.partScales }],
      redoStack: [],
      partOffsets: nextOffsets,
      partScales: nextScales,
    });
  },

  undoPartOffset: () => {
    const s = get();
    if (s.undoStack.length === 0) return;
    const prevSnap = s.undoStack[s.undoStack.length - 1];
    set({
      undoStack: s.undoStack.slice(0, -1),
      redoStack: [...s.redoStack.slice(-31), { offsets: s.partOffsets, scales: s.partScales }],
      partOffsets: prevSnap.offsets,
      partScales: prevSnap.scales,
      statusMessage: 'Undid part transform',
    });
  },

  redoPartOffset: () => {
    const s = get();
    if (s.redoStack.length === 0) return;
    const nextSnap = s.redoStack[s.redoStack.length - 1];
    set({
      redoStack: s.redoStack.slice(0, -1),
      undoStack: [...s.undoStack.slice(-31), { offsets: s.partOffsets, scales: s.partScales }],
      partOffsets: nextSnap.offsets,
      partScales: nextSnap.scales,
      statusMessage: 'Redid part transform',
    });
  },

  applyCustomCad: (spec) =>
    set({
      customCadPart: spec,
      uploadedGlb: null,
      selectedPart: 'CustomCadPart',
      selectedIkAnchor: null,
      gizmoMode: 'translate',
      moveGizmoEnabled: true,
      statusMessage: `Extruded 2D CAD "${spec.name}" (${(spec.widthX * 1000).toFixed(1)}mm)`,
    }),

  clearCustomCad: () =>
    set((s) => {
      const nextOffsets = { ...s.partOffsets };
      const nextScales = { ...s.partScales };
      delete nextOffsets.CustomCadPart;
      delete nextScales.CustomCadPart;
      return {
        customCadPart: null,
        selectedPart: s.selectedPart === 'CustomCadPart' ? null : s.selectedPart,
        partOffsets: nextOffsets,
        partScales: nextScales,
        statusMessage: null,
      };
    }),

  initImportedTags: (tags) =>
    set({
      importedPartTags: tags,
      selectedImportedSegmentId: Object.keys(tags)[0] ?? null,
    }),

  setUploadedSegmentationMode: (uploadedSegmentationMode) =>
    set({
      uploadedSegmentationMode,
      importedPartTags: {},
      selectedImportedSegmentId: null,
      statusMessage:
        uploadedSegmentationMode === 'anatomical'
          ? 'Segmented fused mesh into CAD parts'
          : uploadedSegmentationMode === 'islands'
            ? 'Split mesh into connected shells'
            : 'Preserved original mesh nodes',
    }),

  autoRigImportedParts: () =>
    set((s) => {
      const next: ImportedPartTagsMap = {};
      const usedRoles = new Map<ImportedRoleId, number>();
      Object.values(s.importedPartTags).forEach((tag) => {
        const role: ImportedRoleId = tag.role === 'untagged' ? 'static_part' : tag.role;
        const count = usedRoles.get(role) ?? 0;
        usedRoles.set(role, count + 1);
        const spec = IMPORTED_ROLE_SPECS.find((r) => r.id === role);
        const baseName = spec?.canonicalNodeName ?? 'Part_Static';
        next[tag.segmentId] = {
          ...tag,
          role,
          customName: count > 0 ? `${baseName}_${count + 1}` : baseName,
        };
      });
      const total = Object.keys(next).length;
      return {
        importedPartTags: next,
        statusMessage: `Auto-rigged ${total} part${total === 1 ? '' : 's'} with KHR colliders & joints`,
      };
    }),

  assignImportedRole: (segmentId, role) =>
    set((s) => {
      const cur = s.importedPartTags[segmentId];
      if (!cur) return {};
      const roleSpec = IMPORTED_ROLE_SPECS.find((r) => r.id === role);
      const usedCount = Object.values(s.importedPartTags).filter(
        (t) => t.segmentId !== segmentId && t.role === role
      ).length;
      const customName = roleSpec
        ? usedCount > 0
          ? `${roleSpec.canonicalNodeName}_${usedCount + 1}`
          : roleSpec.canonicalNodeName
        : cur.originalName;
      return {
        importedPartTags: {
          ...s.importedPartTags,
          [segmentId]: { ...cur, role, customName },
        },
        selectedImportedSegmentId: segmentId,
      };
    }),

  renameImportedSegment: (segmentId, customName) =>
    set((s) => {
      const cur = s.importedPartTags[segmentId];
      if (!cur) return {};
      return {
        importedPartTags: {
          ...s.importedPartTags,
          [segmentId]: { ...cur, customName },
        },
      };
    }),

  setSelectedImportedSegmentId: (selectedImportedSegmentId) =>
    set({ selectedImportedSegmentId }),

  toggleGhostOtherSegments: () =>
    set((s) => ({ ghostOtherSegments: !s.ghostOtherSegments })),

  uploadGlbFile: async (file) => {
    if (!/\.(glb|gltf)$/i.test(file.name)) {
      set({ statusMessage: 'Unsupported file — drop .glb or .gltf' });
      return;
    }
    try {
      const buffer = await file.arrayBuffer();
      const name = file.name;
      set((s) => ({
        uploadedGlb: { name, buffer },
        importedPartTags: {},
        selectedImportedSegmentId: null,
        ghostOtherSegments: false,
        workspace: 'workbench',
        selectedPart: null,
        selectedIkAnchor: null,
        moveGizmoEnabled: false,
        statusMessage: `Loaded ${name}`,
        tuning: { ...s.tuning, explodeMode: 'assembly', explodeAmount: 0 },
      }));
    } catch (err) {
      set({
        statusMessage: `Read failed: ${err instanceof Error ? err.message : 'Unable to read file'}`,
      });
    }
  },

  clearUploadedGlb: () =>
    set((s) => ({
      uploadedGlb: null,
      importedPartTags: {},
      selectedImportedSegmentId: null,
      ghostOtherSegments: false,
      statusMessage: null,
      tuning: { ...s.tuning, explodeAmount: 0 },
    })),

  handleUploadError: (msg) =>
    set({
      uploadedGlb: null,
      importedPartTags: {},
      selectedImportedSegmentId: null,
      statusMessage: msg,
    }),
}));
