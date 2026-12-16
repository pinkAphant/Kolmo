import * as THREE from 'three';
import type {
  AnthropometricSpec,
  BodyWorkspaceMode,
  GarmentFabricId,
  GarmentLayerIndex,
  TestWeaponPropId,
  WearableAttachmentTag,
} from '../types/bodySchema';
import type {
  EquippedGarmentEntry,
  RestoredBodyProjectCommit,
  UploadedBodyAsset,
  UploadedWeaponAsset,
} from '../store/useBodyStore';
import { loadCustomArmoryGlbProp } from './armoryProps';
import { importBodyAsset, type BodyImportTransform } from './bodyImporter';
import { addBvhMotion, type BodyMotionSource } from './bvhImporter';
import type { ParsedWearableAsset } from './wearableImporter';
import { parseWearableGlb } from './wearableImporter';
import {
  KOLMO_CHARACTER_PRESETS,
  loadKolmoCharacterBuffer,
  loadSampleWearablePreset,
  SAMPLE_WEARABLE_PRESETS,
  type KolmoCharacterPreset,
} from './sampleAssets';

export const BODY_PROJECT_SCHEMA_VERSION = 2 as const;
export const BODY_PROJECT_STORAGE_KEY = 'kolmo.body.project.v1';
export const BODY_PROJECT_IDB_NAME = 'kolmo.body.idb.v2';
export const BODY_PROJECT_IDB_STORE = 'projects';
export const BODY_PROJECT_IDB_KEY = 'latest';
export const BODY_PROJECT_LOCAL_MIRROR_MAX_BYTES = 3.5 * 1024 * 1024;

export interface SerializedGarmentGeometry {
  positions: number[];
  normals?: number[];
  indices?: number[];
  skinIndices?: number[];
  skinWeights?: number[];
}

export interface SerializedEquippedGarment {
  id: string;
  name: string;
  layerIndex: GarmentLayerIndex;
  fabric: GarmentFabricId;
  colorHex: string;
  geometry: SerializedGarmentGeometry;
}

export interface SerializedWearableAttachment {
  id: string;
  name: string;
  fileName: string;
  tag: WearableAttachmentTag;
  samplePresetId?: string;
  glbBase64?: string;
}

export type BodyProjectSource =
  | { kind: 'kolmo-preset'; presetId: KolmoCharacterPreset['id']; motions?: readonly BodyMotionSource[] }
  | { kind: 'uploaded-glb'; name: string; glbBase64: string; transform?: BodyImportTransform; motions?: readonly BodyMotionSource[] }
  | null;

export interface SerializedUploadedWeapon {
  fileName: string;
  glbBase64: string;
}

export interface BodyProjectDocumentV1 {
  schemaVersion: 1;
  savedAt: string;
  workspace: BodyWorkspaceMode;
  anthropometrics: AnthropometricSpec;
  clip: string;
  wireframe: boolean;
  equippedGarments: SerializedEquippedGarment[];
  wearableAttachments: SerializedWearableAttachment[];
  equippedArmoryId: TestWeaponPropId;
}

export interface BodyProjectDocumentV2 {
  schemaVersion: typeof BODY_PROJECT_SCHEMA_VERSION;
  savedAt: string;
  workspace: BodyWorkspaceMode;
  anthropometrics: AnthropometricSpec;
  clip: string;
  wireframe: boolean;
  bodySource: BodyProjectSource;
  equippedGarments: SerializedEquippedGarment[];
  wearableAttachments: SerializedWearableAttachment[];
  equippedArmoryId: TestWeaponPropId;
  uploadedWeapon: SerializedUploadedWeapon | null;
}

export type StorageWriteResult =
  | { ok: true; mirroredLocalStorage: boolean; usedIndexedDb: boolean }
  | { ok: false; reason: string };

