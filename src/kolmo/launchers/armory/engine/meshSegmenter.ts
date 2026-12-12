import * as THREE from 'three';
import type {
  ImportedPartTag,
  ImportedPartTagsMap,
  ImportedRoleId,
  UploadedSegmentationMode,
} from '../types/physicsSchema.js';
import { sanitizeAndBoxProjectGeometry } from './parts/cadKernel.js';
import { countObjectTriangles, inferImportedRoleFromName } from './proceduralGeometry.js';

export type { UploadedSegmentationMode };

export interface SegmentedImportedScene {
  root: THREE.Group;
  segments: {
    segmentId: string;
    mesh: THREE.Mesh;
    defaultTag: ImportedPartTag;
  }[];
  islandCount: number;
  wasMonolithic: boolean;
}

const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _centroid = new THREE.Vector3();

class DisjointSet {
  private parent: Int32Array;
  private rank: Uint8Array;

  constructor(n: number) {
    this.parent = new Int32Array(n);
    this.rank = new Uint8Array(n);
    for (let i = 0; i < n; i++) this.parent[i] = i;
  }

  find(x: number): number {
    let root = x;
    while (this.parent[root] !== root) {
      root = this.parent[root];
    }
    let cur = x;
    while (cur !== root) {
      const next = this.parent[cur];
      this.parent[cur] = root;
      cur = next;
    }
    return root;
  }

  union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return;
    if (this.rank[ra] < this.rank[rb]) {
      this.parent[ra] = rb;
    } else if (this.rank[ra] > this.rank[rb]) {
      this.parent[rb] = ra;
    } else {
      this.parent[rb] = ra;
      this.rank[ra]++;
    }
  }
}

function buildSubGeometryFromTriangles(
  nonIdx: THREE.BufferGeometry,
  triIndices: number[]
): THREE.BufferGeometry {
  const posAttr = nonIdx.attributes.position as THREE.BufferAttribute;
  const uvAttr = nonIdx.attributes.uv as THREE.BufferAttribute | undefined;

  const positions = new Float32Array(triIndices.length * 9);
  const uvs = uvAttr ? new Float32Array(triIndices.length * 6) : null;

  for (let i = 0; i < triIndices.length; i++) {
    const t = triIndices[i];
    const v0 = t * 3;
    const pOff = i * 9;
    for (let c = 0; c < 3; c++) {
      positions[pOff + c * 3] = posAttr.getX(v0 + c);
      positions[pOff + c * 3 + 1] = posAttr.getY(v0 + c);
      positions[pOff + c * 3 + 2] = posAttr.getZ(v0 + c);
      if (uvs && uvAttr) {
        uvs[i * 6 + c * 2] = uvAttr.getX(v0 + c);
        uvs[i * 6 + c * 2 + 1] = uvAttr.getY(v0 + c);
      }
    }
  }

  const raw = new THREE.BufferGeometry();
  raw.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  if (uvs) {
    raw.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  }
  const clean = sanitizeAndBoxProjectGeometry(raw, 8.0, 3, Boolean(uvs));
  raw.dispose();
  return clean;
}

/**
 * Splits a BufferGeometry into connected-component triangle shells via spatial vertex welding.
 * Handles multi-part AI meshes exported as a single combined BufferGeometry (Tripo / Meshy / Rodin3D).
 */
