import { useKhrGlb } from "./runtime/useKhrGlb.ts";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import { useRapier } from "@react-three/rapier";
import type RAPIER from "@dimforge/rapier3d-compat";
import { disposeKhrBundle } from "./cad/khr/index.ts";
import { isLiveRapierBody } from "./ecs/liveBody.ts";
import { type KolmoAssetBundle } from "./cad/bundle.ts";
import { readKolmoBundle, registerVehicleExtensions } from "./cad/vehicleGlb.ts";
import { useButtonStore } from "@pinkaphant/ecctrl/input";
import { useTrait } from "koota/react";
import { compileArmoryWeaponBundle } from "./firearms/index.ts";
import { ActorTrait, PilotLink, VehicleTrait, usePilotSession, useWorld } from "./ecs/index.ts";
import { strikePiece } from "./pieceHits.ts";
import { strikeBreakableJunk } from "./BreakableJunk.tsx";
import {
    HandheldSlotTrait,
    KolmoAssetBoundary,
    typingTarget,
    useClonedKhrBundle,
    usePlay,
    useStrictModeDispose,
} from "./playContext.ts";

/** Hitscan reach of the driver's sidearm, metres. */
export const SIDEARM_RANGE_M = 72;
/** Seconds between shots. A pistol, not a hose. */
export const SIDEARM_COOLDOWN_S = 0.28;

const MISS_TRACER_M = 16;
const TRACER_LIFE_S = 0.045;
const SHOT_KICK = 16;

const _origin = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _muzzle = new THREE.Vector3();
const _hit = new THREE.Vector3();
const _gripInvQuat = new THREE.Quaternion();
const _gripNegPos = new THREE.Vector3();
const _slideAxis = new THREE.Vector3();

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

export interface FirearmProps {
    readonly enabled?: boolean;
    readonly initialArchetype?: import("./firearms/index.ts").ArmorySupportedArchetypeId;
    /** Enable the handheld overlay in first-person foot mode. */
    readonly onFoot?: boolean;
    /** Optional custom KHR weapon bundle (defaults to `compileArmoryWeaponBundle("pistol")`). */
    readonly bundle?: KolmoAssetBundle;
    /** Optional `.glb` URL for a custom KHR sidearm bundle. */
    readonly src?: string;
}

interface DrivenSlideJoint {
    readonly object: THREE.Object3D;
    readonly axis: THREE.Vector3;
    readonly basePos: THREE.Vector3;
    readonly fireTarget: number;
    current: number;
    target: number;
}

