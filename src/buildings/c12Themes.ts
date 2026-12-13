import * as THREE from 'three';
import {
  attachRgb555CadShader as attachSharedRgb555CadShader,
  getRgb555SurfaceTextures,
} from '../cad/index.ts';
import type { C12SkinThemeId } from './houseSchema.ts';

export type { C12SkinThemeId };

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

/**
 * Returns Kolmo's shared procedural 15-bit RGB555 Bayer micro-grain & roughness textures
 * from `src/cad/` without duplicating texture synthesis.
 */
export function getSharedRgb555Textures(): {
  albedoMap: THREE.DataTexture;
  roughnessMap: THREE.DataTexture;
} {
  const { grainMap, roughnessMap } = getRgb555SurfaceTextures();
  return { albedoMap: grainMap, roughnessMap };
}

export interface Rgb555ShaderOptions {
  readonly inkStrength?: number;
  readonly ditherStrength?: number;
}

/**
 * Enhances a `MeshStandardMaterial` via Kolmo's shared `src/cad/` RGB555 Bayer + 1px crease-ink shader.
 */
export function attachRgb555CadShader(
  material: THREE.MeshStandardMaterial,
  opts?: Rgb555ShaderOptions,
): THREE.MeshStandardMaterial {
  material.shadowSide = THREE.FrontSide;
  return attachSharedRgb555CadShader(material, {
    edgeInkStrength: opts?.inkStrength ?? 0.3,
    ditherMix: opts?.ditherStrength ?? 0.48,
  });
}

/** Creates a vertex-colored RGB555 CAD material with Bayer micro-grain, `flatShading: true`, and 1px crease ink. */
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
    flatShading: true,
  });
  return attachRgb555CadShader(mat, { inkStrength: params?.inkStrength ?? 0.3 });
}
