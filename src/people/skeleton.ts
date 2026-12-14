import * as THREE from "three";
import { BODY_SOCKET_IDS, type BodySocketId } from "@khr3/body";
import type { KhrSocketPose } from "@khr3/core";
import type { PersonAnthropometrics } from "./types.ts";

export const PERSON_IK_FINGER_SOCKET_IDS = [
    "IK_Thumb_Primary",
    "IK_Index_Primary",
    "IK_Middle_Primary",
    "IK_Ring_Primary",
    "IK_Pinky_Primary",
    "IK_Thumb_Secondary",
    "IK_Index_Secondary",
    "IK_Middle_Secondary",
    "IK_Ring_Secondary",
    "IK_Pinky_Secondary",
] as const;

export const PERSON_CANONICAL_SOCKET_IDS = [
    ...BODY_SOCKET_IDS,
    "Socket_Grip_R",
    "Socket_Grip_L",
    "Socket_Holster_Hip",
    "Socket_Back_Sling",
    "IK_Palm_Primary",
    "IK_Palm_Secondary",
    ...PERSON_IK_FINGER_SOCKET_IDS,
] as const;

export type PersonCanonicalSocketId = (typeof PERSON_CANONICAL_SOCKET_IDS)[number];

export interface BuiltHumanoidSkeleton {
    readonly bones: Readonly<Record<string, THREE.Bone>>;
    readonly orderedBones: readonly THREE.Bone[];
    readonly boneIndexMap: ReadonlyMap<THREE.Bone, number>;
    readonly skeleton: THREE.Skeleton;
}

/**
 * Builds the canonical 55-bone `[1, 1, 1]` SI VRM/humanoid skeleton (`+Y` up, `+Z` forward)
 * including all 30 finger phalanx bones (`Thumb/Index/Middle/Ring/Little` x `left/right`).
 */
