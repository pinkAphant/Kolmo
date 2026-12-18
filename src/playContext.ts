import React, { createContext, useContext, useEffect, useMemo, useRef, type Ref } from "react";
import * as THREE from "three";
import type { RapierRigidBody } from "@react-three/rapier";
import { trait, type World } from "koota";
import { createStore, useStore, type StoreApi } from "zustand";
import { cloneKolmoBundle, type KolmoAssetBundle } from "./cad/bundle.ts";
import { disposeKhrBundle } from "./cad/khr/index.ts";
import type { BodySocketId } from "./people/bodySi.ts";
import type { EcctrlHandle } from "@pinkaphant/ecctrl";
import type { EcctrlCameraControlsHandle } from "@pinkaphant/ecctrl/camera";
import type { EcctrlVehicleHandle } from "@pinkaphant/ecctrl/vehicle";
import type { KolmoDriverKeys } from "./ecs/index.ts";
import type { ToolgunStudioProps } from "./ToolgunStudio.tsx";
import type { WaterSurface } from "./water/index.ts";
import { useBuoyancy, type PhysicsClock } from "./water/react.ts";

export type KolmoSky = "day" | "dusk" | "night" | "space";
export const SKY_ORDER: readonly KolmoSky[] = ["day", "dusk", "night", "space"];

export const SKY_PALETTE: Record<KolmoSky, { background: string; ambient: number; sun: number }> = {
    day: { background: "#87a7c9", ambient: 0.55, sun: 2.1 },
    dusk: { background: "#c47a4a", ambient: 0.35, sun: 1.2 },
    night: { background: "#070b14", ambient: 0.12, sun: 0.25 },
    space: { background: "#02040a", ambient: 0.3, sun: 1.85 },
};

export const SkyTrait = trait({ sky: "day" as KolmoSky });
export const ToolgunTrait = trait({ armedName: "" });
export type HandheldSlotId = "toolgun" | "firearm" | "none";
export const HandheldSlotTrait = trait({ active: "toolgun" as HandheldSlotId, armory: null as import("./firearms/index.ts").ArmorySupportedArchetypeId | null });

export interface ActiveWaterState {
    readonly surface: WaterSurface;
    readonly clock: PhysicsClock;
}

export interface KolmoRuntimeOverlayState {
    readonly actorOverrideBundle: KolmoAssetBundle | null;
    readonly bundleOverrides: Readonly<Record<string, KolmoAssetBundle>>;
    readonly toolgunStudioProps: ToolgunStudioProps | null;
    readonly setActorOverrideBundle: (bundle: KolmoAssetBundle | null) => void;
    readonly setBundleOverride: (id: string, bundle: KolmoAssetBundle) => void;
    readonly clearBundleOverride: (id: string) => void;
    readonly setToolgunStudioProps: (props: ToolgunStudioProps | null) => void;
    readonly disposeAll: () => void;
}

function scheduleBundleDispose(bundle: KolmoAssetBundle | null | undefined): void {
    if (!bundle) return;
    queueMicrotask(() => {
        disposeKhrBundle(bundle);
    });
}

/**
 * Per-`<Game>` Zustand store holding volatile Toolgun Studio props and live bundle overrides so
 * leaf components (`<Actor>`, `<Vehicle>`, `<Prop>`, `<ToolgunStudioHost>`) subscribe surgically
 * without churning `PlayContext` or re-rendering `<Game>` / `<Canvas>`.
 */
