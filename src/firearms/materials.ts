import * as THREE from "three";
import { disposeObjectTree, isSharedCachedTexture } from "../cad/presentation.ts";
import { enforceFlatOpaqueMaterials as enforceFlatShadingOnOpaqueMaterials } from "../cad/presentation.ts";
import type { AmmoPayloadId, FinishPresetId, UvInspectMode } from "./physicsSchema.ts";

export { disposeObjectTree, enforceFlatShadingOnOpaqueMaterials };

export interface TrimSheetAtlasBundle {
  readonly width: number;
  readonly height: number;
  readonly albedoData: Uint8Array;
  readonly normalData: Uint8Array;
  readonly roughnessData: Uint8Array;
  readonly maskData: Uint8Array;
  readonly checkerData: Uint8Array;
  readonly albedoTex: THREE.DataTexture;
  readonly normalTex: THREE.DataTexture;
  readonly roughnessTex: THREE.DataTexture;
  readonly maskTex: THREE.DataTexture;
  readonly checkerTex: THREE.DataTexture;
}

let cachedBundle: TrimSheetAtlasBundle | null = null;
let trimSheetRefCount = 0;

const _wireTint = new THREE.Color();
const _wireLiftLight = new THREE.Color(0xe2e8f0);

function disposeBundleTextures(bundle: TrimSheetAtlasBundle): void {
  bundle.albedoTex.dispose();
  bundle.normalTex.dispose();
  bundle.roughnessTex.dispose();
  bundle.maskTex.dispose();
  bundle.checkerTex.dispose();
}

export function getTrimSheetRefCount(): number {
  return trimSheetRefCount;
}

/**
 * Explicitly releases the cached procedural trim-sheet `DataTexture` instances immediately.
 */
export function disposeTrimSheetBundle(): void {
  if (cachedBundle) {
    disposeBundleTextures(cachedBundle);
    cachedBundle = null;
  }
  trimSheetRefCount = 0;
}

function acquireTrimSheetBundle(enableTextures: boolean): TrimSheetAtlasBundle | null {
  if (!enableTextures) return null;
  const b = getTrimSheetBundle();
  trimSheetRefCount += 1;
  return b;
}

function releaseTrimSheetBundle(): void {
  if (trimSheetRefCount > 0) {
    trimSheetRefCount -= 1;
  }
  if (trimSheetRefCount === 0 && cachedBundle) {
    disposeBundleTextures(cachedBundle);
    cachedBundle = null;
  }
}

/**
 * Collects all `THREE.Texture` instances referenced by a material or material array
 * (including standard PBR maps and `ShaderMaterial` uniform values).
 */
export function collectMaterialTextures(
  material: THREE.Material | THREE.Material[] | null | undefined,
  target: Set<THREE.Texture> = new Set(),
): Set<THREE.Texture> {
  if (!material) return target;
  const list = Array.isArray(material) ? material : [material];
  for (const mat of list) {
    const rec = mat as unknown as Record<string, unknown>;
    for (const val of Object.values(rec)) {
      if (val instanceof THREE.Texture) {
        target.add(val);
      }
    }
    if (mat instanceof THREE.ShaderMaterial && mat.uniforms) {
      for (const u of Object.values(mat.uniforms)) {
        if (u && u.value instanceof THREE.Texture) {
          target.add(u.value);
        }
      }
    }
  }
  return target;
}

/**
 * Collects all `THREE.Texture` instances referenced across an `Object3D` hierarchy.
 */
export function collectObject3DTextures(
  root: THREE.Object3D,
  target: Set<THREE.Texture> = new Set(),
): Set<THREE.Texture> {
  root.traverse((obj) => {
    const meshLike = obj as THREE.Mesh;
    if (meshLike.material) {
      collectMaterialTextures(meshLike.material, target);
    }
  });
  return target;
}

/**
 * Disposes all unique geometries, materials, and textures owned by an `Object3D` subtree.
 * Uses shared `src/cad/disposeObjectTree` when no custom skip sets are needed, and respects
 * `skipTextures` / `skipMaterials` + shared CAD texture caches when ownership has transferred.
 */
export function disposeObject3DResources(
  root: THREE.Object3D,
  opts?: {
    skipTextures?: ReadonlySet<THREE.Texture>;
    skipMaterials?: ReadonlySet<THREE.Material>;
  },
): { geometries: number; materials: number; textures: number } {
  const geos = new Set<THREE.BufferGeometry>();
  const mats = new Set<THREE.Material>();
  const texs = new Set<THREE.Texture>();

  root.traverse((obj) => {
    const meshLike = obj as THREE.Mesh;
    if (meshLike.geometry instanceof THREE.BufferGeometry) {
      geos.add(meshLike.geometry);
    }
    if (meshLike.material) {
      const mList = Array.isArray(meshLike.material) ? meshLike.material : [meshLike.material];
      for (const m of mList) {
        if (!opts?.skipMaterials?.has(m)) {
          mats.add(m);
        }
        collectMaterialTextures(m, texs);
      }
    }
  });

  if (!opts?.skipTextures && !opts?.skipMaterials) {
    let disposedTexCount = 0;
    texs.forEach((t) => {
      if (!isSharedCachedTexture(t)) disposedTexCount += 1;
    });
    disposeObjectTree(root, { disposeTextures: true });
    return {
      geometries: geos.size,
      materials: mats.size,
      textures: disposedTexCount,
    };
  }

  geos.forEach((g) => g.dispose());
  let disposedTexCount = 0;
  texs.forEach((t) => {
    if (!opts?.skipTextures?.has(t) && !isSharedCachedTexture(t)) {
      t.dispose();
      disposedTexCount += 1;
    }
  });
  mats.forEach((m) => m.dispose());

  return {
    geometries: geos.size,
    materials: mats.size,
    textures: disposedTexCount,
  };
}

