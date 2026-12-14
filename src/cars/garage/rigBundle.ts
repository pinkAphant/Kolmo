import * as THREE from 'three';
import {
  ATTACHED_PANEL_INTERACTION_GROUPS,
  assertSceneIdentityWorldScale,
  computeRelativePose,
  extractMeshColliderShape,
  disposeKhrBundle,
  solveWheelLoads,
  type EcctrlPropellerTag,
  type EcctrlWheelTag,
  type KhrAssetBundle,
  type KhrBodySpec,
  type KhrColliderSpec,
  type KhrJointDriveSpec,
} from '@khr3/core';
import type { CarConfigType } from '@pinkaphant/ecctrl/vehicle';
import { buildEcctrlVehicleTune, isSharedCachedTexture } from '../../cad/index.ts';
import { W16_QUAD_TURBO_TORQUE_CURVE, STREET_DRIFT_COUNTERSTEER_CURVE } from '../curves.ts';
import type { BuiltVehicleRig } from './vehicleBuilder.ts';

const SOCKET_PREFIX_RE = /^(?:socket|ik)_(.+)$/i;
const VEHICLE_COL_PROPS = { friction: 0.6, restitution: 0.08 };

/** Meshes a body owns, stopping at nested bodies. Hull panels win, so cab trim stays non-solid. */
function ownedPieceMeshes(body: THREE.Object3D, isOtherBody: (o: THREE.Object3D) => boolean): THREE.Mesh[] {
  const owned: THREE.Mesh[] = [];
  const walk = (o: THREE.Object3D) => {
    if (o !== body && isOtherBody(o)) return;
    if (o instanceof THREE.Mesh) owned.push(o);
    o.children.forEach(walk);
  };
  walk(body);
  const panels = owned.filter((m) => m.userData.hullPanel !== undefined);
  return panels.length ? panels : owned;
}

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

function buildCarTune(rig: BuiltVehicleRig): Partial<CarConfigType> | undefined {
  const base =
    rig.wheels.length > 0
      ? buildEcctrlVehicleTune(rig.engineHp, {
          engineTorqueCurveData: W16_QUAD_TURBO_TORQUE_CURVE,
          steerAngleCurveData: STREET_DRIFT_COUNTERSTEER_CURVE,
        })
      : undefined;
  return base || rig.carConfig ? { ...base, ...rig.carConfig } : undefined;
}

