import { useDriveSound } from "./driveSound.ts";
import { memo, useLayoutEffect, useEffect, useEffectEvent, useMemo, useRef } from "react";
import * as T from "three";
import { createPortal, useFrame, useThree } from "@react-three/fiber";
import { useQuery, useWorld } from "koota/react";
import { createFuelMeter, drivingHint } from "./roadFuel.ts";
import { createFieldInstruments } from "./instruments.ts";
import { Fullscreen, Container, Text } from "@react-three/uikit";
import { createStore } from "zustand/vanilla";
import { useStore } from "zustand";
import { createC12PieceGeometry } from "../../src/buildings/placement.ts";
import { nearPump, WILDY_START, rowAt, stopFor } from "../../src/net/route.ts";
import { recoverVehicle } from "./recovery.ts";
import { cost } from "./expedition.ts";
import { kolmoActions, readPilotTelemetry } from "../../src/ecs/actions.ts";
import { ActorTrait, ActorSessionTrait, PilotLink, VehicleTrait } from "../../src/ecs/traits.ts";
import { FieldVitals, Powertrain } from "../../src/ecs/workshop.ts";
import { HandheldSlotTrait, typingTarget, usePlay, useStrictModeDispose } from "../../src/playContext.ts";
import { checkBuild, plans, snapPiece, cars, sockets, type Car, type Plan } from "../../src/net/workshop.ts";
import type { KolmoVehicleHandle } from "../../src/vehicleMount.tsx";
import type { Shop } from "./WorkshopWorld.tsx";
import { surfaceAt } from "./island.ts";

function preview(plan?: Plan) {
    if (!plan) return null;
    if (plan === "Crate") return new T.BoxGeometry(1.1, 0.72, 0.74).translate(0, 0.36, 0);
    return createC12PieceGeometry(plan);
}
function inspectState() {
    const cast = new T.Raycaster();
    cast.far = 5;
    return {
        cast,
        point: new T.Vector3(),
        dir: new T.Vector3(),
        local: new T.Vector3(),
        hits: [] as T.Intersection[],
        id: "",
        container: "",
        car: undefined as Car | undefined,
        health: 100,
        stamina: 100,
        dy: 0,
        burn: createFuelMeter(),
        instruments: createFieldInstruments(),
        next: 0,
        until: 0,
        cabin: false,
        restoreView: false,
    };
}
type State = ReturnType<typeof inspectState>;
function inspect(s: State, scene: T.Scene, camera: T.Camera, shop: Shop, world: ReturnType<typeof useWorld>) {
    s.id = "";
    s.container = "";
    s.car = undefined;
    s.cast.set(camera.position, camera.getWorldDirection(s.dir));
    s.hits.length = 0;
    s.cast.intersectObjects(scene.children, true, s.hits);
    // A removed wheel leaves an empty arch. The socket remains a valid fit
    // target even when the ray passes cleanly through the opening.
    const held = shop.hand && shop.items.get(shop.hand);
    if (held && held.slot.startsWith("wheel")) {
        let nearest = s.cast.far ** 2;
        for (const entity of world.query(VehicleTrait)) {
            const vehicle = entity.get(VehicleTrait);
            const car = vehicle?.id as Car;
            const root = (vehicle?.handle as KolmoVehicleHandle | null)?.chassisVisual;
            if (!root || !cars.includes(car) || shop.mounted.has(car + "/" + held.slot)) continue;
            const wheels = vehicle?.bundle?.wheels;
            if (!wheels) continue;
            let socket;
            for (const wheel of wheels) {
                if (wheel.nodeName === held.slot) socket = wheel.position;
            }
            if (!socket) continue;
            root.localToWorld(s.local.fromArray(socket));
            const d2 = s.local.distanceToSquared(camera.position);
            if (d2 >= nearest || s.cast.ray.distanceSqToPoint(s.local) > 0.8 ** 2) continue;
            nearest = d2;
            s.car = car;
        }
        if (s.car) return;
    }
    for (const hit of s.hits) {
        if (hit.distance < 0.18) continue;
        let part: string | undefined;
        for (let obj: T.Object3D | null = hit.object; obj; obj = obj.parent) {
            if (!obj.visible) break;
            if (obj.userData.container) {
                s.container = obj.userData.container;
                return;
            }
            if (obj.userData.partId && obj.userData.partId !== shop.hand) {
                s.id = obj.userData.partId;
                return;
            }
            if (!part && obj.name) {
                const name = obj.name.replace(/^(?:glass_door|door_glass|window)_([fr][lr])$/, "door_$1");
                if (sockets.includes(name as (typeof sockets)[number])) part = name;
            }
            const car = obj.userData.workshopCar as Car | undefined;
            if (!car || !cars.includes(car)) continue;
            s.car = car;
            if (part) s.id = shop.mounted.get(car + "/" + part) ?? "";
            const root = obj.getObjectByName("Chassis");
            if (root) {
                root.worldToLocal(s.local.copy(hit.point));
                // Trim and glass are sometimes authored under the chassis rather than the leaf.
                const side = s.local.x > 0 ? "door_fl" : "door_fr";
                if (!s.id && Math.abs(s.local.x) > 0.69 && s.local.z > -0.32 && s.local.z < 0.95 && s.local.y < 0.58)
                    s.id = shop.mounted.get(car + "/" + side) ?? "";
                if (s.local.z < -1.45) s.container = car;
                if (!s.id && s.local.z > 1 && !shop.mounted.has(car + "/hood"))
                    s.id = shop.mounted.get(car + "/engine") ?? "";
            }
            return;
        }
    }
}

