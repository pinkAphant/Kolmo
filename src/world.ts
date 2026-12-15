import { makeTerrain, roadFromPoints, type V3 } from "@khr3/roads";
import * as THREE from "three";
import { planWorldRules, WORLD_SECTOR_M, type WorldDistrict } from "./worldRules.ts";
import type { SeededWorldOptions } from "./worldRecipe.ts";
export { WorldRecipeSchema, type WorldRecipe, type SeededWorldOptions } from "./worldRecipe.ts";
export { WORLD_SECTOR_M, planWorldRules, type WorldDistrict } from "./worldRules.ts";

export { createWorldEdits, addressableBatches, sculptHeightfield, type TerrainStroke, type WorldEdits, type WorldChanges } from "./worldEdits.ts";
import { createC12GeometryLibrary } from "./buildings/c12Geometries.ts";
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

export interface KolmoRoadSample {
    readonly s?: number;
    readonly pos: readonly [number, number, number];
    readonly tangent: readonly [number, number, number];
    readonly left?: readonly [number, number, number];
}

export interface KolmoRoadLike {
    readonly halfWidth: number;
    readonly length: number;
    readonly closed?: boolean;
    readonly samples?: readonly KolmoRoadSample[];
    at(s: number): KolmoRoadSample;
}

export type KolmoSettlementTier =
    | "village"
    | "town"
    | "suburb"
    | "city_small"
    | "city_medium"
    | "city_large"
    | "ginormous";

const TIER_FOOTPRINT_REACH: Readonly<Record<KolmoSettlementTier, { maxWidth: number; maxDepth: number; rows: number; alley: number }>> = {
    village: { maxWidth: 3, maxDepth: 2, rows: 1, alley: 0 },
    town: { maxWidth: 4, maxDepth: 3, rows: 1, alley: 0 },
    suburb: { maxWidth: 4, maxDepth: 3, rows: 2, alley: 9 },
    city_small: { maxWidth: 4, maxDepth: 4, rows: 2, alley: 6 },
    city_medium: { maxWidth: 4, maxDepth: 4, rows: 3, alley: 6 },
    city_large: { maxWidth: 4, maxDepth: 5, rows: 3, alley: 6 },
    ginormous: { maxWidth: 4, maxDepth: 6, rows: 4, alley: 6 },
};

/**
 * Computes the minimum flat shoulder width (in metres from the carriageway edge) required by `@khr3/roads`
 * `makeTerrain` so every `@khr3/c12` `planSettlement(road, tier, seed, { setback })` building sits on a level pad.
 */
export function settlementShoulderWidth(tier: KolmoSettlementTier, setback = 2): number {
    const spec = TIER_FOOTPRINT_REACH[tier];
    const streetBand = C12_MODULE_METRES + 0.5;
    const lotSetback = Math.max(0, setback) + streetBand + ((spec.maxWidth * C12_MODULE_METRES) / 2) * Math.sin(Math.PI / 12);
    const totalDepth = spec.rows * spec.maxDepth * C12_MODULE_METRES + Math.max(0, spec.rows - 1) * spec.alley;
    return Math.ceil(lotSetback + totalDepth + 2);
}

/** Flat yard past every foundation wall, in metres. The hill is not allowed inside this. */
export const HOUSE_PAD_APRON_M = 12;

export interface HousePad {
    readonly cx: number;
    readonly cz: number;
    readonly y: number;
    readonly yaw: number;
    readonly halfWidth: number;
    readonly halfDepth: number;
}

export interface HousePadGradeOptions {
    /** Shortest blend from the flat pad out to the surrounding ground. */
    readonly minBlend?: number;
    /** Steepest slope the blend is allowed to take, in radians. */
    readonly maxSlope?: number;
    /** Preserve the already-graded carriageway and rendered shoulder through overlapping pads. */
    readonly road?: KolmoRoadLike;
}

const padSmooth = (t: number): number => t * t * (3 - 2 * t);
const PAD_SHOULDER_K = 1.5;

