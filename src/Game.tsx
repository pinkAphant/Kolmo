import { Canvas } from "@react-three/fiber";
import { Physics } from "@react-three/rapier";
import { TimeControl } from "@pinkaphant/ecctrl/time";
import { WorldProvider } from "koota/react";
import type { World } from "koota";
import { useMemo, useRef, type ReactNode } from "react";
import type * as THREE from "three";
import { kolmoWorld } from "./ecs/headless.ts";
import {
    PlayContext,
    createKolmoRuntimeOverlayStore,
    type PlayContextValue,
} from "./playContext.ts";
import { TouchControls } from "./TouchControls.tsx";
import type { KolmoDriverKeys } from "./ecs/traits.ts";
import type { EcctrlHandle } from "@pinkaphant/ecctrl";
import type { EcctrlCameraControlsHandle } from "@pinkaphant/ecctrl/camera";
import type { BodySocketId } from "./people/bodySi.ts";

export interface GameProps {
    readonly world?: World;
    readonly children?: ReactNode;
    readonly overlay?: ReactNode;
    readonly disabledKeys?: Partial<Record<keyof KolmoDriverKeys, boolean>>;
}

const KEYS: KolmoDriverKeys = {
    forward: false, backward: false, leftward: false, rightward: false,
    jump: false, run: false, brake: false, interact: false, flip: false,
    toggleView: false, toggleLights: false, yawLeft: false, yawRight: false, descend: false,
};

/**
 * One canvas, one Koota world, one paused Rapier world stepped by ecctrl `TimeControl`.
 */
export function Game({ world = kolmoWorld, children, overlay, disabledKeys }: GameProps): React.JSX.Element {
    const runtimeStore = useMemo(() => createKolmoRuntimeOverlayStore(), []);
    const actorRef = useRef<EcctrlHandle | null>(null);
    const camRef = useRef<EcctrlCameraControlsHandle | null>(null);
    const rapierWorldRef = useRef<import("@dimforge/rapier3d-compat").World | null>(null);
    const footEyeOffsetYRef = useRef(1.6);
    const afterCameraRef = useRef(new Set<(camera: THREE.Camera) => void>());
    const waterRef = useRef<PlayContextValue["waterRef"]["current"]>(null);
    const cameraColliderMeshes = useMemo<THREE.Object3D[]>(() => [], []);
    const play = useMemo<PlayContextValue>(() => ({
        getKeys: () => KEYS,
        actorRef,
        camRef,
        rapierWorldRef,
        footEyeOffsetYRef,
        postStepCameraRig: false,
        afterCameraRef,
        waterRef,
        cameraColliderMeshes,
        registerCameraCollider: () => undefined,
        runtimeStore,
        setActorOverrideBundle: (bundle) => runtimeStore.getState().setActorOverrideBundle(bundle),
        setBundleOverride: (id, bundle) => runtimeStore.getState().setBundleOverride(id, bundle),
        setToolgunStudioProps: (props) => runtimeStore.getState().setToolgunStudioProps(props),
        getViewModelSocket: (_id: BodySocketId) => null,
        triggerWeaponRecoil: () => undefined,
    }), [cameraColliderMeshes, runtimeStore]);

    return (
        <WorldProvider world={world}>
            <PlayContext.Provider value={play}>
                <div style={{ position: "relative", width: "100%", height: "100%" }}>
                    <Canvas camera={{ position: [8, 6, 12], fov: 50 }}>
                        <Physics paused timeStep="vary">
                            <TimeControl />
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
