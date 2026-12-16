import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { acceleratedRaycast, disposeBoundsTree, MeshBVH } from 'three-mesh-bvh';
import {
  ARCHETYPE_SPECS, DEFAULT_LOADOUT, PAINT_ROLE_OPTIONS,
  type PaintPartEntry, type VehicleArchetypeId, type VehicleSemanticRole,
} from './vehicleSpecs';
import { countObjectRawTris, extractAndDecimateMeshes } from './meshDecimator';
import { disposeMaterialResources } from './massInertia';
import { buildProceduralVehicle } from './vehicleBuilder';

let _sharedDraco: DRACOLoader | null = null;

function createGarageGltfLoader(): GLTFLoader {
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  if (typeof window !== 'undefined' && typeof Worker !== 'undefined') {
    if (!_sharedDraco) {
      _sharedDraco = new DRACOLoader();
      _sharedDraco.setDecoderPath('/draco/');
    }
    loader.setDRACOLoader(_sharedDraco);
  }
  return loader;
}

export type PaintDisplayMode = 'segments' | 'original';

export interface PaintableMeshSession {
  sourceName: string;
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
  material: THREE.MeshStandardMaterial;
  sourceMaterials: THREE.Material[];
  displayMode: PaintDisplayMode;
  bvh?: MeshBVH;
  triCount: number;
  rawTriCount?: number;
  triPartIds: Int32Array;
  triMatIds: Int32Array;
  triCentroids: Float32Array;
  triNormals: Float32Array;
  smoothNormals: Float32Array;
  parts: Map<number, PaintPartEntry>;
  nextPartId: number;
  undoStack: Int32Array[];
  redoStack: Int32Array[];
  boundsSizeM: [number, number, number];
  dispose: () => void;
}

const DISTINCT_HUE_BASE = [205, 12, 138, 46, 282, 175, 336, 88, 240, 26, 158, 306];

export function pickDistinctPartColor(existingHexes: Iterable<string>, seedIndex = 0): string {
  const usedHues: number[] = [];
  const tmp = new THREE.Color();
  const hsl = { h: 0, s: 0, l: 0 };
  for (const hex of existingHexes) {
    tmp.set(hex).getHSL(hsl);
    if (hsl.s > 0.15) usedHues.push(hsl.h * 360);
  }
  let bestHue = DISTINCT_HUE_BASE[seedIndex % DISTINCT_HUE_BASE.length];
  let bestMinDist = -1;
  for (let i = 0; i < 24; i++) {
    const h = (i * 137.508 + seedIndex * 29) % 360;
    let minDist = 360;
    for (const uh of usedHues) {
      const d = Math.abs(h - uh);
      minDist = Math.min(minDist, d, 360 - d);
    }
    if (minDist > bestMinDist) {
      bestMinDist = minDist;
      bestHue = h;
    }
  }
  tmp.setHSL(bestHue / 360, 0.78, 0.52);
  return `#${tmp.getHexString()}`;
}

export function pushPaintUndo(session: PaintableMeshSession): void {
  session.undoStack.push(new Int32Array(session.triPartIds));
  if (session.undoStack.length > 40) session.undoStack.shift();
  session.redoStack.length = 0;
}

export function undoPaint(session: PaintableMeshSession): boolean {
  const prev = session.undoStack.pop();
  if (!prev || prev.length !== session.triPartIds.length) return false;
  session.redoStack.push(new Int32Array(session.triPartIds));
  session.triPartIds.set(prev);
  recountPartTris(session);
  syncPaintColors(session);
  return true;
}

export function redoPaint(session: PaintableMeshSession): boolean {
  const next = session.redoStack.pop();
  if (!next || next.length !== session.triPartIds.length) return false;
  session.undoStack.push(new Int32Array(session.triPartIds));
  session.triPartIds.set(next);
  recountPartTris(session);
  syncPaintColors(session);
  return true;
}

/** Single-triangle paint by faceIndex — zero vertex-radius bleed. */
export function paintExactFace(session: PaintableMeshSession, faceIndex: number, targetPartId: number): number {
  if (faceIndex < 0 || faceIndex >= session.triCount) return 0;
  const oldId = session.triPartIds[faceIndex];
  if (oldId === targetPartId) return 0;
  const curPart = session.parts.get(oldId);
  if (curPart && (!curPart.visible || curPart.locked)) return 0;
  const targetPart = session.parts.get(targetPartId);
  if (!targetPart || targetPart.locked) return 0;

  session.triPartIds[faceIndex] = targetPartId;
  if (curPart) curPart.triCount = Math.max(0, curPart.triCount - 1);
  targetPart.triCount++;
  syncPaintColors(session, [faceIndex, faceIndex]);
  return 1;
}

const _triClosest = new THREE.Vector3();
const _triObj = new THREE.Triangle();