export function buildCanonicalSiHumanoidSkeleton(
    parent: THREE.Object3D,
    m: PersonAnthropometrics,
    armDx = 1,
    armDy = 0,
): BuiltHumanoidSkeleton {
    const h = m.heightM;
    const bones: Record<string, THREE.Bone> = {};
    const orderedBones: THREE.Bone[] = [];
    const boneIndexMap = new Map<THREE.Bone, number>();

    const registerBone = (name: string, host: THREE.Object3D, x: number, y: number, z: number): THREE.Bone => {
        const b = new THREE.Bone();
        b.name = name;
        b.position.set(x, y, z);
        b.scale.set(1, 1, 1);
        host.add(b);
        boneIndexMap.set(b, orderedBones.length);
        orderedBones.push(b);
        bones[name] = b;
        return b;
    };

    const pelvisY = m.pelvisY;
    const spineY = Math.max(pelvisY + 0.045 * h, m.spineY);
    const chestY = Math.max(spineY + 0.08 * h, m.chestY);
    const upperChestY = chestY + (m.neckY - chestY) * 0.55;
    const shoulderY = (m.neckY - chestY) * 0.32;

    const hips = registerBone("hips", parent, 0, pelvisY, 0);
    const spine = registerBone("spine", hips, 0, spineY - pelvisY, 0);
    const chest = registerBone("chest", spine, 0, chestY - spineY, 0);
    const upperChest = registerBone("upperChest", chest, 0, upperChestY - chestY, 0);
    const neck = registerBone("neck", upperChest, 0, m.neckY - upperChestY, 0);
    registerBone("head", neck, 0, m.headY - m.neckY, 0);

    for (const side of ["left", "right"] as const) {
        const sign = side === "left" ? 1 : -1;
        const sh = registerBone(`${side}Shoulder`, upperChest, sign * m.shoulderHalfWidth * 0.42, shoulderY, 0);
        const up = registerBone(`${side}UpperArm`, sh, sign * m.shoulderHalfWidth * 0.58, 0, 0);
        const lo = registerBone(`${side}LowerArm`, up, sign * armDx * m.upperArmLen, armDy * m.upperArmLen, 0);
        registerBone(`${side}ForearmRoll`, lo, sign * armDx * m.lowerArmLen * 0.5, armDy * m.lowerArmLen * 0.5, 0);
        const hand = registerBone(`${side}Hand`, lo, sign * armDx * m.lowerArmLen, armDy * m.lowerArmLen, 0);

        const palmX = sign * armDx * 0.031 * h;
        const palmY = armDy * 0.031 * h;
        const fingerSpecs: ReadonlyArray<readonly [string, readonly [string, string, string], readonly [number, number, number], number]> = [
            ["Thumb", ["Metacarpal", "Proximal", "Distal"], [sign * 0.012 * h, armDy * 0.0125 * h, 0.016 * h], 0.0125 * h],
            ["Index", ["Proximal", "Intermediate", "Distal"], [palmX, palmY, 0.0137 * h], 0.0137 * h],
            ["Middle", ["Proximal", "Intermediate", "Distal"], [palmX, palmY + armDy * 0.0023 * h, 0.0046 * h], 0.0148 * h],
            ["Ring", ["Proximal", "Intermediate", "Distal"], [palmX, palmY + armDy * 0.0011 * h, -0.0046 * h], 0.0137 * h],
            ["Little", ["Proximal", "Intermediate", "Distal"], [palmX, palmY - armDy * 0.0023 * h, -0.0125 * h], 0.0108 * h],
        ];
        for (const [fName, [p0, p1, p2], off, seg] of fingerSpecs) {
            const b0 = registerBone(`${side}${fName}${p0}`, hand, off[0], off[1], off[2]);
            const b1 = registerBone(`${side}${fName}${p1}`, b0, sign * armDx * seg, armDy * seg, 0);
            registerBone(`${side}${fName}${p2}`, b1, sign * armDx * seg * 0.85, armDy * seg * 0.85, 0);
        }

        const uLeg = registerBone(`${side}UpperLeg`, hips, sign * m.hipHalfWidth, 0, 0);
        const lLeg = registerBone(`${side}LowerLeg`, uLeg, 0, -m.thighLen, 0);
        const foot = registerBone(`${side}Foot`, lLeg, 0, -m.shankLen, 0);
        registerBone(`${side}Toes`, foot, 0, -m.footHeight * 0.5, m.footLen * 0.55);
    }

    parent.updateMatrixWorld(true);
    const skeleton = new THREE.Skeleton(orderedBones);
    return { bones, orderedBones, boneIndexMap, skeleton };
}

/**
 * Stamps all canonical `@khr3/body` `BODY_SOCKET_IDS`, holster/sling mounts, and 10 `IK_*` palm/finger
 * anchors onto `root` / `bones` with exact `[1, 1, 1]` scale.
 */
