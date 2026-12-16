import React, { useEffect, useRef } from "react";
import {
  RigidBody,
  useRapier,
  type RapierCollider,
  type RapierRigidBody,
  type RigidBodyProps,
} from "@react-three/rapier";
import { KhrValidationError } from "station-khr3";
import { assignRef } from "station-khr3/react";
import { sampleRapierHeightfield } from "@khr3/world";

export interface KhrHeightfieldProps extends Omit<RigidBodyProps, "type" | "colliders" | "ref"> {
  readonly ref?: React.Ref<RapierRigidBody>;
  readonly colliderRef?: React.Ref<RapierCollider>;
  readonly heights: Float32Array;
  readonly segments: number | readonly [nrows: number, ncols: number];
  readonly size: readonly [sizeX: number, sizeZ: number];
  readonly layout?: "row-major" | "rapier-column-major";
  readonly friction?: number;
  readonly restitution?: number;
  readonly collisionGroups?: number;
  readonly solverGroups?: number;
  readonly version?: number;
}

export function KhrHeightfield({
  ref,
  colliderRef,
  heights,
  segments,
  size,
  layout = "rapier-column-major",
  friction = 0.85,
  restitution = 0.05,
  collisionGroups,
  solverGroups,
  version = 0,
  children,
  ...rbProps
}: KhrHeightfieldProps): React.JSX.Element {
  const { rapier, world } = useRapier();
  const rbRef = useRef<RapierRigidBody | null>(null);
  const nrows = typeof segments === "number" ? segments : segments[0];
  const ncols = typeof segments === "number" ? segments : segments[1];
  const [sizeX, sizeZ] = size;

  const assignRb = (rb: RapierRigidBody | null) => {
    rbRef.current = rb;
    assignRef(ref, rb);
  };

  useEffect(() => {
    const rb = rbRef.current;
    if (!rb || world.getRigidBody(rb.handle) !== rb) return;
    const expected = (nrows + 1) * (ncols + 1);
    if (heights.length !== expected) {
      throw new KhrValidationError(
        `KhrHeightfield: expected ${expected} samples for ${nrows}x${ncols} cells, got ${heights.length}`,
      );
    }
    const desc = rapier.ColliderDesc.heightfield(
      nrows,
      ncols,
      layout === "row-major" ? sampleRapierHeightfield({
        heights, rows: nrows + 1, columns: ncols + 1, originX: 0, originZ: 0, spacing: 1,
      }) : heights,
      { x: sizeX, y: 1, z: sizeZ },
      rapier.HeightFieldFlags.FIX_INTERNAL_EDGES,
    );
    desc.setFriction(friction);
    desc.setRestitution(restitution);
    if (collisionGroups !== undefined) desc.setCollisionGroups(collisionGroups);
    if (solverGroups !== undefined || collisionGroups !== undefined) {
      desc.setSolverGroups(solverGroups ?? collisionGroups!);
    }
    const col = world.createCollider(desc, rb);
    assignRef(colliderRef, col);
    return () => {
      assignRef(colliderRef, null);
      if (world.getCollider(col.handle) === col) {
        world.removeCollider(col, false);
      }
    };
  }, [
    rapier,
    world,
    heights,
    nrows,
    ncols,
    sizeX,
    sizeZ,
    layout,
    friction,
    restitution,
    collisionGroups,
    solverGroups,
    version,
    colliderRef,
  ]);

  return (
    <RigidBody ref={assignRb} type="fixed" colliders={false} {...rbProps}>
      {children}
    </RigidBody>
  );
}