export function paintBrushStroke(
  session: PaintableMeshSession,
  hitPointLocal: THREE.Vector3,
  hitNormalLocal: THREE.Vector3 | null,
  targetPartId: number,
  brushRadiusM: number,
  respectCrease = true,
  hitFaceIndex = -1
): number {
  const r2 = brushRadiusM * brushRadiusM;
  const pos = session.geometry.attributes.position.array as Float32Array;
  const n = session.triNormals, ids = session.triPartIds;
  const targetPart = session.parts.get(targetPartId);
  if (!targetPart || targetPart.locked) return 0;
  let changed = 0, minTri = session.triCount, maxTri = -1;

  const paintOne = (t: number, force = false) => {
    const oldId = ids[t];
    if (oldId === targetPartId) return;
    const curPart = session.parts.get(oldId);
    if (curPart && (!curPart.visible || curPart.locked)) return;
    if (!force) {
      const b = t * 9;
      _triObj.a.set(pos[b], pos[b + 1], pos[b + 2]);
      _triObj.b.set(pos[b + 3], pos[b + 4], pos[b + 5]);
      _triObj.c.set(pos[b + 6], pos[b + 7], pos[b + 8]);
      _triObj.closestPointToPoint(hitPointLocal, _triClosest);
      if (_triClosest.distanceToSquared(hitPointLocal) > r2) return;
      if (respectCrease && hitNormalLocal) {
        if (n[t * 3] * hitNormalLocal.x + n[t * 3 + 1] * hitNormalLocal.y + n[t * 3 + 2] * hitNormalLocal.z < 0.35) return;
      }
    }
    ids[t] = targetPartId;
    if (curPart) curPart.triCount = Math.max(0, curPart.triCount - 1);
    targetPart.triCount++;
    if (t < minTri) minTri = t;
    if (t > maxTri) maxTri = t;
    changed++;
  };

  if (hitFaceIndex >= 0 && hitFaceIndex < session.triCount) paintOne(hitFaceIndex, true);

  if (session.bvh) {
    const brushSphere = new THREE.Sphere(hitPointLocal, brushRadiusM);
    session.bvh.shapecast({
      intersectsBounds: (box) => brushSphere.intersectsBox(box),
      intersectsTriangle: (_tri, t) => { paintOne(t, false); return false; },
    });
  } else {
    for (let t = 0; t < session.triCount; t++) paintOne(t, false);
  }

  if (changed > 0) syncPaintColors(session, [minTri, maxTri]);
  return changed;
}

interface CornerAdjacency {
  forEachNeighbor: (tri: number, fn: (nb: number) => void) => void;
}

function buildCornerAdjacency(
  pos: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
  nTris: number,
  includeTri?: (t: number) => boolean
): CornerAdjacency {
  let activeTris = nTris;
  if (includeTri) {
    activeTris = 0;
    for (let t = 0; t < nTris; t++) if (includeTri(t)) activeTris++;
  }
  const cornerCap = Math.max(3, activeTris * 3);
  let tableSize = 64;
  while (tableSize < cornerCap * 2 && tableSize < 0x20000000) tableSize <<= 1;
  const mask = tableSize - 1;
  const head = new Int32Array(tableSize).fill(-1);
  const cornerTri = new Int32Array(cornerCap), cornerNext = new Int32Array(cornerCap);
  const cornerQx = new Int32Array(cornerCap), cornerQy = new Int32Array(cornerCap), cornerQz = new Int32Array(cornerCap);
  const triBase = includeTri ? new Int32Array(nTris).fill(-1) : null;

  let ci = 0;
  for (let t = 0; t < nTris; t++) {
    if (includeTri && !includeTri(t)) continue;
    if (triBase) triBase[t] = ci;
    const b = t * 3;
    for (let k = 0; k < 3; k++) {
      const qx = Math.round(pos.getX(b + k) * 4000);
      const qy = Math.round(pos.getY(b + k) * 4000);
      const qz = Math.round(pos.getZ(b + k) * 4000);
      const h = (Math.imul(qx, 73856093) ^ Math.imul(qy, 19349663) ^ Math.imul(qz, 83492791)) & mask;
      cornerTri[ci] = t; cornerQx[ci] = qx; cornerQy[ci] = qy; cornerQz[ci] = qz;
      cornerNext[ci] = head[h]; head[h] = ci++;
    }
  }

  return {
    forEachNeighbor(tri: number, fn: (nb: number) => void) {
      const c0 = triBase ? triBase[tri] : tri * 3;
      if (c0 < 0) return;
      for (let k = 0; k < 3; k++) {
        const idx = c0 + k, qx = cornerQx[idx], qy = cornerQy[idx], qz = cornerQz[idx];
        const h = (Math.imul(qx, 73856093) ^ Math.imul(qy, 19349663) ^ Math.imul(qz, 83492791)) & mask;
        for (let node = head[h]; node !== -1; node = cornerNext[node]) {
          if (cornerQx[node] === qx && cornerQy[node] === qy && cornerQz[node] === qz) fn(cornerTri[node]);
        }
      }
    },
  };
}

export function floodFillPart(session: PaintableMeshSession, faceIndex: number, targetPartId: number): number {
  if (faceIndex < 0 || faceIndex >= session.triCount) return 0;
  const ids = session.triPartIds, srcId = ids[faceIndex];
  if (srcId === targetPartId) return 0;
  const srcPart = session.parts.get(srcId), dstPart = session.parts.get(targetPartId);
  if ((srcPart && (!srcPart.visible || srcPart.locked)) || !dstPart || dstPart.locked) return 0;

  const adj = buildCornerAdjacency(session.geometry.attributes.position, session.triCount, (t) => ids[t] === srcId);
  const queue = new Int32Array(session.triCount);
  let qHead = 0, qTail = 0, changed = 1, minTri = faceIndex, maxTri = faceIndex;
  ids[faceIndex] = targetPartId;
  queue[qTail++] = faceIndex;

  while (qHead < qTail) {
    adj.forEachNeighbor(queue[qHead++], (nb) => {
      if (ids[nb] === srcId) {
        ids[nb] = targetPartId;
        if (nb < minTri) minTri = nb;
        if (nb > maxTri) maxTri = nb;
        changed++;
        queue[qTail++] = nb;
      }
    });
  }

  if (srcPart) srcPart.triCount = Math.max(0, srcPart.triCount - changed);
  dstPart.triCount += changed;
  syncPaintColors(session, [minTri, maxTri]);
  return changed;
}

