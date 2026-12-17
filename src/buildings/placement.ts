import * as THREE from "three";
import { createC12GeometryLibrary } from "./c12Geometries.ts";
import {
    PIECE_KINDS,
    SIDE_METRES,
    STOREY_METRES,
    addPieceToPlacementIndex,
    buildFootprint,
    canPlace,
    canPlaceWithIndex,
    createPlacementIndex,
    floatToSteps,
    instanceBatches,
    latticePose,
    localSockets,
    mergeBatches,
    nearestYaw,
    planSettlement,
    poseToFloat,
    snapPose,
    socketFor,
    triangleCorners,
    vToFloat,
    worldSockets,
    wrapYaw,
    type Building,
    type PieceKind,
    type PiecePose,
    type PlacedPiece,
    type PlacementIndex,
    type Settlement as C12SettlementPlan,
    type SettlementOptions,
    type SettlementTier,
    type Socket,
    type SocketKind,
} from "@khr3/c12";

export {
    PIECE_KINDS,
    SIDE_METRES,
    STOREY_METRES,
    addPieceToPlacementIndex,
    buildFootprint,
    canPlace,
    canPlaceWithIndex,
    createPlacementIndex,
    floatToSteps,
    instanceBatches,
    latticePose,
    localSockets,
    mergeBatches,
    nearestYaw,
    planSettlement,
    poseToFloat,
    snapPose,
    socketFor,
    triangleCorners,
    worldSockets,
    wrapYaw,
    type Building,
    type C12SettlementPlan,
    type PieceKind,
    type PiecePose,
    type PlacedPiece,
    type PlacementIndex,
    type SettlementOptions,
    type SettlementTier,
    type Socket,
    type SocketKind,
};

export const C12_MODULE_METRES = SIDE_METRES;
export const C12_STOREY_METRES = STOREY_METRES;
/** Clear doorway opening (`1.00 m` wide x `2.15 m` tall) flush at finished floor `y = 0.00 m`. */
export const C12_DOOR_OPENING_WIDTH = 1.0;
export const C12_DOOR_OPENING_HEIGHT = 2.15;
/** Real 3D punched window aperture (`1.30 m` wide x `1.20 m` tall, sill at `y = 0.90 m`). */
export const C12_WINDOW_WIDTH = 1.30;
export const C12_WINDOW_HEIGHT = 1.20;
export const C12_WINDOW_SILL_Y = 0.90;

export type KolmoC12PieceKind = PieceKind;

export interface KolmoC12Batch {
    readonly kind: KolmoC12PieceKind;
    readonly pieceIds?: readonly string[];
    readonly count: number;
    /** Column-major `4x4` instance transforms (`count * 16` floats). */
    readonly matrices: Float32Array;
}

export const C12_FOUNDATION_PLINTH_DEPTH_M = 0.22;

const TRI_CORNERS_METRES: readonly [number, number, number][] = triangleCorners();

/**
 * Exact transparent glass pane geometry (`1.28 m x 1.18 m x 0.018 m`) centered inside the punched C12 `Wall` aperture.
 */
export function createC12WindowGlassGeometry(): THREE.BufferGeometry {
    const pane = new THREE.BoxGeometry(C12_WINDOW_WIDTH - 0.02, C12_WINDOW_HEIGHT - 0.02, 0.018);
    pane.translate(0, C12_WINDOW_SILL_Y + C12_WINDOW_HEIGHT * 0.5, 0);
    pane.computeBoundingBox();
    pane.computeBoundingSphere();
    return pane;
}

/**
 * Resolves the best C12 lattice pose for interactive Toolgun placement:
 * snaps magnetically to open `@khr3/c12` `worldSockets` within `maxSnapDistM` (`2.2 m`) using `PlacementIndex`,
 * falling back to the `0.25 m` / `1.50 m` `@khr3/c12` `latticePose` on terrain when starting a new structure.
 */
