import assert from "node:assert/strict";
import { test } from "node:test";
import React, { useMemo, useRef, useState } from "react";
import { act, create } from "@react-three/test-renderer";
import { createWorld } from "koota";
import { disposeKhrBundle } from "@khr3/core";
import { createGamepadSnapshot } from "@pinkaphant/ecctrl/input";
import type { EcctrlVehicleHandle } from "@pinkaphant/ecctrl/vehicle";
import type { KhrVehicleJointsHandle } from "@khr3/core/ecctrl";
import {
    ActorSessionTrait,
    ActorTrait,
    PilotLink,
    TransformTrait,
    VehicleDamageTrait,
    VehicleTrait,
    VelocityTrait,
    WorldProvider,
    WorldSessionTrait,
    buildCarVehicleInput,
    buildFlightVehicleInput,
    buildFootMovementInput,
    compileKolmogorovRecipeBundle,
    compileKolmogorovSpacecraftBundle,
    computeVehicleContactBounds,
    kolmoActions,
    useStrictModeDispose,
    useVehicleEntity,
    type KolmoDriverKeys,
} from "../src/index.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function emptyKeys(): KolmoDriverKeys {
    return {
        forward: false,
        backward: false,
        leftward: false,
        rightward: false,
        jump: false,
        run: false,
        brake: false,
        interact: false,
        flip: false,
        toggleView: false,
        toggleLights: false,
        yawLeft: false,
        yawRight: false,
        descend: false,
    };
}

test("buildFlightVehicleInput decouples throttle/pitch and yaw/roll and wires right stick + gamepad triggers", () => {
    // Pitch W must NOT trigger throttleUp; roll A must NOT trigger yawLeft
    const keys = { ...emptyKeys(), forward: true, leftward: true };
    const f1 = buildFlightVehicleInput({ keys });
    assert.equal(f1.pitchForward, true);
    assert.equal(f1.throttleUp, false, "W must not entangle throttleUp with pitchForward");
    assert.equal(f1.rollLeft, true);
    assert.equal(f1.yawLeft, false, "A must not entangle yawLeft with rollLeft");

    // Space / Q / right touch joystick map cleanly to throttle / yaw / pitch-roll
    const keys2 = { ...emptyKeys(), jump: true, yawRight: true };
    const f2 = buildFlightVehicleInput({
        keys: keys2,
        joyL: { x: -0.4, y: 0.7 },
        joyR: { x: 0.65, y: -0.5 },
    });
    assert.equal(f2.throttleUp, true);
    assert.equal(f2.pitchForward, false);
    assert.equal(f2.yawRight, true);
    assert.equal(f2.rollRight, false);
    assert.equal(f2.joystickL?.x, -0.4);
    assert.equal(f2.joystickL?.y, 0.7);
    assert.equal(f2.joystickR?.x, 0.65, "flight right touch joystick must flow to joystickR.x");
    assert.equal(f2.joystickR?.y, -0.5, "flight right touch joystick must flow to joystickR.y");
});

test("buildCarVehicleInput wires mobile GAS/REV/BOOST virtual buttons and analog gamepad triggers", () => {
    const car = buildCarVehicleInput({
        keys: emptyKeys(),
        buttons: { forward: true, run: true },
        joyL: { x: 0.35, y: 0 },
    });
    assert.equal(car.forward, true, "TouchControls GAS (id='forward') must drive forward");
    assert.equal(car.boost, true, "TouchControls BOOST (id='run') must drive boost");
    assert.equal(car.joystickL?.x, 0.35);

    const rev = buildCarVehicleInput({
        keys: emptyKeys(),
        buttons: { backward: true, brake: true },
    });
    assert.equal(rev.backward, true, "TouchControls REV (id='backward') must drive backward");
    assert.equal(rev.brake, true);

    const gp = createGamepadSnapshot();
    gp.connected = true;
    gp.rt = 0.8;
    gp.lt = 0.1;
    gp.throttle = 0.7;
    gp.leftStick.x = -0.5;
    gp.buttonsDown = 1 << 0; // South = brake
    const gpCar = buildCarVehicleInput({ keys: emptyKeys(), gamepad: gp });
    assert.equal(gpCar.throttle, 0.7);
    assert.equal(gpCar.joystickL?.x, -0.5);
    assert.equal(gpCar.brake, true);

    const foot = buildFootMovementInput({ keys: emptyKeys(), gamepad: gp });
    assert.equal(foot.jump, true);
    assert.equal(foot.joystick?.x, -0.5);
});

test("kolmoActions(world) is cached per World with zero repeated closure allocations", () => {
    const worldA = createWorld(WorldSessionTrait);
    const worldB = createWorld(WorldSessionTrait);
    try {
        assert.strictEqual(kolmoActions(worldA), kolmoActions(worldA));
        assert.notStrictEqual(kolmoActions(worldA), kolmoActions(worldB));
    } finally {
        worldA.destroy();
        worldB.destroy();
    }
});

