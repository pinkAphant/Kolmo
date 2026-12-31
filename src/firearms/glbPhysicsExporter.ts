import * as THREE from "three";
import { type KhrExportNodeSpec, type KhrImplicitShape } from "@khr3/core";
import { validateGlbBinary } from "@khr3/core/glb";
export { validateGlbBinary, type GlbValidationOptions } from "@khr3/core/glb";
import { exportKhrGlb } from "@khr3/core";
import { exportSceneToRawGlb } from "@khr3/core/bundle";
import { ensureHeadlessFileReader } from "@khr3/core/headless";
import { cloneGeometryWithMatrix } from "@khr3/cad/fabrication";
import { patchLegacyGlbJsonChunk as patchGlbJsonChunk, type GltfNodeJson, type GltfRootJson } from "@khr3/core/glb";
import { sanitizeGeometryForFlatGlbExport, sanitizeMaterialsForGlbExport } from "@khr3/cad/finish";
export {
  patchGlbJsonChunk,
  sanitizeMaterialsForGlbExport as sanitizeShaderMaterials,
  type GltfNodeJson,
  type GltfRootJson,
};
import type {
  AmmoCrafterSpec,
  CustomCadPartSpec,
  ExportForwardAxis,
  GlbValidationReport,
  IkAnchorId,
  ModularLoadout,
  MovablePartId,
  PartOffsetsMap,
  PhysicsTuning,
  WeaponArchetypeId,
  WeaponJointSpec,
} from "./physicsSchema.ts";
import { validateWeaponSiBounds } from "./assemblyVerifier.ts";
import {
  createAmmoBillboardResources,
  createArmoryMaterials,
  enforceFlatShadingOnOpaqueMaterials,
} from "./materials.ts";
import { buildAmmoLodChain, buildCustomCadPartGroup, buildWeaponRig } from "./proceduralGeometry.ts";
import {
  DEFAULT_LOADOUT,
  DEFAULT_TUNING,
  getAllArchetypeJoints,
  RECEIVER_COLLIDER_SPECS,
  WEAPON_ARCHETYPES,
} from "./weaponSpecs.ts";

function sanitizeExportSceneGeometries(root: THREE.Object3D): THREE.BufferGeometry[] {
  const tempGeos: THREE.BufferGeometry[] = [];
  const cache = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
    let clean = cache.get(obj.geometry);
    if (!clean) {
      clean = sanitizeGeometryForFlatGlbExport(obj.geometry);
      cache.set(obj.geometry, clean);
      tempGeos.push(clean);
    }
    obj.geometry = clean;
  });
  return tempGeos;
}

function axisVectorFromIndex(axisIdx: 0 | 1 | 2): [number, number, number] {
  if (axisIdx === 0) return [1, 0, 0];
  if (axisIdx === 1) return [0, 1, 0];
  return [0, 0, 1];
}

function implicitShapeFromJointSpec(spec: WeaponJointSpec): KhrImplicitShape {
  const [sx, sy, sz] = spec.colliderExtents;
  if (spec.colliderShape === "cylinder") {
    const r = Number(Math.max(0.002, sx).toFixed(4));
    const h = Number(Math.max(0.004, sy).toFixed(4));
    return { type: "cylinder", height: h, radiusTop: r, radiusBottom: r };
  }
  if (spec.colliderShape === "capsule") {
    const r = Number(Math.max(0.002, sx).toFixed(4));
    const h = Number(Math.max(0.004, sy).toFixed(4));
    return { type: "capsule", height: h, radiusTop: r, radiusBottom: r };
  }
  return {
    type: "box",
    size: [
      Number(Math.max(0.002, sx).toFixed(4)),
      Number(Math.max(0.002, sy).toFixed(4)),
      Number(Math.max(0.002, sz).toFixed(4)),
    ],
  };
}