const VALID_WORKSPACES = new Set<BodyWorkspaceMode>(['rig', 'jiggly', 'ik', 'garment', 'arena']);
const VALID_FABRICS = new Set<GarmentFabricId>(['spandex', 'cotton', 'denim', 'jacket', 'armor']);
const VALID_LAYERS = new Set<GarmentLayerIndex>([0, 1, 2, 3]);
const VALID_BINDING_MODES = new Set(['weight-transfer', 'shrinkwrap-skin', 'socket-rigid', 'surface-pin']);
const VALID_ARMORY_IDS = new Set<TestWeaponPropId>([
  'none',
  'pistol',
  'revolver',
  'smg',
  'shotgun',
  'bolt-rifle',
  'rotary-gl',
  'rpg',
  'custom-glb',
]);
const VALID_PRESET_IDS = new Set<KolmoCharacterPreset['id']>(KOLMO_CHARACTER_PRESETS.map((p) => p.id));

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToArrayBuffer(b64: string): ArrayBuffer {
  if (typeof b64 !== 'string' || b64.length === 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64) || b64.length % 4 !== 0) {
    throw new Error('Malformed base64 binary payload');
  }
  const binary = atob(b64);
  if (binary.length === 0) {
    throw new Error('Empty base64 binary payload');
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function assertFiniteTuple(value: unknown, length: number, label: string): void {
  if (!Array.isArray(value) || value.length !== length || !value.every((n) => typeof n === 'number' && Number.isFinite(n))) {
    throw new Error(`Invalid ${label} tuple`);
  }
}

export function serializeGarmentGeometry(geometry: THREE.BufferGeometry): SerializedGarmentGeometry {
  const pos = geometry.getAttribute('position');
  const norm = geometry.getAttribute('normal');
  const skinIdx = geometry.getAttribute('skinIndex');
  const skinWgt = geometry.getAttribute('skinWeight');
  const index = geometry.getIndex();

  return {
    positions: pos ? Array.from(pos.array as ArrayLike<number>) : [],
    ...(norm ? { normals: Array.from(norm.array as ArrayLike<number>) } : {}),
    ...(index ? { indices: Array.from(index.array as ArrayLike<number>) } : {}),
    ...(skinIdx ? { skinIndices: Array.from(skinIdx.array as ArrayLike<number>) } : {}),
    ...(skinWgt ? { skinWeights: Array.from(skinWgt.array as ArrayLike<number>) } : {}),
  };
}

export function deserializeGarmentGeometry(data: SerializedGarmentGeometry): THREE.BufferGeometry {
  validateGarmentGeometry(data, 'garment');
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(data.positions, 3));
  if (data.normals && data.normals.length > 0) {
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(data.normals, 3));
  } else {
    geo.computeVertexNormals();
  }
  if (data.indices && data.indices.length > 0) {
    geo.setIndex(data.indices);
  }
  if (data.skinIndices && data.skinIndices.length > 0 && data.skinWeights && data.skinWeights.length > 0) {
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(data.skinIndices, 4));
    geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(data.skinWeights, 4));
  }
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

function validateGarmentGeometry(geo: unknown, label: string): asserts geo is SerializedGarmentGeometry {
  if (!geo || typeof geo !== 'object') {
    throw new Error(`Missing geometry for ${label}`);
  }
  const g = geo as Partial<SerializedGarmentGeometry>;
  if (!Array.isArray(g.positions) || g.positions.length === 0 || g.positions.length % 3 !== 0) {
    throw new Error(`Invalid positions array on ${label}`);
  }
  for (let i = 0; i < g.positions.length; i++) {
    if (typeof g.positions[i] !== 'number' || !Number.isFinite(g.positions[i])) {
      throw new Error(`Non-finite position coordinate at ${i} on ${label}`);
    }
  }
  const vertexCount = g.positions.length / 3;

  if (g.normals !== undefined) {
    if (!Array.isArray(g.normals) || g.normals.length !== g.positions.length) {
      throw new Error(`Invalid normals length on ${label}`);
    }
    for (let i = 0; i < g.normals.length; i++) {
      if (typeof g.normals[i] !== 'number' || !Number.isFinite(g.normals[i])) {
        throw new Error(`Non-finite normal at ${i} on ${label}`);
      }
    }
  }

  if (g.indices !== undefined) {
    if (!Array.isArray(g.indices) || g.indices.length % 3 !== 0) {
      throw new Error(`Invalid triangle index buffer on ${label}`);
    }
    for (let i = 0; i < g.indices.length; i++) {
      const idx = g.indices[i];
      if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= vertexCount) {
        throw new Error(`Out-of-range triangle index ${String(idx)} on ${label}`);
      }
    }
  }

  const hasSkinIdx = g.skinIndices !== undefined;
  const hasSkinWgt = g.skinWeights !== undefined;
  if (hasSkinIdx !== hasSkinWgt) {
    throw new Error(`skinIndices and skinWeights must be paired on ${label}`);
  }
  if (hasSkinIdx && hasSkinWgt) {
    const expectedLen = vertexCount * 4;
    if (!Array.isArray(g.skinIndices) || g.skinIndices.length !== expectedLen) {
      throw new Error(`Invalid skinIndices length on ${label}`);
    }
    if (!Array.isArray(g.skinWeights) || g.skinWeights.length !== expectedLen) {
      throw new Error(`Invalid skinWeights length on ${label}`);
    }
    for (let i = 0; i < expectedLen; i++) {
      const bi = g.skinIndices[i];
      const bw = g.skinWeights[i];
      if (typeof bi !== 'number' || !Number.isInteger(bi) || bi < 0) {
        throw new Error(`Invalid skinIndex ${String(bi)} on ${label}`);
      }
      if (typeof bw !== 'number' || !Number.isFinite(bw) || bw < 0) {
        throw new Error(`Invalid skinWeight ${String(bw)} on ${label}`);
      }
    }
  }
}

