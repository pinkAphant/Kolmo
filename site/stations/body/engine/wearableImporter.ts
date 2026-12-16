import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { MeshBVH } from 'three-mesh-bvh';
import {
  attachStandardGltfDecoders,
  ensureHeadlessFileReader,
  exportKhrGlb,
  loadKhrGlb,
  disposeKhrBundle,
  type KhrExportNodeSpec,
} from 'station-khr3';
import type {
  BuiltBodyRig,
  WardrobeManifest,
  WardrobeManifestEntry,
  WearableAttachmentTag,
} from '../types/bodySchema';
import { transferSkinWeightsFromBody } from './garment/garmentTransfer';
import { disposeObjectTree } from './materials';
import { conformExternalWearableToBody, selectGarmentBodySlice } from './wearableConformer';

export const DEFAULT_WEARABLE_TAG: WearableAttachmentTag = {
  bindingMode: 'weight-transfer',
  targetBone: 'chest',
  offset: [0, 0, 0],
  rotationDeg: [0, 0, 0],
  scale: 1,
  clearanceMm: 4,
  khrPhysics: {
    kind: 'none',
    massKg: 0.5,
  },
  khrFx: {
    kind: 'none',
    localOrigin: [0, 0, 0],
    rate: 1,
  },
};

export interface ParsedWearableAsset {
  id: string;
  name: string;
  fileName: string;
  scene: THREE.Group;
  tag: WearableAttachmentTag;
  sourceBuffer?: ArrayBuffer;
  dispose: () => void;
}

function makeGltfLoader(): GLTFLoader {
  const loader = new GLTFLoader();
  attachStandardGltfDecoders(loader);
  return loader;
}

