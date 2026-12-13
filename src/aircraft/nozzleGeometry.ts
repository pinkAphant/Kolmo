import * as THREE from 'three';
import type { EcctrlPropellerMeta } from './vehicleSpecs.ts';

const _inverse = new THREE.Matrix4();
const _relative = new THREE.Matrix4();
const _corner = new THREE.Vector3();

/**
 * Measures the open bell plane in each nozzle's local frame. Local +Y is thrust,
 * so the exit is the most negative transformed Y coordinate of the bell meshes.
 */
export function measureNozzleExitOffsets(
  partsByName: ReadonlyMap<string, THREE.Object3D>,
  thrusters: readonly EcctrlPropellerMeta[],
): ReadonlyMap<string, number> {
  const offsets = new Map<string, number>();
  for (const thruster of thrusters) {
    if (thruster.spinVisual) continue;
    const node = partsByName.get(thruster.name);
    if (!node) continue;
    node.updateWorldMatrix(true, true);
    _inverse.copy(node.matrixWorld).invert();
    let exitY = Infinity;
    node.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      const geometry = object.geometry;
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      const bounds = geometry.boundingBox;
      if (!bounds || bounds.isEmpty()) return;
      _relative.copy(_inverse).multiply(object.matrixWorld);
      for (let corner = 0; corner < 8; corner++) {
        _corner.set(
          corner & 1 ? bounds.max.x : bounds.min.x,
          corner & 2 ? bounds.max.y : bounds.min.y,
          corner & 4 ? bounds.max.z : bounds.min.z,
        ).applyMatrix4(_relative);
        exitY = Math.min(exitY, _corner.y);
      }
    });
    if (Number.isFinite(exitY)) offsets.set(thruster.name, exitY);
  }
  return offsets;
}
