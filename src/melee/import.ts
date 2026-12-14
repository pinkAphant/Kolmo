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
} from '../cad/index.ts';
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
 * Numeric SI metre Box3 gate for melee weapons (0.15 m – 2.20 m, zero visual 1m cube).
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
  const triangleCount = countBufferGeometryTriangles(geometry);
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();

  const readComponent = (
    attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
    vertex: number,
    component: number,
  ) => {
    if (component === 0) return attribute.getX(vertex);
    if (component === 1) return attribute.getY(vertex);
    if (component === 2) return attribute.getZ(vertex);
    return attribute.getW(vertex);
  };

  for (let triangle = 0; triangle < triangleCount; triangle++) {
    const corners = [0, 1, 2].map((corner) => (index ? index.getX(triangle * 3 + corner) : triangle * 3 + corner));
    a.fromBufferAttribute(position, corners[0]!);
    b.fromBufferAttribute(position, corners[1]!);
    c.fromBufferAttribute(position, corners[2]!);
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
    const before = countBufferGeometryTriangles(original);
    report.before += before;
    report.after += countBufferGeometryTriangles(object.geometry);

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
    const after = countBufferGeometryTriangles(cleaned);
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
