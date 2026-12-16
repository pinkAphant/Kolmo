import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  AmmoCrafterSpec,
  CustomCadPartSpec,
  ExportForwardAxis,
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
} from '../types/physicsSchema';
import { validateWeaponSiBounds } from './assemblyVerifier';
import { validateJointGraph } from './jointGraph';
import {
  collectObject3DTextures,
  createAmmoBillboardResources,
  createArmoryMaterials,
  disposeObject3DResources,
} from './materials';
import { buildSegmentedUploadedScene } from './meshSegmenter';
import { buildCustomCadPartGroup } from './parts/cadKernel';
import {
  buildAmmoLodChain,
  buildWeaponRig,
} from './proceduralGeometry';
import {
  buildKhr6DofJoint,
  buildKhrPhysicsManifest,
  computePrincipalInertiaDiagonal,
  getAllArchetypeJoints,
  IMPORTED_ROLE_SPECS,
  RECEIVER_COLLIDER_SPECS,
  WEAPON_ARCHETYPES,
} from './weaponSpecs';

const GLB_MAGIC = 0x46546c67; // "glTF"
const CHUNK_TYPE_JSON = 0x4e4f534a; // "JSON"
const CHUNK_TYPE_BIN = 0x004e4942; // "BIN\0"

// Minimal Node.js FileReader polyfill so Three.js GLTFExporter runs identically in headless Node tests
if (typeof globalThis.FileReader === 'undefined' && typeof Blob !== 'undefined') {
  class NodeFileReader {
    result: ArrayBuffer | string | null = null;
    error: unknown = null;
    onload: ((ev: { target: NodeFileReader }) => void) | null = null;
    onloadend: ((ev: { target: NodeFileReader }) => void) | null = null;
    onerror: ((ev: { target: NodeFileReader }) => void) | null = null;

    readAsArrayBuffer(blob: Blob): void {
      blob.arrayBuffer().then(
        (buf) => {
          this.result = buf;
          this.onload?.({ target: this });
          this.onloadend?.({ target: this });
        },
        (err) => {
          this.error = err;
          this.onerror?.({ target: this });
          this.onloadend?.({ target: this });
        }
      );
    }

    readAsDataURL(blob: Blob): void {
      blob.arrayBuffer().then(
        (buf) => {
          const bytes = new Uint8Array(buf);
          let binary = '';
          for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
          const b64 =
            typeof btoa === 'function' ? btoa(binary) : Buffer.from(buf).toString('base64');
          const mime = blob.type || 'application/octet-stream';
          this.result = `data:${mime};base64,${b64}`;
          this.onload?.({ target: this });
          this.onloadend?.({ target: this });
        },
        (err) => {
          this.error = err;
          this.onerror?.({ target: this });
          this.onloadend?.({ target: this });
        }
      );
    }
  }
  (globalThis as unknown as { FileReader: unknown }).FileReader = NodeFileReader;
}

interface GltfNodeJson {
  name?: string;
  mesh?: number;
  children?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
  extras?: Record<string, unknown>;
  extensions?: Record<string, unknown>;
  [key: string]: unknown;
}

interface GltfAccessorJson {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: string;
  min?: number[];
  max?: number[];
}

interface GltfBufferViewJson {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
}

interface GltfMeshJson {
  name?: string;
  primitives: {
    attributes: Record<string, number>;
    indices?: number;
    material?: number;
    mode?: number;
  }[];
}

