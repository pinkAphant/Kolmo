import { useEffect, useMemo, useRef, type RefObject } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { useRapier } from "@react-three/rapier";
import type RAPIER from "@dimforge/rapier3d-compat";
import { getStore, unpackEntity, type Entity, type World } from "koota";
import { isLiveRapierBody } from "@khr3/core";
import type { EcctrlHandle } from "@pinkaphant/ecctrl";
import type { EcctrlCameraControlsHandle } from "@pinkaphant/ecctrl/camera";
import {
    createGamepadSnapshot,
    pollStandardGamepad,
    useButtonStore,
    useJoystickStore,
    type StandardGamepadSnapshot,
} from "@pinkaphant/ecctrl/input";
import type { MovementInput } from "@pinkaphant/ecctrl";
import type { VehicleInput } from "@pinkaphant/ecctrl/vehicle";
import { useWorld } from "koota/react";
import { kolmoActions, latchDriverDoorClosed } from "./actions.ts";
import { useActorEntity, type EntityRefHandle } from "./entities.ts";
import {
    ActorSessionTrait,
    ActorTrait,
    AssemblyTrait,
    PilotLink,
    TransformTrait,
    VehicleTelemetryTrait,
    VehicleTrait,
    VelocityTrait,
    WorldSessionTrait,
    actorSimQuery,
    assemblySimQuery,
    commitActorSession,
    vehicleSimQuery,
    type KolmoDriverKeys,
} from "./traits.ts";

const _seatLocal = new THREE.Vector3();
const _seatWorld = new THREE.Vector3();
const _vehQuat = new THREE.Quaternion();
const _targetPos = new THREE.Vector3();
const _camUp = new THREE.Vector3(0, 1, 0);
const _worldUp = new THREE.Vector3(0, 1, 0);

let _maxSlipScratch = 0;
function accumWheelSlip(wRef: { current: { slipStrength?: number } | null }): void {
    const slip = wRef.current?.slipStrength ?? 0;
    if (slip > _maxSlipScratch) _maxSlipScratch = slip;
}

const _footInput: MovementInput = {
    forward: false,
    backward: false,
    leftward: false,
    rightward: false,
    run: false,
    jump: false,
    joystick: { x: 0, y: 0 },
};

const _carInput: VehicleInput = {
    forward: false,
    backward: false,
    steerLeft: false,
    steerRight: false,
    brake: false,
    boost: false,
    joystickL: { x: 0, y: 0 },
    joystickR: { x: 0, y: 0 },
};

const _flightInput: VehicleInput = {
    throttleUp: false,
    throttleDown: false,
    yawLeft: false,
    yawRight: false,
    pitchForward: false,
    pitchBackward: false,
    rollLeft: false,
    rollRight: false,
    boost: false,
    throttle: undefined,
    joystickL: { x: 0, y: 0 },
    joystickR: { x: 0, y: 0 },
};

// Standard W3C Gamepad button bit indices (0=South, 1=East, 2=West, 3=North, 4=LB, 5=RB, 8=View, 10=LS, 12=DPadUp).
const GP_SOUTH = 1 << 0;
const GP_EAST = 1 << 1;
const GP_WEST = 1 << 2;
const GP_NORTH = 1 << 3;
const GP_LB = 1 << 4;
const GP_RB = 1 << 5;
const GP_VIEW = 1 << 8;
const GP_LS = 1 << 10;
const GP_DPAD_UP = 1 << 12;

export interface PilotStick2D {
    readonly x: number;
    readonly y: number;
    readonly active?: boolean;
    readonly locked?: boolean;
}

/**
 * Resolves the primary/left stick from `@pinkaphant/ecctrl/input`'s `useJoystickStore`.
 * `useJoystickStore` pre-populates `joysticks.default = { active: false, x: 0, y: 0, locked: false }`,
 * so active/non-zero `<Joystick id="left">` state takes precedence over an idle `default` entry.
 */
export function resolveLeftJoystick(
    joysticks: Readonly<Record<string, PilotStick2D | undefined>>,
): PilotStick2D | undefined {
    const left = joysticks.left;
    if (left && (left.active || left.locked || left.x !== 0 || left.y !== 0)) return left;
    const def = joysticks.default;
    if (def && (def.active || def.locked || def.x !== 0 || def.y !== 0)) return def;
    return left ?? def;
}