const ROAD_CELL = 32;
const ROAD_REACH = 16;
export interface RoadSpatialIndex {
    /** Segments whose expanded XZ bounds touch each cell, used for narrow road queries. */
    readonly cells?: ReadonlyMap<number, ReadonlyMap<number, readonly number[]>>;
    readonly closed: boolean;
    readonly samples: readonly KolmoRoadSample[];
    readonly minX: number;
    readonly maxX: number;
    readonly minZ: number;
    readonly maxZ: number;
}

/**
 * Pre-extracts road samples and their XZ bounding box once so terrain/pad loops run in `O(1)`
 * outside the road corridor instead of re-sampling the spline per vertex.
 */
export function buildRoadSpatialIndex(road: KolmoRoadLike, fallbackStep = 2): RoadSpatialIndex {
    const samples = extractRoadSamples(road, fallbackStep);
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < samples.length; i++) {
        const p = samples[i]!.pos;
        if (p[0] < minX) minX = p[0];
        if (p[0] > maxX) maxX = p[0];
        if (p[2] < minZ) minZ = p[2];
        if (p[2] > maxZ) maxZ = p[2];
    }
    const cells = new Map<number, Map<number, number[]>>();
    const count = samples.length - 1 + Number(Boolean(road.closed));
    for (let i = 0; i < count; i++) {
        const a = samples[i]!.pos, b = samples[(i+1) % samples.length]!.pos;
        const x0 = Math.floor((Math.min(a[0], b[0])-ROAD_REACH)/ROAD_CELL);
        const x1 = Math.floor((Math.max(a[0], b[0])+ROAD_REACH)/ROAD_CELL);
        const z0 = Math.floor((Math.min(a[2], b[2])-ROAD_REACH)/ROAD_CELL);
        const z1 = Math.floor((Math.max(a[2], b[2])+ROAD_REACH)/ROAD_CELL);
        // Sparse hand-authored splines can have kilometre-long segments.
        if ((x1-x0+1)*(z1-z0+1) > 256) {
            cells.clear();
            break;
        }
        for (let x = x0; x <= x1; x++) {
            let column = cells.get(x);
            if (!column) cells.set(x, column = new Map());
            for (let z = z0; z <= z1; z++) {
                let list = column.get(z);
                if (!list) column.set(z, list = []);
                list.push(i);
            }
        }
    }
    return {
        cells: cells.size ? cells : undefined,
        closed: Boolean(road.closed),
        samples,
        minX,
        maxX,
        minZ,
        maxZ,
    };
}

export function distanceToRoadIndexXZ(index: RoadSpatialIndex, x: number, z: number, maxDist = Infinity): number {
    const samples = index.samples;
    if (samples.length < 2) return Infinity;
    if (
        Number.isFinite(maxDist) &&
        (x < index.minX - maxDist || x > index.maxX + maxDist || z < index.minZ - maxDist || z > index.maxZ + maxDist)
    ) {
        return Infinity;
    }
    let bestSq = Infinity;
    const narrow = index.cells && maxDist <= ROAD_REACH;
    const nearby = narrow ? index.cells!.get(Math.floor(x/ROAD_CELL))?.get(Math.floor(z/ROAD_CELL)) : undefined;
    if (narrow && !nearby) return Infinity;
    const segmentCount = nearby?.length ?? (samples.length - 1 + (index.closed ? 1 : 0));
    for (let j = 0; j < segmentCount; j++) {
        const i = nearby ? nearby[j]! : j;
        const a = samples[i]!;
        const b = samples[(i + 1) % samples.length]!;
        const dx = b.pos[0] - a.pos[0];
        const dz = b.pos[2] - a.pos[2];
        const lengthSq = dx * dx + dz * dz;
        const t = lengthSq > 0
            ? Math.max(0, Math.min(1, ((x - a.pos[0]) * dx + (z - a.pos[2]) * dz) / lengthSq))
            : 0;
        const px = a.pos[0] + dx * t;
        const pz = a.pos[2] + dz * t;
        const distSq = (x - px) * (x - px) + (z - pz) * (z - pz);
        if (distSq < bestSq) bestSq = distSq;
    }
    return Math.sqrt(bestSq);
}

