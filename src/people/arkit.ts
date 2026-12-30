import * as THREE from "three";
import type { KolmoAssetBundle } from "../cad/bundle.ts";

/**
 * Canonical 52 Apple ARKit facial blendshape target names.
 */
export const ARKIT_52_BLENDSHAPE_NAMES = [
    "browDownLeft",
    "browDownRight",
    "browInnerUp",
    "browOuterUpLeft",
    "browOuterUpRight",
    "cheekPuff",
    "cheekSquintLeft",
    "cheekSquintRight",
    "eyeBlinkLeft",
    "eyeBlinkRight",
    "eyeLookDownLeft",
    "eyeLookDownRight",
    "eyeLookInLeft",
    "eyeLookInRight",
    "eyeLookOutLeft",
    "eyeLookOutRight",
    "eyeLookUpLeft",
    "eyeLookUpRight",
    "eyeSquintLeft",
    "eyeSquintRight",
    "eyeWideLeft",
    "eyeWideRight",
    "jawForward",
    "jawLeft",
    "jawOpen",
    "jawRight",
    "mouthClose",
    "mouthDimpleLeft",
    "mouthDimpleRight",
    "mouthFrownLeft",
    "mouthFrownRight",
    "mouthFunnel",
    "mouthLeft",
    "mouthLowerDownLeft",
    "mouthLowerDownRight",
    "mouthPressLeft",
    "mouthPressRight",
    "mouthPucker",
    "mouthRight",
    "mouthRollLower",
    "mouthRollUpper",
    "mouthShrugLower",
    "mouthShrugUpper",
    "mouthSmileLeft",
    "mouthSmileRight",
    "mouthStretchLeft",
    "mouthStretchRight",
    "mouthUpperUpLeft",
    "mouthUpperUpRight",
    "noseSneerLeft",
    "noseSneerRight",
    "tongueOut",
] as const;

export type ArkitBlendshapeName = (typeof ARKIT_52_BLENDSHAPE_NAMES)[number];
export type ArkitBlendshapeWeights = Partial<Record<ArkitBlendshapeName, number>>;

export type ArkitExpressionPresetId =
    | "neutral"
    | "smile"
    | "grin"
    | "wink"
    | "surprise"
    | "angry"
    | "talk"
    | "cheeky";

export const ARKIT_EXPRESSION_PRESETS: Readonly<Record<ArkitExpressionPresetId, ArkitBlendshapeWeights>> = {
    neutral: {},
    smile: {
        mouthSmileLeft: 0.82,
        mouthSmileRight: 0.82,
        cheekSquintLeft: 0.35,
        cheekSquintRight: 0.35,
    },
    grin: {
        mouthSmileLeft: 0.9,
        mouthSmileRight: 0.9,
        jawOpen: 0.34,
        cheekSquintLeft: 0.42,
        cheekSquintRight: 0.42,
    },
    wink: {
        eyeBlinkLeft: 1.0,
        mouthSmileLeft: 0.68,
        mouthSmileRight: 0.35,
        browOuterUpRight: 0.5,
    },
    surprise: {
        jawOpen: 0.62,
        eyeWideLeft: 0.8,
        eyeWideRight: 0.8,
        browInnerUp: 0.85,
        browOuterUpLeft: 0.68,
        browOuterUpRight: 0.68,
    },
    angry: {
        browDownLeft: 0.92,
        browDownRight: 0.92,
        noseSneerLeft: 0.68,
        noseSneerRight: 0.68,
        eyeSquintLeft: 0.52,
        eyeSquintRight: 0.52,
        mouthPressLeft: 0.48,
        mouthPressRight: 0.48,
    },
    talk: {
        jawOpen: 0.46,
        mouthFunnel: 0.3,
        browInnerUp: 0.22,
    },
    cheeky: {
        tongueOut: 0.85,
        jawOpen: 0.45,
        mouthSmileLeft: 0.58,
        mouthSmileRight: 0.58,
        eyeSquintLeft: 0.35,
        eyeSquintRight: 0.35,
    },
};

const ARKIT_NAME_SET: ReadonlySet<string> = new Set(ARKIT_52_BLENDSHAPE_NAMES);

function unwrapObject(target: THREE.Object3D | KolmoAssetBundle): THREE.Object3D {
    return "scene" in target && (target.scene as THREE.Object3D)?.isObject3D
        ? target.scene
        : (target as THREE.Object3D);
}

/**
 * Discovers all `THREE.Mesh` primitives under `target` carrying at least one standard ARKit morph target.
 */
export function discoverArkitMorphMeshes(target: THREE.Object3D | KolmoAssetBundle): THREE.Mesh[] {
    const root = unwrapObject(target);
    const out: THREE.Mesh[] = [];
    root.traverse((obj) => {
        const m = obj as THREE.Mesh;
        if (!m.isMesh || !m.morphTargetDictionary || !m.morphTargetInfluences) return;
        for (const key of Object.keys(m.morphTargetDictionary)) {
            if (ARKIT_NAME_SET.has(key)) {
                out.push(m);
                break;
            }
        }
    });
    return out;
}

/**
 * Applies `weights` (`[0, 1]` clamped) across all ARKit morph-target primitives under `target`.
 * Also persists a clean snapshot on `root.userData.__kolmoArkitWeights` so cloned playable bundles
 * carry the active expression into `PlayWorld` / `<Actor />`.
 */
