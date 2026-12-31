import * as THREE from "three";
import {
    assertSceneIdentityWorldScale,
    type EcctrlPropellerTag,
    type KolmoAssetBundle,
    type KolmoBodySpec,
    type KolmoSocketPose,
} from "../cad/bundle.ts";
import { loadKhrGlb, disposeKhrBundle, extractMeshColliderShape, type KhrColliderSpec } from "@khr3/core/bundle";
import { decodeMotion, validateKhrGlb } from "@khr3/core/glb";
import { ensureHeadlessFileReader } from "@khr3/core/headless";
import { readKolmoBundle, assetMetadataOptions, exportVehicleGlb, type VehicleExportNode } from "../cad/vehicleGlb.ts";
import { validateSiScene } from "../gate.ts";
import { enforceFlatOpaqueMaterials } from "../cad/presentation.ts";
import { makeExportStandardMaterial } from "@khr3/cad/finish";
import { patchLegacyGlbJsonChunk as patchGlbJsonChunk } from "@khr3/core/glb";
import { snapMacroVec3, type Vec3 } from "@khr3/cad/mesh";
export { makeExportStandardMaterial };
import { equilibriumLocalWaterline } from "./vesselPhysics.ts";
import { convexGeometry } from "@khr3/cad/hull";
import { getAllocatedVesselMaterials } from "./vessels/materials.ts";
import { createVesselRig } from "./vessels/registry.ts";
import type { VesselId, VesselLoadout, VesselPart, VesselRig } from "./vessels/types.ts";

export interface KhrVesselGateReport {
  valid: boolean;
  siValid: boolean;
  issues: string[];
  glbBytes: ArrayBuffer;
  byteLength: number;
  extensionsUsed: string[];
  dynamicBodyCount: number;
  colliderCount: number;
  jointCount: number;
  thrusterCount: number;
  socketCount: number;
  totalMassKg: number;
  equilibriumWaterlineM: number;
}

const IDENTITY_QUAT: [number, number, number, number] = [0, 0, 0, 1];
const SOCKET_PREFIX_RE = /^(?:Socket|IK)_(.+)$/i;

function toTuple3(v: Vec3): [number, number, number] {
  return [v[0], v[1], v[2]];
}

function resolveCanonicalDriverSockets(rig: VesselRig): {
  seatPos: [number, number, number];
  exitPos: [number, number, number];
} {
  const helmSocket =
    rig.sockets.find((s) => s.id === "Socket_DriverSeat" || s.id === "driverSeat" || s.id === "IK_Hips_Helm") ??
    rig.sockets.find((s) => s.kind === "helm" || s.kind === "rider" || s.kind === "seat");

  const rawSeat: Vec3 =
    helmSocket?.position ??
    rig.anchors.helm ??
    rig.anchors.rider ??
    rig.anchors.helmStanding ?? [0, rig.mass.centerOfMass[1] + 0.35, 0];
  const seatPos = toTuple3(snapMacroVec3(rawSeat));

  const exitSocket = rig.sockets.find((s) => s.id === "Socket_DriverExit" || s.id === "driverExit");
  const rawExit: Vec3 =
    exitSocket?.position ??
    rig.anchors.exit ??
    rig.anchors.board ?? [
      -(rig.spec.dimensions.width * 0.5 + 0.65),
      Math.max(0.25, seatPos[1] + 0.15),
      seatPos[2],
    ];
  const exitPos = toTuple3(snapMacroVec3(rawExit));

  return { seatPos, exitPos };
}

function selectPrimaryArticulatedParts(rig: VesselRig): Set<string> {
  const selected = new Set<string>();
  for (const rudder of rig.rudders) {
    selected.add(rudder.partId);
  }
  for (const part of rig.parts) {
    if (!part.actuation) continue;
    if (part.actuation.kind === "steer-roll" && part.kitTag === "steering") {
      selected.add(part.id);
    } else if (
      part.actuation.kind === "steer-yaw" &&
      (part.id.endsWith("handlebar") || part.id.includes("outboard-cowl") || part.id.includes("rudder"))
    ) {
      selected.add(part.id);
    }
  }
  return selected;
}

