import { useAfterPhysicsStep, useBeforePhysicsStep } from "@react-three/rapier";
import { useRef } from "react";
import { planeHeading, type DriveInput } from "../game/boat-control.js";
import { CRATE, FIXED_DT } from "../game/constants.js";
import { radar } from "../game/radar.js";
import { useRound } from "./round-context.js";

const heading = { fx: 0, fz: -1, rx: 1, rz: 0 };

/**
 * Runs the rules of the round in the physics world's own step: the helm and the arena edge before it, the hauls, the
 * lost crates and the clock after it. It renders nothing.
 */
export function Referee() {
    const { registry, simulation, clock, helm } = useRound();
    const input = useRef<DriveInput>({ throttle: 0, steer: 0 });

    useBeforePhysicsStep((world) => {
        const dt = world.timestep > 0 ? world.timestep : FIXED_DT;
        const fleet = registry.fleet();
        if (fleet === null) return;
        helm.read(input.current);
        const wet = registry.boatController?.stats.submergedFraction ?? 0;
        simulation.beforeStep(fleet, input.current, wet, dt);
    });

    useAfterPhysicsStep((world) => {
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
    });
    return null;
}
