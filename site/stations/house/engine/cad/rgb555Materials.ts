import * as THREE from 'three';

/**
 * Architectural & Marine C12 Skin Kits (100% brandless, 15-bit RGB555 ordered-dither aesthetic).
 */
export type C12SkinThemeId = 'rambler' | 'marine' | 'shoji' | 'diner' | 'industrial';

export interface C12SkinPalette {
  readonly id: C12SkinThemeId;
  readonly label: string;
  readonly hullRaked: boolean;
  readonly plinthBase: string;
  readonly plinthTrim: string;
  readonly deckPrimary: string;
  readonly deckSeam: string;
  readonly wallExterior: string;
  readonly wallExteriorAccent: string;
  readonly wallInterior: string;
  readonly wallTrim: string;
  readonly doorFrame: string;
  readonly doorPanel: string;
  readonly doorAccent: string;
  readonly hardwareMetal: string;
  readonly glassTint: string;
  readonly floorPrimary: string;
  readonly floorJoist: string;
  readonly roofPrimary: string;
  readonly roofSeam: string;
  readonly roofFascia: string;
  readonly stairTread: string;
  readonly stairStringer: string;
  readonly streetSurface: string;
  readonly streetCurb: string;
  readonly streetMark: string;
  readonly roughness: number;
  readonly metalness: number;
}