export interface PilotInputSources {
    readonly keys: KolmoDriverKeys;
    readonly buttons?: Readonly<Record<string, boolean | undefined>>;
    readonly joyL?: PilotStick2D | null;
    readonly joyR?: PilotStick2D | null;
    readonly gamepad?: Readonly<StandardGamepadSnapshot> | null;
}

function clampUnit(v: number): number {
    return v < -1 ? -1 : v > 1 ? 1 : v;
}

/**
 * Pure Mode-2 orthogonal 6DOF/flight vehicle input mapper:
 * - Throttle: `Space`/`Ctrl` + left stick Y + analog triggers `RT - LT` (never entangled with pitch `W`/`S`)
 * - Yaw: `Q`/`Z` + left stick X + `LB`/`RB` (never entangled with roll `A`/`D`)
 * - Pitch / Roll: `W`/`S` and `A`/`D` + right touch/gamepad stick (`joystickR`)
 */
export function buildFlightVehicleInput(
    src: PilotInputSources,
    out: VehicleInput = _flightInput,
): VehicleInput {
    const { keys, buttons, joyL, joyR, gamepad } = src;
    const gp = gamepad?.connected ? gamepad : null;
    const gpDown = gp ? gp.buttonsDown : 0;
    const hasAnalogTrigger = Boolean(gp && (gp.rt > 0.05 || gp.lt > 0.05));

    out.throttleUp = Boolean(keys.jump || buttons?.jump || (gp && gp.rt > 0.15));
    out.throttleDown = Boolean(keys.descend || buttons?.brake || (gp && gp.lt > 0.15));
    out.yawLeft = Boolean(keys.yawLeft || (gpDown & GP_LB) !== 0);
    out.yawRight = Boolean(keys.yawRight || (gpDown & GP_RB) !== 0);
    out.pitchForward = Boolean(keys.forward);
    out.pitchBackward = Boolean(keys.backward);
    out.rollLeft = Boolean(keys.leftward);
    out.rollRight = Boolean(keys.rightward);
    out.boost = Boolean(keys.run || buttons?.boost || buttons?.run || (gpDown & GP_EAST) !== 0);
    out.throttle = hasAnalogTrigger && gp ? gp.throttle : undefined;
    if (!out.joystickL) out.joystickL = { x: 0, y: 0 };
    if (!out.joystickR) out.joystickR = { x: 0, y: 0 };
    out.joystickL.x = clampUnit((joyL?.x ?? 0) + (gp?.leftStick.x ?? 0));
    out.joystickL.y = clampUnit((joyL?.y ?? 0) + (gp?.leftStick.y ?? 0));
    out.joystickR.x = clampUnit((joyR?.x ?? 0) + (gp?.rightStick.x ?? 0));
    out.joystickR.y = clampUnit((joyR?.y ?? 0) + (gp?.rightStick.y ?? 0));
    return out;
}

/**
 * Pure ground/water vehicle input mapper merging keyboard, mobile `GAS`/`REV`/`BOOST` virtual buttons,
 * touch joysticks, and W3C standard gamepad triggers/sticks.
 */
export function buildCarVehicleInput(
    src: PilotInputSources,
    out: VehicleInput = _carInput,
): VehicleInput {
    const { keys, buttons, joyL, joyR, gamepad } = src;
    const gp = gamepad?.connected ? gamepad : null;
    const gpDown = gp ? gp.buttonsDown : 0;
    const hasAnalogTrigger = Boolean(gp && (gp.rt > 0.02 || gp.lt > 0.02));

    out.forward = Boolean(keys.forward || buttons?.forward);
    out.backward = Boolean(keys.backward || buttons?.backward);
    out.steerLeft = Boolean(keys.leftward);
    out.steerRight = Boolean(keys.rightward);
    out.brake = Boolean(keys.brake || keys.jump || buttons?.brake || (gpDown & GP_SOUTH) !== 0);
    out.boost = Boolean(keys.run || buttons?.boost || buttons?.run || (gpDown & GP_EAST) !== 0);
    out.throttle = hasAnalogTrigger && gp ? gp.throttle : undefined;
    if (!out.joystickL) out.joystickL = { x: 0, y: 0 };
    if (!out.joystickR) out.joystickR = { x: 0, y: 0 };
    out.joystickL.x = clampUnit((joyL?.x ?? 0) + (gp?.leftStick.x ?? 0));
    out.joystickL.y = clampUnit((joyL?.y ?? 0) + (gp?.leftStick.y ?? 0));
    out.joystickR.x = clampUnit((joyR?.x ?? 0) + (gp?.rightStick.x ?? 0));
    out.joystickR.y = clampUnit((joyR?.y ?? 0) + (gp?.rightStick.y ?? 0));
    return out;
}

