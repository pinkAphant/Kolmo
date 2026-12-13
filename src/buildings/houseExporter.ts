import * as THREE from 'three';
import {
  SIDE_METRES,
  STOREY_METRES,
  isProperRotation,
  mMul,
  mToFloat,
  poseToFloat,
  rotX,
  rotY,
  rotZ,
  type PieceKind,
} from '@khr3/c12';
import {
  assertSceneIdentityWorldScale,
  computeAssemblyMassAndCom,
  computeRelativePose,
  disposeKhrBundle,
  ensureHeadlessFileReader,
  exportKhrGlb,
  extractMeshColliderShape,
  loadKhrGlb,
  resolveBodyMassFromColliders,
  type KhrAssetBundle,
  type KhrBodySpec,
  type KhrColliderSpec,
  type KhrExportNodeSpec,
  type KhrImplicitShape,
  type KhrJointDriveSpec,
  type KhrJointSpec,
  type KhrSocketPose,
} from '@khr3/core';
import type {
  C12SkinThemeId,
  CollisionPolicySummary,
  GlbExportSummary,
  HousePiece,
  HouseRecipeJSON,
  ImportNormalizeSpec,
  InteriorStyleId,
  NodePhysicsTag,
  PlacedGlbProp,
  QuarterTurnSteps,
} from './houseSchema.ts';
import { disposeObjectTree } from '../cad/index.ts';
import { getGlbCatalogItem } from './glbCatalog.ts';
import { cloneForCleanGltfExport } from './c12MeshOps.ts';
import { C12_SKIN_THEMES } from './c12Themes.ts';
import {
  buildCatalogPropCarcassGeometry,
  buildCatalogPropLeafGeometry,
} from './catalogPropCad.ts';
import {
  C12_PHYSICS_SPEC,
  ROOF_RIDGE_M,
  clampWallOpening,
  createC12GeometryLibrary,
  createJointLocalPanelGeo,
  createParametricCutoutWallGeo,
  createRoofGeo,
} from './c12Geometries.ts';
import {
  buildInteriorDynamicChildGeo,
  buildInteriorModuleStaticGeo,
  planC12Interiors,
  type InteriorModuleKind,
} from './c12Interiors.ts';
import {
  HOUSE_PRESET_RECIPES,
  deserializeHouseRecipe,
  sameEdgePose,
  serializeHouseRecipe,
} from './houseRecipes.ts';
import { cloneGeometryWithMatrix } from './geometryTransforms.ts';
import {
  HouseExportValidationError,
  validateLoadedHouseBundle,
  type ExpectedBodyManifest,
  type ExpectedJointManifest,
} from './houseValidation.ts';
import { parseEmbeddedNodeTags, validateImportedAuthoring } from './importValidation.ts';

export function enforceFlatOpaqueMaterials(root: THREE.Object3D): void {
  const seen = new Set<THREE.Material>();
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.material) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of mats) {
      if (!mat || seen.has(mat)) continue;
      seen.add(mat);
      if ('flatShading' in mat && !mat.transparent) {
        const std = mat as THREE.MeshStandardMaterial;
        if (!std.flatShading) {
          std.flatShading = true;
          std.needsUpdate = true;
        }
      }
    }
  });
}

function extractGlbJson(buffer: ArrayBuffer): { manifestJson: string; extensionsUsed: string[] } {
  if (buffer.byteLength < 20) return { manifestJson: '{}', extensionsUsed: [] };
  const view = new DataView(buffer);
  const jsonLen = view.getUint32(12, true);
  const jsonStr = new TextDecoder().decode(new Uint8Array(buffer, 20, jsonLen)).trim();
  const parsed = JSON.parse(jsonStr) as { extensionsUsed?: string[] };
  return {
    manifestJson: JSON.stringify(parsed, null, 2),
    extensionsUsed: Array.isArray(parsed.extensionsUsed) ? parsed.extensionsUsed : [],
  };
}

interface ClonedSkinSubtree {
  readonly root: THREE.Group;
  readonly geometries: THREE.BufferGeometry[];
  readonly materials: THREE.Material[];
}

function cloneSkinSubtree(skinRoot: THREE.Group, prefix: string): ClonedSkinSubtree {
  const wrap = new THREE.Group();
  wrap.name = prefix;
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  try {
    skinRoot.updateMatrixWorld(true);
    const inverseRoot = skinRoot.matrixWorld.clone().invert();
    let k = 0;
    skinRoot.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
      const relative = new THREE.Matrix4().multiplyMatrices(inverseRoot, obj.matrixWorld);
      const clonedMaterial = Array.isArray(obj.material)
        ? obj.material.map((material) => material.clone())
        : obj.material.clone();
      const geometry = cloneGeometryWithMatrix(obj.geometry, relative);
      if (geometry.getAttribute('_cadBary')) geometry.deleteAttribute('_cadBary');
      const mesh = new THREE.Mesh(geometry, clonedMaterial);
      mesh.name = `${prefix}_Skin_${k++}`;
      wrap.add(mesh);
      geometries.push(geometry);
      materials.push(...(Array.isArray(clonedMaterial) ? clonedMaterial : [clonedMaterial]));
    });
    enforceFlatOpaqueMaterials(wrap);
    return { root: wrap, geometries, materials };
  } catch (error) {
    for (const geometry of geometries) geometry.dispose();
    for (const material of materials) material.dispose();
    throw error;
  }
}

export interface ExportC12Options {
  readonly skinTheme?: C12SkinThemeId;
  readonly interiorStyle?: InteriorStyleId;
  readonly props?: readonly PlacedGlbProp[];
  /** Optional pre-loaded `KhrAssetBundle` table keyed by `prop.file`. */
  readonly propBundles?: Readonly<Record<string, KhrAssetBundle>>;
  /** Optional async or sync prop loader hook for external `.glb` props; defaults to headless CAD prop synthesis. */
  readonly propLoader?: (file: string) => Promise<KhrAssetBundle> | KhrAssetBundle;
}

export interface CompileBuildingOptions {
  readonly name?: string;
  readonly skinTheme?: C12SkinThemeId;
  readonly interiorStyle?: InteriorStyleId;
  readonly pieceSkins?: Partial<Record<PieceKind, THREE.Group>>;
  readonly props?: readonly PlacedGlbProp[];
  /** Optional pre-loaded `KhrAssetBundle` table keyed by `prop.file`; defaults to headless CAD prop synthesis. */
  readonly propBundles?: Readonly<Record<string, KhrAssetBundle>>;
}

function scaleImplicitShape(shape: KhrImplicitShape, s: number): KhrImplicitShape {
  const f = (v: number) => Math.max(0.01, Number((v * s).toFixed(4)));
  if (shape.type === 'box') {
    return { type: 'box', size: [f(shape.size[0]), f(shape.size[1]), f(shape.size[2])] };
  }
  if (shape.type === 'sphere') {
    return { type: 'sphere', radius: f(shape.radius) };
  }
  if (shape.type === 'plane') {
    return { type: 'plane', sizeX: f(shape.sizeX), sizeZ: f(shape.sizeZ), doubleSided: shape.doubleSided };
  }
  return {
    type: shape.type,
    height: f(shape.height),
    radiusTop: f(shape.radiusTop),
    radiusBottom: f(shape.radiusBottom),
  };
}

function createCleanExportMaterialLibrary(
  themeId: C12SkinThemeId,
): Record<PieceKind | 'Interior', THREE.MeshStandardMaterial> {
  const pal = C12_SKIN_THEMES[themeId] ?? C12_SKIN_THEMES.rambler;
  const make = (roughDelta: number, metalDelta: number) =>
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: Math.min(0.95, Math.max(0.32, pal.roughness + roughDelta)),
      metalness: Math.min(0.65, Math.max(0.02, pal.metalness + metalDelta)),
      side: THREE.DoubleSide,
      flatShading: true,
    });
  return {
    FoundationSquare: make(0.04, 0),
    FoundationTriangle: make(0.04, 0),
    Street: make(0.08, 0),
    Wall: make(0.02, 0),
    Doorway: make(0.02, 0),
    DoorLeaf: make(-0.12, 0.04),
    Floor: make(0.02, 0),
    FloorTriangle: make(0.02, 0),
    Roof: make(-0.08, 0.12),
    RoofTriangle: make(-0.08, 0.12),
    Stairs: make(0, 0.02),
    Interior: make(-0.06, 0.04),
  };
}