export function findChassisPartId(session: PaintableMeshSession): number {
  for (const p of session.parts.values()) {
    if (p.role === 'chassis' && p.visible && !p.locked) return p.id;
  }
  let bestId = session.parts.keys().next().value ?? 1;
  let bestTris = -1;
  for (const p of session.parts.values()) {
    if (p.visible && !p.locked && p.role !== 'wheel' && p.triCount > bestTris) {
      bestTris = p.triCount;
      bestId = p.id;
    }
  }
  return bestId;
}

/** Floods across a vertex-welded 3D connected mesh island starting at `faceIndex`. */
export function paintTopologicalIsland(session: PaintableMeshSession, faceIndex: number, targetPartId: number): number {
  if (faceIndex < 0 || faceIndex >= session.triCount) return 0;
  const dstPart = session.parts.get(targetPartId);
  if (!dstPart || dstPart.locked) return 0;
  const startPart = session.parts.get(session.triPartIds[faceIndex]);
  if (startPart && (!startPart.visible || startPart.locked)) return 0;

  const nTris = session.triCount;
  const adj = buildCornerAdjacency(session.geometry.attributes.position, nTris);
  const visited = new Uint8Array(nTris);
  const queue = new Int32Array(nTris);
  let qHead = 0, qTail = 0, changed = 0, minTri = faceIndex, maxTri = faceIndex;
  visited[faceIndex] = 1;
  queue[qTail++] = faceIndex;

  while (qHead < qTail) {
    const cur = queue[qHead++];
    const oldId = session.triPartIds[cur];
    const oldPart = session.parts.get(oldId);
    if ((!oldPart || (oldPart.visible && !oldPart.locked)) && oldId !== targetPartId) {
      session.triPartIds[cur] = targetPartId;
      if (cur < minTri) minTri = cur;
      if (cur > maxTri) maxTri = cur;
      changed++;
    }
    adj.forEachNeighbor(cur, (nb) => {
      if (!visited[nb]) {
        visited[nb] = 1;
        queue[qTail++] = nb;
      }
    });
  }

  if (changed > 0) {
    recountPartTris(session);
    syncPaintColors(session, [minTri, maxTri]);
  }
  return changed;
}

/** Detects disconnected 3D wheel islands (4-wheel, 6-wheel, or axle-bridged pairs) with zero fender bleed. */
export function autoDetectWheelIslands(session: PaintableMeshSession, recordUndo = false): number {
  const nTris = session.triCount;
  if (nTris < 12) return 0;
  const [W, H, L] = session.boundsSizeM;
  if (W < 0.05 || H < 0.05 || L < 0.05) return 0;

  const pArr = session.geometry.attributes.position.array as Float32Array;
  const adj = buildCornerAdjacency(session.geometry.attributes.position, nTris);
  const visited = new Uint8Array(nTris);
  const queue = new Int32Array(nTris);
  const candidates: { tris: number[]; cx: number; cz: number }[] = [];
  let islandCount = 0;

  for (let seed = 0; seed < nTris; seed++) {
    if (visited[seed]) continue;
    const seedPart = session.parts.get(session.triPartIds[seed]);
    if (seedPart && (!seedPart.visible || seedPart.locked)) continue;

    islandCount++;
    let qHead = 0, qTail = 0;
    visited[seed] = 1;
    queue[qTail++] = seed;

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

    while (qHead < qTail) {
      const cur = queue[qHead++];
      const b = cur * 9;
      for (let k = 0; k < 9; k += 3) {
        const vx = pArr[b + k], vy = pArr[b + k + 1], vz = pArr[b + k + 2];
        if (vx < minX) minX = vx; if (vx > maxX) maxX = vx;
        if (vy < minY) minY = vy; if (vy > maxY) maxY = vy;
        if (vz < minZ) minZ = vz; if (vz > maxZ) maxZ = vz;
      }
      adj.forEachNeighbor(cur, (nb) => {
        if (!visited[nb]) {
          visited[nb] = 1;
          queue[qTail++] = nb;
        }
      });
    }

    if (qTail >= nTris * 0.42 || qTail < 6) continue;
    const sx = maxX - minX, sy = maxY - minY, sz = maxZ - minZ;
    const aspect = sy / Math.max(1e-4, sz);
    if (minY > H * 0.24 || maxY > H * 0.72) continue;
    if (sy < H * 0.12 || sz < L * 0.05 || sz > L * 0.38 || aspect < 0.5 || aspect > 1.9) continue;

    const midX = (minX + maxX) * 0.5, midZ = (minZ + maxZ) * 0.5;
    if (sx <= W * 0.45 && Math.abs(midX) >= W * 0.18) {
      const tris: number[] = [];
      for (let i = 0; i < qTail; i++) tris.push(queue[i]);
      candidates.push({ tris, cx: midX, cz: midZ });
    } else if (maxX >= W * 0.28 && minX <= -W * 0.28) {
      const leftTris: number[] = [], rightTris: number[] = [];
      for (let i = 0; i < qTail; i++) {
        const t = queue[i], tx = session.triCentroids[t * 3];
        if (tx >= W * 0.18) leftTris.push(t);
        else if (tx <= -W * 0.18) rightTris.push(t);
      }
      if (leftTris.length >= 4) candidates.push({ tris: leftTris, cx: maxX * 0.7, cz: midZ });
      if (rightTris.length >= 4) candidates.push({ tris: rightTris, cx: minX * 0.7, cz: midZ });
    }
  }

  if (islandCount <= 1 || candidates.length < 2) return 0;
  if (recordUndo) pushPaintUndo(session);

  const sorted = [...candidates].sort((a, b) => b.cz - a.cz);
  const axles: typeof candidates[] = [];
  for (const c of sorted) {
    const prev = axles[axles.length - 1];
    if (prev && Math.abs(prev[0].cz - c.cz) <= L * 0.12) prev.push(c);
    else axles.push([c]);
  }

  const wheelPalette = ['#14b8a6', '#06b6d4', '#10b981', '#22c55e', '#2dd4bf', '#34d399'];
  let wheelIdx = 0;
  for (let a = 0; a < axles.length; a++) {
    for (const c of axles[a]) {
      const side = c.cx >= 0 ? 'l' : 'r';
      const wName = axles.length <= 2 ? `wheel_${a === 0 ? 'f' : 'r'}${side}` : `wheel_a${a}_${side}`;
      let pid = -1;
      for (const p of session.parts.values()) {
        if (p.name === wName) { pid = p.id; p.role = 'wheel'; p.visible = true; break; }
      }
      if (pid < 0) {
        pid = session.nextPartId++;
        session.parts.set(pid, {
          id: pid, name: wName, role: 'wheel', colorHex: wheelPalette[wheelIdx % wheelPalette.length],
          visible: true, locked: false, triCount: 0,
        });
      }
      for (const t of c.tris) session.triPartIds[t] = pid;
      wheelIdx++;
    }
  }

  recountPartTris(session);
  if (!Array.from(session.parts.values()).some((p) => p.role === 'chassis' && p.triCount > 0)) {
    const bodyPart = session.parts.get(findChassisPartId(session));
    if (bodyPart && bodyPart.triCount > 0) {
      bodyPart.role = 'chassis';
      bodyPart.name = 'chassis';
      bodyPart.colorHex = '#3f3f46';
    }
  }
  syncPaintColors(session);
  return wheelIdx;
}

