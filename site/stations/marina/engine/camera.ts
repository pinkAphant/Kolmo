import * as THREE from "three";
import type { Vec3 } from "./cad/types.js";
import type { VesselQuaternion } from "./vesselPhysics.js";

export function asternCameraPosition(target: Vec3, rotation: VesselQuaternion, distance: number): Vec3 {
  const offset = new THREE.Vector3(0, distance * 0.45, -distance).applyQuaternion(new THREE.Quaternion(...rotation));
  return [target[0] + offset.x, target[1] + offset.y, target[2] + offset.z];
}

export function vesselFrameSpan(dimensions: { length: number; width: number; height: number }): number {
  return Math.max(dimensions.length, dimensions.height * 1.65, dimensions.width * 1.4);
}
