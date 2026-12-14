import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { disposeObjectTree } from "../cad/index.ts";
import type { VrmHumanoidBoneName } from "./types.ts";

/**
 * Canonical mapping from `@pinkaphant/ecctrl`'s `AnimationLibrary.glb` deform bones
 * (after Three.js `GLTFLoader` strips `.` from node names) onto `VrmHumanoidBoneName`.
 */
export const DEF_TO_HUMANOID_ROLE: ReadonlyArray<readonly [string, VrmHumanoidBoneName]> = [
    ["DEF-hips", "hips"],
    ["DEF-spine001", "spine"],
    ["DEF-spine002", "chest"],
    ["DEF-spine003", "upperChest"],
    ["DEF-neck", "neck"],
    ["DEF-head", "head"],
    ["DEF-shoulderL", "leftShoulder"],
    ["DEF-upper_armL", "leftUpperArm"],
    ["DEF-forearmL", "leftLowerArm"],
    ["DEF-handL", "leftHand"],
    ["DEF-thumb01L", "leftThumbMetacarpal"],
    ["DEF-thumb02L", "leftThumbProximal"],
    ["DEF-thumb03L", "leftThumbDistal"],
    ["DEF-f_index01L", "leftIndexProximal"],
    ["DEF-f_index02L", "leftIndexIntermediate"],
    ["DEF-f_index03L", "leftIndexDistal"],
    ["DEF-f_middle01L", "leftMiddleProximal"],
    ["DEF-f_middle02L", "leftMiddleIntermediate"],
    ["DEF-f_middle03L", "leftMiddleDistal"],
    ["DEF-f_ring01L", "leftRingProximal"],
    ["DEF-f_ring02L", "leftRingIntermediate"],
    ["DEF-f_ring03L", "leftRingDistal"],
    ["DEF-f_pinky01L", "leftLittleProximal"],
    ["DEF-f_pinky02L", "leftLittleIntermediate"],
    ["DEF-f_pinky03L", "leftLittleDistal"],
    ["DEF-shoulderR", "rightShoulder"],
    ["DEF-upper_armR", "rightUpperArm"],
    ["DEF-forearmR", "rightLowerArm"],
    ["DEF-handR", "rightHand"],
    ["DEF-thumb01R", "rightThumbMetacarpal"],
    ["DEF-thumb02R", "rightThumbProximal"],
    ["DEF-thumb03R", "rightThumbDistal"],
    ["DEF-f_index01R", "rightIndexProximal"],
    ["DEF-f_index02R", "rightIndexIntermediate"],
    ["DEF-f_index03R", "rightIndexDistal"],
    ["DEF-f_middle01R", "rightMiddleProximal"],
    ["DEF-f_middle02R", "rightMiddleIntermediate"],
    ["DEF-f_middle03R", "rightMiddleDistal"],
    ["DEF-f_ring01R", "rightRingProximal"],
    ["DEF-f_ring02R", "rightRingIntermediate"],
    ["DEF-f_ring03R", "rightRingDistal"],
    ["DEF-f_pinky01R", "rightLittleProximal"],
    ["DEF-f_pinky02R", "rightLittleIntermediate"],
    ["DEF-f_pinky03R", "rightLittleDistal"],
    ["DEF-thighL", "leftUpperLeg"],
    ["DEF-shinL", "leftLowerLeg"],
    ["DEF-footL", "leftFoot"],
    ["DEF-toeL", "leftToes"],
    ["DEF-thighR", "rightUpperLeg"],
    ["DEF-shinR", "rightLowerLeg"],
    ["DEF-footR", "rightFoot"],
    ["DEF-toeR", "rightToes"],
];

interface ParsedAnimationLibrary {
    readonly scene: THREE.Object3D;
    readonly clips: readonly THREE.AnimationClip[];
    readonly sourceBonesByRole: ReadonlyMap<VrmHumanoidBoneName, THREE.Object3D>;
    readonly sourceRestQuatInvByRole: ReadonlyMap<VrmHumanoidBoneName, THREE.Quaternion>;
    readonly sourceHipsBone: THREE.Object3D;
    readonly sourceHipsRestWorldPos: THREE.Vector3;
}

export interface RetargetAnimationLibraryOptions {
    /** Binary `.glb` buffer of the source `AnimationLibrary` clip pack. */
    readonly buffer?: ArrayBuffer;
    /** Optional async buffer loader (injected by caller when loading from disk or network). */
    readonly loadBuffer?: () => Promise<ArrayBuffer | null>;
}

