import * as THREE from 'three';
import {
  ATTACHED_PANEL_INTERACTION_GROUPS,
  assertSceneIdentityWorldScale,
  ensureHeadlessFileReader,
  exportKhrGlb,
  resolveBodyMassFromColliders,
  type EcctrlPropellerTag,
  type EcctrlWheelTag,
  type KhrAssetBundle,
  type KhrBodySpec,
  type KhrColliderSpec,
  type KhrDroneConfig,
  type KhrExportNodeSpec,
  type KhrFlightConfig,
  type KhrJointDriveSpec,
  type KhrSocketPose,
} from '@khr3/core';
import { solveWheelLoads } from '@khr3/core/ecctrl';
import type { CarConfigType } from '@pinkaphant/ecctrl/vehicle';
import {
  DEFAULT_LOADOUT,
  type ChassisColliderBox,
  type EcctrlPropellerMeta,
  type EcctrlWheelMeta,
  type ExportForwardAxis,
  type GlbValidationReport,
  type KhrJointSpec,
  type MassSummary,
  type VehicleArchetypeId,
  type VehicleLoadout,
} from './vehicleSpecs.ts';
import { buildProceduralVehicle, type BuiltVehicleRig } from './vehicleBuilder.ts';
import { validateFlightKhrBuffer } from './glbValidation.ts';

function isFlatMaterial(mat: THREE.Material | undefined): boolean {
  return Boolean(mat && 'flatShading' in mat && (mat as THREE.MeshStandardMaterial).flatShading === true);
}

function writeFaceNormalsRange(pos: THREE.BufferAttribute, nrm: THREE.BufferAttribute, startVert: number, endVert: number): void {
  const limit = Math.min(pos.count, endVert);
  for (let i = startVert; i + 2 < limit; i += 3) {
    const ax = pos.getX(i), ay = pos.getY(i), az = pos.getZ(i);
    const e1x = pos.getX(i + 1) - ax, e1y = pos.getY(i + 1) - ay, e1z = pos.getZ(i + 1) - az;
    const e2x = pos.getX(i + 2) - ax, e2y = pos.getY(i + 2) - ay, e2z = pos.getZ(i + 2) - az;
    const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz);
    const ux = len > 1e-8 ? nx / len : 0, uy = len > 1e-8 ? ny / len : 1, uz = len > 1e-8 ? nz / len : 0;
    nrm.setXYZ(i, ux, uy, uz);
    nrm.setXYZ(i + 1, ux, uy, uz);
    nrm.setXYZ(i + 2, ux, uy, uz);
  }
}

function shouldStripExportTexture(tex: THREE.Texture | null | undefined): boolean {
  if (!tex) return false;
  if (tex.userData?._cadProceduralGrain === true) return true;
  if (tex instanceof THREE.DataTexture) return true;
  return false;
}

function sanitizeExportMaterial(
  mat: THREE.Material,
  cache: Map<THREE.Material, THREE.Material>,
  tempMats: THREE.Material[]
): THREE.Material {
  const hit = cache.get(mat);
  if (hit) return hit;

  if (mat instanceof THREE.MeshStandardMaterial) {
    const stripMap = shouldStripExportTexture(mat.map);
    const stripRough = shouldStripExportTexture(mat.roughnessMap);
    const stripMetal = shouldStripExportTexture(mat.metalnessMap);
    if (stripMap || stripRough || stripMetal) {
      const cloned = mat.clone();
      if (stripMap) cloned.map = null;
      if (stripRough) cloned.roughnessMap = null;
      if (stripMetal) cloned.metalnessMap = null;
      cloned.needsUpdate = true;
      cache.set(mat, cloned);
      tempMats.push(cloned);
      return cloned;
    }
  }
  cache.set(mat, mat);
  return mat;
}

