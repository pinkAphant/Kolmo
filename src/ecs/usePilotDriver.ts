import { bindPilot, suspendPilot, pilotInput } from "./pilotInput.ts";
import type { World, Entity } from "koota";
import { FieldVitals, Powertrain } from "./workshop.ts";
import { useBeforePhysicsStep } from "@pinkaphant/react-three-rapier";
import { useContext, useLayoutEffect, useRef, type RefObject } from "react";
import type { EcctrlHandle, MovementInput } from "@pinkaphant/ecctrl";
import {
    createGamepadSnapshot,
    isGamepadButtonDown,
    pollStandardGamepad,
    useJoystickStore,
    type StandardGamepadSnapshot,
} from "@pinkaphant/ecctrl/input";
import type { VehicleInput } from "@pinkaphant/ecctrl/vehicle";
import { useWorld } from "koota/react";
import { useActorEntity, type EntityRefHandle } from "./entities.ts";
import { kolmoActions } from "./actions.ts";
import { PlayContext } from "../playContext.ts";
import {
    ActorSessionTrait,
    ActorTrait,
    commitActorSession,
    PilotLink,
    VehicleTrait,
    type KolmoDriverKeys,
} from "./traits.ts";

export interface PilotStick2D {
    readonly x: number;
    readonly y: number;
}

/** Keyboard axes, unless a live gamepad or touch stick is already deflected. */
export function resolveLeftJoystick(sources: PilotInputSources): PilotStick2D {
    const stick = sources.gamepad?.leftStick;
    if (stick && (stick.x !== 0 || stick.y !== 0)) return { x: stick.x, y: stick.y };
    const touch = sources.joystickL;
    if (touch && (touch.x !== 0 || touch.y !== 0)) return { x: touch.x, y: touch.y };
    const keys = sources.keys;
    return {
        x: (keys?.rightward ? 1 : 0) - (keys?.leftward ? 1 : 0),
        y: (keys?.forward ? 1 : 0) - (keys?.backward ? 1 : 0),
    };
}

export interface PilotInputSources {
    readonly keys?: Partial<KolmoDriverKeys>;
    readonly gamepad?: Partial<StandardGamepadSnapshot> | null;
    readonly joystickL?: PilotStick2D | null;
    readonly joystickR?: PilotStick2D | null;
}

export interface UsePilotDriverOptions {
    readonly paused?: boolean;
    readonly ecctrlRef: RefObject<EcctrlHandle | null>;
    readonly getKeys: () => KolmoDriverKeys;
}

const EMPTY_KEYS: KolmoDriverKeys = {
    forward: false,
    backward: false,
    leftward: false,
    rightward: false,
    jump: false,
    run: false,
    brake: false,
    interact: false,
    flip: false,
    toggleView: false,
    toggleLights: false,
    yawLeft: false,
    yawRight: false,
    descend: false,
};

function pressed(keys: Partial<KolmoDriverKeys> | undefined, name: keyof KolmoDriverKeys): boolean {
    return keys?.[name] === true;
}

function brakePressed({ keys, gamepad }: PilotInputSources): boolean {
    return pressed(keys, "brake") || (!!gamepad && isGamepadButtonDown(gamepad as StandardGamepadSnapshot, "B"));
}

function readStick(
    stick: PilotStick2D | null | undefined,
    gpStick: PilotStick2D | undefined,
): PilotStick2D | undefined {
    if (gpStick && (gpStick.x !== 0 || gpStick.y !== 0)) return gpStick;
    if (stick && (stick.x !== 0 || stick.y !== 0)) return stick;
    return undefined;
}

