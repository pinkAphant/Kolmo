import { useEffect, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { useWorld } from "koota/react";
import type { Entity } from "koota";
import { usePlay } from "../playContext.ts";
import { kolmoActions, pilotOf } from "./actions.ts";
import { claimPossession, setEnterPrompt, setPossession, type PossessionPhase } from "./possessionGate.ts";
import { VehicleTrait } from "./traits.ts";

function nearestVehicle(world: ReturnType<typeof useWorld>, x: number, z: number): Entity | null {
    let best: Entity | null = null;
    let bestD = 3.6;
    for (const ent of world.query(VehicleTrait)) {
        if (pilotOf(world, ent)) continue;
        const body = ent.get(VehicleTrait)?.handle?.body;
        if (!body) continue;
        const t = body.translation();
        const d = Math.hypot(t.x - x, t.z - z);
        if (d < bestD) {
            bestD = d;
            best = ent;
        }
    }
    return best;
}

/** Enter and exit on the interact key. `kolmoActions` owns every body write. */
export function SeatHandoff(): null {
    const world = useWorld();
    const play = usePlay();
    const phase = useRef<PossessionPhase>("foot");
    const vehicleEnt = useRef<Entity | null>(null);
    const prevE = useRef(false);
    const parkedIds = useRef<Set<number>>(new Set());

    useEffect(() => claimPossession(), []);

    useFrame(() => {
        // Parking brake on transition to unpiloted so empty cars hold on hills without fighting usePilotDriver.
        for (const ent of world.query(VehicleTrait)) {
            const id = ent.id();
            if (pilotOf(world, ent)) {
                parkedIds.current.delete(id);
            } else if (!parkedIds.current.has(id)) {
                parkedIds.current.add(id);
                ent.get(VehicleTrait)?.handle?.setMovement({ brake: true });
            }
        }
        const actor = play.actorRef.current;
        const body = actor?.body;
        if (!actor || !body) return;
        const keys = play.getKeys();
        const edge = keys.interact && !prevE.current;
        prevE.current = keys.interact;
        const here = body.translation();

        if (phase.current === "foot") {
            const near = nearestVehicle(world, here.x, here.z);
            const label = near?.get(VehicleTrait)?.label;
            setEnterPrompt(near && label ? `[E] Enter ${label}` : "");
            if (!edge || !near) return;
            if (!kolmoActions(world).boardVehicle(play.rapierWorldRef.current, undefined, near)) return;
            vehicleEnt.current = near;
            phase.current = "driving";
            setPossession("driving", true);
            setEnterPrompt("[E] Exit");
            return;
        }

        const alive = vehicleEnt.current?.isAlive() && vehicleEnt.current.get(VehicleTrait)?.handle?.body;
        if (alive && keys.flip) kolmoActions(world).flipVehicleUpright(play.rapierWorldRef.current, vehicleEnt.current);
        if (alive && !edge) return;
        if (alive) kolmoActions(world).exitVehicle(play.rapierWorldRef.current);
        phase.current = "foot";
        vehicleEnt.current = null;
        setPossession("foot", false);
        setEnterPrompt("");
    });
    return null;
}
