import * as THREE from "three";
import {
  BuoyancySolver,
  Submerged,
  buildCells,
  cellSubmerged,
  uniformGravity,
  type WaterSurface,
  type WaterSurfaceSample,
} from "../water/index.ts";
import type { Vec3 } from "../cad/index.ts";
import type { DisplacementCell, ThrusterSpec, VesselRig } from "./vessels/types.ts";

export const WATER_DT = 1 / 60;
export const WATER_GRAVITY = uniformGravity(0, -9.81, 0);
export type VesselQuaternion = [number, number, number, number];
export interface VesselPose {
  position: Vec3;
  rotation: VesselQuaternion;
}
export interface MutableVesselPose {
  position: [number, number, number];
  rotation: VesselQuaternion;
}
export interface PoseBody {
  translation(): { x: number; y: number; z: number };
  rotation(): { x: number; y: number; z: number; w: number };
}

export function readBodyPose(body: PoseBody, target: MutableVesselPose): VesselPose {
  const p = body.translation();
  const q = body.rotation();
  target.position[0] = p.x;
  target.position[1] = p.y;
  target.position[2] = p.z;
  target.rotation[0] = q.x;
  target.rotation[1] = q.y;
  target.rotation[2] = q.z;
  target.rotation[3] = q.w;
  return target;
}

const scratchSurfaceSample: WaterSurfaceSample = { nx: 0, ny: 1, nz: 0, offset: 0, vx: 0, vy: 0, vz: 0 };
const scratchQuaternion = new THREE.Quaternion();
const scratchPosition = new THREE.Vector3();
const scratchPoint = new THREE.Vector3();

function sampleSurface(surface: WaterSurface, x: number, z: number, time: number): WaterSurfaceSample {
  scratchSurfaceSample.nx = 0;
  scratchSurfaceSample.ny = 1;
  scratchSurfaceSample.nz = 0;
  scratchSurfaceSample.offset = 0;
  scratchSurfaceSample.vx = 0;
  scratchSurfaceSample.vy = 0;
  scratchSurfaceSample.vz = 0;
  surface.sample(x, 0, z, time, scratchSurfaceSample);
  return scratchSurfaceSample;
}

export function surfaceHeight(surface: WaterSurface, x: number, z: number, time: number): number {
  const sample = sampleSurface(surface, x, z, time);
  return Math.abs(sample.ny) > 1e-8 ? (sample.offset - sample.nx * x - sample.nz * z) / sample.ny : 0;
}

export function rigHydroCells(rig: VesselRig) {
  return buildCells(
    rig.displacementCells.map((cell) => ({
      shape: { type: "convexHull" as const, vertices: cell.vertices.flat() },
    })),
    { slices: 4 },
  );
}

export function buildRigSolver(rig: VesselRig): BuoyancySolver {
  return new BuoyancySolver(rigHydroCells(rig), {
    fluidDensity: 1000,
    addedMass: 0.45,
    drag: { linear: 0.42, quadratic: 0.62, angular: 0.38 },
    slamming: 0.8,
    substeps: 4,
  });
}

export function equilibriumLocalWaterline(rig: VesselRig): number {
  const cells = rigHydroCells(rig);
  let low = Infinity;
  let high = -Infinity;
  for (const cell of rig.displacementCells) {
    for (const vertex of cell.vertices) {
      low = Math.min(low, vertex[1]);
      high = Math.max(high, vertex[1]);
    }
  }
  const target = rig.mass.massKg / 1000;
  const capacity = cells.reduce((sum, cell) => sum + cell.volume, 0);
  if (!(target > 0) || target >= capacity) {
    throw new Error(
      `${rig.spec.id} mass ${rig.mass.massKg.toFixed(1)} kg exceeds usable displacement ${(capacity * 1000).toFixed(1)} kg`,
    );
  }
  const submerged = new Submerged();
  for (let iteration = 0; iteration < 48; iteration += 1) {
    const waterline = (low + high) / 2;
    let volume = 0;
    for (const cell of cells) volume += cellSubmerged(cell, 0, 1, 0, waterline - cell.offset[1]!, submerged).volume;
    if (volume < target) low = waterline;
    else high = waterline;
  }
  return (low + high) / 2;
}

export function initialVesselPosition(rig: VesselRig): Vec3 {
  return [0, -equilibriumLocalWaterline(rig), 0];
}

function loadPose(pose: VesselPose): void {
  scratchQuaternion.set(pose.rotation[0], pose.rotation[1], pose.rotation[2], pose.rotation[3]);
  scratchPosition.set(pose.position[0], pose.position[1], pose.position[2]);
}

function worldPoint(local: Vec3, target: THREE.Vector3): THREE.Vector3 {
  return target.set(local[0], local[1], local[2]).applyQuaternion(scratchQuaternion).add(scratchPosition);
}

export function transformedDraft(
  cells: readonly DisplacementCell[],
  pose: VesselPose,
  surface: WaterSurface,
  time: number,
): number {
  loadPose(pose);
  let draft = 0;
  for (const cell of cells) {
    for (const vertex of cell.vertices) {
      worldPoint(vertex, scratchPoint);
      draft = Math.max(draft, surfaceHeight(surface, scratchPoint.x, scratchPoint.z, time) - scratchPoint.y);
    }
  }
  return Math.max(0, draft);
}

export function measureNozzleSubmersion(
  nozzle: ThrusterSpec,
  pose: VesselPose,
  surface: WaterSurface,
  time: number,
  radius = 0.1,
): number {
  loadPose(pose);
  worldPoint(nozzle.position, scratchPoint);
  const depth = surfaceHeight(surface, scratchPoint.x, scratchPoint.z, time) - scratchPoint.y;
  return THREE.MathUtils.clamp(0.5 + depth / (2 * radius), 0, 1);
}

export function sampleNozzleSubmersions(
  rig: { readonly spec: { readonly id: string }; readonly thrusters: readonly ThrusterSpec[] },
  pose: VesselPose,
  surface: WaterSurface,
  time: number,
  fallbackSubmergedFraction: number,
  outByName: Record<string, number>,
): number {
  let forwardCount = 0;
  let forwardSum = 0;
  for (const thruster of rig.thrusters) {
    const submerged = measureNozzleSubmersion(thruster, pose, surface, time);
    outByName[`${rig.spec.id}-${thruster.id}`] = submerged;
    if (!thruster.reverse) {
      forwardCount += 1;
      forwardSum += submerged;
    }
  }
  return forwardCount > 0 ? forwardSum / forwardCount : fallbackSubmergedFraction;
}
