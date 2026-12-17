import * as THREE from "three";
import {
  GLB_BIN_CHUNK,
  ensureHeadlessFileReader,
  exportKhrGlb,
  exportSceneToRawGlb,
  validateKhrGlb,
  type KhrExportNodeSpec,
  type KhrImplicitShape,
} from "../cad/khr/index.ts";
import {
  cloneGeometryWithMatrix,
  patchGlbJsonChunk,
  sanitizeGeometryForFlatGlbExport,
  sanitizeMaterialsForGlbExport,
  type GltfNodeJson,
  type GltfRootJson,
} from "../cad/index.ts";
export {
  patchGlbJsonChunk,
  sanitizeMaterialsForGlbExport as sanitizeShaderMaterials,
  type GltfNodeJson,
  type GltfRootJson,
};
import type {
  AmmoCrafterSpec,
  CustomCadPartSpec,
  ExportForwardAxis,
  GlbValidationReport,
  IkAnchorId,
  ModularLoadout,
  MovablePartId,
  PartOffsetsMap,
  PhysicsTuning,
  WeaponArchetypeId,
  WeaponJointSpec,
} from "./physicsSchema.ts";
import { validateWeaponSiBounds } from "./assemblyVerifier.ts";
import { validateJointGraph } from "./jointGraph.ts";
import {
  createAmmoBillboardResources,
  createArmoryMaterials,
  enforceFlatShadingOnOpaqueMaterials,
} from "./materials.ts";
import { buildAmmoLodChain, buildCustomCadPartGroup, buildWeaponRig } from "./proceduralGeometry.ts";
import {
  DEFAULT_LOADOUT,
  DEFAULT_TUNING,
  getAllArchetypeJoints,
  RECEIVER_COLLIDER_SPECS,
  WEAPON_ARCHETYPES,
} from "./weaponSpecs.ts";

export interface GlbValidationOptions {
  /**
   * When true, intra-mesh 3D triangle-triangle intersections fail validation (`errors`)
   * instead of emitting `warnings`.
   */
  failOnSelfIntersection?: boolean;
}

interface ExtractedValidationTri {
  triIdx: number;
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  cx: number;
  cy: number;
  cz: number;
  unx: number;
  uny: number;
  unz: number;
  planeD: number;
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
  k0: string;
  k1: string;
  k2: string;
}

function edgeStrictlyPiercesTri(
  px: number,
  py: number,
  pz: number,
  qx: number,
  qy: number,
  qz: number,
  tri: ExtractedValidationTri,
  planeEps: number,
  baryMargin: number,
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
  baryMargin: number,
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
  planeEps: number,
): boolean {
  if (
    a.maxX < b.minX - planeEps ||
    a.minX > b.maxX + planeEps ||
    a.maxY < b.minY - planeEps ||
    a.minY > b.maxY + planeEps ||
    a.maxZ < b.minZ - planeEps ||
    a.minZ > b.maxZ + planeEps
  ) {
    return false;
  }
  if (
    a.k0 === b.k0 ||
    a.k0 === b.k1 ||
    a.k0 === b.k2 ||
    a.k1 === b.k0 ||
    a.k1 === b.k1 ||
    a.k1 === b.k2 ||
    a.k2 === b.k0 ||
    a.k2 === b.k1 ||
    a.k2 === b.k2
  ) {
    return false;
  }
  if (anyEdgePiercesTri(a, b, planeEps, 1e-4) || anyEdgePiercesTri(b, a, planeEps, 1e-4)) {
    return true;
  }
  return anyEdgePiercesTri(a, b, planeEps, -1e-5) && anyEdgePiercesTri(b, a, planeEps, -1e-5);
}

/**
 * Khronos glTF 2.0 + KHR_physics_rigid_bodies + KHR_implicit_shapes binary validator.
 * Delegates GLB header, chunk framing, scene-graph tree invariants, and KHR schema validation
 * directly to `@khr3/core`'s `validateKhrGlb`, layering mesh geometry sanity and joint DAG checks on top.
 */
