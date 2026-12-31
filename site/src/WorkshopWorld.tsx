import { crateParts } from "./placementPreview.ts";
import { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, useSyncExternalStore } from "react";
import { useFrame } from "@react-three/fiber";
import { ConvexHullCollider, CuboidCollider, RigidBody, type RapierRigidBody } from "@pinkaphant/react-three-rapier";
import { useWorld } from "koota/react";
import * as T from "three";
import type { KolmoRoomClient } from "../../src/net/roomClient.ts";
import type { C12RoomPiece } from "../../src/net/protocol.ts";
import {
    cars,
    itemsFor,
    sockets,
    plans,
    impactBreaks,
    fieldPosition,
    type Car,
    type Item,
    type Action,
    type Slot,
} from "../../src/net/workshop.ts";
import { fieldGraph } from "../../src/ecs/workshop.ts";
import type { KolmoAssetBundle } from "../../src/cad/bundle.ts";
import { Settlement, type SettlementProps } from "../../src/Settlement.tsx";
import { fractureGlassPaneVoronoi } from "../../src/shatter.ts";
import { useStrictModeDispose } from "../../src/playContext.ts";
import { C12_WINDOW_WIDTH, C12_WINDOW_HEIGHT, C12_WINDOW_SILL_Y } from "../../src/buildings/placement.ts";
import type { Expedition } from "./expedition.ts";
import { surfaceAt, roadX } from "./island.ts";

export type Fleet = Record<Car, KolmoAssetBundle>;
export function useWorkshop(client: KolmoRoomClient, run: Expedition) {
    useEffect(() => run.listen(client), [client, run]);
    const world = useWorld();
    const graph = useMemo(() => fieldGraph(world), [world, client]);
    const get = useCallback(() => client.getSnapshot(), [client]);
    const subscribe = useCallback(
        (fn: () => void) =>
            client.subscribe((msg) => {
                if (msg.type === "room:applied" || msg.type === "room:snapshot") fn();
            }),
        [client],
    );
    const snapshot = useSyncExternalStore(subscribe, get);
    const shop = useMemo(() => {
        const items = itemsFor(snapshot.meta),
            mounted = new Map<string, string>(),
            stored = new Map<string, string[]>();
        const pieces = snapshot.c12Pieces.filter(
            (p) => p.id.startsWith("plot/") && plans.some((plan) => p.kind === plan),
        );
        let hand: string | undefined;
        for (const [id, { location: l, slot }] of items) {
            if (l.at === "mounted") mounted.set(l.car + "/" + slot, id);
            if (l.at === "held" && l.by === client.selfId) hand = id;
            if (l.at === "stored") stored.set(l.container, [...(stored.get(l.container) ?? []), id]);
        }
        const missing = new Map<string, Set<string>>();
        for (const car of cars) missing.set(car, new Set(sockets.filter((s) => !mounted.has(car + "/" + s))));
        const send = (action: Action) => client.dispatch({ kind: "workshop", action });
        return { run, client, snapshot, items, pieces, mounted, stored, missing, hand, send, graph };
    }, [snapshot, client, graph, run]);
    useLayoutEffect(() => () => graph.dispose(), [graph]);
    useLayoutEffect(() => {
        graph.sync(shop.items, shop.pieces);
    }, [graph, shop]);
    return shop;
}
export type Shop = ReturnType<typeof useWorkshop>;

// Contacts can report the same part on consecutive physics steps before the
// server acknowledges removal. Only publish one request per outstanding claim.
const breaking = new WeakMap<T.Object3D, number>();
export function breakPanel(shop: Shop, car: Car, part: T.Object3D, impulse: number) {
    const id = shop.mounted.get(car + "/" + part.name);
    if (!id) return false;
    const time = performance.now();
    if (time < (breaking.get(part) ?? 0)) return true;
    const version = shop.items.get(id)!.version;
    const name = part.name;
    // A hinge origin lies directly above the tire. Spawn the free collider at
    // the center of the same geometry used by Salvage, clear of the sill.
    const orientation = part.getWorldQuaternion(new T.Quaternion()).normalize();
    const center = new T.Box3().setFromObject(part).getCenter(new T.Vector3());
    const normal = new T.Vector3();
    if (name === "hood") normal.y = 1;
    else if (name.endsWith("_fl")) normal.x = 1;
    else if (name.endsWith("_fr")) normal.x = -1;
    else normal.z = name === "bumper_front" ? 1 : -1;
    normal.applyQuaternion(orientation);
    center.addScaledVector(normal, 0.21);
    const power = Math.min(5, impulse / 800);
    const action: Action = {
        op: "break",
        id,
        version,
        position: center.toArray(),
        quaternion: orientation.toArray(),
        kick: [power * normal.x, 1.2 + power * normal.y, power * normal.z],
        impulse: Math.min(1e6, impulse),
    };
    if (!fieldPosition.safeParse(action.position).success) return false;
    breaking.set(part, time + 350);
    shop.send(action);
    return true;
}

