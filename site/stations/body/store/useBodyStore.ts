import * as THREE from 'three';
import { create } from 'zustand';
import type { MuzzleAttachmentId, OpticAttachmentId } from '@khr3/launchers';

export type BodyPerspective = 'first' | 'third';
import {
  AnthropometricSpec,
  ArmoryArchetypePropId,
  BodyWorkspaceMode,
  EcctrlAnimClipName,
  ExportValidationReport,
  ExpressionPresetId,
  ExpressionWeights,
  FingerPoseTag,
  GarmentFabricId,
  GarmentLayerIndex,
  GarmentPresetActionId,
  GarmentToolId,
  LimbProstheticsSpec,
  SpringChainSpec,
  TestWeaponPropId,
  WearableAttachmentTag,
} from '../types/bodySchema';
import type { BodyImportTransform } from '../engine/bodyImporter';
import type { BodyMotionSource } from '../engine/bvhImporter';
import type { ParsedWearableAsset } from '../engine/wearableImporter';
import {
  DEFAULT_KOLMO_BODY_RECIPE,
  resolveKolmoBodyRecipe,
  type KolmoBodyRecipe,
} from '../engine/people/kolmoBodyCompiler';

export interface UploadedBodyAsset {
  name: string;
  ext: 'vrm' | 'glb';
  buffer: ArrayBuffer;
  uploadedAt: number;
  presetId?: 'kolmo-female' | 'kolmo-male' | 'kolmo-recipe';
  transform?: BodyImportTransform;
  motions?: readonly BodyMotionSource[];
  kolmoRecipe?: KolmoBodyRecipe;
}

export interface UploadedWeaponAsset {
  name: string;
  buffer: ArrayBuffer;
  uploadedAt: number;
}

export interface EquippedGarmentEntry {
  id: string;
  name: string;
  layerIndex: GarmentLayerIndex;
  fabric: GarmentFabricId;
  colorHex: string;
  geometry: THREE.BufferGeometry;
}

export interface RestoredBodyProjectCommit {
  workspace: BodyWorkspaceMode;
  anthropometrics: AnthropometricSpec;
  previewClip: string;
  wireframe: boolean;
  weaponProp: TestWeaponPropId;
  equippedGarments: EquippedGarmentEntry[];
  wearableAttachments: ParsedWearableAsset[];
  uploadedBody?: UploadedBodyAsset | null;
  uploadedWeapon?: UploadedWeaponAsset | null;
}

function fingerPoseForWeaponProp(weaponProp: TestWeaponPropId): FingerPoseTag {
  return weaponProp === 'pistol' || weaponProp === 'revolver'
    ? 'pistol_grip'
    : weaponProp === 'shotgun'
      ? 'forend_pump'
      : weaponProp === 'bolt-rifle'
        ? 'forend_angled'
        : weaponProp === 'rotary-gl' || weaponProp === 'rpg'
          ? 'launcher_grip'
          : weaponProp === 'smg'
            ? 'forend_vertical'
            : 'relaxed';
}

export type GarmentDockAction =
  | 'extract'
  | 'shrink'
  | 'equip-garment'
  | 'clear-wardrobe'
  | 'bake-hd'
  | 'decimate-lod'
  | 'clear-mask'
  | GarmentPresetActionId;

export const EXPRESSION_PRESET_WEIGHTS: Record<ExpressionPresetId, ExpressionWeights> = {
  neutral: { blinkL: 0, blinkR: 0, jawOpen: 0, smile: 0, frown: 0, browUp: 0, browAngry: 0, wideEyes: 0 },
  smirk: { blinkL: 0, blinkR: 0.15, jawOpen: 0.05, smile: 0.72, frown: 0, browUp: 0.35, browAngry: 0, wideEyes: 0 },
  wink: { blinkL: 0, blinkR: 0.96, jawOpen: 0.14, smile: 0.78, frown: 0, browUp: 0.55, browAngry: 0, wideEyes: 0 },
  fierce: { blinkL: 0, blinkR: 0, jawOpen: 0.22, smile: 0, frown: 0.55, browUp: 0, browAngry: 0.88, wideEyes: 0.15 },
  laugh: { blinkL: 0.38, blinkR: 0.38, jawOpen: 0.68, smile: 0.92, frown: 0, browUp: 0.45, browAngry: 0, wideEyes: 0 },
  surprise: { blinkL: 0, blinkR: 0, jawOpen: 0.62, smile: 0.1, frown: 0, browUp: 0.92, browAngry: 0, wideEyes: 0.88 },
};