interface GltfRootJson {
  asset?: { version?: string; generator?: string; extras?: Record<string, unknown> };
  extensionsUsed?: string[];
  extensionsRequired?: string[];
  extensions?: Record<string, unknown>;
  nodes?: GltfNodeJson[];
  meshes?: GltfMeshJson[];
  accessors?: GltfAccessorJson[];
  bufferViews?: GltfBufferViewJson[];
  textures?: unknown[];
  extras?: Record<string, unknown>;
  [key: string]: unknown;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function omiEntries(ext: unknown): [string, unknown][] {
  const rec = asRecord(ext);
  if (!rec) return [];
  return Object.entries(rec).filter(([key]) => key.startsWith('OMI_'));
}

function placeOmiEntries(
  target: { extensions?: Record<string, unknown> },
  entries: readonly [string, unknown][]
): string[] {
  const placed: string[] = [];
  for (const [key, value] of entries) {
    target.extensions = target.extensions ?? {};
    if (target.extensions[key] === undefined) target.extensions[key] = value;
    placed.push(key);
  }
  return placed;
}

function addOmiExtensionNames(gltf: GltfRootJson, names: Iterable<string>): void {
  const used = new Set(gltf.extensionsUsed ?? []);
  let changed = false;
  for (const name of names) {
    if (!name.startsWith('OMI_') || used.has(name)) continue;
    used.add(name);
    changed = true;
  }
  if (changed) gltf.extensionsUsed = Array.from(used);
}

function stripStuffedOmi(holder: { extras?: Record<string, unknown> }): void {
  const stuffed = asRecord(holder.extras?.gltfExtensions);
  if (!stuffed) return;
  for (const key of Object.keys(stuffed)) {
    if (key.startsWith('OMI_')) delete stuffed[key];
  }
  if (Object.keys(stuffed).length === 0 && holder.extras) delete holder.extras.gltfExtensions;
}

interface ParsedOmiSnapshot {
  root: [string, unknown][];
  nodes: [string, unknown][][];
  used: string[];
}

function snapshotParsedOmi(gltf: GltfRootJson): ParsedOmiSnapshot {
  return {
    root: [
      ...omiEntries(asRecord(gltf.extras)?.gltfExtensions),
      ...omiEntries(gltf.extensions),
    ],
    nodes: (gltf.nodes ?? []).map((node) => [
      ...omiEntries(asRecord(node.extras)?.gltfExtensions),
      ...omiEntries(node.extensions),
    ]),
    used: (gltf.extensionsUsed ?? []).filter((name) => name.startsWith('OMI_')),
  };
}

function restoreParsedOmi(gltf: GltfRootJson, snap: ParsedOmiSnapshot): void {
  const placed = [
    ...placeOmiEntries(gltf, snap.root),
    ...snap.used,
  ];
  (gltf.nodes ?? []).forEach((node, index) => {
    placed.push(...placeOmiEntries(node, snap.nodes[index] ?? []));
  });
  addOmiExtensionNames(gltf, placed);
  stripStuffedOmi(gltf);
  for (const node of gltf.nodes ?? []) stripStuffedOmi(node);
}

export function patchGlbJsonChunk(
  originalBuffer: ArrayBuffer,
  mutator: (gltf: GltfRootJson) => void
): ArrayBuffer {
  const view = new DataView(originalBuffer);
  if (view.getUint32(0, true) !== GLB_MAGIC) {
    throw new Error('Invalid GLB binary header');
  }

  const jsonChunkLen = view.getUint32(12, true);
  if (view.getUint32(16, true) !== CHUNK_TYPE_JSON) {
    throw new Error('Expected JSON chunk at offset 12');
  }

  const jsonBytes = new Uint8Array(originalBuffer, 20, jsonChunkLen);
  const gltf: GltfRootJson = JSON.parse(new TextDecoder('utf-8').decode(jsonBytes));
  const parsedOmi = snapshotParsedOmi(gltf);

  mutator(gltf);
  restoreParsedOmi(gltf, parsedOmi);

  const rawNewJson = new TextEncoder().encode(JSON.stringify(gltf));
  const paddedJsonLen = (rawNewJson.byteLength + 3) & ~3;
  const paddedJson = new Uint8Array(paddedJsonLen);
  paddedJson.set(rawNewJson);
  for (let i = rawNewJson.byteLength; i < paddedJsonLen; i++) {
    paddedJson[i] = 0x20;
  }

  const binOffset = 20 + jsonChunkLen;
  const hasBin = binOffset + 8 <= originalBuffer.byteLength;
  const binSlice = hasBin ? new Uint8Array(originalBuffer, binOffset) : new Uint8Array(0);

  const totalLen = 12 + 8 + paddedJsonLen + binSlice.byteLength;
  const out = new ArrayBuffer(totalLen);
  const outView = new DataView(out);
  const outBytes = new Uint8Array(out);

  outView.setUint32(0, GLB_MAGIC, true);
  outView.setUint32(4, 2, true);
  outView.setUint32(8, totalLen, true);
  outView.setUint32(12, paddedJsonLen, true);
  outView.setUint32(16, CHUNK_TYPE_JSON, true);
  outBytes.set(paddedJson, 20);
  if (hasBin) outBytes.set(binSlice, 20 + paddedJsonLen);

  return out;
}

function readGlbJson(buffer: ArrayBuffer): GltfRootJson | null {
  try {
    if (buffer.byteLength < 12) return null;
    const view = new DataView(buffer);
    if (view.getUint32(0, true) === GLB_MAGIC) {
      if (buffer.byteLength < 20) return null;
      const jsonChunkLen = view.getUint32(12, true);
      if (view.getUint32(16, true) !== CHUNK_TYPE_JSON) return null;
      if (20 + jsonChunkLen > buffer.byteLength) return null;
      const text = new TextDecoder('utf-8').decode(new Uint8Array(buffer, 20, jsonChunkLen));
      return JSON.parse(text) as GltfRootJson;
    }
    const text = new TextDecoder('utf-8').decode(new Uint8Array(buffer)).trim();
    if (!text.startsWith('{')) return null;
    return JSON.parse(text) as GltfRootJson;
  } catch {
    return null;
  }
}

function copyOmiExtensions(
  source: GltfRootJson | null,
  gltf: GltfRootJson,
  renamedFromOriginal?: ReadonlyMap<string, string>
): void {
  if (!source) return;
  const placed = new Set(placeOmiEntries(gltf, omiEntries(source.extensions)));
  const srcByName = new Map<string, GltfNodeJson>();
  for (const node of source.nodes ?? []) {
    if (node.name && !srcByName.has(node.name)) srcByName.set(node.name, node);
  }
  const dstByName = new Map<string, GltfNodeJson>();
  for (const node of gltf.nodes ?? []) {
    if (node.name && !dstByName.has(node.name)) dstByName.set(node.name, node);
  }
  const copyOnto = (srcName: string | undefined, dstNode: GltfNodeJson | undefined) => {
    if (!srcName || !dstNode) return;
    for (const key of placeOmiEntries(dstNode, omiEntries(srcByName.get(srcName)?.extensions))) {
      placed.add(key);
    }
  };
  for (const node of gltf.nodes ?? []) copyOnto(node.name, node);
  if (renamedFromOriginal) {
    for (const [originalSourceName, nodeName] of renamedFromOriginal) {
      if (originalSourceName === nodeName) continue;
      copyOnto(originalSourceName, dstByName.get(nodeName));
    }
  }
  addOmiExtensionNames(gltf, placed);
  const required = (source.extensionsRequired ?? []).filter(
    (name) => name.startsWith('OMI_') && placed.has(name)
  );
  if (required.length === 0) return;
  const next = new Set(gltf.extensionsRequired ?? []);
  for (const name of required) next.add(name);
  gltf.extensionsRequired = Array.from(next);
}

export interface GlbValidationOptions {
  /**
   * When true, intra-mesh 3D triangle-triangle intersections fail validation (`errors`)
   * instead of emitting `warnings` (useful for strict single-manifold shell audits).
   */
  failOnSelfIntersection?: boolean;
}

interface ExtractedValidationTri {
  triIdx: number;
  ax: number; ay: number; az: number;
  bx: number; by: number; bz: number;
  cx: number; cy: number; cz: number;
  unx: number; uny: number; unz: number;
  planeD: number;
  minX: number; minY: number; minZ: number;
  maxX: number; maxY: number; maxZ: number;
  k0: string; k1: string; k2: string;
}

function edgeStrictlyPiercesTri(
  px: number, py: number, pz: number,
  qx: number, qy: number, qz: number,
  tri: ExtractedValidationTri,
  planeEps: number,
  baryMargin: number
): boolean {
  const dp = px * tri.unx + py * tri.uny + pz * tri.unz - tri.planeD;
  const dq = qx * tri.unx + qy * tri.uny + qz * tri.unz - tri.planeD;
  if (Math.abs(dp) <= planeEps || Math.abs(dq) <= planeEps || dp * dq >= 0) {
    return false;
  }
  const t = dp / (dp - dq);
  const ix = px + (qx - px) * t;
  const iy = py + (qy - py) * t;
  const iz = pz + (qz - pz) * t;

  // Barycentric coordinates of I in (A, B, C)
  const v0x = tri.bx - tri.ax;
  const v0y = tri.by - tri.ay;
  const v0z = tri.bz - tri.az;
  const v1x = tri.cx - tri.ax;
  const v1y = tri.cy - tri.ay;
  const v1z = tri.cz - tri.az;
  const v2x = ix - tri.ax;
  const v2y = iy - tri.ay;
  const v2z = iz - tri.az;

  const d00 = v0x * v0x + v0y * v0y + v0z * v0z;
  const d01 = v0x * v1x + v0y * v1y + v0z * v1z;
  const d11 = v1x * v1x + v1y * v1y + v1z * v1z;
  const d20 = v2x * v0x + v2y * v0y + v2z * v0z;
  const d21 = v2x * v1x + v2y * v1y + v2z * v1z;
  const denom = d00 * d11 - d01 * d01;
  if (Math.abs(denom) <= 1e-20) return false;

  const invDenom = 1.0 / denom;
  const v = (d11 * d20 - d01 * d21) * invDenom;
  const w = (d00 * d21 - d01 * d20) * invDenom;
  const u = 1.0 - v - w;
  return u > baryMargin && v > baryMargin && w > baryMargin;
}

function anyEdgePiercesTri(
  src: ExtractedValidationTri,
  dst: ExtractedValidationTri,
  planeEps: number,
  baryMargin: number
): boolean {
  return (
    edgeStrictlyPiercesTri(src.ax, src.ay, src.az, src.bx, src.by, src.bz, dst, planeEps, baryMargin) ||
    edgeStrictlyPiercesTri(src.bx, src.by, src.bz, src.cx, src.cy, src.cz, dst, planeEps, baryMargin) ||
    edgeStrictlyPiercesTri(src.cx, src.cy, src.cz, src.ax, src.ay, src.az, dst, planeEps, baryMargin)
  );
}

function trianglesProperlySelfIntersect(
  a: ExtractedValidationTri,
  b: ExtractedValidationTri,
  planeEps: number
): boolean {
  if (
    a.maxX < b.minX - planeEps || a.minX > b.maxX + planeEps ||
    a.maxY < b.minY - planeEps || a.minY > b.maxY + planeEps ||
    a.maxZ < b.minZ - planeEps || a.minZ > b.maxZ + planeEps
  ) {
    return false;
  }
  // Skip topologically adjacent faces that share a quantized vertex
  if (
    a.k0 === b.k0 || a.k0 === b.k1 || a.k0 === b.k2 ||
    a.k1 === b.k0 || a.k1 === b.k1 || a.k1 === b.k2 ||
    a.k2 === b.k0 || a.k2 === b.k1 || a.k2 === b.k2
  ) {
    return false;
  }
  // Interior edge pierce on either triangle, or mutual boundary-inclusive edge cross
  if (anyEdgePiercesTri(a, b, planeEps, 1e-4) || anyEdgePiercesTri(b, a, planeEps, 1e-4)) {
    return true;
  }
  return anyEdgePiercesTri(a, b, planeEps, -1e-5) && anyEdgePiercesTri(b, a, planeEps, -1e-5);
}

/**
 * Production Khronos glTF 2.0 + KHR_physics_rigid_bodies + KHR_implicit_shapes binary validator.
 * Verifies header/chunk alignment, float32 accessor invariants, zero NaN/Inf vertices, strictly unit normals,
 * zero degenerate or coincident duplicate triangles, spatial-hashed 3D intra-mesh self-intersections,
 * scene-graph DAG acyclicity, and semantic + graph-cycle integrity across KHR physics joints & shapes.
 */
export function validateGlbBinary(
  buffer: ArrayBuffer,
  options?: GlbValidationOptions
): GlbValidationReport {
  const errors: string[] = [];
  const warnings: string[] = [];

  const stats = {
    byteSize: buffer.byteLength,
    nodes: 0,
    meshes: 0,
    triangles: 0,
    joints: 0,
    shapes: 0,
    textures: 0,
  };

  if (buffer.byteLength < 20) {
    return { valid: false, errors: ['GLB buffer shorter than 20-byte header'], warnings, stats };
  }

  const view = new DataView(buffer);
  const magic = view.getUint32(0, true);
  const version = view.getUint32(4, true);
  const declaredLen = view.getUint32(8, true);

  if (magic !== GLB_MAGIC) errors.push(`Invalid GLB magic 0x${magic.toString(16)}`);
  if (version !== 2) errors.push(`Unsupported glTF version ${version} (expected 2)`);
  if (declaredLen !== buffer.byteLength) {
    errors.push(`Header length ${declaredLen} !== actual byteLength ${buffer.byteLength}`);
  }
  if (buffer.byteLength % 4 !== 0) {
    errors.push(`Total GLB byteLength ${buffer.byteLength} is not 4-byte aligned`);
  }

  const jsonLen = view.getUint32(12, true);
  const jsonType = view.getUint32(16, true);
  if (jsonType !== CHUNK_TYPE_JSON) {
    errors.push('First GLB chunk is not JSON (0x4E4F534A)');
    return { valid: false, errors, warnings, stats };
  }
  if (jsonLen % 4 !== 0) errors.push('JSON chunk byteLength is not 4-byte aligned');

  let gltf: GltfRootJson;
  try {
    const jsonText = new TextDecoder('utf-8').decode(new Uint8Array(buffer, 20, jsonLen));
    gltf = JSON.parse(jsonText) as GltfRootJson;
  } catch (e) {
    errors.push(`JSON chunk parse error: ${e instanceof Error ? e.message : String(e)}`);
    return { valid: false, errors, warnings, stats };
  }

  let binBytes: Uint8Array | null = null;
  const binOffset = 20 + jsonLen;
  if (binOffset + 8 <= buffer.byteLength) {
    const binLen = view.getUint32(binOffset, true);
    const binType = view.getUint32(binOffset + 4, true);
    if (binType !== CHUNK_TYPE_BIN) {
      errors.push(`Second GLB chunk type 0x${binType.toString(16)} is not BIN`);
    } else {
      binBytes = new Uint8Array(buffer, binOffset + 8, binLen);
    }
  }

  const nodes = gltf.nodes ?? [];
  const meshes = gltf.meshes ?? [];
  const accessors = gltf.accessors ?? [];
  const bufferViews = gltf.bufferViews ?? [];
  stats.nodes = nodes.length;
  stats.meshes = meshes.length;
  stats.textures = (gltf.textures ?? []).length;

  // 1. Validate scene-graph node bounds, single-parent tree invariant, and DAG acyclicity
  const parentOfNode = new Int32Array(nodes.length).fill(-1);
  for (let u = 0; u < nodes.length; u++) {
    const n = nodes[u];
    if (n.mesh !== undefined && (n.mesh < 0 || n.mesh >= meshes.length)) {
      errors.push(`Node[${u}] "${n.name ?? ''}" references out-of-bounds mesh ${n.mesh}`);
    }
    if (n.children) {
      for (const c of n.children) {
        if (!Number.isInteger(c) || c < 0 || c >= nodes.length) {
          errors.push(`Node[${u}] "${n.name ?? ''}" references out-of-bounds child node ${c}`);
          continue;
        }
        if (c === u) {
          errors.push(`Scene graph cycle: Node[${u}] "${n.name ?? ''}" lists itself in children`);
          continue;
        }
        if (parentOfNode[c] !== -1) {
          errors.push(
            `glTF node tree violation: Node[${c}] "${nodes[c]?.name ?? ''}" has multiple parents (${parentOfNode[c]} and ${u})`
          );
        } else {
          parentOfNode[c] = u;
        }
      }
    }
  }
  {
    const visitState = new Uint8Array(nodes.length); // 0 = unvisited, 1 = visiting, 2 = done
    let cycleReported = false;
    const dfsScene = (u: number): void => {
      visitState[u] = 1;
      for (const c of nodes[u].children ?? []) {
        if (c < 0 || c >= nodes.length) continue;
        if (visitState[c] === 1) {
          if (!cycleReported) {
            errors.push(`Scene graph cycle detected involving Node[${c}] "${nodes[c]?.name ?? ''}"`);
            cycleReported = true;
          }
        } else if (visitState[c] === 0) {
          dfsScene(c);
        }
      }
      visitState[u] = 2;
    };
    for (let u = 0; u < nodes.length; u++) {
      if (visitState[u] === 0) dfsScene(u);
    }
  }

  // 2. Validate mesh primitives, accessors, triangles, unit normals, duplicate faces, and self-intersections
  let nonUnitNormalCount = 0;
  let nanVertexCount = 0;
  let outOfBoundsIndexCount = 0;
  let degenerateTriCount = 0;
  let duplicateTriCount = 0;
  let selfIntersectingPairCount = 0;
  const degenerateDetails: string[] = [];
  const duplicateDetails: string[] = [];
  const selfIntersectDetails: string[] = [];

  for (let mIdx = 0; mIdx < meshes.length; mIdx++) {
    const mesh = meshes[mIdx];
    const meshLabel = `Mesh[${mIdx}] "${mesh.name ?? 'unnamed'}"`;
    for (let pIdx = 0; pIdx < mesh.primitives.length; pIdx++) {
      const prim = mesh.primitives[pIdx];
      if (prim.mode !== undefined && prim.mode !== 4) continue;
      const posIdx = prim.attributes.POSITION;
      const normIdx = prim.attributes.NORMAL;
      if (posIdx === undefined) {
        errors.push(`${meshLabel} prim[${pIdx}] missing POSITION attribute`);
        continue;
      }
      const posAcc = accessors[posIdx];
      if (!posAcc) {
        errors.push(`Out-of-bounds POSITION accessor ${posIdx}`);
        continue;
      }
      if (posAcc.componentType !== 5126 || posAcc.type !== 'VEC3') {
        errors.push(
          `${meshLabel} prim[${pIdx}] POSITION accessor ${posIdx} must be VEC3 FLOAT (5126), got ${posAcc.type}/${posAcc.componentType}`
        );
        continue;
      }

      if (prim.indices !== undefined) {
        const idxAcc = accessors[prim.indices];
        if (!idxAcc) {
          errors.push(`Out-of-bounds indices accessor ${prim.indices}`);
          continue;
        }
        if (
          idxAcc.componentType !== 5121 &&
          idxAcc.componentType !== 5123 &&
          idxAcc.componentType !== 5125
        ) {
          errors.push(
            `${meshLabel} prim[${pIdx}] indices accessor ${prim.indices} has invalid componentType ${idxAcc.componentType}`
          );
          continue;
        }
        stats.triangles += Math.floor(idxAcc.count / 3);
      } else {
        stats.triangles += Math.floor(posAcc.count / 3);
      }

      if (binBytes && posAcc.bufferView !== undefined) {
        const bv = bufferViews[posAcc.bufferView];
        if (!bv) {
          errors.push(`Out-of-bounds bufferView ${posAcc.bufferView} on POSITION accessor ${posIdx}`);
          continue;
        }
        const byteOff = (bv.byteOffset ?? 0) + (posAcc.byteOffset ?? 0);
        const stride = bv.byteStride ?? 12;
        const dv = new DataView(binBytes.buffer, binBytes.byteOffset, binBytes.byteLength);

        let minX = Infinity;
        let minY = Infinity;
        let minZ = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        let maxZ = -Infinity;

        for (let i = 0; i < posAcc.count; i++) {
          const o = byteOff + i * stride;
          if (o + 12 > binBytes.byteLength) {
            errors.push(`POSITION accessor ${posIdx} exceeds BIN chunk bounds`);
            break;
          }
          const x = dv.getFloat32(o, true);
          const y = dv.getFloat32(o + 4, true);
          const z = dv.getFloat32(o + 8, true);
          if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
            nanVertexCount++;
          } else {
            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (z < minZ) minZ = z;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
            if (z > maxZ) maxZ = z;
          }
        }

        const hasValidBounds = Number.isFinite(minX) && Number.isFinite(maxX);
        const diagSq = hasValidBounds
          ? (maxX - minX) ** 2 + (maxY - minY) ** 2 + (maxZ - minZ) ** 2
          : 1.0;
        const diag = Math.sqrt(Math.max(1e-12, diagSq));
        const areaTwiceEps = Math.max(1e-12, diagSq * 1e-11);
        const quantScale = 1.0 / Math.max(1e-7, diag * 1e-5);
        const planeEps = Math.max(1e-7, diag * 1e-5);

        const seenOrientedFaceKeys = new Set<string>();
        const seenUnorientedFaceKeys = new Set<string>();
        const extractedTris: ExtractedValidationTri[] = [];

        const quantKey = (x: number, y: number, z: number): string =>
          `${Math.round(x * quantScale)},${Math.round(y * quantScale)},${Math.round(z * quantScale)}`;

        const checkTri = (triIdx: number, i0: number, i1: number, i2: number) => {
          if (
            i0 < 0 || i1 < 0 || i2 < 0 ||
            i0 >= posAcc.count || i1 >= posAcc.count || i2 >= posAcc.count
          ) {
            outOfBoundsIndexCount++;
            return;
          }
          if (i0 === i1 || i1 === i2 || i2 === i0) {
            degenerateTriCount++;
            if (degenerateDetails.length < 4) {
              degenerateDetails.push(
                `${meshLabel} prim[${pIdx}] tri[${triIdx}] repeated index (${i0},${i1},${i2})`
              );
            }
            return;
          }
          const o0 = byteOff + i0 * stride;
          const o1 = byteOff + i1 * stride;
          const o2 = byteOff + i2 * stride;
          if (
            o0 + 12 > binBytes!.byteLength ||
            o1 + 12 > binBytes!.byteLength ||
            o2 + 12 > binBytes!.byteLength
          ) {
            outOfBoundsIndexCount++;
            return;
          }
          const ax = dv.getFloat32(o0, true);
          const ay = dv.getFloat32(o0 + 4, true);
          const az = dv.getFloat32(o0 + 8, true);
          const bx = dv.getFloat32(o1, true);
          const by = dv.getFloat32(o1 + 4, true);
          const bz = dv.getFloat32(o1 + 8, true);
          const cx = dv.getFloat32(o2, true);
          const cy = dv.getFloat32(o2 + 4, true);
          const cz = dv.getFloat32(o2 + 8, true);

          const e1x = bx - ax;
          const e1y = by - ay;
          const e1z = bz - az;
          const e2x = cx - ax;
          const e2y = cy - ay;
          const e2z = cz - az;

          const nx = e1y * e2z - e1z * e2y;
          const ny = e1z * e2x - e1x * e2z;
          const nz = e1x * e2y - e1y * e2x;
          const crossLen = Math.sqrt(nx * nx + ny * ny + nz * nz);
          if (!Number.isFinite(crossLen) || crossLen <= areaTwiceEps) {
            degenerateTriCount++;
            if (degenerateDetails.length < 4) {
              degenerateDetails.push(`${meshLabel} prim[${pIdx}] tri[${triIdx}] zero area`);
            }
            return;
          }

          const k0 = quantKey(ax, ay, az);
          const k1 = quantKey(bx, by, bz);
          const k2 = quantKey(cx, cy, cz);

          // Cyclic canonical winding key catches exact duplicate faces unconditionally
          const orientedKey =
            k0 <= k1 && k0 <= k2
              ? `${k0}|${k1}|${k2}`
              : k1 <= k0 && k1 <= k2
                ? `${k1}|${k2}|${k0}`
                : `${k2}|${k0}|${k1}`;
          const sorted = [k0, k1, k2].sort();
          const unorientedKey = `${sorted[0]}|${sorted[1]}|${sorted[2]}`;

          if (seenOrientedFaceKeys.has(orientedKey)) {
            duplicateTriCount++;
            if (duplicateDetails.length < 4) {
              duplicateDetails.push(`${meshLabel} prim[${pIdx}] tri[${triIdx}] duplicate coincident face`);
            }
            return;
          }
          seenOrientedFaceKeys.add(orientedKey);

          if (seenUnorientedFaceKeys.has(unorientedKey) && options?.failOnSelfIntersection) {
            duplicateTriCount++;
            if (duplicateDetails.length < 4) {
              duplicateDetails.push(`${meshLabel} prim[${pIdx}] tri[${triIdx}] opposite-winding coincident face`);
            }
            return;
          }
          seenUnorientedFaceKeys.add(unorientedKey);

          const invCross = 1.0 / crossLen;
          const unx = nx * invCross;
          const uny = ny * invCross;
          const unz = nz * invCross;
          extractedTris.push({
            triIdx,
            ax, ay, az,
            bx, by, bz,
            cx, cy, cz,
            unx, uny, unz,
            planeD: unx * ax + uny * ay + unz * az,
            minX: Math.min(ax, bx, cx),
            minY: Math.min(ay, by, cy),
            minZ: Math.min(az, bz, cz),
            maxX: Math.max(ax, bx, cx),
            maxY: Math.max(ay, by, cy),
            maxZ: Math.max(az, bz, cz),
            k0, k1, k2,
          });
        };

        if (prim.indices !== undefined) {
          const idxAcc = accessors[prim.indices];
          if (idxAcc && idxAcc.bufferView !== undefined) {
            const ibv = bufferViews[idxAcc.bufferView];
            const iByteOff = (ibv.byteOffset ?? 0) + (idxAcc.byteOffset ?? 0);
            const elemBytes =
              idxAcc.componentType === 5121 ? 1 : idxAcc.componentType === 5123 ? 2 : 4;
            const iStride = ibv.byteStride ?? elemBytes;
            const readIdx = (k: number): number => {
              const io = iByteOff + k * iStride;
              if (io + elemBytes > binBytes!.byteLength) return -1;
              if (idxAcc.componentType === 5121) return dv.getUint8(io);
              if (idxAcc.componentType === 5123) return dv.getUint16(io, true);
              return dv.getUint32(io, true);
            };
            const triTotal = Math.floor(idxAcc.count / 3);
            for (let t = 0; t < triTotal; t++) {
              checkTri(t, readIdx(t * 3), readIdx(t * 3 + 1), readIdx(t * 3 + 2));
            }
          }
        } else {
          const triTotal = Math.floor(posAcc.count / 3);
          for (let t = 0; t < triTotal; t++) {
            checkTri(t, t * 3, t * 3 + 1, t * 3 + 2);
          }
        }

        // Spatial-hashed 3D intra-mesh self-intersection check
        if (hasValidBounds && extractedTris.length >= 2 && extractedTris.length <= 12000) {
          const G = 12;
          const spanX = Math.max(1e-6, maxX - minX);
          const spanY = Math.max(1e-6, maxY - minY);
          const spanZ = Math.max(1e-6, maxZ - minZ);
          const buckets = new Map<number, number[]>();

          const clampCell = (v: number, lo: number, span: number): number =>
            Math.max(0, Math.min(G - 1, Math.floor(((v - lo) / span) * G)));

          for (let idx = 0; idx < extractedTris.length; idx++) {
            const tr = extractedTris[idx];
            const x0 = clampCell(tr.minX, minX, spanX);
            const x1 = clampCell(tr.maxX, minX, spanX);
            const y0 = clampCell(tr.minY, minY, spanY);
            const y1 = clampCell(tr.maxY, minY, spanY);
            const z0 = clampCell(tr.minZ, minZ, spanZ);
            const z1 = clampCell(tr.maxZ, minZ, spanZ);
            for (let gx = x0; gx <= x1; gx++) {
              for (let gy = y0; gy <= y1; gy++) {
                for (let gz = z0; gz <= z1; gz++) {
                  const key = (gx * G + gy) * G + gz;
                  let list = buckets.get(key);
                  if (!list) {
                    list = [];
                    buckets.set(key, list);
                  }
                  list.push(idx);
                }
              }
            }
          }

          const nTris = extractedTris.length;
          const testedPairs = new Set<number>();
          buckets.forEach((list) => {
            if (list.length < 2) return;
            for (let i = 0; i < list.length; i++) {
              const aIdx = list[i];
              for (let j = i + 1; j < list.length; j++) {
                const bIdx = list[j];
                const lo = aIdx < bIdx ? aIdx : bIdx;
                const hi = aIdx < bIdx ? bIdx : aIdx;
                const pairKey = lo * nTris + hi;
                if (testedPairs.has(pairKey)) continue;
                testedPairs.add(pairKey);

                const triA = extractedTris[lo];
                const triB = extractedTris[hi];
                if (trianglesProperlySelfIntersect(triA, triB, planeEps)) {
                  selfIntersectingPairCount++;
                  if (selfIntersectDetails.length < 4) {
                    selfIntersectDetails.push(
                      `${meshLabel} prim[${pIdx}] tri[${triA.triIdx}]x[${triB.triIdx}]`
                    );
                  }
                }
              }
            }
          });
        }
      }

      if (normIdx !== undefined) {
        const normAcc = accessors[normIdx];
        if (!normAcc) {
          errors.push(`Out-of-bounds NORMAL accessor ${normIdx}`);
        } else if (normAcc.componentType !== 5126 || normAcc.type !== 'VEC3') {
          errors.push(
            `${meshLabel} prim[${pIdx}] NORMAL accessor ${normIdx} must be VEC3 FLOAT (5126), got ${normAcc.type}/${normAcc.componentType}`
          );
        } else if (binBytes && normAcc.bufferView !== undefined) {
          const bv = bufferViews[normAcc.bufferView];
          if (bv) {
            const byteOff = (bv.byteOffset ?? 0) + (normAcc.byteOffset ?? 0);
            const stride = bv.byteStride ?? 12;
            const dv = new DataView(binBytes.buffer, binBytes.byteOffset, binBytes.byteLength);
            for (let i = 0; i < normAcc.count; i++) {
              const o = byteOff + i * stride;
              if (o + 12 > binBytes.byteLength) break;
              const nx = dv.getFloat32(o, true);
              const ny = dv.getFloat32(o + 4, true);
              const nz = dv.getFloat32(o + 8, true);
              const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
              if (!Number.isFinite(len) || Math.abs(len - 1.0) > 0.02) {
                nonUnitNormalCount++;
              }
            }
          }
        }
      }

      if (prim.attributes.TEXCOORD_0 === undefined) {
        warnings.push(`${meshLabel} prim[${pIdx}] missing TEXCOORD_0`);
      }
    }
  }

