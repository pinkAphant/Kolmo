import * as THREE from 'three';
import {
  SpatialVertexIndex as CadSpatialVertexIndex,
  applyBoxUVs,
  applyCadCreaseAttributes,
  buildArchStripSolid as cadBuildArchStripSolid,
  buildLoftedCenterSolid as cadBuildLoftedCenterSolid,
  buildQuadShellGeometry as cadBuildQuadShellGeometry,
  buildSharedShellOffsetMap,
  computeUnitFaceNormal,
  computeUnitThicknessOffset as cadComputeUnitThicknessOffset,
  ensureOutwardWinding as cadEnsureOutwardWinding,
  mirrorFaceX as cadMirrorFaceX,
  mirrorFacesX as cadMirrorFacesX,
  translateFaces as cadTranslateFaces,
  type SharedShellOffsets as CadSharedShellOffsets,
  type ShellFace,
  type Vec3,
} from '../cad/index.ts';

export type { ShellFace, Vec3 };
export type MutableVec3 = [number, number, number];
export { computeUnitFaceNormal };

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
 * Spatial vertex index backed by `Kolmo/src/cad`'s tolerance-safe `SpatialVertexIndex`,
 * snapping inserted points onto the 1 mm grid and exposing `indexOf` / `lookup` aliases.
 */
export class SpatialVertexIndex extends CadSpatialVertexIndex {
  indexOf(p: Vec3): number {
    return this.intern(snapVec3(p[0], p[1], p[2]));
  }

  lookup(p: Vec3): number | undefined {
    return this.find(p);
  }
}

export interface SharedShellOffsets {
  readonly index: SpatialVertexIndex;
  /** Per-vertex outward mitered displacement per 1 m of wall thickness (`inner = outer - unitOffset * wallT`). */
  readonly unitOffsets: readonly MutableVec3[];
  /** Shared CAD inward offset map passed directly to `src/cad`'s `buildQuadShellGeometry`. */
  readonly cadOffsets: CadSharedShellOffsets;
}

export function computeUnitThicknessOffset(
  _accNormal: Vec3,
  incidentFaceNormals: readonly Vec3[],
  maxMiter = 1.55
): MutableVec3 {
  const inward = cadComputeUnitThicknessOffset(
    incidentFaceNormals.map((n) => [n[0], n[1], n[2]] as [number, number, number])
  );
  const ux = -inward[0];
  const uy = -inward[1];
  const uz = -inward[2];
  const mag = Math.hypot(ux, uy, uz);
  const scale = mag > maxMiter ? maxMiter / mag : 1;
  return [ux * scale, uy * scale, uz * scale];
}

/**
 * Precomputes shared mitered inward wall thickness vectors across a multi-panel hull
 * via `src/cad`'s exact multi-plane `buildSharedShellOffsetMap`.
 */
export function computeSharedShellOffsets(
  allFaces: readonly ShellFace[],
  maxMiter = 1.55
): SharedShellOffsets {
  const snappedFaces: ShellFace[] = allFaces.map((f) =>
    f.length === 3
      ? [snapVec3(f[0][0], f[0][1], f[0][2]), snapVec3(f[1][0], f[1][1], f[1][2]), snapVec3(f[2][0], f[2][1], f[2][2])]
      : [
          snapVec3(f[0][0], f[0][1], f[0][2]),
          snapVec3(f[1][0], f[1][1], f[1][2]),
          snapVec3(f[2][0], f[2][1], f[2][2]),
          snapVec3(f[3][0], f[3][1], f[3][2]),
        ]
  );
  const raw = buildSharedShellOffsetMap(snappedFaces);
  const index = new SpatialVertexIndex();
  const unitOffsets: MutableVec3[] = [];
  const clampedInward: Vec3[] = [];

  for (let i = 0; i < raw.index.positions.length; i++) {
    const p = raw.index.positions[i]!;
    index.intern(p);
    const inv = raw.offsets[i] ?? [0, -1, 0];
    const ox = -inv[0];
    const oy = -inv[1];
    const oz = -inv[2];
    const mag = Math.hypot(ox, oy, oz);
    const scale = mag > maxMiter ? maxMiter / mag : 1;
    unitOffsets.push([ox * scale, oy * scale, oz * scale]);
    clampedInward.push([-ox * scale, -oy * scale, -oz * scale]);
  }

  return {
    index,
    unitOffsets,
    cadOffsets: { index, offsets: clampedInward },
  };
}

export function mirrorFaceX(face: ShellFace): ShellFace {
  const m = cadMirrorFaceX(face);
  const s = (p: Vec3): Vec3 => snapVec3(p[0], p[1], p[2]);
  return m.length === 3 ? [s(m[0]), s(m[1]), s(m[2])] : [s(m[0]), s(m[1]), s(m[2]), s(m[3])];
}

