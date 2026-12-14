import * as THREE from 'three';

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

function isWatertightClosedMesh(
  vertices: Float32Array,
  indices: Uint32Array | null,
  exactVertexKey = false,
): boolean {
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
    const key = exactVertexKey
      ? `${vx},${vy},${vz}`
      : `${Math.round(vx * 1e5)},${Math.round(vy * 1e5)},${Math.round(vz * 1e5)}`;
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
    izz = 0;
  for (const p of parts) {
    const dx = p.c.x - com.x,
      dy = p.c.y - com.y,
      dz = p.c.z - com.z;
    ixx += p.t[0] + p.m * (dy * dy + dz * dz);
    iyy += p.t[1] + p.m * (dx * dx + dz * dz);
    izz += p.t[2] + p.m * (dx * dx + dy * dy);
  }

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
      Math.max(1e-6, r6(ixx)),
      Math.max(1e-6, r6(iyy)),
      Math.max(1e-6, r6(izz)),
    ],
    inertiaOrientation: [0, 0, 0, 1],
    meshVolumes,
  };
}

export interface PartMassItem {
  massKg: number;
  center: [number, number, number];
  articulated?: boolean;
  name?: string;
}

export interface MassSummary {
  totalMassKg: number;
  chassisMassKg: number;
  centerOfMass: [number, number, number];
  /** Explicit design-constraint adjustments applied to requested part masses. */
  clampWarnings?: string[];
}

export interface ChassisColliderBox {
  name: string;
  size: [number, number, number];
  center: [number, number, number];
  rotation?: [number, number, number];
}

export interface MeshMassProperties {
  center: [number, number, number];
  massKg: number;
  volumeM3: number;
  areaM2: number;
  closedMeshCount: number;
  openMeshCount: number;
}

export interface MassIntegrationOptions {
  /** Physical thickness used only for open paper-shell surfaces. */
  shellThicknessM?: number;
  /** Common material density used to combine solid and open-shell submeshes. */
  densityKgPerM3?: number;
}

export interface MeasuredMeshMassProperties {
  center: [number, number, number];
  closed: boolean;
  volumeM3: number;
  surfaceAreaM2: number;
  /** Geometric mass weight at unit density, including open-shell thickness. */
  massWeightM3: number;
}

const MIN_COLLIDER_EXTENT_M = 1e-4;

export function computeCompositeMass(parts: readonly PartMassItem[]): MassSummary {
  if (parts.length === 0) throw new Error('computeCompositeMass: vehicle has no mass parts');

  const clampWarnings: string[] = [];
  const resolved = parts.map((part, index) => {
    const label = part.name ?? `part ${index + 1}`;
    if (!Number.isFinite(part.massKg)) throw new Error(`computeCompositeMass: ${label} has non-finite mass`);
    if (!part.center.every(Number.isFinite)) throw new Error(`computeCompositeMass: ${label} has a non-finite center`);
    const massKg = Math.max(0.05, part.massKg);
    if (massKg !== part.massKg) clampWarnings.push(`${label}: mass clamped from ${part.massKg} kg to ${massKg} kg`);
    return { ...part, massKg };
  });

  const totalMass = resolved.reduce((sum, part) => sum + part.massKg, 0);
  const nonArticulated = resolved.filter((part) => !part.articulated);
  const bodyParts = nonArticulated.length > 0 ? nonArticulated : resolved;
  const bodyMass = bodyParts.reduce((sum, part) => sum + part.massKg, 0);
  const chassisMass = Math.max(50, nonArticulated.length > 0 ? bodyMass : totalMass);
  if (nonArticulated.length > 0 && chassisMass !== bodyMass) {
    clampWarnings.push(`Chassis: mass clamped from ${bodyMass} kg to ${chassisMass} kg`);
  }
  if (!Number.isFinite(totalMass) || !Number.isFinite(chassisMass) || totalMass <= 0 || chassisMass <= 0) {
    throw new Error('computeCompositeMass: vehicle has no finite positive-mass parts');
  }

  const center: [number, number, number] = [0, 0, 0];
  for (const part of bodyParts) {
    for (let axis = 0; axis < 3; axis++) center[axis]! += part.massKg * part.center[axis]!;
  }
  for (let axis = 0; axis < 3; axis++) center[axis]! /= bodyMass;

  return {
    totalMassKg: totalMass,
    chassisMassKg: chassisMass,
    centerOfMass: center,
    ...(clampWarnings.length > 0 ? { clampWarnings } : {}),
  };
}