/**
 * Generates a pure headless RGBA `DataTexture` 4-band procedural trim sheet atlas
 * (zero DOM/Canvas2D dependencies; works identically in Node >=22 and WebGL/WebGPU browsers).
 *
 * UV trim bands (v = 0 at bottom, v = 1 at top):
 * - Band 3 (v in [0.75, 1.00]): Directional CNC-brushed / Parkerized ordnance steel
 * - Band 2 (v in [0.50, 0.75]): High-definition 1:1 diamond laser-stippled polymer
 * - Band 1 (v in [0.25, 0.50]): Hand-rubbed straight-grain walnut
 * - Band 0 (v in [0.00, 0.25]): Machined slide serrations, ribs, and helical coils
 */
export function getTrimSheetBundle(size = 256): TrimSheetAtlasBundle {
  if (cachedBundle) return cachedBundle;

  const bandPx = size / 4;
  const heights = new Float32Array(size * size);

  let seed = 4242;
  const rand = (): number => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  const rowGrain = Array.from({ length: size }, () => rand() - 0.5);
  const colGrain = Array.from({ length: size }, () => rand() - 0.5);

  const albedoData = new Uint8Array(size * size * 4);
  const roughnessData = new Uint8Array(size * size * 4);
  const maskData = new Uint8Array(size * size * 4);
  const normalData = new Uint8Array(size * size * 4);
  const checkerData = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    const band = y < bandPx ? 3 : y < bandPx * 2 ? 2 : y < bandPx * 3 ? 1 : 0;
    const localY = y % bandPx;

    for (let x = 0; x < size; x++) {
      let h = 0.55;
      let shade = 236;
      let roughByte = 200;

      if (band === 3) {
        const microHone =
          rowGrain[y]! * 0.042 +
          Math.sin(y * 1.15) * 0.014 +
          Math.sin(y * 0.28 + Math.sin((x / size) * Math.PI * 4) * 0.25) * 0.011;
        const phosphate = colGrain[(x * 3 + y * 7) % size]! * 0.021;
        const borderWear =
          localY < 3 ? (3 - localY) * 0.03 : localY > bandPx - 4 ? (localY - (bandPx - 4)) * 0.03 : 0;
        h = 0.52 + microHone + phosphate + borderWear * 0.55;
        shade = Math.round(227 + (microHone + phosphate) * 145 + borderWear * 185);
        roughByte = Math.round(212 - (microHone + phosphate) * 185 - borderWear * 215);
      } else if (band === 2) {
        const cell = 8;
        const gx = x % cell;
        const gy = localY % cell;
        const rowShift = Math.floor(localY / cell) % 2 === 0 ? 0 : 4;
        const cx = ((gx + rowShift) % cell) - 3.5;
        const cy = gy - 3.5;
        const manhattan = (Math.abs(cx) + Math.abs(cy)) / 4.4;
        const pyramid = Math.max(0, Math.min(1, 1.08 - manhattan));
        const flatTop = Math.min(0.86, pyramid);
        const matteNoise = colGrain[(x * 5 + y * 13) % size]! * 0.028;
        h = 0.38 + flatTop * 0.28 + matteNoise;
        shade = Math.round(196 + flatTop * 36 + matteNoise * 75);
        roughByte = Math.round(246 - flatTop * 22);
      } else if (band === 1) {
        const driftY = y + Math.sin((x / size) * Math.PI * 2) * 3.8 + colGrain[x]! * 0.9;
        const rowA = ((Math.floor(driftY) % size) + size) % size;
        const rowB = (rowA + 1) % size;
        const frac = driftY - Math.floor(driftY);
        const fiberStreak = rowGrain[rowA]! * (1 - frac) + rowGrain[rowB]! * frac;
        const broadGrowthRing =
          Math.sin((localY / bandPx) * Math.PI * 6.0 + Math.sin((x / size) * Math.PI * 2) * 0.35) *
          0.3;
        const vesselPore =
          colGrain[(x + y * 19) % size]! < -0.43 && (x + y * 3) % 11 < 2 ? -0.21 : 0;
        const woodVal = broadGrowthRing * 0.48 + fiberStreak * 0.68 + vesselPore;
        h = 0.48 + woodVal * 0.16;
        shade = Math.round(205 + woodVal * 72);
        roughByte = Math.round(210 - woodVal * 38 - vesselPore * 115);
      } else {
        const period = Math.max(8, Math.round(size / 36));
        const phase = ((x % period) + period) % period;
        const normP = phase / period;
        const crown =
          normP < 0.18
            ? normP / 0.18
            : normP < 0.58
              ? 1.0
              : normP < 0.76
                ? 1.0 - (normP - 0.58) / 0.18
                : 0.0;
        const brush = rowGrain[y]! * 0.025 + Math.sin(y * 1.4) * 0.008;
        h = 0.18 + crown * 0.66 + brush;
        shade = Math.round(132 + crown * 114 + brush * 85);
        roughByte = Math.round(244 - crown * 64);
      }

      heights[y * size + x] = h;
      const pIdx = (y * size + x) * 4;
      const clampedShade = Math.max(118, Math.min(253, shade));
      albedoData[pIdx] = clampedShade;
      albedoData[pIdx + 1] = clampedShade;
      albedoData[pIdx + 2] = clampedShade;
      albedoData[pIdx + 3] = 255;

      const clampedRough = Math.max(130, Math.min(255, roughByte));
      roughnessData[pIdx] = clampedRough;
      roughnessData[pIdx + 1] = clampedRough;
      roughnessData[pIdx + 2] = clampedRough;
      roughnessData[pIdx + 3] = 255;

      const isBandDivider = localY === 0 && y > 0;
      if (isBandDivider) {
        maskData[pIdx] = 11;
        maskData[pIdx + 1] = 15;
        maskData[pIdx + 2] = 23;
        maskData[pIdx + 3] = 255;
      } else {
        const factor = 0.58 + h * 0.42;
        const baseRgb =
          band === 3
            ? [56, 189, 248]
            : band === 2
              ? [245, 158, 11]
              : band === 1
                ? [16, 185, 129]
                : [168, 85, 247];
        maskData[pIdx] = Math.min(255, Math.round(baseRgb[0]! * factor));
        maskData[pIdx + 1] = Math.min(255, Math.round(baseRgb[1]! * factor));
        maskData[pIdx + 2] = Math.min(255, Math.round(baseRgb[2]! * factor));
        maskData[pIdx + 3] = 255;
      }

      if (isBandDivider) {
        checkerData[pIdx] = 56;
        checkerData[pIdx + 1] = 189;
        checkerData[pIdx + 2] = 248;
        checkerData[pIdx + 3] = 255;
      } else {
        const cell = Math.max(4, Math.floor(size / 32));
        const even = (Math.floor(x / cell) + Math.floor(y / cell)) % 2 === 0;
        checkerData[pIdx] = even ? 30 : 71;
        checkerData[pIdx + 1] = even ? 41 : 85;
        checkerData[pIdx + 2] = even ? 59 : 105;
        checkerData[pIdx + 3] = 255;
      }
    }
  }

  const strength = 0.62;
  const sampleH = (x: number, y: number): number => {
    const wx = ((x % size) + size) % size;
    const bandStart = Math.floor(Math.max(0, Math.min(size - 1, y)) / bandPx) * bandPx;
    const wy = Math.max(bandStart, Math.min(bandStart + bandPx - 1, y));
    return heights[wy * size + wx]!;
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const tl = sampleH(x - 1, y - 1);
      const t = sampleH(x, y - 1);
      const tr = sampleH(x + 1, y - 1);
      const l = sampleH(x - 1, y);
      const r = sampleH(x + 1, y);
      const bl = sampleH(x - 1, y + 1);
      const b = sampleH(x, y + 1);
      const br = sampleH(x + 1, y + 1);

      const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
      const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;
      const nx = -dx;
      const ny = -dy;
      const nz = 1.0;
      const invLen = 1.0 / Math.sqrt(nx * nx + ny * ny + nz * nz);

      const pIdx = (y * size + x) * 4;
      normalData[pIdx] = Math.round((nx * invLen * 0.5 + 0.5) * 255);
      normalData[pIdx + 1] = Math.round((ny * invLen * 0.5 + 0.5) * 255);
      normalData[pIdx + 2] = Math.round((nz * invLen * 0.5 + 0.5) * 255);
      normalData[pIdx + 3] = 255;
    }
  }

  const makeDataTex = (bytes: Uint8Array, srgb: boolean): THREE.DataTexture => {
    const tex = new THREE.DataTexture(bytes, size, size, THREE.RGBAFormat);
    tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.flipY = true;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.userData.sharedCadTexture = true;
    tex.needsUpdate = true;
    return tex;
  };

  cachedBundle = {
    width: size,
    height: size,
    albedoData,
    normalData,
    roughnessData,
    maskData,
    checkerData,
    albedoTex: makeDataTex(albedoData, true),
    normalTex: makeDataTex(normalData, false),
    roughnessTex: makeDataTex(roughnessData, false),
    maskTex: makeDataTex(maskData, true),
    checkerTex: makeDataTex(checkerData, true),
  };
  return cachedBundle;
}

