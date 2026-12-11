import assert from "node:assert/strict";
import { test } from "node:test";
import { createWorld } from "koota";
import type { EcctrlHandle } from "@pinkaphant/ecctrl";
import type { EcctrlVehicleHandle } from "@pinkaphant/ecctrl/vehicle";
import {
    ActorSessionTrait,
    ActorTrait,
    DamageDirty,
    PersistentPartTrait,
    PilotLink,
    TransformTrait,
    VehicleDamageTrait,
    VehicleTelemetryTrait,
    VehicleTrait,
    VelocityTrait,
    WorldSessionTrait,
    dirtyVehicleDamageQuery,
    kolmoActions,
    pilotOf,
    readPilotTelemetry,
} from "../src/ecs/index.ts";
import { formatHudStrings } from "../src/Hud.tsx";
import { SkyTrait, ToolgunTrait } from "../src/playContext.ts";

function makeStubActorHandle(): EcctrlHandle {
    return {
        setMovement: () => {},
        body: null,
    } as unknown as EcctrlHandle;
}

function makeStubVehicleHandle(): EcctrlVehicleHandle {
    return {
        setMovement: () => {},
        body: null,
    } as unknown as EcctrlVehicleHandle;
}

test("18-player boundary: two actors claim Pickup A on the same tick -> one wins, second boards Pickup B, and each HUD tracks its own car", () => {
    const world = createWorld(WorldSessionTrait, ToolgunTrait, SkyTrait);
    const actions = kolmoActions(world);

    const tris = world.spawn(
        ActorTrait({ id: "tris", handle: makeStubActorHandle() }),
        ActorSessionTrait,
        TransformTrait,
        VelocityTrait,
    );
    const bobby = world.spawn(
        ActorTrait({ id: "bobby", handle: makeStubActorHandle() }),
        ActorSessionTrait,
        TransformTrait,
        VelocityTrait,
    );

    const pickupA = world.spawn(
        VehicleTrait({
            id: "pickup-a",
            label: "Pickup Alpha",
            handle: makeStubVehicleHandle(),
            jointsHandle: null,
            seatOffset: [0, 0.55, 0],
            exitOffset: [-1.55, 0.55, 0],
            isFlight: false,
            enterRadius: 3.8,
            headlightsOn: true,
        }),
        TransformTrait,
        VelocityTrait({ vx: 0, vy: 0, vz: 25, speedKmh: 90 }),
        VehicleTelemetryTrait({ rpm: 5400, gear: 3, throttle: 0.9, slip: 0.1 }),
        VehicleDamageTrait,
    );
    const pickupB = world.spawn(
        VehicleTrait({
            id: "pickup-b",
            label: "Pickup Bravo",
            handle: makeStubVehicleHandle(),
            jointsHandle: null,
            seatOffset: [0, 0.55, 0],
            exitOffset: [-1.55, 0.55, 0],
            isFlight: false,
            enterRadius: 3.8,
            headlightsOn: false,
        }),
        TransformTrait,
        VelocityTrait({ vx: 0, vy: 0, vz: 10, speedKmh: 36 }),
        VehicleTelemetryTrait({ rpm: 2800, gear: 1, throttle: 0.4, slip: 0 }),
        VehicleDamageTrait,
    );

    // Same-tick race for Pickup A: Tris wins exclusive claim, Bobby is cleanly rejected
    assert.equal(actions.boardVehicle(null, tris, pickupA), true);
    assert.equal(actions.boardVehicle(null, bobby, pickupA), false);
    assert.equal(pilotOf(world, pickupA), tris);

    // Bobby boards Pickup B in the same world without clobbering Tris's session or perspective
    assert.equal(actions.boardVehicle(null, bobby, pickupB), true);
    actions.togglePerspective(bobby); // Bobby switches to TPS; Tris remains FPS

    assert.equal(tris.targetFor(PilotLink), pickupA);
    assert.equal(bobby.targetFor(PilotLink), pickupB);
    assert.equal(tris.get(ActorSessionTrait)?.pilotedVehicleId, "pickup-a");
    assert.equal(tris.get(ActorSessionTrait)?.perspective, "fps");
    assert.equal(bobby.get(ActorSessionTrait)?.pilotedVehicleId, "pickup-b");
    assert.equal(bobby.get(ActorSessionTrait)?.perspective, "tps");
    assert.equal(world.get(WorldSessionTrait)?.pilotedVehicleId, "pickup-a");

    // Independent per-actor telemetry & HUD output
    const liveTris = readPilotTelemetry(world, undefined, "tris");
    const liveBobby = readPilotTelemetry(world, undefined, "bobby");
    assert.equal(liveTris.vehicleLabel, "Pickup Alpha");
    assert.equal(liveTris.speedKmh, 90);
    assert.equal(liveTris.rpm, 5400);
    assert.equal(liveTris.gear, 4);

    assert.equal(liveBobby.vehicleLabel, "Pickup Bravo");
    assert.equal(liveBobby.speedKmh, 36);
    assert.equal(liveBobby.rpm, 2800);
    assert.equal(liveBobby.gear, 2);

    const hudTris = formatHudStrings(
        world,
        liveTris,
        liveTris.speedKmh,
        liveTris.rpm,
        { modeLabel: "", speedText: "", rpmGearText: "", controlsText: "", showCrosshair: true },
        "tris",
    );
    const hudBobby = formatHudStrings(
        world,
        liveBobby,
        liveBobby.speedKmh,
        liveBobby.rpm,
        { modeLabel: "", speedText: "", rpmGearText: "", controlsText: "", showCrosshair: true },
        "bobby",
    );

    assert.equal(hudTris.modeLabel, "FPS PICKUP ALPHA");
    assert.equal(hudTris.speedText, "90.0 KM/H");
    assert.equal(hudTris.rpmGearText, "5400 RPM / G4");
    assert.ok(hudTris.controlsText.includes("Lights:ON"));

    assert.equal(hudBobby.modeLabel, "TPS PICKUP BRAVO");
    assert.equal(hudBobby.speedText, "36.0 KM/H");
    assert.equal(hudBobby.rpmGearText, "2800 RPM / G2");
    assert.ok(hudBobby.controlsText.includes("Lights:OFF"));
});