function MountedFirearm({
    enabled = true,
    onFoot = true,
    bundle,
}: Omit<FirearmProps, "src" | "bundle"> & { readonly bundle: KolmoAssetBundle }): React.JSX.Element {
    const world = useWorld();
    const play = usePlay();
    const session = usePilotSession();
    const { world: physics, rapier } = useRapier();
    const camera = useThree((s) => s.camera);
    const gl = useThree((s) => s.gl);

    const gripHolder = useMemo(() => {
        const g = new THREE.Group();
        g.name = "Kolmo_Firearm_GripHolder";
        return g;
    }, []);
    const muzzleLight = useMemo(() => new THREE.PointLight(0xffdf9e, 0, 4.5, 2), []);
    useStrictModeDispose(muzzleLight, (light) => light.dispose());
    const fxResources = useMemo(
        () => ({
            flashGeo: new THREE.OctahedronGeometry(0.028, 0),
            flashMat: new THREE.MeshBasicMaterial({ color: "#fff1c9", toneMapped: false }),
            tracerGeo: new THREE.BoxGeometry(0.012, 0.012, 1),
            tracerMat: new THREE.MeshBasicMaterial({ color: "#f3d48a", toneMapped: false }),
        }),
        [],
    );
    useStrictModeDispose(fxResources, (fx) => {
        fx.flashGeo.dispose();
        fx.flashMat.dispose();
        fx.tracerGeo.dispose();
        fx.tracerMat.dispose();
    });
    const tracerRef = useRef<THREE.Mesh>(null);
    const flashRef = useRef<THREE.Mesh>(null);

    const handheldSlot = useTrait(world, HandheldSlotTrait);
    const footSlotAllowsFirearm = handheldSlot ? handheldSlot.active === "firearm" : true;
    const equipped =
        enabled &&
        session.perspective === "fps" &&
        session.mode === "foot" && onFoot && footSlotAllowsFirearm;
    const equippedRef = useRef(equipped);
    equippedRef.current = equipped;

    const lastShotS = useRef(Number.NEGATIVE_INFINITY);
    const tracerUntilS = useRef(0);
    const slideRecoverUntilS = useRef(0);

    const drivenSlides = useMemo<DrivenSlideJoint[]>(() => {
        const out: DrivenSlideJoint[] = [];
        for (let i = 0; i < bundle.bodies.length; i++) {
            const b = bundle.bodies[i]!;
            if (!b.joint || b.joint.kind !== "prismatic") continue;
            const limits = b.joint.limits;
            const fireTarget = limits ? (Math.abs(limits[0]) >= Math.abs(limits[1]) ? limits[0] : limits[1]) : -0.045;
            out.push({
                object: b.object,
                axis: new THREE.Vector3(b.joint.axis[0], b.joint.axis[1], b.joint.axis[2]).normalize(),
                basePos: b.object.position.clone(),
                fireTarget,
                current: 0,
                target: 0,
            });
        }
        return out;
    }, [bundle]);

    const muzzleLocal = useMemo<readonly [number, number, number]>(() => {
        const pose = bundle.socketPoses.Socket_Muzzle ?? bundle.socketPoses.muzzle;
        if (pose) return pose.position;
        const pos = bundle.sockets.Socket_Muzzle ?? bundle.sockets.muzzle;
        if (pos) return pos;
        return [0, 0.022, 0.148];
    }, [bundle]);

    useLayoutEffect(() => {
        const gripPose = bundle.socketPoses.Socket_Hand_R ?? bundle.socketPoses.grip_primary;
        bundle.scene.position.set(0, 0, 0);
        bundle.scene.quaternion.set(0, 0, 0, 1);
        if (gripPose) {
            _gripInvQuat
                .set(
                    gripPose.quaternion[0],
                    gripPose.quaternion[1],
                    gripPose.quaternion[2],
                    gripPose.quaternion[3],
                )
                .invert();
            _gripNegPos
                .set(gripPose.position[0], gripPose.position[1], gripPose.position[2])
                .negate()
                .applyQuaternion(_gripInvQuat);
            bundle.scene.position.copy(_gripNegPos);
            bundle.scene.quaternion.copy(_gripInvQuat);
        }
        muzzleLight.position.set(muzzleLocal[0], muzzleLocal[1], muzzleLocal[2]);
        bundle.scene.add(muzzleLight);
        gripHolder.add(bundle.scene);
        return () => {
            bundle.scene.remove(muzzleLight);
            gripHolder.remove(bundle.scene);
        };
    }, [bundle, gripHolder, muzzleLight, muzzleLocal]);

    const activeSocket = play.getViewModelSocket("Socket_Hand_R");

    useLayoutEffect(() => {
        if (!activeSocket) return;
        activeSocket.add(gripHolder);
        return () => {
            activeSocket.remove(gripHolder);
        };
    }, [activeSocket, gripHolder]);

    const showTracer = useCallback((from: THREE.Vector3, to: THREE.Vector3) => {
        const tracer = tracerRef.current;
        const flash = flashRef.current;
        if (!tracer) return;
        const dist = Math.max(0.2, from.distanceTo(to));
        tracer.position.copy(from).lerp(to, 0.5);
        tracer.lookAt(to);
        tracer.scale.set(1, 1, dist);
        tracer.visible = true;
        if (flash) {
            flash.position.copy(from);
            flash.quaternion.copy(camera.quaternion);
            flash.visible = true;
        }
        muzzleLight.intensity = 14;
        tracerUntilS.current = performance.now() / 1000 + TRACER_LIFE_S;
    }, [camera, muzzleLight]);

    const fire = useCallback(() => {
        if (!equippedRef.current) return;
        if (
            typeof document !== "undefined" &&
            (document.documentElement.dataset.kolmoMenuOpen === "true" ||
                document.documentElement.dataset.kolmoStudioOpen === "true")
        ) {
            return;
        }
        const nowS = performance.now() / 1000;
        if (!sidearmShotReady(nowS, lastShotS.current)) return;
        lastShotS.current = nowS;
        slideRecoverUntilS.current = nowS + 0.08;
        play.triggerWeaponRecoil();
        for (let i = 0; i < drivenSlides.length; i++) {
            drivenSlides[i]!.target = drivenSlides[i]!.fireTarget;
        }

        camera.getWorldPosition(_origin);
        camera.getWorldDirection(_dir);
        if (_dir.lengthSq() < 1e-8) _dir.set(0, 0, -1);
        else _dir.normalize();

        bundle.scene.updateMatrixWorld(true);
        _muzzle.set(muzzleLocal[0], muzzleLocal[1], muzzleLocal[2]).applyMatrix4(bundle.scene.matrixWorld);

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
            const broke = strikePiece(hit.collider) || strikeBreakableJunk(body.handle, impulse);
            if (!broke && body.bodyType() === rapier.RigidBodyType.Dynamic) {
                body.applyImpulse({ x: impulse[0], y: impulse[1], z: impulse[2] }, true);
            }
        }

        const toi = hit.timeOfImpact;
        _hit.copy(_origin).addScaledVector(_dir, toi);
        showTracer(_muzzle, _hit);
    }, [bundle, camera, drivenSlides, muzzleLocal, physics, play, rapier, showTracer, world]);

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
        const dt = Math.min(Math.max(rawDt, 0), 0.05);
        const nowS = performance.now() / 1000;
        gripHolder.visible = equipped;

        if (nowS >= slideRecoverUntilS.current) {
            for (let i = 0; i < drivenSlides.length; i++) {
                drivenSlides[i]!.target = 0;
            }
        }
        const lerpAlpha = 1 - Math.exp(-dt * 36);
        for (let i = 0; i < drivenSlides.length; i++) {
            const dj = drivenSlides[i]!;
            dj.current += (dj.target - dj.current) * lerpAlpha;
            if (Math.abs(dj.current - dj.target) < 1e-5) dj.current = dj.target;
            _slideAxis.copy(dj.axis).multiplyScalar(dj.current);
            dj.object.position.copy(dj.basePos).add(_slideAxis);
        }

        const tracer = tracerRef.current;
        const flash = flashRef.current;
        if (tracer?.visible && nowS >= tracerUntilS.current) {
            tracer.visible = false;
            if (flash) flash.visible = false;
            muzzleLight.intensity = 0;
        }
    });

    return (
        <group>
            <mesh
                ref={flashRef}
                geometry={fxResources.flashGeo}
                material={fxResources.flashMat}
                dispose={null}
                visible={false}
                frustumCulled={false}
            />
            <mesh
                ref={tracerRef}
                geometry={fxResources.tracerGeo}
                material={fxResources.tracerMat}
                dispose={null}
                visible={false}
                frustumCulled={false}
            />
        </group>
    );
}

