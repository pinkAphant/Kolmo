import * as THREE from 'three';
import {
  applyRgb555ShaderToScene,
  attachRgb555CadShader as cadAttachRgb555CadShader,
  getRgb555SurfaceTextures as cadGetRgb555SurfaceTextures,
  quantizeRgb555Bayer,
  syncRgb555DitherStyle,
} from '../cad/index.ts';
import { HARLEQUIN_PALETTE, resolvePanelColor, type FinishPresetId } from './vehicleSpecs.ts';

export { applyRgb555ShaderToScene, syncRgb555DitherStyle };

/**
 * Quantizes a `[0, 1]` channel to 5-bit RGB555 (`0..31`) via `src/cad`'s 4x4 Bayer ordered
 * dither and expands back to 8-bit `0..255` via exact 5-bit replication `(q5 << 3) | (q5 >> 2)`.
 */
export function quantizeRgb555BayerByte(v01: number, x: number, y: number, spread = 1.0): number {
  const clamped = THREE.MathUtils.clamp(v01, 0, 1);
  if (clamped <= 0) return 0;
  if (clamped >= 1) return 255;
  const raw = quantizeRgb555Bayer(clamped, x, y, spread);
  const q5 = Math.max(0, Math.min(31, Math.round((raw * 31) / 255)));
  return (q5 << 3) | (q5 >> 2);
}

export function getRgb555SurfaceTextures(): {
  albedoGrain: THREE.Texture;
  roughnessGrain: THREE.Texture;
} {
  const shared = cadGetRgb555SurfaceTextures();
  return {
    albedoGrain: shared.grainMap,
    roughnessGrain: shared.roughnessMap,
  };
}

export interface CadShaderOptions {
  edgeStrength?: number;
  ditherSpread?: number;
  bandCrispness?: number;
}

export function attachRgb555CadShader(
  mat: THREE.MeshStandardMaterial,
  opts?: CadShaderOptions
): THREE.MeshStandardMaterial {
  const edgeStrength = opts?.edgeStrength ?? 0.34;
  const ditherSpread = opts?.ditherSpread ?? 1.05;
  const bandCrispness = opts?.bandCrispness ?? 0.22;
  return cadAttachRgb555CadShader(mat, {
    attachSurfaceTextures: false,
    edgeInkStrength: edgeStrength,
    ditherMix: THREE.MathUtils.clamp(ditherSpread * 0.72, 0, 1),
    diffuseBlend: bandCrispness,
    diffuseBands: 10,
    steppedDiffuse: bandCrispness > 0.01,
  });
}

export interface CraftMaterialPalette {
  chassis: THREE.MeshStandardMaterial;
  undertray: THREE.MeshStandardMaterial;
  nose: THREE.MeshStandardMaterial;
  radomeTip: THREE.MeshStandardMaterial;
  fore: THREE.MeshStandardMaterial;
  mid: THREE.MeshStandardMaterial;
  aft: THREE.MeshStandardMaterial;
  spine: THREE.MeshStandardMaterial;
  intake: THREE.MeshStandardMaterial;
  nacelle: THREE.MeshStandardMaterial;
  tail: THREE.MeshStandardMaterial;
  wing: THREE.MeshStandardMaterial;
  wingTip: THREE.MeshStandardMaterial;
  flap: THREE.MeshStandardMaterial;
  fin: THREE.MeshStandardMaterial;
  canopyFrame: THREE.MeshStandardMaterial;
  door: THREE.MeshStandardMaterial;
  ramp: THREE.MeshStandardMaterial;
  glass: THREE.MeshStandardMaterial;
  hub: THREE.MeshStandardMaterial;
  cuff: THREE.MeshStandardMaterial;
  blade: THREE.MeshStandardMaterial;
  bell: THREE.MeshStandardMaterial;
  collar: THREE.MeshStandardMaterial;
  core: THREE.MeshStandardMaterial;
  rcs: THREE.MeshStandardMaterial;
  strut: THREE.MeshStandardMaterial;
  chrome: THREE.MeshStandardMaterial;
  pylon: THREE.MeshStandardMaterial;
  tub: THREE.MeshStandardMaterial;
  seat: THREE.MeshStandardMaterial;
  bolster: THREE.MeshStandardMaterial;
  dash: THREE.MeshStandardMaterial;
  mfd: THREE.MeshStandardMaterial;
  stick: THREE.MeshStandardMaterial;
  engine: THREE.MeshStandardMaterial;
  tank: THREE.MeshStandardMaterial;
  navPort: THREE.MeshStandardMaterial;
  navStbd: THREE.MeshStandardMaterial;
}

