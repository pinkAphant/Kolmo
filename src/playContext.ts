import React, { createContext, useContext, useEffect, useMemo, useRef, type Ref } from "react";
import * as THREE from "three";
import type { RapierRigidBody } from "@react-three/rapier";
import { trait, type World } from "koota";
import { cloneKhrBundle, disposeKhrBundle, type KhrAssetBundle } from "@khr3/core";
import type { BodySocketId } from "@khr3/body";
import type { EcctrlHandle } from "@pinkaphant/ecctrl";
import type { EcctrlCameraControlsHandle } from "@pinkaphant/ecctrl/camera";
import type { EcctrlVehicleHandle } from "@pinkaphant/ecctrl/vehicle";
import type { KolmoDriverKeys } from "./ecs/index.ts";
import type { ToolgunStudioProps } from "./ToolgunStudio.tsx";
import {
    compileKolmogorovCarBundle,
    compileKolmogorovRecipeBundle,
    compileKolmogorovSpacecraftBundle,
    type CarRecipe,
    type CompileKolmogorovCarOptions,
} from "./cars/compiler.ts";
import {
    compilePersonBundle,
    type PersonRecipe,
    type WardrobeLayerSpec,
} from "./people/index.ts";
import type { WaterSurface } from "./water.ts";
import { useBuoyancy, type PhysicsClock } from "./water-react.ts";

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
export const HandheldSlotTrait = trait({ active: "toolgun" as HandheldSlotId });

export interface ActiveWaterState {
    readonly surface: WaterSurface;
    readonly clock: PhysicsClock;
}

export interface PlayContextValue {
    readonly getKeys: () => KolmoDriverKeys;
    readonly actorRef: React.MutableRefObject<EcctrlHandle | null>;
    readonly camRef: React.RefObject<EcctrlCameraControlsHandle | null>;
    readonly rapierWorldRef: React.MutableRefObject<import("@dimforge/rapier3d-compat").World | null>;
    readonly footEyeOffsetYRef: React.MutableRefObject<number>;
    readonly postStepCameraRig: boolean;
    readonly afterCameraRef: React.MutableRefObject<Set<(camera: THREE.Camera) => void>>;
    readonly waterRef: React.RefObject<ActiveWaterState | null>;
    /** Mutable array passed directly to `<EcctrlCameraControls colliderMeshes={...} />` so terrain/roads block camera ground-clipping. */
    readonly cameraColliderMeshes: THREE.Object3D[];
    readonly registerCameraCollider: (obj: THREE.Object3D | null) => (() => void) | void;
    /** DOM container mounted right outside `<Canvas>` so `<ToolgunStudio>` overlays cleanly. */
    readonly overlayHostRef: React.RefObject<HTMLDivElement | null>;
    /** Allows `[Tab]` `<ToolgunStudio>` Asset Gate to swap the live `<Actor>` `.glb` bundle on the fly. */
    readonly actorOverrideBundle: KhrAssetBundle | null;
    readonly setActorOverrideBundle: (bundle: KhrAssetBundle | null) => void;
    /** Mounts `<ToolgunStudio>` in `Game.tsx`'s `react-dom` tree outside R3F's `<Canvas>` reconciler. */
    readonly setToolgunStudioProps: (props: ToolgunStudioProps | null) => void;
    readonly getViewModelSocket: (id: BodySocketId) => THREE.Group | null;
    readonly triggerWeaponRecoil: () => void;
}

export const PlayContext = createContext<PlayContextValue | null>(null);

