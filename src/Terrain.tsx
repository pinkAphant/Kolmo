import React, { useCallback, useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { RigidBody, useRapier, type RapierRigidBody } from "@react-three/rapier";
import { usePlay } from "./playContext.ts";
import { createKolmoRoadTexture, createKolmoTerrainTexture } from "./textures.ts";
import { buildRoadRibbonGeometry, type KolmoRoadLike } from "./world.ts";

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

    let vIdx = 0;
    for (let zRow = 0; zRow <= nrows; zRow++) {
        const z = -halfZ + zRow * dz;
        const v = zRow / nrows;
        for (let xCol = 0; xCol <= ncols; xCol++) {
            const x = -halfX + xCol * dx;
            const y = readH(zRow, xCol);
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
}

export function Terrain({
    heights,
    segments,
    size,
    position = [0, 0, 0],
    color = "#3f4d38",
    friction = 0.88,
    restitution = 0.04,
}: TerrainProps): React.JSX.Element {
    const play = usePlay();
    const { rapier, world: rapierWorld } = useRapier();
    const rbRef = useRef<RapierRigidBody | null>(null);
    const nrows = typeof segments === "number" ? segments : segments[0];
    const ncols = typeof segments === "number" ? segments : segments[1];
    const sizeX = size[0];
    const sizeZ = size[1];
    const geometry = useMemo(
        () => createHeightfieldGeometry(heights, sizeX, sizeZ, nrows, ncols),
        [heights, sizeX, sizeZ, nrows, ncols],
    );
    const detailTex = useMemo(() => {
        const tex = createKolmoTerrainTexture();
        tex.repeat.set(Math.max(1, Math.round(sizeX / 12)), Math.max(1, Math.round(sizeZ / 12)));
        return tex;
    }, [sizeX, sizeZ]);
    const mountsRef = useRef(0);

    useEffect(() => {
        const rb = rbRef.current;
        if (!rb || rapierWorld.getRigidBody(rb.handle) !== rb) return;
        const expected = (nrows + 1) * (ncols + 1);
        if (heights.length !== expected) {
            throw new RangeError(
                `Terrain: expected ${expected} height samples for ${nrows}x${ncols} cells, got ${heights.length}`,
            );
        }
        const desc = rapier.ColliderDesc.heightfield(
            nrows,
            ncols,
            heights,
            { x: sizeX, y: 1, z: sizeZ },
            rapier.HeightFieldFlags.FIX_INTERNAL_EDGES,
        );
        desc.setFriction(friction);
        desc.setRestitution(restitution);
        const col = rapierWorld.createCollider(desc, rb);
        return () => {
            if (rapierWorld.getCollider(col.handle) === col) {
                rapierWorld.removeCollider(col, false);
            }
        };
    }, [rapier, rapierWorld, heights, nrows, ncols, sizeX, sizeZ, friction, restitution]);

    useEffect(() => {
        mountsRef.current += 1;
        return () => {
            mountsRef.current -= 1;
            queueMicrotask(() => {
                if (mountsRef.current === 0) {
                    geometry.dispose();
                    detailTex.dispose();
                }
            });
        };
    }, [geometry, detailTex]);

    const attachTerrainMesh = useCallback(
        (mesh: THREE.Mesh | null) => play.registerCameraCollider(mesh),
        [play],
    );

    return (
        <RigidBody ref={rbRef} type="fixed" colliders={false} position={position}>
            <mesh ref={attachTerrainMesh} geometry={geometry} receiveShadow>
                <meshStandardMaterial color={color} map={detailTex} roughness={0.92} flatShading />
            </mesh>
        </RigidBody>
    );
}

export interface RoadRibbonProps {
    readonly road: KolmoRoadLike;
    readonly markings?: boolean;
    /** Micro vertical lift in metres above the quantized heightfield (`default: 0.012`). */
    readonly yOffset?: number;
}

export function RoadRibbon({ road, markings = true, yOffset = 0.012 }: RoadRibbonProps): React.JSX.Element {
    const play = usePlay();
    const geometry = useMemo(() => buildRoadRibbonGeometry(road), [road]);
    const texture = useMemo(() => createKolmoRoadTexture(markings), [markings]);
    const mountsRef = useRef(0);

    useEffect(() => {
        mountsRef.current += 1;
        return () => {
            mountsRef.current -= 1;
            queueMicrotask(() => {
                if (mountsRef.current === 0) {
                    geometry.dispose();
                    texture.dispose();
                }
            });
        };
    }, [geometry, texture]);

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
                polygonOffset
                polygonOffsetFactor={-2}
                polygonOffsetUnits={-2}
            />
        </mesh>
    );
}
