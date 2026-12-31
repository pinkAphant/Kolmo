import { sandstoneMaterial } from "./sandstone.ts";
import { memo, useContext, useMemo, useRef } from "react";
import { useStore } from "zustand";
import { createTerrainResidency, type TerrainCell } from "../../src/terrainResidency.ts";
import * as T from "three";
import { useFrame } from "@react-three/fiber";
import { RigidBody, TrimeshCollider } from "@pinkaphant/react-three-rapier";
import { sampleRapierHeightfield } from "@khr3/world";
import { useWorld } from "koota/react";
import { AssemblyTrait, VehicleTrait } from "../../src/ecs/traits.ts";
import { BRIDGE_START, TILE, WILDY_START, rowAt } from "../../src/net/route.ts";
import { createHeightfieldGeometry } from "../../src/Terrain.tsx";
import { PlayContext, useStrictModeDispose } from "../../src/playContext.ts";
import { createKolmoRoadTexture, createKolmoTerrainTexture } from "../../src/textures.ts";
import { DRIVING_GROUND_FRICTION } from "../../src/ground.ts";
import { CELLS, fieldFor, highwayRibbon, tileColumn, wildField, distantLayout, distantPositions } from "./wildy.ts";
import { Badlands, Bridge } from "./Scenery.tsx";
import { Outpost } from "./Outposts.tsx";
import type { Shop } from "./WorkshopWorld.tsx";

const Ribbon = memo(function Ribbon({ from, length, map, preview }: {
    from: number; length: number; map: T.Texture; preview: boolean;
}) {
    const strip = useMemo(() => highwayRibbon(from, length), [from, length]);
    const geometry = useMemo(() => {
        const geo = new T.BufferGeometry();
        geo.setAttribute("position", new T.BufferAttribute(strip.positions, 3));
        geo.setAttribute("uv", new T.BufferAttribute(strip.uvs, 2));
        geo.setIndex(new T.BufferAttribute(strip.indices, 1));
        geo.computeVertexNormals();
        return geo;
    }, [strip]);
    useStrictModeDispose(geometry, geo => geo.dispose());
    return <group position-z={from}>
        <mesh geometry={geometry} receiveShadow={!preview}><meshStandardMaterial map={map} roughness={0.93} /></mesh>
        {!preview && <RigidBody type="fixed" colliders={false}>
            <TrimeshCollider args={[strip.positions, strip.indices]} friction={DRIVING_GROUND_FRICTION} />
        </RigidBody>}
    </group>;
});

const Land = memo(function Land({ i, j, map, road, preview, distant, rock }: {
    i: number; j: number; distant: boolean; rock: T.Material; map: T.Texture; road: T.Texture; preview: boolean;
}) {
    const play = useContext(PlayContext);
    const field = useMemo(() => distant ? wildField(i, j) : fieldFor(i, j), [i, j, distant]);
    const geometry = useMemo(() => {
        if (!distant || i === 0)
            return createHeightfieldGeometry(sampleRapierHeightfield(field), TILE, TILE, CELLS, CELLS, true);
        const geo = new T.BufferGeometry();
        geo.setAttribute("position", new T.BufferAttribute(distantPositions(field), 3));
        geo.setAttribute("uv", new T.BufferAttribute(distantLayout.uv, 2));
        geo.setIndex(new T.BufferAttribute(distantLayout.indices, 1));
        geo.computeVertexNormals();
        return geo;
    }, [field, i, distant]);
    useStrictModeDispose(geometry, geo => geo.dispose());
    return <group name={`Wildy ${i}/${j}`}>
        <group position={[i * TILE, 0, field.originZ + TILE / 2]}>
            <mesh ref={preview ? undefined : play?.registerCameraCollider} geometry={geometry} receiveShadow={!preview}>
                <meshStandardMaterial map={map} color="#dfad70" roughness={0.97} />
            </mesh>
            {!preview && <RigidBody type="fixed" colliders={false}>
                <TrimeshCollider args={[geometry.attributes.position!.array as Float32Array, geometry.index!.array as Uint32Array]}
                    friction={DRIVING_GROUND_FRICTION} />
            </RigidBody>}
        </group>
        <Badlands i={i} j={j} field={field} preview={preview} distant={distant} rock={rock} />
        {i === 0 && <>
            <Ribbon from={field.originZ} length={TILE} map={road} preview={preview} />
            {!preview && <Outpost row={j} />}
        </>}
    </group>;
});

/** Never evict the ground under an unoccupied vehicle or a dropped part. */
export function Wildy({ shop }: { shop?: Shop }) {
    const preview = !shop;
    const world = useWorld();
    const residency = useMemo(() => createTerrainResidency({ i: 0, j: rowAt(0) }, 10, 0), []);
    const tiles = useStore(residency.store);
    const nextScan = useRef(0);
    const map = useMemo(() => {
        const texture = createKolmoTerrainTexture();
        texture.repeat.set(22, 22);
        return texture;
    }, []);
    const rock = useMemo(() => sandstoneMaterial(), []);
    useStrictModeDispose(rock, m => m.dispose());
    const road = useMemo(() => createKolmoRoadTexture(true), []);
    useStrictModeDispose(map, t => t.dispose());
    useStrictModeDispose(road, t => t.dispose());
    useFrame(({ camera }) => {
        if (!shop) return;
        const now = performance.now();
        if (nextScan.current > now) return;
        nextScan.current = now + 100;
        const { x, z } = camera.position;
        const keep: TerrainCell[] = [];
        function retain(a: number, b: number) {
            if (b < WILDY_START) return;
            const i = tileColumn(a), j = rowAt(b);
            keep.push({ i, j });
        }
        for (const e of world.query(VehicleTrait)) {
            const p = e.get(VehicleTrait)?.handle?.body?.translation();
            if (p) retain(p.x, p.z);
        }
        for (const e of world.query(AssemblyTrait)) {
            const body = e.get(AssemblyTrait)?.handle;
            if (!body?.isDynamic()) continue;
            const p = body.translation();
            retain(p.x, p.z);
        }
        for (const item of shop.items.values()) {
            const l = item.location;
            if (l.at === "loose") retain(l.position[0], l.position[2]);
        }
        residency.update({ i: tileColumn(x), j: rowAt(z) }, keep);
    });
    return <>
        <Ribbon from={BRIDGE_START} length={WILDY_START - BRIDGE_START} map={road} preview={preview} />
        <Bridge preview={preview} />
        {tiles.map(({ i, j, distant }) => <Land key={i + "/" + j} i={i} j={j} map={map} road={road} rock={rock} distant={distant} preview={preview || distant} />)}
    </>;
}