/**
 * Deterministically synthesizes a `[1, 1, 1]` SI `KhrAssetBundle` matching `GlbCatalogItem`
 * bounding dimensions, ground datum (`minYM`), and articulated KHR joint count so `autoFurnishFloorplan`,
 * `compileBuildingBundle`, and `exportC12HouseGlb` operate 100% headlessly in Node >= 22 with zero external files.
 */
export function synthesizeCatalogPropBundle(
  file: string,
  skinTheme: C12SkinThemeId = 'rambler',
): KhrAssetBundle {
  const meta = getGlbCatalogItem(file);
  const pal = C12_SKIN_THEMES[skinTheme] ?? C12_SKIN_THEMES.rambler;
  const w = Math.max(0.08, meta?.widthM ?? 0.6);
  const h = Math.max(0.02, meta?.heightM ?? 0.75);
  const d = Math.max(0.08, meta?.depthM ?? 0.6);
  const minY = meta?.minYM ?? 0;
  const cx = meta?.centerXM ?? 0;
  const cz = meta?.centerZM ?? 0;
  const jointCount = Math.max(0, meta?.jointCount ?? 0);

  const scene = new THREE.Group();
  scene.name = `Prop_${file.replace(/\.glb$/i, '').replace(/[^a-zA-Z0-9_]+/g, '_')}`;

  const staticGroup = new THREE.Group();
  staticGroup.name = 'Structure_Static';
  scene.add(staticGroup);

  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: pal.roughness,
    metalness: pal.metalness,
    side: THREE.DoubleSide,
    flatShading: true,
  });

  const carcassD = jointCount > 0 ? Math.max(0.05, d - 0.044) : d;
  const carcassZ = jointCount > 0 ? cz - 0.022 : cz;
  const baseGeo = buildCatalogPropCarcassGeometry(meta, file, w, h, d, minY, cx, cz, jointCount, pal);
  const baseMesh = new THREE.Mesh(baseGeo, mat);
  baseMesh.name = 'Prop_Carcass';
  staticGroup.add(baseMesh);

  const specs: KhrExportNodeSpec[] = [
    {
      nodeName: 'Structure_Static',
      motion: { isKinematic: true },
    },
    {
      nodeName: 'Prop_Carcass_Col',
      collider: {
        shape: { type: 'box', size: [w, h, carcassD] },
        ...C12_PHYSICS_SPEC.surface,
      },
    },
  ];
  const baseCol = new THREE.Object3D();
  baseCol.name = 'Prop_Carcass_Col';
  baseCol.position.set(cx, minY + h * 0.5, carcassZ);
  staticGroup.add(baseCol);

  if (jointCount > 0) {
    const leafW = Math.max(0.08, Number(((w - 0.02) / jointCount).toFixed(4)));
    const leafH = Math.max(0.08, Number((h * 0.72).toFixed(4)));
    const leafT = 0.036;
    const hingeZ = cz + d * 0.5 - leafT * 0.5;
    const hingeY = minY + Math.max(0.02, h * 0.14);

    for (let j = 0; j < jointCount; j++) {
      const hingeX = cx - w * 0.5 + 0.01 + j * leafW;
      const leafGroup = new THREE.Group();
      leafGroup.name = `Prop_Leaf_${j}`;
      leafGroup.position.set(hingeX, hingeY, hingeZ);
      scene.add(leafGroup);

      const leafGeo = buildCatalogPropLeafGeometry(leafW, leafH, leafT, pal);
      const leafMesh = new THREE.Mesh(leafGeo, mat.clone());
      leafMesh.name = `Prop_Leaf_${j}_Mesh`;
      leafGroup.add(leafMesh);

      const leafCol = new THREE.Object3D();
      leafCol.name = `Prop_Leaf_${j}_Col`;
      leafCol.position.set(leafW * 0.48, leafH * 0.5, 0);
      leafGroup.add(leafCol);

      specs.push(
        {
          nodeName: leafCol.name,
          collider: {
            shape: { type: 'box', size: [Number((leafW * 0.96).toFixed(4)), leafH, leafT] },
            ...C12_PHYSICS_SPEC.surface,
          },
        },
        {
          nodeName: leafGroup.name,
          motion: {
            mass: 2.5,
            centerOfMass: [Number((leafW * 0.48).toFixed(4)), Number((leafH * 0.5).toFixed(4)), 0],
          },
          joint: {
            connectedNodeName: 'Structure_Static',
            kind: 'revolute',
            axis: [0, 1, 0],
            limits: [0, 1.5],
            drive: {
              mode: 'force',
              stiffness: 80,
              damping: 10,
              positionTarget: 0,
              velocityTarget: 0,
            },
          },
          extras: { role: 'prop_leaf' },
        },
      );
    }
  }

  return compileKhrSceneSpecsToBundle(scene, specs);
}

/**
 * Synchronously compiles a Three.js `root` + `KhrExportNodeSpec[]` list directly into an
 * identity-scaled `[1, 1, 1]` SI `@khr3/core` `KhrAssetBundle`.
 */
