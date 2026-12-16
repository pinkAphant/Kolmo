import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import {
  attachStandardGltfDecoders,
  disposeSceneGpuResources,
  ensureHeadlessFileReader,
  inspectAndNormalizeSiAsset,
  type SiGateResult,
  type SiSourceUnit,
} from "station-khr3";
import { finalizeCadGeometry, snapMacroScalar, snapMacroVec3, snapMicroScalar, type Vec3 } from "./cad/index.js";
import { exportAndValidateVesselKhrGlb, type KhrVesselGateReport } from "./khrAuthoring.js";
import { VesselAssembly } from "./vessels/assembly.js";
import {
  addKitBucketSeat,
  addKitHandlebar,
  addKitHydroRudder,
  addKitPwcSaddle,
  makeKitPropellerGeometry,
} from "./vessels/kitParts.js";
import { HARLEQUIN_KIT_SWATCHES, vesselMaterials } from "./vessels/materials.js";
import { convexCell } from "./vessels/primitives.js";
import type { PartRole, VesselFamily, VesselKitTag, VesselRig, VesselSpec } from "./vessels/types.js";

export interface ArchetypePartSlot {
  id: string;
  label: string;
  kitTag: VesselKitTag;
  role: PartRole;
  colorHex: string;
  massShare: number;
  collider: boolean;
  actuation?: "none" | "steer-bar" | "helm-wheel" | "rudder" | "propeller";
}

export interface FusedBlobMesh {
  name: string;
  positions: Float32Array;
  normals: Float32Array;
  triCount: number;
  centroids: Float32Array;
  triNormals: Float32Array;
  neighbors: number[][];
  boundsMin: Vec3;
  boundsMax: Vec3;
  sizeM: Vec3;
  siGate: SiGateResult;
}

export interface KitMountOptions {
  attachSeat: boolean;
  attachSteering: boolean;
  attachRudder: boolean;
  attachPropeller: boolean;
}

export interface CompiledBlobVesselResult {
  rig: VesselRig;
  gate: KhrVesselGateReport;
  populatedSlotCount: number;
}

function slotColor(kitTag: VesselKitTag): string {
  return HARLEQUIN_KIT_SWATCHES[kitTag] ?? "#72e3e6";
}

/**
 * Returns the modular archetype part-slot schema for segmenting a fused 3D blob
 * into click-clack watercraft components matching the selected archetype family.
 */
