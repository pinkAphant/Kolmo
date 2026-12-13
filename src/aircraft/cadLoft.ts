import * as THREE from 'three';

export type Vec3 = readonly [number, number, number];
export type MutableVec3 = [number, number, number];
export type ShellFace = readonly [Vec3, Vec3, Vec3] | readonly [Vec3, Vec3, Vec3, Vec3];

/**
 * Snaps a coordinate in SI meters onto an exact 1 mm integer grid (`0.001 m`)
 * so adjacent CAD parts share bit-identical boundary vertex positions.
 */
export function qMm(v: number): number {
  const s = Math.round(v * 1000) / 1000;
  return Object.is(s, -0) ? 0 : s;
}

export function snapVec3(x: number, y: number, z: number): MutableVec3 {
  return [qMm(x), qMm(y), qMm(z)];
}

export function vertexKeyMm(p: Vec3): string {
  return `${Math.round(p[0] * 1000)},${Math.round(p[1] * 1000)},${Math.round(p[2] * 1000)}`;
}

/**
 * Spatial hash welding vertices on the 1 mm integer grid.
 */
export class SpatialVertexIndex {
  readonly positions: MutableVec3[] = [];
  private readonly keyToIdx = new Map<string, number>();

  indexOf(p: Vec3): number {
    const snapped = snapVec3(p[0], p[1], p[2]);
    const key = vertexKeyMm(snapped);
    const hit = this.keyToIdx.get(key);
    if (hit !== undefined) return hit;
    const idx = this.positions.length;
    this.positions.push(snapped);
    this.keyToIdx.set(key, idx);
    return idx;
  }

  lookup(p: Vec3): number | undefined {
    return this.keyToIdx.get(vertexKeyMm(p));
  }
}

export interface SharedShellOffsets {
  readonly index: SpatialVertexIndex;
  /** Per-vertex outward mitered displacement per 1 m of wall thickness (`inner = outer - unitOffset * wallT`). */
  readonly unitOffsets: readonly MutableVec3[];
}

export function computeUnitFaceNormal(pts: readonly Vec3[]): MutableVec3 | null {
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
  }
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-10) return null;
  return [nx / len, ny / len, nz / len];
}

export function computeUnitThicknessOffset(
  accNormal: Vec3,
  incidentFaceNormals: readonly Vec3[],
  maxMiter = 1.55
): MutableVec3 {
  const len = Math.hypot(accNormal[0], accNormal[1], accNormal[2]);
  if (len < 1e-10) return [0, 1, 0];
  const vx = accNormal[0] / len;
  const vy = accNormal[1] / len;
  const vz = accNormal[2] / len;
  let dotSum = 0;
  for (const fn of incidentFaceNormals) {
    dotSum += Math.max(0.35, vx * fn[0] + vy * fn[1] + vz * fn[2]);
  }
  const avgDot = incidentFaceNormals.length > 0 ? dotSum / incidentFaceNormals.length : 1;
  const miter = Math.min(maxMiter, 1 / Math.max(0.55, avgDot));
  return [vx * miter, vy * miter, vz * miter];
}

/**
 * Precomputes shared mitered inward wall thickness vectors across a multi-panel hull
 * so adjacent extracted panels meet flush on both outer AND inner walls.
 */
export function computeSharedShellOffsets(
  allFaces: readonly ShellFace[],
  maxMiter = 1.55
): SharedShellOffsets {
  const index = new SpatialVertexIndex();
  const normAcc: MutableVec3[] = [];
  const incidentNormals: MutableVec3[][] = [];

  for (const f of allFaces) {
    const ids = f.map((p) => {
      const id = index.indexOf(p);
      while (normAcc.length <= id) {
        normAcc.push([0, 0, 0]);
        incidentNormals.push([]);
      }
      return id;
    });
    const fn = computeUnitFaceNormal(ids.map((id) => index.positions[id]!));
    if (!fn) continue;
    for (const id of ids) {
      normAcc[id]![0] += fn[0];
      normAcc[id]![1] += fn[1];
      normAcc[id]![2] += fn[2];
      incidentNormals[id]!.push(fn);
    }
  }

  const unitOffsets: MutableVec3[] = index.positions.map((_, id) =>
    computeUnitThicknessOffset(normAcc[id] ?? [0, 1, 0], incidentNormals[id] ?? [], maxMiter)
  );
  return { index, unitOffsets };
}