function collectSceneGeometries(root: THREE.Object3D): Set<THREE.BufferGeometry> {
  const geos = new Set<THREE.BufferGeometry>();
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.geometry instanceof THREE.BufferGeometry) {
      geos.add(obj.geometry);
    }
  });
  return geos;
}

export interface ExportWeaponPhysicsGlbResult {
  buffer: ArrayBuffer;
  validation: GlbValidationReport;
  jointCount: number;
}

/**
 * Headless Khronos `KHR_physics_rigid_bodies` + `KHR_implicit_shapes` binary `.glb` weapon exporter.
 * Delegates KHR serialization directly to `@khr3/core`'s `exportKhrGlb`, preserving dynamic `Receiver`
 * mass + collider offset, rotating `+Z` cylinder/capsule colliders `+90°` around X so Rapier WASM
 * computes exact principal inertia natively, and disposing every original + temporary geometry once.
 */
export async function exportWeaponPhysicsGlb(
  archetypeId: WeaponArchetypeId = "pistol",
  loadoutOverrides?: Partial<ModularLoadout>,
  tuning: PhysicsTuning = DEFAULT_TUNING,
  ikOffsets?: Partial<Record<IkAnchorId, [number, number, number]>>,
  partOffsets?: PartOffsetsMap,
  customCadPart?: CustomCadPartSpec | null,
  forwardAxis: ExportForwardAxis = "+Z",
  partScales?: PartOffsetsMap,
): Promise<ExportWeaponPhysicsGlbResult> {
  ensureHeadlessFileReader();

  const loadout: ModularLoadout = {
    ...DEFAULT_LOADOUT,
    ...loadoutOverrides,
  };

  const mats = createArmoryMaterials(loadout.finish ?? "parkerized", { useTrimTextures: false });
  const rig = buildWeaponRig(archetypeId, loadout, mats, customCadPart);
  const cfg = WEAPON_ARCHETYPES[archetypeId];
  const allJoints = getAllArchetypeJoints(archetypeId, loadout);
  const recSpec = RECEIVER_COLLIDER_SPECS[archetypeId];

  // Track every original rig geometry before scaling/sanitization so none can leak or double-dispose
  const allGeosToDispose = collectSceneGeometries(rig.root);
  const tempChildNodes: Array<{ parent: THREE.Object3D; child: THREE.Object3D }> = [];
  let tempLensMats: THREE.Material[] = [];

  const isStandaloneCustom = customCadPart?.mode === "standalone";
  const coordinateConvention =
    forwardAxis === "-Z"
      ? "-Z_forward_+Y_up_+X_right_SI_meters"
      : "+Z_forward_+Y_up_+X_right_SI_meters";

  let exportedJointCount = 0;
  let siBounds: ReturnType<typeof validateWeaponSiBounds> | null = null;
  let rawGlb: ArrayBuffer;

  try {
    // Bake user Part Shift offsets cleanly into node translations before export
    if (partOffsets) {
      (Object.keys(partOffsets) as MovablePartId[]).forEach((partId) => {
        const off = partOffsets[partId];
        const node = rig.movableParts[partId];
        const base = rig.basePositions[partId];
        if (off && node && base) {
          node.position.set(base.x + off[0], base.y + off[1], base.z + off[2]);
        }
      });
    }

    // Bake user Part Resize scales via cloneGeometryWithMatrix so negative reflections preserve outward winding
    if (partScales) {
      (Object.keys(partScales) as MovablePartId[]).forEach((partId) => {
        const sc = partScales[partId];
        const node = rig.movableParts[partId];
        if (!sc || !node) return;
        if (Math.abs(sc[0] - 1) < 1e-6 && Math.abs(sc[1] - 1) < 1e-6 && Math.abs(sc[2] - 1) < 1e-6) {
          return;
        }
        const scaleMat = new THREE.Matrix4().makeScale(sc[0], sc[1], sc[2]);
        node.traverse((child) => {
          if (child !== node) {
            child.position.set(child.position.x * sc[0], child.position.y * sc[1], child.position.z * sc[2]);
          }
          if (child instanceof THREE.Mesh && child.geometry) {
            const scaled = cloneGeometryWithMatrix(child.geometry, scaleMat);
            child.geometry = scaled;
            allGeosToDispose.add(scaled);
          }
        });
        node.scale.set(1, 1, 1);
      });
    }

    // Bake user IK anchor gizmo offsets cleanly
    if (ikOffsets) {
      (Object.keys(ikOffsets) as IkAnchorId[]).forEach((id) => {
        const pos = ikOffsets[id];
        const ikNode = rig.ikNodes[id];
        if (pos && ikNode) {
          ikNode.position.set(pos[0], pos[1], pos[2]);
        }
      });
    }

    // Use exact TRS unit quaternion (0, 1, 0, 0) for -Z forward so glTF emits clean TRS rotation (never raw matrix)
    if (forwardAxis === "-Z") {
      rig.root.quaternion.set(0, 1, 0, 0);
    }

    tempLensMats = sanitizeMaterialsForGlbExport(rig.root, { stripProceduralTextures: false });
    enforceFlatShadingOnOpaqueMaterials(rig.root);
    const sanitizedExportGeos = sanitizeExportSceneGeometries(rig.root);
    for (const g of sanitizedExportGeos) allGeosToDispose.add(g);
    rig.root.updateMatrixWorld(true);

    siBounds = isStandaloneCustom ? null : validateWeaponSiBounds(rig.root, 0.15, 1.6);

    if (isStandaloneCustom) {
      rawGlb = await exportSceneToRawGlb(rig.root, { trs: true });
    } else {
      const specMap = new Map<string, KhrExportNodeSpec>();
      const upsertSpec = (nodeName: string, patch: Omit<KhrExportNodeSpec, "nodeName">): void => {
        const existing = specMap.get(nodeName);
        if (!existing) {
          specMap.set(nodeName, { nodeName, ...patch });
          return;
        }
        specMap.set(nodeName, {
          ...existing,
          ...patch,
          extras:
            existing.extras || patch.extras
              ? { ...(existing.extras ?? {}), ...(patch.extras ?? {}) }
              : undefined,
        });
      };

      const weaponColliderBase = {
        staticFriction: 0.42,
        dynamicFriction: 0.28,
        restitution: 0.22,
        collisionSystems: ["weapon_rig"],
        notCollideWithSystems: ["weapon_rig"],
      };

      // Mount Receiver collider on a dedicated child node to preserve the exact [0, 0.01, sizeZ * 0.2] offset
      const receiverColNode = new THREE.Object3D();
      receiverColNode.name = "Receiver_Collider";
      receiverColNode.position.set(0, 0.01, Number((recSpec.size[2] * 0.2).toFixed(4)));
      rig.receiverNode.add(receiverColNode);
      tempChildNodes.push({ parent: rig.receiverNode, child: receiverColNode });

      upsertSpec("Receiver", {
        motion: {
          isKinematic: false,
          mass: recSpec.massKg,
        },
        extras: {
          weaponRole: "receiver_root",
          archetype: archetypeId,
          loadout,
          userPartOffsets: partOffsets ?? {},
          userPartScales: partScales ?? {},
          customCadSketch2D: customCadPart ?? null,
          coordinateConvention,
        },
      });
      upsertSpec("Receiver_Collider", {
        collider: {
          shape: { type: "box", size: [...recSpec.size] },
          ...weaponColliderBase,
        },
      });

      for (const j of allJoints) {
        const jNode = rig.root.getObjectByName(j.nodeName);
        if (!jNode) continue;
        const connectedNodeName = rig.root.getObjectByName(j.connectedNodeName)
          ? j.connectedNodeName
          : "Receiver";
        const shape = implicitShapeFromJointSpec(j);
        const colliderSpec = { shape, ...weaponColliderBase };
        const jointSpec: NonNullable<KhrExportNodeSpec["joint"]> = {
          connectedNodeName,
          kind: j.jointType,
          axis: axisVectorFromIndex(j.axis[0]),
          limits: [j.limits.min, j.limits.max],
          limitStiffness: Number((j.limits.stiffness * tuning.stiffnessScale).toFixed(2)),
          limitDamping: Number((j.limits.damping * tuning.dampingScale).toFixed(2)),
          enableCollision: false,
          drive: {
            type: j.drive.type,
            mode: j.drive.mode,
            axis: j.axis[0],
            positionTarget: j.drive.positionTarget,
            velocityTarget: j.drive.velocityTarget,
            stiffness: Number((j.drive.stiffness * tuning.stiffnessScale).toFixed(2)),
            damping: Number((j.drive.damping * tuning.dampingScale).toFixed(2)),
          },
        };

        if (j.colliderShape === "cylinder" || j.colliderShape === "capsule") {
          // Rotate +Y cylinder/capsule primitive +90° around X so Rapier aligns it strictly along +Z
          const colNode = new THREE.Object3D();
          colNode.name = `${j.nodeName}_Collider`;
          colNode.quaternion.set(Math.SQRT1_2, 0, 0, Math.SQRT1_2);
          jNode.add(colNode);
          tempChildNodes.push({ parent: jNode, child: colNode });

          upsertSpec(j.nodeName, {
            motion: {
              isKinematic: false,
              mass: j.massKg,
            },
            joint: jointSpec,
            extras: { weaponRole: j.semanticRole },
          });
          upsertSpec(colNode.name, { collider: colliderSpec });
        } else {
          upsertSpec(j.nodeName, {
            motion: {
              isKinematic: false,
              mass: j.massKg,
            },
            collider: colliderSpec,
            joint: jointSpec,
            extras: { weaponRole: j.semanticRole },
          });
        }
        exportedJointCount++;
      }

      for (const a of cfg.anchors) {
        if (rig.root.getObjectByName(a.id)) {
          upsertSpec(a.id, {
            extras: {
              anchorType: a.id.startsWith("IK_") ? "hand_ik_target" : "ballistic_socket",
            },
          });
        }
      }
      for (const sid of Object.keys(rig.socketNodes) as (keyof typeof rig.socketNodes)[]) {
        if (rig.root.getObjectByName(sid)) {
          upsertSpec(sid, {
            extras: {
              anchorType: "attachment_socket",
            },
          });
        }
      }

      rawGlb = await exportKhrGlb(rig.root, Array.from(specMap.values()));
    }
  } finally {
    for (const { parent, child } of tempChildNodes) {
      parent.remove(child);
    }
    rig.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.geometry instanceof THREE.BufferGeometry) {
        allGeosToDispose.add(obj.geometry);
      }
    });
    allGeosToDispose.forEach((g) => g.dispose());
    tempLensMats.forEach((m) => m.dispose());
    mats.dispose();
  }

  const patched = patchGlbJsonChunk(rawGlb, (gltf) => {
    gltf.asset = {
      ...(gltf.asset ?? {}),
      version: "2.0",
      generator: "kolmo-armory (Three.js / Headless)",
      extras: {
        coordinateConvention,
      },
    };
    if (forwardAxis === "-Z" && gltf.nodes) {
      const sceneObj = (gltf as { scene?: number; scenes?: Array<{ nodes?: number[] }> }).scenes?.[
        (gltf as { scene?: number }).scene ?? 0
      ];
      const rootNodeIdx = sceneObj?.nodes?.[0] ?? 0;
      const rootNode = gltf.nodes[rootNodeIdx];
      if (rootNode) {
        delete rootNode.matrix;
        rootNode.rotation = [0, 1, 0, 0];
      }
    }
    if (isStandaloneCustom) {
      gltf.extras = {
        ...(gltf.extras ?? {}),
        customCadSketch2D: customCadPart,
        userPartOffsets: partOffsets ?? {},
        userPartScales: partScales ?? {},
      };
    }
  });

  const validation = validateGlbBinary(patched);
  if (siBounds && !siBounds.passed) {
    validation.errors.push(siBounds.message);
    validation.valid = false;
  }
  return {
    buffer: patched,
    validation,
    jointCount: isStandaloneCustom ? 0 : exportedJointCount,
  };
}