export async function parseWearableGlb(
  fileName: string,
  buffer: ArrayBuffer,
  initialTag?: Partial<WearableAttachmentTag>
): Promise<ParsedWearableAsset> {
  await MeshoptDecoder.ready;
  const loader = makeGltfLoader();
  const gltf = await loader.parseAsync(buffer.slice(0), '');
  const root = gltf.scene as THREE.Group;
  root.updateMatrixWorld(true);

  const tag: WearableAttachmentTag = {
    ...DEFAULT_WEARABLE_TAG,
    ...initialTag,
    khrPhysics: { ...DEFAULT_WEARABLE_TAG.khrPhysics, ...(initialTag?.khrPhysics ?? {}) },
    khrFx: { ...DEFAULT_WEARABLE_TAG.khrFx, ...(initialTag?.khrFx ?? {}) },
  };

  const id = `wearable_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const cleanName = fileName.replace(/\.(glb|gltf)$/i, '');

  return {
    id,
    name: cleanName,
    fileName,
    scene: root,
    tag,
    sourceBuffer: buffer.slice(0),
    dispose: () => disposeObjectTree(root),
  };
}

function cloneMaterialPreservingTextures(mat: THREE.Material | THREE.Material[]): THREE.Material | THREE.Material[] {
  if (Array.isArray(mat)) return mat.map((m) => m.clone());
  return mat.clone();
}

export function applyKhrMetadata(target: THREE.Object3D, name: string, tag: WearableAttachmentTag): void {
  target.userData.khrWearable = {
    version: 1,
    name,
    bindingMode: tag.bindingMode,
    targetBone: tag.targetBone,
  };

  if (tag.khrPhysics.kind !== 'none') {
    target.userData.khrPhysics = {
      extension: 'KHR_physics_rigid_bodies',
      kind: tag.khrPhysics.kind,
      motion: {
        mass: tag.khrPhysics.massKg,
        isKinematic: tag.khrPhysics.kind === 'armor-collider',
      },
      joint:
        tag.khrPhysics.kind === 'holster-snap'
          ? { type: 'snap-lock', stiffness: tag.khrPhysics.snapStiffness ?? 1200 }
          : tag.khrPhysics.kind === 'hinge-open-close'
            ? {
                type: 'revolute',
                axis: tag.khrPhysics.hingeAxis ?? [1, 0, 0],
                limitsDeg: tag.khrPhysics.hingeLimitsDeg ?? [0, 95],
              }
            : null,
    };
  }

  if (tag.khrFx.kind !== 'none') {
    target.userData.khrFx = {
      schema: '@khr3/body.fx.v1',
      kind: tag.khrFx.kind,
      localOrigin: tag.khrFx.localOrigin,
      rate: tag.khrFx.rate,
    };
  }
}

/**
 * Mounts an external `.glb` wearable onto a `BuiltBodyRig` preserving original PBR materials
 * and maintaining baked `[1, 1, 1]` node scales for VRM 1.0 and `@khr3/core` compatibility.
 */
export function mountWearableOnRig(
  asset: ParsedWearableAsset,
  rig: BuiltBodyRig,
  wireframe = false
): { mountedObject: THREE.Object3D; parentObject: THREE.Object3D; dispose: () => void } {
  const { tag } = asset;
  const disposables: Array<{ dispose: () => void }> = [];
  const container = new THREE.Group();
  container.name = `Wearable_${asset.id}`;
  container.userData.wearableAssetId = asset.id;
  applyKhrMetadata(container, asset.name, tag);

  const safeScale = Math.max(0.01, tag.scale);
  rig.root.updateMatrixWorld(true);

  if (tag.bindingMode === 'socket-rigid' || tag.bindingMode === 'surface-pin') {
    const targetBoneObj: THREE.Object3D = rig.bones[tag.targetBone] ?? rig.root;
    const pinOffset = new THREE.Vector3(...tag.offset);

    if (tag.bindingMode === 'surface-pin' && rig.skinnedMesh?.geometry) {
      const assetBox = new THREE.Box3().setFromObject(asset.scene);
      const isBilateralPair = assetBox.min.x < -0.035 && assetBox.max.x > 0.035;
      if (!isBilateralPair) {
        const bodyGeo = rig.skinnedMesh.geometry;
        const bvh = new MeshBVH(bodyGeo);
        const hitTarget = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 };
        const probe = new THREE.Vector3();
        targetBoneObj.getWorldPosition(probe);
        rig.root.worldToLocal(probe);
        probe.add(pinOffset);
        const hit = bvh.closestPointToPoint(probe, hitTarget);
        if (hit) {
          const worldPt = hit.point.clone().applyMatrix4(rig.root.matrixWorld);
          targetBoneObj.worldToLocal(worldPt);
          pinOffset.copy(worldPt);
        }
      }
    }

    const cloned = asset.scene.clone(true);
    cloned.updateMatrixWorld(true);
    cloned.traverse((obj) => {
      obj.position.multiplyScalar(safeScale);
      obj.scale.set(1, 1, 1);
      if ((obj as THREE.Mesh).isMesh) {
        const m = obj as THREE.Mesh;
        m.geometry = m.geometry.clone();
        if (Math.abs(safeScale - 1) > 1e-5) {
          m.geometry.scale(safeScale, safeScale, safeScale);
          m.geometry.computeBoundingBox();
          m.geometry.computeBoundingSphere();
        }
        m.material = cloneMaterialPreservingTextures(m.material);
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        for (const mat of mats) {
          if ('wireframe' in mat) (mat as THREE.MeshStandardMaterial).wireframe = wireframe;
          disposables.push(mat);
        }
        disposables.push(m.geometry);
        m.castShadow = true;
        m.receiveShadow = true;
      }
    });

    container.position.copy(pinOffset);
    container.rotation.set(
      THREE.MathUtils.degToRad(tag.rotationDeg[0]),
      THREE.MathUtils.degToRad(tag.rotationDeg[1]),
      THREE.MathUtils.degToRad(tag.rotationDeg[2])
    );
    container.scale.set(1, 1, 1);
    container.add(cloned);
    targetBoneObj.add(container);

    return {
      mountedObject: container,
      parentObject: targetBoneObj,
      dispose: () => {
        if (container.parent) container.parent.remove(container);
        for (const d of disposables) d.dispose();
      },
    };
  }

  // Deformable garment modes: `weight-transfer` or `shrinkwrap-skin`
  const userMatrix = new THREE.Matrix4().compose(
    new THREE.Vector3(...tag.offset),
    new THREE.Quaternion().setFromEuler(
      new THREE.Euler(
        THREE.MathUtils.degToRad(tag.rotationDeg[0]),
        THREE.MathUtils.degToRad(tag.rotationDeg[1]),
        THREE.MathUtils.degToRad(tag.rotationDeg[2])
      )
    ),
    new THREE.Vector3(safeScale, safeScale, safeScale)
  );

  asset.scene.updateMatrixWorld(true);
  rig.skinnedMesh.updateWorldMatrix(true, false);
  const invBodyMeshWorld = new THREE.Matrix4().copy(rig.skinnedMesh.matrixWorld).invert();
  const bodyMeshRelToRoot = new THREE.Matrix4().copy(rig.root.matrixWorld).invert().multiply(rig.skinnedMesh.matrixWorld);

  asset.scene.traverse((obj) => {
    if (!(obj as THREE.Mesh).isMesh) return;
    const srcMesh = obj as THREE.Mesh;
    const geo = srcMesh.geometry.clone();
    geo.applyMatrix4(srcMesh.matrixWorld);
    geo.applyMatrix4(userMatrix);
    // Transform into `rig.skinnedMesh` exact local bind space before BVH conform & weight transfer!
    geo.applyMatrix4(invBodyMeshWorld.clone().multiply(rig.root.matrixWorld));
    geo.computeBoundingBox();

    const bPos = rig.skinnedMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const bBox = new THREE.Box3().setFromBufferAttribute(bPos);
    const bodyH = Math.max(0.4, bBox.max.y - bBox.min.y);
    const armFilter = selectGarmentBodySlice(
      geo.boundingBox ?? new THREE.Box3().setFromBufferAttribute(geo.getAttribute('position') as THREE.BufferAttribute),
      bBox,
      bodyH
    );

    const khrGarmentMeta = (srcMesh.userData?.khrGarment ?? asset.scene.userData?.khrGarment) as
      | { targetHeightM?: number }
      | undefined;
    conformExternalWearableToBody(
      geo,
      rig,
      tag.bindingMode,
      Math.max(1.5, tag.clearanceMm),
      khrGarmentMeta?.targetHeightM
    );

    transferSkinWeightsFromBody(geo, rig.skinnedMesh, armFilter);
    // Return fitted geometry to `rig.root` space and bind cleanly with `rig.skinnedMesh.bindMatrix` parity
    geo.applyMatrix4(bodyMeshRelToRoot);
    geo.computeVertexNormals();

    const mat = cloneMaterialPreservingTextures(srcMesh.material);
    const mats = Array.isArray(mat) ? mat : [mat];
    for (const m of mats) {
      if ('wireframe' in m) (m as THREE.MeshStandardMaterial).wireframe = wireframe;
      if ('side' in m) (m as THREE.MeshStandardMaterial).side = THREE.DoubleSide;
      disposables.push(m);
    }
    disposables.push(geo);

    const sm = new THREE.SkinnedMesh(geo, mat);
    sm.name = `Skinned_${asset.name}_${srcMesh.name || 'mesh'}`;
    sm.castShadow = true;
    sm.receiveShadow = true;
    sm.frustumCulled = false;
    sm.bind(rig.skeleton, rig.root.matrixWorld);
    applyKhrMetadata(sm, asset.name, tag);
    container.add(sm);
  });

  rig.root.add(container);

  return {
    mountedObject: container,
    parentObject: rig.root,
    dispose: () => {
      if (container.parent) container.parent.remove(container);
      for (const d of disposables) d.dispose();
    },
  };
}

/**
 * Exports a single wearable `.glb` with `@khr3/core`-validated `KHR_physics_rigid_bodies`,
 * `KHR_implicit_shapes`, and `@khr3/body.fx.v1` node extras while preserving PBR materials.
 */
export async function exportTaggedWearableGlb(
  asset: ParsedWearableAsset
): Promise<{ buffer: ArrayBuffer; valid: boolean; errors: string[] }> {
  ensureHeadlessFileReader();
  const errors: string[] = [];
  const safeScale = Math.max(0.01, asset.tag.scale);

  const exportRoot = new THREE.Group();
  exportRoot.name = `KHR_Wearable_${asset.name.replace(/[^a-zA-Z0-9_-]/g, '_')}`;

  const anchorName = `${exportRoot.name}_Anchor`;
  const anchor = new THREE.Group();
  anchor.name = anchorName;
  exportRoot.add(anchor);

  const bodyName = `${exportRoot.name}_Body`;
  const bodyNode = new THREE.Group();
  bodyNode.name = bodyName;
  bodyNode.position.set(...asset.tag.offset);
  bodyNode.rotation.set(
    THREE.MathUtils.degToRad(asset.tag.rotationDeg[0]),
    THREE.MathUtils.degToRad(asset.tag.rotationDeg[1]),
    THREE.MathUtils.degToRad(asset.tag.rotationDeg[2])
  );

  const clonedVisual = asset.scene.clone(true);
  clonedVisual.traverse((obj) => {
    obj.position.multiplyScalar(safeScale);
    obj.scale.set(1, 1, 1);
    if ((obj as THREE.Mesh).isMesh) {
      const m = obj as THREE.Mesh;
      m.geometry = m.geometry.clone();
      if (Math.abs(safeScale - 1) > 1e-5) {
        m.geometry.scale(safeScale, safeScale, safeScale);
      }
      if (typeof document === 'undefined') {
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        m.material = mats.map((mt) => {
          const c = mt.clone() as THREE.MeshStandardMaterial;
          c.map = null;
          c.normalMap = null;
          c.roughnessMap = null;
          c.metalnessMap = null;
          return c;
        });
        if (!Array.isArray(m.material) && Array.isArray(mats) && mats.length === 1) {
          m.material = (m.material as THREE.Material[])[0];
        }
      }
    }
  });
  bodyNode.add(clonedVisual);
  anchor.add(bodyNode);
  exportRoot.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(clonedVisual);
  const sizeVec = new THREE.Vector3();
  box.getSize(sizeVec);
  const boxSize: [number, number, number] = [
    Math.max(0.02, Number(sizeVec.x.toFixed(4))),
    Math.max(0.02, Number(sizeVec.y.toFixed(4))),
    Math.max(0.02, Number(sizeVec.z.toFixed(4))),
  ];

  const colName = `${bodyName}_Collider`;
  const colNode = new THREE.Object3D();
  colNode.name = colName;
  bodyNode.add(colNode);

  const specs: KhrExportNodeSpec[] = [];
  const phys = asset.tag.khrPhysics;
  const fx = asset.tag.khrFx;

  const extras: Record<string, unknown> = {
    khrWearable: {
      version: 1,
      name: asset.name,
      bindingMode: asset.tag.bindingMode,
      targetBone: asset.tag.targetBone,
    },
    ...(fx.kind !== 'none'
      ? {
          khrFx: {
            schema: '@khr3/body.fx.v1',
            kind: fx.kind,
            localOrigin: fx.localOrigin,
            rate: fx.rate,
          },
        }
      : {}),
  };

  if (phys.kind === 'holster-snap' || phys.kind === 'hinge-open-close') {
    specs.push({
      nodeName: anchorName,
      motion: { isKinematic: true, mass: 0.1 },
      collider: {
        shape: { type: 'sphere', radius: 0.02 },
        collisionSystems: ['wearable_anchor'],
        notCollideWithSystems: ['wearable_part', 'wearable_anchor'],
      },
    });
    specs.push({
      nodeName: bodyName,
      motion: { mass: Math.max(0.02, phys.massKg) },
      joint:
        phys.kind === 'holster-snap'
          ? {
              connectedNodeName: anchorName,
              kind: 'fixed',
              enableCollision: false,
            }
          : {
              connectedNodeName: anchorName,
              kind: 'revolute',
              axis: phys.hingeAxis ?? [1, 0, 0],
              limits: [
                THREE.MathUtils.degToRad(phys.hingeLimitsDeg?.[0] ?? -15),
                THREE.MathUtils.degToRad(phys.hingeLimitsDeg?.[1] ?? 75),
              ],
              enableCollision: false,
            },
      extras: {
        ...extras,
        ...(phys.kind === 'holster-snap'
          ? { breakaway: { breakImpulseNs: Math.max(5, (phys.snapStiffness ?? 1200) * 0.05) } }
          : {}),
      },
    });
    specs.push({
      nodeName: colName,
      collider: {
        shape: { type: 'box', size: boxSize },
        friction: 0.6,
        restitution: 0.1,
        collisionSystems: ['wearable_part'],
        notCollideWithSystems: ['wearable_anchor'],
      },
    });
  } else {
    specs.push({
      nodeName: bodyName,
      motion: {
        isKinematic: phys.kind === 'armor-collider',
        mass: Math.max(0.02, phys.massKg),
      },
      extras,
    });
    specs.push({
      nodeName: colName,
      collider: {
        shape: { type: 'box', size: boxSize },
        friction: 0.65,
        restitution: 0.08,
      },
    });
  }

  const buffer = await exportKhrGlb(exportRoot, specs, {
    generator: 'threejs-khr-body',
    wearable: asset.name,
  });

  try {
    const bundle = await loadKhrGlb(buffer.slice(0));
    disposeKhrBundle(bundle);
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }

  return { buffer, valid: errors.length === 0, errors };
}

export function serializeWardrobeManifest(assets: ParsedWearableAsset[]): string {
  const entries: WardrobeManifestEntry[] = assets.map((a) => ({
    id: a.id,
    file: a.fileName,
    name: a.name,
    tag: a.tag,
  }));
  const manifest: WardrobeManifest = {
    version: 1,
    targetSkeleton: 'vrm1-55bone',
    entries,
  };
  return JSON.stringify(manifest, null, 2);
}

export function parseWardrobeManifest(jsonText: string): WardrobeManifest {
  const parsed = JSON.parse(jsonText) as Partial<WardrobeManifest>;
  if (parsed.version !== 1 || !Array.isArray(parsed.entries)) {
    throw new Error('Invalid wardrobe.manifest.json (expected version: 1 and entries array)');
  }
  return parsed as WardrobeManifest;
}
