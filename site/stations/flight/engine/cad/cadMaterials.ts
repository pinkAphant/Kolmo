import * as THREE from 'three';
import { decorateCadShellGeometry } from '../cadLoft';
import { HARLEQUIN_PALETTE, resolvePanelColor, type FinishPresetId } from '../vehicleSpecs';

/**
 * 4x4 Bayer threshold matrix normalized to `[-0.5, +0.5)` for hardware-authentic
 * 15-bit RGB555 (`0..31` per channel) ordered dithering.
 */
const BAYER_4X4 = [
  0 / 16 - 0.5,  8 / 16 - 0.5,  2 / 16 - 0.5, 10 / 16 - 0.5,
  12 / 16 - 0.5, 4 / 16 - 0.5, 14 / 16 - 0.5,  6 / 16 - 0.5,
  3 / 16 - 0.5, 11 / 16 - 0.5,  1 / 16 - 0.5,  9 / 16 - 0.5,
  15 / 16 - 0.5, 7 / 16 - 0.5, 13 / 16 - 0.5,  5 / 16 - 0.5,
] as const;

/**
 * Quantizes a `[0, 1]` channel to 5-bit (`31` steps = RGB555) using 4x4 Bayer ordered dithering
 * and expands back to 8-bit `0..255` via `(q5 << 3) | (q5 >> 2)`.
 */
export function quantizeRgb555BayerByte(v01: number, x: number, y: number, spread = 1.0): number {
  const b = BAYER_4X4[((y & 3) << 2) | (x & 3)];
  const dithered = THREE.MathUtils.clamp(v01 + (b * spread) / 31.0, 0, 1);
  const q5 = Math.max(0, Math.min(31, Math.round(dithered * 31)));
  return (q5 << 3) | (q5 >> 2);
}

function hash2d(x: number, y: number, seed: number): number {
  let n = Math.imul(x * 374761393 + y * 668265263 + seed * 1442695041, 1274126177);
  n = (n ^ (n >>> 13)) >>> 0;
  return (n & 0xffff) / 0xffff;
}

let cachedAlbedoGrain: THREE.Texture | null = null;
let cachedRoughnessGrain: THREE.Texture | null = null;

function createRgbaTexture(data: Uint8Array, size: number, colorSpace: THREE.ColorSpace, magFilter: THREE.MagnificationTextureFilter): THREE.Texture {
  let tex: THREE.Texture;
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const img = ctx.createImageData(size, size);
      img.data.set(data);
      ctx.putImageData(img, 0, 0);
      tex = new THREE.CanvasTexture(canvas);
    } else {
      tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    }
  } else {
    tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  }
  tex.colorSpace = colorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = magFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Procedural 128x128 tileable RGB555-quantized brushed aircraft skin & roughness textures.
 * Uses `CanvasTexture` in browser (serializable by `GLTFExporter` with zero warnings)
 * and `DataTexture` in headless Node environments.
 */
export function getRgb555SurfaceTextures(): {
  albedoGrain: THREE.Texture;
  roughnessGrain: THREE.Texture;
} {
  if (cachedAlbedoGrain && cachedRoughnessGrain) {
    return { albedoGrain: cachedAlbedoGrain, roughnessGrain: cachedRoughnessGrain };
  }

  const S = 128;
  const albedoData = new Uint8Array(S * S * 4);
  const roughData = new Uint8Array(S * S * 4);

  for (let y = 0; y < S; y++) {
    const streak = (hash2d(0, y, 17) - 0.5) * 0.045;
    const panelSeamY = y === 0 || y === 64 ? -0.055 : 0;
    for (let x = 0; x < S; x++) {
      const fine = (hash2d(x, y, 91) - 0.5) * 0.035;
      const rivet =
        ((x === 6 || x === 70) && (y % 16 === 4)) || ((y === 6 || y === 70) && (x % 16 === 4))
          ? -0.045
          : 0;
      const lum = THREE.MathUtils.clamp(0.97 + streak + fine + panelSeamY + rivet, 0.88, 1.0);
      const qByte = quantizeRgb555BayerByte(lum, x, y, 1.0);

      const idx = (y * S + x) * 4;
      albedoData[idx] = qByte;
      albedoData[idx + 1] = qByte;
      albedoData[idx + 2] = qByte;
      albedoData[idx + 3] = 255;

      const rVal = THREE.MathUtils.clamp(0.82 - streak * 1.4 + fine * 1.6 - rivet * 1.5, 0.55, 1.0);
      const rByte = quantizeRgb555BayerByte(rVal, x, y, 1.0);
      roughData[idx] = rByte;
      roughData[idx + 1] = rByte;
      roughData[idx + 2] = rByte;
      roughData[idx + 3] = 255;
    }
  }

  cachedAlbedoGrain = createRgbaTexture(albedoData, S, THREE.SRGBColorSpace, THREE.NearestFilter);
  cachedAlbedoGrain.userData._cadProceduralGrain = true;
  cachedRoughnessGrain = createRgbaTexture(roughData, S, THREE.NoColorSpace, THREE.LinearFilter);
  cachedRoughnessGrain.userData._cadProceduralGrain = true;
  return { albedoGrain: cachedAlbedoGrain, roughnessGrain: cachedRoughnessGrain };
}