  if (nanVertexCount > 0) errors.push(`${nanVertexCount} non-finite (NaN/Inf) vertex positions found`);
  if (outOfBoundsIndexCount > 0) {
    errors.push(`${outOfBoundsIndexCount} out-of-bounds triangle vertex indices found`);
  }
  if (degenerateTriCount > 0) {
    errors.push(
      `${degenerateTriCount} degenerate triangles found (${degenerateDetails.join('; ')})`
    );
  }
  if (duplicateTriCount > 0) {
    errors.push(
      `${duplicateTriCount} duplicate coincident triangles found (${duplicateDetails.join('; ')})`
    );
  }
  if (selfIntersectingPairCount > 0) {
    const msg = `${selfIntersectingPairCount} self-intersecting triangle pairs found (${selfIntersectDetails.join('; ')})`;
    if (options?.failOnSelfIntersection) {
      errors.push(msg);
    } else {
      warnings.push(msg);
    }
  }
  if (nonUnitNormalCount > 0) {
    errors.push(`${nonUnitNormalCount} non-unit vertex normals (|n| != 1.0) found`);
  }

  // 3. Validate KHR_implicit_shapes & KHR_physics_rigid_bodies semantic + graph integrity
  interface ImplicitShapeJson {
    type?: string;
    box?: { size?: number[] };
    sphere?: { radius?: number };
    capsule?: { height?: number; radiusTop?: number; radiusBottom?: number };
    cylinder?: { height?: number; radiusTop?: number; radiusBottom?: number };
  }
  interface JointLimitJson {
    linearAxes?: number[];
    angularAxes?: number[];
    min?: number;
    max?: number;
    stiffness?: number;
    damping?: number;
  }
  interface JointDriveJson {
    type?: string;
    mode?: string;
    axis?: number;
    positionTarget?: number;
    velocityTarget?: number;
    stiffness?: number;
    damping?: number;
    maxForce?: number;
  }
  interface PhysicsJointDefJson {
    limits?: JointLimitJson[];
    drives?: JointDriveJson[];
  }

