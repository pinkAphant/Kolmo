import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Physics, useRapier } from "@react-three/rapier";
import { TimeControl } from "@pinkaphant/ecctrl/time";
import type { EcctrlVehicleHandle } from "@pinkaphant/ecctrl/vehicle";
import { WorldProvider } from "koota/react";
import type { World } from "koota";
import { lazy, Suspense, useContext, useEffect, useMemo, useRef, type ReactNode } from "react";
import * as THREE from "three";
import { kolmoWorld } from "./ecs/headless.ts";
import {
    PlayContext,
    bindKeys,
    consumeLook,
    createKolmoRuntimeOverlayStore,
    readKeys,
    type PlayContextValue,
} from "./playContext.ts";
import { TouchControls } from "./TouchControls.tsx";
import type { KolmoDriverKeys } from "./ecs/traits.ts";
import type { EcctrlHandle } from "@pinkaphant/ecctrl";
import type { EcctrlCameraControlsHandle } from "@pinkaphant/ecctrl/camera";
import type { BodySocketId } from "./people/bodySi.ts";
import { flushDirtyVehicleDamage } from "./Vehicle.tsx";
import { useWorld } from "koota/react";
import { possessionManaged, possessionPhase } from "./ecs/possessionGate.ts";
import { ActorSessionTrait, ActorTrait, PilotedTag, VehicleTrait } from "./ecs/traits.ts";
import { BODY_SI } from "./people/bodySi.ts";

export interface GameProps {
    readonly world?: World;
    readonly children?: ReactNode;
    readonly overlay?: ReactNode;
    readonly disabledKeys?: Partial<Record<keyof KolmoDriverKeys, boolean>>;
}

function usePlayFromContext(): PlayContextValue {
    const play = useContext(PlayContext);
    if (!play) throw new Error("usePlay requires a <PlayContext.Provider value={play}> above the scene. Import PlayContext from @pinkaphant/kolmo.");
    return play;
}

// Loaded on demand: the camera chunk imports drei names that Node cannot resolve.
const EcctrlCameraControls = lazy(async () => ({
    default: (await import("@pinkaphant/ecctrl/camera")).EcctrlCameraControls,
}));
/** `camera-controls` ACTION.NONE: no pointer is dragging the camera. */
const CAMERA_IDLE = 0;

const _cameraTarget = new THREE.Vector3();
const _cameraUp = new THREE.Vector3(0, 1, 0);
const _wheelNormal = new THREE.Vector3();
const _camDir = new THREE.Vector3();
const _camWant = new THREE.Vector3();
const _camCross = new THREE.Vector3();
const _faceForward = new THREE.Vector3();
const _faceQuat = new THREE.Quaternion();

function wheeledUp(vehicle: EcctrlVehicleHandle): void {
    _wheelNormal.set(0, 0, 0);
    let contacts = 0;
    vehicle.wheelsInfo.forEach((wheel) => {
        if (!wheel.current.rayHit) return;
        _wheelNormal.add(wheel.current.rayHitNormal);
        contacts += 1;
    });
    _cameraUp.copy(vehicle.upAxis);
    if (contacts === 0 || _wheelNormal.lengthSq() < 1e-8) return;
    _wheelNormal.normalize();
    _cameraUp.multiplyScalar(0.2).addScaledVector(_wheelNormal, 0.8).normalize();
}

function personBody(anchor: THREE.Object3D | null): THREE.Object3D | null {
    let node = anchor;
    while (node) {
        if (node.name === "KolmoPersonBody") return node;
        const parent = node.parent;
        if (parent) {
            for (let i = 0; i < parent.children.length; i++) {
                const child = parent.children[i]!;
                if (child.name === "KolmoPersonBody") return child;
            }
        }
        node = parent;
    }
    return null;
}

function viewIsFps(world: World): boolean {
    for (const ent of world.query(ActorTrait)) {
        const perspective = ent.get(ActorSessionTrait)?.perspective;
        if (perspective) return perspective === "fps";
    }
    return true;
}

function pilotedVehicle(world: World): EcctrlVehicleHandle | null {
    const phase = possessionPhase();
    if (possessionManaged() && phase !== "seated" && phase !== "driving" && phase !== "exiting") return null;
    for (const ent of world.query(VehicleTrait)) {
        if (!ent.has(PilotedTag)) continue;
        const handle = ent.get(VehicleTrait)?.handle;
        if (handle?.body) return handle;
    }
    return null;
}