export const C12_FOUNDATION_PLINTH_DEPTH_M = 0.22;

export function distanceToRoadSplineXZ(road: KolmoRoadLike, x: number, z: number): number {
    const index = buildRoadSpatialIndex(road, 2);
    return distanceToRoadIndexXZ(index, x, z);
}

/**
 * One forced-flat pad per C12 building. The pad is the foundation rectangle plus
 * `HOUSE_PAD_APRON_M` of level ground on every side, recessed by `plinthDepthM` (`0.22 m` by default)
 * so the `220 mm` C12 foundation masonry plinth (`y ∈ [-0.22, 0.00]`) sits proud of the terrain with zero coplanar Z-fighting.
 */
export function housePadsFromBuildings(
    buildings: readonly Building[],
    apron = HOUSE_PAD_APRON_M,
    plinthDepthM = C12_FOUNDATION_PLINTH_DEPTH_M,
): HousePad[] {
    const pads: HousePad[] = [];
    for (let i = 0; i < buildings.length; i++) {
        const building = buildings[i]!;
        const pose = poseToFloat(building.pose);
        pads.push({
            cx: pose.position[0],
            cz: pose.position[2],
            y: pose.position[1] - plinthDepthM,
            yaw: pose.yaw,
            halfWidth: (building.width * C12_MODULE_METRES) / 2 + apron,
            halfDepth: (building.depth * C12_MODULE_METRES) / 2 + apron,
        });
    }
    return pads;
}

/**
 * Road grading stays the base height. A house pad wins inside its rectangle:
 * the sample is exactly the foundation Y. Outside, the ground eases from that
 * Y up or down to the base, no steeper than `maxSlope`.
 */
export function heightWithHousePads(
    baseHeight: (x: number, z: number) => number,
    pads: readonly HousePad[],
    options: HousePadGradeOptions = {},
): (x: number, z: number) => number {
    const minBlend = Math.max(1, options.minBlend ?? 8);
    const tanMax = Math.tan(options.maxSlope ?? 0.45);
    const frames = pads.map(p => ({ cos: Math.cos(p.yaw), sin: Math.sin(p.yaw) }));
    const road = options.road;
    const roadIndex = road ? buildRoadSpatialIndex(road, 2) : null;
    const roadWidth = road
        ? road.halfWidth + road.halfWidth * (road.halfWidth > 4.5 ? 0.24 : 0.36)
        : 0;
    return (x, z) => {
        const base = baseHeight(x, z);
        if (roadIndex && distanceToRoadIndexXZ(roadIndex, x, z, roadWidth) <= roadWidth) return base;
        if (pads.length === 0) return base;
        let bestOutside = Infinity;
        let bestY = base;
        for (let i = 0; i < pads.length; i++) {
            const pad = pads[i]!;
            const dx = x - pad.cx;
            const dz = z - pad.cz;
            const { cos: c, sin: s } = frames[i]!;
            const localX = dx * c - dz * s;
            const localZ = dx * s + dz * c;
            const ox = Math.max(0, Math.abs(localX) - pad.halfWidth);
            const oz = Math.max(0, Math.abs(localZ) - pad.halfDepth);
            const outside = Math.sqrt(ox*ox + oz*oz);
            if (outside < bestOutside) {
                bestOutside = outside;
                bestY = pad.y;
            }
        }
        if (bestOutside <= 0) return bestY;
        const blend = Math.max(minBlend, (PAD_SHOULDER_K * Math.abs(base - bestY)) / tanMax);
        if (bestOutside >= blend) return base;
        return bestY + (base - bestY) * padSmooth(bestOutside / blend);
    };
}

export interface RoadRibbonOptions {
    /** World-space deformation of the underlying road bed in metres. */
    readonly displacement?: (x: number, z: number) => number;
    /** Sample spacing fallback in metres when `road.samples` is absent (`default: 2.0`). */
    readonly sampleStep?: number;
    /** Lateral gravel shoulder bevel ratio relative to `halfWidth` (`default: 0.36`). */
    readonly skirtRatio?: number;
    /** Vertical drop of outer gravel bevel edge into the graded terrain pad (`default: 0.16`). */
    readonly skirtDrop?: number;
}

