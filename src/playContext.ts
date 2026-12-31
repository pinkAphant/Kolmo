import React, { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, type Ref } from "react";
import * as THREE from "three";
import type { GameInput } from "./gameInput.ts";
export { readKeys, typingTarget } from "./gameInput.ts";
import type { RapierRigidBody } from "@pinkaphant/react-three-rapier";
import { trait, type World } from "koota";
import { createStore, useStore, type StoreApi } from "zustand";
import { cloneKolmoScene, type KolmoAssetBundle } from "./cad/bundle.ts";
import { useBundleLifetime } from "./runtime/useKhrGlb.ts";
import { disposeKhrBundle } from "@khr3/core/bundle";
import type { BodySocketId } from "./people/bodySi.ts";
import type { EcctrlHandle } from "@pinkaphant/ecctrl";
import type { EcctrlCameraControlsHandle } from "@pinkaphant/ecctrl/camera";
import type { EcctrlVehicleHandle } from "@pinkaphant/ecctrl/vehicle";
import type { KolmoDriverKeys } from "./ecs/index.ts";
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
export type HandheldSlotId = "firearm" | "none";
export const HandheldSlotTrait = trait({ active: "none" as HandheldSlotId, armory: null as import("./firearms/weaponSpecs.ts").ArmoryItemId | null });

export interface ActiveWaterState {
    readonly surface: WaterSurface;
    readonly clock: PhysicsClock;
}

export interface KolmoRuntimeOverlayState {
    readonly actorOverrideBundle: KolmoAssetBundle | null;
    readonly bundleOverrides: Readonly<Record<string, KolmoAssetBundle>>;
    readonly setActorOverrideBundle: (bundle: KolmoAssetBundle | null) => void;
    readonly setBundleOverride: (id: string, bundle: KolmoAssetBundle) => void;
    readonly clearBundleOverride: (id: string) => void;
    readonly disposeAll: () => void;
}


/**
 * Per-`<Game>` Zustand store holding live bundle overrides so
 * leaf components (`<Actor>`, `<Vehicle>`, `<Prop>`) subscribe surgically
 * without churning `PlayContext` or re-rendering `<Game>` / `<Canvas>`.
 */
export function createKolmoRuntimeOverlayStore(): StoreApi<KolmoRuntimeOverlayState> {
    const pending=new Set<KolmoAssetBundle>();
    function scheduleBundleDispose(bundle:KolmoAssetBundle|null|undefined) {
        if(!bundle||pending.has(bundle))return;
        pending.add(bundle);
        setTimeout(()=>{
            if(!pending.delete(bundle))return;
            const state=store.getState();
            if(state.actorOverrideBundle!==bundle && !Object.values(state.bundleOverrides).includes(bundle)) disposeKhrBundle(bundle);
        },0);
    }
    const store=createStore<KolmoRuntimeOverlayState>((set, get) => ({
        actorOverrideBundle: null,
        bundleOverrides: {},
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
        disposeAll: () => {
            const state = get();
            const prevActor = state.actorOverrideBundle;
            const prevOverrides = Object.values(state.bundleOverrides);
            set({ actorOverrideBundle: null, bundleOverrides: {} });
            if(prevActor)pending.add(prevActor);
            for(const b of prevOverrides)pending.add(b);
            for(const b of pending)disposeKhrBundle(b);
            pending.clear();
        },
    }));
    return store;
}

const FALLBACK_RUNTIME_OVERLAY_STORE = createKolmoRuntimeOverlayStore();

export interface PlayContextValue {
    readonly paused?: boolean;
    readonly input?: GameInput;
    readonly getKeys: () => KolmoDriverKeys;
    readonly playerRef: React.RefObject<import("koota").Entity | null>;
    readonly actorRef: React.MutableRefObject<EcctrlHandle | null>;
    readonly camRef: React.RefObject<EcctrlCameraControlsHandle | null>;
    readonly rapierWorldRef: React.MutableRefObject<import("@pinkaphant/rapier3d-simd-compat").World | null>;
    readonly waterRef: React.RefObject<ActiveWaterState | null>;
    /** Mutable array passed directly to `<EcctrlCameraControls colliderMeshes={...} />` so terrain/roads block camera ground-clipping. */
    readonly cameraColliderMeshes: THREE.Object3D[];
    readonly registerCameraCollider: (obj: THREE.Object3D | null) => (() => void) | void;
    /** Per-`<Game>` Zustand store for live actor/vehicle bundle overrides. */
    readonly runtimeStore?: StoreApi<KolmoRuntimeOverlayState>;
    /** Swaps the live `<Actor>` `.glb` bundle on the fly. */
    readonly setActorOverrideBundle: (bundle: KolmoAssetBundle | null) => void;
    /** Live in-scene wheel/chassis bundle override setter keyed by `<Vehicle id>` / `<Prop id>`. */
    readonly setBundleOverride?: (id: string, bundle: KolmoAssetBundle) => void;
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
 * Surgical leaf selector into `<Game>`'s per-mount runtime overlay store (actor/vehicle bundle overrides).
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
 * Isolates individual `<Actor src>` / `<Vehicle src>` / `<Prop src>` streaming boundaries so a slow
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
 * dependency changes and real unmounts dispose the superseded resource (zero VRAM leak).
 */
export function useStrictModeDispose<T>(
    resource: T | null | undefined,
    dispose: (resource: T) => void,
): void {
    const pending = useRef(new Map<T,ReturnType<typeof setTimeout>>());
    const disposeRef = useRef(dispose);
    useLayoutEffect(() => { disposeRef.current = dispose; }, [dispose]);

    useEffect(() => {
        if (resource == null) return;
        const tasks=pending.current;
        clearTimeout(tasks.get(resource));
        tasks.delete(resource);
        const release=disposeRef.current;
        return () => {
            tasks.set(resource,setTimeout(()=>{
                tasks.delete(resource);
                release(resource);
            },0));
        };
    }, [resource]);
}

export function useClonedKhrBundle(raw: KolmoAssetBundle): KolmoAssetBundle {
    const bundle = useMemo(() => cloneKolmoScene(raw), [raw]);
    useBundleLifetime(bundle);
    return bundle;
}

/**
 * Thin `PlayContext` adapter around the single canonical `useBuoyancy` (Rapier step callbacks) hook.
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

export function syncSkyTrait(world: World, sky: KolmoSky): void {
    if (!world.has(SkyTrait)) {
        world.add(SkyTrait({ sky }));
        return;
    }
    if (world.get(SkyTrait)?.sky !== sky) {
        world.set(SkyTrait, { sky });
    }
}
