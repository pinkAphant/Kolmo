import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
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
import { kolmoActions, usePilotDriver, usePilotSession, useWorld, type KolmoPerspectiveMode } from "./ecs/index.ts";
import { discoverHumanoidBones, generateHumanoidLocomotionClips, type HumanoidBoneName } from "./humanoidClips.ts";
import { KolmoAssetBoundary, assignHandle, useClonedKhrBundle, usePlay } from "./playContext.ts";
import { preserveNearestTextures } from "./textures.ts";

export { discoverHumanoidBones, generateHumanoidLocomotionClips, type HumanoidBoneName };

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
    /** Optional pre-loaded `[1, 1, 1]` SI `KhrAssetBundle` character model. */
    readonly bundle?: KhrAssetBundle;
    readonly children?: ReactNode;
}

const ACTOR_USER_DATA = Object.freeze({ ecctrl: { excludeRay: true, excludeVehicleRay: true } });
const _zeroVec = { x: 0, y: 0, z: 0 };

interface MeasuredActorModel {
    readonly heightM: number;
    readonly soleOffsetY: number;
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
    let headRoot: THREE.Object3D | null = null;
    bundle.scene.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
            obj.castShadow = true;
            obj.receiveShadow = true;
        }
        if (!headRoot && /^(?:head|socket_head)$/i.test(obj.name)) {
            headRoot = obj;
        }
    });
    preserveNearestTextures(bundle.scene, false);
    return {
        heightM: Math.max(0.5, maxY - minY),
        soleOffsetY: -minY,
        headRoot,
    };
}

interface MountedActorProps {
    readonly position?: [number, number, number];
    readonly view: KolmoPerspectiveMode;
    readonly bundle: KhrAssetBundle | null;
    readonly forwardedRef: React.ForwardedRef<EcctrlHandle>;
    readonly children?: ReactNode;
}

function MountedActor({ position, view, bundle, forwardedRef, children }: MountedActorProps): React.JSX.Element {
    const play = usePlay();
    const world = useWorld();
    const { world: rapierWorld } = useRapier();
    const session = usePilotSession();
    const sessionModeRef = useRef(session.mode);
    sessionModeRef.current = session.mode;
    const ecctrlRef = useRef<EcctrlHandle | null>(null);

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
        const embedded = bundle.scene.animations;
        let clips: THREE.AnimationClip[];
        if (embedded && embedded.length > 0) {
            clips = embedded;
        } else {
            const bones = discoverHumanoidBones(bundle.scene);
            if (!bones) return null;
            clips = generateHumanoidLocomotionClips(bones);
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
            RUN: resolveAction("Jog_Fwd_Loop", "jog", "run", "walk"),
            JUMP_START: resolveAction("Jump_Start", "jump", "jump_loop"),
            JUMP_IDLE: resolveAction("Jump_Loop", "jump", "jump_fall"),
            JUMP_FALL: resolveAction("Jump_Fall", "jump_loop", "jump"),
            JUMP_LAND: resolveAction("Jump_Land", "idle"),
        };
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
        return { mixer, stateMap };
    }, [bundle]);

    const activeActionRef = useRef<THREE.AnimationAction | null>(null);

    useEffect(() => {
        if (!animRig) return;
        const idle = animRig.stateMap.IDLE;
        if (idle) {
            idle.reset().fadeIn(0.15).play();
            activeActionRef.current = idle;
        }
        return () => {
            activeActionRef.current = null;
            animRig.mixer.stopAllAction();
            if (bundle) animRig.mixer.uncacheRoot(bundle.scene);
        };
    }, [animRig, bundle]);

    const handleAnimStateChange = useCallback(
        (nextState: EcctrlAnimationState) => {
            if (!animRig) return;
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

    useFrame((_, rawDt) => {
        if (!animRig || session.mode !== "foot") return;
        animRig.mixer.update(Math.min(Math.max(rawDt, 0), 0.1));
    });

    const actorEnt = usePilotDriver({
        ecctrlRef,
        camCtrlRef: play.postStepCameraRig ? undefined : play.camRef,
        getKeys: play.getKeys,
        footEyeOffsetY: activeEyeOffsetY,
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

    const showAvatar = session.mode === "foot" && session.perspective !== "fps";

    return (
        <Ecctrl
            ref={handleRef}
            enable={session.mode === "foot"}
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
                    enabled={session.mode === "foot"}
                    onChange={handleAnimStateChange}
                />
            ) : null}
            {children ? (
                <group visible={showAvatar}>{children}</group>
            ) : bundle && metrics ? (
                <group visible={showAvatar} position={[0, -activeGroundClearance + metrics.soleOffsetY, 0]}>
                    <primitive object={bundle.scene} dispose={null} />
                </group>
            ) : null}
        </Ecctrl>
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
    { position, view = "fps", src, modelUrl, bundle, children },
    ref,
) {
    const play = usePlay();
    const effectiveBundle = play.actorOverrideBundle ?? bundle ?? null;
    const resolvedSrc = effectiveBundle ? undefined : (src ?? modelUrl);

    if (effectiveBundle) {
        return (
            <ClonedBundleActor position={position} view={view} rawBundle={effectiveBundle} forwardedRef={ref}>
                {children}
            </ClonedBundleActor>
        );
    }
    if (resolvedSrc) {
        return (
            <KolmoAssetBoundary>
                <SrcLoadedActor position={position} view={view} src={resolvedSrc} forwardedRef={ref}>
                    {children}
                </SrcLoadedActor>
            </KolmoAssetBoundary>
        );
    }
    return (
        <MountedActor position={position} view={view} bundle={null} forwardedRef={ref}>
            {children}
        </MountedActor>
    );
});
