import React, { useCallback, useMemo } from "react";
import * as THREE from "three";
import { HeightfieldCollider, RigidBody, useRapier } from "@react-three/rapier";
import { usePlay, useStrictModeDispose } from "./playContext.ts";
import { createKolmoRoadTexture, createKolmoTerrainTexture } from "./textures.ts";
import { buildRoadRibbonGeometry, distanceToRoadSplineXZ, type KolmoRoadLike } from "./world.ts";

export {
    OCEAN_PALETTE,
    WATER_SUN,
    Water,
    createOceanGridGeometry,
    createOceanMaterial,
    type OceanMaterialUniforms,
    type WaterProps,
} from "./OceanWater.tsx";
export { C12HingedDoorLeaf, C12SinglePiece, Settlement, type SettlementProps } from "./Settlement.tsx";
export { Radar, type RadarProps } from "./RadarView.tsx";

function createHeightfieldGeometry(
    heights: ArrayLike<number>,
    sizeX: number,
    sizeZ: number,
    nrows: number,
    ncols = nrows,
    road?: KolmoRoadLike | null,
    originOffset: readonly [number, number, number] = [0, 0, 0],
): THREE.BufferGeometry {
    const strideZ = nrows + 1;
    const strideX = ncols + 1;
    const expected = strideZ * strideX;
    if (heights.length !== expected) {
        throw new RangeError(
            `createHeightfieldGeometry: expected ${expected} height samples for ${nrows}x${ncols} cells, got ${heights.length}`,
        );
    }
    const readH = (zRow: number, xCol: number): number => heights[xCol * strideZ + zRow] ?? 0;

    const positions = new Float32Array(expected * 3);
    const normals = new Float32Array(expected * 3);
    const uvs = new Float32Array(expected * 2);
    const dx = sizeX / ncols;
    const dz = sizeZ / nrows;
    const halfX = sizeX * 0.5;
    const halfZ = sizeZ * 0.5;

    const roadSkirt = road ? road.halfWidth * (road.halfWidth > 4.5 ? 0.24 : 0.36) : 0;
    const trenchInner = road ? road.halfWidth + roadSkirt * 0.45 : 0;
    const trenchOuter = road ? road.halfWidth + roadSkirt * 1.15 : 0;
    const trenchDepth = 0.20;

    let vIdx = 0;
    for (let zRow = 0; zRow <= nrows; zRow++) {
        const z = -halfZ + zRow * dz;
        const v = zRow / nrows;
        for (let xCol = 0; xCol <= ncols; xCol++) {
            const x = -halfX + xCol * dx;
            let y = readH(zRow, xCol);
            if (road) {
                const dist = distanceToRoadSplineXZ(road, x + originOffset[0], z + originOffset[2]);
                if (dist <= trenchInner) {
                    y -= trenchDepth;
                } else if (dist < trenchOuter) {
                    const t = (dist - trenchInner) / Math.max(1e-4, trenchOuter - trenchInner);
                    const smooth = t * t * (3 - 2 * t);
                    y -= trenchDepth * (1 - smooth);
                }
            }
            positions[vIdx * 3] = x;
            positions[vIdx * 3 + 1] = y;
            positions[vIdx * 3 + 2] = z;

            const hL = readH(zRow, Math.max(0, xCol - 1));
            const hR = readH(zRow, Math.min(ncols, xCol + 1));
            const hD = readH(Math.max(0, zRow - 1), xCol);
            const hU = readH(Math.min(nrows, zRow + 1), xCol);
            const spanX = (Math.min(ncols, xCol + 1) - Math.max(0, xCol - 1)) * dx;
            const spanZ = (Math.min(nrows, zRow + 1) - Math.max(0, zRow - 1)) * dz;
            const dhdx = spanX > 0 ? (hR - hL) / spanX : 0;
            const dhdz = spanZ > 0 ? (hU - hD) / spanZ : 0;
            const invLen = 1 / Math.hypot(dhdx, 1, dhdz);
            normals[vIdx * 3] = -dhdx * invLen;
            normals[vIdx * 3 + 1] = invLen;
            normals[vIdx * 3 + 2] = -dhdz * invLen;

            uvs[vIdx * 2] = xCol / ncols;
            uvs[vIdx * 2 + 1] = v;
            vIdx++;
        }
    }

    const triIndices = new Uint32Array(nrows * ncols * 6);
    let iPtr = 0;
    for (let zRow = 0; zRow < nrows; zRow++) {
        for (let xCol = 0; xCol < ncols; xCol++) {
            const i00 = zRow * strideX + xCol;
            const i10 = i00 + 1;
            const i01 = i00 + strideX;
            const i11 = i01 + 1;
            triIndices[iPtr++] = i00;
            triIndices[iPtr++] = i01;
            triIndices[iPtr++] = i10;
            triIndices[iPtr++] = i10;
            triIndices[iPtr++] = i01;
            triIndices[iPtr++] = i11;
        }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geo.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
    geo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(new THREE.BufferAttribute(triIndices, 1));
    geo.computeBoundingSphere();
    return geo;
}

export interface TerrainProps {
    readonly heights: Float32Array;
    readonly segments: number | readonly [number, number];
    readonly size: readonly [number, number];
    readonly position?: [number, number, number];
    readonly color?: string;
    readonly friction?: number;
    readonly restitution?: number;
    /** Optional spline road to trench in the visual terrain mesh (`-0.20 m`) so `<RoadRibbon>` sits at exact `yOffset = 0.000 m` with zero Z-fighting. */
    readonly road?: KolmoRoadLike | null;
}

export function Terrain({
    heights,
    segments,
    size,
    position = [0, 0, 0],
    color = "#3f4d38",
    friction = 0.88,
    restitution = 0.04,
    road = null,
}: TerrainProps): React.JSX.Element {
    const play = usePlay();
    const { rapier } = useRapier();
    const nrows = typeof segments === "number" ? segments : segments[0];
    const ncols = typeof segments === "number" ? segments : segments[1];
    const sizeX = size[0];
    const sizeZ = size[1];
    const px = position[0];
    const py = position[1];
    const pz = position[2];
    const expected = (nrows + 1) * (ncols + 1);
    if (heights.length !== expected) {
        throw new RangeError(
            `Terrain: expected ${expected} height samples for ${nrows}x${ncols} cells, got ${heights.length}`,
        );
    }
    const geometry = useMemo(
        () => createHeightfieldGeometry(heights, sizeX, sizeZ, nrows, ncols, road, [px, py, pz]),
        [heights, sizeX, sizeZ, nrows, ncols, road, px, py, pz],
    );
    const detailTex = useMemo(() => {
        const tex = createKolmoTerrainTexture();
        tex.repeat.set(Math.max(1, Math.round(sizeX / 12)), Math.max(1, Math.round(sizeZ / 12)));
        return tex;
    }, [sizeX, sizeZ]);

    useStrictModeDispose(geometry, (g) => g.dispose());
    useStrictModeDispose(detailTex, (t) => t.dispose());

    const attachTerrainMesh = useCallback(
        (mesh: THREE.Mesh | null) => play.registerCameraCollider(mesh),
        [play],
    );

    return (
        <RigidBody type="fixed" colliders={false} position={position}>
            <HeightfieldCollider
                args={[
                    nrows,
                    ncols,
                    heights as unknown as number[],
                    { x: sizeX, y: 1, z: sizeZ },
                    rapier.HeightFieldFlags.FIX_INTERNAL_EDGES,
                ] as unknown as [number, number, number[], { x: number; y: number; z: number }]}
                friction={friction}
                restitution={restitution}
            />
            <mesh ref={attachTerrainMesh} geometry={geometry} receiveShadow>
                <meshStandardMaterial color={color} map={detailTex} roughness={0.92} flatShading />
            </mesh>
        </RigidBody>
    );
}

export interface RoadRibbonProps {
    readonly road: KolmoRoadLike;
    readonly markings?: boolean;
    /** Exact carriageway offset (`ROAD_CARRIAGEWAY_Y_OFFSET = 0.000 m`). */
    readonly yOffset?: number;
}

export function RoadRibbon({ road, markings = true, yOffset = 0 }: RoadRibbonProps): React.JSX.Element {
    const play = usePlay();
    const geometry = useMemo(() => buildRoadRibbonGeometry(road), [road]);
    const texture = useMemo(() => createKolmoRoadTexture(markings), [markings]);

    useStrictModeDispose(geometry, (g) => g.dispose());
    useStrictModeDispose(texture, (t) => t.dispose());

    const attachRibbonMesh = useCallback(
        (mesh: THREE.Mesh | null) => play.registerCameraCollider(mesh),
        [play],
    );

    return (
        <mesh ref={attachRibbonMesh} geometry={geometry} position={[0, yOffset, 0]} receiveShadow>
            <meshStandardMaterial
                color="#ffffff"
                map={texture}
                roughness={0.85}
                metalness={0.04}
                flatShading
            />
        </mesh>
    );
}