export function isolatePaintPart(session: PaintableMeshSession, partId: number): void {
  const allParts = Array.from(session.parts.values());
  const alreadyIsolated = allParts.every((p) => (p.id === partId ? p.visible : !p.visible));
  for (const p of allParts) p.visible = alreadyIsolated ? true : p.id === partId;
  syncPaintColors(session);
}

export function mergePaintParts(session: PaintableMeshSession, partIdsToMerge: number[], intoPartId: number): void {
  if (partIdsToMerge.length < 2) return;
  pushPaintUndo(session);
  const set = new Set(partIdsToMerge);
  for (let t = 0; t < session.triCount; t++) {
    if (set.has(session.triPartIds[t])) session.triPartIds[t] = intoPartId;
  }
  for (const id of partIdsToMerge) if (id !== intoPartId) session.parts.delete(id);
  recountPartTris(session);
  syncPaintColors(session);
}

export function recountPartTris(session: PaintableMeshSession): void {
  for (const p of session.parts.values()) p.triCount = 0;
  for (let t = 0; t < session.triCount; t++) {
    const p = session.parts.get(session.triPartIds[t]);
    if (p) p.triCount++;
  }
}

export function syncPaintColors(session: PaintableMeshSession, triRange?: [number, number]): void {
  if (session.triCount === 0) return;
  const colorAttr = session.geometry.attributes.color as THREE.BufferAttribute;
  const arr = colorAttr.array as Float32Array;
  const tmpColor = new THREE.Color();
  const rgbCache = new Map<number, [number, number, number]>();

  for (const [id, part] of session.parts) {
    tmpColor.set(part.colorHex);
    rgbCache.set(id, part.visible ? [tmpColor.r, tmpColor.g, tmpColor.b] : [0.06, 0.06, 0.07]);
  }

  const startTri = triRange ? Math.max(0, triRange[0]) : 0;
  const endTri = triRange ? Math.min(session.triCount - 1, triRange[1]) : session.triCount - 1;
  for (let t = startTri; t <= endTri; t++) {
    const rgb = rgbCache.get(session.triPartIds[t]) ?? [0.5, 0.5, 0.5];
    const base = t * 9;
    arr[base] = rgb[0]; arr[base + 1] = rgb[1]; arr[base + 2] = rgb[2];
    arr[base + 3] = rgb[0]; arr[base + 4] = rgb[1]; arr[base + 5] = rgb[2];
    arr[base + 6] = rgb[0]; arr[base + 7] = rgb[1]; arr[base + 8] = rgb[2];
  }
  if (triRange && endTri >= startTri) {
    colorAttr.addUpdateRange(startTri * 9, (endTri - startTri + 1) * 9);
  }
  colorAttr.needsUpdate = true;
}