export function getArchetypeSlots(spec: VesselSpec): ArchetypePartSlot[] {
  const family: VesselFamily = spec.family;
  if (spec.id === "jetski") {
    return [
      { id: "seg-hull-bottom", label: "Lower Bilge & Intake", kitTag: "hull-bottom", role: "hull", colorHex: slotColor("hull-bottom"), massShare: 0.34, collider: true },
      { id: "seg-hull-port", label: "Port Chine & Footwell", kitTag: "hull-port", role: "hull", colorHex: slotColor("hull-port"), massShare: 0.14, collider: true },
      { id: "seg-hull-stbd", label: "Starboard Chine & Footwell", kitTag: "hull-stbd", role: "hull", colorHex: slotColor("hull-stbd"), massShare: 0.14, collider: true },
      { id: "seg-bow-hood", label: "Bow Cowling & Hood", kitTag: "hull-bow", role: "deck", colorHex: slotColor("hull-bow"), massShare: 0.10, collider: true },
      { id: "seg-console", label: "Steering Tower", kitTag: "console", role: "interior", colorHex: slotColor("console"), massShare: 0.08, collider: true },
      { id: "seg-saddle", label: "Rider Saddle", kitTag: "seat", role: "furniture", colorHex: slotColor("seat"), massShare: 0.07, collider: true },
      { id: "seg-handlebar", label: "Handlebars (Steered)", kitTag: "steering", role: "hardware", colorHex: slotColor("steering"), massShare: 0.04, collider: false, actuation: "steer-bar" },
      { id: "seg-jet-nozzle", label: "Waterjet Nozzle (Steered)", kitTag: "rudder", role: "propulsion", colorHex: slotColor("rudder"), massShare: 0.09, collider: false, actuation: "rudder" },
    ];
  }
  if (family === "sailing" || family === "classic") {
    return [
      { id: "seg-keel-bottom", label: "Keel & Lower Bilge", kitTag: "ballast", role: "hull", colorHex: slotColor("ballast"), massShare: 0.42, collider: true },
      { id: "seg-hull-port", label: "Port Topsides", kitTag: "hull-port", role: "hull", colorHex: slotColor("hull-port"), massShare: 0.13, collider: true },
      { id: "seg-hull-stbd", label: "Starboard Topsides", kitTag: "hull-stbd", role: "hull", colorHex: slotColor("hull-stbd"), massShare: 0.13, collider: true },
      { id: "seg-deck-cockpit", label: "Weather Deck & Cockpit", kitTag: "deck", role: "deck", colorHex: slotColor("deck"), massShare: 0.11, collider: true },
      { id: "seg-cabin-trunk", label: "Coachroof / Cabin", kitTag: "superstructure", role: "interior", colorHex: slotColor("superstructure"), massShare: 0.08, collider: true },
      { id: "seg-mast-rig", label: "Mast & Spars", kitTag: "mast", role: "rigging", colorHex: slotColor("mast"), massShare: 0.05, collider: false },
      { id: "seg-sails", label: "Working Sails", kitTag: "sail", role: "sail", colorHex: slotColor("sail"), massShare: 0.03, collider: false },
      { id: "seg-stern-rudder", label: "Stern Rudder (Steered)", kitTag: "rudder", role: "propulsion", colorHex: slotColor("rudder"), massShare: 0.05, collider: false, actuation: "rudder" },
    ];
  }
  if (family === "paddle" || family === "personal") {
    return [
      { id: "seg-hull-bottom", label: "Rocker Bottom Skin", kitTag: "hull-bottom", role: "hull", colorHex: slotColor("hull-bottom"), massShare: 0.36, collider: true },
      { id: "seg-hull-port", label: "Port Rail / Gunwale", kitTag: "hull-port", role: "hull", colorHex: slotColor("hull-port"), massShare: 0.20, collider: true },
      { id: "seg-hull-stbd", label: "Starboard Rail / Gunwale", kitTag: "hull-stbd", role: "hull", colorHex: slotColor("hull-stbd"), massShare: 0.20, collider: true },
      { id: "seg-deck-top", label: "Deck / Traction Pad", kitTag: "deck", role: "deck", colorHex: slotColor("deck"), massShare: 0.12, collider: true },
      { id: "seg-cockpit-seat", label: "Seat / Thwart", kitTag: "seat", role: "furniture", colorHex: slotColor("seat"), massShare: 0.07, collider: true },
      { id: "seg-skeg-rudder", label: "Skeg / Dorsal Fin", kitTag: "rudder", role: "propulsion", colorHex: slotColor("rudder"), massShare: 0.05, collider: false, actuation: "rudder" },
    ];
  }
  return [
    { id: "seg-hull-bottom", label: "Lower Bilge & Keel", kitTag: "hull-bottom", role: "hull", colorHex: slotColor("hull-bottom"), massShare: 0.36, collider: true },
    { id: "seg-hull-port", label: "Port Hull & Chine", kitTag: "hull-port", role: "hull", colorHex: slotColor("hull-port"), massShare: 0.13, collider: true },
    { id: "seg-hull-stbd", label: "Starboard Hull & Chine", kitTag: "hull-stbd", role: "hull", colorHex: slotColor("hull-stbd"), massShare: 0.13, collider: true },
    { id: "seg-transom", label: "Stern Transom", kitTag: "transom", role: "hull", colorHex: slotColor("transom"), massShare: 0.07, collider: true },
    { id: "seg-deck", label: "Working Deck & Sole", kitTag: "deck", role: "deck", colorHex: slotColor("deck"), massShare: 0.10, collider: true },
    { id: "seg-superstructure", label: "Console / Wheelhouse", kitTag: "superstructure", role: "interior", colorHex: slotColor("superstructure"), massShare: 0.09, collider: true },
    { id: "seg-seat", label: "Cockpit / Bridge Seats", kitTag: "seat", role: "furniture", colorHex: slotColor("seat"), massShare: 0.04, collider: true },
    { id: "seg-helm", label: "Helm Wheel (Steered)", kitTag: "steering", role: "hardware", colorHex: slotColor("steering"), massShare: 0.02, collider: false, actuation: "helm-wheel" },
    { id: "seg-propeller", label: "Propeller / Screw", kitTag: "propeller", role: "propulsion", colorHex: slotColor("propeller"), massShare: 0.03, collider: false, actuation: "propeller" },
    { id: "seg-rudder", label: "Stern Rudder (Steered)", kitTag: "rudder", role: "propulsion", colorHex: slotColor("rudder"), massShare: 0.03, collider: false, actuation: "rudder" },
  ];
}

function buildTriangleTopology(name: string, rawPositions: Float32Array, siGate: SiGateResult): FusedBlobMesh {
  const triCount = Math.floor(rawPositions.length / 9);
  const positions = new Float32Array(triCount * 9);
  const normals = new Float32Array(triCount * 9);
  const centroids = new Float32Array(triCount * 3);
  const triNormals = new Float32Array(triCount * 3);

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < triCount * 9; i += 3) {
    const x = snapMicroScalar(rawPositions[i]!);
    const y = snapMicroScalar(rawPositions[i + 1]!);
    const z = snapMicroScalar(rawPositions[i + 2]!);
    positions[i] = x;
    positions[i + 1] = y;
    positions[i + 2] = z;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }

  const neighbors: number[][] = Array.from({ length: triCount }, () => []);
  const edgeMap = new Map<string, number>();
  const vKey = (x: number, y: number, z: number) =>
    `${Math.round(x * 256)},${Math.round(y * 256)},${Math.round(z * 256)}`;

  for (let t = 0; t < triCount; t += 1) {
    const b = t * 9;
    const ax = positions[b]!;
    const ay = positions[b + 1]!;
    const az = positions[b + 2]!;
    const bx = positions[b + 3]!;
    const by = positions[b + 4]!;
    const bz = positions[b + 5]!;
    const cx = positions[b + 6]!;
    const cy = positions[b + 7]!;
    const cz = positions[b + 8]!;

    centroids[t * 3] = (ax + bx + cx) / 3;
    centroids[t * 3 + 1] = (ay + by + cy) / 3;
    centroids[t * 3 + 2] = (az + bz + cz) / 3;

    const ux = bx - ax;
    const uy = by - ay;
    const uz = bz - az;
    const vx = cx - ax;
    const vy = cy - ay;
    const vz = cz - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len;
    ny /= len;
    nz /= len;

    triNormals[t * 3] = nx;
    triNormals[t * 3 + 1] = ny;
    triNormals[t * 3 + 2] = nz;
    for (let k = 0; k < 3; k += 1) {
      normals[b + k * 3] = nx;
      normals[b + k * 3 + 1] = ny;
      normals[b + k * 3 + 2] = nz;
    }

    const keys = [vKey(ax, ay, az), vKey(bx, by, bz), vKey(cx, cy, cz)];
    for (let e = 0; e < 3; e += 1) {
      const k0 = keys[e]!;
      const k1 = keys[(e + 1) % 3]!;
      if (k0 === k1) continue;
      const eKey = k0 < k1 ? `${k0}|${k1}` : `${k1}|${k0}`;
      const prev = edgeMap.get(eKey);
      if (prev !== undefined && prev !== t) {
        if (!neighbors[t]!.includes(prev)) neighbors[t]!.push(prev);
        if (!neighbors[prev]!.includes(t)) neighbors[prev]!.push(t);
      } else {
        edgeMap.set(eKey, t);
      }
    }
  }

  return {
    name,
    positions,
    normals,
    triCount,
    centroids,
    triNormals,
    neighbors,
    boundsMin: [minX, minY, minZ],
    boundsMax: [maxX, maxY, maxZ],
    sizeM: [maxX - minX, maxY - minY, maxZ - minZ],
    siGate,
  };
}

