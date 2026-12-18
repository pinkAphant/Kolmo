import { useKhrGlb } from "./runtime/useKhrGlb.ts";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { getStore, unpackEntity } from "koota";
import { BODY_MOVE_TUNE, BODY_SI, bodyEyeOffsetY, bodyRestCenterY } from "./people/bodySi.ts";
import { nasalTipHeadLocal } from "./people/skeleton.ts";
import { assertSceneIdentityWorldScale, type KolmoAssetBundle } from "./cad/bundle.ts";
import { isLiveRapierBody } from "./ecs/liveBody.ts";
import { readKolmoBundle, registerVehicleExtensions } from "./cad/vehicleGlb.ts";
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
import {
    FINGER_POSE_PRESETS,
    applyForearmRollConstraint,
    compilePersonBundle,
    createBodyFingerPoser,
    discoverVrmHumanoidBones,
    extractWeaponIkAnchors,
    solveTwoBoneIk,
    type BodyFingerPoser,
    type FingerPoseTag,
    type VrmHumanoidBoneName,
    type WeaponIkAnchorId,
} from "./people/index.ts";
import {
    KolmoAssetBoundary,
    assignHandle,
    useClonedKhrBundle,
    usePlay,
    usePlayRuntimeSelector,
    useStrictModeDispose,
} from "./playContext.ts";
import { preserveNearestTextures } from "./textures.ts";

let _defaultActorBundle: KolmoAssetBundle | null = null;
function getDefaultActorPersonBundle(): KolmoAssetBundle {
    if (!_defaultActorBundle) {
        _defaultActorBundle = compilePersonBundle(undefined, [
            { preset: "tank", slot: "top", colorHex: "#38bdf8" },
            { preset: "cargo-pants", slot: "bottom", colorHex: "#334155" },
        ]);
    }
    return _defaultActorBundle;
}

export {
    FINGER_POSE_PRESETS,
    applyForearmRollConstraint,
    createBodyFingerPoser,
    discoverHumanoidBones,
    discoverVrmHumanoidBones,
    extractWeaponIkAnchors,
    generateHumanoidDrivingClip,
    generateHumanoidLocomotionClips,
    retargetHumanoidClips,
    solveTwoBoneIk,
    type BodyFingerPoser,
    type FingerPoseTag,
    type HumanoidBoneName,
    type VrmHumanoidBoneName,
    type WeaponIkAnchorId,
};

/** Default SI 1.75 m standing capsule dimensions (`BODY_SI`: `2*0.50 + 2*0.30 + 0.15 = 1.75 m`, eye `1.62 m`). */
export const ACTOR_HALF_HEIGHT = BODY_SI.capsuleHalfHeight;
export const ACTOR_RADIUS = BODY_SI.capsuleRadius;
export const ACTOR_FLOAT_HEIGHT = BODY_SI.floatHeight;
export const ACTOR_GROUND_CLEARANCE = bodyRestCenterY(BODY_SI);
const BASE_EYE_ABOVE_HALF_HEIGHT = bodyEyeOffsetY(BODY_SI) - ACTOR_HALF_HEIGHT;
/** Standing stature encoded by BODY_SI: 2*halfHeight + 2*radius + floatHeight (1.75 m). */
const bodyStatureM = (b: typeof BODY_SI): number => 2 * b.capsuleHalfHeight + 2 * b.capsuleRadius + b.floatHeight;

/**
 * Computes `Ecctrl` `capsuleHalfHeight` for any measured `[1, 1, 1]` `.glb` stature `heightM` while keeping
 * `capsuleRadius` (`0.30 m`) and `floatHeight` (`0.15 m`) fixed in SI metres (`H = 2*halfHeight + 0.75 m`).
 */
export function actorHalfHeightForStature(heightM: number): number {
    const raw = (heightM - 2 * BODY_SI.capsuleRadius - BODY_SI.floatHeight) * 0.5;
    return Math.max(0.25, Math.round(raw * 1000) / 1000);
}

export type ActorIkTargetSource =
    | THREE.Object3D
    | THREE.Vector3
    | readonly [number, number, number]
    | React.RefObject<THREE.Object3D | THREE.Vector3 | readonly [number, number, number] | null>
    | null;