function LiveCamera({ handRef, recoil }: { handRef: React.RefObject<THREE.Group | null>; recoil: React.RefObject<number> }): React.JSX.Element {
    const play = usePlayFromContext();
    const koota = useWorld();
    const { camera, gl, scene } = useThree();
    const { world } = useRapier();
    useEffect(() => {
        const el = gl.domElement;
        const lock = (event: PointerEvent): void => {
            if (event.button !== 0 || document.pointerLockElement === el) return;
            void el.requestPointerLock();
        };
        const look = (event: MouseEvent): void => {
            if (document.pointerLockElement !== el) return;
            play.camRef.current?.rotate(-event.movementX * 0.0022, -event.movementY * 0.0016, false);
        };
        el.addEventListener("pointerdown", lock);
        document.addEventListener("mousemove", look);
        return () => {
            el.removeEventListener("pointerdown", lock);
            document.removeEventListener("mousemove", look);
            if (document.pointerLockElement === el) document.exitPointerLock();
        };
    }, [gl, play]);
    const hand = useMemo(() => {
        const group = new THREE.Group();
        group.name = "Socket_Hand_R";
        group.position.set(0.16, -0.22, -0.45);
        group.rotation.y = Math.PI;
        return group;
    }, []);
    useFrame((_, dt) => {
        play.rapierWorldRef.current = world;
        // The default camera is not in the scene, so its children would never draw.
        if (!camera.parent) scene.add(camera);
        if (hand.parent !== camera) {
            handRef.current = hand;
            camera.add(hand);
        }
        const controls = play.camRef.current;
        const vehicle = pilotedVehicle(koota);
        const actor = play.actorRef.current;
        const fps = viewIsFps(koota);
        if (vehicle) {
            _cameraTarget.copy(vehicle.currPos).addScaledVector(vehicle.bodyYAxis, fps ? 0.72 : 0.5);
            if (fps) _cameraUp.copy(vehicle.upAxis);
            else wheeledUp(vehicle);
        } else if (actor) {
            const nose = fps ? play.fpsPivotRef.current : null;
            if (nose) {
                nose.getWorldPosition(_cameraTarget);
                nose.getWorldQuaternion(_faceQuat);
                _faceForward.set(0, 0, 1).applyQuaternion(_faceQuat);
                _cameraTarget.addScaledVector(_faceForward, BODY_SI.firstPersonDistance + BODY_SI.firstPersonLensClearance);
            } else {
                const eye = fps ? play.footEyeOffsetYRef.current : 0.5;
                _cameraTarget.copy(actor.currPos).addScaledVector(actor.bodyYAxis, eye);
            }
            _cameraUp.set(0, 1, 0);
        }
        if (controls && (vehicle || actor)) {
            const step = Math.min(dt, 0.1);
            controls.smoothTime = fps ? 0 : 0.16;
            controls.minDistance = fps ? BODY_SI.firstPersonDistance : 1.5;
            controls.maxDistance = fps ? BODY_SI.firstPersonDistance : 12;
            controls.colliderMeshes = vehicle ? play.cameraColliderMeshes : [];
            if (fps) controls.dollyTo(BODY_SI.firstPersonDistance, false);
            else if (controls.distance < 1.5) controls.dollyTo(1.5, false);
            const body = personBody(play.fpsPivotRef.current) ?? scene.getObjectByName("KolmoPersonBody");
            const person = body?.parent ?? scene.getObjectByName("KolmogorovPerson");
            // A seated driver is not posed in the car, so hide the body until they step out.
            const showBody = !fps && !vehicle && controls.distance >= 1;
            if (body) body.visible = showBody;
            if (person) person.visible = showBody;
            controls.moveTo(_cameraTarget.x, _cameraTarget.y, _cameraTarget.z, !fps);
            if (fps) {
                camera.up.copy(_cameraUp);
            } else {
                camera.up.lerp(_cameraUp, 1 - Math.exp(-step / 0.15)).normalize();
            }
            controls.setUp(camera.up);
            if (!fps && vehicle && controls.currentAction === CAMERA_IDLE) {
                camera.getWorldDirection(_camDir).projectOnPlane(_cameraUp).normalize();
                _camWant.copy(vehicle.bodyZAxis).projectOnPlane(_cameraUp).normalize();
                _camCross.crossVectors(_camDir, _camWant);
                const dot = THREE.MathUtils.clamp(_camDir.dot(_camWant), -1, 1);
                const angle = Math.atan2(_camCross.dot(_cameraUp), dot);
                controls.rotate(angle * (1 - Math.exp(-5 * step)), 0, true);
            }
        }
        const [lookX, lookY] = consumeLook();
        if (controls && (lookX !== 0 || lookY !== 0)) controls.rotate(-lookX * 0.0022, -lookY * 0.0016, !fps);
        const kick = recoil.current ?? 0;
        if (kick > 0) recoil.current = Math.max(0, kick - dt * 0.55);
        hand.visible = fps && !vehicle;
        hand.position.z = -0.45 - (recoil.current ?? 0);
    }, -1);
    return (
        <Suspense fallback={null}>
        <EcctrlCameraControls
            ref={play.camRef}
            makeDefault
            smoothTime={0.16}
            minPolarAngle={0.1}
            maxPolarAngle={Math.PI - 0.1}
            minDistance={1.5}
            maxDistance={12}
            colliderMeshes={play.cameraColliderMeshes}
        />
        </Suspense>
    );
}