export const buildWeaponKhrGlbBuffer = exportWeaponPhysicsGlb;

export async function exportCustomCadGlb(
  spec: CustomCadPartSpec,
  forwardAxis: ExportForwardAxis = "+Z",
): Promise<{
  filename: string;
  buffer: ArrayBuffer;
  byteSize: number;
  validation: GlbValidationReport;
}> {
  ensureHeadlessFileReader();
  const mats = createArmoryMaterials("parkerized", { useTrimTextures: false });
  const group = buildCustomCadPartGroup(spec, mats);
  const allGeosToDispose = collectSceneGeometries(group);

  let result: ArrayBuffer;
  try {
    if (forwardAxis === "-Z") {
      group.quaternion.set(0, 1, 0, 0);
    }
    enforceFlatShadingOnOpaqueMaterials(group);
    const tempGeos = sanitizeExportSceneGeometries(group);
    for (const g of tempGeos) allGeosToDispose.add(g);
    group.updateMatrixWorld(true);
    result = await exportSceneToRawGlb(group, { trs: true });
  } finally {
    allGeosToDispose.forEach((g) => g.dispose());
    mats.dispose();
  }
  const patched = patchGlbJsonChunk(result, (gltf) => {
    gltf.asset = {
      ...(gltf.asset ?? {}),
      version: "2.0",
      generator: "kolmo-armory (2D Extruder / Headless)",
    };
    gltf.extras = {
      customCadSketch2D: spec,
      coordinateConvention:
        forwardAxis === "-Z"
          ? "-Z_forward_+Y_up_+X_right_SI_meters"
          : "+Z_forward_+Y_up_+X_right_SI_meters",
    };
  });
  const validation = validateGlbBinary(patched);
  const safeName = spec.name.toLowerCase().replace(/[^a-z0-9]+/g, "_") || "custom_cad_part";
  const filename = `kolmo_armory_${safeName}.glb`;
  return { filename, buffer: patched, byteSize: patched.byteLength, validation };
}

