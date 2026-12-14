import * as THREE from 'three';
import {
  buildLoftedSolid,
  countObjectTriangles,
  disposeObjectTree,
  ensureOutwardWinding,
  finalizeGeometry,
  geometryFromTriangles,
  type Vec3,
} from '../cad/index.ts';
import { createAccentMaterial, createGripMaterial, createMetalMaterial } from './materials.ts';
import type { MeleeVec3 } from './types.ts';

export {
  countObjectTriangles,
  createAccentMaterial,
  createGripMaterial,
  createMetalMaterial,
  disposeObjectTree,
};

export function namedMesh(
  name: string,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** Sweep a small N-gon along a YZ-plane path via `src/cad` `buildLoftedSolid`; X remains the stable lateral frame. */
export function buildRingSweepGeometry(
  points: readonly MeleeVec3[],
  radius: number,
  sides = 8,
): THREE.BufferGeometry {
  const ringSides = Math.max(3, Math.round(sides));
  const lateral = new THREE.Vector3(1, 0, 0);
  const tangent = new THREE.Vector3();
  const binormal = new THREE.Vector3();
  const prevVec = new THREE.Vector3();
  const nextVec = new THREE.Vector3();
  const center = new THREE.Vector3();

  const rings: Vec3[][] = points.map((point, index) => {
    const previous = points[Math.max(0, index - 1)]!;
    const next = points[Math.min(points.length - 1, index + 1)]!;
    prevVec.set(previous[0], previous[1], previous[2]);
    nextVec.set(next[0], next[1], next[2]);
    tangent.subVectors(nextVec, prevVec).normalize();
    if (tangent.lengthSq() < 0.5) tangent.set(0, 1, 0);
    // Right-handed frame: (lateral, tangent, binormal) with lateral × tangent = binormal
    binormal.crossVectors(lateral, tangent).normalize();
    center.set(point[0], point[1], point[2]);
    return Array.from({ length: ringSides }, (_, side) => {
      const angle = (side / ringSides) * Math.PI * 2;
      const ca = Math.cos(angle) * radius;
      const sa = Math.sin(angle) * radius;
      return [
        center.x + lateral.x * ca + binormal.x * sa,
        center.y + lateral.y * ca + binormal.y * sa,
        center.z + lateral.z * ca + binormal.z * sa,
      ] as Vec3;
    });
  });

  return buildLoftedSolid(rings, { flatShading: true, uvTileM: 0.25, snapToLattice: false });
}

export function buildTriangularPyramidGeometry(
  a: THREE.Vector3,
  b: THREE.Vector3,
  c: THREE.Vector3,
  apex: THREE.Vector3,
): THREE.BufferGeometry {
  const ab = new THREE.Vector3().subVectors(b, a);
  const ac = new THREE.Vector3().subVectors(c, a);
  const toApex = new THREE.Vector3().subVectors(apex, a);
  const ccw = ab.cross(ac).dot(toApex) >= 0;
  const p0: Vec3 = [a.x, a.y, a.z];
  const p1: Vec3 = ccw ? [b.x, b.y, b.z] : [c.x, c.y, c.z];
  const p2: Vec3 = ccw ? [c.x, c.y, c.z] : [b.x, b.y, b.z];
  const tip: Vec3 = [apex.x, apex.y, apex.z];

  const geometry = geometryFromTriangles(
    [
      [p0, p2, p1],
      [p0, p1, tip],
      [p1, p2, tip],
      [p2, p0, tip],
    ],
    false,
  );
  ensureOutwardWinding(geometry);
  return finalizeGeometry(geometry, { flatShading: true, uvTileM: 0.25, forceBoxUVs: true });
}
