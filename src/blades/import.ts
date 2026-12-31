import * as THREE from 'three';
import { SimplifyModifier } from 'three/examples/jsm/modifiers/SimplifyModifier.js';
import {
    buildClipTransformMatrix,
    clipGeometryBelowPlane,
    clipSceneBelowY,
    computeAlignedSceneYRange,
    countBufferGeometryTriangles,
    restoreUnclippedScene,
    type ScenePlaneClipReport,
} from '@khr3/cad/fabrication';
import type { GlbDiagnosticReport, ImportedPart, MeleeVec3 } from './types.ts';

const MAX_SIMPLIFY_VERTICES = 60_000;

export interface SimplifyReport {
  before: number;
  after: number;
  simplified: number;
  skipped: string[];
}

export interface GlbTransform {
  offset: MeleeVec3;
  rotationDeg: MeleeVec3;
  scale: number;
}

export interface AlignedGlbTransformResult extends GlbTransform {
  yRange: [number, number];
  recommendedCutY: number;
}

export type GuillotineReport = ScenePlaneClipReport;

export interface MeleeSiBoundsReport {
  passed: boolean;
  lengthM: number;
  sizeM: [number, number, number];
  minM: number;
  maxM: number;
  message: string;
}

export {
  clipGeometryBelowPlane,
  clipSceneBelowY,
  countBufferGeometryTriangles as countGeometryTriangles,
};

/**
 * Numeric SI meter Box3 gate for melee weapons (0.15 m – 2.20 m, zero visual 1m cube).
 */