  const implicitExt = gltf.extensions?.KHR_implicit_shapes as
    | { shapes?: ImplicitShapeJson[] }
    | undefined;
  const physExt = gltf.extensions?.KHR_physics_rigid_bodies as
    | {
        physicsMaterials?: unknown[];
        collisionFilters?: unknown[];
        physicsJoints?: PhysicsJointDefJson[];
      }
    | undefined;

  const shapes = implicitExt?.shapes ?? [];
  const joints = physExt?.physicsJoints ?? [];
  const physMats = physExt?.physicsMaterials ?? [];
  const filters = physExt?.collisionFilters ?? [];
  stats.shapes = shapes.length;
  stats.joints = joints.length;

  const extUsed = new Set(gltf.extensionsUsed ?? []);
  if (implicitExt && !extUsed.has('KHR_implicit_shapes')) {
    errors.push('KHR_implicit_shapes used in extensions but missing from extensionsUsed');
  }
  if (physExt && !extUsed.has('KHR_physics_rigid_bodies')) {
    errors.push('KHR_physics_rigid_bodies used in extensions but missing from extensionsUsed');
  }

  shapes.forEach((sh, sIdx) => {
    if (!sh || typeof sh.type !== 'string') {
      errors.push(`KHR_implicit_shapes.shapes[${sIdx}] missing type`);
      return;
    }
    if (sh.type === 'box') {
      const sz = sh.box?.size;
      if (!Array.isArray(sz) || sz.length !== 3 || sz.some((v) => !Number.isFinite(v) || v <= 0)) {
        errors.push(`KHR_implicit_shapes.shapes[${sIdx}] box.size must be 3 positive numbers`);
      }
    } else if (sh.type === 'sphere') {
      const r = sh.sphere?.radius;
      if (r === undefined || !Number.isFinite(r) || r <= 0) {
        errors.push(`KHR_implicit_shapes.shapes[${sIdx}] sphere.radius must be > 0`);
      }
    } else if (sh.type === 'capsule') {
      const c = sh.capsule;
      if (
        !c ||
        !Number.isFinite(c.height ?? -1) ||
        (c.height ?? -1) < 0 ||
        !Number.isFinite(c.radiusTop ?? 0) ||
        (c.radiusTop ?? 0) <= 0 ||
        !Number.isFinite(c.radiusBottom ?? 0) ||
        (c.radiusBottom ?? 0) <= 0
      ) {
        errors.push(`KHR_implicit_shapes.shapes[${sIdx}] capsule has invalid dimensions`);
      }
    } else if (sh.type === 'cylinder') {
      const c = sh.cylinder;
      if (
        !c ||
        !Number.isFinite(c.height ?? 0) ||
        (c.height ?? 0) <= 0 ||
        !Number.isFinite(c.radiusTop ?? -1) ||
        (c.radiusTop ?? -1) < 0 ||
        !Number.isFinite(c.radiusBottom ?? -1) ||
        (c.radiusBottom ?? -1) < 0 ||
        (c.radiusTop ?? 0) + (c.radiusBottom ?? 0) <= 0
      ) {
        errors.push(`KHR_implicit_shapes.shapes[${sIdx}] cylinder has invalid dimensions`);
      }
    }
  });

  joints.forEach((jDef, jIdx) => {
    (jDef.limits ?? []).forEach((lim, lIdx) => {
      const lin = lim.linearAxes ?? [];
      const ang = lim.angularAxes ?? [];
      if (lin.length === 0 && ang.length === 0) {
        errors.push(`physicsJoint[${jIdx}] limit[${lIdx}] specifies neither linearAxes nor angularAxes`);
      }
      for (const ax of [...lin, ...ang]) {
        if (!Number.isInteger(ax) || ax < 0 || ax > 2) {
          errors.push(`physicsJoint[${jIdx}] limit[${lIdx}] axis ${ax} out of [0, 1, 2]`);
        }
      }
      if (lim.min !== undefined && !Number.isFinite(lim.min)) {
        errors.push(`physicsJoint[${jIdx}] limit[${lIdx}] min is non-finite`);
      }
      if (lim.max !== undefined && !Number.isFinite(lim.max)) {
        errors.push(`physicsJoint[${jIdx}] limit[${lIdx}] max is non-finite`);
      }
      if (
        lim.min !== undefined &&
        lim.max !== undefined &&
        Number.isFinite(lim.min) &&
        Number.isFinite(lim.max) &&
        lim.min > lim.max
      ) {
        errors.push(`physicsJoint[${jIdx}] limit[${lIdx}] min (${lim.min}) > max (${lim.max})`);
      }
      if (lim.stiffness !== undefined && (!Number.isFinite(lim.stiffness) || lim.stiffness < 0)) {
        errors.push(`physicsJoint[${jIdx}] limit[${lIdx}] stiffness (${lim.stiffness}) must be >= 0`);
      }
      if (lim.damping !== undefined && (!Number.isFinite(lim.damping) || lim.damping < 0)) {
        errors.push(`physicsJoint[${jIdx}] limit[${lIdx}] damping (${lim.damping}) must be >= 0`);
      }
    });

    (jDef.drives ?? []).forEach((drv, dIdx) => {
      if (drv.type !== 'linear' && drv.type !== 'angular') {
        errors.push(`physicsJoint[${jIdx}] drive[${dIdx}] invalid type "${String(drv.type)}"`);
      }
      if (drv.mode !== 'force' && drv.mode !== 'acceleration') {
        errors.push(`physicsJoint[${jIdx}] drive[${dIdx}] invalid mode "${String(drv.mode)}"`);
      }
      if (!Number.isInteger(drv.axis) || (drv.axis ?? -1) < 0 || (drv.axis ?? -1) > 2) {
        errors.push(`physicsJoint[${jIdx}] drive[${dIdx}] invalid axis ${String(drv.axis)}`);
      }
      if (drv.stiffness !== undefined && (!Number.isFinite(drv.stiffness) || drv.stiffness < 0)) {
        errors.push(`physicsJoint[${jIdx}] drive[${dIdx}] stiffness (${drv.stiffness}) must be >= 0`);
      }
      if (drv.damping !== undefined && (!Number.isFinite(drv.damping) || drv.damping < 0)) {
        errors.push(`physicsJoint[${jIdx}] drive[${dIdx}] damping (${drv.damping}) must be >= 0`);
      }
      if (drv.maxForce !== undefined && (!Number.isFinite(drv.maxForce) || drv.maxForce < 0)) {
        errors.push(`physicsJoint[${jIdx}] drive[${dIdx}] maxForce (${drv.maxForce}) must be >= 0`);
      }
    });
  });

  const jointEdges = new Map<number, number>();
  const seenJointBindings = new Set<string>();

  nodes.forEach((n, idx) => {
    const nPhys = n.extensions?.KHR_physics_rigid_bodies as
      | {
          motion?: { mass?: number; isKinematic?: boolean };
          collider?: {
            geometry?: { shape?: number };
            physicsMaterial?: number;
            collisionFilter?: number;
          };
          joint?: { joint?: number; connectedNode?: number };
        }
      | undefined;
    if (!nPhys) return;

    if (nPhys.motion && !nPhys.motion.isKinematic && nPhys.motion.mass !== undefined) {
      if (!Number.isFinite(nPhys.motion.mass) || nPhys.motion.mass <= 0) {
        errors.push(`Node[${idx}] "${n.name}" dynamic motion.mass (${nPhys.motion.mass}) must be > 0`);
      }
    }

    if (nPhys.collider?.geometry?.shape !== undefined) {
      const sIdx = nPhys.collider.geometry.shape;
      if (sIdx < 0 || sIdx >= shapes.length) {
        errors.push(`Node[${idx}] "${n.name}" references out-of-bounds shape ${sIdx}`);
      }
    }
    if (nPhys.collider?.physicsMaterial !== undefined) {
      if (nPhys.collider.physicsMaterial < 0 || nPhys.collider.physicsMaterial >= physMats.length) {
        errors.push(`Node[${idx}] "${n.name}" references out-of-bounds physicsMaterial`);
      }
    }
    if (nPhys.collider?.collisionFilter !== undefined) {
      if (nPhys.collider.collisionFilter < 0 || nPhys.collider.collisionFilter >= filters.length) {
        errors.push(`Node[${idx}] "${n.name}" references out-of-bounds collisionFilter`);
      }
    }
    if (nPhys.joint) {
      const jIdx = nPhys.joint.joint;
      const cIdx = nPhys.joint.connectedNode;
      if (jIdx === undefined || jIdx < 0 || jIdx >= joints.length) {
        errors.push(`Node[${idx}] "${n.name}" references out-of-bounds physicsJoint ${jIdx}`);
      }
      if (cIdx === undefined || cIdx < 0 || cIdx >= nodes.length) {
        errors.push(`Node[${idx}] "${n.name}" joint connectedNode ${cIdx} is out of bounds`);
      } else if (cIdx === idx) {
        errors.push(`Node[${idx}] "${n.name}" has self-referential joint connectedNode ${cIdx}`);
      } else {
        if (!nodes[cIdx].extensions?.KHR_physics_rigid_bodies) {
          errors.push(
            `Node[${idx}] "${n.name}" joint connectedNode[${cIdx}] "${nodes[cIdx].name}" lacks KHR_physics_rigid_bodies`
          );
        }
        const pairKey = `${idx}->${cIdx}:${jIdx ?? -1}`;
        if (seenJointBindings.has(pairKey)) {
          errors.push(`Duplicate KHR joint binding ${pairKey} on Node[${idx}] "${n.name}"`);
        }
        seenJointBindings.add(pairKey);
        jointEdges.set(idx, cIdx);
      }
    }
  });
  errors.push(...validateJointGraph(nodes));