function extractRoadSamples(road: KolmoRoadLike, fallbackStep: number): readonly KolmoRoadSample[] {
    if (road.samples && road.samples.length >= 2)
        return road.samples;
    const step = Math.max(0.5, fallbackStep);
    const count = Math.max(2, Math.ceil(road.length / step));
    const out: KolmoRoadSample[] = [];
    for (let i = 0; i <= count; i++) {
        out.push(road.at((i / count) * road.length));
    }
    return out;
}

/**
 * Builds a 5-vertex-row continuous spline carriageway + beveled gravel shoulder `THREE.BufferGeometry`.
 *
 * - Carriageway sits at exact `ROAD_CARRIAGEWAY_Y_OFFSET = 0` (`pos[1]`), matching `@khr3/roads` collision heightfields.
 * - Outer shoulder bevels drop `-skirtDrop` (`-0.16 m`) into the graded shoulder so edges never float.
 * - Closed periodic splines (`road.closed === true`) wrap seamlessly without dropping the terminal span.
 */
export function buildRoadRibbonGeometry(road: KolmoRoadLike, options: RoadRibbonOptions = {}): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    const samples = extractRoadSamples(road, options.sampleStep ?? 2.0);
    if (samples.length < 2)
        return geo;

    const count = samples.length;
    const vertsPerRow = 5;
    const positions = new Float32Array(count * vertsPerRow * 3);
    const uvs = new Float32Array(count * vertsPerRow * 2);
    const indices: number[] = [];

    const halfWidth = road.halfWidth;
    const isTrack = halfWidth > 4.5;
    const skirt = halfWidth * (options.skirtRatio ?? (isTrack ? 0.24 : 0.36));
    const drop = Math.abs(options.skirtDrop ?? 0.16);
    const uEdgeL = isTrack ? 0.085 : 0.115;
    const uEdgeR = 1.0 - uEdgeL;

    const latOffsets = [halfWidth + skirt, halfWidth, 0, -halfWidth, -(halfWidth + skirt)];
    const yOffsets = [-drop, 0, 0, 0, -drop];
    const uCoords = [0.0, uEdgeL, 0.5, uEdgeR, 1.0];

    let arc = 0;
    for (let i = 0; i < count; i++) {
        const cur = samples[i]!;
        if (i > 0) {
            const prev = samples[i - 1]!;
            arc += Math.hypot(cur.pos[0] - prev.pos[0], cur.pos[2] - prev.pos[2]);
        }
        const tx = cur.tangent[0];
        const tz = cur.tangent[2];
        const lx = cur.left ? cur.left[0] : tz;
        const lz = cur.left ? cur.left[2] : -tx;
        const vCoord = arc / Math.max(1e-3, halfWidth * 2.2);

        for (let k = 0; k < vertsPerRow; k++) {
            const vIdx = (i * vertsPerRow + k) * 3;
            const lat = latOffsets[k]!;
            positions[vIdx] = cur.pos[0] + lx * lat;
            positions[vIdx + 1] = cur.pos[1] + yOffsets[k]!;
            positions[vIdx + 2] = cur.pos[2] + lz * lat;
            if (options.displacement) {
                positions[vIdx + 1] += options.displacement(positions[vIdx]!, positions[vIdx + 2]!);
            }

            const uIdx = (i * vertsPerRow + k) * 2;
            uvs[uIdx] = uCoords[k]!;
            uvs[uIdx + 1] = vCoord;
        }
    }

    const closed = Boolean(road.closed);
    const sFirst = samples[0]!;
    const sLast = samples[count - 1]!;
    const duplicateEndpoint = closed && Math.hypot(sFirst.pos[0] - sLast.pos[0], sFirst.pos[2] - sLast.pos[2]) < 1e-6;
    const segs = closed && !duplicateEndpoint ? count : count - 1;

    for (let i = 0; i < segs; i++) {
        const row0 = i * vertsPerRow;
        const row1 = (closed && duplicateEndpoint && i === segs - 1 ? 0 : (i + 1) % count) * vertsPerRow;
        for (let k = 0; k < vertsPerRow - 1; k++) {
            const a = row0 + k;
            const b = a + 1;
            const c = row1 + k;
            const d = c + 1;
            indices.push(a, b, c, b, d, c);
        }
    }

    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    return geo;
}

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

