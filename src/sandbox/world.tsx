import { Suspense, useEffect, useMemo } from "react";
import * as THREE from "three";
import { RigidBody, TrimeshCollider } from "@react-three/rapier";
import { useWorld } from "koota/react";
import { makeTerrain } from "@khr3/world";
import { roadFromPoints } from "@khr3/roads";
import { CAR_RECIPE_PRESETS, compileKolmogorovRecipeBundle } from "../cars/index.ts";
import { Terrain } from "../Terrain.tsx";
import { C12SinglePiece } from "../Settlement.tsx";
import { Vehicle } from "../Vehicle.tsx";
import { Actor } from "../Actor.tsx";
import { Firearm } from "../Firearm.tsx";
import { Toolgun } from "../Toolgun.tsx";
import { BreakableJunk } from "../BreakableJunk.tsx";
import { SeatHandoff } from "../ecs/seatHandoff.tsx";
import { KolmoAssetBoundary, HandheldSlotTrait } from "../playContext.ts";
import { DRIVING_GROUND_FRICTION } from "../ground.ts";

function RoadStrip(): React.JSX.Element {
    const road = useMemo(() => roadFromPoints([
        [0, 0.2, -12],
        [0, 0.22, 10],
        [0, 2.4, 26],
        [0, 2.4, 40],
        [0, 0.28, 58],
        [0, 0.2, 74],
    ], 3.5, 2), []);
    const geometry = useMemo(() => {
        const samples = road.samples;
        const positions = new Float32Array(samples.length * 2 * 3);
        const indices: number[] = [];
        for (let i = 0; i < samples.length; i += 1) {
            const sample = samples[i]!;
            const leftX = sample.pos[0] + sample.left[0] * road.halfWidth;
            const leftZ = sample.pos[2] + sample.left[2] * road.halfWidth;
            const rightX = sample.pos[0] - sample.left[0] * road.halfWidth;
            const rightZ = sample.pos[2] - sample.left[2] * road.halfWidth;
            const y = sample.pos[1] + 0.04;
            const o = i * 6;
            positions[o] = leftX;
            positions[o + 1] = y;
            positions[o + 2] = leftZ;
            positions[o + 3] = rightX;
            positions[o + 4] = y;
            positions[o + 5] = rightZ;
            if (i > 0) {
                const a = (i - 1) * 2;
                indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
            }
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
        geo.setIndex(indices);
        geo.computeVertexNormals();
        return { positions, indices: new Uint32Array(indices), geo };
    }, [road]);
    return (
        <RigidBody type="fixed" colliders={false} friction={DRIVING_GROUND_FRICTION}>
            <TrimeshCollider args={[geometry.positions, geometry.indices]} friction={DRIVING_GROUND_FRICTION} />
            <mesh geometry={geometry.geo}>
                <meshStandardMaterial color="#3a3f46" roughness={0.9} />
            </mesh>
        </RigidBody>
    );
}

function Hotbar(): null {
    const world = useWorld();
    useEffect(() => {
        if (!world.has(HandheldSlotTrait)) {
            world.add(HandheldSlotTrait({ active: "firearm", armory: "pistol" }));
        }
        const onKey = (event: KeyboardEvent): void => {
            if (event.code === "Digit1") world.set(HandheldSlotTrait, { active: "firearm", armory: "pistol" });
            if (event.code === "Digit2") world.set(HandheldSlotTrait, { active: "toolgun", armory: null });
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [world]);
    return null;
}

export function SandboxWorld(): React.JSX.Element {
    const terrain = useMemo(() => makeTerrain(11, {
        columns: 65,
        rows: 65,
        originX: -64,
        originZ: -64,
        spacing: 2,
        amplitude: 0.4,
        wavelength: 40,
    }), []);
    const pickup = useMemo(() => compileKolmogorovRecipeBundle(CAR_RECIPE_PRESETS["stock-pickup"]!.recipe), []);
    const sedan = useMemo(() => compileKolmogorovRecipeBundle(CAR_RECIPE_PRESETS["street-sedan"]!.recipe), []);
    return (
        <>
            <color attach="background" args={["#9bb4c7"]} />
            <ambientLight intensity={0.55} />
            <directionalLight position={[30, 40, 12]} intensity={1.6} />
            <Hotbar />
            <SeatHandoff />
            <Terrain
                heights={terrain.heights}
                segments={[terrain.rows - 1, terrain.columns - 1]}
                size={[(terrain.columns - 1) * terrain.spacing, (terrain.rows - 1) * terrain.spacing]}
                position={[terrain.originX + ((terrain.columns - 1) * terrain.spacing) / 2, 0, terrain.originZ + ((terrain.rows - 1) * terrain.spacing) / 2]}
                friction={DRIVING_GROUND_FRICTION}
                color="#5d6b52"
            />
            <RoadStrip />
            <C12SinglePiece kind="FoundationSquare" position={[16, 0, 10]} yawStep={0} />
            <C12SinglePiece kind="Wall" position={[16, 0, 10]} yawStep={0} />
            <C12SinglePiece kind="Wall" position={[16, 0, 10]} yawStep={3} />
            <C12SinglePiece kind="Doorway" position={[16, 0, 10]} yawStep={6} />
            <C12SinglePiece kind="Wall" position={[16, 0, 10]} yawStep={9} />
            <C12SinglePiece kind="Roof" position={[16, 3, 10]} yawStep={0} />
            <Suspense fallback={null}>
                <KolmoAssetBoundary>
                    <Vehicle id="pickup" label="Pickup" bundle={pickup} position={[6, 0.6, 4]} />
                </KolmoAssetBoundary>
                <KolmoAssetBoundary>
                    <Vehicle id="sedan" label="Sedan" bundle={sedan} position={[-5, 0.6, 8]} />
                </KolmoAssetBoundary>
            </Suspense>
            <Actor position={[0, 1.4, 14]} view="tps" />
            <Firearm />
            <Toolgun enabled />
            <BreakableJunk position={[3, 1.2, 18]} color="#c2410c" />
            <BreakableJunk position={[-2.5, 1.4, 20]} color="#a16207" seed={9} />
        </>
    );
}