export function createCraftMaterials(finish: FinishPresetId): CraftMaterialPalette {
  const flat = true;
  const isFlatDither = finish === 'studio-flat';
  const isPrimer = finish === 'matte-primer';
  const { albedoGrain, roughnessGrain } = getRgb555SurfaceTextures();

  const edgeStrength = isFlatDither ? 0.58 : finish === 'cad-harlequin' ? 0.36 : 0.28;
  const ditherSpread = isFlatDither ? 1.35 : 1.05;
  const bandCrispness = isFlatDither ? 0.36 : 0.16;

  const make = (
    name: string,
    slot: keyof typeof HARLEQUIN_PALETTE,
    opts?: {
      roughness?: number;
      metalness?: number;
      emissive?: number;
      emissiveIntensity?: number;
      useGrain?: boolean;
    }
  ): THREE.MeshStandardMaterial => {
    const baseRough = opts?.roughness ?? (isPrimer ? 0.72 : finish === 'factory-gloss' ? 0.26 : 0.44);
    const baseMetal = opts?.metalness ?? (isPrimer ? 0.14 : finish === 'factory-gloss' ? 0.32 : 0.24);
    const useGrain = opts?.useGrain !== false && !opts?.emissive;
    const mat = new THREE.MeshStandardMaterial({
      name,
      color: resolvePanelColor(slot, finish),
      map: useGrain ? albedoGrain : null,
      roughnessMap: useGrain ? roughnessGrain : null,
      roughness: baseRough,
      metalness: baseMetal,
      emissive: opts?.emissive ? new THREE.Color(opts.emissive) : new THREE.Color(0x000000),
      emissiveIntensity: opts?.emissiveIntensity ?? (opts?.emissive ? 0.8 : 0),
      flatShading: flat,
    });
    return attachRgb555CadShader(mat, { edgeStrength, ditherSpread, bandCrispness });
  };

  const glass = new THREE.MeshStandardMaterial({
    name: 'Mat_Glass',
    color: 0x8be0ff,
    roughness: 0.08,
    metalness: 0.18,
    transparent: true,
    opacity: 0.38,
    depthWrite: false,
    flatShading: flat,
    side: THREE.FrontSide,
  });

  const core = new THREE.MeshStandardMaterial({
    name: 'Mat_NozzleCore',
    color: 0x7dd3fc,
    emissive: new THREE.Color(0x0ea5e9),
    emissiveIntensity: 1.35,
    roughness: 0.2,
    metalness: 0.1,
    flatShading: flat,
  });

  return {
    chassis: make('Mat_Chassis', 'chassis', { roughness: 0.64, metalness: 0.3 }),
    undertray: make('Mat_Undertray', 'undertray', { roughness: 0.74, metalness: 0.22 }),
    nose: make('Mat_Nose', 'nose_cone'),
    radomeTip: make('Mat_RadomeTip', 'radome_tip', { roughness: 0.52, metalness: 0.16 }),
    fore: make('Mat_FuselageFore', 'fuselage_fore'),
    mid: make('Mat_Fuselage', 'fuselage_mid'),
    aft: make('Mat_FuselageAft', 'fuselage_aft'),
    spine: make('Mat_DorsalSpine', 'spine_dorsal'),
    intake: make('Mat_IntakeLip', 'intake_lip', { metalness: 0.38, roughness: 0.36 }),
    nacelle: make('Mat_Nacelle', 'nacelle', { metalness: 0.36 }),
    tail: make('Mat_TailBoom', 'tail_boom'),
    wing: make('Mat_Wing', 'wing_main'),
    wingTip: make('Mat_WingTip', 'wing_tip'),
    flap: make('Mat_Flap', 'wing_flap'),
    fin: make('Mat_Fin', 'tail_fin'),
    canopyFrame: make('Mat_CanopyFrame', 'canopy_frame', { roughness: 0.38, metalness: 0.32 }),
    door: make('Mat_Door', 'door_front'),
    ramp: make('Mat_Ramp', 'cargo_ramp'),
    glass,
    hub: make('Mat_RotorHub', 'rotor_hub', { metalness: 0.62, roughness: 0.3 }),
    cuff: make('Mat_RotorCuff', 'rotor_cuff', { metalness: 0.58, roughness: 0.36 }),
    blade: make('Mat_RotorBlade', 'rotor_blade', { metalness: 0.4, roughness: 0.32 }),
    bell: make('Mat_NozzleBell', 'nozzle_bell', { metalness: 0.74, roughness: 0.3 }),
    collar: make('Mat_NozzleCollar', 'nozzle_collar', { metalness: 0.68, roughness: 0.34 }),
    core,
    rcs: make('Mat_RcsPod', 'rcs_pod', { metalness: 0.58, roughness: 0.32 }),
    strut: make('Mat_Strut', 'skid_strut', { metalness: 0.54, roughness: 0.38 }),
    chrome: make('Mat_OleoChrome', 'oleo_chrome', { metalness: 0.85, roughness: 0.16, useGrain: false }),
    pylon: make('Mat_Pylon', 'pylon_pod'),
    tub: make('Mat_CockpitTub', 'interior_tub', { roughness: 0.75, metalness: 0.18 }),
    seat: make('Mat_Seat', 'interior_seat', { roughness: 0.68, metalness: 0.08 }),
    bolster: make('Mat_SeatBolster', 'interior_bolster', { roughness: 0.76, metalness: 0.06 }),
    dash: make('Mat_Dash', 'interior_dash', { roughness: 0.62, metalness: 0.18 }),
    mfd: make('Mat_MfdScreen', 'interior_mfd', { emissive: 0x06b6d4, emissiveIntensity: 0.95, roughness: 0.15, useGrain: false }),
    stick: make('Mat_Stick', 'interior_stick', { roughness: 0.42, metalness: 0.35 }),
    engine: make('Mat_Engine', 'engine', { metalness: 0.52, roughness: 0.38 }),
    tank: make('Mat_FuelTank', 'fuel_tank', { metalness: 0.34, roughness: 0.4 }),
    navPort: make('Mat_NavPort', 'nav_port', { emissive: 0xef4444, emissiveIntensity: 1.1, roughness: 0.15, useGrain: false }),
    navStbd: make('Mat_NavStbd', 'nav_stbd', { emissive: 0x22c55e, emissiveIntensity: 1.1, roughness: 0.15, useGrain: false }),
  };
}
