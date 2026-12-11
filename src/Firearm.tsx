import React, { useCallback, useEffect, useRef } from "react";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import { useRapier } from "@react-three/rapier";
import type RAPIER from "@dimforge/rapier3d-compat";
import { isLiveRapierBody } from "@khr3/core";
import { useButtonStore } from "@pinkaphant/ecctrl/input";
import { ActorTrait, PilotLink, VehicleTrait, usePilotSession, useWorld } from "./ecs/index.ts";
import { strikeBreakableJunk } from "./BreakableJunk.tsx";
import { typingTarget, usePlay } from "./playContext.ts";

/** Hitscan reach of the driver's sidearm, metres. */
export const SIDEARM_RANGE_M = 72;
/** Seconds between shots. A pistol, not a hose. */
export const SIDEARM_COOLDOWN_S = 0.28;

const MISS_TRACER_M = 16;
const TRACER_LIFE_S = 0.045;
const SHOT_KICK = 16;

const _offset = new THREE.Vector3();
const _origin = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _muzzle = new THREE.Vector3();
const _hit = new THREE.Vector3();
const _gunOffset = new THREE.Vector3(0.28, -0.26, -0.5);

let _shotRay: RAPIER.Ray | null = null;

export function sidearmShotReady(nowS: number, lastShotS: number, cooldownS = SIDEARM_COOLDOWN_S): boolean {
    return nowS - lastShotS >= cooldownS;
}

function aimRay(
    rapier: typeof RAPIER,
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
): RAPIER.Ray {
    if (!_shotRay) {
        _shotRay = new rapier.Ray({ x: ox, y: oy, z: oz }, { x: dx, y: dy, z: dz });
        return _shotRay;
    }
    _shotRay.origin.x = ox;
    _shotRay.origin.y = oy;
    _shotRay.origin.z = oz;
    _shotRay.dir.x = dx;
    _shotRay.dir.y = dy;
    _shotRay.dir.z = dz;
    return _shotRay;
}

function poseGun(camera: THREE.Camera, gun: THREE.Object3D, kickZ: number): void {
    _offset.copy(_gunOffset);
    _offset.z += kickZ;
    _offset.applyQuaternion(camera.quaternion);
    gun.position.copy(camera.position).add(_offset);
    gun.quaternion.copy(camera.quaternion);
    gun.scale.setScalar(1);
    gun.updateMatrixWorld(true);
}

export interface FirearmProps {
    readonly enabled?: boolean;
    /** Also equip the sidearm in first-person foot mode. */
    readonly onFoot?: boolean;
}

/**
 * Driver's sidearm. Lives on the camera while seated. Left click / the FIRE
 * button casts one Rapier ray and fractures `<BreakableJunk>`. It does not
 * write vehicle damage — a pistol is not a crash.
 */