function validateAnthropometrics(anthro: unknown): asserts anthro is AnthropometricSpec {
  if (!anthro || typeof anthro !== 'object') {
    throw new Error('Missing anthropometrics in Body project');
  }
  const a = anthro as Partial<AnthropometricSpec>;
  if (typeof a.heightM !== 'number' || !Number.isFinite(a.heightM) || a.heightM < 0.5 || a.heightM > 3.0) {
    throw new Error(`Invalid anthropometrics.heightM (${String(a.heightM)}; expected 0.5 – 3.0 m)`);
  }
  if (typeof a.totalMassKg !== 'number' || !Number.isFinite(a.totalMassKg) || a.totalMassKg <= 0 || a.totalMassKg > 500) {
    throw new Error(`Invalid anthropometrics.totalMassKg (${String(a.totalMassKg)})`);
  }
  if (typeof a.shoulderScale !== 'number' || !Number.isFinite(a.shoulderScale) || a.shoulderScale <= 0) {
    throw new Error(`Invalid anthropometrics.shoulderScale (${String(a.shoulderScale)})`);
  }
  if (typeof a.limbThickness !== 'number' || !Number.isFinite(a.limbThickness) || a.limbThickness <= 0) {
    throw new Error(`Invalid anthropometrics.limbThickness (${String(a.limbThickness)})`);
  }
  if (a.scaleMultiplier !== undefined && (typeof a.scaleMultiplier !== 'number' || !Number.isFinite(a.scaleMultiplier) || a.scaleMultiplier <= 0)) {
    throw new Error(`Invalid anthropometrics.scaleMultiplier (${String(a.scaleMultiplier)})`);
  }
  if (typeof a.use2DofGimbals !== 'boolean') {
    throw new Error('Invalid anthropometrics.use2DofGimbals flag');
  }
}

function validateWearableEntry(entry: unknown, idx: number): asserts entry is SerializedWearableAttachment {
  if (!entry || typeof entry !== 'object') {
    throw new Error(`Invalid wearable entry #${idx}`);
  }
  const w = entry as Partial<SerializedWearableAttachment>;
  if (typeof w.id !== 'string' || !w.id || typeof w.name !== 'string' || typeof w.fileName !== 'string' || !w.fileName) {
    throw new Error(`Wearable entry #${idx} missing id/name/fileName`);
  }
  if (!w.tag || typeof w.tag !== 'object') {
    throw new Error(`Wearable "${w.name}" missing tag`);
  }
  if (!VALID_BINDING_MODES.has(w.tag.bindingMode)) {
    throw new Error(`Wearable "${w.name}" has invalid bindingMode "${String(w.tag.bindingMode)}"`);
  }
  if (typeof w.tag.targetBone !== 'string' || !w.tag.targetBone) {
    throw new Error(`Wearable "${w.name}" missing targetBone`);
  }
  assertFiniteTuple(w.tag.offset, 3, `wearable "${w.name}" offset`);
  assertFiniteTuple(w.tag.rotationDeg, 3, `wearable "${w.name}" rotationDeg`);
  if (typeof w.tag.scale !== 'number' || !Number.isFinite(w.tag.scale) || w.tag.scale <= 0) {
    throw new Error(`Wearable "${w.name}" has invalid scale`);
  }
  if (typeof w.tag.clearanceMm !== 'number' || !Number.isFinite(w.tag.clearanceMm)) {
    throw new Error(`Wearable "${w.name}" has invalid clearanceMm`);
  }
  if (w.glbBase64 !== undefined) {
    base64ToArrayBuffer(w.glbBase64);
  }
}

function validateBodySource(src: unknown): asserts src is BodyProjectSource {
  if (src === null || src === undefined) return;
  if (typeof src !== 'object') {
    throw new Error('Invalid bodySource in Body project');
  }
  const s = src as Partial<Exclude<BodyProjectSource, null>>;
  if (s.motions !== undefined && (!Array.isArray(s.motions) || s.motions.some((motion) =>
    !motion || typeof motion.fileName !== 'string' || !/\.bvh$/i.test(motion.fileName) ||
    typeof motion.text !== 'string' || !motion.text.trim()
  ))) {
    throw new Error('Invalid BVH motion source in Body project');
  }
  if (s.kind === 'kolmo-preset') {
    if (!s.presetId || !VALID_PRESET_IDS.has(s.presetId)) {
      throw new Error(`Unknown Kolmo presetId "${String(s.presetId)}"`);
    }
    return;
  }
  if (s.kind === 'uploaded-glb') {
    if (typeof s.name !== 'string' || !s.name) {
      throw new Error('uploaded-glb bodySource missing name');
    }
    if (typeof s.glbBase64 !== 'string') {
      throw new Error('uploaded-glb bodySource missing glbBase64');
    }
    if (s.transform !== undefined && (!s.transform || !Array.isArray(s.transform.rotation) ||
      s.transform.rotation.length !== 3 || !s.transform.rotation.every(Number.isFinite) ||
      !Number.isFinite(s.transform.scale) || s.transform.scale <= 0)) {
      throw new Error('Invalid character import transform in Body project');
    }
    base64ToArrayBuffer(s.glbBase64);
    return;
  }
  throw new Error(`Invalid bodySource kind "${String((s as { kind?: unknown }).kind)}"`);
}

