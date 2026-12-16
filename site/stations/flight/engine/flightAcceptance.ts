import * as THREE from 'three';
import type { World } from '@dimforge/rapier3d-compat';
import { computeLumpedMassProps, type KhrAssetBundle } from 'station-khr3';
import { solveWheelLoads, type KhrVehicleJointsHandle } from 'station-khr3/vehicle';
import type { EcctrlVehicleHandle } from '@pinkaphant/ecctrl/vehicle';
import type { BuiltVehicleRig } from './vehicleBuilder';

export interface FlightAcceptanceContext {
  vehicle: EcctrlVehicleHandle;
  joints: KhrVehicleJointsHandle;
  rig: BuiltVehicleRig;
  bundle: KhrAssetBundle;
  world: World;
  scene: THREE.Scene;
  nozzleExitOffsets: ReadonlyMap<string, number>;
}

const vector = (value: { x: number; y: number; z: number }) => ({ x: value.x, y: value.y, z: value.z });

/** On-demand development snapshot. No objects are allocated by the production frame loop. */
export function createFlightAcceptanceSnapshot(context: FlightAcceptanceContext) {
  const { vehicle: v, joints: j, rig, bundle, world, scene, nozzleExitOffsets } = context;
  const body = v.body;
  const position = body.translation();
  const velocity = body.linvel();
  const angularVelocity = body.angvel();
  const rotation = body.rotation();
  const quaternion = new THREE.Quaternion(rotation.x, rotation.y, rotation.z, rotation.w);
  const origin = new THREE.Vector3(position.x, position.y, position.z);
  const worldCom = body.worldCom();
  const comOrigin = new THREE.Vector3(worldCom.x, worldCom.y, worldCom.z);
  const comVelocity = new THREE.Vector3(velocity.x, velocity.y, velocity.z);
  const angular = new THREE.Vector3(angularVelocity.x, angularVelocity.y, angularVelocity.z);
  const chassisCom = computeLumpedMassProps(bundle.bodies.filter((part) => !part.isKinematic && part.joint === null))?.com ?? [0, 0, 0];
  const expectedBodyWorld = (local: readonly number[]) =>
    new THREE.Vector3(local[0], local[1], local[2]).applyQuaternion(quaternion).add(origin);
  const expectedWorld = (local: readonly number[]) => expectedBodyWorld([
    local[0] - chassisCom[0], local[1] - chassisCom[1], local[2] - chassisCom[2],
  ]);
  const solvedWheels = solveWheelLoads(bundle.wheels, bundle.totalDynamicMass, bundle.centerOfMass, 0.7, 9.81);
  const solvedWheelByName = new Map(solvedWheels.map((wheel) => [wheel.tag.nodeName, wheel]));

  const wheels = Array.from(v.wheelsInfo.values(), (ref) => {
    const wheel = ref.current;
    const travel = wheel.rayLength ?? 0;
    const expected = solvedWheelByName.get(wheel.name ?? '');
    const attachmentError = expected ? expectedWorld(expected.mountPos).distanceTo(wheel.rayPos) : Infinity;
    const suspensionDistance = wheel.rayHit ? wheel.rayPos.distanceTo(wheel.supPos) : null;
    const trueComVelocity = comVelocity.clone().add(angular.clone().cross(wheel.rayPos.clone().sub(comOrigin)));
    return {
      name: wheel.name ?? '',
      enable: wheel.enable,
      contact: wheel.rayHit !== null,
      radius: wheel.rayShapeR,
      travel,
      compression: suspensionDistance === null ? 0 : travel - suspensionDistance,
      attachmentError,
      hitPosition: vector(wheel.rayHitPos),
      supportImpulse: wheel.floatImp.length(),
      rayOriginVelocity: vector(wheel.rayOriginVel),
      dampingVelocity: vector(wheel.rayHitPointVel),
      springK: wheel.springK,
      dampingC: wheel.dampingC,
      rayUpDirection: vector(wheel.rayUpDir),
      trueComVelocity: vector(trueComVelocity),
      comVelocityError: trueComVelocity.distanceTo(wheel.rayOriginVel),
      floatImpulse: vector(wheel.floatImp),
      lngFrictionImpulse: vector(wheel.lngFricImp),
      latFrictionImpulse: vector(wheel.latFricImp),
    };
  });

  const propellerTags = new Map(bundle.propellers.map((tag) => [tag.nodeName, tag]));
  const propellers = Array.from(v.propellersInfo.values(), (ref) => {
    const propeller = ref.current;
    const tag = propellerTags.get((propeller.name ?? ''));
    // Mixer world telemetry is intentionally stale for disabled propellers. The
    // authored local transform remains valid and follows the current body pose.
    const worldPosition = expectedBodyWorld(propeller.thrustPos.toArray());
    const worldDirection = propeller.thrustDir.clone().applyQuaternion(quaternion).normalize();
    const attachmentError = tag ? expectedWorld(tag.position).distanceTo(worldPosition) : Infinity;
    const spinParent = tag?.object.parent?.parent;
    return {
      name: (propeller.name ?? ''),
      enable: propeller.enable !== false,
      spinVisual: tag?.spinVisual !== false,
      maxThrust: propeller.maxThrust ?? 0,
      forcePotential: { x: propeller.lx, y: propeller.ly, z: propeller.lz },
      torquePotential: { x: propeller.ax, y: propeller.ay, z: propeller.az },
      finalThrottle: propeller.finalThrottle,
      thrustImpulseMagnitude: propeller.thrustImpulse.length(),
      torqueImpulseMagnitude: propeller.torqueImpulse.length(),
      attachmentError,
      spinAngle: spinParent?.rotation.y ?? 0,
      worldPosition: vector(worldPosition),
      worldDirection: vector(worldDirection),
    };
  });

  const joints = j.jointNames.map((name) => {
    const part = j.getBody(name);
    const source = rig.partsByName.get(name);
    const hingeError = part && source ? expectedWorld(source.position.toArray()).distanceTo(part.translation()) : Infinity;
    return {
      name,
      angle: j.getJointAngle(name),
      hingeError,
      position: part ? vector(part.translation()) : null,
    };
  });

  const contactHandles = new Set<number>();
  const attachedPartByBodyHandle = new Map<number, string>();
  for (const name of j.jointNames) {
    const part = j.getBody(name);
    if (part) attachedPartByBodyHandle.set(part.handle, name);
  }
  const contacts: Array<{
    chassisColliderHandle: number;
    otherColliderHandle: number;
    otherBodyHandle: number | null;
    attachedPart: string | null;
    otherBodyPosition: ReturnType<typeof vector> | null;
    otherBodyUserData: unknown;
    otherCollisionGroups: number;
    manifoldContacts: number;
    solverContacts: number;
    contactImpulse: number;
  }> = [];
  for (let index = 0; index < body.numColliders(); index++) {
    const chassisCollider = body.collider(index);
    world.contactPairsWith(chassisCollider, (other) => {
      const otherBody = other.parent();
      let manifoldContacts = 0;
      let solverContacts = 0;
      let contactImpulse = 0;
      world.contactPair(chassisCollider, other, (manifold) => {
        manifoldContacts += manifold.numContacts();
        solverContacts += manifold.numSolverContacts();
        for (let i = 0; i < manifold.numContacts(); i++) contactImpulse += Math.abs(manifold.contactImpulse(i));
      });
      if (solverContacts > 0 && otherBody?.handle !== body.handle) contactHandles.add(other.handle);
      contacts.push({
        chassisColliderHandle: chassisCollider.handle,
        otherColliderHandle: other.handle,
        otherBodyHandle: otherBody?.handle ?? null,
        attachedPart: otherBody ? attachedPartByBodyHandle.get(otherBody.handle) ?? null : null,
        otherBodyPosition: otherBody ? vector(otherBody.translation()) : null,
        otherBodyUserData: otherBody?.userData ?? null,
        otherCollisionGroups: other.collisionGroups(),
        manifoldContacts,
        solverContacts,
        contactImpulse,
      });
    });
  }

  const rotationMatrix = new THREE.Matrix4().makeRotationFromQuaternion(quaternion);
  const e = rotationMatrix.elements;
  let chassisClearance = Infinity;
  for (const collider of rig.chassisColliders) {
    const center = expectedWorld(collider.center);
    const halfY = 0.5 * (
      Math.abs(e[1]) * collider.size[0] +
      Math.abs(e[5]) * collider.size[1] +
      Math.abs(e[9]) * collider.size[2]
    );
    chassisClearance = Math.min(chassisClearance, center.y - halfY);
  }

  const plumeRing = scene.getObjectByName('ThrusterPlumeRing') as THREE.InstancedMesh | undefined;
  const sparkMesh = scene.getObjectByName('ThrusterSparkInstances') as THREE.InstancedMesh | undefined;
  const plumes = [];
  let slot = 0;
  for (const ref of v.propellersInfo.values()) {
    const propeller = ref.current;
    if (propeller.enable === false) continue;
    if (propeller.worldThrustDir.lengthSq() <= 0.25 && propeller.thrustDir.lengthSq() <= 0.25) continue;
    const tag = propellerTags.get((propeller.name ?? ''));
    if (tag?.spinVisual === false) {
      const exitOffset = nozzleExitOffsets.get((propeller.name ?? '')) ?? 0;
      const worldPosition = expectedBodyWorld(propeller.thrustPos.toArray());
      const worldDirection = propeller.thrustDir.clone().applyQuaternion(quaternion).normalize();
      const expectedExit = worldDirection.multiplyScalar(exitOffset).add(worldPosition);
      const matrix = plumeRing?.instanceMatrix.array;
      const ringPosition = matrix && slot < plumeRing!.count
        ? new THREE.Vector3(matrix[slot * 16 + 12], matrix[slot * 16 + 13], matrix[slot * 16 + 14])
        : new THREE.Vector3(Infinity, Infinity, Infinity);
      plumes.push({
        name: (propeller.name ?? ''),
        exitOffset,
        exitError: expectedExit.distanceTo(ringPosition),
        expectedExit: vector(expectedExit),
        ringPosition: vector(ringPosition),
      });
    }
    slot++;
  }

  let activeSparks = 0;
  if (sparkMesh) {
    const matrices = sparkMesh.instanceMatrix.array;
    for (let index = 0; index < sparkMesh.count; index++) {
      if (Math.abs(matrices[index * 16]) > 1e-8) activeSparks++;
    }
  }

  const mast = rig.root.getObjectByName('rotor_mast') as THREE.Mesh | undefined;
  let rotorMastError: number | null = null;
  if (mast) {
    if (!mast.geometry.boundingBox) mast.geometry.computeBoundingBox();
    const mastTop = mast.position.clone();
    mastTop.y += mast.geometry.boundingBox?.max.y ?? 0;
    const mainRotor = propellers.find((propeller) => propeller.name === 'main_rotor');
    if (mainRotor) rotorMastError = expectedWorld(mastTop.toArray()).distanceTo(new THREE.Vector3(
      mainRotor.worldPosition.x,
      mainRotor.worldPosition.y,
      mainRotor.worldPosition.z,
    ));
  }

  const tailRotor = propellers.find((propeller) => (propeller.name ?? '') === 'tail_rotor') ?? null;
  return {
    archetype: rig.archetype ?? null,
    rootName: rig.root.name,
    position: vector(position),
    velocity: vector(velocity),
    angularVelocity: vector(angularVelocity),
    controllerAngularVelocity: vector(v.currAngVel),
    droneTune: bundle.droneTune ?? null,
    flightTune: bundle.flightTune ?? null,
    gravityScale: body.gravityScale(),
    mass: body.mass(),
    centerOfMass: vector(body.localCom()),
    principalInertia: vector(body.principalInertia()),
    flaps: { left: j.getJointAngle('flap_l'), right: j.getJointAngle('flap_r') },
    flapPositions: { left: j.getBody('flap_l')?.translation(), right: j.getBody('flap_r')?.translation() },
    flapDrives: { left: j.getJointRuntime('flap_l')?.drive, right: j.getJointRuntime('flap_r')?.drive },
    wheels,
    propellers,
    joints,
    plumes,
    activeSparks,
    input: {
      ...v.input,
      joystickL: v.input.joystickL ? { ...v.input.joystickL } : undefined,
      joystickR: v.input.joystickR ? { ...v.input.joystickR } : undefined,
    },
    contacts,
    chassisContacts: contactHandles.size,
    chassisClearance,
    rotorMastError,
    tailRotor,
  };
}

export type FlightAcceptanceSnapshot = ReturnType<typeof createFlightAcceptanceSnapshot>;
