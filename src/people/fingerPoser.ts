import * as THREE from "three";
import {
    VRM_FINGER_BONES,
    VRM_OPTIONAL_CORE_BONES,
    VRM_REQUIRED_BONES,
    type FingerName,
    type FingerPoseTag,
    type VrmHumanoidBoneName,
    type WeaponIkAnchorId,
} from "./types.ts";

export interface DigitJointPose {
    curl: [number, number, number];
    spread: number;
    twist?: number;
}

export type HandPoseSpec = Partial<Record<FingerName, DigitJointPose>>;

const FIRING_RIGHT: HandPoseSpec = {
    Thumb: { curl: [0.32, 0.28, 0.16], spread: 0.24, twist: 0.65 },
    Index: { curl: [0.58, 0.92, 0.65], spread: 0.02 },
    Middle: { curl: [1.18, 1.32, 0.9], spread: -0.02 },
    Ring: { curl: [1.22, 1.35, 0.92], spread: -0.03 },
    Pinky: { curl: [1.26, 1.38, 0.95], spread: -0.05 },
};

const TRIGGER_READY_RIGHT: HandPoseSpec = {
    ...FIRING_RIGHT,
    Index: { curl: [0.03, 0.05, 0.03], spread: 0.12 },
};

const RELAXED_HAND: HandPoseSpec = {
    Thumb: { curl: [0.12, 0.14, 0.08], spread: 0.15, twist: 0.2 },
    Index: { curl: [0.18, 0.24, 0.16], spread: 0.04 },
    Middle: { curl: [0.22, 0.28, 0.18], spread: 0.0 },
    Ring: { curl: [0.26, 0.32, 0.22], spread: -0.03 },
    Pinky: { curl: [0.3, 0.36, 0.25], spread: -0.06 },
};

const OPEN_PALM: HandPoseSpec = {
    Thumb: { curl: [-0.06, -0.04, -0.02], spread: 0.32, twist: 0.1 },
    Index: { curl: [-0.08, -0.06, -0.04], spread: 0.12 },
    Middle: { curl: [-0.08, -0.06, -0.04], spread: 0.0 },
    Ring: { curl: [-0.08, -0.06, -0.04], spread: -0.1 },
    Pinky: { curl: [-0.08, -0.06, -0.04], spread: -0.18 },
};

export const FINGER_POSE_PRESETS: Record<FingerPoseTag, { left: HandPoseSpec; right: HandPoseSpec }> = {
    relaxed: { left: RELAXED_HAND, right: RELAXED_HAND },
    pistol_grip: {
        left: {
            Thumb: { curl: [0.2, 0.18, 0.12], spread: 0.2, twist: 0.35 },
            Index: { curl: [0.78, 0.95, 0.65], spread: 0.02 },
            Middle: { curl: [0.92, 1.08, 0.72], spread: 0 },
            Ring: { curl: [0.98, 1.12, 0.78], spread: -0.02 },
            Pinky: { curl: [1.05, 1.15, 0.8], spread: -0.04 },
        },
        right: FIRING_RIGHT,
    },
    trigger_ready: { left: RELAXED_HAND, right: TRIGGER_READY_RIGHT },
    forend_pump: {
        left: {
            Thumb: { curl: [0.35, 0.25, 0.15], spread: 0.22, twist: 0.45 },
            Index: { curl: [0.65, 0.75, 0.5], spread: 0.04 },
            Middle: { curl: [0.7, 0.8, 0.55], spread: 0 },
            Ring: { curl: [0.72, 0.82, 0.58], spread: -0.02 },
            Pinky: { curl: [0.75, 0.85, 0.6], spread: -0.04 },
        },
        right: FIRING_RIGHT,
    },
    forend_vertical: {
        left: {
            Thumb: { curl: [0.42, 0.35, 0.22], spread: 0.28, twist: 0.6 },
            Index: { curl: [1.1, 1.22, 0.82], spread: 0.02 },
            Middle: { curl: [1.18, 1.28, 0.88], spread: 0 },
            Ring: { curl: [1.22, 1.32, 0.9], spread: -0.02 },
            Pinky: { curl: [1.26, 1.36, 0.92], spread: -0.04 },
        },
        right: FIRING_RIGHT,
    },
    forend_angled: {
        left: {
            Thumb: { curl: [0.22, 0.18, 0.1], spread: 0.3, twist: 0.35 },
            Index: { curl: [0.55, 0.68, 0.42], spread: 0.06 },
            Middle: { curl: [0.68, 0.8, 0.52], spread: 0.01 },
            Ring: { curl: [0.76, 0.88, 0.58], spread: -0.02 },
            Pinky: { curl: [0.82, 0.92, 0.62], spread: -0.05 },
        },
        right: FIRING_RIGHT,
    },
    launcher_grip: {
        left: {
            Thumb: { curl: [0.28, 0.22, 0.14], spread: 0.24, twist: 0.4 },
            Index: { curl: [0.48, 0.58, 0.38], spread: 0.04 },
            Middle: { curl: [0.52, 0.62, 0.42], spread: 0 },
            Ring: { curl: [0.55, 0.65, 0.45], spread: -0.02 },
            Pinky: { curl: [0.58, 0.68, 0.48], spread: -0.04 },
        },
        right: FIRING_RIGHT,
    },
    open_palm: { left: OPEN_PALM, right: OPEN_PALM },
};

