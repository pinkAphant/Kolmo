import * as THREE from 'three';
import { SimplifyModifier } from 'three/examples/jsm/modifiers/SimplifyModifier.js';
import type { GlbDiagnosticReport, ImportedPart, Vec3 } from '../types/melee';

const MAX_SIMPLIFY_VERTICES = 60_000;

export interface SimplifyReport {
  before: number;
  after: number;
  simplified: number;
  skipped: string[];
}

export interface GlbTransform {
  offset: Vec3;
  rotationDeg: Vec3;
  scale: number;
}

export interface GuillotineReport {
  before: number;
  after: number;
  clippedMeshes: number;
  yRange: [number, number];
}

export interface MeleeSiBoundsReport {
  passed: boolean;
  lengthM: number;
  sizeM: [number, number, number];
  minM: number;
  maxM: number;
  message: string;
}

/**
 * Numeric SI metre Box3 gate for melee weapons (0.15 m – 2.20 m, zero visual 1m cube).
 */
export function validateMeleeSiBounds(
  root: THREE.Object3D,
  minM = 0.15,
  maxM = 2.2
): MeleeSiBoundsReport {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const size = new THREE.Vector3();
  if (!box.isEmpty()) box.getSize(size);
  const lengthM = Number(Math.max(size.x, size.y, size.z).toFixed(4));
  const passed = Number.isFinite(lengthM) && lengthM >= minM && lengthM <= maxM;
  const sizeM: [number, number, number] = [
    Number(size.x.toFixed(4)),
    Number(size.y.toFixed(4)),
    Number(size.z.toFixed(4)),
  ];
  return {
    passed,
    lengthM,
    sizeM,
    minM,
    maxM,
    message: passed
      ? `SI Box3 ${sizeM.map((v) => `${v.toFixed(2)}m`).join('×')} (within ${minM.toFixed(2)}m–${maxM.toFixed(2)}m)`
      : `SI Box3 ${lengthM.toFixed(2)}m out of ${minM.toFixed(2)}m–${maxM.toFixed(2)}m gate`,
  };
}

export function countGeometryTriangles(geometry: THREE.BufferGeometry): number {
  return Math.floor((geometry.index?.count ?? geometry.getAttribute('position')?.count ?? 0) / 3);
}

export function enumerateMeshes(root: THREE.Object3D): ImportedPart[] {
  const parts: ImportedPart[] = [];
  const box = new THREE.Box3();
  const size = new THREE.Vector3();
  root.updateMatrixWorld(true);
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const id = `part_${parts.length}`;
    object.userData.khrPartId = id;
    box.setFromObject(object);
    if (box.isEmpty()) size.set(0, 0, 0);
    else box.getSize(size);
    parts.push({
      id,
      name: object.name || `Mesh ${parts.length}`,
      triangles: countGeometryTriangles(object.geometry),
      visible: object.visible,
      removed: false,
      isGrip: false,
      supported: !(object instanceof THREE.SkinnedMesh),
      size: [size.x, size.y, size.z],
    });
  });
  return parts;
}

export function setPartVisibility(root: THREE.Object3D, ids: string[], visible: boolean): void {
  const targets = new Set(ids);
  root.traverse((object) => {
    if (object instanceof THREE.Mesh && targets.has(object.userData.khrPartId)) object.visible = visible;
  });
}

/** Return a non-indexed copy with zero-area faces removed; all vertex attributes are retained. */
export function cleanDegenerateTriangles(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  const position = geometry.getAttribute('position');
  const output = new THREE.BufferGeometry();
  if (!position) return output;

  const attributes = Object.entries(geometry.attributes).map(([name, attribute]) => ({
    name,
    attribute,
    values: [] as number[],
  }));
  const index = geometry.index;
  const triangleCount = countGeometryTriangles(geometry);
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();

  const readComponent = (attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, vertex: number, component: number) => {
    if (component === 0) return attribute.getX(vertex);
    if (component === 1) return attribute.getY(vertex);
    if (component === 2) return attribute.getZ(vertex);
    return attribute.getW(vertex);
  };

  for (let triangle = 0; triangle < triangleCount; triangle++) {
    const corners = [0, 1, 2].map((corner) => index ? index.getX(triangle * 3 + corner) : triangle * 3 + corner);
    a.fromBufferAttribute(position, corners[0]);
    b.fromBufferAttribute(position, corners[1]);
    c.fromBufferAttribute(position, corners[2]);
    ab.subVectors(b, a);
    ac.subVectors(c, a);
    if (ab.cross(ac).lengthSq() <= 1e-16) continue;

    for (const vertex of corners) {
      for (const entry of attributes) {
        for (let component = 0; component < entry.attribute.itemSize; component++) {
          entry.values.push(readComponent(entry.attribute, vertex, component));
        }
      }
    }
  }

  for (const entry of attributes) {
    output.setAttribute(entry.name, new THREE.Float32BufferAttribute(entry.values, entry.attribute.itemSize));
  }
  if (!output.getAttribute('normal') && output.getAttribute('position')?.count) output.computeVertexNormals();
  output.computeBoundingBox();
  output.computeBoundingSphere();
  return output;
}

