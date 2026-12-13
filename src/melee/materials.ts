import * as THREE from 'three';
import { createCadMaterial } from '../cad/index.ts';

/**
 * Generates a crisp procedural metal grit DataTexture (pure Three.js, zero DOM/canvas).
 */
export function createCrispMetalTexture(size = 256): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const off = i * 4;
    data[off] = 0x9a;
    data[off + 1] = 0xa0;
    data[off + 2] = 0xa8;
    data[off + 3] = 255;
  }

  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  const blendPixel = (px: number, py: number, r: number, g: number, b: number, alpha: number) => {
    if (px < 0 || px >= size || py < 0 || py >= size) return;
    const off = (py * size + px) * 4;
    const inv = 1 - alpha;
    data[off] = Math.round(data[off]! * inv + r * alpha);
    data[off + 1] = Math.round(data[off + 1]! * inv + g * alpha);
    data[off + 2] = Math.round(data[off + 2]! * inv + b * alpha);
  };

  for (let i = 0; i < 420; i++) {
    const x = Math.floor(rand() * size);
    const y = Math.floor(rand() * size);
    const h = 4 + Math.floor(rand() * 28);
    const v = 120 + Math.floor(rand() * 75);
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        blendPixel(x + dx, y + dy, v, v + 2, v + 5, 0.22);
      }
    }
  }

  for (let i = 0; i < 160; i++) {
    const x = Math.floor(rand() * size);
    const y = Math.floor(rand() * size);
    const r = 1 + Math.floor(rand() * 3);
    const dark = rand() > 0.5;
    for (let dy = 0; dy < r; dy++) {
      for (let dx = 0; dx < r; dx++) {
        if (dark) blendPixel(x + dx, y + dy, 40, 44, 50, 0.28);
        else blendPixel(x + dx, y + dy, 225, 230, 238, 0.22);
      }
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates a crisp procedural leather wrap DataTexture (pure Three.js, zero DOM/canvas).
 */
export function createCrispLeatherTexture(size = 128): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const off = i * 4;
    data[off] = 0x3b;
    data[off + 1] = 0x28;
    data[off + 2] = 0x20;
    data[off + 3] = 255;
  }

  let seed = 4242;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  const blendPixel = (px: number, py: number, r: number, g: number, b: number, alpha: number) => {
    if (px < 0 || px >= size || py < 0 || py >= size) return;
    const off = (py * size + px) * 4;
    const inv = 1 - alpha;
    data[off] = Math.round(data[off]! * inv + r * alpha);
    data[off + 1] = Math.round(data[off + 1]! * inv + g * alpha);
    data[off + 2] = Math.round(data[off + 2]! * inv + b * alpha);
  };

  for (let y = 0; y < size; y += 8) {
    for (let dy = 0; dy < 2; dy++) {
      for (let x = 0; x < size; x++) {
        blendPixel(x, y + dy, 20, 12, 8, 0.45);
      }
    }
  }

  for (let i = 0; i < 180; i++) {
    const x = Math.floor(rand() * size);
    const y = Math.floor(rand() * size);
    const light = rand() > 0.5;
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        if (light) blendPixel(x + dx, y + dy, 85, 58, 44, 0.3);
        else blendPixel(x + dx, y + dy, 22, 14, 10, 0.3);
      }
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.NearestFilter;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function createMetalMaterial(color = '#aeb8c4'): THREE.MeshPhysicalMaterial {
  return createCadMaterial('MeleeMetal', color, {
    metalness: 0.62,
    roughness: 0.34,
    flatShading: true,
    side: THREE.FrontSide,
  });
}

export function createGripMaterial(color = '#473225'): THREE.MeshPhysicalMaterial {
  return createCadMaterial('MeleeGrip', color, {
    metalness: 0.04,
    roughness: 0.88,
    flatShading: true,
    side: THREE.FrontSide,
  });
}

export function createAccentMaterial(color = '#8291a2'): THREE.MeshPhysicalMaterial {
  return createCadMaterial('MeleeAccent', color, {
    metalness: 0.55,
    roughness: 0.42,
    flatShading: true,
    side: THREE.FrontSide,
  });
}