type Point = [number, number, number];
type Batch = SettlementProps["batches"][number];
function batchesFor(pieces: readonly C12RoomPiece[]) {
    const groups = new Map<Batch["kind"], C12RoomPiece[]>();
    for (const p of pieces) {
        if (p.kind === "Crate") continue;
        const key = p.kind as Batch["kind"];
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key)!.push(p);
    }
    if (groups.has("Doorway")) groups.set("DoorLeaf", groups.get("Doorway")!);
    const matrix = new T.Matrix4();
    const batches: Batch[] = [];
    for (const [kind, list] of groups) {
        const matrices = new Float32Array(list.length * 16);
        list.forEach((p, i) =>
            matrix
                .makeRotationY((p.yawStep * Math.PI) / 6)
                .setPosition(...p.position)
                .toArray(matrices, i * 16),
        );
        batches.push({ kind, count: list.length, matrices, pieceIds: list.map((p) => p.id) });
    }
    return batches;
}

function Timber({ position, size, color }: { position: Point; size: Point; color: string }) {
    return (
        <mesh position={position} castShadow>
            <boxGeometry args={size} />
            <meshStandardMaterial color={color} roughness={1} flatShading fog={false} />
        </mesh>
    );
}
function Crate({ piece }: { piece: C12RoomPiece }) {
    return (
        <RigidBody
            type="fixed"
            position={piece.position}
            rotation={[0, (piece.yawStep * Math.PI) / 6, 0]}
            colliders={false}
        >
            <CuboidCollider args={[0.55, 0.36, 0.37]} position={[0, 0.36, 0]} />
            <group userData={{ container: piece.id }} name={"Storage " + piece.id}>
                {crateParts.map((part, i) => <Timber key={i} {...part} />)}
            </group>
        </RigidBody>
    );
}
function FuelCan() {
    return (
        <group>
            <Timber position={[0, 0, 0]} size={[0.37, 0.45, 0.2]} color="#b73522" />
            <Timber position={[0, 0.3, 0]} size={[0.21, 0.035, 0.055]} color="#85291a" />
            {[-0.09, 0.09].map((x) => (
                <Timber key={x} position={[x, 0.26, 0]} size={[0.035, 0.105, 0.055]} color="#85291a" />
            ))}
            <Timber position={[0, 0, 0]} size={[0.375, 0.095, 0.204]} color="#ffd36d" />
            <mesh position={[-0.145, 0.235, 0]}>
                <cylinderGeometry args={[0.04, 0.04, 0.04, 8]} />
                <meshStandardMaterial color="#262627" />
            </mesh>
        </group>
    );
}
export function depot(north: boolean): Point {
    const z = north ? 66 : -19;
    return surfaceAt(roadX(z) + (north ? -8 : 8), z, 0.18);
}
function partSpawn(id: string, slot: Slot): Point {
    const [x, , z] = depot(id.startsWith("north"));
    const index = ["wheel_fl", "door_fl", "hood", "tank", "engine"].indexOf(slot);
    return surfaceAt(x - 2 + index * 1.3, z + 2.7, 1);
}
const turnPart = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), Math.PI * 0.35);
function Salvage({ id, item, shop, fleet }: { id: string; item: Item; shop: Shop; fleet: Fleet }) {
    const body = useRef<RapierRigidBody>(null);
    const l = item.location,
        held = l.at === "held";
    const pose = useMemo(() => ({ dir: new T.Vector3(), point: new T.Vector3(), q: new T.Quaternion() }), []);
    const model = useMemo(() => {
        const donor = id.startsWith("pickup") ? fleet.pickup : fleet.sedan;
        const node = donor.scene.getObjectByName(item.slot)?.clone(true);
        const extent = new T.Vector3(0.19, 0.26, 0.11);
        if (node) {
            node.visible = true;
            node.position.set(0, 0, 0);
            const bounds = new T.Box3().setFromObject(node);
            node.position.sub(bounds.getCenter(new T.Vector3()));
            bounds.getSize(extent).multiplyScalar(0.5);
        }
        return { node, half: extent.toArray() };
    }, [id, item.slot, fleet]);
    useFrame(({ camera }) => {
        if (!held || !body.current) return;
        const { point, q, dir } = pose;
        if (l.by === shop.client.selfId) {
            camera.getWorldDirection(dir);
            point.copy(camera.position).addScaledVector(dir, 1.55);
            point.y -= 0.34;
            q.copy(camera.quaternion);
            if (item.slot.startsWith("door") || item.slot.startsWith("wheel")) q.multiply(turnPart);
        } else {
            const peer = shop.client.getPeers().get(l.by);
            if (!peer) return;
            q.fromArray(peer.quaternion);
            point.set(0, 0, 1.25).applyQuaternion(q).add(dir.fromArray(peer.position));
        }
        body.current.setNextKinematicTranslation(point);
        body.current.setNextKinematicRotation(q);
    });
    if (l.at !== "loose" && l.at !== "held") return null;
    return (
        <RigidBody
            ref={body}
            userData={{ ecctrl: { excludeVehicleRay: true } }}
            {...(l.at === "loose" && l.quaternion ? { quaternion: l.quaternion } : {})}
            type={held ? "kinematicPosition" : "dynamic"}
            colliders={false}
            position={item.version === 0 ? partSpawn(id, item.slot) : l.position}
            {...(l.at === "loose" && l.kick ? { linearVelocity: l.kick } : {})}
            angularDamping={1.5}
            linearDamping={0.25}
        >
            {!held && <CuboidCollider args={model.half} mass={item.slot === "tank" ? 12 : 26} />}
            <group userData={{ partId: id }} name={"Salvage " + id}>
                {item.slot === "tank" ? <FuelCan /> : model.node && <primitive object={model.node} dispose={null} />}
            </group>
        </RigidBody>
    );
}
function Depot({ north, donor }: { north: boolean; donor: KolmoAssetBundle }) {
    const site = useMemo(() => {
        const [x, y, z] = depot(north);
        const wreck = donor.scene.clone(true);
        for (const n of ["wheel_fl", "door_fl", "hood", "engine"]) wreck.getObjectByName(n)?.removeFromParent();
        return {
            wreck,
            position: [x, y, z] as Point,
            batches: batchesFor(
                ["FoundationSquare", "Wall", "Floor"].map((kind, i) => ({
                    kind,
                    id: "depot" + i,
                    position: [x, y + (i === 2 ? 3 : 0), z - (i === 1 ? 1.5 : 0)],
                    yawStep: 0,
                    updatedAtMs: 0,
                })),
            ),
        };
    }, [north, donor]);
    return (
        <group name="Roadside salvage">
            <Settlement batches={site.batches} skinTheme="industrial" />
            <RigidBody type="fixed" colliders={false} position={site.position}>
                <CuboidCollider args={[2.1, 0.54, 0.91]} position={[0, 0.6, 0]} />
                <primitive
                    object={site.wreck}
                    position={[0, 0.65, 0]}
                    rotation={[0, Math.PI / 2, 0.12]}
                    dispose={null}
                />
                {[-1.43, 1.43].map((x) => (
                    <Timber key={x} position={[x, 1.5, 1.43]} size={[0.12, 3, 0.12]} color="#584735" />
                ))}
                <Timber position={[0, 2.77, 1.48]} size={[3.12, 0.22, 0.18]} color="#d2561f" />
            </RigidBody>
        </group>
    );
}

