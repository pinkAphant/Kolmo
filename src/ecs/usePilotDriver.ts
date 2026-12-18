import { useFrame } from "@react-three/fiber";
import { useRef, type RefObject } from "react";
import type { EcctrlHandle } from "@pinkaphant/ecctrl";
import type { StandardGamepadSnapshot } from "@pinkaphant/ecctrl/input";
import type { VehicleInput } from "@pinkaphant/ecctrl/vehicle";
import { getStore, unpackEntity, type Entity, type World } from "koota";
import { useWorld } from "koota/react";
import type RAPIER from "@dimforge/rapier3d-compat";
import { useActorEntity, type EntityRefHandle } from "./entities.ts";
import { kolmoActions } from "./actions.ts";
import { footControlsLive, vehicleInputArmed } from "./possessionGate.ts";
import { consumeViewTap } from "../playContext.ts";
import {
    ActorSessionTrait,
    PilotLink,
    TransformTrait,
    VehicleTrait,
    VelocityTrait,
    type KolmoDriverKeys,
} from "./traits.ts";

export interface PilotStick2D {
    readonly x: number;
    readonly y: number;
}

/** Keyboard axes, unless a live gamepad stick is already deflected. */
export function resolveLeftJoystick(sources: PilotInputSources): PilotStick2D {
    const stick = sources.gamepad?.leftStick;
    if (stick && (stick.x !== 0 || stick.y !== 0)) return { x: stick.x, y: stick.y };
    const keys = sources.keys;
    return {
        x: (keys?.rightward ? 1 : 0) - (keys?.leftward ? 1 : 0),
        y: (keys?.forward ? 1 : 0) - (keys?.backward ? 1 : 0),
    };
}

export interface PilotInputSources {
    readonly keys?: Partial<KolmoDriverKeys>;
    readonly gamepad?: Partial<StandardGamepadSnapshot> | null;
}

export interface UsePilotDriverOptions {
    readonly ecctrlRef: RefObject<EcctrlHandle | null>;
    readonly camCtrlRef?: RefObject<unknown> | undefined;
    readonly getKeys: () => KolmoDriverKeys;
    readonly footEyeOffsetY?: number;
}

export interface PostStepRigPoseOptions {
    readonly world: World;
    readonly entity: Entity;
    readonly body: RAPIER.RigidBody;
}

const EMPTY_KEYS: KolmoDriverKeys = {
    forward: false, backward: false, leftward: false, rightward: false,
    jump: false, run: false, brake: false, interact: false, flip: false,
    toggleView: false, toggleLights: false, yawLeft: false, yawRight: false, descend: false,
};

function pressed(keys: Partial<KolmoDriverKeys> | undefined, name: keyof KolmoDriverKeys): boolean {
    return keys?.[name] === true;
}

/** Maps keyboard and gamepad state onto one ecctrl vehicle input object. */
export function buildCarVehicleInput(sources: PilotInputSources, out: VehicleInput = {}): VehicleInput {
    const throttle = sources.gamepad?.throttle;
    const trigger = typeof throttle === "number" && Math.abs(throttle) > 0.02 ? throttle : undefined;
    out.forward = pressed(sources.keys, "forward") || (trigger !== undefined && trigger > 0);
    out.backward = pressed(sources.keys, "backward") || (trigger !== undefined && trigger < 0);
    out.steerLeft = pressed(sources.keys, "leftward");
    out.steerRight = pressed(sources.keys, "rightward");
    out.brake = pressed(sources.keys, "brake");
    out.throttle = trigger;
    out.yawLeft = pressed(sources.keys, "yawLeft");
    out.yawRight = pressed(sources.keys, "yawRight");
    out.throttleUp = pressed(sources.keys, "jump");
    out.throttleDown = pressed(sources.keys, "descend");
    return out;
}

