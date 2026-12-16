import * as THREE from "three";
import { ConvexGeometry } from "three/addons/geometries/ConvexGeometry.js";
import { analyzeGeometry, type Vec3 } from "../cad/index.js";
import type { DisplacementCell } from "./types.js";

// Convex cells are deliberately independent of the rendered shell.
export function convexGeometry(vertices: readonly Vec3[]): THREE.BufferGeometry {
  const geometry = new ConvexGeometry(vertices.map((point) => new THREE.Vector3(...point)));
  geometry.computeVertexNormals();
  return geometry;
}

export function convexCell(id: string, vertices: readonly Vec3[]): DisplacementCell {
  const geometry = convexGeometry(vertices);
  const volume = Math.abs(analyzeGeometry(geometry).signedVolume);
  geometry.dispose();
  return { id, vertices: [...vertices], volume };
}

export function shapedBoardVertices(length: number, width: number, thickness: number, rocker = 0.03): Vec3[] {
  const stations = [
    { z: -length / 2, width: width * 0.12, lift: rocker * 0.45 },
    { z: -length * 0.36, width: width * 0.45, lift: 0 },
    { z: 0, width: width * 0.5, lift: -rocker * 0.15 },
    { z: length * 0.36, width: width * 0.43, lift: rocker * 0.35 },
    { z: length / 2, width: width * 0.06, lift: rocker },
  ];
  return stations.flatMap((station) => [
    [0, station.lift + thickness / 2, station.z],
    [station.width, station.lift, station.z],
    [0, station.lift - thickness / 2, station.z],
    [-station.width, station.lift, station.z],
  ] as Vec3[]);
}
