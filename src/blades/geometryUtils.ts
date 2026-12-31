import * as THREE from 'three';
import { countObjectTriangles } from '@khr3/cad/fabrication';
import { disposeObjectTree } from '../cad/presentation.ts';
import { ensureOutwardWinding } from '../cad/index.ts';
import { finalizeGeometry, geometryFromTriangles, makeSweptTube, type Vec3 } from '@khr3/cad/mesh';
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

/** Sweep a capped N-gon tube along an arbitrary 3D path via `src/cad` `makeSweptTube` (Bishop parallel-transport frames). */
export function buildRingSweepGeometry(
  points: readonly MeleeVec3[],
  radius: number,
  sides = 8,
): THREE.BufferGeometry {
  const deduped: Vec3[] = [];
  for (const pt of points) {
    const prev = deduped[deduped.length - 1];
    if (prev && Math.hypot(pt[0] - prev[0], pt[1] - prev[1], pt[2] - prev[2]) < 1e-6) continue;
    deduped.push([pt[0], pt[1], pt[2]]);
  }
  return makeSweptTube(deduped, radius, {
    tubularSegments: Math.max(12, deduped.length * 4),
    radialSegments: Math.max(5, Math.round(sides)),
    closed: false,
    cad: { flatShading: true, uvTileM: 0.25, snapToLattice: false },
  });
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