  // Detect directed cycles in the KHR physics joint graph (e.g. A -> B -> A)
  if (jointEdges.size > 0) {
    const jState = new Uint8Array(nodes.length); // 0 = unvisited, 1 = visiting, 2 = done
    let jointCycleReported = false;
    for (const startIdx of jointEdges.keys()) {
      if (jState[startIdx] !== 0) continue;
      let curr: number | undefined = startIdx;
      while (curr !== undefined && jState[curr] === 0) {
        jState[curr] = 1;
        curr = jointEdges.get(curr);
      }
      if (curr !== undefined && jState[curr] === 1 && !jointCycleReported) {
        errors.push(
          `KHR physics joint graph cycle detected involving Node[${curr}] "${nodes[curr]?.name ?? ''}"`
        );
        jointCycleReported = true;
      }
      let mark: number | undefined = startIdx;
      while (mark !== undefined && jState[mark] === 1) {
        jState[mark] = 2;
        mark = jointEdges.get(mark);
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    stats,
  };
}

function downloadBinary(buffer: ArrayBuffer, filename: string): void {
  const blob = new Blob([buffer], { type: 'model/gltf-binary' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function sanitizeGeometryForFlatGlbExport(geom: THREE.BufferGeometry): THREE.BufferGeometry {
  const nonIdx = geom.index ? geom.toNonIndexed() : geom.clone();
  const pos = nonIdx.attributes.position as THREE.BufferAttribute | undefined;
  if (!pos || pos.count < 3) return nonIdx;

  const uv = nonIdx.attributes.uv as THREE.BufferAttribute | undefined;
  const triCount = Math.floor(pos.count / 3);
  const validTris: number[] = [];

  for (let t = 0; t < triCount; t++) {
    const v0 = t * 3;
    const ax = pos.getX(v0);
    const ay = pos.getY(v0);
    const az = pos.getZ(v0);
    const bx = pos.getX(v0 + 1);
    const by = pos.getY(v0 + 1);
    const bz = pos.getZ(v0 + 1);
    const cx = pos.getX(v0 + 2);
    const cy = pos.getY(v0 + 2);
    const cz = pos.getZ(v0 + 2);

    const e1x = bx - ax;
    const e1y = by - ay;
    const e1z = bz - az;
    const e2x = cx - ax;
    const e2y = cy - ay;
    const e2z = cz - az;

    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const crossLen = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (Number.isFinite(crossLen) && crossLen > 1e-10) {
      validTris.push(t);
    }
  }

  const outCount = validTris.length * 3;
  const outPos = new Float32Array(outCount * 3);
  const outNorm = new Float32Array(outCount * 3);
  const outUv = new Float32Array(outCount * 2);

  for (let i = 0; i < validTris.length; i++) {
    const v0 = validTris[i] * 3;
    const ax = pos.getX(v0);
    const ay = pos.getY(v0);
    const az = pos.getZ(v0);
    const bx = pos.getX(v0 + 1);
    const by = pos.getY(v0 + 1);
    const bz = pos.getZ(v0 + 1);
    const cx = pos.getX(v0 + 2);
    const cy = pos.getY(v0 + 2);
    const cz = pos.getZ(v0 + 2);

    const e1x = bx - ax;
    const e1y = by - ay;
    const e1z = bz - az;
    const e2x = cx - ax;
    const e2y = cy - ay;
    const e2z = cz - az;
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    nx /= len;
    ny /= len;
    nz /= len;

    const pBase = i * 9;
    outPos[pBase] = ax;
    outPos[pBase + 1] = ay;
    outPos[pBase + 2] = az;
    outPos[pBase + 3] = bx;
    outPos[pBase + 4] = by;
    outPos[pBase + 5] = bz;
    outPos[pBase + 6] = cx;
    outPos[pBase + 7] = cy;
    outPos[pBase + 8] = cz;

    for (let k = 0; k < 3; k++) {
      outNorm[pBase + k * 3] = nx;
      outNorm[pBase + k * 3 + 1] = ny;
      outNorm[pBase + k * 3 + 2] = nz;
      const uOff = i * 6 + k * 2;
      if (uv) {
        outUv[uOff] = uv.getX(v0 + k);
        outUv[uOff + 1] = uv.getY(v0 + k);
      } else {
        outUv[uOff] = (pos.getZ(v0 + k) * 4) % 1;
        outUv[uOff + 1] = 0.875;
      }
    }
  }

  nonIdx.dispose();
  const clean = new THREE.BufferGeometry();
  clean.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  clean.setAttribute('normal', new THREE.BufferAttribute(outNorm, 3));
  clean.setAttribute('uv', new THREE.BufferAttribute(outUv, 2));
  return clean;
}

function sanitizeExportSceneGeometries(root: THREE.Object3D): THREE.BufferGeometry[] {
  const tempGeos: THREE.BufferGeometry[] = [];
  const cache = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
    let clean = cache.get(obj.geometry);
    if (!clean) {
      clean = sanitizeGeometryForFlatGlbExport(obj.geometry);
      cache.set(obj.geometry, clean);
      tempGeos.push(clean);
    }
    obj.geometry = clean;
  });
  return tempGeos;
}

function sanitizeShaderMaterials(root: THREE.Object3D): THREE.Material[] {
  const tempMaterials: THREE.Material[] = [];
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.material instanceof THREE.ShaderMaterial) {
      const kind = obj.userData.opticLensType;
      const color =
        kind === 'red-dot'
          ? 0xff2d55
          : kind === 'thermal-ir'
            ? 0x22c55e
            : kind === 'zoom-scope'
              ? 0x0ea5e9
              : 0x38bdf8;
      const lensMat = new THREE.MeshStandardMaterial({
        name: `Mat_OpticLens_${kind ?? 'holo'}`,
        color,
        emissive: color,
        emissiveIntensity: 1.2,
        roughness: 0.12,
        metalness: 0.1,
        transparent: true,
        opacity: 0.4,
        side: THREE.DoubleSide,
        flatShading: true,
      });
      tempMaterials.push(lensMat);
      obj.material = lensMat;
    }
  });
  return tempMaterials;
}