export function Firearm({ enabled = true, onFoot = false }: FirearmProps): React.JSX.Element {
    const world = useWorld();
    const play = usePlay();
    const session = usePilotSession();
    const { world: physics, rapier } = useRapier();
    const camera = useThree((s) => s.camera);
    const gl = useThree((s) => s.gl);
    const gunRef = useRef<THREE.Group>(null);
    const tracerRef = useRef<THREE.Mesh>(null);
    const flashRef = useRef<THREE.Mesh>(null);
    const equipped = enabled && (session.mode !== "foot" || (onFoot && session.perspective === "fps"));
    const equippedRef = useRef(equipped);
    equippedRef.current = equipped;
    const lastShotS = useRef(Number.NEGATIVE_INFINITY);
    const tracerUntilS = useRef(0);
    const kick = useRef({ z: 0, vel: 0 });

    const showTracer = useCallback((from: THREE.Vector3, to: THREE.Vector3) => {
        const tracer = tracerRef.current;
        const flash = flashRef.current;
        if (!tracer) return;
        const dist = Math.max(0.2, from.distanceTo(to));
        tracer.position.copy(from).lerp(to, 0.5);
        tracer.lookAt(to);
        tracer.scale.set(1, 1, dist);
        tracer.visible = true;
        if (flash) flash.visible = true;
        tracerUntilS.current = performance.now() / 1000 + TRACER_LIFE_S;
    }, []);

    useEffect(() => {
        const callbacks = play.afterCameraRef.current;
        const pose = (currentCamera: THREE.Camera): void => {
            const gun = gunRef.current;
            if (gun?.visible) poseGun(currentCamera, gun, kick.current.z);
        };
        callbacks.add(pose);
        return () => {
            callbacks.delete(pose);
        };
    }, [play.afterCameraRef]);

    const fire = useCallback(() => {
        if (!equippedRef.current) return;
        const nowS = performance.now() / 1000;
        if (!sidearmShotReady(nowS, lastShotS.current)) return;
        const gun = gunRef.current;
        if (!gun) return;
        lastShotS.current = nowS;
        kick.current.vel += 7.5;

        camera.getWorldPosition(_origin);
        camera.getWorldDirection(_dir);
        if (_dir.lengthSq() < 1e-8) _dir.set(0, 0, -1);
        else _dir.normalize();

        poseGun(camera, gun, kick.current.z);
        _muzzle.set(0, 0.028, -0.2).applyMatrix4(gun.matrixWorld);

        const shooterBody = (() => {
            const actor = world.queryFirst(ActorTrait);
            const veh = actor && actor.isAlive() ? actor.targetFor(PilotLink) : undefined;
            const body = veh?.isAlive() ? veh.get(VehicleTrait)?.handle?.body : actor?.get(ActorTrait)?.handle?.body;
            return body && isLiveRapierBody(physics, body) ? body : null;
        })();


        const ray = aimRay(rapier, _origin.x, _origin.y, _origin.z, _dir.x, _dir.y, _dir.z);
        const hit = physics.castRay(
            ray,
            SIDEARM_RANGE_M,
            true,
            rapier.QueryFilterFlags.EXCLUDE_SENSORS,
            undefined,
            undefined,
            shooterBody ?? undefined,
        );

        if (!hit) {
            _hit.copy(_muzzle).addScaledVector(_dir, MISS_TRACER_M);
            showTracer(_muzzle, _hit);
            return;
        }

        const body = hit.collider.parent();
        if (body && isLiveRapierBody(physics, body)) {
            const impulse: [number, number, number] = [_dir.x * SHOT_KICK, _dir.y * SHOT_KICK, _dir.z * SHOT_KICK];
            const broke = strikeBreakableJunk(body.handle, impulse);
            if (!broke && body.bodyType() === rapier.RigidBodyType.Dynamic) {
                body.applyImpulse({ x: impulse[0], y: impulse[1], z: impulse[2] }, true);
            }
        }

        const toi = Math.min(hit.timeOfImpact, 40);
        _hit.copy(_origin).addScaledVector(_dir, toi);
        showTracer(_muzzle, _hit);
    }, [camera, physics, rapier, showTracer, world]);

    useEffect(() => {
        if (!equipped) return;
        const onPointerDown = (e: PointerEvent): void => {
            if (e.button !== 0 || e.pointerType === "touch" || typingTarget()) return;
            const lock = document.pointerLockElement;
            if (!lock || !(lock === gl.domElement || lock.contains(gl.domElement))) return;
            fire();
        };
        let prevFire = Boolean(useButtonStore.getState().buttons.fire);
        const unsub = useButtonStore.subscribe((st) => {
            const next = Boolean(st.buttons.fire);
            if (next && !prevFire) fire();
            prevFire = next;
        });
        document.addEventListener("pointerdown", onPointerDown);
        return () => {
            unsub();
            document.removeEventListener("pointerdown", onPointerDown);
        };
    }, [fire, gl, equipped]);

    useFrame((_, rawDt) => {
        const gun = gunRef.current;
        const tracer = tracerRef.current;
        const flash = flashRef.current;
        if (!gun) return;
        const dt = Math.min(Math.max(rawDt, 0), 0.05);
        const k = kick.current;
        if (dt > 0) {
            k.vel = (k.vel - dt * 280 * k.z) / (1 + dt * 22);
            k.z += dt * k.vel;
            if (Math.abs(k.z) < 1e-4 && Math.abs(k.vel) < 1e-3) {
                k.z = 0;
                k.vel = 0;
            }
        }
        gun.visible = equipped;
        if (tracer?.visible && performance.now() / 1000 >= tracerUntilS.current) {
            tracer.visible = false;
            if (flash) flash.visible = false;
        }
    });

    return (
        <group>
            <group ref={gunRef} visible={false}>
                {/* Slide + barrel: ~24 cm service pistol, muzzle at local z ≈ -0.20 */}
                <mesh position={[0, 0.02, -0.06]}>
                    <boxGeometry args={[0.036, 0.045, 0.19]} />
                    <meshStandardMaterial color="#1c2430" roughness={0.42} metalness={0.55} flatShading />
                </mesh>
                <mesh position={[0, 0.028, -0.17]}>
                    <boxGeometry args={[0.018, 0.018, 0.05]} />
                    <meshStandardMaterial color="#2c3848" roughness={0.35} metalness={0.7} flatShading />
                </mesh>
                <mesh position={[0, -0.014, -0.02]}>
                    <boxGeometry args={[0.032, 0.04, 0.12]} />
                    <meshStandardMaterial color="#243044" roughness={0.5} metalness={0.4} flatShading />
                </mesh>
                <mesh position={[0, 0.048, -0.14]}>
                    <boxGeometry args={[0.008, 0.014, 0.016]} />
                    <meshStandardMaterial color="#d6b25e" roughness={0.4} metalness={0.6} flatShading />
                </mesh>
                {/* Grip + trigger guard */}
                <mesh position={[0, -0.075, 0.035]} rotation={[0.28, 0, 0]}>
                    <boxGeometry args={[0.03, 0.095, 0.044]} />
                    <meshStandardMaterial color="#2c2320" roughness={0.8} metalness={0.08} flatShading />
                </mesh>
                <mesh position={[0, -0.045, -0.045]}>
                    <boxGeometry args={[0.026, 0.012, 0.055]} />
                    <meshStandardMaterial color="#243044" roughness={0.5} metalness={0.4} flatShading />
                </mesh>
                {/* Gloved firing hand wrapped on the grip */}
                <mesh position={[0.004, -0.088, 0.04]} rotation={[0.28, 0, 0]}>
                    <boxGeometry args={[0.078, 0.1, 0.115]} />
                    <meshStandardMaterial color="#232a34" roughness={0.85} metalness={0.05} flatShading />
                </mesh>
                <mesh position={[-0.036, -0.052, -0.03]} rotation={[0.5, 0, 0.35]}>
                    <boxGeometry args={[0.03, 0.045, 0.07]} />
                    <meshStandardMaterial color="#232a34" roughness={0.85} metalness={0.05} flatShading />
                </mesh>
                {/* Forearm reaching down-right out of the view edge */}
                <mesh position={[0.05, -0.21, 0.31]} rotation={[0.62, -0.1, -0.18]}>
                    <boxGeometry args={[0.09, 0.1, 0.38]} />
                    <meshStandardMaterial color="#33404d" roughness={0.9} metalness={0.02} flatShading />
                </mesh>
                <mesh ref={flashRef} position={[0, 0.028, -0.2]} visible={false}>
                    <boxGeometry args={[0.024, 0.024, 0.05]} />
                    <meshBasicMaterial color="#fff1c9" toneMapped={false} />
                </mesh>
            </group>
            <mesh ref={tracerRef} visible={false} frustumCulled={false}>
                <boxGeometry args={[0.012, 0.012, 1]} />
                <meshBasicMaterial color="#f3d48a" toneMapped={false} />
            </mesh>
        </group>
    );
}