export interface ActorIkRig {
    readonly bones: Partial<Record<VrmHumanoidBoneName, THREE.Bone>>;
    readonly fingerPoser: BodyFingerPoser;
    readonly leftForearmRoll: THREE.Bone | null;
    readonly rightForearmRoll: THREE.Bone | null;
}

export interface StepActorIkOptions {
    readonly rig: ActorIkRig;
    readonly rightHandTarget?: ActorIkTargetSource;
    readonly leftHandTarget?: ActorIkTargetSource;
    readonly equippedObject?: THREE.Object3D | React.RefObject<THREE.Object3D | null> | null;
    readonly fingerPose?: FingerPoseTag;
    readonly triggerSqueeze?: number | React.RefObject<number>;
    readonly ikWeight?: number;
    readonly fingerWeight?: number;
}

const _ikTargetWorldR = new THREE.Vector3();
const _ikTargetWorldL = new THREE.Vector3();
const _ikPoleWorldR = new THREE.Vector3();
const _ikPoleWorldL = new THREE.Vector3();
const _ikShoulderWorld = new THREE.Vector3();
const _ikTorsoQuat = new THREE.Quaternion();
const _equippedAnchorCache = new WeakMap<THREE.Object3D, Partial<Record<WeaponIkAnchorId, THREE.Object3D>>>();

function resolveIkTargetPosition(source: ActorIkTargetSource | undefined, out: THREE.Vector3): boolean {
    if (!source) return false;
    const raw =
        typeof source === "object" && "current" in source
            ? source.current
            : source;
    if (!raw) return false;
    if ((raw as THREE.Object3D).isObject3D) {
        const obj = raw as THREE.Object3D;
        obj.updateWorldMatrix(true, false);
        obj.getWorldPosition(out);
        return true;
    }
    if (raw instanceof THREE.Vector3) {
        out.copy(raw);
        return true;
    }
    if (Array.isArray(raw) && raw.length >= 3) {
        out.set(Number(raw[0]) || 0, Number(raw[1]) || 0, Number(raw[2]) || 0);
        return true;
    }
    return false;
}

function findOptionalTwistBone(root: THREE.Object3D, patterns: readonly RegExp[]): THREE.Bone | null {
    let found: THREE.Bone | null = null;
    root.traverse((obj) => {
        if (found || !(obj as THREE.Bone).isBone) return;
        for (const re of patterns) {
            if (re.test(obj.name)) {
                found = obj as THREE.Bone;
                return;
            }
        }
    });
    return found;
}

/**
 * Builds a reusable zero-GC 2-bone arm IK + 30-phalanx VRM finger rig from a character scene.
 */
export function buildActorIkRig(scene: THREE.Object3D): ActorIkRig {
    scene.updateMatrixWorld(true);
    const bones = discoverVrmHumanoidBones(scene);
    const fingerPoser = createBodyFingerPoser(bones);
    const leftForearmRoll = findOptionalTwistBone(scene, [/left.*forearm.*(?:roll|twist)/i, /forearm.*(?:roll|twist).*_l$/i]);
    const rightForearmRoll = findOptionalTwistBone(scene, [/right.*forearm.*(?:roll|twist)/i, /forearm.*(?:roll|twist).*_r$/i]);
    return { bones, fingerPoser, leftForearmRoll, rightForearmRoll };
}

/**
 * Zero-GC per-frame 2-bone arm IK + forearm twist + VRM finger posing & button/trigger contact pass.
 */
