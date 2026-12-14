import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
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

function distanceToRoadXZ(road: KolmoRoadLike, samples: readonly KolmoRoadSample[], x: number, z: number): number {
    let bestSq = Infinity;
    const segmentCount = samples.length - 1 + (road.closed ? 1 : 0);
    for (let i = 0; i < segmentCount; i++) {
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
        bestSq = Math.min(bestSq, (x - px) ** 2 + (z - pz) ** 2);
    }
    return Math.sqrt(bestSq);
}

export const C12_FOUNDATION_PLINTH_DEPTH_M = 0.22;

export function distanceToRoadSplineXZ(road: KolmoRoadLike, x: number, z: number): number {
    const samples = extractRoadSamples(road, 2);
    if (samples.length < 2) return Infinity;
    return distanceToRoadXZ(road, samples, x, z);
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
    const road = options.road;
    const roadSamples = road ? extractRoadSamples(road, 2) : null;
    const roadWidth = road
        ? road.halfWidth + road.halfWidth * (road.halfWidth > 4.5 ? 0.24 : 0.36)
        : 0;
    return (x, z) => {
        const base = baseHeight(x, z);
        if (road && roadSamples && distanceToRoadXZ(road, roadSamples, x, z) <= roadWidth) return base;
        if (pads.length === 0) return base;
        let bestOutside = Infinity;
        let bestY = base;
        for (let i = 0; i < pads.length; i++) {
            const pad = pads[i]!;
            const dx = x - pad.cx;
            const dz = z - pad.cz;
            const c = Math.cos(pad.yaw);
            const s = Math.sin(pad.yaw);
            const localX = dx * c - dz * s;
            const localZ = dx * s + dz * c;
            const ox = Math.max(0, Math.abs(localX) - pad.halfWidth);
            const oz = Math.max(0, Math.abs(localZ) - pad.halfDepth);
            const outside = Math.hypot(ox, oz);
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

function toMergeablePart(geo: THREE.BufferGeometry): THREE.BufferGeometry {
    const nonIdx = geo.index ? geo.toNonIndexed() : geo;
    if (!nonIdx.getAttribute("normal"))
        nonIdx.computeVertexNormals();
    if (!nonIdx.getAttribute("uv")) {
        const pos = nonIdx.getAttribute("position");
        const uvs = new Float32Array(pos.count * 2);
        for (let i = 0; i < pos.count; i++) {
            uvs[i * 2] = (pos.getX(i) + C12_MODULE_METRES * 0.5) / C12_MODULE_METRES;
            uvs[i * 2 + 1] = pos.getY(i) / C12_STOREY_METRES;
        }
        nonIdx.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    }
    if (nonIdx !== geo)
        geo.dispose();
    return nonIdx;
}

function mergeParts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
    const prepared = parts.map(toMergeablePart);
    const merged = mergeGeometries(prepared, false);
    for (const p of prepared)
        p.dispose();
    merged.computeBoundingSphere();
    return merged;
}

function buildEquilateralPrism(height: number, yBottom: number): THREE.BufferGeometry {
    const shape = new THREE.Shape();
    shape.moveTo(TRI_CORNERS_METRES[0]![0], TRI_CORNERS_METRES[0]![2]);
    shape.lineTo(TRI_CORNERS_METRES[1]![0], TRI_CORNERS_METRES[1]![2]);
    shape.lineTo(TRI_CORNERS_METRES[2]![0], TRI_CORNERS_METRES[2]![2]);
    shape.closePath();
    const geo = new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false });
    geo.rotateX(Math.PI * 0.5);
    geo.translate(0, yBottom + height, 0);
    geo.computeVertexNormals();
    return toMergeablePart(geo);
}

/**
 * Builds crisp architectural `THREE.BufferGeometry` for any `@khr3/c12` `PieceKind` on the `3.0 m` C12 lattice.
 */