/**
 * Mirrors a CCW-outward face across X (`x -> -x`) and reverses vertex order
 * so its outward normal stays strictly outward on the opposite side of the vehicle.
 */
export function mirrorFaceX(face: ShellFace): ShellFace {
  const m = (p: Vec3): Vec3 => [qMm(-p[0]), qMm(p[1]), qMm(p[2])];
  if (face.length === 3) return [m(face[0]), m(face[2]), m(face[1])];
  return [m(face[0]), m(face[3]), m(face[2]), m(face[1])];
}

export function mirrorFacesX(faces: readonly ShellFace[]): ShellFace[] {
  return faces.map(mirrorFaceX);
}

/**
 * Shifts world-space shared station faces into a local pivot coordinate frame (`p - origin`)
 * so hinged panels share exact world corner coordinates with adjacent static panels.
 */
export function translateFaces(faces: readonly ShellFace[], origin: Vec3): ShellFace[] {
  const shift = (p: Vec3): Vec3 => [qMm(p[0] - origin[0]), qMm(p[1] - origin[1]), qMm(p[2] - origin[2])];
  return faces.map((f) =>
    f.length === 3 ? [shift(f[0]), shift(f[1]), shift(f[2])] : [shift(f[0]), shift(f[1]), shift(f[2]), shift(f[3])]
  );
}

export interface QuadShellBuildOptions {
  sharedOffsets?: SharedShellOffsets;
  worldOrigin?: Vec3;
  creaseCosThreshold?: number;
}

/**
 * Appends triplanar box UVs (meters -> UV) and 1px screen-space CAD crease attributes (`_cadBary`, `_cadEdge`)
 * to a non-indexed triangle geometry.
 */
export function decorateCadShellGeometry(geo: THREE.BufferGeometry, creaseCosThreshold = 0.92): void {
  const pos = geo.attributes.position as THREE.BufferAttribute | undefined;
  const nrm = geo.attributes.normal as THREE.BufferAttribute | undefined;
  if (!pos || pos.count < 3) return;

  if (!geo.attributes.uv) {
    const uvs = new Float32Array(pos.count * 2);
    const uvScale = 0.65;
    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i), py = pos.getY(i), pz = pos.getZ(i);
      const nx = Math.abs(nrm ? nrm.getX(i) : 0);
      const ny = Math.abs(nrm ? nrm.getY(i) : 1);
      const nz = Math.abs(nrm ? nrm.getZ(i) : 0);
      if (ny >= nx && ny >= nz) {
        uvs[i * 2] = px * uvScale;
        uvs[i * 2 + 1] = pz * uvScale;
      } else if (nx >= ny && nx >= nz) {
        uvs[i * 2] = pz * uvScale;
        uvs[i * 2 + 1] = py * uvScale;
      } else {
        uvs[i * 2] = px * uvScale;
        uvs[i * 2 + 1] = py * uvScale;
      }
    }
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  }

  const triCount = Math.floor(pos.count / 3);
  const bary = new Float32Array(pos.count * 3);
  const edgeMask = new Float32Array(pos.count * 3);

  interface EdgeRec {
    tri: number;
    edgeIdx: number;
    nx: number;
    ny: number;
    nz: number;
  }
  const edgeMap = new Map<string, EdgeRec[]>();
  const vKey = (vi: number) =>
    `${Math.round(pos.getX(vi) * 1000)},${Math.round(pos.getY(vi) * 1000)},${Math.round(pos.getZ(vi) * 1000)}`;

  for (let t = 0; t < triCount; t++) {
    const i0 = t * 3;
    const i1 = i0 + 1;
    const i2 = i0 + 2;
    bary[i0 * 3] = 1; bary[i0 * 3 + 1] = 0; bary[i0 * 3 + 2] = 0;
    bary[i1 * 3] = 0; bary[i1 * 3 + 1] = 1; bary[i1 * 3 + 2] = 0;
    bary[i2 * 3] = 0; bary[i2 * 3 + 1] = 0; bary[i2 * 3 + 2] = 1;

    const nx = nrm ? nrm.getX(i0) : 0;
    const ny = nrm ? nrm.getY(i0) : 1;
    const nz = nrm ? nrm.getZ(i0) : 0;

    const k0 = vKey(i0);
    const k1 = vKey(i1);
    const k2 = vKey(i2);
    const pairs: [string, string, number][] = [
      [k1, k2, 0],
      [k2, k0, 1],
      [k0, k1, 2],
    ];
    for (const [ka, kb, eIdx] of pairs) {
      const uKey = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      let list = edgeMap.get(uKey);
      if (!list) {
        list = [];
        edgeMap.set(uKey, list);
      }
      list.push({ tri: t, edgeIdx: eIdx, nx, ny, nz });
    }
  }

  for (const list of edgeMap.values()) {
    let isCrease = false;
    if (list.length === 1) {
      isCrease = true;
    } else {
      const a = list[0]!;
      for (let j = 1; j < list.length; j++) {
        const b = list[j]!;
        const dot = a.nx * b.nx + a.ny * b.ny + a.nz * b.nz;
        if (dot < creaseCosThreshold) {
          isCrease = true;
          break;
        }
      }
    }
    if (isCrease) {
      for (const rec of list) {
        const base = rec.tri * 3;
        for (let k = 0; k < 3; k++) {
          edgeMask[(base + k) * 3 + rec.edgeIdx] = 1;
        }
      }
    }
  }

  geo.setAttribute('_cadBary', new THREE.BufferAttribute(bary, 3));
  geo.setAttribute('_cadEdge', new THREE.BufferAttribute(edgeMask, 3));
}

