import * as THREE from 'three';

/** Clone and transform mesh geometry without changing source data or mirrored facing. */
export function cloneGeometryWithMatrix(
  source: THREE.BufferGeometry,
  matrix: THREE.Matrix4,
): THREE.BufferGeometry {
  const geometry = source.clone();
  geometry.applyMatrix4(matrix);
  if (matrix.determinant() >= 0) return geometry;

  const position = geometry.getAttribute('position');
  if (!position) return geometry;
  let index = geometry.getIndex();
  if (!index) {
    const sequential = position.count <= 65535 ? new Uint16Array(position.count) : new Uint32Array(position.count);
    for (let i = 0; i < position.count; i++) sequential[i] = i;
    index = new THREE.BufferAttribute(sequential, 1);
    geometry.setIndex(index);
  }
  for (let i = 0; i + 2 < index.count; i += 3) {
    const b = index.getX(i + 1);
    index.setX(i + 1, index.getX(i + 2));
    index.setX(i + 2, b);
  }
  index.needsUpdate = true;
  return geometry;
}