/**
 * Generates a pure headless alpha-cutout RGBA silhouette `DataTexture` + flat-shaded `MeshStandardMaterial`
 * for the terminal `2-gon` (2-triangle quad) far-distance cartridge LOD.
 */
export function createAmmoBillboardResources(
  payload: AmmoPayloadId,
  options?: { attachMap?: boolean },
): {
  texture: THREE.DataTexture;
  material: THREE.MeshStandardMaterial;
  dispose: () => void;
} {
  const w = 128;
  const h = 256;
  const data = new Uint8Array(w * h * 4);

  const isShotgun = payload === "hull-12ga";
  const isRocket = payload === "warhead-85mm";
  const isGrenade = payload === "grenade-40mm";
  const isBottleneck = payload === "spire-556" || payload === "rifle-762";

  const caseRgb = isShotgun
    ? [185, 34, 34]
    : isRocket
      ? [82, 99, 67]
      : [217, 171, 74];
  const tipRgb = isShotgun
    ? [155, 28, 28]
    : isRocket
      ? [75, 89, 66]
      : isGrenade
        ? [217, 138, 43]
        : [196, 115, 63];

  for (let py = 0; py < h; py++) {
    const v = 1 - py / (h - 1);
    let halfFrac = 0;
    let isTip = false;

    if (isRocket) {
      isTip = v > 0.42;
      if (v < 0.08) halfFrac = 0.56;
      else if (v < 0.42) halfFrac = 0.42;
      else if (v < 0.78) halfFrac = 0.72 * Math.sin(((v - 0.34) / 0.52) * Math.PI * 0.65);
      else halfFrac = Math.max(0.08, 0.72 * (1 - (v - 0.78) / 0.24));
    } else if (isShotgun) {
      isTip = v > 0.24;
      halfFrac = v < 0.04 ? 0.76 : 0.68;
    } else if (isGrenade) {
      isTip = v > 0.52;
      halfFrac = v < 0.05 ? 0.76 : v < 0.52 ? 0.72 : 0.72 * Math.sqrt(Math.max(0, 1 - Math.pow((v - 0.52) / 0.48, 2)));
    } else if (isBottleneck) {
      isTip = v > 0.72;
      if (v < 0.04) halfFrac = 0.74;
      else if (v < 0.07) halfFrac = 0.62;
      else if (v < 0.56) halfFrac = 0.72 - (v - 0.07) * 0.05;
      else if (v < 0.66) halfFrac = 0.69 - ((v - 0.56) / 0.1) * 0.22;
      else if (v < 0.72) halfFrac = 0.47;
      else halfFrac = 0.45 * Math.max(0, 1 - Math.pow((v - 0.72) / 0.28, 1.55));
    } else {
      isTip = v > 0.66;
      if (v < 0.04) halfFrac = 0.74;
      else if (v < 0.07) halfFrac = 0.64;
      else if (v < 0.66) halfFrac = 0.71;
      else halfFrac = 0.68 * Math.max(0, 1 - Math.pow((v - 0.66) / 0.34, 1.65));
    }

    for (let px = 0; px < w; px++) {
      const nx = (px / (w - 1)) * 2 - 1;
      const idx = (py * w + px) * 4;
      if (Math.abs(nx) <= halfFrac && halfFrac > 0.01) {
        const cylHighlight = Math.sqrt(Math.max(0.08, 1 - Math.pow(nx / Math.max(0.05, halfFrac), 2)));
        const shade = 0.58 + 0.46 * cylHighlight;
        const base = isTip ? tipRgb : caseRgb;
        data[idx] = Math.min(255, Math.round(base[0]! * shade));
        data[idx + 1] = Math.min(255, Math.round(base[1]! * shade));
        data[idx + 2] = Math.min(255, Math.round(base[2]! * shade));
        data[idx + 3] = 255;
      } else {
        data[idx] = 0;
        data[idx + 1] = 0;
        data[idx + 2] = 0;
        data[idx + 3] = 0;
      }
    }
  }

  const texture = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.flipY = true;
  texture.needsUpdate = true;

  const attachMap = options?.attachMap ?? false;
  const material = new THREE.MeshStandardMaterial({
    name: `Mat_AmmoBillboard2Gon_${payload}`,
    color: (caseRgb[0]! << 16) | (caseRgb[1]! << 8) | caseRgb[2]!,
    map: attachMap ? texture : null,
    alphaTest: 0.5,
    side: THREE.DoubleSide,
    roughness: 0.34,
    metalness: isShotgun ? 0.12 : 0.78,
    flatShading: true,
  });

  return {
    texture,
    material,
    dispose: () => {
      material.dispose();
      texture.dispose();
    },
  };
}

