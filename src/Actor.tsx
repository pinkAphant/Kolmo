import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { getStore, unpackEntity } from "koota";
import { BODY_MOVE_TUNE, BODY_SI, bodyEyeOffsetY, bodyRestCenterY } from "@khr3/body";
import { assertSceneIdentityWorldScale, isLiveRapierBody, type KhrAssetBundle } from "@khr3/core";
import { useKhrGlb } from "@khr3/core/react";
import { useRapier } from "@react-three/rapier";
import {
    Ecctrl,
    EcctrlAnimationStateController,
    type EcctrlAnimationState,
    type EcctrlHandle,
} from "@pinkaphant/ecctrl";
import {
    TransformTrait,
    kolmoActions,
    usePilotDriver,
    usePilotSession,
    useWorld,
    type KolmoPerspectiveMode,
} from "./ecs/index.ts";
import {
    discoverHumanoidBones,
    generateHumanoidDrivingClip,
    generateHumanoidLocomotionClips,
    retargetHumanoidClips,
    type HumanoidBoneName,
} from "./humanoidClips.ts";
import { compilePersonBundle } from "./people/index.ts";
import { KolmoAssetBoundary, assignHandle, useClonedKhrBundle, usePlay } from "./playContext.ts";
import { preserveNearestTextures } from "./textures.ts";

let _defaultActorBundle: KhrAssetBundle | null = null;
function getDefaultActorPersonBundle(): KhrAssetBundle {
    if (!_defaultActorBundle) {
        _defaultActorBundle = compilePersonBundle(undefined, [
            { preset: "tank", slot: "top", colorHex: "#38bdf8" },
            { preset: "cargo-pants", slot: "bottom", colorHex: "#334155" },
        ]);
    }
    return _defaultActorBundle;
}

export {
    discoverHumanoidBones,
    generateHumanoidDrivingClip,
    generateHumanoidLocomotionClips,
    retargetHumanoidClips,
    type HumanoidBoneName,
};

/** Default SI 1.75 m standing capsule dimensions (`@khr3/body` `BODY_SI`: `2*0.50 + 2*0.30 + 0.15 = 1.75 m`, eye `1.62 m`). */
export const ACTOR_HALF_HEIGHT = BODY_SI.capsuleHalfHeight;
export const ACTOR_RADIUS = BODY_SI.capsuleRadius;
export const ACTOR_FLOAT_HEIGHT = BODY_SI.floatHeight;
export const ACTOR_GROUND_CLEARANCE = bodyRestCenterY(BODY_SI);
const BASE_EYE_ABOVE_HALF_HEIGHT = bodyEyeOffsetY(BODY_SI) - ACTOR_HALF_HEIGHT;

/**
 * Computes `Ecctrl` `capsuleHalfHeight` for any measured `[1, 1, 1]` `.glb` stature `heightM` while keeping
 * `capsuleRadius` (`0.30 m`) and `floatHeight` (`0.15 m`) fixed in SI metres (`H = 2*halfHeight + 0.75 m`).
 */
export function actorHalfHeightForStature(heightM: number): number {
    const raw = (heightM - 2 * BODY_SI.capsuleRadius - BODY_SI.floatHeight) * 0.5;
    return Math.max(0.25, Math.round(raw * 1000) / 1000);
}

export interface ActorProps {
    readonly position?: [number, number, number];
    /** Initial camera perspective (`"fps"` by default; toggle live with `[V]`). */
    readonly view?: KolmoPerspectiveMode;
    /** Optional `[1, 1, 1]` SI character `.glb` URL loaded via `@khr3/core` `useKhrGlb`. */
    readonly src?: string;
    /** Alias for `src` kept for caller convenience. */
    readonly modelUrl?: string;
    /** Optional pre-loaded `[1, 1, 1]` SI `KhrAssetBundle` character model (`null` explicitly disables the default procedural pilot). */
    readonly bundle?: KhrAssetBundle | null;
    /** Optional pre-loaded animation library `KhrAssetBundle` (e.g. `AnimationLibrary.glb` 53-bone / 46-clip rig) retargeted onto `bundle`. */
    readonly animationBundle?: KhrAssetBundle | null;
    /** Optional explicit keyframed `THREE.AnimationClip[]` overriding embedded/procedural clips. */
    readonly animations?: readonly THREE.AnimationClip[];
    readonly children?: ReactNode;
}

