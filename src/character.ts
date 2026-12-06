import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { ensureHeadlessFileReader } from "@khr3/core";

export type KolmoCharacterArchetype = "female" | "male";

export interface KolmoCharacterPreset {
    readonly id: KolmoCharacterArchetype;
    readonly label: string;
    readonly heightM: number;
    readonly fileName: string;
    readonly defaultUrl: string;
}

export const KOLMO_CHARACTER_PRESETS: Readonly<Record<KolmoCharacterArchetype, KolmoCharacterPreset>> = Object.freeze({
    female: Object.freeze({
        id: "female",
        label: "Kolmo Female (1.704 m)",
        heightM: 1.704,
        fileName: "kolmo-female-tpose.glb",
        defaultUrl: "/models/kolmo/kolmo-female-tpose.glb",
    }),
    male: Object.freeze({
        id: "male",
        label: "Kolmo Male (1.826 m)",
        heightM: 1.826,
        fileName: "kolmo-male-tpose.glb",
        defaultUrl: "/models/kolmo/kolmo-male-tpose.glb",
    }),
});

/**
 * Canonical 53-bone MPFB game-engine rig names used by `kolmo-female-tpose.glb` & `kolmo-male-tpose.glb`.
 */
export const MPFB_53_BONES = Object.freeze([
    "Root",
    "pelvis",
    "spine_01",
    "spine_02",
    "spine_03",
    "neck_01",
    "head",
    "clavicle_l",
    "upperarm_l",
    "lowerarm_l",
    "hand_l",
    "thumb_01_l",
    "thumb_02_l",
    "thumb_03_l",
    "index_01_l",
    "index_02_l",
    "index_03_l",
    "middle_01_l",
    "middle_02_l",
    "middle_03_l",
    "ring_01_l",
    "ring_02_l",
    "ring_03_l",
    "pinky_01_l",
    "pinky_02_l",
    "pinky_03_l",
    "clavicle_r",
    "upperarm_r",
    "lowerarm_r",
    "hand_r",
    "thumb_01_r",
    "thumb_02_r",
    "thumb_03_r",
    "index_01_r",
    "index_02_r",
    "index_03_r",
    "middle_01_r",
    "middle_02_r",
    "middle_03_r",
    "ring_01_r",
    "ring_02_r",
    "ring_03_r",
    "pinky_01_r",
    "pinky_02_r",
    "pinky_03_r",
    "thigh_l",
    "calf_l",
    "foot_l",
    "ball_l",
    "thigh_r",
    "calf_r",
    "foot_r",
    "ball_r",
] as const);

export type MpfbBoneName = (typeof MPFB_53_BONES)[number];

export interface MpfbRigSummary {
    readonly isMpfb53: boolean;
    readonly matchedBones: number;
    readonly totalBones: number;
    readonly rootBone: THREE.Object3D | null;
    readonly bones: Readonly<Partial<Record<MpfbBoneName, THREE.Object3D>>>;
    readonly semantic: {
        readonly hips: THREE.Object3D | null;
        readonly spine: THREE.Object3D | null;
        readonly chest: THREE.Object3D | null;
        readonly head: THREE.Object3D | null;
        readonly leftHand: THREE.Object3D | null;
        readonly rightHand: THREE.Object3D | null;
        readonly leftFoot: THREE.Object3D | null;
        readonly rightFoot: THREE.Object3D | null;
    };
}

const MPFB_CORE_SET = new Set<string>(MPFB_53_BONES);

/**
 * Inspects a loaded Three.js character hierarchy for the 53-bone MPFB game-engine rig.
 */