export interface ArmoryMaterials {
  receiverShell: THREE.MeshStandardMaterial;
  receiverXray: THREE.MeshStandardMaterial;
  slideSteel: THREE.MeshStandardMaterial;
  darkGunmetal: THREE.MeshStandardMaterial;
  machinedRail: THREE.MeshStandardMaterial;
  polymerGrip: THREE.MeshStandardMaterial;
  woodForend: THREE.MeshStandardMaterial;
  oliveTube: THREE.MeshStandardMaterial;
  internalMechanism: THREE.MeshStandardMaterial;
  brass: THREE.MeshStandardMaterial;
  copperTip: THREE.MeshStandardMaterial;
  shotgunHullRed: THREE.MeshStandardMaterial;
  warheadOlive: THREE.MeshStandardMaterial;
  smokeCanisterAmber: THREE.MeshStandardMaterial;
  emissiveAccent: THREE.MeshStandardMaterial;
  uvMaskMat: THREE.MeshBasicMaterial;
  uvCheckerMat: THREE.MeshStandardMaterial;
  redDotShader: THREE.ShaderMaterial;
  holoShader: THREE.ShaderMaterial;
  zoomScopeShader: THREE.ShaderMaterial;
  thermalIrShader: THREE.ShaderMaterial;
  applyFinishPreset: (finish: FinishPresetId) => void;
  applyUvInspectMode: (
    mode: UvInspectMode,
    root: THREE.Object3D,
    xrayReceiver: boolean,
    receiverMeshes: THREE.Mesh[],
  ) => void;
  /** Disposes every palette material not referenced by any mesh under `root` (prevents leaks after compilation/sanitization). */
  disposeUnattached: (root: THREE.Object3D) => void;
  dispose: () => void;
}

export interface CreateArmoryMaterialsOptions {
  /**
   * Attach procedural `DataTexture` trim-sheet maps onto weapon PBR materials.
   * Defaults to `false` so headless Node `GLTFExporter` and synchronous `KhrAssetBundle` compiles
   * stay lightweight and zero-DOM while enforcing `flatShading: true` on all non-glass opaque materials.
   */
  readonly useTrimTextures?: boolean;
}

