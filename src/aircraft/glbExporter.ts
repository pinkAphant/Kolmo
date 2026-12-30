import * as THREE from 'three';
import {
  computeAssemblyMassAndCom,
  assertSceneIdentityWorldScale,
  solveWheelLoads,
  type EcctrlPropellerTag,
  type EcctrlWheelTag,
  type KolmoAssetBundle,
  type KolmoBodySpec,
  type FlightConfig,
} from '../cad/bundle.ts';
import {
    loadKhrGlb,
  decodeMotion,
  disposeKhrBundle,
  ensureHeadlessFileReader,
  type KhrColliderSpec,
  type KhrJointDriveSpec,
} from "@khr3/core";
import { readKolmoBundle, assetMetadataOptions, exportVehicleGlb as writeVehicleGlb } from '../cad/vehicleGlb.ts';
import { type DroneConfigType } from '@pinkaphant/ecctrl/vehicle';
import type { CarConfigType } from '@pinkaphant/ecctrl/vehicle';
import {
  DEFAULT_LOADOUT,
  type ChassisColliderBox,
  type EcctrlPropellerMeta,
  type ExportForwardAxis,
  type GlbValidationReport,
  type VehicleArchetypeId,
  type VehicleLoadout,
} from './vehicleSpecs.ts';
import { buildProceduralVehicle, type BuiltVehicleRig } from './vehicleBuilder.ts';
import {
  bakeFlatNormalsForExport,
  buildEcctrlVehicleTune, collectCanonicalSockets, prepareVehicleRig, normalizeJointAxis,
  buildKhrSpecsForVehicle,
  enforceFlatOpaqueMaterials,
  measureJointBounds,
  nearScalar,
  validateLoadedKhrRigBodies,
  validateLoadedVehicleContract,
  validateRawGlbJointReferences,
} from '../cad/index.ts';

export interface FlightSceneTune {
  tune?: Partial<CarConfigType>;
  droneTune?: Partial<DroneConfigType>;
  flightTune?: Partial<FlightConfig>;
}

const VEHICLE_COL_PROPS = {
  friction: 0.6,
  restitution: 0.08,
};

export function buildEcctrlSceneTune(
  rig: BuiltVehicleRig
): {
  tune?: Partial<CarConfigType>;
  droneTune?: Partial<DroneConfigType>;
  flightTune?: Partial<FlightConfig>;
} {
  const wheelCount = rig.wheels.length;
  const thrusterCount = rig.thrusters.length;

  const tune: Partial<CarConfigType> | undefined =
    wheelCount > 0 ? buildEcctrlVehicleTune(rig.engineHp) : undefined;

  const droneTune: Partial<DroneConfigType> | undefined =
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

  const flightTune: Partial<FlightConfig> | undefined = rig.flightTune;

  return {
    ...(tune ? { tune } : {}),
    ...(droneTune ? { droneTune } : {}),
    ...(flightTune ? { flightTune } : {}),
  };
}