function originalGeometry(mesh: THREE.Mesh): THREE.BufferGeometry {
  const existing = mesh.userData.khrOriginalGeometry as THREE.BufferGeometry | undefined;
  if (existing) return existing;
  mesh.userData.khrOriginalGeometry = mesh.geometry;
  return mesh.geometry;
}

export function simplifyStaticScene(root: THREE.Object3D, ratio: number): SimplifyReport {
  const modifier = new SimplifyModifier();
  const report: SimplifyReport = { before: 0, after: 0, simplified: 0, skipped: [] };
  const keepRatio = THREE.MathUtils.clamp(ratio, 0.1, 1);

  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const original = originalGeometry(object);
    const before = countGeometryTriangles(original);
    report.before += before;
    report.after += countGeometryTriangles(object.geometry);

    if (object instanceof THREE.SkinnedMesh) {
      report.skipped.push(`${object.name || object.userData.khrPartId}: skinned mesh`);
      return;
    }
    const position = original.getAttribute('position');
    if (!position || before < 24) {
      report.skipped.push(`${object.name || object.userData.khrPartId}: too few triangles`);
      return;
    }
    if (position.count > MAX_SIMPLIFY_VERTICES) {
      report.skipped.push(`${object.name || object.userData.khrPartId}: over ${MAX_SIMPLIFY_VERTICES.toLocaleString()} vertices`);
      return;
    }

    const removeCount = Math.floor(position.count * (1 - keepRatio));
    if (removeCount < 3) return;
    const simplified = modifier.modify(original, removeCount);
    const cleaned = cleanDegenerateTriangles(simplified);
    simplified.dispose();
    const after = countGeometryTriangles(cleaned);
    if (after < 4 || after >= before) {
      cleaned.dispose();
      report.skipped.push(`${object.name || object.userData.khrPartId}: no safe reduction`);
      return;
    }
    if (object.geometry !== original) object.geometry.dispose();
    object.geometry = cleaned;
    report.simplified++;
  });

  report.after = 0;
  root.traverse((object) => {
    if (object instanceof THREE.Mesh) report.after += countGeometryTriangles(object.geometry);
  });
  return report;
}

export function restoreOriginalScene(root: THREE.Object3D): void {
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const original = object.userData.khrOriginalGeometry as THREE.BufferGeometry | undefined;
    if (!original || object.geometry === original) return;
    object.geometry.dispose();
    object.geometry = original;
  });
}

const TEXTURE_SLOTS = [
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'emissiveMap',
  'aoMap',
  'alphaMap',
  'bumpMap',
  'specularMap',
  'clearcoatMap',
  'sheenColorMap',
] as const;

/**
 * Self-diagnosing X-ray inspection for an imported GLB scene:
 * reports mesh count, fused single-mesh status, triangles, unique textures,
 * file size, longest axis, and exact 90° snap to stand the asset along +Y.
 */
export function inspectImportedGlb(
  root: THREE.Object3D,
  fileBytes = 0,
): GlbDiagnosticReport {
  root.updateMatrixWorld(true);
  const si = validateMeleeSiBounds(root, 0.15, 2.2);
  let meshCount = 0;
  let totalTriangles = 0;
  const textures = new Set<THREE.Texture>();

  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    meshCount++;
    totalTriangles += countGeometryTriangles(object.geometry);
    const mats = Array.isArray(object.material) ? object.material : [object.material];
    for (const mat of mats) {
      if (!mat) continue;
      const record = mat as unknown as Record<string, unknown>;
      for (const slot of TEXTURE_SLOTS) {
        const tex = record[slot];
        if (tex instanceof THREE.Texture) textures.add(tex);
      }
    }
  });

  const [sx, sy, sz] = si.sizeM;
  let longestAxis: 'X' | 'Y' | 'Z' = 'Y';
  let recommendedRotationDeg: Vec3 = [0, 0, 0];
  if (sx >= sy && sx >= sz) {
    longestAxis = 'X';
    recommendedRotationDeg = [0, 0, 90];
  } else if (sz >= sx && sz >= sy) {
    longestAxis = 'Z';
    recommendedRotationDeg = [-90, 0, 0];
  }

  return {
    meshCount,
    isSingleMesh: meshCount === 1,
    totalTriangles,
    textureCount: textures.size,
    fileBytes,
    sizeM: si.sizeM,
    lengthM: si.lengthM,
    longestAxis,
    recommendedRotationDeg,
    siPassed: si.passed,
    siMessage: si.message,
  };
}