function isGeometryClosed(geometry: THREE.BufferGeometry): boolean {
  const pos = geometry.attributes.position as THREE.BufferAttribute | undefined;
  if (!pos || pos.count < 3) return false;
  const verts = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    verts[i * 3] = pos.getX(i);
    verts[i * 3 + 1] = pos.getY(i);
    verts[i * 3 + 2] = pos.getZ(i);
  }
  const idx = geometry.index ? Uint32Array.from(geometry.index.array as ArrayLike<number>) : null;
  return isWatertightClosedMesh(verts, idx, true);
}

/**
 * Integrates each mesh in `root` local space. Closed, consistently wound solids use signed tetrahedron
 * volume and first moments after the complete affine world transform. Open panels
 * use exact triangle area/centroids and an explicit shell-thickness mass model.
 */
export function integrateObjectMassProperties(
  obj: THREE.Object3D,
  root: THREE.Object3D,
  options: MassIntegrationOptions = {},
): MeshMassProperties | null {
  const shellThicknessM = options.shellThicknessM ?? 0.02;
  const densityKgPerM3 = options.densityKgPerM3 ?? 1;
  if (!Number.isFinite(shellThicknessM) || shellThicknessM <= 0) {
    throw new Error('integrateObjectMassProperties: shellThicknessM must be finite and positive');
  }
  if (!Number.isFinite(densityKgPerM3) || densityKgPerM3 <= 0) {
    throw new Error('integrateObjectMassProperties: densityKgPerM3 must be finite and positive');
  }

  root.updateWorldMatrix(true, true);
  const invRoot = root.matrixWorld.clone().invert();
  const relative = new THREE.Matrix4();
  const a = new THREE.Vector3(),
    b = new THREE.Vector3(),
    c = new THREE.Vector3();
  const ab = new THREE.Vector3(),
    ac = new THREE.Vector3(),
    cross = new THREE.Vector3();

  let integratedMass = 0;
  let volumeM3 = 0;
  let areaM2 = 0;
  let closedMeshCount = 0;
  let openMeshCount = 0;
  const weightedCenter = new THREE.Vector3();

  obj.traverse((child) => {
    if (!(child instanceof THREE.Mesh) || !child.geometry) return;
    const position = child.geometry.attributes.position as THREE.BufferAttribute | undefined;
    if (!position || position.count < 3) return;
    const index = child.geometry.index ?? null;
    const count = Math.floor((index?.count ?? position.count) / 3) * 3;
    if (count === 0) return;
    relative.multiplyMatrices(invRoot, child.matrixWorld);

    const closed = isGeometryClosed(child.geometry);
    let signedVolume6 = 0;
    const volumeMoment = new THREE.Vector3();
    let area = 0;
    const areaMoment = new THREE.Vector3();

    for (let i = 0; i < count; i += 3) {
      const ia = index ? index.getX(i) : i;
      const ib = index ? index.getX(i + 1) : i + 1;
      const ic = index ? index.getX(i + 2) : i + 2;
      for (const vertexIndex of [ia, ib, ic]) {
        if (
          !Number.isFinite(position.getX(vertexIndex)) ||
          !Number.isFinite(position.getY(vertexIndex)) ||
          !Number.isFinite(position.getZ(vertexIndex))
        ) {
          throw new Error(
            `integrateObjectMassProperties: mesh "${child.name || child.uuid}" has a non-finite vertex at index ${vertexIndex}`,
          );
        }
      }
      a.fromBufferAttribute(position, ia).applyMatrix4(relative);
      b.fromBufferAttribute(position, ib).applyMatrix4(relative);
      c.fromBufferAttribute(position, ic).applyMatrix4(relative);

      cross.crossVectors(b, c);
      const tetra6 = a.dot(cross);
      signedVolume6 += tetra6;
      volumeMoment.x += (tetra6 * (a.x + b.x + c.x)) / 4;
      volumeMoment.y += (tetra6 * (a.y + b.y + c.y)) / 4;
      volumeMoment.z += (tetra6 * (a.z + b.z + c.z)) / 4;

      ab.subVectors(b, a);
      ac.subVectors(c, a);
      cross.crossVectors(ab, ac);
      const triangleArea = cross.length() * 0.5;
      area += triangleArea;
      areaMoment.x += (triangleArea * (a.x + b.x + c.x)) / 3;
      areaMoment.y += (triangleArea * (a.y + b.y + c.y)) / 3;
      areaMoment.z += (triangleArea * (a.z + b.z + c.z)) / 3;
    }

    const signedVolume = signedVolume6 / 6;
    areaM2 += area;
    const useSolid = closed && Math.abs(signedVolume) > 1e-12;
    const meshMass = useSolid ? Math.abs(signedVolume) * densityKgPerM3 : area * shellThicknessM * densityKgPerM3;
    if (!Number.isFinite(meshMass) || meshMass <= 1e-12) return;

    if (useSolid) {
      volumeM3 += Math.abs(signedVolume);
      closedMeshCount++;
      const solidMass = Math.abs(signedVolume) * densityKgPerM3;
      weightedCenter.x += solidMass * (volumeMoment.x / signedVolume6);
      weightedCenter.y += solidMass * (volumeMoment.y / signedVolume6);
      weightedCenter.z += solidMass * (volumeMoment.z / signedVolume6);
    } else {
      openMeshCount++;
      weightedCenter.addScaledVector(areaMoment, shellThicknessM * densityKgPerM3);
    }
    integratedMass += meshMass;
  });

  if (!Number.isFinite(integratedMass) || integratedMass <= 1e-12) return null;
  return {
    center: [weightedCenter.x / integratedMass, weightedCenter.y / integratedMass, weightedCenter.z / integratedMass],
    massKg: integratedMass,
    volumeM3,
    areaM2,
    closedMeshCount,
    openMeshCount,
  };
}

