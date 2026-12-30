import { boxMassProperties, drivenAxis, implicitCollider, primitiveCollider } from '@khr3/cad';
import * as THREE from 'three';
import {
  DEFAULT_SI_WHEEL_DENSITY,
  computeAssemblyMassAndCom, roadSuspension,
  assertSceneIdentityWorldScale,
  type EcctrlPropellerTag,
  type EcctrlWheelTag,
  type KolmoAssetBundle,
  type KolmoBodySpec,
} from '../../cad/bundle.ts';
import {
  decodeMotion,
  computeRelativePose,
  extractMeshColliderShape,
  disposeKhrBundle,
  type KhrColliderSpec,
} from "@khr3/core";
import type { CarConfigType } from '@pinkaphant/ecctrl/vehicle';
import { buildEcctrlVehicleTune, collectCanonicalSockets, prepareVehicleRig, normalizeJointAxis, clearSharedCachedTextures } from '../../cad/index.ts';
import type { BuiltVehicleRig } from './vehicleBuilder.ts';

const VEHICLE_COL_PROPS = { friction: 0.6, restitution: 0.08 };

/** Meshes a body owns, stopping at nested bodies. Hull panels win, so cab trim stays non-solid. */
function ownedPieceMeshes(body: THREE.Object3D, isOtherBody: (o: THREE.Object3D) => boolean, pieces: BuiltVehicleRig['pieceColliders']): THREE.Mesh[] {
  const owned: THREE.Mesh[] = [];
  const walk = (o: THREE.Object3D) => {
    if (o !== body && isOtherBody(o)) return;
    if (o instanceof THREE.Mesh) owned.push(o);
    o.children.forEach(walk);
  };
  walk(body);
  const panels = owned.filter((m) => m.userData.hullPanel !== undefined || pieces.has(m.name));
  return panels.length ? panels : owned;
}

function buildCarTune(rig: BuiltVehicleRig): Partial<CarConfigType> | undefined {
  const base =
    rig.wheels.length > 0
      ? buildEcctrlVehicleTune(rig.engineHp, {
        })
      : undefined;
  return base || rig.carConfig ? { ...base, ...rig.carConfig } : undefined;
}

