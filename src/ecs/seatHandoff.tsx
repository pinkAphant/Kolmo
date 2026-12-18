import { useEffect, useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { useRapier } from "@react-three/rapier";
import { useWorld } from "koota/react";
import type { Entity } from "koota";
import { usePlay } from "../playContext.ts";
import { kolmoActions, pilotOf } from "./actions.ts";
import { claimPossession, setEnterPrompt, setPossession, type PossessionPhase } from "./possessionGate.ts";
import { VehicleTrait } from "./traits.ts";
import type { KolmoVehicleHandle } from "../vehicleMount.tsx";

const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _local = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

function asVehicle(ent: Entity | null): KolmoVehicleHandle | null {
    if (!ent?.isAlive()) return null;
    const handle = ent.get(VehicleTrait)?.handle;
    if (!handle || !("seatLocal" in handle)) return null;
    return handle as KolmoVehicleHandle;
}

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

/** Enter and exit through the vehicle's own door joint, seat, and exit socket. */
export function SeatHandoff(): null {
    const world = useWorld();
    const play = usePlay();
    const { rapier } = useRapier();
    const phase = useRef<PossessionPhase>("foot");
    const vehicleEnt = useRef<Entity | null>(null);
    const waited = useRef(0);
    const prevE = useRef(false);
    const parkedIds = useRef<Set<number>>(new Set());

    useEffect(() => claimPossession(), []);

    useFrame((_, delta) => {
        const dt = delta > 0 ? Math.min(delta, 1 / 30) : 1 / 60;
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
        const handle = asVehicle(vehicleEnt.current);
        const door = handle?.doorName;

        if (phase.current === "foot") {
            const near = nearestVehicle(world, here.x, here.z);
            const label = near?.get(VehicleTrait)?.label;
            setEnterPrompt(near && label ? `[E] Enter ${label}` : "");
            if (!edge || !near) return;
            vehicleEnt.current = near;
            const next = asVehicle(near);
            if (next?.doorName) next.setDoorOpen(next.doorName, true);
            waited.current = 0;
            phase.current = "opening";
            setPossession("opening", false);
            return;
        }

        if (!handle?.body) {
            phase.current = "foot";
            setPossession("foot", false);
            return;
        }

        const angle = door ? handle.hingeAngle(door) : 0;
        const openAbs = Math.abs(handle.openAngle || 1.1);
        const swung = angle !== null && Math.abs(angle) > openAbs * 0.55;
        const shut = angle === null || Math.abs(angle) < 0.02;

        if (phase.current === "opening") {
            waited.current += dt;
            setEnterPrompt("");
            if (!swung && waited.current < 1.35) return;
            kolmoActions(world).boardVehicle(play.rapierWorldRef.current, undefined, vehicleEnt.current);
            body.setLinvel({ x: 0, y: 0, z: 0 }, true);
            body.setAngvel({ x: 0, y: 0, z: 0 }, true);
            body.setEnabled(false);
            if (door) handle.setDoorOpen(door, false);
            waited.current = 0;
            phase.current = "seated";
            setPossession("seated", false);
            return;
        }

        if (phase.current === "seated") {
            waited.current += dt;
            if (!shut && waited.current < 1.6) return;
            phase.current = "driving";
            setPossession("driving", true);
            setEnterPrompt("[E] Exit");
            return;
        }

        if (phase.current === "driving") {
            setEnterPrompt("[E] Exit");
            if (keys.flip) kolmoActions(world).flipVehicleUpright(play.rapierWorldRef.current, vehicleEnt.current);
            if (!edge) return;
            handle.resetMovement();
            if (door) handle.setDoorOpen(door, true);
            waited.current = 0;
            phase.current = "exiting";
            setPossession("exiting", false);
            return;
        }

        if (phase.current === "exiting") {
            waited.current += dt;
            setEnterPrompt("");
            if (!swung && waited.current < 1.35) return;
            const chassis = handle.body;
            const t = chassis.translation();
            const r = chassis.rotation();
            _q.set(r.x, r.y, r.z, r.w);
            _local.copy(handle.exitLocal).applyQuaternion(_q);
            _p.set(t.x + _local.x, t.y + _local.y, t.z + _local.z);
            _euler.setFromQuaternion(_q, "YXZ");
            _stand.setFromAxisAngle(_up, _euler.y);
            body.setEnabled(true);
            body.setBodyType(rapier.RigidBodyType.Dynamic, true);
            actor.collider?.setEnabled(true);
            kolmoActions(world).exitVehicle(play.rapierWorldRef.current);
            body.setTranslation({ x: _p.x, y: _p.y, z: _p.z }, true);
            body.setRotation({ x: _stand.x, y: _stand.y, z: _stand.z, w: _stand.w }, true);
            body.setLinvel({ x: 0, y: 0, z: 0 }, true);
            body.setAngvel({ x: 0, y: 0, z: 0 }, true);
            body.wakeUp();
            if (door) handle.setDoorOpen(door, false);
            waited.current = 0;
            phase.current = "foot";
            vehicleEnt.current = null;
            setPossession("foot", false);
        }
    });
    return null;
}

const _euler = new THREE.Euler(0, 0, 0, "YXZ");
const _stand = new THREE.Quaternion();