/**
 * Pure on-foot locomotion input mapper merging keyboard, mobile touch controls, and W3C standard gamepad.
 */
export function buildFootMovementInput(
    src: PilotInputSources,
    out: MovementInput = _footInput,
): MovementInput {
    const { keys, buttons, joyL, gamepad } = src;
    const gp = gamepad?.connected ? gamepad : null;
    const gpDown = gp ? gp.buttonsDown : 0;

    out.forward = Boolean(keys.forward);
    out.backward = Boolean(keys.backward);
    out.leftward = Boolean(keys.leftward);
    out.rightward = Boolean(keys.rightward);
    out.run = Boolean(keys.run || buttons?.run || joyL?.locked || (gpDown & (GP_LS | GP_EAST)) !== 0);
    out.jump = Boolean(keys.jump || buttons?.jump || (gpDown & GP_SOUTH) !== 0);
    if (!out.joystick) out.joystick = { x: 0, y: 0 };
    out.joystick.x = clampUnit((joyL?.x ?? 0) + (gp?.leftStick.x ?? 0));
    out.joystick.y = clampUnit((joyL?.y ?? 0) + (gp?.leftStick.y ?? 0));
    return out;
}

/**
 * Copies live post-step Rapier body poses, velocities, and vehicle telemetry directly into
 * flat Koota SoA stores with zero heap allocations.
 */
export function syncPostStepWorldKinematics(
    world: World,
    rapierWorld: RAPIER.World | null | undefined,
    actorHandle?: EcctrlHandle | null,
): void {
    if (!rapierWorld) return;

    const actors = world.query(actorSimQuery);
    if (actors.length > 0) {
        const xfStore = getStore(world, TransformTrait);
        const velStore = getStore(world, VelocityTrait);
        for (let i = 0; i < actors.length; i++) {
            const ent = actors[i]!;
            const handle = ent.get(ActorTrait)?.handle ?? (i === 0 ? actorHandle : null);
            const body = handle?.body;
            if (!body || !isLiveRapierBody(rapierWorld, body) || !body.isEnabled()) continue;
            const { entityId } = unpackEntity(ent);
            const t = body.translation();
            const r = body.rotation();
            const v = body.linvel();
            xfStore.x[entityId] = t.x;
            xfStore.y[entityId] = t.y;
            xfStore.z[entityId] = t.z;
            xfStore.qx[entityId] = r.x;
            xfStore.qy[entityId] = r.y;
            xfStore.qz[entityId] = r.z;
            xfStore.qw[entityId] = r.w;
            velStore.vx[entityId] = v.x;
            velStore.vy[entityId] = v.y;
            velStore.vz[entityId] = v.z;
            velStore.speedKmh[entityId] = Math.hypot(v.x, v.y, v.z) * 3.6;
        }
    }

    const vehicles = world.query(vehicleSimQuery);
    if (vehicles.length > 0) {
        const xfStore = getStore(world, TransformTrait);
        const velStore = getStore(world, VelocityTrait);
        let telStore: ReturnType<typeof getStore<typeof VehicleTelemetryTrait>> | null = null;
        for (let i = 0; i < vehicles.length; i++) {
            const ent = vehicles[i]!;
            const handle = ent.get(VehicleTrait)?.handle;
            const body = handle?.body;
            if (!body || !isLiveRapierBody(rapierWorld, body)) continue;
            const { entityId } = unpackEntity(ent);
            const t = body.translation();
            const r = body.rotation();
            const v = body.linvel();
            xfStore.x[entityId] = t.x;
            xfStore.y[entityId] = t.y;
            xfStore.z[entityId] = t.z;
            xfStore.qx[entityId] = r.x;
            xfStore.qy[entityId] = r.y;
            xfStore.qz[entityId] = r.z;
            xfStore.qw[entityId] = r.w;
            velStore.vx[entityId] = v.x;
            velStore.vy[entityId] = v.y;
            velStore.vz[entityId] = v.z;
            velStore.speedKmh[entityId] = Math.hypot(v.x, v.y, v.z) * 3.6;

            if (ent.has(VehicleTelemetryTrait)) {
                telStore ??= getStore(world, VehicleTelemetryTrait);
                telStore.rpm[entityId] = Number.isFinite(handle.engineRPM) ? handle.engineRPM : 0;
                telStore.gear[entityId] = Number.isFinite(handle.gearIndex) ? handle.gearIndex : 0;
                const inp = handle.input;
                const thr =
                    typeof inp?.throttle === "number"
                        ? Math.abs(inp.throttle)
                        : inp?.forward || inp?.throttleUp
                          ? 1
                          : Math.abs(inp?.joystickL?.y ?? 0);
                telStore.throttle[entityId] = Math.min(1, Math.max(0, thr));
                _maxSlipScratch = 0;
                if (handle.wheelsInfo) {
                    handle.wheelsInfo.forEach(accumWheelSlip);
                }
                telStore.slip[entityId] = _maxSlipScratch;
            }
        }
    }

    const assemblies = world.query(assemblySimQuery);
    if (assemblies.length > 0) {
        const xfStore = getStore(world, TransformTrait);
        const velStore = getStore(world, VelocityTrait);
        for (let i = 0; i < assemblies.length; i++) {
            const ent = assemblies[i]!;
            const data = ent.get(AssemblyTrait);
            if (!data || data.fixed || !data.handle) continue;
            const body = data.handle.getBody(data.rootBodyName);
            if (!body || !isLiveRapierBody(rapierWorld, body)) continue;
            const { entityId } = unpackEntity(ent);
            const t = body.translation();
            const r = body.rotation();
            const v = body.linvel();
            xfStore.x[entityId] = t.x;
            xfStore.y[entityId] = t.y;
            xfStore.z[entityId] = t.z;
            xfStore.qx[entityId] = r.x;
            xfStore.qy[entityId] = r.y;
            xfStore.qz[entityId] = r.z;
            xfStore.qw[entityId] = r.w;
            velStore.vx[entityId] = v.x;
            velStore.vy[entityId] = v.y;
            velStore.vz[entityId] = v.z;
            velStore.speedKmh[entityId] = Math.hypot(v.x, v.y, v.z) * 3.6;
        }
    }
}

