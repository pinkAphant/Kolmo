import { Suspense, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import type { Expedition } from "./expedition.ts";
import { HomeCabins } from "./Outposts.tsx";
import { Wildy } from "./Wildy.tsx";
import { Daylight, IslandGrove } from "./Scenery.tsx";
import { useFrame } from "@react-three/fiber";
import { RigidBody, TrimeshCollider } from "@pinkaphant/react-three-rapier";
import { readScene, type KhrParsedAsset } from "@khr3/r3f";
import { vehicleSource } from "../../src/cad/gameGlb.ts";
import { PlacedProp } from "./libraryState.ts";
import { useQuery } from "koota/react";
import type { KolmoAssetBundle } from "../../src/cad/bundle.ts";
import { compileKolmogorovRecipeBundle, disposeRigBundle, type VehicleArchetypeId } from "../../src/cars/index.ts";
import { PeerScene } from "../../src/net/PeerScene.tsx";
import { WorkshopTools } from "./WorkshopTools.tsx";
import { WorldPlacementRig } from "./WorldPlacementRig.tsx";
import { Water } from "../../src/OceanWater.tsx";
import { WorkshopWorld, useWorkshop, breakPanel, type Shop } from "./WorkshopWorld.tsx";
import { decode, parkedSchema, type Car } from "../../src/net/workshop.ts";
import { KolmoRoomClient } from "../../src/net/roomClient.ts";
import { Terrain } from "../../src/Terrain.tsx";
import { Vehicle } from "../../src/Vehicle.tsx";
import { Actor } from "../../src/Actor.tsx";
import { Firearm } from "../../src/Firearm.tsx";
import { Prop } from "../../src/Prop.tsx";
import { SeatHandoff } from "../../src/ecs/seatHandoff.tsx";
import { usePlay, KolmoAssetBoundary, useStrictModeDispose } from "../../src/playContext.ts";
import { DRIVING_GROUND_FRICTION } from "../../src/ground.ts";
import { createKolmoRoadTexture } from "../../src/textures.ts";
import { ISLAND, ISLAND_CENTER, ISLAND_SIZE, SEA_LEVEL_M, islandHeightsForRapier, roadOnIsland, surfaceAt } from "./island.ts";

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
    useStrictModeDispose(geometry, (geo) => geo.dispose());
    useStrictModeDispose(map, (tex) => tex.dispose());
    return (
        <RigidBody type="fixed" colliders={false} friction={DRIVING_GROUND_FRICTION}>
            <TrimeshCollider args={[ribbon.positions, ribbon.indices]} friction={DRIVING_GROUND_FRICTION} />
            <mesh geometry={geometry} dispose={null} receiveShadow>
                <meshStandardMaterial flatShading map={map} roughness={0.92} metalness={0} />
            </mesh>
        </RigidBody>
    );
}

function FaceHighway(): null {
    const play = usePlay();
    const oriented = useRef(false);
    useFrame(() => {
        if (!oriented.current && play.camRef.current && play.actorRef.current) {
            play.camRef.current.rotateTo(Math.PI - 0.39, 1.29, false);
            oriented.current = true;
        }
    });
    return null;
}

/** Give the remote driver exclusive rendering of this car until it is parked. */
type SharedCarProps = {
    shop: Shop;
    client?: KolmoRoomClient | null;
    id: Car;
    label: string;
    bundle: KolmoAssetBundle;
    position: [number, number, number];
};

function SharedCar(props: SharedCarProps) {
    const { shop, id, client } = props;
    const record = shop.snapshot.meta["shop/park/" + id];
    const parked = useMemo(() => decode(parkedSchema, record), [record]);
    if (parked?.driver && parked.driver !== client?.selfId) return null;
    return <LocalCar {...props} record={record} />;
}

function LocalCar({ shop, id, label, bundle, position, record }: SharedCarProps & { record?: string }) {
    // A server parking pose is initial data. Never teleport a running body on a room edit.
    const [initial] = useState(() => decode(parkedSchema, record));
    return (
        <Vehicle
            id={id}
            label={label}
            headlights={false}
            bundle={bundle}
            workshopCar={id}
            missingParts={shop.missing.get(id)}
            onPartBreak={(part, n) => breakPanel(shop, id, part, n)}
            position={initial?.position ?? position}
            quaternion={initial?.quaternion}
        />
    );
}

function stockCar(archetype: VehicleArchetypeId, engineHpOverride: number) {
    // Keep first-gear thrust near the rear axle's grip. Give the driven tires
    // enough lateral grip to track straight under power on the shoulder.
    const car = compileKolmogorovRecipeBundle({ archetype }, { engineHpOverride });
    for (const wheel of car.wheels) {
        if (wheel.drive && !wheel.steer) wheel.tireGripFactor = 1.6;
    }
    // Closer upper ratios keep the stock engines pulling after an upshift.
    if (car.tune) car.tune.gearRatios = [3.2, 2.1, 1.55, 1.22, 1];
    return car;
}

