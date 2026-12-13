import * as THREE from 'three';
import { createGripMaterial, createMetalMaterial } from './materials.ts';
import type { MeleeVec3 } from './types.ts';

export { createGripMaterial, createMetalMaterial };

export function countObjectTriangles(root: THREE.Object3D): number {
  let total = 0;
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    let current: THREE.Object3D | null = object;
    while (current) {
      if (!current.visible) return;
      current = current.parent;
    }
    const geometry = object.geometry;
    total += Math.floor((geometry.index?.count ?? geometry.getAttribute('position')?.count ?? 0) / 3);
  });
  return total;
}

export function disposeObjectTree(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    geometries.add(object.geometry);
    const original = object.userData.khrOriginalGeometry as THREE.BufferGeometry | undefined;
    if (original) geometries.add(original);
    const list = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of list) {
      materials.add(material);
      for (const value of Object.values(material)) {
        if (value instanceof THREE.Texture) textures.add(value);
      }
    }
  });
  textures.forEach((texture) => texture.dispose());
  materials.forEach((material) => material.dispose());
  geometries.forEach((geometry) => geometry.dispose());
}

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

/** Sweep a small N-gon along a YZ-plane path; X remains the stable lateral frame. */
export function buildRingSweepGeometry(points: readonly MeleeVec3[], radius: number, sides = 8): THREE.BufferGeometry {
  const ringSides = Math.max(3, Math.round(sides));
  const arcLengths: number[] = [0];
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1]!;
    const curr = points[i]!;
    arcLengths.push(arcLengths[i - 1]! + Math.hypot(curr[0] - prev[0], curr[1] - prev[1], curr[2] - prev[2]));
  }
  const totalLen = Math.max(1e-6, arcLengths[arcLengths.length - 1]!);

  const rings: THREE.Vector3[][] = points.map((point, index) => {
    const previous = points[Math.max(0, index - 1)]!;
    const next = points[Math.min(points.length - 1, index + 1)]!;
    const tangent = new THREE.Vector3(...next).sub(new THREE.Vector3(...previous)).normalize();
    if (tangent.lengthSq() < 0.5) tangent.set(0, 1, 0);
    const lateral = new THREE.Vector3(1, 0, 0);
    // Right-handed frame: (lateral, tangent, binormal) with lateral × tangent = binormal
    const binormal = new THREE.Vector3().crossVectors(lateral, tangent).normalize();
    const center = new THREE.Vector3(...point);
    return Array.from({ length: ringSides }, (_, side) => {
      const angle = (side / ringSides) * Math.PI * 2;
      return center
        .clone()
        .addScaledVector(lateral, Math.cos(angle) * radius)
        .addScaledVector(binormal, Math.sin(angle) * radius);
    });
  });

  const positions: number[] = [];
  const uvs: number[] = [];
  const push = (
    a: THREE.Vector3,
    b: THREE.Vector3,
    c: THREE.Vector3,
    ua: number,
    va: number,
    ub: number,
    vb: number,
    uc: number,
    vc: number,
  ) => {
    positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    uvs.push(ua, va, ub, vb, uc, vc);
  };

  for (let ring = 0; ring < rings.length - 1; ring++) {
    const v0 = arcLengths[ring]! / totalLen;
    const v1 = arcLengths[ring + 1]! / totalLen;
    for (let side = 0; side < ringSides; side++) {
      const nextSide = (side + 1) % ringSides;
      const u0 = side / ringSides;
      const u1 = (side + 1) / ringSides;
      push(rings[ring]![side]!, rings[ring + 1]![side]!, rings[ring + 1]![nextSide]!, u0, v0, u0, v1, u1, v1);
      push(rings[ring]![side]!, rings[ring + 1]![nextSide]!, rings[ring]![nextSide]!, u0, v0, u1, v1, u1, v0);
    }
  }

  const firstCenter = new THREE.Vector3(...points[0]!);
  const lastCenter = new THREE.Vector3(...points[points.length - 1]!);
  for (let side = 0; side < ringSides; side++) {
    const nextSide = (side + 1) % ringSides;
    const a0 = (side / ringSides) * Math.PI * 2;
    const a1 = ((side + 1) / ringSides) * Math.PI * 2;
    const cu0 = 0.5 + 0.5 * Math.cos(a0);
    const cv0 = 0.5 + 0.5 * Math.sin(a0);
    const cu1 = 0.5 + 0.5 * Math.cos(a1);
    const cv1 = 0.5 + 0.5 * Math.sin(a1);
    push(firstCenter, rings[0]![side]!, rings[0]![nextSide]!, 0.5, 0.5, cu0, cv0, cu1, cv1);
    push(lastCenter, rings[rings.length - 1]![nextSide]!, rings[rings.length - 1]![side]!, 0.5, 0.5, cu1, cv1, cu0, cv0);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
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
  const p0 = a;
  const p1 = ccw ? b : c;
  const p2 = ccw ? c : b;

  const positions = [
    ...p0.toArray(),
    ...p2.toArray(),
    ...p1.toArray(),
    ...p0.toArray(),
    ...p1.toArray(),
    ...apex.toArray(),
    ...p1.toArray(),
    ...p2.toArray(),
    ...apex.toArray(),
    ...p2.toArray(),
    ...p0.toArray(),
    ...apex.toArray(),
  ];
  const uvs = [0, 0, 1, 0, 0.5, 1, 0, 0, 1, 0, 0.5, 1, 0, 0, 1, 0, 0.5, 1, 0, 0, 1, 0, 0.5, 1];
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}