export function rigToKhrBundle(rig: BuiltVehicleRig, consumeRigRoot = false): KhrAssetBundle {
  const scene = consumeRigRoot ? rig.root : rig.root.clone(true);
  if (!consumeRigRoot) {
    const geoMap = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
    const matMap = new Map<THREE.Material, THREE.Material>();
    scene.traverse((obj) => {
      if ((obj as THREE.SpotLight).isSpotLight === true) {
        const spot = obj as THREE.SpotLight;
        const childTarget = spot.children.find((c) => c.position.z === -1 && c.position.x === 0);
        if (childTarget) spot.target = childTarget;
      }
      if (!(obj instanceof THREE.Mesh)) return;
      let geoHit = geoMap.get(obj.geometry);
      if (!geoHit) {
        const next: THREE.BufferGeometry = obj.geometry.clone();
        geoMap.set(obj.geometry, next);
        geoHit = next;
      }
      obj.geometry = geoHit;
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
  scene.updateMatrixWorld(true);
  assertSceneIdentityWorldScale(scene);

  const tune = buildCarTune(rig);
  const maxSteerAngle = tune?.maxSteerAngle;

  let chassisObj: THREE.Object3D | null = null;
  const objByName = new Map<string, THREE.Object3D>();
  const sockets: Record<string, [number, number, number]> = Object.create(null);
  const wp = new THREE.Vector3();
  const wq = new THREE.Quaternion();

  scene.traverse((obj) => {
    if (obj.name && !objByName.has(obj.name)) objByName.set(obj.name, obj);
    if (obj.name === 'Chassis' && !chassisObj) chassisObj = obj;
    const sockMatch = obj.name ? SOCKET_PREFIX_RE.exec(obj.name) : null;
    if (sockMatch) {
      obj.getWorldPosition(wp);
      sockets[sockMatch[1]!] = [wp.x, wp.y, wp.z];
    }
  });

  const chassisTarget: THREE.Object3D = chassisObj ?? scene;
  if (!chassisTarget.name) chassisTarget.name = 'Chassis';

  const claimed = new Set<string>([chassisTarget.name]);

  const bodyNames = new Set([chassisTarget.name, ...rig.joints.map((j) => j.nodeName), ...rig.wheels.map((w) => w.name), ...rig.thrusters.map((t) => t.name)]);
  const isOtherBody = (o: THREE.Object3D) => bodyNames.has(o.name);
  const pieceColliders = (body: THREE.Object3D, collisionGroups?: number): KhrColliderSpec[] =>
    ownedPieceMeshes(body, isOtherBody).map((mesh) => ({
      shape: extractMeshColliderShape(mesh, mesh.name, true),
      ...computeRelativePose(body, mesh),
      friction: VEHICLE_COL_PROPS.friction,
      staticFriction: VEHICLE_COL_PROPS.friction,
      dynamicFriction: VEHICLE_COL_PROPS.friction,
      restitution: VEHICLE_COL_PROPS.restitution,
      ...(collisionGroups === undefined ? {} : { collisionGroups }),
    }));
  const chassisColliders = pieceColliders(chassisTarget);

  chassisTarget.getWorldPosition(wp);
  chassisTarget.getWorldQuaternion(wq);

  const bodies: KhrBodySpec[] = [
    {
      nodeName: chassisTarget.name,
      isKinematic: false,
      hasExplicitMotion: true,
      hasExplicitCom: false,
      hasExplicitInertia: false,
      hasExplicitInertiaOrientation: false,
      mass: rig.mass.chassisMassKg,
      centerOfMass: [0, 0, 0],
      inertiaDiagonal: [0, 0, 0],
      inertiaOrientation: [0, 0, 0, 1],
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

  for (const j of rig.joints) {
    const jObj = objByName.get(j.nodeName);
    if (!jObj || claimed.has(j.nodeName)) continue;
    const colliders = pieceColliders(jObj, ATTACHED_PANEL_INTERACTION_GROUPS);
    if (!colliders.length) continue;
    claimed.add(j.nodeName);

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
          mode: 'acceleration',
          axis: primary,
          positionTarget: 0,
          velocityTarget: 0,
          stiffness: j.stiffness,
          damping: j.damping,
        };

    bodies.push({
      nodeName: j.nodeName,
      isKinematic: false,
      hasExplicitMotion: true,
      hasExplicitCom: false,
      hasExplicitInertia: false,
      hasExplicitInertiaOrientation: false,
      mass: j.massKg,
      centerOfMass: [0, 0, 0],
      inertiaDiagonal: [0, 0, 0],
      inertiaOrientation: [0, 0, 0, 1],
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
  const centerOfMass: [number, number, number] = [comWorld.x, comWorld.y, comWorld.z];

  const r2 = (n: number) => Math.round(n * 100) / 100;
  // Use the vehicle's geometric composite centroid for realistic front/rear static axle load distribution.
  const solvedWheels = solveWheelLoads(activeWheelTags, totalDynamicMass, rig.mass.centerOfMass);
  const wheels: EcctrlWheelTag[] = solvedWheels.map(({ tag, cornerMassKg, springK, dampingC }) => {
    const sk = r2(springK);
    const dampC = r2(dampingC);
    const maxBrakeTorque = r2(cornerMassKg * 9.81 * tag.radius);
    const steerAngle = tag.steer && maxSteerAngle !== undefined ? maxSteerAngle : undefined;
    return {
      ...tag,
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

  return {
    scene,
    bodies,
    wheels,
    propellers,
    sockets,
    socketPoses: {},
    totalDynamicMass,
    centerOfMass,
    ...(tune ? { tune } : {}),
  };
}

type StandardTextureSlot =
  | 'map'
  | 'roughnessMap'
  | 'metalnessMap'
  | 'normalMap'
  | 'emissiveMap'
  | 'aoMap'
  | 'bumpMap'
  | 'alphaMap';

type PhysicalTextureSlot =
  | 'clearcoatMap'
  | 'clearcoatRoughnessMap'
  | 'clearcoatNormalMap'
  | 'sheenColorMap'
  | 'sheenRoughnessMap'
  | 'specularColorMap'
  | 'specularIntensityMap';

const STANDARD_TEXTURE_SLOTS: readonly StandardTextureSlot[] = [
  'map',
  'roughnessMap',
  'metalnessMap',
  'normalMap',
  'emissiveMap',
  'aoMap',
  'bumpMap',
  'alphaMap',
];

const PHYSICAL_TEXTURE_SLOTS: readonly PhysicalTextureSlot[] = [
  'clearcoatMap',
  'clearcoatRoughnessMap',
  'clearcoatNormalMap',
  'sheenColorMap',
  'sheenRoughnessMap',
  'specularColorMap',
  'specularIntensityMap',
];

function clearSharedCachedTextures(mat: THREE.Material): void {
  if (mat instanceof THREE.MeshStandardMaterial) {
    for (const slot of STANDARD_TEXTURE_SLOTS) {
      const tex = mat[slot];
      if (tex && isSharedCachedTexture(tex)) {
        mat[slot] = null;
      }
    }
    if (mat instanceof THREE.MeshPhysicalMaterial) {
      for (const slot of PHYSICAL_TEXTURE_SLOTS) {
        const tex = mat[slot];
        if (tex && isSharedCachedTexture(tex)) {
          mat[slot] = null;
        }
      }
    }
    return;
  }
  if (
    mat instanceof THREE.MeshBasicMaterial ||
    mat instanceof THREE.MeshLambertMaterial ||
    mat instanceof THREE.MeshPhongMaterial
  ) {
    if (mat.map && isSharedCachedTexture(mat.map)) mat.map = null;
    if (mat.alphaMap && isSharedCachedTexture(mat.alphaMap)) mat.alphaMap = null;
    if (mat.aoMap && isSharedCachedTexture(mat.aoMap)) mat.aoMap = null;
  }
}

export function disposeRigBundle(bundle: KhrAssetBundle): void {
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