/** Maps keyboard, touch sticks, and gamepad state onto one ecctrl vehicle input object. */
export function buildCarVehicleInput(sources: PilotInputSources, out: VehicleInput = {}): VehicleInput {
    const throttle = sources.gamepad?.throttle;
    const trigger = typeof throttle === "number" && Math.abs(throttle) > 1e-4 ? throttle : undefined;
    const leftStick = readStick(sources.joystickL, sources.gamepad?.leftStick);
    out.forward = pressed(sources.keys, "forward");
    out.backward = pressed(sources.keys, "backward");
    out.steerLeft = pressed(sources.keys, "leftward");
    out.steerRight = pressed(sources.keys, "rightward");
    out.brake = brakePressed(sources);
    out.boost =
        pressed(sources.keys, "run") ||
        (sources.gamepad ? isGamepadButtonDown(sources.gamepad as StandardGamepadSnapshot, "X") : false);
    out.yawLeft = pressed(sources.keys, "yawLeft");
    out.yawRight = pressed(sources.keys, "yawRight");
    out.throttleUp = pressed(sources.keys, "jump");
    out.throttleDown = pressed(sources.keys, "descend");
    // ecctrl merges input. Explicitly release the axes owned by flight on a mode change.
    out.pitchForward = out.pitchBackward = out.rollLeft = out.rollRight = false;
    const stickX = leftStick?.x ?? 0;
    const stickY = trigger !== undefined ? trigger : (leftStick?.y ?? 0);
    out.joystickL ??= { x: 0, y: 0 };
    out.joystickL.x = stickX;
    out.joystickL.y = stickY;
    if (out.joystickR) {
        out.joystickR.x = 0;
        out.joystickR.y = 0;
    }
    return out;
}

export function buildFlightVehicleInput(sources: PilotInputSources, out: VehicleInput = {}): VehicleInput {
    buildCarVehicleInput(sources, out);
    out.pitchForward = pressed(sources.keys, "forward");
    out.pitchBackward = pressed(sources.keys, "backward");
    out.rollLeft = pressed(sources.keys, "leftward");
    out.rollRight = pressed(sources.keys, "rightward");
    const rightStick = readStick(sources.joystickR, sources.gamepad?.rightStick);
    if (rightStick) {
        out.joystickR ??= { x: 0, y: 0 };
        out.joystickR.x = rightStick.x;
        out.joystickR.y = rightStick.y;
    }
    return out;
}

export function buildFootMovementInput(
    sources: PilotInputSources,
    foot: MovementInput = {},
    canRun = true,
): MovementInput {
    const { keys, gamepad } = sources;
    const analog = readStick(sources.joystickL, gamepad?.leftStick);
    foot.joystick ??= { x: 0, y: 0 };
    foot.forward = !!keys?.forward;
    foot.backward = !!keys?.backward;
    foot.leftward = !!keys?.leftward;
    foot.rightward = !!keys?.rightward;
    foot.jump = !!keys?.jump || (!!gamepad && isGamepadButtonDown(gamepad as StandardGamepadSnapshot, "A"));
    foot.run =
        canRun &&
        (!!keys?.run || (!!gamepad && isGamepadButtonDown(gamepad as StandardGamepadSnapshot, "LS")));
    foot.joystick.x = analog?.x ?? 0;
    foot.joystick.y = analog?.y ?? 0;
    return foot;
}

/** Reconcile live refs before writing this frame's complete command. */
export function drivePilot(world: World, actor: Entity, sources: PilotInputSources, paused = false): void {
    if (!world.has(actor) || !actor.has(ActorTrait)) return;
    const input = pilotInput(actor);
    const target = actor.targetFor(PilotLink);
    const data = target?.get(VehicleTrait);
    const sessionMode = actor.get(ActorSessionTrait)?.mode;
    const handle = data ? data.handle : actor.get(ActorTrait)?.handle;
    // A new rig supplies the initial mapping. An explicit session override
    // remains authoritative until the rig or its flight metadata changes.
    const sameRig = data && input.target === target && data.isFlight === input.isFlight;
    const mode = !data
        ? "foot"
        : sameRig && sessionMode && sessionMode !== "foot"
          ? sessionMode
          : data.isFlight
            ? "flight"
            : "car";
    if (mode !== sessionMode) commitActorSession(world, actor, { mode });
    else bindPilot(input, mode, target, handle ?? null, data?.isFlight, data?.seatOffset);
    const crossing = input.door?.done === false;
    if (!handle || paused || crossing || target?.get(Powertrain)?.powered === false) {
        suspendPilot(input, data?.handle ?? null, crossing || (!paused && brakePressed(sources)));
        return;
    }
    input.blocked = false;
    if (data) {
        data.handle?.setMovement(
            mode === "flight"
                ? buildFlightVehicleInput(sources, input.vehicle)
                : buildCarVehicleInput(sources, input.vehicle),
        );
        return;
    }
    const canRun = (actor.get(FieldVitals)?.stamina ?? 100) >= 1;
    actor.get(ActorTrait)?.handle?.setMovement(buildFootMovementInput(sources, input.foot, canRun));
}