export function compileKhrSceneSpecsToBundle(
  root: THREE.Group,
  specs: readonly KhrExportNodeSpec[],
): KhrAssetBundle {
  enforceFlatOpaqueMaterials(root);
  root.updateMatrixWorld(true);
  assertSceneIdentityWorldScale(root);

  const objByName = new Map<string, THREE.Object3D>();
  root.traverse((obj) => {
    if (obj.name && !objByName.has(obj.name)) {
      objByName.set(obj.name, obj);
    }
  });

  const bodySpecs = specs.filter((sp) => sp.motion !== undefined);
  const bodyObjSet = new Set<THREE.Object3D>();
  for (const sp of bodySpecs) {
    const obj = objByName.get(sp.nodeName);
    if (obj) bodyObjSet.add(obj);
  }

  const collidersByBody = new Map<THREE.Object3D, KhrColliderSpec[]>();
  for (const sp of specs) {
    if (!sp.collider) continue;
    const colObj = objByName.get(sp.nodeName);
    if (!colObj) continue;

    let ownerObj: THREE.Object3D | null = colObj;
    while (ownerObj && !bodyObjSet.has(ownerObj)) {
      ownerObj = ownerObj.parent;
    }
    if (!ownerObj) continue;

    const rel = computeRelativePose(ownerObj, colObj);
    let shape;
    if (sp.collider.shape) {
      shape = sp.collider.shape;
    } else {
      const meshNodeName = sp.collider.meshNodeName ?? sp.nodeName;
      const meshObj = objByName.get(meshNodeName) ?? colObj;
      shape = extractMeshColliderShape(meshObj, meshNodeName, Boolean(sp.collider.convexHull));
    }

    let list = collidersByBody.get(ownerObj);
    if (!list) {
      list = [];
      collidersByBody.set(ownerObj, list);
    }
    list.push({
      shape,
      localPosition: rel.localPosition,
      localQuaternion: rel.localQuaternion,
      ...(sp.collider.friction !== undefined ? { friction: sp.collider.friction } : {}),
      ...(sp.collider.staticFriction !== undefined ? { staticFriction: sp.collider.staticFriction } : {}),
      ...(sp.collider.dynamicFriction !== undefined ? { dynamicFriction: sp.collider.dynamicFriction } : {}),
      ...(sp.collider.restitution !== undefined ? { restitution: sp.collider.restitution } : {}),
    });
  }

  const bodies: KhrBodySpec[] = [];
  const wpChild = new THREE.Vector3();
  const wpConn = new THREE.Vector3();
  const wqConnInv = new THREE.Quaternion();
  let jointIndex = 0;

  for (const sp of bodySpecs) {
    const bodyObj = objByName.get(sp.nodeName);
    if (!bodyObj || !sp.motion) continue;

    const isKinematic = Boolean(sp.motion.isKinematic);
    const colliders = collidersByBody.get(bodyObj) ?? [];
    const relRoot = computeRelativePose(root, bodyObj);
    const role = typeof sp.extras?.role === 'string' ? sp.extras.role : null;

    if (sp.extras) {
      bodyObj.userData = { ...bodyObj.userData, ...sp.extras };
    }

    let mass = isKinematic ? 0 : Math.max(0.05, sp.motion.mass ?? 1);
    let centerOfMass: [number, number, number] = sp.motion.centerOfMass
      ? [...sp.motion.centerOfMass]
      : [0, 0, 0];
    let inertiaDiagonal: [number, number, number] = sp.motion.inertiaDiagonal
      ? [...sp.motion.inertiaDiagonal]
      : [0, 0, 0];
    let inertiaOrientation: [number, number, number, number] = sp.motion.inertiaOrientation
      ? [...sp.motion.inertiaOrientation]
      : [0, 0, 0, 1];

    if (!isKinematic) {
      if (sp.motion.inertiaDiagonal) {
        inertiaDiagonal = [...sp.motion.inertiaDiagonal];
      } else if (colliders.length > 0) {
        const solved = resolveBodyMassFromColliders(
          colliders,
          mass,
          sp.motion.centerOfMass ?? null,
          sp.motion.inertiaOrientation ?? null,
          sp.nodeName,
        );
        centerOfMass = solved.centerOfMass;
        inertiaDiagonal = solved.inertiaDiagonal;
        inertiaOrientation = solved.inertiaOrientation;
      } else {
        inertiaDiagonal = [mass * 0.1, mass * 0.1, mass * 0.1];
      }
    }

    let joint: KhrJointSpec | null = null;
    if (sp.joint) {
      const connObj = objByName.get(sp.joint.connectedNodeName);
      const rawAx = sp.joint.axis ?? [0, 1, 0];
      const axLen = Math.hypot(rawAx[0], rawAx[1], rawAx[2]) || 1;
      const unitAxis: [number, number, number] = [
        rawAx[0] / axLen,
        rawAx[1] / axLen,
        rawAx[2] / axLen,
      ];
      const primaryAxis: 0 | 1 | 2 =
        Math.abs(unitAxis[0]) >= Math.abs(unitAxis[1]) && Math.abs(unitAxis[0]) >= Math.abs(unitAxis[2])
          ? 0
          : Math.abs(unitAxis[1]) >= Math.abs(unitAxis[2])
            ? 1
            : 2;

      const anchorVec = connObj
        ? bodyObj
            .getWorldPosition(wpChild)
            .sub(connObj.getWorldPosition(wpConn))
            .applyQuaternion(connObj.getWorldQuaternion(wqConnInv).invert())
        : new THREE.Vector3(0, 0, 0);

      const rawDrives: KhrJointDriveSpec[] =
        sp.joint.kind === 'fixed'
          ? []
          : sp.joint.drives && sp.joint.drives.length > 0
            ? sp.joint.drives.map((d) => ({
                type: d.type ?? (sp.joint!.kind === 'revolute' ? 'angular' : 'linear'),
                mode: d.mode,
                axis: d.axis ?? primaryAxis,
                ...(d.positionTarget !== undefined ? { positionTarget: d.positionTarget } : {}),
                ...(d.velocityTarget !== undefined ? { velocityTarget: d.velocityTarget } : {}),
                ...(d.stiffness !== undefined ? { stiffness: d.stiffness } : {}),
                ...(d.damping !== undefined ? { damping: d.damping } : {}),
                ...(d.maxForce !== undefined ? { maxForce: d.maxForce } : {}),
              }))
            : sp.joint.drive
              ? [
                  {
                    type: sp.joint.drive.type ?? (sp.joint.kind === 'revolute' ? 'angular' : 'linear'),
                    mode: sp.joint.drive.mode,
                    axis: sp.joint.drive.axis ?? primaryAxis,
                    ...(sp.joint.drive.positionTarget !== undefined
                      ? { positionTarget: sp.joint.drive.positionTarget }
                      : {}),
                    ...(sp.joint.drive.velocityTarget !== undefined
                      ? { velocityTarget: sp.joint.drive.velocityTarget }
                      : {}),
                    ...(sp.joint.drive.stiffness !== undefined ? { stiffness: sp.joint.drive.stiffness } : {}),
                    ...(sp.joint.drive.damping !== undefined ? { damping: sp.joint.drive.damping } : {}),
                    ...(sp.joint.drive.maxForce !== undefined ? { maxForce: sp.joint.drive.maxForce } : {}),
                  },
                ]
              : [];

      joint = {
        index: jointIndex++,
        nodeName: sp.nodeName,
        connectedNodeName: sp.joint.connectedNodeName,
        kind: sp.joint.kind,
        axis: unitAxis,
        limits: sp.joint.kind === 'fixed' || !sp.joint.limits ? null : [sp.joint.limits[0], sp.joint.limits[1]],
        ...(sp.joint.limitStiffness !== undefined ? { limitStiffness: sp.joint.limitStiffness } : {}),
        ...(sp.joint.limitDamping !== undefined ? { limitDamping: sp.joint.limitDamping } : {}),
        enableCollision: Boolean(sp.joint.enableCollision),
        drive: rawDrives[0] ?? null,
        drives: rawDrives,
        anchor1: [anchorVec.x, anchorVec.y, anchorVec.z],
        anchor2: [0, 0, 0],
        role,
      };
    }

    bodies.push({
      nodeName: sp.nodeName,
      isKinematic,
      hasExplicitMotion: true,
      hasExplicitCom: Boolean(sp.motion.centerOfMass),
      hasExplicitInertia: Boolean(sp.motion.inertiaDiagonal),
      hasExplicitInertiaOrientation: Boolean(sp.motion.inertiaOrientation),
      mass,
      centerOfMass,
      inertiaDiagonal,
      inertiaOrientation,
      ...(sp.motion.gravityFactor !== undefined ? { gravityFactor: sp.motion.gravityFactor } : {}),
      localPosition: relRoot.localPosition,
      localQuaternion: relRoot.localQuaternion,
      colliders,
      joint,
      object: bodyObj,
      role,
    });
  }

  const sockets: Record<string, [number, number, number]> = Object.create(null);
  const socketPoses: Record<string, KhrSocketPose> = Object.create(null);
  const socketRe = /^(?:socket|ik)_(.+)$/i;
  const sockPosVec = new THREE.Vector3();
  const sockQuat = new THREE.Quaternion();
  root.traverse((obj) => {
    const match = obj.name ? socketRe.exec(obj.name) : null;
    if (!match) return;
    obj.getWorldPosition(sockPosVec);
    obj.getWorldQuaternion(sockQuat);
    let owner: THREE.Object3D | null = obj.parent;
    while (owner && !bodyObjSet.has(owner)) owner = owner.parent;
    const pos: [number, number, number] = [sockPosVec.x, sockPosVec.y, sockPosVec.z];
    const quat: [number, number, number, number] = [sockQuat.x, sockQuat.y, sockQuat.z, sockQuat.w];
    const parentPartName = owner?.name ?? null;
    const shortName = match[1]!;
    sockets[obj.name] = pos;
    sockets[shortName] = pos;
    socketPoses[obj.name] = { name: obj.name, position: pos, quaternion: quat, parentPartName };
    socketPoses[shortName] = { name: shortName, position: pos, quaternion: quat, parentPartName };
  });
  const { totalDynamicMass, centerOfMass } = computeAssemblyMassAndCom(bodies);

  return {
    scene: root,
    bodies,
    wheels: [],
    propellers: [],
    sockets,
    socketPoses,
    totalDynamicMass,
    centerOfMass,
  };
}

interface BuiltC12HouseGraph {
  readonly root: THREE.Group;
  readonly specs: KhrExportNodeSpec[];
  readonly expectedVisualNodes: string[];
  readonly expectedBodies: ExpectedBodyManifest[];
  readonly expectedJoints: ExpectedJointManifest[];
  readonly collisionPolicies: CollisionPolicySummary[];
  readonly jointCount: number;
  readonly disposableGeos: THREE.BufferGeometry[];
  readonly disposableMats: THREE.Material[];
}

