import * as THREE from 'three';
import { loadKhrGlb, type KhrDroneConfig, type KhrFlightConfig } from '@khr3/core';
import type { CarConfigType } from '@pinkaphant/ecctrl/vehicle';
import type { BuiltVehicleRig } from './vehicleBuilder.ts';
import type { ChassisColliderBox, GlbValidationReport } from './vehicleSpecs.ts';

export interface FlightSceneTune {
  tune?: Partial<CarConfigType>;
  droneTune?: Partial<KhrDroneConfig>;
  flightTune?: Partial<KhrFlightConfig>;
}

function finiteArray(value: readonly number[], length?: number): boolean {
  return (length === undefined || value.length === length) && value.every(Number.isFinite);
}

function near(actual: number, expected: number, tolerance = 1e-5): boolean {
  return Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance * Math.max(1, Math.abs(expected));
}

function validateExpectedPayload(actual: unknown, expected: unknown, path: string, errors: string[]): void {
  if (typeof expected === 'number') {
    if (typeof actual !== 'number' || !near(actual, expected)) errors.push(`${path} expected ${expected}, got ${String(actual)}`);
    return;
  }
  if (typeof expected === 'string' || typeof expected === 'boolean' || expected === null) {
    if (actual !== expected) errors.push(`${path} expected ${String(expected)}, got ${String(actual)}`);
    return;
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) {
      errors.push(`${path} expected ${expected.length} entries`);
      return;
    }
    for (let i = 0; i < expected.length; i++) validateExpectedPayload(actual[i], expected[i], `${path}[${i}]`, errors);
    return;
  }
  if (typeof expected === 'object' && expected !== null) {
    if (typeof actual !== 'object' || actual === null) {
      errors.push(`${path} is missing`);
      return;
    }
    for (const [key, value] of Object.entries(expected)) {
      if (value !== undefined) validateExpectedPayload((actual as Record<string, unknown>)[key], value, `${path}.${key}`, errors);
    }
  }
}

