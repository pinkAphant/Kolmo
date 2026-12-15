import React, { forwardRef, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as THREE from "three";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Bvh, Html } from "@react-three/drei";
import CameraControlsImpl from "camera-controls";
import { Physics, useRapier } from "@react-three/rapier";
import { disposeKhrBundle, loadKhrGlb, resolvePhysicsStep, type JointRuntime, type KhrAssetBundle } from "@khr3/core";
import { JointRegistryContext, assignRef } from "@khr3/core/react";
import { BODY_SI, BODY_SOCKET_IDS, bodyEyeOffsetY, type BodySocketId } from "./people/bodySi.ts";
import type { EcctrlHandle } from "@pinkaphant/ecctrl";
import type { EcctrlCameraControlsHandle } from "@pinkaphant/ecctrl/camera";
import type { World } from "koota";
import type { VehicleCameraState } from "./ecs/usePilotDriver.ts";
import {
    ActorTrait,
    WorldProvider,
    kolmoWorld,
    syncPostStepRigPose,
    syncPostStepWorldKinematics,
    usePilotSession,
    useWorld,
    type KolmoDriverKeys,
    type KolmoPerspectiveMode,
} from "./ecs/index.ts";
import { isDecalSurfaceEligible } from "./decals.ts";
import { bakeGateAssetGlb } from "./gate.ts";
import { ECCTRL_EXCLUDE_RAY_USERDATA } from "./shatter.ts";
import { loadVaultGlbBundle } from "./vault/index.ts";
import {
    KolmoWebMcpRegistrar,
    takePreloadedVaultBundle,
    useKolmoMcpStore,
    type McpSpawnedGeneCar,
    type McpSpawnedVaultAsset,
} from "./mcp/index.ts";
import { RoomCrew } from "./RoomCrew.tsx";
import type { WorldEdits } from "./worldEdits.ts";
import { KolmoRoomClient, syncWorldEdits, type C12RoomPiece } from "./net/index.ts";
import { C12SinglePiece } from "./Settlement.tsx";
import { TouchControls } from "./TouchControls.tsx";
import { Vehicle, flushDirtyVehicleDamage } from "./Vehicle.tsx";
import { Prop } from "./Prop.tsx";
import {
    PlayContext,
    SKY_ORDER,
    SKY_PALETTE,
    bindKeys,
    createKolmoRuntimeOverlayStore,
    readKeys,
    syncSkyTrait,
    typingTarget,
    usePlay,
    usePlayRuntimeSelector,
    useStrictModeDispose,
    type ActiveWaterState,
    type KolmoSky,
    type PlayContextValue,
} from "./playContext.ts";

let _starfieldGeo: THREE.BufferGeometry | null = null;