export function splitGeometryIntoConnectedIslands(
  geometry: THREE.BufferGeometry,
  minIslandTriangles = 4
): THREE.BufferGeometry[] {
  const nonIdx = geometry.index ? geometry.toNonIndexed() : geometry.clone();
  const posAttr = nonIdx.attributes.position as THREE.BufferAttribute | undefined;
  if (!posAttr || posAttr.count < 3) {
    nonIdx.dispose();
    return [];
  }

  const triCount = Math.floor(posAttr.count / 3);
  if (triCount <= 1) {
    const single = sanitizeAndBoxProjectGeometry(nonIdx, 8.0, 3, Boolean(nonIdx.attributes.uv));
    nonIdx.dispose();
    return [single];
  }

  nonIdx.computeBoundingBox();
  const bbox = nonIdx.boundingBox ?? new THREE.Box3();
  const diag = bbox.min.distanceTo(bbox.max) || 1;
  const quantScale = 1 / Math.max(1e-6, diag * 1e-4);

  const dsu = new DisjointSet(triCount);
  const vertToTri = new Map<string, number>();

  for (let t = 0; t < triCount; t++) {
    const v0 = t * 3;
    for (let c = 0; c < 3; c++) {
      const x = Math.round(posAttr.getX(v0 + c) * quantScale);
      const y = Math.round(posAttr.getY(v0 + c) * quantScale);
      const z = Math.round(posAttr.getZ(v0 + c) * quantScale);
      const key = `${x},${y},${z}`;
      const prevTri = vertToTri.get(key);
      if (prevTri !== undefined) {
        dsu.union(t, prevTri);
      } else {
        vertToTri.set(key, t);
      }
    }
  }

  const groups = new Map<number, number[]>();
  for (let t = 0; t < triCount; t++) {
    const r = dsu.find(t);
    let list = groups.get(r);
    if (!list) {
      list = [];
      groups.set(r, list);
    }
    list.push(t);
  }

  if (groups.size <= 1) {
    const single = sanitizeAndBoxProjectGeometry(nonIdx, 8.0, 3, Boolean(nonIdx.attributes.uv));
    nonIdx.dispose();
    return [single];
  }

  // Merge tiny stray sliver islands (< minIslandTriangles) into the nearest substantive island centroid
  const majorEntries: { tris: number[]; center: THREE.Vector3 }[] = [];
  const minorTris: number[][] = [];

  for (const tris of groups.values()) {
    if (tris.length >= minIslandTriangles) {
      const c = new THREE.Vector3();
      for (let i = 0; i < tris.length; i++) {
        const v0 = tris[i] * 3;
        c.x += (posAttr.getX(v0) + posAttr.getX(v0 + 1) + posAttr.getX(v0 + 2)) / 3;
        c.y += (posAttr.getY(v0) + posAttr.getY(v0 + 1) + posAttr.getY(v0 + 2)) / 3;
        c.z += (posAttr.getZ(v0) + posAttr.getZ(v0 + 1) + posAttr.getZ(v0 + 2)) / 3;
      }
      c.divideScalar(tris.length);
      majorEntries.push({ tris, center: c });
    } else {
      minorTris.push(tris);
    }
  }

  if (majorEntries.length === 0) {
    const single = sanitizeAndBoxProjectGeometry(nonIdx, 8.0, 3, Boolean(nonIdx.attributes.uv));
    nonIdx.dispose();
    return [single];
  }

  for (const small of minorTris) {
    const v0 = small[0] * 3;
    _centroid.set(
      (posAttr.getX(v0) + posAttr.getX(v0 + 1) + posAttr.getX(v0 + 2)) / 3,
      (posAttr.getY(v0) + posAttr.getY(v0 + 1) + posAttr.getY(v0 + 2)) / 3,
      (posAttr.getZ(v0) + posAttr.getZ(v0 + 1) + posAttr.getZ(v0 + 2)) / 3
    );
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let m = 0; m < majorEntries.length; m++) {
      const d = _centroid.distanceToSquared(majorEntries[m].center);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = m;
      }
    }
    majorEntries[bestIdx].tris.push(...small);
  }

  const out = majorEntries.map((entry) => buildSubGeometryFromTriangles(nonIdx, entry.tris));
  nonIdx.dispose();
  return out;
}

interface AnatomicalZoneSpec {
  role: ImportedRoleId;
  partName: string;
}

const ZONE_ORDER: AnatomicalZoneSpec[] = [
  { role: 'receiver_body', partName: 'Receiver' },
  { role: 'slide_bolt', partName: 'Slide_Blowback' },
  { role: 'barrel', partName: 'Barrel_Front' },
  { role: 'top_rail', partName: 'Mount_TopOptic' },
  { role: 'trigger', partName: 'Trigger_Revolute' },
  { role: 'grip', partName: 'Standard_GripAssembly' },
  { role: 'magazine', partName: 'Magazine_Well' },
];