function target(s: State, camera: T.Camera, shop: Shop, kind: Plan, rotation: number) {
    camera.getWorldDirection(s.dir);
    const reach = Math.min(4.5, 1.65 / Math.max(0.01, -s.dir.y));
    s.point.copy(camera.position).addScaledVector(s.dir, reach);
    const x = Math.round(s.point.x / 3) * 3,
        z = Math.round(s.point.z / 3) * 3;
    const floor = shop.pieces.find((p) => p.kind === "FoundationSquare" && p.position[0] === x && p.position[2] === z);
    const adjacent = shop.pieces.find(
        (p) => p.kind === "FoundationSquare" && Math.hypot(p.position[0] - x, p.position[2] - z) === 3,
    );
    const height = floor?.position[1] ?? adjacent?.position[1] ?? surfaceAt(x, z, 0.18)[1];
    return snapPiece(kind, x, z, rotation, height, Date.now());
}

export function WorkshopTools({ shop }: { shop: Shop }) {
    const world = useWorld(),
        play = usePlay(),
        scene = useThree((s) => s.scene),
        camera = useThree((s) => s.camera);
    const store = useMemo(() => createStore(() => ({ plan: -1, turn: 0 })), []);
    const plan = plans[useStore(store, (s) => s.plan)];
    const sound = useDriveSound(shop.run, !!play.paused);
    const state = useMemo(inspectState, [shop.client]);
    const data = useMemo(() => readPilotTelemetry(world), [world]);
    const ghost = useRef<T.Mesh<T.BufferGeometry, T.MeshBasicMaterial>>(null);
    const geo = useMemo(() => preview(plan), [plan]);
    useStrictModeDispose(geo, (g) => g.dispose());

    const currentShop = useEffectEvent(() => shop);
    const client = shop.client;
    useEffect(() => {
        const feedback = (msg: string) => {
            state.instruments.sample.hint = msg;
            state.instruments.publish();
            state.until = performance.now() + 1800;
        };
        const unsubscribe = client.subscribe((msg) => {
            if (msg.type === "room:error") feedback(msg.error);
        });
        function key(e: KeyboardEvent) {
            const shop = currentShop();
            if (
                e.repeat ||
                play.paused ||
                typingTarget() ||
                document.documentElement.dataset.kolmoMenuOpen === "true" ||
                e.ctrlKey ||
                e.metaKey
            )
                return;
            readPilotTelemetry(world, data);
            if (e.code === "KeyN") {
                state.health = shop.run.eat(state.health);
                return;
            }
            if (data.mode !== "foot") {
                const actor = play.playerRef.current;
                const car = actor?.targetFor(PilotLink);
                const vehicle = car?.get(VehicleTrait);
                const id = shop.mounted.get(vehicle?.id + "/tank");
                const tank = id ? shop.items.get(id) : undefined;
                if (e.code === "KeyU" && car && tank?.fuel === 0 && data.position[2] >= WILDY_START && data.speedKmh < 3) {
                    const row = rowAt(data.position[2]);
                    const stop = stopFor(row - row % 2);
                    recoverVehicle(world, play.rapierWorldRef.current, car, [stop.x, stop.y + 0.9, stop.z]);
                    shop.run.tell("Towed to " + stop.name + " · Q to refuel");
                }
                if (e.code !== "KeyQ") return;
                if (!nearPump(data.position)) return shop.run.tell("Stop beside a fuel pump");
                if (data.speedKmh >= 3) return shop.run.tell("Brake before refueling");
                if (!id || !tank) return shop.run.tell("Fit a tank first");
                if (tank.fuel === 100) return shop.run.tell("Tank full");
                shop.send({ op: "refuel", id, version: tank.version });
                return;
            }
            if (e.code === "KeyQ") return shop.run.gather(data.position);
            const { plan: index, turn } = store.getState();
            const kind = plans[index];
            try {
                if (e.code === "KeyB") store.setState({ plan: index === plans.length - 1 ? -1 : index + 1 });
                if (e.code === "KeyR") store.setState({ turn: (turn + 1) % 4 });
                if (e.code === "KeyX" && kind) store.setState({ plan: -1 });
                if (e.code === "Enter" && kind) {
                    const piece = target(state, camera, shop, kind, turn);
                    checkBuild(shop.snapshot, piece);
                    shop.run.place(shop.client, piece);
                }
                if (e.code === "Backspace" && kind) {
                    const id = target(state, camera, shop, kind, turn).id;
                    if (shop.pieces.some((p) => p.id === id)) shop.client.removeC12Piece(id);
                }
                if (e.code !== "KeyG" && e.code !== "KeyT" && e.code !== "KeyH") return;
                inspect(state, scene, camera, shop, world);
                const { container, car } = state;
                const id =
                    shop.hand ??
                    (e.code === "KeyT"
                        ? shop.stored.get(container)?.[0]
                        : e.code === "KeyH" && car
                          ? shop.mounted.get(car + "/tank")
                          : state.id);
                if (!id) {
                    feedback("Aim at a part or storage box");
                    return;
                }
                const version = shop.items.get(id)!.version;
                camera.getWorldDirection(state.dir);
                const position = state.point.copy(camera.position).addScaledVector(state.dir, 1.65).toArray();
                if (!shop.hand) shop.send({ op: "grab", id, version, position });
                else if (e.code === "KeyT" && container) shop.send({ op: "store", id, version, container });
                else if (car && !e.shiftKey) shop.send({ op: "mount", id, version, car });
                else shop.send({ op: "drop", id, version, position });
            } catch (err) {
                feedback(err instanceof Error ? err.message : "Invalid edit");
            }
        }
        window.addEventListener("keydown", key);
        return () => {
            unsubscribe();
            window.removeEventListener("keydown", key);
        };
    }, [client, world, play, data, state, camera, scene, store]);

    // Power depends on inventory and fleet membership, not the render rate.
    const fleet = useQuery(VehicleTrait);
    useLayoutEffect(() => {
        for (const car of fleet) {
            if (!car.isAlive()) continue;
            const id = car.get(VehicleTrait)!.id;
            if (!cars.includes(id as Car)) continue;
            const tank = shop.mounted.get(id + "/tank");
            const powered = !!tank && !!shop.items.get(tank)?.fuel && shop.mounted.has(id + "/engine");
            if (!car.has(Powertrain)) car.add(Powertrain({ powered }));
            else if (car.get(Powertrain)?.powered !== powered) car.set(Powertrain, { powered });
        }
    }, [fleet, shop.items, shop.mounted]);

    useFrame(() => {
        if (play.paused) return;
        // Use the same bounded simulation step as the door and vehicle. A suspended
        // tab must not consume a wall-clock interval of fuel on its first frame back.
        const dt = play.rapierWorldRef.current?.timestep ?? 0;
        const s = state;
        const sample = s.instruments.sample;
        const actor = play.playerRef.current;
        readPilotTelemetry(world, data, actor);
        const now = performance.now();
        const driving = data.mode !== "foot";
        const veh = actor?.targetFor(PilotLink);
        const vehicle = veh?.get(VehicleTrait);
        const handle = vehicle?.handle as KolmoVehicleHandle | undefined;
        const tankId = shop.mounted.get(vehicle?.id + "/tank");
        const tank = tankId ? shop.items.get(tankId) : undefined;
        if (actor && (handle || play.actorRef.current?.body)) {
            const running = !driving && play.getKeys().run && data.speedKmh > 10;
            s.health -= shop.run.tick(dt, running);
            const fallen = data.position[1] < -4.7;
            if (fallen && driving && veh) {
                recoverVehicle(world, play.rapierWorldRef.current, veh, surfaceAt(4, 22, 1.2));
                shop.run.tell("Vehicle recovered on Kolmo Island");
            }
            if (s.health <= 0 || (fallen && !driving)) {
                if (driving) kolmoActions(world).exitVehicle(play.rapierWorldRef.current, actor);
                const [x, y, z] = surfaceAt(7.95, 6.5, 1.6);
                if (driving) {
                    actor.get(ActorTrait)!.walkingSpawn = {
                        position: [x, y, z], quaternion: [0, 0, 0, 1], linearVelocity: [0, 0, 0],
                    };
                } else {
                    const body = play.actorRef.current?.body;
                    body?.setTranslation({ x, y, z }, true);
                    body?.setLinvel({ x: 0, y: 0, z: 0 }, true);
                }
                s.health = 100;
                s.dy = 0;
                shop.run.respawn();
                return;
            }
            camera.getWorldDirection(s.dir);
            const forward = driving && handle ? handle.bodyZAxis.z : s.dir.z;
            const session = actor.get(ActorSessionTrait);
            shop.run.sample(data.position, driving, forward >= 0, session?.nearVehicleLabel ?? "", data.speedKmh);
            // A chase camera would sit outside the walls of a six-meter cabin.
            const cabin = shop.run.display.getState().inside;
            if (cabin !== s.cabin) {
                s.cabin = cabin;
                if (cabin) s.restoreView = session?.perspective === "tps";
                if (s.restoreView) kolmoActions(world).setPerspective(cabin ? "fps" : "tps", actor);
            }
        }
        if (driving && handle && veh) {
            const powered = veh.get(Powertrain)?.powered;
            let grounded = 0;
            for (const w of handle.wheelsInfo.values()) if (w.current.rayHit) grounded++;
            if (powered && tankId && tank && tank.fuel > 0) {
                const amount = s.burn(tankId, dt, data.throttle);
                if (amount) shop.send({ op: "burn", id: tankId, version: tank.version, amount });
            }
            sample.driving = true;
            sample.speed = data.speedKmh;
            sample.gear = data.gear;
            sample.rpm = data.rpm;
            sample.grounded = grounded;
            if (sample.fuel < 100 && tank?.fuel === 100 && nearPump(data.position)) shop.run.tell("Fuel tank full");
            sample.fuel = tank?.fuel ?? 0;
            sample.wheels = handle.wheelsInfo.size;
            if (now > s.until)
                sample.hint = data.position[2] >= WILDY_START && tank && tank.fuel < 15
                    ? tank.fuel ? "Low fuel    Q at a pump" : "Tank empty    U to tow    Q to refuel"
                    : drivingHint(shop.mounted.has(vehicle!.id + "/engine"), tank?.fuel);
            sample.tools = vehicle!.label.toUpperCase();
        } else {
            const body = play.actorRef.current?.body;
            if (body && actor && body.isEnabled()) {
                const vel = body.linvel();
                if (s.dy < -9 && vel.y > -1) s.health = Math.max(0, s.health + Math.round((s.dy + 9) * 5));
                s.dy = vel.y;
                const running = play.getKeys().run && Math.hypot(vel.x, vel.z) > 3;
                s.stamina = T.MathUtils.clamp(s.stamina + dt * (running ? -15 : 9), 0, 100);
                const vitals = actor.get(FieldVitals);
                if (!vitals) actor.add(FieldVitals({ health: s.health, stamina: s.stamina }));
                else if (vitals.health !== s.health || vitals.stamina !== s.stamina)
                    actor.set(FieldVitals, { health: s.health, stamina: s.stamina });
            }
            sample.driving = false;
            sample.health = s.health;
            sample.stamina = s.stamina;
            if (now > s.next) {
                s.next = now + 115;
                const { plan: index, turn } = store.getState(),
                    kind = plans[index];
                inspect(s, scene, camera, shop, world);
                const held = shop.hand ? shop.items.get(shop.hand) : null;
                const part = shop.items.get(s.id);
                const storage = s.container
                    ? "    T  Storage " + (shop.stored.get(s.container)?.length ?? 0) + "/4"
                    : "";
                let hint = held
                    ? held.slot + (s.car ? "    G  Fit    Shift G  Drop" : "    G  Drop")
                    : part
                      ? "G  Take " + part.slot
                      : s.car
                        ? "F  Drive"
                        : "B  Build    Q  Gather    G  Salvage";
                if (s.car && !held) hint += "    H  Tank";
                if (kind && ghost.current) {
                    const piece = target(s, camera, shop, kind, turn);
                    ghost.current.position.fromArray(piece.position);
                    ghost.current.rotation.y = (piece.yawStep * Math.PI) / 6;
                    hint = cost(kind) + "    Enter  Place    R  Rotate    B  Next    X  Cancel";
                    try {
                        checkBuild(shop.snapshot, piece);
                        const issue = shop.run.siteIssue(piece);
                        if (issue) hint = issue + "    X  Cancel";
                        else if (!shop.run.canBuild(kind)) hint = "Need " + cost(kind) + "    Q  Gather    X  Cancel";
                        ghost.current.material.color.set(!issue && shop.run.canBuild(kind) ? "#62efbc" : "#ff7754");
                    } catch {
                        ghost.current.material.color.set("#ff7754");
                        hint = shop.run.siteIssue(piece) || (shop.pieces.some((p) => p.id === piece.id)
                            ? "Backspace  Remove    B  Next    X  Cancel"
                            : "Needs foundation    B  Next    X  Cancel");
                    }
                }
                if (now > s.until) sample.hint = hint + storage;
                const selected = world.get(HandheldSlotTrait);
                const weapon = selected?.active === "firearm" ? selected.armory?.toUpperCase() : null;
                sample.tools = kind
                    ? kind === "Floor"
                        ? "ROOF SLAB"
                        : kind.toUpperCase()
                    : held
                      ? "CARRY"
                      : (weapon ?? "FIELD");
            }
        }
        sound.current?.update(driving, !!veh?.get(Powertrain)?.powered, data.rpm, data.throttle, data.speedKmh);
        s.instruments.publish();
        if (ghost.current) ghost.current.visible = !driving;
    });
    return (
        <>
            {geo && (
                <mesh ref={ghost} geometry={geo} name="C12 preview">
                    <meshBasicMaterial transparent opacity={0.45} depthWrite={false} side={T.DoubleSide} fog={false} />
                </mesh>
            )}
            <FieldInstruments display={state.instruments.display} />
        </>
    );
}