export async function buildWeaponKhrGlbBuffer(
  archetypeId: WeaponArchetypeId,
  loadout: ModularLoadout,
  tuning: PhysicsTuning,
  ikOffsets?: Partial<Record<IkAnchorId, [number, number, number]>>,
  partOffsets?: PartOffsetsMap,
  customCadPart?: CustomCadPartSpec | null,
  forwardAxis: ExportForwardAxis = '+Z',
  partScales?: PartOffsetsMap
): Promise<{ buffer: ArrayBuffer; validation: GlbValidationReport; jointCount: number }> {
  const mats = createArmoryMaterials(loadout.finish ?? 'parkerized');
  const rig = buildWeaponRig(archetypeId, loadout, mats, customCadPart);
  const cfg = WEAPON_ARCHETYPES[archetypeId];
  const allJoints = getAllArchetypeJoints(archetypeId, loadout);
  void RECEIVER_COLLIDER_SPECS[archetypeId];

  // Bake user Part Shift offsets cleanly into node translations before export
  if (partOffsets) {
    (Object.keys(partOffsets) as MovablePartId[]).forEach((partId) => {
      const off = partOffsets[partId];
      const node = rig.movableParts[partId];
      const base = rig.basePositions[partId];
      if (off && node && base) {
        node.position.set(base.x + off[0], base.y + off[1], base.z + off[2]);
      }
    });
  }

  // Bake user Part Resize scales directly into cloned geometry vertices so exported nodes keep unit scale [1, 1, 1]
  const bakedScaledGeos: THREE.BufferGeometry[] = [];
  if (partScales) {
    (Object.keys(partScales) as MovablePartId[]).forEach((partId) => {
      const sc = partScales[partId];
      const node = rig.movableParts[partId];
      if (!sc || !node) return;
      if (Math.abs(sc[0] - 1) < 1e-6 && Math.abs(sc[1] - 1) < 1e-6 && Math.abs(sc[2] - 1) < 1e-6) return;
      const scaleMat = new THREE.Matrix4().makeScale(sc[0], sc[1], sc[2]);
      node.traverse((child) => {
        if (child !== node) {
          child.position.set(child.position.x * sc[0], child.position.y * sc[1], child.position.z * sc[2]);
        }
        if (child instanceof THREE.Mesh && child.geometry) {
          const cloned = child.geometry.clone();
          cloned.applyMatrix4(scaleMat);
          child.geometry = cloned;
          bakedScaledGeos.push(cloned);
        }
      });
      node.scale.set(1, 1, 1);
    });
  }

  // Bake user IK anchor gizmo offsets cleanly
  if (ikOffsets) {
    (Object.keys(ikOffsets) as IkAnchorId[]).forEach((id) => {
      const pos = ikOffsets[id];
      if (pos && rig.ikNodes[id]) {
        rig.ikNodes[id].position.set(pos[0], pos[1], pos[2]);
      }
    });
  }

  // Optional -Z forward rotation for Godot 4 / Blender / Unity game workflows
  if (forwardAxis === '-Z') {
    rig.root.rotation.y = Math.PI;
  }

  const tempLensMats = sanitizeShaderMaterials(rig.root);
  const sanitizedExportGeos = sanitizeExportSceneGeometries(rig.root);
  bakedScaledGeos.push(...sanitizedExportGeos);
  rig.root.updateMatrixWorld(true);

  const siBounds = customCadPart?.mode === 'standalone' ? null : validateWeaponSiBounds(rig.root, 0.15, 1.6);
  const exporter = new GLTFExporter();
  const manifest = buildKhrPhysicsManifest(
    archetypeId,
    tuning,
    ikOffsets,
    loadout,
    partOffsets as Record<string, [number, number, number]> | undefined,
    customCadPart ?? null,
    forwardAxis,
    partScales as Record<string, [number, number, number]> | undefined
  );

  return new Promise((resolve, reject) => {
    exporter.parse(
      rig.root,
      (result) => {
        tempLensMats.forEach((m) => m.dispose());
        bakedScaledGeos.forEach((g) => g.dispose());
        rig.dispose();
        mats.dispose();

        if (!(result instanceof ArrayBuffer)) {
          reject(new Error('Expected binary GLB output'));
          return;
        }

        const isStandaloneCustom = customCadPart?.mode === 'standalone';
        const patched = patchGlbJsonChunk(result, (gltf) => {
          gltf.asset = {
            ...(gltf.asset ?? {}),
            version: '2.0',
            generator: 'khr-armory (Three.js / R3F)',
            extras: {
              coordinateConvention:
                forwardAxis === '-Z'
                  ? '-Z_forward_+Y_up_+X_right_SI_meters'
                  : '+Z_forward_+Y_up_+X_right_SI_meters',
            },
          };

          if (isStandaloneCustom) {
            gltf.extras = {
              ...(gltf.extras ?? {}),
              customCadSketch2D: customCadPart,
              userPartOffsets: partOffsets ?? {},
              userPartScales: partScales ?? {},
            };
            return;
          }

          const used = new Set<string>(gltf.extensionsUsed ?? []);
          used.add('KHR_physics_rigid_bodies');
          used.add('KHR_implicit_shapes');
          gltf.extensionsUsed = Array.from(used);

          gltf.extensions = gltf.extensions ?? {};
          gltf.extensions.KHR_implicit_shapes = manifest.extensions.KHR_implicit_shapes;
          gltf.extensions.KHR_physics_rigid_bodies =
            manifest.extensions.KHR_physics_rigid_bodies;

          const nodes = gltf.nodes ?? [];
          const nameToIndex = new Map<string, number>();
          nodes.forEach((n, idx) => {
            if (n.name) nameToIndex.set(n.name, idx);
          });

          const receiverIdx = nameToIndex.get('Receiver') ?? 0;
          if (nodes[receiverIdx]) {
            nodes[receiverIdx].extras = {
              ...(nodes[receiverIdx].extras ?? {}),
              weaponRole: 'receiver_root',
              archetype: archetypeId,
              loadout,
              userPartOffsets: partOffsets ?? {},
              userPartScales: partScales ?? {},
              customCadSketch2D: customCadPart ?? null,
              coordinateConvention:
                forwardAxis === '-Z'
                  ? '-Z_forward_+Y_up_+X_right_SI_meters'
                  : '+Z_forward_+Y_up_+X_right_SI_meters',
            };
            // Receiver must be a valid KHR rigid body so child joints can attach.
            nodes[receiverIdx].extensions = {
              ...(nodes[receiverIdx].extensions ?? {}),
              KHR_physics_rigid_bodies: {
                motion: {
                  isKinematic: true,
                },
                collider: {
                  geometry: { shape: allJoints.length },
                  physicsMaterial: 0,
                  collisionFilter: 0,
                },
              },
            };
          }

          // Rig moving nodes including Trigger_TransferBar and Sear_Revolute
          allJoints.forEach((joint, jIdx) => {
            const nodeIdx = nameToIndex.get(joint.nodeName);
            const connIdx = nameToIndex.get(joint.connectedNodeName) ?? receiverIdx;
            if (nodeIdx === undefined || !nodes[nodeIdx]) return;

            nodes[nodeIdx].extras = {
              ...(nodes[nodeIdx].extras ?? {}),
              weaponRole: joint.semanticRole,
            };
            nodes[nodeIdx].extensions = {
              ...(nodes[nodeIdx].extensions ?? {}),
              KHR_physics_rigid_bodies: {
                motion: {
                  mass: joint.massKg,
                  isKinematic: false,
                  centerOfMass: [0, 0, 0],
                  inertiaDiagonal: computePrincipalInertiaDiagonal(
                    joint.massKg,
                    joint.colliderExtents,
                    joint.colliderShape
                  ),
                },
                collider: {
                  geometry: { shape: jIdx },
                  physicsMaterial: 0,
                  collisionFilter: 0,
                },
                joint: {
                  joint: jIdx,
                  connectedNode: connIdx,
                  enableCollision: false,
                },
              },
            };
          });

          cfg.anchors.forEach((a) => {
            const idx = nameToIndex.get(a.id);
            if (idx !== undefined && nodes[idx]) {
              nodes[idx].extras = {
                ...(nodes[idx].extras ?? {}),
                anchorType: a.id.startsWith('IK_') ? 'hand_ik_target' : 'ballistic_socket',
              };
            }
          });

          (Object.keys(rig.socketNodes) as (keyof typeof rig.socketNodes)[]).forEach((sid) => {
            const idx = nameToIndex.get(sid);
            if (idx !== undefined && nodes[idx]) {
              nodes[idx].extras = {
                ...(nodes[idx].extras ?? {}),
                anchorType: 'attachment_socket',
              };
            }
          });
        });

        const validation = validateGlbBinary(patched);
        if (siBounds && !siBounds.passed) {
          validation.errors.push(siBounds.message);
          validation.valid = false;
        }
        resolve({
          buffer: patched,
          validation,
          jointCount: isStandaloneCustom ? 0 : allJoints.length,
        });
      },
      (err) => {
        tempLensMats.forEach((m) => m.dispose());
        bakedScaledGeos.forEach((g) => g.dispose());
        rig.dispose();
        mats.dispose();
        reject(err);
      },
      { binary: true }
    );
  });
}

export async function exportWeaponKhrGlb(
  archetypeId: WeaponArchetypeId,
  loadout: ModularLoadout,
  tuning: PhysicsTuning,
  ikOffsets?: Partial<Record<IkAnchorId, [number, number, number]>>,
  partOffsets?: PartOffsetsMap,
  customCadPart?: CustomCadPartSpec | null,
  forwardAxis: ExportForwardAxis = '+Z',
  partScales?: PartOffsetsMap,
  triggerDownload = true
): Promise<{
  filename: string;
  byteSize: number;
  jointCount: number;
  validation: GlbValidationReport;
  downloaded: boolean;
}> {
  const { buffer, validation, jointCount } = await buildWeaponKhrGlbBuffer(
    archetypeId,
    loadout,
    tuning,
    ikOffsets,
    partOffsets,
    customCadPart,
    forwardAxis,
    partScales
  );
  const axisSuffix = forwardAxis === '-Z' ? '_negZ' : '_posZ';
  const filename =
    customCadPart?.mode === 'standalone'
      ? `khr_armory_${customCadPart.name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}${axisSuffix}.glb`
      : `khr_armory_${archetypeId}_physics${axisSuffix}.glb`;
  const downloaded = validation.valid && triggerDownload && typeof document !== 'undefined';
  if (downloaded) {
    downloadBinary(buffer, filename);
  }
  return {
    filename,
    byteSize: buffer.byteLength,
    jointCount,
    validation,
    downloaded,
  };
}

export async function exportCustomCadGlb(
  spec: CustomCadPartSpec,
  forwardAxis: ExportForwardAxis = '+Z',
  triggerDownload = true
): Promise<{
  filename: string;
  byteSize: number;
  validation: GlbValidationReport;
  downloaded: boolean;
}> {
  const mats = createArmoryMaterials();
  const group = buildCustomCadPartGroup(spec, mats);
  if (forwardAxis === '-Z') {
    group.rotation.y = Math.PI;
  }
  const tempGeos = sanitizeExportSceneGeometries(group);
  group.updateMatrixWorld(true);

  const exporter = new GLTFExporter();
  return new Promise((resolve, reject) => {
    exporter.parse(
      group,
      (result) => {
        tempGeos.forEach((g) => g.dispose());
        group.traverse((o) => {
          if (o instanceof THREE.Mesh) o.geometry.dispose();
        });
        mats.dispose();
        if (!(result instanceof ArrayBuffer)) {
          reject(new Error('Expected binary GLB output'));
          return;
        }
        const patched = patchGlbJsonChunk(result, (gltf) => {
          gltf.asset = {
            ...(gltf.asset ?? {}),
            version: '2.0',
            generator: 'khr-armory (2D Extruder)',
          };
          gltf.extras = {
            customCadSketch2D: spec,
            coordinateConvention:
              forwardAxis === '-Z'
                ? '-Z_forward_+Y_up_+X_right_SI_meters'
                : '+Z_forward_+Y_up_+X_right_SI_meters',
          };
        });
        const validation = validateGlbBinary(patched);
        const safeName = spec.name.toLowerCase().replace(/[^a-z0-9]+/g, '_') || 'custom_cad_part';
        const filename = `khr_armory_${safeName}.glb`;
        const downloaded = validation.valid && triggerDownload && typeof document !== 'undefined';
        if (downloaded) {
          downloadBinary(patched, filename);
        }
        resolve({ filename, byteSize: patched.byteLength, validation, downloaded });
      },
      (err) => {
        tempGeos.forEach((g) => g.dispose());
        group.traverse((o) => {
          if (o instanceof THREE.Mesh) o.geometry.dispose();
        });
        mats.dispose();
        reject(err);
      },
      { binary: true }
    );
  });
}