export function mirrorFacesX(faces: readonly ShellFace[]): ShellFace[] {
  return cadMirrorFacesX(faces).map((f) =>
    f.length === 3
      ? [snapVec3(f[0][0], f[0][1], f[0][2]), snapVec3(f[1][0], f[1][1], f[1][2]), snapVec3(f[2][0], f[2][1], f[2][2])]
      : [
          snapVec3(f[0][0], f[0][1], f[0][2]),
          snapVec3(f[1][0], f[1][1], f[1][2]),
          snapVec3(f[2][0], f[2][1], f[2][2]),
          snapVec3(f[3][0], f[3][1], f[3][2]),
        ]
  );
}

export function translateFaces(faces: readonly ShellFace[], origin: Vec3): ShellFace[] {
  return cadTranslateFaces(faces, origin).map((f) =>
    f.length === 3
      ? [snapVec3(f[0][0], f[0][1], f[0][2]), snapVec3(f[1][0], f[1][1], f[1][2]), snapVec3(f[2][0], f[2][1], f[2][2])]
      : [
          snapVec3(f[0][0], f[0][1], f[0][2]),
          snapVec3(f[1][0], f[1][1], f[1][2]),
          snapVec3(f[2][0], f[2][1], f[2][2]),
          snapVec3(f[3][0], f[3][1], f[3][2]),
        ]
  );
}

export interface QuadShellBuildOptions {
  sharedOffsets?: SharedShellOffsets;
  worldOrigin?: Vec3;
  creaseCosThreshold?: number;
}

/**
 * Appends triplanar box UVs and 1px screen-space CAD crease attributes (`_cadBary`, `_cadEdge`)
 * by delegating directly to `src/cad`'s `applyBoxUVs` and `applyCadCreaseAttributes`.
 */
export function decorateCadShellGeometry(geo: THREE.BufferGeometry, creaseCosThreshold = 0.92): void {
  const pos = geo.attributes.position as THREE.BufferAttribute | undefined;
  if (!pos || pos.count < 3) return;
  if (!geo.attributes.uv) {
    applyBoxUVs(geo, 1 / 0.65);
  }
  const creaseDeg = THREE.MathUtils.radToDeg(Math.acos(THREE.MathUtils.clamp(creaseCosThreshold, -1, 1)));
  if (geo.index) {
    const tmp = geo.clone();
    const decorated = applyCadCreaseAttributes(tmp, creaseDeg);
    const bary = decorated.getAttribute('_cadBary');
    const edge = decorated.getAttribute('_cadEdge');
    if (bary) geo.setAttribute('_cadBary', bary.clone());
    if (edge) geo.setAttribute('_cadEdge', edge.clone());
    decorated.dispose();
  } else {
    applyCadCreaseAttributes(geo, creaseDeg);
  }
}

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

  const geo = cadBuildQuadShellGeometry(faces, thicknessM, opts.sharedOffsets?.cadOffsets, origin);
  const pos = geo.attributes.position as THREE.BufferAttribute | undefined;
  if (pos) {
    for (let i = 0; i < pos.count; i++) {
      pos.setXYZ(i, qMm(pos.getX(i)), qMm(pos.getY(i)), qMm(pos.getZ(i)));
    }
    pos.needsUpdate = true;
  }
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
  const mesh = cadBuildArchStripSolid(
    name,
    innerZY.map(([z, y]) => [qMm(z), qMm(y)] as [number, number]),
    outerZY.map(([z, y]) => [qMm(z), qMm(y)] as [number, number]),
    qMm(xInner),
    qMm(xOuter),
    mat
  );
  decorateCadShellGeometry(mesh.geometry);
  return mesh;
}

export function buildLoftedCenterSolid(
  name: string,
  s0: { z: number; yBot: number; yTop: number; halfWBot: number; halfWTop: number },
  s1: { z: number; yBot: number; yTop: number; halfWBot: number; halfWTop: number },
  mat: THREE.Material
): THREE.Mesh {
  const snapSection = (s: typeof s0) => ({
    z: qMm(s.z),
    yBot: qMm(s.yBot),
    yTop: qMm(s.yTop),
    halfWBot: qMm(s.halfWBot),
    halfWTop: qMm(s.halfWTop),
  });
  const mesh = cadBuildLoftedCenterSolid(name, snapSection(s0), snapSection(s1), mat);
  decorateCadShellGeometry(mesh.geometry);
  return mesh;
}

export function ensureOutwardWinding(geo: THREE.BufferGeometry): void {
  cadEnsureOutwardWinding(geo);
}