export function usePlay(): PlayContextValue {
    const play = useContext(PlayContext);
    if (!play) {
        throw new Error("Kolmo Actor, Vehicle, Prop, Terrain, Water, and Toolgun must render inside <Game>.");
    }
    return play;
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
 * StrictMode-safe `cloneKhrBundle` wrapper: defers `disposeKhrBundle` to a microtask so
 * React 19 StrictMode's synchronous unmount-remount check never marks a live clone disposed.
 */
export function useClonedKhrBundle(raw: KhrAssetBundle): KhrAssetBundle {
    const bundle = useMemo(() => cloneKhrBundle(raw), [raw]);
    const mountsRef = useRef(0);
    useEffect(() => {
        mountsRef.current += 1;
        return () => {
            mountsRef.current -= 1;
            queueMicrotask(() => {
                if (mountsRef.current === 0) disposeKhrBundle(bundle);
            });
        };
    }, [bundle]);
    return bundle;
}

/**
 * StrictMode-safe hook that compiles and disposes a procedural `[1, 1, 1]` SI Kolmogorov KHR car bundle
 * without manual `queueMicrotask` mount-refcount boilerplate in user apps.
 */
export function useKolmogorovCarBundle(
    gene: number,
    options?: CompileKolmogorovCarOptions,
): KhrAssetBundle {
    const tuneByte = options?.tuneByte;
    const bundle = useMemo(
        () => compileKolmogorovCarBundle(gene, tuneByte !== undefined ? { ...options, tuneByte } : options),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [gene, tuneByte],
    );
    const mountsRef = useRef(0);
    useEffect(() => {
        mountsRef.current += 1;
        return () => {
            mountsRef.current -= 1;
            queueMicrotask(() => {
                if (mountsRef.current === 0) disposeKhrBundle(bundle, { disposeTemplate: true });
            });
        };
    }, [bundle]);
    return bundle;
}

/**
 * StrictMode-safe hook that compiles and disposes a procedural `[1, 1, 1]` SI Kolmogorov KHR car bundle
 * from a named `CAR_RECIPE_PRESETS` slug (e.g. `"drift-coupe"`, `"group-b-rally"`, `"baja-trophy"`) or `CarRecipe`.
 */
export function useKolmogorovRecipeBundle(
    recipe: string | CarRecipe,
    options?: CompileKolmogorovCarOptions,
): KhrAssetBundle {
    const recipeKey = typeof recipe === "string" ? recipe : JSON.stringify(recipe);
    const tuneByte = options?.tuneByte;
    const bundle = useMemo(
        () => compileKolmogorovRecipeBundle(recipe, tuneByte !== undefined ? { ...options, tuneByte } : options),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [recipeKey, tuneByte],
    );
    const mountsRef = useRef(0);
    useEffect(() => {
        mountsRef.current += 1;
        return () => {
            mountsRef.current -= 1;
            queueMicrotask(() => {
                if (mountsRef.current === 0) disposeKhrBundle(bundle, { disposeTemplate: true });
            });
        };
    }, [bundle]);
    return bundle;
}

/**
 * StrictMode-safe hook that compiles and disposes a procedural `[1, 1, 1]` SI 6DOF spacecraft bundle.
 */
export function useKolmogorovSpacecraftBundle(seed = 0x59ace01): KhrAssetBundle {
    const bundle = useMemo(() => compileKolmogorovSpacecraftBundle(seed), [seed]);
    const mountsRef = useRef(0);
    useEffect(() => {
        mountsRef.current += 1;
        return () => {
            mountsRef.current -= 1;
            queueMicrotask(() => {
                if (mountsRef.current === 0) disposeKhrBundle(bundle, { disposeTemplate: true });
            });
        };
    }, [bundle]);
    return bundle;
}

/**
 * StrictMode-safe hook that compiles and disposes a procedural `[1, 1, 1]` SI playable character + wardrobe bundle.
 */
export function useKolmogorovPersonBundle(
    recipe?: Partial<PersonRecipe>,
    wardrobe?: readonly WardrobeLayerSpec[],
): KhrAssetBundle {
    const recipeKey = recipe ? JSON.stringify(recipe) : "";
    const wardrobeKey = wardrobe
        ? wardrobe
              .map(
                  (w, idx) =>
                      `${idx}:${w.slot ?? ""}:${w.preset ?? ""}:${w.colorHex ?? ""}:${w.bundle?.scene.uuid ?? ""}:${w.scene?.uuid ?? ""}`,
              )
              .join("|")
        : "";
    const bundle = useMemo(
        () => compilePersonBundle(recipe, wardrobe ?? []),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [recipeKey, wardrobeKey],
    );
    const mountsRef = useRef(0);
    useEffect(() => {
        mountsRef.current += 1;
        return () => {
            mountsRef.current -= 1;
            queueMicrotask(() => {
                if (mountsRef.current === 0) disposeKhrBundle(bundle, { disposeTemplate: true });
            });
        };
    }, [bundle]);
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
let keyUsers = 0;

export function bindKeys(): () => void {
    const down = (event: KeyboardEvent): void => {
        pressed.add(event.code);
    };
    const up = (event: KeyboardEvent): void => {
        pressed.delete(event.code);
    };
    const blur = (): void => {
        pressed.clear();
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
        if (keyUsers === 0) pressed.clear();
    };
}

export function typingTarget(): boolean {
    if (typeof document === "undefined") return false;
    const node = document.activeElement;
    if (!node) return false;
    const tag = node.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "BUTTON";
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

export function readKeys(): KolmoDriverKeys {
    if (typingTarget()) {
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
    keysScratch.forward = pressed.has("KeyW") || pressed.has("ArrowUp");
    keysScratch.backward = pressed.has("KeyS") || pressed.has("ArrowDown");
    keysScratch.leftward = pressed.has("KeyA") || pressed.has("ArrowLeft");
    keysScratch.rightward = pressed.has("KeyD") || pressed.has("ArrowRight");
    keysScratch.jump = pressed.has("Space");
    keysScratch.run = pressed.has("ShiftLeft") || pressed.has("ShiftRight");
    keysScratch.brake = pressed.has("KeyC");
    keysScratch.interact = pressed.has("KeyE") || pressed.has("KeyF");
    keysScratch.flip = pressed.has("KeyR");
    keysScratch.toggleView = pressed.has("KeyV");
    keysScratch.toggleLights = pressed.has("KeyL");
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