export function stepActorIkAndFingers(options: StepActorIkOptions): void {
    const {
        rig,
        rightHandTarget,
        leftHandTarget,
        equippedObject,
        fingerPose,
        triggerSqueeze,
        ikWeight = 1.0,
        fingerWeight = 1.0,
    } = options;

    const equipped =
        equippedObject && typeof equippedObject === "object" && "current" in equippedObject
            ? equippedObject.current
            : (equippedObject ?? null);

    let anchors: Partial<Record<WeaponIkAnchorId, THREE.Object3D>> | undefined;
    if (equipped) {
        equipped.updateMatrixWorld(true);
        anchors = _equippedAnchorCache.get(equipped);
        if (!anchors) {
            anchors = extractWeaponIkAnchors(equipped);
            _equippedAnchorCache.set(equipped, anchors);
        }
    }

    const torso = rig.bones.upperChest ?? rig.bones.chest ?? rig.bones.spine ?? rig.bones.hips;
    if (torso) {
        torso.getWorldQuaternion(_ikTorsoQuat);
    } else {
        _ikTorsoQuat.identity();
    }

    const rUp = rig.bones.rightUpperArm;
    const rLo = rig.bones.rightLowerArm;
    const rHand = rig.bones.rightHand;
    const resolvedRight =
        resolveIkTargetPosition(rightHandTarget, _ikTargetWorldR) ||
        resolveIkTargetPosition(anchors?.IK_Palm_Primary ?? anchors?.Socket_Grip_R ?? null, _ikTargetWorldR);
    if (resolvedRight && rUp && rLo && rHand && ikWeight > 1e-4) {
        rUp.getWorldPosition(_ikShoulderWorld);
        _ikPoleWorldR.set(-0.22, -0.32, -0.38).applyQuaternion(_ikTorsoQuat).add(_ikShoulderWorld);
        solveTwoBoneIk(rUp, rLo, rHand, _ikTargetWorldR, _ikPoleWorldR, ikWeight);
        if (rig.rightForearmRoll) {
            applyForearmRollConstraint(rig.rightForearmRoll, rHand, undefined, 0.5 * ikWeight);
        }
    }

    const lUp = rig.bones.leftUpperArm;
    const lLo = rig.bones.leftLowerArm;
    const lHand = rig.bones.leftHand;
    const resolvedLeft =
        resolveIkTargetPosition(leftHandTarget, _ikTargetWorldL) ||
        resolveIkTargetPosition(
            anchors?.IK_Palm_Secondary ?? anchors?.IK_Palm_Forend ?? anchors?.Socket_Grip_Offhand_L ?? null,
            _ikTargetWorldL,
        );
    if (resolvedLeft && lUp && lLo && lHand && ikWeight > 1e-4) {
        lUp.getWorldPosition(_ikShoulderWorld);
        _ikPoleWorldL.set(0.22, -0.32, -0.38).applyQuaternion(_ikTorsoQuat).add(_ikShoulderWorld);
        solveTwoBoneIk(lUp, lLo, lHand, _ikTargetWorldL, _ikPoleWorldL, ikWeight);
        if (rig.leftForearmRoll) {
            applyForearmRollConstraint(rig.leftForearmRoll, lHand, undefined, 0.5 * ikWeight);
        }
    }

    const hasFingerDrive = Boolean(fingerPose || anchors || triggerSqueeze !== undefined);
    if (hasFingerDrive && rig.fingerPoser.boneCount > 0 && fingerWeight > 1e-4) {
        const sq =
            typeof triggerSqueeze === "number"
                ? triggerSqueeze
                : typeof triggerSqueeze === "object" && triggerSqueeze !== null && "current" in triggerSqueeze
                  ? triggerSqueeze.current
                  : 0;
        const resolvedTag: FingerPoseTag = fingerPose ?? (anchors ? "pistol_grip" : "relaxed");
        rig.fingerPoser.apply(resolvedTag, sq, fingerWeight, anchors);
    }
}