export function detectMpfb53Rig(root: THREE.Object3D): MpfbRigSummary {
    const bones: Partial<Record<MpfbBoneName, THREE.Object3D>> = {};
    let totalBones = 0;

    root.traverse((obj) => {
        if ((obj as THREE.Bone).isBone) {
            totalBones += 1;
        }
        if (MPFB_CORE_SET.has(obj.name)) {
            bones[obj.name as MpfbBoneName] = obj;
        }
    });

    const matchedBones = Object.keys(bones).length;
    const isMpfb53 =
        matchedBones >= 18 &&
        Boolean(bones.pelvis && bones.spine_01 && bones.head && bones.hand_l && bones.hand_r && bones.foot_l && bones.foot_r);

    return {
        isMpfb53,
        matchedBones,
        totalBones,
        rootBone: bones.Root ?? bones.pelvis ?? null,
        bones,
        semantic: {
            hips: bones.pelvis ?? null,
            spine: bones.spine_01 ?? null,
            chest: bones.spine_03 ?? bones.spine_02 ?? null,
            head: bones.head ?? null,
            leftHand: bones.hand_l ?? null,
            rightHand: bones.hand_r ?? null,
            leftFoot: bones.foot_l ?? null,
            rightFoot: bones.foot_r ?? null,
        },
    };
}

/**
 * Preserves nearest-neighbor pixel/ordered-RGB-dithered textures (`THREE.NearestFilter`)
 * on Kolmo character basemeshes (`kolmo-female-tpose.glb`, `kolmo-male-tpose.glb`).
 */
export function preserveNearestTextures(root: THREE.Object3D, forceNearest = false): number {
    let updated = 0;
    const seen = new Set<THREE.Texture>();
    const texFields = ["map", "emissiveMap", "roughnessMap", "metalnessMap", "normalMap", "aoMap"] as const;

    root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh || !mesh.material) return;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const mat of mats) {
            const rec = mat as unknown as Record<string, unknown>;
            for (const key of texFields) {
                const tex = rec[key] as THREE.Texture | undefined;
                if (!tex || !tex.isTexture || seen.has(tex)) continue;
                seen.add(tex);
                const alreadyNearest =
                    tex.magFilter === THREE.NearestFilter ||
                    tex.minFilter === THREE.NearestFilter ||
                    tex.minFilter === THREE.NearestMipmapNearestFilter;
                if (forceNearest || alreadyNearest) {
                    tex.magFilter = THREE.NearestFilter;
                    tex.minFilter = THREE.NearestFilter;
                    tex.generateMipmaps = false;
                    tex.anisotropy = 1;
                    tex.needsUpdate = true;
                    updated += 1;
                }
            }
        }
    });
    return updated;
}

export interface LoadedKolmoCharacter {
    readonly scene: THREE.Group;
    readonly animations: readonly THREE.AnimationClip[];
    readonly rig: MpfbRigSummary;
    readonly heightM: number;
    readonly soleOffsetY: number;
}

const characterCache = new Map<string, Promise<LoadedKolmoCharacter>>();

/**
 * Loads a character `.glb` (such as `kolmo-female-tpose.glb` or `kolmo-male-tpose.glb`),
 * auto-detects the MPFB 53-bone rig, preserves nearest-filtered dithered albedos, and measures sole offset.
 */
export function loadKolmoCharacter(urlOrPreset: string): Promise<LoadedKolmoCharacter> {
    const resolvedUrl =
        urlOrPreset === "female"
            ? KOLMO_CHARACTER_PRESETS.female.defaultUrl
            : urlOrPreset === "male"
              ? KOLMO_CHARACTER_PRESETS.male.defaultUrl
              : urlOrPreset;

    const cached = characterCache.get(resolvedUrl);
    if (cached) return cached;

    const pending = (async (): Promise<LoadedKolmoCharacter> => {
        ensureHeadlessFileReader();
        const loader = new GLTFLoader();
        const gltf = await loader.loadAsync(resolvedUrl);
        const scene = gltf.scene;
        const rig = detectMpfb53Rig(scene);
        const isKolmoBase =
            rig.isMpfb53 || /kolmo-(?:female|male)-tpose/i.test(resolvedUrl);
        preserveNearestTextures(scene, isKolmoBase);

        scene.traverse((obj) => {
            if ((obj as THREE.Mesh).isMesh) {
                obj.castShadow = true;
                obj.receiveShadow = true;
            }
        });
        scene.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(scene);
        const minY = Number.isFinite(box.min.y) ? box.min.y : 0;
        const maxY = Number.isFinite(box.max.y) ? box.max.y : 1.75;
        return {
            scene,
            animations: gltf.animations ?? [],
            rig,
            heightM: Math.max(0.5, maxY - minY),
            soleOffsetY: -minY,
        };
    })();

    characterCache.set(resolvedUrl, pending);
    return pending;
}
