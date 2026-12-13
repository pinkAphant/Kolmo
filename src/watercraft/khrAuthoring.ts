import * as THREE from "three";
import {
  ATTACHED_PANEL_INTERACTION_GROUPS,
  assertSceneIdentityWorldScale,
  disposeKhrBundle,
  disposeSceneGpuResources,
  ensureHeadlessFileReader,
  exportKhrGlb,
  extractMeshColliderShape,
  loadKhrGlb,
  validateKhrGlb,
  type EcctrlPropellerTag,
  type KhrAssetBundle,
  type KhrBodySpec,
  type KhrColliderSpec,
  type KhrExportNodeSpec,
  type KhrSocketPose,
} from "@khr3/core";
import { validateSiScene } from "../gate.ts";
import { snapMacroVec3, type Vec3 } from "../cad/index.ts";
import { equilibriumLocalWaterline } from "./vesselPhysics.ts";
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

export function makeExportStandardMaterial(source: THREE.Material, name: string): THREE.MeshStandardMaterial {
  const std = source as THREE.MeshStandardMaterial;
  const color = std.color instanceof THREE.Color ? std.color.clone() : new THREE.Color(0xd8dee0);
  const transparent = Boolean(std.transparent);
  return new THREE.MeshStandardMaterial({
    name,
    color,
    roughness: typeof std.roughness === "number" ? THREE.MathUtils.clamp(std.roughness, 0.04, 1) : 0.55,
    metalness: typeof std.metalness === "number" ? THREE.MathUtils.clamp(std.metalness, 0, 1) : 0.08,
    transparent,
    opacity: typeof std.opacity === "number" ? std.opacity : 1,
    flatShading: !transparent,
    side: std.side ?? THREE.FrontSide,
  });
}

