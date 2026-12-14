import assert from "node:assert/strict";
import { test } from "node:test";
import { createWorld, type World } from "koota";
import { WorldSessionTrait, type PilotLiveTelemetry } from "../src/ecs/index.ts";
import { SkyTrait, ToolgunTrait } from "../src/playContext.ts";

interface HudOutput {
    modeLabel: string;
    speedText: string;
    rpmGearText: string;
    controlsText: string;
    showCrosshair: boolean;
}

test("formatHudStrings uses supplied telemetry and reuses caller-owned formatted output", async () => {
    const hudModule = await import("../src/Hud.tsx");
    const formatHudStrings = (
        hudModule as unknown as {
            formatHudStrings?: (
                world: World,
                live: PilotLiveTelemetry,
                smoothSpeed: number,
                smoothRpm: number,
                out: HudOutput,
            ) => HudOutput;
        }
    ).formatHudStrings;
    assert.equal(typeof formatHudStrings, "function", "formatHudStrings should expose its real formatting behavior");

    const world = createWorld(WorldSessionTrait, ToolgunTrait, SkyTrait);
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
    };
    const out: HudOutput = {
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
    assert.equal("throttlePct" in first, false);

    live.mode = "foot";
    live.vehicleLabel = "";
    world.set(WorldSessionTrait, { mode: "foot", perspective: "fps" });
    const second = formatHudStrings(world, live, 0, 0, out);
    assert.strictEqual(second, out);
    assert.equal(second.modeLabel, "FPS FOOT");
    assert.equal(second.rpmGearText, "ON FOOT");
    assert.equal(second.controlsText, "[V] View / [N] night / [T/RMB] Rocket");
    assert.equal(second.showCrosshair, true);
});

test("quantizeTabularSpeedDigits eliminates 60 Hz boundary chatter via Schmitt hysteresis and locks 3 fixed digit slots", async () => {
    const { quantizeTabularSpeedDigits, formatVehicleGearBadge } = await import("../src/Hud.tsx");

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
