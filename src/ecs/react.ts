import { WorldProvider, useQuery, useTrait, useWorld } from "koota/react";
import {
    ActorSessionTrait,
    ActorTrait,
    DEFAULT_PILOT_SESSION,
    WorldSessionTrait,
    type PilotSessionSnapshot,
} from "./traits.ts";

export { WorldProvider, useWorld };

export function usePilotSession(actorId?: string): PilotSessionSnapshot {
    const world = useWorld();
    const actors = useQuery(ActorTrait);
    const actorEnt = actorId
        ? actors.find((ent) => ent.get(ActorTrait)?.id === actorId)
        : undefined;
    const actorSnap = useTrait(actorEnt, ActorSessionTrait);
    const worldSnap = useTrait(actorId ? undefined : world, WorldSessionTrait);
    return (actorId ? actorSnap : worldSnap) ?? DEFAULT_PILOT_SESSION;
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