export function snapToolgunC12Placement(
    index: PlacementIndex,
    kind: KolmoC12PieceKind,
    targetPoint: readonly [number, number, number],
    yawStep: number,
    maxSnapDistM = 2.2,
): PiecePose {
    const wantedSocketKind = socketFor(kind);
    let bestPose: PiecePose | null = null;
    let bestDistSq = maxSnapDistM * maxSnapDistM;

    for (let i = 0; i < index.pieces.length; i++) {
        const placed = index.pieces[i]!;
        const sockets: Socket[] =
            placed.kind === "Wall" || placed.kind === "Doorway"
                ? [
                      {
                          kind: "edge",
                          mid: {
                              x: placed.pose.pos.x,
                              y: {
                                  a: placed.pose.pos.y.a + (3n << BigInt(placed.pose.pos.y.k)),
                                  b: placed.pose.pos.y.b,
                                  k: placed.pose.pos.y.k,
                              },
                              z: placed.pose.pos.z,
                          },
                          yaw: placed.pose.yaw,
                      },
                  ]
                : worldSockets(placed.kind, placed.pose);

        for (let sIdx = 0; sIdx < sockets.length; sIdx++) {
            const sock = sockets[sIdx]!;
            if (sock.kind !== wantedSocketKind) continue;
            const mid = vToFloat(sock.mid);
            const dx = mid[0] - targetPoint[0];
            const dy = mid[1] - targetPoint[1];
            const dz = mid[2] - targetPoint[2];
            const distSq = dx * dx + dy * dy + dz * dz;
            if (distSq > bestDistSq) continue;
            const candidate = snapPose(kind, sock, yawStep);
            const rotated: PiecePose =
                kind === "Wall" || kind === "Doorway" || kind === "DoorLeaf"
                    ? { pos: candidate.pos, yaw: wrapYaw(candidate.yaw + (yawStep % 2 !== 0 ? 6 : 0)) }
                    : kind === "Floor" || kind === "Roof"
                      ? { pos: candidate.pos, yaw: wrapYaw(candidate.yaw + 3 * (yawStep % 4)) }
                      : candidate;
            if (canPlaceWithIndex(index, kind, rotated).ok) {
                bestDistSq = distSq;
                bestPose = rotated;
            }
        }
    }

    if (bestPose) return bestPose;

    const halfModSteps = 6; // 1.50 m
    const xSteps = Math.round(floatToSteps(targetPoint[0]) / halfModSteps) * halfModSteps;
    const ySteps = Math.round(floatToSteps(targetPoint[1]));
    const zSteps = Math.round(floatToSteps(targetPoint[2]) / halfModSteps) * halfModSteps;
    return latticePose(xSteps, zSteps, wrapYaw(yawStep), ySteps);
}

/**
 * Exact 6-vertex equilateral triangle prism hull points for Rapier `ConvexHullCollider` (`FoundationTriangle`, `FloorTriangle`, `RoofTriangle`).
 */
export function createC12TrianglePrismPoints(bottom: number, top: number): Float32Array {
    const points = new Float32Array(18);
    let offset = 0;
    for (const y of [bottom, top]) {
        for (const corner of TRI_CORNERS_METRES) {
            points[offset++] = corner[0];
            points[offset++] = y;
            points[offset++] = corner[2];
        }
    }
    return points;
}

/**
 * Builds crisp architectural `THREE.BufferGeometry` for any `@khr3/c12` `PieceKind` on the `3.0 m` C12 lattice
 * by delegating directly to the canonical CAD geometry library (`createC12GeometryLibrary`).
 */
export function createC12PieceGeometry(kind: KolmoC12PieceKind): THREE.BufferGeometry {
    const lib = createC12GeometryLibrary();
    const chosen = lib[kind];
    for (const [k, geo] of Object.entries(lib)) {
        if (k !== kind) geo.dispose();
    }
    return chosen;
}
