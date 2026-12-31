import * as THREE from 'three';
import {
    applyRgb555ShaderToScene,
    attachRgb555CadShader,
    createCadMaterial,
    getRgb555SurfaceTextures,
    quantizeRgb555BayerByte,
    syncRgb555DitherStyle,
} from '../cad/presentation.ts';
import { HARLEQUIN_PALETTE, resolvePanelColor, type FinishPresetId } from './vehicleSpecs.ts';

export {
  applyRgb555ShaderToScene,
  attachRgb555CadShader,
  getRgb555SurfaceTextures,
  quantizeRgb555BayerByte,
  syncRgb555DitherStyle,
};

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

const ALLOCATED_BY_PALETTE = new WeakMap<CraftMaterialPalette, Set<THREE.Material>>();

export function getAllocatedCraftMaterials(palette: CraftMaterialPalette): readonly THREE.Material[] {
  const tracked = ALLOCATED_BY_PALETTE.get(palette);
  return tracked ? [...tracked] : [];
}

export function createCraftMaterials(finish: FinishPresetId): CraftMaterialPalette {
  const isFlatDither = finish === 'studio-flat';
  const isPrimer = finish === 'matte-primer';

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
    },
  ): THREE.MeshStandardMaterial => {
    const baseRough = opts?.roughness ?? (isPrimer ? 0.72 : finish === 'factory-gloss' ? 0.26 : 0.44);
    const baseMetal = opts?.metalness ?? (isPrimer ? 0.14 : finish === 'factory-gloss' ? 0.32 : 0.24);
    const useGrain = opts?.useGrain !== false && !opts?.emissive;
    const mat = createCadMaterial(name, resolvePanelColor(slot, finish), {
      roughness: baseRough,
      metalness: baseMetal,
      ...(opts?.emissive !== undefined
        ? { emissive: opts.emissive, emissiveIntensity: opts.emissiveIntensity ?? 0.8 }
        : {}),
      flatShading: true,
      noCadShader: true,
    });
    return attachRgb555CadShader(mat, {
      attachSurfaceTextures: useGrain,
      edgeInkStrength: edgeStrength,
      ditherMix: THREE.MathUtils.clamp(ditherSpread * 0.72, 0, 1),
      diffuseBlend: bandCrispness,
      diffuseBands: 10,
      steppedDiffuse: bandCrispness > 0.01,
    });
  };

  const factories: Record<keyof CraftMaterialPalette, () => THREE.MeshStandardMaterial> = {
    chassis: () => make('Mat_Chassis', 'chassis', { roughness: 0.64, metalness: 0.3 }),
    undertray: () => make('Mat_Undertray', 'undertray', { roughness: 0.74, metalness: 0.22 }),
    nose: () => make('Mat_Nose', 'nose_cone'),
    radomeTip: () => make('Mat_RadomeTip', 'radome_tip', { roughness: 0.52, metalness: 0.16 }),
    fore: () => make('Mat_FuselageFore', 'fuselage_fore'),
    mid: () => make('Mat_Fuselage', 'fuselage_mid'),
    aft: () => make('Mat_FuselageAft', 'fuselage_aft'),
    spine: () => make('Mat_DorsalSpine', 'spine_dorsal'),
    intake: () => make('Mat_IntakeLip', 'intake_lip', { metalness: 0.38, roughness: 0.36 }),
    nacelle: () => make('Mat_Nacelle', 'nacelle', { metalness: 0.36 }),
    tail: () => make('Mat_TailBoom', 'tail_boom'),
    wing: () => make('Mat_Wing', 'wing_main'),
    wingTip: () => make('Mat_WingTip', 'wing_tip'),
    flap: () => make('Mat_Flap', 'wing_flap'),
    fin: () => make('Mat_Fin', 'tail_fin'),
    canopyFrame: () => make('Mat_CanopyFrame', 'canopy_frame', { roughness: 0.38, metalness: 0.32 }),
    door: () => make('Mat_Door', 'door_front'),
    ramp: () => make('Mat_Ramp', 'cargo_ramp'),
    glass: () =>
      createCadMaterial('Mat_Glass', 0x8be0ff, {
        roughness: 0.08,
        metalness: 0.18,
        transparent: true,
        opacity: 0.38,
        flatShading: true,
        side: THREE.FrontSide,
      }),
    hub: () => make('Mat_RotorHub', 'rotor_hub', { metalness: 0.62, roughness: 0.3 }),
    cuff: () => make('Mat_RotorCuff', 'rotor_cuff', { metalness: 0.58, roughness: 0.36 }),
    blade: () => make('Mat_RotorBlade', 'rotor_blade', { metalness: 0.4, roughness: 0.32 }),
    bell: () => make('Mat_NozzleBell', 'nozzle_bell', { metalness: 0.74, roughness: 0.3 }),
    collar: () => make('Mat_NozzleCollar', 'nozzle_collar', { metalness: 0.68, roughness: 0.34 }),
    core: () =>
      createCadMaterial('Mat_NozzleCore', 0x7dd3fc, {
        emissive: 0x0ea5e9,
        emissiveIntensity: 1.35,
        roughness: 0.2,
        metalness: 0.1,
        flatShading: true,
        noCadShader: true,
      }),
    rcs: () => make('Mat_RcsPod', 'rcs_pod', { metalness: 0.58, roughness: 0.32 }),
    strut: () => make('Mat_Strut', 'skid_strut', { metalness: 0.54, roughness: 0.38 }),
    chrome: () => make('Mat_OleoChrome', 'oleo_chrome', { metalness: 0.85, roughness: 0.16, useGrain: false }),
    pylon: () => make('Mat_Pylon', 'pylon_pod'),
    tub: () => make('Mat_CockpitTub', 'interior_tub', { roughness: 0.75, metalness: 0.18 }),
    seat: () => make('Mat_Seat', 'interior_seat', { roughness: 0.68, metalness: 0.08 }),
    bolster: () => make('Mat_SeatBolster', 'interior_bolster', { roughness: 0.76, metalness: 0.06 }),
    dash: () => make('Mat_Dash', 'interior_dash', { roughness: 0.62, metalness: 0.18 }),
    mfd: () =>
      make('Mat_MfdScreen', 'interior_mfd', {
        emissive: 0x06b6d4,
        emissiveIntensity: 0.95,
        roughness: 0.15,
        useGrain: false,
      }),
    stick: () => make('Mat_Stick', 'interior_stick', { roughness: 0.42, metalness: 0.35 }),
    engine: () => make('Mat_Engine', 'engine', { metalness: 0.52, roughness: 0.38 }),
    tank: () => make('Mat_FuelTank', 'fuel_tank', { metalness: 0.34, roughness: 0.4 }),
    navPort: () =>
      make('Mat_NavPort', 'nav_port', {
        emissive: 0xef4444,
        emissiveIntensity: 1.1,
        roughness: 0.15,
        useGrain: false,
      }),
    navStbd: () =>
      make('Mat_NavStbd', 'nav_stbd', {
        emissive: 0x22c55e,
        emissiveIntensity: 1.1,
        roughness: 0.15,
        useGrain: false,
      }),
  };

  const cache = new Map<keyof CraftMaterialPalette, THREE.MeshStandardMaterial>();
  const allocated = new Set<THREE.Material>();
  const palette = {} as CraftMaterialPalette;
  ALLOCATED_BY_PALETTE.set(palette, allocated);

  for (const key of Object.keys(factories) as (keyof CraftMaterialPalette)[]) {
    Object.defineProperty(palette, key, {
      enumerable: true,
      configurable: true,
      get(): THREE.MeshStandardMaterial {
        let mat = cache.get(key);
        if (!mat) {
          mat = factories[key]();
          cache.set(key, mat);
          allocated.add(mat);
        }
        return mat;
      },
    });
  }

  return palette;
}