export interface CadShaderOptions {
  /** Strength of the 1.0px `fwidth()` screen-space CAD panel seam line (`0..1`). */
  edgeStrength?: number;
  /** RGB555 4x4 Bayer dither spread (`0` disables, `1.0` standard 5-bit hardware precision, `1.35` crisp dither). */
  ditherSpread?: number;
  /** Optional subtle lighting band crispness (`0` smooth lighting, `0.35` crisp studio hardware steps). */
  bandCrispness?: number;
}

const cadShaderByMaterial = new WeakMap<
  THREE.Material,
  { uniforms?: Record<string, { value: number }> }
>();

/**
 * Attaches screen-space RGB555 (32-level per channel) 4x4 Bayer ordered dithering
 * and 1.0px `fwidth()` screen-space CAD crease borders to any `MeshStandardMaterial`.
 */
export function attachRgb555CadShader(
  mat: THREE.MeshStandardMaterial,
  opts?: CadShaderOptions
): THREE.MeshStandardMaterial {
  const edgeStrength = opts?.edgeStrength ?? 0.34;
  const ditherSpread = opts?.ditherSpread ?? 1.05;
  const bandCrispness = opts?.bandCrispness ?? 0.22;

  mat.userData.cadBaseEdgeStrength = edgeStrength;
  mat.userData.cadBaseDitherSpread = ditherSpread;
  mat.userData.cadBaseBandCrispness = bandCrispness;
  mat.userData.cadEdgeStrength = edgeStrength;
  mat.userData.cadDitherSpread = ditherSpread;
  mat.userData.cadBandCrispness = bandCrispness;

  mat.customProgramCacheKey = () => 'rgb555_cad_v2';

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uCadEdgeStrength = { value: mat.userData.cadEdgeStrength ?? edgeStrength };
    shader.uniforms.uCadDitherSpread = { value: mat.userData.cadDitherSpread ?? ditherSpread };
    shader.uniforms.uCadBandCrispness = { value: mat.userData.cadBandCrispness ?? bandCrispness };
    cadShaderByMaterial.set(mat, shader as { uniforms?: Record<string, { value: number }> });

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute vec3 _cadBary;
attribute vec3 _cadEdge;
varying vec3 vCadBary;
varying vec3 vCadEdge;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vCadBary = _cadBary;
vCadEdge = _cadEdge;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uCadEdgeStrength;
uniform float uCadDitherSpread;
uniform float uCadBandCrispness;
varying vec3 vCadBary;
varying vec3 vCadEdge;

float cadBayer4x4(ivec2 p) {
  int idx = ((p.y & 3) << 2) | (p.x & 3);
  if (idx == 0) return -0.5000;
  if (idx == 1) return  0.0000;
  if (idx == 2) return -0.3750;
  if (idx == 3) return  0.1250;
  if (idx == 4) return  0.2500;
  if (idx == 5) return -0.2500;
  if (idx == 6) return  0.3750;
  if (idx == 7) return -0.1250;
  if (idx == 8) return -0.3125;
  if (idx == 9) return  0.1875;
  if (idx == 10) return -0.4375;
  if (idx == 11) return  0.0625;
  if (idx == 12) return  0.4375;
  if (idx == 13) return -0.0625;
  if (idx == 14) return  0.3125;
  return -0.1875;
}

vec3 cadQuantizeRgb555(vec3 col, vec2 fragCoord, float spread) {
  float b = cadBayer4x4(ivec2(mod(fragCoord, 4.0)));
  vec3 c = clamp(col, 0.0, 1.0);
  vec3 q = floor(clamp(c + (b * spread) / 31.0, 0.0, 1.0) * 31.0 + 0.5) / 31.0;
  return q;
}`
      )
      .replace(
        '#include <opaque_fragment>',
        `if (uCadBandCrispness > 0.01) {
  float lum = max(max(outgoingLight.r, outgoingLight.g), max(outgoingLight.b, 0.001));
  float steppedLum = floor(lum * 14.0 + 0.5) / 14.0;
  outgoingLight *= mix(1.0, steppedLum / lum, uCadBandCrispness);
}
if (uCadEdgeStrength > 0.005 && (vCadEdge.x + vCadEdge.y + vCadEdge.z) > 0.1) {
  vec3 fw = max(fwidth(vCadBary), vec3(1e-4));
  vec3 edgeDist = vCadBary / fw;
  float e0 = mix(10.0, edgeDist.x, step(0.5, vCadEdge.x));
  float e1 = mix(10.0, edgeDist.y, step(0.5, vCadEdge.y));
  float e2 = mix(10.0, edgeDist.z, step(0.5, vCadEdge.z));
  float minPx = min(e0, min(e1, e2));
  float ink = (1.0 - smoothstep(0.35, 1.25, minPx)) * uCadEdgeStrength;
  outgoingLight = mix(outgoingLight, outgoingLight * 0.16, ink);
}
#include <opaque_fragment>`
      )
      .replace(
        '#include <dithering_fragment>',
        `#include <dithering_fragment>
if (uCadDitherSpread > 0.01) {
  gl_FragColor.rgb = cadQuantizeRgb555(gl_FragColor.rgb, gl_FragCoord.xy, uCadDitherSpread);
}`
      );
  };

  return mat;
}

