import * as THREE from "three";

export const ECCTRL_LOCOMOTION_CLIP_NAMES = [
    "Idle_Loop",
    "Walk_Loop",
    "Jog_Fwd_Loop",
    "Jump_Start",
    "Jump_Loop",
    "Jump_Fall",
    "Jump_Land",
] as const;

export type EcctrlLocomotionClipName = (typeof ECCTRL_LOCOMOTION_CLIP_NAMES)[number];

export type HumanoidBoneName =
    | "hips"
    | "spine"
    | "chest"
    | "upperChest"
    | "neck"
    | "head"
    | "leftUpperLeg"
    | "leftLowerLeg"
    | "leftFoot"
    | "rightUpperLeg"
    | "rightLowerLeg"
    | "rightFoot"
    | "leftUpperArm"
    | "leftLowerArm"
    | "rightUpperArm"
    | "rightLowerArm";

const HUMANOID_BONE_ALIASES: ReadonlyArray<readonly [HumanoidBoneName, readonly string[]]> = [
    ["hips", ["hips", "pelvis"]],
    ["spine", ["spine", "spine1"]],
    ["chest", ["chest", "spine2"]],
    ["upperChest", ["upperchest", "spine3"]],
    ["neck", ["neck"]],
    ["head", ["head"]],
    ["leftUpperLeg", ["leftupperleg", "leftupleg", "thigh_l", "upperleg_l"]],
    ["leftLowerLeg", ["leftlowerleg", "leftleg", "calf_l", "shin_l", "lowerleg_l"]],
    ["leftFoot", ["leftfoot", "foot_l"]],
    ["rightUpperLeg", ["rightupperleg", "rightupleg", "thigh_r", "upperleg_r"]],
    ["rightLowerLeg", ["rightlowerleg", "rightleg", "calf_r", "shin_r", "lowerleg_r"]],
    ["rightFoot", ["rightfoot", "foot_r"]],
    ["leftUpperArm", ["leftupperarm", "leftarm", "upperarm_l", "upper_arm_l"]],
    ["leftLowerArm", ["leftlowerarm", "leftforearm", "forearm_l", "lowerarm_l", "lower_arm_l"]],
    ["rightUpperArm", ["rightupperarm", "rightarm", "upperarm_r", "upper_arm_r"]],
    ["rightLowerArm", ["rightlowerarm", "rightforearm", "forearm_r", "lowerarm_r", "lower_arm_r"]],
];

const ALIAS_LOOKUP = new Map<string, HumanoidBoneName>();
for (const [canonical, aliases] of HUMANOID_BONE_ALIASES) {
    for (const alias of aliases) {
        ALIAS_LOOKUP.set(alias, canonical);
    }
}

function normalizeBoneName(rawName: string): string {
    let s = rawName.trim().toLowerCase();
    s = s.replace(/^[^:]+:/, "");
    s = s.replace(/^[a-z0-9_]+rig(?=hips|spine|chest|neck|head|left|right|arm|leg|foot|hand|toe|shoulder)/, "");
    s = s.replace(/^armature_/, "");
    s = s.replace(/^def[-_]/, "");
    s = s.replace(/^j_bip_c_/, "");
    s = s.replace(/^j_bip_l_/, "left");
    s = s.replace(/^j_bip_r_/, "right");
    s = s.replace(/^spine\.0*1$/, "spine1");
    s = s.replace(/^spine\.0*2$/, "spine2");
    s = s.replace(/^spine\.0*3$/, "spine3");
    s = s.replace(/\.(l|r)$/, "_$1");
    return s;
}

/**
 * Discovers standard VRM / humanoid skeleton bones on `root`.
 * Returns `null` unless at least `hips`, `leftUpperLeg`, and `rightUpperLeg` are present.
 */