export function setPaintDisplayMode(session: PaintableMeshSession, mode: PaintDisplayMode): void {
  session.displayMode = mode;
  session.geometry.clearGroups();
  if (mode === 'original' && session.sourceMaterials.length > 0) {
    if (session.sourceMaterials.length === 1) {
      session.mesh.material = session.sourceMaterials[0];
    } else {
      let runStart = 0, runMat = session.triMatIds[0] ?? 0;
      for (let t = 1; t <= session.triCount; t++) {
        const curMat = t < session.triCount ? session.triMatIds[t] : -1;
        if (curMat !== runMat) {
          session.geometry.addGroup(runStart * 3, (t - runStart) * 3, runMat);
          runStart = t;
          runMat = curMat;
        }
      }
      session.mesh.material = session.sourceMaterials;
    }
    const nrmAttr = session.geometry.attributes.normal as THREE.BufferAttribute;
    (nrmAttr.array as Float32Array).set(session.smoothNormals);
    nrmAttr.needsUpdate = true;
  } else {
    session.mesh.material = session.material;
    const nrmAttr = session.geometry.attributes.normal as THREE.BufferAttribute;
    const flatArr = nrmAttr.array as Float32Array;
    for (let t = 0; t < session.triCount; t++) {
      const nx = session.triNormals[t * 3], ny = session.triNormals[t * 3 + 1], nz = session.triNormals[t * 3 + 2];
      const b = t * 9;
      flatArr[b] = nx; flatArr[b + 1] = ny; flatArr[b + 2] = nz;
      flatArr[b + 3] = nx; flatArr[b + 4] = ny; flatArr[b + 5] = nz;
      flatArr[b + 6] = nx; flatArr[b + 7] = ny; flatArr[b + 8] = nz;
    }
    nrmAttr.needsUpdate = true;
  }
}

export function rotatePaintSession(session: PaintableMeshSession, rxDeg: number, ryDeg: number, rzDeg: number): void {
  if (session.triCount === 0) return;
  const rotMat = new THREE.Matrix4().makeRotationFromEuler(
    new THREE.Euler(THREE.MathUtils.degToRad(rxDeg), THREE.MathUtils.degToRad(ryDeg), THREE.MathUtils.degToRad(rzDeg))
  );
  const nrmMat = new THREE.Matrix3().getNormalMatrix(rotMat);
  const posAttr = session.geometry.attributes.position as THREE.BufferAttribute;
  const posArr = posAttr.array as Float32Array;
  const v = new THREE.Vector3(), box = new THREE.Box3();

  for (let i = 0; i < posArr.length; i += 3) {
    v.set(posArr[i], posArr[i + 1], posArr[i + 2]).applyMatrix4(rotMat);
    posArr[i] = v.x; posArr[i + 1] = v.y; posArr[i + 2] = v.z;
    box.expandByPoint(v);
  }
  const c = box.getCenter(new THREE.Vector3());
  const dx = -c.x, dy = -box.min.y, dz = -c.z;
  for (let i = 0; i < posArr.length; i += 3) {
    posArr[i] += dx; posArr[i + 1] += dy; posArr[i + 2] += dz;
  }
  posAttr.needsUpdate = true;

  for (let i = 0; i < session.smoothNormals.length; i += 3) {
    v.set(session.smoothNormals[i], session.smoothNormals[i + 1], session.smoothNormals[i + 2]).applyMatrix3(nrmMat).normalize();
    session.smoothNormals[i] = v.x; session.smoothNormals[i + 1] = v.y; session.smoothNormals[i + 2] = v.z;
  }
  for (let t = 0; t < session.triCount; t++) {
    const b = t * 9;
    session.triCentroids[t * 3] = (posArr[b] + posArr[b + 3] + posArr[b + 6]) / 3;
    session.triCentroids[t * 3 + 1] = (posArr[b + 1] + posArr[b + 4] + posArr[b + 7]) / 3;
    session.triCentroids[t * 3 + 2] = (posArr[b + 2] + posArr[b + 5] + posArr[b + 8]) / 3;
    v.set(session.triNormals[t * 3], session.triNormals[t * 3 + 1], session.triNormals[t * 3 + 2]).applyMatrix3(nrmMat).normalize();
    session.triNormals[t * 3] = v.x; session.triNormals[t * 3 + 1] = v.y; session.triNormals[t * 3 + 2] = v.z;
  }

  session.geometry.computeBoundingBox();
  session.geometry.computeBoundingSphere();
  const sz = new THREE.Vector3();
  session.geometry.boundingBox?.getSize(sz);
  session.boundsSizeM = [r3(sz.x), r3(sz.y), r3(sz.z)];
  session.bvh = new MeshBVH(session.geometry, { indirect: true });
  (session.geometry as THREE.BufferGeometry & { boundsTree?: MeshBVH }).boundsTree = session.bvh;

  // Keep corner wheel part names aligned with rotated +X (left) / +Z (front) quadrants
  const wheelSums = new Map<number, { sx: number; sz: number; n: number }>();
  for (let t = 0; t < session.triCount; t++) {
    const pid = session.triPartIds[t], p = session.parts.get(pid);
    if (!p || p.role !== 'wheel') continue;
    let s = wheelSums.get(pid);
    if (!s) { s = { sx: 0, sz: 0, n: 0 }; wheelSums.set(pid, s); }
    s.sx += session.triCentroids[t * 3];
    s.sz += session.triCentroids[t * 3 + 2];
    s.n++;
  }
  if (wheelSums.size > 0 && wheelSums.size <= 4) {
    const taken = new Set<string>();
    for (const [pid, s] of wheelSums) {
      const p = session.parts.get(pid);
      if (!p || !/^wheel_(?:fl|fr|rl|rr)$/.test(p.name)) continue;
      const nextName = `wheel_${s.sz / s.n >= 0 ? 'f' : 'r'}${s.sx / s.n >= 0 ? 'l' : 'r'}`;
      if (!taken.has(nextName)) { p.name = nextName; taken.add(nextName); }
    }
  }

  setPaintDisplayMode(session, session.displayMode);
}

