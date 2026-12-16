import * as THREE from "three";
import type { Vec3 } from "./cad/types.js";
import type { ControlMode } from "./telemetry.js";
import type { VesselPose } from "./vesselPhysics.js";
import type { VesselRig } from "./vessels/types.js";

export type BoardingAction = "board" | "helm" | "leave-helm" | "disembark" | "rejected";
export interface BoardingTransition { action: BoardingAction; mode: ControlMode; anchor: Vec3 }

export function resolveBoardingTransition(mode: ControlMode, rig: VesselRig, playerLocal: Vec3): BoardingTransition {
  if (!rig.spec.boardable || !rig.anchors.board || !rig.anchors.exit) return { action: "rejected", mode: "drive", anchor: [0, 0, 0] };
  if (mode === "drive") return { action: "board", mode: "deck", anchor: rig.anchors.board };
  if (mode === "helm") return { action: "leave-helm", mode: "deck", anchor: rig.anchors.helmStanding ?? rig.anchors.board };
  const helmTarget = rig.anchors.helmStanding ?? rig.anchors.helm;
  if (rig.anchors.helm && helmTarget) {
    const distance = Math.hypot(...helmTarget.map((value, axis) => value - playerLocal[axis]!));
    if (distance <= 1.65) return { action: "helm", mode: "helm", anchor: rig.anchors.helm };
  }
  return { action: "disembark", mode: "drive", anchor: rig.anchors.exit };
}

const scratchPoint = new THREE.Vector3();
const scratchOffset = new THREE.Vector3();
const scratchQuaternion = new THREE.Quaternion();

export function anchorWorldPosition(anchor: Vec3, pose: VesselPose): Vec3 {
  scratchQuaternion.set(pose.rotation[0], pose.rotation[1], pose.rotation[2], pose.rotation[3]);
  scratchOffset.set(pose.position[0], pose.position[1], pose.position[2]);
  scratchPoint.set(anchor[0], anchor[1], anchor[2]).applyQuaternion(scratchQuaternion).add(scratchOffset);
  return [scratchPoint.x, scratchPoint.y, scratchPoint.z];
}

export const PLAYER_FOOT_TO_CENTER = 0.91;

export function vesselLocalPosition(world: Vec3, pose: VesselPose): Vec3 {
  scratchQuaternion.set(pose.rotation[0], pose.rotation[1], pose.rotation[2], pose.rotation[3]).invert();
  scratchOffset.set(pose.position[0], pose.position[1], pose.position[2]);
  scratchPoint.set(world[0], world[1], world[2]).sub(scratchOffset).applyQuaternion(scratchQuaternion);
  return [scratchPoint.x, scratchPoint.y, scratchPoint.z];
}

export function playerLocalFromBodyCenter(worldCenter: Vec3, pose: VesselPose): Vec3 {
  const local = vesselLocalPosition(worldCenter, pose);
  return [local[0], local[1] - PLAYER_FOOT_TO_CENTER, local[2]];
}