export const C12_SKIN_THEMES: Readonly<Record<C12SkinThemeId, C12SkinPalette>> = Object.freeze({
  rambler: {
    id: 'rambler',
    label: 'Timber Rambler',
    hullRaked: false,
    plinthBase: '#6f6c66',
    plinthTrim: '#8b867d',
    deckPrimary: '#a58d72',
    deckSeam: '#7c654d',
    wallExterior: '#e6dccb',
    wallExteriorAccent: '#c9bba4',
    wallInterior: '#f1ece1',
    wallTrim: '#f6f2ea',
    doorFrame: '#f4efe6',
    doorPanel: '#8f5536',
    doorAccent: '#734127',
    hardwareMetal: '#d4a84f',
    glassTint: '#7ec4cf',
    floorPrimary: '#b8946e',
    floorJoist: '#6e563f',
    roofPrimary: '#475569',
    roofSeam: '#334155',
    roofFascia: '#e2dcd0',
    stairTread: '#b38b62',
    stairStringer: '#5c4835',
    streetSurface: '#3a3d45',
    streetCurb: '#8c8d92',
    streetMark: '#e2c062',
    roughness: 0.78,
    metalness: 0.06,
  },
  marine: {
    id: 'marine',
    label: 'Marine Hull & Teak',
    hullRaked: true,
    plinthBase: '#1d3557',
    plinthTrim: '#c94a38',
    deckPrimary: '#b57c4a',
    deckSeam: '#3b281a',
    wallExterior: '#f0eee9',
    wallExteriorAccent: '#26466d',
    wallInterior: '#e9e4d8',
    wallTrim: '#c48f5a',
    doorFrame: '#9a6538',
    doorPanel: '#e8e5dc',
    doorAccent: '#1d3557',
    hardwareMetal: '#dfb456',
    glassTint: '#64b6c8',
    floorPrimary: '#bc8452',
    floorJoist: '#243b55',
    roofPrimary: '#d8dadf',
    roofSeam: '#94a3b8',
    roofFascia: '#1d3557',
    stairTread: '#b57c4a',
    stairStringer: '#2b3a4a',
    streetSurface: '#23394d',
    streetCurb: '#7b8b9a',
    streetMark: '#e5c158',
    roughness: 0.66,
    metalness: 0.12,
  },
  shoji: {
    id: 'shoji',
    label: 'Cypress & Lattice',
    hullRaked: false,
    plinthBase: '#494744',
    plinthTrim: '#292624',
    deckPrimary: '#c6a273',
    deckSeam: '#8c6b43',
    wallExterior: '#ebe4d4',
    wallExteriorAccent: '#38322e',
    wallInterior: '#f3eedf',
    wallTrim: '#9e7649',
    doorFrame: '#6e4e2e',
    doorPanel: '#f5f0e2',
    doorAccent: '#543b22',
    hardwareMetal: '#44403c',
    glassTint: '#d6d3c9',
    floorPrimary: '#b9ae84',
    floorJoist: '#5c4328',
    roofPrimary: '#2f343b',
    roofSeam: '#1f2328',
    roofFascia: '#6e4e2e',
    stairTread: '#c29b6b',
    stairStringer: '#4a3520',
    streetSurface: '#444240',
    streetCurb: '#78756f',
    streetMark: '#b5afa4',
    roughness: 0.8,
    metalness: 0.05,
  },
  diner: {
    id: 'diner',
    label: 'Enamel & Tile',
    hullRaked: false,
    plinthBase: '#525860',
    plinthTrim: '#cbd5e1',
    deckPrimary: '#d8dee6',
    deckSeam: '#334155',
    wallExterior: '#f4f1ea',
    wallExteriorAccent: '#1f7a7e',
    wallInterior: '#f7f4ec',
    wallTrim: '#cbd5e1',
    doorFrame: '#cbd5e1',
    doorPanel: '#9f2b36',
    doorAccent: '#e2e8f0',
    hardwareMetal: '#e2e8f0',
    glassTint: '#8cd4de',
    floorPrimary: '#cad5df',
    floorJoist: '#475569',
    roofPrimary: '#1f7a7e',
    roofSeam: '#155e63',
    roofFascia: '#e2e8f0',
    stairTread: '#94a3b8',
    stairStringer: '#334155',
    streetSurface: '#31353d',
    streetCurb: '#94a3b8',
    streetMark: '#facc15',
    roughness: 0.56,
    metalness: 0.18,
  },
  industrial: {
    id: 'industrial',
    label: 'Ribbed Steel & Oxide',
    hullRaked: true,
    plinthBase: '#3f444c',
    plinthTrim: '#d99b26',
    deckPrimary: '#636b75',
    deckSeam: '#393e46',
    wallExterior: '#707b88',
    wallExteriorAccent: '#8c432e',
    wallInterior: '#9ca3af',
    wallTrim: '#4b5563',
    doorFrame: '#374151',
    doorPanel: '#9a462d',
    doorAccent: '#d99b26',
    hardwareMetal: '#cbd5e1',
    glassTint: '#7da5b8',
    floorPrimary: '#5c6470',
    floorJoist: '#2d333b',
    roofPrimary: '#454d59',
    roofSeam: '#2d333b',
    roofFascia: '#8c432e',
    stairTread: '#717a86',
    stairStringer: '#2d333b',
    streetSurface: '#2b2e34',
    streetCurb: '#6b7280',
    streetMark: '#d99b26',
    roughness: 0.62,
    metalness: 0.34,
  },
});

export const C12_SKIN_THEME_LIST: readonly C12SkinPalette[] = Object.values(C12_SKIN_THEMES);

// 8x8 Bayer ordered dither matrix (0..63)
const BAYER_8X8 = [
  0, 48, 12, 60, 3, 51, 15, 63,
  32, 16, 44, 28, 35, 19, 47, 31,
  8, 56, 4, 52, 11, 59, 7, 55,
  40, 24, 36, 20, 43, 27, 39, 23,
  2, 50, 14, 62, 1, 49, 13, 61,
  34, 18, 46, 30, 33, 17, 45, 29,
  10, 58, 6, 54, 9, 57, 5, 53,
  42, 26, 38, 22, 41, 25, 37, 21,
];

let sharedAlbedoGrain: THREE.DataTexture | null = null;
let sharedRoughnessGrain: THREE.DataTexture | null = null;