function getStarfieldGeometry(): THREE.BufferGeometry {
    if (_starfieldGeo) return _starfieldGeo;
    const count = 900;
    const pos = new Float32Array(count * 3);
    let state = 0x9e3779b9;
    const nextU01 = (): number => {
        state = (Math.imul(state ^ (state >>> 15), 0x85ebca6b) + 0x16a88000) >>> 0;
        return state / 0xffffffff;
    };
    for (let i = 0; i < count; i++) {
        const u = nextU01() * 2 - 1;
        const theta = nextU01() * Math.PI * 2;
        const s = Math.sqrt(Math.max(0, 1 - u * u));
        const r = 1200 + nextU01() * 1400;
        pos[i * 3] = r * s * Math.cos(theta);
        pos[i * 3 + 1] = r * u;
        pos[i * 3 + 2] = r * s * Math.sin(theta);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    _starfieldGeo = geo;
    return geo;
}

function SpaceStarfield(): React.JSX.Element {
    const geometry = useMemo(() => getStarfieldGeometry(), []);
    return (
        <points geometry={geometry} dispose={null} frustumCulled={false}>
            <pointsMaterial color="#e2e8f0" size={3.2} sizeAttenuation={false} depthWrite={false} />
        </points>
    );
}

function RapierWorldBridge(): null {
    const play = usePlay();
    const { world: rapierWorld } = useRapier();
    play.rapierWorldRef.current = rapierWorld;
    useEffect(() => {
        play.rapierWorldRef.current = rapierWorld;
        return () => {
            if (play.rapierWorldRef.current === rapierWorld) {
                play.rapierWorldRef.current = null;
            }
        };
    }, [play, rapierWorld]);
    return null;
}

const LazyToolgunStudio = React.lazy(async () => import("./ToolgunStudio.tsx"));

const CAMERA_CONTROLS_THREE_SUBSET = {
    Box3: THREE.Box3,
    MathUtils: { clamp: THREE.MathUtils.clamp },
    Matrix4: THREE.Matrix4,
    Quaternion: THREE.Quaternion,
    Raycaster: THREE.Raycaster,
    Sphere: THREE.Sphere,
    Spherical: THREE.Spherical,
    Vector2: THREE.Vector2,
    Vector3: THREE.Vector3,
    Vector4: THREE.Vector4,
};

let _kolmoCamControlsInstalled = false;

/**
 * Direct `CameraControlsImpl` subclass matching `@pinkaphant/ecctrl/camera`'s dynamic `setUp(newUp)`
 * up-axis rotation WITHOUT `@react-three/drei`'s broken CJS `CameraControlsImpl` import under Node ESM
 * and WITHOUT drei's premature `priority = -1` pre-physics `useFrame` auto-tick!
 */
class KolmoPostStepCameraControlsImpl extends CameraControlsImpl {
    private readonly _oldUp = new THREE.Vector3(0, 1, 0);
    private readonly _newUp = new THREE.Vector3(0, 1, 0);
    private readonly _pivotXAxis = new THREE.Vector3();
    private readonly _pivotYAxis = new THREE.Vector3();
    private readonly _pivotZAxis = new THREE.Vector3();
    private readonly _rotZ = new THREE.Quaternion();
    private readonly _rotX = new THREE.Quaternion();

    setUp(newUp: THREE.Vector3): void {
        this._newUp.copy(newUp).normalize();
        if (this._newUp.angleTo(this._oldUp) > 0) {
            this._pivotYAxis.copy(this._oldUp);
            this._pivotXAxis.crossVectors(this._newUp, this._oldUp);
            if (this._pivotXAxis.lengthSq() < 1e-10) {
                if (Math.abs(this._oldUp.x) < 0.9) this._pivotXAxis.set(1, 0, 0);
                else this._pivotXAxis.set(0, 0, 1);
                this._pivotXAxis.cross(this._oldUp);
            }
            this._pivotXAxis.normalize();
            this._pivotZAxis.crossVectors(this._pivotXAxis, this._pivotYAxis).normalize();
            const upRightPivotAngle = Math.PI / 2 - this._newUp.angleTo(this._pivotXAxis);
            const frontRightPivotAngle = Math.PI / 2 - this._newUp.angleTo(this._pivotZAxis);
            this._rotZ.setFromAxisAngle(this._pivotZAxis, upRightPivotAngle);
            this._rotX.setFromAxisAngle(this._pivotXAxis, frontRightPivotAngle);
            const selfAny = this as unknown as {
                _yAxisUpSpaceInverse: THREE.Quaternion;
                _yAxisUpSpace: THREE.Quaternion;
            };
            selfAny._yAxisUpSpaceInverse.premultiply(this._rotZ).premultiply(this._rotX);
            selfAny._yAxisUpSpace.copy(selfAny._yAxisUpSpaceInverse).invert();
            this._oldUp.copy(this._newUp);
        }
    }

    // Advance both ends of the orbit without cancelling the player's pending mouse drag.
    followVehicleYaw(delta: number): void {
        this._spherical.theta += delta;
        this._sphericalEnd.theta += delta;
        this._needsUpdate = true;
    }

    stepPostPhysics(delta: number): boolean {
        return super.update(delta);
    }
}

interface KolmoCameraControlsProps {
    readonly makeDefault?: boolean;
    readonly colliderMeshes?: THREE.Object3D[];
    readonly minDistance?: number;
    readonly maxDistance?: number;
    readonly minPolarAngle?: number;
    readonly maxPolarAngle?: number;
    readonly smoothTime?: number;
    readonly draggingSmoothTime?: number;
}

const KolmoPostStepCameraControls = forwardRef<EcctrlCameraControlsHandle, KolmoCameraControlsProps>(
    function KolmoPostStepCameraControls({ makeDefault = false, ...restProps }, forwardedRef) {
        if (!_kolmoCamControlsInstalled) {
            KolmoPostStepCameraControlsImpl.install({ THREE: CAMERA_CONTROLS_THREE_SUBSET as unknown as typeof THREE });
            _kolmoCamControlsInstalled = true;
        }
        const defaultCamera = useThree((s) => s.camera) as THREE.PerspectiveCamera | THREE.OrthographicCamera;
        const gl = useThree((s) => s.gl);
        const events = useThree((s) => s.events);
        const set = useThree((s) => s.set);
        const get = useThree((s) => s.get);
        const domElement = (events.connected as HTMLElement | null) || gl.domElement;

        const controls = useMemo(() => new KolmoPostStepCameraControlsImpl(defaultCamera), [defaultCamera]);
        useStrictModeDispose(controls, (c) => c.dispose());

        useEffect(() => {
            if (domElement && typeof domElement.addEventListener === "function") {
                controls.connect(domElement);
                return () => controls.disconnect();
            }
            return undefined;
        }, [controls, domElement]);

        useEffect(() => {
            if (!makeDefault) return undefined;
            const old = get().controls;
            set({ controls: controls as unknown as THREE.EventDispatcher });
            return () => set({ controls: old });
        }, [makeDefault, controls, get, set]);

        const handlePrimitiveRef = useCallback(
            (inst: KolmoPostStepCameraControlsImpl | null) =>
                assignRef(forwardedRef, inst as unknown as EcctrlCameraControlsHandle | null),
            [forwardedRef],
        );

        return <primitive ref={handlePrimitiveRef} object={controls} dispose={null} {...restProps} />;
    },
);

const readTimeVal = (v: number | React.RefObject<number> | undefined, fallback: number): number =>
    v === undefined ? fallback : typeof v === "number" ? v : (v.current ?? fallback);

/**
 * Publishes `rapierWorld.timestep` at `priority = -3` before `usePilotDriver` (`-2`) and
 * stock `Ecctrl` / `EcctrlVehicle` / `ShapeCastWheel` / `useBuoyancy` (`0`).
 */
function KolmoTimestepPresync({
    paused = false,
    timeScale,
    maxDelta = 1 / 30,
}: {
    readonly paused?: boolean;
    readonly timeScale?: number | React.RefObject<number>;
    readonly maxDelta?: number | React.RefObject<number>;
}): null {
    const { world } = useRapier();
    useFrame((_, delta) => {
        world.timestep = resolvePhysicsStep(
            paused,
            delta,
            readTimeVal(timeScale, 1),
            readTimeVal(maxDelta, 1 / 30),
        );
    }, -3);
    return null;
}

/**
 * Standard R3F `priority = 1` post-physics stage:
 * - Runs strictly AFTER every `priority = 0` controller (including dynamically spawned `<Vehicle>`,
 *   `<Actor>`, `<Prop>`, `useBuoyancy`, and `@react-three/uikit` nodes) using R3F's public `useFrame`
 *   priority sorting.
 * - Steps Rapier (`step(dt)`), syncs post-step Koota kinematics + `0.000 m` camera/viewmodel pose,
 *   and invokes `state.gl.render(state.scene, state.camera)` on the exact stepped pose.
 */
function KolmoPostPhysicsStage({
    onPostStep,
    onRender,
}: {
    readonly onPostStep: (state: import("@react-three/fiber").RootState, stepDelta: number, rawDelta: number) => void;
    readonly onRender?: (state: import("@react-three/fiber").RootState) => void;
}): null {
    const { world, step } = useRapier();
    useFrame((state, rawDelta) => {
        const dt = world.timestep;
        if (dt > 0) {
            step(dt);
        }
        onPostStep(state, dt, rawDelta);
        if (onRender) {
            onRender(state);
        } else if (typeof state.gl?.render === "function") {
            state.gl.render(state.scene, state.camera);
        }
    }, 1);
    return null;
}

const VIEWMODEL_SOCKET_OFFSETS: Record<BodySocketId, [number, number, number]> = {
    Socket_Hand_R: [0.22, -0.18, -0.44],
    Socket_Hand_L: [-0.22, -0.18, -0.44],
    Socket_Head: [0, 0, -0.1],
    Socket_Back: [0, -0.25, 0.25],
};

function createViewModelSocketGroups(): Record<BodySocketId, THREE.Group> {
    const groups = {} as Record<BodySocketId, THREE.Group>;
    for (const id of BODY_SOCKET_IDS) {
        const g = new THREE.Group();
        g.name = id;
        const off = VIEWMODEL_SOCKET_OFFSETS[id];
        g.position.set(off[0], off[1], off[2]);
        if (id === "Socket_Hand_R" || id === "Socket_Hand_L") {
            g.rotation.set(0, Math.PI, 0);
        }
        groups[id] = g;
    }
    return groups;
}

function applyPerspectiveDolly(cam: EcctrlCameraControlsHandle | null, perspective: KolmoPerspectiveMode): void {
    if (!cam || typeof cam.dollyTo !== "function") return;
    cam.dollyTo(perspective === "fps" ? BODY_SI.firstPersonDistance : 6.2, false);
}

interface PerspectiveRigProps {
    readonly camRef: React.RefObject<EcctrlCameraControlsHandle | null>;
    readonly socketGroups: Record<BodySocketId, THREE.Group>;
    readonly recoilRef: React.RefObject<{ z: number; pitch: number; velZ: number; velPitch: number }>;
    readonly afterCameraRef: React.MutableRefObject<Set<(camera: THREE.Camera) => void>>;
    readonly cameraRig: boolean;
    readonly paused?: boolean;
    readonly onRender?: (state: import("@react-three/fiber").RootState) => void;
}

function PerspectiveAndViewModelRig({
    camRef,
    socketGroups,
    recoilRef,
    afterCameraRef,
    cameraRig,
    paused = false,
    onRender,
}: PerspectiveRigProps): React.JSX.Element {
    const play = usePlay();
    const world = useWorld();
    const session = usePilotSession();
    const isFps = session.perspective === "fps";
    const gl = useThree((s) => s.gl);
    const prevPerspRef = useRef<KolmoPerspectiveMode | null>(null);
    const vmGroupRef = useRef<THREE.Group | null>(null);
    const vehicleCamera = useRef<VehicleCameraState>({ vehicle: null, heading: 0, cockpit: false });
    const smoothedCamUp = useRef(new THREE.Vector3(0, 1, 0));

    const syncCameraPerspective = useCallback((handle: EcctrlCameraControlsHandle | null, perspective: KolmoPerspectiveMode) => {
        applyPerspectiveDolly(handle, perspective);
        const rawCam = handle as unknown as {
            touches?: { one: number; two: number; three: number };
        } | null;
        if (rawCam?.touches) {
            rawCam.touches.one = CameraControlsImpl.ACTION.TOUCH_ROTATE;
            rawCam.touches.two =
                perspective === "fps"
                    ? CameraControlsImpl.ACTION.NONE
                    : CameraControlsImpl.ACTION.TOUCH_DOLLY;
            rawCam.touches.three = CameraControlsImpl.ACTION.NONE;
        }
    }, []);

    const attachCamRef = useCallback(
        (handle: EcctrlCameraControlsHandle | null) => {
            camRef.current = handle;
            if (handle) {
                syncCameraPerspective(handle, session.perspective);
            }
        },
        [camRef, session.perspective, syncCameraPerspective],
    );

    useEffect(() => {
        if (prevPerspRef.current === session.perspective) return;
        prevPerspRef.current = session.perspective;
        syncCameraPerspective(camRef.current, session.perspective);
    }, [session.perspective, camRef, syncCameraPerspective]);

    useEffect(() => {
        const canvas = gl.domElement;
        const onPointerDown = (e: PointerEvent): void => {
            if (e.pointerType !== "mouse" || e.button !== 0 || typingTarget()) return;
            if (document.pointerLockElement) return;
            if (e.target !== canvas) return;
            if (typeof camRef.current?.lockPointer === "function") {
                camRef.current.lockPointer();
            } else {
                canvas.requestPointerLock?.();
            }
        };
        const onKeyDown = (e: KeyboardEvent): void => {
            if (e.code === "Escape" && document.pointerLockElement) {
                camRef.current?.unlockPointer?.();
                document.exitPointerLock?.();
            }
        };
        canvas.addEventListener("pointerdown", onPointerDown);
        window.addEventListener("keydown", onKeyDown);
        return () => {
            canvas.removeEventListener("pointerdown", onPointerDown);
            window.removeEventListener("keydown", onKeyDown);
        };
    }, [gl, camRef]);

    const runPostStepPipeline = useCallback(
        (state: import("@react-three/fiber").RootState, _physicsDt: number, rawDt: number) => {
            const stepDelta = Math.min(Math.max(rawDt, 0), 0.1);
            syncPostStepWorldKinematics(world, play.rapierWorldRef.current, play.actorRef.current);
            flushDirtyVehicleDamage(world);
            if (cameraRig) {
                syncPostStepRigPose({
                    world,
                    rapierWorld: play.rapierWorldRef.current,
                    actorHandle: play.actorRef.current,
                    cam: camRef.current,
                    camera: state.camera,
                    delta: stepDelta,
                    paused,
                    footEyeOffsetY: play.footEyeOffsetYRef.current,
                    smoothedCamUp: smoothedCamUp.current,
                    vehicleCamera: vehicleCamera.current,
                    skipKinematicsSync: true,
                });

                const dt = Math.min(Math.max(rawDt, 0), 0.05);
                const rec = recoilRef.current;
                if (rec && dt > 0) {
                    const k = 260;
                    const c = 26;
                    rec.velZ = (rec.velZ - dt * k * rec.z) / (1 + dt * c);
                    rec.z += dt * rec.velZ;
                    rec.velPitch = (rec.velPitch - dt * k * rec.pitch) / (1 + dt * c);
                    rec.pitch += dt * rec.velPitch;
                    if (Math.abs(rec.z) < 1e-5 && Math.abs(rec.velZ) < 1e-4) {
                        rec.z = 0;
                        rec.velZ = 0;
                    }
                    if (Math.abs(rec.pitch) < 1e-5 && Math.abs(rec.velPitch) < 1e-4) {
                        rec.pitch = 0;
                        rec.velPitch = 0;
                    }
                    const hr = socketGroups.Socket_Hand_R;
                    const base = VIEWMODEL_SOCKET_OFFSETS.Socket_Hand_R;
                    hr.position.set(base[0], base[1], base[2] + rec.z);
                    hr.rotation.set(-rec.pitch, Math.PI, 0);
                }
                const vm = vmGroupRef.current;
                if (vm) {
                    vm.position.copy(state.camera.position);
                    vm.quaternion.copy(state.camera.quaternion);
                }
            }
            for (const update of afterCameraRef.current) update(state.camera);
        },
        [world, play, cameraRig, camRef, paused, recoilRef, socketGroups, afterCameraRef],
    );

    return (
        <>
            <KolmoPostPhysicsStage
                onPostStep={runPostStepPipeline}
                onRender={onRender}
            />
            {cameraRig ? (
                <>
                    <KolmoPostStepCameraControls
                        ref={attachCamRef}
                        makeDefault
                        colliderMeshes={play.cameraColliderMeshes}
                        minDistance={isFps ? BODY_SI.firstPersonDistance : 1.4}
                        maxDistance={isFps ? BODY_SI.firstPersonDistance : 18}
                        minPolarAngle={isFps ? 0.08 : 0.12}
                        maxPolarAngle={isFps ? Math.PI - 0.08 : Math.PI * 0.485}
                        smoothTime={isFps ? 0 : 0.08}
                        draggingSmoothTime={isFps ? 0 : 0.125}
                    />
                    <group
                        ref={vmGroupRef}
                        name="KhrBody_ViewModel"
                        visible={isFps && session.mode === "foot"}
                        userData={ECCTRL_EXCLUDE_RAY_USERDATA}
                    >
                        {BODY_SOCKET_IDS.map((id) => (
                            <primitive key={id} object={socketGroups[id]} dispose={null} />
                        ))}
                    </group>
                </>
            ) : null}
        </>
    );
}

interface DroppedAssetEntry {
    readonly key: string;
    readonly id: string;
    readonly label: string;
    readonly kind: "vehicle" | "prop";
    readonly template: KhrAssetBundle;
    readonly position: [number, number, number];
    readonly rotation: [number, number, number];
}

const _dropFwd = new THREE.Vector3();
const _dropQuat = new THREE.Quaternion();

type MobileGpuTier = "desktop" | "flagship-mobile" | "budget-mobile";

function detectMobileGpuTier(): MobileGpuTier {
    if (typeof window === "undefined") return "desktop";
    const coarse =
        (typeof navigator !== "undefined" && navigator.maxTouchPoints > 0) ||
        (typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches);
    if (!coarse) return "desktop";
    const nav = typeof navigator !== "undefined" ? (navigator as Navigator & { deviceMemory?: number }) : undefined;
    const ua = nav?.userAgent ?? "";
    const isAndroid = /Android/i.test(ua);
    const lowRam = typeof nav?.deviceMemory === "number" && nav.deviceMemory <= 4;
    const lowCores = typeof nav?.hardwareConcurrency === "number" && nav.hardwareConcurrency <= 4;
    if (lowRam || lowCores || (isAndroid && typeof nav?.deviceMemory === "number" && nav.deviceMemory <= 6)) {
        return "budget-mobile";
    }
    return "flagship-mobile";
}

function DroppedAssetLeaf({ entry }: { readonly entry: DroppedAssetEntry }): React.JSX.Element {
    useStrictModeDispose(entry.template, (b) => disposeKhrBundle(b, { disposeTemplate: true }));
    return entry.kind === "vehicle" ? (
        <Vehicle
            id={entry.id}
            label={entry.label}
            bundle={entry.template}
            position={entry.position}
            rotation={entry.rotation}
        />
    ) : (
        <Prop id={entry.id} bundle={entry.template} position={entry.position} rotation={entry.rotation} />
    );
}

function ZeroUiDropSpawner({ world }: { readonly world: World }): React.JSX.Element {
    const gl = useThree((s) => s.gl);
    const camera = useThree((s) => s.camera);
    const [dropped, setDropped] = useState<readonly DroppedAssetEntry[]>([]);
    const serialRef = useRef(0);

    useEffect(() => {
        let mounted = true;
        const spawnGlbFile = async (file: File): Promise<void> => {
            try {
                const bytes = await file.arrayBuffer();
                const loaded = await loadKhrGlb(bytes).catch(() => null);
                let bundle: KhrAssetBundle;
                if (loaded && (loaded.bodies.length > 0 || loaded.wheels.length > 0 || loaded.propellers.length > 0)) {
                    bundle = loaded;
                } else {
                    if (loaded) disposeKhrBundle(loaded, { disposeTemplate: true });
                    bundle = (await bakeGateAssetGlb(bytes, { kind: "prop" })).bundle;
                }
                if (!mounted) {
                    disposeKhrBundle(bundle, { disposeTemplate: true });
                    return;
                }
                const kind: "vehicle" | "prop" =
                    bundle.wheels.length > 0 || bundle.propellers.length > 0 ? "vehicle" : "prop";
                const actorEnt = world.queryFirst(ActorTrait);
                const actor = actorEnt?.isAlive() ? actorEnt.get(ActorTrait)?.handle : null;
                camera.getWorldDirection(_dropFwd);
                _dropFwd.y = 0;
                if (_dropFwd.lengthSq() > 1e-5) _dropFwd.normalize();
                else {
                    if (actor) _dropQuat.copy(actor.currQuat);
                    _dropFwd.set(0, 0, 1).applyQuaternion(_dropQuat);
                }
                const basePos = actor ? actor.currPos : camera.position;
                const pos: [number, number, number] = [
                    basePos.x + _dropFwd.x * (kind === "vehicle" ? 4.5 : 2.8),
                    basePos.y + 0.35,
                    basePos.z + _dropFwd.z * (kind === "vehicle" ? 4.5 : 2.8),
                ];
                const rot: [number, number, number] = [0, Math.atan2(_dropFwd.x, _dropFwd.z), 0];
                const n = ++serialRef.current;
                const cleanName = file.name.replace(/\.[^.]+$/, "");
                setDropped((prev) => [
                    ...prev,
                    { key: `drop-${n}`, id: `drop-${n}`, label: cleanName, kind, template: bundle, position: pos, rotation: rot },
                ]);
            } catch {
                // Ignore invalid GLB drops.
            }
        };

        const openPicker = (): void => {
            const input = document.createElement("input");
            input.type = "file";
            input.accept = ".glb,.gltf,model/gltf-binary";
            input.onchange = () => {
                const file = input.files?.[0];
                if (file) void spawnGlbFile(file);
            };
            input.click();
        };

        const isOverlayOpen = (): boolean =>
            typeof document !== "undefined" &&
            (document.documentElement.dataset.kolmoMenuOpen === "true" ||
                document.documentElement.dataset.kolmoStudioOpen === "true");

        const onKeyDown = (e: KeyboardEvent): void => {
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            if (isOverlayOpen()) return;
            if (e.code === "KeyO" && !e.repeat && !typingTarget()) openPicker();
        };
        const onDragOver = (e: DragEvent): void => {
            if (isOverlayOpen()) return;
            e.preventDefault();
        };
        const onDrop = (e: DragEvent): void => {
            if (isOverlayOpen()) return;
            e.preventDefault();
            const file = e.dataTransfer?.files?.[0];
            if (file && /\.(glb|gltf)$/i.test(file.name)) void spawnGlbFile(file);
        };
        const dom = gl.domElement;
        window.addEventListener("keydown", onKeyDown);
        dom.addEventListener("dragover", onDragOver);
        dom.addEventListener("drop", onDrop);
        return () => {
            mounted = false;
            window.removeEventListener("keydown", onKeyDown);
            dom.removeEventListener("dragover", onDragOver);
            dom.removeEventListener("drop", onDrop);
        };
    }, [gl, camera, world]);

    return (
        <>
            {dropped.map((d) => (
                <DroppedAssetLeaf key={d.key} entry={d} />
            ))}
        </>
    );
}

function McpSpawnedVaultEntity({ item }: { readonly item: McpSpawnedVaultAsset }): React.JSX.Element | null {
    const [bundle, setBundle] = useState<KhrAssetBundle | null>(null);
    useStrictModeDispose(bundle, (b) => disposeKhrBundle(b, { disposeTemplate: true }));

    useEffect(() => {
        if (bundle) return;
        const preloaded = takePreloadedVaultBundle(item.instanceId);
        if (preloaded) {
            setBundle(preloaded);
            return;
        }
        let cancelled = false;
        loadVaultGlbBundle(item.assetKey, {
            ...(item.baseUrl ? { baseUrl: item.baseUrl } : {}),
            kind: item.kind,
        })
            .then((res) => {
                if (cancelled) {
                    disposeKhrBundle(res.bundle, { disposeTemplate: true });
                    return;
                }
                setBundle(res.bundle);
            })
            .catch(() => undefined);
        return () => {
            cancelled = true;
        };
    }, [bundle, item.instanceId, item.assetKey, item.baseUrl, item.kind]);

    if (!bundle) return null;
    const isVeh = item.kind === "vehicle" || bundle.wheels.length > 0 || bundle.propellers.length > 0;
    return isVeh ? (
        <Vehicle id={item.instanceId} label={item.name} bundle={bundle} position={item.position} />
    ) : (
        <Prop id={item.instanceId} bundle={bundle} position={item.position} />
    );
}

function McpGeneCar({ item }: { readonly item: McpSpawnedGeneCar }): React.JSX.Element | null {
    const [bundle, setBundle] = useState<KhrAssetBundle | null>(null);
    useStrictModeDispose(bundle, (b) => disposeKhrBundle(b, { disposeTemplate: true }));

    useEffect(() => {
        let cancelled = false;
        void import("./cars/index.ts").then(({ compileKolmogorovCarBundle }) => {
            const built = compileKolmogorovCarBundle(item.gene, {
                armorScale: item.armorScale,
            });
            if (cancelled) {
                disposeKhrBundle(built, { disposeTemplate: true });
                return;
            }
            setBundle(built);
        });
        return () => {
            cancelled = true;
        };
    }, [item.gene, item.armorScale]);

    if (!bundle) return null;
    return (
        <Vehicle
            id={item.instanceId}
            label={`Gene ${item.geneHex}`}
            bundle={bundle}
            position={item.position}
        />
    );
}

export function McpSceneLayer({ forceRecord = false }: { readonly forceRecord?: boolean } = {}): React.JSX.Element {
    const world = useWorld();
    const vaultAssets = useKolmoMcpStore((s) => s.spawnedVaultAssets);
    const geneCars = useKolmoMcpStore((s) => s.spawnedGeneCars);
    const c12Modules = useKolmoMcpStore((s) => s.placedC12Modules);
    const elapsedRef = useRef(0);
    const sampleAccumRef = useRef(0);

    useFrame((_, rawDelta) => {
        const st = useKolmoMcpStore.getState();
        if (!st.replayRecording && !forceRecord) return;
        const dt = Math.min(Math.max(rawDelta, 0), 0.1);
        elapsedRef.current += dt;
        sampleAccumRef.current += dt;
        if (sampleAccumRef.current >= 1 / 30) {
            sampleAccumRef.current %= 1 / 30;
            st.replay.captureWorld(world, elapsedRef.current);
        }
    });

    return (
        <>
            {vaultAssets.map((item) => (
                <McpSpawnedVaultEntity key={item.instanceId} item={item} />
            ))}
            {geneCars.map((item) => (
                <McpGeneCar key={item.instanceId} item={item} />
            ))}
            {c12Modules.map((mod) => (
                <C12SinglePiece
                    key={JSON.stringify([mod.instanceId, mod.kind, mod.position, mod.yawStep])}
                    kind={mod.kind}
                    position={mod.position}
                    yawStep={mod.yawStep}
                />
            ))}
        </>
    );
}

function resolveActiveRoomId(explicitRoom?: string): string | null {
    if (explicitRoom && explicitRoom.trim()) return explicitRoom.trim();
    if (typeof window === "undefined") return null;
    try {
        const q = new URLSearchParams(window.location.search).get("room")?.trim();
        return q ? q : null;
    } catch {
        return null;
    }
}

function KolmoRoomSceneLayer({
    edits,
    roomId,
    roomHost,
    world,
}: {
    readonly edits?: WorldEdits;
    readonly roomId: string;
    readonly roomHost?: string;
    readonly world: World;
}): React.JSX.Element {
    const [full, setFull] = useState(false);
    const roomClient = useRef<KolmoRoomClient | null>(null);
    const [remotePieces, setRemotePieces] = useState<readonly C12RoomPiece[]>([]);
    const localPlacedIdsRef = useRef<Set<string>>(new Set());

    useEffect(() => {
        const localIds = localPlacedIdsRef.current;
        localIds.clear();
        setRemotePieces([]);
        setFull(false);
        const client = new KolmoRoomClient({
            roomId,
            mode: "coop",
            ...(roomHost ? { host: roomHost } : {}),
            world,
        });
        roomClient.current = client;
        const disconnect = edits && syncWorldEdits(client, edits);
        const unsub = client.subscribe((event, snap) => {
            if (event.type === "room:error" && event.error === "Crew full") {
                setFull(true);
                roomClient.current = null;
                disconnect?.();
                client.close();
                return;
            }
            if (event.type !== "room:snapshot" && !(event.type === "room:applied" && event.command.kind.startsWith("c12:"))) return;
            setRemotePieces(snap.c12Pieces.filter((p) => !localIds.has(p.id)));
        });
        const onLocalPlace = (ev: Event): void => {
            if (!roomClient.current) return;
            const detail = (ev as CustomEvent<C12RoomPiece>).detail;
            if (!detail || !detail.id) return;
            localIds.add(detail.id);
            client.placeC12Piece(detail);
        };
        const onLocalRemove = (ev: Event): void => {
            if (!roomClient.current) return;
            const detail = (ev as CustomEvent<{ id?: string; ids?: readonly string[] }>).detail;
            if (!detail) return;
            const ids = detail.ids ?? (detail.id ? [detail.id] : []);
            for (let i = 0; i < ids.length; i++) {
                const id = ids[i];
                if (!id) continue;
                localIds.delete(id);
                client.removeC12Piece(id);
            }
        };
        if (typeof window !== "undefined") {
            window.addEventListener("kolmo:room-c12-place", onLocalPlace);
            window.addEventListener("kolmo:room-c12-remove", onLocalRemove);
        }
        return () => {
            if (typeof window !== "undefined") {
                window.removeEventListener("kolmo:room-c12-place", onLocalPlace);
                window.removeEventListener("kolmo:room-c12-remove", onLocalRemove);
            }
            unsub();
            roomClient.current = null;
            disconnect?.();
            client.close();
            localIds.clear();
        };
    }, [roomId, roomHost, world, edits]);

    return (
        <>
            {full && <Html fullscreen><p role="alert" style={{ background: "#13232b", color: "white", marginTop: 100, padding: 16 }}>Crew full · Playing offline</p></Html>}
            {edits && !full && <RoomCrew key={roomId} client={roomClient} />}
            {remotePieces.map((mod) => (
                <C12SinglePiece
                    key={`room-${mod.id}`}
                    kind={mod.kind as Parameters<typeof C12SinglePiece>[0]["kind"]}
                    position={mod.position}
                    yawStep={mod.yawStep}
                />
            ))}
        </>
    );
}

export interface GameProps {
    readonly skybox?: KolmoSky;
    readonly world?: World;
    readonly gravity?: [number, number, number];
    readonly timeScale?: number | React.RefObject<number>;
    readonly paused?: boolean;
    /** Optional persistent PartyServer / DO SQLite room ID (also auto-enabled by `?room=<id>`). */
    readonly room?: string;
    /** Replicate removed procedural objects to the active room. */
    readonly worldEdits?: WorldEdits;
    /** Optional explicit PartyServer host for `room` co-op sync (defaults to same-origin or `VITE_KOLMO_ROOM_HOST`). */
    readonly roomHost?: string;
    /** Mount default `<EcctrlCameraControls>` + viewmodel rig (`default: true`; set `false` for custom cameras). */
    readonly cameraRig?: boolean;
    /** Enable `[O]` / drag-and-drop `.glb` auto-rig spawner (`default: true`). */
    readonly dropSpawn?: boolean;
    /** Register W3C WebMCP (`navigator.modelContext`) tools + Vite bridge sync (`default: true`). */
    readonly webMcp?: boolean;
    /** Multi-touch `@pinkaphant/ecctrl/input` mobile controls (`default: "auto"`). */
    readonly touchControls?: "auto" | boolean;
    /** Suppress specific built-in driver key actions (e.g. `{ flip: true }` so `[R]` is owned by your game). */
    readonly disabledKeys?: Partial<Record<keyof KolmoDriverKeys, boolean>>;
    /** Optional R3F `<Canvas gl={...}>` renderer config or async `WebGPURenderer` factory (`@pinkaphant/kolmo/tsl`). */
    readonly gl?: React.ComponentProps<typeof Canvas>["gl"];
    /** Optional custom post-physics render callback (e.g. `THREE.PostProcessing.render()`). */
    readonly onRender?: (state: import("@react-three/fiber").RootState) => void;
    /** Optional device-pixel-ratio range forwarded to `<Canvas dpr={...}>` (`default: [1, 2]`). */
    readonly dpr?: React.ComponentProps<typeof Canvas>["dpr"];
    readonly children?: ReactNode;
}

function ToolgunStudioHost(): React.JSX.Element | null {
    const studioProps = usePlayRuntimeSelector((state) => state.toolgunStudioProps);
    if (!studioProps) return null;
    return (
        <React.Suspense fallback={null}>
            <LazyToolgunStudio {...studioProps} />
        </React.Suspense>
    );
}

const DEFAULT_GRAVITY: [number, number, number] = Object.freeze([0, -9.81, 0]) as [number, number, number];

export function Game({
    skybox = "day",
    world = kolmoWorld,
    gravity = DEFAULT_GRAVITY,
    timeScale,
    paused,
    room,
    worldEdits,
    roomHost,
    cameraRig = true,
    dropSpawn = true,
    webMcp = true,
    touchControls = "auto",
    disabledKeys,
    gl,
    onRender,
    dpr,
    children,
}: GameProps): React.JSX.Element {
    const gpuTier = useMemo(detectMobileGpuTier, []);
    const resolvedDpr: React.ComponentProps<typeof Canvas>["dpr"] =
        dpr ?? (gpuTier === "budget-mobile" ? [1, 1.15] : gpuTier === "flagship-mobile" ? [1, 1.5] : [1, 2]);
    const shadowMapRes = gpuTier === "budget-mobile" ? 512 : gpuTier === "flagship-mobile" ? 1024 : 2048;
    const shadowMapSize = useMemo<[number, number]>(() => [shadowMapRes, shadowMapRes], [shadowMapRes]);
    const gx = gravity[0];
    const gy = gravity[1];
    const gz = gravity[2];
    const stableGravity = useMemo<[number, number, number]>(() => [gx, gy, gz], [gx, gy, gz]);

    const [activeSky, setActiveSky] = useState<KolmoSky>(skybox);
    const [menuOpen, setMenuOpen] = useState<boolean>(
        () => typeof document !== "undefined" && document.documentElement.dataset.kolmoMenuOpen === "true",
    );
    const runtimeStore = useMemo(() => createKolmoRuntimeOverlayStore(), []);
    useStrictModeDispose(runtimeStore, (s) => s.getState().disposeAll());

    const effectivePaused = Boolean(paused || menuOpen);

    useEffect(() => {
        if (typeof window === "undefined") return;
        const syncMenu = (ev: Event): void => {
            const detail = (ev as CustomEvent<{ open?: boolean }>).detail;
            const open =
                typeof detail?.open === "boolean"
                    ? detail.open
                    : document.documentElement.dataset.kolmoMenuOpen === "true";
            setMenuOpen(open);
        };
        window.addEventListener("kolmo:menu-state", syncMenu);
        return () => window.removeEventListener("kolmo:menu-state", syncMenu);
    }, []);

    const sky = SKY_PALETTE[activeSky];
    const actorRef = useRef<EcctrlHandle | null>(null);
    const camRef = useRef<EcctrlCameraControlsHandle | null>(null);
    const rapierWorldRef = useRef<import("@dimforge/rapier3d-compat").World | null>(null);
    const footEyeOffsetYRef = useRef<number>(bodyEyeOffsetY(BODY_SI));
    const waterRef = useRef<ActiveWaterState | null>(null);
    const cameraColliderMeshes = useMemo<THREE.Object3D[]>(() => [], []);
    const socketGroups = useMemo(() => createViewModelSocketGroups(), []);
    const recoilRef = useRef({ z: 0, pitch: 0, velZ: 0, velPitch: 0 });
    const afterCameraRef = useRef(new Set<(camera: THREE.Camera) => void>());

    const registerCameraCollider = useCallback(
        (obj: THREE.Object3D | null) => {
            if (
                !obj ||
                !isDecalSurfaceEligible(obj) ||
                Boolean((obj.userData as { ecctrl?: { excludeRay?: boolean } } | undefined)?.ecctrl?.excludeRay)
            ) {
                return;
            }
            if (!cameraColliderMeshes.includes(obj)) {
                cameraColliderMeshes.push(obj);
            }
            return () => {
                const idx = cameraColliderMeshes.indexOf(obj);
                if (idx >= 0) cameraColliderMeshes.splice(idx, 1);
            };
        },
        [cameraColliderMeshes],
    );

    useEffect(() => {
        setActiveSky(skybox);
    }, [skybox]);

    useEffect(() => {
        syncSkyTrait(world, activeSky);
    }, [world, activeSky]);

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.metaKey || event.ctrlKey || event.altKey) return;
            if (typeof document !== "undefined" && document.documentElement.dataset.kolmoMenuOpen === "true") return;
            if (event.code === "KeyN" && !event.repeat && !typingTarget()) {
                setActiveSky((prev) => SKY_ORDER[(SKY_ORDER.indexOf(prev) + 1) % SKY_ORDER.length]!);
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, []);

    const disabledKeysRef = useRef(disabledKeys);
    disabledKeysRef.current = disabledKeys;

    const getFilteredKeys = useCallback((): KolmoDriverKeys => {
        const keys = readKeys();
        const disabled = disabledKeysRef.current;
        if (!disabled) return keys;
        if (disabled.forward) keys.forward = false;
        if (disabled.backward) keys.backward = false;
        if (disabled.leftward) keys.leftward = false;
        if (disabled.rightward) keys.rightward = false;
        if (disabled.jump) keys.jump = false;
        if (disabled.run) keys.run = false;
        if (disabled.brake) keys.brake = false;
        if (disabled.interact) keys.interact = false;
        if (disabled.flip) keys.flip = false;
        if (disabled.toggleView) keys.toggleView = false;
        if (disabled.toggleLights) keys.toggleLights = false;
        if (disabled.yawLeft) keys.yawLeft = false;
        if (disabled.yawRight) keys.yawRight = false;
        if (disabled.descend) keys.descend = false;
        return keys;
    }, []);

    const play = useMemo<PlayContextValue>(
        () => ({
            getKeys: getFilteredKeys,
            actorRef,
            camRef,
            rapierWorldRef,
            footEyeOffsetYRef,
            postStepCameraRig: cameraRig,
            afterCameraRef,
            waterRef,
            cameraColliderMeshes,
            registerCameraCollider,
            runtimeStore,
            setActorOverrideBundle: (next) => runtimeStore.getState().setActorOverrideBundle(next),
            setBundleOverride: (id, next) => runtimeStore.getState().setBundleOverride(id, next),
            setToolgunStudioProps: (props) => runtimeStore.getState().setToolgunStudioProps(props),
            getViewModelSocket: (id: BodySocketId) => socketGroups[id] ?? null,
            triggerWeaponRecoil: () => {
                recoilRef.current.velZ += 0.42;
                recoilRef.current.velPitch += 1.35;
            },
        }),
        [
            getFilteredKeys,
            cameraRig,
            cameraColliderMeshes,
            registerCameraCollider,
            runtimeStore,
            socketGroups,
        ],
    );

    const activeRoomId = useMemo(() => resolveActiveRoomId(room), [room]);
    const jointRegistry = useMemo(() => new Set<JointRuntime>(), []);
    useEffect(() => bindKeys(), []);

    return (
        <WorldProvider world={world}>
            <PlayContext.Provider value={play}>
                <Canvas
                    gl={gl}
                    shadows={{ type: THREE.PCFShadowMap }}
                    dpr={resolvedDpr}
                    style={{ width: "100%", height: "100%", touchAction: "none", WebkitUserSelect: "none", userSelect: "none" }}
                    camera={{ fov: 70, near: 0.12, far: 2400, position: [0, 6, 14] }}
                >
                    <color attach="background" args={[sky.background]} />
                    {activeSky === "space" ? <SpaceStarfield /> : null}
                    <hemisphereLight args={[sky.background, "#2c2924", sky.ambient * 0.85]} />
                    <ambientLight intensity={sky.ambient * 0.45} />
                    <directionalLight
                        position={[40, 60, 24]}
                        intensity={sky.sun}
                        castShadow
                        shadow-mapSize={shadowMapSize}
                        shadow-bias={-0.0004}
                        shadow-camera-left={-96}
                        shadow-camera-right={96}
                        shadow-camera-top={96}
                        shadow-camera-bottom={-96}
                        shadow-camera-near={1}
                        shadow-camera-far={220}
                    />
                    <React.Suspense fallback={null}>
                        <PlayContext.Provider value={play}>
                            <JointRegistryContext.Provider value={jointRegistry}>
                                <Physics paused timeStep="vary" gravity={stableGravity}>
                                    <KolmoTimestepPresync paused={effectivePaused} timeScale={timeScale} />
                                    <Bvh firstHitOnly>
                                        <RapierWorldBridge />
                                        {webMcp ? <KolmoWebMcpRegistrar /> : null}
                                        {children}
                                        <McpSceneLayer />
                                        {activeRoomId ? (
                                            <KolmoRoomSceneLayer edits={worldEdits} roomId={activeRoomId} roomHost={roomHost} world={world} />
                                        ) : null}
                                        {dropSpawn ? <ZeroUiDropSpawner world={world} /> : null}
                                    </Bvh>
                                    <PerspectiveAndViewModelRig
                                        camRef={camRef}
                                        socketGroups={socketGroups}
                                        recoilRef={recoilRef}
                                        afterCameraRef={afterCameraRef}
                                        cameraRig={cameraRig}
                                        paused={effectivePaused}
                                        onRender={onRender}
                                    />
                                </Physics>
                            </JointRegistryContext.Provider>
                        </PlayContext.Provider>
                    </React.Suspense>
                </Canvas>
                <TouchControls mode={touchControls} disabledKeys={disabledKeys} />
                <ToolgunStudioHost />
            </PlayContext.Provider>
        </WorldProvider>
    );
}
