import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

export const C12_MODULE_METRES = 3.0;
export const C12_STOREY_METRES = 3.0;
/** Clear doorway opening (`1.00 m` wide x `2.35 m` tall) so `1.80 m` actors walk over `+0.22 m` plinths cleanly. */
export const C12_DOOR_OPENING_WIDTH = 1.0;
export const C12_DOOR_OPENING_HEIGHT = 2.35;

export type KolmoC12PieceKind =
    | "FoundationSquare"
    | "FoundationTriangle"
    | "Street"
    | "Wall"
    | "Doorway"
    | "DoorLeaf"
    | "Floor"
    | "FloorTriangle"
    | "Roof"
    | "RoofTriangle"
    | "Stairs";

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

const ROOT3 = Math.sqrt(3);
const TRI_CORNERS_METRES: readonly [number, number, number][] = [
    [0, 0, ROOT3],
    [1.5, 0, -0.5 * ROOT3],
    [-1.5, 0, -0.5 * ROOT3],
];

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
            const base = new THREE.BoxGeometry(S - 0.02, 0.78, S - 0.02);
            base.translate(0, -0.22, 0);
            const cap = new THREE.BoxGeometry(S + 0.04, 0.08, S + 0.04);
            cap.translate(0, 0.18, 0);
            return mergeParts([base, cap]);
        }
        case "FoundationTriangle":
            return buildEquilateralPrism(0.84, -0.62);
        case "Street": {
            const slab = new THREE.BoxGeometry(S - 0.02, 0.26, S - 0.02);
            slab.translate(0, -0.05, 0);
            return toMergeablePart(slab);
        }
        case "Wall": {
            const panel = new THREE.BoxGeometry(S, H - 0.14, 0.22);
            panel.translate(0, (H - 0.14) * 0.5 + 0.07, 0);
            const cornice = new THREE.BoxGeometry(S + 0.06, 0.14, 0.30);
            cornice.translate(0, H - 0.07, 0);
            const baseTrim = new THREE.BoxGeometry(S + 0.03, 0.12, 0.26);
            baseTrim.translate(0, 0.06, 0);
            return mergeParts([panel, cornice, baseTrim]);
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
            const canopy = new THREE.BoxGeometry(1.56, 0.11, 0.56);
            canopy.translate(0, dh + 0.12, 0.20);
            const cornice = new THREE.BoxGeometry(S + 0.06, 0.14, 0.30);
            cornice.translate(0, H - 0.07, 0);
            return mergeParts([wall, canopy, cornice]);
        }
        case "DoorLeaf": {
            // Centered in doorway frame; when hinged, pivot sits at x = -C12_DOOR_OPENING_WIDTH * 0.5 + 0.03.
            const leafW = C12_DOOR_OPENING_WIDTH - 0.06;
            const leafH = C12_DOOR_OPENING_HEIGHT - 0.26;
            const leaf = new THREE.BoxGeometry(leafW, leafH, 0.06);
            leaf.translate(0, 0.22 + leafH * 0.5, 0);
            const handle = new THREE.BoxGeometry(0.04, 0.24, 0.13);
            handle.translate(leafW * 0.36, 1.08, 0.02);
            return mergeParts([leaf, handle]);
        }
        case "Floor": {
            const g = new THREE.BoxGeometry(S, 0.20, S);
            return toMergeablePart(g);
        }
        case "FloorTriangle":
            return buildEquilateralPrism(0.20, -0.10);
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