/**
 * Builds cached zero-404 procedural 64x64 RGB555 Bayer micro-grain textures
 * with crisp `NearestFilter` texel snap for 15-bit hardware-stipple material depth.
 */
export function getSharedRgb555Textures(): {
  albedoMap: THREE.DataTexture;
  roughnessMap: THREE.DataTexture;
} {
  if (sharedAlbedoGrain && sharedRoughnessGrain) {
    return { albedoMap: sharedAlbedoGrain, roughnessMap: sharedRoughnessGrain };
  }

  const size = 64;
  const albedoBytes = new Uint8Array(size * size * 4);
  const roughBytes = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const bayer = (BAYER_8X8[(y & 7) * 8 + (x & 7)] + 0.5) / 64 - 0.5;
      // Subtle woven/plank directional micro-grain quantized to 5-bit (0..31) steps
      const streak = Math.sin(x * 0.392699) * 0.012 + Math.cos(y * 0.785398) * 0.01;
      const lum = Math.min(1, Math.max(0.91, 0.972 + streak + bayer * 0.032));
      const q5 = Math.round(lum * 31);
      const byteVal = Math.round((q5 / 31) * 255);

      const idx = (y * size + x) * 4;
      albedoBytes[idx] = byteVal;
      albedoBytes[idx + 1] = byteVal;
      albedoBytes[idx + 2] = byteVal;
      albedoBytes[idx + 3] = 255;

      const rVal = Math.min(255, Math.max(168, Math.round((0.9 + bayer * 0.09 - streak) * 255)));
      roughBytes[idx] = rVal;
      roughBytes[idx + 1] = rVal;
      roughBytes[idx + 2] = rVal;
      roughBytes[idx + 3] = 255;
    }
  }

  const albedo = new THREE.DataTexture(albedoBytes, size, size, THREE.RGBAFormat);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.wrapS = THREE.RepeatWrapping;
  albedo.wrapT = THREE.RepeatWrapping;
  albedo.magFilter = THREE.NearestFilter;
  albedo.minFilter = THREE.LinearMipmapLinearFilter;
  albedo.generateMipmaps = true;
  albedo.anisotropy = 8;
  albedo.needsUpdate = true;

  const rough = new THREE.DataTexture(roughBytes, size, size, THREE.RGBAFormat);
  rough.colorSpace = THREE.NoColorSpace;
  rough.wrapS = THREE.RepeatWrapping;
  rough.wrapT = THREE.RepeatWrapping;
  rough.magFilter = THREE.LinearFilter;
  rough.minFilter = THREE.LinearMipmapLinearFilter;
  rough.generateMipmaps = true;
  rough.anisotropy = 8;
  rough.needsUpdate = true;

  sharedAlbedoGrain = albedo;
  sharedRoughnessGrain = rough;
  return { albedoMap: albedo, roughnessMap: rough };
}

export interface Rgb555ShaderOptions {
  readonly inkStrength?: number;
  readonly ditherStrength?: number;
}

/**
 * Enhances a `MeshStandardMaterial` via `onBeforeCompile` with:
 * 1. Screen-space 4x4 ordered Bayer dithering into 15-bit RGB555 (0..31 per channel).
 * 2. Crisp, continuous 1px screen-space CAD crease ink from `_cadBary` (`fwidth`), distance-attenuated.
 * 3. `shadowSide = THREE.FrontSide` to prevent `DoubleSide` self-shadow acne on closed 3D CAD solids.
 */