export function stampCanonicalPersonSockets(
    root: THREE.Object3D,
    bones: Readonly<Record<string, THREE.Bone | undefined>>,
    m: PersonAnthropometrics,
): void {
    const h = m.heightM;
    const attach = (id: PersonCanonicalSocketId | BodySocketId, host: THREE.Object3D | undefined, offset: readonly [number, number, number], isIk = false): void => {
        if (root.getObjectByName(id)) return;
        const node = new THREE.Object3D();
        node.name = id;
        node.position.set(offset[0], offset[1], offset[2]);
        node.scale.set(1, 1, 1);
        node.userData = {
            socketId: id,
            ...(isIk ? { isIkAnchor: true } : {}),
        };
        (host ?? root).add(node);
    };

    attach("Socket_Hand_R", bones.rightHand, [-0.025 * h, -0.01 * h, 0.015 * h]);
    attach("Socket_Hand_L", bones.leftHand, [0.025 * h, -0.01 * h, 0.015 * h]);
    attach("Socket_Head", bones.head, [0, 0.045 * h, 0.045 * h]);
    attach("Socket_Back", bones.upperChest ?? bones.chest ?? bones.spine, [0, 0.012 * h, -0.08 * h]);
    attach("Socket_Grip_R", bones.rightHand, [-m.handLen * 0.45, -0.012 * h, 0.012 * h]);
    attach("Socket_Grip_L", bones.leftHand, [m.handLen * 0.45, -0.012 * h, 0.012 * h]);
    attach("Socket_Holster_Hip", bones.hips, [-(m.hipHalfWidth * 1.25), 0.015 * h, 0.02 * h]);
    attach("Socket_Back_Sling", bones.upperChest ?? bones.chest ?? bones.spine, [0, 0.02 * h, -0.095 * h]);

    attach("IK_Palm_Primary", bones.rightHand, [-m.handLen * 0.42, -0.008 * h, 0.012 * h], true);
    attach("IK_Palm_Secondary", bones.leftHand, [m.handLen * 0.42, -0.008 * h, 0.012 * h], true);

    const fingerPairs: ReadonlyArray<readonly [PersonCanonicalSocketId, string, readonly [number, number, number]]> = [
        ["IK_Thumb_Primary", "rightThumbDistal", [-0.008 * h, 0, 0.004 * h]],
        ["IK_Index_Primary", "rightIndexDistal", [-0.01 * h, 0, 0]],
        ["IK_Middle_Primary", "rightMiddleDistal", [-0.01 * h, 0, 0]],
        ["IK_Ring_Primary", "rightRingDistal", [-0.01 * h, 0, 0]],
        ["IK_Pinky_Primary", "rightLittleDistal", [-0.008 * h, 0, 0]],
        ["IK_Thumb_Secondary", "leftThumbDistal", [0.008 * h, 0, 0.004 * h]],
        ["IK_Index_Secondary", "leftIndexDistal", [0.01 * h, 0, 0]],
        ["IK_Middle_Secondary", "leftMiddleDistal", [0.01 * h, 0, 0]],
        ["IK_Ring_Secondary", "leftRingDistal", [0.01 * h, 0, 0]],
        ["IK_Pinky_Secondary", "leftLittleDistal", [0.008 * h, 0, 0]],
    ];
    for (const [sockId, boneKey, off] of fingerPairs) {
        attach(sockId, bones[boneKey] ?? (sockId.endsWith("Primary") ? bones.rightHand : bones.leftHand), off, true);
    }
    root.updateMatrixWorld(true);
}

/**
 * Collects all `Socket_*` and `IK_*` transforms in `root`-local `[1, 1, 1]` SI coordinates
 * for synchronous `KhrAssetBundle` construction.
 */
export function extractPersonSockets(root: THREE.Object3D): {
    sockets: Record<string, [number, number, number]>;
    socketPoses: Record<string, KhrSocketPose>;
} {
    root.updateMatrixWorld(true);
    const invRoot = root.matrixWorld.clone().invert();
    const sockets: Record<string, [number, number, number]> = {};
    const socketPoses: Record<string, KhrSocketPose> = {};
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scl = new THREE.Vector3();
    const rel = new THREE.Matrix4();

    root.traverse((node) => {
        if (node === root) return;
        const ud = node.userData as Record<string, unknown> | undefined;
        const explicitId = typeof ud?.socketId === "string" ? ud.socketId : null;
        const isNamedSocket = /^(?:Socket|IK)_/.test(node.name);
        if (!explicitId && !isNamedSocket && !ud?.isIkAnchor) return;

        rel.multiplyMatrices(invRoot, node.matrixWorld).decompose(pos, quat, scl);
        quat.normalize();
        const key = node.name || explicitId!;
        const pTuple: [number, number, number] = [pos.x, pos.y, pos.z];
        const qTuple: [number, number, number, number] = [quat.x, quat.y, quat.z, quat.w];
        const pose: KhrSocketPose = {
            name: key,
            position: pTuple,
            quaternion: qTuple,
            parentPartName: node.parent && node.parent !== root ? (node.parent.name || null) : null,
        };
        sockets[key] = pTuple;
        socketPoses[key] = pose;
        if (explicitId && explicitId !== key) {
            sockets[explicitId] = pTuple;
            socketPoses[explicitId] = pose;
        }
    });

    return { sockets, socketPoses };
}