interface CalibratedPhalanx {
    bone: THREE.Bone;
    side: "left" | "right";
    finger: FingerName;
    phalanx: 0 | 1 | 2;
    restQuat: THREE.Quaternion;
    curlAxis: THREE.Vector3;
    spreadAxis: THREE.Vector3;
    twistAxis: THREE.Vector3;
}

export const VRM_DIGIT_MAP: Record<
    "left" | "right",
    Record<FingerName, [VrmHumanoidBoneName, VrmHumanoidBoneName, VrmHumanoidBoneName]>
> = {
    left: {
        Thumb: ["leftThumbMetacarpal", "leftThumbProximal", "leftThumbDistal"],
        Index: ["leftIndexProximal", "leftIndexIntermediate", "leftIndexDistal"],
        Middle: ["leftMiddleProximal", "leftMiddleIntermediate", "leftMiddleDistal"],
        Ring: ["leftRingProximal", "leftRingIntermediate", "leftRingDistal"],
        Pinky: ["leftLittleProximal", "leftLittleIntermediate", "leftLittleDistal"],
    },
    right: {
        Thumb: ["rightThumbMetacarpal", "rightThumbProximal", "rightThumbDistal"],
        Index: ["rightIndexProximal", "rightIndexIntermediate", "rightIndexDistal"],
        Middle: ["rightMiddleProximal", "rightMiddleIntermediate", "rightMiddleDistal"],
        Ring: ["rightRingProximal", "rightRingIntermediate", "rightRingDistal"],
        Pinky: ["rightLittleProximal", "rightLittleIntermediate", "rightLittleDistal"],
    },
};

const SIDES = ["left", "right"] as const;
const APPLY_SIDES = ["right", "left"] as const;
const FINGER_NAMES: readonly FingerName[] = ["Thumb", "Index", "Middle", "Ring", "Pinky"];

const _qCurl = new THREE.Quaternion();
const _qSpread = new THREE.Quaternion();
const _qTwist = new THREE.Quaternion();
const _qGoal = new THREE.Quaternion();
const _targetWorld = new THREE.Vector3();
const _proxWorld = new THREE.Vector3();
const _distWorld = new THREE.Vector3();
const _curDir = new THREE.Vector3();
const _desDir = new THREE.Vector3();
const _deltaWorldQ = new THREE.Quaternion();
const _boneWorldQ = new THREE.Quaternion();
const _parentWorldQ = new THREE.Quaternion();
const _alignGoalQ = new THREE.Quaternion();