export async function buildAmmoLodsGlbBuffer(
  archetypeId: WeaponArchetypeId,
  radialSides: number,
  ammoSpec?: AmmoCrafterSpec
): Promise<{ buffer: ArrayBuffer; validation: GlbValidationReport }> {
  const mats = createArmoryMaterials();
  const sides = ammoSpec?.radialSides ?? radialSides;
  const payload = ammoSpec?.payload ?? 'parabellum-9mm';
  const calScale = ammoSpec?.caliberScale ?? 1.0;
  const lenScale = ammoSpec?.lengthScale ?? 1.0;
  const chain = buildAmmoLodChain(archetypeId, sides, ammoSpec);
  const billboardRes = createAmmoBillboardResources(payload);

  const root = new THREE.Group();
  root.name = `AmmoPack_${payload}_${sides}gon`;

  const projMat =
    payload === 'warhead-85mm'
      ? mats.warheadOlive
      : payload === 'grenade-40mm'
        ? mats.smokeCanisterAmber
        : payload === 'hull-12ga'
          ? mats.darkGunmetal
          : mats.copperTip;
  const caseMat =
    payload === 'hull-12ga'
      ? mats.shotgunHullRed
      : payload === 'warhead-85mm' || payload === 'grenade-40mm'
        ? mats.darkGunmetal
        : mats.brass;

  const spacingX = Math.max(0.055, chain.maxRadiusM * 4.2);
  const halfSpan = (chain.steps.length - 1) * 0.5;
  const nodeMetaByName = new Map<string, { lodIndex: number; sides: number; isBillboard: boolean }>();

  for (let i = 0; i < chain.steps.length; i++) {
    const step = chain.steps[i];
    const xPos = Number(((i - halfSpan) * spacingX).toFixed(4));
    const cart = new THREE.Group();
    cart.name = `Cartridge_LOD${i}_${step.sides}gon`;
    cart.position.set(xPos, 0, 0);
    nodeMetaByName.set(cart.name, {
      lodIndex: step.lodIndex,
      sides: step.sides,
      isBillboard: step.isBillboard,
    });

    if (step.isBillboard && step.billboardGeo) {
      const bMesh = new THREE.Mesh(step.billboardGeo, billboardRes.material);
      bMesh.name = `Billboard_LOD${i}_2gon`;
      cart.add(bMesh);
    } else if (step.casingGeo && step.projectileGeo) {
      const upright = new THREE.Group();
      upright.name = `UprightAssembly_LOD${i}`;
      upright.rotation.x = -Math.PI / 2;

      const cMesh = new THREE.Mesh(step.casingGeo, caseMat);
      cMesh.name = `Case_LOD${i}`;
      cMesh.position.set(0, 0, chain.uprightCaseZ);

      const pMesh = new THREE.Mesh(step.projectileGeo, projMat);
      pMesh.name = `Projectile_LOD${i}`;
      pMesh.position.set(0, 0, chain.uprightProjZ);

      upright.add(cMesh, pMesh);
      cart.add(upright);
    }
    root.add(cart);
  }

  const tempAmmoGeos = sanitizeExportSceneGeometries(root);
  root.updateMatrixWorld(true);

  const exporter = new GLTFExporter();
  const baseMass =
    payload === 'warhead-85mm'
      ? 1.45
      : payload === 'grenade-40mm'
        ? 0.23
        : payload === 'hull-12ga'
          ? 0.036
          : payload === 'spire-556'
            ? 0.012
            : payload === 'acp-45'
              ? 0.021
              : 0.012;
  const massKg = Number((baseMass * calScale * calScale * lenScale).toFixed(4));
  const capRadius = Number(
    (
      (payload === 'warhead-85mm'
        ? 0.032
        : payload === 'grenade-40mm'
          ? 0.02
          : payload === 'hull-12ga'
            ? 0.01
            : payload === 'acp-45'
              ? 0.0062
              : 0.005) * calScale
    ).toFixed(4)
  );
  const capHeight = Number(Math.max(0.012, chain.totalHeightM).toFixed(4));

  const cleanupAll = () => {
    tempAmmoGeos.forEach((g) => g.dispose());
    chain.dispose();
    billboardRes.dispose();
    mats.dispose();
  };

  return new Promise((resolve, reject) => {
    exporter.parse(
      root,
      (result) => {
        cleanupAll();
        if (!(result instanceof ArrayBuffer)) {
          reject(new Error('Expected binary GLB output'));
          return;
        }

        const patched = patchGlbJsonChunk(result, (gltf) => {
          const used = new Set<string>(gltf.extensionsUsed ?? []);
          used.add('KHR_physics_rigid_bodies');
          used.add('KHR_implicit_shapes');
          gltf.extensionsUsed = Array.from(used);

          gltf.extensions = gltf.extensions ?? {};
          gltf.extensions.KHR_implicit_shapes = {
            shapes: [
              {
                type: 'capsule',
                capsule: {
                  height: capHeight,
                  radiusTop: capRadius,
                  radiusBottom: capRadius,
                },
              },
            ],
          };
          gltf.extensions.KHR_physics_rigid_bodies = {
            physicsMaterials: [
              {
                name: 'CartridgeBrass_C260',
                staticFriction: 0.36,
                dynamicFriction: 0.24,
                restitution: 0.46,
              },
            ],
            collisionFilters: [
              {
                name: 'BallisticDebris',
                collisionSystems: ['ammo_lods'],
                collideWithSystems: ['world_static'],
              },
            ],
          };

          (gltf.nodes ?? []).forEach((n) => {
            const meta = n.name ? nodeMetaByName.get(n.name) : undefined;
            if (meta) {
              n.extras = {
                ...(n.extras ?? {}),
                weaponRole: 'assembled_cartridge',
                payload,
                lodLevel: meta.lodIndex,
                radialSegments: meta.sides,
                isBillboard: meta.isBillboard,
              };
              n.extensions = {
                ...(n.extensions ?? {}),
                KHR_physics_rigid_bodies: {
                  motion: {
                    mass: massKg,
                    isKinematic: false,
                    centerOfMass: [0, Number((capHeight * 0.45).toFixed(4)), 0],
                    inertiaDiagonal: computePrincipalInertiaDiagonal(massKg, [
                      capRadius * 2,
                      capHeight,
                      capRadius * 2,
                    ]),
                  },
                  collider: { geometry: { shape: 0 }, physicsMaterial: 0, collisionFilter: 0 },
                },
              };
            }
          });
        });

        const validation = validateGlbBinary(patched);
        resolve({ buffer: patched, validation });
      },
      (err) => {
        cleanupAll();
        reject(err);
      },
      { binary: true }
    );
  });
}

export async function exportAmmoLodsGlb(
  archetypeId: WeaponArchetypeId,
  radialSides: number,
  ammoSpec?: AmmoCrafterSpec,
  triggerDownload = true
): Promise<{
  filename: string;
  byteSize: number;
  validation: GlbValidationReport;
  downloaded: boolean;
}> {
  const sides = ammoSpec?.radialSides ?? radialSides;
  const payload = ammoSpec?.payload ?? 'parabellum-9mm';
  const { buffer, validation } = await buildAmmoLodsGlbBuffer(archetypeId, sides, ammoSpec);
  const filename = `khr_armory_${payload}_ammo_${sides}gon.glb`;
  const downloaded = validation.valid && triggerDownload && typeof document !== 'undefined';
  if (downloaded) {
    downloadBinary(buffer, filename);
  }
  return { filename, byteSize: buffer.byteLength, validation, downloaded };
}

function sanitizeImportedGeometryForExport(geom: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = geom.clone();
  const pos = g.attributes.position;
  if (!pos) return g;

  if (!g.attributes.normal || g.attributes.normal.count !== pos.count) {
    g.computeVertexNormals();
  }
  const norm = g.attributes.normal;
  if (norm) {
    for (let i = 0; i < norm.count; i++) {
      const nx = norm.getX(i);
      const ny = norm.getY(i);
      const nz = norm.getZ(i);
      const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
      if (!Number.isFinite(len) || len < 1e-6) {
        norm.setXYZ(i, 0, 1, 0);
      } else if (Math.abs(len - 1.0) > 0.001) {
        norm.setXYZ(i, nx / len, ny / len, nz / len);
      }
    }
    norm.needsUpdate = true;
  }

  if (!g.attributes.uv) {
    const uvs = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i++) {
      uvs[i * 2] = (pos.getZ(i) * 4) % 1;
      uvs[i * 2 + 1] = 0.875;
    }
    g.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  }
  return g;
}

function buildRoleJointDefinition(
  role: ImportedRoleId,
  bboxSize: [number, number, number],
  tuning: PhysicsTuning
) {
  const [sx, sy, sz] = bboxSize;
  const kS = tuning.stiffnessScale;
  const cS = tuning.dampingScale;
  if (role === 'wheel_shapecast') {
    return {
      isLinear: false,
      activeAxis: 0 as const,
      freeSpin: true,
      min: 0,
      max: 0,
      limitK: 0,
      limitC: 0,
      driveK: 0,
      driveC: 0,
    };
  }
  if (role === 'slide_bolt') {
    return {
      isLinear: true,
      activeAxis: 2 as const,
      min: -Number(Math.max(0.035, Math.min(0.11, sz * 0.34)).toFixed(4)),
      max: 0,
      limitK: Number((4200 * kS).toFixed(2)),
      limitC: Number((120 * cS).toFixed(2)),
      driveK: Number((920 * kS).toFixed(2)),
      driveC: Number((32 * cS).toFixed(2)),
    };
  }
  if (role === 'pump_forend') {
    return {
      isLinear: true,
      activeAxis: 2 as const,
      min: -Number(Math.max(0.05, Math.min(0.14, sz * 0.55)).toFixed(4)),
      max: 0,
      limitK: Number((3400 * kS).toFixed(2)),
      limitC: Number((110 * cS).toFixed(2)),
      driveK: Number((480 * kS).toFixed(2)),
      driveC: Number((34 * cS).toFixed(2)),
    };
  }
  if (role === 'magazine') {
    return {
      isLinear: true,
      activeAxis: 1 as const,
      min: -Number(Math.max(0.09, Math.min(0.24, sy * 1.15)).toFixed(4)),
      max: 0,
      limitK: Number((2500 * kS).toFixed(2)),
      limitC: Number((75 * cS).toFixed(2)),
      driveK: Number((460 * kS).toFixed(2)),
      driveC: Number((28 * cS).toFixed(2)),
    };
  }
  if (role === 'trigger') {
    return {
      isLinear: false,
      activeAxis: 0 as const,
      min: 0,
      max: 0.36,
      limitK: Number((500 * kS).toFixed(2)),
      limitC: Number((14 * cS).toFixed(2)),
      driveK: Number((320 * kS).toFixed(2)),
      driveC: Number((18 * cS).toFixed(2)),
    };
  }
  return {
    isLinear: false,
    activeAxis: (sz >= sx ? 2 : 0) as 0 | 2,
    min: -2.15,
    max: 0,
    limitK: Number((440 * kS).toFixed(2)),
    limitC: Number((16 * cS).toFixed(2)),
    driveK: Number((190 * kS).toFixed(2)),
    driveC: Number((15 * cS).toFixed(2)),
  };
}

/**
 * Re-exports an uploaded segmented .glb (e.g. `tripo_part_0..N`) with user-assigned clean node names,
 * preserved `extras.originalSourceName`, auto-fitted `KHR_implicit_shapes` box colliders,
 * and `KHR_physics_rigid_bodies` 6-DOF joints connected to the `Receiver` root!
 */