export interface BodyStoreState {
  workspace: BodyWorkspaceMode;
  inspectorOpen: boolean;
  anthropometrics: AnthropometricSpec;

  expressionPreset: ExpressionPresetId;
  expressionWeights: ExpressionWeights;
  eyeGazeYawDeg: number;
  eyeGazePitchDeg: number;

  wireframe: boolean;
  showSkeleton: boolean;
  showColliders: boolean;
  showSockets: boolean;
  showSpringGizmos: boolean;

  springEnabled: boolean;
  springStiffnessMul: number;
  springDragMul: number;
  springGravityMul: number;
  windStrength: number;
  turntableSpin: boolean;
  shakePulseNonce: number;
  customSpringChains: SpringChainSpec[] | null;

  weaponProp: TestWeaponPropId;
  ikEnabled: boolean;
  twoHandIk: boolean;
  forearmRollEnabled: boolean;
  fingerPoseTag: FingerPoseTag;
  triggerSqueeze: number;
  adsEyePreview: boolean;
  previewClip: EcctrlAnimClipName | 't-pose' | (string & {});

  ragdollActive: boolean;
  ragdollNudgeNonce: number;
  arenaShootMode: boolean;
  arenaPerspective: BodyPerspective;
  arenaWeapon: ArmoryArchetypePropId;
  arenaOptic: OpticAttachmentId;
  arenaMuzzle: MuzzleAttachmentId;
  arenaAds: boolean;
  arenaAmmoText: string;
  arenaScore: number;
  arenaResetNonce: number;
  lastHitReport: string;
  ragdollImpulseN: number;

  garmentTool: GarmentToolId;
  garmentMirrorX: boolean;
  garmentBrushRadius: number;
  garmentLayer: GarmentLayerIndex;
  garmentFabric: GarmentFabricId;
  garmentInflateMm: number;
  garmentShrinkRatio: number;
  garmentThicknessMm: number;
  garmentTargetQuads: 4000 | 16000 | 40000 | 64000 | 100000;
  garmentColorHex: string;
  garmentGravityDrape: boolean;
  garmentActionNonce: number;
  garmentPendingAction: GarmentDockAction | null;

  garmentStatsText: string;
  equippedGarments: EquippedGarmentEntry[];
  wearableAttachments: ParsedWearableAsset[];
  sceneAssets: THREE.Group[];
  selectedWearableId: string | null;

  uploadedBody: UploadedBodyAsset | null;
  uploadedWeapon: UploadedWeaponAsset | null;
  kolmoBodyRecipe: KolmoBodyRecipe;
  bodyMorphRevision: number;
  lastExportReport: ExportValidationReport | null;
  statusToast: { tone: 'info' | 'ok' | 'error'; message: string } | null;