function bakeFlatNormalsForExport(
  root: THREE.Object3D,
  tempGeos: THREE.BufferGeometry[],
  tempMats: THREE.Material[]
): void {
  const matCache = new Map<THREE.Material, THREE.Material>();
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
    if (Array.isArray(obj.material)) {
      obj.material = obj.material.map((m) => (m ? sanitizeExportMaterial(m, matCache, tempMats) : m));
    } else if (obj.material) {
      obj.material = sanitizeExportMaterial(obj.material, matCache, tempMats);
    }

    const geo = obj.geometry.index ? obj.geometry.toNonIndexed() : obj.geometry.clone();
    const pos = geo.attributes.position as THREE.BufferAttribute | undefined;
    if (!pos || pos.count < 3) {
      geo.dispose();
      return;
    }
    if (!geo.attributes.normal) {
      geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(pos.count * 3), 3));
      writeFaceNormalsRange(pos, geo.attributes.normal as THREE.BufferAttribute, 0, pos.count);
    } else {
      const nrm = geo.attributes.normal as THREE.BufferAttribute;
      if (Array.isArray(obj.material) && geo.groups.length > 0) {
        for (const grp of geo.groups) {
          const m = obj.material[grp.materialIndex ?? 0] ?? obj.material[0];
          if (isFlatMaterial(m)) writeFaceNormalsRange(pos, nrm, grp.start, grp.start + grp.count);
        }
      } else {
        const m = Array.isArray(obj.material) ? obj.material[0] : obj.material;
        if (isFlatMaterial(m)) writeFaceNormalsRange(pos, nrm, 0, pos.count);
      }
      for (let i = 0; i < nrm.count; i++) {
        const nx = nrm.getX(i), ny = nrm.getY(i), nz = nrm.getZ(i), len = Math.hypot(nx, ny, nz);
        if (!Number.isFinite(len) || len < 1e-6) nrm.setXYZ(i, 0, 1, 0);
        else nrm.setXYZ(i, nx / len, ny / len, nz / len);
      }
    }
    if (!Array.isArray(obj.material)) geo.clearGroups();
    if (geo.attributes._cadBary) geo.deleteAttribute('_cadBary');
    if (geo.attributes._cadEdge) geo.deleteAttribute('_cadEdge');
    obj.geometry = geo;
    tempGeos.push(geo);
  });
}

interface LocalBounds {
  center: [number, number, number];
  size: [number, number, number];
}

function measureJointBounds(root: THREE.Object3D, joints: readonly KhrJointSpec[]): Map<string, LocalBounds> {
  const map = new Map<string, LocalBounds>();
  if (joints.length === 0) return map;
  root.updateMatrixWorld(true);
  const wanted = new Set(joints.map((j) => j.nodeName));
  const invTarget = new THREE.Matrix4(), rel = new THREE.Matrix4(), v = new THREE.Vector3(), box = new THREE.Box3();
  root.traverse((obj) => {
    if (!wanted.has(obj.name) || map.has(obj.name)) return;
    invTarget.copy(obj.matrixWorld).invert();
    box.makeEmpty();
    obj.traverse((child) => {
      if (!(child instanceof THREE.Mesh) || !child.geometry) return;
      const pos = child.geometry.attributes.position;
      if (!pos || pos.count === 0) return;
      rel.multiplyMatrices(invTarget, child.matrixWorld);
      for (let i = 0; i < pos.count; i++) box.expandByPoint(v.fromBufferAttribute(pos, i).applyMatrix4(rel));
    });
    if (box.isEmpty()) return;
    const c = box.getCenter(new THREE.Vector3()), s = box.getSize(new THREE.Vector3());
    map.set(obj.name, { center: [c.x, c.y, c.z], size: [Math.max(0.04, s.x), Math.max(0.04, s.y), Math.max(0.04, s.z)] });
  });
  return map;
}

const VEHICLE_COL_PROPS = {
  friction: 0.6,
  restitution: 0.08,
};