const ACTOR_USER_DATA = Object.freeze({ ecctrl: { excludeRay: true, excludeVehicleRay: true } });
const _zeroVec = { x: 0, y: 0, z: 0 };

interface MeasuredActorModel {
    readonly heightM: number;
    readonly soleOffsetY: number;
    readonly hipsRestY: number;
    readonly headRoot: THREE.Object3D | null;
}

/**
 * Shadow-preserving first-person head/hair cull: disables `colorWrite` and `depthWrite` on cloned
 * per-mesh material instances under `root` so the local 1P camera never clips into eyes/hair while
 * `WebGLShadowMap` still casts the full head shadow onto the world.
 */
export function setFirstPersonHeadCull(root: THREE.Object3D | null | undefined, culled: boolean): void {
    if (!root) return;
    root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh || !mesh.material) return;
        if (culled && !mesh.userData.__khrBodyHeadMatCloned) {
            mesh.material = Array.isArray(mesh.material)
                ? mesh.material.map((m) => m.clone())
                : mesh.material.clone();
            mesh.userData.__khrBodyHeadMatCloned = true;
        }
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const mat of mats) {
            if (!mat) continue;
            if (culled) {
                if (!mat.userData.__khrBodyPrevWrite) {
                    mat.userData.__khrBodyPrevWrite = [mat.colorWrite, mat.depthWrite];
                }
                mat.colorWrite = false;
                mat.depthWrite = false;
            } else if (mat.userData.__khrBodyPrevWrite) {
                const [cw, dw] = mat.userData.__khrBodyPrevWrite as [boolean, boolean];
                mat.colorWrite = cw;
                mat.depthWrite = dw;
            }
        }
    });
}

function measureActorBundle(bundle: KhrAssetBundle): MeasuredActorModel {
    assertSceneIdentityWorldScale(bundle.scene);
    bundle.scene.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(bundle.scene);
    const minY = !box.isEmpty() && Number.isFinite(box.min.y) ? box.min.y : 0;
    const maxY = !box.isEmpty() && Number.isFinite(box.max.y) ? box.max.y : 1.75;
    bundle.scene.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
            obj.castShadow = true;
            obj.receiveShadow = true;
        }
    });
    const bones = discoverHumanoidBones(bundle.scene);
    const headRoot: THREE.Object3D | null = bundle.scene.getObjectByName("Socket_Head") ?? bones?.head ?? null;
    const hipsNode: THREE.Object3D | null = bones?.hips ?? null;
    const heightM = Math.max(0.5, maxY - minY);
    let hipsRestY = heightM * 0.53;
    if (hipsNode) {
        const hw = new THREE.Vector3();
        (hipsNode as THREE.Object3D).getWorldPosition(hw);
        if (Number.isFinite(hw.y)) {
            hipsRestY = Math.max(0.35, hw.y - minY);
        }
    }
    preserveNearestTextures(bundle.scene, false);
    return {
        heightM,
        soleOffsetY: -minY,
        hipsRestY,
        headRoot,
    };
}

interface MountedActorProps {
    readonly position?: [number, number, number];
    readonly view: KolmoPerspectiveMode;
    readonly bundle: KhrAssetBundle | null;
    readonly animationBundle?: KhrAssetBundle | null;
    readonly animations?: readonly THREE.AnimationClip[];
    readonly forwardedRef: React.ForwardedRef<EcctrlHandle>;
    readonly children?: ReactNode;
}

