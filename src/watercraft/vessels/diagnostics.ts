import * as THREE from "three";
import type { VesselRig } from "./types.ts";

export interface CoincidentTriangle {
  key: string;
  parts: string[];
}

export function assemblyCoincidentTriangles(rig: VesselRig): CoincidentTriangle[] {
  const triangles = new Map<string, string>();
  const duplicates = new Map<string, string[]>();
  const point = new THREE.Vector3();
  for (const part of rig.parts) {
    const geometry = part.mesh.geometry;
    const positions = geometry.getAttribute("position");
    const indices = geometry.index;
    part.mesh.updateMatrix();
    const triangleCount = Math.floor((indices?.count ?? positions.count) / 3);
    for (let triangle = 0; triangle < triangleCount; triangle += 1) {
      const keys: string[] = [];
      for (let corner = 0; corner < 3; corner += 1) {
        const vertex = triangle * 3 + corner;
        const index = indices ? indices.getX(vertex) : vertex;
        point.fromBufferAttribute(positions, index).applyMatrix4(part.mesh.matrix);
        keys.push([point.x, point.y, point.z].map((value) => Math.round(value * 1e6)).join(","));
      }
      const key = keys.sort().join("|");
      const existing = triangles.get(key);
      if (existing !== undefined) {
        const entry = duplicates.get(key) ?? [existing];
        entry.push(part.id);
        duplicates.set(key, entry);
      } else triangles.set(key, part.id);
    }
  }
  return [...duplicates].map(([key, parts]) => ({ key, parts: parts.sort() }));
}
