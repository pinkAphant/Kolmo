import * as THREE from "three";
import {
  disposeKhrBundle,
  disposeSceneGpuResources,
  ensureHeadlessFileReader,
  exportKhrGlb,
  loadKhrGlb,
  validateKhrGlb,
  validateSiScene,
  type KhrExportNodeSpec,
} from "station-khr3";
import { snapMacroVec3 } from "./cad/index.js";
import { equilibriumLocalWaterline } from "./vesselPhysics.js";
import type { VesselPart, VesselRig } from "./vessels/types.js";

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

function makeExportStandardMaterial(source: THREE.Material, name: string): THREE.MeshStandardMaterial {
  const std = source as THREE.MeshStandardMaterial;
  const color = std.color instanceof THREE.Color ? std.color.clone() : new THREE.Color(0xd8dee0);
  return new THREE.MeshStandardMaterial({
    name,
    color,
    roughness: typeof std.roughness === "number" ? THREE.MathUtils.clamp(std.roughness, 0.04, 1) : 0.55,
    metalness: typeof std.metalness === "number" ? THREE.MathUtils.clamp(std.metalness, 0, 1) : 0.08,
    transparent: Boolean(std.transparent),
    opacity: typeof std.opacity === "number" ? std.opacity : 1,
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
  const specs: KhrExportNodeSpec[] = [
    {
      nodeName: rootName,
      motion: {
        isKinematic: false,
        mass: Number(rootMassKg.toFixed(3)),
        centerOfMass: [...rig.mass.centerOfMass],
        inertiaDiagonal: [
          Math.max(0.05, (rig.mass.inertiaDiagonal ?? rig.mass.principalAngularInertia)[0]),
          Math.max(0.05, (rig.mass.inertiaDiagonal ?? rig.mass.principalAngularInertia)[1]),
          Math.max(0.05, (rig.mass.inertiaDiagonal ?? rig.mass.principalAngularInertia)[2]),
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
      specs.push({
        nodeName: part.id,
        motion: {
          isKinematic: false,
          mass: partMass,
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

  for (const socket of rig.sockets) {
    const rawName =
      socket.id.startsWith("Socket_") || socket.id.startsWith("IK_") ? socket.id : `Socket_${socket.id}`;
    const nodeName = usedNames.has(rawName) ? `${rawName}_Node` : rawName;
    usedNames.add(nodeName);

    const sockObj = new THREE.Object3D();
    sockObj.name = nodeName;
    const snapped = snapMacroVec3(socket.position);
    sockObj.position.set(snapped[0], snapped[1], snapped[2]);
    exportRoot.add(sockObj);

    specs.push({
      nodeName,
      extras: {
        khrSocket: socket.id,
        socketKind: socket.kind,
        clearanceM: socket.clearanceM,
      },
    });
    socketCount += 1;
  }

  let thrusterCount = 0;
  const forwardThrusters = rig.thrusters.filter((t) => (t.direction ?? [0, 0, 1])[2] > 0);
  for (const thruster of forwardThrusters) {
    const nodeName = `Thruster_${thruster.id}`;
    usedNames.add(nodeName);
    const thrObj = new THREE.Object3D();
    thrObj.name = nodeName;
    const snapped = snapMacroVec3(thruster.position);
    thrObj.position.set(snapped[0], snapped[1], snapped[2]);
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
          spinVisual: true,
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