/** Finds the closest existing mesh vertex on `faceIndex` for hole-filler snapping. */
export function findNearestMeshVertex(session: PaintableMeshSession, pointLocal: THREE.Vector3, faceIndex = -1): [number, number, number] {
  const pos = session.geometry.attributes.position.array as Float32Array;
  let bestD2 = Infinity, bx = pointLocal.x, by = pointLocal.y, bz = pointLocal.z;
  if (faceIndex >= 0 && faceIndex < session.triCount) {
    const b = faceIndex * 9;
    for (let k = 0; k < 3; k++) {
      const vx = pos[b + k * 3], vy = pos[b + k * 3 + 1], vz = pos[b + k * 3 + 2];
      const d2 = (vx - pointLocal.x) ** 2 + (vy - pointLocal.y) ** 2 + (vz - pointLocal.z) ** 2;
      if (d2 < bestD2) { bestD2 = d2; bx = vx; by = vy; bz = vz; }
    }
  }
  return [bx, by, bz];
}

/** Triangulates a 3+ vertex loop and appends the new triangles directly into the session mesh. */
export function appendFilledTriangles(
  session: PaintableMeshSession,
  loopPts: readonly [number, number, number][],
  targetPartId: number
): number {
  if (loopPts.length < 3) return 0;
  const pts = loopPts.map((p) => new THREE.Vector3(p[0], p[1], p[2]));
  const avgN = new THREE.Vector3();
  for (let i = 0; i < pts.length; i++) {
    const cur = pts[i], nxt = pts[(i + 1) % pts.length];
    avgN.x += (cur.y - nxt.y) * (cur.z + nxt.z);
    avgN.y += (cur.z - nxt.z) * (cur.x + nxt.x);
    avgN.z += (cur.x - nxt.x) * (cur.y + nxt.y);
  }
  if (avgN.lengthSq() < 1e-10) avgN.set(0, 1, 0); else avgN.normalize();

  const refUp = Math.abs(avgN.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const uAxis = new THREE.Vector3().crossVectors(refUp, avgN).normalize();
  const vAxis = new THREE.Vector3().crossVectors(avgN, uAxis).normalize();
  const contour2D = pts.map((p) => new THREE.Vector2(p.dot(uAxis), p.dot(vAxis)));
  const triIdx = pts.length === 3 ? [[0, 1, 2]] : THREE.ShapeUtils.triangulateShape(contour2D, []);
  if (triIdx.length === 0) return 0;

  const added = triIdx.length, oldCount = session.triCount, newCount = oldCount + added;
  const oldPos = session.geometry.attributes.position.array as Float32Array;
  const oldNrm = session.geometry.attributes.normal.array as Float32Array;
  const oldUv = session.geometry.attributes.uv?.array as Float32Array | undefined;

  const nextPos = new Float32Array(newCount * 9), nextNrm = new Float32Array(newCount * 9), nextSmooth = new Float32Array(newCount * 9);
  const nextUv = oldUv ? new Float32Array(newCount * 6) : null;
  const nextIds = new Int32Array(newCount), nextMatIds = new Int32Array(newCount);
  const nextCentroids = new Float32Array(newCount * 3), nextTriNormals = new Float32Array(newCount * 3);

  nextPos.set(oldPos); nextNrm.set(oldNrm); nextSmooth.set(session.smoothNormals);
  if (nextUv && oldUv) nextUv.set(oldUv);
  nextIds.set(session.triPartIds); nextMatIds.set(session.triMatIds);
  nextCentroids.set(session.triCentroids); nextTriNormals.set(session.triNormals);

  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), fn = new THREE.Vector3();
  for (let i = 0; i < added; i++) {
    const [ia, ib, ic] = triIdx[i];
    const a = pts[ia], b = pts[ib], c = pts[ic];
    e1.subVectors(b, a); e2.subVectors(c, a); fn.crossVectors(e1, e2);
    if (fn.lengthSq() > 1e-12) fn.normalize(); else fn.copy(avgN);
    const t = oldCount + i, p9 = t * 9;
    nextPos[p9] = a.x; nextPos[p9 + 1] = a.y; nextPos[p9 + 2] = a.z;
    nextPos[p9 + 3] = b.x; nextPos[p9 + 4] = b.y; nextPos[p9 + 5] = b.z;
    nextPos[p9 + 6] = c.x; nextPos[p9 + 7] = c.y; nextPos[p9 + 8] = c.z;
    for (let k = 0; k < 3; k++) {
      nextNrm[p9 + k * 3] = fn.x; nextNrm[p9 + k * 3 + 1] = fn.y; nextNrm[p9 + k * 3 + 2] = fn.z;
      nextSmooth[p9 + k * 3] = fn.x; nextSmooth[p9 + k * 3 + 1] = fn.y; nextSmooth[p9 + k * 3 + 2] = fn.z;
    }
    if (nextUv) {
      const u6 = t * 6;
      nextUv[u6 + 2] = 1; nextUv[u6 + 5] = 1;
    }
    nextIds[t] = targetPartId; nextMatIds[t] = 0;
    nextCentroids[t * 3] = (a.x + b.x + c.x) / 3;
    nextCentroids[t * 3 + 1] = (a.y + b.y + c.y) / 3;
    nextCentroids[t * 3 + 2] = (a.z + b.z + c.z) / 3;
    nextTriNormals[t * 3] = fn.x; nextTriNormals[t * 3 + 1] = fn.y; nextTriNormals[t * 3 + 2] = fn.z;
  }

  session.triCount = newCount; session.triPartIds = nextIds; session.triMatIds = nextMatIds;
  session.triCentroids = nextCentroids; session.triNormals = nextTriNormals; session.smoothNormals = nextSmooth;
  session.undoStack.length = 0; session.redoStack.length = 0;

  session.geometry.setAttribute('position', new THREE.BufferAttribute(nextPos, 3));
  session.geometry.setAttribute('normal', new THREE.BufferAttribute(nextNrm, 3));
  if (nextUv) session.geometry.setAttribute('uv', new THREE.BufferAttribute(nextUv, 2));
  session.geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(newCount * 9), 3));
  session.geometry.computeBoundingBox(); session.geometry.computeBoundingSphere();
  session.bvh = new MeshBVH(session.geometry, { indirect: true });
  (session.geometry as THREE.BufferGeometry & { boundsTree?: MeshBVH }).boundsTree = session.bvh;

  recountPartTris(session);
  syncPaintColors(session);
  setPaintDisplayMode(session, session.displayMode);
  return added;
}

