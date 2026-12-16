import * as THREE from 'three';
import {
  exportKhrGlb,
  type EcctrlWheelTag,
  type KhrDroneConfig,
  type KhrExportNodeSpec,
  type KhrFlightConfig,
} from 'station-khr3';
import { solveWheelLoads } from 'station-khr3/vehicle';
import type { CarConfigType } from '@pinkaphant/ecctrl/vehicle';
import type {
  ChassisColliderBox,
  EcctrlPropellerMeta,
  EcctrlWheelMeta,
  ExportForwardAxis,
  GlbValidationReport,
  KhrJointSpec,
  MassSummary,
} from './vehicleSpecs';
import type { BuiltVehicleRig } from './vehicleBuilder';
import { validateFlightKhrBuffer } from './glbValidation';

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

function buildEcctrlSceneTune(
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
    const col = chassisColliders[i];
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