const FINGER_CONTACT_KEY: Record<"left" | "right", Record<FingerName, WeaponIkAnchorId>> = {
    right: {
        Thumb: "IK_Thumb_Primary",
        Index: "IK_Index_Primary",
        Middle: "IK_Middle_Primary",
        Ring: "IK_Ring_Primary",
        Pinky: "IK_Pinky_Primary",
    },
    left: {
        Thumb: "IK_Thumb_Secondary",
        Index: "IK_Index_Secondary",
        Middle: "IK_Middle_Secondary",
        Ring: "IK_Ring_Secondary",
        Pinky: "IK_Pinky_Secondary",
    },
};

function resolveFingerContactAnchor(
    anchors: Partial<Record<WeaponIkAnchorId, THREE.Object3D>>,
    side: "left" | "right",
    finger: FingerName,
): THREE.Object3D | undefined {
    const primary = anchors[FINGER_CONTACT_KEY[side][finger]];
    if (primary) return primary;
    if (side === "right" && finger === "Index" && anchors.IK_Index_Trigger) {
        return anchors.IK_Index_Trigger;
    }
    if (side === "right" && finger === "Thumb" && anchors.IK_Thumb_Safety) {
        return anchors.IK_Thumb_Safety;
    }
    if (finger === "Pinky") {
        return anchors[side === "right" ? "IK_Little_Primary" : "IK_Little_Secondary"];
    }
    return undefined;
}

const ALL_VRM_BONES: readonly VrmHumanoidBoneName[] = [
    ...VRM_REQUIRED_BONES,
    ...VRM_OPTIONAL_CORE_BONES,
    ...VRM_FINGER_BONES,
];