function ClonedFirearm(props: Omit<FirearmProps, "src" | "bundle"> & { readonly raw: KolmoAssetBundle }): React.JSX.Element {
    const { raw, ...rest } = props;
    const bundle = useClonedKhrBundle(raw);
    return <MountedFirearm {...rest} bundle={bundle} />;
}

function LoadedFirearm({ src, ...rest }: Omit<FirearmProps, "bundle"> & { readonly src: string }): React.JSX.Element {
    const asset = useKhrGlb(src, { extendLoader: registerVehicleExtensions });
    const bundle = useMemo(() => readKolmoBundle(asset), [asset]);
    return <MountedFirearm {...rest} bundle={bundle} />;
}

function DefaultFirearm(props: Omit<FirearmProps, "src" | "bundle">): React.JSX.Element {
    const world = useWorld();
    const slot = useTrait(world, HandheldSlotTrait);
    const id = slot?.armory ?? props.initialArchetype ?? "pistol";
    const defaultRaw = useMemo(() => compileArmoryWeaponBundle(id), [id]);
    useStrictModeDispose(defaultRaw, b => disposeKhrBundle(b, { disposeTemplate: true }));
    return <ClonedFirearm {...props} raw={defaultRaw} />;
}

/**
 * Articulated `src/firearms/` CAD sidearm mounted on `Socket_Hand_R`.
 * Left click (pointer-locked) or mobile `FIRE` casts a camera ray and draws from `Socket_Muzzle`,
 * cycles prismatic `Slide` blowback, and fractures `<BreakableJunk>`.
 */
export function Firearm(props: FirearmProps): React.JSX.Element {
    usePlay();
    if (props.bundle) {
        const { bundle, src: _src, ...rest } = props;
        return <ClonedFirearm {...rest} raw={bundle} />;
    }
    if (props.src) {
        const { src, bundle: _bundle, ...rest } = props;
        return (
            <KolmoAssetBoundary>
                <LoadedFirearm {...rest} src={src} />
            </KolmoAssetBoundary>
        );
    }
    const { src: _src, bundle: _bundle, ...rest } = props;
    return <DefaultFirearm {...rest} />;
}
