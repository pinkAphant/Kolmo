import { Canvas, createPortal, useFrame, useThree } from "@react-three/fiber";
import { Physics, useRapier } from "@react-three/rapier";

import { WorldProvider } from "koota/react";
import type { World } from "koota";
import { useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import * as THREE from "three";
import { kolmoWorld } from "./ecs/headless.ts";
import {
    PlayContext,
    usePlay,
    createKolmoRuntimeOverlayStore,
    type PlayContextValue,
} from "./playContext.ts";
import { TouchControls, type TouchControlsProps } from "./TouchControls.tsx";
import type { KolmoDriverKeys } from "./ecs/traits.ts";
import type { EcctrlHandle } from "@pinkaphant/ecctrl";
import type { EcctrlCameraControlsHandle } from "@pinkaphant/ecctrl/camera";
import type { BodySocketId } from "./people/bodySi.ts";
import { GameInput } from "./gameInput.ts";
import { TimeControl, type TimeControlProps } from "@pinkaphant/ecctrl/time";
import { WaterStepContext } from "./water/react.ts";
import { ActorSessionTrait, PilotLink } from "./ecs/traits.ts";
import { configureSharedKtx2Renderer } from "@khr3/core";

export interface GameProps {
    readonly world?: World;
    readonly children?: ReactNode;
    readonly shadows?: boolean;
    readonly overlay?: ReactNode;
    /** Defaults to touch detection. Set false when the host supplies its own touch HUD. */
    readonly touchControls?: TouchControlsProps["mode"];
    /** The renderer can now decode KTX2 assets, including on a direct game launch. */
    readonly onRendererReady?: () => void;
    /** Freezes physics and keeps the session mounted, for a menu over the game. */
    readonly paused?: boolean;
    /** Simulation multiplier, sampled each frame by ecctrl. */
    readonly timeScale?: TimeControlProps["timeScale"];
    readonly disabledKeys?: Partial<Record<keyof KolmoDriverKeys, boolean>>;
}

const MAX_DELTA = 1 / 30;

function GameBindings({ handRef, recoil, timeScale, waterStep }: {
    handRef: React.RefObject<THREE.Group | null>;
    recoil: React.RefObject<number>;
    timeScale: NonNullable<TimeControlProps["timeScale"]>;
    waterStep: React.RefObject<number>;
}): React.JSX.Element {
    const play = usePlay();
    const { world } = useRapier();
    const camera = useThree(s => s.camera);
    const { rapierWorldRef } = play;
    useLayoutEffect(() => {
        rapierWorldRef.current = world;
        return () => { rapierWorldRef.current = null; };
    }, [rapierWorldRef, world]);
    useFrame((_, dt) => {
        // R3R 2.2 assigns world.timestep after its before-step hooks. Buoyancy
        // needs this frame's scaled interval before the solve. R3R caps it at 0.5 s.
        const scale = typeof timeScale === "number" ? timeScale : timeScale.current;
        waterStep.current = play.paused || scale <= 0 || dt <= 0 ? 0 : Math.min(0.5, Math.min(dt, MAX_DELTA) * scale);
        const kick = recoil.current ?? 0;
        if (kick > 0) recoil.current = Math.max(0, kick - dt * 0.55);
        const hand = handRef.current;
        if (!hand) return;
        const player = play.playerRef.current;
        hand.visible = player?.get(ActorSessionTrait)?.perspective === "fps" && !player.targetFor(PilotLink);
        hand.position.z = -0.41 - (recoil.current ?? 0);
    });
    return (
        <>
        {/* The default camera is not in the scene, so its children would never draw. */}
        <primitive object={camera} dispose={null} />
        {createPortal(<group ref={handRef} name="Socket_Hand_R" position={[0.16, -0.22, -0.45]} rotation-y={Math.PI} />, camera)}
        </>
    );
}

export function Game({
    shadows = false,
    world = kolmoWorld,
    children,
    overlay,
    touchControls = "auto",
    onRendererReady,
    disabledKeys,
    paused = false,
    timeScale = 1,
}: GameProps): React.JSX.Element {
    const runtimeStore = useMemo(() => createKolmoRuntimeOverlayStore(), []);
    const playerRef = useRef<import("koota").Entity | null>(null);
    const actorRef = useRef<EcctrlHandle | null>(null);
    const camRef = useRef<EcctrlCameraControlsHandle | null>(null);
    const rapierWorldRef = useRef<import("@dimforge/rapier3d-compat").World | null>(null);
    const waterRef = useRef<PlayContextValue["waterRef"]["current"]>(null);
    const waterStep = useRef(0);
    const cameraColliderMeshes = useMemo<THREE.Object3D[]>(() => [], []);
    const handRef = useRef<THREE.Group | null>(null);
    const recoil = useRef(0);
    const host = useRef<HTMLDivElement>(null);
    const input = useMemo(() => new GameInput(), [world]);
    useEffect(() => {
        if (!paused && host.current) return input.bind(host.current);
    }, [input, paused]);
    const play = useMemo<PlayContextValue>(() => ({
        paused,
        input,
        getKeys: input.readKeys,
        actorRef, playerRef,
        camRef,
        rapierWorldRef,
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
        getViewModelSocket: (id: BodySocketId) => (id === "Socket_Hand_R" ? handRef.current : null),
        triggerWeaponRecoil: () => {
            recoil.current = 0.07;
        },
    }), [cameraColliderMeshes, runtimeStore, paused, input]);

    return (
        <WorldProvider world={world}>
            <PlayContext.Provider value={play}>
                <div ref={host} style={{ position: "relative", width: "100%", height: "100%" }}>
                    <Canvas
                        flat
                        shadows={shadows}
                        gl={{ logarithmicDepthBuffer: true }}
                        camera={{ position: [8, 6, 12], fov: 65, near: 0.025, far: 2048 }}
                        style={{ width: "100%", height: "100%" }}
                        onCreated={({ gl }) => {
                            gl.toneMapping=THREE.NoToneMapping;
                            configureSharedKtx2Renderer(gl);
                            onRendererReady?.();
                        }}
                    >
                        <Physics paused timeStep="vary">
                            <GameBindings handRef={handRef} recoil={recoil} timeScale={timeScale} waterStep={waterStep} />
                            <TimeControl paused={paused} timeScale={timeScale} maxDelta={MAX_DELTA} />
                            <WaterStepContext.Provider value={waterStep}>{children}</WaterStepContext.Provider>
                        </Physics>
                    </Canvas>
                    {/* TouchControls renders HTML and SVG. Keep it under both providers, outside Fiber. */}
                    {!paused && touchControls !== false && (
                        <TouchControls mode={touchControls} disabledKeys={disabledKeys} />
                    )}
                    {overlay}
                </div>
            </PlayContext.Provider>
        </WorldProvider>
    );
}