export interface VehicleCameraState {
    vehicle: Entity | null;
    heading: number;
    cockpit: boolean;
}

export interface PostStepRigPoseOptions {
    readonly world: World;
    readonly rapierWorld: RAPIER.World | null | undefined;
    readonly actorHandle: EcctrlHandle | null | undefined;
    readonly actorEntity?: Entity | null;
    readonly cam: EcctrlCameraControlsHandle | null | undefined;
    readonly camera: THREE.Camera;
    readonly delta: number;
    readonly paused?: boolean;
    readonly footEyeOffsetY: number;
    readonly smoothedCamUp: THREE.Vector3;
    /** Per-camera pose history. Steering rotates the orbit while preserving player free look. */
    readonly vehicleCamera?: VehicleCameraState;
    /** Set true when caller already ran `syncPostStepWorldKinematics` earlier in the same post-step pass. */
    readonly skipKinematicsSync?: boolean;
}

function hardAttachFpsCamera(
    camera: THREE.Camera,
    targetPos: THREE.Vector3,
): void {
    camera.position.copy(targetPos);
    camera.updateMatrixWorld(true);
}

/**
 * Post-step camera & seated actor pose synchronization (runs immediately after `rapier.step(dt)`
 * and `syncPostStepWorldKinematics` inside `Game.tsx`'s tail pipeline for zero 1-frame lag).
 */