const VRM_BONE_BY_LOWER = new Map<string, VrmHumanoidBoneName>();
for (const name of ALL_VRM_BONES) {
    VRM_BONE_BY_LOWER.set(name.toLowerCase(), name);
}
for (const side of ["left", "right"] as const) {
    const pfx = side;
    const sfx = side === "left" ? "_l" : "_r";
    VRM_BONE_BY_LOWER.set(`${pfx}arm`, `${pfx}UpperArm`);
    VRM_BONE_BY_LOWER.set(`upperarm${sfx}`, `${pfx}UpperArm`);
    VRM_BONE_BY_LOWER.set(`upper_arm${sfx}`, `${pfx}UpperArm`);
    VRM_BONE_BY_LOWER.set(`${pfx}forearm`, `${pfx}LowerArm`);
    VRM_BONE_BY_LOWER.set(`forearm${sfx}`, `${pfx}LowerArm`);
    VRM_BONE_BY_LOWER.set(`lowerarm${sfx}`, `${pfx}LowerArm`);
    VRM_BONE_BY_LOWER.set(`lower_arm${sfx}`, `${pfx}LowerArm`);
    VRM_BONE_BY_LOWER.set(`hand${sfx}`, `${pfx}Hand`);
    VRM_BONE_BY_LOWER.set(`${pfx}pinkyproximal`, `${pfx}LittleProximal`);
    VRM_BONE_BY_LOWER.set(`${pfx}pinkyintermediate`, `${pfx}LittleIntermediate`);
    VRM_BONE_BY_LOWER.set(`${pfx}pinkydistal`, `${pfx}LittleDistal`);
    VRM_BONE_BY_LOWER.set(`${pfx}handthumb1`, `${pfx}ThumbMetacarpal`);
    VRM_BONE_BY_LOWER.set(`${pfx}handthumb2`, `${pfx}ThumbProximal`);
    VRM_BONE_BY_LOWER.set(`${pfx}handthumb3`, `${pfx}ThumbDistal`);
    VRM_BONE_BY_LOWER.set(`${pfx}handindex1`, `${pfx}IndexProximal`);
    VRM_BONE_BY_LOWER.set(`${pfx}handindex2`, `${pfx}IndexIntermediate`);
    VRM_BONE_BY_LOWER.set(`${pfx}handindex3`, `${pfx}IndexDistal`);
    VRM_BONE_BY_LOWER.set(`${pfx}handmiddle1`, `${pfx}MiddleProximal`);
    VRM_BONE_BY_LOWER.set(`${pfx}handmiddle2`, `${pfx}MiddleIntermediate`);
    VRM_BONE_BY_LOWER.set(`${pfx}handmiddle3`, `${pfx}MiddleDistal`);
    VRM_BONE_BY_LOWER.set(`${pfx}handring1`, `${pfx}RingProximal`);
    VRM_BONE_BY_LOWER.set(`${pfx}handring2`, `${pfx}RingIntermediate`);
    VRM_BONE_BY_LOWER.set(`${pfx}handring3`, `${pfx}RingDistal`);
    VRM_BONE_BY_LOWER.set(`${pfx}handpinky1`, `${pfx}LittleProximal`);
    VRM_BONE_BY_LOWER.set(`${pfx}handpinky2`, `${pfx}LittleIntermediate`);
    VRM_BONE_BY_LOWER.set(`${pfx}handpinky3`, `${pfx}LittleDistal`);
    VRM_BONE_BY_LOWER.set(`${pfx}thumb1`, `${pfx}ThumbMetacarpal`);
    VRM_BONE_BY_LOWER.set(`${pfx}thumb2`, `${pfx}ThumbProximal`);
    VRM_BONE_BY_LOWER.set(`${pfx}thumb3`, `${pfx}ThumbDistal`);
    VRM_BONE_BY_LOWER.set(`${pfx}index1`, `${pfx}IndexProximal`);
    VRM_BONE_BY_LOWER.set(`${pfx}index2`, `${pfx}IndexIntermediate`);
    VRM_BONE_BY_LOWER.set(`${pfx}index3`, `${pfx}IndexDistal`);
    VRM_BONE_BY_LOWER.set(`${pfx}middle1`, `${pfx}MiddleProximal`);
    VRM_BONE_BY_LOWER.set(`${pfx}middle2`, `${pfx}MiddleIntermediate`);
    VRM_BONE_BY_LOWER.set(`${pfx}middle3`, `${pfx}MiddleDistal`);
    VRM_BONE_BY_LOWER.set(`${pfx}ring1`, `${pfx}RingProximal`);
    VRM_BONE_BY_LOWER.set(`${pfx}ring2`, `${pfx}RingIntermediate`);
    VRM_BONE_BY_LOWER.set(`${pfx}ring3`, `${pfx}RingDistal`);
    VRM_BONE_BY_LOWER.set(`${pfx}little1`, `${pfx}LittleProximal`);
    VRM_BONE_BY_LOWER.set(`${pfx}little2`, `${pfx}LittleIntermediate`);
    VRM_BONE_BY_LOWER.set(`${pfx}little3`, `${pfx}LittleDistal`);
    VRM_BONE_BY_LOWER.set(`${pfx}pinky1`, `${pfx}LittleProximal`);
    VRM_BONE_BY_LOWER.set(`${pfx}pinky2`, `${pfx}LittleIntermediate`);
    VRM_BONE_BY_LOWER.set(`${pfx}pinky3`, `${pfx}LittleDistal`);
}

function normalizeVrmBoneLookupKey(rawName: string): string {
    let s = rawName.trim().toLowerCase();
    s = s.replace(/^[^:]+:/, "");
    s = s.replace(/^[a-z0-9_]+rig(?=hips|spine|chest|neck|head|left|right|arm|leg|foot|hand|toe|shoulder)/, "");
    s = s.replace(/^armature_/, "");
    s = s.replace(/^def[-_]/, "");
    s = s.replace(/^j_adj_l_faceeye$/, "lefteye");
    s = s.replace(/^j_adj_r_faceeye$/, "righteye");
    s = s.replace(/^j_bip_c_/, "");
    s = s.replace(/^j_bip_l_/, "left");
    s = s.replace(/^j_bip_r_/, "right");
    s = s.replace(/\.(l|r)$/, "_$1");
    return s;
}

/**
 * Discovers all 55 VRM humanoid core + 30 finger phalanx bones on `root`.
 */