export function createKolmoRuntimeOverlayStore(): StoreApi<KolmoRuntimeOverlayState> {
    return createStore<KolmoRuntimeOverlayState>((set, get) => ({
        actorOverrideBundle: null,
        bundleOverrides: {},
        toolgunStudioProps: null,
        setActorOverrideBundle: (bundle) => {
            const prev = get().actorOverrideBundle;
            if (prev === bundle) return;
            set({ actorOverrideBundle: bundle });
            scheduleBundleDispose(prev);
        },
        setBundleOverride: (id, bundle) => {
            const prev = get().bundleOverrides[id];
            if (prev === bundle) return;
            set((state) => ({
                bundleOverrides: { ...state.bundleOverrides, [id]: bundle },
            }));
            scheduleBundleDispose(prev);
        },
        clearBundleOverride: (id) => {
            const prev = get().bundleOverrides[id];
            if (!prev) return;
            set((state) => {
                const next = { ...state.bundleOverrides };
                delete next[id];
                return { bundleOverrides: next };
            });
            scheduleBundleDispose(prev);
        },
        setToolgunStudioProps: (props) => {
            set({ toolgunStudioProps: props });
        },
        disposeAll: () => {
            const state = get();
            const prevActor = state.actorOverrideBundle;
            const prevOverrides = Object.values(state.bundleOverrides);
            set({ actorOverrideBundle: null, bundleOverrides: {}, toolgunStudioProps: null });
            if (prevActor) disposeKhrBundle(prevActor);
            for (const b of prevOverrides) {
                disposeKhrBundle(b);
            }
        },
    }));
}

const FALLBACK_RUNTIME_OVERLAY_STORE = createKolmoRuntimeOverlayStore();

export interface PlayContextValue {
    readonly getKeys: () => KolmoDriverKeys;
    readonly actorRef: React.MutableRefObject<EcctrlHandle | null>;
    readonly camRef: React.RefObject<EcctrlCameraControlsHandle | null>;
    readonly rapierWorldRef: React.MutableRefObject<import("@dimforge/rapier3d-compat").World | null>;
    readonly footEyeOffsetYRef: React.MutableRefObject<number>;
    /** First-person orbit target. `Socket_Nose` on the head, at the nasal tip. */
    readonly fpsPivotRef: React.MutableRefObject<THREE.Object3D | null>;
    readonly postStepCameraRig: boolean;
    readonly afterCameraRef: React.MutableRefObject<Set<(camera: THREE.Camera) => void>>;
    readonly waterRef: React.RefObject<ActiveWaterState | null>;
    /** Mutable array passed directly to `<EcctrlCameraControls colliderMeshes={...} />` so terrain/roads block camera ground-clipping. */
    readonly cameraColliderMeshes: THREE.Object3D[];
    readonly registerCameraCollider: (obj: THREE.Object3D | null) => (() => void) | void;
    /** Per-`<Game>` Zustand store for volatile Studio props & live actor/vehicle bundle overrides. */
    readonly runtimeStore?: StoreApi<KolmoRuntimeOverlayState>;
    /** Allows `[Tab]` `<ToolgunStudio>` Asset Gate to swap the live `<Actor>` `.glb` bundle on the fly. */
    readonly setActorOverrideBundle: (bundle: KolmoAssetBundle | null) => void;
    /** Live in-scene Toolgun wheel/chassis bundle override setter keyed by `<Vehicle id>` / `<Prop id>`. */
    readonly setBundleOverride?: (id: string, bundle: KolmoAssetBundle) => void;
    /** Mounts `<ToolgunStudio>` in `Game.tsx`'s `react-dom` tree outside R3F's `<Canvas>` reconciler. */
    readonly setToolgunStudioProps: (props: ToolgunStudioProps | null) => void;
    readonly getViewModelSocket: (id: BodySocketId) => THREE.Group | null;
    readonly triggerWeaponRecoil: () => void;
}

export const PlayContext = createContext<PlayContextValue | null>(null);

export function usePlay(): PlayContextValue {
    const play = useContext(PlayContext);
    if (!play) {
        throw new Error("usePlay requires a <PlayContext.Provider value={play}> above the scene. Import PlayContext from @pinkaphant/kolmo.");
    }
    return play;
}

/**
 * Surgical leaf selector into `<Game>`'s per-mount runtime overlay store (actor/vehicle bundle overrides & Studio props).
 */
export function usePlayRuntimeSelector<T>(selector: (state: KolmoRuntimeOverlayState) => T): T {
    const play = usePlay();
    return useStore(play.runtimeStore ?? FALLBACK_RUNTIME_OVERLAY_STORE, selector);
}

export function assignHandle<T>(ref: Ref<T> | undefined, value: T | null): (() => void) | void {
    if (!ref) return;
    if (typeof ref === "function") return ref(value);
    (ref as React.MutableRefObject<T | null>).current = value;
}