// Network and tool changes can rebuild the scene without reconciling this tree.
const FieldInstruments = memo(function FieldInstruments({
    display,
}: {
    display: ReturnType<typeof createFieldInstruments>["display"];
}) {
    // Render UIKit at output resolution after the scene's depth and ink pass.
    // A separate camera keeps the HUD out of the TV and world depth buffers.
    const play = usePlay();
    const hud = useMemo(() => new T.Scene(), []);
    const camera = useMemo(() => new T.PerspectiveCamera(50, 1, 0.1, 100), []);
    useFrame(({ gl, size }) => {
        if (play.paused) return;
        const aspect = size.width / size.height;
        if (camera.aspect !== aspect) {
            camera.aspect = aspect;
            camera.updateProjectionMatrix();
        }
        const clear = gl.autoClear, reset = gl.info.autoReset;
        try {
            gl.autoClear = gl.info.autoReset = false;
            gl.clearDepth();
            gl.render(hud, camera);
        } finally {
            gl.autoClear = clear;
            gl.info.autoReset = reset;
        }
    }, 2);
    return (
        <group name="Field instruments" userData={{ instruments: display }}>
            {createPortal(<Fullscreen
                justifyContent="flex-end"
                flexDirection="column"
                alignItems="center"
                paddingBottom={94}
                pointerEvents="none"
            >
                <Container
                    backgroundColor="rgba(15,24,26,0.84)"
                    borderRadius={6}
                    paddingX={16}
                    paddingY={9}
                    gap={4}
                    flexDirection="column"
                    alignItems="center"
                >
                    <Container flexDirection="row" gap={15}>
                        <Text color="#f6ba63" fontSize={13} fontWeight="bold">
                            {display.tools}
                        </Text>
                        <Text color={display.color} fontSize={13}>
                            {display.status}
                        </Text>
                    </Container>
                    <Text color="#b4d5cc" fontSize={12}>
                        {display.hint}
                    </Text>
                </Container>
            </Fullscreen>, hud, { camera })}
        </group>
    );
});
