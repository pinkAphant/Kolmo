import * as THREE from 'three';
import type { KhrAssetBundle, KhrColliderShape, KhrJointSpec } from '@khr3/core';

export interface ExpectedBodyManifest {
  readonly nodeName: string;
  readonly isKinematic: boolean;
  readonly colliderCount: number;
}

export interface ExpectedJointManifest {
  readonly nodeName: string;
  readonly connectedNodeName: string;
  readonly kind: KhrJointSpec['kind'];
  readonly limits: readonly [number, number] | null;
}

export interface HouseExportExpectation {
  readonly visualNodes: readonly string[];
  readonly bodies: readonly ExpectedBodyManifest[];
  readonly joints: readonly ExpectedJointManifest[];
  readonly minimumStaticColliders: number;
}

export class HouseExportValidationError extends Error {
  readonly reasons: readonly string[];

  constructor(reasons: readonly string[]) {
    super(`Invalid house export:\n${reasons.map((reason) => `- ${reason}`).join('\n')}`);
    this.name = 'HouseExportValidationError';
    this.reasons = [...reasons];
  }
}

function finiteTuple(value: readonly number[]): boolean {
  return value.every(Number.isFinite);
}

function validateShape(shape: KhrColliderShape, label: string, reasons: string[]): void {
  if (shape.type === 'box') {
    if (shape.size.length !== 3 || !finiteTuple(shape.size) || shape.size.some((value) => value <= 0)) {
      reasons.push(`${label} has invalid box dimensions.`);
    }
    return;
  }
  if (shape.type === 'sphere') {
    if (!Number.isFinite(shape.radius) || shape.radius <= 0) reasons.push(`${label} has invalid radius.`);
    return;
  }
  if (shape.type === 'cylinder' || shape.type === 'capsule') {
    const dimensions = [shape.height, shape.radiusTop, shape.radiusBottom];
    if (!finiteTuple(dimensions) || dimensions.some((value) => value <= 0)) {
      reasons.push(`${label} has invalid ${shape.type} dimensions.`);
    }
    return;
  }
  if (shape.type === 'plane') {
    if (!finiteTuple([shape.sizeX, shape.sizeZ]) || shape.sizeX <= 0 || shape.sizeZ <= 0) {
      reasons.push(`${label} has invalid plane dimensions.`);
    }
    return;
  }
  if (shape.vertices.length < 9 || !Array.from(shape.vertices).every(Number.isFinite)) {
    reasons.push(`${label} has invalid mesh vertices.`);
  }
  if (shape.type === 'trimesh' && (shape.indices.length < 3 || shape.indices.length % 3 !== 0)) {
    reasons.push(`${label} has invalid triangle indices.`);
  }
}

