import { normalizeJointAxis } from "@khr3/cad";
import * as THREE from 'three';
import { computeAssemblyMassAndCom, solveWheelLoads } from "@khr3/cad/mechanics";
import { assertSceneIdentityWorldScale, type EcctrlPropellerTag, type EcctrlWheelTag, type KolmoAssetBundle, type KolmoBodySpec, type FlightConfig } from '../cad/bundle.ts';
import { type KhrJointDriveSpec } from "@khr3/core";
import { loadKhrGlb, disposeKhrBundle, type KhrColliderSpec } from "@khr3/core/bundle";
import { decodeMotion } from "@khr3/core/glb";
import { ensureHeadlessFileReader } from "@khr3/core/headless";
import { readKolmoBundle, assetMetadataOptions } from '../cad/vehicleGlb.ts';
import { type DroneConfigType } from '@pinkaphant/ecctrl/vehicle';
import type { CarConfigType } from '@pinkaphant/ecctrl/vehicle';
import {
  DEFAULT_LOADOUT,
  type ExportForwardAxis,
  type GlbValidationReport,
  type VehicleArchetypeId,
  type VehicleLoadout,
} from './vehicleSpecs.ts';
import { buildProceduralVehicle, type BuiltVehicleRig } from './vehicleBuilder.ts';
import { bakeFlatNormalsForExport } from '@khr3/cad/finish';
import {
    buildEcctrlVehicleTune,
    collectCanonicalSockets,
    prepareVehicleRig,
    validateLoadedKhrRigBodies,
    validateLoadedVehicleContract,
} from '../cad/index.ts';
import { exportVehicleAssembly } from '../cad/vehicleExport.ts';
import { nearScalar, validateRawGlbJointReferences } from '@khr3/core/glb';
import { pieceColliders } from '../cad/pieceColliders.ts';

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
  const bundle = aircraftRigToKhrBundle({ ...rig, root: clone }, true);
  if (forwardAxis === '-Z') clone.rotation.y = Math.PI;
  const baked = bakeFlatNormalsForExport(clone, { sanitizeMaterials: true, stripProceduralTextures: true });
  try {
    const sceneTune = buildEcctrlSceneTune(rig);
    const buffer = await exportVehicleAssembly(bundle);
    return { buffer, validation: await validateFlightKhrBuffer(buffer, rig, bundle.bodies[0]!.colliders, sceneTune) };
  } finally {
    for (const g of baked.geometries) g.dispose();
    for (const m of baked.materials) m.dispose();
  }
}

export const exportAircraftGlb = exportVehicleGlb;


/**
 * Synchronously compiles a `BuiltVehicleRig` directly into an identity-scaled `[1, 1, 1]` SI
 * `@khr3/core` `KolmoAssetBundle` with colliders from each body's own CAD solids, revolute/fixed joints,
 * solved oleo wheel springs, `EcctrlPropellerTag` propulsion metadata, and canonical pilot seat/exit sockets.
 */
export function aircraftRigToKhrBundle(rig: BuiltVehicleRig, consumeRigRoot = false): KolmoAssetBundle {
  const { scene, objByName, chassisTarget } = prepareVehicleRig(rig.root, consumeRigRoot);
  assertSceneIdentityWorldScale(scene);

  const sceneTune = buildEcctrlSceneTune(rig);
  const maxSteerAngle = sceneTune.tune?.maxSteerAngle;

  const wp = new THREE.Vector3();
  const wq = new THREE.Quaternion();
  const idQuat: [number, number, number, number] = [0, 0, 0, 1];

  // Every body collides as its own CAD solids, the way the car garage exports them.
  const bodyNames = new Set([chassisTarget.name, ...rig.joints.map((j) => j.nodeName), ...rig.wheels.map((w) => w.name), ...rig.thrusters.map((t) => t.name)]);
  const isOtherBody = (o: THREE.Object3D) => bodyNames.has(o.name);
  const solids = (body: THREE.Object3D): KhrColliderSpec[] => {
    const colliders = pieceColliders(body, isOtherBody, VEHICLE_COL_PROPS);
    if (!colliders.length) throw new Error('Missing collider for ' + body.name);
    return colliders;
  };
  const chassisColliders = solids(chassisTarget);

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
    claimed.add(j.nodeName);
    const colliders = solids(jObj);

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
 * unit-scale `[1, 1, 1]` SI `@khr3/core` `KolmoAssetBundle`.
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
/** A hull's distinct points. A reloaded mesh hull can list a vertex once per face corner. */
function hullPoints(vertices: ArrayLike<number>): Set<string> {
  const points = new Set<string>();
  for (let i = 0; i < vertices.length; i += 3) {
    points.add([0, 1, 2].map((axis) => Math.round(vertices[i + axis]! * 1e5)).join());
  }
  return points;
}

/** Same shape type and the same dimensions or hull points. The mesh node a hull names is not geometry. */
function sameGeometry(a: KhrColliderSpec['shape'], b: KhrColliderSpec['shape']): boolean {
  if (a.type !== b.type) return false;
  if (a.type === 'convexHull' && b.type === 'convexHull') {
    const mine = hullPoints(a.vertices), theirs = hullPoints(b.vertices);
    return mine.size === theirs.size && [...mine].every((point) => theirs.has(point));
  }
  const fields = (shape: KhrColliderSpec['shape']) =>
    Object.entries(shape).filter(([key]) => key !== 'type' && key !== 'meshNodeName');
  const other = new Map(fields(b));
  const own = fields(a);
  if (own.length !== other.size) return false;
  return own.every(([key, value]) => {
    const theirs = other.get(key);
    if (typeof value === 'number') return typeof theirs === 'number' && nearScalar(value, theirs);
    if (ArrayBuffer.isView(value) || Array.isArray(value)) {
      const mine = Array.from(value as ArrayLike<number>), match = Array.from(theirs as ArrayLike<number>);
      return mine.length === match.length && mine.every((v, i) => nearScalar(v, match[i]!));
    }
    return value === theirs;
  });
}

export async function validateFlightKhrBuffer(
  buffer: ArrayBuffer,
  rig: BuiltVehicleRig,
  sourceColliders: readonly KhrColliderSpec[],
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
      // The GLB may list a body's colliders in another order, so each source collider claims its own match.
      const unmatched = [...chassis.colliders];
      for (const expected of sourceColliders) {
        const expectedQ = new THREE.Quaternion(...expected.localQuaternion);
        const found = unmatched.findIndex((actual) => sameGeometry(actual.shape, expected.shape) &&
          actual.localPosition.every((v, axis) => nearScalar(v, expected.localPosition[axis]!)) &&
          Math.abs(new THREE.Quaternion(...actual.localQuaternion).dot(expectedQ)) >= 1 - 1e-5);
        if (found < 0) {
          errors.push(`Chassis ${expected.shape.type} collider at ${expected.localPosition.map((v) => v.toFixed(3)).join(", ")} does not match source`);
        } else unmatched.splice(found, 1);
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