export interface ActorProps {
    readonly position?: [number, number, number];
    /** Let Ecctrl sample the shared spatial gravity field. Use zero Rapier world gravity with this mode. */
    readonly enableCustomGravity?: boolean;
    readonly gravityDirLerpSpeed?: number;
    /** Initial camera perspective (`"fps"` by default; toggle live with `[V]`). */
    readonly view?: KolmoPerspectiveMode;
    /** Optional `[1, 1, 1]` SI character `.glb` URL loaded via `@khr3/core/react` `useKhrGlb`. */
    readonly src?: string;
    /** Alias for `src` kept for caller convenience. */
    readonly modelUrl?: string;
    /** Optional pre-loaded `[1, 1, 1]` SI `KolmoAssetBundle` character model (`null` explicitly disables the default procedural pilot). */
    readonly bundle?: KolmoAssetBundle | null;
    /** Optional pre-loaded animation library `KolmoAssetBundle` (e.g. `AnimationLibrary.glb` 53-bone / 46-clip rig) retargeted onto `bundle`. */
    readonly animationBundle?: KolmoAssetBundle | null;
    /** Optional explicit keyframed `THREE.AnimationClip[]` overriding embedded/procedural clips. */
    readonly animations?: readonly THREE.AnimationClip[];
    /** Keep the shadow-preserving head-culled VRM body + articulated hands visible in `"fps"` perspective (`default: false`). */
    readonly firstPersonBody?: boolean;
    /** Optional world-space right-hand 2-bone IK target (`Object3D`, `Vector3`, `[x,y,z]`, or live `RefObject`). */
    readonly rightHandIkTarget?: ActorIkTargetSource;
    /** Optional world-space left-hand 2-bone IK target (`Object3D`, `Vector3`, `[x,y,z]`, or live `RefObject`). */
    readonly leftHandIkTarget?: ActorIkTargetSource;
    /** Optional equipped item (`Object3D` or `RefObject`) carrying `IK_Palm_*` / `IK_Index_*` / `IK_Thumb_*` anchors (e.g. remote, toolgun, firearm). */
    readonly equippedObject?: THREE.Object3D | React.RefObject<THREE.Object3D | null> | null;
    /** Active VRM finger curl/spread preset (`"relaxed"`, `"pistol_grip"`, `"trigger_ready"`, `"open_palm"`, etc.). */
    readonly fingerPose?: FingerPoseTag;
    /** Continuous `0..1` index-finger press / trigger squeeze (`number` or live `RefObject<number>`). */
    readonly triggerSqueeze?: number | React.RefObject<number>;
    /** Blend weight (`0..1`) for 2-bone arm IK (`default: 1.0`). */
    readonly ikWeight?: number;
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
 * The scaffold body is one `SkinnedMesh` on the skeleton, not a child of the head bone.
 * That shell is `FrontSide` via `setBodyBackfaceCull`, not this write mask.
 */
export function setFirstPersonHeadCull(root: THREE.Object3D | null | undefined, culled: boolean): void {
    if (!root) return;
    root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh || !mesh.material) return;
        if (culled && !mesh.userData.__khrBodyHeadMatCloned) {
            mesh.userData.__khrBodyOrigMat = mesh.material;
            if (Array.isArray(mesh.material)) {
                const cloned = mesh.material.map((m) => m.clone());
                mesh.material = cloned;
                mesh.userData.__khrBodyClonedMats = cloned;
            } else {
                const cloned = mesh.material.clone();
                mesh.material = cloned;
                mesh.userData.__khrBodyClonedMats = [cloned];
            }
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

/**
 * `FrontSide` on the live body material, including the one `SkinnedMesh` on the
 * skeleton. Head-bone children are sockets, not that mesh. `side` is read when
 * the program compiles, so a real change sets `needsUpdate`.
 */
function setBodyBackfaceCull(root: THREE.Object3D, culled: boolean): void {
    root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh || !mesh.material) return;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const mat of mats) {
            if (!mat) continue;
            if (culled) {
                if (mat.userData.__kolmoPrevSide === undefined) mat.userData.__kolmoPrevSide = mat.side;
                if (mat.side !== THREE.FrontSide) {
                    mat.side = THREE.FrontSide;
                    mat.needsUpdate = true;
                }
            } else if (mat.userData.__kolmoPrevSide !== undefined) {
                const prev = mat.userData.__kolmoPrevSide as THREE.Side;
                if (mat.side !== prev) {
                    mat.side = prev;
                    mat.needsUpdate = true;
                }
                delete mat.userData.__kolmoPrevSide;
            }
        }
    });
}

/** Head-local nasal tip for a rig that was not stamped with `Socket_Nose`. Canonical head joint is `0.88 * stature`. */
function ensureNosePivot(scene: THREE.Object3D, heightM: number): THREE.Object3D | null {
    const stamped = scene.getObjectByName("Socket_Nose");
    if (stamped) return stamped;
    const head = discoverHumanoidBones(scene)?.head ?? null;
    const headSocket = scene.getObjectByName("Socket_Head");
    const host = head ?? headSocket;
    if (!host) return null;
    const node = new THREE.Object3D();
    node.name = "Socket_Nose";
    node.userData.socketId = "Socket_Nose";
    node.userData.__kolmoSyntheticNose = true;
    const [x, y, z] = nasalTipHeadLocal(heightM, heightM * 0.88);
    if (head) node.position.set(x, y, z);
    else node.position.set(x, y - 0.045 * heightM, z - 0.045 * heightM);
    host.add(node);
    return node;
}