export function discoverHumanoidBones(
    root: THREE.Object3D,
): Partial<Record<HumanoidBoneName, THREE.Bone>> | null {
    const bones: Partial<Record<HumanoidBoneName, THREE.Bone>> = {};
    root.traverse((obj) => {
        const bone = obj as THREE.Bone;
        if (!bone.isBone) return;
        const canonical = ALIAS_LOOKUP.get(normalizeBoneName(bone.name));
        if (canonical && !bones[canonical]) {
            bones[canonical] = bone;
        }
    });
    if (!bones.hips || !bones.leftUpperLeg || !bones.rightUpperLeg) {
        return null;
    }
    return bones;
}

const _q = new THREE.Quaternion();
const _qSwing = new THREE.Quaternion();
const _qDrop = new THREE.Quaternion();
const _qDelta = new THREE.Quaternion();
const _qParentInv = new THREE.Quaternion();
const _qBoneWorld = new THREE.Quaternion();
const _vUp = new THREE.Vector3();
const _vLo = new THREE.Vector3();
const _e = new THREE.Euler(0, 0, 0, "XYZ");

function quatTrackFromQuats(
    boneName: string,
    times: number[],
    quats: Array<[number, number, number, number]>,
): THREE.QuaternionKeyframeTrack {
    const values = new Float32Array(times.length * 4);
    for (let i = 0; i < times.length; i++) {
        const [qx, qy, qz, qw] = quats[i]!;
        values[i * 4] = qx;
        values[i * 4 + 1] = qy;
        values[i * 4 + 2] = qz;
        values[i * 4 + 3] = qw;
    }
    return new THREE.QuaternionKeyframeTrack(`${boneName}.quaternion`, times, values);
}

function eulerQuatTuple(rx: number, ry: number, rz: number): [number, number, number, number] {
    _e.set(rx, ry, rz, "XYZ");
    _q.setFromEuler(_e);
    return [_q.x, _q.y, _q.z, _q.w];
}

function detectHorizontalTPose(bones: Partial<Record<HumanoidBoneName, THREE.Bone>>): boolean {
    const up = bones.leftUpperArm;
    const lo = bones.leftLowerArm;
    if (!up || !lo) return false;
    up.updateWorldMatrix(true, true);
    up.getWorldPosition(_vUp);
    lo.getWorldPosition(_vLo);
    const dx = Math.abs(_vLo.x - _vUp.x);
    const dy = Math.abs(_vLo.y - _vUp.y);
    return dx > dy * 1.15;
}

/**
 * Generates all 7 canonical `@pinkaphant/ecctrl` locomotion clips keyed to the
 * character's actual bone names with seamless loop endpoints (`q(0) === q(T)`).
 */