test("DamageDirty archetype tag skips untouched fleet in O(1) and PersistentPartTrait retains donor identity", () => {
    const world = createWorld(WorldSessionTrait);
    const cars = Array.from({ length: 16 }, (_, idx) =>
        world.spawn(
            VehicleTrait({
                id: `car-${idx}`,
                label: `Car ${idx}`,
                handle: null,
                jointsHandle: null,
                seatOffset: [0, 0.55, 0],
                exitOffset: [-1.55, 0.55, 0],
                isFlight: false,
                enterRadius: 3.8,
            }),
            VehicleDamageTrait,
        ),
    );

    // Quiet frame: 0 entities matched by dirtyVehicleDamageQuery
    assert.equal(world.query(dirtyVehicleDamageQuery).length, 0);

    // Car 7 takes a front-left crunch (w0 = 6) + marks DamageDirty
    const hitCar = cars[7]!;
    hitCar.set(VehicleDamageTrait, { w0: 6, w1: 0, w2: 0x5a, w3: 0x12, w4: (15 << 12) | (10 << 8) });
    hitCar.add(DamageDirty);

    const dirty = world.query(dirtyVehicleDamageQuery);
    assert.equal(dirty.length, 1);
    assert.equal(dirty[0], hitCar);
    assert.equal(dirty[0]!.get(VehicleDamageTrait)?.w0, 6);

    // Clear dirty tag after mesh/BVH refit -> back to 0 entities visited on subsequent frames
    hitCar.remove(DamageDirty);
    assert.equal(world.query(dirtyVehicleDamageQuery).length, 0);

    // Donor door carries persistent part ID + damage revision across vehicle transfers
    const donorDoor = world.spawn(
        PersistentPartTrait({
            partId: "door_fl#wreck-07",
            donorVehicleId: "car-7",
            socketName: "Socket_Door_FL",
            damageRevision: 3,
        }),
        VehicleDamageTrait({ w0: 6, w1: 0, w2: 0x5a, w3: 0x12, w4: 0 }),
    );
    assert.equal(donorDoor.get(PersistentPartTrait)?.donorVehicleId, "car-7");
    assert.equal(donorDoor.get(VehicleDamageTrait)?.w0, 6);
});