function axisVector(part: VesselPart): [number, number, number] {
  const axis = part.actuation?.axis ?? "y";
  if (axis === "x") return [1, 0, 0];
  if (axis === "z") return [0, 0, 1];
  return [0, 1, 0];
}

/**
 * Converts a `VesselRig` directly into a synchronous, `[1, 1, 1]` SI `@khr3/core` `KolmoAssetBundle`
 * ready for `<Vehicle bundle={bundle} buoyant />`, with volumetric `convexHull` hydrostatic colliders,
 * `EcctrlPropellerTag` propulsion metadata, and canonical `Socket_DriverSeat` / `Socket_DriverExit` poses.
 */
export function vesselRigToKhrBundle(
  rig: VesselRig,
  options: { consumeRig?: boolean } = {},
): KolmoAssetBundle {
  const consumeRig = options.consumeRig === true;
  const scene = new THREE.Group();
  scene.userData.ecctrl = waterController(rig);
  scene.name = `Kolmo_Vessel_${rig.spec.id}`;

  const chassisName = `Vessel_${rig.spec.id}`;
  const chassisObj = new THREE.Group();
  chassisObj.name = chassisName;
  scene.add(chassisObj);

  const matCloneMap = new Map<THREE.Material, THREE.Material>();
  const cloneOrKeepMat = (mat: THREE.Material): THREE.Material => {
    if (consumeRig) return mat;
    let cloned = matCloneMap.get(mat);
    if (!cloned) {
      cloned = mat.clone();
      matCloneMap.set(mat, cloned);
    }
    return cloned;
  };

  const usedActiveMats = consumeRig ? new Set<THREE.Material>() : null;
  for (const part of rig.parts) {
    let mesh: THREE.Mesh;
    if (consumeRig) {
      mesh = part.mesh;
      const activeMats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of activeMats) {
        if (m) usedActiveMats!.add(m);
      }
    } else {
      const geo = part.mesh.geometry.clone();
      const mat = Array.isArray(part.mesh.material)
        ? part.mesh.material.map(cloneOrKeepMat)
        : cloneOrKeepMat(part.mesh.material);
      mesh = new THREE.Mesh(geo, mat);
      mesh.name = part.mesh.name;
      mesh.position.copy(part.mesh.position);
      mesh.quaternion.copy(part.mesh.quaternion);
      mesh.renderOrder = part.mesh.renderOrder;
      mesh.castShadow = part.mesh.castShadow;
      mesh.receiveShadow = part.mesh.receiveShadow;
    }
    mesh.scale.set(1, 1, 1);
    chassisObj.add(mesh);
  }
  enforceFlatOpaqueMaterials(scene);

  if (consumeRig) {
    const candidateMats = new Set<THREE.Material>();
    for (const part of rig.parts) {
      candidateMats.add(part.marineMaterial);
      candidateMats.add(part.harlequinMaterial);
    }
    for (const mat of getAllocatedVesselMaterials(rig.spec)) {
      candidateMats.add(mat);
    }
    for (const mat of candidateMats) {
      if (!usedActiveMats!.has(mat)) {
        mat.dispose();
      }
    }
    if (rig.waterMaskGeometry) {
      rig.waterMaskGeometry.dispose();
    }
  }

  const sockets: Record<string, [number, number, number]> = Object.create(null);
  const socketPoses: Record<string, KolmoSocketPose> = Object.create(null);
  const usedNames = new Set<string>(chassisObj.children.map((c) => c.name));
  usedNames.add(chassisName);

  const registerSocket = (
    rawId: string,
    pos: [number, number, number],
    addSceneNode: boolean,
  ): void => {
    const prefixedName =
      rawId.startsWith("Socket_") || rawId.startsWith("IK_") ? rawId : `Socket_${rawId}`;
    const shortMatch = SOCKET_PREFIX_RE.exec(prefixedName);
    const shortName = shortMatch ? shortMatch[1]! : rawId;

    for (const alias of new Set([rawId, prefixedName, shortName])) {
      sockets[alias] = [pos[0], pos[1], pos[2]];
      socketPoses[alias] = {
        name: alias,
        position: [pos[0], pos[1], pos[2]],
        quaternion: [...IDENTITY_QUAT],
        parentPartName: chassisName,
      };
    }

    if (addSceneNode) {
      const nodeName = usedNames.has(prefixedName) ? `${prefixedName}_Node` : prefixedName;
      usedNames.add(nodeName);
      const sockObj = new THREE.Object3D();
      sockObj.name = nodeName;
      sockObj.position.set(pos[0], pos[1], pos[2]);
      chassisObj.add(sockObj);
    }
  };

  for (const socket of rig.sockets) {
    registerSocket(socket.id, toTuple3(snapMacroVec3(socket.position)), true);
  }

  const { seatPos, exitPos } = resolveCanonicalDriverSockets(rig);
  for (const [canonicalKey, prefixedKey, pos] of [
    ["driverSeat", "Socket_DriverSeat", seatPos],
    ["driverExit", "Socket_DriverExit", exitPos],
  ] as const) {
    sockets[canonicalKey] = [pos[0], pos[1], pos[2]];
    sockets[prefixedKey] = [pos[0], pos[1], pos[2]];
    socketPoses[canonicalKey] = {
      name: canonicalKey,
      position: [pos[0], pos[1], pos[2]],
      quaternion: [...IDENTITY_QUAT],
      parentPartName: chassisName,
    };
    socketPoses[prefixedKey] = {
      name: prefixedKey,
      position: [pos[0], pos[1], pos[2]],
      quaternion: [...IDENTITY_QUAT],
      parentPartName: chassisName,
    };
    if (!usedNames.has(prefixedKey)) {
      usedNames.add(prefixedKey);
      const sockObj = new THREE.Object3D();
      sockObj.name = prefixedKey;
      sockObj.position.set(pos[0], pos[1], pos[2]);
      chassisObj.add(sockObj);
    }
  }

  const propellers: EcctrlPropellerTag[] = [];
  const maxGimbal = rig.rudders[0]?.maxDeflectionRad ?? 0.35;
  for (const thruster of rig.thrusters) {
    const baseName = `Thruster_${thruster.id}`;
    const nodeName = usedNames.has(baseName) ? `${baseName}_${propellers.length}` : baseName;
    usedNames.add(nodeName);

    const thrObj = new THREE.Object3D();
    thrObj.name = nodeName;
    const snappedPos = snapMacroVec3(thruster.position);
    thrObj.position.set(snappedPos[0], snappedPos[1], snappedPos[2]);
    thrObj.rotation.set(thruster.rotation[0], thruster.rotation[1], thruster.rotation[2]);
    chassisObj.add(thrObj);

    propellers.push({
      nodeName,
      object: thrObj,
      position: [snappedPos[0], snappedPos[1], snappedPos[2]],
      quaternion: [thrObj.quaternion.x, thrObj.quaternion.y, thrObj.quaternion.z, thrObj.quaternion.w],
      maxThrust: thruster.maxThrust,
      torqueRatio: 0,
      invertThrust: false,
      invertTorque: false,
      spinVisual: false,
      boostMultiplier: thruster.boostMultiplier ?? 1.4,
      maxGimbalAngle: maxGimbal,
    });
  }

  const colliders: KhrColliderSpec[] = [];
  for (const cell of rig.displacementCells) {
    if (cell.vertices.length < 4) continue;
    colliders.push({
      shape: {
        type: "convexHull",
        vertices: new Float32Array(cell.vertices.flat()),
        meshNodeName: cell.id,
      },
      localPosition: [0, 0, 0],
      localQuaternion: [...IDENTITY_QUAT],
      friction: 0.42,
      staticFriction: 0.42,
      dynamicFriction: 0.35,
      restitution: 0.08,
    });
  }

  for (const cell of rig.collisionCells) {
    if (cell.vertices.length < 4) continue;
    colliders.push({
      shape: {
        type: "convexHull",
        vertices: new Float32Array(cell.vertices.flat()),
        meshNodeName: cell.id,
      },
      localPosition: [0, 0, 0],
      localQuaternion: [...IDENTITY_QUAT],
      friction: 0.65,
      staticFriction: 0.65,
      dynamicFriction: 0.55,
      restitution: 0.05,
    });
  }

  for (const part of rig.parts) {
    if (!part.collider || part.role === "hull") continue;
    const posAttr = part.mesh.geometry.getAttribute("position");
    if (!posAttr || posAttr.count < 4) continue;
    colliders.push({
      shape: part.boxSize
        ? { type: "box", size: [...part.boxSize] }
        : extractMeshColliderShape(part.mesh, part.id, true),
      localPosition: [part.mesh.position.x, part.mesh.position.y, part.mesh.position.z],
      localQuaternion: [
        part.mesh.quaternion.x,
        part.mesh.quaternion.y,
        part.mesh.quaternion.z,
        part.mesh.quaternion.w,
      ],
      friction: 0.55,
      staticFriction: 0.55,
      dynamicFriction: 0.48,
      restitution: 0.06,
    });
  }

  const centerOfMass: [number, number, number] = [
    rig.mass.centerOfMass[0],
    rig.mass.centerOfMass[1],
    rig.mass.centerOfMass[2],
  ];
  const chassisBody: KolmoBodySpec = {
    nodeName: chassisName,
    ...decodeMotion({ mass: rig.mass.massKg }, true, chassisName),
    centerOfMass,
    localPosition: [0, 0, 0],
    localQuaternion: [...IDENTITY_QUAT],
    colliders,
    joint: null,
    object: chassisObj,
    role: "chassis",
  };

  scene.updateMatrixWorld(true);
  assertSceneIdentityWorldScale(scene);

  return {
    scene,
    constructionPoints: rig.constructionPoints,
    bodies: [chassisBody],
    wheels: [],
    propellers,
    sockets,
    socketPoses,
    totalDynamicMass: rig.mass.massKg,
    centerOfMass: [...centerOfMass],
  };
}

