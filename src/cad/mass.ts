import * as THREE from 'three';
import { jacobiPrincipalInertia } from '@khr3/core';

export interface PolyhedralMassResult {
  readonly volumeM3: number;
  readonly massKg: number;
  readonly centerOfMass: [number, number, number];
  readonly inertiaDiagonal: [number, number, number];
  readonly inertiaOrientation: [number, number, number, number];
  readonly meshVolumes: readonly { name: string; signedVolumeM3: number; densityKgM3: number }[];
}

export function defaultSolidDensityResolver(): number {
  return 7850; // 4140 steel default when no domain resolver is provided
}

interface ClosedPolyhedronProps {
  readonly volume: number;
  readonly isInvertedWinding: boolean;
  readonly centroid: [number, number, number];
  readonly unitTensor: readonly [number, number, number, number, number, number];
}

function isWatertightClosedMesh(vertices: Float32Array, indices: Uint32Array | null): boolean {
  const triCount = indices ? Math.floor(indices.length / 3) : Math.floor(vertices.length / 9);
  if (triCount < 4) return false;

  const vCount = Math.floor(vertices.length / 3);
  if (vCount < 4) return false;
  const canonIds = new Int32Array(vCount);
  const seenVertex = new Map<string, number>();
  let nextCanon = 0;
  for (let i = 0; i < vCount; i++) {
    const vx = vertices[i * 3]!;
    const vy = vertices[i * 3 + 1]!;
    const vz = vertices[i * 3 + 2]!;
    if (!Number.isFinite(vx) || !Number.isFinite(vy) || !Number.isFinite(vz)) return false;
    const key = `${Math.round(vx * 1e5)},${Math.round(vy * 1e5)},${Math.round(vz * 1e5)}`;
    let cid = seenVertex.get(key);
    if (cid === undefined) {
      cid = nextCanon++;
      seenVertex.set(key, cid);
    }
    canonIds[i] = cid;
  }
  if (nextCanon < 4) return false;

  const directedCounts = new Map<string, number>();
  const undirectedCounts = new Map<string, number>();
  let validTris = 0;
  for (let t = 0; t < triCount; t++) {
    const i0 = indices ? indices[t * 3]! : t * 3;
    const i1 = indices ? indices[t * 3 + 1]! : t * 3 + 1;
    const i2 = indices ? indices[t * 3 + 2]! : t * 3 + 2;
    if (i0 >= vCount || i1 >= vCount || i2 >= vCount) return false;
    const a = canonIds[i0]!;
    const b = canonIds[i1]!;
    const c = canonIds[i2]!;
    if (a === b || b === c || c === a) continue;
    validTris++;
    for (const [u, v] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const) {
      const dirKey = `${u}:${v}`;
      const curDir = (directedCounts.get(dirKey) ?? 0) + 1;
      if (curDir > 1) return false;
      directedCounts.set(dirKey, curDir);
      const lo = u < v ? u : v;
      const hi = u < v ? v : u;
      const undirKey = `${lo}:${hi}`;
      undirectedCounts.set(undirKey, (undirectedCounts.get(undirKey) ?? 0) + 1);
    }
  }
  if (validTris < 4 || undirectedCounts.size === 0) return false;
  for (const [undirKey, total] of undirectedCounts) {
    if (total !== 2) return false;
    const sep = undirKey.indexOf(':');
    const lo = undirKey.slice(0, sep);
    const hi = undirKey.slice(sep + 1);
    if (directedCounts.get(`${lo}:${hi}`) !== 1 || directedCounts.get(`${hi}:${lo}`) !== 1) return false;
  }
  return true;
}