export function attachRgb555CadShader(
  material: THREE.MeshStandardMaterial,
  opts?: Rgb555ShaderOptions,
): THREE.MeshStandardMaterial {
  const inkStrength = opts?.inkStrength ?? 0.3;
  const ditherStrength = opts?.ditherStrength ?? 0.48;

  material.shadowSide = THREE.FrontSide;
  material.customProgramCacheKey = () =>
    `rgb555-cad-v2:${inkStrength.toFixed(2)}:${ditherStrength.toFixed(2)}`;

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uCadInkStrength = { value: inkStrength };
    shader.uniforms.uRgb555Dither = { value: ditherStrength };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute vec3 _cadBary;
varying vec3 vCadBary;
varying float vCadViewDist;`,
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
vCadBary = _cadBary;
vCadViewDist = length(mvPosition.xyz);`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uCadInkStrength;
uniform float uRgb555Dither;
varying vec3 vCadBary;
varying float vCadViewDist;

float cadBayer4x4(ivec2 p) {
  int idx = (p.y & 3) * 4 + (p.x & 3);
  if (idx == 0) return 0.0 / 16.0;
  if (idx == 1) return 8.0 / 16.0;
  if (idx == 2) return 2.0 / 16.0;
  if (idx == 3) return 10.0 / 16.0;
  if (idx == 4) return 12.0 / 16.0;
  if (idx == 5) return 4.0 / 16.0;
  if (idx == 6) return 14.0 / 16.0;
  if (idx == 7) return 6.0 / 16.0;
  if (idx == 8) return 3.0 / 16.0;
  if (idx == 9) return 11.0 / 16.0;
  if (idx == 10) return 1.0 / 16.0;
  if (idx == 11) return 9.0 / 16.0;
  if (idx == 12) return 15.0 / 16.0;
  if (idx == 13) return 7.0 / 16.0;
  if (idx == 14) return 13.0 / 16.0;
  return 5.0 / 16.0;
}`,
      )
      .replace(
        '#include <dithering_fragment>',
        `#include <dithering_fragment>
{
  // Continuous 1px screen-space CAD crease ink on sharp geometric boundaries (fades smoothly with distance)
  if (uCadInkStrength > 0.001 && (vCadBary.x + vCadBary.y + vCadBary.z) > 0.5) {
    vec3 fw = max(fwidth(vCadBary), vec3(1e-4));
    vec3 edgeFactor = smoothstep(vec3(0.0), fw * 1.15, vCadBary);
    float edgeMask = 1.0 - min(edgeFactor.x, min(edgeFactor.y, edgeFactor.z));
    float distFade = 1.0 - smoothstep(16.0, 52.0, vCadViewDist);
    gl_FragColor.rgb = mix(gl_FragColor.rgb, gl_FragColor.rgb * 0.28, edgeMask * uCadInkStrength * distFade);
  }

  // Ordered 4x4 Bayer RGB555 5-bit per channel quantization (0..31) in perceptual gamma
  if (uRgb555Dither > 0.001) {
    float bayer = (cadBayer4x4(ivec2(mod(gl_FragCoord.xy, 4.0))) - 0.5) * uRgb555Dither;
    vec3 srgbApprox = pow(max(gl_FragColor.rgb, vec3(0.0)), vec3(1.0 / 2.2));
    vec3 q555 = clamp(floor(srgbApprox * 31.0 + 0.5 + bayer) / 31.0, 0.0, 1.0);
    gl_FragColor.rgb = pow(q555, vec3(2.2));
  }
}`,
      );
  };

  material.needsUpdate = true;
  return material;
}

/** Creates a vertex-colored RGB555 CAD material with Bayer micro-grain and 1px crease ink. */
export function createRgb555CadMaterial(params?: {
  roughness?: number;
  metalness?: number;
  inkStrength?: number;
  useGrain?: boolean;
}): THREE.MeshStandardMaterial {
  const { albedoMap, roughnessMap } = getSharedRgb555Textures();
  const useGrain = params?.useGrain ?? true;
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: params?.roughness ?? 0.76,
    metalness: params?.metalness ?? 0.08,
    map: useGrain ? albedoMap : null,
    roughnessMap: useGrain ? roughnessMap : null,
    side: THREE.DoubleSide,
    shadowSide: THREE.FrontSide,
  });
  return attachRgb555CadShader(mat, { inkStrength: params?.inkStrength ?? 0.3 });
}
