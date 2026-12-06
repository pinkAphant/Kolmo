import React, { useCallback, useEffect, useMemo, useRef } from "react";
import type * as THREE from "three";
import { KhrHeightfield, createHeightfieldGeometry } from "@khr3/core";
import { usePlay } from "./playContext.js";
import { createKolmoRoadTexture, createKolmoTerrainTexture } from "./textures.js";
import { buildRoadRibbonGeometry, type KolmoRoadLike } from "./world.js";

export {
    OCEAN_PALETTE,
    WATER_SUN,
    Water,
    createOceanGridGeometry,
    createOceanMaterial,
    type OceanMaterialUniforms,
    type WaterProps,
} from "./OceanWater.js";
export { C12HingedDoorLeaf, C12SinglePiece, Settlement, type SettlementProps } from "./Settlement.js";
export { Radar, type RadarProps } from "./RadarView.js";

export interface TerrainProps {
    readonly heights: Float32Array;
    readonly segments: number | readonly [number, number];
    readonly size: readonly [number, number];
    readonly position?: [number, number, number];
    readonly color?: string;
}

export function Terrain({
    heights,
    segments,
    size,
    position = [0, 0, 0],
    color = "#3f4d38",
}: TerrainProps): React.JSX.Element {
    const play = usePlay();
    const nrows = typeof segments === "number" ? segments : segments[0];
    const ncols = typeof segments === "number" ? segments : segments[1];
    const geometry = useMemo(
        () => createHeightfieldGeometry(heights, size[0], size[1], nrows, ncols),
        [heights, size[0], size[1], nrows, ncols],
    );
    const detailTex = useMemo(() => {
        const tex = createKolmoTerrainTexture();
        tex.repeat.set(Math.max(1, Math.round(size[0] / 12)), Math.max(1, Math.round(size[1] / 12)));
        return tex;
    }, [size[0], size[1]]);
    const mountsRef = useRef(0);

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
        <KhrHeightfield heights={heights} segments={segments} size={size} position={position}>
            <mesh ref={attachTerrainMesh} geometry={geometry} receiveShadow>
                <meshStandardMaterial color={color} map={detailTex} roughness={0.92} />
            </mesh>
        </KhrHeightfield>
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
                polygonOffset
                polygonOffsetFactor={-2}
                polygonOffsetUnits={-2}
            />
        </mesh>
    );
}