function collectWorldTriangles(root: THREE.Object3D, skipGlazing = false): Float32Array {
  root.updateMatrixWorld(true);
  const coords: number[] = [];
  const v = new THREE.Vector3();

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (skipGlazing && (obj.material as THREE.Material)?.transparent) return;
    const geom = obj.geometry as THREE.BufferGeometry;
    const pos = geom.getAttribute("position");
    if (!pos) return;
    const idx = geom.getIndex();
    if (idx) {
      for (let i = 0; i + 2 < idx.count; i += 3) {
        for (let k = 0; k < 3; k += 1) {
          v.fromBufferAttribute(pos, idx.getX(i + k)).applyMatrix4(obj.matrixWorld);
          coords.push(v.x, v.y, v.z);
        }
      }
    } else {
      for (let i = 0; i + 2 < pos.count; i += 3) {
        for (let k = 0; k < 3; k += 1) {
          v.fromBufferAttribute(pos, i + k).applyMatrix4(obj.matrixWorld);
          coords.push(v.x, v.y, v.z);
        }
      }
    }
  });

  return new Float32Array(coords);
}

/**
 * Fuses an existing procedural watercraft archetype into a single unlabeled triangle-soup
 * blob (stripping all part names and sub-meshes) so users can test and inspect the
 * fused-blob-to-archetype segmentation and KHR3 authoring pipeline with 1 click.
 */
export function createFusedArchetypeBlob(rig: VesselRig): FusedBlobMesh {
  const clone = rig.root.clone(true);
  clone.position.set(0, 0, 0);
  clone.rotation.set(0, 0, 0);
  clone.scale.set(1, 1, 1);
  const siGate = inspectAndNormalizeSiAsset(
    clone,
    { min: 0.4, max: 32 },
    { bake: false, groundAndCenter: false },
  );
  const tris = collectWorldTriangles(clone, true);
  return buildTriangleTopology(`${rig.spec.id}-fused-blob`, tris, siGate);
}

/**
 * Loads an external `.glb`/`.gltf` fused 3D asset (e.g. from Tripo / Meshy / scan),
 * runs `@khr3/core`'s `inspectAndNormalizeSiAsset` SI unit gate, aligns its waterline
 * near `y = 0` matching `targetSpec`'s length/draft proportions, and builds triangle adjacency.
 */
export async function loadFusedBlobFromGlbBuffer(
  buffer: ArrayBuffer,
  fileName: string,
  targetSpec: VesselSpec,
  sourceUnit?: SiSourceUnit,
): Promise<FusedBlobMesh> {
  ensureHeadlessFileReader();
  const loader = new GLTFLoader();
  attachStandardGltfDecoders(loader, false);

  const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
    loader.parse(buffer, "", (parsed) => resolve(parsed), (err) => reject(err));
  });

  const maxTargetSpan = Math.max(
    targetSpec.dimensions.length,
    targetSpec.dimensions.width,
    targetSpec.dimensions.height,
  );
  const siGate = inspectAndNormalizeSiAsset(
    gltf.scene,
    { min: 0.25, max: Math.max(30, maxTargetSpan * 2.5) },
    {
      bake: true,
      groundAndCenter: true,
      ...(sourceUnit ? { sourceUnit } : {}),
    },
  );

  let raw = collectWorldTriangles(gltf.scene, false);
  disposeSceneGpuResources([gltf.scene]);

  if (raw.length < 9) {
    throw new Error("Uploaded GLB contains zero valid mesh triangles.");
  }

  // Fit to target archetype length if unitless AI mesh is normalized to [0..1] or ~2 m cube
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < raw.length; i += 3) {
    const x = raw[i]!;
    const y = raw[i + 1]!;
    const z = raw[i + 2]!;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }

  let spanX = maxX - minX;
  const spanY = maxY - minY;
  let spanZ = maxZ - minZ;

  // Auto-orient long horizontal axis along +Z forward if asset was authored along X
  const rotateXToZ = spanX > spanZ * 1.25;
  if (rotateXToZ) {
    for (let i = 0; i < raw.length; i += 3) {
      const x = raw[i]!;
      const z = raw[i + 2]!;
      raw[i] = -z;
      raw[i + 2] = x;
    }
    const tmp = spanX;
    spanX = spanZ;
    spanZ = tmp;
  }

  const targetLen = targetSpec.dimensions.length;
  const fitScale = !sourceUnit && (spanZ < targetLen * 0.45 || spanZ > targetLen * 2.2)
    ? targetLen / Math.max(0.05, spanZ)
    : 1;

  // Recompute centered bounds & shift draft waterline to y = 0 (32% up from keel bottom)
  minX = Infinity;
  minY = Infinity;
  minZ = Infinity;
  maxX = -Infinity;
  maxY = -Infinity;
  maxZ = -Infinity;
  for (let i = 0; i < raw.length; i += 3) {
    raw[i] = raw[i]! * fitScale;
    raw[i + 1] = raw[i + 1]! * fitScale;
    raw[i + 2] = raw[i + 2]! * fitScale;
    if (raw[i]! < minX) minX = raw[i]!;
    if (raw[i + 1]! < minY) minY = raw[i + 1]!;
    if (raw[i + 2]! < minZ) minZ = raw[i + 2]!;
    if (raw[i]! > maxX) maxX = raw[i]!;
    if (raw[i + 1]! > maxY) maxY = raw[i + 1]!;
    if (raw[i + 2]! > maxZ) maxZ = raw[i + 2]!;
  }

  const cx = 0.5 * (minX + maxX);
  const cz = 0.5 * (minZ + maxZ);
  const waterlineShiftY = minY + Math.min(spanY * fitScale * 0.32, targetSpec.dimensions.height * 0.34);
  for (let i = 0; i < raw.length; i += 3) {
    raw[i] = raw[i]! - cx;
    raw[i + 1] = raw[i + 1]! - waterlineShiftY;
    raw[i + 2] = raw[i + 2]! - cz;
  }

  return buildTriangleTopology(fileName.replace(/\.(glb|gltf)$/i, ""), raw, siGate);
}