export function createArmoryMaterials(
  initialFinish: FinishPresetId = "parkerized",
  options?: CreateArmoryMaterialsOptions,
): ArmoryMaterials {
  const bundle = acquireTrimSheetBundle(options?.useTrimTextures ?? false);
  const sharedBundleTextures = new Set<THREE.Texture>(
    bundle
      ? [
          bundle.albedoTex,
          bundle.normalTex,
          bundle.roughnessTex,
          bundle.maskTex,
          bundle.checkerTex,
        ]
      : [],
  );
  const albedoMap = bundle?.albedoTex ?? null;
  const normalMap = bundle?.normalTex ?? null;
  const roughnessMap = bundle?.roughnessTex ?? null;

  const receiverShell = new THREE.MeshStandardMaterial({
    name: "Mat_ReceiverSteel_4140",
    color: 0x3b424c,
    map: albedoMap,
    normalMap,
    roughnessMap,
    normalScale: new THREE.Vector2(0.18, 0.18),
    roughness: 0.42,
    metalness: 0.68,
    flatShading: true,
  });

  const receiverXray = new THREE.MeshStandardMaterial({
    name: "Mat_ReceiverXray",
    color: 0x38bdf8,
    emissive: 0x0c4a6e,
    emissiveIntensity: 0.35,
    roughness: 0.2,
    metalness: 0.1,
    transparent: true,
    opacity: 0.16,
    depthWrite: false,
    side: THREE.DoubleSide,
    flatShading: true,
  });

  const slideSteel = new THREE.MeshStandardMaterial({
    name: "Mat_SlideMachinedSteel",
    color: 0x586270,
    map: albedoMap,
    normalMap,
    roughnessMap,
    normalScale: new THREE.Vector2(0.2, 0.2),
    roughness: 0.29,
    metalness: 0.78,
    flatShading: true,
  });

  const darkGunmetal = new THREE.MeshStandardMaterial({
    name: "Mat_DarkGunmetalNitride",
    color: 0x262b33,
    map: albedoMap,
    normalMap,
    roughnessMap,
    normalScale: new THREE.Vector2(0.18, 0.18),
    roughness: 0.36,
    metalness: 0.72,
    flatShading: true,
  });

  const machinedRail = new THREE.MeshStandardMaterial({
    name: "Mat_PicatinnyRail_7075T6",
    color: 0x464e59,
    map: albedoMap,
    normalMap,
    roughnessMap,
    normalScale: new THREE.Vector2(0.16, 0.16),
    roughness: 0.33,
    metalness: 0.74,
    flatShading: true,
  });

  const polymerGrip = new THREE.MeshStandardMaterial({
    name: "Mat_PolymerGrip_Stippled",
    color: 0x22262d,
    map: albedoMap,
    normalMap,
    roughnessMap,
    normalScale: new THREE.Vector2(0.22, 0.22),
    roughness: 0.78,
    metalness: 0.04,
    flatShading: true,
  });

  const woodForend = new THREE.MeshStandardMaterial({
    name: "Mat_WalnutForend",
    color: 0x7c4724,
    map: albedoMap,
    normalMap,
    roughnessMap,
    normalScale: new THREE.Vector2(0.18, 0.18),
    roughness: 0.44,
    metalness: 0.02,
    flatShading: true,
  });

  const oliveTube = new THREE.MeshStandardMaterial({
    name: "Mat_OliveDrabSteel",
    color: 0x4b5942,
    map: albedoMap,
    normalMap,
    roughnessMap,
    normalScale: new THREE.Vector2(0.16, 0.16),
    roughness: 0.48,
    metalness: 0.36,
    flatShading: true,
  });

  const internalMechanism = new THREE.MeshStandardMaterial({
    name: "Mat_FCG_TiN_Mechanism",
    color: 0xc99732,
    map: albedoMap,
    normalMap,
    roughnessMap,
    normalScale: new THREE.Vector2(0.14, 0.14),
    roughness: 0.28,
    metalness: 0.88,
    flatShading: true,
  });

  const brass = new THREE.MeshStandardMaterial({
    name: "Mat_CartridgeBrass_C260",
    color: 0xd9ab4a,
    roughness: 0.24,
    metalness: 0.9,
    flatShading: true,
  });

  const copperTip = new THREE.MeshStandardMaterial({
    name: "Mat_CopperJacket_FMJ",
    color: 0xc4733f,
    roughness: 0.28,
    metalness: 0.85,
    flatShading: true,
  });

  const shotgunHullRed = new THREE.MeshStandardMaterial({
    name: "Mat_12GaHull_Polymer",
    color: 0xb92222,
    roughness: 0.52,
    metalness: 0.06,
    flatShading: true,
  });

  const warheadOlive = new THREE.MeshStandardMaterial({
    name: "Mat_WarheadOlive",
    color: 0x526343,
    roughness: 0.44,
    metalness: 0.34,
    flatShading: true,
  });

  const smokeCanisterAmber = new THREE.MeshStandardMaterial({
    name: "Mat_SmokeCanister40mm_Amber",
    color: 0xd98a2b,
    roughness: 0.38,
    metalness: 0.48,
    flatShading: true,
  });

  const emissiveAccent = new THREE.MeshStandardMaterial({
    name: "Mat_OpticEmissiveAccent",
    color: 0x38bdf8,
    emissive: 0x38bdf8,
    emissiveIntensity: 1.05,
    roughness: 0.25,
    metalness: 0.2,
    flatShading: true,
  });

  const uvMaskMat = new THREE.MeshBasicMaterial({
    name: "Mat_UV_Mask_IDs",
    map: bundle?.maskTex ?? null,
  });

  const uvCheckerMat = new THREE.MeshStandardMaterial({
    name: "Mat_UV_Checkerboard",
    map: bundle?.checkerTex ?? null,
    roughness: 0.55,
    metalness: 0.1,
    flatShading: true,
  });

  const redDotShader = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 } },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      varying vec2 vUv;
      void main() {
        vec2 p = vUv - vec2(0.5);
        float r = length(p);
        float dotCore = smoothstep(0.07, 0.018, r);
        float halo = smoothstep(0.18, 0.04, r) * 0.4;
        float ret = clamp(dotCore + halo, 0.0, 1.0);
        vec3 col = mix(vec3(0.08, 0.06, 0.08), vec3(1.0, 0.16, 0.32) * 2.0, ret);
        gl_FragColor = vec4(col, max(0.15, ret));
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const holoShader = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 } },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      varying vec2 vUv;
      void main() {
        vec2 p = vUv - vec2(0.5);
        float r = length(p);
        float a = atan(p.y, p.x);
        float cDot = smoothstep(0.048, 0.02, r);
        float ring = smoothstep(0.024, 0.006, abs(r - 0.27)) * step(0.18, abs(sin(a * 2.0)));
        float ticks = step(0.3, abs(p.x)) * step(abs(p.x), 0.4) * smoothstep(0.022, 0.006, abs(p.y))
                    + step(0.3, abs(p.y)) * step(abs(p.y), 0.4) * smoothstep(0.022, 0.006, abs(p.x));
        float ret = clamp(cDot + ring + ticks, 0.0, 1.0);
        vec3 col = mix(vec3(0.06, 0.16, 0.24), vec3(0.22, 0.78, 1.0) * 1.9, ret);
        gl_FragColor = vec4(col, max(0.16, ret * 0.95));
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const zoomScopeShader = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uScopeTex: { value: null as THREE.Texture | null },
      uHasFeed: { value: 0.0 },
      uZoom: { value: 8.0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform sampler2D uScopeTex;
      uniform float uHasFeed;
      uniform float uZoom;
      varying vec2 vUv;

      void main() {
        vec2 p = vUv - vec2(0.5);
        float r = length(p);
        float circleMask = smoothstep(0.5, 0.472, r);
        if (circleMask <= 0.01) discard;

        vec2 distUv = vec2(0.5) + p * (1.0 + r * r * 0.24);
        vec3 sceneCol = vec3(0.05, 0.07, 0.10);
        if (uHasFeed > 0.5) {
          float ca = r * 0.008;
          float cr = texture2D(uScopeTex, distUv + vec2(ca, 0.0)).r;
          float cg = texture2D(uScopeTex, distUv).g;
          float cb = texture2D(uScopeTex, distUv - vec2(ca, 0.0)).b;
          sceneCol = vec3(cr, cg, cb) * 1.08;
        } else {
          float grad = 0.22 + 0.18 * (1.0 - r * 1.4);
          sceneCol = vec3(0.06, 0.12, 0.17) * grad;
        }

        float fineH = smoothstep(0.0055, 0.0018, abs(p.y)) * step(abs(p.x), 0.44);
        float fineV = smoothstep(0.0055, 0.0018, abs(p.x)) * step(abs(p.y), 0.44);
        float heavyH = smoothstep(0.014, 0.006, abs(p.y)) * step(0.24, abs(p.x)) * step(abs(p.x), 0.47);
        float heavyV = smoothstep(0.014, 0.006, abs(p.x)) * step(0.24, abs(p.y)) * step(abs(p.y), 0.47);

        float tickSpacing = 0.065;
        float tx = abs(mod(p.x + tickSpacing * 0.5, tickSpacing) - tickSpacing * 0.5);
        float ty = abs(mod(p.y + tickSpacing * 0.5, tickSpacing) - tickSpacing * 0.5);
        float hTicks = smoothstep(0.0055, 0.002, tx) * step(abs(p.y), 0.022) * step(0.04, abs(p.x)) * step(abs(p.x), 0.23);
        float vTicks = smoothstep(0.0055, 0.002, ty) * step(abs(p.x), 0.022) * step(0.04, abs(p.y)) * step(abs(p.y), 0.23);

        float centerDot = smoothstep(0.015, 0.005, r);
        float blackRet = clamp(fineH + fineV + heavyH + heavyV + hTicks + vTicks, 0.0, 1.0);

        float eyeShadow = smoothstep(0.495, 0.36, r);
        vec3 col = sceneCol * (0.28 + 0.72 * eyeShadow);
        col = mix(col, vec3(0.02, 0.02, 0.03), blackRet * 0.92);
        col = mix(col, vec3(1.0, 0.22, 0.26) * 1.45, centerDot);
        col += vec3(0.08, 0.34, 0.44) * smoothstep(0.41, 0.48, r) * 0.45;

        gl_FragColor = vec4(col, circleMask * 0.98);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const thermalIrShader = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uScopeTex: { value: null as THREE.Texture | null },
      uHasFeed: { value: 0.0 },
      uPalette: { value: 0.0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform sampler2D uScopeTex;
      uniform float uHasFeed;
      uniform float uPalette;
      varying vec2 vUv;

      vec3 ironbow(float h) {
        vec3 c0 = vec3(0.04, 0.02, 0.16);
        vec3 c1 = vec3(0.32, 0.04, 0.46);
        vec3 c2 = vec3(0.84, 0.22, 0.14);
        vec3 c3 = vec3(0.99, 0.78, 0.18);
        vec3 c4 = vec3(1.00, 0.98, 0.94);
        if (h < 0.28) return mix(c0, c1, h / 0.28);
        if (h < 0.56) return mix(c1, c2, (h - 0.28) / 0.28);
        if (h < 0.82) return mix(c2, c3, (h - 0.56) / 0.26);
        return mix(c3, c4, clamp((h - 0.82) / 0.18, 0.0, 1.0));
      }

      void main() {
        vec2 p = vUv - vec2(0.5);
        float r = length(p);
        float mask = smoothstep(0.5, 0.47, r);
        if (mask <= 0.01) discard;

        float heat = 0.08;
        if (uHasFeed > 0.5) {
          vec3 raw = texture2D(uScopeTex, vUv).rgb;
          float luma = dot(raw, vec3(0.299, 0.587, 0.114));
          float warmBoost = max(0.0, raw.r - raw.b * 0.65) * 1.45 + max(0.0, raw.r + raw.g - 1.1) * 0.9;
          heat = clamp(luma * 0.62 + warmBoost * 0.75, 0.04, 1.0);
        } else {
          float angle = atan(p.y, p.x);
          float sweepAngle = mod(uTime * 1.8, 6.28318) - 3.14159;
          float diff = mod(angle - sweepAngle + 6.28318, 6.28318);
          heat = clamp(0.14 + smoothstep(0.95, 0.0, diff) * 0.52, 0.0, 1.0);
        }

        float scan = 0.93 + 0.07 * sin(vUv.y * 190.0 + uTime * 3.0);
        float grain = (fract(sin(dot(vUv * 120.0 + uTime, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) * 0.045;
        heat = clamp(heat * scan + grain, 0.0, 1.0);

        vec3 col;
        if (uPalette < 0.5) {
          col = ironbow(heat);
        } else if (uPalette < 1.5) {
          col = vec3(pow(heat, 0.85));
        } else {
          col = mix(vec3(0.01, 0.07, 0.03), vec3(0.26, 1.0, 0.48), pow(heat, 0.88));
        }

        float crossH = smoothstep(0.008, 0.002, abs(p.y)) * step(0.05, abs(p.x)) * step(abs(p.x), 0.28);
        float crossV = smoothstep(0.008, 0.002, abs(p.x)) * step(0.05, abs(p.y)) * step(abs(p.y), 0.28);
        float boxEdgeX = step(0.29, abs(p.x)) * step(abs(p.x), 0.31) * step(0.16, abs(p.y)) * step(abs(p.y), 0.31);
        float boxEdgeY = step(0.29, abs(p.y)) * step(abs(p.y), 0.31) * step(0.16, abs(p.x)) * step(abs(p.x), 0.31);
        float hudMask = clamp(crossH + crossV + boxEdgeX + boxEdgeY, 0.0, 1.0);
        vec3 hudCol = uPalette < 0.5 ? vec3(0.32, 0.98, 0.82) : uPalette < 1.5 ? vec3(0.95, 0.26, 0.22) : vec3(0.85, 1.0, 0.9);
        col = mix(col, hudCol, hudMask * 0.86);

        float eyeVig = smoothstep(0.5, 0.39, r);
        col *= 0.32 + 0.68 * eyeVig;

        gl_FragColor = vec4(col, mask * 0.98);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const applyFinishPreset = (finish: FinishPresetId): void => {
    if (finish === "stainless") {
      receiverShell.color.setHex(0x272c33);
      receiverShell.roughness = 0.44;
      receiverShell.metalness = 0.78;

      slideSteel.color.setHex(0xbcc4ce);
      slideSteel.roughness = 0.23;
      slideSteel.metalness = 0.95;

      darkGunmetal.color.setHex(0x1d2026);
      darkGunmetal.roughness = 0.35;
      darkGunmetal.metalness = 0.86;

      machinedRail.color.setHex(0x8a939e);
      machinedRail.roughness = 0.26;
      machinedRail.metalness = 0.92;

      polymerGrip.color.setHex(0x1a1c20);
      polymerGrip.roughness = 0.84;
      polymerGrip.metalness = 0.04;

      woodForend.color.setHex(0x5e3319);
      woodForend.roughness = 0.46;
      woodForend.metalness = 0.02;

      oliveTube.color.setHex(0x4b5446);
      oliveTube.roughness = 0.48;
      oliveTube.metalness = 0.52;
    } else if (finish === "blackout") {
      receiverShell.color.setHex(0x181b20);
      receiverShell.roughness = 0.38;
      receiverShell.metalness = 0.82;

      slideSteel.color.setHex(0x23272f);
      slideSteel.roughness = 0.29;
      slideSteel.metalness = 0.9;

      darkGunmetal.color.setHex(0x131519);
      darkGunmetal.roughness = 0.34;
      darkGunmetal.metalness = 0.86;

      machinedRail.color.setHex(0x292e36);
      machinedRail.roughness = 0.32;
      machinedRail.metalness = 0.86;

      polymerGrip.color.setHex(0x131518);
      polymerGrip.roughness = 0.86;
      polymerGrip.metalness = 0.03;

      woodForend.color.setHex(0x36241a);
      woodForend.roughness = 0.52;
      woodForend.metalness = 0.02;

      oliveTube.color.setHex(0x232922);
      oliveTube.roughness = 0.5;
      oliveTube.metalness = 0.46;
    } else if (finish === "fde-tan") {
      receiverShell.color.setHex(0x9a8260);
      receiverShell.roughness = 0.58;
      receiverShell.metalness = 0.22;

      slideSteel.color.setHex(0x786449);
      slideSteel.roughness = 0.42;
      slideSteel.metalness = 0.54;

      darkGunmetal.color.setHex(0x282623);
      darkGunmetal.roughness = 0.38;
      darkGunmetal.metalness = 0.82;

      machinedRail.color.setHex(0x63533d);
      machinedRail.roughness = 0.4;
      machinedRail.metalness = 0.62;

      polymerGrip.color.setHex(0x846f50);
      polymerGrip.roughness = 0.84;
      polymerGrip.metalness = 0.04;

      woodForend.color.setHex(0x784626);
      woodForend.roughness = 0.48;
      woodForend.metalness = 0.02;

      oliveTube.color.setHex(0x7d7052);
      oliveTube.roughness = 0.56;
      oliveTube.metalness = 0.28;
    } else {
      receiverShell.color.setHex(0x3b424c);
      receiverShell.roughness = 0.42;
      receiverShell.metalness = 0.68;

      slideSteel.color.setHex(0x586270);
      slideSteel.roughness = 0.29;
      slideSteel.metalness = 0.78;

      darkGunmetal.color.setHex(0x262b33);
      darkGunmetal.roughness = 0.36;
      darkGunmetal.metalness = 0.72;

      machinedRail.color.setHex(0x464e59);
      machinedRail.roughness = 0.33;
      machinedRail.metalness = 0.74;

      polymerGrip.color.setHex(0x22262d);
      polymerGrip.roughness = 0.78;
      polymerGrip.metalness = 0.04;

      woodForend.color.setHex(0x7c4724);
      woodForend.roughness = 0.44;
      woodForend.metalness = 0.02;

      oliveTube.color.setHex(0x4b5942);
      oliveTube.roughness = 0.48;
      oliveTube.metalness = 0.36;
    }
  };

  const syncMaterialWireframe = (m: THREE.MeshStandardMaterial, isWire: boolean): void => {
    if (m.userData.baseEmissiveHex === undefined) {
      m.userData.baseEmissiveHex = m.emissive.getHex();
      m.userData.baseEmissiveIntensity = m.emissiveIntensity;
    }
    m.wireframe = isWire;
    if (isWire) {
      _wireTint.copy(m.color).lerp(_wireLiftLight, 0.48);
      m.emissive.copy(_wireTint);
      m.emissiveIntensity = 0.88;
    } else {
      m.emissive.setHex(m.userData.baseEmissiveHex as number);
      m.emissiveIntensity = m.userData.baseEmissiveIntensity as number;
    }
  };

  const solidMats = [
    receiverShell,
    slideSteel,
    darkGunmetal,
    machinedRail,
    polymerGrip,
    woodForend,
    oliveTube,
    internalMechanism,
    brass,
    copperTip,
    shotgunHullRed,
    warheadOlive,
    smokeCanisterAmber,
    emissiveAccent,
  ];

  const applyFinishWithWireSync = (finish: FinishPresetId): void => {
    applyFinishPreset(finish);
    solidMats.forEach((m) => {
      if (m.wireframe) {
        syncMaterialWireframe(m, true);
      }
    });
  };

  applyFinishWithWireSync(initialFinish);

  solidMats.forEach((m) => {
    m.flatShading = true;
    m.userData.baseEmissiveHex = m.emissive.getHex();
    m.userData.baseEmissiveIntensity = m.emissiveIntensity;
    m.needsUpdate = true;
  });
  receiverXray.flatShading = true;
  uvCheckerMat.flatShading = true;

  const applyUvInspectMode = (
    mode: UvInspectMode,
    root: THREE.Object3D,
    xrayReceiver: boolean,
    receiverMeshes: THREE.Mesh[],
  ): void => {
    const isWire = mode === "wireframe";
    solidMats.forEach((m) => {
      syncMaterialWireframe(m, isWire);
    });

    const receiverSet = new Set<THREE.Mesh>(receiverMeshes);
    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      if (obj.userData.opticLensType) return;

      if (!obj.userData.basePbrMat) {
        obj.userData.basePbrMat = obj.material;
      }
      const baseMat = obj.userData.basePbrMat as THREE.Material;
      if (baseMat instanceof THREE.MeshStandardMaterial && !solidMats.includes(baseMat)) {
        syncMaterialWireframe(baseMat, isWire);
      }

      if (mode === "uv-mask") {
        obj.material = uvMaskMat;
      } else if (mode === "uv-checker") {
        obj.material = uvCheckerMat;
      } else if (receiverSet.has(obj) && xrayReceiver) {
        obj.material = receiverXray;
      } else {
        obj.material = baseMat;
      }
    });
  };

  const allOwnedMats: THREE.Material[] = [
    ...solidMats,
    receiverXray,
    uvMaskMat,
    uvCheckerMat,
    redDotShader,
    holoShader,
    zoomScopeShader,
    thermalIrShader,
  ];
  const disposedMats = new Set<THREE.Material>();

  const disposeMaterialSet = (targets: readonly THREE.Material[]): void => {
    const perRigTextures = new Set<THREE.Texture>();
    const pending: THREE.Material[] = [];
    for (const m of targets) {
      if (disposedMats.has(m)) continue;
      disposedMats.add(m);
      pending.push(m);
      collectMaterialTextures(m, perRigTextures);
    }
    perRigTextures.forEach((tex) => {
      if (!sharedBundleTextures.has(tex) && !isSharedCachedTexture(tex)) {
        tex.dispose();
      }
    });
    pending.forEach((m) => m.dispose());
  };

  let bundleReleased = false;
  const disposeUnattached = (root: THREE.Object3D): void => {
    const attached = new Set<THREE.Material>();
    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh) || !obj.material) return;
      if (Array.isArray(obj.material)) {
        for (const m of obj.material) attached.add(m);
      } else {
        attached.add(obj.material);
      }
    });
    const unused = allOwnedMats.filter((m) => !attached.has(m));
    disposeMaterialSet(unused);
    if (bundle && !bundleReleased && unused.length === allOwnedMats.length) {
      bundleReleased = true;
      releaseTrimSheetBundle();
    }
  };

  let isDisposed = false;
  const dispose = (): void => {
    if (isDisposed) return;
    isDisposed = true;
    disposeMaterialSet(allOwnedMats);
    if (bundle && !bundleReleased) {
      bundleReleased = true;
      releaseTrimSheetBundle();
    }
  };

  return {
    receiverShell,
    receiverXray,
    slideSteel,
    darkGunmetal,
    machinedRail,
    polymerGrip,
    woodForend,
    oliveTube,
    internalMechanism,
    brass,
    copperTip,
    shotgunHullRed,
    warheadOlive,
    smokeCanisterAmber,
    emissiveAccent,
    uvMaskMat,
    uvCheckerMat,
    redDotShader,
    holoShader,
    zoomScopeShader,
    thermalIrShader,
    applyFinishPreset: applyFinishWithWireSync,
    applyUvInspectMode,
    disposeUnattached,
    dispose,
  };
}