function buildC12HouseSceneGraph(
  recipeName: string,
  rawPieces: readonly HousePiece[],
  pieceSkins: Partial<Record<PieceKind, THREE.Group>> | undefined,
  skinTheme: C12SkinThemeId,
  interiorStyleOption: InteriorStyleId | undefined,
  rawProps: readonly PlacedGlbProp[] | undefined,
  resolvedPropBundlesByFile: ReadonlyMap<string, KhrAssetBundle>,
): BuiltC12HouseGraph {
  if (rawPieces.length === 0) {
    throw new HouseExportValidationError(['Recipe must contain at least one C12 piece.']);
  }
  const validated = deserializeHouseRecipe(serializeHouseRecipe(recipeName, rawPieces, rawProps));
  const pieces = validated.pieces;
  const cleanName = validated.name;
  const placedProps = validated.props;
  const interiorStyle: InteriorStyleId =
    placedProps.length > 0 ? 'none' : (interiorStyleOption ?? 'none');

  const rawGeos = createC12GeometryLibrary(undefined, skinTheme);
  const geos = {} as Record<PieceKind, THREE.BufferGeometry>;
  for (const k of Object.keys(rawGeos) as PieceKind[]) {
    geos[k] = cloneForCleanGltfExport(rawGeos[k]);
    rawGeos[k].dispose();
  }
  const mats = createCleanExportMaterialLibrary(skinTheme);
  const disposableGeos: THREE.BufferGeometry[] = [...Object.values(geos)];
  const disposableMats: THREE.Material[] = [...Object.values(mats)];
  const expectedVisualNodes: string[] = [];
  const expectedBodies: ExpectedBodyManifest[] = [];
  const expectedJoints: ExpectedJointManifest[] = [];
  const collisionPolicies: CollisionPolicySummary[] = [];

  try {
    const root = new THREE.Group();
    root.name = cleanName.replace(/[^a-zA-Z0-9_]+/g, '_') || 'C12House';
    const staticBody = new THREE.Group();
    staticBody.name = 'Structure_Static';
    root.add(staticBody);

    const specs: KhrExportNodeSpec[] = [
      {
        nodeName: 'Structure_Static',
        motion: { isKinematic: true },
        extras: {
          role: 'structure',
          c12Recipe: serializeHouseRecipe(cleanName, pieces, placedProps),
        },
      },
    ];

    let colIdx = 0;
    const addBoxCollider = (
      parent: THREE.Object3D,
      size: [number, number, number],
      pos: [number, number, number],
      yaw = 0,
      pitch = 0,
    ) => {
      const nodeName = `Col_${colIdx++}`;
      const col = new THREE.Object3D();
      col.name = nodeName;
      col.position.set(pos[0], pos[1], pos[2]);
      col.rotation.set(pitch, yaw, 0, 'YXZ');
      parent.add(col);
      specs.push({ nodeName, collider: { shape: { type: 'box', size }, ...C12_PHYSICS_SPEC.surface } });
    };

    const colliderThick = C12_PHYSICS_SPEC.paperColliderThicknessM;
    const fndD = C12_PHYSICS_SPEC.foundationDepthM;
    const flrD = C12_PHYSICS_SPEC.floorDepthM;
    const st = C12_PHYSICS_SPEC.stairs;
    let jointCount = 0;

    for (let i = 0; i < pieces.length; i++) {
      const p = pieces[i]!;
      const {
        position: [px, py, pz],
        yaw,
      } = poseToFloat(p.pose);

      if (p.kind === 'DoorLeaf') {
        const pairedDoorway = pieces.find((q) => q.kind === 'Doorway' && sameEdgePose(q.pose, p.pose));
        const opening = clampWallOpening(p.opening ?? pairedDoorway?.opening);
        if (opening.panelMode === 'open') continue;

        const leafW = Math.max(0.24, opening.widthM - 0.03);
        const leafH = Math.max(0.24, opening.heightM - 0.03);
        const nodeName = `PanelLeaf_${i}`;
        const group = new THREE.Group();
        group.name = nodeName;
        group.rotation.y = yaw;
        expectedVisualNodes.push(nodeName);

        const isSash = opening.panelMode === 'sash';
        const isOverhead = opening.panelMode === 'overhead';
        const isCasement = opening.panelMode === 'casement';
        if (isSash) {
          group.position.set(px, py + opening.sillM + 0.015 + leafH * 0.5, pz);
        } else if (isOverhead) {
          group.position.set(px, py + opening.sillM + opening.heightM - 0.015, pz);
        } else {
          const c = Math.cos(yaw);
          const s = Math.sin(yaw);
          const hx = isCasement ? opening.widthM * 0.5 - 0.015 : -opening.widthM * 0.5 + 0.015;
          group.position.set(px + hx * c, py + opening.sillM + 0.015, pz - hx * s);
        }

        const skin = pieceSkins?.DoorLeaf;
        const policy = p.collisionPolicy ?? 'stock-c12';
        if (skin && policy === 'derived-trimesh') {
          throw new HouseExportValidationError([
            `Piece "${p.id}" cannot use a trimesh collider on a dynamic DoorLeaf; choose stock-c12 or derived-convex-hull.`,
          ]);
        }
        if (skin) collisionPolicies.push({ pieceId: p.id, policy });
        const useDerivedCollider = Boolean(skin && policy === 'derived-convex-hull');
        if (skin) {
          const cloned = cloneSkinSubtree(skin, `${nodeName}_Mesh`);
          disposableGeos.push(...cloned.geometries);
          disposableMats.push(...cloned.materials);
          group.add(cloned.root);
        } else {
          const rawPanel = createJointLocalPanelGeo(opening, skinTheme);
          const panelGeo = cloneForCleanGltfExport(rawPanel);
          rawPanel.dispose();
          disposableGeos.push(panelGeo);
          const leafMesh = new THREE.Mesh(panelGeo, mats.DoorLeaf);
          leafMesh.name = `${nodeName}_Mesh`;
          group.add(leafMesh);
        }

        const sideSign = isCasement ? -1 : 1;
        const effLeafH = isSash ? leafH * 0.56 : leafH;
        const effColY = isSash ? -leafH * 0.22 : isOverhead ? -leafH * 0.5 : leafH * 0.5;
        if (!useDerivedCollider) {
          const colNode = new THREE.Object3D();
          colNode.name = `${nodeName}_Col`;
          if (isOverhead || isSash) {
            colNode.position.set(0, effColY, 0);
          } else {
            colNode.position.set(sideSign * leafW * 0.5, effColY, 0);
          }
          group.add(colNode);
          specs.push({
            nodeName: colNode.name,
            collider: {
              shape: { type: 'box', size: [leafW, effLeafH, colliderThick] },
              ...C12_PHYSICS_SPEC.surface,
            },
          });
        }
        root.add(group);

        const sashHeadroom = Math.max(0.08, STOREY_METRES - (opening.sillM + opening.heightM * 0.56) - 0.06);
        const maxTravel = isSash
          ? Number(Math.min(leafH * 0.44, sashHeadroom).toFixed(4))
          : Number((Math.PI * 0.48).toFixed(4));
        const jointKind = isSash ? ('prismatic' as const) : ('revolute' as const);
        const limits: [number, number] = isCasement ? [-maxTravel, 0] : [0, maxTravel];
        specs.push({
          nodeName,
          motion: {
            mass: Math.max(4, Number((leafW * leafH * 12).toFixed(2))),
            gravityFactor: isSash || isOverhead ? 0 : 1,
            centerOfMass: isSash
              ? [0, effColY, 0]
              : isOverhead
                ? [0, -leafH * 0.5, 0]
                : [sideSign * leafW * 0.5, leafH * 0.5, 0],
          },
          ...(useDerivedCollider
            ? {
                collider: {
                  meshNodeName: `${nodeName}_Mesh`,
                  convexHull: true,
                  ...C12_PHYSICS_SPEC.surface,
                },
              }
            : null),
          joint: {
            connectedNodeName: 'Structure_Static',
            kind: jointKind,
            axis: isOverhead ? [1, 0, 0] : [0, 1, 0],
            limits,
            drive: {
              mode: 'force',
              stiffness: isSash ? 220 : isOverhead ? 260 : 160,
              damping: isSash ? 24 : isOverhead ? 28 : 18,
              positionTarget: 0,
              velocityTarget: 0,
            },
          },
          extras: { role: opening.sillM > 0.25 ? 'window' : 'door' },
        });
        expectedBodies.push({ nodeName, isKinematic: false, colliderCount: 1 });
        expectedJoints.push({ nodeName, connectedNodeName: 'Structure_Static', kind: jointKind, limits });
        jointCount++;
        continue;
      }

      const meshName = `${p.kind}_${i}`;
      const customSkin = pieceSkins?.[p.kind];
      expectedVisualNodes.push(meshName);
      if (customSkin) {
        collisionPolicies.push({ pieceId: p.id, policy: p.collisionPolicy ?? 'stock-c12' });
        const cloned = cloneSkinSubtree(customSkin, meshName);
        disposableGeos.push(...cloned.geometries);
        disposableMats.push(...cloned.materials);
        cloned.root.position.set(px, py, pz);
        cloned.root.rotation.y = yaw;
        staticBody.add(cloned.root);
      } else {
        let geo = geos[p.kind];
        if (p.kind === 'Doorway' && p.opening) {
          const rawCutout = createParametricCutoutWallGeo(p.opening, skinTheme);
          geo = cloneForCleanGltfExport(rawCutout);
          rawCutout.dispose();
          disposableGeos.push(geo);
        } else if (
          (p.kind === 'Roof' || p.kind === 'RoofTriangle') &&
          p.roofStyle &&
          p.roofStyle !== 'flat'
        ) {
          const rawRoof = createRoofGeo(p.kind, p.roofStyle, skinTheme);
          geo = cloneForCleanGltfExport(rawRoof);
          rawRoof.dispose();
          disposableGeos.push(geo);
        }
        const mesh = new THREE.Mesh(geo, mats[p.kind]);
        mesh.name = meshName;
        mesh.position.set(px, py, pz);
        mesh.rotation.y = yaw;
        staticBody.add(mesh);
      }

      if (customSkin && p.collisionPolicy && p.collisionPolicy !== 'stock-c12') {
        specs.push({
          nodeName: meshName,
          collider: {
            meshNodeName: meshName,
            convexHull: p.collisionPolicy === 'derived-convex-hull',
            ...C12_PHYSICS_SPEC.surface,
          },
        });
        colIdx++;
      } else if (p.kind === 'FoundationSquare') {
        addBoxCollider(staticBody, [SIDE_METRES, fndD, SIDE_METRES], [px, py - fndD * 0.5, pz], yaw);
      } else if (p.kind === 'Floor') {
        addBoxCollider(staticBody, [SIDE_METRES, flrD, SIDE_METRES], [px, py - flrD * 0.5, pz], yaw);
      } else if (p.kind === 'Street') {
        addBoxCollider(staticBody, [SIDE_METRES, 0.08, SIDE_METRES], [px, py - 0.036, pz], yaw);
      } else if (p.kind === 'Roof') {
        if (p.roofStyle === 'shed') {
          const slopeLen = Math.hypot(SIDE_METRES, ROOF_RIDGE_M);
          const pitch = Math.atan2(ROOF_RIDGE_M, SIDE_METRES);
          addBoxCollider(
            staticBody,
            [SIDE_METRES, colliderThick, slopeLen],
            [px, py + ROOF_RIDGE_M * 0.5, pz],
            yaw,
            pitch,
          );
        } else if (p.roofStyle === 'gable') {
          const halfRun = SIDE_METRES * 0.5;
          const slopeLen = Math.hypot(halfRun, ROOF_RIDGE_M);
          const pitch = Math.atan2(ROOF_RIDGE_M, halfRun);
          const c = Math.cos(yaw);
          const s = Math.sin(yaw);
          const dz = halfRun * 0.5;
          addBoxCollider(
            staticBody,
            [SIDE_METRES, colliderThick, slopeLen],
            [px + dz * s, py + ROOF_RIDGE_M * 0.5, pz + dz * c],
            yaw,
            pitch,
          );
          addBoxCollider(
            staticBody,
            [SIDE_METRES, colliderThick, slopeLen],
            [px - dz * s, py + ROOF_RIDGE_M * 0.5, pz - dz * c],
            yaw,
            -pitch,
          );
        } else {
          addBoxCollider(staticBody, [SIDE_METRES, 0.11, SIDE_METRES], [px, py + 0.035, pz], yaw);
        }
      } else if (
        p.kind === 'FoundationTriangle' ||
        p.kind === 'FloorTriangle' ||
        p.kind === 'RoofTriangle'
      ) {
        specs.push({
          nodeName: meshName,
          collider: {
            meshNodeName: meshName,
            convexHull: p.kind !== 'RoofTriangle' || p.roofStyle !== 'gable',
            ...C12_PHYSICS_SPEC.surface,
          },
        });
        colIdx++;
      } else if (p.kind === 'Wall') {
        addBoxCollider(
          staticBody,
          [SIDE_METRES, STOREY_METRES, colliderThick],
          [px, py + STOREY_METRES * 0.5, pz],
          yaw,
        );
      } else if (p.kind === 'Doorway') {
        const { widthM, heightM, sillM } = clampWallOpening(p.opening);
        const sideW = Math.max(0.06, (SIDE_METRES - widthM) * 0.5);
        const lintelH = Math.max(0.06, STOREY_METRES - (sillM + heightM));
        const c = Math.cos(yaw);
        const s = Math.sin(yaw);
        const dx = widthM * 0.5 + sideW * 0.5;
        addBoxCollider(
          staticBody,
          [sideW, STOREY_METRES, colliderThick],
          [px - dx * c, py + STOREY_METRES * 0.5, pz + dx * s],
          yaw,
        );
        addBoxCollider(
          staticBody,
          [sideW, STOREY_METRES, colliderThick],
          [px + dx * c, py + STOREY_METRES * 0.5, pz - dx * s],
          yaw,
        );
        addBoxCollider(
          staticBody,
          [widthM, lintelH, colliderThick],
          [px, py + sillM + heightM + lintelH * 0.5, pz],
          yaw,
        );
        if (sillM > 0.02) {
          addBoxCollider(staticBody, [widthM, sillM, colliderThick], [px, py + sillM * 0.5, pz], yaw);
        }
      } else if (p.kind === 'Stairs') {
        const c = Math.cos(yaw);
        const s = Math.sin(yaw);
        addBoxCollider(
          staticBody,
          [st.widthM, st.rampThicknessM, st.rampLengthM],
          [px + st.offsetXM * c, py + st.rampCenterYM, pz - st.offsetXM * s],
          yaw,
          st.rampSlopeRad,
        );
        addBoxCollider(
          staticBody,
          [st.landingWidthM, flrD, SIDE_METRES],
          [px + st.landingOffsetXM * c, py - flrD * 0.5, pz - st.landingOffsetXM * s],
          yaw,
        );
      }
    }

    const plannedInteriors = planC12Interiors(pieces, interiorStyle, skinTheme);
    if (plannedInteriors.length > 0) {
      const moduleGeoCache = new Map<InteriorModuleKind, THREE.BufferGeometry>();
      const getStaticModuleGeo = (mk: InteriorModuleKind) => {
        let g = moduleGeoCache.get(mk);
        if (!g) {
          const raw = buildInteriorModuleStaticGeo(mk, skinTheme);
          g = cloneForCleanGltfExport(raw);
          raw.dispose();
          moduleGeoCache.set(mk, g);
          disposableGeos.push(g);
        }
        return g;
      };

      for (let idx = 0; idx < plannedInteriors.length; idx++) {
        const cell = plannedInteriors[idx]!;
        const [cx, cy, cz] = cell.position;
        const c = Math.cos(cell.yaw);
        const s = Math.sin(cell.yaw);

        const furnName = `Interior_${idx}`;
        const furnMesh = new THREE.Mesh(getStaticModuleGeo(cell.moduleKind), mats.Interior);
        furnMesh.name = furnName;
        furnMesh.position.set(cx, cy, cz);
        furnMesh.rotation.y = cell.yaw;
        staticBody.add(furnMesh);
        expectedVisualNodes.push(furnName);

        for (const sc of cell.staticColliders) {
          const [lx, ly, lz] = sc.localPos;
          const wx = cx + lx * c + lz * s;
          const wy = cy + ly;
          const wz = cz - lx * s + lz * c;
          addBoxCollider(staticBody, sc.size, [wx, wy, wz], cell.yaw);
        }

        for (const dyn of cell.dynamicChildren) {
          const [lx, ly, lz] = dyn.localPos;
          const wx = cx + lx * c + lz * s;
          const wy = cy + ly;
          const wz = cz - lx * s + lz * c;

          const dynName = `Interior_${idx}_${dyn.suffix}`;
          const dynGroup = new THREE.Group();
          dynGroup.name = dynName;
          dynGroup.position.set(wx, wy, wz);
          dynGroup.rotation.y = cell.yaw;
          expectedVisualNodes.push(dynName);

          const rawDynGeo = buildInteriorDynamicChildGeo(dyn.kind, dyn.size, skinTheme);
          const dynGeo = cloneForCleanGltfExport(rawDynGeo);
          rawDynGeo.dispose();
          disposableGeos.push(dynGeo);

          const dynMesh = new THREE.Mesh(dynGeo, mats.Interior);
          dynMesh.name = `${dynName}_Mesh`;
          dynGroup.add(dynMesh);
          root.add(dynGroup);

          if (dyn.kind === 'cabinetDoor' && dyn.revoluteLimits) {
            const [dw, dh, dd] = dyn.size;
            const colNode = new THREE.Object3D();
            colNode.name = `${dynName}_Col`;
            colNode.position.set(dw * 0.5, dh * 0.5, 0);
            dynGroup.add(colNode);
            specs.push({
              nodeName: colNode.name,
              collider: { shape: { type: 'box', size: [dw, dh, dd] }, ...C12_PHYSICS_SPEC.surface },
            });
            specs.push({
              nodeName: dynName,
              motion: {
                mass: dyn.mass,
                centerOfMass: [dw * 0.5, dh * 0.5, 0],
              },
              joint: {
                connectedNodeName: 'Structure_Static',
                kind: 'revolute',
                axis: [0, 1, 0],
                limits: dyn.revoluteLimits,
                drive: {
                  mode: 'force',
                  stiffness: 120,
                  damping: 14,
                  positionTarget: 0,
                  velocityTarget: 0,
                },
              },
              extras: { role: 'cabinet' },
            });
            expectedBodies.push({ nodeName: dynName, isKinematic: false, colliderCount: 1 });
            expectedJoints.push({
              nodeName: dynName,
              connectedNodeName: 'Structure_Static',
              kind: 'revolute',
              limits: dyn.revoluteLimits,
            });
            jointCount++;
          } else {
            specs.push({
              nodeName: dynName,
              motion: {
                mass: dyn.mass,
                centerOfMass: [0, 0, 0],
              },
              collider: {
                shape: { type: 'box', size: dyn.size },
                ...C12_PHYSICS_SPEC.surface,
              },
              extras: { role: 'crate' },
            });
            expectedBodies.push({ nodeName: dynName, isKinematic: false, colliderCount: 1 });
          }
        }
      }
    }

    if (placedProps.length > 0) {
      const specUsedNodes = new Set<string>(specs.map((sp) => sp.nodeName));
      const scaleMatScratch = new THREE.Matrix4();

      for (let pIdx = 0; pIdx < placedProps.length; pIdx++) {
        const prop = placedProps[pIdx]!;
        const propBundle = resolvedPropBundlesByFile.get(prop.file);
        if (!propBundle) {
          throw new HouseExportValidationError([`Missing resolved KHR bundle for placed prop "${prop.file}".`]);
        }
        propBundle.scene.updateMatrixWorld(true);

        const meta = getGlbCatalogItem(prop.file);
        let minYM = meta?.minYM;
        if (minYM === undefined) {
          const rawBox = new THREE.Box3().setFromObject(propBundle.scene);
          minYM = rawBox.isEmpty() ? 0 : rawBox.min.y;
        }
        const propScale =
          prop.scale !== undefined && Number.isFinite(prop.scale) && prop.scale > 0.05 ? prop.scale : 1;
        const yShift = -minYM * propScale + 0.002;
        const propQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), prop.yawRad);
        const propWorldOrigin = new THREE.Vector3(
          prop.position[0],
          prop.position[1] + yShift,
          prop.position[2],
        );

        const invPropScene = propBundle.scene.matrixWorld.clone().invert();
        const bodyByObj = new Map<THREE.Object3D, KhrBodySpec>(
          propBundle.bodies.map((b) => [b.object, b]),
        );

        const nearestBodyFor = (obj: THREE.Object3D): KhrBodySpec | null => {
          let cur: THREE.Object3D | null = obj;
          while (cur) {
            const hit = bodyByObj.get(cur);
            if (hit) return hit;
            if (cur === propBundle.scene) break;
            cur = cur.parent;
          }
          return null;
        };

        const propStaticWrap = new THREE.Group();
        propStaticWrap.name = `Prop_${pIdx}_Static`;
        propStaticWrap.position.copy(propWorldOrigin);
        propStaticWrap.quaternion.copy(propQuat);

        scaleMatScratch.makeScale(propScale, propScale, propScale);
        const sourceMeshNameMap = new Map<string, THREE.Mesh>();
        let sMeshSeq = 0;

        propBundle.scene.traverse((obj) => {
          if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
          const owner = nearestBodyFor(obj);
          if (owner && !owner.isKinematic) return;

          const relMat = new THREE.Matrix4()
            .copy(scaleMatScratch)
            .multiply(invPropScene)
            .multiply(obj.matrixWorld);
          const baked = cloneGeometryWithMatrix(obj.geometry, relMat);
          const cleanGeo = cloneForCleanGltfExport(baked);
          baked.dispose();
          disposableGeos.push(cleanGeo);

          const clonedMat = Array.isArray(obj.material)
            ? obj.material.map((m) => m.clone())
            : obj.material.clone();
          disposableMats.push(...(Array.isArray(clonedMat) ? clonedMat : [clonedMat]));

          const sMesh = new THREE.Mesh(cleanGeo, clonedMat);
          sMesh.name = `Prop_${pIdx}_SMesh_${sMeshSeq++}`;
          propStaticWrap.add(sMesh);
          if (obj.name && !sourceMeshNameMap.has(obj.name)) {
            sourceMeshNameMap.set(obj.name, sMesh);
          }
        });

        if (propStaticWrap.children.length > 0) {
          staticBody.add(propStaticWrap);
          expectedVisualNodes.push(propStaticWrap.name);
        }

        let propStaticCols = 0;
        const colliderCarrier = propStaticWrap.children.length > 0 ? propStaticWrap : staticBody;

        for (const kb of propBundle.bodies) {
          if (!kb.isKinematic) continue;
          const relBody = new THREE.Matrix4().multiplyMatrices(invPropScene, kb.object.matrixWorld);

          for (const col of kb.colliders) {
            if (col.shape.type !== 'convexHull' && col.shape.type !== 'trimesh') {
              const colLocal = new THREE.Matrix4().compose(
                new THREE.Vector3(...col.localPosition),
                new THREE.Quaternion(...col.localQuaternion),
                new THREE.Vector3(1, 1, 1),
              );
              const fullLocal = new THREE.Matrix4().multiplyMatrices(relBody, colLocal);
              const cPos = new THREE.Vector3();
              const cQuat = new THREE.Quaternion();
              const cScale = new THREE.Vector3();
              fullLocal.decompose(cPos, cQuat, cScale);
              cPos.multiplyScalar(propScale);
              const uniformS = propScale * ((Math.abs(cScale.x) + Math.abs(cScale.y) + Math.abs(cScale.z)) / 3);

              if (colliderCarrier === staticBody) {
                cPos.applyQuaternion(propQuat).add(propWorldOrigin);
                cQuat.premultiply(propQuat);
              }

              const colNode = new THREE.Object3D();
              colNode.name = `Col_${colIdx++}`;
              colNode.position.copy(cPos);
              colNode.quaternion.copy(cQuat);
              colliderCarrier.add(colNode);
              specUsedNodes.add(colNode.name);
              specs.push({
                nodeName: colNode.name,
                collider: {
                  shape: scaleImplicitShape(col.shape, uniformS),
                  ...C12_PHYSICS_SPEC.surface,
                },
              });
              propStaticCols++;
            } else {
              const matchedMesh =
                sourceMeshNameMap.get(col.shape.meshNodeName) ??
                (kb.object instanceof THREE.Mesh ? sourceMeshNameMap.get(kb.object.name) : undefined);
              if (matchedMesh && !specUsedNodes.has(matchedMesh.name)) {
                specUsedNodes.add(matchedMesh.name);
                specs.push({
                  nodeName: matchedMesh.name,
                  collider: {
                    meshNodeName: matchedMesh.name,
                    convexHull: col.shape.type === 'convexHull',
                    ...C12_PHYSICS_SPEC.surface,
                  },
                });
                colIdx++;
                propStaticCols++;
              }
            }
          }
        }

        if (propStaticCols === 0 && propStaticWrap.children.length > 0) {
          const localBox = new THREE.Box3();
          for (const ch of propStaticWrap.children) {
            if (ch instanceof THREE.Mesh) {
              ch.geometry.computeBoundingBox();
              if (ch.geometry.boundingBox) localBox.union(ch.geometry.boundingBox);
            }
          }
          if (!localBox.isEmpty()) {
            const sz = new THREE.Vector3();
            const ctr = new THREE.Vector3();
            localBox.getSize(sz);
            localBox.getCenter(ctr);
            const colNode = new THREE.Object3D();
            colNode.name = `Col_${colIdx++}`;
            colNode.position.copy(ctr);
            propStaticWrap.add(colNode);
            specUsedNodes.add(colNode.name);
            specs.push({
              nodeName: colNode.name,
              collider: {
                shape: {
                  type: 'box',
                  size: [
                    Math.max(0.02, Number(sz.x.toFixed(4))),
                    Math.max(0.02, Number(sz.y.toFixed(4))),
                    Math.max(0.02, Number(sz.z.toFixed(4))),
                  ],
                },
                ...C12_PHYSICS_SPEC.surface,
              },
            });
          }
        }

        const dynEntries = new Map<
          string,
          {
            body: KhrBodySpec;
            group: THREE.Group;
            worldMat: THREE.Matrix4;
            meshNames: string[];
            effectiveScale: number;
          }
        >();

        let dSeq = 0;
        for (const db of propBundle.bodies) {
          if (db.isKinematic || db.colliders.length === 0) continue;

          const relSceneMat = new THREE.Matrix4().multiplyMatrices(invPropScene, db.object.matrixWorld);
          const bPos = new THREE.Vector3();
          const bQuat = new THREE.Quaternion();
          const bScale = new THREE.Vector3();
          relSceneMat.decompose(bPos, bQuat, bScale);
          const effScale = propScale * ((Math.abs(bScale.x) + Math.abs(bScale.y) + Math.abs(bScale.z)) / 3);

          const wPos = bPos.clone().multiplyScalar(propScale).applyQuaternion(propQuat).add(propWorldOrigin);
          const wQuat = propQuat.clone().multiply(bQuat);
          const worldMat = new THREE.Matrix4().compose(wPos, wQuat, new THREE.Vector3(1, 1, 1));

          const dynGroup = new THREE.Group();
          dynGroup.name = `Prop_${pIdx}_Dyn_${dSeq++}`;
          const invDbWorld = db.object.matrixWorld.clone().invert();
          const subScaleMat = new THREE.Matrix4().makeScale(effScale, effScale, effScale);
          const meshNames: string[] = [];
          let mSeq = 0;

          db.object.traverse((sub) => {
            if (!(sub instanceof THREE.Mesh) || !sub.geometry) return;
            if (nearestBodyFor(sub) !== db) return;
            const subRel = new THREE.Matrix4()
              .copy(subScaleMat)
              .multiply(invDbWorld)
              .multiply(sub.matrixWorld);
            const baked = cloneGeometryWithMatrix(sub.geometry, subRel);
            const cleanGeo = cloneForCleanGltfExport(baked);
            baked.dispose();
            disposableGeos.push(cleanGeo);

            const clonedMat = Array.isArray(sub.material)
              ? sub.material.map((m) => m.clone())
              : sub.material.clone();
            disposableMats.push(...(Array.isArray(clonedMat) ? clonedMat : [clonedMat]));

            const dMesh = new THREE.Mesh(cleanGeo, clonedMat);
            dMesh.name = `${dynGroup.name}_Mesh_${mSeq++}`;
            dynGroup.add(dMesh);
            meshNames.push(dMesh.name);
          });

          if (meshNames.length === 0) continue;
          dynEntries.set(db.nodeName, {
            body: db,
            group: dynGroup,
            worldMat,
            meshNames,
            effectiveScale: effScale,
          });
        }

        const dynParentOf = new Map<string, string>();
        for (const [origName, entry] of dynEntries) {
          const targetOrig = entry.body.joint?.connectedNodeName;
          if (targetOrig && targetOrig !== origName && dynEntries.has(targetOrig)) {
            let cur: string | undefined = targetOrig;
            let cycle = false;
            while (cur) {
              if (cur === origName) {
                cycle = true;
                break;
              }
              cur = dynParentOf.get(cur);
            }
            if (!cycle) dynParentOf.set(origName, targetOrig);
          }
        }

        for (const [origName, entry] of dynEntries) {
          const { body: db, group: dynGroup, meshNames, effectiveScale } = entry;
          const parentOrig = dynParentOf.get(origName);
          const parentEntry = parentOrig ? dynEntries.get(parentOrig) : undefined;

          if (parentEntry) {
            const relInParent = parentEntry.worldMat.clone().invert().multiply(entry.worldMat);
            const lPos = new THREE.Vector3();
            const lQuat = new THREE.Quaternion();
            const lScale = new THREE.Vector3();
            relInParent.decompose(lPos, lQuat, lScale);
            dynGroup.position.copy(lPos);
            dynGroup.quaternion.copy(lQuat);
            parentEntry.group.add(dynGroup);
          } else {
            const wPos = new THREE.Vector3();
            const wQuat = new THREE.Quaternion();
            const wScale = new THREE.Vector3();
            entry.worldMat.decompose(wPos, wQuat, wScale);
            dynGroup.position.copy(wPos);
            dynGroup.quaternion.copy(wQuat);
            root.add(dynGroup);
          }

          expectedVisualNodes.push(dynGroup.name);

          let dynColCount = 0;
          let singleMeshHullName: string | null = null;
          if (
            db.colliders.length === 1 &&
            (db.colliders[0]!.shape.type === 'convexHull' || db.colliders[0]!.shape.type === 'trimesh')
          ) {
            singleMeshHullName = meshNames[0]!;
            dynColCount = 1;
          } else {
            let hullMeshCursor = 0;
            for (const col of db.colliders) {
              if (col.shape.type !== 'convexHull' && col.shape.type !== 'trimesh') {
                const cNode = new THREE.Object3D();
                cNode.name = `${dynGroup.name}_Col_${dynColCount++}`;
                cNode.position.set(
                  Number((col.localPosition[0] * effectiveScale).toFixed(4)),
                  Number((col.localPosition[1] * effectiveScale).toFixed(4)),
                  Number((col.localPosition[2] * effectiveScale).toFixed(4)),
                );
                cNode.quaternion.set(...col.localQuaternion);
                dynGroup.add(cNode);
                specs.push({
                  nodeName: cNode.name,
                  collider: {
                    shape: scaleImplicitShape(col.shape, effectiveScale),
                    ...C12_PHYSICS_SPEC.surface,
                  },
                });
              } else if (hullMeshCursor < meshNames.length) {
                const targetMesh = meshNames[hullMeshCursor++]!;
                specs.push({
                  nodeName: targetMesh,
                  collider: {
                    meshNodeName: targetMesh,
                    convexHull: true,
                    ...C12_PHYSICS_SPEC.surface,
                  },
                });
                dynColCount++;
              }
            }
          }

          if (dynColCount === 0) {
            singleMeshHullName = meshNames[0]!;
            dynColCount = 1;
          }

          const dynSpec: KhrExportNodeSpec = {
            nodeName: dynGroup.name,
            motion: {
              mass: Math.max(0.05, Number((db.mass * Math.pow(effectiveScale, 3)).toFixed(3))),
              centerOfMass: [
                Number((db.centerOfMass[0] * effectiveScale).toFixed(4)),
                Number((db.centerOfMass[1] * effectiveScale).toFixed(4)),
                Number((db.centerOfMass[2] * effectiveScale).toFixed(4)),
              ],
              ...(db.gravityFactor !== undefined ? { gravityFactor: db.gravityFactor } : null),
            },
            ...(singleMeshHullName
              ? {
                  collider: {
                    meshNodeName: singleMeshHullName,
                    convexHull: true,
                    ...C12_PHYSICS_SPEC.surface,
                  },
                }
              : null),
            ...(db.role ? { extras: { role: db.role } } : null),
          };

          if (db.joint) {
            const connectedNodeName = parentEntry ? parentEntry.group.name : 'Structure_Static';
            const ax = new THREE.Vector3(...db.joint.axis);
            if (ax.lengthSq() < 1e-8) ax.set(0, 1, 0);
            ax.normalize();

            let limits: [number, number] | null = null;
            if (db.joint.kind !== 'fixed' && db.joint.limits) {
              const scaleLim = db.joint.kind === 'prismatic' ? effectiveScale : 1;
              const l0 = Number((Math.min(db.joint.limits[0], db.joint.limits[1]) * scaleLim).toFixed(5));
              const l1 = Number((Math.max(db.joint.limits[0], db.joint.limits[1]) * scaleLim).toFixed(5));
              limits = [l0, l1];
            }

            let sanitizedDrive = null;
            if (db.joint.kind !== 'fixed' && db.joint.drive) {
              const d = db.joint.drive;
              let posTarget = d.positionTarget;
              if (posTarget !== undefined && limits) {
                posTarget = Math.min(limits[1], Math.max(limits[0], posTarget));
              }
              sanitizedDrive = {
                ...d,
                ...(posTarget !== undefined ? { positionTarget: posTarget } : null),
                ...(d.stiffness !== undefined ? { stiffness: Math.max(0, d.stiffness) } : null),
                ...(d.damping !== undefined ? { damping: Math.max(0, d.damping) } : null),
                ...(d.maxForce !== undefined ? { maxForce: Math.max(0, d.maxForce) } : null),
              };
            }

            dynSpec.joint = {
              connectedNodeName,
              kind: db.joint.kind,
              axis: [Number(ax.x.toFixed(5)), Number(ax.y.toFixed(5)), Number(ax.z.toFixed(5))],
              limits,
              enableCollision: db.joint.enableCollision,
              drive: sanitizedDrive,
            };

            expectedJoints.push({
              nodeName: dynGroup.name,
              connectedNodeName,
              kind: db.joint.kind,
              limits,
            });
            jointCount++;
          }

          specs.push(dynSpec);
          expectedBodies.push({
            nodeName: dynGroup.name,
            isKinematic: false,
            colliderCount: dynColCount,
          });
        }
      }
    }

    if (colIdx === 0) {
      throw new HouseExportValidationError([
        'House requires at least one real static collider; no fallback floor was created.',
      ]);
    }
    expectedBodies.unshift({ nodeName: 'Structure_Static', isKinematic: true, colliderCount: colIdx });

    enforceFlatOpaqueMaterials(root);
    root.updateMatrixWorld(true);
    assertSceneIdentityWorldScale(root);

    return {
      root,
      specs,
      expectedVisualNodes,
      expectedBodies,
      expectedJoints,
      collisionPolicies,
      jointCount,
      disposableGeos,
      disposableMats,
    };
  } catch (error) {
    for (const geometry of new Set(disposableGeos)) geometry.dispose();
    for (const material of new Set(disposableMats)) material.dispose();
    throw error;
  }
}

