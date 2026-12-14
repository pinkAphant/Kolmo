import { useFrame } from "@react-three/fiber";
import { useRapier } from "@react-three/rapier";
import { useJoystickStore } from "@pinkaphant/ecctrl/input";
import { useRef } from "react";
import { planeHeading, type DriveInput } from "../game/boat-control.js";
import { CRATE, FIXED_DT } from "../game/constants.js";
import { radar } from "../game/radar.js";
import { useRound } from "./round-context.js";

const heading = { fx: 0, fz: -1, rx: 1, rz: 0 };

/**
 * Steps helm forces, arena bounds, crate hauls, and radar telemetry in `useFrame` synchronized to `world.timestep`.
 */
export function Referee() {
    const { world } = useRapier();
    const { registry, simulation, clock, helm } = useRound();
    const input = useRef<DriveInput>({ throttle: 0, steer: 0 });

    useFrame(() => {
        const dt = world.timestep > 0 ? world.timestep : FIXED_DT;
        const fleet = registry.fleet();
        if (fleet === null) return;
        helm.read(input.current);
        const joys = useJoystickStore.getState().joysticks;
        const stick = joys.left?.active ? joys.left : joys.default;
        if (stick?.active) {
            input.current.throttle = Math.max(-1, Math.min(1, input.current.throttle + stick.y));
            input.current.steer = Math.max(-1, Math.min(1, input.current.steer + stick.x));
        }
        const wet = registry.boatController?.stats.submergedFraction ?? 0;
        simulation.beforeStep(fleet, input.current, wet, dt);
    }, -1);

    useFrame(() => {
        const dt = world.timestep > 0 ? world.timestep : FIXED_DT;
        const fleet = registry.fleet();
        if (fleet === null) return;
        simulation.afterStep(fleet, clock.time, dt);
        const p = fleet.boat.translation();
        planeHeading(fleet.boat.rotation(), heading);
        radar.boatX = p.x;
        radar.boatZ = p.z;
        radar.heading = Math.atan2(heading.fx, -heading.fz);
        radar.crates.set(simulation.crateXZ.subarray(0, CRATE.count * 2));
        radar.ready = true;
    }, 1);
    return null;
}