function buildParsedLibraryFromScene(
    scene: THREE.Object3D,
    clips: readonly THREE.AnimationClip[],
): ParsedAnimationLibrary | null {
    scene.updateMatrixWorld(true);
    const sourceBonesByRole = new Map<VrmHumanoidBoneName, THREE.Object3D>();
    const sourceRestQuatInvByRole = new Map<VrmHumanoidBoneName, THREE.Quaternion>();

    for (const [defName, role] of DEF_TO_HUMANOID_ROLE) {
        const node = scene.getObjectByName(defName) ?? scene.getObjectByName(role);
        if (!node) continue;
        sourceBonesByRole.set(role, node);
        const wq = node.getWorldQuaternion(new THREE.Quaternion()).normalize().invert();
        sourceRestQuatInvByRole.set(role, wq);
    }

    const sourceHipsBone = sourceBonesByRole.get("hips");
    if (!sourceHipsBone) return null;
    const sourceHipsRestWorldPos = sourceHipsBone.getWorldPosition(new THREE.Vector3());

    return {
        scene,
        clips,
        sourceBonesByRole,
        sourceRestQuatInvByRole,
        sourceHipsBone,
        sourceHipsRestWorldPos,
    };
}

function collectOrderedTargetNodes(
    root: THREE.Object3D,
    bones: Partial<Record<VrmHumanoidBoneName, THREE.Bone>>,
): Array<{ role: VrmHumanoidBoneName; bone: THREE.Bone }> {
    const roleByBone = new Map<THREE.Object3D, VrmHumanoidBoneName>();
    for (const [, role] of DEF_TO_HUMANOID_ROLE) {
        const b = bones[role];
        if (b) roleByBone.set(b, role);
    }
    const ordered: Array<{ role: VrmHumanoidBoneName; bone: THREE.Bone }> = [];
    root.traverse((obj) => {
        const role = roleByBone.get(obj);
        if (role) ordered.push({ role, bone: obj as THREE.Bone });
    });
    return ordered;
}

function sampleClipTimestamps(clip: THREE.AnimationClip): Float32Array {
    let bestTimes: ArrayLike<number> | null = null;
    for (const track of clip.tracks) {
        if (!bestTimes || track.times.length > bestTimes.length) {
            bestTimes = track.times;
        }
    }
    if (!bestTimes || bestTimes.length === 0) return new Float32Array([0]);
    return new Float32Array(bestTimes);
}