function selectPrimaryArticulatedParts(rig: VesselRig): Set<string> {
  const selected = new Set<string>();
  for (const rudder of rig.rudders) {
    selected.add(rudder.partId);
  }
  for (const part of rig.parts) {
    if (!part.actuation) continue;
    if (part.actuation.kind === "helm-wheel") {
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

function computeBoxInertiaDiagonal(massKg: number, size: Vec3): [number, number, number] {
  const [sx, sy, sz] = size;
  return [
    Number(Math.max(0.01, (massKg * (sy * sy + sz * sz)) / 12).toFixed(4)),
    Number(Math.max(0.01, (massKg * (sx * sx + sz * sz)) / 12).toFixed(4)),
    Number(Math.max(0.01, (massKg * (sx * sx + sy * sy)) / 12).toFixed(4)),
  ];
}

/**
 * Converts a `VesselRig` directly into a synchronous, `[1, 1, 1]` SI `@khr3/core` `KhrAssetBundle`
 * ready for `<Vehicle bundle={bundle} buoyant />`, with volumetric `convexHull` hydrostatic colliders,
 * `OMI_vehicle_thruster` / `EcctrlPropellerTag` propulsion, and canonical `Socket_DriverSeat` / `Socket_DriverExit` poses.
 */
export function vesselRigToKhrBundle(
  rig: VesselRig,
  options: { consumeRig?: boolean } = {},
): KhrAssetBundle {
  const consumeRig = options.consumeRig === true;
  const scene = new THREE.Group();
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

  for (const part of rig.parts) {
    let mesh: THREE.Mesh;
    if (consumeRig) {
      mesh = part.mesh;
      if (part.harlequinMaterial !== part.mesh.material) {
        part.harlequinMaterial.dispose();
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
    const activeMats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of activeMats) {
      if (m && !m.transparent && "flatShading" in m) {
        (m as THREE.MeshStandardMaterial).flatShading = true;
      }
    }
    chassisObj.add(mesh);
  }

  if (consumeRig && rig.waterMaskGeometry) {
    rig.waterMaskGeometry.dispose();
  }

  const sockets: Record<string, [number, number, number]> = Object.create(null);
  const socketPoses: Record<string, KhrSocketPose> = Object.create(null);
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
  const forwardThrusters = rig.thrusters.filter((t) => !t.reverse && (t.direction ?? [0, 0, 1])[2] > 0);
  const maxGimbal = rig.rudders[0]?.maxDeflectionRad ?? 0.35;
  for (const thruster of forwardThrusters) {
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
      collisionGroups: ATTACHED_PANEL_INTERACTION_GROUPS,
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
      collisionGroups: ATTACHED_PANEL_INTERACTION_GROUPS,
    });
  }

  for (const part of rig.parts) {
    if (!part.collider || part.role === "hull") continue;
    const posAttr = part.mesh.geometry.getAttribute("position");
    if (!posAttr || posAttr.count < 4) continue;
    colliders.push({
      shape: extractMeshColliderShape(part.mesh, part.id, true),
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
      collisionGroups: ATTACHED_PANEL_INTERACTION_GROUPS,
    });
  }

  const inertiaSource = rig.mass.inertiaDiagonal ?? rig.mass.principalAngularInertia;
  const centerOfMass: [number, number, number] = [
    rig.mass.centerOfMass[0],
    rig.mass.centerOfMass[1],
    rig.mass.centerOfMass[2],
  ];
  const chassisBody: KhrBodySpec = {
    nodeName: chassisName,
    isKinematic: false,
    hasExplicitMotion: true,
    hasExplicitCom: true,
    hasExplicitInertia: true,
    hasExplicitInertiaOrientation: true,
    mass: rig.mass.massKg,
    centerOfMass,
    inertiaDiagonal: [
      Math.max(0.05, inertiaSource[0]),
      Math.max(0.05, inertiaSource[1]),
      Math.max(0.05, inertiaSource[2]),
    ],
    inertiaOrientation: [...IDENTITY_QUAT],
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
    bodies: [chassisBody],
    wheels: [],
    propellers,
    sockets,
    socketPoses,
    totalDynamicMass: chassisBody.mass,
    centerOfMass: [...centerOfMass],
  };
}

/**
 * Synchronously builds any of the 12 procedural watercraft archetypes (`default: "speed"`)
 * and compiles it directly into a mountable `[1, 1, 1]` SI `@khr3/core` `KhrAssetBundle`.
 */
export function compileVesselBundle(
  vesselId: VesselId = "speed",
  loadout?: Partial<VesselLoadout>,
): KhrAssetBundle {
  const rig = createVesselRig(vesselId, loadout);
  return vesselRigToKhrBundle(rig, { consumeRig: true });
}

/**
 * Authors a Khronos `KHR_physics_rigid_bodies` + `KHR_implicit_shapes` + `OMI_vehicle_thruster`
 * binary `.glb` from a `VesselRig` using `@khr3/core`, then hard-gates it through:
 *   1. `validateSiScene` (SI metre bounds & unit-scale transform invariant),
 *   2. `validateKhrGlb` (binary chunk framing + KHR/OMI schema conformance),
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
    if (articulatedIds.has(part.id)) {
      articulatedMassSum += Math.max(0.25, part.massKg);
    }
  }

  const rootMassKg = Math.max(1, rig.mass.massKg - articulatedMassSum);
  const inertiaSource = rig.mass.inertiaDiagonal ?? rig.mass.principalAngularInertia;
  const specs: KhrExportNodeSpec[] = [
    {
      nodeName: rootName,
      motion: {
        isKinematic: false,
        mass: Number(rootMassKg.toFixed(3)),
        centerOfMass: [...rig.mass.centerOfMass],
        inertiaDiagonal: [
          Math.max(0.05, inertiaSource[0]),
          Math.max(0.05, inertiaSource[1]),
          Math.max(0.05, inertiaSource[2]),
        ],
      },
      extras: {
        marinaArchetype: rig.spec.id,
        marinaFamily: rig.spec.family,
        designMassKg: rig.spec.designMassKg,
      },
    },
  ];

  let colliderCount = 0;
  let jointCount = 0;

  for (const part of rig.parts) {
    const cleanGeo = part.mesh.geometry.clone();
    cleanGeo.deleteAttribute("_cadBary");
    cleanGeo.deleteAttribute("_cadEdge");
    const posAttr = cleanGeo.getAttribute("position");
    if (!posAttr || posAttr.count < 3) {
      cleanGeo.dispose();
      continue;
    }

    const cleanMat = makeExportStandardMaterial(part.marineMaterial, `Mat_${part.id}`);
    const mesh = new THREE.Mesh(cleanGeo, cleanMat);
    mesh.name = part.id;
    mesh.position.copy(part.mesh.position);
    mesh.quaternion.copy(part.mesh.quaternion);
    mesh.scale.set(1, 1, 1);
    exportRoot.add(mesh);

    if (articulatedIds.has(part.id) && part.actuation) {
      const limitRad = Math.max(0.18, Math.min(Math.PI, Math.abs(part.actuation.gain ?? 0.5)));
      const partMass = Number(Math.max(0.25, part.massKg).toFixed(3));
      const localCom: [number, number, number] = [
        Number((part.centerOfMass[0] - part.homePosition[0]).toFixed(4)),
        Number((part.centerOfMass[1] - part.homePosition[1]).toFixed(4)),
        Number((part.centerOfMass[2] - part.homePosition[2]).toFixed(4)),
      ];
      specs.push({
        nodeName: part.id,
        motion: {
          isKinematic: false,
          mass: partMass,
          centerOfMass: localCom,
          inertiaDiagonal: computeBoxInertiaDiagonal(partMass, part.size),
        },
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
    } else if (part.collider && posAttr.count >= 4) {
      specs.push({
        nodeName: part.id,
        collider: {
          meshNodeName: part.id,
          convexHull: !part.trimesh,
          friction: 0.45,
          restitution: 0.08,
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

  let socketCount = 0;
  const usedNames = new Set<string>(exportRoot.children.map((c) => c.name));
  usedNames.add(rootName);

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

  let thrusterCount = 0;
  const forwardThrusters = rig.thrusters.filter((t) => !t.reverse && (t.direction ?? [0, 0, 1])[2] > 0);
  for (const thruster of forwardThrusters) {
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
      thruster: {
        maxForce: thruster.maxThrust,
        maxGimbalAngle: maxGimbal,
      },
      extras: {
        ecctrlPropeller: {
          maxThrust: thruster.maxThrust,
          boostMultiplier: thruster.boostMultiplier ?? 1.4,
          spinVisual: false,
          torqueRatio: 0,
          maxGimbalAngle: maxGimbal,
        },
      },
    });
    thrusterCount += 1;
  }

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

  const glbBytes = await exportKhrGlb(exportRoot, specs, {
    marinaWatercraftVersion: 1,
    archetypeId: rig.spec.id,
    loadoutKey: rig.loadoutKey,
    displacementCells: rig.displacementCells.length,
    rudders: rig.rudders.map((r) => ({
      id: r.id,
      partId: r.partId,
      position: r.position,
      areaM2: Number(r.areaM2.toFixed(4)),
      aspectRatio: Number(r.aspectRatio.toFixed(3)),
      maxDeflectionRad: Number(r.maxDeflectionRad.toFixed(3)),
    })),
  });

  const khrValidation = validateKhrGlb(glbBytes);
  const issues: string[] = [...siReport.issues, ...khrValidation.issues];

  let dynamicBodyCount = 0;
  let loadedMass = 0;
  if (khrValidation.valid) {
    try {
      const bundle = await loadKhrGlb(glbBytes, { dracoDecoderPath: false });
      dynamicBodyCount = bundle.bodies.filter((b) => !b.isKinematic).length;
      loadedMass = bundle.totalDynamicMass;
      if (dynamicBodyCount < 1) {
        issues.push("KHR physics bundle contains zero dynamic rigid bodies.");
      }
      if (bundle.bodies.every((b) => b.colliders.length === 0)) {
        issues.push("KHR physics bundle contains zero collision shapes.");
      }
      disposeKhrBundle(bundle);
    } catch (err) {
      issues.push(`loadKhrGlb round-trip failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const eqWaterline = equilibriumLocalWaterline(rig);
  if (!Number.isFinite(eqWaterline)) {
    issues.push("Hydrostatic equilibrium waterline failed to converge.");
  }
  if (rig.displacementCells.length === 0) {
    issues.push("Watercraft has zero hydrostatic displacement cells.");
  }

  disposeSceneGpuResources([exportRoot]);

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
}