/**
 * Updates live RGB555 Bayer dither and 1.0px `fwidth()` CAD seam uniforms across a scene tree
 * with zero geometry rebuilds and zero Z-fighting wireframe overlays.
 */
export function syncRgb555DitherStyle(root: THREE.Object3D, enabled: boolean): void {
  const seen = new Set<THREE.Material>();
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) {
      if (!m || seen.has(m)) continue;
      seen.add(m);
      if (!(m instanceof THREE.MeshStandardMaterial) || m.transparent) continue;
      if (m.userData.cadBaseEdgeStrength === undefined) continue;
      const baseEdge = Number(m.userData.cadBaseEdgeStrength ?? 0.34);
      const baseDither = Number(m.userData.cadBaseDitherSpread ?? 1.05);
      const baseBand = Number(m.userData.cadBaseBandCrispness ?? 0.22);

      const nextEdge = enabled ? Math.max(baseEdge, 0.62) : baseEdge * 0.4;
      const nextDither = enabled ? Math.max(baseDither, 1.25) : 0.0;
      const nextBand = enabled ? Math.max(baseBand, 0.32) : 0.0;

      m.userData.cadEdgeStrength = nextEdge;
      m.userData.cadDitherSpread = nextDither;
      m.userData.cadBandCrispness = nextBand;

      const shader = cadShaderByMaterial.get(m);
      if (shader?.uniforms) {
        if (shader.uniforms.uCadEdgeStrength) shader.uniforms.uCadEdgeStrength.value = nextEdge;
        if (shader.uniforms.uCadDitherSpread) shader.uniforms.uCadDitherSpread.value = nextDither;
        if (shader.uniforms.uCadBandCrispness) shader.uniforms.uCadBandCrispness.value = nextBand;
      }
    }
  });
}

/**
 * Applies the RGB555 Bayer dither + 1.0px CAD crease shader across an imported or GLB-reloaded scene tree
 * (such as `<KhrVehicle>` in the Flight Range), ensuring missing `_cadBary` / `_cadEdge` attributes are populated.
 */
export function applyRgb555ShaderToScene(root: THREE.Object3D, boostDither = false): void {
  const seenGeos = new Set<THREE.BufferGeometry>();
  const seenMats = new Set<THREE.Material>();
  const { albedoGrain, roughnessGrain } = getRgb555SurfaceTextures();
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const geo = obj.geometry;
    if (geo && !seenGeos.has(geo)) {
      seenGeos.add(geo);
      if (!geo.attributes._cadBary || !geo.attributes._cadEdge) {
        decorateCadShellGeometry(geo, 0.92);
      }
    }
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) {
      if (!m || seenMats.has(m)) continue;
      seenMats.add(m);
      if (m instanceof THREE.MeshStandardMaterial && !m.transparent) {
        if (!m.map && !m.roughnessMap && m.emissiveIntensity <= 0.01 && m.metalness < 0.8 && !m.vertexColors) {
          m.map = albedoGrain;
          m.roughnessMap = roughnessGrain;
        }
        attachRgb555CadShader(m, {
          edgeStrength: boostDither ? 0.62 : 0.3,
          ditherSpread: boostDither ? 1.25 : 0.0,
          bandCrispness: boostDither ? 0.32 : 0.0,
        });
        m.needsUpdate = true;
      }
    }
  });
  syncRgb555DitherStyle(root, boostDither);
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

/**
 * Builds the 39-material industrial aerospace palette with RGB555 Bayer surface grain,
 * crisp metallic/dielectric contrast, and 1.0px screen-space CAD seam definition.
 */
export function createCraftMaterials(finish: FinishPresetId): CraftMaterialPalette {
  const flat = finish !== 'factory-gloss';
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