function guessRoleFromName(rawName: string): VehicleSemanticRole {
  const n = rawName.toLowerCase();
  if (n.includes('steer') || n.includes('yoke') || n.includes('stick')) return 'steering_wheel';
  if (n.includes('shifter')) return 'shifter';
  if (n.includes('wheel_well') || n.includes('chassis') || n.includes('fuselage') || n.includes('hull') || n.includes('floor')) return 'chassis';
  if (n.includes('wheel') || n.includes('tire') || n.includes('rim')) return 'wheel';
  if (n.includes('canopy') && !n.includes('glass')) return 'canopy';
  if (n.includes('ramp') || n.includes('cargo_door')) return 'cargo_ramp';
  if (n.includes('flap') || n.includes('aileron')) return /(?:^|_)r(?:_|$)/.test(n) ? 'flap_r' : 'flap_l';
  if (n.includes('door')) return /(?:^|_)fr(?:_|$)|_r$/.test(n) ? 'door_fr' : 'door_fl';
  if (n.includes('glass') || n.includes('windshield') || n.includes('bubble')) return 'glass';
  if (n.includes('seat')) return 'seat';
  if (n.includes('pylon') || n.includes('bumper')) return 'bumper';
  if (n.includes('nozzle') || n.includes('bell') || n.includes('booster') || n.includes('rcs') || n.includes('jet_')) return 'booster';
  if (n.includes('rotor') || n.includes('thruster') || (n.includes('prop') && !n.includes('propellant'))) return 'propeller';
  return 'static_part';
}

export const UNIVERSAL_CAD_ACCEPT = '.glb,.gltf';

export const GARAGE_PROCEDURAL_IMPORT_PRESETS = Object.values(ARCHETYPE_SPECS).map((s) => ({
  id: `flight:${s.id}`,
  label: s.shortLabel,
  description: `${s.lengthM}m ${s.label}`,
  archetype: s.id,
}));

export interface UniversalCadImportResult {
  root: THREE.Group;
  fileName: string;
  rawBuffer: ArrayBuffer;
  sizeM: [number, number, number];
  rawTriCount: number;
  format: 'glb' | 'gltf' | 'procedural';
}

function measureRootBounds(root: THREE.Group): { sizeM: [number, number, number]; rawTriCount: number } {
  root.updateMatrixWorld(true);
  const sz = new THREE.Vector3();
  new THREE.Box3().setFromObject(root).getSize(sz);
  return {
    sizeM: [Math.max(1e-4, r3(sz.x)), Math.max(1e-4, r3(sz.y)), Math.max(1e-4, r3(sz.z))],
    rawTriCount: countObjectRawTris(root),
  };
}

export function buildProceduralImportStarter(presetId: string): UniversalCadImportResult {
  const key = presetId.includes(':') ? presetId.split(':')[1]! : presetId;
  const archetype: VehicleArchetypeId = key in ARCHETYPE_SPECS ? (key as VehicleArchetypeId) : 'helicopter';
  const rig = buildProceduralVehicle({ ...DEFAULT_LOADOUT, archetype });
  return {
    root: rig.root,
    fileName: `${archetype}.procedural`,
    rawBuffer: new ArrayBuffer(0),
    ...measureRootBounds(rig.root),
    format: 'procedural',
  };
}

export async function ingestUniversalGarageFile(
  input: File | { name: string; data: ArrayBuffer }
): Promise<UniversalCadImportResult> {
  const fileName = input.name;
  const lower = fileName.toLowerCase();
  const rawBuffer = input instanceof File ? await input.arrayBuffer() : input.data;
  if (lower.endsWith('.procedural') || rawBuffer.byteLength === 0) {
    return buildProceduralImportStarter(fileName.replace(/\.procedural$/i, ''));
  }
  if (!lower.endsWith('.glb') && !lower.endsWith('.gltf')) {
    throw new Error(`ingestUniversalGarageFile: unsupported file "${fileName}"`);
  }
  const loader = createGarageGltfLoader();
  const gltf = lower.endsWith('.gltf')
    ? await loader.parseAsync(new TextDecoder('utf-8').decode(rawBuffer), '')
    : await loader.parseAsync(rawBuffer, '');
  return {
    root: gltf.scene,
    fileName,
    rawBuffer,
    ...measureRootBounds(gltf.scene),
    format: lower.endsWith('.gltf') ? 'gltf' : 'glb',
  };
}