/**
 * Isolates individual `<Actor src>` / `<Vehicle src>` / `<Prop src>` / `<Toolgun src>` streaming boundaries so a slow
 * or offline remote `.glb` never suspends or crashes the surrounding `<Game>` / `<PhysicsWorld>`.
 */
export class KolmoAssetBoundary extends React.Component<
    { readonly children: React.ReactNode },
    { readonly failed: boolean }
> {
    override state = { failed: false };
    static getDerivedStateFromError(): { readonly failed: boolean } {
        return { failed: true };
    }
    override render(): React.ReactNode {
        if (this.state.failed) return null;
        return React.createElement(React.Suspense, { fallback: null }, this.props.children);
    }
}

/**
 * StrictMode-safe per-resource disposal hook: tracks the exact live resource reference
 * so React 19 StrictMode's synchronous unmount-remount preserves the live instance, while
 * dependency changes and real unmounts immediately dispose the superseded resource (zero VRAM leak).
 */
export function useStrictModeDispose<T>(
    resource: T | null | undefined,
    dispose: (resource: T) => void,
): void {
    const activeRef = useRef<T | null | undefined>(undefined);
    const disposeRef = useRef(dispose);
    disposeRef.current = dispose;

    useEffect(() => {
        activeRef.current = resource;
        if (resource == null) return undefined;
        return () => {
            if (activeRef.current === resource) {
                activeRef.current = undefined;
            }
            queueMicrotask(() => {
                if (activeRef.current !== resource) {
                    disposeRef.current(resource);
                }
            });
        };
    }, [resource]);
}

function disposeClonedKhrBundle(bundle: KolmoAssetBundle): void {
    disposeKhrBundle(bundle);
}

/**
 * StrictMode-safe `cloneKolmoBundle` wrapper: disposes superseded clones on prop change or unmount
 * while keeping React 19 StrictMode's synchronous remount alive.
 */
export function useClonedKhrBundle(raw: KolmoAssetBundle): KolmoAssetBundle {
    const bundle = useMemo(() => cloneKolmoBundle(raw), [raw]);
    useStrictModeDispose(bundle, disposeClonedKhrBundle);
    return bundle;
}

/**
 * Thin `PlayContext` adapter around the single canonical `useBuoyancy` (`useFrame` + `world.timestep`) hook.
 */
export function usePlayBuoyancy(
    enabled: boolean,
    getBody: () => RapierRigidBody | null,
    getVehicleHandle?: () => EcctrlVehicleHandle | null,
): void {
    const play = usePlay();
    const proxySurface = useMemo<WaterSurface>(
        () => ({
            sample(x, y, z, t, out) {
                const active = play.waterRef.current;
                if (!active) return false;
                return active.surface.sample(x, y, z, t, out);
            },
        }),
        [play],
    );
    const readTime = useMemo(() => () => play.waterRef.current?.clock.time ?? 0, [play]);
    useBuoyancy(getBody, {
        enabled,
        surface: proxySurface,
        clock: readTime,
        vehicle: getVehicleHandle,
    });
}

const pressed = new Set<string>();
// Preserve a short press even when keyup arrives before the next rendered frame.
const pendingToggles = new Set<string>();
let keyUsers = 0;