function Shards({ pane }: { pane: C12RoomPiece }) {
    const shards = useMemo(
        () =>
            fractureGlassPaneVoronoi({
                widthM: C12_WINDOW_WIDTH,
                heightM: C12_WINDOW_HEIGHT,
                seedCount: 26,
                rngSeed: pane.updatedAtMs >>> 0,
            }).shards,
        [pane],
    );
    useStrictModeDispose(shards, (list) => {
        for (const shard of list) shard.geometry.dispose();
    });
    const rot = (pane.yawStep * Math.PI) / 6;
    const [x, y, z] = pane.position;
    return (
        <group
            name="Window shards"
            position={[x, y + C12_WINDOW_SILL_Y + C12_WINDOW_HEIGHT * 0.5, z]}
            rotation={[0, rot, 0]}
        >
            {shards.map(({ index, localOffset, geometry, hullVertices, volumeApproxM3, userData }) => (
                <RigidBody
                    key={index}
                    position={localOffset}
                    colliders={false}
                    userData={userData}
                    linearVelocity={[
                        localOffset[0] * 3 - Math.sin(rot) * 2,
                        localOffset[1] * 2 + 0.4,
                        -Math.cos(rot) * 2,
                    ]}
                    angularVelocity={[4 + index, -2, 3 - index * 0.5]}
                >
                    <ConvexHullCollider args={[hullVertices]} mass={volumeApproxM3 * 2450} />
                    <mesh geometry={geometry} dispose={null}>
                        <meshStandardMaterial
                            transparent
                            opacity={0.65}
                            color="#a7edfa"
                            flatShading
                            fog={false}
                            side={T.DoubleSide}
                        />
                    </mesh>
                </RigidBody>
            ))}
        </group>
    );
}