export function generateHumanoidLocomotionClips(
    bones: Partial<Record<HumanoidBoneName, THREE.Bone>>,
): THREE.AnimationClip[] {
    if (!bones.hips || !bones.leftUpperLeg || !bones.rightUpperLeg) {
        return [];
    }
    const nameOf = (key: HumanoidBoneName): string | null => bones[key]?.name ?? null;
    const isTPose = detectHorizontalTPose(bones);

    const upperArmQuat = (
        side: "left" | "right",
        swingX: number,
        abductOut: number,
    ): [number, number, number, number] => {
        const sign = side === "left" ? 1 : -1;
        if (!isTPose) {
            return eulerQuatTuple(swingX, 0, sign * abductOut);
        }
        const dropZ = -sign * (Math.PI * 0.5 - abductOut);
        _e.set(0, 0, dropZ, "XYZ");
        _qDrop.setFromEuler(_e);
        _e.set(swingX, 0, 0, "XYZ");
        _qSwing.setFromEuler(_e);
        _q.multiplyQuaternions(_qSwing, _qDrop).normalize();
        return [_q.x, _q.y, _q.z, _q.w];
    };

    const lowerArmQuat = (
        side: "left" | "right",
        flexForwardRad: number,
    ): [number, number, number, number] => {
        const bend = Math.max(0, flexForwardRad);
        if (!isTPose) {
            return eulerQuatTuple(-bend, 0, 0);
        }
        const sign = side === "left" ? 1 : -1;
        return eulerQuatTuple(0, -sign * bend, 0);
    };

    const worldDeltaToLocal = (
        key: HumanoidBoneName,
        worldTuple: [number, number, number, number],
    ): [number, number, number, number] => {
        const bone = bones[key];
        if (!bone) return worldTuple;
        _qDelta.set(worldTuple[0], worldTuple[1], worldTuple[2], worldTuple[3]);
        bone.getWorldQuaternion(_qBoneWorld);
        if (bone.parent) {
            bone.parent.getWorldQuaternion(_qParentInv).invert();
            _q.copy(_qParentInv).multiply(_qDelta).multiply(_qBoneWorld).normalize();
        } else {
            _q.copy(_qDelta).multiply(_qBoneWorld).normalize();
        }
        return [_q.x, _q.y, _q.z, _q.w];
    };

    const buildClip = (
        clipName: EcctrlLocomotionClipName,
        duration: number,
        samples: number,
        sampler: (u: number) => Partial<Record<HumanoidBoneName, [number, number, number, number]>>,
    ): THREE.AnimationClip => {
        const times: number[] = [];
        const byBone = new Map<string, Array<[number, number, number, number]>>();
        for (let i = 0; i <= samples; i++) {
            const u = i / samples;
            times.push(u * duration);
            const pose = sampler(u);
            for (const [k, qTuple] of Object.entries(pose) as Array<
                [HumanoidBoneName, [number, number, number, number]]
            >) {
                const bn = nameOf(k);
                if (!bn) continue;
                let arr = byBone.get(bn);
                if (!arr) {
                    arr = [];
                    byBone.set(bn, arr);
                }
                arr.push(worldDeltaToLocal(k, qTuple));
            }
        }
        const tracks: THREE.KeyframeTrack[] = [];
        for (const [bn, quats] of byBone.entries()) {
            if (quats.length === times.length) {
                tracks.push(quatTrackFromQuats(bn, times, quats));
            }
        }
        return new THREE.AnimationClip(clipName, duration, tracks);
    };

    const idle = buildClip("Idle_Loop", 2.4, 12, (u) => {
        const s = Math.sin(u * Math.PI * 2);
        return {
            spine: eulerQuatTuple(s * 0.025, 0, 0),
            chest: eulerQuatTuple(s * 0.03, 0, 0),
            head: eulerQuatTuple(-s * 0.02, Math.sin(u * Math.PI * 2) * 0.03, 0),
            leftUpperArm: upperArmQuat("left", 0.04 + s * 0.02, 0.16),
            rightUpperArm: upperArmQuat("right", 0.04 - s * 0.02, 0.16),
            leftLowerArm: lowerArmQuat("left", 0.14),
            rightLowerArm: lowerArmQuat("right", 0.14),
        };
    });

    const walk = buildClip("Walk_Loop", 0.96, 16, (u) => {
        const p = u * Math.PI * 2;
        const s = Math.sin(p);
        const c = Math.cos(p);
        return {
            hips: eulerQuatTuple(0.04, s * 0.08, c * 0.03),
            spine: eulerQuatTuple(0.04, -s * 0.1, -c * 0.02),
            head: eulerQuatTuple(-0.03, s * 0.04, 0),
            leftUpperLeg: eulerQuatTuple(s * 0.48, 0, 0),
            leftLowerLeg: eulerQuatTuple(Math.max(0, -c) * 0.72, 0, 0),
            leftFoot: eulerQuatTuple(-s * 0.18, 0, 0),
            rightUpperLeg: eulerQuatTuple(-s * 0.48, 0, 0),
            rightLowerLeg: eulerQuatTuple(Math.max(0, c) * 0.72, 0, 0),
            rightFoot: eulerQuatTuple(s * 0.18, 0, 0),
            leftUpperArm: upperArmQuat("left", -s * 0.42, 0.14),
            leftLowerArm: lowerArmQuat("left", 0.28 + Math.max(0, -s) * 0.25),
            rightUpperArm: upperArmQuat("right", s * 0.42, 0.14),
            rightLowerArm: lowerArmQuat("right", 0.28 + Math.max(0, s) * 0.25),
        };
    });

    const jog = buildClip("Jog_Fwd_Loop", 0.64, 16, (u) => {
        const p = u * Math.PI * 2;
        const s = Math.sin(p);
        const c = Math.cos(p);
        return {
            hips: eulerQuatTuple(0.12, s * 0.12, c * 0.04),
            spine: eulerQuatTuple(0.14, -s * 0.14, -c * 0.03),
            head: eulerQuatTuple(-0.12, 0, 0),
            leftUpperLeg: eulerQuatTuple(s * 0.85, 0, 0),
            leftLowerLeg: eulerQuatTuple(Math.max(0, -c) * 1.25 + 0.12, 0, 0),
            leftFoot: eulerQuatTuple(-s * 0.28, 0, 0),
            rightUpperLeg: eulerQuatTuple(-s * 0.85, 0, 0),
            rightLowerLeg: eulerQuatTuple(Math.max(0, c) * 1.25 + 0.12, 0, 0),
            rightFoot: eulerQuatTuple(s * 0.28, 0, 0),
            leftUpperArm: upperArmQuat("left", -s * 0.78, 0.18),
            leftLowerArm: lowerArmQuat("left", 1.1),
            rightUpperArm: upperArmQuat("right", s * 0.78, 0.18),
            rightLowerArm: lowerArmQuat("right", 1.1),
        };
    });

    const jumpStart = buildClip("Jump_Start", 0.28, 8, (u) => {
        const k = Math.sin(u * Math.PI);
        return {
            spine: eulerQuatTuple(0.22 * k, 0, 0),
            leftUpperLeg: eulerQuatTuple(-0.45 * k, 0, 0),
            leftLowerLeg: eulerQuatTuple(0.85 * k, 0, 0),
            rightUpperLeg: eulerQuatTuple(-0.45 * k, 0, 0),
            rightLowerLeg: eulerQuatTuple(0.85 * k, 0, 0),
            leftUpperArm: upperArmQuat("left", -0.7 * u, 0.25),
            rightUpperArm: upperArmQuat("right", -0.7 * u, 0.25),
        };
    });

    const jumpLoop = buildClip("Jump_Loop", 0.6, 8, (u) => {
        const s = Math.sin(u * Math.PI * 2);
        return {
            spine: eulerQuatTuple(0.08 + s * 0.03, 0, 0),
            leftUpperLeg: eulerQuatTuple(-0.38, 0, 0),
            leftLowerLeg: eulerQuatTuple(0.72, 0, 0),
            rightUpperLeg: eulerQuatTuple(-0.22, 0, 0),
            rightLowerLeg: eulerQuatTuple(0.42, 0, 0),
            leftUpperArm: upperArmQuat("left", -0.55, 0.32),
            rightUpperArm: upperArmQuat("right", -0.55, 0.32),
        };
    });

    const jumpFall = buildClip("Jump_Fall", 0.6, 8, (u) => {
        const s = Math.sin(u * Math.PI * 2);
        return {
            spine: eulerQuatTuple(-0.06 + s * 0.03, 0, 0),
            leftUpperLeg: eulerQuatTuple(-0.25, 0, 0),
            leftLowerLeg: eulerQuatTuple(0.35, 0, 0),
            rightUpperLeg: eulerQuatTuple(-0.12, 0, 0),
            rightLowerLeg: eulerQuatTuple(0.25, 0, 0),
            leftUpperArm: upperArmQuat("left", -0.85, 0.45),
            rightUpperArm: upperArmQuat("right", -0.85, 0.45),
        };
    });

    const jumpLand = buildClip("Jump_Land", 0.3, 8, (u) => {
        const k = Math.sin(u * Math.PI);
        return {
            spine: eulerQuatTuple(0.26 * k, 0, 0),
            leftUpperLeg: eulerQuatTuple(-0.52 * k, 0, 0),
            leftLowerLeg: eulerQuatTuple(0.95 * k, 0, 0),
            rightUpperLeg: eulerQuatTuple(-0.52 * k, 0, 0),
            rightLowerLeg: eulerQuatTuple(0.95 * k, 0, 0),
            leftUpperArm: upperArmQuat("left", 0.2 * k, 0.18),
            rightUpperArm: upperArmQuat("right", 0.2 * k, 0.18),
        };
    });

    return [idle, walk, jog, jumpStart, jumpLoop, jumpFall, jumpLand];
}