/**
 * Partitions a fused watertight single-shell AI mesh (Meshy / Rodin3D / Tripo fused mode)
 * into clean mechanical CAD sub-parts along normalized launcher/prop anatomical planes.
 */
export function partitionFusedGeometryAnatomically(
  worldGeometry: THREE.BufferGeometry
): { geo: THREE.BufferGeometry; role: ImportedRoleId; partName: string }[] {
  const nonIdx = worldGeometry.index ? worldGeometry.toNonIndexed() : worldGeometry.clone();
  const posAttr = nonIdx.attributes.position as THREE.BufferAttribute | undefined;
  if (!posAttr || posAttr.count < 12) {
    nonIdx.dispose();
    return [];
  }

  nonIdx.computeBoundingBox();
  const box = nonIdx.boundingBox!;
  const size = new THREE.Vector3();
  box.getSize(size);

  // Determine dominant length axis (usually Z, or X if model arrived sideways)
  const forwardAxis: 'z' | 'x' = size.z >= size.x ? 'z' : 'x';
  const fMin = forwardAxis === 'z' ? box.min.z : box.min.x;
  const fSpan = Math.max(1e-5, forwardAxis === 'z' ? size.z : size.x);
  const yMin = box.min.y;
  const ySpan = Math.max(1e-5, size.y);
  const latCenter = forwardAxis === 'z' ? (box.min.x + box.max.x) * 0.5 : (box.min.z + box.max.z) * 0.5;
  const latHalf = Math.max(1e-5, (forwardAxis === 'z' ? size.x : size.z) * 0.5);

  const buckets = new Map<ImportedRoleId, number[]>();
  for (const z of ZONE_ORDER) buckets.set(z.role, []);

  const triCount = Math.floor(posAttr.count / 3);
  for (let t = 0; t < triCount; t++) {
    const v0 = t * 3;
    _vA.fromBufferAttribute(posAttr, v0);
    _vB.fromBufferAttribute(posAttr, v0 + 1);
    _vC.fromBufferAttribute(posAttr, v0 + 2);

    const cx = (_vA.x + _vB.x + _vC.x) / 3;
    const cy = (_vA.y + _vB.y + _vC.y) / 3;
    const cz = (_vA.z + _vB.z + _vC.z) / 3;

    const uForward = ((forwardAxis === 'z' ? cz : cx) - fMin) / fSpan; // 0 (rear) -> 1 (front)
    const uUp = (cy - yMin) / ySpan; // 0 (bottom) -> 1 (top)
    const uLat = Math.abs((forwardAxis === 'z' ? cx : cz) - latCenter) / latHalf;

    let assigned: ImportedRoleId = 'receiver_body';
    if (uUp >= 0.84 && uForward >= 0.22 && uForward <= 0.78) {
      assigned = 'top_rail';
    } else if (uForward >= 0.76 && uUp >= 0.42) {
      assigned = 'barrel';
    } else if (uUp >= 0.64 && uForward >= 0.14 && uForward < 0.76) {
      assigned = 'slide_bolt';
    } else if (uUp < 0.46 && uForward >= 0.34 && uForward <= 0.54 && uLat <= 0.55) {
      assigned = 'trigger';
    } else if (uUp < 0.44 && uForward > 0.50 && uForward < 0.78) {
      assigned = 'magazine';
    } else if (uUp < 0.44 && uForward <= 0.42) {
      assigned = 'grip';
    } else {
      assigned = 'receiver_body';
    }

    buckets.get(assigned)!.push(t);
  }

  // Fold tiny buckets (< 4 triangles) into receiver_body so every part is clean & substantial
  const recBucket = buckets.get('receiver_body')!;
  for (const z of ZONE_ORDER) {
    if (z.role === 'receiver_body') continue;
    const list = buckets.get(z.role)!;
    if (list.length > 0 && list.length < 4) {
      recBucket.push(...list);
      list.length = 0;
    }
  }

  const results: { geo: THREE.BufferGeometry; role: ImportedRoleId; partName: string }[] = [];
  for (const z of ZONE_ORDER) {
    const list = buckets.get(z.role)!;
    if (list.length === 0) continue;
    results.push({
      geo: buildSubGeometryFromTriangles(nonIdx, list),
      role: z.role,
      partName: z.partName,
    });
  }

  nonIdx.dispose();
  return results;
}