export function buildFlightVehicleInput(sources: PilotInputSources, out: VehicleInput = {}): VehicleInput {
    buildCarVehicleInput(sources, out);
    out.pitchForward = pressed(sources.keys, "forward");
    out.pitchBackward = pressed(sources.keys, "backward");
    out.rollLeft = pressed(sources.keys, "leftward");
    out.rollRight = pressed(sources.keys, "rightward");
    return out;
}

export function buildFootMovementInput(sources: PilotInputSources, out: VehicleInput = {}): VehicleInput {
    out.forward = pressed(sources.keys, "forward");
    out.backward = pressed(sources.keys, "backward");
    out.steerLeft = pressed(sources.keys, "leftward");
    out.steerRight = pressed(sources.keys, "rightward");
    out.throttleUp = pressed(sources.keys, "jump");
    return out;
}

/** Copies an authoritative Rapier pose into the entity's transform and velocity stores. */
export function syncPostStepWorldKinematics({ world, entity, body }: PostStepRigPoseOptions): void {
    if (!entity.isAlive()) return;
    const { entityId } = unpackEntity(entity);
    const xf = getStore(world, TransformTrait);
    const vel = getStore(world, VelocityTrait);
    const t = body.translation();
    const r = body.rotation();
    const v = body.linvel();
    xf.x[entityId] = t.x;
    xf.y[entityId] = t.y;
    xf.z[entityId] = t.z;
    xf.qx[entityId] = r.x;
    xf.qy[entityId] = r.y;
    xf.qz[entityId] = r.z;
    xf.qw[entityId] = r.w;
    vel.vx[entityId] = v.x;
    vel.vy[entityId] = v.y;
    vel.vz[entityId] = v.z;
    vel.speedKmh[entityId] = Math.hypot(v.x, v.z) * 3.6;
}

export function syncPostStepRigPose(options: PostStepRigPoseOptions, rig?: { position: { set(x: number, y: number, z: number): void }; quaternion: { set(x: number, y: number, z: number, w: number): void } } | null): void {
    syncPostStepWorldKinematics(options);
    if (!rig) return;
    const t = options.body.translation();
    const r = options.body.rotation();
    rig.position.set(t.x, t.y, t.z);
    rig.quaternion.set(r.x, r.y, r.z, r.w);
}

const carInput: VehicleInput = {};
const footInput = {
    forward: false, backward: false, leftward: false, rightward: false, jump: false, run: false,
};

/** Registers the possessed actor and feeds semantic input into its ecctrl handle. */
export function usePilotDriver({ ecctrlRef, getKeys }: UsePilotDriverOptions): EntityRefHandle<EcctrlHandle> {
    const world = useWorld();
    const actor = useActorEntity({ ecctrlRef });
    const viewHeld = useRef(false);
    useFrame(() => {
        const handle = ecctrlRef.current;
        const keys = getKeys() ?? EMPTY_KEYS;
        const ent = actor.current;
        const tapped = consumeViewTap();
        if (tapped || (keys.toggleView && !viewHeld.current)) kolmoActions(world).togglePerspective(ent);
        viewHeld.current = keys.toggleView;
        const mode = ent?.isAlive() ? ent.get(ActorSessionTrait)?.mode ?? "foot" : "foot";
        if (!handle) return;
        if (mode === "foot") {
            if (!footControlsLive()) {
                handle.resetMovement();
                return;
            }
            footInput.forward = keys.forward;
            footInput.backward = keys.backward;
            footInput.leftward = keys.leftward;
            footInput.rightward = keys.rightward;
            footInput.jump = keys.jump;
            footInput.run = keys.run;
            handle.setMovement(footInput);
            return;
        }
        handle.resetMovement();
        const vehicle = ent?.isAlive() ? ent.targetFor(PilotLink)?.get(VehicleTrait)?.handle : undefined;
        if (!vehicleInputArmed() || !vehicle) {
            vehicle?.resetMovement();
            return;
        }
        vehicle.setMovement(mode === "flight"
            ? buildFlightVehicleInput({ keys }, carInput)
            : buildCarVehicleInput({ keys }, carInput));
    });
    return actor;
}
