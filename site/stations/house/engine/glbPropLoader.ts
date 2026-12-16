import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { loadKhrGlb, type KhrAssetBundle } from 'station-khr3';
import { ensureSceneCadAttributes } from './cad/cadOps';
import { attachRgb555CadShader, getSharedRgb555Textures } from './cad/rgb555Materials';
import { disposeObjectTree } from './dispose';
import { disposeKhrBundle } from "@khr3/core";
import { BUILTIN_GLB_CATALOG_TUPLES, synthesizeCatalogPropBundle } from "@pinkaphant/kolmo/buildings";
import { exportKhrBundleToGlb } from "@pinkaphant/kolmo/cars";
import { getGlbCatalogItem } from './glbCatalog';

const MAX_BINARY_CACHE = 160;
const MAX_VISUAL_CACHE = 180;

const binaryCache = new Map<string, Promise<ArrayBuffer>>();
const visualTemplateCache = new Map<string, Promise<THREE.Group>>();
const sharedGltfLoader = new GLTFLoader();

function sanitizePropFileName(file: string): string {
  const base = file.trim().replace(/^\/?(?:public\/)?(?:glb\/)?/, '');
  if (!/^[a-zA-Z0-9._-]+\.glb$/i.test(base)) {
    throw new Error(`Invalid GLB asset filename "${file}".`);
  }
  return base;
}

function touchLru<K, V>(map: Map<K, V>, key: K, val: V, maxEntries: number, onEvict?: (v: V) => void): void {
  if (map.has(key)) map.delete(key);
  map.set(key, val);
  while (map.size > maxEntries) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    const evicted = map.get(oldestKey);
    map.delete(oldestKey);
    if (evicted !== undefined && onEvict) onEvict(evicted);
  }
}

export async function fetchPropGlbBuffer(rawFile: string): Promise<ArrayBuffer> {
  const file = sanitizePropFileName(rawFile);
  const existing = binaryCache.get(file);
  if (existing) return existing;

  const task = (async () => {
    if (BUILTIN_GLB_CATALOG_TUPLES.some(([name]) => file === name)) {
      const bundle = synthesizeCatalogPropBundle(file);
      try {
        return new Uint8Array(await exportKhrBundleToGlb(bundle)).buffer;
      } finally {
        disposeKhrBundle(bundle, { disposeTemplate: true });
      }
    }
    const res = await fetch("/assets/glb/" + encodeURIComponent(file));
    if (!res.ok) throw new Error("Could not load " + file + " (" + res.status + ")");
    return res.arrayBuffer();
  })();

  touchLru(binaryCache, file, task, MAX_BINARY_CACHE);
  try {
    return await task;
  } catch (err) {
    binaryCache.delete(file);
    throw err;
  }
}

function preparePropVisualScene(rawScene: THREE.Group, file: string): THREE.Group {
  rawScene.updateMatrixWorld(true);
  const meta = getGlbCatalogItem(file);
  let minY = meta?.minYM;
  if (minY === undefined) {
    const box = new THREE.Box3().setFromObject(rawScene);
    minY = box.isEmpty() ? 0 : box.min.y;
  }

  const wrapper = new THREE.Group();
  wrapper.name = `PropTemplate_${file.replace(/\.glb$/i, '')}`;

  const inner = rawScene;
  // Ground bottom at y = +0.002 m above supporting floor/tabletop to eliminate coplanar Z-fighting
  inner.position.y += -minY + 0.002;
  wrapper.add(inner);

  ensureSceneCadAttributes(wrapper);
  const { albedoMap, roughnessMap } = getSharedRgb555Textures();
  const seenMats = new Set<THREE.Material>();

  wrapper.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    obj.castShadow = true;
    obj.receiveShadow = true;
    const list = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of list) {
      if (!mat || seenMats.has(mat)) continue;
      seenMats.add(mat);
      mat.shadowSide = THREE.FrontSide;
      if (mat instanceof THREE.MeshStandardMaterial) {
        if (!mat.map) {
          mat.map = albedoMap;
          mat.roughnessMap = roughnessMap;
        }
        attachRgb555CadShader(mat, { inkStrength: 0.24 });
      }
    }
  });

  wrapper.updateMatrixWorld(true);
  return wrapper;
}

export async function loadPropVisualTemplate(rawFile: string): Promise<THREE.Group> {
  const file = sanitizePropFileName(rawFile);
  const hit = visualTemplateCache.get(file);
  if (hit) return hit;

  const task = (async () => {
    const buffer = await fetchPropGlbBuffer(file);
    const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
      sharedGltfLoader.parse(
        buffer.slice(0),
        '/glb/',
        (parsed) => resolve(parsed),
        (err) => reject(err),
      );
    });
    return preparePropVisualScene(gltf.scene, file);
  })();

  touchLru(visualTemplateCache, file, task, MAX_VISUAL_CACHE, (evictedPromise) => {
    void evictedPromise
      .then((group) => {
        disposeObjectTree(group, { disposeTextures: false });
      })
      .catch(() => {});
  });

  try {
    return await task;
  } catch (err) {
    visualTemplateCache.delete(file);
    throw err;
  }
}

export function clonePropVisualInstance(template: THREE.Group): THREE.Group {
  return template.clone(true);
}

/**
 * Loads a fresh `@khr3/core` `KhrAssetBundle` (visual scene + KHR_physics_rigid_bodies specs + joints)
 * for merging into `exportC12HouseGlb` and Rapier Walk mode. Caller owns `disposeKhrBundle(bundle)`.
 */
export async function loadPropKhrBundle(rawFile: string): Promise<KhrAssetBundle> {
  const buffer = await fetchPropGlbBuffer(rawFile);
  return await loadKhrGlb(new Uint8Array(buffer.slice(0)));
}