function disposeFirstPersonHeadCullMaterials(root: THREE.Object3D | null | undefined): void {
    if (!root) return;
    root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        const cloned = mesh.userData.__khrBodyClonedMats as THREE.Material[] | undefined;
        if (cloned) {
            if (mesh.userData.__khrBodyOrigMat) {
                mesh.material = mesh.userData.__khrBodyOrigMat as THREE.Material | THREE.Material[];
            }
            for (let i = 0; i < cloned.length; i++) {
                cloned[i]!.dispose();
            }
            delete mesh.userData.__khrBodyClonedMats;
            delete mesh.userData.__khrBodyOrigMat;
            delete mesh.userData.__khrBodyHeadMatCloned;
        }
    });
}

function measureActorBundle(bundle: KolmoAssetBundle): MeasuredActorModel {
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
    const headRoot: THREE.Object3D | null = bones?.head ?? bundle.scene.getObjectByName("Socket_Head") ?? null;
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
    readonly enableCustomGravity?: boolean;
    readonly gravityDirLerpSpeed?: number;
    readonly view: KolmoPerspectiveMode;
    readonly bundle: KolmoAssetBundle | null;
    readonly animationBundle?: KolmoAssetBundle | null;
    readonly animations?: readonly THREE.AnimationClip[];
    readonly firstPersonBody?: boolean;
    readonly rightHandIkTarget?: ActorIkTargetSource;
    readonly leftHandIkTarget?: ActorIkTargetSource;
    readonly equippedObject?: THREE.Object3D | React.RefObject<THREE.Object3D | null> | null;
    readonly fingerPose?: FingerPoseTag;
    readonly triggerSqueeze?: number | React.RefObject<number>;
    readonly ikWeight?: number;
    readonly forwardedRef: React.ForwardedRef<EcctrlHandle>;
    readonly children?: ReactNode;
}