export function bindKeys(): () => void {
    const down = (event: KeyboardEvent): void => {
        if (typingTarget() || document.documentElement.dataset.kolmoMenuOpen === "true") return;
        if (!event.repeat && (event.code === "KeyL" || event.code === "KeyV")) pendingToggles.add(event.code);
        if (event.code === "Space" || event.code.startsWith("Arrow")) event.preventDefault();
        pressed.add(event.code);
    };
    const up = (event: KeyboardEvent): void => {
        pressed.delete(event.code);
    };
    const blur = (): void => {
        pressed.clear();
        pendingToggles.clear();
        setTouchAxes({ x: 0, y: 0, jump: false, interact: false, brake: false, run: false });
        consumeLook();
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    keyUsers += 1;
    return () => {
        keyUsers -= 1;
        window.removeEventListener("keydown", down);
        window.removeEventListener("keyup", up);
        window.removeEventListener("blur", blur);
        if (keyUsers === 0) blur();
    };
}

export function typingTarget(): boolean {
    if (typeof document === "undefined") return false;
    const node = document.activeElement;
    if (!node) return false;
    const tag = node.tagName;
    // A tapped HUD button keeps focus on some touch browsers. It is a game control, not a text field.
    if (tag === "BUTTON") return !node.closest("[data-kolmo-hud]");
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

const keysScratch: KolmoDriverKeys = {
    forward: false,
    backward: false,
    leftward: false,
    rightward: false,
    jump: false,
    run: false,
    brake: false,
    interact: false,
    flip: false,
    toggleView: false,
    toggleLights: false,
    yawLeft: false,
    yawRight: false,
    descend: false,
};

const touchAxes = { x: 0, y: 0, jump: false, interact: false, brake: false, run: false };
const lookPending: [number, number] = [0, 0];

/** Thumbstick and on-screen actions. `readKeys` folds these into the same driver state as the keyboard. */
export function setTouchAxes(next: Partial<typeof touchAxes>): void {
    if (next.x !== undefined) touchAxes.x = next.x;
    if (next.y !== undefined) touchAxes.y = next.y;
    if (next.jump !== undefined) touchAxes.jump = next.jump;
    if (next.interact !== undefined) touchAxes.interact = next.interact;
    if (next.brake !== undefined) touchAxes.brake = next.brake;
    if (next.run !== undefined) touchAxes.run = next.run;
}

/** Pointer-look deltas, consumed once per camera frame. */
export function pushLook(dx: number, dy: number): void {
    lookPending[0] += dx;
    lookPending[1] += dy;
}

export function consumeLook(): readonly [number, number] {
    const out: [number, number] = [lookPending[0], lookPending[1]];
    lookPending[0] = 0;
    lookPending[1] = 0;
    return out;
}

/** A V press shorter than one frame. Only the perspective toggle consumes it. */
export function consumeViewTap(): boolean {
    return pendingToggles.delete("KeyV");
}

export function readKeys(): KolmoDriverKeys {
    if (typingTarget() || (typeof document !== "undefined" && document.documentElement.dataset.kolmoMenuOpen === "true")) {
        pendingToggles.clear();
        keysScratch.forward = false;
        keysScratch.backward = false;
        keysScratch.leftward = false;
        keysScratch.rightward = false;
        keysScratch.jump = false;
        keysScratch.run = false;
        keysScratch.brake = false;
        keysScratch.interact = false;
        keysScratch.flip = false;
        keysScratch.toggleView = false;
        keysScratch.toggleLights = false;
        keysScratch.yawLeft = false;
        keysScratch.yawRight = false;
        keysScratch.descend = false;
        return keysScratch;
    }
    keysScratch.forward = pressed.has("KeyW") || pressed.has("ArrowUp") || touchAxes.y > 0.2;
    keysScratch.backward = pressed.has("KeyS") || pressed.has("ArrowDown") || touchAxes.y < -0.2;
    keysScratch.leftward = pressed.has("KeyA") || pressed.has("ArrowLeft") || touchAxes.x < -0.2;
    keysScratch.rightward = pressed.has("KeyD") || pressed.has("ArrowRight") || touchAxes.x > 0.2;
    keysScratch.jump = pressed.has("Space") || touchAxes.jump;
    keysScratch.run = pressed.has("ShiftLeft") || pressed.has("ShiftRight") || touchAxes.run;
    keysScratch.brake = pressed.has("KeyC") || touchAxes.brake;
    keysScratch.interact = pressed.has("KeyE") || pressed.has("KeyF") || touchAxes.interact;
    keysScratch.flip = pressed.has("KeyR");
    keysScratch.toggleView = pressed.has("KeyV");
    keysScratch.toggleLights = pendingToggles.delete("KeyL") || pressed.has("KeyL");
    keysScratch.yawLeft = pressed.has("KeyQ");
    keysScratch.yawRight = pressed.has("KeyZ");
    keysScratch.descend = pressed.has("ControlLeft") || pressed.has("ControlRight");
    return keysScratch;
}

export function syncSkyTrait(world: World, sky: KolmoSky): void {
    if (!world.has(SkyTrait)) {
        world.add(SkyTrait({ sky }));
        return;
    }
    if (world.get(SkyTrait)?.sky !== sky) {
        world.set(SkyTrait, { sky });
    }
}