export function discoverVrmHumanoidBones(
    root: THREE.Object3D,
): Partial<Record<VrmHumanoidBoneName, THREE.Bone>> {
    const out: Partial<Record<VrmHumanoidBoneName, THREE.Bone>> = {};
    root.traverse((obj) => {
        const bone = obj as THREE.Bone;
        if (!bone.isBone) return;
        const canonical = VRM_BONE_BY_LOWER.get(normalizeVrmBoneLookupKey(bone.name));
        if (canonical && !out[canonical]) {
            out[canonical] = bone;
        }
    });
    return out;
}

const KNOWN_IK_ANCHOR_IDS: readonly WeaponIkAnchorId[] = [
    "IK_Palm_Primary",
    "IK_Palm_Forend",
    "IK_Palm_Secondary",
    "IK_Index_Trigger",
    "IK_Thumb_Safety",
    "Socket_Grip_R",
    "Socket_Grip_Offhand_L",
    "IK_Thumb_Primary",
    "IK_Index_Primary",
    "IK_Middle_Primary",
    "IK_Ring_Primary",
    "IK_Pinky_Primary",
    "IK_Little_Primary",
    "IK_Thumb_Secondary",
    "IK_Index_Secondary",
    "IK_Middle_Secondary",
    "IK_Ring_Secondary",
    "IK_Pinky_Secondary",
    "IK_Little_Secondary",
    "Socket_Muzzle",
    "Socket_Eject",
    "Socket_LaserEmitter",
    "Socket_AdsEye",
];

const KNOWN_IK_ANCHOR_SET = new Set<string>(KNOWN_IK_ANCHOR_IDS);

/**
 * Collects canonical `IK_Palm_*`, `IK_Thumb_*..IK_Pinky_*`, and `Socket_Grip_*` anchor nodes on an
 * equipped item (remote, firearm, steering wheel) for live 2-bone arm IK + finger contact posing.
 */
export function extractWeaponIkAnchors(
    root: THREE.Object3D,
): Partial<Record<WeaponIkAnchorId, THREE.Object3D>> {
    const out: Partial<Record<WeaponIkAnchorId, THREE.Object3D>> = {};
    root.traverse((obj) => {
        if (KNOWN_IK_ANCHOR_SET.has(obj.name)) {
            const key = obj.name as WeaponIkAnchorId;
            if (!out[key]) out[key] = obj;
        }
    });
    return out;
}

export interface BodyFingerPoser {
    apply: (
        tag: FingerPoseTag,
        triggerSqueeze: number,
        weight?: number,
        anchors?: Partial<Record<WeaponIkAnchorId, THREE.Object3D>>,
    ) => void;
    reset: () => void;
    boneCount: number;
}

/**
 * Rig-agnostic anatomical finger poser supporting both horizontal T-pose VRM/GLB skeletons
 * (digits extending along ±X, palm facing -Y) and A/down-pose skeletons (digits extending -Y).
 */