/**
 * Infers semantic KHR weapon/prop role from both node name and normalized spatial bounding box
 * relative to the overall model bounds (handles unnamed `mesh_0` / `tripo_part_N` AI exports).
 */
export function inferSpatialImportedRole(
  name: string,
  partBox: THREE.Box3,
  overallBox: THREE.Box3,
  isLargestPart: boolean
): ImportedRoleId {
  const byName = inferImportedRoleFromName(name);
  if (byName !== 'untagged') return byName;
  if (isLargestPart) return 'receiver_body';

  const totalSize = new THREE.Vector3();
  overallBox.getSize(totalSize);
  const partCenter = new THREE.Vector3();
  partBox.getCenter(partCenter);
  const partSize = new THREE.Vector3();
  partBox.getSize(partSize);

  const fSpan = Math.max(1e-5, totalSize.z >= totalSize.x ? totalSize.z : totalSize.x);
  const fMin = totalSize.z >= totalSize.x ? overallBox.min.z : overallBox.min.x;
  const fCoord = totalSize.z >= totalSize.x ? partCenter.z : partCenter.x;

  const uForward = (fCoord - fMin) / fSpan;
  const uUp = (partCenter.y - overallBox.min.y) / Math.max(1e-5, totalSize.y);
  const volRatio =
    (partSize.x * partSize.y * partSize.z) /
    Math.max(1e-9, totalSize.x * totalSize.y * totalSize.z);

  if (uUp > 0.82 && volRatio < 0.18) return 'top_rail';
  if (uForward > 0.78 && uUp > 0.45) return 'muzzle';
  if (uUp > 0.62 && uForward > 0.18 && uForward < 0.78) return 'slide_bolt';
  if (uUp < 0.45 && volRatio < 0.04 && uForward > 0.3 && uForward < 0.62) return 'trigger';
  if (uUp < 0.38 && uForward >= 0.44 && uForward < 0.78) return 'magazine';
  if (uUp < 0.38 && uForward < 0.44) return 'grip';
  if (uForward > 0.62 && uUp >= 0.38 && uUp <= 0.62) return 'pump_forend';
  return 'barrel';
}

const ROLE_PBR_FINISHES: Partial<
  Record<ImportedRoleId, { color: number; roughness: number; metalness: number }>
> = {
  receiver_body: { color: 0x3b434e, roughness: 0.44, metalness: 0.68 },
  slide_bolt: { color: 0x5c6776, roughness: 0.28, metalness: 0.8 },
  barrel: { color: 0x262b33, roughness: 0.35, metalness: 0.74 },
  top_rail: { color: 0x707b8a, roughness: 0.3, metalness: 0.82 },
  bottom_rail: { color: 0x707b8a, roughness: 0.3, metalness: 0.82 },
  grip: { color: 0x20242b, roughness: 0.8, metalness: 0.06 },
  magazine: { color: 0x2d333c, roughness: 0.48, metalness: 0.56 },
  trigger: { color: 0xc99732, roughness: 0.28, metalness: 0.88 },
  pump_forend: { color: 0x6f4224, roughness: 0.46, metalness: 0.05 },
};

function forceFlatShadedStandardMaterial(
  mat: THREE.Material | THREE.Material[],
  roleTint?: ImportedRoleId
): THREE.Material {
  const src = Array.isArray(mat) ? mat[0] : mat;
  const preset = roleTint ? ROLE_PBR_FINISHES[roleTint] : undefined;
  if (src instanceof THREE.MeshStandardMaterial) {
    const cloned = src.clone();
    cloned.flatShading = true;
    if (preset && !cloned.map) {
      cloned.color.setHex(preset.color);
      cloned.roughness = preset.roughness;
      cloned.metalness = preset.metalness;
    }
    cloned.needsUpdate = true;
    return cloned;
  }
  return new THREE.MeshStandardMaterial({
    color: preset?.color ?? 0x64707d,
    roughness: preset?.roughness ?? 0.42,
    metalness: preset?.metalness ?? 0.65,
    flatShading: true,
  });
}