  setWorkspace: (mode: BodyWorkspaceMode) => void;
  patchKolmoBodyRecipe: (patch: Partial<KolmoBodyRecipe>) => void;
  resetKolmoBodyRecipe: () => void;
  bumpBodyMorphRevision: () => void;
  setInspectorOpen: (open: boolean) => void;
  setExpressionPreset: (preset: ExpressionPresetId) => void;
  patchExpressionWeights: (patch: Partial<ExpressionWeights>) => void;
  setEyeGaze: (yawDeg: number, pitchDeg: number) => void;
  patchAnthropometrics: (patch: Partial<AnthropometricSpec>) => void;
  patchProsthetics: (patch: Partial<LimbProstheticsSpec>) => void;
  toggleFlag: (
    key:
      | 'wireframe'
      | 'showSkeleton'
      | 'showColliders'
      | 'showSockets'
      | 'showSpringGizmos'
      | 'springEnabled'
      | 'turntableSpin'
      | 'ikEnabled'
      | 'twoHandIk'
      | 'forearmRollEnabled'
      | 'adsEyePreview'
      | 'ragdollActive'
      | 'arenaShootMode'
  ) => void;
  setSpringParams: (patch: Partial<Pick<BodyStoreState, 'springStiffnessMul' | 'springDragMul' | 'springGravityMul' | 'windStrength'>>) => void;
  triggerShakePulse: () => void;
  triggerRagdollNudge: () => void;
  setWeaponProp: (prop: TestWeaponPropId) => void;
  setFingerPoseTag: (tag: FingerPoseTag) => void;
  setTriggerSqueeze: (val: number) => void;
  setPreviewClip: (clip: EcctrlAnimClipName | 't-pose' | (string & {})) => void;
  setRagdollActive: (active: boolean) => void;
  setArenaPerspective: (p: BodyPerspective) => void;
  setArenaWeapon: (w: ArmoryArchetypePropId) => void;
  setArenaOptic: (o: OpticAttachmentId) => void;
  setArenaMuzzle: (m: MuzzleAttachmentId) => void;
  setArenaAds: (ads: boolean) => void;
  setArenaAmmoText: (txt: string) => void;
  addArenaScore: (pts: number) => void;
  resetArenaTargets: () => void;
  setLastHitReport: (msg: string) => void;
  setRagdollImpulseN: (n: number) => void;
  setGarmentParams: (
    patch: Partial<
      Pick<
        BodyStoreState,
        | 'garmentTool'
        | 'garmentMirrorX'
        | 'garmentBrushRadius'
        | 'garmentLayer'
        | 'garmentFabric'
        | 'garmentInflateMm'
        | 'garmentShrinkRatio'
        | 'garmentThicknessMm'
        | 'garmentTargetQuads'
        | 'garmentColorHex'
        | 'garmentGravityDrape'
        | 'garmentStatsText'
      >
    >
  ) => void;
  triggerGarmentAction: (action: GarmentDockAction) => void;
  equipGarmentLayer: (entry: EquippedGarmentEntry) => void;
  clearEquippedGarments: () => void;
  addWearableAttachment: (asset: ParsedWearableAsset) => void;
  addSceneAsset: (scene: THREE.Group) => void;
  setWearableAttachments: (assets: ParsedWearableAsset[]) => void;
  updateWearableTag: (id: string, patch: Partial<WearableAttachmentTag>) => void;
  removeWearableAttachment: (id: string) => void;
  clearWearableAttachments: () => void;
  setSelectedWearableId: (id: string | null) => void;
  setUploadedBody: (asset: UploadedBodyAsset | null) => void;
  setUploadedWeapon: (asset: UploadedWeaponAsset | null) => void;
  commitRestoredProject: (commit: RestoredBodyProjectCommit) => void;
  setLastExportReport: (report: ExportValidationReport | null) => void;
  setStatusToast: (toast: BodyStoreState['statusToast']) => void;
}

export const DEFAULT_PROSTHETICS: LimbProstheticsSpec = {
  leftArm: 'standard',
  rightArm: 'standard',
  leftLeg: 'standard',
  rightLeg: 'standard',
};

export const DEFAULT_ANTHROPOMETRICS: AnthropometricSpec = {
  heightM: 1.66,
  scaleMultiplier: 1.0,
  totalMassKg: 68.0,
  shoulderScale: 1.0,
  limbThickness: 1.0,
  use2DofGimbals: false,
  prosthetics: { ...DEFAULT_PROSTHETICS },
};

