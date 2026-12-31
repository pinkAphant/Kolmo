import { LOW_FUEL } from "./roadFuel.ts";
import { batch, computed, signal } from "@preact/signals-core";

/**
 * Stage a physics sample without notifying subscribers, then publish it as one
 * change. Only rounded display values reach UI Kit. Keep the signals and the
 * batch callback stable for the life of a session.
 */
export function createFieldInstruments() {
    const sample = {
        driving: false,
        speed: 0,
        rpm: 0,
        gear: 1,
        grounded: 0,
        fuel: 100,
        wheels: 0,
        health: 100,
        stamina: 100,
        hint: "",
        tools: "FIELD",
    };
    const driving = signal(false);
    const speed = signal(0),
        rpm = signal(0),
        gear = signal(1),
        grounded = signal(0);
    const fuel = signal(100),
        wheels = signal(0),
        health = signal(100),
        stamina = signal(100);
    const hint = signal(""),
        tools = signal("FIELD");
    const status = computed(() =>
        driving.value
            ? `${speed.value} km/h    G${gear.value}    ${rpm.value} RPM    ${grounded.value}/${wheels.value}    FUEL ${fuel.value}%`
            : `HP ${health.value}     STA ${stamina.value}`,
    );
    const color = computed(() => {
        const low = driving.value ? fuel.value < LOW_FUEL : health.value < 25 || stamina.value < 10;
        return low ? "#ffab74" : "#f5eee1";
    });
    function commit() {
        driving.value = sample.driving;
        if (sample.driving) {
            speed.value = Math.round(sample.speed);
            gear.value = sample.gear;
            rpm.value = Math.round(sample.rpm);
            grounded.value = sample.grounded;
            fuel.value = Math.round(sample.fuel);
            wheels.value = sample.wheels;
        } else {
            health.value = Math.round(sample.health);
            stamina.value = Math.round(sample.stamina);
        }
        hint.value = sample.hint;
        tools.value = sample.tools;
    }
    return { sample, display: { status, color, tools, hint }, publish: () => batch(commit) };
}
