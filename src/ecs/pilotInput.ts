import type { EcctrlHandle, MovementInput } from "@pinkaphant/ecctrl";
import type { EcctrlVehicleHandle, VehicleInput } from "@pinkaphant/ecctrl/vehicle";
import { trait, type Entity } from "koota";
import type { DoorTransition } from "./doorTransition.ts";
import type { KolmoControlMode, KolmoPerspectiveMode } from "./traits.ts";

function createPilotInput() {
    const foot: MovementInput = { joystick: { x: 0, y: 0 } };
    const vehicle: VehicleInput = { joystickL: { x: 0, y: 0 }, joystickR: { x: 0, y: 0 } };
    const input = {
        foot,
        vehicle,
        mode: "foot" as KolmoControlMode,
        walkingView: undefined as KolmoPerspectiveMode | undefined,
        target: undefined as Entity | undefined,
        controller: null as EcctrlHandle | EcctrlVehicleHandle | null,
        isFlight: false,
        door: undefined as DoorTransition | undefined,
        blocked: false,
        held: { interact: false, flip: false, view: false, lights: false },
        seat: [0, 0, 0],
    };
    clearCommands(input);
    return input;
}

export type PilotInput = ReturnType<typeof createPilotInput>;
/** One mutable command pair per actor. Never publish frame samples to React. */
export const PilotInputTrait = trait(createPilotInput);

export function pilotInput(actor: Entity): PilotInput {
    if (!actor.has(PilotInputTrait)) actor.add(PilotInputTrait);
    return actor.get(PilotInputTrait)!;
}

export function clearCommands({ foot, vehicle }: Pick<PilotInput, "foot" | "vehicle">): void {
    foot.forward = foot.backward = foot.leftward = foot.rightward = foot.jump = foot.run = false;
    foot.joystick!.x = foot.joystick!.y = 0;
    vehicle.forward = vehicle.backward = vehicle.steerLeft = vehicle.steerRight = false;
    vehicle.boost = vehicle.brake = vehicle.throttleUp = vehicle.throttleDown = false;
    vehicle.pitchForward = vehicle.pitchBackward = vehicle.rollLeft = vehicle.rollRight = false;
    vehicle.yawLeft = vehicle.yawRight = false;
    vehicle.joystickL!.x = vehicle.joystickL!.y = vehicle.joystickR!.x = vehicle.joystickR!.y = 0;
}

const PARK = { brake: true } as const;
const COAST = { brake: false } as const;

/** Reset once on suspension. A closed throttle and a parking brake have separate owners. */
export function suspendPilot(input: PilotInput, vehicle: EcctrlVehicleHandle | null, brake: boolean): void {
    if (!input.blocked) {
        clearCommands(input);
        input.controller?.resetMovement();
        input.blocked = true;
    }
    if (vehicle && vehicle.input.brake !== brake) vehicle.setMovement(brake ? PARK : COAST);
}

export function parkVehicle(handle: EcctrlVehicleHandle | null | undefined): void {
    handle?.resetMovement();
    handle?.setMovement(PARK);
}

/** Clear both sides before a new owner or mapping can consume input. */
export function bindPilot(
    input: PilotInput,
    mode: KolmoControlMode,
    target: Entity | undefined,
    handle: PilotInput["controller"],
    isFlight = false,
    seat?: readonly number[],
): void {
    if (
        input.controller === handle &&
        input.mode === mode &&
        input.target === target &&
        input.isFlight === isFlight &&
        (!seat || (seat[0] === input.seat[0] && seat[1] === input.seat[1] && seat[2] === input.seat[2]))
    )
        return;
    input.controller?.resetMovement();
    clearCommands(input);
    if (handle !== input.controller) handle?.resetMovement();
    input.blocked = false;
    input.controller = handle;
    input.mode = mode;
    input.target = target;
    input.isFlight = isFlight;
    if (seat) for (let i = 0; i < 3; i++) input.seat[i] = seat[i];
}