export function validateGlbBinary(
  buffer: ArrayBuffer,
  options?: GlbValidationOptions,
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

  let gltf: GltfRootJson;
  try {
    const khrResult = validateKhrGlb(buffer);
    errors.push(...khrResult.issues);
    gltf = khrResult.gltf as GltfRootJson;
  } catch (e) {
    return {
      valid: false,
      errors: [e instanceof Error ? e.message : String(e)],
      warnings,
      stats,
    };
  }

  let binBytes: Uint8Array | null = null;
  if (buffer.byteLength >= 20) {
    const view = new DataView(buffer);
    const jsonLen = view.getUint32(12, true);
    const binOffset = 20 + jsonLen;
    if (binOffset + 8 <= buffer.byteLength) {
      const binLen = view.getUint32(binOffset, true);
      const binType = view.getUint32(binOffset + 4, true);
      if (binType === GLB_BIN_CHUNK && binOffset + 8 + binLen <= buffer.byteLength) {
        binBytes = new Uint8Array(buffer, binOffset + 8, binLen);
      }
    }
  }

  const nodes = gltf.nodes ?? [];
  const meshes = gltf.meshes ?? [];
  const accessors = gltf.accessors ?? [];
  const bufferViews = gltf.bufferViews ?? [];
  const implicitExt = gltf.extensions?.KHR_implicit_shapes as { shapes?: unknown[] } | undefined;
  const physExt = gltf.extensions?.KHR_physics_rigid_bodies as { physicsJoints?: unknown[] } | undefined;

  stats.nodes = nodes.length;
  stats.meshes = meshes.length;
  stats.textures = (gltf.textures ?? []).length;
  stats.shapes = implicitExt?.shapes?.length ?? 0;
  stats.joints = physExt?.physicsJoints?.length ?? 0;

  // Validate mesh primitives, accessors, triangles, unit normals, duplicate faces, and self-intersections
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
    const mesh = meshes[mIdx]!;
    const meshLabel = `Mesh[${mIdx}] "${mesh.name ?? "unnamed"}"`;
    for (let pIdx = 0; pIdx < mesh.primitives.length; pIdx++) {
      const prim = mesh.primitives[pIdx]!;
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
      if (posAcc.componentType !== 5126 || posAcc.type !== "VEC3") {
        errors.push(
          `${meshLabel} prim[${pIdx}] POSITION accessor ${posIdx} must be VEC3 FLOAT (5126), got ${posAcc.type}/${posAcc.componentType}`,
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
            `${meshLabel} prim[${pIdx}] indices accessor ${prim.indices} has invalid componentType ${idxAcc.componentType}`,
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

        const checkTri = (triIdx: number, i0: number, i1: number, i2: number): void => {
          if (
            i0 < 0 ||
            i1 < 0 ||
            i2 < 0 ||
            i0 >= posAcc.count ||
            i1 >= posAcc.count ||
            i2 >= posAcc.count
          ) {
            outOfBoundsIndexCount++;
            return;
          }
          if (i0 === i1 || i1 === i2 || i2 === i0) {
            degenerateTriCount++;
            if (degenerateDetails.length < 4) {
              degenerateDetails.push(
                `${meshLabel} prim[${pIdx}] tri[${triIdx}] repeated index (${i0},${i1},${i2})`,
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
            ax,
            ay,
            az,
            bx,
            by,
            bz,
            cx,
            cy,
            cz,
            unx,
            uny,
            unz,
            planeD: unx * ax + uny * ay + unz * az,
            minX: Math.min(ax, bx, cx),
            minY: Math.min(ay, by, cy),
            minZ: Math.min(az, bz, cz),
            maxX: Math.max(ax, bx, cx),
            maxY: Math.max(ay, by, cy),
            maxZ: Math.max(az, bz, cz),
            k0,
            k1,
            k2,
          });
        };

        if (prim.indices !== undefined) {
          const idxAcc = accessors[prim.indices];
          if (idxAcc && idxAcc.bufferView !== undefined) {
            const ibv = bufferViews[idxAcc.bufferView];
            if (ibv) {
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
          }
        } else {
          const triTotal = Math.floor(posAcc.count / 3);
          for (let t = 0; t < triTotal; t++) {
            checkTri(t, t * 3, t * 3 + 1, t * 3 + 2);
          }
        }

        if (hasValidBounds && extractedTris.length >= 2 && extractedTris.length <= 12000) {
          const G = 12;
          const spanX = Math.max(1e-6, maxX - minX);
          const spanY = Math.max(1e-6, maxY - minY);
          const spanZ = Math.max(1e-6, maxZ - minZ);
          const buckets = new Map<number, number[]>();

          const clampCell = (v: number, lo: number, span: number): number =>
            Math.max(0, Math.min(G - 1, Math.floor(((v - lo) / span) * G)));

          for (let idx = 0; idx < extractedTris.length; idx++) {
            const tr = extractedTris[idx]!;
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
              const aIdx = list[i]!;
              for (let j = i + 1; j < list.length; j++) {
                const bIdx = list[j]!;
                const lo = aIdx < bIdx ? aIdx : bIdx;
                const hi = aIdx < bIdx ? bIdx : aIdx;
                const pairKey = lo * nTris + hi;
                if (testedPairs.has(pairKey)) continue;
                testedPairs.add(pairKey);

                const triA = extractedTris[lo]!;
                const triB = extractedTris[hi]!;
                if (trianglesProperlySelfIntersect(triA, triB, planeEps)) {
                  selfIntersectingPairCount++;
                  if (selfIntersectDetails.length < 4) {
                    selfIntersectDetails.push(
                      `${meshLabel} prim[${pIdx}] tri[${triA.triIdx}]x[${triB.triIdx}]`,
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
        } else if (normAcc.componentType !== 5126 || normAcc.type !== "VEC3") {
          errors.push(
            `${meshLabel} prim[${pIdx}] NORMAL accessor ${normIdx} must be VEC3 FLOAT (5126), got ${normAcc.type}/${normAcc.componentType}`,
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
      `${degenerateTriCount} degenerate triangles found (${degenerateDetails.join("; ")})`,
    );
  }
  if (duplicateTriCount > 0) {
    errors.push(
      `${duplicateTriCount} duplicate coincident triangles found (${duplicateDetails.join("; ")})`,
    );
  }
  if (selfIntersectingPairCount > 0) {
    const msg = `${selfIntersectingPairCount} self-intersecting triangle pairs found (${selfIntersectDetails.join("; ")})`;
    if (options?.failOnSelfIntersection) {
      errors.push(msg);
    } else {
      warnings.push(msg);
    }
  }
  if (nonUnitNormalCount > 0) {
    errors.push(`${nonUnitNormalCount} non-unit vertex normals (|n| != 1.0) found`);
  }

  errors.push(...validateJointGraph(nodes));
  const uniqueErrors = [...new Set(errors)];

  return {
    valid: uniqueErrors.length === 0,
    errors: uniqueErrors,
    warnings,
    stats,
  };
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

function axisVectorFromIndex(axisIdx: 0 | 1 | 2): [number, number, number] {
  if (axisIdx === 0) return [1, 0, 0];
  if (axisIdx === 1) return [0, 1, 0];
  return [0, 0, 1];
}

function implicitShapeFromJointSpec(spec: WeaponJointSpec): KhrImplicitShape {
  const [sx, sy, sz] = spec.colliderExtents;
  if (spec.colliderShape === "cylinder") {
    const r = Number(Math.max(0.002, sx).toFixed(4));
    const h = Number(Math.max(0.004, sy).toFixed(4));
    return { type: "cylinder", height: h, radiusTop: r, radiusBottom: r };
  }
  if (spec.colliderShape === "capsule") {
    const r = Number(Math.max(0.002, sx).toFixed(4));
    const h = Number(Math.max(0.004, sy).toFixed(4));
    return { type: "capsule", height: h, radiusTop: r, radiusBottom: r };
  }
  return {
    type: "box",
    size: [
      Number(Math.max(0.002, sx).toFixed(4)),
      Number(Math.max(0.002, sy).toFixed(4)),
      Number(Math.max(0.002, sz).toFixed(4)),
    ],
  };
}

function collectSceneGeometries(root: THREE.Object3D): Set<THREE.BufferGeometry> {
  const geos = new Set<THREE.BufferGeometry>();
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.geometry instanceof THREE.BufferGeometry) {
      geos.add(obj.geometry);
    }
  });
  return geos;
}

export interface ExportWeaponPhysicsGlbResult {
  buffer: ArrayBuffer;
  validation: GlbValidationReport;
  jointCount: number;
}

/**
 * Headless Khronos `KHR_physics_rigid_bodies` + `KHR_implicit_shapes` binary `.glb` weapon exporter.
 * Delegates KHR serialization directly to `@khr3/core`'s `exportKhrGlb`, preserving dynamic `Receiver`
 * mass + collider offset, rotating `+Z` cylinder/capsule colliders `+90°` around X so Rapier WASM
 * computes exact principal inertia natively, and disposing every original + temporary geometry once.
 */
export async function exportWeaponPhysicsGlb(
  archetypeId: WeaponArchetypeId = "pistol",
  loadoutOverrides?: Partial<ModularLoadout>,
  tuning: PhysicsTuning = DEFAULT_TUNING,
  ikOffsets?: Partial<Record<IkAnchorId, [number, number, number]>>,
  partOffsets?: PartOffsetsMap,
  customCadPart?: CustomCadPartSpec | null,
  forwardAxis: ExportForwardAxis = "+Z",
  partScales?: PartOffsetsMap,
): Promise<ExportWeaponPhysicsGlbResult> {
  ensureHeadlessFileReader();

  const loadout: ModularLoadout = {
    ...DEFAULT_LOADOUT,
    ...loadoutOverrides,
  };

  const mats = createArmoryMaterials(loadout.finish ?? "parkerized", { useTrimTextures: false });
  const rig = buildWeaponRig(archetypeId, loadout, mats, customCadPart);
  const cfg = WEAPON_ARCHETYPES[archetypeId];
  const allJoints = getAllArchetypeJoints(archetypeId, loadout);
  const recSpec = RECEIVER_COLLIDER_SPECS[archetypeId];

  // Track every original rig geometry before scaling/sanitization so none can leak or double-dispose
  const allGeosToDispose = collectSceneGeometries(rig.root);
  const tempChildNodes: Array<{ parent: THREE.Object3D; child: THREE.Object3D }> = [];
  let tempLensMats: THREE.Material[] = [];

  const isStandaloneCustom = customCadPart?.mode === "standalone";
  const coordinateConvention =
    forwardAxis === "-Z"
      ? "-Z_forward_+Y_up_+X_right_SI_meters"
      : "+Z_forward_+Y_up_+X_right_SI_meters";

  let exportedJointCount = 0;
  let siBounds: ReturnType<typeof validateWeaponSiBounds> | null = null;
  let rawGlb: ArrayBuffer;

  try {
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

    // Bake user Part Resize scales via cloneGeometryWithMatrix so negative reflections preserve outward winding
    if (partScales) {
      (Object.keys(partScales) as MovablePartId[]).forEach((partId) => {
        const sc = partScales[partId];
        const node = rig.movableParts[partId];
        if (!sc || !node) return;
        if (Math.abs(sc[0] - 1) < 1e-6 && Math.abs(sc[1] - 1) < 1e-6 && Math.abs(sc[2] - 1) < 1e-6) {
          return;
        }
        const scaleMat = new THREE.Matrix4().makeScale(sc[0], sc[1], sc[2]);
        node.traverse((child) => {
          if (child !== node) {
            child.position.set(child.position.x * sc[0], child.position.y * sc[1], child.position.z * sc[2]);
          }
          if (child instanceof THREE.Mesh && child.geometry) {
            const scaled = cloneGeometryWithMatrix(child.geometry, scaleMat);
            child.geometry = scaled;
            allGeosToDispose.add(scaled);
          }
        });
        node.scale.set(1, 1, 1);
      });
    }

    // Bake user IK anchor gizmo offsets cleanly
    if (ikOffsets) {
      (Object.keys(ikOffsets) as IkAnchorId[]).forEach((id) => {
        const pos = ikOffsets[id];
        const ikNode = rig.ikNodes[id];
        if (pos && ikNode) {
          ikNode.position.set(pos[0], pos[1], pos[2]);
        }
      });
    }

    // Use exact TRS unit quaternion (0, 1, 0, 0) for -Z forward so glTF emits clean TRS rotation (never raw matrix)
    if (forwardAxis === "-Z") {
      rig.root.quaternion.set(0, 1, 0, 0);
    }

    tempLensMats = sanitizeMaterialsForGlbExport(rig.root, { stripProceduralTextures: false });
    enforceFlatShadingOnOpaqueMaterials(rig.root);
    const sanitizedExportGeos = sanitizeExportSceneGeometries(rig.root);
    for (const g of sanitizedExportGeos) allGeosToDispose.add(g);
    rig.root.updateMatrixWorld(true);

    siBounds = isStandaloneCustom ? null : validateWeaponSiBounds(rig.root, 0.15, 1.6);

    if (isStandaloneCustom) {
      rawGlb = await exportSceneToRawGlb(rig.root, { trs: true });
    } else {
      const specMap = new Map<string, KhrExportNodeSpec>();
      const upsertSpec = (nodeName: string, patch: Omit<KhrExportNodeSpec, "nodeName">): void => {
        const existing = specMap.get(nodeName);
        if (!existing) {
          specMap.set(nodeName, { nodeName, ...patch });
          return;
        }
        specMap.set(nodeName, {
          ...existing,
          ...patch,
          extras:
            existing.extras || patch.extras
              ? { ...(existing.extras ?? {}), ...(patch.extras ?? {}) }
              : undefined,
        });
      };

      const weaponColliderBase = {
        staticFriction: 0.42,
        dynamicFriction: 0.28,
        restitution: 0.22,
        collisionSystems: ["weapon_rig"],
        notCollideWithSystems: ["weapon_rig"],
      };

      // Mount Receiver collider on a dedicated child node to preserve the exact [0, 0.01, sizeZ * 0.2] offset
      const receiverColNode = new THREE.Object3D();
      receiverColNode.name = "Receiver_Collider";
      receiverColNode.position.set(0, 0.01, Number((recSpec.size[2] * 0.2).toFixed(4)));
      rig.receiverNode.add(receiverColNode);
      tempChildNodes.push({ parent: rig.receiverNode, child: receiverColNode });

      upsertSpec("Receiver", {
        motion: {
          isKinematic: false,
          mass: recSpec.massKg,
        },
        extras: {
          weaponRole: "receiver_root",
          archetype: archetypeId,
          loadout,
          userPartOffsets: partOffsets ?? {},
          userPartScales: partScales ?? {},
          customCadSketch2D: customCadPart ?? null,
          coordinateConvention,
        },
      });
      upsertSpec("Receiver_Collider", {
        collider: {
          shape: { type: "box", size: [...recSpec.size] },
          ...weaponColliderBase,
        },
      });

      for (const j of allJoints) {
        const jNode = rig.root.getObjectByName(j.nodeName);
        if (!jNode) continue;
        const connectedNodeName = rig.root.getObjectByName(j.connectedNodeName)
          ? j.connectedNodeName
          : "Receiver";
        const shape = implicitShapeFromJointSpec(j);
        const colliderSpec = { shape, ...weaponColliderBase };
        const jointSpec: NonNullable<KhrExportNodeSpec["joint"]> = {
          connectedNodeName,
          kind: j.jointType,
          axis: axisVectorFromIndex(j.axis[0]),
          limits: [j.limits.min, j.limits.max],
          limitStiffness: Number((j.limits.stiffness * tuning.stiffnessScale).toFixed(2)),
          limitDamping: Number((j.limits.damping * tuning.dampingScale).toFixed(2)),
          enableCollision: false,
          drive: {
            type: j.drive.type,
            mode: j.drive.mode,
            axis: j.axis[0],
            positionTarget: j.drive.positionTarget,
            velocityTarget: j.drive.velocityTarget,
            stiffness: Number((j.drive.stiffness * tuning.stiffnessScale).toFixed(2)),
            damping: Number((j.drive.damping * tuning.dampingScale).toFixed(2)),
          },
        };

        if (j.colliderShape === "cylinder" || j.colliderShape === "capsule") {
          // Rotate +Y cylinder/capsule primitive +90° around X so Rapier aligns it strictly along +Z
          const colNode = new THREE.Object3D();
          colNode.name = `${j.nodeName}_Collider`;
          colNode.quaternion.set(Math.SQRT1_2, 0, 0, Math.SQRT1_2);
          jNode.add(colNode);
          tempChildNodes.push({ parent: jNode, child: colNode });

          upsertSpec(j.nodeName, {
            motion: {
              isKinematic: false,
              mass: j.massKg,
            },
            joint: jointSpec,
            extras: { weaponRole: j.semanticRole },
          });
          upsertSpec(colNode.name, { collider: colliderSpec });
        } else {
          upsertSpec(j.nodeName, {
            motion: {
              isKinematic: false,
              mass: j.massKg,
            },
            collider: colliderSpec,
            joint: jointSpec,
            extras: { weaponRole: j.semanticRole },
          });
        }
        exportedJointCount++;
      }

      for (const a of cfg.anchors) {
        if (rig.root.getObjectByName(a.id)) {
          upsertSpec(a.id, {
            extras: {
              anchorType: a.id.startsWith("IK_") ? "hand_ik_target" : "ballistic_socket",
            },
          });
        }
      }
      for (const sid of Object.keys(rig.socketNodes) as (keyof typeof rig.socketNodes)[]) {
        if (rig.root.getObjectByName(sid)) {
          upsertSpec(sid, {
            extras: {
              anchorType: "attachment_socket",
            },
          });
        }
      }

      rawGlb = await exportKhrGlb(rig.root, Array.from(specMap.values()));
    }
  } finally {
    for (const { parent, child } of tempChildNodes) {
      parent.remove(child);
    }
    rig.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.geometry instanceof THREE.BufferGeometry) {
        allGeosToDispose.add(obj.geometry);
      }
    });
    allGeosToDispose.forEach((g) => g.dispose());
    tempLensMats.forEach((m) => m.dispose());
    mats.dispose();
  }

  const patched = patchGlbJsonChunk(rawGlb, (gltf) => {
    gltf.asset = {
      ...(gltf.asset ?? {}),
      version: "2.0",
      generator: "kolmo-armory (Three.js / Headless)",
      extras: {
        coordinateConvention,
      },
    };
    if (forwardAxis === "-Z" && gltf.nodes) {
      const sceneObj = (gltf as { scene?: number; scenes?: Array<{ nodes?: number[] }> }).scenes?.[
        (gltf as { scene?: number }).scene ?? 0
      ];
      const rootNodeIdx = sceneObj?.nodes?.[0] ?? 0;
      const rootNode = gltf.nodes[rootNodeIdx];
      if (rootNode) {
        delete rootNode.matrix;
        rootNode.rotation = [0, 1, 0, 0];
      }
    }
    if (isStandaloneCustom) {
      gltf.extras = {
        ...(gltf.extras ?? {}),
        customCadSketch2D: customCadPart,
        userPartOffsets: partOffsets ?? {},
        userPartScales: partScales ?? {},
      };
    }
  });

  const validation = validateGlbBinary(patched);
  if (siBounds && !siBounds.passed) {
    validation.errors.push(siBounds.message);
    validation.valid = false;
  }
  return {
    buffer: patched,
    validation,
    jointCount: isStandaloneCustom ? 0 : exportedJointCount,
  };
}

export const buildWeaponKhrGlbBuffer = exportWeaponPhysicsGlb;

export async function exportCustomCadGlb(
  spec: CustomCadPartSpec,
  forwardAxis: ExportForwardAxis = "+Z",
): Promise<{
  filename: string;
  buffer: ArrayBuffer;
  byteSize: number;
  validation: GlbValidationReport;
}> {
  ensureHeadlessFileReader();
  const mats = createArmoryMaterials("parkerized", { useTrimTextures: false });
  const group = buildCustomCadPartGroup(spec, mats);
  const allGeosToDispose = collectSceneGeometries(group);

  let result: ArrayBuffer;
  try {
    if (forwardAxis === "-Z") {
      group.quaternion.set(0, 1, 0, 0);
    }
    enforceFlatShadingOnOpaqueMaterials(group);
    const tempGeos = sanitizeExportSceneGeometries(group);
    for (const g of tempGeos) allGeosToDispose.add(g);
    group.updateMatrixWorld(true);
    result = await exportSceneToRawGlb(group, { trs: true });
  } finally {
    allGeosToDispose.forEach((g) => g.dispose());
    mats.dispose();
  }
  const patched = patchGlbJsonChunk(result, (gltf) => {
    gltf.asset = {
      ...(gltf.asset ?? {}),
      version: "2.0",
      generator: "kolmo-armory (2D Extruder / Headless)",
    };
    gltf.extras = {
      customCadSketch2D: spec,
      coordinateConvention:
        forwardAxis === "-Z"
          ? "-Z_forward_+Y_up_+X_right_SI_meters"
          : "+Z_forward_+Y_up_+X_right_SI_meters",
    };
  });
  const validation = validateGlbBinary(patched);
  const safeName = spec.name.toLowerCase().replace(/[^a-z0-9]+/g, "_") || "custom_cad_part";
  const filename = `kolmo_armory_${safeName}.glb`;
  return { filename, buffer: patched, byteSize: patched.byteLength, validation };
}

export async function buildAmmoLodsGlbBuffer(
  archetypeId: WeaponArchetypeId,
  radialSides: number,
  ammoSpec?: AmmoCrafterSpec,
): Promise<{ buffer: ArrayBuffer; validation: GlbValidationReport }> {
  ensureHeadlessFileReader();
  const mats = createArmoryMaterials("parkerized", { useTrimTextures: false });
  const sides = ammoSpec?.radialSides ?? radialSides;
  const payload = ammoSpec?.payload ?? "service-9mm";
  const calScale = ammoSpec?.caliberScale ?? 1.0;
  const lenScale = ammoSpec?.lengthScale ?? 1.0;
  const chain = buildAmmoLodChain(archetypeId, sides, ammoSpec);
  const billboardRes = createAmmoBillboardResources(payload, { attachMap: false });

  const root = new THREE.Group();
  root.name = `AmmoPack_${payload}_${sides}gon`;

  const projMat =
    payload === "warhead-85mm"
      ? mats.warheadOlive
      : payload === "grenade-40mm"
        ? mats.smokeCanisterAmber
        : payload === "hull-12ga"
          ? mats.darkGunmetal
          : mats.copperTip;
  const caseMat =
    payload === "hull-12ga"
      ? mats.shotgunHullRed
      : payload === "warhead-85mm" || payload === "grenade-40mm"
        ? mats.darkGunmetal
        : mats.brass;

  const spacingX = Math.max(0.055, chain.maxRadiusM * 4.2);
  const halfSpan = (chain.steps.length - 1) * 0.5;
  const baseMass =
    payload === "warhead-85mm"
      ? 1.45
      : payload === "grenade-40mm"
        ? 0.23
        : payload === "hull-12ga"
          ? 0.036
          : payload === "spire-556"
            ? 0.012
            : payload === "heavy-45"
              ? 0.021
              : 0.012;
  const massKg = Number((baseMass * calScale * calScale * lenScale).toFixed(4));
  const capRadius = Number(
    (
      (payload === "warhead-85mm"
        ? 0.032
        : payload === "grenade-40mm"
          ? 0.02
          : payload === "hull-12ga"
            ? 0.01
            : payload === "heavy-45"
              ? 0.0062
              : 0.005) * calScale
    ).toFixed(4),
  );
  const capHeight = Number(Math.max(0.012, chain.totalHeightM).toFixed(4));

  const specs: KhrExportNodeSpec[] = [];

  for (let i = 0; i < chain.steps.length; i++) {
    const step = chain.steps[i]!;
    const xPos = Number(((i - halfSpan) * spacingX).toFixed(4));
    const cart = new THREE.Group();
    cart.name = `Cartridge_LOD${i}_${step.sides}gon`;
    cart.position.set(xPos, 0, 0);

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

    // Center upright +Y capsule collider at half cartridge height so Rapier computes exact CoM & inertia natively
    const colNode = new THREE.Object3D();
    colNode.name = `${cart.name}_Collider`;
    colNode.position.set(0, Number((capHeight * 0.5).toFixed(4)), 0);
    cart.add(colNode);

    specs.push(
      {
        nodeName: cart.name,
        motion: {
          isKinematic: false,
          mass: massKg,
        },
        extras: {
          weaponRole: "assembled_cartridge",
          payload,
          lodLevel: step.lodIndex,
          radialSegments: step.sides,
          isBillboard: step.isBillboard,
        },
      },
      {
        nodeName: colNode.name,
        collider: {
          shape: {
            type: "capsule",
            height: capHeight,
            radiusTop: capRadius,
            radiusBottom: capRadius,
          },
          staticFriction: 0.36,
          dynamicFriction: 0.24,
          restitution: 0.46,
          collisionSystems: ["ammo_lods"],
          collideWithSystems: ["world_static"],
        },
      },
    );

    root.add(cart);
  }

  let tempAmmoGeos: THREE.BufferGeometry[] = [];
  let buffer: ArrayBuffer;
  try {
    enforceFlatShadingOnOpaqueMaterials(root);
    tempAmmoGeos = sanitizeExportSceneGeometries(root);
    root.updateMatrixWorld(true);
    buffer = await exportKhrGlb(root, specs);
  } finally {
    tempAmmoGeos.forEach((g) => g.dispose());
    chain.dispose();
    billboardRes.dispose();
    mats.dispose();
  }

  const validation = validateGlbBinary(buffer);
  return { buffer, validation };
}

export const exportAmmoLodsGlb = buildAmmoLodsGlbBuffer;