export interface SurfaceSpawnPose {
    readonly position: [number, number, number];
    readonly rotation: [number, number, number];
    readonly quaternion: [number, number, number, number];
    readonly normal: [number, number, number];
}

/**
 * Derives the lowest tire contact plane Y coordinate (`min(wheel.position[1] - wheel.radius)`) in asset space
 * from a `@khr3/core` `KhrAssetBundle` (or wheel list) so `computeSurfaceSpawnPose` / `computeSplineSpawnPose`
 * never hardcode `-0.64` vs `-0.72` vs `0`.
 */
export function computeBundleLowestTireY(
    bundle: {
        readonly wheels: ReadonlyArray<{
            readonly position: readonly [number, number, number];
            readonly radius: number;
        }>;
    },
    fallbackY = -0.64,
): number {
    if (!bundle.wheels || bundle.wheels.length === 0) return fallbackY;
    let lowest = Infinity;
    for (let i = 0; i < bundle.wheels.length; i++) {
        const w = bundle.wheels[i]!;
        const bottom = w.position[1] - w.radius;
        if (Number.isFinite(bottom) && bottom < lowest) {
            lowest = bottom;
        }
    }
    return Number.isFinite(lowest) ? lowest : fallbackY;
}

const _darbouxEx = new THREE.Vector3();
const _darbouxEy = new THREE.Vector3();
const _darbouxEz = new THREE.Vector3();
const _darbouxMat = new THREE.Matrix4();
const _darbouxQuat = new THREE.Quaternion();
const _darbouxEuler = new THREE.Euler();

/**
 * Computes an orthonormal right-handed $SO(3)$ Darboux surface-tangent spawn frame
 * $R = [\mathbf{e}_x \;\; \mathbf{n}_{\text{surf}} \;\; \mathbf{e}_z] \in SO(3)$ (`+Y` up, `+Z` forward)
 * at `(x, z)` from central finite differences on `sampleHeight`, lifting along $\mathbf{n}_{\text{surf}}$
 * by `-contactPlaneY + clearanceM`.
 */
export function computeSurfaceSpawnPose(
    sampleHeight: (x: number, z: number) => number,
    x: number,
    z: number,
    headingRad = 0,
    contactPlaneY = 0,
    clearanceM = 0.03,
    eps = 0.5,
): SurfaceSpawnPose {
    const hC = sampleHeight(x, z);
    const dhdx = (sampleHeight(x + eps, z) - sampleHeight(x - eps, z)) / (2 * eps);
    const dhdz = (sampleHeight(x, z + eps) - sampleHeight(x, z - eps)) / (2 * eps);

    _darbouxEy.set(-dhdx, 1, -dhdz).normalize();
    _darbouxEz.set(Math.sin(headingRad), 0, Math.cos(headingRad));
    _darbouxEz.addScaledVector(_darbouxEy, -_darbouxEz.dot(_darbouxEy));
    if (_darbouxEz.lengthSq() < 1e-8) {
        _darbouxEz.set(0, 0, 1).addScaledVector(_darbouxEy, -_darbouxEy.z);
    }
    _darbouxEz.normalize();
    // Right-handed (+Y up, +Z forward): e_x = e_y x e_z
    _darbouxEx.crossVectors(_darbouxEy, _darbouxEz).normalize();
    _darbouxEz.crossVectors(_darbouxEx, _darbouxEy).normalize();

    _darbouxMat.makeBasis(_darbouxEx, _darbouxEy, _darbouxEz);
    _darbouxQuat.setFromRotationMatrix(_darbouxMat).normalize();
    _darbouxEuler.setFromQuaternion(_darbouxQuat, "XYZ");

    const lift = Math.max(0, -contactPlaneY) + clearanceM;
    return {
        position: [
            x + _darbouxEy.x * lift,
            hC + _darbouxEy.y * lift,
            z + _darbouxEy.z * lift,
        ],
        rotation: [_darbouxEuler.x, _darbouxEuler.y, _darbouxEuler.z],
        quaternion: [_darbouxQuat.x, _darbouxQuat.y, _darbouxQuat.z, _darbouxQuat.w],
        normal: [_darbouxEy.x, _darbouxEy.y, _darbouxEy.z],
    };
}