function retargetFromParsedLibrary(
    lib: ParsedAnimationLibrary,
    targetRoot: THREE.Object3D,
    targetBones: Partial<Record<VrmHumanoidBoneName, THREE.Bone>>,
): THREE.AnimationClip[] | null {
    targetRoot.updateMatrixWorld(true);
    const orderedTargets = collectOrderedTargetNodes(targetRoot, targetBones);
    if (orderedTargets.length === 0) return null;

    const targetRestWorldQuat = new Map<THREE.Object3D, THREE.Quaternion>();
    targetRoot.traverse((obj) => {
        targetRestWorldQuat.set(obj, obj.getWorldQuaternion(new THREE.Quaternion()).normalize());
    });

    const targetHips = targetBones.hips;
    const targetHipsRestWorldPos = targetHips
        ? targetHips.getWorldPosition(new THREE.Vector3())
        : new THREE.Vector3(0, 0.92, 0);
    const targetHipsParent = targetHips?.parent ?? targetRoot;
    const targetHipsParentRestWorldPos = targetHipsParent.getWorldPosition(new THREE.Vector3());
    const targetHipsParentRestWorldQuatInv = targetHipsParent
        .getWorldQuaternion(new THREE.Quaternion())
        .normalize()
        .invert();
    const hipScale =
        lib.sourceHipsRestWorldPos.y > 0.2
            ? targetHipsRestWorldPos.y / lib.sourceHipsRestWorldPos.y
            : 1.0;

    const savedLocal = new Map<THREE.Object3D, { p: THREE.Vector3; q: THREE.Quaternion; s: THREE.Vector3 }>();
    lib.scene.traverse((o) => {
        savedLocal.set(o, { p: o.position.clone(), q: o.quaternion.clone(), s: o.scale.clone() });
    });
    const restoreSourceRest = () => {
        for (const [o, trs] of savedLocal) {
            o.position.copy(trs.p);
            o.quaternion.copy(trs.q);
            o.scale.copy(trs.s);
        }
        lib.scene.updateMatrixWorld(true);
    };

    const mixer = new THREE.AnimationMixer(lib.scene);
    const srcWorldQuat = new THREE.Quaternion();
    const deltaWorldQuat = new THREE.Quaternion();
    const desiredWorldQuat = new THREE.Quaternion();
    const parentWorldQuatInv = new THREE.Quaternion();
    const localQuat = new THREE.Quaternion();
    const srcHipsWorldPos = new THREE.Vector3();
    const desiredHipsLocalPos = new THREE.Vector3();
    const currentWorldQuatByNode = new Map<THREE.Object3D, THREE.Quaternion>();

    const outClips: THREE.AnimationClip[] = [];

    for (const srcClip of lib.clips) {
        restoreSourceRest();
        const times = sampleClipTimestamps(srcClip);
        const nFrames = times.length;
        const quatBuffers = orderedTargets.map(() => new Float32Array(nFrames * 4));
        const hipsPosBuffer = targetHips ? new Float32Array(nFrames * 3) : null;

        const action = mixer.clipAction(srcClip);
        action.reset();
        action.setLoop(THREE.LoopOnce, 1);
        action.clampWhenFinished = true;
        action.play();

        for (let f = 0; f < nFrames; f++) {
            mixer.setTime(times[f]!);
            lib.scene.updateMatrixWorld(true);
            currentWorldQuatByNode.clear();

            if (targetHips && hipsPosBuffer) {
                lib.sourceHipsBone.getWorldPosition(srcHipsWorldPos);
                desiredHipsLocalPos
                    .subVectors(srcHipsWorldPos, lib.sourceHipsRestWorldPos)
                    .multiplyScalar(hipScale)
                    .add(targetHipsRestWorldPos)
                    .sub(targetHipsParentRestWorldPos)
                    .applyQuaternion(targetHipsParentRestWorldQuatInv);
                hipsPosBuffer[f * 3] = desiredHipsLocalPos.x;
                hipsPosBuffer[f * 3 + 1] = desiredHipsLocalPos.y;
                hipsPosBuffer[f * 3 + 2] = desiredHipsLocalPos.z;
            }

            for (let bIdx = 0; bIdx < orderedTargets.length; bIdx++) {
                const { role, bone } = orderedTargets[bIdx]!;
                const srcNode = lib.sourceBonesByRole.get(role);
                const srcRestInv = lib.sourceRestQuatInvByRole.get(role);
                const tgtRestWorld = targetRestWorldQuat.get(bone)!;

                if (srcNode && srcRestInv) {
                    srcNode.getWorldQuaternion(srcWorldQuat).normalize();
                    deltaWorldQuat.multiplyQuaternions(srcWorldQuat, srcRestInv).normalize();
                    desiredWorldQuat.multiplyQuaternions(deltaWorldQuat, tgtRestWorld).normalize();
                } else {
                    desiredWorldQuat.copy(tgtRestWorld);
                }

                currentWorldQuatByNode.set(bone, desiredWorldQuat.clone());

                let ancestor: THREE.Object3D | null = bone.parent;
                const unmappedChain: THREE.Object3D[] = [];
                let ancestorWorldQuat: THREE.Quaternion | undefined;
                while (ancestor) {
                    const hit = currentWorldQuatByNode.get(ancestor);
                    if (hit) {
                        ancestorWorldQuat = hit;
                        break;
                    }
                    unmappedChain.push(ancestor);
                    ancestor = ancestor.parent;
                }
                const parentWorld = ancestorWorldQuat ? ancestorWorldQuat.clone() : new THREE.Quaternion();
                for (let k = unmappedChain.length - 1; k >= 0; k--) {
                    parentWorld.multiply(unmappedChain[k]!.quaternion);
                }
                currentWorldQuatByNode.set(bone.parent ?? targetRoot, parentWorld);

                parentWorldQuatInv.copy(parentWorld).normalize().invert();
                localQuat.multiplyQuaternions(parentWorldQuatInv, desiredWorldQuat).normalize();

                const buf = quatBuffers[bIdx]!;
                // Enforce shortest-arc quaternion sign continuity across frames so linear slerp never flips 360°
                if (f > 0) {
                    const prevOff = (f - 1) * 4;
                    const dot =
                        buf[prevOff]! * localQuat.x +
                        buf[prevOff + 1]! * localQuat.y +
                        buf[prevOff + 2]! * localQuat.z +
                        buf[prevOff + 3]! * localQuat.w;
                    if (dot < 0) {
                        localQuat.x = -localQuat.x;
                        localQuat.y = -localQuat.y;
                        localQuat.z = -localQuat.z;
                        localQuat.w = -localQuat.w;
                    }
                }
                buf[f * 4] = localQuat.x;
                buf[f * 4 + 1] = localQuat.y;
                buf[f * 4 + 2] = localQuat.z;
                buf[f * 4 + 3] = localQuat.w;
            }
        }

        action.stop();
        mixer.uncacheAction(srcClip, lib.scene);

        const tracks: THREE.KeyframeTrack[] = [];
        if (targetHips && hipsPosBuffer) {
            tracks.push(new THREE.VectorKeyframeTrack(`${targetHips.name}.position`, times, hipsPosBuffer));
        }
        for (let bIdx = 0; bIdx < orderedTargets.length; bIdx++) {
            const { bone } = orderedTargets[bIdx]!;
            tracks.push(new THREE.QuaternionKeyframeTrack(`${bone.name}.quaternion`, times, quatBuffers[bIdx]!));
        }
        outClips.push(new THREE.AnimationClip(srcClip.name, srcClip.duration, tracks));
    }

    restoreSourceRest();
    mixer.uncacheRoot(lib.scene);

    if (!outClips.some((c) => c.name === "Jump_Fall")) {
        const jumpLoop = outClips.find((c) => c.name === "Jump_Loop");
        if (jumpLoop) {
            const alias = jumpLoop.clone();
            alias.name = "Jump_Fall";
            outClips.push(alias);
        }
    }

    return outClips;
}

