import * as THREE from 'three';

export interface DisposeObjectTreeOptions {
  disposeMaterials?: boolean;
  disposeTextures?: boolean;
}

export function disposeObjectTree(
  root: THREE.Object3D,
  options: DisposeObjectTreeOptions = {}
): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  const visited = new WeakSet<object>();
  const disposeMaterials = options.disposeMaterials ?? true;
  const disposeTextures = options.disposeTextures ?? true;

  const visitTexture = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    if ((value as THREE.Texture).isTexture) {
      const texture = value as THREE.Texture;
      if (!textures.has(texture)) {
        textures.add(texture);
        texture.dispose();
      }
      return;
    }
    if (visited.has(value)) return;
    visited.add(value);
    if (Array.isArray(value)) {
      value.forEach(visitTexture);
      return;
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype === Object.prototype || prototype === null) {
      Object.values(value).forEach(visitTexture);
    }
  };

  root.traverse((object) => {
    const renderable = object as THREE.Mesh;
    if (renderable.geometry && !geometries.has(renderable.geometry)) {
      geometries.add(renderable.geometry);
      renderable.geometry.dispose();
    }
    if (!disposeMaterials) return;
    const list = Array.isArray(renderable.material)
      ? renderable.material
      : renderable.material
        ? [renderable.material]
        : [];
    for (const material of list) {
      if (materials.has(material)) continue;
      materials.add(material);
      if (disposeTextures) Object.values(material).forEach(visitTexture);
      material.dispose();
    }
  });
}