/**
 * Samples a height function `(x, z) => y` into a Rapier column-major `Float32Array`
 * (`out[col * (segments + 1) + row]` where `col` steps along `+X` and `row` steps along `+Z`)
 * ready for `<Terrain heights={...} segments={segments} size={[sizeX, sizeZ]} />`.
 */
export function sampleRapierHeightfieldFromFn(
    fn: (x: number, z: number) => number,
    minX: number,
    minZ: number,
    sizeX: number,
    sizeZ: number,
    segments: number,
    out?: Float32Array,
): Float32Array {
    const stride = segments + 1;
    const target = out && out.length === stride * stride ? out : new Float32Array(stride * stride);
    for (let col = 0; col <= segments; col++) {
        const x = minX + (col / segments) * sizeX;
        for (let row = 0; row <= segments; row++) {
            const z = minZ + (row / segments) * sizeZ;
            target[col * stride + row] = fn(x, z);
        }
    }
    return target;
}

/**
 * Computes an $SO(3)$ road-aligned spawn pose along `road.at(s)` with lateral lane offset `lateralM`.
 */
export function computeSplineSpawnPose(
    road: KolmoRoadLike,
    s: number,
    lateralM = 0,
    contactPlaneY = 0,
    clearanceM = 0.03,
): SurfaceSpawnPose {
    const sample = road.at(s);
    const sAhead = Math.min(road.length, s + 1.0);
    const sBehind = Math.max(0, s - 1.0);
    const pA = road.at(sAhead).pos;
    const pB = road.at(sBehind).pos;
    const ds = Math.max(0.1, sAhead - sBehind);

    _darbouxEz.set((pA[0] - pB[0]) / ds, (pA[1] - pB[1]) / ds, (pA[2] - pB[2]) / ds);
    if (_darbouxEz.lengthSq() < 1e-8) {
        _darbouxEz.set(sample.tangent[0], sample.tangent[1], sample.tangent[2]);
    }
    _darbouxEz.normalize();

    // Horizontal left vector -> e_x = left (since +Y x +Z = (+1, 0, 0) = left in +Z-forward right-handed frame)
    const lx = sample.left ? sample.left[0] : _darbouxEz.z;
    const lz = sample.left ? sample.left[2] : -_darbouxEz.x;
    _darbouxEx.set(lx, 0, lz);
    if (_darbouxEx.lengthSq() < 1e-8)
        _darbouxEx.set(1, 0, 0);
    _darbouxEx.normalize();

    _darbouxEy.crossVectors(_darbouxEz, _darbouxEx).normalize();
    _darbouxEx.crossVectors(_darbouxEy, _darbouxEz).normalize();

    _darbouxMat.makeBasis(_darbouxEx, _darbouxEy, _darbouxEz);
    _darbouxQuat.setFromRotationMatrix(_darbouxMat).normalize();
    _darbouxEuler.setFromQuaternion(_darbouxQuat, "XYZ");

    const lift = Math.max(0, -contactPlaneY) + clearanceM;
    return {
        position: [
            sample.pos[0] + _darbouxEx.x * lateralM + _darbouxEy.x * lift,
            sample.pos[1] + _darbouxEy.y * lift,
            sample.pos[2] + _darbouxEx.z * lateralM + _darbouxEy.z * lift,
        ],
        rotation: [_darbouxEuler.x, _darbouxEuler.y, _darbouxEuler.z],
        quaternion: [_darbouxQuat.x, _darbouxQuat.y, _darbouxQuat.z, _darbouxQuat.w],
        normal: [_darbouxEy.x, _darbouxEy.y, _darbouxEy.z],
    };
}

