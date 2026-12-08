import { useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { useRapier } from "@react-three/rapier";
import type RAPIER from "@dimforge/rapier3d-compat";
import { damp3 } from "maath/easing";
import { getStore, unpackEntity, type Entity, type World } from "koota";
import { useWorld } from "koota/react";
import type { EcctrlHandle, MovementInput } from "@pinkaphant/ecctrl";
import type { EcctrlCameraControlsHandle } from "@pinkaphant/ecctrl/camera";
import { useButtonStore, useJoystickStore } from "@pinkaphant/ecctrl/input";
import type { VehicleInput } from "@pinkaphant/ecctrl/vehicle";
import { isLiveRapierBody } from "@khr3/core";
import { BODY_SI, bodyEyeOffsetY } from "@khr3/body";
import {
    ActorSessionTrait,
    ActorTrait,
    AssemblyTrait,
    PilotLink,
    PilotedTag,
    TransformTrait,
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

export interface PostStepRigPoseOptions {
    readonly world: World;
    readonly rapierWorld: RAPIER.World | null;
    readonly actorHandle: EcctrlHandle | null;
    readonly cam: EcctrlCameraControlsHandle | null;
    readonly camera: THREE.Camera;
    readonly delta: number;
    readonly paused?: boolean;
    readonly footEyeOffsetY?: number;
    readonly vehicleEyeOffsetY?: number;
    readonly smoothedCamUp: THREE.Vector3;
    readonly cockpitState: { veh: Entity | null; prevAzimuth: number };
    readonly actorEnt?: Entity | null;
}

const _camTarget = new THREE.Vector3();
const _seatWorld = new THREE.Vector3();
const _liveVehPos = new THREE.Vector3();
const _liveActorPos = new THREE.Vector3();
const _tmpQuat = new THREE.Quaternion();
const _vehFwd = new THREE.Vector3();
const _fpsEye = new THREE.Vector3();
const _fpsDir = new THREE.Vector3();
const EMPTY_KEYS: KolmoDriverKeys = Object.freeze({});
const DEFAULT_FPS_EYE_OFFSET_Y = bodyEyeOffsetY(BODY_SI);

function wrapDeltaAngle(rad: number): number {
    let d = rad;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return d;
}

type CameraControlsExt = EcctrlCameraControlsHandle & {
    azimuthAngle?: number;
    polarAngle?: number;
    currentAction?: number;
    rotate?: (azimuthAngle: number, polarAngle: number, enableTransition: boolean) => unknown;
    rotateTo?: (azimuthAngle: number, polarAngle: number, enableTransition: boolean) => unknown;
    update?: (deltaTime: number) => unknown;
};

/**
 * First-person camera is pinned 1:1 to the eye: exact eye position, exact
 * mouse orientation, no orbit offset, no damped up-vector, no easing. The
 * camera-controls instance stays on only as the mouse-delta accumulator (its
 * spherical angles are the input state); the orbit pose it writes is discarded
 * and the default camera is hard-attached instead.
 */
function hardAttachFpsCamera(
    cam: CameraControlsExt,
    camera: THREE.Camera,
    eye: THREE.Vector3,
    up: THREE.Vector3 | null,
): void {
    cam.update?.(0);
    _fpsDir.set(0, 0, -1).applyQuaternion(camera.quaternion);
    if (up && up.lengthSq() > 0.5) camera.up.copy(up);
    else camera.up.set(0, 1, 0);
    camera.position.copy(eye);
    camera.lookAt(eye.x + _fpsDir.x, eye.y + _fpsDir.y, eye.z + _fpsDir.z);
}

/**
 * Post-physics-step pose & camera synchronizer: reads live Rapier translation/rotation after
 * `<PhysicsWorld>`'s `<TimeStepper>` so cockpit, vehicle chase, and foot camera targets match
 * rendered `<RigidBody>` matrices on the exact same frame (`0.000 m` cockpit lag).
 */
export function syncPostStepRigPose({
    world,
    rapierWorld,
    actorHandle,
    cam,
    camera,
    delta,
    paused = false,
    footEyeOffsetY = DEFAULT_FPS_EYE_OFFSET_Y,
    vehicleEyeOffsetY = 0.85,
    smoothedCamUp,
    cockpitState,
    actorEnt: explicitActorEnt,
}: PostStepRigPoseOptions): void {
    const actorEnt = explicitActorEnt ?? world.queryFirst(ActorTrait) ?? null;

    if (paused) {
        if (!cam || !actorEnt || !actorEnt.isAlive()) return;
        const veh = actorEnt.targetFor(PilotLink);
        const vData = veh && veh.isAlive() ? veh.get(VehicleTrait) : undefined;
        const src = vData?.handle ?? actorHandle;
        if (!src) return;
        const off = vData?.handle ? vehicleEyeOffsetY : footEyeOffsetY;
        const up = src.upAxis;
        if (up.lengthSq() > 0.5) {
            _camTarget.copy(src.currPos).addScaledVector(up, off);
            damp3(smoothedCamUp, up, 0.1, delta);
            smoothedCamUp.normalize();
            camera.up.copy(smoothedCamUp);
            cam.setUp(smoothedCamUp);
        } else {
            _camTarget.set(src.currPos.x, src.currPos.y + off, src.currPos.z);
        }
        cam.moveTo(_camTarget.x, _camTarget.y, _camTarget.z, true);
        return;
    }

    const activeVehEnt = actorEnt && actorEnt.isAlive() ? actorEnt.targetFor(PilotLink) ?? null : null;
    const perspective =
        (actorEnt && actorEnt.isAlive() ? actorEnt.get(ActorSessionTrait)?.perspective : undefined) ??
        world.get(WorldSessionTrait)?.perspective ??
        "fps";
    const isFps = perspective === "fps";
    const xfStore = getStore(world, TransformTrait);

    if (activeVehEnt && activeVehEnt.isAlive()) {
        const vData = activeVehEnt.get(VehicleTrait);
        if (vData?.handle) {
            const rawVehBody = vData.handle.body;
            let vehSpeed = 0;
            if (rapierWorld && rawVehBody && isLiveRapierBody(rapierWorld, rawVehBody)) {
                const lt = rawVehBody.translation();
                const lr = rawVehBody.rotation();
                const lv = rawVehBody.linvel();
                vehSpeed = Math.hypot(lv.x, lv.y, lv.z);
                _liveVehPos.set(lt.x, lt.y, lt.z);
                _tmpQuat.set(lr.x, lr.y, lr.z, lr.w);
                vData.handle.currPos.copy(_liveVehPos);
                vData.handle.currQuat.copy(_tmpQuat);
                vData.handle.bodyYAxis.set(0, 1, 0).applyQuaternion(_tmpQuat);
                vData.handle.bodyZAxis.set(0, 0, 1).applyQuaternion(_tmpQuat);
                const { entityId: vehId } = unpackEntity(activeVehEnt);
                xfStore.x[vehId] = lt.x;
                xfStore.y[vehId] = lt.y;
                xfStore.z[vehId] = lt.z;
                xfStore.qx[vehId] = lr.x;
                xfStore.qy[vehId] = lr.y;
                xfStore.qz[vehId] = lr.z;
                xfStore.qw[vehId] = lr.w;
            } else {
                _liveVehPos.copy(vData.handle.currPos);
                _tmpQuat.copy(vData.handle.currQuat);
                vehSpeed = vData.handle.currLinVel.length();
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

            if (cam) {
                const camExt = cam as CameraControlsExt;
                const up = vData.handle.upAxis;
                const hasUp = up.lengthSq() > 0.5;
                if (hasUp && !isFps) {
                    damp3(smoothedCamUp, up, 0.1, delta);
                    smoothedCamUp.normalize();
                    camera.up.copy(smoothedCamUp);
                    cam.setUp(smoothedCamUp);
                }
                if (isFps) {
                    _vehFwd.set(0, 0, 1).applyQuaternion(_tmpQuat);
                    if (hasUp) _vehFwd.projectOnPlane(up);
                    else _vehFwd.y = 0;
                    const vehAzimuth =
                        _vehFwd.lengthSq() > 1e-6
                            ? Math.atan2(-_vehFwd.x, -_vehFwd.z)
                            : cockpitState.prevAzimuth;
                    if (cockpitState.veh !== activeVehEnt) {
                        cockpitState.veh = activeVehEnt;
                        cockpitState.prevAzimuth = vehAzimuth;
                        if (typeof camExt.rotateTo === "function") {
                            camExt.rotateTo(vehAzimuth, Math.PI * 0.52, false);
                        }
                    } else {
                        const dAz = wrapDeltaAngle(vehAzimuth - cockpitState.prevAzimuth);
                        cockpitState.prevAzimuth = vehAzimuth;
                        if (Math.abs(dAz) > 1e-7) {
                            if (typeof camExt.rotate === "function") {
                                camExt.rotate(dAz, 0, false);
                            } else if (typeof camExt.azimuthAngle === "number") {
                                camExt.azimuthAngle += dAz;
                            }
                        }
                    }
                    if (hasUp) _fpsEye.copy(_seatWorld).addScaledVector(up, 0.58);
                    else _fpsEye.set(_seatWorld.x, _seatWorld.y + 0.58, _seatWorld.z);
                    hardAttachFpsCamera(camExt, camera, _fpsEye, hasUp ? up : null);
                } else {
                    cockpitState.veh = null;
                    _camTarget.copy(_liveVehPos).addScaledVector(vData.handle.bodyYAxis, vehicleEyeOffsetY);
                    cam.moveTo(_camTarget.x, _camTarget.y, _camTarget.z, true);
                    if (
                        (camExt.currentAction ?? 0) === 0 &&
                        (typeof document === "undefined" || !document.pointerLockElement) &&
                        vehSpeed > 1.5 &&
                        typeof camExt.azimuthAngle === "number" &&
                        typeof camExt.rotate === "function"
                    ) {
                        _vehFwd.copy(vData.handle.bodyZAxis);
                        if (hasUp) _vehFwd.projectOnPlane(up);
                        else _vehFwd.y = 0;
                        if (_vehFwd.lengthSq() > 1e-6) {
                            const chaseAzimuth = Math.atan2(-_vehFwd.x, -_vehFwd.z);
                            const signedAngle = wrapDeltaAngle(chaseAzimuth - camExt.azimuthAngle);
                            camExt.rotate(delta * 1.6 * signedAngle, 0, false);
                        }
                    }
                }
            }
            return;
        }
    }

    cockpitState.veh = null;
    if (!actorHandle) return;

    const liveBody = rapierWorld && isLiveRapierBody(rapierWorld, actorHandle.body) ? actorHandle.body : null;
    if (liveBody && liveBody.isEnabled()) {
        const lt = liveBody.translation();
        const lr = liveBody.rotation();
        _liveActorPos.set(lt.x, lt.y, lt.z);
        _tmpQuat.set(lr.x, lr.y, lr.z, lr.w);
        actorHandle.currPos.copy(_liveActorPos);
        actorHandle.currQuat.copy(_tmpQuat);
        if (actorEnt && actorEnt.isAlive()) {
            const { entityId } = unpackEntity(actorEnt);
            xfStore.x[entityId] = lt.x;
            xfStore.y[entityId] = lt.y;
            xfStore.z[entityId] = lt.z;
            xfStore.qx[entityId] = lr.x;
            xfStore.qy[entityId] = lr.y;
            xfStore.qz[entityId] = lr.z;
            xfStore.qw[entityId] = lr.w;
        }
    } else {
        _liveActorPos.copy(actorHandle.currPos);
    }

    if (!cam) return;
    const camExt = cam as CameraControlsExt;
    const up = actorHandle.upAxis;
    const hasUp = up.lengthSq() > 0.5;
    if (hasUp && !isFps) {
        damp3(smoothedCamUp, up, 0.1, delta);
        smoothedCamUp.normalize();
        camera.up.copy(smoothedCamUp);
        cam.setUp(smoothedCamUp);
    }

    if (actorHandle.isOnPlatform && actorHandle.turnOnYQuat) {
        const q = actorHandle.turnOnYQuat;
        const dotUp = hasUp ? q.x * up.x + q.y * up.y + q.z * up.z : q.y;
        const dYaw = wrapDeltaAngle(2 * Math.atan2(dotUp, q.w));
        if (Math.abs(dYaw) > 1e-7) {
            if (typeof camExt.rotate === "function") {
                camExt.rotate(dYaw, 0, false);
            } else if (typeof camExt.azimuthAngle === "number") {
                camExt.azimuthAngle += dYaw;
            }
        }
    }

    if (isFps) {
        if (hasUp) _fpsEye.copy(_liveActorPos).addScaledVector(up, footEyeOffsetY);
        else _fpsEye.set(_liveActorPos.x, _liveActorPos.y + footEyeOffsetY, _liveActorPos.z);
        hardAttachFpsCamera(camExt, camera, _fpsEye, hasUp ? up : null);
    } else {
        if (hasUp) _camTarget.copy(_liveActorPos).addScaledVector(up, footEyeOffsetY);
        else _camTarget.set(_liveActorPos.x, _liveActorPos.y + footEyeOffsetY, _liveActorPos.z);
        cam.moveTo(_camTarget.x, _camTarget.y, _camTarget.z, true);
    }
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
    const cockpitStateRef = useRef<{ veh: Entity | null; prevAzimuth: number }>({
        veh: null,
        prevAzimuth: 0,
    });
    const footInputScratch = useRef<MovementInput>(createEmptyFootCmd());
    const vehInputScratch = useRef<VehicleInput>(createEmptyVehicleCmd(false));
    const footJoyScratch = useRef({ x: 0, y: 0 });
    const vehJoyLScratch = useRef({ x: 0, y: 0 });
    const vehJoyRScratch = useRef({ x: 0, y: 0 });
    const smoothedCamUp = useRef(new THREE.Vector3(0, 1, 0));

    useFrame((state, rawDelta) => {
        const delta = Math.min(Math.max(rawDelta, 0), 0.1);
        if (paused) {
            if (camCtrlRef?.current) {
                syncPostStepRigPose({
                    world,
                    rapierWorld,
                    actorHandle: ecctrlRef.current,
                    cam: camCtrlRef.current,
                    camera: state.camera,
                    delta,
                    paused: true,
                    footEyeOffsetY,
                    vehicleEyeOffsetY,
                    smoothedCamUp: smoothedCamUp.current,
                    cockpitState: cockpitStateRef.current,
                    actorEnt: actorEntRef.current,
                });
            }
            return;
        }

        const actorEnt = actorEntRef.current;
        const actorHandle = ecctrlRef.current;
        const xfStore = getStore(world, TransformTrait);
        const velStore = getStore(world, VelocityTrait);

        let actorPos: { x: number; y: number; z: number } | null = null;
        if (actorEnt && actorEnt.isAlive() && actorHandle) {
            const liveActorBody = isLiveRapierBody(rapierWorld, actorHandle.body) ? actorHandle.body : null;
            if (liveActorBody && liveActorBody.isEnabled()) {
                if (actorHandle.currPos.lengthSq() === 0) {
                    const rt = liveActorBody.translation();
                    const rr = liveActorBody.rotation();
                    actorHandle.currPos.set(rt.x, rt.y, rt.z);
                    actorHandle.currQuat.set(rr.x, rr.y, rr.z, rr.w);
                }
                const v = liveActorBody.linvel();
                const px = actorHandle.currPos.x;
                const py = actorHandle.currPos.y;
                const pz = actorHandle.currPos.z;
                const qx = actorHandle.currQuat.x;
                const qy = actorHandle.currQuat.y;
                const qz = actorHandle.currQuat.z;
                const qw = actorHandle.currQuat.w;
                actorPos = _liveActorPos.set(px, py, pz);
                const { entityId } = unpackEntity(actorEnt);
                xfStore.x[entityId] = px;
                xfStore.y[entityId] = py;
                xfStore.z[entityId] = pz;
                xfStore.qx[entityId] = qx;
                xfStore.qy[entityId] = qy;
                xfStore.qz[entityId] = qz;
                xfStore.qw[entityId] = qw;
                velStore.vx[entityId] = v.x;
                velStore.vy[entityId] = v.y;
                velStore.vz[entityId] = v.z;
                velStore.speedKmh[entityId] = Math.hypot(v.x, v.y, v.z) * 3.6;
            }
        }

        let pilotedVehEnt =
            actorEnt && actorEnt.isAlive() ? actorEnt.targetFor(PilotLink) ?? null : null;

        let nearestVehEnt = null as Entity | null;
        let nearestVehId = "";
        let nearestVehLabel = "";
        let bestDistSq = Infinity;
        let autoBoardCandidate = null as Entity | null;

        world.query(vehicleSimQuery).updateEach(
            ([v, xf, vel, tel], ent) => {
                const handle = v.handle;
                const rawBody = handle?.body ?? null;
                if (!handle || !rawBody || !isLiveRapierBody(rapierWorld, rawBody)) return;

                let px: number;
                let py: number;
                let pz: number;
                let qx: number;
                let qy: number;
                let qz: number;
                let qw: number;
                if (handle.currQuat.lengthSq() > 0.5) {
                    if (handle.currPos.lengthSq() === 0) {
                        const rt = rawBody.translation();
                        if (rt.x !== 0 || rt.y !== 0 || rt.z !== 0) {
                            const rr = rawBody.rotation();
                            handle.currPos.set(rt.x, rt.y, rt.z);
                            handle.currQuat.set(rr.x, rr.y, rr.z, rr.w);
                        }
                    }
                    px = handle.currPos.x;
                    py = handle.currPos.y;
                    pz = handle.currPos.z;
                    qx = handle.currQuat.x;
                    qy = handle.currQuat.y;
                    qz = handle.currQuat.z;
                    qw = handle.currQuat.w;
                } else {
                    const rt = rawBody.translation();
                    const rr = rawBody.rotation();
                    handle.currPos.set(rt.x, rt.y, rt.z);
                    handle.currQuat.set(rr.x, rr.y, rr.z, rr.w);
                    px = rt.x;
                    py = rt.y;
                    pz = rt.z;
                    qx = rr.x;
                    qy = rr.y;
                    qz = rr.z;
                    qw = rr.w;
                }
                const lv = rawBody.linvel();

                xf.x = px;
                xf.y = py;
                xf.z = pz;
                xf.qx = qx;
                xf.qy = qy;
                xf.qz = qz;
                xf.qw = qw;
                vel.vx = lv.x;
                vel.vy = lv.y;
                vel.vz = lv.z;
                vel.speedKmh = Math.hypot(lv.x, lv.y, lv.z) * 3.6;
                tel.rpm = handle.engineRPM;
                tel.gear = handle.gearIndex;
                const inp = handle.input;
                tel.throttle = v.isFlight
                    ? (inp?.throttleUp ? 1 : 0) - (inp?.throttleDown ? 1 : 0)
                    : inp?.joystickL && (inp.joystickL.x !== 0 || inp.joystickL.y !== 0)
                      ? Math.max(-1, Math.min(1, inp.joystickL.y))
                      : (inp?.forward ? 1 : 0) - (inp?.backward ? 1 : 0);

                let maxSlip = 0;
                for (const wRef of handle.wheelsInfo.values()) {
                    const s = wRef.current?.slipStrength ?? 0;
                    if (s > maxSlip) maxSlip = s;
                }
                tel.slip = maxSlip;

                if (!pilotedVehEnt && !autoBoardCandidate && v.defaultPiloted && !v.autoBoarded && !ent.has(PilotedTag)) {
                    autoBoardCandidate = ent;
                }

                if (!pilotedVehEnt && actorPos && !ent.has(PilotedTag)) {
                    const dx = px - actorPos.x;
                    const dy = py - actorPos.y;
                    const dz = pz - actorPos.z;
                    const dSq = dx * dx + dy * dy + dz * dz;
                    const maxR = v.enterRadius;
                    if (dSq <= maxR * maxR && dSq < bestDistSq) {
                        bestDistSq = dSq;
                        nearestVehEnt = ent;
                        nearestVehId = v.id;
                        nearestVehLabel = v.label || v.id;
                    }
                }
            },
            { changeDetection: "never" },
        );

        let nearestAsmEnt = null as Entity | null;
        let bestAsmDistSq = 3.2 * 3.2;

        world.query(assemblySimQuery).updateEach(
            ([a, xf, vel], ent) => {
                if (!a || !a.handle) return;
                if (!a.fixed) {
                    const body = a.handle.getBody(a.rootBodyName || "body");
                    if (body && isLiveRapierBody(rapierWorld, body)) {
                        const t = body.translation();
                        const r = body.rotation();
                        const lv = body.linvel();
                        xf.x = t.x;
                        xf.y = t.y;
                        xf.z = t.z;
                        xf.qx = r.x;
                        xf.qy = r.y;
                        xf.qz = r.z;
                        xf.qw = r.w;
                        vel.vx = lv.x;
                        vel.vy = lv.y;
                        vel.vz = lv.z;
                        vel.speedKmh = Math.hypot(lv.x, lv.y, lv.z) * 3.6;
                    }
                }
                if (!pilotedVehEnt && actorPos && a.handle.jointNames.length > 0) {
                    const dx = xf.x - actorPos.x;
                    const dy = xf.y - actorPos.y;
                    const dz = xf.z - actorPos.z;
                    const dSq = dx * dx + dy * dy + dz * dz;
                    if (dSq <= bestAsmDistSq) {
                        bestAsmDistSq = dSq;
                        nearestAsmEnt = ent;
                    }
                }
            },
            { changeDetection: "never" },
        );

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
                    cockpitStateRef.current.veh = null;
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
                cockpitStateRef.current.veh = null;
            } else if (nearestVehEnt) {
                if (actions.boardVehicle(rapierWorld, actorEnt, nearestVehEnt)) {
                    activeVehEnt = nearestVehEnt;
                    cockpitStateRef.current.veh = null;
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
                    const hasWheels = vData.handle.wheelsInfo.size > 0;
                    const isWheeledBooster = hasWheels && vData.handle.propellersInfo.size > 0;
                    cmd.forward = Boolean(keys.forward || btns.forward || joyY > 0.08);
                    cmd.backward = Boolean(keys.backward || btns.backward || joyY < -0.08);
                    cmd.steerLeft = Boolean(keys.leftward);
                    cmd.steerRight = Boolean(keys.rightward);
                    cmd.brake = Boolean(keys.brake || keys.jump || btns.brake);
                    cmd.throttle = isWheeledBooster
                        ? boostHeld
                            ? 1
                            : 0
                        : !hasWheels && Math.abs(joyY) > 0.02
                          ? joyY
                          : undefined;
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
            }
            if (camCtrlRef?.current) {
                syncPostStepRigPose({
                    world,
                    rapierWorld,
                    actorHandle,
                    cam: camCtrlRef.current,
                    camera: state.camera,
                    delta,
                    paused: false,
                    footEyeOffsetY,
                    vehicleEyeOffsetY,
                    smoothedCamUp: smoothedCamUp.current,
                    cockpitState: cockpitStateRef.current,
                    actorEnt,
                });
            }
            return;
        }

        cockpitStateRef.current.veh = null;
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

            if (camCtrlRef?.current) {
                syncPostStepRigPose({
                    world,
                    rapierWorld,
                    actorHandle,
                    cam: camCtrlRef.current,
                    camera: state.camera,
                    delta,
                    paused: false,
                    footEyeOffsetY,
                    vehicleEyeOffsetY,
                    smoothedCamUp: smoothedCamUp.current,
                    cockpitState: cockpitStateRef.current,
                    actorEnt,
                });
            }
        }
    });

    return actorEntRef;
}
