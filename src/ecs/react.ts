import { WorldProvider, useTrait, useWorld } from "koota/react";
import {
    ActorSessionTrait,
    DEFAULT_PILOT_SESSION,
    WorldSessionTrait,
    findActorById,
    type PilotSessionSnapshot,
} from "./traits.ts";

export { WorldProvider, useWorld };

export function usePilotSession(actorId?: string): PilotSessionSnapshot {
    const world = useWorld();
    const actorEnt = actorId ? findActorById(world, actorId) : undefined;
    const actorSnap = useTrait(actorEnt, ActorSessionTrait);
    const worldSnap = useTrait(world, WorldSessionTrait);
    return (actorId ? actorSnap : undefined) ?? worldSnap ?? DEFAULT_PILOT_SESSION;
}

export {
    useActorEntity,
    useAssemblyEntity,
    useVehicleEntity,
    type EntityRefHandle,
    type UseActorEntityOptions,
    type UseAssemblyEntityOptions,
    type UseVehicleEntityOptions,
    type VehicleEntityRefHandle,
} from "./entities.ts";
export {
    buildCarVehicleInput,
    buildFlightVehicleInput,
    buildFootMovementInput,
    resolveLeftJoystick,
    syncPostStepRigPose,
    syncPostStepWorldKinematics,
    usePilotDriver,
    type PilotInputSources,
    type PilotStick2D,
    type PostStepRigPoseOptions,
    type UsePilotDriverOptions,
} from "./usePilotDriver.ts";