export function buildEcctrlSceneTune(
  rig: BuiltVehicleRig
): {
  tune?: Partial<CarConfigType>;
  droneTune?: Partial<KhrDroneConfig>;
  flightTune?: Partial<KhrFlightConfig>;
} {
  const wheelCount = rig.wheels.length;
  const thrusterCount = rig.thrusters.length;

  const tune: Partial<CarConfigType> | undefined =
    wheelCount > 0
      ? {
          controlMode: 'VELOCITY',
          engineHorsepower: Math.max(90, Math.round(rig.engineHp)),
          engineMaxRPM: 6500,
          gearRatios: [3.55, 2.18, 1.42, 1.0, 0.82],
          finalDriveRatio: 3.42,
          transmissionMode: 'auto',
          shiftUpRPM: 5600,
          shiftDownRPM: 2300,
          shiftCooldown: 0.32,
          steerRate: Math.round(Math.PI * 2.2 * 1000) / 1000,
          maxSteerAngle: Math.round((Math.PI / 5.5) * 1000) / 1000,
          reverseTorqueScale: 1,
          reverseRPMScale: 0.45,
        }
      : undefined;

  const droneTune: Partial<KhrDroneConfig> | undefined =
    rig.droneTune ??
    (thrusterCount >= 2 && !rig.flightTune
      ? {
          controlMode: 'VELOCITY',
          maxYawRate: 2.4,
          maxHorizSpeed: 32,
          maxVertSpeed: 10,
          maxTiltAngle: Math.round((Math.PI / 4) * 1000) / 1000,
          airDragFactor: 0.2,
          TILT_P: 15,
          TILT_D: 3,
          YAW_VEL_P: 4.5,
          HORIZ_VEL_P: 1.2,
          VERT_VEL_P: 2.2,
        }
      : undefined);

  const flightTune: Partial<KhrFlightConfig> | undefined = rig.flightTune;

  return {
    ...(tune ? { tune } : {}),
    ...(droneTune ? { droneTune } : {}),
    ...(flightTune ? { flightTune } : {}),
  };
}

