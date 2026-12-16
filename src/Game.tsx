import { Suspense, lazy, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import { Physics, useRapier } from "@react-three/rapier";
import { TimeControl } from "@pinkaphant/ecctrl/time";
import { useButtonStore, useJoystickStore } from "@pinkaphant/ecctrl/input";
import { useStore } from "zustand";
import * as THREE from "three";
import type { World } from "koota";
import { WorldProvider, syncPostStepRigPose, useWorld, type KolmoDriverKeys } from "./ecs/index.ts";
import { PlayContext, createKolmoRuntimeOverlayStore, usePlay, useStrictModeDispose, type PlayContextValue } from "./playContext.ts";
import { TouchControls } from "./TouchControls.tsx";

const Studio = lazy(() => import("./ToolgunStudio.tsx"));
// Keep the browser-only Drei camera adapter out of Node's engine entry point.
const EcctrlCameraControls = lazy(() =>
    import("@pinkaphant/ecctrl/camera").then(({ EcctrlCameraControls }) => ({ default: EcctrlCameraControls }))
);
const bindings: Record<string, keyof KolmoDriverKeys> = {
    KeyW: "forward", KeyA: "leftward", KeyS: "backward", KeyD: "rightward",
    Space: "jump", ShiftLeft: "run", KeyE: "interact", KeyF: "flip",
    KeyV: "toggleView", KeyL: "toggleLights", ControlLeft: "descend",
    KeyQ: "yawLeft", KeyZ: "yawRight", KeyX: "brake",
};

function createPlay(): PlayContextValue {
    const keys: KolmoDriverKeys = {
        forward: false, backward: false, leftward: false, rightward: false, jump: false, run: false,
        interact: false, brake: false, toggleView: false, flip: false, toggleLights: false,
        yawLeft: false, yawRight: false, descend: false,
    };
    const runtimeStore = createKolmoRuntimeOverlayStore();
    const { setActorOverrideBundle, setBundleOverride, setToolgunStudioProps } = runtimeStore.getState();
    const meshes: THREE.Object3D[] = [];
    return {
        runtimeStore, setActorOverrideBundle, setBundleOverride, setToolgunStudioProps,
        getKeys: () => keys, actorRef: { current: null }, camRef: { current: null },
        waterRef: { current: null }, rapierWorldRef: { current: null }, footEyeOffsetYRef: { current: 0.62 },
        afterCameraRef: { current: new Set() }, postStepCameraRig: true,
        cameraColliderMeshes: meshes,
        registerCameraCollider(obj) {
            if (!obj) return;
            meshes.push(obj);
            return () => {
                const i = meshes.indexOf(obj);
                if (i >= 0) meshes.splice(i, 1);
            };
        },
        getViewModelSocket: () => null,
        triggerWeaponRecoil: () => {},
    };
}

function useDriverKeys(play: PlayContextValue, disabled: boolean) {
    useEffect(() => {
        const keys = play.getKeys();
        function reset() {
            for (const action of Object.values(bindings)) keys[action] = false;
            useButtonStore.getState().resetAllButtons();
            for (const id of Object.keys(useJoystickStore.getState().joysticks)) useJoystickStore.getState().resetJoystick(id);
            play.actorRef.current?.resetMovement();
        }
        if (disabled) return reset();
        function change(event: KeyboardEvent) {
            const action = bindings[event.code];
            if (!action) return;
            if (event.type === "keydown" && (event.metaKey || event.altKey || event.ctrlKey ||
                (event.target instanceof HTMLElement && event.target.closest("input,textarea,select,[contenteditable]")))) return;
            if (event.code === "Space") event.preventDefault();
            keys[action] = event.type === "keydown";
        }
        window.addEventListener("keydown", change);
        window.addEventListener("keyup", change);
        window.addEventListener("blur", reset);
        return () => {
            window.removeEventListener("keydown", change);
            window.removeEventListener("keyup", change);
            window.removeEventListener("blur", reset);
            reset();
        };
    }, [play, disabled]);
}

const maxDelta = 1 / 30;

function Rig({ timeScale }: { timeScale: number }) {
    const play = usePlay();
    const world = useWorld();
    const { world: physics } = useRapier();
    const up = useMemo(() => new THREE.Vector3(0, 1, 0), []);
    const history = useRef<NonNullable<Parameters<typeof syncPostStepRigPose>[0]["vehicleCamera"]>>({
        vehicle: null, heading: 0, cockpit: false,
    });
    useLayoutEffect(() => {
        play.rapierWorldRef.current = physics;
        play.camRef.current?.rotateTo(Math.PI, 1.32, false);
        return () => { play.rapierWorldRef.current = null; };
    }, [physics, play]);
    useFrame((_, delta) => {
        physics.timestep = Math.min(delta, maxDelta) * timeScale;
    }, -100);
    useFrame(({ camera, scene, gl }, delta) => {
        syncPostStepRigPose({
            world, rapierWorld: physics, actorHandle: play.actorRef.current,
            cam: play.camRef.current, camera, delta, vehicleCamera: history.current,
            footEyeOffsetY: play.footEyeOffsetYRef.current, smoothedCamUp: up,
        });
        for (const follow of play.afterCameraRef.current) follow(camera);
        gl.render(scene, camera);
    }, 1);
    return <EcctrlCameraControls ref={play.camRef} makeDefault smoothTime={0.08}
        colliderMeshes={play.cameraColliderMeshes} minDistance={1} maxDistance={15}
        minPolarAngle={0.1} maxPolarAngle={Math.PI - 0.1} />;
}

export interface GameProps {
    world: World;
    children: ReactNode;
    overlay?: ReactNode;
    paused?: boolean;
    timeScale?: number;
    loading?: ReactNode;
}

/** The caller owns the Koota world and the scene. One ecctrl clock drives the Rapier world. */
export function Game({ world, children, overlay, paused = false, timeScale = 1, loading }: GameProps) {
    const play = useMemo(createPlay, [world]);
    useStrictModeDispose(play, p => p.runtimeStore?.getState().disposeAll());
    const studio = useStore(play.runtimeStore!, s => s.toolgunStudioProps);
    const stopped = paused || timeScale <= 0;
    useDriverKeys(play, stopped || !!studio);
    return <WorldProvider world={world}>
        <PlayContext.Provider value={play}>
            <Suspense fallback={loading}>
                <Canvas camera={{ near: 0.045, far: 1100, fov: 65, position: [0, 2, -7] }}
                    dpr={[1, 1.5]} frameloop={stopped ? "never" : "always"}>
                    <Physics paused timeStep="vary" colliders={false}>
                        <Rig timeScale={timeScale} />
                        {children}
                        <TimeControl paused={stopped} maxDelta={maxDelta} timeScale={timeScale} />
                    </Physics>
                </Canvas>
            </Suspense>
            {overlay}
            <TouchControls />
            {studio && <Suspense fallback={null}><Studio {...studio} /></Suspense>}
        </PlayContext.Provider>
    </WorldProvider>;
}