function integrateClosedPolyhedronProps(
  vertices: Float32Array,
  indices: Uint32Array | null,
): ClosedPolyhedronProps | null {
  if (!isWatertightClosedMesh(vertices, indices)) return null;
  const triCount = indices ? Math.floor(indices.length / 3) : Math.floor(vertices.length / 9);
  const vCount = Math.floor(vertices.length / 3);

  let rx = 0,
    ry = 0,
    rz = 0;
  for (let i = 0; i < vCount; i++) {
    rx += vertices[i * 3]!;
    ry += vertices[i * 3 + 1]!;
    rz += vertices[i * 3 + 2]!;
  }
  rx /= vCount;
  ry /= vCount;
  rz /= vCount;

  let vol6 = 0;
  let cx24 = 0,
    cy24 = 0,
    cz24 = 0;
  let cxx120 = 0,
    cyy120 = 0,
    czz120 = 0;
  let cxy120 = 0,
    cxz120 = 0,
    cyz120 = 0;

  for (let t = 0; t < triCount; t++) {
    const idx0 = indices ? indices[t * 3]! : t * 3;
    const idx1 = indices ? indices[t * 3 + 1]! : t * 3 + 1;
    const idx2 = indices ? indices[t * 3 + 2]! : t * 3 + 2;
    const i0 = idx0 * 3;
    const i1 = idx1 * 3;
    const i2 = idx2 * 3;
    const ax = vertices[i0]! - rx,
      ay = vertices[i0 + 1]! - ry,
      az = vertices[i0 + 2]! - rz;
    const bx = vertices[i1]! - rx,
      by = vertices[i1 + 1]! - ry,
      bz = vertices[i1 + 2]! - rz;
    const cx = vertices[i2]! - rx,
      cy = vertices[i2 + 1]! - ry,
      cz = vertices[i2 + 2]! - rz;

    const det = ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
    vol6 += det;
    const sx = ax + bx + cx,
      sy = ay + by + cy,
      sz = az + bz + cz;
    cx24 += det * sx;
    cy24 += det * sy;
    cz24 += det * sz;

    cxx120 += det * (sx * sx + ax * ax + bx * bx + cx * cx);
    cyy120 += det * (sy * sy + ay * ay + by * by + cy * cy);
    czz120 += det * (sz * sz + az * az + bz * bz + cz * cz);
    cxy120 += det * (sx * sy + ax * ay + bx * by + cx * cy);
    cxz120 += det * (sx * sz + ax * az + bx * bz + cx * cz);
    cyz120 += det * (sy * sz + ay * az + by * bz + cy * cz);
  }

  const isInvertedWinding = vol6 < 0;
  const sign = isInvertedWinding ? -1 : 1;
  const volume = (sign * vol6) / 6;
  if (!(volume > 1e-9)) return null;

  const invV = 1 / volume;
  const comRelX = (sign * cx24) / (24 * volume);
  const comRelY = (sign * cy24) / (24 * volume);
  const comRelZ = (sign * cz24) / (24 * volume);

  const cxx = ((sign * cxx120) / 120) * invV - comRelX * comRelX;
  const cyy = ((sign * cyy120) / 120) * invV - comRelY * comRelY;
  const czz = ((sign * czz120) / 120) * invV - comRelZ * comRelZ;
  const cxy = ((sign * cxy120) / 120) * invV - comRelX * comRelY;
  const cxz = ((sign * cxz120) / 120) * invV - comRelX * comRelZ;
  const cyz = ((sign * cyz120) / 120) * invV - comRelY * comRelZ;

  const ixx = cyy + czz;
  const iyy = cxx + czz;
  const izz = cxx + cyy;
  if (!(ixx > 0 && iyy > 0 && izz > 0)) return null;

  return {
    volume,
    isInvertedWinding,
    centroid: [rx + comRelX, ry + comRelY, rz + comRelZ],
    unitTensor: [ixx, iyy, izz, -cxy, -cxz, -cyz],
  };
}

/** Signed volume of one closed BufferGeometry in its local frame (`0` for open shells). */
export function computeSignedGeometryVolume(geometry: THREE.BufferGeometry): number {
  const pos = geometry.getAttribute('position');
  if (!pos || pos.count < 3) return 0;
  const verts = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    verts[i * 3] = pos.getX(i);
    verts[i * 3 + 1] = pos.getY(i);
    verts[i * 3 + 2] = pos.getZ(i);
  }
  const idx = geometry.index ? Uint32Array.from(geometry.index.array as ArrayLike<number>) : null;
  const props = integrateClosedPolyhedronProps(verts, idx);
  if (!props) return 0;
  return props.isInvertedWinding ? -props.volume : props.volume;
}

const _v = new THREE.Vector3();

/**
 * Mass, center of mass and principal inertia of every visible closed solid mesh under `root`,
 * in `root`'s local frame via exact Mirtich/Eberly divergence-theorem polyhedral integration,
 * Steiner parallel-axis summation, and `@khr3/core`'s `jacobiPrincipalInertia`.
 */
