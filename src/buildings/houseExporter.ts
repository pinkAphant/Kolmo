import { readKolmoBundle, assetMetadataOptions } from "../cad/vehicleGlb.ts";
import * as THREE from 'three';
import { SIDE_METERS, isProperRotation, mMul, mToFloat, rotX, rotY, rotZ } from '@khr3/c12';
import { type KhrExportNodeSpec, type KhrImplicitShape } from "@khr3/core";
import { loadKhrGlb, disposeKhrBundle } from "@khr3/core/bundle";
import { exportKhrGlb } from "@khr3/core";
import { parseGlbJson } from "@khr3/core/glb";
import { ensureHeadlessFileReader } from "@khr3/core/headless";
import { assertSceneIdentityWorldScale, type KolmoAssetBundle } from '../cad/bundle.ts';
import { makeExportStandardMaterial } from '@khr3/cad/finish';
import type { KhrCadDocument } from "@khr3/cad";
import type {
  C12SkinThemeId,
  GlbExportSummary,
  HousePiece,
  HouseRecipeJSON,
  ImportNormalizeSpec,
  InteriorStyleId,
  NodePhysicsTag,
  PlacedGlbProp,
  QuarterTurnSteps,
} from './houseSchema.ts';
import { cloneGeometryWithMatrix } from '@khr3/cad/fabrication';
import { disposeObjectTree, enforceFlatOpaqueMaterials } from '../cad/presentation.ts';
import { extractGlbJsonManifest } from '@khr3/core/glb';
import { cloneForCleanGltfExport } from "@khr3/cad/parts";
import { compileKolmoCad } from '../cad/compile.ts';
import { C12_PHYSICS_SPEC, buildingKit, type BuildingDimensions } from './c12Geometries.ts';
import { HOUSE_PRESET_RECIPES, deserializeHouseRecipe } from './houseRecipes.ts';
import { houseDocument, type HouseDocumentOptions } from './houseDocument.ts';
import { HouseExportValidationError, validateLoadedHouseBundle } from './houseValidation.ts';
import { parseEmbeddedNodeTags, validateImportedAuthoring } from './importValidation.ts';

export { enforceFlatOpaqueMaterials };
const extractGlbJson = extractGlbJsonManifest;

export interface CompileBuildingOptions {
  readonly dimensions?: Partial<BuildingDimensions>;
  readonly name?: string;
  readonly skinTheme?: C12SkinThemeId;
  readonly interiorStyle?: InteriorStyleId;
  readonly props?: readonly PlacedGlbProp[];
}
export type ExportC12Options = Omit<CompileBuildingOptions, 'name'>;

/** A house recipe (a preset id or name, its pieces, or its JSON) as the options of its CAD schema. */
function houseSource(source: string | HouseRecipeJSON | readonly HousePiece[], options: CompileBuildingOptions = {}): HouseDocumentOptions {
  if (typeof source === 'string') {
    const preset = HOUSE_PRESET_RECIPES.find((p) => p.id === source || p.name === source);
    if (!preset) throw new RangeError('Unknown C12 house preset ' + source);
    return { name: options.name ?? preset.name, pieces: preset.build(), props: options.props,
      skinTheme: options.skinTheme ?? preset.recommendedSkin, interiorStyle: options.interiorStyle ?? preset.recommendedInterior };
  }
  if (Array.isArray(source)) {
    return { name: options.name ?? 'C12House', pieces: source, props: options.props,
      skinTheme: options.skinTheme, interiorStyle: options.interiorStyle };
  }
  const parsed = deserializeHouseRecipe(source as HouseRecipeJSON, buildingKit(options.dimensions).clampWallOpening);
  return { name: options.name ?? parsed.name, pieces: parsed.pieces, props: options.props ?? parsed.props,
    skinTheme: options.skinTheme, interiorStyle: options.interiorStyle };
}