function validateUploadedWeapon(src: unknown): asserts src is SerializedUploadedWeapon | null {
  if (src === null || src === undefined) return;
  if (typeof src !== 'object') {
    throw new Error('Invalid uploadedWeapon in Body project');
  }
  const u = src as Partial<SerializedUploadedWeapon>;
  if (typeof u.fileName !== 'string' || !u.fileName.trim()) {
    throw new Error('uploadedWeapon missing fileName');
  }
  if (typeof u.glbBase64 !== 'string') {
    throw new Error('uploadedWeapon missing glbBase64');
  }
  base64ToArrayBuffer(u.glbBase64);
}

export interface BodyProjectSnapshotInput {
  workspace: BodyWorkspaceMode;
  anthropometrics: AnthropometricSpec;
  clip: string;
  wireframe: boolean;
  uploadedBody?: UploadedBodyAsset | null;
  uploadedWeapon?: UploadedWeaponAsset | null;
  equippedGarments: readonly EquippedGarmentEntry[];
  wearableAttachments: readonly ParsedWearableAsset[];
  equippedArmoryId: TestWeaponPropId;
  includeBinaryPayloads?: boolean;
}

export function resolveBodyProjectSource(
  uploadedBody: UploadedBodyAsset | null | undefined,
  includeBinaryPayloads = true
): BodyProjectSource {
  if (!uploadedBody) return null;
  if (
    uploadedBody.presetId &&
    uploadedBody.presetId !== 'kolmo-recipe' &&
    VALID_PRESET_IDS.has(uploadedBody.presetId)
  ) {
    return { kind: 'kolmo-preset', presetId: uploadedBody.presetId, motions: uploadedBody.motions };
  }
  if (!includeBinaryPayloads) return null;
  return {
    kind: 'uploaded-glb',
    name: uploadedBody.name,
    glbBase64: arrayBufferToBase64(uploadedBody.buffer),
    transform: uploadedBody.transform,
    motions: uploadedBody.motions,
  };
}

export function buildBodyProjectDocument(input: BodyProjectSnapshotInput): BodyProjectDocumentV2 {
  const includeBin = input.includeBinaryPayloads ?? true;
  return {
    schemaVersion: BODY_PROJECT_SCHEMA_VERSION,
    savedAt: new Date().toISOString(),
    workspace: input.workspace,
    anthropometrics: structuredClone(input.anthropometrics),
    clip: input.clip,
    wireframe: input.wireframe,
    bodySource: resolveBodyProjectSource(input.uploadedBody, includeBin),
    equippedGarments: input.equippedGarments.map((g) => ({
      id: g.id,
      name: g.name,
      layerIndex: g.layerIndex,
      fabric: g.fabric,
      colorHex: g.colorHex,
      geometry: serializeGarmentGeometry(g.geometry),
    })),
    wearableAttachments: input.wearableAttachments.map((w) => {
      const sampleMatch = SAMPLE_WEARABLE_PRESETS.find((p) => p.fileName === w.fileName);
      return {
        id: w.id,
        name: w.name,
        fileName: w.fileName,
        tag: structuredClone(w.tag),
        ...(sampleMatch ? { samplePresetId: sampleMatch.id } : {}),
        ...(includeBin && !sampleMatch && w.sourceBuffer
          ? { glbBase64: arrayBufferToBase64(w.sourceBuffer) }
          : {}),
      };
    }),
    equippedArmoryId: input.equippedArmoryId,
    uploadedWeapon:
      includeBin && input.uploadedWeapon
        ? {
            fileName: input.uploadedWeapon.name,
            glbBase64: arrayBufferToBase64(input.uploadedWeapon.buffer),
          }
        : null,
  };
}

export function serializeBodyProject(doc: BodyProjectDocumentV2): string {
  return JSON.stringify(doc, null, 2);
}