export function computePolyhedralMassProperties(
  root: THREE.Object3D,
  densityResolver: (mesh: THREE.Mesh) => number = defaultSolidDensityResolver,
): PolyhedralMassResult {
  root.updateMatrixWorld(true);
  const invRoot = root.matrixWorld.clone().invert();
  const rel = new THREE.Matrix4();

  type Part = { m: number; c: THREE.Vector3; t: readonly [number, number, number, number, number, number] };
  const parts: Part[] = [];
  const meshVolumes: { name: string; signedVolumeM3: number; densityKgM3: number }[] = [];

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
    let cur: THREE.Object3D | null = obj;
    while (cur && cur !== root) {
      if (!cur.visible) return;
      cur = cur.parent;
    }
    const pos = obj.geometry.getAttribute('position');
    if (!pos || pos.count < 3) return;
    const density = densityResolver(obj);
    rel.multiplyMatrices(invRoot, obj.matrixWorld);
    const flip = rel.determinant() < 0;

    const verts = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      _v.fromBufferAttribute(pos, i).applyMatrix4(rel);
      verts[i * 3] = _v.x;
      verts[i * 3 + 1] = _v.y;
      verts[i * 3 + 2] = _v.z;
    }
    let idx: Uint32Array | null = null;
    if (obj.geometry.index) {
      idx = Uint32Array.from(obj.geometry.index.array as ArrayLike<number>);
      if (flip) {
        for (let i = 0; i + 2 < idx.length; i += 3) {
          const tmp = idx[i + 1]!;
          idx[i + 1] = idx[i + 2]!;
          idx[i + 2] = tmp;
        }
      }
    } else if (flip) {
      for (let i = 0; i + 8 < verts.length; i += 9) {
        const x = verts[i + 3]!,
          y = verts[i + 4]!,
          z = verts[i + 5]!;
        verts[i + 3] = verts[i + 6]!;
        verts[i + 4] = verts[i + 7]!;
        verts[i + 5] = verts[i + 8]!;
        verts[i + 6] = x;
        verts[i + 7] = y;
        verts[i + 8] = z;
      }
    }

    const props = integrateClosedPolyhedronProps(verts, idx);
    const signedVol = props ? (props.isInvertedWinding ? -props.volume : props.volume) : 0;
    meshVolumes.push({ name: obj.name || 'UnnamedMesh', signedVolumeM3: signedVol, densityKgM3: density });
    if (!(density > 0 && signedVol > 0 && props)) return;

    const m = density * signedVol;
    const [uxx, uyy, uzz, uxy, uxz, uyz] = props.unitTensor;
    parts.push({
      m,
      c: new THREE.Vector3(props.centroid[0], props.centroid[1], props.centroid[2]),
      t: [m * uxx, m * uyy, m * uzz, m * uxy, m * uxz, m * uyz],
    });
  });

  const totalMass = parts.reduce((s, p) => s + p.m, 0);
  if (!(totalMass > 1e-9)) {
    return {
      volumeM3: 0,
      massKg: 0.5,
      centerOfMass: [0, 0, 0],
      inertiaDiagonal: [0.005, 0.001, 0.005],
      inertiaOrientation: [0, 0, 0, 1],
      meshVolumes,
    };
  }

  const com = new THREE.Vector3();
  for (const p of parts) com.addScaledVector(p.c, p.m);
  com.divideScalar(totalMass);

  // Steiner parallel-axis sum about the combined COM.
  let ixx = 0,
    iyy = 0,
    izz = 0,
    ixy = 0,
    ixz = 0,
    iyz = 0;
  for (const p of parts) {
    const dx = p.c.x - com.x,
      dy = p.c.y - com.y,
      dz = p.c.z - com.z;
    ixx += p.t[0] + p.m * (dy * dy + dz * dz);
    iyy += p.t[1] + p.m * (dx * dx + dz * dz);
    izz += p.t[2] + p.m * (dx * dx + dy * dy);
    ixy += p.t[3] - p.m * dx * dy;
    ixz += p.t[4] - p.m * dx * dz;
    iyz += p.t[5] - p.m * dy * dz;
  }

  const { inertia, inertiaFrame } = jacobiPrincipalInertia(ixx, iyy, izz, ixy, ixz, iyz);
  const volumeM3 = meshVolumes.reduce(
    (s, v) => s + (v.densityKgM3 > 0 && v.signedVolumeM3 > 0 ? v.signedVolumeM3 : 0),
    0,
  );
  const r6 = (n: number) => Number(n.toFixed(6));
  const r4 = (n: number) => Number(n.toFixed(4));

  return {
    volumeM3,
    massKg: Number(totalMass.toFixed(4)),
    centerOfMass: [r4(com.x), r4(com.y), r4(com.z)],
    inertiaDiagonal: [
      Math.max(1e-6, r6(inertia[0])),
      Math.max(1e-6, r6(inertia[1])),
      Math.max(1e-6, r6(inertia[2])),
    ],
    inertiaOrientation: [r6(inertiaFrame[0]), r6(inertiaFrame[1]), r6(inertiaFrame[2]), r6(inertiaFrame[3])],
    meshVolumes,
  };
}