/**
 * Classifies every triangle in a fused blob into the selected watercraft archetype's
 * modular part slots using spatial hull stations, surface normals, and 2 passes of
 * adjacency majority smoothing.
 */
export function autoSegmentBlobToArchetype(
  blob: FusedBlobMesh,
  slots: readonly ArchetypePartSlot[],
): Uint8Array {
  const labels = new Uint8Array(blob.triCount);
  const [minX, minY, minZ] = blob.boundsMin;
  const [maxX, maxY, maxZ] = blob.boundsMax;
  const spanX = Math.max(0.05, maxX - minX);
  const spanY = Math.max(0.05, maxY - minY);
  const spanZ = Math.max(0.05, maxZ - minZ);
  const halfX = spanX * 0.5;

  const findSlot = (tag: VesselKitTag, fallback = 0): number => {
    const idx = slots.findIndex((s) => s.kitTag === tag);
    return idx >= 0 ? idx : fallback;
  };

  const bottomIdx = findSlot("hull-bottom", findSlot("ballast", 0));
  const portIdx = findSlot("hull-port", bottomIdx);
  const stbdIdx = findSlot("hull-stbd", bottomIdx);
  const bowIdx = findSlot("hull-bow", findSlot("deck", bottomIdx));
  const transomIdx = findSlot("transom", bottomIdx);
  const deckIdx = findSlot("deck", bottomIdx);
  const superIdx = findSlot("superstructure", findSlot("console", deckIdx));
  const seatIdx = findSlot("seat", deckIdx);
  const steerIdx = findSlot("steering", superIdx);
  const propIdx = findSlot("propeller", bottomIdx);
  const rudderIdx = findSlot("rudder", bottomIdx);
  const mastIdx = findSlot("mast", superIdx);
  const sailIdx = findSlot("sail", mastIdx);

  const hasTallRig = slots.some((s) => s.kitTag === "sail" || s.kitTag === "mast");

  for (let t = 0; t < blob.triCount; t += 1) {
    const cx = blob.centroids[t * 3]!;
    const cy = blob.centroids[t * 3 + 1]!;
    const cz = blob.centroids[t * 3 + 2]!;
    const nx = blob.triNormals[t * 3]!;
    const ny = blob.triNormals[t * 3 + 1]!;
    const nz = blob.triNormals[t * 3 + 2]!;

    const u = cx / Math.max(0.025, halfX); // [-1..+1]
    const v = (cy - minY) / spanY; // [0..1]
    const w = (cz - minZ) / spanZ; // [0 (stern) .. 1 (bow)]

    if (hasTallRig && v > 0.34) {
      labels[t] = Math.abs(cx) < spanX * 0.08 && Math.abs(nx) < 0.85 ? mastIdx : sailIdx;
      continue;
    }

    // Aft underwater rudder / nozzle & propeller zone
    if (w < 0.14 && v < (hasTallRig ? 0.24 : 0.42) && Math.abs(u) < 0.48) {
      labels[t] = w < 0.085 || Math.abs(nx) > 0.45 ? rudderIdx : propIdx;
      continue;
    }

    // High steering zone (handlebars or bridge wheel)
    if (
      steerIdx !== superIdx &&
      v > (hasTallRig ? 0.24 : 0.76) &&
      w > 0.46 &&
      w < 0.78 &&
      Math.abs(u) < 0.76
    ) {
      labels[t] = steerIdx;
      continue;
    }

    // Cockpit / rider saddle zone
    if (
      seatIdx !== deckIdx &&
      v > (hasTallRig ? 0.16 : 0.46) &&
      v <= (hasTallRig ? 0.26 : 0.76) &&
      w > 0.22 &&
      w < 0.56 &&
      Math.abs(u) < 0.44
    ) {
      labels[t] = seatIdx;
      continue;
    }

    // Superstructure / console
    if (superIdx !== deckIdx && v > (hasTallRig ? 0.19 : 0.54) && w >= 0.26 && w <= 0.80 && Math.abs(u) < 0.68) {
      labels[t] = superIdx;
      continue;
    }

    // Bow hood on personal watercraft
    if (bowIdx !== deckIdx && w > 0.72 && v > 0.44) {
      labels[t] = bowIdx;
      continue;
    }

    // Stern transom face
    if (transomIdx !== bottomIdx && w < 0.07 && nz < -0.55 && v >= 0.22) {
      labels[t] = transomIdx;
      continue;
    }

    // Lower bilge / keel bottom
    if (v < (hasTallRig ? 0.14 : 0.28) || (ny < -0.52 && v < 0.48)) {
      labels[t] = bottomIdx;
      continue;
    }

    // Upward-facing weather deck & sole
    if (ny > 0.58 && v >= 0.28) {
      labels[t] = deckIdx;
      continue;
    }

    // Port (-X) vs Starboard (+X) hull topsides
    labels[t] = cx < 0 ? portIdx : stbdIdx;
  }

  // Two quick boundary majority smoothing passes for clean contiguous kit seams
  let current: Uint8Array = labels;
  for (let pass = 0; pass < 2; pass += 1) {
    const next = new Uint8Array(current);
    const counts = new Uint16Array(slots.length);
    for (let t = 0; t < blob.triCount; t += 1) {
      const nbrs = blob.neighbors[t]!;
      if (nbrs.length < 2) continue;
      counts.fill(0);
      const selfLabel = current[t]!;
      counts[selfLabel] = 1;
      for (const n of nbrs) {
        counts[current[n]!]! += 2;
      }
      let best = selfLabel;
      let bestScore = counts[selfLabel]!;
      for (let s = 0; s < slots.length; s += 1) {
        if (counts[s]! > bestScore) {
          bestScore = counts[s]!;
          best = s;
        }
      }
      next[t] = best;
    }
    current = next;
  }

  return current;
}