export async function exportVehicleGlb(
  rig: BuiltVehicleRig,
  forwardAxis: ExportForwardAxis = '+Z'
): Promise<{ buffer: ArrayBuffer; validation: GlbValidationReport }> {
  ensureHeadlessFileReader();
  const clone = rig.root.clone(true);
  if (forwardAxis === '-Z') clone.rotation.y = Math.PI;
  const baked = bakeFlatNormalsForExport(clone, { sanitizeMaterials: true, stripProceduralTextures: true });
  try {
    const jointBounds = measureJointBounds(clone, rig.joints.map((j) => j.nodeName));
    const colliders: readonly ChassisColliderBox[] =
      rig.chassisColliders.length > 0
        ? rig.chassisColliders
        : [{ name: 'Chassis_Col', size: rig.chassisBoxSize, center: rig.chassisBoxCenter }];
    const sceneTune = buildEcctrlSceneTune(rig);
    const thrusterMap = new Map<string, EcctrlPropellerMeta>(
      rig.thrusters.map((t) => [
        t.name,
        {
          ...t,
          name: t.name,
          maxThrust: t.maxThrust,
          torqueRatio: t.torqueRatio,
          invertThrust: t.invertThrust,
          invertTorque: t.invertTorque,
          spinVisual: t.spinVisual,
          ...(t.boostMultiplier !== undefined ? { boostMultiplier: t.boostMultiplier } : {}),
          ...(t.idleSpin !== undefined ? { idleSpin: t.idleSpin } : {}),
        },
      ]),
    );
    const specs = buildKhrSpecsForVehicle({
      root: clone,
      chassisName: 'Chassis',
      chassisMassKg: rig.mass.chassisMassKg,
      totalMassKg: rig.mass.totalMassKg,
      centerOfMass: rig.mass.centerOfMass,
      chassisColliders: colliders,
      joints: rig.joints,
      jointBounds,
      wheels: new Map(rig.wheels.map((w) => [w.name, w])),
      thrusters: thrusterMap,
      maxSteerAngle: sceneTune.tune?.maxSteerAngle,
      emitThrusterForce: true,
    });
    const buffer = await writeVehicleGlb(clone, specs, Object.keys(sceneTune).length > 0 ? sceneTune : undefined);
    return { buffer, validation: await validateFlightKhrBuffer(buffer, rig, colliders, sceneTune) };
  } finally {
    for (const g of baked.geometries) g.dispose();
    for (const m of baked.materials) m.dispose();
  }
}

export const exportAircraftGlb = exportVehicleGlb;


/**
 * Synchronously compiles a `BuiltVehicleRig` directly into an identity-scaled `[1, 1, 1]` SI
 * `@khr3/core` `KolmoAssetBundle` with exact 15 mm clearance box colliders, revolute/fixed joints,
 * solved oleo wheel springs, `EcctrlPropellerTag` propulsion metadata, and canonical pilot seat/exit sockets.
 */
