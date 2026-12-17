import type * as THREE from "three";
import type { KolmoAssetBundle } from "../cad/bundle.ts";

export type GarmentSlot =
    | "top"
    | "vest"
    | "jacket"
    | "bottom"
    | "dress"
    | "skirt"
    | "shoes"
    | "belt";

export type GarmentPresetId =
    | "tank"
    | "vest"
    | "crop-jacket"
    | "cargo-pants"
    | "denim-shorts";

export interface PersonRecipe {
    readonly heightM: number;
    readonly frameBlend: number;
    readonly shoulderWidth: number;
    readonly hipWidth: number;
    readonly waistGirth: number;
    readonly chestDepth: number;
    readonly chestLeft: number;
    readonly chestRight: number;
    readonly linkChestLR: boolean;
    readonly armLength: number;
    readonly legLength: number;
    readonly muscle: number;
    readonly skinColor: string;
    readonly hairColor: string;
    readonly seed: number;
}

export interface WardrobeLayerSpec {
    readonly id?: string;
    readonly slot?: GarmentSlot;
    /** Procedural quad garment preset (`"tank" | "vest" | "crop-jacket" | "cargo-pants" | "denim-shorts"`). */
    readonly preset?: GarmentPresetId;
    /** Material palette hex color (e.g. `"#38bdf8"`). */
    readonly colorHex?: string;
    /** External `[1, 1, 1]` SI garment `KolmoAssetBundle`. */
    readonly bundle?: KolmoAssetBundle;
    /** External `[1, 1, 1]` SI garment `THREE.Object3D` scene. */
    readonly scene?: THREE.Object3D;
    /** Extra clearance floor in millimetres (`default: 4.5`). */
    readonly snugMm?: number;
    /** Uniform garment size multiplier (`default: 1.0`). */
    readonly sizeMul?: number;
    /** Lateral/depth garment girth multiplier (`default: 1.0`). */
    readonly widthMul?: number;
    /** Fine translation offset `[dx, dy, dz]` in SI metres (`default: [0, 0, 0]`). */
    readonly offset?: readonly [number, number, number];
    /** Quarter-turn (`90°`) yaw step offset around `+Y` (`default: 0`). */
    readonly turnSteps?: number;
}

export interface PersonAnthropometrics {
    readonly heightM: number;
    readonly eyeHeightM: number;
    readonly pelvisY: number;
    readonly spineY: number;
    readonly chestY: number;
    readonly neckY: number;
    readonly headY: number;
    readonly shoulderHalfWidth: number;
    readonly hipHalfWidth: number;
    readonly upperArmLen: number;
    readonly lowerArmLen: number;
    readonly handLen: number;
    readonly thighLen: number;
    readonly shankLen: number;
    readonly footHeight: number;
    readonly footLen: number;
    readonly waistDepth: number;
    readonly chestDepth: number;
    readonly muscle: number;
}

export const DEFAULT_PERSON_RECIPE: PersonRecipe = Object.freeze({
    heightM: 1.75,
    frameBlend: 0.5,
    shoulderWidth: 1.0,
    hipWidth: 1.0,
    waistGirth: 1.0,
    chestDepth: 1.0,
    chestLeft: 0.5,
    chestRight: 0.5,
    linkChestLR: true,
    armLength: 1.0,
    legLength: 1.0,
    muscle: 1.0,
    skinColor: "#d89b72",
    hairColor: "#292739",
    seed: 1,
});

function clampRange(val: number | undefined, fallback: number, lo: number, hi: number): number {
    const n = val ?? fallback;
    if (!Number.isFinite(n)) return fallback;
    return Math.min(hi, Math.max(lo, n));
}

export function resolvePersonRecipe(input?: Partial<PersonRecipe>): PersonRecipe {
    if (!input) return DEFAULT_PERSON_RECIPE;
    const chestLeft = clampRange(input.chestLeft, DEFAULT_PERSON_RECIPE.chestLeft, 0, 1);
    const linkChestLR = input.linkChestLR ?? (input.chestRight === undefined ? DEFAULT_PERSON_RECIPE.linkChestLR : false);
    const chestRight = linkChestLR
        ? chestLeft
        : clampRange(input.chestRight, DEFAULT_PERSON_RECIPE.chestRight, 0, 1);
    return {
        heightM: clampRange(input.heightM, DEFAULT_PERSON_RECIPE.heightM, 0.5, 2.5),
        frameBlend: clampRange(input.frameBlend, DEFAULT_PERSON_RECIPE.frameBlend, 0, 1),
        shoulderWidth: clampRange(input.shoulderWidth, DEFAULT_PERSON_RECIPE.shoulderWidth, 0.7, 1.4),
        hipWidth: clampRange(input.hipWidth, DEFAULT_PERSON_RECIPE.hipWidth, 0.7, 1.4),
        waistGirth: clampRange(input.waistGirth, DEFAULT_PERSON_RECIPE.waistGirth, 0.7, 1.5),
        chestDepth: clampRange(input.chestDepth, DEFAULT_PERSON_RECIPE.chestDepth, 0.7, 1.5),
        chestLeft,
        chestRight,
        linkChestLR,
        armLength: clampRange(input.armLength, DEFAULT_PERSON_RECIPE.armLength, 0.8, 1.2),
        legLength: clampRange(input.legLength, DEFAULT_PERSON_RECIPE.legLength, 0.85, 1.15),
        muscle: clampRange(input.muscle, DEFAULT_PERSON_RECIPE.muscle, 0.7, 1.6),
        skinColor: typeof input.skinColor === "string" && input.skinColor.trim() ? input.skinColor.trim() : DEFAULT_PERSON_RECIPE.skinColor,
        hairColor: typeof input.hairColor === "string" && input.hairColor.trim() ? input.hairColor.trim() : DEFAULT_PERSON_RECIPE.hairColor,
        seed: Number.isFinite(input.seed) ? Math.trunc(input.seed!) : DEFAULT_PERSON_RECIPE.seed,
    };
}

