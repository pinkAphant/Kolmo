import { Suspense, useEffect, useMemo } from "react";
import * as THREE from "three";
import { useThree } from "@react-three/fiber";
import { RigidBody, TrimeshCollider } from "@react-three/rapier";
import type { KolmoAssetBundle } from "../../src/cad/bundle.ts";
import { CAR_RECIPE_PRESETS, compileKolmogorovRecipeBundle } from "../../src/cars/index.ts";
import { Terrain } from "../../src/Terrain.tsx";
import { Vehicle } from "../../src/Vehicle.tsx";
import { Actor } from "../../src/Actor.tsx";
import { SeatHandoff } from "../../src/ecs/seatHandoff.tsx";
import { KolmoAssetBoundary } from "../../src/playContext.ts";
import { DRIVING_GROUND_FRICTION } from "../../src/ground.ts";
import { createKolmoRoadTexture } from "../../src/textures.ts";
import { ISLAND, ISLAND_CENTER, ISLAND_SIZE, islandHeightsForRapier, roadOnIsland, surfaceAt } from "./island.ts";

function Road(): React.JSX.Element {
    const ribbon = useMemo(() => roadOnIsland(), []);
    const geometry = useMemo(() => {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.BufferAttribute(ribbon.positions, 3));
        geo.setAttribute("uv", new THREE.BufferAttribute(ribbon.uvs, 2));
        geo.setIndex(Array.from(ribbon.indices));
        geo.computeVertexNormals();
        return geo;
    }, [ribbon]);
    const map = useMemo(() => createKolmoRoadTexture(true), []);
    return (
        <RigidBody type="fixed" colliders={false} friction={DRIVING_GROUND_FRICTION}>
            <TrimeshCollider args={[ribbon.positions, ribbon.indices]} friction={DRIVING_GROUND_FRICTION} />
            <mesh geometry={geometry}>
                <meshStandardMaterial map={map} roughness={0.92} metalness={0} />
            </mesh>
        </RigidBody>
    );
}

function AboveTheHill(): null {
    const camera = useThree((state) => state.camera);
    useEffect(() => {
        const [x, y, z] = surfaceAt(0, 22, 12);
        camera.position.set(x + 8, y, z + 10);
        camera.lookAt(x, y - 10, z);
    }, [camera]);
    return null;
}

/** The same island the menu is looking at, now with a collider, a road on that surface, and one garage car. */
export function PlayWorld({ character = null }: { readonly character?: KolmoAssetBundle | null }): React.JSX.Element {
    const heights = useMemo(() => islandHeightsForRapier(), []);
    const sedan = useMemo(() => compileKolmogorovRecipeBundle(CAR_RECIPE_PRESETS["street-sedan"]!.recipe), []);
    const pickup = useMemo(() => compileKolmogorovRecipeBundle(CAR_RECIPE_PRESETS["stock-pickup"]!.recipe), []);
    const carAt = surfaceAt(6, 8, 1.05);
    const truckAt = surfaceAt(-8, 28, 1.05);
    const standAt = surfaceAt(0, 22, 1.6);
    return (
        <>
            <color attach="background" args={["#8eacbe"]} />
            <AboveTheHill />
            <ambientLight intensity={0.55} />
            <directionalLight position={[40, 60, 20]} intensity={1.4} />
            <SeatHandoff />
            <Terrain
                heights={heights}
                segments={[ISLAND.rows - 1, ISLAND.columns - 1]}
                size={ISLAND_SIZE}
                position={[ISLAND_CENTER[0], ISLAND_CENTER[1], ISLAND_CENTER[2]]}
                friction={DRIVING_GROUND_FRICTION}
                color="#5d6b52"
            />
            <Road />
            <Suspense fallback={null}>
                <KolmoAssetBoundary>
                    <Vehicle id="sedan" label="Sedan" bundle={sedan} position={carAt} />
                </KolmoAssetBoundary>
                <KolmoAssetBoundary>
                    <Vehicle id="pickup" label="Pickup" bundle={pickup} position={truckAt} />
                </KolmoAssetBoundary>
            </Suspense>
            <Actor position={standAt} view="tps" bundle={character ?? undefined} />
        </>
    );
}