export function generateHumanoidDrivingClip(
    bones: Partial<Record<HumanoidBoneName, THREE.Bone>>,
): THREE.AnimationClip {
    const isTPose = detectHorizontalTPose(bones);
    const upperArmQuat = (
        side: "left" | "right",
        swingX: number,
        abductOut = 0.14,
    ): [number, number, number, number] => {
        const sign = side === "left" ? 1 : -1;
        if (!isTPose) {
            return eulerQuatTuple(swingX, 0, sign * abductOut);
        }
        const dropZ = -sign * (Math.PI * 0.5 - abductOut);
        _qDrop.setFromEuler(_e.set(0, 0, dropZ, "XYZ"));
        _qSwing.setFromEuler(_e.set(swingX, 0, 0, "XYZ"));
        _q.multiplyQuaternions(_qSwing, _qDrop).normalize();
        return [_q.x, _q.y, _q.z, _q.w];
    };
    const lowerArmQuat = (
        side: "left" | "right",
        flexForwardRad: number,
    ): [number, number, number, number] => {
        const bend = Math.max(0, flexForwardRad);
        if (!isTPose) {
            return eulerQuatTuple(-bend, 0, 0);
        }
        const sign = side === "left" ? 1 : -1;
        return eulerQuatTuple(0, -sign * bend, 0);
    };
    const worldDeltaToLocal = (
        key: HumanoidBoneName,
        worldTuple: [number, number, number, number],
    ): [number, number, number, number] => {
        const bone = bones[key];
        if (!bone) return worldTuple;
        _qDelta.set(worldTuple[0], worldTuple[1], worldTuple[2], worldTuple[3]);
        bone.getWorldQuaternion(_qBoneWorld);
        if (bone.parent) {
            bone.parent.getWorldQuaternion(_qParentInv).invert();
            _q.copy(_qParentInv).multiply(_qDelta).multiply(_qBoneWorld).normalize();
        } else {
            _q.copy(_qDelta).multiply(_qBoneWorld).normalize();
        }
        return [_q.x, _q.y, _q.z, _q.w];
    };

    const steps = 12;
    const duration = 2.0;
    const times = new Float32Array(steps + 1);
    for (let i = 0; i <= steps; i++) times[i] = (i / steps) * duration;
    const trackValues = new Map<HumanoidBoneName, Float32Array>();
    for (let i = 0; i <= steps; i++) {
        const u = i === steps ? 0 : i / steps;
        const breathe = Math.sin(u * Math.PI * 2);
        const deltas: Partial<Record<HumanoidBoneName, [number, number, number, number]>> = {
            spine: eulerQuatTuple(-0.08 + breathe * 0.015, 0, 0),
            chest: eulerQuatTuple(0.06, 0, 0),
            leftUpperLeg: eulerQuatTuple(-1.32, 0.06, 0),
            leftLowerLeg: eulerQuatTuple(1.18, 0, 0),
            rightUpperLeg: eulerQuatTuple(-1.28, -0.06, 0),
            rightLowerLeg: eulerQuatTuple(1.08, 0, 0),
            leftUpperArm: upperArmQuat("left", -0.78, 0.14),
            leftLowerArm: lowerArmQuat("left", 0.46),
            rightUpperArm: upperArmQuat("right", -0.78, 0.14),
            rightLowerArm: lowerArmQuat("right", 0.46),
        };
        for (const [boneKey, d] of Object.entries(deltas) as Array<
            [HumanoidBoneName, [number, number, number, number]]
        >) {
            if (!bones[boneKey]) continue;
            let buf = trackValues.get(boneKey);
            if (!buf) {
                buf = new Float32Array((steps + 1) * 4);
                trackValues.set(boneKey, buf);
            }
            const loc = worldDeltaToLocal(boneKey, d);
            const o = i * 4;
            buf[o] = loc[0];
            buf[o + 1] = loc[1];
            buf[o + 2] = loc[2];
            buf[o + 3] = loc[3];
        }
    }
    const tracks: THREE.KeyframeTrack[] = [];
    for (const [boneKey, vals] of trackValues) {
        const bone = bones[boneKey];
        if (!bone) continue;
        tracks.push(new THREE.QuaternionKeyframeTrack(`${bone.name}.quaternion`, times, vals));
    }
    return new THREE.AnimationClip("Driving_Loop", duration, tracks);
}