/**
 * Brush-paints all triangles within `radiusM` of `hitPoint` (and optionally their X-mirrored
 * counterparts across the hull centerline) to `slotIndex`.
 */
export function paintBlobSphere(
  blob: FusedBlobMesh,
  labels: Uint8Array,
  hitPoint: Vec3,
  radiusM: number,
  slotIndex: number,
  mirrorX = true,
): Uint8Array {
  const next = new Uint8Array(labels);
  const r2 = radiusM * radiusM;
  const [hx, hy, hz] = hitPoint;
  for (let t = 0; t < blob.triCount; t += 1) {
    const cx = blob.centroids[t * 3]!;
    const cy = blob.centroids[t * 3 + 1]!;
    const cz = blob.centroids[t * 3 + 2]!;
    const dy = cy - hy;
    const dz = cz - hz;
    const dx1 = cx - hx;
    if (dx1 * dx1 + dy * dy + dz * dz <= r2) {
      next[t] = slotIndex;
      continue;
    }
    if (mirrorX) {
      const dx2 = cx + hx;
      if (dx2 * dx2 + dy * dy + dz * dz <= r2) {
        next[t] = slotIndex;
      }
    }
  }
  return next;
}

/**
 * Flood-fills a crease-bounded connected triangle island starting from `seedTri`
 * where adjacent triangle normals stay within `maxCreaseDeg` degrees.
 */
export function paintBlobConnectedIsland(
  blob: FusedBlobMesh,
  labels: Uint8Array,
  seedTri: number,
  slotIndex: number,
  maxCreaseDeg = 42,
): Uint8Array {
  if (seedTri < 0 || seedTri >= blob.triCount) return labels;
  const next = new Uint8Array(labels);
  const cosThresh = Math.cos((maxCreaseDeg * Math.PI) / 180);
  const visited = new Uint8Array(blob.triCount);
  const queue: number[] = [seedTri];
  visited[seedTri] = 1;

  while (queue.length > 0) {
    const cur = queue.pop()!;
    next[cur] = slotIndex;
    const nx = blob.triNormals[cur * 3]!;
    const ny = blob.triNormals[cur * 3 + 1]!;
    const nz = blob.triNormals[cur * 3 + 2]!;
    for (const nbr of blob.neighbors[cur]!) {
      if (visited[nbr]) continue;
      const dot =
        nx * blob.triNormals[nbr * 3]! +
        ny * blob.triNormals[nbr * 3 + 1]! +
        nz * blob.triNormals[nbr * 3 + 2]!;
      if (dot >= cosThresh) {
        visited[nbr] = 1;
        queue.push(nbr);
      }
    }
  }
  return next;
}

/**
 * Assigns every triangle whose centroid along `axis` falls inside `[minFrac, maxFrac]`
 * (`0..1` across the blob's bounding box) to `slotIndex`.
 */
export function sliceBlobAxisSlab(
  blob: FusedBlobMesh,
  labels: Uint8Array,
  axis: "x" | "y" | "z",
  minFrac: number,
  maxFrac: number,
  slotIndex: number,
): Uint8Array {
  const next = new Uint8Array(labels);
  const axIdx = axis === "x" ? 0 : axis === "y" ? 1 : 2;
  const lo = blob.boundsMin[axIdx] + Math.min(minFrac, maxFrac) * blob.sizeM[axIdx];
  const hi = blob.boundsMin[axIdx] + Math.max(minFrac, maxFrac) * blob.sizeM[axIdx];
  for (let t = 0; t < blob.triCount; t += 1) {
    const v = blob.centroids[t * 3 + axIdx]!;
    if (v >= lo && v <= hi) {
      next[t] = slotIndex;
    }
  }
  return next;
}