export function applyArkitBlendshapes(
    target: THREE.Object3D | KolmoAssetBundle,
    weights: ArkitBlendshapeWeights,
    options?: { readonly resetUnlisted?: boolean; readonly persistOnRoot?: boolean },
): number {
    const root = unwrapObject(target);
    const meshes = discoverArkitMorphMeshes(root);
    const resetUnlisted = options?.resetUnlisted ?? true;
    const persist = options?.persistOnRoot ?? true;

    if (persist) {
        const clean: ArkitBlendshapeWeights = {};
        for (const name of ARKIT_52_BLENDSHAPE_NAMES) {
            const v = weights[name];
            if (typeof v === "number" && Number.isFinite(v) && Math.abs(v) > 1e-4) {
                clean[name] = Math.min(1, Math.max(0, v));
            }
        }
        root.userData.__kolmoArkitWeights = clean;
    }

    for (const mesh of meshes) {
        const dict = mesh.morphTargetDictionary!;
        const inf = mesh.morphTargetInfluences!;
        if (resetUnlisted) {
            for (const name of ARKIT_52_BLENDSHAPE_NAMES) {
                const idx = dict[name];
                if (idx !== undefined && idx >= 0 && idx < inf.length) {
                    inf[idx] = 0;
                }
            }
        }
        for (const [name, raw] of Object.entries(weights)) {
            const idx = dict[name];
            if (idx !== undefined && idx >= 0 && idx < inf.length && typeof raw === "number" && Number.isFinite(raw)) {
                inf[idx] = Math.min(1, Math.max(0, raw));
            }
        }
    }
    return meshes.length;
}

/** Deterministic `[0, 1)` hash of an integer window index (stateless, zero allocation). */
function hash01(n: number): number {
    let h = (n | 0) * 374761393 + 668265263;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
}

const BLINK_CYCLE_S = 4.2;
const BLINK_JITTER_S = 2.4;
const BLINK_DURATION_S = 0.16;
const FIXATION_S = 1.15;
const SACCADE_S = 0.045;
const GAZE_MAX_X = 0.09;
const GAZE_MAX_Y = 0.05;

function blinkAt(timeSec: number): number {
    const k = Math.floor(timeSec / BLINK_CYCLE_S);
    const start = k * BLINK_CYCLE_S + hash01(k) * BLINK_JITTER_S;
    let dt = timeSec - start;
    if (dt >= 0 && dt < BLINK_DURATION_S) return Math.sin((dt / BLINK_DURATION_S) * Math.PI);
    // ~15% of cycles get a quick double blink
    if (hash01(k + 7919) > 0.85) {
        dt -= BLINK_DURATION_S + 0.12;
        if (dt >= 0 && dt < BLINK_DURATION_S) return Math.sin((dt / BLINK_DURATION_S) * Math.PI) * 0.9;
    }
    return 0;
}

function gazeTarget(k: number, axis: 0 | 1): number {
    // Alternate wider glances with returns near center so the eyes settle instead of wandering
    const reach = hash01(k * 3 + 101) > 0.45 ? 1 : 0.3;
    const max = axis === 0 ? GAZE_MAX_X : GAZE_MAX_Y;
    return (hash01(k * 3 + axis + 1) * 2 - 1) * max * reach;
}

function gazeAt(timeSec: number, axis: 0 | 1): number {
    const k = Math.floor(timeSec / FIXATION_S);
    const to = gazeTarget(k, axis);
    const into = timeSec - k * FIXATION_S;
    if (into >= SACCADE_S) return to;
    const u = into / SACCADE_S;
    const e = u * u * (3 - 2 * u);
    const from = gazeTarget(k - 1, axis);
    return from + (to - from) * e;
}

/**
 * Evaluates procedural ARKit blinking (jittered 1.8–6.6 s intervals, occasional double blink) and
 * gaze saccades (≈45 ms jumps between held fixations, never continuous drift) on top of `baseWeights`.
 * Stateless and zero heap allocation per frame when passed cached `meshes`.
 */
export function stepProceduralArkitIdle(
    meshes: readonly THREE.Mesh[],
    timeSec: number,
    baseWeights?: ArkitBlendshapeWeights,
): void {
    if (meshes.length === 0) return;

    const blink = blinkAt(timeSec);
    const gazeX = gazeAt(timeSec, 0);
    const gazeY = gazeAt(timeSec, 1);

    for (const mesh of meshes) {
        const dict = mesh.morphTargetDictionary;
        const inf = mesh.morphTargetInfluences;
        if (!dict || !inf) continue;

        for (const name of ARKIT_52_BLENDSHAPE_NAMES) {
            const idx = dict[name];
            if (idx === undefined || idx < 0 || idx >= inf.length) continue;
            const base = baseWeights?.[name] ?? 0;
            let val = base;
            if (name === "eyeBlinkLeft" || name === "eyeBlinkRight") {
                val = Math.max(base, blink);
            } else if (name === "eyeLookOutLeft" || name === "eyeLookInRight") {
                val = Math.min(1, base + Math.max(0, gazeX));
            } else if (name === "eyeLookInLeft" || name === "eyeLookOutRight") {
                val = Math.min(1, base + Math.max(0, -gazeX));
            } else if (name === "eyeLookUpLeft" || name === "eyeLookUpRight") {
                val = Math.min(1, base + Math.max(0, gazeY));
            } else if (name === "eyeLookDownLeft" || name === "eyeLookDownRight") {
                val = Math.min(1, base + Math.max(0, -gazeY));
            }
            inf[idx] = Math.min(1, Math.max(0, val));
        }
    }
}
