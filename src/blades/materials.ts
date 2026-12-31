import * as THREE from 'three';
import { createCadMaterial } from '../cad/presentation.ts';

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