function MountedActor({
    position,
    enableCustomGravity,
    gravityDirLerpSpeed,
    view,
    bundle,
    animationBundle,
    animations,
    firstPersonBody = false,
    rightHandIkTarget,
    leftHandIkTarget,
    equippedObject,
    fingerPose,
    triggerSqueeze,
    ikWeight = 1.0,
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
    const ikRig = useMemo(() => (bundle ? buildActorIkRig(bundle.scene) : null), [bundle]);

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
        if (!bundle || !metrics) {
            play.fpsPivotRef.current = null;
            return;
        }
        const pivot = ensureNosePivot(bundle.scene, metrics.heightM);
        play.fpsPivotRef.current = pivot;
        return () => {
            if (play.fpsPivotRef.current === pivot) play.fpsPivotRef.current = null;
            if (pivot?.userData.__kolmoSyntheticNose) pivot.parent?.remove(pivot);
        };
    }, [bundle, metrics, play.fpsPivotRef]);

    useLayoutEffect(() => {
        if (!bundle) return;
        const head = metrics?.headRoot ?? null;
        const fps = session.perspective === "fps";
        setFirstPersonHeadCull(head, fps);
        setBodyBackfaceCull(bundle.scene, fps);
        return () => {
            setFirstPersonHeadCull(head, false);
            setBodyBackfaceCull(bundle.scene, false);
        };
    }, [bundle, metrics, session.mode, session.perspective]);

    useStrictModeDispose(bundle, (b) => disposeFirstPersonHeadCullMaterials(b.scene));

    const activeHalfHeight = metrics ? actorHalfHeightForStature(metrics.heightM) : ACTOR_HALF_HEIGHT;
    const activeGroundClearance = activeHalfHeight + ACTOR_RADIUS + ACTOR_FLOAT_HEIGHT;
    // Eye above capsule center = measured model eye height (BODY_SI eye/stature ratio on this model's height) minus capsule-center height
    const activeEyeOffsetY = metrics
        ? metrics.heightM * (BODY_SI.eyeHeight / bodyStatureM(BODY_SI)) - activeGroundClearance
        : activeHalfHeight + BASE_EYE_ABOVE_HALF_HEIGHT;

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
            clips = [];
        }
        const bones = discoverHumanoidBones(bundle.scene);
        const generated = bones
            ? [...generateHumanoidLocomotionClips(bones), generateHumanoidDrivingClip(bones)]
            : [];
        const clipByName = new Map<string, THREE.AnimationClip>();
        for (const clip of generated) clipByName.set(clip.name.toLowerCase(), clip);
        for (const clip of clips) clipByName.set(clip.name.toLowerCase(), clip);
        const playable = [...clipByName.values()];
        if (playable.length === 0) return null;
        const mixer = new THREE.AnimationMixer(bundle.scene);
        const byName = new Map<string, THREE.AnimationAction>();
        for (const clip of playable) {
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

    useStrictModeDispose(animRig, (rig) => {
        rig.mixer.stopAllAction();
        if (bundle) rig.mixer.uncacheRoot(bundle.scene);
    });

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
        };
    }, [animRig]);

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
        if (ikRig && (rightHandIkTarget || leftHandIkTarget || equippedObject || fingerPose || triggerSqueeze !== undefined)) {
            stepActorIkAndFingers({
                rig: ikRig,
                rightHandTarget: rightHandIkTarget,
                leftHandTarget: leftHandIkTarget,
                equippedObject,
                fingerPose,
                triggerSqueeze,
                ikWeight,
            });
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
    const showAvatar = !isPiloting && (firstPersonBody || session.perspective !== "fps");
    const showSeatedAvatar = isPiloting && (firstPersonBody || session.perspective !== "fps");

    return (
        <>
            <Ecctrl
                ref={handleRef}
                enable={!isPiloting}
                enableCustomGravity={enableCustomGravity}
                gravityDirLerpSpeed={gravityDirLerpSpeed}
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
    props: Omit<MountedActorProps, "bundle"> & { readonly rawBundle: KolmoAssetBundle },
): React.JSX.Element {
    const { rawBundle, ...rest } = props;
    const cloned = useClonedKhrBundle(rawBundle);
    return <MountedActor {...rest} bundle={cloned} />;
}

function SrcLoadedActor(
    props: Omit<MountedActorProps, "bundle"> & { readonly src: string },
): React.JSX.Element {
    const { src, ...rest } = props;
    const asset = useKhrGlb(src, { extendLoader: registerVehicleExtensions });
    const bundle = useMemo(() => readKolmoBundle(asset), [asset]);
    return <MountedActor {...rest} bundle={bundle} />;
}

export const Actor = React.forwardRef<EcctrlHandle, ActorProps>(function Actor(
    {
        position,
        enableCustomGravity,
        gravityDirLerpSpeed,
        view = "fps",
        src,
        modelUrl,
        bundle,
        animationBundle,
        animations,
        firstPersonBody,
        rightHandIkTarget,
        leftHandIkTarget,
        equippedObject,
        fingerPose,
        triggerSqueeze,
        ikWeight,
        children,
    },
    ref,
) {
    const actorOverrideBundle = usePlayRuntimeSelector((state) => state.actorOverrideBundle);
    const resolvedSrc = actorOverrideBundle || bundle ? undefined : (src ?? modelUrl);
    const effectiveBundle =
        actorOverrideBundle ??
        (bundle !== undefined ? bundle : !resolvedSrc && !children ? getDefaultActorPersonBundle() : null);

    const ikProps = {
        enableCustomGravity,
        gravityDirLerpSpeed,
        firstPersonBody,
        rightHandIkTarget,
        leftHandIkTarget,
        equippedObject,
        fingerPose,
        triggerSqueeze,
        ikWeight,
    };

    if (effectiveBundle) {
        return (
            <ClonedBundleActor
                position={position}
                view={view}
                rawBundle={effectiveBundle}
                animationBundle={animationBundle}
                animations={animations}
                forwardedRef={ref}
                {...ikProps}
            >
                {children}
            </ClonedBundleActor>
        );
    }
    if (resolvedSrc) {
        return (
            <KolmoAssetBoundary key={resolvedSrc}>
                <SrcLoadedActor
                    position={position}
                    view={view}
                    src={resolvedSrc}
                    animationBundle={animationBundle}
                    animations={animations}
                    forwardedRef={ref}
                    {...ikProps}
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
            {...ikProps}
        >
            {children}
        </MountedActor>
    );
});