/** The house's schema and the parameter values its dimensions ask for. */
export function buildingDocument(source: string | HouseRecipeJSON | readonly HousePiece[], options?: CompileBuildingOptions) {
  const document: KhrCadDocument = houseDocument(houseSource(source, options));
  const values: Record<string, number> = {};
  for (const [id, value] of Object.entries(options?.dimensions ?? {})) {
    if (value === undefined) continue;
    const param = document.params?.find((p) => p.id === id);
    if (param) values[id] = value;
    else if (value !== (id === 'rimWidthM' ? 0.11 : id === 'foundationDepthM' ? 0.22 : 3)) {
      throw new RangeError(`This house draws no ${id}`);
    }
  }
  return { document, values };
}

/** Compiles a C12 house recipe through its khr3 CAD schema. */
export function compileBuildingBundle(
  source: string | HouseRecipeJSON | readonly HousePiece[] = 'bay-cottage',
  options?: CompileBuildingOptions,
): KolmoAssetBundle {
  const { document, values } = buildingDocument(source, options);
  return readKolmoBundle(compileKolmoCad(document, values).toBundle());
}

/** Exports a C12 house recipe as a KHR physics GLB that carries its schema. */
export async function exportC12HouseGlb(
  recipeName: string,
  pieces: readonly HousePiece[],
  options?: ExportC12Options,
): Promise<{ buffer: ArrayBuffer; bundle: KolmoAssetBundle; summary: GlbExportSummary }> {
  ensureHeadlessFileReader();
  const { document, values } = buildingDocument(pieces, { ...options, name: recipeName });
  const buffer = await compileKolmoCad(document, values).toGlb(true);
  const bundle = readKolmoBundle(await loadKhrGlb(buffer, assetMetadataOptions()));
  const { manifestJson, extensionsUsed } = extractGlbJson(buffer);
  return {
    buffer,
    bundle,
    summary: {
      byteLength: buffer.byteLength,
      valid: true,
      reasons: [],
      extensionsUsed,
      bodyCount: bundle.bodies.length,
      jointCount: bundle.bodies.filter((body) => body.joint).length,
      colliderCount: bundle.bodies.reduce((sum, body) => sum + body.colliders.length, 0),
      collisionPolicies: [],
      manifestJson,
    },
  };
}

export const exportBuildingGlb = exportC12HouseGlb;

export interface ParsedGltfPhysicsExtract {
  readonly c12Recipe?: unknown;
  readonly embeddedNodeTags?: Record<string, NodePhysicsTag>;
  readonly preservedPivots: Map<THREE.Object3D, THREE.Vector3>;
  readonly authoredTagsBySource: Map<THREE.Object3D, NodePhysicsTag>;
}

