import type { KhrJointDriveSpec } from "@khr3/core";
import type { KhrColliderSpec } from "@khr3/core/bundle";
import type { KolmoAssetBundle } from '../cad/bundle.ts';

function rounded(value: number): number {
  const result = Math.round(value * 10_000) / 10_000;
  return Object.is(result, -0) ? 0 : result;
}

function tuple(values: readonly number[]): number[] {
  return values.map(rounded);
}

function optional(value: number | undefined): number | null {
  return value === undefined ? null : rounded(value);
}

function canonicalDrive(drive: KhrJointDriveSpec) {
  return {
    type: drive.type ?? null,
    mode: drive.mode,
    axis: drive.axis ?? null,
    positionTarget: optional(drive.positionTarget),
    velocityTarget: optional(drive.velocityTarget),
    stiffness: optional(drive.stiffness),
    damping: optional(drive.damping),
    maxForce: optional(drive.maxForce),
  };
}

function canonicalCollider(collider: KhrColliderSpec) {
  const shape = collider.shape;
  return {
    type: shape.type,
    ...('borderRadius' in shape && shape.borderRadius ? { borderRadius: rounded(shape.borderRadius) } : null),
    localPosition: tuple(collider.localPosition),
    localQuaternion: tuple(collider.localQuaternion),
    friction: collider.friction ?? null,
    restitution: collider.restitution ?? null,
    ...(shape.type === 'box' ? { size: tuple(shape.size) } : null),
    ...(shape.type === 'sphere' ? { radius: rounded(shape.radius) } : null),
    ...(shape.type === 'cylinder' || shape.type === 'capsule'
      ? {
          height: rounded(shape.height),
          radiusTop: rounded(shape.radiusTop),
          radiusBottom: rounded(shape.radiusBottom),
        }
      : null),
    ...('vertices' in shape
      ? {
          vertices: tuple(Array.from(shape.vertices)),
          ...('indices' in shape ? { indices: Array.from(shape.indices) } : null),
        }
      : null),
  };
}

/** JSON-safe 1e-4 canonical form for export/load/export physical equivalence tests. */
export function canonicalPhysicsManifest(bundle: Pick<KolmoAssetBundle, 'bodies'>) {
  return {
    bodies: bundle.bodies.map((body) => ({
      nodeName: body.nodeName,
      isKinematic: body.isKinematic,
      mass: optional(body.mass),
      gravityFactor: optional(body.gravityFactor),
      centerOfMass: body.centerOfMass ? tuple(body.centerOfMass) : null,
      inertiaDiagonal: body.inertiaDiagonal ? tuple(body.inertiaDiagonal) : null,
      inertiaOrientation: body.inertiaOrientation ? tuple(body.inertiaOrientation) : null,
      localPosition: tuple(body.localPosition),
      localQuaternion: tuple(body.localQuaternion),
      role: body.role,
      colliders: body.colliders.map(canonicalCollider),
      joint: body.joint ? {
        connectedNodeName: body.joint.connectedNodeName,
        kind: body.joint.kind,
        axis: tuple(body.joint.axis),
        limits: body.joint.limits ? tuple(body.joint.limits) : null,
        anchor1: tuple(body.joint.anchor1),
        anchor2: tuple(body.joint.anchor2),
        enableCollision: body.joint.enableCollision,
        drives: (body.joint.drives.length > 0
          ? body.joint.drives
          : body.joint.drive
            ? [body.joint.drive]
            : []
        ).map(canonicalDrive),
      } : null,
    })).sort((a, b) => a.nodeName.localeCompare(b.nodeName)),
  };
}

export type CanonicalPhysicsManifest = ReturnType<typeof canonicalPhysicsManifest>;