export interface WorldTile {
    readonly sector?: number;
    readonly trees: ReturnType<ReturnType<typeof planWorldRules>["trees"]>;
    readonly id: string;
    readonly position: [number, number, number];
    readonly size: [number, number];
    readonly segments: number;
    readonly heights: Float32Array;
    readonly color: string;
    readonly road?: import("@khr3/roads").Road;
    readonly settlement?: WorldDistrict;
}

/** One grid convention for every playable surface, including bounded arenas. */
export function compileTerrainTile(input: Omit<WorldTile, "heights" | "position" | "trees"> & {
    position?: WorldTile["position"];
    trees?: WorldTile["trees"];
    height: (x:number,z:number)=>number;
}): WorldTile {
    const { height, position = [0,0,0], trees = [], ...tile } = input;
    const [w,d] = tile.size;
    if (![w,d].every(v => Number.isFinite(v) && v > 0) || !Number.isSafeInteger(tile.segments) || tile.segments < 1)
        throw new RangeError("Invalid terrain grid");
    const heights = sampleRapierHeightfieldFromFn(height, position[0]-w/2, position[2]-d/2, w,d,tile.segments);
    return {...tile, position, trees, heights};
}

function buildMileHighSpeedway(): V3[] {
  const pts: V3[] = [];
  const rx = 148;
  const rz = 216;
  const steps = 40;
  for (let i = 0; i <= steps; i++) {
    const theta = (i / steps) * Math.PI * 2;
    const chicane = Math.sin(theta * 2) * 14;
    const x = Math.sin(theta) * (rx + chicane);
    const z = Math.cos(theta) * rz;
    const y = 3.2 + Math.sin(theta * 2 - 0.5) * 4.5 + Math.cos(theta) * 1.4;
    pts.push([x, y, z]);
  }
  return pts;
}

export function compileCircuit({seed,tier}: {seed:number; tier: SettlementTier}) {
    const builtRoad = roadFromPoints(buildMileHighSpeedway(), 6.5, 2.0);
    const district = planSettlement(builtRoad, tier, seed, { centerS: 120, setback: 3 });
    const settlement = { ...district, batches: instanceBatches(district.pieces) };
    const shoulder = settlementShoulderWidth(tier, 3);
    const land = makeTerrain(seed, builtRoad, {
      amplitude: 14,
      noise: { wavelength: 160, octaves: 4, gain: 0.5, lacunarity: 2 },
      maxSlope: 0.52,
      minShoulder: shoulder,
      verge: 5,
    });
    const graded = heightWithHousePads(
      (x, z) => land.height(x, z),
      housePadsFromBuildings(settlement.buildings),
      { maxSlope: 0.52, road: builtRoad },
    );
    const tile = compileTerrainTile({id: "circuit", size:[576,576], segments:160, height:graded, color:"#4d5c3b", road:builtRoad});
    return {tile,road:builtRoad,ground:graded,settlement};
}

/**
 * Sunken concave `128 m` demolition derby bowl:
 * - Central spine mound (`+1.65 m` ridge along X) for launches
 * - Concave combat dish rising cleanly to a `+3.2 m` rim lip at `r = 46 m`
 * - Steep outer ring-out trench (`-6.5 m`) beyond `r = 50 m`
 */
export function bowlHeight(x: number, z: number, radius: number): number {
  const r = Math.hypot(x, z);
  const spine = 1.65 * Math.exp(-(z * z) / 56) * Math.exp(-(x * x) / 680);
  if (r <= radius) {
    const u = r / radius;
    const dish = -1.8 + 4.9 * Math.pow(u, 2.3);
    return dish + spine;
  }
  const over = Math.min(1, (r - radius) / 8.5);
  const smooth = over * over * (3 - 2 * over);
  const lipY = 3.1 + spine;
  return lipY * (1 - smooth) + -6.5 * smooth;
}