interface RestBonePose {
    readonly bone: THREE.Bone;
    readonly localQuat: THREE.Quaternion;
    readonly worldQuat: THREE.Quaternion;
    readonly worldQuatInv: THREE.Quaternion;
    readonly parentWorldQuatInv: THREE.Quaternion;
    readonly localPos: THREE.Vector3;
    readonly worldPos: THREE.Vector3;
}

function captureRestBonePoses(root: THREE.Object3D): Map<string, RestBonePose> {
    root.updateMatrixWorld(true);
    const rootWorldQuat = new THREE.Quaternion();
    root.getWorldQuaternion(rootWorldQuat);
    const rootWorldQuatInv = rootWorldQuat.clone().invert();
    const out = new Map<string, RestBonePose>();
    root.traverse((obj) => {
        const bone = obj as THREE.Bone;
        if (!bone.isBone) return;
        const wq = new THREE.Quaternion();
        bone.getWorldQuaternion(wq);
        wq.premultiply(rootWorldQuatInv);
        const pwq = new THREE.Quaternion();
        if (bone.parent) {
            bone.parent.getWorldQuaternion(pwq);
            pwq.premultiply(rootWorldQuatInv);
        }
        const wp = new THREE.Vector3();
        bone.getWorldPosition(wp);
        out.set(bone.name, {
            bone,
            localQuat: bone.quaternion.clone(),
            worldQuat: wq,
            worldQuatInv: wq.clone().invert(),
            parentWorldQuatInv: pwq.invert(),
            localPos: bone.position.clone(),
            worldPos: wp,
        });
    });
    return out;
}

