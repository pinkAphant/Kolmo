import { useRef } from "react";
import { useBeforePhysicsStep, useAfterPhysicsStep } from "@pinkaphant/react-three-rapier";
import { useWorld } from "koota/react";
import type { Entity } from "koota";
import { usePlay } from "../playContext.ts";
import { kolmoActions, pilotOf } from "./actions.ts";
import { suspendPilot, pilotInput, parkVehicle } from "./pilotInput.ts";
import { Quaternion } from "three";
import { DoorTransition, startDoorTransition, doorTransition, clearDoorTransition } from "./doorTransition.ts";
import type { KolmoVehicleHandle } from "../vehicleMount.tsx";
import { ActorSessionTrait, PilotLink, VehicleTrait, commitActorSession } from "./traits.ts";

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

/** Enter, exit, and vehicle flip on interact/flip edges; Koota traits own possession state. */
export function SeatHandoff({ carrying = false }: { carrying?: boolean } = {}): null {
    const world = useWorld();
    const play = usePlay();
    const parked = useRef(new WeakSet<object>());

    useAfterPhysicsStep(physics => {
        const actor = play.playerRef.current;
        if (actor != null && !play.paused) doorTransition(world, actor)?.advance(physics.timestep);
    });

    useBeforePhysicsStep(physics => {
        if (play.paused) return;
        // Parking brake on transition to unpiloted so empty cars hold on hills without fighting usePilotDriver.
        for (const ent of world.query(VehicleTrait)) {
            const handle = ent.get(VehicleTrait)?.handle;
            if (!handle) continue;
            if (pilotOf(world, ent)) parked.current.delete(handle);
            else if (!parked.current.has(handle)) {
                parked.current.add(handle);
                parkVehicle(handle);
            }
        }
        const actorEnt = play.playerRef.current;
        if (actorEnt == null) return;
        const input = pilotInput(actorEnt);
        const keys = play.getKeys();
        const edge = play.input?.consumeTap("interact") || (keys.interact && !input.held.interact);
        const flipEdge = keys.flip && !input.held.flip;
        input.held.interact = keys.interact;
        input.held.flip = keys.flip;

        const pilotedEnt = actorEnt.targetFor(PilotLink);

        if (!pilotedEnt) {
            if (actorEnt.get(ActorSessionTrait)?.mode !== "foot") {
                clearDoorTransition(world, actorEnt);
                kolmoActions(world).exitVehicle(physics, actorEnt);
            }
            const body = play.actorRef.current?.body;
            if (!body) return;
            const here = body.translation();
            const near = nearestVehicle(world, here.x, here.z);
            const nearData = near?.get(VehicleTrait);
            const nearId = nearData?.id ?? null;
            const nearLabel = nearData?.label ?? null;
            commitActorSession(world, actorEnt, { nearVehicleId: nearId, nearVehicleLabel: nearLabel });
            const car = nearData?.handle?.body;
            if (carrying || !edge || !near || !nearData || !car) return;
            const sockets = nearData.bundle?.sockets;
            const entry = new DoorTransition(
                "enter",
                nearData.exitOffset,
                nearData.seatOffset,
                sockets?.Socket_Handle_FL ?? sockets?.IK_DoorHandle_FL,
                sockets?.Socket_Step_FL,
            );
            const inv = new Quaternion().copy(car.rotation()).invert();
            entry.outside.copy(here).sub(car.translation()).applyQuaternion(inv);
            entry.facing.copy(body.rotation()).premultiply(inv);
            startDoorTransition(world, entry, actorEnt);
            if (!kolmoActions(world).boardVehicle(physics, actorEnt, near)) {
                clearDoorTransition(world, actorEnt);
                return;
            }
            return;
        }

        const data = pilotedEnt.isAlive() ? pilotedEnt.get(VehicleTrait) : null;
        const car = data?.handle as KolmoVehicleHandle | undefined;
        if (!car?.body || !data) {
            clearDoorTransition(world, actorEnt);
            kolmoActions(world).exitVehicle(physics, actorEnt);
            return;
        }
        const transition = doorTransition(world, actorEnt);
        if (transition) {
            car.setDriverDoor?.(transition.target, transition.done);
            if (!transition.done) return;
            if (transition.direction === "exit") {
                kolmoActions(world).exitVehicle(physics, actorEnt);
            }
            clearDoorTransition(world, actorEnt);
            return;
        }
        if (flipEdge) kolmoActions(world).flipVehicleUpright(physics, pilotedEnt);
        if (!edge) {
            return;
        }
        suspendPilot(input, car, true);
        const sockets = data.bundle?.sockets;
        const exit = new DoorTransition(
            "exit",
            data.exitOffset,
            data.seatOffset,
            sockets?.Socket_Handle_FL ?? sockets?.IK_DoorHandle_FL,
            sockets?.Socket_Step_FL,
        );
        startDoorTransition(world, exit, actorEnt);
    });
    return null;
}