export function buildGlbWrapperMatrix(transform: GlbTransform): THREE.Matrix4 {
  const euler = new THREE.Euler(
    THREE.MathUtils.degToRad(transform.rotationDeg[0]),
    THREE.MathUtils.degToRad(transform.rotationDeg[1]),
    THREE.MathUtils.degToRad(transform.rotationDeg[2]),
    'XYZ',
  );
  const quat = new THREE.Quaternion().setFromEuler(euler);
  return new THREE.Matrix4().compose(
    new THREE.Vector3(...transform.offset),
    quat,
    new THREE.Vector3(transform.scale, transform.scale, transform.scale),
  );
}

/**
 * Compute the aligned weapon-space [minY, maxY] span of `root` under `transform`
 * using each mesh's preserved original geometry so the cut slider stays stable.
 */
export function computeAlignedYRange(
  root: THREE.Object3D,
  transform: GlbTransform,
): [number, number] {
  root.updateMatrixWorld(true);
  const wrapper = buildGlbWrapperMatrix(transform);
  const mat = new THREE.Matrix4();
  const pt = new THREE.Vector3();
  let minY = Infinity;
  let maxY = -Infinity;

  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const geom = (object.userData.khrOriginalGeometry as THREE.BufferGeometry | undefined) ?? object.geometry;
    const pos = geom.getAttribute('position');
    if (!pos || pos.count === 0) return;
    mat.multiplyMatrices(wrapper, object.matrixWorld);
    for (let i = 0; i < pos.count; i++) {
      pt.fromBufferAttribute(pos, i).applyMatrix4(mat);
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    }
  });

  if (!Number.isFinite(minY) || !Number.isFinite(maxY)) return [-0.5, 0.5];
  return [Number(minY.toFixed(4)), Number(maxY.toFixed(4))];
}

function readAttrComponents(
  attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
  vertexIndex: number,
): number[] {
  const out: number[] = [];
  for (let c = 0; c < attr.itemSize; c++) {
    if (c === 0) out.push(attr.getX(vertexIndex));
    else if (c === 1) out.push(attr.getY(vertexIndex));
    else if (c === 2) out.push(attr.getZ(vertexIndex));
    else out.push(attr.getW(vertexIndex));
  }
  return out;
}

/**
 * Exact Sutherland–Hodgman triangle clipping against `plane`:
 * keeps the half-space `plane.distanceToPoint(p) >= 0`, linearly interpolating
 * every vertex attribute (position, normal, uv, tangent, color) along cut edges.
 */