/** Compile one repeatable world. Only requested mainland tiles occupy the bounded cache. */
function buildSeededWorld(options: SeededWorldOptions) {
    const layout = planWorldRules(options);
    const { axis, coastal, point, ports, diameter, key } = layout;
    const cache = new Map<string, WorldTile>();
    const size = WORLD_SECTOR_M;
    function tile(index: number, lane = 0): WorldTile {
        if (!Number.isSafeInteger(index) || !Number.isSafeInteger(lane) || (coastal && index < 0)) {
            throw new RangeError("Invalid mainland tile address");
        }
        const id = key + ".s" + index + ".l" + lane;
        const cached = cache.get(id);
        if (cached) {
            cache.delete(id);
            cache.set(id, cached);
            return cached;
        }
        const region = lane === 0 ? layout.planSector(index) : undefined;
        const settlement = region?.settlement ?? undefined;
        const height = settlement ? heightWithHousePads(layout.mainlandHeight,
            housePadsFromBuildings(settlement.buildings, 3), { road: region!.road }) : layout.mainlandHeight;
        const pos = point(layout.sectorStart(index) + size/2, lane * size, 0);
        const built = compileTerrainTile({
            id, sector: index, position: pos, size: [size, size], segments: 96,
            height,
            color: layout.biomeAt(index).color, road: region?.road, settlement,
            trees: coastal ? layout.trees(id, pos, size, 96, index) : [],
        });
        cache.set(id, built);
        if (cache.size > 9) cache.delete(cache.keys().next().value!);
        return built;
    }

    function windowAt(index: number, lane = 0) {
        const tiles: WorldTile[] = [];
        for (let i = coastal ? Math.max(0,index - 1) : index - 1; i <= index + 1; i++) {
            for (let j = lane - 1; j <= lane + 1; j++) tiles.push(tile(i, j));
        }
        return tiles;
    }

    if (!layout.coastal) {
        return { ...layout, ground: layout.mainlandHeight, island: undefined, deck: undefined,
            tile, windowAt, get cachedTiles() { return cache.size; } };
    }
    const { ring } = layout;
    const span = diameter + 120;
    const segments = Math.ceil(span / 6);
    const ground = heightWithHousePads(layout.islandHeight, housePadsFromBuildings(ports.flatMap(p => p.buildings)), { road: ring });
    const island = compileTerrainTile({
        id: key + ".island", position: [0, 0, 0], size: [span, span], segments,
        height: ground,
        color: "#699448", road: ring,
        trees: layout.trees(key + ".island", [0,0,0], span, segments),
    });
    const a = ring.at(0).pos;
    const b = layout.bridge.at(layout.bridge.length).pos;
    const spanCount = Math.ceil(layout.bridge.length / 48);
    const deck = {
        spans: Array.from({ length: spanCount }, (_, i) => ({
            id: key + ".bridge." + i, z: layout.bridge.length * ((i + 0.5) / spanCount - 0.5),
            first: i === 0, last: i === spanCount - 1,
        })),
        center: [(a[0] + b[0]) / 2, a[1] - 0.4, (a[2] + b[2]) / 2] as [number, number, number],
        length: layout.bridge.length, width: layout.bridge.halfWidth * 2, depth: 0.8,
        yaw: axis === "x" ? Math.PI / 2 : 0,
    };
    return { ...layout, ground, island, deck, tile, windowAt, get cachedTiles() { return cache.size; } };
}
export type SeededWorld = ReturnType<typeof buildSeededWorld>;

export function compileSeededWorld(options: SeededWorldOptions & { layout?: "coastal" }): Extract<SeededWorld, { coastal: true }>;
export function compileSeededWorld(options: SeededWorldOptions & { layout: "highway" }): Extract<SeededWorld, { coastal: false }>;
export function compileSeededWorld(options: SeededWorldOptions): SeededWorld;
export function compileSeededWorld(options: SeededWorldOptions): SeededWorld {
    return buildSeededWorld(options);
}