/**
 * Normalizes an uploaded Three.js scene into crisp flat-shaded CAD meshes and segments parts
 * according to `mode`:
 * - `'original'`: preserves incoming mesh nodes (with flat-shaded sanitized normals)
 * - `'islands'`: splits disconnected triangle shells inside single-mesh AI exports into separate parts
 * - `'anatomical'`: partitions fused single-shell AI meshes (Meshy / Rodin3D / Tripo) into mechanical parts
 */
export function buildSegmentedUploadedScene(
  sourceScene: THREE.Object3D,
  mode: UploadedSegmentationMode = 'islands'
): SegmentedImportedScene {
  sourceScene.updateMatrixWorld(true);
  const rawMeshes: { mesh: THREE.Mesh; worldGeo: THREE.BufferGeometry; name: string }[] = [];

  sourceScene.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
    const g = obj.geometry.clone();
    g.applyMatrix4(obj.matrixWorld);
    const name =
      obj.name?.trim() ||
      (obj.parent && obj.parent !== sourceScene && obj.parent.name?.trim()
        ? obj.parent.name.trim()
        : '') ||
      `part_${rawMeshes.length}`;
    rawMeshes.push({ mesh: obj, worldGeo: g, name });
  });

  const outRoot = new THREE.Group();
  outRoot.name = 'ImportedRigRoot';

  const builtEntries: { mesh: THREE.Mesh; presetRole?: ImportedRoleId }[] = [];
  let islandCount = 0;
  const wasMonolithic = rawMeshes.length === 1;

  if (mode === 'original') {
    for (const item of rawMeshes) {
      const cleanGeo = sanitizeAndBoxProjectGeometry(
        item.worldGeo,
        8.0,
        3,
        Boolean(item.worldGeo.attributes.uv)
      );
      item.worldGeo.dispose();
      const m = new THREE.Mesh(cleanGeo, forceFlatShadedStandardMaterial(item.mesh.material));
      m.name = item.name;
      m.castShadow = true;
      m.receiveShadow = true;
      outRoot.add(m);
      builtEntries.push({ mesh: m });
      islandCount++;
    }
  } else if (mode === 'islands') {
    for (const item of rawMeshes) {
      const islands = splitGeometryIntoConnectedIslands(item.worldGeo);
      item.worldGeo.dispose();
      islandCount += islands.length;
      islands.forEach((islGeo, idx) => {
        const suffix = islands.length > 1 ? `_island_${idx + 1}` : '';
        const m = new THREE.Mesh(islGeo, forceFlatShadedStandardMaterial(item.mesh.material));
        m.name = `${item.name}${suffix}`;
        m.castShadow = true;
        m.receiveShadow = true;
        outRoot.add(m);
        builtEntries.push({ mesh: m });
      });
    }
  } else {
    // 'anatomical': split islands first; if still only 1 shell, run anatomical CAD partitioning!
    const islandItems: { geo: THREE.BufferGeometry; mat: THREE.Material | THREE.Material[]; name: string }[] = [];
    for (const item of rawMeshes) {
      const islands = splitGeometryIntoConnectedIslands(item.worldGeo);
      item.worldGeo.dispose();
      islands.forEach((islGeo, idx) => {
        islandItems.push({
          geo: islGeo,
          mat: item.mesh.material,
          name: islands.length > 1 ? `${item.name}_island_${idx + 1}` : item.name,
        });
      });
    }
    islandCount = islandItems.length;

    if (islandItems.length === 1) {
      const single = islandItems[0];
      const zones = partitionFusedGeometryAnatomically(single.geo);
      single.geo.dispose();
      for (const z of zones) {
        const m = new THREE.Mesh(z.geo, forceFlatShadedStandardMaterial(single.mat, z.role));
        m.name = z.partName;
        m.castShadow = true;
        m.receiveShadow = true;
        outRoot.add(m);
        builtEntries.push({ mesh: m, presetRole: z.role });
      }
    } else {
      for (const isl of islandItems) {
        const m = new THREE.Mesh(isl.geo, forceFlatShadedStandardMaterial(isl.mat));
        m.name = isl.name;
        m.castShadow = true;
        m.receiveShadow = true;
        outRoot.add(m);
        builtEntries.push({ mesh: m });
      }
    }
  }

  // Recenter local mesh origins to each part's bounding-box center so KHR joint pivots & BVH explode cleanly!
  outRoot.updateMatrixWorld(true);
  const overallBox = new THREE.Box3().setFromObject(outRoot);
  const partBoxes = builtEntries.map((e) => new THREE.Box3().setFromObject(e.mesh));

  let largestIdx = 0;
  let largestVol = -1;
  const tmpSize = new THREE.Vector3();
  partBoxes.forEach((b, idx) => {
    b.getSize(tmpSize);
    const vol = tmpSize.x * tmpSize.y * tmpSize.z;
    if (vol > largestVol) {
      largestVol = vol;
      largestIdx = idx;
    }
  });

  const segments: SegmentedImportedScene['segments'] = [];
  const centerVec = new THREE.Vector3();

  builtEntries.forEach((entry, idx) => {
    const pBox = partBoxes[idx];
    pBox.getCenter(centerVec);
    pBox.getSize(tmpSize);

    entry.mesh.geometry.translate(-centerVec.x, -centerVec.y, -centerVec.z);
    entry.mesh.geometry.computeBoundingBox();
    entry.mesh.geometry.computeBoundingSphere();
    entry.mesh.position.copy(centerVec);

    const segmentId = `seg_${idx}`;
    const originalName = entry.mesh.name || `part_${idx}`;
    const role =
      entry.presetRole ??
      inferSpatialImportedRole(originalName, pBox, overallBox, idx === largestIdx);
    const triCount = countObjectTriangles(entry.mesh);

    segments.push({
      segmentId,
      mesh: entry.mesh,
      defaultTag: {
        segmentId,
        originalName,
        customName: originalName,
        role,
        triCount,
        bboxSizeM: [
          Number(Math.max(0.002, tmpSize.x).toFixed(4)),
          Number(Math.max(0.002, tmpSize.y).toFixed(4)),
          Number(Math.max(0.002, tmpSize.z).toFixed(4)),
        ],
      },
    });
  });

  return {
    root: outRoot,
    segments,
    islandCount,
    wasMonolithic,
  };
}