function buildKhrSpecsForVehicle(
  root: THREE.Object3D,
  chassisName: string,
  chassisColliders: readonly ChassisColliderBox[],
  joints: readonly KhrJointSpec[],
  mass: MassSummary,
  jointBounds: ReadonlyMap<string, LocalBounds>,
  wheelByName: ReadonlyMap<string, EcctrlWheelMeta>,
  thrusterByName: ReadonlyMap<string, EcctrlPropellerMeta>,
  maxSteerAngle?: number
): KhrExportNodeSpec[] {
  let chassisObj: THREE.Object3D | null = null;
  const objByName = new Map<string, THREE.Object3D>();
  root.traverse((obj) => {
    if (obj.name && !objByName.has(obj.name)) objByName.set(obj.name, obj);
    if (obj.name === chassisName && !chassisObj) chassisObj = obj;
  });
  const chassisTarget: THREE.Object3D = chassisObj ?? root;
  if (!chassisTarget.name) chassisTarget.name = chassisName;

  const claimed = new Set<string>([chassisTarget.name]);
  const specs: KhrExportNodeSpec[] = [
    {
      nodeName: chassisTarget.name,
      motion: { mass: mass.chassisMassKg, centerOfMass: mass.centerOfMass },
      extras: { role: 'chassis' },
    },
  ];

  for (let i = 0; i < chassisColliders.length; i++) {
    const col = chassisColliders[i]!;
    let colName = col.name || `${chassisTarget.name}_Col_${i}`;
    while (claimed.has(colName) || objByName.has(colName)) colName += `_${i}`;
    claimed.add(colName);

    const colNode = new THREE.Object3D();
    colNode.name = colName;
    colNode.position.set(col.center[0], col.center[1], col.center[2]);
    if (col.rotation) colNode.rotation.set(col.rotation[0], col.rotation[1], col.rotation[2]);
    chassisTarget.add(colNode);

    specs.push({
      nodeName: colName,
      collider: { shape: { type: 'box', size: col.size }, ...VEHICLE_COL_PROPS },
    });
  }

  for (const j of joints) {
    const jObj = objByName.get(j.nodeName);
    if (!jObj || claimed.has(j.nodeName)) continue;
    claimed.add(j.nodeName);

    const bounds = jointBounds.get(j.nodeName);
    const size = j.colliderSize ?? bounds?.size;
    if (!size) continue;
    const center = bounds?.center ?? [0, 0, 0];

    const colNode = new THREE.Object3D();
    colNode.name = `${j.nodeName}_Col`;
    colNode.position.set(center[0], center[1], center[2]);
    jObj.add(colNode);
    claimed.add(colNode.name);

    const jointSpec: NonNullable<KhrExportNodeSpec['joint']> =
      j.kind === 'fixed'
        ? { connectedNodeName: j.connectedNodeName, kind: 'fixed' }
        : {
            connectedNodeName: j.connectedNodeName,
            kind: j.kind,
            axis: j.axis,
            limits: j.limits,
            drive: { mode: j.driveMode ?? 'acceleration', positionTarget: 0, velocityTarget: 0, stiffness: j.stiffness, damping: j.damping },
          };

    specs.push(
      {
        nodeName: j.nodeName,
        motion: { mass: j.massKg, centerOfMass: center },
        joint: jointSpec,
        extras: {
          role: j.role,
          ...(j.breakawayImpulseNs > 0 ? { breakaway: { breakImpulseNs: j.breakawayImpulseNs } } : {}),
        },
      },
      {
        nodeName: colNode.name,
        collider: { shape: { type: 'box', size }, ...VEHICLE_COL_PROPS },
      }
    );
  }

  const activeWheelTags: EcctrlWheelTag[] = [];
  for (const [name, wheel] of wheelByName) {
    const wObj = objByName.get(name);
    if (!wObj || claimed.has(name)) continue;
    claimed.add(name);
    activeWheelTags.push({
      nodeName: name,
      object: wObj,
      position: wheel.position,
      radius: wheel.radius,
      width: wheel.width,
      steer: wheel.steer,
      drive: wheel.drive,
      brake: wheel.brake,
      travel: wheel.travel,
      sag: wheel.sag,
      driveTorqueWeight: wheel.driveTorqueWeight,
      tireGripFactor: wheel.tireGripFactor,
    });
  }

  const r2 = (n: number) => Math.round(n * 100) / 100;
  const solvedWheels = solveWheelLoads(activeWheelTags, mass.totalMassKg, mass.centerOfMass);
  for (const { tag, cornerMassKg, springK, dampingC } of solvedWheels) {
    const wheel = wheelByName.get(tag.nodeName)!;
    const sk = r2(springK);
    const dampC = r2(dampingC);
    const maxForce = r2(cornerMassKg * 9.81);
    const maxBrakeTorque = r2(cornerMassKg * 9.81 * wheel.radius);
    const steerAngle = wheel.steer && maxSteerAngle !== undefined ? maxSteerAngle : undefined;
    specs.push({
      nodeName: tag.nodeName,
      wheel: {
        radius: wheel.radius,
        width: wheel.width,
        steering: wheel.steer,
        propulsion: wheel.drive,
        suspensionTravel: wheel.travel,
        suspensionStiffness: sk,
        suspensionDampingCompression: dampC,
        suspensionDampingRebound: dampC,
        ...(wheel.brake ? { maxForce } : {}),
        ...(steerAngle !== undefined ? { maxSteeringAngle: steerAngle } : {}),
      },
      extras: {
        role: 'wheel',
        ecctrlWheel: {
          ...wheel,
          rollingResistanceCoef: wheel.drive ? 0.004 : 0.0002,
          springK: sk,
          dampingC: dampC,
          ...(wheel.brake ? { maxBrakeTorque } : {}),
          ...(steerAngle !== undefined ? { maxSteeringAngle: steerAngle } : {}),
        },
      },
    });
  }

  for (const [name, thruster] of thrusterByName) {
    if (!objByName.has(name) || claimed.has(name)) continue;
    claimed.add(name);
    specs.push({
      nodeName: name,
      thruster: { maxForce: thruster.maxThrust },
      extras: {
        role: thruster.spinVisual ? 'propeller' : 'booster',
        ecctrlPropeller: thruster,
      },
    });
  }

  return specs;
}

export async function exportVehicleGlb(
  rig: BuiltVehicleRig,
  forwardAxis: ExportForwardAxis = '+Z'
): Promise<{ buffer: ArrayBuffer; validation: GlbValidationReport }> {
  ensureHeadlessFileReader();
  const clone = rig.root.clone(true);
  if (forwardAxis === '-Z') clone.rotation.y = Math.PI;
  const tempGeos: THREE.BufferGeometry[] = [];
  const tempMats: THREE.Material[] = [];
  try {
    bakeFlatNormalsForExport(clone, tempGeos, tempMats);
    const jointBounds = measureJointBounds(clone, rig.joints);
    const colliders: readonly ChassisColliderBox[] =
      rig.chassisColliders.length > 0
        ? rig.chassisColliders
        : [{ name: 'Chassis_Col', size: rig.chassisBoxSize, center: rig.chassisBoxCenter }];
    const sceneTune = buildEcctrlSceneTune(rig);
    const specs = buildKhrSpecsForVehicle(
      clone,
      'Chassis',
      colliders,
      rig.joints,
      rig.mass,
      jointBounds,
      new Map(rig.wheels.map((w) => [w.name, w])),
      new Map(rig.thrusters.map((t) => [t.name, t])),
      sceneTune.tune?.maxSteerAngle
    );
    const buffer = await exportKhrGlb(clone, specs, Object.keys(sceneTune).length > 0 ? sceneTune : undefined);
    return { buffer, validation: await validateFlightKhrBuffer(buffer, rig, colliders, sceneTune) };
  } finally {
    for (const g of tempGeos) g.dispose();
    for (const m of tempMats) m.dispose();
  }
}