/**
 * Builds a vertex-colored `THREE.BufferGeometry` for real-time Harlequin segmentation preview.
 */
export function buildSegmentedPreviewGeometry(
  blob: FusedBlobMesh,
  labels: Uint8Array,
  slots: readonly ArchetypePartSlot[],
): THREE.BufferGeometry {
  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.BufferAttribute(blob.positions.slice(), 3));
  geom.setAttribute("normal", new THREE.BufferAttribute(blob.normals.slice(), 3));

  const paletteRgb = slots.map((s) => {
    const c = new THREE.Color(s.colorHex);
    return [c.r, c.g, c.b] as const;
  });

  const colors = new Float32Array(blob.triCount * 9);
  for (let t = 0; t < blob.triCount; t += 1) {
    const rgb = paletteRgb[labels[t]! % paletteRgb.length] ?? [0.5, 0.8, 0.85];
    const base = t * 9;
    for (let k = 0; k < 3; k += 1) {
      colors[base + k * 3] = rgb[0];
      colors[base + k * 3 + 1] = rgb[1];
      colors[base + k * 3 + 2] = rgb[2];
    }
  }
  geom.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geom.computeBoundingBox();
  geom.computeBoundingSphere();
  return geom;
}

function buildWaterMaskAndDisplacementCells(
  blob: FusedBlobMesh,
  a: VesselAssembly,
): void {
  const slices = 6;
  const zMin = blob.boundsMin[2];
  const zMax = blob.boundsMax[2];
  const dz = (zMax - zMin) / slices;

  const maskVerts: number[] = [];
  const sliceRings: { zMid: number; minX: number; maxX: number; minY: number; topY: number }[] = [];

  for (let s = 0; s < slices; s += 1) {
    const z0 = zMin + s * dz;
    const z1 = z0 + dz;
    let sxMin = Infinity;
    let sxMax = -Infinity;
    let syMin = Infinity;
    let syMax = -Infinity;
    const pts: Vec3[] = [];

    for (let t = 0; t < blob.triCount; t += 1) {
      const cz = blob.centroids[t * 3 + 2]!;
      if (cz < z0 || cz > z1) continue;
      const cy = blob.centroids[t * 3 + 1]!;
      if (cy > blob.boundsMin[1] + blob.sizeM[1] * 0.58) continue;
      const cx = blob.centroids[t * 3]!;
      if (cx < sxMin) sxMin = cx;
      if (cx > sxMax) sxMax = cx;
      if (cy < syMin) syMin = cy;
      if (cy > syMax) syMax = cy;
      if (pts.length < 36) {
        pts.push(snapMacroVec3([cx, cy, cz]));
      }
    }

    if (pts.length >= 4 && Number.isFinite(sxMin) && sxMax - sxMin > 0.04) {
      const topY = snapMacroScalar(Math.max(syMin + 0.14, Math.min(syMax, blob.boundsMin[1] + blob.sizeM[1] * 0.48)));
      const cellVerts: Vec3[] = [
        [snapMacroScalar(sxMin), snapMacroScalar(syMin), snapMacroScalar(z0)],
        [snapMacroScalar(sxMax), snapMacroScalar(syMin), snapMacroScalar(z0)],
        [snapMacroScalar(sxMax), topY, snapMacroScalar(z0)],
        [snapMacroScalar(sxMin), topY, snapMacroScalar(z0)],
        [snapMacroScalar(sxMin), snapMacroScalar(syMin), snapMacroScalar(z1)],
        [snapMacroScalar(sxMax), snapMacroScalar(syMin), snapMacroScalar(z1)],
        [snapMacroScalar(sxMax), topY, snapMacroScalar(z1)],
        [snapMacroScalar(sxMin), topY, snapMacroScalar(z1)],
      ];
      a.displacement(convexCell(`seg-hull-cell-${s}`, cellVerts));
      sliceRings.push({
        zMid: 0.5 * (z0 + z1),
        minX: snapMacroScalar(sxMin * 0.94),
        maxX: snapMacroScalar(sxMax * 0.94),
        minY: snapMacroScalar(syMin * 0.94),
        topY: snapMacroScalar(topY - 0.02),
      });
    }
  }

  // Build outward-facing closed water-occlusion volume from hull slices
  if (sliceRings.length >= 2) {
    const pushQuad = (a0: Vec3, b0: Vec3, c0: Vec3, d0: Vec3) => {
      maskVerts.push(...a0, ...b0, ...c0, ...a0, ...c0, ...d0);
    };
    for (let i = 0; i < sliceRings.length - 1; i += 1) {
      const r0 = sliceRings[i]!;
      const r1 = sliceRings[i + 1]!;
      const p0: Vec3[] = [
        [r0.minX, r0.minY, r0.zMid],
        [r0.maxX, r0.minY, r0.zMid],
        [r0.maxX, r0.topY, r0.zMid],
        [r0.minX, r0.topY, r0.zMid],
      ];
      const p1: Vec3[] = [
        [r1.minX, r1.minY, r1.zMid],
        [r1.maxX, r1.minY, r1.zMid],
        [r1.maxX, r1.topY, r1.zMid],
        [r1.minX, r1.topY, r1.zMid],
      ];
      for (let k = 0; k < 4; k += 1) {
        const nk = (k + 1) % 4;
        pushQuad(p0[k]!, p0[nk]!, p1[nk]!, p1[k]!);
      }
      if (i === 0) pushQuad(p0[0]!, p0[3]!, p0[2]!, p0[1]!);
      if (i === sliceRings.length - 2) pushQuad(p1[0]!, p1[1]!, p1[2]!, p1[3]!);
    }
    const maskGeo = new THREE.BufferGeometry();
    maskGeo.setAttribute("position", new THREE.Float32BufferAttribute(maskVerts, 3));
    maskGeo.computeVertexNormals();
    a.setWaterMask(maskGeo);
  }
}