export function clipGeometryBelowPlane(
  geometry: THREE.BufferGeometry,
  plane: THREE.Plane,
): THREE.BufferGeometry {
  const posAttr = geometry.getAttribute('position');
  const output = new THREE.BufferGeometry();
  if (!posAttr || posAttr.count === 0) return output;

  const attrEntries = Object.entries(geometry.attributes).map(([name, attr]) => ({
    name,
    attr,
    itemSize: attr.itemSize,
    values: [] as number[],
  }));
  const index = geometry.index;
  const triCount = countGeometryTriangles(geometry);
  const eps = 1e-6;

  interface ClipVertex {
    pos: THREE.Vector3;
    dist: number;
    attrs: number[][];
  }

  const makeVertex = (vIdx: number): ClipVertex => {
    const pos = new THREE.Vector3().fromBufferAttribute(posAttr, vIdx);
    return {
      pos,
      dist: plane.distanceToPoint(pos),
      attrs: attrEntries.map((entry) => readAttrComponents(entry.attr, vIdx)),
    };
  };

  const lerpVertex = (a: ClipVertex, b: ClipVertex): ClipVertex => {
    const denom = a.dist - b.dist;
    const t = Math.abs(denom) > 1e-12 ? THREE.MathUtils.clamp(a.dist / denom, 0, 1) : 0.5;
    const pos = new THREE.Vector3().lerpVectors(a.pos, b.pos, t);
    const attrs = attrEntries.map((entry, idx) => {
      const av = a.attrs[idx];
      const bv = b.attrs[idx];
      const res = new Array<number>(entry.itemSize);
      for (let c = 0; c < entry.itemSize; c++) {
        res[c] = av[c] + (bv[c] - av[c]) * t;
      }
      if (entry.name === 'normal' && entry.itemSize === 3) {
        const len = Math.hypot(res[0], res[1], res[2]);
        if (len > 1e-8) {
          res[0] /= len;
          res[1] /= len;
          res[2] /= len;
        }
      }
      return res;
    });
    return { pos, dist: 0, attrs };
  };

  const emitTri = (v0: ClipVertex, v1: ClipVertex, v2: ClipVertex) => {
    const ab = new THREE.Vector3().subVectors(v1.pos, v0.pos);
    const ac = new THREE.Vector3().subVectors(v2.pos, v0.pos);
    if (ab.cross(ac).lengthSq() <= 1e-16) return;
    for (const v of [v0, v1, v2]) {
      for (let i = 0; i < attrEntries.length; i++) {
        const vals = v.attrs[i];
        for (let c = 0; c < vals.length; c++) {
          attrEntries[i].values.push(vals[c]);
        }
      }
    }
  };

  for (let t = 0; t < triCount; t++) {
    const i0 = index ? index.getX(t * 3) : t * 3;
    const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;
    const poly = [makeVertex(i0), makeVertex(i1), makeVertex(i2)];

    // Fast-path: all outside
    if (poly[0].dist < -eps && poly[1].dist < -eps && poly[2].dist < -eps) continue;
    // Fast-path: all inside
    if (poly[0].dist >= -eps && poly[1].dist >= -eps && poly[2].dist >= -eps) {
      emitTri(poly[0], poly[1], poly[2]);
      continue;
    }

    const clipped: ClipVertex[] = [];
    for (let i = 0; i < 3; i++) {
      const curr = poly[i];
      const next = poly[(i + 1) % 3];
      const currIn = curr.dist >= -eps;
      const nextIn = next.dist >= -eps;
      if (currIn) clipped.push(curr);
      if (currIn !== nextIn) clipped.push(lerpVertex(curr, next));
    }

    if (clipped.length === 3) {
      emitTri(clipped[0], clipped[1], clipped[2]);
    } else if (clipped.length === 4) {
      emitTri(clipped[0], clipped[1], clipped[2]);
      emitTri(clipped[0], clipped[2], clipped[3]);
    }
  }

  for (const entry of attrEntries) {
    output.setAttribute(entry.name, new THREE.Float32BufferAttribute(entry.values, entry.itemSize));
  }
  if (!output.getAttribute('normal') && output.getAttribute('position')?.count) {
    output.computeVertexNormals();
  }
  output.computeBoundingBox();
  output.computeBoundingSphere();
  return output;
}

/**
 * Non-destructive Y-plane handle guillotine:
 * clips every non-skinned mesh in `root` from its preserved original geometry,
 * removing all geometry below `cutY` in aligned weapon space while keeping UVs and materials intact.
 */
export function clipSceneBelowY(
  root: THREE.Object3D,
  cutY: number,
  transform: GlbTransform,
): GuillotineReport {
  root.updateMatrixWorld(true);
  const wrapper = buildGlbWrapperMatrix(transform);
  const worldPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -cutY);
  const meshToAligned = new THREE.Matrix4();
  const alignedToMesh = new THREE.Matrix4();
  const localPlane = new THREE.Plane();

  let before = 0;
  let after = 0;
  let clippedMeshes = 0;

  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const orig = originalGeometry(object);
    const origTris = countGeometryTriangles(orig);
    before += origTris;
    if (object instanceof THREE.SkinnedMesh) {
      after += countGeometryTriangles(object.geometry);
      return;
    }

    meshToAligned.multiplyMatrices(wrapper, object.matrixWorld);
    alignedToMesh.copy(meshToAligned).invert();
    localPlane.copy(worldPlane).applyMatrix4(alignedToMesh);

    const clipped = clipGeometryBelowPlane(orig, localPlane);
    if (object.geometry !== orig) object.geometry.dispose();
    object.geometry = clipped;
    const nextTris = countGeometryTriangles(clipped);
    after += nextTris;
    if (nextTris < origTris) clippedMeshes++;
  });

  const yRange = computeAlignedYRange(root, transform);
  return { before, after, clippedMeshes, yRange };
}