function MountedActor({
    position,
    view,
    bundle,
    animationBundle,
    animations,
    forwardedRef,
    children,
}: MountedActorProps): React.JSX.Element {
    const play = usePlay();
    const world = useWorld();
    const { world: rapierWorld } = useRapier();
    const session = usePilotSession();
    const sessionModeRef = useRef(session.mode);
    sessionModeRef.current = session.mode;
    const ecctrlRef = useRef<EcctrlHandle | null>(null);
    const seatedMountRef = useRef<THREE.Group | null>(null);

    const metrics = useMemo(() => (bundle ? measureActorBundle(bundle) : null), [bundle]);

    useLayoutEffect(() => {
        const ec = ecctrlRef.current;
        if (!ec || !isLiveRapierBody(rapierWorld, ec.body)) return;
        const body = ec.body;
        if (session.mode !== "foot") {
            if (body.isEnabled()) {
                ec.resetMovement?.();
                body.setLinvel(_zeroVec, false);
                body.setAngvel(_zeroVec, false);
                body.setEnabled(false);
            }
        } else if (!body.isEnabled()) {
            body.setEnabled(true);
            body.wakeUp();
        }
    }, [session.mode, rapierWorld]);

    useLayoutEffect(() => {
        const head = metrics?.headRoot;
        if (!head) return;
        const culled = session.mode === "foot" && session.perspective === "fps";
        setFirstPersonHeadCull(head, culled);
        return () => {
            setFirstPersonHeadCull(head, false);
        };
    }, [metrics, session.mode, session.perspective]);

    const activeHalfHeight = metrics ? actorHalfHeightForStature(metrics.heightM) : ACTOR_HALF_HEIGHT;
    const activeGroundClearance = activeHalfHeight + ACTOR_RADIUS + ACTOR_FLOAT_HEIGHT;
    const activeEyeOffsetY = activeHalfHeight + BASE_EYE_ABOVE_HALF_HEIGHT;

    useLayoutEffect(() => {
        play.footEyeOffsetYRef.current = activeEyeOffsetY;
    }, [play.footEyeOffsetYRef, activeEyeOffsetY]);

    const animRig = useMemo(() => {
        if (!bundle) return null;
        let clips: readonly THREE.AnimationClip[];
        if (animations && animations.length > 0) {
            clips = animations;
        } else if (animationBundle && animationBundle.scene.animations.length > 0) {
            clips = retargetHumanoidClips(animationBundle.scene, animationBundle.scene.animations, bundle.scene);
        } else if (bundle.scene.animations && bundle.scene.animations.length > 0) {
            clips = bundle.scene.animations;
        } else {
            const bones = discoverHumanoidBones(bundle.scene);
            if (!bones) return null;
            clips = [...generateHumanoidLocomotionClips(bones), generateHumanoidDrivingClip(bones)];
        }
        if (clips.length === 0) return null;
        const mixer = new THREE.AnimationMixer(bundle.scene);
        const byName = new Map<string, THREE.AnimationAction>();
        for (const clip of clips) {
            byName.set(clip.name.toLowerCase(), mixer.clipAction(clip));
        }
        const resolveAction = (...candidates: string[]): THREE.AnimationAction | null => {
            for (const c of candidates) {
                const found = byName.get(c.toLowerCase());
                if (found) return found;
            }
            return null;
        };
        const stateMap: Record<EcctrlAnimationState, THREE.AnimationAction | null> = {
            IDLE: resolveAction("Idle_Loop", "idle"),
            WALK: resolveAction("Walk_Loop", "walk"),
            RUN: resolveAction("Jog_Fwd_Loop", "Sprint_Loop", "jog", "run", "walk"),
            JUMP_START: resolveAction("Jump_Start", "jump", "jump_loop"),
            JUMP_IDLE: resolveAction("Jump_Loop", "jump", "jump_fall"),
            JUMP_FALL: resolveAction("Jump_Fall", "Jump_Loop", "jump_loop", "jump"),
            JUMP_LAND: resolveAction("Jump_Land", "idle"),
        };
        const drivingAction = resolveAction("Driving_Loop", "Sitting_Idle_Loop", "driving", "sitting", "Idle_Loop", "idle");
        const jumpStart = stateMap.JUMP_START;
        if (jumpStart && jumpStart !== stateMap.JUMP_IDLE) {
            jumpStart.setLoop(THREE.LoopOnce, 1);
            jumpStart.clampWhenFinished = true;
        }
        const jumpLand = stateMap.JUMP_LAND;
        if (jumpLand && jumpLand !== stateMap.IDLE) {
            jumpLand.setLoop(THREE.LoopOnce, 1);
            jumpLand.clampWhenFinished = true;
        }
        return { mixer, stateMap, drivingAction };
    }, [bundle, animationBundle, animations]);

    const activeActionRef = useRef<THREE.AnimationAction | null>(null);

    useEffect(() => {
        if (!animRig) return;
        const initial = sessionModeRef.current !== "foot" ? (animRig.drivingAction ?? animRig.stateMap.IDLE) : animRig.stateMap.IDLE;
        if (initial) {
            initial.reset().fadeIn(0.15).play();
            activeActionRef.current = initial;
        }
        return () => {
            activeActionRef.current = null;
            animRig.mixer.stopAllAction();
            if (bundle) animRig.mixer.uncacheRoot(bundle.scene);
        };
    }, [animRig, bundle]);

    useEffect(() => {
        if (!animRig) return;
        const desired = session.mode !== "foot" ? animRig.drivingAction : animRig.stateMap.IDLE;
        const prev = activeActionRef.current;
        if (!desired || desired === prev) return;
        desired.reset();
        desired.setEffectiveTimeScale(1);
        desired.setEffectiveWeight(1);
        desired.play();
        if (prev) prev.crossFadeTo(desired, 0.16, false);
        activeActionRef.current = desired;
    }, [animRig, session.mode]);

    const handleAnimStateChange = useCallback(
        (nextState: EcctrlAnimationState) => {
            if (!animRig || sessionModeRef.current !== "foot") return;
            const nextAction = animRig.stateMap[nextState] ?? animRig.stateMap.IDLE;
            const prevAction = activeActionRef.current;
            if (!nextAction || nextAction === prevAction) return;
            const fade = nextState === "JUMP_START" || nextState === "JUMP_LAND" ? 0.1 : 0.18;
            nextAction.reset();
            nextAction.setEffectiveTimeScale(1);
            nextAction.setEffectiveWeight(1);
            nextAction.play();
            if (prevAction) {
                prevAction.crossFadeTo(nextAction, fade, false);
            }
            activeActionRef.current = nextAction;
        },
        [animRig],
    );

    const actorEnt = usePilotDriver({
        ecctrlRef,
        camCtrlRef: play.postStepCameraRig ? undefined : play.camRef,
        getKeys: play.getKeys,
        footEyeOffsetY: activeEyeOffsetY,
    });

    useEffect(() => {
        const callbacks = play.afterCameraRef?.current;
        if (!callbacks) return;
        const syncSeatedMount = (): void => {
            if (sessionModeRef.current !== "foot" && seatedMountRef.current) {
                const ent = actorEnt.current;
                if (ent && ent.isAlive() && ent.has(TransformTrait)) {
                    const { entityId } = unpackEntity(ent);
                    const xf = getStore(world, TransformTrait);
                    seatedMountRef.current.position.set(xf.x[entityId] ?? 0, xf.y[entityId] ?? 0, xf.z[entityId] ?? 0);
                    seatedMountRef.current.quaternion.set(
                        xf.qx[entityId] ?? 0,
                        xf.qy[entityId] ?? 0,
                        xf.qz[entityId] ?? 0,
                        xf.qw[entityId] ?? 1,
                    );
                }
            }
        };
        callbacks.add(syncSeatedMount);
        return () => {
            callbacks.delete(syncSeatedMount);
        };
    }, [play.afterCameraRef, actorEnt, world]);

    useFrame((_, rawDt) => {
        const dt = Math.min(Math.max(rawDt, 0), 0.1);
        if ((!play.postStepCameraRig || !play.afterCameraRef?.current) && sessionModeRef.current !== "foot" && seatedMountRef.current) {
            const ent = actorEnt.current;
            if (ent && ent.isAlive() && ent.has(TransformTrait)) {
                const { entityId } = unpackEntity(ent);
                const xf = getStore(world, TransformTrait);
                seatedMountRef.current.position.set(xf.x[entityId] ?? 0, xf.y[entityId] ?? 0, xf.z[entityId] ?? 0);
                seatedMountRef.current.quaternion.set(
                    xf.qx[entityId] ?? 0,
                    xf.qy[entityId] ?? 0,
                    xf.qz[entityId] ?? 0,
                    xf.qw[entityId] ?? 1,
                );
            }
        }
        if (animRig) {
            animRig.mixer.update(dt);
        }
    });

    useEffect(() => {
        // usePilotDriver registers the actor in its mount effect.
        kolmoActions(world).setPerspective(view, actorEnt.current);
    }, [world, view, actorEnt]);

    const handleRef = useCallback(
        (handle: EcctrlHandle | null) => {
            ecctrlRef.current = handle;
            play.actorRef.current = handle;
            if (handle && sessionModeRef.current !== "foot" && isLiveRapierBody(rapierWorld, handle.body) && handle.body.isEnabled()) {
                handle.resetMovement?.();
                handle.body.setLinvel(_zeroVec, false);
                handle.body.setAngvel(_zeroVec, false);
                handle.body.setEnabled(false);
            }
            const extCleanup = assignHandle(forwardedRef, handle);
            const entCleanup = actorEnt.attachRef(handle);
            if (!handle) return;
            return () => {
                if (ecctrlRef.current === handle) ecctrlRef.current = null;
                if (play.actorRef.current === handle) play.actorRef.current = null;
                extCleanup?.();
                entCleanup?.();
            };
        },
        [forwardedRef, actorEnt, rapierWorld, play.actorRef],
    );

    const isPiloting = session.mode !== "foot";
    const showAvatar = !isPiloting && session.perspective !== "fps";
    const showSeatedAvatar = isPiloting && session.perspective !== "fps";

    return (
        <>
            <Ecctrl
                ref={handleRef}
                enable={!isPiloting}
                groundDetection="shapeCast"
                position={position}
                capsuleHalfHeight={activeHalfHeight}
                capsuleRadius={ACTOR_RADIUS}
                floatHeight={ACTOR_FLOAT_HEIGHT}
                maxWalkVel={BODY_MOVE_TUNE.maxWalkVel}
                maxRunVel={BODY_MOVE_TUNE.maxRunVel}
                accDeltaTime={BODY_MOVE_TUNE.accDeltaTime}
                decDeltaTime={BODY_MOVE_TUNE.decDeltaTime}
                slideGripFactor={BODY_MOVE_TUNE.slideGripFactor}
                moveImpulsePointOffset={BODY_MOVE_TUNE.moveImpulsePointOffset}
                airDragFactor={BODY_MOVE_TUNE.airDragFactor}
                enableToggleRun={BODY_MOVE_TUNE.enableToggleRun}
                userData={ACTOR_USER_DATA}
            >
                {animRig ? (
                    <EcctrlAnimationStateController
                        ecctrl={ecctrlRef}
                        enabled={!isPiloting}
                        onChange={handleAnimStateChange}
                    />
                ) : null}
                {children ? (
                    <group visible={showAvatar}>{children}</group>
                ) : !isPiloting && bundle && metrics ? (
                    <group visible={showAvatar} position={[0, -activeGroundClearance + metrics.soleOffsetY, 0]}>
                        <primitive object={bundle.scene} dispose={null} />
                    </group>
                ) : null}
            </Ecctrl>
            {isPiloting && !children && bundle && metrics ? (
                <group ref={seatedMountRef} visible={showSeatedAvatar}>
                    <group position={[0, -metrics.hipsRestY, 0]}>
                        <primitive object={bundle.scene} dispose={null} />
                    </group>
                </group>
            ) : null}
        </>
    );
}