/**
 * Builds a closed, flat-faceted 2-manifold CAD panel solid from shared-corner CCW outward faces.
 * Welds shared vertices on the 1 mm grid to compute mitered inward wall offsets, cancels internal shared edges,
 * and seals only perimeter / cutout boundary edges with crisp jamb walls.
 */
export function buildQuadShellMesh(
  name: string,
  faces: readonly ShellFace[],
  thicknessM: number,
  mat: THREE.Material,
  optsOrRole?: string | QuadShellBuildOptions
): THREE.Mesh {
  const opts: QuadShellBuildOptions =
    typeof optsOrRole === 'object' && optsOrRole !== null ? optsOrRole : {};
  const origin: Vec3 = opts.worldOrigin ?? [0, 0, 0];

  const vertIndex = new SpatialVertexIndex();
  const vertNormAcc: MutableVec3[] = [];
  const vertFaceNormals: MutableVec3[][] = [];

  const getVertIdx = (p: Vec3): number => {
    const id = vertIndex.indexOf(p);
    while (vertNormAcc.length <= id) {
      vertNormAcc.push([0, 0, 0]);
      vertFaceNormals.push([]);
    }
    return id;
  };

  interface IndexedPoly {
    ids: number[];
    nx: number;
    ny: number;
    nz: number;
  }

  const polys: IndexedPoly[] = [];

  for (const f of faces) {
    const ids = f.map(getVertIdx);
    const fn = computeUnitFaceNormal(ids.map((id) => vertIndex.positions[id]!));
    if (!fn) continue;
    polys.push({ ids, nx: fn[0], ny: fn[1], nz: fn[2] });
    for (const id of ids) {
      vertNormAcc[id]![0] += fn[0];
      vertNormAcc[id]![1] += fn[1];
      vertNormAcc[id]![2] += fn[2];
      vertFaceNormals[id]!.push(fn);
    }
  }

  const wallT = Math.max(0.004, thicknessM);
  const vertPos = vertIndex.positions;
  const innerPos: MutableVec3[] = vertPos.map((p, idx) => {
    let uOff: Vec3 | undefined;
    if (opts.sharedOffsets) {
      const worldPt: Vec3 = [p[0] + origin[0], p[1] + origin[1], p[2] + origin[2]];
      const sharedId = opts.sharedOffsets.index.lookup(worldPt);
      if (sharedId !== undefined) {
        uOff = opts.sharedOffsets.unitOffsets[sharedId];
      }
    }
    if (!uOff) {
      uOff = computeUnitThicknessOffset(vertNormAcc[idx]!, vertFaceNormals[idx]!);
    }
    return [
      qMm(p[0] - uOff[0] * wallT),
      qMm(p[1] - uOff[1] * wallT),
      qMm(p[2] - uOff[2] * wallT),
    ];
  });

  const positions: number[] = [];
  const normals: number[] = [];

  const emitTri = (a: Vec3, b: Vec3, c: Vec3) => {
    const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2];
    const e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-11) return;
    nx /= len; ny /= len; nz /= len;
    positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    normals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
  };

  const halfEdges = new Set<string>();
  const dirEdges: [number, number][] = [];

  for (const poly of polys) {
    const { ids } = poly;
    if (ids.length === 3) {
      const [i0, i1, i2] = ids as [number, number, number];
      emitTri(vertPos[i0]!, vertPos[i1]!, vertPos[i2]!);
      emitTri(innerPos[i0]!, innerPos[i2]!, innerPos[i1]!);
    } else {
      const [i0, i1, i2, i3] = ids as [number, number, number, number];
      const d02 = distSq(vertPos[i0]!, vertPos[i2]!);
      const d13 = distSq(vertPos[i1]!, vertPos[i3]!);
      if (d02 <= d13 + 1e-7) {
        emitTri(vertPos[i0]!, vertPos[i1]!, vertPos[i2]!);
        emitTri(vertPos[i0]!, vertPos[i2]!, vertPos[i3]!);
        emitTri(innerPos[i0]!, innerPos[i2]!, innerPos[i1]!);
        emitTri(innerPos[i0]!, innerPos[i3]!, innerPos[i2]!);
      } else {
        emitTri(vertPos[i0]!, vertPos[i1]!, vertPos[i3]!);
        emitTri(vertPos[i1]!, vertPos[i2]!, vertPos[i3]!);
        emitTri(innerPos[i0]!, innerPos[i3]!, innerPos[i1]!);
        emitTri(innerPos[i1]!, innerPos[i3]!, innerPos[i2]!);
      }
    }
    for (let i = 0; i < ids.length; i++) {
      const u = ids[i]!, v = ids[(i + 1) % ids.length]!;
      if (u === v) continue;
      halfEdges.add(`${u}:${v}`);
      dirEdges.push([u, v]);
    }
  }

  for (const [u, v] of dirEdges) {
    if (halfEdges.has(`${v}:${u}`)) continue;
    emitTri(vertPos[u]!, innerPos[u]!, innerPos[v]!);
    emitTri(vertPos[u]!, innerPos[v]!, vertPos[v]!);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  decorateCadShellGeometry(geo, opts.creaseCosThreshold ?? 0.92);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = name;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

export function buildArchStripSolid(
  name: string,
  innerZY: readonly [number, number][],
  outerZY: readonly [number, number][],
  xInner: number,
  xOuter: number,
  mat: THREE.Material
): THREE.Mesh {
  const n = Math.min(innerZY.length, outerZY.length);
  const xMin = qMm(Math.min(xInner, xOuter));
  const xMax = qMm(Math.max(xInner, xOuter));
  const faces: ShellFace[] = [];

  for (let i = 0; i + 1 < n; i++) {
    const [iz0, iy0] = innerZY[i]!, [iz1, iy1] = innerZY[i + 1]!;
    const [oz0, oy0] = outerZY[i]!, [oz1, oy1] = outerZY[i + 1]!;
    const iMax0: Vec3 = [xMax, qMm(iy0), qMm(iz0)], iMax1: Vec3 = [xMax, qMm(iy1), qMm(iz1)];
    const iMin0: Vec3 = [xMin, qMm(iy0), qMm(iz0)], iMin1: Vec3 = [xMin, qMm(iy1), qMm(iz1)];
    const oMax0: Vec3 = [xMax, qMm(oy0), qMm(oz0)], oMax1: Vec3 = [xMax, qMm(oy1), qMm(oz1)];
    const oMin0: Vec3 = [xMin, qMm(oy0), qMm(oz0)], oMin1: Vec3 = [xMin, qMm(oy1), qMm(oz1)];

    faces.push(
      [iMin0, iMax0, iMax1, iMin1],
      [oMin1, oMax1, oMax0, oMin0],
      [iMax0, oMax0, oMax1, iMax1],
      [oMin0, iMin0, iMin1, oMin1]
    );
  }
  const [izS, iyS] = innerZY[0]!, [ozS, oyS] = outerZY[0]!;
  faces.push([[xMin, qMm(oyS), qMm(ozS)], [xMax, qMm(oyS), qMm(ozS)], [xMax, qMm(iyS), qMm(izS)], [xMin, qMm(iyS), qMm(izS)]]);
  const [izE, iyE] = innerZY[n - 1]!, [ozE, oyE] = outerZY[n - 1]!;
  faces.push([[xMin, qMm(iyE), qMm(izE)], [xMax, qMm(iyE), qMm(izE)], [xMax, qMm(oyE), qMm(ozE)], [xMin, qMm(oyE), qMm(ozE)]]);

  const positions: number[] = [];
  for (const [a, b, c, d] of faces as [Vec3, Vec3, Vec3, Vec3][]) {
    positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    positions.push(a[0], a[1], a[2], c[0], c[1], c[2], d[0], d[1], d[2]);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  ensureOutwardWinding(geo);
  geo.computeVertexNormals();
  decorateCadShellGeometry(geo);
  geo.computeBoundingBox();

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = name;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

export function buildLoftedCenterSolid(
  name: string,
  s0: { z: number; yBot: number; yTop: number; halfWBot: number; halfWTop: number },
  s1: { z: number; yBot: number; yTop: number; halfWBot: number; halfWTop: number },
  mat: THREE.Material
): THREE.Mesh {
  const [a, b] = s1.z >= s0.z ? [s0, s1] : [s1, s0];
  const p: Vec3[] = [
    [qMm(a.halfWBot), qMm(a.yBot), qMm(a.z)],
    [qMm(-a.halfWBot), qMm(a.yBot), qMm(a.z)],
    [qMm(-a.halfWTop), qMm(a.yTop), qMm(a.z)],
    [qMm(a.halfWTop), qMm(a.yTop), qMm(a.z)],
    [qMm(b.halfWBot), qMm(b.yBot), qMm(b.z)],
    [qMm(-b.halfWBot), qMm(b.yBot), qMm(b.z)],
    [qMm(-b.halfWTop), qMm(b.yTop), qMm(b.z)],
    [qMm(b.halfWTop), qMm(b.yTop), qMm(b.z)],
  ];
  const quads: [number, number, number, number][] = [
    [3, 2, 6, 7],
    [0, 4, 5, 1],
    [4, 7, 6, 5],
    [0, 1, 2, 3],
    [0, 3, 7, 4],
    [2, 1, 5, 6],
  ];
  const positions: number[] = [];
  for (const [i0, i1, i2, i3] of quads) {
    const v0 = p[i0]!, v1 = p[i1]!, v2 = p[i2]!, v3 = p[i3]!;
    positions.push(v0[0], v0[1], v0[2], v1[0], v1[1], v1[2], v2[0], v2[1], v2[2]);
    positions.push(v0[0], v0[1], v0[2], v2[0], v2[1], v2[2], v3[0], v3[1], v3[2]);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  decorateCadShellGeometry(geo);
  geo.computeBoundingBox();

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = name;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

export function ensureOutwardWinding(geo: THREE.BufferGeometry): void {
  const pos = geo.attributes.position;
  if (!pos || pos.count < 3) return;
  let cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < pos.count; i++) {
    cx += pos.getX(i); cy += pos.getY(i); cz += pos.getZ(i);
  }
  cx /= pos.count; cy /= pos.count; cz /= pos.count;
  let vol6 = 0;
  for (let i = 0; i + 2 < pos.count; i += 3) {
    const ax = pos.getX(i) - cx, ay = pos.getY(i) - cy, az = pos.getZ(i) - cz;
    const bx = pos.getX(i + 1) - cx, by = pos.getY(i + 1) - cy, bz = pos.getZ(i + 1) - cz;
    const dx = pos.getX(i + 2) - cx, dy = pos.getY(i + 2) - cy, dz = pos.getZ(i + 2) - cz;
    vol6 += ax * (by * dz - bz * dy) + ay * (bz * dx - bx * dz) + az * (bx * dy - by * dx);
  }
  if (vol6 < 0) {
    for (let i = 0; i + 2 < pos.count; i += 3) {
      const bx = pos.getX(i + 1), by = pos.getY(i + 1), bz = pos.getZ(i + 1);
      pos.setXYZ(i + 1, pos.getX(i + 2), pos.getY(i + 2), pos.getZ(i + 2));
      pos.setXYZ(i + 2, bx, by, bz);
    }
  }
}

function distSq(a: Vec3, b: Vec3): number {
  const dx = a[0] - b[0], dy = a[1] - b[1], dz = a[2] - b[2];
  return dx * dx + dy * dy + dz * dz;
}