/** Single-call measurement API used by assembly checks and numerical tests. */
export function measureMeshMassProperties(
  obj: THREE.Object3D,
  root: THREE.Object3D,
  shellThicknessM = 0.02,
): MeasuredMeshMassProperties | null {
  const measured = integrateObjectMassProperties(obj, root, { shellThicknessM });
  if (!measured) return null;
  return {
    center: measured.center,
    closed: measured.closedMeshCount > 0 && measured.openMeshCount === 0,
    volumeM3: measured.volumeM3,
    surfaceAreaM2: measured.areaM2,
    massWeightM3: measured.massKg,
  };
}

/** Center of one assigned mass bucket in `root` local space. */
export function volumeCentroid(obj: THREE.Object3D, root: THREE.Object3D): [number, number, number] | null {
  return integrateObjectMassProperties(obj, root)?.center ?? null;
}

export function buildCompoundCollidersFromObject(
  chassisRoot: THREE.Object3D,
  _maxWheelR: number,
  skipSubtree?: (obj: THREE.Object3D) => boolean,
): ChassisColliderBox[] {
  chassisRoot.updateWorldMatrix(true, true);
  const invRoot = chassisRoot.matrixWorld.clone().invert();
  const relative = new THREE.Matrix4();
  const vertex = new THREE.Vector3();
  const output: ChassisColliderBox[] = [];
  const claimedNames = new Set<string>();

  const walk = (obj: THREE.Object3D): void => {
    if (skipSubtree?.(obj)) return;
    if (obj instanceof THREE.Mesh && obj.geometry) {
      const position = obj.geometry.attributes.position as THREE.BufferAttribute | undefined;
      if (position && position.count > 0) {
        relative.multiplyMatrices(invRoot, obj.matrixWorld);
        const bounds = new THREE.Box3();
        for (let i = 0; i < position.count; i++) {
          if (
            !Number.isFinite(position.getX(i)) ||
            !Number.isFinite(position.getY(i)) ||
            !Number.isFinite(position.getZ(i))
          ) {
            throw new Error(
              `buildCompoundCollidersFromObject: mesh "${obj.name || obj.uuid}" has a non-finite vertex at index ${i}`,
            );
          }
          bounds.expandByPoint(vertex.fromBufferAttribute(position, i).applyMatrix4(relative));
        }
        if (!bounds.isEmpty()) {
          const center = bounds.getCenter(new THREE.Vector3());
          const size = bounds.getSize(new THREE.Vector3());
          const baseName = `Chassis_Col_${obj.name || `Mesh_${output.length + 1}`}`;
          let name = baseName;
          let suffix = 2;
          while (claimedNames.has(name)) name = `${baseName}_${suffix++}`;
          claimedNames.add(name);
          output.push({
            name,
            size: [
              Math.max(MIN_COLLIDER_EXTENT_M, size.x),
              Math.max(MIN_COLLIDER_EXTENT_M, size.y),
              Math.max(MIN_COLLIDER_EXTENT_M, size.z),
            ],
            center: [center.x, center.y, center.z],
          });
        }
      }
    }
    for (const child of obj.children) walk(child);
  };
  walk(chassisRoot);

  if (output.length === 0) {
    throw new Error(
      `buildCompoundCollidersFromObject: chassis "${chassisRoot.name || chassisRoot.uuid}" has no finite mesh vertices after articulated/wheel exclusions`,
    );
  }
  return output;
}