function ClonedBundleActor(
    props: Omit<MountedActorProps, "bundle"> & { readonly rawBundle: KhrAssetBundle },
): React.JSX.Element {
    const { rawBundle, ...rest } = props;
    const cloned = useClonedKhrBundle(rawBundle);
    return <MountedActor {...rest} bundle={cloned} />;
}

function SrcLoadedActor(
    props: Omit<MountedActorProps, "bundle"> & { readonly src: string },
): React.JSX.Element {
    const { src, ...rest } = props;
    const bundle = useKhrGlb(src);
    return <MountedActor {...rest} bundle={bundle} />;
}

export const Actor = React.forwardRef<EcctrlHandle, ActorProps>(function Actor(
    { position, view = "fps", src, modelUrl, bundle, animationBundle, animations, children },
    ref,
) {
    const play = usePlay();
    const resolvedSrc = play.actorOverrideBundle || bundle ? undefined : (src ?? modelUrl);
    const effectiveBundle =
        play.actorOverrideBundle ??
        (bundle !== undefined ? bundle : !resolvedSrc && !children ? getDefaultActorPersonBundle() : null);

    if (effectiveBundle) {
        return (
            <ClonedBundleActor
                position={position}
                view={view}
                rawBundle={effectiveBundle}
                animationBundle={animationBundle}
                animations={animations}
                forwardedRef={ref}
            >
                {children}
            </ClonedBundleActor>
        );
    }
    if (resolvedSrc) {
        return (
            <KolmoAssetBoundary>
                <SrcLoadedActor
                    position={position}
                    view={view}
                    src={resolvedSrc}
                    animationBundle={animationBundle}
                    animations={animations}
                    forwardedRef={ref}
                >
                    {children}
                </SrcLoadedActor>
            </KolmoAssetBoundary>
        );
    }
    return (
        <MountedActor
            position={position}
            view={view}
            bundle={null}
            animationBundle={animationBundle}
            animations={animations}
            forwardedRef={ref}
        >
            {children}
        </MountedActor>
    );
});