/**
 * Synchronously builds any of the 12 procedural watercraft archetypes (`default: "speed"`)
 * and compiles it directly into a mountable `[1, 1, 1]` SI `@khr3/core` `KolmoAssetBundle`.
 */
export function compileVesselBundle(
  vesselId: VesselId = "speed",
  loadout?: Partial<VesselLoadout>,
  dimensions?: import("@khr3/cad/hull").HullDimensions,
): KolmoAssetBundle {
  const rig = createVesselRig(vesselId, loadout, dimensions);
  return vesselRigToKhrBundle(rig, { consumeRig: true });
}

/**
 * Authors a Khronos `KHR_physics_rigid_bodies` + `KHR_implicit_shapes` + thruster
 * binary `.glb` from a `VesselRig` using `@khr3/core`, then hard-gates it through:
 *   1. `validateSiScene` (SI meter bounds & unit-scale transform invariant),
 *   2. `validateKhrGlb` (binary chunk framing + KHR schema conformance),
 *   3. `loadKhrGlb` round-trip physics bundle extraction, and
 *   4. `equilibriumLocalWaterline` hydrostatic buoyancy verification.
 */
export async function exportAndValidateVesselKhrGlb(rig: VesselRig): Promise<KhrVesselGateReport> {
  ensureHeadlessFileReader();

  const rootName = `Vessel_${rig.spec.id}`;
  const exportRoot = new THREE.Group();
  exportRoot.name = rootName;

  const articulatedIds = selectPrimaryArticulatedParts(rig);
  let articulatedMassSum = 0;
  for (const part of rig.parts) {
    if (articulatedIds.has(part.id) && part.actuation) {
      articulatedMassSum += Math.max(0.25, part.massKg);
    }
  }

  const rootMassKg = Math.max(1, rig.mass.massKg - articulatedMassSum);
  const specs: VehicleExportNode[] = [
    {
      nodeName: rootName,
      motion: {
        isKinematic: false,
        mass: Number(rootMassKg.toFixed(3)),
        centerOfMass: toTuple3(rig.mass.centerOfMass),
        inertiaDiagonal: rig.mass.inertiaDiagonal && toTuple3(rig.mass.inertiaDiagonal),
      },
      extras: {
        marinaArchetype: rig.spec.id,
        marinaFamily: rig.spec.family,
        designMassKg: rig.spec.designMassKg,
      },
    },
  ];

  const ownedGeos: THREE.BufferGeometry[] = [];
  const ownedMats: THREE.Material[] = [];
  const exportMatCache = new Map<THREE.Material, THREE.MeshStandardMaterial>();
  const getExportMaterial = (source: THREE.Material, fallbackName: string): THREE.MeshStandardMaterial => {
    const cached = exportMatCache.get(source);
    if (cached) return cached;
    const candidate = makeExportStandardMaterial(source, fallbackName, true);
    const owned = candidate === source ? candidate.clone() : candidate;
    owned.name = source.name || fallbackName;
    exportMatCache.set(source, owned);
    ownedMats.push(owned);
    return owned;
  };

  let colliderCount = 0;
  let jointCount = 0;
  let socketCount = 0;
  let thrusterCount = 0;

  try {
    const usedNames = new Set<string>([rootName]);
    const hasDisplacementCells = rig.displacementCells.some((c) => c.vertices.length >= 4);

    for (const part of rig.parts) {
      const cleanGeo = part.mesh.geometry.clone();
      cleanGeo.deleteAttribute("_cadBary");
      cleanGeo.deleteAttribute("_cadEdge");
      const posAttr = cleanGeo.getAttribute("position");
      if (!posAttr || posAttr.count < 3) {
        cleanGeo.dispose();
        continue;
      }
      ownedGeos.push(cleanGeo);

      const cleanMat = getExportMaterial(part.marineMaterial, `Mat_${part.id}`);
      const mesh = new THREE.Mesh(cleanGeo, cleanMat);
      mesh.name = part.id;
      mesh.position.copy(part.mesh.position);
      mesh.quaternion.copy(part.mesh.quaternion);
      mesh.scale.set(1, 1, 1);
      exportRoot.add(mesh);
      usedNames.add(part.id);

      if (articulatedIds.has(part.id) && part.actuation) {
        const limitRad = Math.max(0.18, Math.min(Math.PI, Math.abs(part.actuation.gain ?? 0.5)));
        const partMass = Number(Math.max(0.25, part.massKg).toFixed(3));
        const articulatedCollider: NonNullable<VehicleExportNode["collider"]> =
          part.boxSize
            ? { shape: { type: "box", size: [...part.boxSize] }, friction: 0.45, restitution: 0.08 }
            : posAttr.count >= 4
            ? {
                meshNodeName: part.id,
                convexHull: true,
                friction: 0.45,
                restitution: 0.08,
              }
            : {
                shape: {
                  type: "box",
                  size: [
                    Math.max(0.02, part.size[0]),
                    Math.max(0.02, part.size[1]),
                    Math.max(0.02, part.size[2]),
                  ],
                },
                friction: 0.45,
                restitution: 0.08,
              };
        specs.push({
          nodeName: part.id,
          motion: {
            isKinematic: false,
            mass: partMass,
          },
          collider: articulatedCollider,
          joint: {
            connectedNodeName: rootName,
            kind: "revolute",
            axis: axisVector(part),
            limits: [-limitRad, limitRad],
            enableCollision: false,
            drive: {
              type: "angular",
              mode: "acceleration",
              positionTarget: 0,
              velocityTarget: 0,
              stiffness: 120,
              damping: 18,
            },
          },
          extras: {
            role: part.kitTag ?? part.role,
            kitTag: part.kitTag ?? part.role,
            actuationKind: part.actuation.kind,
          },
        });
        jointCount += 1;
        colliderCount += 1;
      } else if (part.collider && (part.role !== "hull" || !hasDisplacementCells) && posAttr.count >= 4) {
        specs.push({
          nodeName: part.id,
          collider: {
            ...(part.boxSize
              ? { shape: { type: "box" as const, size: [...part.boxSize] as THREE.Vector3Tuple } }
              : { meshNodeName: part.id, convexHull: !part.trimesh }),
            friction: 0.55,
            restitution: 0.06,
          },
          extras: {
            role: part.role,
            kitTag: part.kitTag ?? part.role,
            walkable: Boolean(part.walkable),
          },
        });
        colliderCount += 1;
      } else {
        specs.push({
          nodeName: part.id,
          extras: {
            role: part.role,
            kitTag: part.kitTag ?? part.role,
          },
        });
      }
    }

    const colliderOnlyNodes = new Set<string>();
    let cellColMat: THREE.MeshStandardMaterial | null = null;
    const ensureCellColMat = (): THREE.MeshStandardMaterial => {
      if (!cellColMat) {
        cellColMat = new THREE.MeshStandardMaterial({
          name: "Mat_ColliderCell",
          color: 0x808080,
          roughness: 1,
          metalness: 0,
          flatShading: true,
        });
        ownedMats.push(cellColMat);
      }
      return cellColMat;
    };

    const addCellColliderNode = (
      rawId: string,
      vertices: readonly Vec3[],
      friction: number,
      restitution: number,
      extras: Record<string, unknown>,
    ): void => {
      if (vertices.length < 4) return;
      let nodeName = rawId;
      for (let suffix = 2; usedNames.has(nodeName); suffix += 1) {
        nodeName = `${rawId}_Col_${suffix}`;
      }
      usedNames.add(nodeName);
      const geo = convexGeometry(vertices);
      ownedGeos.push(geo);
      const colMesh = new THREE.Mesh(geo, ensureCellColMat());
      colMesh.name = nodeName;
      colMesh.scale.set(1, 1, 1);
      exportRoot.add(colMesh);
      colliderOnlyNodes.add(nodeName);
      specs.push({
        nodeName,
        collider: {
          meshNodeName: nodeName,
          convexHull: true,
          friction,
          restitution,
        },
        extras,
      });
      colliderCount += 1;
    };

    for (const cell of rig.displacementCells) {
      addCellColliderNode(cell.id, cell.vertices, 0.42, 0.08, {
        role: "displacementCell",
        cellId: cell.id,
      });
    }
    for (const cell of rig.collisionCells) {
      addCellColliderNode(cell.id, cell.vertices, 0.65, 0.05, {
        role: "collisionCell",
        cellId: cell.id,
        walkable: Boolean(cell.walkable),
      });
    }

    const addExportSocketNode = (
      rawName: string,
      khrSocketId: string,
      kind: string,
      clearanceM: number,
      position: Vec3,
    ): void => {
      const nodeName = usedNames.has(rawName) ? `${rawName}_Node` : rawName;
      usedNames.add(nodeName);

      const sockObj = new THREE.Object3D();
      sockObj.name = nodeName;
      const snapped = snapMacroVec3(position);
      sockObj.position.set(snapped[0], snapped[1], snapped[2]);
      exportRoot.add(sockObj);

      specs.push({
        nodeName,
        extras: {
          khrSocket: khrSocketId,
          socketKind: kind,
          clearanceM,
        },
      });
      socketCount += 1;
    };

    for (const socket of rig.sockets) {
      const rawName =
        socket.id.startsWith("Socket_") || socket.id.startsWith("IK_") ? socket.id : `Socket_${socket.id}`;
      addExportSocketNode(rawName, socket.id, socket.kind, socket.clearanceM, socket.position);
    }

    const { seatPos, exitPos } = resolveCanonicalDriverSockets(rig);
    if (!usedNames.has("Socket_DriverSeat")) {
      addExportSocketNode("Socket_DriverSeat", "driverSeat", "helm", 0.02, seatPos);
    }
    if (!usedNames.has("Socket_DriverExit")) {
      addExportSocketNode("Socket_DriverExit", "driverExit", "door", 0.08, exitPos);
    }

    for (const thruster of rig.thrusters) {
      const nodeName = `Thruster_${thruster.id}`;
      usedNames.add(nodeName);
      const thrObj = new THREE.Object3D();
      thrObj.name = nodeName;
      const snapped = snapMacroVec3(thruster.position);
      thrObj.position.set(snapped[0], snapped[1], snapped[2]);
      thrObj.rotation.set(thruster.rotation[0], thruster.rotation[1], thruster.rotation[2]);
      exportRoot.add(thrObj);

      const maxGimbal = rig.rudders[0]?.maxDeflectionRad ?? 0.35;
      specs.push({
        nodeName,
        extras: { ecctrl: { spinVisual: false, torqueRatio: 0, boostMultiplier: thruster.boostMultiplier ?? 1.4 } },
        thruster: {
          maxForce: thruster.maxThrust,
          maxGimbalAngle: maxGimbal,
        },
      });
      thrusterCount += 1;
    }

    enforceFlatOpaqueMaterials(exportRoot);
    exportRoot.updateMatrixWorld(true);
    const maxSpan = Math.max(
      rig.spec.dimensions.length,
      rig.spec.dimensions.width,
      rig.spec.dimensions.height,
    );
    const siReport = validateSiScene(exportRoot, {
      min: Math.max(0.3, maxSpan * 0.45),
      max: Math.max(4, maxSpan * 1.85),
    });

    const rawGlbBytes = await exportVehicleGlb(exportRoot, specs, {
      ecctrl: waterController(rig),
      marinaWatercraftVersion: 1,
      archetypeId: rig.spec.id,
      loadoutKey: rig.loadoutKey,
      displacementCells: rig.displacementCells.length,
      collisionCells: rig.collisionCells.length,
      rudders: rig.rudders.map((r) => ({
        id: r.id,
        partId: r.partId,
        position: r.position,
        areaM2: Number(r.areaM2.toFixed(4)),
        aspectRatio: Number(r.aspectRatio.toFixed(3)),
        maxDeflectionRad: Number(r.maxDeflectionRad.toFixed(3)),
      })),
    });

    const glbBytes =
      colliderOnlyNodes.size > 0
        ? patchGlbJsonChunk(rawGlbBytes, (gltf) => {
            for (const node of gltf.nodes ?? []) {
              if (!node.name || !colliderOnlyNodes.has(node.name)) continue;
              if (typeof node.mesh !== "number") continue;
              const phys = node.extensions?.KHR_physics_rigid_bodies as
                | { collider?: { geometry?: Record<string, unknown> } }
                | undefined;
              if (phys?.collider?.geometry) {
                phys.collider.geometry = { mesh: node.mesh, convexHull: true };
                delete node.mesh;
              }
            }
          })
        : rawGlbBytes;

    const khrValidation = validateKhrGlb(glbBytes);
    const issues: string[] = [...siReport.issues, ...khrValidation.issues];

    let dynamicBodyCount = 0;
    let loadedMass = 0;
    if (khrValidation.valid) {
      let loadedBundle: KolmoAssetBundle | null = null;
      try {
        loadedBundle = readKolmoBundle(await loadKhrGlb(glbBytes, assetMetadataOptions()));
        dynamicBodyCount = loadedBundle.bodies.filter((b) => !b.isKinematic).length;
        loadedMass = loadedBundle.totalDynamicMass;
        if (dynamicBodyCount < 1) {
          issues.push("KHR physics bundle contains zero dynamic rigid bodies.");
        }
        if (loadedBundle.bodies.every((b) => b.colliders.length === 0)) {
          issues.push("KHR physics bundle contains zero collision shapes.");
        }
        for (const body of loadedBundle.bodies) {
          if (!body.isKinematic && body.colliders.length === 0) {
            issues.push(`Dynamic body "${body.nodeName}" has zero colliders.`);
          }
        }
      } catch (err) {
        issues.push(`loadKhrGlb round-trip failed: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        if (loadedBundle) disposeKhrBundle(loadedBundle);
      }
    }

    const eqWaterline = equilibriumLocalWaterline(rig);
    if (!Number.isFinite(eqWaterline)) {
      issues.push("Hydrostatic equilibrium waterline failed to converge.");
    }
    if (rig.displacementCells.length === 0) {
      issues.push("Watercraft has zero hydrostatic displacement cells.");
    }

    return {
      valid: siReport.valid && khrValidation.valid && issues.length === 0,
      siValid: siReport.valid,
      issues,
      glbBytes,
      byteLength: glbBytes.byteLength,
      extensionsUsed: khrValidation.gltf.extensionsUsed ?? [],
      dynamicBodyCount,
      colliderCount,
      jointCount,
      thrusterCount,
      socketCount,
      totalMassKg: loadedMass > 0 ? loadedMass : rig.mass.massKg,
      equilibriumWaterlineM: eqWaterline,
    };
  } finally {
    for (const g of ownedGeos) g.dispose();
    for (const m of ownedMats) m.dispose();
  }
}

function waterController(rig: VesselRig) {
  return {
    water: {},
    diskRadiiM: Object.fromEntries(rig.thrusters.map(t => [`Thruster_${t.id}`, t.diskRadiusM])),
  };
}
