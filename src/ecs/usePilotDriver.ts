import { useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { useRapier } from "@react-three/rapier";
import { damp3 } from "maath/easing";
import { getStore, unpackEntity, type Entity } from "koota";
import { useWorld } from "koota/react";
import type { EcctrlHandle, MovementInput } from "@pinkaphant/ecctrl";
import type { EcctrlCameraControlsHandle } from "@pinkaphant/ecctrl/camera";
import { useButtonStore, useJoystickStore } from "@pinkaphant/ecctrl/input";
import type { VehicleInput } from "@pinkaphant/ecctrl/vehicle";
import { isLiveRapierBody } from "@khr3/core";
import { BODY_SI, bodyEyeOffsetY, stepCameraSync } from "@khr3/body";
import {
    ActorSessionTrait,
    AssemblyTrait,
    PilotLink,
    PilotedTag,
    TransformTrait,
    VehicleTelemetryTrait,
    VehicleTrait,
    VelocityTrait,
    WorldSessionTrait,
    assemblySimQuery,
    commitActorSession,
    commitWorldSession,
    vehicleSimQuery,
    type KolmoDriverKeys,
} from "./traits.js";
import {
    createEmptyFootCmd,
    createEmptyVehicleCmd,
    kolmoActions,
} from "./actions.js";
import { useActorEntity, type EntityRefHandle } from "./entities.js";

export interface UsePilotDriverOptions {
    readonly ecctrlRef: React.RefObject<EcctrlHandle | null>;
    readonly actorId?: string;
    readonly camCtrlRef?: React.RefObject<EcctrlCameraControlsHandle | null>;
    readonly getKeys?: () => KolmoDriverKeys;
    readonly paused?: boolean;
    readonly footEyeOffsetY?: number;
    readonly vehicleEyeOffsetY?: number;
}

const _camTarget = new THREE.Vector3();
const _seatWorld = new THREE.Vector3();
const _liveVehPos = new THREE.Vector3();
const _liveActorPos = new THREE.Vector3();
const _tmpQuat = new THREE.Quaternion();
const _vehFwd = new THREE.Vector3();
const EMPTY_KEYS: KolmoDriverKeys = Object.freeze({});
const DEFAULT_FPS_EYE_OFFSET_Y = bodyEyeOffsetY(BODY_SI);

function wrapDeltaAngle(rad: number): number {
    let d = rad;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return d;
}

/**
 * Imperative per-frame Koota driver for `<Ecctrl>`, `<KhrVehicle>`, and `<EcctrlCameraControls>`:
 * - Reads live Rapier `RigidBody` translation/rotation in `useFrame` (no 1-frame pose lag).
 * - Uses persistent `{ x: 0, y: 0 }` joystick refs zeroed on idle when calling `setMovement`.
 * - Uses variable `delta` + `maath/easing` `damp3` (never hardcoded `1/60`).
 */
export function usePilotDriver({
    ecctrlRef,
    actorId = "pilot",
    camCtrlRef,
    getKeys,
    paused = false,
    footEyeOffsetY = DEFAULT_FPS_EYE_OFFSET_Y,
    vehicleEyeOffsetY = 0.85,
}: UsePilotDriverOptions): EntityRefHandle<EcctrlHandle> {
    const world = useWorld();
    const { world: rapierWorld } = useRapier();
    const actorEntRef = useActorEntity({ id: actorId, ecctrlRef });
    const prevInteractRef = useRef(false);
    const prevFlipRef = useRef(false);
    const prevViewRef = useRef(false);
    const prevLightsRef = useRef(false);
    const prevLockFwdRef = useRef<boolean | null>(null);
    const cockpitVehRef = useRef<Entity | null>(null);
    const prevVehAzimuthRef = useRef(0);
    const footInputScratch = useRef<MovementInput>(createEmptyFootCmd());
    const vehInputScratch = useRef<VehicleInput>(createEmptyVehicleCmd(false));
    const footJoyScratch = useRef({ x: 0, y: 0 });
    const vehJoyLScratch = useRef({ x: 0, y: 0 });
    const vehJoyRScratch = useRef({ x: 0, y: 0 });
    const smoothedCamUp = useRef(new THREE.Vector3(0, 1, 0));

    const followPaused = (state: { camera: THREE.Camera }, delta: number): void => {
        const cam = camCtrlRef?.current;
        const actorEnt = actorEntRef.current;
        if (!cam || !actorEnt || !actorEnt.isAlive()) return;
        const veh = actorEnt.targetFor(PilotLink);
        const vData = veh && veh.isAlive() ? veh.get(VehicleTrait) : undefined;
        const src = vData?.handle ?? ecctrlRef.current;
        if (!src) return;
        const off = vData?.handle ? vehicleEyeOffsetY : footEyeOffsetY;
        const up = src.upAxis;
        if (up.lengthSq() > 0.5) {
            _camTarget.copy(src.currPos).addScaledVector(up, off);
            damp3(smoothedCamUp.current, up, 0.1, delta);
            smoothedCamUp.current.normalize();
            state.camera.up.copy(smoothedCamUp.current);
            cam.setUp(smoothedCamUp.current);
        } else {
            _camTarget.set(src.currPos.x, src.currPos.y + off, src.currPos.z);
        }
        cam.moveTo(_camTarget.x, _camTarget.y, _camTarget.z, true);
    };

    useFrame((state, rawDelta) => {
        const delta = Math.min(Math.max(rawDelta, 0), 0.1);
        if (paused) {
            followPaused(state, delta);
            return;
        }

        const actorEnt = actorEntRef.current;
        const actorHandle = ecctrlRef.current;
        const xfStore = getStore(world, TransformTrait);
        const velStore = getStore(world, VelocityTrait);
        const telStore = getStore(world, VehicleTelemetryTrait);

        let actorPos: { x: number; y: number; z: number } | null = null;
        if (actorEnt && actorEnt.isAlive() && actorHandle) {
            const liveActorBody = isLiveRapierBody(rapierWorld, actorHandle.body) ? actorHandle.body : null;
            if (liveActorBody && liveActorBody.isEnabled()) {
                const t = liveActorBody.translation();
                const r = liveActorBody.rotation();
                const v = liveActorBody.linvel();
                actorPos = _liveActorPos.set(t.x, t.y, t.z);
                const { entityId } = unpackEntity(actorEnt);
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

        let pilotedVehEnt =
            actorEnt && actorEnt.isAlive() ? actorEnt.targetFor(PilotLink) ?? null : null;

        let nearestVehEnt: Entity | null = null;
        let nearestVehId = "";
        let nearestVehLabel = "";
        let bestDistSq = Infinity;
        let autoBoardCandidate: Entity | null = null;

        const vehicles = world.query(vehicleSimQuery);
        for (let i = 0; i < vehicles.length; i++) {
            const ent = vehicles[i]!;
            const v = ent.get(VehicleTrait);
            const rawBody = v?.handle?.body ?? null;
            if (!v?.handle || !rawBody || !isLiveRapierBody(rapierWorld, rawBody)) continue;

            const t = rawBody.translation();
            const r = rawBody.rotation();
            const lv = rawBody.linvel();
            const { entityId } = unpackEntity(ent);

            xfStore.x[entityId] = t.x;
            xfStore.y[entityId] = t.y;
            xfStore.z[entityId] = t.z;
            xfStore.qx[entityId] = r.x;
            xfStore.qy[entityId] = r.y;
            xfStore.qz[entityId] = r.z;
            xfStore.qw[entityId] = r.w;
            velStore.vx[entityId] = lv.x;
            velStore.vy[entityId] = lv.y;
            velStore.vz[entityId] = lv.z;
            velStore.speedKmh[entityId] = Math.hypot(lv.x, lv.y, lv.z) * 3.6;
            telStore.rpm[entityId] = v.handle.engineRPM;
            telStore.gear[entityId] = v.handle.gearIndex;
            const inp = v.handle.input;
            telStore.throttle[entityId] = v.isFlight
                ? (inp?.throttleUp ? 1 : 0) - (inp?.throttleDown ? 1 : 0)
                : inp?.joystickL && (inp.joystickL.x !== 0 || inp.joystickL.y !== 0)
                  ? Math.max(-1, Math.min(1, inp.joystickL.y))
                  : (inp?.forward ? 1 : 0) - (inp?.backward ? 1 : 0);

            let maxSlip = 0;
            for (const wRef of v.handle.wheelsInfo.values()) {
                const s = wRef.current?.slipStrength ?? 0;
                if (s > maxSlip) maxSlip = s;
            }
            telStore.slip[entityId] = maxSlip;

            if (!pilotedVehEnt && !autoBoardCandidate && v.defaultPiloted && !v.autoBoarded && !ent.has(PilotedTag)) {
                autoBoardCandidate = ent;
            }

            if (!pilotedVehEnt && actorPos && !ent.has(PilotedTag)) {
                const dx = t.x - actorPos.x;
                const dy = t.y - actorPos.y;
                const dz = t.z - actorPos.z;
                const dSq = dx * dx + dy * dy + dz * dz;
                const maxR = v.enterRadius;
                if (dSq <= maxR * maxR && dSq < bestDistSq) {
                    bestDistSq = dSq;
                    nearestVehEnt = ent;
                    nearestVehId = v.id;
                    nearestVehLabel = v.label || v.id;
                }
            }
        }

        let nearestAsmEnt: Entity | null = null;
        let bestAsmDistSq = 3.2 * 3.2;

        const assemblies = world.query(assemblySimQuery);
        for (let i = 0; i < assemblies.length; i++) {
            const ent = assemblies[i]!;
            const a = ent.get(AssemblyTrait);
            if (!a || !a.handle) continue;
            const { entityId } = unpackEntity(ent);
            if (!a.fixed) {
                const body = a.handle.getBody(a.rootBodyName || "body");
                if (body && isLiveRapierBody(rapierWorld, body)) {
                    const t = body.translation();
                    const r = body.rotation();
                    const lv = body.linvel();
                    xfStore.x[entityId] = t.x;
                    xfStore.y[entityId] = t.y;
                    xfStore.z[entityId] = t.z;
                    xfStore.qx[entityId] = r.x;
                    xfStore.qy[entityId] = r.y;
                    xfStore.qz[entityId] = r.z;
                    xfStore.qw[entityId] = r.w;
                    velStore.vx[entityId] = lv.x;
                    velStore.vy[entityId] = lv.y;
                    velStore.vz[entityId] = lv.z;
                    velStore.speedKmh[entityId] = Math.hypot(lv.x, lv.y, lv.z) * 3.6;
                }
            }
            if (!pilotedVehEnt && actorPos && a.handle.jointNames.length > 0) {
                const dx = (xfStore.x[entityId] ?? 0) - actorPos.x;
                const dy = (xfStore.y[entityId] ?? 0) - actorPos.y;
                const dz = (xfStore.z[entityId] ?? 0) - actorPos.z;
                const dSq = dx * dx + dy * dy + dz * dz;
                if (dSq <= bestAsmDistSq) {
                    bestAsmDistSq = dSq;
                    nearestAsmEnt = ent;
                }
            }
        }

        if (!pilotedVehEnt) {
            if (actorEnt && actorEnt.isAlive()) {
                commitActorSession(world, actorEnt, {
                    mode: "foot",
                    nearVehicleId: nearestVehId,
                    nearVehicleLabel: nearestVehLabel,
                    pilotedVehicleId: "",
                    pilotedVehicleLabel: "",
                });
            } else {
                commitWorldSession(world, {
                    mode: "foot",
                    nearVehicleId: nearestVehId,
                    nearVehicleLabel: nearestVehLabel,
                    pilotedVehicleId: "",
                    pilotedVehicleLabel: "",
                });
            }
        }

        const keys = getKeys ? getKeys() : EMPTY_KEYS;
        const joyState = useJoystickStore.getState().joysticks;
        const mainJoy = joyState.left?.active ? joyState.left : joyState.default;
        const rightJoy = joyState.right;
        const btns = useButtonStore.getState().buttons;

        const interactNow = Boolean(keys.interact || btns.interact);
        const interactJustPressed = interactNow && !prevInteractRef.current;
        prevInteractRef.current = interactNow;

        const flipNow = Boolean(keys.flip || btns.flip);
        const flipJustPressed = flipNow && !prevFlipRef.current;
        prevFlipRef.current = flipNow;

        const viewNow = Boolean(keys.toggleView || btns.view);
        const viewJustPressed = viewNow && !prevViewRef.current;
        prevViewRef.current = viewNow;

        const lightsNow = Boolean(keys.toggleLights || btns.lights);
        const lightsJustPressed = lightsNow && !prevLightsRef.current;
        prevLightsRef.current = lightsNow;

        const actions = kolmoActions(world);
        if (!pilotedVehEnt && autoBoardCandidate && actorEnt && actorEnt.isAlive()) {
            const cv = autoBoardCandidate.get(VehicleTrait);
            if (cv) {
                autoBoardCandidate.set(VehicleTrait, { ...cv, autoBoarded: true });
                if (actions.boardVehicle(rapierWorld, actorEnt, autoBoardCandidate)) {
                    pilotedVehEnt = autoBoardCandidate;
                    cockpitVehRef.current = null;
                }
            }
        }
        if (viewJustPressed) {
            actions.togglePerspective(actorEnt);
        }
        const perspective =
            (actorEnt && actorEnt.isAlive() ? actorEnt.get(ActorSessionTrait)?.perspective : undefined) ??
            world.get(WorldSessionTrait)?.perspective ??
            "fps";
        const isFps = perspective === "fps";

        let activeVehEnt = pilotedVehEnt;

        if (interactJustPressed && actorEnt) {
            if (activeVehEnt) {
                actions.exitVehicle(rapierWorld, actorEnt);
                activeVehEnt = null;
                cockpitVehRef.current = null;
            } else if (nearestVehEnt) {
                if (actions.boardVehicle(rapierWorld, actorEnt, nearestVehEnt)) {
                    activeVehEnt = nearestVehEnt;
                    cockpitVehRef.current = null;
                }
            } else if (nearestAsmEnt) {
                actions.toggleAssemblyJoints(nearestAsmEnt);
            }
        }

        if (activeVehEnt && activeVehEnt.isAlive()) {
            const vData = activeVehEnt.get(VehicleTrait);
            if (flipJustPressed) actions.flipVehicleUpright(rapierWorld, activeVehEnt);
            if (lightsJustPressed) actions.toggleVehicleHeadlights(activeVehEnt);

            if (vData?.handle) {
                const cmd = vehInputScratch.current;
                if (vData.isFlight) {
                    cmd.forward = false;
                    cmd.backward = false;
                    cmd.steerLeft = false;
                    cmd.steerRight = false;
                    cmd.brake = Boolean(keys.brake || btns.brake);
                    cmd.throttle = undefined;
                    cmd.throttleUp = Boolean(keys.jump || btns.jump);
                    cmd.throttleDown = Boolean(keys.descend || keys.brake || btns.descend);
                    cmd.pitchForward = Boolean(keys.forward);
                    cmd.pitchBackward = Boolean(keys.backward);
                    cmd.rollLeft = Boolean(keys.leftward);
                    cmd.rollRight = Boolean(keys.rightward);
                    cmd.yawLeft = Boolean(keys.yawLeft);
                    cmd.yawRight = Boolean(keys.yawRight);
                    cmd.boost = Boolean(keys.run || btns.run);
                } else {
                    const boostHeld = Boolean(keys.run || btns.run);
                    const joyY = mainJoy?.active ? mainJoy.y : 0;
                    const isWheeledBooster =
                        vData.handle.wheelsInfo.size > 0 && vData.handle.propellersInfo.size > 0;
                    cmd.forward = Boolean(keys.forward || btns.forward || joyY > 0.18);
                    cmd.backward = Boolean(keys.backward || btns.backward || joyY < -0.18);
                    cmd.steerLeft = Boolean(keys.leftward);
                    cmd.steerRight = Boolean(keys.rightward);
                    cmd.brake = Boolean(keys.brake || keys.jump || btns.brake);
                    cmd.throttle = isWheeledBooster ? (boostHeld ? 1 : 0) : undefined;
                    cmd.throttleUp = boostHeld;
                    cmd.throttleDown = false;
                    cmd.pitchForward = false;
                    cmd.pitchBackward = false;
                    cmd.rollLeft = false;
                    cmd.rollRight = false;
                    cmd.yawLeft = false;
                    cmd.yawRight = false;
                    cmd.boost = boostHeld;
                }
                const jL = vehJoyLScratch.current;
                jL.x = mainJoy?.active ? mainJoy.x : 0;
                jL.y = mainJoy?.active ? mainJoy.y : 0;
                const jR = vehJoyRScratch.current;
                jR.x = rightJoy?.active ? rightJoy.x : 0;
                jR.y = rightJoy?.active ? rightJoy.y : 0;
                cmd.joystickL = jL;
                cmd.joystickR = jR;
                vData.handle.setMovement(cmd);

                const rawVehBody = vData.handle.body;
                if (rawVehBody && isLiveRapierBody(rapierWorld, rawVehBody)) {
                    const lt = rawVehBody.translation();
                    const lr = rawVehBody.rotation();
                    _liveVehPos.set(lt.x, lt.y, lt.z);
                    _tmpQuat.set(lr.x, lr.y, lr.z, lr.w);
                } else {
                    _liveVehPos.copy(vData.handle.currPos);
                    _tmpQuat.copy(vData.handle.currQuat);
                }

                _seatWorld
                    .set(vData.seatOffset[0], vData.seatOffset[1], vData.seatOffset[2])
                    .applyQuaternion(_tmpQuat)
                    .add(_liveVehPos);

                if (actorEnt && actorEnt.isAlive()) {
                    if (actorHandle) {
                        actorHandle.currPos.copy(_seatWorld);
                        actorHandle.currQuat.copy(_tmpQuat);
                    }
                    const { entityId } = unpackEntity(actorEnt);
                    xfStore.x[entityId] = _seatWorld.x;
                    xfStore.y[entityId] = _seatWorld.y;
                    xfStore.z[entityId] = _seatWorld.z;
                    xfStore.qx[entityId] = _tmpQuat.x;
                    xfStore.qy[entityId] = _tmpQuat.y;
                    xfStore.qz[entityId] = _tmpQuat.z;
                    xfStore.qw[entityId] = _tmpQuat.w;
                }

                const cam = camCtrlRef?.current as
                    | (EcctrlCameraControlsHandle & {
                          azimuthAngle?: number;
                          polarAngle?: number;
                          rotateTo?: (az: number, pol: number, smooth: boolean) => unknown;
                      })
                    | null
                    | undefined;
                if (cam) {
                    const up = vData.handle.upAxis;
                    const hasUp = up.lengthSq() > 0.5;
                    if (hasUp) {
                        damp3(smoothedCamUp.current, up, 0.1, delta);
                        smoothedCamUp.current.normalize();
                        state.camera.up.copy(smoothedCamUp.current);
                        cam.setUp(smoothedCamUp.current);
                    }
                    if (isFps) {
                        _vehFwd.set(0, 0, 1).applyQuaternion(_tmpQuat);
                        if (hasUp) _vehFwd.projectOnPlane(up);
                        else _vehFwd.y = 0;
                        const vehAzimuth =
                            _vehFwd.lengthSq() > 1e-6
                                ? Math.atan2(-_vehFwd.x, -_vehFwd.z)
                                : prevVehAzimuthRef.current;
                        if (cockpitVehRef.current !== activeVehEnt) {
                            cockpitVehRef.current = activeVehEnt;
                            prevVehAzimuthRef.current = vehAzimuth;
                            if (typeof cam.rotateTo === "function") {
                                cam.rotateTo(vehAzimuth, Math.PI * 0.52, false);
                            }
                        } else if (typeof cam.azimuthAngle === "number") {
                            const dAz = wrapDeltaAngle(vehAzimuth - prevVehAzimuthRef.current);
                            prevVehAzimuthRef.current = vehAzimuth;
                            cam.azimuthAngle += dAz;
                        }
                        stepCameraSync(cam, _seatWorld, 0.58, false, hasUp ? up : undefined);
                    } else {
                        cockpitVehRef.current = null;
                        if (hasUp) _camTarget.copy(_liveVehPos).addScaledVector(up, vehicleEyeOffsetY);
                        else _camTarget.set(_liveVehPos.x, _liveVehPos.y + vehicleEyeOffsetY, _liveVehPos.z);
                        cam.moveTo(_camTarget.x, _camTarget.y, _camTarget.z, true);
                    }
                }
            }
            return;
        }

        cockpitVehRef.current = null;
        if (actorHandle) {
            if (prevLockFwdRef.current !== isFps && typeof actorHandle.setLockForward === "function") {
                actorHandle.setLockForward(isFps);
                prevLockFwdRef.current = isFps;
            }
            const foot = footInputScratch.current;
            foot.forward = Boolean(keys.forward);
            foot.backward = Boolean(keys.backward);
            foot.leftward = Boolean(keys.leftward);
            foot.rightward = Boolean(keys.rightward);
            foot.jump = Boolean(keys.jump || btns.jump);
            foot.run = Boolean(keys.run || btns.run);
            const fJoy = footJoyScratch.current;
            fJoy.x = mainJoy?.active ? mainJoy.x : 0;
            fJoy.y = mainJoy?.active ? mainJoy.y : 0;
            foot.joystick = fJoy;
            actorHandle.setMovement(foot);

            const cam = camCtrlRef?.current;
            if (cam) {
                const liveBody = isLiveRapierBody(rapierWorld, actorHandle.body) ? actorHandle.body : null;
                if (liveBody && liveBody.isEnabled()) {
                    const lt = liveBody.translation();
                    _liveActorPos.set(lt.x, lt.y, lt.z);
                } else {
                    _liveActorPos.copy(actorHandle.currPos);
                }
                const up = actorHandle.upAxis;
                const hasUp = up.lengthSq() > 0.5;
                if (hasUp) {
                    damp3(smoothedCamUp.current, up, 0.1, delta);
                    smoothedCamUp.current.normalize();
                    state.camera.up.copy(smoothedCamUp.current);
                    cam.setUp(smoothedCamUp.current);
                }
                if (isFps) {
                    stepCameraSync(cam, _liveActorPos, footEyeOffsetY, false, hasUp ? up : undefined);
                } else {
                    if (hasUp) _camTarget.copy(_liveActorPos).addScaledVector(up, footEyeOffsetY);
                    else _camTarget.set(_liveActorPos.x, _liveActorPos.y + footEyeOffsetY, _liveActorPos.z);
                    cam.moveTo(_camTarget.x, _camTarget.y, _camTarget.z, true);
                }
            }
        }
    });

    return actorEntRef;
}
