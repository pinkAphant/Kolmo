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
    poseToFloat,
    snapPose,
    socketFor,
    triangleCorners,
    worldSockets,
    wrapYaw,
    type Building,
    type PieceKind,
    type PiecePose,
    type PlacedPiece,
    type PlacementIndex,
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
    poseToFloat,
    snapPose,
    socketFor,
    triangleCorners,
    worldSockets,
    wrapYaw,
    type Building,
    type PieceKind,
    type PiecePose,
    type PlacedPiece,
    type PlacementIndex,
    type Socket,
    type SocketKind,
};
export { SETTLEMENT_TIERS, type SettlementTier } from "./houseSchema.ts";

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