test("computeVehicleContactBounds adapts to kei truck, rock crawler, and spacecraft dimensions", () => {
    const kei = compileKolmogorovRecipeBundle("kei-truck");
    const crawler = compileKolmogorovRecipeBundle("rock-crawler");
    const ship = compileKolmogorovSpacecraftBundle(0x59ace01);
    try {
        const bKei = computeVehicleContactBounds(kei);
        const bCrawler = computeVehicleContactBounds(crawler);
        const bShip = computeVehicleContactBounds(ship);

        const keiSpanX = bKei.maxX - bKei.minX;
        const crawlerSpanX = bCrawler.maxX - bCrawler.minX;
        const shipSpanX = bShip.maxX - bShip.minX;

        assert.ok(crawlerSpanX > keiSpanX + 0.4, `expected crawler wider than kei (${crawlerSpanX} vs ${keiSpanX})`);
        assert.ok(shipSpanX > 2.5, `expected spacecraft wingspan > 2.5 m, got ${shipSpanX}`);
        assert.ok(bCrawler.maxZ - bCrawler.minZ > 3.5);
    } finally {
        disposeKhrBundle(kei, { disposeTemplate: true });
        disposeKhrBundle(crawler, { disposeTemplate: true });
        disposeKhrBundle(ship, { disposeTemplate: true });
    }
});

test("useStrictModeDispose disposes superseded resource on dependency change without disposing StrictMode remounts", async () => {
    const disposed: number[] = [];
    let setVersion!: (v: number) => void;

    function Harness() {
        const [ver, _setVer] = useState(1);
        setVersion = _setVer;
        const res = useMemo(() => ({ id: ver }), [ver]);
        useStrictModeDispose(res, (r) => {
            disposed.push(r.id);
        });
        return null;
    }

    const renderer = await create(React.createElement(React.StrictMode, null, React.createElement(Harness)));
    try {
        await new Promise<void>((r) => queueMicrotask(r));
        assert.deepEqual(disposed, [], "StrictMode mount/remount must NOT dispose the live resource");

        await act(async () => {
            setVersion(2);
        });
        await new Promise<void>((r) => queueMicrotask(r));
        assert.deepEqual(disposed, [1], "Dependency change must immediately dispose superseded resource #1");

        await act(async () => {
            setVersion(3);
        });
        await new Promise<void>((r) => queueMicrotask(r));
        assert.deepEqual(disposed, [1, 2], "Second dependency change must immediately dispose superseded resource #2");
    } finally {
        await act(async () => {
            await renderer.unmount();
        });
        await new Promise<void>((r) => queueMicrotask(r));
    }
    assert.deepEqual(disposed, [1, 2, 3], "Final unmount must dispose last live resource #3");
});

test("useVehicleEntity updates metadata props in-place without respawning entity or wiping PilotLink / damage", async () => {
    const world = createWorld(WorldSessionTrait);
    const bundle = compileKolmogorovRecipeBundle("kei-truck");
    let setLabel!: (l: string) => void;
    let setHeadlights!: (on: boolean) => void;
    let capturedEnt: import("koota").Entity | null = null;

    function Harness() {
        const [label, _setLabel] = useState("Initial Truck");
        const [headlightsOn, _setHeadlights] = useState(true);
        setLabel = _setLabel;
        setHeadlights = _setHeadlights;
        const vRef = useRef<EcctrlVehicleHandle | null>(null);
        const jRef = useRef<KhrVehicleJointsHandle | null>(null);
        const handle = useVehicleEntity({
            id: "truck-01",
            label,
            bundle,
            vehicleRef: vRef,
            jointsRef: jRef,
            headlightsOn,
        });
        capturedEnt = handle.current;
        return null;
    }

    const renderer = await create(
        React.createElement(WorldProvider, { world, children: React.createElement(Harness) }),
    );
    try {
        const vehEnt = world.queryFirst(VehicleTrait)!;
        assert.ok(vehEnt && vehEnt.isAlive());

        // Board an actor and apply damage to the vehicle
        const actor = world.spawn(
            ActorTrait({ id: "driver", handle: null }),
            ActorSessionTrait,
            TransformTrait,
            VelocityTrait,
        );
        assert.equal(kolmoActions(world).boardVehicle(null, actor, vehEnt), true);
        vehEnt.set(VehicleDamageTrait, { w0: 5, w1: 2, w2: 0, w3: 0, w4: 0 });

        // Change vehicle props (`label`, `headlightsOn`)
        await act(async () => {
            setLabel("Renamed Truck");
            setHeadlights(false);
        });

        // Must be the EXACT same living entity with PilotLink & damage preserved
        assert.equal(vehEnt.isAlive(), true, "Vehicle entity must not be destroyed on metadata prop change");
        assert.strictEqual(world.queryFirst(VehicleTrait), vehEnt);
        assert.strictEqual(capturedEnt, vehEnt);
        assert.equal(vehEnt.get(VehicleTrait)?.label, "Renamed Truck");
        assert.equal(vehEnt.get(VehicleTrait)?.headlightsOn, false);
        assert.strictEqual(actor.targetFor(PilotLink), vehEnt, "PilotLink must survive metadata prop updates");
        assert.equal(vehEnt.get(VehicleDamageTrait)?.w0, 5, "Vehicle damage must survive metadata prop updates");
    } finally {
        await act(async () => {
            await renderer.unmount();
        });
        disposeKhrBundle(bundle, { disposeTemplate: true });
        world.destroy();
    }
});