/**
 * Compiles a segmented fused-blob mesh into a modular, locally pivoted, integer-snapped
 * `VesselRig` (optionally snapping reusable `kitParts` seats, handlebars/wheels, rudders,
 * and propellers onto inferred sockets) and hard-gates it through `exportAndValidateVesselKhrGlb`.
 */
export async function compileSegmentedBlobToRig(
  blob: FusedBlobMesh,
  labels: Uint8Array,
  baseSpec: VesselSpec,
  slots: readonly ArchetypePartSlot[],
  mounts: KitMountOptions,
): Promise<CompiledBlobVesselResult> {
  const customSpec: VesselSpec = {
    ...baseSpec,
    description: `Segmented ${baseSpec.label} kit (${blob.name}) gated on KHR_physics_rigid_bodies.`,
    dimensions: {
      length: Number(Math.max(0.8, blob.sizeM[2]).toFixed(2)),
      width: Number(Math.max(0.4, blob.sizeM[0]).toFixed(2)),
      height: Number(Math.max(0.2, blob.sizeM[1]).toFixed(2)),
    },
    boardable: false,
  };

  const m = vesselMaterials(customSpec);
  const a = new VesselAssembly(customSpec);

  const matForTag = (tag: VesselKitTag): THREE.Material => {
    switch (tag) {
      case "hull-bottom":
      case "ballast":
        return m.lower;
      case "hull-port":
      case "hull-stbd":
      case "superstructure":
      case "console":
        return m.hull;
      case "transom":
        return m.hullSecondary;
      case "hull-bow":
      case "rudder":
        return m.accent;
      case "deck":
        return m.deck;
      case "seat":
        return m.cushion;
      case "steering":
      case "mast":
        return m.metal;
      case "propeller":
        return m.brass;
      case "sail":
        return m.sail;
      default:
        return m.hullSecondary;
    }
  };

  let populatedSlotCount = 0;
  let seatCenter: Vec3 = [0, blob.boundsMin[1] + blob.sizeM[1] * 0.45, -blob.sizeM[2] * 0.08];
  let steerCenter: Vec3 = [0, blob.boundsMin[1] + blob.sizeM[1] * 0.72, blob.sizeM[2] * 0.16];
  let rudderPivot: Vec3 = [0, blob.boundsMin[1] + blob.sizeM[1] * 0.18, blob.boundsMin[2] + 0.12];
  let propCenter: Vec3 = [0, blob.boundsMin[1] + blob.sizeM[1] * 0.16, blob.boundsMin[2] + 0.24];

  for (let s = 0; s < slots.length; s += 1) {
    const slot = slots[s]!;
    const coords: number[] = [];
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;

    for (let t = 0; t < blob.triCount; t += 1) {
      if (labels[t] !== s) continue;
      const base = t * 9;
      for (let k = 0; k < 9; k += 3) {
        const x = blob.positions[base + k]!;
        const y = blob.positions[base + k + 1]!;
        const z = blob.positions[base + k + 2]!;
        coords.push(x, y, z);
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
      }
    }

    if (coords.length < 9) continue;
    populatedSlotCount += 1;

    const mid: Vec3 = snapMacroVec3([0.5 * (minX + maxX), 0.5 * (minY + maxY), 0.5 * (minZ + maxZ)]);
    if (slot.kitTag === "seat") seatCenter = mid;
    if (slot.kitTag === "steering") steerCenter = mid;
    if (slot.kitTag === "propeller") propCenter = mid;
    if (slot.kitTag === "rudder") {
      const chord = Math.max(0.12, maxZ - minZ);
      rudderPivot = snapMacroVec3([0.5 * (minX + maxX), maxY - (maxY - minY) * 0.22, maxZ - chord * 0.24]);
    }

    // Skip raw blob sub-part when user chooses to replace that slot with a high-detail reusable Kit Part
    if (slot.kitTag === "seat" && mounts.attachSeat) continue;
    if (slot.kitTag === "steering" && mounts.attachSteering) continue;
    if (slot.kitTag === "rudder" && mounts.attachRudder) continue;
    if (slot.kitTag === "propeller" && mounts.attachPropeller) continue;

    const pivot: Vec3 =
      slot.actuation === "rudder"
        ? rudderPivot
        : slot.actuation && slot.actuation !== "none"
          ? mid
          : [0, 0, 0];

    if (pivot[0] !== 0 || pivot[1] !== 0 || pivot[2] !== 0) {
      for (let i = 0; i < coords.length; i += 3) {
        coords[i] = coords[i]! - pivot[0];
        coords[i + 1] = coords[i + 1]! - pivot[1];
        coords[i + 2] = coords[i + 2]! - pivot[2];
      }
    }

    const rawGeo = new THREE.BufferGeometry();
    rawGeo.setAttribute("position", new THREE.Float32BufferAttribute(coords, 3));
    const cadGeo = finalizeCadGeometry(rawGeo);
    rawGeo.dispose();

    const partMass = Math.max(0.5, baseSpec.designMassKg * slot.massShare * 0.72);
    const sideDir = Math.abs(mid[0]) > 0.12 ? Math.sign(mid[0]) : 0;
    const explodeOffset: Vec3 = [
      sideDir * 0.42,
      slot.kitTag === "hull-bottom" || slot.kitTag === "ballast" ? -0.38 : 0.34,
      (Math.sign(mid[2]) || 0) * 0.24,
    ];

    a.add(slot.id, cadGeo, matForTag(slot.kitTag), slot.role, partMass, {
      kitTag: slot.kitTag,
      collider: slot.collider,
      position: pivot,
      explodeOffset,
      actuation:
        slot.actuation === "steer-bar"
          ? { kind: "steer-yaw", axis: "y", gain: 0.36 }
          : slot.actuation === "helm-wheel"
            ? { kind: "helm-wheel", axis: "z", gain: -1.35 }
            : slot.actuation === "rudder"
              ? { kind: "steer-yaw", axis: "y", gain: -0.40 }
              : slot.actuation === "propeller"
                ? { kind: "prop-spin", axis: "z", gain: 1.0 }
                : undefined,
    });

    if (slot.actuation === "rudder") {
      const span = Math.max(0.18, maxY - minY);
      const chord = Math.max(0.14, maxZ - minZ);
      a.rudder({
        id: `${slot.id}-hydro`,
        partId: slot.id,
        position: [rudderPivot[0], rudderPivot[1] - span * 0.4, rudderPivot[2]],
        areaM2: Math.max(0.025, span * chord * 0.8),
        aspectRatio: Math.max(0.8, span / chord),
        maxDeflectionRad: 0.40,
        propWashShare: 0.75,
        propDiskAreaM2: 0.08,
        submersionRadiusM: Math.max(0.16, span * 0.5),
        steerSign: 1,
      });
    }
  }

  // Low bilge ballast ensures segmented imports float upright with positive GM_T
  a.box(
    "segmented-keel-ballast",
    [0, blob.boundsMin[1] + blob.sizeM[1] * 0.12, 0.04 * blob.sizeM[2]],
    [Math.max(0.18, blob.sizeM[0] * 0.28), Math.max(0.08, blob.sizeM[1] * 0.12), Math.max(0.35, blob.sizeM[2] * 0.42)],
    m.anodized,
    "hull",
    Math.max(2, baseSpec.designMassKg * 0.28),
    { kitTag: "ballast", collider: false, explodeOffset: [0, -0.55, 0] },
  );

  // Snap selected reusable click-clack Kit Parts onto the segmented watercraft
  const scale = THREE.MathUtils.clamp(blob.sizeM[2] / 5.5, 0.55, 1.45);
  if (mounts.attachSeat) {
    if (baseSpec.id === "jetski") {
      addKitPwcSaddle(a, m, { sport: false, socketId: "rider-seat" });
    } else {
      addKitBucketSeat(a, "kit-mounted-seat", [seatCenter[0], seatCenter[1] - 0.14, seatCenter[2]], m, {
        scale,
        massKg: Math.max(4, 12 * scale),
      });
    }
  }
  if (mounts.attachSteering) {
    if (baseSpec.id === "jetski" || baseSpec.family === "personal" || baseSpec.family === "paddle") {
      addKitHandlebar(a, steerCenter, m, { spanM: Math.min(0.92, blob.sizeM[0] * 0.68), gainRad: 0.36, idPrefix: "kit" });
    } else {
      a.helmWheel("kit-mounted-wheel", steerCenter, m.metal, Math.max(0.16, 0.21 * scale), 0.28, 5);
    }
  }
  if (mounts.attachRudder) {
    const rSpan = Math.max(0.22, blob.sizeM[1] * 0.28);
    const rChord = Math.max(0.16, rSpan * 0.56);
    addKitHydroRudder(a, "kit-mounted-rudder", rudderPivot, m, {
      rootChord: rChord,
      tipChord: rChord * 0.72,
      span: rSpan,
      massKg: Math.max(1.2, baseSpec.designMassKg * 0.012),
      maxDeflectionRad: 0.40,
    });
  }
  if (mounts.attachPropeller) {
    const propR = Math.max(0.10, Math.min(0.45, blob.sizeM[1] * 0.12));
    a.add("kit-mounted-propeller", makeKitPropellerGeometry(3, propR), m.brass, "propulsion", Math.max(1.5, 6 * propR), {
      kitTag: "propeller",
      collider: false,
      position: propCenter,
      actuation: { kind: "prop-spin", axis: "z", gain: 1.0 },
      explodeOffset: [0, -0.35, -0.65],
    });
  }

  buildWaterMaskAndDisplacementCells(blob, a);

  a.socket({ id: "IK_Hips_Helm", position: seatCenter, normal: [0, 1, 0], kind: "helm", clearanceM: 0.02 });
  a.anchors = {
    rider: seatCenter,
    helm: seatCenter,
    camera: [0, Math.max(0.4, blob.sizeM[1] * 0.55), 0],
  };

  const defaultThrust = Math.max(1200, Math.round(baseSpec.designMassKg * 7.5));
  const thrustY = snapMacroScalar(blob.boundsMin[1] + blob.sizeM[1] * 0.20);
  const thrustZ = snapMacroScalar(blob.boundsMin[2] + 0.16);
  a.thrusterPair("segmented-forward-drive", "segmented-reverse-drive", [0, thrustY, thrustZ], defaultThrust, 1.5);

  const rig = a.finish();
  const gate = await exportAndValidateVesselKhrGlb(rig);
  return {
    rig,
    gate,
    populatedSlotCount,
  };
}