export async function inspectGlbKhrMetadata(
  buffer: ArrayBuffer,
  defaultTagForName: (meshName: string) => NodePhysicsTag,
): Promise<{ scene: THREE.Group; khr: ParsedGltfPhysicsExtract }> {
  let c12Recipe: unknown;
  let embeddedNodeTags: Record<string, NodePhysicsTag> | undefined;
  const preservedPivots = new Map<THREE.Object3D, THREE.Vector3>();
  const authoredTagsBySource = new Map<THREE.Object3D, NodePhysicsTag>();
  let pendingBundle: KolmoAssetBundle | null = null;

  try {
    const json = parseGlbJson(buffer);
    if (json.extensions?.KHR_physics_rigid_bodies !== undefined ||
        json.nodes?.some(node => node.extensions?.KHR_physics_rigid_bodies !== undefined)) {
      pendingBundle = readKolmoBundle(await loadKhrGlb(buffer, assetMetadataOptions()));
      const bundle = pendingBundle;
      enforceFlatOpaqueMaterials(bundle.scene);
      bundle.scene.updateMatrixWorld(true);

      bundle.scene.traverse((obj) => {
        if (!c12Recipe && obj.userData && typeof obj.userData === 'object' && 'c12Recipe' in obj.userData) {
          c12Recipe = (obj.userData as { c12Recipe?: unknown }).c12Recipe;
        }
        if (obj.userData && typeof obj.userData === 'object' && 'khrHouseNodeTags' in obj.userData) {
          embeddedNodeTags = parseEmbeddedNodeTags(
            (obj.userData as { khrHouseNodeTags?: unknown }).khrHouseNodeTags,
          );
        }
      });

      const bodyByObject = new Map(bundle.bodies.map((b) => [b.object, b]));
      for (const body of bundle.bodies) {
        if (body.isKinematic) {
          body.object.traverse((sub) => {
            if (!(sub instanceof THREE.Mesh)) return;
            let cur: THREE.Object3D | null = sub;
            while (cur && cur !== body.object) {
              if (bodyByObject.has(cur)) return;
              cur = cur.parent;
            }
            authoredTagsBySource.set(sub, {
              ...defaultTagForName(sub.name || body.nodeName),
              enabled: true,
              bodyMode: 'static',
              jointKind: 'none',
              driveMode: 'none',
              role: '',
            });
          });
          continue;
        }
        const bodyWorldPos = body.object.getWorldPosition(new THREE.Vector3());
        const bodyWorldQuat = body.object.getWorldQuaternion(new THREE.Quaternion());
        const worldAxis = body.joint
          ? new THREE.Vector3(...body.joint.axis).applyQuaternion(bodyWorldQuat).normalize()
          : new THREE.Vector3(0, 1, 0);

        const shapeType = body.colliders[0]?.shape.type;
        const colliderKind: NodePhysicsTag['colliderKind'] =
          shapeType === 'sphere' ||
          shapeType === 'cylinder' ||
          shapeType === 'capsule' ||
          shapeType === 'convexHull' ||
          shapeType === 'trimesh'
            ? shapeType
            : 'box';

        const drive = body.joint?.drive ?? null;
        const driveMode: NodePhysicsTag['driveMode'] = !drive
          ? 'none'
          : drive.stiffness !== undefined && drive.stiffness > 0
            ? 'position'
            : drive.velocityTarget !== undefined && Math.abs(drive.velocityTarget) > 0
              ? 'velocity'
              : drive.positionTarget !== undefined
                ? 'position'
                : 'none';

        const tag: NodePhysicsTag = {
          ...defaultTagForName(body.nodeName),
          enabled: true,
          bodyMode: 'dynamic',
          ...(body.mass !== undefined ? { mass: body.mass } : null),
          colliderKind,
          jointKind: body.joint && (body.joint.kind === "revolute" || body.joint.kind === "prismatic" || body.joint.kind === "fixed")
            ? body.joint.kind
            : "none",
          connectedNodeName: body.joint?.connectedNodeName ?? 'Structure_Static',
          axis: [
            Number(worldAxis.x.toFixed(5)),
            Number(worldAxis.y.toFixed(5)),
            Number(worldAxis.z.toFixed(5)),
          ],
          hasLimits: Boolean(body.joint?.limits),
          limits: body.joint?.limits
            ? [body.joint.limits[0], body.joint.limits[1]]
            : [0, Number((Math.PI / 2).toFixed(4))],
          driveMode,
          positionTarget: drive?.positionTarget ?? 0,
          velocityTarget: drive?.velocityTarget ?? 0,
          stiffness: drive?.stiffness ?? 160,
          damping: drive?.damping ?? 18,
          ...(drive?.maxForce !== undefined ? { maxForce: drive.maxForce } : null),
          role: body.role ?? '',
        };

        body.object.traverse((sub) => {
          if (!(sub instanceof THREE.Mesh)) return;
          let cur: THREE.Object3D | null = sub;
          while (cur && cur !== body.object) {
            if (bodyByObject.has(cur)) return;
            cur = cur.parent;
          }
          preservedPivots.set(sub, bodyWorldPos.clone());
          authoredTagsBySource.set(sub, { ...tag });
        });
      }

      pendingBundle = null;
      return {
        scene: bundle.scene,
        khr: { c12Recipe, embeddedNodeTags, preservedPivots, authoredTagsBySource },
      };
    }
  } catch (error) {
    if (pendingBundle) {
      disposeKhrBundle(pendingBundle);
      pendingBundle = null;
    }
    throw error;
  }

  const gltf = await loadKhrGlb(buffer, assetMetadataOptions());
  enforceFlatOpaqueMaterials(gltf.scene);
  gltf.scene.traverse((obj) => {
    if (!c12Recipe && obj.userData && typeof obj.userData === 'object' && 'c12Recipe' in obj.userData) {
      c12Recipe = (obj.userData as { c12Recipe?: unknown }).c12Recipe;
    }
    if (obj.userData && typeof obj.userData === 'object' && 'khrHouseNodeTags' in obj.userData) {
      embeddedNodeTags = parseEmbeddedNodeTags(
        (obj.userData as { khrHouseNodeTags?: unknown }).khrHouseNodeTags,
      );
    }
  });
  return {
    scene: gltf.scene,
    khr: { c12Recipe, embeddedNodeTags, preservedPivots, authoredTagsBySource },
  };
}