/**
 * Retargets keyframed `AnimationLibrary.glb` (or standard VRM/humanoid) `THREE.AnimationClip[]` from `sourceRoot`
 * onto `targetRoot` via exact rest-pose world quaternion delta mapping:
 *   ΔQ_s(t) = Q_s(t) · Q_{s,rest}^{-1}
 *   q_t(t)  = Q_{p,t,rest}^{-1} · ΔQ_s(t) · Q_{t,rest}
 * Preserves exact identity on matching bind poses and cancels root Z-up / Y-up coordinate offsets.
 */
export function retargetHumanoidClips(
    sourceRoot: THREE.Object3D,
    sourceClips: readonly THREE.AnimationClip[],
    targetRoot: THREE.Object3D,
): THREE.AnimationClip[] {
    if (sourceClips.length === 0) return [];
    const srcPoses = captureRestBonePoses(sourceRoot);
    const dstPoses = captureRestBonePoses(targetRoot);
    if (srcPoses.size === 0 || dstPoses.size === 0) return [];

    const dstByNorm = new Map<string, RestBonePose>();
    const dstByCanon = new Map<HumanoidBoneName, RestBonePose>();
    for (const [name, pose] of dstPoses) {
        const norm = normalizeBoneName(name);
        if (!dstByNorm.has(norm)) dstByNorm.set(norm, pose);
        const canon = ALIAS_LOOKUP.get(norm);
        if (canon && !dstByCanon.has(canon)) dstByCanon.set(canon, pose);
    }

    const bonePairs = new Map<string, { readonly src: RestBonePose; readonly dst: RestBonePose; readonly isHips: boolean }>();
    for (const [srcName, srcPose] of srcPoses) {
        const norm = normalizeBoneName(srcName);
        const canon = ALIAS_LOOKUP.get(norm);
        const dstPose = dstPoses.get(srcName) ?? dstByNorm.get(norm) ?? (canon ? dstByCanon.get(canon) : undefined);
        if (dstPose) {
            bonePairs.set(srcName, { src: srcPose, dst: dstPose, isHips: canon === "hips" });
        }
    }
    if (bonePairs.size === 0) return [];

    const srcBox = new THREE.Box3().setFromObject(sourceRoot);
    const dstBox = new THREE.Box3().setFromObject(targetRoot);
    let hipsScale = 1;
    for (const pair of bonePairs.values()) {
        if (pair.isHips) {
            const srcH = Math.max(0.25, pair.src.worldPos.y - (Number.isFinite(srcBox.min.y) ? srcBox.min.y : 0));
            const dstH = Math.max(0.25, pair.dst.worldPos.y - (Number.isFinite(dstBox.min.y) ? dstBox.min.y : 0));
            hipsScale = dstH / srcH;
            break;
        }
    }

    const qLocalSrc = new THREE.Quaternion();
    const qWorldSrc = new THREE.Quaternion();
    const qWorldDelta = new THREE.Quaternion();
    const qLocalDst = new THREE.Quaternion();
    const qParentSrcRest = new THREE.Quaternion();
    const vSrc = new THREE.Vector3();
    const vDelta = new THREE.Vector3();

    return sourceClips.map((clip) => {
        const outTracks: THREE.KeyframeTrack[] = [];
        for (const track of clip.tracks) {
            const dot = track.name.lastIndexOf(".");
            if (dot <= 0) continue;
            const rawNode = track.name.slice(0, dot);
            const slash = rawNode.lastIndexOf("/");
            const srcBoneName = slash >= 0 ? rawNode.slice(slash + 1) : rawNode;
            const prop = track.name.slice(dot + 1);
            const pair = bonePairs.get(srcBoneName);
            if (!pair) continue;

            if (prop === "quaternion" && track.values.length >= 4) {
                qParentSrcRest.copy(pair.src.parentWorldQuatInv).invert();
                const vals = new Float32Array(track.values.length);
                for (let i = 0; i < track.values.length; i += 4) {
                    qLocalSrc.set(track.values[i]!, track.values[i + 1]!, track.values[i + 2]!, track.values[i + 3]!);
                    qWorldSrc.copy(qParentSrcRest).multiply(qLocalSrc);
                    qWorldDelta.copy(qWorldSrc).multiply(pair.src.worldQuatInv);
                    qLocalDst
                        .copy(pair.dst.parentWorldQuatInv)
                        .multiply(qWorldDelta)
                        .multiply(pair.dst.worldQuat)
                        .normalize();
                    vals[i] = qLocalDst.x;
                    vals[i + 1] = qLocalDst.y;
                    vals[i + 2] = qLocalDst.z;
                    vals[i + 3] = qLocalDst.w;
                }
                outTracks.push(new THREE.QuaternionKeyframeTrack(`${pair.dst.bone.name}.quaternion`, track.times.slice(), vals));
            } else if (prop === "position" && pair.isHips && track.values.length >= 3) {
                qParentSrcRest.copy(pair.src.parentWorldQuatInv).invert();
                const vals = new Float32Array(track.values.length);
                for (let i = 0; i < track.values.length; i += 3) {
                    vSrc.set(track.values[i]!, track.values[i + 1]!, track.values[i + 2]!);
                    vDelta.copy(vSrc).sub(pair.src.localPos).applyQuaternion(qParentSrcRest).multiplyScalar(hipsScale);
                    vDelta.applyQuaternion(pair.dst.parentWorldQuatInv).add(pair.dst.localPos);
                    vals[i] = vDelta.x;
                    vals[i + 1] = vDelta.y;
                    vals[i + 2] = vDelta.z;
                }
                outTracks.push(new THREE.VectorKeyframeTrack(`${pair.dst.bone.name}.position`, track.times.slice(), vals));
            }
        }
        return new THREE.AnimationClip(clip.name, clip.duration, outTracks);
    });
}