/**
 * Auto-assigns canonical KHR node names and mechanical roles across all current segments.
 */
export function buildAutoRiggedTags(
  segments: SegmentedImportedScene['segments']
): ImportedPartTagsMap {
  const next: ImportedPartTagsMap = {};
  const roleCounts = new Map<ImportedRoleId, number>();

  for (const seg of segments) {
    const role = seg.defaultTag.role === 'untagged' ? 'static_part' : seg.defaultTag.role;
    const prev = roleCounts.get(role) ?? 0;
    roleCounts.set(role, prev + 1);
    const suffix = prev > 0 ? `_${prev + 1}` : '';
    const baseCanonical =
      role === 'receiver_body'
        ? 'Receiver'
        : role === 'slide_bolt'
          ? 'Slide_Blowback'
          : role === 'pump_forend'
            ? 'Pump_Action'
            : role === 'trigger'
              ? 'Trigger_Revolute'
              : role === 'magazine'
                ? 'Magazine_Well'
                : role === 'hinged_door'
                  ? 'Door_Hinged'
                  : role === 'top_rail'
                    ? 'Mount_TopOptic'
                    : role === 'bottom_rail'
                      ? 'Mount_BottomRail'
                      : role === 'muzzle'
                        ? 'Mount_Muzzle'
                        : role === 'grip'
                          ? 'Standard_GripAssembly'
                          : 'Part_Static';
    next[seg.segmentId] = {
      ...seg.defaultTag,
      role,
      customName: `${baseCanonical}${suffix}`,
    };
  }
  return next;
}