export function createBodyFingerPoser(
    bones: Partial<Record<VrmHumanoidBoneName, THREE.Bone>>,
): BodyFingerPoser {
    const calibrated: CalibratedPhalanx[] = [];

    // Update the full skeleton root matrix world so both left and right arms/hands have valid world transforms
    let anyBone: THREE.Bone | undefined = bones.hips ?? bones.leftUpperArm ?? bones.rightUpperArm;
    if (!anyBone) {
        for (const b of Object.values(bones)) {
            if (b) {
                anyBone = b;
                break;
            }
        }
    }
    let skelRoot: THREE.Object3D | undefined = anyBone;
    if (anyBone) {
        let topRoot: THREE.Object3D = anyBone;
        while (topRoot.parent) topRoot = topRoot.parent;
        topRoot.updateMatrixWorld(true);

        let cur: THREE.Object3D = anyBone;
        while (cur.parent && (cur.parent as THREE.Bone).isBone) cur = cur.parent;
        skelRoot = cur.parent && !(cur.parent instanceof THREE.Scene) ? cur.parent : cur;
    }

    // Compute character-frame world orientation so finger curl/spread/twist axes are invariant to root yaw/rotation
    const rootWorldQ = new THREE.Quaternion();
    const wLeftSh = new THREE.Vector3();
    const wRightSh = new THREE.Vector3();
    const wHips = new THREE.Vector3();
    const wHead = new THREE.Vector3();
    const charLeft = new THREE.Vector3();
    const charUp = new THREE.Vector3(0, 1, 0);
    const charFwd = new THREE.Vector3();
    let basisBuilt = false;

    if (bones.leftUpperArm && bones.rightUpperArm) {
        bones.leftUpperArm.getWorldPosition(wLeftSh);
        bones.rightUpperArm.getWorldPosition(wRightSh);
        charLeft.subVectors(wLeftSh, wRightSh);
        if (charLeft.lengthSq() > 1e-6) {
            const topRef = bones.head ?? bones.neck ?? bones.upperChest ?? bones.chest;
            if (bones.hips && topRef) {
                bones.hips.getWorldPosition(wHips);
                topRef.getWorldPosition(wHead);
                charUp.subVectors(wHead, wHips);
                if (charUp.lengthSq() > 1e-6) charUp.normalize();
                else charUp.set(0, 1, 0);
            }
            charLeft.addScaledVector(charUp, -charLeft.dot(charUp));
            if (charLeft.lengthSq() > 1e-6) {
                charLeft.normalize();
                charFwd.crossVectors(charLeft, charUp).normalize();
                const basisMat = new THREE.Matrix4().makeBasis(charLeft, charUp, charFwd);
                rootWorldQ.setFromRotationMatrix(basisMat).normalize();
                basisBuilt = true;
            }
        }
    }
    if (!basisBuilt && skelRoot) {
        skelRoot.getWorldQuaternion(rootWorldQ).normalize();
    }
    const rootWorldQInv = rootWorldQ.clone().invert();

    const upArm = bones.leftUpperArm ?? bones.rightUpperArm;
    const loArm = bones.leftUpperArm ? bones.leftLowerArm : bones.rightLowerArm;
    let isHorizontalTPose = Boolean(loArm && Math.abs(loArm.position.x) > Math.abs(loArm.position.y) * 1.15);
    if (upArm && loArm) {
        const wUp = upArm.getWorldPosition(new THREE.Vector3());
        const wLo = loArm.getWorldPosition(new THREE.Vector3());
        const armLocal = wLo.sub(wUp).applyQuaternion(rootWorldQInv);
        isHorizontalTPose = Math.abs(armLocal.x) > Math.abs(armLocal.y) * 1.15;
    }

    const boneWorldQ = new THREE.Quaternion();
    const invRelQ = new THREE.Quaternion();
    for (const side of SIDES) {
        const sign = side === "left" ? 1 : -1;
        for (const finger of FINGER_NAMES) {
            const keys = VRM_DIGIT_MAP[side][finger];
            for (let idx = 0; idx < keys.length; idx++) {
                const k = keys[idx]!;
                const b = bones[k];
                if (!b) continue;
                b.getWorldQuaternion(boneWorldQ);
                invRelQ.multiplyQuaternions(rootWorldQInv, boneWorldQ).invert();
                const charCurl = new THREE.Vector3(0, 0, -sign);
                const charSpread = isHorizontalTPose ? new THREE.Vector3(0, sign, 0) : new THREE.Vector3(1, 0, 0);
                const charTwist = isHorizontalTPose ? new THREE.Vector3(sign, 0, 0) : new THREE.Vector3(0, -1, 0);
                calibrated.push({
                    bone: b,
                    side,
                    finger,
                    phalanx: idx as 0 | 1 | 2,
                    restQuat: b.quaternion.clone(),
                    curlAxis: charCurl.applyQuaternion(invRelQ).normalize(),
                    spreadAxis: charSpread.applyQuaternion(invRelQ).normalize(),
                    twistAxis: charTwist.applyQuaternion(invRelQ).normalize(),
                });
            }
        }
    }

    const byDigit = {
        left: new Map<FingerName, CalibratedPhalanx[]>(),
        right: new Map<FingerName, CalibratedPhalanx[]>(),
    };
    for (const p of calibrated) {
        const arr = byDigit[p.side].get(p.finger) ?? [];
        arr.push(p);
        arr.sort((a, b) => a.phalanx - b.phalanx);
        byDigit[p.side].set(p.finger, arr);
    }

    const apply = (
        tag: FingerPoseTag,
        triggerSqueeze: number,
        weight = 1.0,
        anchors?: Partial<Record<WeaponIkAnchorId, THREE.Object3D>>,
    ) => {
        const preset = FINGER_POSE_PRESETS[tag] ?? FINGER_POSE_PRESETS.relaxed;
        const sq = THREE.MathUtils.clamp(triggerSqueeze, 0, 1);
        const w = THREE.MathUtils.clamp(weight, 0, 1);

        for (const p of calibrated) {
            const handSpec = p.side === "left" ? preset.left : preset.right;
            const digit = handSpec[p.finger];
            if (!digit) continue;

            let curlAngle = digit.curl[p.phalanx];
            if (p.side === "right" && p.finger === "Index") {
                curlAngle += sq * (p.phalanx === 0 ? 0.35 : 0.45);
            }

            _qCurl.setFromAxisAngle(p.curlAxis, curlAngle);
            if (p.phalanx === 0) {
                _qSpread.setFromAxisAngle(p.spreadAxis, digit.spread);
                _qTwist.setFromAxisAngle(p.twistAxis, digit.twist ?? 0);
                _qGoal.copy(p.restQuat).multiply(_qSpread).multiply(_qTwist).multiply(_qCurl);
            } else {
                _qGoal.copy(p.restQuat).multiply(_qCurl);
            }

            p.bone.quaternion.slerp(_qGoal, w);
        }

        if (!anchors) return;

        for (const side of APPLY_SIDES) {
            const handBone = side === "right" ? bones.rightHand : bones.leftHand;
            let hasContact = false;
            for (const finger of FINGER_NAMES) {
                if (resolveFingerContactAnchor(anchors, side, finger)) {
                    hasContact = true;
                    break;
                }
            }
            if (!hasContact || !handBone) continue;
            handBone.updateMatrixWorld(true);

            for (const finger of FINGER_NAMES) {
                const contactObj = resolveFingerContactAnchor(anchors, side, finger);
                const chain = byDigit[side].get(finger);
                if (!contactObj || !chain || chain.length === 0) continue;

                const rootPhalanx = chain[0]!;
                const tipPhalanx = chain[chain.length - 1]!;
                contactObj.updateWorldMatrix(true, false);
                contactObj.getWorldPosition(_targetWorld);
                rootPhalanx.bone.getWorldPosition(_proxWorld);
                tipPhalanx.bone.getWorldPosition(_distWorld);

                _curDir.subVectors(_distWorld, _proxWorld);
                _desDir.subVectors(_targetWorld, _proxWorld);
                const curLen = _curDir.length();
                const desLen = _desDir.length();
                if (curLen < 1e-5 || desLen < 1e-5) continue;

                _curDir.divideScalar(curLen);
                _desDir.divideScalar(desLen);
                _deltaWorldQ.setFromUnitVectors(_curDir, _desDir);

                rootPhalanx.bone.getWorldQuaternion(_boneWorldQ);
                if (rootPhalanx.bone.parent) {
                    rootPhalanx.bone.parent.getWorldQuaternion(_parentWorldQ);
                    _alignGoalQ.copy(_deltaWorldQ).multiply(_boneWorldQ).premultiply(_parentWorldQ.invert()).normalize();
                } else {
                    _alignGoalQ.copy(_deltaWorldQ).multiply(_boneWorldQ).normalize();
                }
                rootPhalanx.bone.quaternion.slerp(_alignGoalQ, w);
                rootPhalanx.bone.updateMatrixWorld(true);
            }
        }
    };

    const reset = () => {
        for (const p of calibrated) {
            p.bone.quaternion.copy(p.restQuat);
        }
    };

    return { apply, reset, boneCount: calibrated.length };
}