export function syncPostStepRigPose({
    world,
    rapierWorld,
    actorHandle,
    actorEntity,
    cam,
    camera,
    delta,
    paused = false,
    footEyeOffsetY,
    smoothedCamUp,
    vehicleCamera,
    skipKinematicsSync = false,
}: PostStepRigPoseOptions): void {
    if (rapierWorld && !skipKinematicsSync) {
        syncPostStepWorldKinematics(world, rapierWorld, actorHandle);
    }

    const actorEnt =
        (actorEntity && actorEntity.isAlive() ? actorEntity : undefined) ??
        world.queryFirst(ActorTrait);
    const session =
        (actorEnt?.isAlive() ? actorEnt.get(ActorSessionTrait) : undefined) ??
        world.get(WorldSessionTrait);
    const perspective = session?.perspective ?? "fps";

    const vehEnt = actorEnt?.isAlive() ? actorEnt.targetFor(PilotLink) : undefined;
    let hasTarget = false;

    if (vehEnt && vehEnt.isAlive()) {
        const xfStore = getStore(world, TransformTrait);
        const vData = vehEnt.get(VehicleTrait);
        const { entityId: vid } = unpackEntity(vehEnt);
        const vx = xfStore.x[vid] ?? 0;
        const vy = xfStore.y[vid] ?? 0;
        const vz = xfStore.z[vid] ?? 0;
        _vehQuat.set(xfStore.qx[vid] ?? 0, xfStore.qy[vid] ?? 0, xfStore.qz[vid] ?? 0, xfStore.qw[vid] ?? 1);

        const seat = vData?.seatOffset ?? [0, 0, 0];
        _seatLocal.set(seat[0], seat[1], seat[2]);
        _seatWorld.copy(_seatLocal).applyQuaternion(_vehQuat);
        _seatWorld.x += vx;
        _seatWorld.y += vy;
        _seatWorld.z += vz;

        if (actorEnt && actorEnt.isAlive()) {
            const { entityId: aid } = unpackEntity(actorEnt);
            xfStore.x[aid] = _seatWorld.x;
            xfStore.y[aid] = _seatWorld.y;
            xfStore.z[aid] = _seatWorld.z;
            xfStore.qx[aid] = _vehQuat.x;
            xfStore.qy[aid] = _vehQuat.y;
            xfStore.qz[aid] = _vehQuat.z;
            xfStore.qw[aid] = _vehQuat.w;
        }

        if (perspective === "fps") {
            _targetPos.set(0, 0.62, 0).applyQuaternion(_vehQuat).add(_seatWorld);
        } else {
            _targetPos.set(vx, vy + 0.9, vz);
        }

        const up = vData?.handle?.upAxis ?? _worldUp;
        _camUp.copy(up).normalize();
        hasTarget = true;
    } else {
        const resolvedActorHandle = actorHandle ?? (actorEnt?.isAlive() ? actorEnt.get(ActorTrait)?.handle : null);
        const aBody = resolvedActorHandle?.body;
        if (aBody && rapierWorld && isLiveRapierBody(rapierWorld, aBody)) {
            const t = aBody.translation();
            _targetPos.set(t.x, t.y + footEyeOffsetY, t.z);
            hasTarget = true;
        } else if (resolvedActorHandle?.currPos) {
            _targetPos.set(
                resolvedActorHandle.currPos.x,
                resolvedActorHandle.currPos.y + footEyeOffsetY,
                resolvedActorHandle.currPos.z,
            );
            hasTarget = true;
        } else if (actorEnt && actorEnt.isAlive() && actorEnt.has(TransformTrait)) {
            const xfStore = getStore(world, TransformTrait);
            const { entityId: aid } = unpackEntity(actorEnt);
            _targetPos.set(xfStore.x[aid] ?? 0, (xfStore.y[aid] ?? 0) + footEyeOffsetY, xfStore.z[aid] ?? 0);
            hasTarget = true;
        }
        if (hasTarget) {
            const up = resolvedActorHandle?.upAxis ?? _worldUp;
            _camUp.copy(up).normalize();
        }
    }

    if (!cam || !hasTarget) return;

    const camExt = cam as EcctrlCameraControlsHandle & {
        stepPostPhysics?: (d: number) => boolean;
        followVehicleYaw?: (yaw: number) => void;
    };
    if (vehicleCamera) {
        const cockpit = perspective === "fps";
        if (vehEnt?.isAlive()) {
            const { x, y, z, w } = _vehQuat;
            // The orbit offset points opposite the chassis +Z. Keep the last heading at vertical.
            const dx = -2 * (x * z + w * y);
            const dz = 2 * (x * x + y * y) - 1;
            const heading = dx * dx + dz * dz > 1e-8 ? Math.atan2(dx, dz) : vehicleCamera.heading;
            if (vehicleCamera.vehicle !== vehEnt || vehicleCamera.cockpit !== cockpit) {
                cam.rotateTo(heading, Math.PI / 2 - (cockpit ? 0.095 : 0.29), false);
            } else {
                const turn = heading - vehicleCamera.heading;
                const yaw = Math.atan2(Math.sin(turn), Math.cos(turn));
                if (yaw !== 0) {
                    if (camExt.followVehicleYaw) camExt.followVehicleYaw(yaw);
                    else cam.rotate(yaw, 0, false);
                }
            }
            vehicleCamera.heading = heading;
        }
        vehicleCamera.vehicle = vehEnt ?? null;
        vehicleCamera.cockpit = cockpit;
    }
    const blend = 1 - Math.exp(-Math.max(delta, 0) * 10);
    smoothedCamUp.lerp(_camUp, blend).normalize();
    if (typeof cam.setUp === "function") {
        cam.setUp(smoothedCamUp);
    }

    const camTarget = (cam as unknown as { _target?: THREE.Vector3 })._target;
    const targetChanged = !camTarget || camTarget.distanceToSquared(_targetPos) > 1e-6;
    cam.moveTo(_targetPos.x, _targetPos.y, _targetPos.z, false);

    if (!paused || targetChanged) {
        const camDt = !paused ? delta : Math.max(delta, 1 / 60);
        if (typeof camExt.stepPostPhysics === "function") {
            camExt.stepPostPhysics(camDt);
        } else if (typeof cam.update === "function") {
            cam.update(camDt);
        }
    }

    if (perspective === "fps") {
        hardAttachFpsCamera(camera, _targetPos);
    }
}

