import { memo, Suspense, useMemo } from "react";
import { useLoader } from "@react-three/fiber";
import { CuboidCollider, RigidBody } from "@pinkaphant/react-three-rapier";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { Matrix4 } from "three";
import { Settlement } from "../../src/Settlement.tsx";
import type { KolmoC12Batch } from "../../src/buildings/placement.ts";
import { stopFor } from "../../src/net/route.ts";
import { cabins, stopCabin } from "./landmarks.ts";
import type { Point } from "./wildy.ts";

function Salvaged({ id, at, yaw = 0 }: { id: string; at: Point; yaw?: number }) {
    const { scene } = useLoader(GLTFLoader, "/cubicwave/" + id + ".glb");
    const instance = useMemo(() => scene.clone(true), [scene]);
    return <primitive object={instance} position={at} rotation-y={yaw} dispose={null} />;
}

function shell([x, y, z]: Point, side: number) {
    const groups = new Map<KolmoC12Batch["kind"], number[]>();
    function add(kind: KolmoC12Batch["kind"], a: number, b: number, c: number, rotation = 0) {
        const values = groups.get(kind) ?? [];
        values.push(...new Matrix4().makeRotationY(rotation).setPosition(x + a, y + b, z + c).elements);
        groups.set(kind, values);
    }
    for (const a of [-1.5, 1.5]) {
        for (const c of [-1.5, 1.5]) {
            add("FoundationSquare", a, 0, c);
            add("Floor", a, 3, c);
            add("Wall", a, 0, c * 2, c > 0 ? 0 : Math.PI);
            add(a * side < 0 && c < 0 ? "Doorway" : "Wall", a * 2, 0, c, Math.sign(a) * Math.PI / 2);
        }
    }
    groups.set("DoorLeaf", groups.get("Doorway")!);
    return [...groups].map(([kind, values]) => ({ kind, count: values.length / 16, matrices: new Float32Array(values) }));
}

const Cabin = memo(function Cabin({ at, side, variant }: { at: Point; side: number; variant: number }) {
    const batches = useMemo(() => shell(at, side), [at, side]);
    const color = ["#b34328", "#25736e", "#c37d2d"][variant % 3];
    return <group name="Supply cabin">
        <Settlement batches={batches} skinTheme={variant % 2 ? "industrial" : "rambler"} />
        <RigidBody type="fixed" colliders={false} position={at}>
            <mesh position-y={3.07}><boxGeometry args={[6.45, 0.24, 6.45]} /><meshStandardMaterial color={color} /></mesh>
            <mesh position-y={-0.42}><boxGeometry args={[5.98, 0.49, 5.98]} /><meshStandardMaterial color="#766558" /></mesh>
            <mesh position={[-3.4 * side, -0.14, -1.5]}><boxGeometry args={[0.96, 0.09, 1.6]} /><meshStandardMaterial color="#94704e" /></mesh>
            <CuboidCollider args={[3.225, 0.12, 3.225]} position={[0, 3.07, 0]} />
            <CuboidCollider args={[2.99, 0.245, 2.99]} position={[0, -0.42, 0]} />
            <CuboidCollider args={[0.48, 0.045, 0.8]} position={[-3.4 * side, -0.14, -1.5]} />
            <CuboidCollider args={[0.46, 0.91, 0.44]} position={[-2.35, 0.91, 2.28]} />
            <CuboidCollider args={[0.73, 0.63, 0.41]} position={[0, 0.63, 2.36]} />
            <CuboidCollider args={[0.38, 0.22, 1.02]} position={[2.26, 0.22, 1.48]} />
            <CuboidCollider args={[0.55, 0.97, 0.26]} position={[0, 0.97, -2.5]} />
            <Suspense fallback={null}>
                <Salvaged id="c12_rustbelt_fridge" at={[-2.35, 0, 2.28]} yaw={Math.PI} />
                <Salvaged id="c12_rustbelt_repair_bench" at={[0, 0, 2.36]} yaw={Math.PI} />
                <Salvaged id="roadtrip_folding_camp_cot" at={[2.26, 0, 1.48]} />
                <Salvaged id="c12_scrap_locker" at={[0, 0, -2.5]} yaw={Math.PI / 2} />
                <Salvaged id="roadtrip_retro_steel_cooler" at={[-1.26, 0, 2.37]} />
                <Salvaged id="roadtrip_coleman_gas_lantern" at={[-1.26, 0.38, 2.37]} />
                <Salvaged id="roadtrip_canvas_duffel_pack" at={[2.27, 0.44, 1.98]} />
                <Salvaged id="roadtrip_igloo_water_jug_5gal" at={[0.97, 0, -2.45]} />
                <Salvaged id="c12_crimson_small_wood_box" at={[-0.97, 0, -2.45]} />
                {variant % 2 === 0 && <Salvaged id="roof_tar_water_tower" at={[1.8, 3.19, 1.68]} />}
            </Suspense>
        </RigidBody>
    </group>;
});

export const HomeCabins = memo(function HomeCabins() {
    return cabins.map((at, i) => <Cabin key={i} at={at} variant={i} side={Math.sign(at[0])} />);
});

export const Outpost = memo(function Outpost({ row }: { row: number }) {
    const stop = stopFor(row);
    const location = useMemo(() => stopCabin(row), [row]);
    return <>
        <Cabin at={location} side={stop.side} variant={row} />
        {stop.pump && <RigidBody type="fixed" colliders={false} name="Fuel pump" position={[stop.x + stop.side * 6, stop.y, stop.z]}>
            <mesh position-y={3.65}><boxGeometry args={[4.4, 0.32, 7]} /><meshStandardMaterial color="#c64624" /></mesh>
            <mesh position-y={3.45}><boxGeometry args={[4.28, 0.12, 6.84]} /><meshStandardMaterial color="#ffdda1" /></mesh>
            <CuboidCollider position={[0, 3.65, 0]} args={[2.2, 0.16, 3.5]} />
            {[-2.2, 2.2].map(z => <group key={z}>
                <mesh position={[0, 1.65, z]}><boxGeometry args={[0.2, 3.65, 0.2]} /><meshStandardMaterial color="#f6e7c1" /></mesh>
                <CuboidCollider position={[0, 1.7, z]} args={[0.1, 1.85, 0.1]} />
            </group>)}
            <CuboidCollider position={[0, 0.9, 0]} args={[0.34, 0.95, 0.52]} />
            <Suspense fallback={null}>
                <Salvaged id="station_digital_dual_pump" at={[0, -0.05, 0]} yaw={-stop.side * Math.PI / 2} />
                <Salvaged id="station_oil_can_trash_drum" at={[0, -0.05, 1.36]} />
            </Suspense>
        </RigidBody>}
    </>;
});