export const useBodyStore = create<BodyStoreState>((set) => ({
  workspace: 'rig',
  inspectorOpen: true,
  anthropometrics: { ...DEFAULT_ANTHROPOMETRICS },

  expressionPreset: 'neutral',
  expressionWeights: { ...EXPRESSION_PRESET_WEIGHTS.neutral },
  eyeGazeYawDeg: 0,
  eyeGazePitchDeg: 0,

  wireframe: false,
  showSkeleton: false,
  showColliders: false,
  showSockets: false,
  showSpringGizmos: true,

  springEnabled: true,
  springStiffnessMul: 1.0,
  springDragMul: 1.0,
  springGravityMul: 1.0,
  windStrength: 0.25,
  turntableSpin: false,
  shakePulseNonce: 0,
  customSpringChains: null,

  weaponProp: 'none',
  ikEnabled: true,
  twoHandIk: true,
  forearmRollEnabled: true,
  fingerPoseTag: 'forend_vertical',
  triggerSqueeze: 0.0,
  adsEyePreview: false,
  previewClip: 'Idle_Loop',

  ragdollActive: false,
  ragdollNudgeNonce: 0,
  arenaShootMode: true,
  arenaPerspective: 'first',
  arenaWeapon: 'smg',
  arenaOptic: 'red-dot',
  arenaMuzzle: 'compensator',
  arenaAds: false,
  arenaAmmoText: '30 / 30',
  arenaScore: 0,
  arenaResetNonce: 0,
  lastHitReport: 'LMB Fire · RMB Sight (ADS) · [R] Reload · [F] Rack · [V] 1P/3P · [1-7] Weapons · [G] Self-Ragdoll',
  ragdollImpulseN: 42,

  garmentTool: 'spray',
  garmentMirrorX: true,
  garmentBrushRadius: 0.055,
  garmentLayer: 1,
  garmentFabric: 'cotton',
  garmentInflateMm: 10,
  garmentShrinkRatio: 0.92,
  garmentThicknessMm: 2.5,
  garmentTargetQuads: 40000,
  garmentColorHex: '#526071',
  garmentGravityDrape: false,
  garmentActionNonce: 0,
  garmentPendingAction: null,
  garmentStatsText: 'Import a wearable .GLB or fit a layered garment onto the character.',
  equippedGarments: [],
  wearableAttachments: [],
  sceneAssets: [],
  selectedWearableId: null,

  uploadedBody: null,
  uploadedWeapon: null,
  kolmoBodyRecipe: { ...DEFAULT_KOLMO_BODY_RECIPE },
  bodyMorphRevision: 0,
  lastExportReport: null,
  statusToast: null,

  setWorkspace: (workspace) =>
    set((s) => ({
      workspace,
      // Auto-select SMG prop when entering IK tab if unarmed so 2-bone IK is immediately active
      weaponProp: workspace === 'ik' && s.weaponProp === 'none' ? 'smg' : s.weaponProp,
    })),
  patchKolmoBodyRecipe: (patch) =>
    set((s) => ({
      kolmoBodyRecipe: resolveKolmoBodyRecipe({
        ...s.kolmoBodyRecipe,
        ...patch,
      }),
    })),
  resetKolmoBodyRecipe: () => set({ kolmoBodyRecipe: { ...DEFAULT_KOLMO_BODY_RECIPE } }),
  bumpBodyMorphRevision: () => set((s) => ({ bodyMorphRevision: s.bodyMorphRevision + 1 })),
  setInspectorOpen: (inspectorOpen) => set({ inspectorOpen }),
  setExpressionPreset: (expressionPreset) =>
    set({
      expressionPreset,
      expressionWeights: { ...EXPRESSION_PRESET_WEIGHTS[expressionPreset] },
    }),
  patchExpressionWeights: (patch) =>
    set((s) => ({ expressionWeights: { ...s.expressionWeights, ...patch } })),
  setEyeGaze: (eyeGazeYawDeg, eyeGazePitchDeg) => set({ eyeGazeYawDeg, eyeGazePitchDeg }),
  patchAnthropometrics: (patch) =>
    set((s) => ({ anthropometrics: { ...s.anthropometrics, ...patch } })),
  patchProsthetics: (patch) =>
    set((s) => ({
      anthropometrics: {
        ...s.anthropometrics,
        prosthetics: {
          ...(s.anthropometrics.prosthetics ?? DEFAULT_PROSTHETICS),
          ...patch,
        },
      },
    })),
  toggleFlag: (key) => set((s) => ({ [key]: !s[key] }) as Partial<BodyStoreState>),
  setSpringParams: (patch) => set(patch),
  triggerShakePulse: () => set((s) => ({ shakePulseNonce: s.shakePulseNonce + 1 })),
  triggerRagdollNudge: () => set((s) => ({ ragdollNudgeNonce: s.ragdollNudgeNonce + 1 })),
  setWeaponProp: (weaponProp) =>
    set({
      weaponProp,
      fingerPoseTag: fingerPoseForWeaponProp(weaponProp),
    }),
  setFingerPoseTag: (fingerPoseTag) => set({ fingerPoseTag }),
  setTriggerSqueeze: (triggerSqueeze) => set({ triggerSqueeze }),
  setPreviewClip: (previewClip) => set({ previewClip, ragdollActive: false }),
  setRagdollActive: (ragdollActive) => set({ ragdollActive }),
  setArenaPerspective: (arenaPerspective) => set({ arenaPerspective }),
  setArenaWeapon: (arenaWeapon) => set({ arenaWeapon, arenaAds: false }),
  setArenaOptic: (arenaOptic) => set({ arenaOptic }),
  setArenaMuzzle: (arenaMuzzle) => set({ arenaMuzzle }),
  setArenaAds: (arenaAds) => set({ arenaAds }),
  setArenaAmmoText: (arenaAmmoText) => set({ arenaAmmoText }),
  addArenaScore: (pts) => set((s) => ({ arenaScore: s.arenaScore + pts })),
  resetArenaTargets: () =>
    set((s) => ({
      arenaResetNonce: s.arenaResetNonce + 1,
      arenaScore: 0,
      lastHitReport: 'Respawned all ragdoll targets.',
    })),
  setLastHitReport: (lastHitReport) => set({ lastHitReport }),
  setRagdollImpulseN: (ragdollImpulseN) => set({ ragdollImpulseN }),
  setGarmentParams: (patch) => set(patch),
  triggerGarmentAction: (garmentPendingAction) =>
    set((s) => ({ garmentPendingAction, garmentActionNonce: s.garmentActionNonce + 1 })),
  equipGarmentLayer: (entry) =>
    set((s) => {
      const kept: EquippedGarmentEntry[] = [];
      for (const prev of s.equippedGarments) {
        if (prev.layerIndex === entry.layerIndex) prev.geometry.dispose();
        else kept.push(prev);
      }
      kept.push(entry);
      kept.sort((a, b) => a.layerIndex - b.layerIndex);
      return { equippedGarments: kept };
    }),
  clearEquippedGarments: () =>
    set((s) => {
      for (const g of s.equippedGarments) g.geometry.dispose();
      return { equippedGarments: [] };
    }),
  addWearableAttachment: (asset) =>
    set((s) => ({
      wearableAttachments: [...s.wearableAttachments, asset],
      selectedWearableId: asset.id,
    })),
  addSceneAsset: (scene) => set((s) => ({ sceneAssets: [...s.sceneAssets, scene] })),
  setWearableAttachments: (assets) =>
    set((s) => {
      for (const w of s.wearableAttachments) w.dispose();
      return {
        wearableAttachments: assets,
        selectedWearableId: assets[0]?.id ?? null,
      };
    }),
  updateWearableTag: (id, patch) =>
    set((s) => ({
      wearableAttachments: s.wearableAttachments.map((w) =>
        w.id === id
          ? {
              ...w,
              tag: {
                ...w.tag,
                ...patch,
                khrPhysics: { ...w.tag.khrPhysics, ...(patch.khrPhysics ?? {}) },
                khrFx: { ...w.tag.khrFx, ...(patch.khrFx ?? {}) },
              },
            }
          : w
      ),
    })),
  removeWearableAttachment: (id) =>
    set((s) => {
      const target = s.wearableAttachments.find((w) => w.id === id);
      target?.dispose();
      const next = s.wearableAttachments.filter((w) => w.id !== id);
      return {
        wearableAttachments: next,
        selectedWearableId: s.selectedWearableId === id ? (next[0]?.id ?? null) : s.selectedWearableId,
      };
    }),
  clearWearableAttachments: () =>
    set((s) => {
      for (const w of s.wearableAttachments) w.dispose();
      return { wearableAttachments: [], selectedWearableId: null };
    }),
  setSelectedWearableId: (selectedWearableId) => set({ selectedWearableId }),
  setUploadedBody: (uploadedBody) => set({ uploadedBody, ragdollActive: false }),
  setUploadedWeapon: (uploadedWeapon) => set({ uploadedWeapon, weaponProp: uploadedWeapon ? 'custom-glb' : 'none' }),
  commitRestoredProject: (commit) =>
    set((s) => {
      const dedupedByLayer = new Map<GarmentLayerIndex, EquippedGarmentEntry>();
      for (const entry of commit.equippedGarments) {
        const prev = dedupedByLayer.get(entry.layerIndex);
        if (prev && prev !== entry) prev.geometry.dispose();
        dedupedByLayer.set(entry.layerIndex, entry);
      }
      const nextGarments = [...dedupedByLayer.values()].sort((a, b) => a.layerIndex - b.layerIndex);
      const nextGeoSet = new Set(nextGarments.map((g) => g.geometry));
      for (const prev of s.equippedGarments) {
        if (!nextGeoSet.has(prev.geometry)) prev.geometry.dispose();
      }
      const nextWearableSet = new Set(commit.wearableAttachments);
      for (const prev of s.wearableAttachments) {
        if (!nextWearableSet.has(prev)) prev.dispose();
      }
      return {
        workspace: commit.workspace,
        anthropometrics: { ...s.anthropometrics, ...commit.anthropometrics },
        previewClip: commit.previewClip,
        ragdollActive: false,
        wireframe: commit.wireframe,
        weaponProp: commit.weaponProp,
        fingerPoseTag: fingerPoseForWeaponProp(commit.weaponProp),
        equippedGarments: nextGarments,
        wearableAttachments: commit.wearableAttachments,
        selectedWearableId: commit.wearableAttachments[0]?.id ?? null,
        ...(commit.uploadedBody !== undefined ? { uploadedBody: commit.uploadedBody } : {}),
        ...(commit.uploadedWeapon !== undefined ? { uploadedWeapon: commit.uploadedWeapon } : {}),
      };
    }),
  setLastExportReport: (lastExportReport) => set({ lastExportReport }),
  setStatusToast: (statusToast) => set({ statusToast }),
}));