export function parseBodyProject(raw: string): BodyProjectDocumentV2 {
  const parsed = JSON.parse(raw) as Partial<BodyProjectDocumentV1 | BodyProjectDocumentV2>;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid Kolmo Body project JSON');
  }
  if (parsed.schemaVersion !== 1 && parsed.schemaVersion !== BODY_PROJECT_SCHEMA_VERSION) {
    throw new Error(`Unsupported Body project schemaVersion: ${String(parsed.schemaVersion)}`);
  }
  if (!parsed.workspace || !VALID_WORKSPACES.has(parsed.workspace)) {
    throw new Error(`Invalid workspace "${String(parsed.workspace)}" in Body project`);
  }
  validateAnthropometrics(parsed.anthropometrics);

  const equippedArmoryId = (parsed.equippedArmoryId ?? 'none') as TestWeaponPropId;
  if (!VALID_ARMORY_IDS.has(equippedArmoryId)) {
    throw new Error(`Invalid equippedArmoryId "${String(equippedArmoryId)}"`);
  }

  const bodySource =
    parsed.schemaVersion === 2
      ? (parsed as Partial<BodyProjectDocumentV2>).bodySource ?? null
      : null;
  validateBodySource(bodySource);

  const rawUploadedWeapon =
    parsed.schemaVersion === 2
      ? (parsed as Partial<BodyProjectDocumentV2>).uploadedWeapon ?? null
      : null;
  validateUploadedWeapon(rawUploadedWeapon);
  const uploadedWeapon: SerializedUploadedWeapon | null = rawUploadedWeapon
    ? { fileName: rawUploadedWeapon.fileName, glbBase64: rawUploadedWeapon.glbBase64 }
    : null;

  const garmentsRaw = Array.isArray(parsed.equippedGarments) ? parsed.equippedGarments : [];
  const equippedGarments: SerializedEquippedGarment[] = garmentsRaw.map((g, idx) => {
    if (!g || typeof g !== 'object') throw new Error(`Invalid garment entry #${idx}`);
    const entry = g as Partial<SerializedEquippedGarment>;
    if (typeof entry.id !== 'string' || !entry.id || typeof entry.name !== 'string') {
      throw new Error(`Garment entry #${idx} missing id/name`);
    }
    if (entry.layerIndex === undefined || !VALID_LAYERS.has(entry.layerIndex)) {
      throw new Error(`Garment "${entry.name}" has invalid layerIndex`);
    }
    if (!entry.fabric || !VALID_FABRICS.has(entry.fabric)) {
      throw new Error(`Garment "${entry.name}" has invalid fabric "${String(entry.fabric)}"`);
    }
    if (typeof entry.colorHex !== 'string' || !entry.colorHex) {
      throw new Error(`Garment "${entry.name}" missing colorHex`);
    }
    validateGarmentGeometry(entry.geometry, entry.name);
    return entry as SerializedEquippedGarment;
  });

  const wearablesRaw = Array.isArray(parsed.wearableAttachments) ? parsed.wearableAttachments : [];
  const wearableAttachments: SerializedWearableAttachment[] = wearablesRaw.map((w, idx) => {
    validateWearableEntry(w, idx);
    return w;
  });

  return {
    schemaVersion: BODY_PROJECT_SCHEMA_VERSION,
    savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : new Date().toISOString(),
    workspace: parsed.workspace,
    anthropometrics: parsed.anthropometrics,
    clip: typeof parsed.clip === 'string' ? parsed.clip : 'Idle_Loop',
    wireframe: Boolean(parsed.wireframe),
    bodySource,
    equippedGarments,
    wearableAttachments,
    equippedArmoryId,
    uploadedWeapon,
  };
}

/**
 * Non-destructive localStorage persistence: never overwrites or strips prior storage on failure.
 */
export function saveBodyProjectToStorage(
  doc: BodyProjectDocumentV2,
  storage: Storage | undefined = typeof window !== 'undefined' ? window.localStorage : undefined
): StorageWriteResult {
  if (!storage) return { ok: false, reason: 'localStorage is unavailable' };
  const payload = JSON.stringify(doc);
  const byteLength = new TextEncoder().encode(payload).byteLength;
  if (byteLength > BODY_PROJECT_LOCAL_MIRROR_MAX_BYTES) {
    return {
      ok: false,
      reason: `Project size ${(byteLength / (1024 * 1024)).toFixed(2)} MB exceeds localStorage mirror limit`,
    };
  }
  try {
    storage.setItem(BODY_PROJECT_STORAGE_KEY, payload);
    return { ok: true, mirroredLocalStorage: true, usedIndexedDb: false };
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

export function loadBodyProjectFromStorage(
  storage: Storage | undefined = typeof window !== 'undefined' ? window.localStorage : undefined
): BodyProjectDocumentV2 | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(BODY_PROJECT_STORAGE_KEY);
    if (!raw) return null;
    return parseBodyProject(raw);
  } catch {
    return null;
  }
}

function openBodyProjectDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable'));
      return;
    }
    const req = indexedDB.open(BODY_PROJECT_IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(BODY_PROJECT_IDB_STORE)) {
        db.createObjectStore(BODY_PROJECT_IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
  });
}