/**
 * Synchronously compiles a C12 preset slug (e.g. `'bay-cottage'`, `'cabin-cruiser'`, `'diner-loft'`,
 * `'hex-lodge'`, `'catamaran-houseboat'`, `'starter-pad'`), a `HouseRecipeJSON` payload, or an array
 * of `HousePiece[]` directly into a mountable `[1, 1, 1]` SI `@khr3/core` `KhrAssetBundle` with
 * `flatShading: true` on opaque materials, static structure colliders, and articulated door/window joints.
 */
export function compileBuildingBundle(
  source: string | HouseRecipeJSON | readonly HousePiece[] = 'bay-cottage',
  options?: CompileBuildingOptions,
): KhrAssetBundle {
  let recipeName = options?.name ?? 'C12House';
  let pieces: readonly HousePiece[];
  let skinTheme: C12SkinThemeId = options?.skinTheme ?? 'rambler';
  let interiorStyle: InteriorStyleId | undefined = options?.interiorStyle;
  let props: readonly PlacedGlbProp[] | undefined = options?.props;

  if (typeof source === 'string') {
    const preset =
      HOUSE_PRESET_RECIPES.find((p) => p.id === source || p.name === source) ??
      HOUSE_PRESET_RECIPES.find((p) => p.id === 'bay-cottage') ??
      HOUSE_PRESET_RECIPES[0]!;
    recipeName = options?.name ?? preset.name;
    pieces = preset.build();
    skinTheme = options?.skinTheme ?? preset.recommendedSkin;
    interiorStyle = options?.interiorStyle ?? preset.recommendedInterior;
  } else if (Array.isArray(source)) {
    pieces = source;
  } else {
    const parsed = deserializeHouseRecipe(source as HouseRecipeJSON);
    recipeName = options?.name ?? parsed.name;
    pieces = parsed.pieces;
    props = options?.props ?? parsed.props;
  }

  const ownedPropBundles: KhrAssetBundle[] = [];
  const propMap = new Map<string, KhrAssetBundle>();
  try {
    for (const p of props ?? []) {
      if (propMap.has(p.file)) continue;
      const provided = options?.propBundles?.[p.file];
      if (provided) {
        propMap.set(p.file, provided);
      } else {
        const synthesized = synthesizeCatalogPropBundle(p.file, skinTheme);
        ownedPropBundles.push(synthesized);
        propMap.set(p.file, synthesized);
      }
    }

    const built = buildC12HouseSceneGraph(
      recipeName,
      pieces,
      options?.pieceSkins,
      skinTheme,
      interiorStyle,
      props,
      propMap,
    );
    const bundle = compileKhrSceneSpecsToBundle(built.root, built.specs);
    validateLoadedHouseBundle(bundle, {
      visualNodes: built.expectedVisualNodes,
      bodies: built.expectedBodies,
      joints: built.expectedJoints,
      minimumStaticColliders: 1,
    });
    return bundle;
  } finally {
    for (const b of ownedPropBundles) disposeKhrBundle(b);
  }
}