export function buildProperCubicRotationMatrix4(
  rot90: [QuarterTurnSteps, QuarterTurnSteps, QuarterTurnSteps],
): THREE.Matrix4 {
  const exactRot = mMul(rotY(rot90[1] * 3), mMul(rotX(rot90[0] * 3), rotZ(rot90[2] * 3)));
  if (!isProperRotation(exactRot)) {
    throw new Error('Cubic axis conversion produced an improper rotation (det != +1).');
  }
  const [m00, m01, m02, m10, m11, m12, m20, m21, m22] = mToFloat(exactRot);
  const mat4 = new THREE.Matrix4();
  mat4.set(m00, m01, m02, 0, m10, m11, m12, 0, m20, m21, m22, 0, 0, 0, 0, 1);
  return mat4;
}

export function normalizeImportedHouseScene(
  rawRoot: THREE.Object3D,
  spec: ImportNormalizeSpec,
  preservedPivots?: ReadonlyMap<THREE.Object3D, THREE.Vector3>,
): {
  root: THREE.Group;
  meshNames: string[];
  sizeM: [number, number, number];
  sourceToName: Map<THREE.Object3D, string>;
} {
  rawRoot.updateMatrixWorld(true);
  const invParent = rawRoot.parent
    ? new THREE.Matrix4().copy(rawRoot.parent.matrixWorld).invert()
    : new THREE.Matrix4();
  const rotMat = buildProperCubicRotationMatrix4(spec.rot90);

  const extracted: Array<{
    sourceObj: THREE.Object3D;
    name: string;
    geo: THREE.BufferGeometry;
    mat: THREE.Material | THREE.Material[];
    rotatedPivot: THREE.Vector3;
  }> = [];
  const usedNames = new Set<string>(['Structure_Static']);
  const sourceToName = new Map<THREE.Object3D, string>();
  let seq = 1;

  rawRoot.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
    const relMat = new THREE.Matrix4().multiplyMatrices(invParent, obj.matrixWorld);
    const bakedMat = new THREE.Matrix4().multiplyMatrices(rotMat, relMat);
    const geo = cloneGeometryWithMatrix(obj.geometry, bakedMat);
    geo.computeVertexNormals();

    const authoredWorldPivot = preservedPivots?.get(obj);
    const rotatedPivot = authoredWorldPivot
      ? authoredWorldPivot.clone().applyMatrix4(invParent).applyMatrix4(rotMat)
      : new THREE.Vector3().setFromMatrixPosition(bakedMat);

    const rawLabel =
      obj.name && !/_Mesh$/.test(obj.name)
        ? obj.name
        : obj.parent && obj.parent !== rawRoot && obj.parent.name && obj.parent.name !== 'Structure_Static'
          ? obj.parent.name
          : obj.name || `Mesh_${seq}`;
    const baseName = rawLabel.replace(/[^a-zA-Z0-9_]+/g, '_') || `Mesh_${seq}`;
    let unique = baseName;
    while (usedNames.has(unique)) {
      unique = `${baseName}_${seq++}`;
    }
    usedNames.add(unique);
    sourceToName.set(obj, unique);
    seq++;

    const cloneNormalizedMat = (m: THREE.Material): THREE.Material => {
      if (m instanceof THREE.MeshBasicMaterial) {
        return makeExportStandardMaterial(m, m.name);
      }
      return m.clone();
    };
    const mat = Array.isArray(obj.material)
      ? obj.material.map(cloneNormalizedMat)
      : obj.material
        ? cloneNormalizedMat(obj.material)
        : new THREE.MeshStandardMaterial({
            color: '#9ca3af',
            roughness: 0.78,
            side: THREE.DoubleSide,
            flatShading: true,
          });
    extracted.push({ sourceObj: obj, name: unique, geo, mat, rotatedPivot });
  });

  const bounds = new THREE.Box3();
  for (const item of extracted) {
    item.geo.computeBoundingBox();
    if (item.geo.boundingBox) bounds.union(item.geo.boundingBox);
  }

  const rawSize = new THREE.Vector3(1, 1, 1);
  const rawCenter = new THREE.Vector3();
  if (!bounds.isEmpty()) {
    bounds.getSize(rawSize);
    bounds.getCenter(rawCenter);
  }

  const horizSpan = Math.max(rawSize.x, rawSize.z, 1e-4);
  const scaleFactor = spec.targetModules > 0 ? (spec.targetModules * SIDE_METERS) / horizSpan : 1.0;

  const shiftAndScale = new THREE.Matrix4()
    .makeScale(scaleFactor, scaleFactor, scaleFactor)
    .multiply(
      new THREE.Matrix4().makeTranslation(
        -rawCenter.x,
        -(bounds.isEmpty() ? 0 : bounds.min.y),
        -rawCenter.z,
      ),
    );

  const outRoot = new THREE.Group();
  outRoot.name = 'ImportedC12Asset';
  const meshNames: string[] = [];

  for (const item of extracted) {
    item.geo.applyMatrix4(shiftAndScale);
    const pivot = item.rotatedPivot.applyMatrix4(shiftAndScale);

    item.geo.translate(-pivot.x, -pivot.y, -pivot.z);
    item.geo.computeBoundingBox();
    item.geo.computeBoundingSphere();

    const mesh = new THREE.Mesh(item.geo, item.mat);
    mesh.name = item.name;
    mesh.position.copy(pivot);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    outRoot.add(mesh);
    meshNames.push(item.name);
  }

  enforceFlatOpaqueMaterials(outRoot);
  assertSceneIdentityWorldScale(outRoot);
  return {
    root: outRoot,
    meshNames,
    sizeM: [
      Number((rawSize.x * scaleFactor).toFixed(3)),
      Number((rawSize.y * scaleFactor).toFixed(3)),
      Number((rawSize.z * scaleFactor).toFixed(3)),
    ],
    sourceToName,
  };
}