export async function buildTaggedExternalKhrGlbBuffer(
  rawBuffer: ArrayBuffer,
  originalFilename: string,
  partTags: ImportedPartTagsMap,
  tuning: PhysicsTuning,
  forwardAxis: ExportForwardAxis = '+Z',
  segmentationMode: UploadedSegmentationMode = 'islands'
): Promise<{
  buffer: ArrayBuffer;
  validation: GlbValidationReport;
  jointCount: number;
  renamedCount: number;
}> {
  const loader = new GLTFLoader();
  const gltfLoaded = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
    loader.parse(
      rawBuffer.slice(0),
      '',
      (res) => resolve({ scene: res.scene }),
      (err) => reject(err)
    );
  });

  const sceneRoot = gltfLoaded.scene;
  sceneRoot.updateMatrixWorld(true);

  const rawBox = new THREE.Box3().setFromObject(sceneRoot);
  const rawSize = new THREE.Vector3();
  const rawCenter = new THREE.Vector3();
  rawBox.getSize(rawSize);
  rawBox.getCenter(rawCenter);
  const maxDim = Math.max(rawSize.x, rawSize.y, rawSize.z, 0.0001);
  // Numeric SI weapon bounds gate (0.15 m – 1.60 m, no visual reference cube)
  const normScale = maxDim < 0.15 || maxDim > 1.6 ? 0.44 / maxDim : 1.0;

  const normGroup = new THREE.Group();
  sceneRoot.scale.setScalar(normScale);
  sceneRoot.position.set(
    -rawCenter.x * normScale,
    -rawCenter.y * normScale + 0.02,
    -rawCenter.z * normScale
  );
  normGroup.add(sceneRoot);
  normGroup.updateMatrixWorld(true);

  const segmented = buildSegmentedUploadedScene(normGroup, segmentationMode);
  const sharedSegTextures = collectObject3DTextures(segmented.root);
  disposeObject3DResources(normGroup, { skipTextures: sharedSegTextures });

  const wrapper = segmented.root;
  wrapper.name = 'Receiver';
  if (forwardAxis === '-Z') {
    wrapper.rotation.y = Math.PI;
  }
  wrapper.updateMatrixWorld(true);

  const segments = segmented.segments;
  const usedNames = new Set<string>(['Receiver']);
  const ensureUniqueName = (desired: string): string => {
    const clean = desired.trim().replace(/\s+/g, '_') || 'Part_Segment';
    if (!usedNames.has(clean)) {
      usedNames.add(clean);
      return clean;
    }
    let suffix = 2;
    while (usedNames.has(`${clean}_${suffix}`)) suffix++;
    const unique = `${clean}_${suffix}`;
    usedNames.add(unique);
    return unique;
  };

  interface TaggedExportEntry {
    nodeName: string;
    originalSourceName: string;
    role: ImportedRoleId;
    bboxSizeM: [number, number, number];
    massKg: number;
    isDynamicJoint: boolean;
  }

  const taggedEntries: TaggedExportEntry[] = [];
  const clonedGeos: THREE.BufferGeometry[] = [];
  let renamedCount = 0;

  const segBox = new THREE.Box3();
  const segSize = new THREE.Vector3();

  segments.forEach(({ segmentId, mesh, defaultTag }) => {
    const userTag = partTags[segmentId] ?? defaultTag;
    const roleSpec = IMPORTED_ROLE_SPECS.find((r) => r.id === userTag.role);

    const importedSanitized = sanitizeImportedGeometryForExport(mesh.geometry);
    const sanitizedGeo = sanitizeGeometryForFlatGlbExport(importedSanitized);
    importedSanitized.dispose();
    mesh.geometry.dispose();
    clonedGeos.push(sanitizedGeo);
    mesh.geometry = sanitizedGeo;

    const baseDesiredName =
      userTag.customName.trim() && userTag.customName.trim() !== defaultTag.originalName
        ? userTag.customName.trim()
        : roleSpec
          ? roleSpec.canonicalNodeName
          : userTag.customName.trim() || defaultTag.originalName;

    const finalNodeName = ensureUniqueName(baseDesiredName);
    if (finalNodeName !== defaultTag.originalName || userTag.role !== 'untagged') {
      renamedCount++;
    }
    mesh.name = finalNodeName;

    segBox.setFromObject(mesh);
    segBox.getSize(segSize);
    const bboxSizeM: [number, number, number] = [
      Number(Math.max(0.004, segSize.x).toFixed(4)),
      Number(Math.max(0.004, segSize.y).toFixed(4)),
      Number(Math.max(0.004, segSize.z).toFixed(4)),
    ];

    taggedEntries.push({
      nodeName: finalNodeName,
      originalSourceName: defaultTag.originalName,
      role: userTag.role,
      bboxSizeM,
      massKg: roleSpec?.defaultMassKg ?? 0.08,
      isDynamicJoint: Boolean(roleSpec?.isDynamicJoint),
    });
  });

  const fullBox = new THREE.Box3().setFromObject(wrapper);
  const fullSize = new THREE.Vector3();
  fullBox.getSize(fullSize);
  const rootBbox: [number, number, number] = [
    Number(Math.max(0.02, fullSize.x).toFixed(4)),
    Number(Math.max(0.02, fullSize.y).toFixed(4)),
    Number(Math.max(0.02, fullSize.z).toFixed(4)),
  ];

  const exporter = new GLTFExporter();
  return new Promise((resolve, reject) => {
    exporter.parse(
      wrapper,
      (result) => {
        clonedGeos.forEach((g) => g.dispose());
        disposeObject3DResources(wrapper);
        if (!(result instanceof ArrayBuffer)) {
          reject(new Error('Expected binary GLB output'));
          return;
        }

        let builtJointCount = 0;

        const patched = patchGlbJsonChunk(result, (gltf) => {
          gltf.asset = {
            ...(gltf.asset ?? {}),
            version: '2.0',
            generator: 'khr-armory (Segmented Rig)',
            extras: {
              sourceFile: originalFilename,
              coordinateConvention:
                forwardAxis === '-Z'
                  ? '-Z_forward_+Y_up_+X_right_SI_meters'
                  : '+Z_forward_+Y_up_+X_right_SI_meters',
            },
          };

          const used = new Set<string>(gltf.extensionsUsed ?? []);
          used.add('KHR_physics_rigid_bodies');
          used.add('KHR_implicit_shapes');
          gltf.extensionsUsed = Array.from(used);

          const nodes = gltf.nodes ?? [];
          const nameToIdx = new Map<string, number>();
          nodes.forEach((n, idx) => {
            if (n.name) nameToIdx.set(n.name, idx);
          });

          // Pick explicit receiver_body node if tagged, else top-level 'Receiver' wrapper
          const explicitRecEntry = taggedEntries.find((e) => e.role === 'receiver_body');
          const receiverNodeIdx =
            (explicitRecEntry ? nameToIdx.get(explicitRecEntry.nodeName) : undefined) ??
            nameToIdx.get('Receiver') ??
            0;
          const receiverExtents = explicitRecEntry ? explicitRecEntry.bboxSizeM : rootBbox;

          const shapes: (
            | { type: 'box'; box: { size: number[] } }
            | { type: 'cylinder'; cylinder: { height: number; radiusTop: number; radiusBottom: number } }
          )[] = [];
          const physicsJoints: unknown[] = [];

          // Shape 0: Kinematic Receiver / Chassis Root
          shapes.push({
            type: 'box',
            box: { size: receiverExtents },
          });

          if (nodes[receiverNodeIdx]) {
            nodes[receiverNodeIdx].extras = {
              ...(nodes[receiverNodeIdx].extras ?? {}),
              weaponRole: 'receiver_root',
              originalSourceName: explicitRecEntry?.originalSourceName ?? originalFilename,
            };
            nodes[receiverNodeIdx].extensions = {
              ...(nodes[receiverNodeIdx].extensions ?? {}),
              KHR_physics_rigid_bodies: {
                motion: {
                  isKinematic: true,
                },
                collider: {
                  geometry: { shape: 0 },
                  physicsMaterial: 0,
                  collisionFilter: 0,
                },
              },
            };
          }

          // Attach metadata + colliders + 6-DOF KHR joints for every tagged mesh node
          taggedEntries.forEach((entry) => {
            const nIdx = nameToIdx.get(entry.nodeName);
            if (nIdx === undefined || !nodes[nIdx] || nIdx === receiverNodeIdx) return;

            const isWheel = entry.role === 'wheel_shapecast';
            const wheelRadius = Number(
              (Math.max(entry.bboxSizeM[1], entry.bboxSizeM[2]) * 0.5).toFixed(4)
            );
            const wheelWidth = Number(entry.bboxSizeM[0].toFixed(4));
            const wheelTravel = Number((wheelRadius * 0.45).toFixed(4));

            nodes[nIdx].extras = {
              ...(nodes[nIdx].extras ?? {}),
              originalSourceName: entry.originalSourceName,
              weaponRole: entry.role,
              ...(isWheel
                ? {
                    ecctrlWheel: {
                      radius: wheelRadius,
                      width: wheelWidth,
                      travel: wheelTravel,
                      sag: Number((wheelTravel * 0.35).toFixed(4)),
                      steer: false,
                      drive: true,
                      brake: true,
                    },
                  }
                : {}),
            };

            if (isWheel) return;

            if (entry.isDynamicJoint) {
              const shapeIdx = shapes.length;
              shapes.push({
                type: 'box',
                box: { size: entry.bboxSizeM },
              });

              const jd = buildRoleJointDefinition(entry.role, entry.bboxSizeM, tuning);
              const jointIdx = physicsJoints.length;
              physicsJoints.push(
                buildKhr6DofJoint({
                  isLinear: jd.isLinear,
                  activeAxis: jd.activeAxis,
                  freeSpin: 'freeSpin' in jd ? jd.freeSpin : false,
                  min: jd.min,
                  max: jd.max,
                  limitStiffness: jd.limitK,
                  limitDamping: jd.limitC,
                  driveStiffness: jd.driveK,
                  driveDamping: jd.driveC,
                  extras: {
                    weaponRole: entry.role,
                    nodeName: entry.nodeName,
                    connectedNodeName: nodes[receiverNodeIdx]?.name ?? 'Receiver',
                  },
                })
              );

              nodes[nIdx].extensions = {
                ...(nodes[nIdx].extensions ?? {}),
                KHR_physics_rigid_bodies: {
                  motion: {
                    mass: entry.massKg,
                    isKinematic: false,
                    centerOfMass: [0, 0, 0],
                    inertiaDiagonal: computePrincipalInertiaDiagonal(entry.massKg, entry.bboxSizeM),
                  },
                  collider: {
                    geometry: { shape: shapeIdx },
                    physicsMaterial: 0,
                    collisionFilter: 0,
                  },
                  joint: {
                    joint: jointIdx,
                    connectedNode: receiverNodeIdx,
                    enableCollision: false,
                  },
                },
              };
              builtJointCount++;
            } else if (entry.role !== 'untagged') {
              // Static collider shape on tagged rails/barrels/grips
              const shapeIdx = shapes.length;
              shapes.push({
                type: 'box',
                box: { size: entry.bboxSizeM },
              });
              nodes[nIdx].extensions = {
                ...(nodes[nIdx].extensions ?? {}),
                KHR_physics_rigid_bodies: {
                  collider: {
                    geometry: { shape: shapeIdx },
                    physicsMaterial: 0,
                    collisionFilter: 0,
                  },
                },
              };
            }
          });

          gltf.extensions = gltf.extensions ?? {};
          gltf.extensions.KHR_implicit_shapes = { shapes };
          gltf.extensions.KHR_physics_rigid_bodies = {
            physicsMaterials: [
              {
                name: 'MachinedSteel_4140',
                staticFriction: 0.42,
                dynamicFriction: 0.28,
                restitution: 0.22,
              },
            ],
            collisionFilters: [
              {
                name: 'WeaponInternalMechanism',
                collisionSystems: ['weapon_rig'],
                notCollideWithSystems: ['weapon_rig'],
              },
            ],
            physicsJoints,
          };

          const renamedFromOriginal = new Map<string, string>();
          for (const entry of taggedEntries) {
            if (entry.originalSourceName && entry.originalSourceName !== entry.nodeName) {
              renamedFromOriginal.set(entry.originalSourceName, entry.nodeName);
            }
          }
          copyOmiExtensions(readGlbJson(rawBuffer), gltf, renamedFromOriginal);
        });

        const validation = validateGlbBinary(patched);
        resolve({
          buffer: patched,
          validation,
          jointCount: builtJointCount,
          renamedCount,
        });
      },
      (err) => {
        clonedGeos.forEach((g) => g.dispose());
        disposeObject3DResources(wrapper);
        reject(err);
      },
      { binary: true }
    );
  });
}

export async function exportTaggedExternalGlb(
  rawBuffer: ArrayBuffer,
  originalFilename: string,
  partTags: ImportedPartTagsMap,
  tuning: PhysicsTuning,
  forwardAxis: ExportForwardAxis = '+Z',
  segmentationMode: UploadedSegmentationMode = 'islands',
  triggerDownload = true
): Promise<{
  filename: string;
  byteSize: number;
  jointCount: number;
  renamedCount: number;
  validation: GlbValidationReport;
  downloaded: boolean;
}> {
  const { buffer, validation, jointCount, renamedCount } = await buildTaggedExternalKhrGlbBuffer(
    rawBuffer,
    originalFilename,
    partTags,
    tuning,
    forwardAxis,
    segmentationMode
  );
  const baseStem = originalFilename
    .replace(/\.(glb|gltf)$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_');
  const axisSuffix = forwardAxis === '-Z' ? '_negZ' : '_posZ';
  const filename = `${baseStem || 'segmented_weapon'}_khr_rigged${axisSuffix}.glb`;
  const downloaded = validation.valid && triggerDownload && typeof document !== 'undefined';
  if (downloaded) {
    downloadBinary(buffer, filename);
  }
  return {
    filename,
    byteSize: buffer.byteLength,
    jointCount,
    renamedCount,
    validation,
    downloaded,
  };
}