export async function exportC12HouseGlb(
  recipeName: string,
  pieces: readonly HousePiece[],
  pieceSkins?: Partial<Record<PieceKind, THREE.Group>>,
  options?: ExportC12Options,
): Promise<{ buffer: ArrayBuffer; bundle: KhrAssetBundle; summary: GlbExportSummary }> {
  ensureHeadlessFileReader();
  const skinTheme: C12SkinThemeId = options?.skinTheme ?? 'rambler';
  const ownedPropBundles: KhrAssetBundle[] = [];
  const propMap = new Map<string, KhrAssetBundle>();
  let built: BuiltC12HouseGraph | null = null;

  try {
    for (const p of options?.props ?? []) {
      if (propMap.has(p.file)) continue;
      const preloaded = options?.propBundles?.[p.file];
      if (preloaded) {
        propMap.set(p.file, preloaded);
      } else if (options?.propLoader) {
        const loaded = await options.propLoader(p.file);
        ownedPropBundles.push(loaded);
        propMap.set(p.file, loaded);
      } else {
        const synthesized = synthesizeCatalogPropBundle(p.file, skinTheme);
        ownedPropBundles.push(synthesized);
        propMap.set(p.file, synthesized);
      }
    }

    built = buildC12HouseSceneGraph(
      recipeName,
      pieces,
      pieceSkins,
      skinTheme,
      options?.interiorStyle,
      options?.props,
      propMap,
    );

    const buffer = await exportKhrGlb(built.root, built.specs);
    const bundle = await loadKhrGlb(new Uint8Array(buffer));
    enforceFlatOpaqueMaterials(bundle.scene);
    try {
      validateLoadedHouseBundle(bundle, {
        visualNodes: built.expectedVisualNodes,
        bodies: built.expectedBodies,
        joints: built.expectedJoints,
        minimumStaticColliders: 1,
      });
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
        jointCount: built.jointCount,
        colliderCount: bundle.bodies.reduce((sum, body) => sum + body.colliders.length, 0),
        collisionPolicies: built.collisionPolicies,
        manifestJson,
      },
    };
  } finally {
    for (const b of ownedPropBundles) disposeKhrBundle(b);
    if (built) {
      for (const geometry of new Set(built.disposableGeos)) geometry.dispose();
      for (const material of new Set(built.disposableMats)) material.dispose();
    }
  }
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
  let pendingBundle: KhrAssetBundle | null = null;

  try {
    const view = new DataView(buffer);
    if (buffer.byteLength >= 20 && view.getUint32(0, true) === 0x46546c67) {
      pendingBundle = await loadKhrGlb(new Uint8Array(buffer));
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
          mass: body.mass,
          colliderKind,
          jointKind: body.joint ? body.joint.kind : 'none',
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
    if (error instanceof HouseExportValidationError) throw error;
  }

  const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
  const loader = new GLTFLoader();
  const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
    loader.parse(buffer.slice(0), '', (res) => resolve(res), (err) => reject(err));
  });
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
        return new THREE.MeshStandardMaterial({
          name: m.name,
          color: m.color.clone(),
          map: m.map,
          vertexColors: m.vertexColors,
          transparent: m.transparent,
          opacity: m.opacity,
          roughness: 0.78,
          metalness: 0.08,
          side: m.side,
          flatShading: !m.transparent,
        });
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
  const scaleFactor = spec.targetModules > 0 ? (spec.targetModules * SIDE_METRES) / horizSpan : 1.0;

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
): Promise<{ buffer: ArrayBuffer; bundle: KhrAssetBundle; summary: GlbExportSummary }> {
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

    const dynamicMeshes = new Map<string, THREE.Mesh>();
    for (const child of normalizedScene.children) {
      if (!(child instanceof THREE.Mesh)) continue;
      const tag = nodeTags[child.name];
      const isDynamic = Boolean(tag?.enabled && tag.bodyMode === 'dynamic');
      if (!isDynamic) {
        const clonedMesh = child.clone();
        clonedMesh.geometry = cloneForCleanGltfExport(child.geometry);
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

      const clonedMesh = child.clone();
      clonedMesh.geometry = cloneForCleanGltfExport(child.geometry);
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
          ...(implicit ? { centerOfMass: implicit.offset } : null),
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
    const bundle = await loadKhrGlb(new Uint8Array(buffer));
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