function buildImplicitShapeForMesh(
  mesh: THREE.Mesh,
  kind: NodePhysicsTag['colliderKind'],
): { shape: KhrImplicitShape; offset: [number, number, number] } | null {
  if (kind === 'convexHull' || kind === 'trimesh') return null;
  mesh.geometry.computeBoundingBox();
  const bb = mesh.geometry.boundingBox;
  const size = new THREE.Vector3(0.5, 0.5, 0.5);
  const center = new THREE.Vector3(0, 0, 0);
  if (bb && !bb.isEmpty()) {
    bb.getSize(size);
    bb.getCenter(center);
  }
  const sx = Math.max(0.04, Number(size.x.toFixed(4)));
  const sy = Math.max(0.04, Number(size.y.toFixed(4)));
  const sz = Math.max(0.04, Number(size.z.toFixed(4)));
  const offset: [number, number, number] = [
    Number(center.x.toFixed(4)),
    Number(center.y.toFixed(4)),
    Number(center.z.toFixed(4)),
  ];

  if (kind === 'box') return { shape: { type: 'box', size: [sx, sy, sz] }, offset };
  if (kind === 'sphere') {
    return { shape: { type: 'sphere', radius: Number((Math.max(sx, sy, sz) * 0.5).toFixed(4)) }, offset };
  }
  const r = Number((Math.max(sx, sz) * 0.5).toFixed(4));
  if (kind === 'cylinder') return { shape: { type: 'cylinder', height: sy, radiusTop: r, radiusBottom: r }, offset };
  return {
    shape: {
      type: 'capsule',
      height: Math.max(0.04, Number((sy - 2 * r).toFixed(4))),
      radiusTop: r,
      radiusBottom: r,
    },
    offset,
  };
}