export const exportAircraftGlb = exportVehicleGlb;

function normalizeJointAxis(axis: readonly [number, number, number]): {
  primary: 0 | 1 | 2;
  unit: [number, number, number];
} {
  const len = Math.hypot(axis[0], axis[1], axis[2]) || 1;
  const ux = axis[0] / len;
  const uy = axis[1] / len;
  const uz = axis[2] / len;
  const ax = Math.abs(ux);
  const ay = Math.abs(uy);
  const az = Math.abs(uz);
  const primary: 0 | 1 | 2 = ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2;
  return { primary, unit: [ux, uy, uz] };
}

const SOCKET_PREFIX_RE = /^(?:socket|ik)_(.+)$/i;

/**
 * Synchronously compiles a `BuiltVehicleRig` directly into an identity-scaled `[1, 1, 1]` SI
 * `@khr3/core` `KhrAssetBundle` with exact 15 mm clearance box colliders, revolute/fixed joints,
 * solved oleo wheel springs, OMI_vehicle_thruster propeller tags, and canonical pilot seat/exit sockets.
 */
export function aircraftRigToKhrBundle(rig: BuiltVehicleRig, consumeRigRoot = false): KhrAssetBundle {
  const scene = consumeRigRoot ? rig.root : rig.root.clone(true);
  if (!consumeRigRoot) {
    const matMap = new Map<THREE.Material, THREE.Material>();
    scene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      obj.geometry = obj.geometry.clone();
      const cloneMat = (m: THREE.Material) => {
        let hit = matMap.get(m);
        if (!hit) {
          hit = m.clone();
          matMap.set(m, hit);
        }
        return hit;
      };
      obj.material = Array.isArray(obj.material) ? obj.material.map(cloneMat) : cloneMat(obj.material);
    });
  }
  scene.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of mats) {
      if (mat && 'flatShading' in mat && !mat.transparent) {
        const std = mat as THREE.MeshStandardMaterial;
        if (!std.flatShading) {
          std.flatShading = true;
          std.needsUpdate = true;
        }
      }
    }
  });
  scene.updateMatrixWorld(true);
  assertSceneIdentityWorldScale(scene);

  const jointBounds = measureJointBounds(scene, rig.joints);
  const sceneTune = buildEcctrlSceneTune(rig);
  const maxSteerAngle = sceneTune.tune?.maxSteerAngle;

  let chassisObj: THREE.Object3D | null = null;
  const objByName = new Map<string, THREE.Object3D>();
  const sockets: Record<string, [number, number, number]> = Object.create(null);
  const socketPoses: Record<string, KhrSocketPose> = Object.create(null);
  const wp = new THREE.Vector3();
  const wq = new THREE.Quaternion();
  const idQuat: [number, number, number, number] = [0, 0, 0, 1];

  scene.traverse((obj) => {
    if (obj.name && !objByName.has(obj.name)) objByName.set(obj.name, obj);
    if (obj.name === 'Chassis' && !chassisObj) chassisObj = obj;
    const sockMatch = obj.name ? SOCKET_PREFIX_RE.exec(obj.name) : null;
    if (sockMatch) {
      obj.getWorldPosition(wp);
      obj.getWorldQuaternion(wq);
      const pos: [number, number, number] = [wp.x, wp.y, wp.z];
      const quat: [number, number, number, number] = [wq.x, wq.y, wq.z, wq.w];
      const shortName = sockMatch[1]!;
      sockets[obj.name] = pos;
      sockets[shortName] = pos;
      socketPoses[obj.name] = { name: obj.name, position: pos, quaternion: quat, parentPartName: 'Chassis' };
      socketPoses[shortName] = { name: shortName, position: pos, quaternion: quat, parentPartName: 'Chassis' };
    }
  });

  const chassisTarget: THREE.Object3D = chassisObj ?? scene;
  if (!chassisTarget.name) chassisTarget.name = 'Chassis';

  const sourceColliders: readonly ChassisColliderBox[] =
    rig.chassisColliders.length > 0
      ? rig.chassisColliders
      : [{ name: 'Chassis_Col', size: rig.chassisBoxSize, center: rig.chassisBoxCenter }];

  const eulerScratch = new THREE.Euler();
  const quatScratch = new THREE.Quaternion();
  const chassisColliders: KhrColliderSpec[] = sourceColliders.map((col) => {
    if (col.rotation) {
      eulerScratch.set(col.rotation[0], col.rotation[1], col.rotation[2]);
      quatScratch.setFromEuler(eulerScratch);
    } else {
      quatScratch.identity();
    }
    return {
      shape: { type: 'box', size: [col.size[0], col.size[1], col.size[2]] },
      localPosition: [col.center[0], col.center[1], col.center[2]],
      localQuaternion: [quatScratch.x, quatScratch.y, quatScratch.z, quatScratch.w],
      friction: VEHICLE_COL_PROPS.friction,
      staticFriction: VEHICLE_COL_PROPS.friction,
      dynamicFriction: VEHICLE_COL_PROPS.friction,
      restitution: VEHICLE_COL_PROPS.restitution,
      collisionGroups: ATTACHED_PANEL_INTERACTION_GROUPS,
    };
  });

  chassisTarget.getWorldPosition(wp);
  chassisTarget.getWorldQuaternion(wq);
  const solvedChassis = resolveBodyMassFromColliders(
    chassisColliders,
    rig.mass.chassisMassKg,
    [rig.mass.centerOfMass[0], rig.mass.centerOfMass[1], rig.mass.centerOfMass[2]],
    null,
    chassisTarget.name
  );

  const bodies: KhrBodySpec[] = [
    {
      nodeName: chassisTarget.name,
      isKinematic: false,
      hasExplicitMotion: true,
      hasExplicitCom: true,
      hasExplicitInertia: false,
      hasExplicitInertiaOrientation: false,
      mass: rig.mass.chassisMassKg,
      centerOfMass: solvedChassis.centerOfMass,
      inertiaDiagonal: solvedChassis.inertiaDiagonal,
      inertiaOrientation: solvedChassis.inertiaOrientation,
      localPosition: [wp.x, wp.y, wp.z],
      localQuaternion: [wq.x, wq.y, wq.z, wq.w],
      colliders: chassisColliders,
      joint: null,
      object: chassisTarget,
      role: 'chassis',
    },
  ];

  const claimed = new Set<string>([chassisTarget.name]);
  const invConnQuat = new THREE.Quaternion();
  const connPos = new THREE.Vector3();
  const anchorVec = new THREE.Vector3();
  let jointIndex = 0;

  for (const j of rig.joints) {
    const jObj = objByName.get(j.nodeName);
    if (!jObj || claimed.has(j.nodeName)) continue;
    const bounds = jointBounds.get(j.nodeName);
    const size = j.colliderSize ?? bounds?.size;
    if (!size) continue;
    claimed.add(j.nodeName);
    const center: [number, number, number] = bounds ? [bounds.center[0], bounds.center[1], bounds.center[2]] : [0, 0, 0];

    const colliders: KhrColliderSpec[] = [
      {
        shape: { type: 'box', size: [size[0], size[1], size[2]] },
        localPosition: center,
        localQuaternion: idQuat,
        friction: VEHICLE_COL_PROPS.friction,
        staticFriction: VEHICLE_COL_PROPS.friction,
        dynamicFriction: VEHICLE_COL_PROPS.friction,
        restitution: VEHICLE_COL_PROPS.restitution,
        collisionGroups: ATTACHED_PANEL_INTERACTION_GROUPS,
      },
    ];

    const connObj = objByName.get(j.connectedNodeName) ?? chassisTarget;
    const connName = objByName.has(j.connectedNodeName) ? j.connectedNodeName : chassisTarget.name;
    jObj.getWorldPosition(wp);
    jObj.getWorldQuaternion(wq);
    anchorVec
      .copy(wp)
      .sub(connObj.getWorldPosition(connPos))
      .applyQuaternion(connObj.getWorldQuaternion(invConnQuat).invert());

    const { primary, unit } = normalizeJointAxis(j.axis);
    const isFixed = j.kind === 'fixed';
    const drive: KhrJointDriveSpec | null = isFixed
      ? null
      : {
          type: j.kind === 'revolute' ? 'angular' : 'linear',
          mode: j.driveMode ?? 'acceleration',
          axis: primary,
          positionTarget: 0,
          velocityTarget: 0,
          stiffness: j.stiffness,
          damping: j.damping,
        };

    const solvedJointBody = resolveBodyMassFromColliders(colliders, j.massKg, center, null, j.nodeName);

    bodies.push({
      nodeName: j.nodeName,
      isKinematic: false,
      hasExplicitMotion: true,
      hasExplicitCom: true,
      hasExplicitInertia: false,
      hasExplicitInertiaOrientation: false,
      mass: j.massKg,
      centerOfMass: solvedJointBody.centerOfMass,
      inertiaDiagonal: solvedJointBody.inertiaDiagonal,
      inertiaOrientation: solvedJointBody.inertiaOrientation,
      localPosition: [wp.x, wp.y, wp.z],
      localQuaternion: [wq.x, wq.y, wq.z, wq.w],
      colliders,
      joint: {
        index: jointIndex++,
        nodeName: j.nodeName,
        connectedNodeName: connName,
        kind: j.kind,
        axis: unit,
        limits: isFixed ? null : [j.limits[0], j.limits[1]],
        enableCollision: false,
        drive,
        drives: drive ? [drive] : [],
        anchor1: [anchorVec.x, anchorVec.y, anchorVec.z],
        anchor2: [0, 0, 0],
        role: j.role,
      },
      ...(j.breakawayImpulseNs > 0
        ? {
            breakaway: {
              breakImpulseNs: j.breakawayImpulseNs,
              ...(j.kind !== 'fixed' && j.role.startsWith('door_')
                ? { latchImpulseNs: Math.round(j.breakawayImpulseNs * 0.45) }
                : {}),
            },
          }
        : {}),
      object: jObj,
      role: j.role,
    });
  }

  const activeWheelTags: EcctrlWheelTag[] = [];
  for (const wheel of rig.wheels) {
    const wObj = objByName.get(wheel.name);
    if (!wObj || claimed.has(wheel.name)) continue;
    claimed.add(wheel.name);
    wObj.getWorldPosition(wp);
    wObj.getWorldQuaternion(wq);
    activeWheelTags.push({
      nodeName: wheel.name,
      object: wObj,
      position: [wp.x, wp.y, wp.z],
      quaternion: [wq.x, wq.y, wq.z, wq.w],
      radius: wheel.radius,
      width: wheel.width,
      steer: wheel.steer,
      drive: wheel.drive,
      brake: wheel.brake,
      travel: wheel.travel,
      sag: wheel.sag,
      driveTorqueWeight: wheel.driveTorqueWeight,
      tireGripFactor: wheel.tireGripFactor,
    });
  }

  const r2 = (n: number) => Math.round(n * 100) / 100;
  const solvedWheels = solveWheelLoads(activeWheelTags, rig.mass.totalMassKg, rig.mass.centerOfMass);
  const wheels: EcctrlWheelTag[] = solvedWheels.map(({ tag, cornerMassKg, springK, dampingC }) => {
    const sk = r2(springK);
    const dampC = r2(dampingC);
    const maxBrakeTorque = r2(cornerMassKg * 9.81 * tag.radius);
    const steerAngle = tag.steer && maxSteerAngle !== undefined ? maxSteerAngle : undefined;
    return {
      ...tag,
      rollingResistanceCoef: tag.drive ? 0.004 : 0.0002,
      springK: sk,
      dampingC: dampC,
      ...(tag.brake ? { maxBrakeTorque } : {}),
      ...(steerAngle !== undefined ? { maxSteeringAngle: steerAngle } : {}),
    };
  });

  const propellers: EcctrlPropellerTag[] = [];
  for (const thruster of rig.thrusters) {
    const tObj = objByName.get(thruster.name);
    if (!tObj || claimed.has(thruster.name)) continue;
    claimed.add(thruster.name);
    tObj.getWorldPosition(wp);
    tObj.getWorldQuaternion(wq);
    propellers.push({
      nodeName: thruster.name,
      object: tObj,
      position: [wp.x, wp.y, wp.z],
      quaternion: [wq.x, wq.y, wq.z, wq.w],
      maxThrust: thruster.maxThrust,
      torqueRatio: thruster.torqueRatio,
      invertThrust: thruster.invertThrust,
      invertTorque: thruster.invertTorque,
      spinVisual: thruster.spinVisual,
      ...(thruster.boostMultiplier !== undefined ? { boostMultiplier: thruster.boostMultiplier } : {}),
      ...(thruster.idleSpin !== undefined ? { idleSpin: thruster.idleSpin } : {}),
    });
  }

  // Ensure canonical Kolmo driverSeat / driverExit sockets
  const seatPos: [number, number, number] =
    sockets.Socket_DriverSeat ??
    sockets.driverSeat ??
    sockets.Socket_Seat ??
    sockets.Seat ??
    sockets.IK_Hips_Pilot ??
    sockets.Hips_Pilot ??
    [0, rig.mass.centerOfMass[1] + 0.15, 0];

  const exitPos: [number, number, number] =
    sockets.Socket_DriverExit ??
    sockets.driverExit ??
    sockets.Socket_Exit ??
    sockets.Exit ??
    [seatPos[0] + 1.35, Math.max(0.25, seatPos[1] - 0.15), seatPos[2]];

  for (const [k, pos] of [
    ['driverSeat', seatPos],
    ['Socket_DriverSeat', seatPos],
    ['driverExit', exitPos],
    ['Socket_DriverExit', exitPos],
  ] as const) {
    sockets[k] = [pos[0], pos[1], pos[2]];
    socketPoses[k] = {
      name: k,
      position: [pos[0], pos[1], pos[2]],
      quaternion: idQuat,
      parentPartName: chassisTarget.name,
    };
  }

  let totalDynamicMass = 0;
  const comWorld = new THREE.Vector3();
  const bodyComVec = new THREE.Vector3();
  const bodyQuat = new THREE.Quaternion();
  const bodyPos = new THREE.Vector3();
  for (const b of bodies) {
    if (b.isKinematic) continue;
    totalDynamicMass += b.mass;
    bodyPos.fromArray(b.localPosition);
    bodyQuat.fromArray(b.localQuaternion);
    bodyComVec.fromArray(b.centerOfMass).applyQuaternion(bodyQuat).add(bodyPos);
    comWorld.addScaledVector(bodyComVec, b.mass);
  }
  if (totalDynamicMass > 0) comWorld.divideScalar(totalDynamicMass);

  return {
    scene,
    bodies,
    wheels,
    propellers,
    sockets,
    socketPoses,
    totalDynamicMass,
    centerOfMass: [comWorld.x, comWorld.y, comWorld.z],
    ...(sceneTune.tune ? { tune: sceneTune.tune } : {}),
    ...(sceneTune.droneTune ? { droneTune: sceneTune.droneTune } : {}),
    ...(sceneTune.flightTune ? { flightTune: sceneTune.flightTune } : {}),
  };
}

/**
 * Synchronously builds any of the 6 procedural aircraft archetypes (`helicopter`, `quad-drone`,
 * `prop-plane`, `supersonic-jet`, `starfighter`, `jetpack`) and compiles it directly into a
 * playable `[1, 1, 1]` SI `@khr3/core` `KhrAssetBundle`.
 */
export function compileAircraftBundle(
  archetypeId?: VehicleArchetypeId,
  loadout?: Partial<VehicleLoadout>
): KhrAssetBundle {
  const resolvedArchetype: VehicleArchetypeId =
    archetypeId ?? loadout?.archetype ?? DEFAULT_LOADOUT.archetype;
  const resolvedLoadout: VehicleLoadout = {
    ...DEFAULT_LOADOUT,
    ...loadout,
    archetype: resolvedArchetype,
    wheelPuck: loadout?.wheelPuck
      ? { ...DEFAULT_LOADOUT.wheelPuck, ...loadout.wheelPuck }
      : { ...DEFAULT_LOADOUT.wheelPuck },
  };
  const rig = buildProceduralVehicle(resolvedLoadout);
  return aircraftRigToKhrBundle(rig, true);
}
