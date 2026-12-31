import { steeringGrip } from "./people/steeringGrip.ts";
import { useKhrGlb } from "./runtime/useKhrGlb.ts";
import React, { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import * as THREE from "three";
import { BODY_MOVE_TUNE, BODY_SI, bodyEyeOffsetY, bodyRestCenterY } from "./people/bodySi.ts";
import { nasalTipHeadLocal } from "./people/skeleton.ts";
import { assertSceneIdentityWorldScale, type KolmoAssetBundle } from "./cad/bundle.ts";
import type { KolmoVehicleHandle } from "./vehicleMount.tsx";
import { applyFirstPersonIndices } from "./people/firstPersonSkin.ts";
import { fitDriverView, placeFeet, styleAvatar } from "./people/driverPose.ts";
import { doorTransition, ease } from "./ecs/doorTransition.ts";
import { isLiveRapierBody } from "@khr3/r3f/assembly";
import { readKolmoBundle, registerVehicleExtensions } from "./cad/vehicleGlb.ts";
import { useFrame, useThree } from "@react-three/fiber";
import { CameraControlsImpl } from "@pinkaphant/drei/core/CameraControls.js";
import type { EcctrlVehicleHandle } from "@pinkaphant/ecctrl/vehicle";
import { useRapier } from "@pinkaphant/react-three-rapier";

type KolmoCameraTarget = EcctrlHandle | EcctrlVehicleHandle | THREE.Object3D;

const FPS_SPHERICAL_RADIUS = 1e-4;
const MANUAL_LOOK_COOLDOWN_SEC = 1.2;
const MAX_HEAD_PIVOT_RADIUS_SQ = 0.25;
const EMPTY_COLLIDER_MESHES: THREE.Object3D[] = [];
const CC_ACTION = CameraControlsImpl.ACTION;

function isObject3DTarget(value: KolmoCameraTarget | null | undefined): value is THREE.Object3D {
    return Boolean(value && (value as THREE.Object3D).isObject3D);
}

function isVehicleTarget(value: KolmoCameraTarget | null | undefined): value is EcctrlVehicleHandle {
    return Boolean(value && !isObject3DTarget(value) && "wheelsInfo" in value && "propellersInfo" in value);
}

function readCameraTargetPose(
    target: KolmoCameraTarget,
    outOrigin: THREE.Vector3,
    outUp: THREE.Vector3,
    outForward: THREE.Vector3,
    quatScratch: THREE.Quaternion,
): boolean {
    if (isObject3DTarget(target)) {
        target.updateWorldMatrix(true, false);
        target.getWorldPosition(outOrigin);
        target.getWorldQuaternion(quatScratch);
        outUp.set(0, 1, 0);
        outForward.set(0, 0, 1).applyQuaternion(quatScratch);
        return true;
    }

    let hasPose = false;
    const body = target.body;
    if (body) {
        try {
            const t = body.translation();
            const q = body.rotation();
            outOrigin.set(t.x, t.y, t.z);
            quatScratch.set(q.x, q.y, q.z, q.w);
            outForward.set(0, 0, 1).applyQuaternion(quatScratch);
            hasPose = true;
        } catch {
            hasPose = false;
        }
    }

    if (!hasPose) {
        if (!target.currPos || !target.currQuat) return false;
        outOrigin.copy(target.currPos);
        quatScratch.copy(target.currQuat);
        outForward.set(0, 0, 1).applyQuaternion(quatScratch);
    }

    if (target.upAxis && target.upAxis.lengthSq() > 1e-8) {
        outUp.copy(target.upAxis).normalize();
    } else {
        outUp.set(0, 1, 0);
    }

    return true;
}
import {
    Ecctrl,
    EcctrlAnimationStateController,
    type EcctrlAnimationState,
    type EcctrlHandle,
} from "@pinkaphant/ecctrl";
import {
    ActorTrait,
    ActorSessionTrait,
    PilotLink,
    VehicleTrait,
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
    discoverArkitMorphMeshes,
    discoverVrmHumanoidBones,
    extractWeaponIkAnchors,
    solveTwoBoneIk,
    stepProceduralArkitIdle,
    type ArkitBlendshapeWeights,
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
export function getDefaultActorPersonBundle(): KolmoAssetBundle {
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
 * `capsuleRadius` (`0.30 m`) and `floatHeight` (`0.15 m`) fixed in SI meters (`H = 2*halfHeight + 0.75 m`).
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
    readonly steering?: { left: ReturnType<typeof steeringGrip>; right: ReturnType<typeof steeringGrip> };
    readonly fingerPoser: BodyFingerPoser;
    readonly ankleRest: { left?: THREE.Quaternion; right?: THREE.Quaternion };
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
    return { bones, steering: { left: steeringGrip(bones, "left"), right: steeringGrip(bones, "right") }, fingerPoser, leftForearmRoll, rightForearmRoll, ankleRest: { left: bones.leftFoot?.quaternion.clone(), right: bones.rightFoot?.quaternion.clone() } };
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
    /** Keep the shadow-preserving head-culled VRM body + articulated hands visible in `"fps"` perspective (`default: true`). */
    readonly firstPersonBody?: boolean;
    /** Optional world-space right-hand 2-bone IK target (`Object3D`, `Vector3`, `[x,y,z]`, or live `RefObject`). */
    readonly rightHandIkTarget?: ActorIkTargetSource;
    /** Optional world-space left-hand 2-bone IK target (`Object3D`, `Vector3`, `[x,y,z]`, or live `RefObject`). */
    readonly leftHandIkTarget?: ActorIkTargetSource;
    /** Optional equipped item (`Object3D` or `RefObject`) carrying `IK_Palm_*` / `IK_Index_*` / `IK_Thumb_*` anchors (e.g. remote, firearm). */
    readonly equippedObject?: THREE.Object3D | React.RefObject<THREE.Object3D | null> | null;
    /** Active VRM finger curl/spread preset (`"relaxed"`, `"pistol_grip"`, `"trigger_ready"`, `"open_palm"`, etc.). */
    readonly fingerPose?: FingerPoseTag;
    /** Continuous `0..1` index-finger press / trigger squeeze (`number` or live `RefObject<number>`). */
    readonly triggerSqueeze?: number | React.RefObject<number>;
    /** Blend weight (`0..1`) for 2-bone arm IK (`default: 1.0`). */
    readonly ikWeight?: number;
    readonly children?: ReactNode;
}

const ACTOR_USER_DATA = Object.freeze({ ecctrl: { excludeVehicleRay: true } });

interface MeasuredActorModel {
    readonly heightM: number;
    readonly soleOffsetY: number;
    readonly hip: THREE.Vector3;
    readonly headRoot: THREE.Object3D | null;
}

/**
 * Shadow-preserving first-person head/hair cull: disables `colorWrite` and `depthWrite` on cloned
 * per-mesh material instances under `root` so the local 1P camera never clips into eyes/hair while
 * `WebGLShadowMap` still casts the full head shadow onto the world.
 * A shared head-and-body skin is handled separately by applyFirstPersonIndices.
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

export function measureActorBundle(bundle: KolmoAssetBundle): MeasuredActorModel {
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
    const hip = hipsNode?.getWorldPosition(new THREE.Vector3()) ?? new THREE.Vector3(0, minY + heightM * 0.53, 0);
    styleAvatar(bundle.scene);
    preserveNearestTextures(bundle.scene, false);
    return {
        heightM,
        soleOffsetY: -minY,
        hip,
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

// Loaded on demand: the camera chunk imports drei names that Node cannot resolve.
const EcctrlCameraControls = lazy(async () => ({
    default: (await import("@pinkaphant/ecctrl/camera")).EcctrlCameraControls,
}));

function MountedActor({
    position,
    enableCustomGravity,
    gravityDirLerpSpeed,
    view,
    bundle,
    animationBundle,
    animations,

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
    const eyeSocket = useRef<THREE.Object3D | null>(null);
    const target = useRef<KolmoCameraTarget | null>(null);
    const activeCamera = useThree(state => state.camera);
    const canvas = useThree(state => state.renderer.domElement);
    const camRigRef = useRef({
        origin: new THREE.Vector3(),
        pivot: new THREE.Vector3(),
        eyePos: new THREE.Vector3(),
        headCenter: new THREE.Vector3(),
        up: new THREE.Vector3(0, 1, 0),
        forward: new THREE.Vector3(0, 0, 1),
        camDir: new THREE.Vector3(),
        camWant: new THREE.Vector3(),
        camCross: new THREE.Vector3(),
        prevVehicleZ: new THREE.Vector3(),
        quat: new THREE.Quaternion(),
        wasFps: session.perspective === "fps",
        wasFpsVehicle: false,
        rigInitialized: false,
        prevTarget: null as KolmoCameraTarget | null,
        lastEndAngles: null as { theta: number; phi: number } | null,
        manualLookUntil: -Infinity,
        clockSec: 0,
    });
    const input = play.input;
    useEffect(() => {
        if (!input || play.paused) return;
        const lock = (event: PointerEvent) => {
            if (event.button === 0 && event.pointerType === "mouse" && !play.playerRef.current?.targetFor(PilotLink))
                void canvas.requestPointerLock?.()?.catch(() => {});
        };
        const move = (event: MouseEvent) => {
            if (document.pointerLockElement === canvas) input.pushLook(event.movementX, event.movementY);
        };
        canvas.addEventListener("pointerdown", lock);
        document.addEventListener("mousemove", move);
        return () => {
            canvas.removeEventListener("pointerdown", lock);
            document.removeEventListener("mousemove", move);
            if (document.pointerLockElement === canvas) document.exitPointerLock();
        };
    }, [canvas, input, play.paused, play.playerRef]);
    const sessionModeRef = useRef(session.mode);
    useLayoutEffect(() => { sessionModeRef.current = session.mode; }, [session.mode]);
    const ecctrlRef = useRef<EcctrlHandle | null>(null);
    const seatedMountRef = useRef<THREE.Group>(null);
    const modelRef = useRef<THREE.Group>(null);
    const footRef = useRef<THREE.Group>(null);

    const metrics = useMemo(() => (bundle ? measureActorBundle(bundle) : null), [bundle]);
    const ikRig = useMemo(() => (bundle ? buildActorIkRig(bundle.scene) : null), [bundle]);

    useLayoutEffect(() => {
        if (!bundle || !metrics) {
            eyeSocket.current = null;
            return;
        }
        const pivot = fitDriverView(bundle.scene) ?? ensureNosePivot(bundle.scene, metrics.heightM);
        eyeSocket.current = pivot;
        return () => {
            if (eyeSocket.current === pivot) eyeSocket.current = null;
            if (pivot?.name === "DriverEye" || pivot?.userData.__kolmoSyntheticNose) pivot.removeFromParent();
        };
    }, [bundle, metrics, eyeSocket]);

    useLayoutEffect(() => {
        if (!bundle) return;
        const head = metrics?.headRoot ?? null;
        const fps = session.perspective === "fps";
        const restoreSkin = fps && head ? applyFirstPersonIndices(bundle.scene, head) : undefined;
        setFirstPersonHeadCull(head, fps);
        setBodyBackfaceCull(bundle.scene, fps);
        return () => {
            restoreSkin?.();
            setFirstPersonHeadCull(head, false);
            setBodyBackfaceCull(bundle.scene, false);
        };
    }, [bundle, metrics, session.perspective]);

    useStrictModeDispose(bundle, (b) => disposeFirstPersonHeadCullMaterials(b.scene));

    const activeHalfHeight = metrics ? actorHalfHeightForStature(metrics.heightM) : ACTOR_HALF_HEIGHT;
    const activeGroundClearance = activeHalfHeight + ACTOR_RADIUS + ACTOR_FLOAT_HEIGHT;
    // Eye above capsule center = measured model eye height (BODY_SI eye/stature ratio on this model's height) minus capsule-center height
    const activeEyeOffsetY = metrics
        ? metrics.heightM * (BODY_SI.eyeHeight / bodyStatureM(BODY_SI)) - activeGroundClearance
        : activeHalfHeight + BASE_EYE_ABOVE_HALF_HEIGHT;

    const standingHip = useMemo(() => {
        const hip = metrics?.hip.clone() ?? new THREE.Vector3();
        if (metrics) hip.y += metrics.soleOffsetY - activeGroundClearance;
        return hip;
    }, [metrics, activeGroundClearance]);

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
    const arkitMeshes = useMemo(() => (bundle ? discoverArkitMorphMeshes(bundle.scene) : []), [bundle]);
    const arkitClockRef = useRef(0);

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

    const prevModeRef = useRef(session.mode);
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
        paused: play.paused,
        ecctrlRef,
        getKeys: play.getKeys,
    });

    useFrame((_, rawDelta) => {
        const controls = play.camRef.current;
        if (controls && input) {
            const { x, y } = input.pendingLook;
            if (x || y) controls.rotate(-x * 0.0022, -y * 0.0016, false);
            input.clearLook();
        }
        const dt = rapierWorld.timestep;
        const ent = actorEnt.current;
        const perspective = (ent?.isAlive() && ent.get(ActorSessionTrait)?.perspective) || session.perspective;
        const vehicle = ent?.isAlive() ? ent.targetFor(PilotLink) : undefined;
        const data = vehicle?.isAlive() ? vehicle.get(VehicleTrait) : undefined;
        const vh = data?.handle as KolmoVehicleHandle | undefined;
        const body = vh?.body;
        const transition = doorTransition(world, ent ?? undefined);
        const amount = data ? transition?.progress ?? 1 : 0;
        const blend = ease((amount - 0.05) / 0.8);
        const mount = seatedMountRef.current, model = modelRef.current;
        if (!mount || !model) return;
        if (data && body && isLiveRapierBody(rapierWorld, body)) {
            mount.quaternion.copy(body.rotation());
            if (transition) mount.position.copy(transition.sample(data.seatOffset, standingHip));
            else mount.position.fromArray(data.seatOffset);
            mount.position.applyQuaternion(mount.quaternion).add(body.translation());
            if (transition) mount.quaternion.multiply(transition.rotation);
        } else {
            if (!footRef.current) return;
            footRef.current.getWorldPosition(mount.position);
            footRef.current.getWorldQuaternion(mount.quaternion);
        }
        if (metrics) model.position.copy(metrics.hip).negate();
        else model.position.set(0, 0, 0);
        mount.updateMatrixWorld(true);
        const drive = animRig?.drivingAction;
        const idle = animRig?.stateMap.IDLE;
        if (animRig && drive && drive !== idle && (data || prevModeRef.current !== "foot")) {
            if (data && prevModeRef.current === "foot") {
                animRig.mixer.stopAllAction();
                idle?.reset().play();
                drive.reset().play();
            }
            // The generated driving loop rocks the spine with every breath.
            // Hold its neutral pose in first person, keeping hand/foot IK live.
            if (drive.getClip().name === "Driving_Loop") {
                drive.paused = !!data && perspective === "fps";
                if (drive.paused) drive.time = 0;
            }
            drive.setEffectiveWeight(blend);
            idle?.setEffectiveWeight(1 - blend);
            if (!data) drive.stop();
            activeActionRef.current = data ? drive : idle ?? null;
        }
        prevModeRef.current = data ? (data.isFlight ? "flight" : "car") : "foot";
        ikRig?.steering?.left?.restore();
        ikRig?.steering?.right?.restore();
        animRig?.mixer.update(dt);
        if(ikRig && transition && vh) {
            const latch=vh.driverHandle;
            if(latch?.parent) {
                const pull=ease(transition.elapsed/.12)*(1-ease((transition.elapsed-.28)/.32));
                const close=ease((transition.elapsed-.73)/.2)*(1-ease((transition.elapsed-1)/.2));
                const weight=amount<.5?Math.max(pull,close):0;
                if(weight>0)stepActorIkAndFingers({rig:ikRig,rightHandTarget:latch,ikWeight:weight,fingerWeight:weight,fingerPose:"forend_vertical"});
            }
        }
        const vehicleLeftHand = vh?.handSockets?.left;
        const vehicleRightHand = vh?.handSockets?.right;
        const reach = ease((amount - 0.55) / 0.45);
        if (ikRig && vh?.footSockets && vh.chassisVisual && amount > 0)
            placeFeet(ikRig, vh.footSockets, mount, amount, vh.chassisVisual, data?.bundle);
        if (arkitMeshes.length > 0 && bundle && bundle.scene.userData?.__kolmoArkitAutoIdle === true) {
            arkitClockRef.current += dt;
            const baseWeights = bundle.scene.userData?.__kolmoArkitWeights as ArkitBlendshapeWeights | undefined;
            stepProceduralArkitIdle(arkitMeshes, arkitClockRef.current, baseWeights);
        }
        if (ikRig?.steering?.left && ikRig.steering.right && vh?.steeringWheel &&
            vehicleLeftHand && vehicleRightHand && !rightHandIkTarget && !leftHandIkTarget &&
            !equippedObject && !fingerPose && triggerSqueeze === undefined) {
            ikRig.steering.left.apply(vehicleLeftHand, reach);
            ikRig.steering.right.apply(vehicleRightHand, reach);
        } else {
            const activeRightHand = rightHandIkTarget ?? vehicleRightHand;
            const activeLeftHand = leftHandIkTarget ?? vehicleLeftHand;
            const activeFingerPose: FingerPoseTag | undefined =
                fingerPose ?? (vehicleLeftHand || vehicleRightHand ? "forend_vertical" : undefined);
            if (ikRig && (activeRightHand || activeLeftHand || equippedObject || activeFingerPose || triggerSqueeze !== undefined)) {
                stepActorIkAndFingers({
                    rig: ikRig,
                    rightHandTarget: activeRightHand,
                    leftHandTarget: activeLeftHand,
                    equippedObject,
                    fingerPose: activeFingerPose,
                    triggerSqueeze,
                    ikWeight: data ? reach : ikWeight,
                    fingerWeight: data ? reach : 1,
                });
            }
            if (!data && ikRig) {
                const grip = play.getViewModelSocket("Socket_Hand_R");
                if (grip?.visible && grip.children[0]?.visible)
                    stepActorIkAndFingers({rig:ikRig,rightHandTarget:grip,fingerPose:"pistol_grip",equippedObject:grip.children[0]});
            }
        }

        // Read the eye only after this frame's seat transform, animation and IK.
        // During the crossing the driver is still moving relative to the car.
        target.current = transition ? seatedMountRef.current : vh ?? ecctrlRef.current;
        if (controls) {
            const s = camRigRef.current;
            const camDt = Number.isFinite(rawDelta) && rawDelta > 0 ? Math.min(rawDelta, 0.1) : 0;
            s.clockSec += camDt;
            const currentTarget = target.current;
            const isVehicle = isVehicleTarget(currentTarget);
            const fps = perspective === "fps";
            const targetChanged = s.prevTarget !== currentTarget;
            const enteredVehicle = targetChanged && isVehicle;
            if (targetChanged) s.wasFpsVehicle = false;

            const sphericalEnd = (controls as unknown as { _sphericalEnd?: THREE.Spherical })._sphericalEnd;
            const endTheta = sphericalEnd ? sphericalEnd.theta : controls.azimuthAngle;
            const endPhi = sphericalEnd ? sphericalEnd.phi : controls.polarAngle;
            const externalAngleChange =
                s.lastEndAngles !== null &&
                (Math.abs(endTheta - s.lastEndAngles.theta) > 1e-5 ||
                    Math.abs(endPhi - s.lastEndAngles.phi) > 1e-5);
            const isDraggingLook = controls.currentAction !== CC_ACTION.NONE || externalAngleChange;
            if (targetChanged) s.manualLookUntil = -Infinity;
            else if (isDraggingLook) s.manualLookUntil = s.clockSec + MANUAL_LOOK_COOLDOWN_SEC;
            const inManualCooldown = s.clockSec < s.manualLookUntil;

            const resolvedTpsMin = isVehicle ? 5 : 1.5;
            const resolvedTpsMax = 14;
            const resolvedTpsDist = isVehicle ? 8 : 3.2;

            if (fps) {
                controls.smoothTime = 0;
                controls.draggingSmoothTime = 0.0001;
                controls.minDistance = FPS_SPHERICAL_RADIUS;
                controls.maxDistance = FPS_SPHERICAL_RADIUS;
                if (controls.colliderMeshes !== EMPTY_COLLIDER_MESHES) {
                    controls.colliderMeshes = EMPTY_COLLIDER_MESHES;
                }
                controls.dollyTo(FPS_SPHERICAL_RADIUS, false);
            } else {
                controls.clearEyePosition();
                controls.smoothTime = 0.08;
                controls.draggingSmoothTime = 0.025;
                controls.minDistance = Math.max(FPS_SPHERICAL_RADIUS, resolvedTpsMin);
                controls.maxDistance = Math.max(controls.minDistance, resolvedTpsMax);
                if (controls.colliderMeshes !== play.cameraColliderMeshes) {
                    controls.colliderMeshes = play.cameraColliderMeshes;
                }
                if (s.wasFps || !s.rigInitialized || targetChanged) {
                    const nextDist = s.wasFps || targetChanged ? resolvedTpsDist : Math.max(controls.distance, resolvedTpsMin);
                    controls.dollyTo(nextDist, false);
                } else if (controls.distance < resolvedTpsMin) {
                    controls.dollyTo(resolvedTpsMin, true);
                }
            }

            controls.touches.one = CC_ACTION.TOUCH_ROTATE;
            controls.touches.two = fps ? CC_ACTION.NONE : CC_ACTION.TOUCH_DOLLY;
            controls.touches.three = CC_ACTION.NONE;
            if (controls.mouseButtons.right === CC_ACTION.TRUCK) {
                controls.mouseButtons.right = CC_ACTION.ROTATE;
            }

            if (currentTarget) {
                // Walking uses a fixed eye height on the ecctrl capsule. The animated
                // head can breathe and turn without moving the player's viewpoint.
                // Seat transitions and cockpits still follow this frame's posed eye.
                const eye = fps && (isVehicle || transition) ? eyeSocket.current : null;
                if (
                    readCameraTargetPose(
                        currentTarget,
                        s.origin,
                        s.up,
                        s.forward,
                        s.quat,
                    )
                ) {
                    if (fps) {
                        if (eye) {
                            eye.updateWorldMatrix(true, false);
                            eye.getWorldPosition(s.eyePos);
                        } else {
                            s.eyePos.copy(s.origin).addScaledVector(s.up, activeEyeOffsetY);
                        }
                        s.pivot.copy(s.eyePos);
                        activeCamera.up.copy(s.up);
                    } else {
                        const resolvedTpsOffset = isVehicle ? 1.0 : 0.5;
                        s.pivot.copy(s.origin).addScaledVector(s.up, resolvedTpsOffset);
                        if (camDt > 0) activeCamera.up.lerp(s.up, 1 - Math.exp(-camDt / 0.15)).normalize();
                        else activeCamera.up.copy(s.up);
                    }

                    controls.moveTo(s.pivot.x, s.pivot.y, s.pivot.z, false);
                    controls.setUp(activeCamera.up);

                    if (isVehicle) {
                        if (enteredVehicle && !isDraggingLook) {
                            activeCamera.getWorldDirection(s.camDir).projectOnPlane(s.up).normalize();
                            s.camWant.copy(s.forward).projectOnPlane(s.up).normalize();
                            if (s.camDir.lengthSq() > 1e-6 && s.camWant.lengthSq() > 1e-6) {
                                s.camCross.crossVectors(s.camDir, s.camWant);
                                const dot = THREE.MathUtils.clamp(s.camDir.dot(s.camWant), -1, 1);
                                const angle = Math.atan2(s.camCross.dot(s.up), dot);
                                if (Math.abs(angle) > 1e-6) controls.rotate(angle, 0, false);
                            }
                        }

                        if (fps) {
                            if (!s.wasFpsVehicle) {
                                s.prevVehicleZ.copy(s.forward);
                                s.wasFpsVehicle = true;
                            } else {
                                s.camDir.copy(s.prevVehicleZ).projectOnPlane(s.up).normalize();
                                s.camWant.copy(s.forward).projectOnPlane(s.up).normalize();
                                if (s.camDir.lengthSq() > 1e-6 && s.camWant.lengthSq() > 1e-6) {
                                    s.camCross.crossVectors(s.camDir, s.camWant);
                                    const dot = THREE.MathUtils.clamp(s.camDir.dot(s.camWant), -1, 1);
                                    const angle = Math.atan2(s.camCross.dot(s.up), dot);
                                    if (Math.abs(angle) > 1e-6) controls.rotate(angle, 0, false);
                                }
                                s.prevVehicleZ.copy(s.forward);
                            }
                        } else {
                            s.wasFpsVehicle = false;
                            if (!enteredVehicle && controls.currentAction === CC_ACTION.NONE && !isDraggingLook && !inManualCooldown && camDt > 0) {
                                activeCamera.getWorldDirection(s.camDir).projectOnPlane(s.up).normalize();
                                s.camWant.copy(s.forward).projectOnPlane(s.up).normalize();
                                if (s.camDir.lengthSq() > 1e-6 && s.camWant.lengthSq() > 1e-6) {
                                    s.camCross.crossVectors(s.camDir, s.camWant);
                                    const dot = THREE.MathUtils.clamp(s.camDir.dot(s.camWant), -1, 1);
                                    const angle = Math.atan2(s.camCross.dot(s.up), dot);
                                    if (Math.abs(angle) > 1e-6) controls.rotate(angle * (1 - Math.exp(-5 * camDt)), 0, false);
                                }
                            }
                        }
                    } else {
                        s.wasFpsVehicle = false;
                    }

                    controls.update(0);

                    if (fps) {
                        if (eye && eye.parent && !(eye.parent as THREE.Scene).isScene) {
                            eye.parent.getWorldPosition(s.headCenter);
                            const pivotDistSq = s.eyePos.distanceToSquared(s.headCenter);
                            if (pivotDistSq > 1e-8 && pivotDistSq < MAX_HEAD_PIVOT_RADIUS_SQ) {
                                s.camDir.copy(s.forward).projectOnPlane(s.up).normalize();
                                activeCamera.getWorldDirection(s.camWant).projectOnPlane(s.up).normalize();
                                if (s.camDir.lengthSq() > 1e-6 && s.camWant.lengthSq() > 1e-6) {
                                    s.camCross.crossVectors(s.camDir, s.camWant);
                                    const dot = THREE.MathUtils.clamp(s.camDir.dot(s.camWant), -1, 1);
                                    const yaw = Math.atan2(s.camCross.dot(s.up), dot);
                                    s.eyePos.sub(s.headCenter).applyAxisAngle(s.up, yaw).add(s.headCenter);
                                }
                            }
                        }
                        controls.setEyePosition(s.eyePos);
                        activeCamera.updateMatrixWorld();
                    }
                }
            } else if (fps) {
                controls.update(0);
                controls.getTarget(s.eyePos);
                controls.setEyePosition(s.eyePos);
                activeCamera.updateMatrixWorld();
            }

            s.lastEndAngles = {
                theta: sphericalEnd ? sphericalEnd.theta : controls.azimuthAngle,
                phi: sphericalEnd ? sphericalEnd.phi : controls.polarAngle,
            };
            s.wasFps = fps;
            s.prevTarget = currentTarget;
            s.rigInitialized = true;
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
            const extCleanup = assignHandle(forwardedRef, handle);
            const entCleanup = actorEnt.attachRef(handle);
            if (!handle) return;
            return () => {
                if (ecctrlRef.current === handle) ecctrlRef.current = null;
                if (play.actorRef.current === handle) play.actorRef.current = null;
                if (extCleanup) extCleanup();
                else assignHandle(forwardedRef, null);
                entCleanup?.();
            };
        },
        [forwardedRef, actorEnt, play.actorRef],
    );

    const walkingSpawn = actorEnt.current?.get(ActorTrait)?.walkingSpawn;
    return (
        <>
            {session.mode === "foot" && <Ecctrl
                ref={handleRef}
                enable={!play.paused}
                enableCustomGravity={enableCustomGravity}
                gravityDirLerpSpeed={gravityDirLerpSpeed}
                lockForward={session.perspective === "fps"}
                groundDetection="shapeCast"
                position={walkingSpawn?.position ?? position}
                {...(walkingSpawn && {
                    quaternion: walkingSpawn.quaternion,
                    linearVelocity: walkingSpawn.linearVelocity,
                })}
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
                        enabled={!play.paused}
                        onChange={handleAnimStateChange}
                    />
                ) : null}
                <group ref={footRef} position={standingHip} />
            </Ecctrl>}
            <Suspense fallback={null}>
                <EcctrlCameraControls
                    ref={play.camRef}
                    makeDefault
                    azimuthRotateSpeed={canvas.clientHeight * 0.0022 / (2 * Math.PI)}
                    polarRotateSpeed={canvas.clientHeight * 0.0016 / (2 * Math.PI)}
                    minPolarAngle={0.1}
                    maxPolarAngle={Math.PI - 0.1}
                />
            </Suspense>
            <group ref={seatedMountRef} name="ActorRig">
                <group ref={modelRef}>
                    {children ?? (bundle ? <primitive object={bundle.scene} dispose={null} /> : null)}
                </group>
            </group>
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