export interface LumpedBoxMassItem {
  readonly massKg: number;
  readonly position: readonly [number, number, number];
  readonly size: readonly [number, number, number];
}

export interface CompositeLumpedMassProperties {
  readonly massKg: number;
  readonly centerOfMass: [number, number, number];
  readonly principalAngularInertia: [number, number, number];
  readonly inertiaDiagonal: [number, number, number];
}

/**
 * Aggregates lumped box mass items via exact box principal inertia + Steiner parallel-axis shift.
 */
export function compositeMassProperties(
  items: readonly LumpedBoxMassItem[],
): CompositeLumpedMassProperties {
  if (
    items.length === 0 ||
    items.some(
      (item) =>
        !Number.isFinite(item.massKg) ||
        !(item.massKg > 0) ||
        !item.position.every(Number.isFinite),
    )
  ) {
    throw new Error('Composite mass requires finite positive masses and positions');
  }
  if (
    items.some((item) => !item.size.every((dimension) => Number.isFinite(dimension) && dimension >= 0))
  ) {
    throw new Error('Composite mass requires finite nonnegative dimensions');
  }
  const massKg = items.reduce((sum, item) => sum + item.massKg, 0);
  const centerOfMass = [0, 1, 2].map(
    (axis) => items.reduce((sum, item) => sum + item.massKg * item.position[axis]!, 0) / massKg,
  ) as [number, number, number];
  let ixx = 0;
  let iyy = 0;
  let izz = 0;
  for (const item of items) {
    const [sx, sy, sz] = item.size;
    const dx = item.position[0] - centerOfMass[0];
    const dy = item.position[1] - centerOfMass[1];
    const dz = item.position[2] - centerOfMass[2];
    const k = item.massKg / 12;
    ixx += k * (sy * sy + sz * sz) + item.massKg * (dy * dy + dz * dz);
    iyy += k * (sx * sx + sz * sz) + item.massKg * (dx * dx + dz * dz);
    izz += k * (sx * sx + sy * sy) + item.massKg * (dx * dx + dy * dy);
  }
  const diag: [number, number, number] = [
    Math.max(ixx, 1e-4),
    Math.max(iyy, 1e-4),
    Math.max(izz, 1e-4),
  ];
  return {
    massKg,
    centerOfMass,
    principalAngularInertia: diag,
    inertiaDiagonal: diag,
  };
}

export function computePrincipalInertiaDiagonal(
  massKg: number,
  extents: [number, number, number],
  shape: 'box' | 'cylinder' | 'capsule' = 'box',
): [number, number, number] {
  const [sx, sy, sz] = extents;
  if (shape === 'cylinder') {
    const r = Math.max(1e-4, Math.min(sx, sz) * 0.5);
    const h = Math.max(0, sy);
    const iy = 0.5 * massKg * r * r;
    const ixz = (massKg / 12) * (3 * r * r + h * h);
    return [
      Number(Math.max(1e-6, ixz).toFixed(6)),
      Number(Math.max(1e-6, iy).toFixed(6)),
      Number(Math.max(1e-6, ixz).toFixed(6)),
    ];
  }
  if (shape === 'capsule') {
    const r = Math.max(1e-4, Math.min(sx, sz) * 0.5);
    const h = Math.max(0, sy - 2 * r);
    const cylVol = Math.PI * r * r * h;
    const sphVol = (4 / 3) * Math.PI * r * r * r;
    const totalVol = Math.max(1e-12, cylVol + sphVol);
    const fc = cylVol / totalVol;
    const fh = sphVol / totalVol;
    const iy = massKg * (0.5 * fc * r * r + 0.4 * fh * r * r);
    const ixz = massKg * (fc * ((h * h) / 12 + 0.25 * r * r) + fh * (0.4 * r * r + 0.25 * h * h + 0.375 * h * r));
    return [
      Number(Math.max(1e-6, ixz).toFixed(6)),
      Number(Math.max(1e-6, iy).toFixed(6)),
      Number(Math.max(1e-6, ixz).toFixed(6)),
    ];
  }
  const k = massKg / 12;
  return [
    Number(Math.max(1e-6, k * (sy * sy + sz * sz)).toFixed(6)),
    Number(Math.max(1e-6, k * (sx * sx + sz * sz)).toFixed(6)),
    Number(Math.max(1e-6, k * (sx * sx + sy * sy)).toFixed(6)),
  ];
}