export interface UsePilotDriverOptions {
    readonly id?: string;
    readonly ecctrlRef: RefObject<EcctrlHandle | null>;
    readonly camCtrlRef?: RefObject<EcctrlCameraControlsHandle | null>;
    readonly getKeys: () => KolmoDriverKeys;
    readonly footEyeOffsetY?: number;
}

export function usePilotDriver({
    id = "actor",
    ecctrlRef,
    camCtrlRef,
    getKeys,
    footEyeOffsetY = 0.62,
}: UsePilotDriverOptions): EntityRefHandle<EcctrlHandle> {
    const world = useWorld();
    const { world: rapierWorld } = useRapier();
    const actorEnt = useActorEntity({ id, ecctrlRef });
    const actions = useMemo(() => kolmoActions(world), [world]);

    const prevEdgesRef = useRef({
        interact: false,
        flip: false,
        toggleView: false,
        toggleLights: false,
    });
    const touchPulseRef = useRef({
        interact: false,
        flip: false,
        view: false,
        lights: false,
        jump: false,
    });

    useEffect(() => {
        let prevBtns = useButtonStore.getState().buttons;
        return useButtonStore.subscribe((st) => {
            const nextBtns = st.buttons;
            if (nextBtns.interact && !prevBtns.interact) touchPulseRef.current.interact = true;
            if (nextBtns.flip && !prevBtns.flip) touchPulseRef.current.flip = true;
            if (nextBtns.view && !prevBtns.view) touchPulseRef.current.view = true;
            if (nextBtns.lights && !prevBtns.lights) touchPulseRef.current.lights = true;
            if (nextBtns.jump && !prevBtns.jump) touchPulseRef.current.jump = true;
            prevBtns = nextBtns;
        });
    }, []);
    const gamepadRef = useRef<StandardGamepadSnapshot>(createGamepadSnapshot());
    const vehicleCamera = useRef<VehicleCameraState>({ vehicle: null, heading: 0, cockpit: false });
    const smoothedUpRef = useRef(new THREE.Vector3(0, 1, 0));

    useFrame((state, rawDt) => {
        const dt = Math.min(Math.max(rawDt, 0), 0.1);
        const actor = actorEnt.current;
        if (!actor || !actor.isAlive()) return;

        const xfStore = getStore(world, TransformTrait);
        let telStore: ReturnType<typeof getStore<typeof VehicleTelemetryTrait>> | null = null;

        // 1. Auto-board defaultPiloted vehicle once on spawn + tick SoA door auto-close timers
        const vehicles = world.query(vehicleSimQuery);
        for (let i = 0; i < vehicles.length; i++) {
            const ve = vehicles[i]!;
            const vData = ve.get(VehicleTrait);
            if (!vData) continue;
            if (vData.defaultPiloted && !vData.autoBoarded && !actor.targetFor(PilotLink)) {
                vData.autoBoarded = true;
                actions.boardVehicle(rapierWorld, actor, ve);
            }
            if (ve.has(VehicleTelemetryTrait)) {
                telStore ??= getStore(world, VehicleTelemetryTrait);
                const { entityId: vid } = unpackEntity(ve);
                const rem = telStore.doorAutoCloseSec[vid] ?? 0;
                if (rem > 0) {
                    const nextRem = rem - dt;
                    if (nextRem <= 0) {
                        latchDriverDoorClosed(vData, world, ve);
                    } else {
                        telStore.doorAutoCloseSec[vid] = nextRem;
                    }
                }
            }
        }

        // 2. Read keyboard + touch buttons/joysticks + standard W3C gamepad
        const keys = getKeys();
        const btnState = useButtonStore.getState().buttons;
        const joyState = useJoystickStore.getState();
        const gp = pollStandardGamepad(gamepadRef.current);
        const gpDown = gp.connected ? gp.buttonsDown : 0;

        const pulse = touchPulseRef.current;
        const interactPulse = pulse.interact;
        const flipPulse = pulse.flip;
        const viewPulse = pulse.view;
        const lightsPulse = pulse.lights;
        const jumpPulse = pulse.jump;
        pulse.interact = false;
        pulse.flip = false;
        pulse.view = false;
        pulse.lights = false;
        pulse.jump = false;

        const interactDown = keys.interact || Boolean(btnState.interact) || interactPulse || (gpDown & GP_NORTH) !== 0;
        const flipDown = keys.flip || Boolean(btnState.flip) || flipPulse || (gpDown & GP_WEST) !== 0;
        const viewDown = keys.toggleView || Boolean(btnState.view) || viewPulse || (gpDown & GP_VIEW) !== 0;
        const lightsDown = keys.toggleLights || Boolean(btnState.lights) || lightsPulse || (gpDown & GP_DPAD_UP) !== 0;

        const prev = prevEdgesRef.current;
        const interactEdge = interactDown && !prev.interact;
        const flipEdge = flipDown && !prev.flip;
        const viewEdge = viewDown && !prev.toggleView;
        const lightsEdge = lightsDown && !prev.toggleLights;
        prev.interact = interactDown;
        prev.flip = flipDown;
        prev.toggleView = viewDown;
        prev.toggleLights = lightsDown;

        if (viewEdge) actions.togglePerspective(actor);
        if (lightsEdge) actions.toggleVehicleHeadlights();

        const pilotedVeh = actor.targetFor(PilotLink);
        const joyL = resolveLeftJoystick(joyState.joysticks);
        const joyR = joyState.joysticks.right;

        if (pilotedVeh && pilotedVeh.isAlive()) {
            if (flipEdge) actions.flipVehicleUpright(rapierWorld, pilotedVeh);
            if (interactEdge) {
                actions.exitVehicle(rapierWorld, actor);
            } else {
                const vData = pilotedVeh.get(VehicleTrait);
                const vHandle = vData?.handle;
                if (vHandle) {
                    if (vData.isFlight) {
                        const flightCmd = buildFlightVehicleInput(
                            { keys, buttons: btnState, joyL, joyR, gamepad: gp },
                            _flightInput,
                        );
                        vHandle.setMovement(flightCmd);
                        const jh = vData.jointsHandle;
                        if (jh && jh.hasJoints) {
                            const pitchCmd = clampUnit(
                                (flightCmd.pitchBackward ? 1 : 0) -
                                    (flightCmd.pitchForward ? 1 : 0) -
                                    (flightCmd.joystickR?.y ?? 0),
                            );
                            const rollCmd = clampUnit(
                                (flightCmd.rollRight ? 1 : 0) -
                                    (flightCmd.rollLeft ? 1 : 0) +
                                    (flightCmd.joystickR?.x ?? 0),
                            );
                            const flapL = jh.getJointRuntime("flap_l");
                            if (flapL && !flapL.detached && flapL.limits) {
                                const rawL = clampUnit(pitchCmd * 0.7 + rollCmd * 0.7) * 0.48;
                                flapL.applyTarget(
                                    Math.max(flapL.limits[0], Math.min(flapL.limits[1], rawL)),
                                );
                            }
                            const flapR = jh.getJointRuntime("flap_r");
                            if (flapR && !flapR.detached && flapR.limits) {
                                const rawR = clampUnit(pitchCmd * 0.7 - rollCmd * 0.7) * 0.48;
                                flapR.applyTarget(
                                    Math.max(flapR.limits[0], Math.min(flapR.limits[1], rawR)),
                                );
                            }
                        }
                    } else {
                        vHandle.setMovement(
                            buildCarVehicleInput({ keys, buttons: btnState, joyL, joyR, gamepad: gp }, _carInput),
                        );
                    }
                }
            }
        } else {
            // Recover automatically if a piloted vehicle was destroyed out from under the actor
            const curSession = actor.get(ActorSessionTrait);
            const aHandle = ecctrlRef.current;
            const aBody = aHandle?.body;
            if (
                (curSession && (curSession.mode !== "foot" || curSession.pilotedVehicleId !== null)) ||
                (aBody && rapierWorld && isLiveRapierBody(rapierWorld, aBody) && !aBody.isEnabled())
            ) {
                actions.exitVehicle(rapierWorld, actor);
            }

            // Foot mode: scan nearest vehicle & nearest jointed assembly
            const { entityId: aid } = unpackEntity(actor);
            const ax = xfStore.x[aid] ?? 0;
            const ay = xfStore.y[aid] ?? 0;
            const az = xfStore.z[aid] ?? 0;

            let bestVeh: Entity | null = null;
            let bestVehDistSq = Number.POSITIVE_INFINITY;
            for (let i = 0; i < vehicles.length; i++) {
                const ve = vehicles[i]!;
                const vData = ve.get(VehicleTrait);
                if (!vData) continue;
                const { entityId: vid } = unpackEntity(ve);
                const dx = (xfStore.x[vid] ?? 0) - ax;
                const dy = (xfStore.y[vid] ?? 0) - ay;
                const dz = (xfStore.z[vid] ?? 0) - az;
                const dSq = dx * dx + dy * dy + dz * dz;
                const maxSq = vData.enterRadius * vData.enterRadius;
                if (dSq <= maxSq && dSq < bestVehDistSq) {
                    bestVehDistSq = dSq;
                    bestVeh = ve;
                }
            }

            const bestVData = bestVeh?.get(VehicleTrait);
            const nextNearId = bestVData?.id ?? null;
            const nextNearLabel = bestVData?.label ?? null;
            const latestSession = actor.get(ActorSessionTrait);
            if (
                latestSession?.nearVehicleId !== nextNearId ||
                latestSession?.nearVehicleLabel !== nextNearLabel
            ) {
                commitActorSession(world, actor, {
                    nearVehicleId: nextNearId,
                    nearVehicleLabel: nextNearLabel,
                });
            }

            let boardedThisFrame = false;
            if (interactEdge) {
                if (bestVeh) {
                    boardedThisFrame = actions.boardVehicle(rapierWorld, actor, bestVeh);
                } else {
                    const assemblies = world.query(assemblySimQuery);
                    let bestAsm: Entity | null = null;
                    let bestAsmDistSq = 3.2 * 3.2;
                    for (let i = 0; i < assemblies.length; i++) {
                        const ae = assemblies[i]!;
                        const aAsmHandle = ae.get(AssemblyTrait)?.handle;
                        if (!aAsmHandle || aAsmHandle.jointNames.length === 0) continue;
                        const { entityId: asmid } = unpackEntity(ae);
                        const dx = (xfStore.x[asmid] ?? 0) - ax;
                        const dy = (xfStore.y[asmid] ?? 0) - ay;
                        const dz = (xfStore.z[asmid] ?? 0) - az;
                        const dSq = dx * dx + dy * dy + dz * dz;
                        if (dSq < bestAsmDistSq) {
                            bestAsmDistSq = dSq;
                            bestAsm = ae;
                        }
                    }
                    if (bestAsm) {
                        actions.toggleAssemblyJoints(bestAsm);
                    }
                }
            }

            if (!boardedThisFrame && aHandle) {
                const footCmd = buildFootMovementInput({ keys, buttons: btnState, joyL, gamepad: gp }, _footInput);
                if (jumpPulse) footCmd.jump = true;
                aHandle.setMovement(footCmd);
            }
        }

        // Standalone fallback when mounted outside Game.tsx's postStepCameraRig
        if (camCtrlRef?.current) {
            syncPostStepRigPose({
                world,
                rapierWorld,
                actorHandle: ecctrlRef.current,
                actorEntity: actor,
                cam: camCtrlRef.current,
                camera: state.camera,
                delta: dt,
                footEyeOffsetY,
                smoothedCamUp: smoothedUpRef.current,
                vehicleCamera: vehicleCamera.current,
            });
        }
    }, -2);

    return actorEnt;
}