/** No replay of transient debris when joining a world with old broken windows. */
function GlassDebris({ client }: { client: KolmoRoomClient }) {
    const [panes, setPanes] = useState<C12RoomPiece[]>([]);
    useEffect(() => {
        const active = new Map<string, ReturnType<typeof setTimeout>>();
        const off = client.subscribe((event, snapshot) => {
            if (event.type !== "room:applied" || event.command.kind !== "meta:set") return;
            const key = event.command.key;
            if (!key.startsWith("shop/damage/") || active.has(key) || active.size >= 6) return;
            const pane = snapshot.c12Pieces.find((p) => p.id === key.slice(12) && p.kind === "Wall");
            if (!pane) return;
            setPanes((prev) => [...prev, pane]);
            active.set(
                key,
                setTimeout(() => {
                    active.delete(key);
                    setPanes((prev) => prev.filter((p) => p !== pane));
                }, 2200),
            );
        });
        return () => {
            off();
            for (const timeout of active.values()) clearTimeout(timeout);
        };
    }, [client]);
    return (
        <>
            {panes.map((pane) => (
                <Shards key={pane.id} pane={pane} />
            ))}
        </>
    );
}

export function WorkshopWorld({ shop, fleet }: { shop: Shop; fleet: Fleet }) {
    const batches = useMemo(() => batchesFor(shop.pieces), [shop.pieces]);
    const damage = useMemo(
        () =>
            new Set(
                shop.pieces
                    .filter((p) => shop.snapshot.meta["shop/damage/" + p.id] === String(p.updatedAtMs))
                    .map((p) => p.id),
            ),
        [shop],
    );
    return (
        <>
            <GlassDebris client={shop.client} />
            <Depot north donor={fleet.sedan} />
            <Depot north={false} donor={fleet.sedan} />
            <Settlement
                batches={batches}
                damage={damage}
                onImpact={(id, impulse) => {
                    const piece = shop.pieces.find((p) => p.id === id);
                    if (piece && !damage.has(id) && impactBreaks(piece.kind, impulse))
                        shop.send({ op: "strike", id, impulse });
                }}
            />
            {shop.pieces
                .filter((p) => p.kind === "Crate")
                .map((p) => (
                    <Crate key={p.id} piece={p} />
                ))}
            {[...shop.items].map(
                ([id, item]) =>
                    item.location.at !== "mounted" &&
                    item.location.at !== "stored" && (
                        <Salvage key={id + item.version} id={id} item={item} shop={shop} fleet={fleet} />
                    ),
            )}
        </>
    );
}