export async function exportImportedHouseGlb(
  normalizedScene: THREE.Group,
  nodeTags: Readonly<Record<string, NodePhysicsTag>>,
): Promise<{ buffer: ArrayBuffer; bundle: KolmoAssetBundle; summary: GlbExportSummary }> {
  ensureHeadlessFileReader();
  const authoring = validateImportedAuthoring(normalizedScene, nodeTags);
  nodeTags = authoring.effectiveTags;
  const exportRoot = new THREE.Group();
  exportRoot.name = normalizedScene.name || 'ImportedC12House';

  try {
    const staticGroup = new THREE.Group();
    staticGroup.name = 'Structure_Static';
    exportRoot.add(staticGroup);

    const specs: KhrExportNodeSpec[] = [
      {
        nodeName: 'Structure_Static',
        motion: { isKinematic: true },
        extras: {
          role: 'structure',
          khrHouseNodeTags: JSON.parse(JSON.stringify(nodeTags)) as Record<string, NodePhysicsTag>,
        },
      },
    ];

    let staticColliderCount = 0;
    let jointCount = 0;
    let colSeq = 0;

    const cloneMeshForExport = (src: THREE.Mesh): THREE.Mesh => {
      const clonedMesh = src.clone();
      clonedMesh.geometry = cloneForCleanGltfExport(src.geometry);
      clonedMesh.material = Array.isArray(src.material)
        ? src.material.map((m) => m.clone())
        : src.material.clone();
      return clonedMesh;
    };

    const dynamicMeshes = new Map<string, THREE.Mesh>();
    for (const child of normalizedScene.children) {
      if (!(child instanceof THREE.Mesh)) continue;
      const tag = nodeTags[child.name];
      const isDynamic = Boolean(tag?.enabled && tag.bodyMode === 'dynamic');
      if (!isDynamic) {
        const clonedMesh = cloneMeshForExport(child);
        staticGroup.add(clonedMesh);
        if (!tag || tag.enabled) {
          const implicit = buildImplicitShapeForMesh(clonedMesh, tag?.colliderKind ?? 'box');
          if (implicit) {
            const [ox, oy, oz] = implicit.offset;
            if (Math.hypot(ox, oy, oz) > 1e-4) {
              const colNode = new THREE.Object3D();
              colNode.name = `${clonedMesh.name}_Col_${colSeq++}`;
              colNode.position.set(ox, oy, oz);
              clonedMesh.add(colNode);
              specs.push({
                nodeName: colNode.name,
                collider: { shape: implicit.shape, ...C12_PHYSICS_SPEC.surface },
              });
            } else {
              specs.push({
                nodeName: clonedMesh.name,
                collider: { shape: implicit.shape, ...C12_PHYSICS_SPEC.surface },
              });
            }
          } else {
            const useTrimesh = tag?.colliderKind === 'trimesh';
            specs.push({
              nodeName: clonedMesh.name,
              collider: {
                meshNodeName: clonedMesh.name,
                convexHull: !useTrimesh,
                ...C12_PHYSICS_SPEC.surface,
              },
            });
          }
          staticColliderCount++;
        }
        continue;
      }

      const clonedMesh = cloneMeshForExport(child);
      dynamicMeshes.set(clonedMesh.name, clonedMesh);
    }

    const parentOf = new Map<string, string>();
    for (const [name] of dynamicMeshes) {
      const tag = nodeTags[name];
      const targetParent = tag?.jointKind !== 'none' ? tag?.connectedNodeName : undefined;
      if (targetParent && targetParent !== name && dynamicMeshes.has(targetParent)) {
        let cur: string | undefined = targetParent;
        let cycle = false;
        while (cur) {
          if (cur === name) {
            cycle = true;
            break;
          }
          cur = parentOf.get(cur);
        }
        if (!cycle) parentOf.set(name, targetParent);
      }
    }

    for (const [name, clonedMesh] of dynamicMeshes) {
      const dynParentName = parentOf.get(name);
      const dynParent = dynParentName ? dynamicMeshes.get(dynParentName) : undefined;
      if (dynParent) {
        const origParentChild = normalizedScene.getObjectByName(dynParentName!) as THREE.Mesh | undefined;
        if (origParentChild) {
          clonedMesh.position.sub(origParentChild.position);
        }
        dynParent.add(clonedMesh);
      } else {
        exportRoot.add(clonedMesh);
      }

      const tag = nodeTags[name]!;
      const implicit = buildImplicitShapeForMesh(clonedMesh, tag.colliderKind);
      const axisVec = new THREE.Vector3(...tag.axis);
      if (axisVec.lengthSq() < 1e-8) axisVec.set(0, 1, 0);
      axisVec.normalize();

      const hasOffsetImplicit = Boolean(
        implicit && Math.hypot(implicit.offset[0], implicit.offset[1], implicit.offset[2]) > 1e-4,
      );

      const spec: KhrExportNodeSpec = {
        nodeName: clonedMesh.name,
        motion: {
          mass: Math.max(0.05, tag.mass),
        },
        ...(hasOffsetImplicit
          ? null
          : {
              collider: implicit
                ? { shape: implicit.shape, ...C12_PHYSICS_SPEC.surface }
                : {
                    meshNodeName: clonedMesh.name,
                    convexHull: true,
                    ...C12_PHYSICS_SPEC.surface,
                  },
            }),
        ...(tag.role.trim() ? { extras: { role: tag.role.trim() } } : null),
      };

      if (hasOffsetImplicit && implicit) {
        const colNode = new THREE.Object3D();
        colNode.name = `${clonedMesh.name}_Col_${colSeq++}`;
        colNode.position.set(implicit.offset[0], implicit.offset[1], implicit.offset[2]);
        clonedMesh.add(colNode);
        specs.push({
          nodeName: colNode.name,
          collider: { shape: implicit.shape, ...C12_PHYSICS_SPEC.surface },
        });
      }

      if (tag.jointKind !== 'none') {
        const connectedNodeName = dynParentName ?? 'Structure_Static';
        const drive =
          tag.jointKind === 'fixed' || tag.driveMode === 'none'
            ? null
            : {
                mode: 'force' as const,
                positionTarget: tag.driveMode === 'position' ? tag.positionTarget : undefined,
                velocityTarget: tag.driveMode === 'velocity' ? tag.velocityTarget : 0,
                stiffness: tag.driveMode === 'position' ? Math.max(0, tag.stiffness) : 0,
                damping: Math.max(0, tag.damping),
                ...(tag.maxForce !== undefined ? { maxForce: tag.maxForce } : null),
              };
        const lo = Math.min(tag.limits[0], tag.limits[1]);
        const hi = Math.max(tag.limits[0], tag.limits[1]);
        spec.joint = {
          connectedNodeName,
          kind: tag.jointKind,
          axis: [Number(axisVec.x.toFixed(5)), Number(axisVec.y.toFixed(5)), Number(axisVec.z.toFixed(5))],
          limits: tag.jointKind === 'fixed' || !tag.hasLimits ? null : [lo, hi],
          drive,
        };
        jointCount++;
      }

      specs.push(spec);
    }

    if (staticColliderCount === 0) {
      throw new HouseExportValidationError(['Imported asset requires at least one real static collider.']);
    }

    enforceFlatOpaqueMaterials(exportRoot);
    assertSceneIdentityWorldScale(exportRoot);
    const buffer = await exportKhrGlb(exportRoot, specs);
    const bundle = readKolmoBundle(await loadKhrGlb(buffer, assetMetadataOptions()));
    enforceFlatOpaqueMaterials(bundle.scene);
    try {
      validateLoadedHouseBundle(bundle, authoring.expectation);
    } catch (error) {
      disposeKhrBundle(bundle);
      throw error;
    }
    const { manifestJson, extensionsUsed } = extractGlbJson(buffer);

    return {
      buffer,
      bundle,
      summary: {
        byteLength: buffer.byteLength,
        valid: true,
        reasons: [],
        extensionsUsed,
        bodyCount: bundle.bodies.length,
        jointCount,
        colliderCount: bundle.bodies.reduce((sum, body) => sum + body.colliders.length, 0),
        collisionPolicies: Object.entries(nodeTags)
          .filter(([, tag]) => tag.enabled)
          .map(([pieceId]) => ({ pieceId, policy: 'authored' as const })),
        manifestJson,
      },
    };
  } finally {
    disposeObjectTree(exportRoot, { disposeTextures: false });
  }
}
