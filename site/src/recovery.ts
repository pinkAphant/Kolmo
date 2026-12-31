import { Quaternion, Vector3 } from "three";
import type { Entity, World } from "koota";
import type { World as PhysicsWorld } from "@pinkaphant/rapier3d-simd-compat";
import { kolmoActions } from "../../src/ecs/actions.ts";
import { VehicleTrait } from "../../src/ecs/traits.ts";
import { isLiveRapierBody } from "@khr3/r3f/assembly";
import type { KolmoVehicleHandle } from "../../src/vehicleMount.tsx";
import type { Point } from "./wildy.ts";

/** Move live hinges with the chassis before the solver can stretch them across the map. */
export function recoverVehicle(world: World, physics: PhysicsWorld | null, car: Entity, at: Point) {
    const handle = car.get(VehicleTrait)?.handle as KolmoVehicleHandle | undefined;
    if (!physics || !handle?.body) return false;
    const chassis = handle.body;
    const before = chassis.translation();
    const turn = new Quaternion().copy(chassis.rotation()).invert();
    const target = new Vector3(...at);
    if (!kolmoActions(world).resetVehicle(physics, car, at)) return false;
    const moving = new Set(handle.asset.joints.flatMap(joint =>
        joint.ref.current?.isValid() ? [joint.first, joint.second] : []));
    const zero = { x: 0, y: 0, z: 0 };
    for (const part of moving) {
        const body = part.ref.current;
        if (!body || body === chassis || !isLiveRapierBody(physics, body)) continue;
        body.setTranslation(new Vector3().copy(body.translation()).sub(before).applyQuaternion(turn).add(target), true);
        body.setRotation(new Quaternion().copy(body.rotation()).premultiply(turn), true);
        body.setLinvel(zero, false);
        body.setAngvel(zero, false);
    }
    return true;
}