export function computePersonAnthropometrics(recipe: PersonRecipe): PersonAnthropometrics {
    const h = recipe.heightM;
    const frameShoulder = 0.92 + 0.16 * recipe.frameBlend;
    const frameHip = 1.08 - 0.16 * recipe.frameBlend;
    const footHeight = h * 0.04114;
    const shankLen = h * 0.24571 * recipe.legLength;
    const thighLen = h * 0.24571 * recipe.legLength;
    const pelvisY = footHeight + shankLen + thighLen;
    const headY = h * 0.88;
    const neckY = headY - h * 0.03886;
    const chestRatio = 0.18286 / (0.18286 + 0.12571);
    const chestY = pelvisY + (neckY - pelvisY) * chestRatio;
    const spineY = pelvisY + (chestY - pelvisY) * (0.06286 / 0.18286);

    return {
        heightM: h,
        eyeHeightM: h * (1.62 / 1.75),
        pelvisY,
        spineY,
        chestY,
        neckY,
        headY,
        shoulderHalfWidth: h * 0.12286 * recipe.shoulderWidth * frameShoulder,
        hipHalfWidth: h * 0.06 * recipe.hipWidth * frameHip,
        upperArmLen: h * 0.16857 * recipe.armLength,
        lowerArmLen: h * 0.15143 * recipe.armLength,
        handLen: h * 0.06 * Math.sqrt(recipe.armLength),
        thighLen,
        shankLen,
        footHeight,
        footLen: h * 0.14,
        waistDepth: recipe.waistGirth,
        chestDepth: recipe.chestDepth,
        muscle: recipe.muscle,
    };
}

export const BODY_RIG_SOCKET_IDS = Object.freeze([
    "Socket_Hand_R",
    "Socket_Hand_L",
    "Socket_Head",
    "Socket_Back",
    "Socket_Grip_R",
    "Socket_Grip_L",
    "Socket_Holster_Hip",
    "Socket_Back_Sling",
] as const);

export type BodyRigSocketId = (typeof BODY_RIG_SOCKET_IDS)[number];

export type WeaponIkAnchorId =
    | "IK_Palm_Primary"
    | "IK_Palm_Forend"
    | "IK_Palm_Secondary"
    | "IK_Index_Trigger"
    | "IK_Thumb_Safety"
    | "Socket_Grip_R"
    | "Socket_Grip_Offhand_L"
    | "IK_Thumb_Primary"
    | "IK_Index_Primary"
    | "IK_Middle_Primary"
    | "IK_Ring_Primary"
    | "IK_Pinky_Primary"
    | "IK_Little_Primary"
    | "IK_Thumb_Secondary"
    | "IK_Index_Secondary"
    | "IK_Middle_Secondary"
    | "IK_Ring_Secondary"
    | "IK_Pinky_Secondary"
    | "IK_Little_Secondary"
    | "Socket_Muzzle"
    | "Socket_Eject"
    | "Socket_LaserEmitter"
    | "Socket_AdsEye";

export type FingerName = "Thumb" | "Index" | "Middle" | "Ring" | "Pinky";

export type FingerPoseTag =
    | "relaxed"
    | "pistol_grip"
    | "trigger_ready"
    | "forend_pump"
    | "forend_vertical"
    | "forend_angled"
    | "launcher_grip"
    | "open_palm";

export const VRM_REQUIRED_BONES = [
    "hips",
    "spine",
    "head",
    "leftUpperArm",
    "leftLowerArm",
    "leftHand",
    "rightUpperArm",
    "rightLowerArm",
    "rightHand",
    "leftUpperLeg",
    "leftLowerLeg",
    "leftFoot",
    "rightUpperLeg",
    "rightLowerLeg",
    "rightFoot",
] as const;

export const VRM_OPTIONAL_CORE_BONES = [
    "chest",
    "upperChest",
    "neck",
    "leftEye",
    "rightEye",
    "jaw",
    "leftShoulder",
    "rightShoulder",
    "leftToes",
    "rightToes",
] as const;

export const VRM_FINGER_BONES = [
    "leftThumbMetacarpal",
    "leftThumbProximal",
    "leftThumbDistal",
    "leftIndexProximal",
    "leftIndexIntermediate",
    "leftIndexDistal",
    "leftMiddleProximal",
    "leftMiddleIntermediate",
    "leftMiddleDistal",
    "leftRingProximal",
    "leftRingIntermediate",
    "leftRingDistal",
    "leftLittleProximal",
    "leftLittleIntermediate",
    "leftLittleDistal",
    "rightThumbMetacarpal",
    "rightThumbProximal",
    "rightThumbDistal",
    "rightIndexProximal",
    "rightIndexIntermediate",
    "rightIndexDistal",
    "rightMiddleProximal",
    "rightMiddleIntermediate",
    "rightMiddleDistal",
    "rightRingProximal",
    "rightRingIntermediate",
    "rightRingDistal",
    "rightLittleProximal",
    "rightLittleIntermediate",
    "rightLittleDistal",
] as const;

export type VrmHumanoidBoneName =
    | (typeof VRM_REQUIRED_BONES)[number]
    | (typeof VRM_OPTIONAL_CORE_BONES)[number]
    | (typeof VRM_FINGER_BONES)[number];