function DamageFlush(): null {
    const world = useWorld();
    useFrame(() => {
        flushDirtyVehicleDamage(world);
    });
    return null;
}

/**
 * One canvas, one Koota world, one paused Rapier world stepped by ecctrl `TimeControl`.
 * Keyboard state comes from `bindKeys` / `readKeys`.
 */
export function Game({ world = kolmoWorld, children, overlay, disabledKeys }: GameProps): React.JSX.Element {
    const runtimeStore = useMemo(() => createKolmoRuntimeOverlayStore(), []);
    const actorRef = useRef<EcctrlHandle | null>(null);
    const camRef = useRef<EcctrlCameraControlsHandle | null>(null);
    const rapierWorldRef = useRef<import("@dimforge/rapier3d-compat").World | null>(null);
    const footEyeOffsetYRef = useRef(1.6);
    const fpsPivotRef = useRef<THREE.Object3D | null>(null);
    const afterCameraRef = useRef(new Set<(camera: THREE.Camera) => void>());
    const waterRef = useRef<PlayContextValue["waterRef"]["current"]>(null);
    const cameraColliderMeshes = useMemo<THREE.Object3D[]>(() => [], []);
    const handRef = useRef<THREE.Group | null>(null);
    const recoil = useRef(0);
    useEffect(() => bindKeys(), []);
    const play = useMemo<PlayContextValue>(() => ({
        getKeys: () => readKeys(),
        actorRef,
        camRef,
        rapierWorldRef,
        footEyeOffsetYRef,
        fpsPivotRef,
        postStepCameraRig: false,
        afterCameraRef,
        waterRef,
        cameraColliderMeshes,
        registerCameraCollider: (obj) => {
            if (!obj) return;
            cameraColliderMeshes.push(obj);
            return () => {
                const index = cameraColliderMeshes.indexOf(obj);
                if (index >= 0) cameraColliderMeshes.splice(index, 1);
            };
        },
        runtimeStore,
        setActorOverrideBundle: (bundle) => runtimeStore.getState().setActorOverrideBundle(bundle),
        setBundleOverride: (id, bundle) => runtimeStore.getState().setBundleOverride(id, bundle),
        setToolgunStudioProps: (props) => runtimeStore.getState().setToolgunStudioProps(props),
        getViewModelSocket: (id: BodySocketId) => (id === "Socket_Hand_R" ? handRef.current : null),
        triggerWeaponRecoil: () => {
            recoil.current = 0.07;
        },
    }), [cameraColliderMeshes, runtimeStore]);

    return (
        <WorldProvider world={world}>
            <PlayContext.Provider value={play}>
                <div style={{ position: "relative", width: "100%", height: "100%" }}>
                    <Canvas camera={{ position: [8, 6, 12], fov: 55 }} style={{ width: "100%", height: "100%" }}>
                        <Physics paused timeStep="vary">
                            <TimeControl />
                            <LiveCamera handRef={handRef} recoil={recoil} />
                            <DamageFlush />
                            {children}
                            <TouchControls disabledKeys={disabledKeys} />
                        </Physics>
                    </Canvas>
                    {overlay}
                </div>
            </PlayContext.Provider>
        </WorldProvider>
    );
}