/** Registers the possessed actor and feeds semantic keyboard/touch/gamepad input into its ecctrl handle. */
export function usePilotDriver({ ecctrlRef, getKeys, paused }: UsePilotDriverOptions): EntityRefHandle<EcctrlHandle> {
    const world = useWorld();
    const play = useContext(PlayContext);
    const actor = useActorEntity({ ecctrlRef });
    const player = play?.playerRef;
    useLayoutEffect(() => {
        if (!player) return;
        const entity = actor.current;
        player.current = entity;
        return () => {
            if (player.current === entity) player.current = null;
        };
    }, [actor, player, world]);
    const sourcesRef = useRef({
        keys: EMPTY_KEYS,
        gamepad: null as StandardGamepadSnapshot | null,
        joystickL: null as PilotStick2D | null,
        joystickR: null as PilotStick2D | null,
    });
    const gamepadSnap = useRef<StandardGamepadSnapshot | null>(null);
    // TimeControl skips stepping while paused. Release held inputs on pause
    // so the outgoing command cannot survive until the next simulation step.
    useLayoutEffect(() => {
        const ent = actor.current;
        if (!(paused || play?.paused) || !ent?.isAlive()) return;
        const { held } = pilotInput(ent);
        held.interact = held.flip = held.view = held.lights = false;
        drivePilot(world, ent, sourcesRef.current, true);
    }, [actor, paused, play?.paused, world]);
    useBeforePhysicsStep(() => {
        const ent = actor.current;
        if (!ent || !world.has(ent)) return;
        const data = ent.get(ActorTrait)!;
        if (data.handle !== ecctrlRef.current) actor.attachRef(ecctrlRef.current);
        const { held } = pilotInput(ent);
        if (paused || play?.paused) return;
        const input = play?.input;
        const local = !input || (input.hasDevices && player?.current === ent);
        const keys = !local && getKeys === play?.getKeys ? EMPTY_KEYS : getKeys() ?? EMPTY_KEYS;
        const tappedView = local && input?.consumeTap("view");
        if (tappedView || (keys.toggleView && !held.view)) kolmoActions(world).togglePerspective(ent);
        held.view = keys.toggleView;

        const tappedLights = local && input?.consumeTap("lights");
        if (tappedLights || (keys.toggleLights && !held.lights)) {
            const targetVeh = ent.targetFor(PilotLink);
            if (targetVeh) kolmoActions(world).toggleVehicleHeadlights(targetVeh);
        }
        held.lights = keys.toggleLights;

        const windows = local ? input?.consumeWindowTarget() : undefined;
        if (windows !== undefined) kolmoActions(world).setVehicleWindows(ent.targetFor(PilotLink), windows);

        const joysticks = useJoystickStore.getState().joysticks;
        const touchL = joysticks.left ?? joysticks.default;
        const touchR = joysticks.right;
        const mobileAxes = local && input && (input.touchAxes.x !== 0 || input.touchAxes.y !== 0) ? input.touchAxes : null;
        const gp =
            local && typeof navigator !== "undefined" && typeof navigator.getGamepads === "function"
                ? pollStandardGamepad((gamepadSnap.current ??= createGamepadSnapshot()))
                : null;
        const gamepad = gp?.connected ? gp : null;
        const sources = sourcesRef.current;
        sources.keys = keys;
        sources.gamepad = gamepad;
        sources.joystickL = local && touchL?.active ? touchL : mobileAxes;
        sources.joystickR = local && touchR?.active ? touchR : null;

        drivePilot(world, ent, sources);
    });
    return actor;
}