/** Start the suspension just above contact at the highest wheel on the grade. */
function stockPosition(car: KolmoAssetBundle, x: number, z: number): [number, number, number] {
    let y = -Infinity;
    for (const wheel of car.wheels) {
        const [dx, dy, dz] = wheel.position;
        y = Math.max(y, surfaceAt(x + dx, z + dz, wheel.radius - dy)[1]);
    }
    return [x, y + 0.02, z];
}

/** Keep placement membership changes local to the mounted props. */
export function PlacedProps() {
    const placements = useQuery(PlacedProp);
    return placements.map((entity) => {
        const { placement } = entity.get(PlacedProp)!;
        const yaw = placement.yawRad ?? 0;
        return (
            <KolmoAssetBoundary key={placement.instanceId}>
                <Prop
                    id={placement.instanceId}
                    bundle={placement.bundle}
                    position={placement.position}
                    rotation={[0, yaw, 0]}
                    fixed={placement.fixed}
                />
            </KolmoAssetBoundary>
        );
    });
}

/** The same island the menu is looking at, now with a collider, a road on that surface, two cars, firearms, and spawned library props. */
export function PlayWorld({
    run,
    test,
    character = null,
    roomClient = null,
}: {
    readonly run: Expedition;
    readonly test?: {bytes:Uint8Array,bundle:KolmoAssetBundle}|null;
    readonly character?: KolmoAssetBundle | null;
    readonly roomClient?: KolmoRoomClient | null;
}): React.JSX.Element {
    const client = useMemo(() => roomClient ?? new KolmoRoomClient({ mode: "solo", roomId: "island" }), [roomClient]);
    const shop = useWorkshop(client, run);
    const heights = useMemo(() => islandHeightsForRapier(), []);
    const sedan = useMemo(() => test?.bundle ?? stockCar("car-4door-trunk", 170), [test]);
    const testAsset = useMemo<KhrParsedAsset | undefined>(() => {
        const source = test && vehicleSource(test.bundle);
        return source ? readScene(source, "Workshop") : undefined;
    }, [test]);
    const pickup = useMemo(() => stockCar("pickup", 195), []);
    const peerVehicles = useMemo(() => ({ sedan, pickup }), [sedan, pickup]);
    useStrictModeDispose(test?null:sedan, (b) => disposeRigBundle(b));
    useStrictModeDispose(pickup, (b) => disposeRigBundle(b));
    const carAt = useMemo(() => stockPosition(sedan, 6, 8), [sedan]);
    const truckAt = useMemo(() => stockPosition(pickup, -8, 28), [pickup]);
    const standAt = test ? surfaceAt(8,8,1.6) : surfaceAt(7.95, 6.5, 1.6);
    return (
        <>
            {roomClient ? (
                <PeerScene missing={shop.missing} client={roomClient} vehicles={peerVehicles} avatar={character} />
            ) : null}
            <Daylight />
            <FaceHighway />
            <IslandGrove />
            <HomeCabins />
            <Wildy shop={shop} />
            <SeatHandoff carrying={!!shop.hand} />
            <WorkshopTools shop={shop} />
            <WorldPlacementRig shop={shop} />
            <WorkshopWorld shop={shop} fleet={peerVehicles} />
            <Water level={SEA_LEVEL_M} size={[640, 640]} horizon={4096} segments={96} amplitude={0.22} wavelength={22} foam={0.95} />
            <Terrain
                alternate
                heights={heights}
                segments={[ISLAND.rows - 1, ISLAND.columns - 1]}
                size={ISLAND_SIZE}
                position={[ISLAND_CENTER[0], ISLAND_CENTER[1], ISLAND_CENTER[2]]}
                friction={DRIVING_GROUND_FRICTION}
                color="#8da85a"
            />
            <Road />
            <Suspense fallback={null}>
                <KolmoAssetBoundary>
                    {test?<Vehicle bundle={sedan} asset={testAsset} bytes={test.bytes} id="sedan" label="Workshop" position={carAt}/>:<SharedCar
                        shop={shop}
                        client={roomClient}
                        id="sedan"
                        label="Sedan"
                        bundle={sedan}
                        position={carAt}
                    />}
                </KolmoAssetBoundary>
                <KolmoAssetBoundary>
                    <SharedCar
                        shop={shop}
                        client={roomClient}
                        id="pickup"
                        label="Pickup"
                        bundle={pickup}
                        position={truckAt}
                    />
                </KolmoAssetBoundary>
                <PlacedProps />
            </Suspense>
            <Actor position={standAt} view="fps" bundle={character ?? undefined} />
            <Firearm enabled={!shop.hand} />
        </>
    );
}