export function rigToKhrBundle(rig: BuiltVehicleRig, consumeRigRoot = false): KolmoAssetBundle {
  const { scene, objByName, chassisTarget } = prepareVehicleRig(rig.root, consumeRigRoot);
  assertSceneIdentityWorldScale(scene);

  const tune = buildCarTune(rig);
  const maxSteerAngle = tune?.maxSteerAngle;

  const wp = new THREE.Vector3();
  const wq = new THREE.Quaternion();

  const claimed = new Set<string>([chassisTarget.name]);

  // Give serviceable solids their own KHR mass and geometry. These fixed
  // records mount as compound colliders and come out of the chassis budget.
  const joints = [...rig.joints];
  let shellMass = rig.mass.chassisMassKg;
  for (const object of chassisTarget.children) {
    const massKg = object.userData.cadPartMassKg;
    if (!(massKg > 0)) continue;
    const name = object.name;
    if (name !== 'engine' && name !== 'radiator' && !name.startsWith('seat_') &&
        !['dashboard', 'pedals', 'steering_wheel', 'shifter', 'mirror_rearview'].includes(name)) continue;
    shellMass -= massKg;
    joints.push({
      nodeName: name, connectedNodeName: chassisTarget.name, kind: 'fixed',
      role: name === 'engine' || name === 'radiator' ? name : name.startsWith('seat_') ? 'seat' : 'static_part',
      massKg, axis: [0, 1, 0], limits: [0, 0], stiffness: 0, damping: 0, breakawayImpulseNs: 0,
    });
  }
  const bodyNames = new Set([chassisTarget.name, ...joints.map((j) => j.nodeName), ...rig.wheels.map((w) => w.name), ...rig.thrusters.map((t) => t.name)]);
  const isOtherBody = (o: THREE.Object3D) => bodyNames.has(o.name);
  const pieceColliders = (body: THREE.Object3D): KhrColliderSpec[] =>
    ownedPieceMeshes(body, isOtherBody, rig.pieceColliders).flatMap((mesh) => {
      const primitive = !rig.pieceColliders.has(mesh.name) && primitiveCollider(mesh, body);
      if (primitive) return [{ ...primitive, ...VEHICLE_COL_PROPS }];
      const { localPosition, localQuaternion } = computeRelativePose(body, mesh);
      const pieces = rig.pieceColliders.get(mesh.name) ??
        [{ shape: extractMeshColliderShape(mesh, mesh === body ? mesh.name + '_solid' : mesh.name, true), center: [0, 0, 0] as const }];
      return pieces.map(({ shape, center }) => implicitCollider({
        shape,
        localPosition: new THREE.Vector3(...center).applyQuaternion(new THREE.Quaternion(...localQuaternion))
          .add(new THREE.Vector3(...localPosition)).toArray(),
        localQuaternion,
        ...VEHICLE_COL_PROPS,
        staticFriction: VEHICLE_COL_PROPS.friction,
        dynamicFriction: VEHICLE_COL_PROPS.friction,
      }));
    });
  const chassisColliders = pieceColliders(chassisTarget);

  chassisTarget.getWorldPosition(wp);
  chassisTarget.getWorldQuaternion(wq);

  const bodies: KolmoBodySpec[] = [
    {
      nodeName: chassisTarget.name,
      ...decodeMotion({ mass: shellMass }, true, chassisTarget.name),
      localPosition: [wp.x, wp.y, wp.z],
      localQuaternion: [wq.x, wq.y, wq.z, wq.w],
      colliders: chassisColliders,
      joint: null,
      object: chassisTarget,
      role: 'chassis',
    },
  ];

  const invConnQuat = new THREE.Quaternion();
  const connPos = new THREE.Vector3();
  const anchorVec = new THREE.Vector3();
  let jointIndex = 0;

  for (const j of joints) {
    const jObj = objByName.get(j.nodeName);
    if (!jObj || claimed.has(j.nodeName)) throw new Error('Missing or duplicate body ' + j.nodeName);
    const pane = j.role === 'glass' && j.colliderSize && j.density
      ? boxMassProperties(j.colliderSize, j.density) : undefined;
    const colliders: KhrColliderSpec[] = pane ? [{
      shape:{type:'box',size:j.colliderSize!}, density:j.density,
      localPosition:[0,0,0], localQuaternion:[0,0,0,1], ...VEHICLE_COL_PROPS,
    }] : pieceColliders(jObj);
    if (!colliders.length) throw new Error('Missing collider for ' + j.nodeName);
    claimed.add(j.nodeName);

    const connName = j.connectedNodeName;
    const connObj = objByName.get(connName);
    if (!connObj) throw new Error('Missing joint owner ' + connName);
    jObj.getWorldPosition(wp);
    jObj.getWorldQuaternion(wq);
    anchorVec
      .copy(wp)
      .sub(connObj.getWorldPosition(connPos))
      .applyQuaternion(connObj.getWorldQuaternion(invConnQuat).invert());

    const unit = normalizeJointAxis(j.axis).unit;
    const isFixed = j.kind === 'fixed';
    const drive = j.kind === 'fixed' ? null : drivenAxis({...j, kind:j.kind}).drive;

    bodies.push({
      nodeName: j.nodeName,
      ...decodeMotion({ mass: j.massKg }, true, j.nodeName),
      ...(pane && { ...pane, gravityFactor:0, centerOfMass:[0,0,0] as [number,number,number] }),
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
              ...(j.kind !== 'fixed' && j.role?.startsWith('door_')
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
    if (!wObj || claimed.has(wheel.name)) throw new Error('Missing or duplicate wheel ' + wheel.name);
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

  const { sockets, socketPoses } = collectCanonicalSockets(scene, chassisTarget.name, new Set(bodies.map(b => b.object)));
  const { totalDynamicMass, centerOfMass } = computeAssemblyMassAndCom(bodies, activeWheelTags);

  // Read the authored floor independently of its collider decomposition.
  const bottom = new THREE.Box3().setFromObject(objByName.get('chassis_pan')!, true).min.y;
  const meanWheelZ =
    activeWheelTags.length > 0
      ? activeWheelTags.reduce((acc, w) => acc + w.position[2], 0) / activeWheelTags.length
      : 0;
  const wheels: EcctrlWheelTag[] = activeWheelTags.map((tag) => {
    const isFront = tag.steer || tag.position[2] >= meanWheelZ;
    const steerAngle = tag.steer && maxSteerAngle !== undefined ? maxSteerAngle : undefined;
    return {
      ...tag,
      ...roadSuspension(totalDynamicMass,activeWheelTags.length,tag.travel,bottom-tag.position[1]+tag.radius),
      wheelDensity: tag.wheelDensity ?? DEFAULT_SI_WHEEL_DENSITY,
      tireGripFactor: tag.tireGripFactor ?? 1.3,
      ...(tag.brake ? { maxBrakeTorque: tag.maxBrakeTorque ?? (isFront ? 2600 : 1800) } : {}),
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
    const propTag: EcctrlPropellerTag & { parentJointNode?: string } = {
      nodeName: thruster.name,
      object: tObj,
      position: [wp.x, wp.y, wp.z],
      quaternion: [wq.x, wq.y, wq.z, wq.w],
      maxThrust: thruster.maxThrust,
      torqueRatio: thruster.torqueRatio,
      invertThrust: thruster.invertThrust,
      invertTorque: thruster.invertTorque,
      ...(thruster.spinVisual !== undefined ? { spinVisual: thruster.spinVisual } : {}),
      ...(thruster.boostMultiplier !== undefined ? { boostMultiplier: thruster.boostMultiplier } : {}),
      ...(thruster.idleSpin !== undefined ? { idleSpin: thruster.idleSpin } : {}),
      ...(thruster.parentJointNode !== undefined ? { parentJointNode: thruster.parentJointNode } : {}),
    };
    propellers.push(propTag);
  }

  // Keep the KHR clearance rule for standalone previews. VehicleAssembly
  // scopes the shell and glazing exclusions to each connected assembly.
  const collisionFilters = [
    { collisionSystems: ['vehicleShell'] },
    { collisionSystems: ['glazing'], notCollideWithSystems: ['vehicleShell', 'glazing'] },
  ];
  for (const body of bodies) {
    const filter = body.role === 'glass' ? 1 : 0;
    for (const collider of body.colliders) collider.collisionFilter = filter;
  }
  return {
    scene,
    collisionFilters,
    bodies,
    wheels,
    propellers,
    sockets,
    socketPoses,
    totalDynamicMass,
    centerOfMass,
    ...(tune ? { tune } : {}),
  };
}

export function disposeRigBundle(bundle: KolmoAssetBundle): void {
  for (const root of [bundle.scene, ...bundle.wheels.map((w) => w.object), ...bundle.propellers.map((p) => p.object)]) {
    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh) || !obj.material) return;
      for (const mat of Array.isArray(obj.material) ? obj.material : [obj.material]) {
        clearSharedCachedTextures(mat);
      }
    });
  }
  disposeKhrBundle(bundle);
}