/** Validate the actual KHR bundle against the source author's physical expectations. */
export function validateLoadedHouseBundle(
  bundle: KhrAssetBundle,
  expectation: HouseExportExpectation,
): void {
  const reasons: string[] = [];
  bundle.scene.updateMatrixWorld(true);

  for (const name of expectation.visualNodes) {
    const node = bundle.scene.getObjectByName(name);
    if (!node) {
      reasons.push(`Expected visual node "${name}" is missing after GLB reload.`);
      continue;
    }
    let meshCount = 0;
    node.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      meshCount++;
      const position = object.geometry.getAttribute('position');
      if (!position || position.count < 3) {
        reasons.push(`Visual mesh "${object.name || name}" has fewer than three vertices.`);
        return;
      }
      for (let i = 0; i < position.count; i++) {
        if (!Number.isFinite(position.getX(i)) || !Number.isFinite(position.getY(i)) || !Number.isFinite(position.getZ(i))) {
          reasons.push(`Visual mesh "${object.name || name}" contains a non-finite vertex.`);
          break;
        }
      }
    });
    if (meshCount === 0) reasons.push(`Expected visual node "${name}" contains no mesh geometry.`);
  }

  bundle.scene.traverse((object) => {
    if (!object.matrixWorld.elements.every(Number.isFinite)) {
      reasons.push(`Scene node "${object.name || 'unnamed'}" has a non-finite world transform.`);
    }
  });

  const actualByName = new Map(bundle.bodies.map((body) => [body.nodeName, body]));
  if (actualByName.size !== bundle.bodies.length) reasons.push('Body names must be unique after GLB reload.');
  const expectedNames = new Set(expectation.bodies.map((body) => body.nodeName));
  for (const body of bundle.bodies) {
    if (!expectedNames.has(body.nodeName)) reasons.push(`Unexpected body "${body.nodeName}" after GLB reload.`);
  }

  let staticColliderCount = 0;
  for (const expected of expectation.bodies) {
    const actual = actualByName.get(expected.nodeName);
    if (!actual) {
      reasons.push(`Expected body "${expected.nodeName}" is missing after GLB reload.`);
      continue;
    }
    if (actual.isKinematic !== expected.isKinematic) {
      reasons.push(`Body "${expected.nodeName}" changed its static/dynamic mode.`);
    }
    if (actual.colliders.length !== expected.colliderCount) {
      reasons.push(
        `Body "${expected.nodeName}" has ${actual.colliders.length} colliders; expected ${expected.colliderCount}.`,
      );
    }
    if (actual.isKinematic) staticColliderCount += actual.colliders.length;
    if (!Number.isFinite(actual.mass) || (!actual.isKinematic && actual.mass <= 0)) {
      reasons.push(`Body "${actual.nodeName}" has invalid mass ${actual.mass}.`);
    }
    if (!finiteTuple(actual.centerOfMass) || !finiteTuple(actual.localPosition) || !finiteTuple(actual.localQuaternion)) {
      reasons.push(`Body "${actual.nodeName}" has non-finite transform or center of mass.`);
    }
    if (
      actual.hasExplicitInertia &&
      (!finiteTuple(actual.inertiaDiagonal) ||
        actual.inertiaDiagonal.some((value) => value < 0 || (!actual.isKinematic && value <= 0)))
    ) {
      reasons.push(`Body "${actual.nodeName}" has invalid inertia.`);
    }
    if (actual.gravityFactor !== undefined && !Number.isFinite(actual.gravityFactor)) {
      reasons.push(`Body "${actual.nodeName}" has non-finite gravity.`);
    }
    for (const [index, collider] of actual.colliders.entries()) {
      if (!finiteTuple(collider.localPosition) || !finiteTuple(collider.localQuaternion)) {
        reasons.push(`Collider ${index} on "${actual.nodeName}" has a non-finite local transform.`);
      }
      validateShape(collider.shape, `Collider ${index} on "${actual.nodeName}"`, reasons);
    }
  }
  if (staticColliderCount < expectation.minimumStaticColliders) {
    reasons.push(
      `House requires at least ${expectation.minimumStaticColliders} real static collider(s); found ${staticColliderCount}.`,
    );
  }

  const actualJoints = bundle.bodies.flatMap((body) => (body.joint ? [body.joint] : []));
  if (actualJoints.length !== expectation.joints.length) {
    reasons.push(`Loaded joint count ${actualJoints.length} does not match expected ${expectation.joints.length}.`);
  }
  const jointByName = new Map(actualJoints.map((joint) => [joint.nodeName, joint]));
  for (const expected of expectation.joints) {
    const actual = jointByName.get(expected.nodeName);
    if (!actual) {
      reasons.push(`Expected joint "${expected.nodeName}" is missing after GLB reload.`);
      continue;
    }
    if (actual.kind !== expected.kind) reasons.push(`Joint "${expected.nodeName}" changed kind.`);
    const limitsMatch =
      expected.limits === null || actual.limits === null
        ? expected.limits === actual.limits
        : Math.abs(actual.limits[0] - expected.limits[0]) < 1e-6 &&
          Math.abs(actual.limits[1] - expected.limits[1]) < 1e-6;
    if (!limitsMatch) {
      reasons.push(`Joint "${expected.nodeName}" changed limits; expected ${JSON.stringify(expected.limits)}.`);
    }
    if (actual.connectedNodeName !== expected.connectedNodeName) {
      reasons.push(
        `Joint "${expected.nodeName}" connects to "${actual.connectedNodeName}"; expected "${expected.connectedNodeName}".`,
      );
    }
  }
  for (const joint of actualJoints) {
    if (!actualByName.has(joint.nodeName) || !actualByName.has(joint.connectedNodeName)) {
      reasons.push(`Joint "${joint.nodeName}" references a missing endpoint.`);
    }
    if (joint.nodeName === joint.connectedNodeName) reasons.push(`Joint "${joint.nodeName}" cannot connect to itself.`);
    if (!finiteTuple(joint.axis) || Math.abs(Math.hypot(...joint.axis) - 1) > 1e-4) {
      reasons.push(`Joint "${joint.nodeName}" requires a unit non-zero axis.`);
    }
    if (joint.limits && (!finiteTuple(joint.limits) || joint.limits[0] > joint.limits[1])) {
      reasons.push(`Joint "${joint.nodeName}" has invalid limits.`);
    }
    const drives = joint.drives.length > 0 ? joint.drives : joint.drive ? [joint.drive] : [];
    for (const drive of drives) {
      const numeric = [drive.positionTarget, drive.velocityTarget, drive.stiffness, drive.damping, drive.maxForce]
        .filter((value): value is number => value !== undefined);
      if (!finiteTuple(numeric)) reasons.push(`Joint "${joint.nodeName}" has a non-finite drive.`);
      if ([drive.stiffness, drive.damping, drive.maxForce].some((value) => value !== undefined && value < 0)) {
        reasons.push(`Joint "${joint.nodeName}" has negative drive coefficients.`);
      }
      if (
        joint.limits &&
        drive.positionTarget !== undefined &&
        (drive.positionTarget < joint.limits[0] - 1e-6 || drive.positionTarget > joint.limits[1] + 1e-6)
      ) {
        reasons.push(`Joint "${joint.nodeName}" position target lies outside its limits.`);
      }
    }
  }

  if (reasons.length > 0) throw new HouseExportValidationError(reasons);
}