export function createC12PieceGeometry(kind: KolmoC12PieceKind): THREE.BufferGeometry {
    const S = C12_MODULE_METRES;
    const H = C12_STOREY_METRES;
    switch (kind) {
        case "FoundationSquare": {
            // Top surface sits flush at exact y = 0.00 m (no +0.22 m protrusion into doorways!).
            const base = new THREE.BoxGeometry(S - 0.02, 0.54, S - 0.02);
            base.translate(0, -0.33, 0);
            const cap = new THREE.BoxGeometry(S + 0.04, 0.06, S + 0.04);
            cap.translate(0, -0.03, 0);
            return mergeParts([base, cap]);
        }
        case "FoundationTriangle":
            return buildEquilateralPrism(0.60, -0.60);
        case "Street": {
            const slab = new THREE.BoxGeometry(S - 0.02, 0.24, S - 0.02);
            slab.translate(0, -0.12, 0);
            return toMergeablePart(slab);
        }
        case "Wall": {
            // Real 3D punched window aperture (1.30 m x 1.20 m, y in [0.90, 2.10]) through the 0.22 m wall.
            const w = S * 0.5;
            const wx = C12_WINDOW_WIDTH * 0.5;
            const wy0 = C12_WINDOW_SILL_Y;
            const wy1 = C12_WINDOW_SILL_Y + C12_WINDOW_HEIGHT;
            const shape = new THREE.Shape();
            shape.moveTo(-w, 0);
            shape.lineTo(w, 0);
            shape.lineTo(w, H);
            shape.lineTo(-w, H);
            shape.closePath();

            const winHole = new THREE.Path();
            winHole.moveTo(-wx, wy0);
            winHole.lineTo(-wx, wy1);
            winHole.lineTo(wx, wy1);
            winHole.lineTo(wx, wy0);
            winHole.closePath();
            shape.holes.push(winHole);

            const panel = new THREE.ExtrudeGeometry(shape, { depth: 0.22, bevelEnabled: false });
            panel.translate(0, 0, -0.11);
            panel.computeVertexNormals();
            const pos = panel.getAttribute("position");
            const uv = panel.getAttribute("uv");
            if (uv) {
                for (let i = 0; i < pos.count; i++) {
                    uv.setXY(i, (pos.getX(i) + w) / S, pos.getY(i) / H);
                }
            }
            const sill = new THREE.BoxGeometry(C12_WINDOW_WIDTH + 0.12, 0.05, 0.28);
            sill.translate(0, wy0 - 0.015, 0);
            const lintel = new THREE.BoxGeometry(C12_WINDOW_WIDTH + 0.10, 0.06, 0.26);
            lintel.translate(0, wy1 + 0.02, 0);
            const mullionV = new THREE.BoxGeometry(0.032, C12_WINDOW_HEIGHT, 0.045);
            mullionV.translate(0, wy0 + C12_WINDOW_HEIGHT * 0.5, 0);
            const cornice = new THREE.BoxGeometry(S + 0.06, 0.12, 0.28);
            cornice.translate(0, H - 0.06, 0);
            const baseTrim = new THREE.BoxGeometry(S + 0.02, 0.10, 0.25);
            baseTrim.translate(0, 0.05, 0);
            return mergeParts([panel, sill, lintel, mullionV, cornice, baseTrim]);
        }
        case "Doorway": {
            const w = S * 0.5;
            const dw = C12_DOOR_OPENING_WIDTH * 0.5;
            const dh = C12_DOOR_OPENING_HEIGHT;
            const shape = new THREE.Shape();
            shape.moveTo(-w, 0);
            shape.lineTo(-dw, 0);
            shape.lineTo(-dw, dh);
            shape.lineTo(dw, dh);
            shape.lineTo(dw, 0);
            shape.lineTo(w, 0);
            shape.lineTo(w, H);
            shape.lineTo(-w, H);
            shape.closePath();

            const wall = new THREE.ExtrudeGeometry(shape, { depth: 0.22, bevelEnabled: false });
            wall.translate(0, 0, -0.11);
            wall.computeVertexNormals();
            const pos = wall.getAttribute("position");
            const uv = wall.getAttribute("uv");
            if (uv) {
                for (let i = 0; i < pos.count; i++) {
                    uv.setXY(i, (pos.getX(i) + w) / S, pos.getY(i) / H);
                }
            }
            const jambL = new THREE.BoxGeometry(0.04, dh + 0.04, 0.25);
            jambL.translate(-dw - 0.02, (dh + 0.04) * 0.5, 0);
            const jambR = new THREE.BoxGeometry(0.04, dh + 0.04, 0.25);
            jambR.translate(dw + 0.02, (dh + 0.04) * 0.5, 0);
            const headTrim = new THREE.BoxGeometry(C12_DOOR_OPENING_WIDTH + 0.12, 0.05, 0.25);
            headTrim.translate(0, dh + 0.025, 0);
            const canopy = new THREE.BoxGeometry(1.48, 0.09, 0.48);
            canopy.translate(0, dh + 0.14, 0.18);
            const cornice = new THREE.BoxGeometry(S + 0.06, 0.12, 0.28);
            cornice.translate(0, H - 0.06, 0);
            return mergeParts([wall, jambL, jambR, headTrim, canopy, cornice]);
        }
        case "DoorLeaf": {
            // 4 mm architectural reveal on all 4 sides inside the 1.00 m x 2.15 m Doorway (zero bottom/top/side gaps!).
            const leafW = C12_DOOR_OPENING_WIDTH - 0.008;
            const leafH = C12_DOOR_OPENING_HEIGHT - 0.008;
            const leaf = new THREE.BoxGeometry(leafW, leafH, 0.048);
            leaf.translate(0, 0.004 + leafH * 0.5, 0);
            const handle = new THREE.BoxGeometry(0.036, 0.20, 0.12);
            handle.translate(leafW * 0.38, 1.02, 0.02);
            return mergeParts([leaf, handle]);
        }
        case "Floor": {
            // Finished upper floor top sits flush at exact y = 0.00 m in storey-local coordinates.
            const g = new THREE.BoxGeometry(S, 0.16, S);
            g.translate(0, -0.08, 0);
            return toMergeablePart(g);
        }
        case "FloorTriangle":
            return buildEquilateralPrism(0.16, -0.16);
        case "Roof": {
            const deck = new THREE.BoxGeometry(S + 0.16, 0.18, S + 0.16);
            deck.translate(0, 0.09, 0);
            const pSpan = S + 0.14;
            const pOff = pSpan * 0.5 - 0.09;
            const pN = new THREE.BoxGeometry(pSpan, 0.22, 0.18);
            pN.translate(0, 0.28, pOff);
            const pS = new THREE.BoxGeometry(pSpan, 0.22, 0.18);
            pS.translate(0, 0.28, -pOff);
            const pE = new THREE.BoxGeometry(0.18, 0.22, pSpan - 0.36);
            pE.translate(pOff, 0.28, 0);
            const pW = new THREE.BoxGeometry(0.18, 0.22, pSpan - 0.36);
            pW.translate(-pOff, 0.28, 0);
            return mergeParts([deck, pN, pS, pE, pW]);
        }
        case "RoofTriangle":
            return buildEquilateralPrism(0.28, 0);
        case "Stairs": {
            const steps: THREE.BufferGeometry[] = [];
            const nSteps = 10;
            const treadD = S / nSteps;
            const riseH = H / nSteps;
            for (let i = 0; i < nSteps; i++) {
                const tread = new THREE.BoxGeometry(S * 0.82, riseH * 1.05, treadD * 1.08);
                tread.translate(0, (i + 0.5) * riseH, -S * 0.5 + (i + 0.5) * treadD);
                steps.push(tread);
            }
            return mergeParts(steps);
        }
    }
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