export function aircraftRigToKhrBundle(rig: BuiltVehicleRig, consumeRigRoot = false): KolmoAssetBundle {
  const { scene, objByName, chassisTarget } = prepareVehicleRig(rig.root, consumeRigRoot);
  assertSceneIdentityWorldScale(scene);

  const jointBounds = measureJointBounds(scene, rig.joints.map((j) => j.nodeName));
  const sceneTune = buildEcctrlSceneTune(rig);
  const maxSteerAngle = sceneTune.tune?.maxSteerAngle;

  const wp = new THREE.Vector3();
  const wq = new THREE.Quaternion();
  const idQuat: [number, number, number, number] = [0, 0, 0, 1];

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
    };
  });

  chassisTarget.getWorldPosition(wp);
  chassisTarget.getWorldQuaternion(wq);

  const bodies: KolmoBodySpec[] = [
    {
      nodeName: chassisTarget.name,
      ...decodeMotion({ mass: rig.mass.chassisMassKg }, true, chassisTarget.name),
      centerOfMass: [...rig.mass.centerOfMass],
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

    bodies.push({
      nodeName: j.nodeName,
      ...decodeMotion({ mass: j.massKg }, true, j.nodeName),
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
      driveTorqueWeight: wheel.driveTorqueWeight,
      tireGripFactor: wheel.tireGripFactor,
    });
  }

  const r2 = (n: number) => Math.round(n * 100) / 100;
  const solvedWheels = solveWheelLoads(activeWheelTags, rig.mass.totalMassKg);
  const wheels: EcctrlWheelTag[] = solvedWheels.map(({ tag, cornerMassKg, springK, dampingC, wheelDensity }) => {
    const sk = r2(springK);
    const dampC = r2(dampingC);
    const maxBrakeTorque = r2(cornerMassKg * 9.81 * tag.radius);
    const steerAngle = tag.steer && maxSteerAngle !== undefined ? maxSteerAngle : undefined;
    return {
      ...tag,
      rollingResistanceCoef: tag.drive ? 0.004 : 0.0002,
      springK: sk,
      dampingC: dampC,
      wheelDensity,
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
  const { sockets, socketPoses } = collectCanonicalSockets(scene, chassisTarget.name, new Set(bodies.map(b => b.object)));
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
    if (socketPoses[k]) continue;
    sockets[k] = [pos[0], pos[1], pos[2]];
    socketPoses[k] = {
      name: k,
      position: [pos[0], pos[1], pos[2]],
      quaternion: idQuat,
      parentPartName: chassisTarget.name,
    };
  }

  const { totalDynamicMass, centerOfMass } = computeAssemblyMassAndCom(bodies, activeWheelTags);

  return {
    scene,
    constructionPoints: rig.constructionPoints,
    bodies,
    wheels,
    propellers,
    sockets,
    socketPoses,
    totalDynamicMass,
    centerOfMass,
    ...(sceneTune.tune ? { tune: sceneTune.tune } : {}),
    ...(sceneTune.droneTune ? { droneTune: sceneTune.droneTune } : {}),
    ...(sceneTune.flightTune ? { flightTune: sceneTune.flightTune } : {}),
  };
}

/**
 * Synchronously builds any of the 6 procedural aircraft archetypes (`helicopter`, `quad-drone`,
 * `prop-plane`, `supersonic-jet`, `starfighter`, `jetpack`) and compiles it directly into a
 * playable `[1, 1, 1]` SI `@khr3/core` `KolmoAssetBundle`.
 */
export function compileAircraftBundle(
  archetypeId?: VehicleArchetypeId,
  loadout?: Partial<VehicleLoadout>
): KolmoAssetBundle {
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

/** Reloads exact exported bytes and verifies the complete physical flight contract via shared CAD validator. */
export async function validateFlightKhrBuffer(
  buffer: ArrayBuffer,
  rig: BuiltVehicleRig,
  sourceColliders: readonly ChassisColliderBox[],
  sceneTune: FlightSceneTune,
): Promise<GlbValidationReport> {
  const errors: string[] = validateRawGlbJointReferences(buffer);
  if (errors.length > 0) return { valid: false, errors };
  let bundle: KolmoAssetBundle | null = null;
  try {
    bundle = readKolmoBundle(await loadKhrGlb(buffer, assetMetadataOptions()));
    const { bodyByName, chassis } = validateLoadedKhrRigBodies(
      bundle,
      rig.joints.length,
      rig.mass.chassisMassKg,
      rig.mass.centerOfMass,
      false,
      errors,
    );

    if (chassis) {
      if (chassis.colliders.length !== sourceColliders.length) {
        errors.push(`Chassis collider count expected ${sourceColliders.length}, got ${chassis.colliders.length}`);
      }
      for (let i = 0; i < Math.min(chassis.colliders.length, sourceColliders.length); i++) {
        const actual = chassis.colliders[i]!;
        const expected = sourceColliders[i]!;
        if (actual.shape.type !== 'box') {
          errors.push(`Chassis collider "${expected.name}" expected box, got ${actual.shape.type}`);
          continue;
        }
        for (let axis = 0; axis < 3; axis++) {
          if (!nearScalar(actual.shape.size[axis]!, expected.size[axis]!)) {
            errors.push(`Chassis collider "${expected.name}" size[${axis}] does not match source`);
          }
          if (!nearScalar(actual.localPosition[axis]!, expected.center[axis]!)) {
            errors.push(`Chassis collider "${expected.name}" center[${axis}] does not match source`);
          }
        }
        const expectedQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(...(expected.rotation ?? [0, 0, 0])));
        const actualQ = new THREE.Quaternion(...actual.localQuaternion);
        if (Math.abs(actualQ.dot(expectedQ)) < 1 - 1e-5) {
          errors.push(`Chassis collider "${expected.name}" rotation does not match source`);
        }
      }
    }

    validateLoadedVehicleContract(
      bundle,
      bodyByName,
      {
        joints: rig.joints,
        wheels: rig.wheels,
        thrusters: rig.thrusters,
        tune: sceneTune.tune,
        droneTune: sceneTune.droneTune,
        flightTune: sceneTune.flightTune,
        normalizeJointAxis: true,
        checkWorldAnchorCoincidence: true,
        checkSpinVisual: true,
        wheelLabel: 'Landing-gear wheel',
      },
      errors,
    );
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  } finally {
    if (bundle) disposeKhrBundle(bundle);
  }
  return { valid: errors.length === 0, errors };
}
