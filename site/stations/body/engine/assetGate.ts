import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { VRMLoaderPlugin } from '@pixiv/three-vrm';
import { attachStandardGltfDecoders } from 'station-khr3';
import { clone as cloneSkeleton } from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { BodyImportTransform } from './bodyImporter';
import type { BodyMotionSource } from './bvhImporter';
import { bakeUniformScaleAndOrientation } from './anthropometrics';

export type AssetGateKind = 'character' | 'clothing' | 'handheld' | 'vehicle' | 'building' | 'prop';
export type AssetGateSizeAxis = 'x' | 'y' | 'z';

export const CHARACTER_MIN_HEIGHT_M = 1.35;
export const CHARACTER_MAX_HEIGHT_M = 2.15;

export function isValidCharacterHeightM(heightM: number): boolean {
  return Number.isFinite(heightM) && heightM >= CHARACTER_MIN_HEIGHT_M && heightM <= CHARACTER_MAX_HEIGHT_M;
}

export interface AssetGateBounds {
  readonly widthM: number;
  readonly heightM: number;
  readonly lengthM: number;
  readonly triangleCount: number;
}

export interface GateAsset {
  readonly fileName: string;
  readonly scene: THREE.Group;
  readonly animations: THREE.AnimationClip[];
  readonly bounds: AssetGateBounds;
  readonly suggestedKind: AssetGateKind;
  readonly vrmBuffer?: ArrayBuffer;
  readonly motions?: readonly BodyMotionSource[];
}

export interface AssetGateTransform {
  readonly rotation: THREE.Euler;
  readonly targetDimensionM: number;
  readonly sizeAxis: AssetGateSizeAxis;
  readonly kind: AssetGateKind;
}

export function measureGateAsset(scene: THREE.Object3D): AssetGateBounds {
  scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(scene);
  const size = box.getSize(new THREE.Vector3());
  let triangleCount = 0;
  scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    triangleCount += mesh.geometry.index
      ? Math.floor(mesh.geometry.index.count / 3)
      : Math.floor((mesh.geometry.getAttribute('position')?.count ?? 0) / 3);
  });
  return {
    widthM: size.x,
    heightM: size.y,
    lengthM: size.z,
    triangleCount,
  };
}

export function suggestAssetKind(fileName: string, scene: THREE.Object3D): AssetGateKind {
  const name = fileName.toLowerCase();
  if (/vrm$|character|human|person|npc|basemesh|body|mannequin|athlete|outfit-complete/.test(name)) return 'character';
  if (/shirt|tank|jeans|pants|short|jacket|belt|shoe|boot|earring|pendant|cloth|wearable/.test(name)) return 'clothing';
  if (/gun|pistol|rifle|smg|shotgun|revolver|launcher|weapon|tool/.test(name)) return 'handheld';
  if (/car|truck|vehicle|wheel|kart|rover/.test(name)) return 'vehicle';
  if (/wall|floor|stairs|building|doorway|window|roof/.test(name)) return 'building';
  let hasSkin = false;
  scene.traverse((obj) => {
    if ((obj as THREE.SkinnedMesh).isSkinnedMesh) hasSkin = true;
  });
  return hasSkin ? 'character' : 'prop';
}

export async function loadGateAsset(fileName: string, buffer: ArrayBuffer): Promise<GateAsset> {
  await MeshoptDecoder.ready;
  const loader = new GLTFLoader().register((parser) => new VRMLoaderPlugin(parser));
  attachStandardGltfDecoders(loader);
  const gltf = await loader.parseAsync(buffer.slice(0), '');
  const scene = (gltf.userData.vrm?.scene ?? gltf.scene) as THREE.Group;
  const animations = gltf.animations;
  const vrmBuffer = gltf.userData.vrm ? buffer : undefined;

  const bounds = measureGateAsset(scene);
  if (bounds.triangleCount === 0) throw new Error(`${fileName} contains no mesh triangles`);
  return {
    fileName,
    scene,
    animations,
    bounds,
    suggestedKind: suggestAssetKind(fileName, scene),
    vrmBuffer,
  };
}

function removeUnexportableTextures(scene: THREE.Object3D): void {
  scene.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const material of materials) {
      const slots = material as unknown as Record<string, unknown>;
      for (const [key, value] of Object.entries(slots)) {
        const texture = value as THREE.Texture;
        if (!texture?.isTexture) continue;
        const image = texture.image as { width?: number; naturalWidth?: number; data?: unknown } | undefined;
        const width = image?.naturalWidth ?? image?.width ?? 0;
        if (!image || (!(width > 0) && !image.data)) slots[key] = null;
      }
    }
  });
}

function rotateGateScene(scene: THREE.Object3D, rotation: THREE.Euler): void {
  scene.quaternion.premultiply(new THREE.Quaternion().setFromEuler(rotation));
}

export function rotatedGateSize(scene: THREE.Object3D, rotation: THREE.Euler): THREE.Vector3 {
  const preview = cloneSkeleton(scene);
  rotateGateScene(preview, rotation);
  return new THREE.Box3().setFromObject(preview).getSize(new THREE.Vector3());
}

function scaleForGate(size: THREE.Vector3, config: AssetGateTransform): number {
  const span = size[config.sizeAxis];
  const target = config.targetDimensionM;
  if (!Number.isFinite(span) || span <= 0 || !Number.isFinite(target) || target <= 0) {
    throw new Error('Asset needs a positive source span and target dimension.');
  }
  const scale = target / span;
  const height = size.y * scale;
  if (config.kind === 'character' && !isValidCharacterHeightM(height)) {
    throw new Error(`Character height ${height.toFixed(2)} m is outside the SI gate range (${CHARACTER_MIN_HEIGHT_M} m – ${CHARACTER_MAX_HEIGHT_M} m)`);
  }
  return scale;
}

export function gateBodyImportTransform(asset: GateAsset, config: AssetGateTransform): BodyImportTransform {
  const { x, y, z } = config.rotation;
  return { rotation: [x, y, z], scale: scaleForGate(rotatedGateSize(asset.scene, config.rotation), config) };
}

export async function transformAndExportGateAsset(
  asset: GateAsset,
  config: AssetGateTransform
): Promise<ArrayBuffer> {
  const scene = cloneSkeleton(asset.scene) as THREE.Group;
  const geometryCopies = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
  const materials: THREE.Material[] = [];
  scene.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    const source = mesh.geometry;
    if (!geometryCopies.has(source)) geometryCopies.set(source, source.clone());
    mesh.geometry = geometryCopies.get(source)!;
    const copyMaterial = (material: THREE.Material) => {
      const copy = material.clone();
      materials.push(copy);
      return copy;
    };
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(copyMaterial) : copyMaterial(mesh.material);
  });
  const animations = asset.animations.map((clip) => clip.clone());
  try {
    removeUnexportableTextures(scene);
    rotateGateScene(scene, config.rotation);
    const box = new THREE.Box3().setFromObject(scene);
    const scale = scaleForGate(box.getSize(new THREE.Vector3()), config);
    bakeUniformScaleAndOrientation(scene, scale, false, animations);
    box.setFromObject(scene);
    scene.position.y -= box.min.y;
    scene.updateMatrixWorld(true);
    const result = await new GLTFExporter().parseAsync(scene, { binary: true, onlyVisible: false, animations });
    if (!(result instanceof ArrayBuffer)) throw new Error('Asset gate produced JSON instead of binary GLB');
    return result;
  } finally {
    for (const geometry of geometryCopies.values()) geometry.dispose();
    for (const material of materials) material.dispose();
  }
}