export async function saveBodyProjectToPersistence(
  doc: BodyProjectDocumentV2,
  storage: Storage | undefined = typeof window !== 'undefined' ? window.localStorage : undefined
): Promise<StorageWriteResult> {
  const json = JSON.stringify(doc);
  let usedIndexedDb = false;
  let idbError: string | null = null;

  if (typeof indexedDB !== 'undefined') {
    try {
      const db = await openBodyProjectDb();
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(BODY_PROJECT_IDB_STORE, 'readwrite');
          tx.objectStore(BODY_PROJECT_IDB_STORE).put(json, BODY_PROJECT_IDB_KEY);
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject(tx.error ?? new Error('IndexedDB write aborted'));
          tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'));
        });
      } finally {
        db.close();
      }
      usedIndexedDb = true;
    } catch (err) {
      idbError = err instanceof Error ? err.message : String(err);
    }
  }

  const localRes = saveBodyProjectToStorage(doc, storage);
  if (usedIndexedDb) {
    return {
      ok: true,
      usedIndexedDb: true,
      mirroredLocalStorage: localRes.ok,
    };
  }
  if (localRes.ok) {
    return localRes;
  }
  return {
    ok: false,
    reason: idbError ?? (!localRes.ok ? localRes.reason : 'Persistence failed'),
  };
}

export async function loadBodyProjectFromPersistence(
  storage: Storage | undefined = typeof window !== 'undefined' ? window.localStorage : undefined
): Promise<BodyProjectDocumentV2 | null> {
  const local = loadBodyProjectFromStorage(storage);
  if (typeof indexedDB !== 'undefined') {
    try {
      const db = await openBodyProjectDb();
      const raw = await new Promise<string | null>((resolve, reject) => {
        const tx = db.transaction(BODY_PROJECT_IDB_STORE, 'readonly');
        const req = tx.objectStore(BODY_PROJECT_IDB_STORE).get(BODY_PROJECT_IDB_KEY);
        req.onsuccess = () => resolve(typeof req.result === 'string' ? req.result : null);
        req.onerror = () => reject(req.error ?? new Error('IndexedDB read failed'));
      });
      db.close();
      if (raw) {
        const saved = parseBodyProject(raw);
        const savedTime = Date.parse(saved.savedAt);
        return local && Date.parse(local.savedAt) > (Number.isFinite(savedTime) ? savedTime : -Infinity) ? local : saved;
      }
    } catch {
      // Fall through cleanly to localStorage fallback
    }
  }
  return local;
}

export async function restoreWearablesFromProject(
  entries: readonly SerializedWearableAttachment[],
  loaders: {
    loadPreset?: (presetId: string, tag: WearableAttachmentTag) => Promise<ParsedWearableAsset>;
    parseGlb?: (fileName: string, buffer: ArrayBuffer, tag: WearableAttachmentTag) => Promise<ParsedWearableAsset>;
  } = {}
): Promise<ParsedWearableAsset[]> {
  const staged: ParsedWearableAsset[] = [];
  try {
    for (const item of entries) {
      if (item.samplePresetId) {
        if (loaders.loadPreset) {
          staged.push(await loaders.loadPreset(item.samplePresetId, item.tag));
          continue;
        }
        const preset = SAMPLE_WEARABLE_PRESETS.find((p) => p.id === item.samplePresetId);
        if (preset) {
          staged.push(await loadSampleWearablePreset({ ...preset, tag: item.tag }));
          continue;
        }
      }
      if (item.glbBase64) {
        const buf = base64ToArrayBuffer(item.glbBase64);
        staged.push(
          loaders.parseGlb
            ? await loaders.parseGlb(item.fileName, buf, item.tag)
            : await parseWearableGlb(item.fileName, buf, item.tag)
        );
      }
    }
    return staged;
  } catch (err) {
    for (const item of staged) item.dispose();
    throw err;
  }
}

export interface ProjectApplyTarget {
  setState?: (partial: Record<string, unknown>) => void;
  getState: () => {
    workspace?: BodyWorkspaceMode;
    anthropometrics?: AnthropometricSpec;
    previewClip?: string;
    wireframe: boolean;
    weaponProp?: TestWeaponPropId;
    equippedGarments?: EquippedGarmentEntry[];
    wearableAttachments?: ParsedWearableAsset[];
    uploadedBody?: UploadedBodyAsset | null;
    uploadedWeapon?: UploadedWeaponAsset | null;
    setWorkspace: (mode: BodyWorkspaceMode) => void;
    patchAnthropometrics: (patch: Partial<AnthropometricSpec>) => void;
    setPreviewClip: (clip: string) => void;
    toggleFlag: (key: 'wireframe') => void;
    setWeaponProp: (prop: TestWeaponPropId) => void;
    clearEquippedGarments: () => void;
    equipGarmentLayer: (entry: EquippedGarmentEntry) => void;
    setWearableAttachments: (assets: ParsedWearableAsset[]) => void;
    setUploadedBody: (asset: UploadedBodyAsset | null) => void;
    setUploadedWeapon?: (asset: UploadedWeaponAsset | null) => void;
    commitRestoredProject?: (commit: RestoredBodyProjectCommit) => void;
  };
}