export async function buildAmmoLodsGlbBuffer(
  archetypeId: WeaponArchetypeId,
  radialSides: number,
  ammoSpec?: AmmoCrafterSpec,
): Promise<{ buffer: ArrayBuffer; validation: GlbValidationReport }> {
  ensureHeadlessFileReader();
  const mats = createArmoryMaterials("parkerized", { useTrimTextures: false });
  const sides = ammoSpec?.radialSides ?? radialSides;
  const payload = ammoSpec?.payload ?? "service-9mm";
  const calScale = ammoSpec?.caliberScale ?? 1.0;
  const lenScale = ammoSpec?.lengthScale ?? 1.0;
  const chain = buildAmmoLodChain(archetypeId, sides, ammoSpec);
  const billboardRes = createAmmoBillboardResources(payload, { attachMap: false });

  const root = new THREE.Group();
  root.name = `AmmoPack_${payload}_${sides}gon`;

  const projMat =
    payload === "warhead-85mm"
      ? mats.warheadOlive
      : payload === "grenade-40mm"
        ? mats.smokeCanisterAmber
        : payload === "hull-12ga"
          ? mats.darkGunmetal
          : mats.copperTip;
  const caseMat =
    payload === "hull-12ga"
      ? mats.shotgunHullRed
      : payload === "warhead-85mm" || payload === "grenade-40mm"
        ? mats.darkGunmetal
        : mats.brass;

  const spacingX = Math.max(0.055, chain.maxRadiusM * 4.2);
  const halfSpan = (chain.steps.length - 1) * 0.5;
  const baseMass =
    payload === "warhead-85mm"
      ? 1.45
      : payload === "grenade-40mm"
        ? 0.23
        : payload === "hull-12ga"
          ? 0.036
          : payload === "spire-556"
            ? 0.012
            : payload === "heavy-45"
              ? 0.021
              : 0.012;
  const massKg = Number((baseMass * calScale * calScale * lenScale).toFixed(4));
  const capRadius = Number(
    (
      (payload === "warhead-85mm"
        ? 0.032
        : payload === "grenade-40mm"
          ? 0.02
          : payload === "hull-12ga"
            ? 0.01
            : payload === "heavy-45"
              ? 0.0062
              : 0.005) * calScale
    ).toFixed(4),
  );
  const capHeight = Number(Math.max(0.012, chain.totalHeightM).toFixed(4));

  const specs: KhrExportNodeSpec[] = [];

  for (let i = 0; i < chain.steps.length; i++) {
    const step = chain.steps[i]!;
    const xPos = Number(((i - halfSpan) * spacingX).toFixed(4));
    const cart = new THREE.Group();
    cart.name = `Cartridge_LOD${i}_${step.sides}gon`;
    cart.position.set(xPos, 0, 0);

    if (step.isBillboard && step.billboardGeo) {
      const bMesh = new THREE.Mesh(step.billboardGeo, billboardRes.material);
      bMesh.name = `Billboard_LOD${i}_2gon`;
      cart.add(bMesh);
    } else if (step.casingGeo && step.projectileGeo) {
      const upright = new THREE.Group();
      upright.name = `UprightAssembly_LOD${i}`;
      upright.rotation.x = -Math.PI / 2;

      const cMesh = new THREE.Mesh(step.casingGeo, caseMat);
      cMesh.name = `Case_LOD${i}`;
      cMesh.position.set(0, 0, chain.uprightCaseZ);

      const pMesh = new THREE.Mesh(step.projectileGeo, projMat);
      pMesh.name = `Projectile_LOD${i}`;
      pMesh.position.set(0, 0, chain.uprightProjZ);

      upright.add(cMesh, pMesh);
      cart.add(upright);
    }

    // Center upright +Y capsule collider at half cartridge height so Rapier computes exact CoM & inertia natively
    const colNode = new THREE.Object3D();
    colNode.name = `${cart.name}_Collider`;
    colNode.position.set(0, Number((capHeight * 0.5).toFixed(4)), 0);
    cart.add(colNode);

    specs.push(
      {
        nodeName: cart.name,
        motion: {
          isKinematic: false,
          mass: massKg,
        },
        extras: {
          weaponRole: "assembled_cartridge",
          payload,
          lodLevel: step.lodIndex,
          radialSegments: step.sides,
          isBillboard: step.isBillboard,
        },
      },
      {
        nodeName: colNode.name,
        collider: {
          shape: {
            type: "capsule",
            height: capHeight,
            radiusTop: capRadius,
            radiusBottom: capRadius,
          },
          staticFriction: 0.36,
          dynamicFriction: 0.24,
          restitution: 0.46,
          collisionSystems: ["ammo_lods"],
          collideWithSystems: ["world_static"],
        },
      },
    );

    root.add(cart);
  }

  let tempAmmoGeos: THREE.BufferGeometry[] = [];
  let buffer: ArrayBuffer;
  try {
    enforceFlatShadingOnOpaqueMaterials(root);
    tempAmmoGeos = sanitizeExportSceneGeometries(root);
    root.updateMatrixWorld(true);
    buffer = await exportKhrGlb(root, specs);
  } finally {
    tempAmmoGeos.forEach((g) => g.dispose());
    chain.dispose();
    billboardRes.dispose();
    mats.dispose();
  }

  const validation = validateGlbBinary(buffer);
  return { buffer, validation };
}

export const exportAmmoLodsGlb = buildAmmoLodsGlbBuffer;