/**
 * Retargets keyframed clips from an in-memory deform rig (`DEF-*` or canonical VRM bone names)
 * onto any target skeleton using top-down world-delta quaternion retargeting:
 *   ΔQ_s(t) = Q_s(t) · Q_{s,rest}^{-1}
 *   W_b(t)  = ΔQ_s(t) · W_{b,rest}
 *   q_b(t)  = W_{parent(b)}(t)^{-1} · W_b(t)
 * Preserves exact T-pose identity at frame 0 regardless of bone-roll convention
 * (X-along-bone, Y-along-bone, or VRM 1.0 identity world quaternions) and resolves Z-up root offsets.
 */
export function retargetAnimationLibraryFromScene(
    sourceScene: THREE.Object3D,
    sourceClips: readonly THREE.AnimationClip[],
    targetRoot: THREE.Object3D,
    targetBones: Partial<Record<VrmHumanoidBoneName, THREE.Bone>>,
): THREE.AnimationClip[] | null {
    const lib = buildParsedLibraryFromScene(sourceScene, sourceClips);
    if (!lib) return null;
    return retargetFromParsedLibrary(lib, targetRoot, targetBones);
}

/**
 * Parses a binary `AnimationLibrary.glb` `ArrayBuffer` (with Meshopt support) and retargets
 * all clips onto `targetRoot` / `targetBones` headlessly (zero DOM/fetch).
 */
export async function retargetAnimationLibraryFromGlb(
    buffer: ArrayBuffer,
    targetRoot: THREE.Object3D,
    targetBones: Partial<Record<VrmHumanoidBoneName, THREE.Bone>>,
): Promise<THREE.AnimationClip[] | null> {
    await MeshoptDecoder.ready;
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    const gltf = await loader.parseAsync(buffer.slice(0), "");
    try {
        return retargetAnimationLibraryFromScene(gltf.scene, gltf.animations, targetRoot, targetBones);
    } finally {
        disposeObjectTree(gltf.scene);
    }
}

/**
 * Headless retargeting entry point for `@pinkaphant/ecctrl`'s `AnimationLibrary.glb`:
 * consumes an explicit `buffer` or caller-provided `loadBuffer` callback (zero DOM/fetch leaks).
 */
export async function retargetEcctrlAnimationLibrary(
    targetRoot: THREE.Object3D,
    targetBones: Partial<Record<VrmHumanoidBoneName, THREE.Bone>>,
    options?: RetargetAnimationLibraryOptions,
): Promise<THREE.AnimationClip[] | null> {
    const buffer = options?.buffer ?? (options?.loadBuffer ? await options.loadBuffer() : null);
    if (!buffer) return null;
    return retargetAnimationLibraryFromGlb(buffer, targetRoot, targetBones);
}