export interface StageApplyDeps {
  loadPresetBuffer?: (preset: KolmoCharacterPreset) => Promise<ArrayBuffer>;
  validateBodyBuffer?: (name: string, buffer: ArrayBuffer, anthro: AnthropometricSpec) => Promise<void>;
  validateWeaponBuffer?: (name: string, buffer: ArrayBuffer) => Promise<void>;
  signal?: AbortSignal;
  canCommit?: () => boolean;
  restoreWearables?: (entries: readonly SerializedWearableAttachment[]) => Promise<ParsedWearableAsset[]>;
}

/**
 * Stage-then-commit atomic restore: builds/validates `bodySource`, `uploadedWeapon`, garment
 * geometries, and wearables into temporary objects FIRST; commits in a single store transaction
 * (or rolls back completely + disposes newly staged objects on any error).
 */
export async function stageAndApplyBodyProject(
  doc: BodyProjectDocumentV2,
  store: ProjectApplyTarget,
  deps: StageApplyDeps = {}
): Promise<void> {
  const stagedGarments: EquippedGarmentEntry[] = [];
  let stagedWearables: ParsedWearableAsset[] = [];
  let stagedUploadedBody: UploadedBodyAsset | null = null;
  let stagedUploadedWeapon: UploadedWeaponAsset | null = null;

  try {
    // 1. Stage bodySource if present
    if (doc.bodySource?.kind === 'kolmo-preset') {
      const targetPresetId = doc.bodySource.presetId;
      const preset = KOLMO_CHARACTER_PRESETS.find((p) => p.id === targetPresetId);
      if (!preset) {
        throw new Error(`Unknown Kolmo preset "${targetPresetId}"`);
      }
      const buffer = deps.loadPresetBuffer
        ? await deps.loadPresetBuffer(preset)
        : await loadKolmoCharacterBuffer(preset);
      if (deps.validateBodyBuffer) {
        await deps.validateBodyBuffer(preset.fileName, buffer, doc.anthropometrics);
      } else {
        const probeRig = await importBodyAsset(preset.fileName, buffer, doc.anthropometrics);
        try {
          for (const motion of doc.bodySource.motions ?? []) addBvhMotion(probeRig, motion);
        } finally {
          probeRig.dispose();
        }
      }
      stagedUploadedBody = {
        name: preset.fileName,
        ext: 'glb',
        buffer,
        uploadedAt: Date.now(),
        presetId: preset.id,
        motions: doc.bodySource.motions,
      };
    } else if (doc.bodySource?.kind === 'uploaded-glb') {
      const buffer = base64ToArrayBuffer(doc.bodySource.glbBase64);
      if (deps.validateBodyBuffer) {
        await deps.validateBodyBuffer(doc.bodySource.name, buffer, doc.anthropometrics);
      } else {
        const probeRig = await importBodyAsset(doc.bodySource.name, buffer, doc.anthropometrics, doc.bodySource.transform);
        try {
          for (const motion of doc.bodySource.motions ?? []) addBvhMotion(probeRig, motion);
        } finally {
          probeRig.dispose();
        }
      }
      stagedUploadedBody = {
        name: doc.bodySource.name,
        ext: doc.bodySource.name.toLowerCase().endsWith('.vrm') ? 'vrm' : 'glb',
        transform: doc.bodySource.transform,
        motions: doc.bodySource.motions,
        buffer,
        uploadedAt: Date.now(),
      };
    } else if (doc.bodySource === null) {
      stagedUploadedBody = null;
    }

    // 1b. Stage uploadedWeapon if present
    if (doc.uploadedWeapon) {
      const weaponBuffer = base64ToArrayBuffer(doc.uploadedWeapon.glbBase64);
      if (deps.validateWeaponBuffer) {
        await deps.validateWeaponBuffer(doc.uploadedWeapon.fileName, weaponBuffer);
      } else {
        const probeWeapon = await loadCustomArmoryGlbProp(doc.uploadedWeapon.fileName, weaponBuffer);
        probeWeapon.dispose();
      }
      stagedUploadedWeapon = {
        name: doc.uploadedWeapon.fileName,
        buffer: weaponBuffer,
        uploadedAt: Date.now(),
      };
    }

    // 2. Stage all garment geometries
    for (const g of doc.equippedGarments) {
      stagedGarments.push({
        id: g.id,
        name: g.name,
        layerIndex: g.layerIndex,
        fabric: g.fabric,
        colorHex: g.colorHex,
        geometry: deserializeGarmentGeometry(g.geometry),
      });
    }

    // 3. Stage all wearables
    stagedWearables = deps.restoreWearables
      ? await deps.restoreWearables(doc.wearableAttachments)
      : await restoreWearablesFromProject(doc.wearableAttachments);
    deps.signal?.throwIfAborted();
    if (deps.canCommit && !deps.canCommit()) {
      throw new DOMException('The project changed while restoring.', 'AbortError');
    }
  } catch (err) {
    for (const g of stagedGarments) g.geometry.dispose();
    for (const w of stagedWearables) w.dispose();
    throw err;
  }

  // 4. Atomic commit to store after 100% of staging succeeded
  const act = store.getState();
  if (act.commitRestoredProject) {
    act.commitRestoredProject({
      workspace: doc.workspace,
      anthropometrics: doc.anthropometrics,
      previewClip: doc.clip,
      wireframe: doc.wireframe,
      weaponProp: doc.equippedArmoryId,
      equippedGarments: stagedGarments,
      wearableAttachments: stagedWearables,
      uploadedBody: stagedUploadedBody,
      uploadedWeapon: stagedUploadedWeapon,
    });
    return;
  }

  // Fallback transactional path for custom ProjectApplyTarget adapters (e.g. unit-test mocks):
  // snapshot prior state + clone prior geometries so mid-commit errors roll back cleanly.
  const prevState = {
    workspace: act.workspace,
    anthropometrics: act.anthropometrics ? structuredClone(act.anthropometrics) : undefined,
    previewClip: act.previewClip,
    wireframe: act.wireframe,
    weaponProp: act.weaponProp,
    equippedGarments: act.equippedGarments
      ? act.equippedGarments.map((g) => ({ ...g, geometry: g.geometry.clone() }))
      : undefined,
    wearableAttachments: act.wearableAttachments ? [...act.wearableAttachments] : undefined,
    uploadedBody: act.uploadedBody,
    uploadedWeapon: act.uploadedWeapon,
  };

  try {
    act.setWorkspace(doc.workspace);
    act.patchAnthropometrics(doc.anthropometrics);
    act.setPreviewClip(doc.clip);
    if (act.wireframe !== doc.wireframe) act.toggleFlag('wireframe');
    act.clearEquippedGarments();
    for (const g of stagedGarments) {
      act.equipGarmentLayer(g);
    }
    act.setWearableAttachments(stagedWearables);
    act.setUploadedBody(stagedUploadedBody);
    if (act.setUploadedWeapon) {
      act.setUploadedWeapon(stagedUploadedWeapon);
    }
    act.setWeaponProp(doc.equippedArmoryId);
    if (prevState.equippedGarments) {
      for (const g of prevState.equippedGarments) g.geometry.dispose();
    }
  } catch (err) {
    for (const g of stagedGarments) g.geometry.dispose();
    for (const w of stagedWearables) w.dispose();
    if (store.setState) {
      store.setState({
        ...(prevState.workspace !== undefined ? { workspace: prevState.workspace } : {}),
        ...(prevState.anthropometrics !== undefined ? { anthropometrics: prevState.anthropometrics } : {}),
        ...(prevState.previewClip !== undefined ? { previewClip: prevState.previewClip } : {}),
        wireframe: prevState.wireframe,
        ...(prevState.weaponProp !== undefined ? { weaponProp: prevState.weaponProp } : {}),
        ...(prevState.equippedGarments !== undefined ? { equippedGarments: prevState.equippedGarments } : {}),
        ...(prevState.wearableAttachments !== undefined ? { wearableAttachments: prevState.wearableAttachments } : {}),
        ...(prevState.uploadedBody !== undefined ? { uploadedBody: prevState.uploadedBody } : {}),
        ...(prevState.uploadedWeapon !== undefined ? { uploadedWeapon: prevState.uploadedWeapon } : {}),
      });
      throw err;
    }
    try {
      const cur = store.getState();
      if (prevState.workspace !== undefined) cur.setWorkspace(prevState.workspace);
      if (prevState.anthropometrics !== undefined) cur.patchAnthropometrics(prevState.anthropometrics);
      if (prevState.previewClip !== undefined) cur.setPreviewClip(prevState.previewClip);
      if (cur.wireframe !== prevState.wireframe) cur.toggleFlag('wireframe');
      cur.clearEquippedGarments();
      if (prevState.equippedGarments) {
        for (const g of prevState.equippedGarments) cur.equipGarmentLayer(g);
      }
      if (prevState.wearableAttachments) {
        cur.setWearableAttachments(prevState.wearableAttachments);
      }
      if (prevState.uploadedBody !== undefined) {
        cur.setUploadedBody(prevState.uploadedBody);
      }
      if (cur.setUploadedWeapon && prevState.uploadedWeapon !== undefined) {
        cur.setUploadedWeapon(prevState.uploadedWeapon);
      }
      if (prevState.weaponProp !== undefined) {
        cur.setWeaponProp(prevState.weaponProp);
      }
    } catch {
      // Best-effort adapter rollback
    }
    throw err;
  }
}
