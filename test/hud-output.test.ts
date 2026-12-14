import assert from "node:assert/strict";
import { test } from "node:test";
import { createWorld } from "koota";
import { ActorTrait, PilotLink, VehicleTrait, WorldSessionTrait, type PilotLiveTelemetry } from "../src/ecs/index.ts";
import { SkyTrait, ToolgunTrait } from "../src/playContext.ts";
import {
    formatHudStrings,
    formatVehicleGearBadge,
    quantizeTabularSpeedDigits,
} from "../src/Hud.tsx";

type FormattedHudStrings = Parameters<typeof formatHudStrings>[4];

test("formatHudStrings uses supplied telemetry and reuses caller-owned formatted output", () => {
    const world = createWorld(WorldSessionTrait, ToolgunTrait, SkyTrait);
    const vehicle = world.spawn(
        VehicleTrait({
            id: "delta-1",
            label: "Delta",
            handle: null,
            jointsHandle: null,
            seatOffset: [0, 0.5, 0],
            exitOffset: [-1.5, 0.5, 0],
            isFlight: false,
            enterRadius: 3.5,
            headlightsOn: true,
        }),
    );
    world.spawn(ActorTrait({ id: "driver", handle: null }), PilotLink(vehicle));
    world.set(WorldSessionTrait, { mode: "car", perspective: "tps" });
    world.set(ToolgunTrait, { armedName: "Rocket" });
    world.set(SkyTrait, { sky: "night" });
    const live: PilotLiveTelemetry = {
        mode: "car",
        vehicleLabel: "Delta",
        speedKmh: 88,
        rpm: 7000,
        gear: 3,
        throttle: 0.75,
        slip: 0,
        position: [0, 0, 0],
        quaternion: [0, 0, 0, 1],
        linearVelocity: [0, 0, 0],
    };
    const out: FormattedHudStrings = {
        modeLabel: "",
        speedText: "",
        rpmGearText: "",
        controlsText: "",
        showCrosshair: true,
    };

    const first = formatHudStrings(world, live, 12.34, 4567, out);
    assert.strictEqual(first, out);
    assert.equal(first.modeLabel, "TPS DELTA");
    assert.equal(first.speedText, "12.3 KM/H");
    assert.equal(first.rpmGearText, "4567 RPM / G3");
    assert.equal(first.controlsText, "[V] View / [N] night / [L] Lights:ON");
    assert.equal(first.showCrosshair, false);

    vehicle.set(VehicleTrait, { ...vehicle.get(VehicleTrait)!, headlightsOn: false });
    const lightsOff = formatHudStrings(world, live, 12.34, 4567, out);
    assert.equal(lightsOff.controlsText, "[V] View / [N] night / [L] Lights:OFF");

    live.mode = "foot";
    live.vehicleLabel = "";
    world.set(WorldSessionTrait, { mode: "foot", perspective: "fps" });
    const second = formatHudStrings(world, live, 0, 0, out);
    assert.strictEqual(second, out);
    assert.equal(second.modeLabel, "FPS FOOT");
    assert.equal(second.rpmGearText, "ON FOOT");
    assert.equal(second.controlsText, "[V] View / [N] night / [T/RMB] Rocket");
    assert.equal(second.showCrosshair, true);
    world.destroy();
});

test("quantizeTabularSpeedDigits eliminates 60 Hz boundary chatter via Schmitt hysteresis and locks 3 fixed digit slots", () => {

    assert.deepEqual(quantizeTabularSpeedDigits(0.25, -1), {
        speedInt: 0,
        hundreds: "",
        tens: "",
        ones: "0",
    });

    const at60 = quantizeTabularSpeedDigits(60.2, -1);
    assert.deepEqual(at60, { speedInt: 60, hundreds: "", tens: "6", ones: "0" });

    // Hovering around 60.5 km/h (+/-0.65 deadband) holds 60 rock-solid instead of flickering 60 <-> 61
    const hoverHigh = quantizeTabularSpeedDigits(60.58, at60.speedInt);
    assert.equal(hoverHigh.speedInt, 60);
    const crossed61 = quantizeTabularSpeedDigits(60.7, at60.speedInt);
    assert.deepEqual(crossed61, { speedInt: 61, hundreds: "", tens: "6", ones: "1" });
    const hoverLow = quantizeTabularSpeedDigits(60.45, crossed61.speedInt);
    assert.equal(hoverLow.speedInt, 61);

    const triple = quantizeTabularSpeedDigits(128.4, crossed61.speedInt);
    assert.deepEqual(triple, { speedInt: 128, hundreds: "1", tens: "2", ones: "8" });

    assert.equal(formatVehicleGearBadge(-1), "R");
    assert.equal(formatVehicleGearBadge(0), "N");
    assert.equal(formatVehicleGearBadge(3), "G3");
});
