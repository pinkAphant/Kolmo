import React, { useCallback, useMemo } from "react";
import * as THREE from "three";
import { TrimeshCollider, HeightfieldCollider, RigidBody, useRapier } from "@pinkaphant/react-three-rapier";
import { usePlay, useStrictModeDispose } from "./playContext.ts";
import { createKolmoTerrainTexture } from "./textures.ts";

const DEFAULT_ORIGIN = Object.freeze([0, 0, 0]) as readonly [number, number, number];

export function createHeightfieldGeometry(
    heights: ArrayLike<number>,
    sizeX: number,
    sizeZ: number,
    nrows: number,
    ncols = nrows,
    alternate=false,
): THREE.BufferGeometry {
    const strideZ = nrows + 1;
    const strideX = ncols + 1;
    const expected = strideZ * strideX;
    if (heights.length !== expected) {
        throw new RangeError(
            `createHeightfieldGeometry: expected ${expected} height samples for ${nrows}x${ncols} cells, got ${heights.length}`,
        );
    }

    const positions = new Float32Array(expected * 3);
    const normals = new Float32Array(expected * 3);
    const uvs = new Float32Array(expected * 2);
    const rowHeights = new Float32Array(expected);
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
            const y = heights[xCol * strideZ + zRow] ?? 0;
            rowHeights[vIdx] = y;
            positions[vIdx * 3] = x;
            positions[vIdx * 3 + 1] = y;
            positions[vIdx * 3 + 2] = z;
            uvs[vIdx * 2] = xCol / ncols;
            uvs[vIdx * 2 + 1] = v;
            vIdx++;
        }
    }

    let nIdx = 0;
    for (let zRow = 0; zRow <= nrows; zRow++) {
        const zPrev = Math.max(0, zRow - 1);
        const zNext = Math.min(nrows, zRow + 1);
        const spanZ = (zNext - zPrev) * dz;
        const rowOff = zRow * strideX;
        const prevRowOff = zPrev * strideX;
        const nextRowOff = zNext * strideX;
        for (let xCol = 0; xCol <= ncols; xCol++) {
            const xPrev = Math.max(0, xCol - 1);
            const xNext = Math.min(ncols, xCol + 1);
            const spanX = (xNext - xPrev) * dx;
            const hL = rowHeights[rowOff + xPrev]!;
            const hR = rowHeights[rowOff + xNext]!;
            const hD = rowHeights[prevRowOff + xCol]!;
            const hU = rowHeights[nextRowOff + xCol]!;
            const dhdx = spanX > 0 ? (hR - hL) / spanX : 0;
            const dhdz = spanZ > 0 ? (hU - hD) / spanZ : 0;
            const invLen = 1 / Math.hypot(dhdx, 1, dhdz);
            normals[nIdx * 3] = -dhdx * invLen;
            normals[nIdx * 3 + 1] = invLen;
            normals[nIdx * 3 + 2] = -dhdz * invLen;
            nIdx++;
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
            if (alternate && ((zRow+xCol)&1)) {
                triIndices.set([i00,i01,i11,i00,i11,i10],iPtr);
                iPtr+=6;
                continue;
            }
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
    readonly alternate?:boolean;
    readonly heights: Float32Array;
    readonly segments: number | readonly [number, number];
    readonly size: readonly [number, number];
    readonly position?: [number, number, number];
    readonly color?: string;
    readonly friction?: number;
    readonly restitution?: number;
}

export function Terrain({
    alternate=false,
    heights,
    segments,
    size,
    position = DEFAULT_ORIGIN as [number, number, number],
    color = "#3f4d38",
    friction = 0.88,
    restitution = 0.04,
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
    const bodyPosition = useMemo<[number, number, number]>(() => [px, py, pz], [px, py, pz]);
    // Unit [1, 1, 1] world scale guarantees @react-three/rapier's scaleColliderArgs is a no-op on args[3].
    const heightfieldArgs = useMemo(
        () =>
            [
                nrows,
                ncols,
                heights as unknown as number[],
                { x: sizeX, y: 1, z: sizeZ },
                rapier.HeightFieldFlags.FIX_INTERNAL_EDGES,
            ] as unknown as [number, number, number[], { x: number; y: number; z: number }],
        [nrows, ncols, heights, sizeX, sizeZ, rapier],
    );
    const geometry = useMemo(
        () => createHeightfieldGeometry(heights, sizeX, sizeZ, nrows, ncols,alternate),
        [heights, sizeX, sizeZ, nrows, ncols,alternate],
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
        <RigidBody type="fixed" colliders={false} position={bodyPosition}>
            {alternate ? <TrimeshCollider args={[geometry.getAttribute("position").array as Float32Array,
                geometry.index!.array as Uint32Array]} friction={friction} restitution={restitution}/> : <HeightfieldCollider
                args={heightfieldArgs}
                friction={friction}
                restitution={restitution}
            />}
            <mesh ref={attachTerrainMesh} geometry={geometry} receiveShadow>
                <meshStandardMaterial color={color} map={detailTex} roughness={0.92} flatShading />
            </mesh>
        </RigidBody>
    );
}