function validateRawJointReferences(buffer: ArrayBuffer): string[] {
  const errors: string[] = [];
  try {
    const view = new DataView(buffer);
    if (buffer.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67) return ['Invalid GLB header'];
    const jsonLength = view.getUint32(12, true);
    if (view.getUint32(16, true) !== 0x4e4f534a || 20 + jsonLength > buffer.byteLength) return ['Invalid GLB JSON chunk'];
    const doc = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, jsonLength))) as {
      nodes?: Array<{
        name?: string;
        extensions?: { KHR_physics_rigid_bodies?: { joint?: { connectedNode?: unknown } } };
      }>;
    };
    const nodes = doc.nodes ?? [];
    for (let index = 0; index < nodes.length; index++) {
      const node = nodes[index];
      const joint = node?.extensions?.KHR_physics_rigid_bodies?.joint;
      if (!joint) continue;
      const connected = joint.connectedNode;
      if (typeof connected !== 'number' || !Number.isInteger(connected) || connected < 0 || connected >= nodes.length) {
        errors.push(`Joint "${node?.name ?? `node_${index}`}" targets missing connectedNode index ${String(connected)}`);
      }
    }
  } catch (err) {
    errors.push(`Invalid GLB JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  return errors;
}

/** Reloads exact exported bytes and verifies the complete physical flight contract. */
export async function validateFlightKhrBuffer(
  buffer: ArrayBuffer,
  rig: BuiltVehicleRig,
  sourceColliders: readonly ChassisColliderBox[],
  sceneTune: FlightSceneTune
): Promise<GlbValidationReport> {
  const errors: string[] = validateRawJointReferences(buffer);
  if (errors.length > 0) return { valid: false, errors };
  try {
    const bundle = await loadKhrGlb(new Uint8Array(buffer));
    const bodyByName = new Map(bundle.bodies.map((body) => [body.nodeName, body]));
    const chassis = bodyByName.get('Chassis') ?? bundle.bodies.find((body) => body.role === 'chassis');
    if (!chassis) errors.push('Missing KHR_physics_rigid_bodies chassis body');
    if (bundle.bodies.length !== rig.joints.length + 1) {
      errors.push(`Body count expected ${rig.joints.length + 1}, got ${bundle.bodies.length}`);
    }

    for (const body of bundle.bodies) {
      const label = `Body "${body.nodeName}"`;
      if (!Number.isFinite(body.mass) || body.mass <= 0) errors.push(`${label} has invalid mass ${String(body.mass)}`);
      if (!finiteArray(body.centerOfMass, 3)) errors.push(`${label} has non-finite center of mass`);
      if (!finiteArray(body.localPosition, 3)) errors.push(`${label} has non-finite transform position`);
      if (!finiteArray(body.localQuaternion, 4) || !near(Math.hypot(...body.localQuaternion), 1)) {
        errors.push(`${label} has an invalid transform quaternion`);
      }
      if (body.colliders.length === 0) errors.push(`${label} has no collider`);
      for (let i = 0; i < body.colliders.length; i++) {
        const collider = body.colliders[i]!;
        if (!finiteArray(collider.localPosition, 3) || !finiteArray(collider.localQuaternion, 4)) {
          errors.push(`${label} collider ${i} has a non-finite transform`);
        }
        const shape = collider.shape;
        if (shape.type === 'box' && (!finiteArray(shape.size, 3) || shape.size.some((n) => n <= 0))) {
          errors.push(`${label} collider ${i} has invalid box dimensions`);
        }
      }
    }

    if (chassis) {
      if (!near(chassis.mass, rig.mass.chassisMassKg)) errors.push(`Chassis mass expected ${rig.mass.chassisMassKg}, got ${chassis.mass}`);
      for (let i = 0; i < 3; i++) {
        if (!near(chassis.centerOfMass[i]!, rig.mass.centerOfMass[i]!)) errors.push(`Chassis centerOfMass[${i}] does not match source`);
      }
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
          if (!near(actual.shape.size[axis]!, expected.size[axis]!)) errors.push(`Chassis collider "${expected.name}" size[${axis}] does not match source`);
          if (!near(actual.localPosition[axis]!, expected.center[axis]!)) errors.push(`Chassis collider "${expected.name}" center[${axis}] does not match source`);
        }
        const expectedQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(...(expected.rotation ?? [0, 0, 0])));
        const actualQ = new THREE.Quaternion(...actual.localQuaternion);
        if (Math.abs(actualQ.dot(expectedQ)) < 1 - 1e-5) errors.push(`Chassis collider "${expected.name}" rotation does not match source`);
      }
    }

    for (const expected of rig.joints) {
      const body = bodyByName.get(expected.nodeName);
      if (!body) {
        errors.push(`Missing joint body "${expected.nodeName}"`);
        continue;
      }
      if (!body.joint) {
        errors.push(`Joint body "${expected.nodeName}" has no connected joint`);
        continue;
      }
      if (body.joint.kind !== expected.kind) errors.push(`Joint "${expected.nodeName}" kind does not match source`);
      if (body.joint.connectedNodeName !== expected.connectedNodeName) {
        errors.push(`Joint "${expected.nodeName}" expected connected node "${expected.connectedNodeName}", got "${body.joint.connectedNodeName}"`);
      }
      if (!near(body.mass, expected.massKg)) errors.push(`Joint "${expected.nodeName}" mass does not match source`);
      const expectedAxisLength = Math.hypot(...expected.axis);
      if (expectedAxisLength <= 1e-8) errors.push(`Joint "${expected.nodeName}" source axis is degenerate`);
      for (let i = 0; i < 3; i++) {
        const expectedAxis = expected.axis[i]! / expectedAxisLength;
        if (!near(body.joint.axis[i]!, expectedAxis)) errors.push(`Joint "${expected.nodeName}" axis[${i}] expected ${expectedAxis}, got ${body.joint.axis[i]}`);
      }
      const connected = bodyByName.get(body.joint.connectedNodeName);
      if (connected) {
        connected.object.updateWorldMatrix(true, false);
        body.object.updateWorldMatrix(true, false);
        const anchor1 = new THREE.Vector3(...body.joint.anchor1).applyMatrix4(connected.object.matrixWorld);
        const anchor2 = new THREE.Vector3(...body.joint.anchor2).applyMatrix4(body.object.matrixWorld);
        if (anchor1.distanceTo(anchor2) > 1e-5) errors.push(`Joint "${expected.nodeName}" exported anchors are not coincident`);
      }
      if (expected.kind !== 'fixed') {
        if (!body.joint.limits || !near(body.joint.limits[0], expected.limits[0]) || !near(body.joint.limits[1], expected.limits[1])) {
          errors.push(`Joint "${expected.nodeName}" limits do not match source`);
        }
        if (!body.joint.drive || body.joint.drive.mode !== (expected.driveMode ?? 'acceleration') || !near(body.joint.drive.stiffness ?? 0, expected.stiffness) || !near(body.joint.drive.damping ?? 0, expected.damping)) {
          errors.push(`Joint "${expected.nodeName}" drive tuning does not match source`);
        }
      }
    }

    const wheelByName = new Map(bundle.wheels.map((wheel) => [wheel.nodeName, wheel]));
    if (bundle.wheels.length !== rig.wheels.length) errors.push(`Landing-gear wheel count expected ${rig.wheels.length}, got ${bundle.wheels.length}`);
    for (const expected of rig.wheels) {
      const actual = wheelByName.get(expected.name);
      if (!actual) {
        errors.push(`Missing landing-gear wheel "${expected.name}"`);
        continue;
      }
      for (const key of ['radius', 'width', 'travel', 'sag'] as const) {
        if (!near(actual[key], expected[key])) errors.push(`Wheel "${expected.name}" ${key} does not match source`);
      }
      if (actual.steer !== expected.steer || actual.drive !== expected.drive || actual.brake !== expected.brake) {
        errors.push(`Wheel "${expected.name}" steering/drive/brake roles do not match source`);
      }
    }

    const thrusterByName = new Map(bundle.propellers.map((thruster) => [thruster.nodeName, thruster]));
    if (bundle.propellers.length !== rig.thrusters.length) errors.push(`Thruster count expected ${rig.thrusters.length}, got ${bundle.propellers.length}`);
    for (const expected of rig.thrusters) {
      const actual = thrusterByName.get(expected.name);
      if (!actual) {
        errors.push(`Missing thruster "${expected.name}"`);
        continue;
      }
      if (!near(actual.maxThrust, expected.maxThrust) || actual.maxThrust <= 0) errors.push(`Thruster "${expected.name}" maxForce does not match source`);
      if (Boolean(actual.spinVisual) !== expected.spinVisual) errors.push(`Thruster "${expected.name}" physical/visual rotor role does not match source`);
      if (!finiteArray(actual.position, 3)) errors.push(`Thruster "${expected.name}" has a non-finite position`);
    }

    if (sceneTune.tune) validateExpectedPayload(bundle.tune, sceneTune.tune, 'scene.extras.tune', errors);
    if (sceneTune.droneTune) validateExpectedPayload(bundle.droneTune, sceneTune.droneTune, 'scene.extras.droneTune', errors);
    if (sceneTune.flightTune) validateExpectedPayload(bundle.flightTune, sceneTune.flightTune, 'scene.extras.flightTune', errors);
    if (!Number.isFinite(bundle.totalDynamicMass) || bundle.totalDynamicMass <= 0) errors.push('Exported assembly has invalid total dynamic mass');
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }
  return { valid: errors.length === 0, errors };
}