export function buildPaintSessionFromObject(
  sourceRoot: THREE.Object3D,
  opts: { rotDeg: [number, number, number]; targetLengthM: number; maxTargetTris?: number; useOriginalUv?: boolean; sourceName?: string }
): PaintableMeshSession {
  const clone = sourceRoot.clone(true);
  clone.rotation.set(...(opts.rotDeg.map(THREE.MathUtils.degToRad) as [number, number, number]));
  clone.updateMatrixWorld(true);

  const rawBox = new THREE.Box3().setFromObject(clone);
  const rawSize = new THREE.Vector3(), rawCenter = new THREE.Vector3();
  rawBox.getSize(rawSize); rawBox.getCenter(rawCenter);
  const isIdentity = opts.targetLengthM <= 0 && opts.rotDeg.every((d) => d === 0);
  const scaleFactor = opts.targetLengthM > 0 ? opts.targetLengthM / Math.max(rawSize.z, rawSize.x, 1e-4) : 1;
  const bakeMatrix = isIdentity
    ? new THREE.Matrix4()
    : new THREE.Matrix4().makeScale(scaleFactor, scaleFactor, scaleFactor).multiply(new THREE.Matrix4().makeTranslation(-rawCenter.x, -rawBox.min.y, -rawCenter.z));

  const capTris = opts.maxTargetTris && opts.maxTargetTris > 0 ? opts.maxTargetTris : 0;
  const includeUvs = opts.useOriginalUv ?? true;
  const { rawTriCount, triCount, positions, normals, smoothNormals, uvs, triPartIds: rawPartIds, triMatIds, materials: sourceMaterials, partStats } =
    extractAndDecimateMeshes(clone, bakeMatrix, capTris, includeUvs);

  const parts = new Map<number, PaintPartEntry>();
  const usedColors: string[] = [];
  let nextPartId = 1;
  for (const st of partStats) {
    const role = guessRoleFromName(st.rawName || st.name);
    const presetHex = PAINT_ROLE_OPTIONS.find((r) => r.role === role)?.colorHex;
    const colorHex = presetHex && !usedColors.includes(presetHex) ? presetHex : pickDistinctPartColor(usedColors, st.id);
    usedColors.push(colorHex);
    parts.set(st.id, { id: st.id, name: st.name, role, colorHex, visible: true, locked: false, triCount: st.triCount });
    if (st.id >= nextPartId) nextPartId = st.id + 1;
  }

  const triPartIds = new Int32Array(rawPartIds);
  const triCentroids = new Float32Array(triCount * 3);
  const triNormals = new Float32Array(triCount * 3);
  for (let t = 0; t < triCount; t++) {
    const b = t * 9;
    triCentroids[t * 3] = (positions[b] + positions[b + 3] + positions[b + 6]) / 3;
    triCentroids[t * 3 + 1] = (positions[b + 1] + positions[b + 4] + positions[b + 7]) / 3;
    triCentroids[t * 3 + 2] = (positions[b + 2] + positions[b + 5] + positions[b + 8]) / 3;
    triNormals[t * 3] = normals[b]; triNormals[t * 3 + 1] = normals[b + 1]; triNormals[t * 3 + 2] = normals[b + 2];
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  if (includeUvs) geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(triCount * 9), 3));
  geometry.computeBoundingBox(); geometry.computeBoundingSphere();

  const bvh = triCount > 0 ? new MeshBVH(geometry, { indirect: true }) : undefined;
  const bvhGeo = geometry as THREE.BufferGeometry & { boundsTree?: MeshBVH; disposeBoundsTree?: () => void };
  bvhGeo.boundsTree = bvh;
  bvhGeo.disposeBoundsTree = disposeBoundsTree;

  const material = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.55, metalness: 0.1, flatShading: true,
    side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
  });
  for (const sm of sourceMaterials) {
    sm.polygonOffset = true;
    sm.polygonOffsetFactor = 1;
    sm.polygonOffsetUnits = 1;
  }
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'PaintableVehicleMesh'; mesh.castShadow = true; mesh.receiveShadow = true;
  if (bvh) mesh.raycast = acceleratedRaycast;

  const finalSize = new THREE.Vector3();
  geometry.boundingBox?.getSize(finalSize);
  const session: PaintableMeshSession = {
    sourceName: opts.sourceName || sourceRoot.name || 'Imported_Vehicle',
    mesh, geometry, material, sourceMaterials, displayMode: 'segments',
    bvh, triCount, rawTriCount, triPartIds, triMatIds, triCentroids, triNormals, smoothNormals,
    parts, nextPartId, undoStack: [], redoStack: [],
    boundsSizeM: [r3(finalSize.x), r3(finalSize.y), r3(finalSize.z)],
    dispose: () => {
      (geometry as THREE.BufferGeometry & { boundsTree?: MeshBVH }).boundsTree = undefined;
      geometry.dispose();
      disposeMaterialResources([material, ...sourceMaterials]);
    },
  };
  const hasNamedWheel = Array.from(parts.values()).some((p) => p.role === 'wheel');
  if (!hasNamedWheel && triCount >= 12) {
    const found = autoDetectWheelIslands(session, false);
    if (found > 0) {
      for (const [id, p] of session.parts) {
        if (p.triCount === 0 && p.role === 'static_part') session.parts.delete(id);
      }
    }
  }
  syncPaintColors(session);
  return session;
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;
