import * as THREE from 'three';
import { type KhrAssetBundle, type KhrColliderShape, type KhrJointSpec } from "@khr3/core/bundle";
import { assertSceneIdentityWorldScale } from '../cad/index.ts';
import { finiteNumberArray, nearScalar } from '@khr3/core/glb';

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

function isUnitQuaternion(q: readonly number[]): boolean {
  return finiteNumberArray(q, 4) && nearScalar(Math.hypot(q[0]!, q[1]!, q[2]!, q[3]!), 1, 1e-3);
}

function validateShape(shape: KhrColliderShape, label: string, reasons: string[]): void {
  if (shape.type === 'box') {
    if (!finiteNumberArray(shape.size, 3) || shape.size.some((value) => value <= 0)) {
      reasons.push(`${label} has invalid box dimensions.`);
    }
    return;
  }
  if (shape.type === 'sphere') {
    if (!Number.isFinite(shape.radius) || shape.radius <= 0) reasons.push(`${label} has invalid radius.`);
    return;
  }
  if (shape.type === 'cylinder' || shape.type === 'capsule') {
    if (
      !Number.isFinite(shape.height) ||
      !Number.isFinite(shape.radiusTop) ||
      !Number.isFinite(shape.radiusBottom) ||
      shape.height <= 0 ||
      shape.radiusTop <= 0 ||
      shape.radiusBottom <= 0
    ) {
      reasons.push(`${label} has invalid ${shape.type} dimensions.`);
    }
    return;
  }
  if (shape.type === 'plane') {
    if (!Number.isFinite(shape.sizeX) || !Number.isFinite(shape.sizeZ) || shape.sizeX <= 0 || shape.sizeZ <= 0) {
      reasons.push(`${label} has invalid plane dimensions.`);
    }
    return;
  }
  let verticesValid = shape.vertices.length >= 9 && shape.vertices.length % 3 === 0;
  if (verticesValid) {
    for (let i = 0; i < shape.vertices.length; i++) {
      if (!Number.isFinite(shape.vertices[i])) {
        verticesValid = false;
        break;
      }
    }
  }
  if (!verticesValid) {
    reasons.push(`${label} has invalid mesh vertices.`);
  }
  if ('indices' in shape) {
    const vertCount = Math.floor(shape.vertices.length / 3);
    let indicesValid = shape.indices.length >= 3 && shape.indices.length % 3 === 0;
    if (indicesValid) {
      for (let i = 0; i < shape.indices.length; i++) {
        const idx = shape.indices[i]!;
        if (!Number.isInteger(idx) || idx < 0 || idx >= vertCount) {
          indicesValid = false;
          break;
        }
      }
    }
    if (!indicesValid) {
      reasons.push(`${label} has invalid triangle indices.`);
    }
  }
}

/** Validate the actual KHR bundle against the source author's physical expectations. */
export function validateLoadedHouseBundle(
  bundle: KhrAssetBundle,
  expectation: HouseExportExpectation,
): void {
  const reasons: string[] = [];
  bundle.scene.updateMatrixWorld(true);
  try {
    assertSceneIdentityWorldScale(bundle.scene);
  } catch (error) {
    reasons.push(error instanceof Error ? error.message : String(error));
  }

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
    if (actual.mass !== undefined && (!Number.isFinite(actual.mass) || actual.mass < 0 || (!actual.isKinematic && actual.mass === 0))) {
      reasons.push(`Body "${actual.nodeName}" has invalid mass ${actual.mass}.`);
    }
    if ((actual.centerOfMass !== undefined && !finiteNumberArray(actual.centerOfMass, 3)) || !finiteNumberArray(actual.localPosition, 3)) {
      reasons.push(`Body "${actual.nodeName}" has non-finite transform or center of mass.`);
    }
    if (!isUnitQuaternion(actual.localQuaternion)) {
      reasons.push(`Body "${actual.nodeName}" has a non-unit or non-finite transform quaternion.`);
    }
    if (
      actual.inertiaDiagonal !== undefined &&
      (!finiteNumberArray(actual.inertiaDiagonal, 3) ||
        actual.inertiaDiagonal.some((value) => value < 0 || (!actual.isKinematic && value <= 0)))
    ) {
      reasons.push(`Body "${actual.nodeName}" has invalid inertia.`);
    }
    if (actual.inertiaOrientation !== undefined && !isUnitQuaternion(actual.inertiaOrientation)) {
      reasons.push(`Body "${actual.nodeName}" has a non-unit inertia orientation quaternion.`);
    }
    if (actual.gravityFactor !== undefined && !Number.isFinite(actual.gravityFactor)) {
      reasons.push(`Body "${actual.nodeName}" has non-finite gravity.`);
    }
    for (const [index, collider] of actual.colliders.entries()) {
      if (!finiteNumberArray(collider.localPosition, 3)) {
        reasons.push(`Collider ${index} on "${actual.nodeName}" has a non-finite local position.`);
      }
      if (!isUnitQuaternion(collider.localQuaternion)) {
        reasons.push(`Collider ${index} on "${actual.nodeName}" has a non-unit or non-finite local quaternion.`);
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
    if (!finiteNumberArray(joint.axis, 3) || !nearScalar(Math.hypot(...joint.axis), 1, 1e-4)) {
      reasons.push(`Joint "${joint.nodeName}" requires a unit non-zero axis.`);
    }
    if (joint.limits && (!finiteNumberArray(joint.limits, 2) || joint.limits[0] > joint.limits[1])) {
      reasons.push(`Joint "${joint.nodeName}" has invalid limits.`);
    }
    const drives = joint.drives.length > 0 ? joint.drives : joint.drive ? [joint.drive] : [];
    for (const drive of drives) {
      const numeric = [drive.positionTarget, drive.velocityTarget, drive.stiffness, drive.damping, drive.maxForce]
        .filter((value): value is number => value !== undefined);
      if (!finiteNumberArray(numeric)) reasons.push(`Joint "${joint.nodeName}" has a non-finite drive.`);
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