export function validateMeleeSiBounds(
  root: THREE.Object3D,
  minM = 0.15,
  maxM = 2.2,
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
      triangles: countBufferGeometryTriangles(object.geometry),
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

/** Return a non-indexed copy with zero-area faces removed; all vertex attributes, typed arrays, `.normalized` flags, and material groups are retained. */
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
  const totalVerts = index ? index.count : position.count;
  const triangleCount = countBufferGeometryTriangles(geometry);
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();

  const readRawComponent = (
    attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
    vertex: number,
    component: number,
  ): number => {
    if (attribute instanceof THREE.InterleavedBufferAttribute) {
      return attribute.data.array[vertex * attribute.data.stride + attribute.offset + component] ?? 0;
    }
    return attribute.array[vertex * attribute.itemSize + component] ?? 0;
  };

  let outVertCount = 0;
  const processTriangleRange = (startTri: number, endTri: number): void => {
    for (let triangle = startTri; triangle < endTri; triangle++) {
      const i0 = index ? index.getX(triangle * 3) : triangle * 3;
      const i1 = index ? index.getX(triangle * 3 + 1) : triangle * 3 + 1;
      const i2 = index ? index.getX(triangle * 3 + 2) : triangle * 3 + 2;
      a.fromBufferAttribute(position, i0);
      b.fromBufferAttribute(position, i1);
      c.fromBufferAttribute(position, i2);
      ab.subVectors(b, a);
      ac.subVectors(c, a);
      if (ab.cross(ac).lengthSq() <= 1e-16) continue;

      for (const entry of attributes) {
        const { attribute, values } = entry;
        const size = attribute.itemSize;
        for (let component = 0; component < size; component++) values.push(readRawComponent(attribute, i0, component));
        for (let component = 0; component < size; component++) values.push(readRawComponent(attribute, i1, component));
        for (let component = 0; component < size; component++) values.push(readRawComponent(attribute, i2, component));
      }
      outVertCount += 3;
    }
  };

  if (geometry.groups.length > 0) {
    for (const grp of geometry.groups) {
      const startVert = Math.max(0, grp.start);
      const endVert = Math.min(totalVerts, startVert + (Number.isFinite(grp.count) ? grp.count : totalVerts));
      const startTri = Math.floor(startVert / 3);
      const endTri = Math.min(triangleCount, Math.floor(endVert / 3));
      const outStart = outVertCount;
      processTriangleRange(startTri, endTri);
      if (outVertCount > outStart) {
        output.addGroup(outStart, outVertCount - outStart, grp.materialIndex);
      }
    }
  } else {
    processTriangleRange(0, triangleCount);
  }

  for (const entry of attributes) {
    const src = entry.attribute;
    const srcArray = src instanceof THREE.InterleavedBufferAttribute ? src.data.array : src.array;
    const TypedCtor = srcArray.constructor as new (length: number) => THREE.TypedArray;
    const typed = new TypedCtor(entry.values.length);
    for (let i = 0; i < entry.values.length; i++) typed[i] = entry.values[i]!;
    output.setAttribute(entry.name, new THREE.BufferAttribute(typed, src.itemSize, src.normalized));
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

export async function simplifyStaticScene(root: THREE.Object3D, ratio: number): Promise<SimplifyReport> {
  const modifier = new SimplifyModifier();
  const report: SimplifyReport = { before: 0, after: 0, simplified: 0, skipped: [] };
  const keepRatio = THREE.MathUtils.clamp(ratio, 0.1, 1);

  const meshes: THREE.Mesh[] = [];
  root.traverse(object => { if (object instanceof THREE.Mesh) meshes.push(object); });
  for (const object of meshes) {
    const original = originalGeometry(object);
    const before = countBufferGeometryTriangles(original);
    report.before += before;
    report.after += countBufferGeometryTriangles(object.geometry);

    if (object instanceof THREE.SkinnedMesh) {
      report.skipped.push(`${object.name || object.userData.khrPartId}: skinned mesh`);
      continue;
    }
    const position = original.getAttribute('position');
    if (!position || before < 24) {
      report.skipped.push(`${object.name || object.userData.khrPartId}: too few triangles`);
      continue;
    }
    if (position.count > MAX_SIMPLIFY_VERTICES) {
      report.skipped.push(`${object.name || object.userData.khrPartId}: over ${MAX_SIMPLIFY_VERTICES.toLocaleString()} vertices`);
      continue;
    }

    const removeCount = Math.floor(position.count * (1 - keepRatio));
    if (removeCount < 3) {
      if (object.geometry !== original) {
        object.geometry.dispose();
        object.geometry = original;
      }
      continue;
    }
    const simplified = await modifier.modify(original, removeCount);
    const cleaned = cleanDegenerateTriangles(simplified);
    simplified.dispose();
    const after = countBufferGeometryTriangles(cleaned);
    if (after < 4 || after >= before) {
      cleaned.dispose();
      report.skipped.push(`${object.name || object.userData.khrPartId}: no safe reduction`);
      continue;
    }
    if (object.geometry !== original) object.geometry.dispose();
    object.geometry = cleaned;
    report.simplified++;
  }

  report.after = 0;
  root.traverse((object) => {
    if (object instanceof THREE.Mesh) report.after += countBufferGeometryTriangles(object.geometry);
  });
  return report;
}

export function restoreOriginalScene(root: THREE.Object3D): void {
  restoreUnclippedScene(root);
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
    totalTriangles += countBufferGeometryTriangles(object.geometry);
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
  let recommendedRotationDeg: MeleeVec3 = [0, 0, 0];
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
  return buildClipTransformMatrix(transform);
}

export function computeAlignedYRange(
  root: THREE.Object3D,
  transform: GlbTransform,
): [number, number] {
  return computeAlignedSceneYRange(root, transform);
}

/**
 * Computes an automatic uniform SI normalization scale when an imported weapon fails the SI length gate.
 */
export function computeAutoNormalizeScale(
  diagnostics: Pick<GlbDiagnosticReport, 'siPassed' | 'lengthM'>,
  targetLengthM = 0.9,
): number {
  if (diagnostics.siPassed || !(diagnostics.lengthM > 0)) return 1;
  return Number((targetLengthM / diagnostics.lengthM).toFixed(3));
}

/**
 * Computes the exact `{ offset, rotationDeg, scale, yRange, recommendedCutY }` wrapper transform
 * that snaps an imported weapon's longest axis onto `+Y`, centers XZ at the palm origin,
 * and seats its base at `-gripLength * 0.5`.
 */
export function computeAlignGlbToPlusYTransform(
  root: THREE.Object3D,
  diagnostics: GlbDiagnosticReport,
  scale = computeAutoNormalizeScale(diagnostics),
  gripLength = 0.22,
): AlignedGlbTransformResult {
  const rotationDeg: MeleeVec3 = [...diagnostics.recommendedRotationDeg];
  const rotScaleMat = buildClipTransformMatrix({ offset: [0, 0, 0], rotationDeg, scale });
  root.updateMatrixWorld(true);
  const box = new THREE.Box3();
  const mat = new THREE.Matrix4();
  const pt = new THREE.Vector3();
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const geom = (obj.userData.khrOriginalGeometry as THREE.BufferGeometry | undefined) ?? obj.geometry;
    const pos = geom.getAttribute('position');
    if (!pos) return;
    mat.multiplyMatrices(rotScaleMat, obj.matrixWorld);
    for (let i = 0; i < pos.count; i++) {
      pt.fromBufferAttribute(pos, i).applyMatrix4(mat);
      box.expandByPoint(pt);
    }
  });
  const center = new THREE.Vector3();
  if (!box.isEmpty()) box.getCenter(center);
  const targetMinY = -gripLength * 0.5;
  const offset: MeleeVec3 = [
    Number((-center.x).toFixed(4)),
    Number((targetMinY - (box.isEmpty() ? 0 : box.min.y)).toFixed(4)),
    Number((-center.z).toFixed(4)),
  ];
  const transform: GlbTransform = { offset, rotationDeg, scale };
  const yRange = computeAlignedSceneYRange(root, transform);
  return {
    offset,
    rotationDeg,
    scale,
    yRange,
    recommendedCutY: Number((gripLength * 0.5).toFixed(3)),
  };
}
