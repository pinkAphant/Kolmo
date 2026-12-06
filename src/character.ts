import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import * as SkeletonUtils from "three/examples/jsm/utils/SkeletonUtils.js";
import { BODY_SI } from "@khr3/body";
import { ensureHeadlessFileReader } from "@khr3/core";
import { writeDitheredPixel } from "./textures.js";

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

interface CachedCharacterTemplate {
    readonly templateScene: THREE.Group;
    readonly animations: readonly THREE.AnimationClip[];
    readonly heightM: number;
    readonly soleOffsetY: number;
}

const characterCache = new Map<string, Promise<CachedCharacterTemplate>>();

/**
 * Computes `Ecctrl` `capsuleHalfHeight` for a given character stature `heightM` while keeping
 * `capsuleRadius` (`0.30 m`) and `floatHeight` (`0.15 m`) fixed in SI metres (`H = 2*halfHeight + 0.75 m`).
 */
export function actorHalfHeightForStature(heightM: number): number {
    const raw = (heightM - 2 * BODY_SI.capsuleRadius - BODY_SI.floatHeight) * 0.5;
    return Math.max(0.25, Math.round(raw * 1000) / 1000);
}

function createCharacterGltfLoader(): GLTFLoader {
    const loader = new GLTFLoader();
    if (typeof document === "undefined" && (typeof createImageBitmap === "undefined" || typeof self === "undefined")) {
        loader.register((parser) => ({
            name: "kolmo_char_headless_tex",
            loadTexture(textureIndex: number): Promise<THREE.Texture> {
                const tex = new THREE.Texture();
                tex.flipY = false;
                parser.associations.set(tex, { textures: textureIndex } as never);
                return Promise.resolve(tex);
            },
        }));
    }
    return loader;
}

/**
 * Loads a character `.glb` (such as `kolmo-female-tpose.glb` or `kolmo-male-tpose.glb`),
 * clones an independent `SkinnedMesh` hierarchy via `SkeletonUtils.clone`, auto-detects the
 * MPFB 53-bone rig, preserves nearest-filtered dithered albedos, and measures sole offset.
 */
export async function loadKolmoCharacter(urlOrPreset: string): Promise<LoadedKolmoCharacter> {
    const resolvedUrl =
        urlOrPreset === "female"
            ? KOLMO_CHARACTER_PRESETS.female.defaultUrl
            : urlOrPreset === "male"
              ? KOLMO_CHARACTER_PRESETS.male.defaultUrl
              : urlOrPreset;

    let pending = characterCache.get(resolvedUrl);
    if (!pending) {
        pending = (async (): Promise<CachedCharacterTemplate> => {
            ensureHeadlessFileReader();
            const res = await fetch(resolvedUrl);
            if (!res.ok) {
                throw new Error(`loadKolmoCharacter("${resolvedUrl}") failed with HTTP ${res.status}`);
            }
            const ab = await res.arrayBuffer();
            const loader = createCharacterGltfLoader();
            const gltf = await loader.parseAsync(ab, "");
            const templateScene = gltf.scene;
            const probeRig = detectMpfb53Rig(templateScene);
            const isKolmoBase = probeRig.isMpfb53 || /kolmo-(?:female|male)-tpose/i.test(resolvedUrl);
            preserveNearestTextures(templateScene, isKolmoBase);

            templateScene.traverse((obj) => {
                if ((obj as THREE.Mesh).isMesh) {
                    obj.castShadow = true;
                    obj.receiveShadow = true;
                }
            });
            templateScene.updateMatrixWorld(true);
            const box = new THREE.Box3().setFromObject(templateScene);
            const minY = Number.isFinite(box.min.y) ? box.min.y : 0;
            const maxY = Number.isFinite(box.max.y) ? box.max.y : 1.75;
            return {
                templateScene,
                animations: gltf.animations ?? [],
                heightM: Math.max(0.5, maxY - minY),
                soleOffsetY: -minY,
            };
        })();
        pending.catch(() => {
            if (characterCache.get(resolvedUrl) === pending) {
                characterCache.delete(resolvedUrl);
            }
        });
        characterCache.set(resolvedUrl, pending);
    }

    const tpl = await pending;
    const clonedScene = SkeletonUtils.clone(tpl.templateScene) as THREE.Group;
    preserveNearestTextures(clonedScene, false);
    const rig = detectMpfb53Rig(clonedScene);
    return {
        scene: clonedScene,
        animations: tpl.animations,
        rig,
        heightM: tpl.heightM,
        soleOffsetY: tpl.soleOffsetY,
    };
}

/**
 * Builds a crisp `1.75 m` (`Y ∈ [0, 1.75]`, `+Z` forward) faceted Kolmo CAD pilot avatar
 * with a `64x64` ordered-Bayer-dithered `THREE.NearestFilter` suit/visor atlas.
 */
export function createKolmoPilotAvatar(): { readonly group: THREE.Group; readonly dispose: () => void } {
    const S = 64;
    const data = new Uint8Array(S * S * 4);
    for (let y = 0; y < S; y++) {
        for (let x = 0; x < S; x++) {
            const idx = (y * S + x) * 4;
            const seam = (x & 15) === 0 || (y & 15) === 0 ? -12 : 0;
            const stripe = y >= 28 && y < 34 ? 1 : 0;
            if (stripe) {
                writeDitheredPixel(data, idx, x, y, 238, 158, 24);
            } else {
                writeDitheredPixel(data, idx, x, y, 42 + seam, 48 + seam, 58 + seam);
            }
        }
    }
    const suitTex = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
    suitTex.magFilter = THREE.NearestFilter;
    suitTex.minFilter = THREE.NearestFilter;
    suitTex.generateMipmaps = false;
    suitTex.colorSpace = THREE.SRGBColorSpace;
    suitTex.needsUpdate = true;

    const suitMat = new THREE.MeshStandardMaterial({ color: 0xffffff, map: suitTex, roughness: 0.62, metalness: 0.22 });
    const trimMat = new THREE.MeshStandardMaterial({ color: 0x181c24, roughness: 0.48, metalness: 0.36 });
    const visorMat = new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x0284c7,
        emissiveIntensity: 0.55,
        roughness: 0.16,
        metalness: 0.72,
    });

    const geometries: THREE.BufferGeometry[] = [];
    const group = new THREE.Group();
    group.name = "Kolmo_CadPilotAvatar";

    const addPart = (
        name: string,
        w: number,
        h: number,
        d: number,
        px: number,
        py: number,
        pz: number,
        mat: THREE.Material,
    ): void => {
        const geo = new THREE.BoxGeometry(w, h, d);
        geometries.push(geo);
        const m = new THREE.Mesh(geo, mat);
        m.name = name;
        m.position.set(px, py, pz);
        m.castShadow = true;
        m.receiveShadow = true;
        group.add(m);
    };

    // Boots & legs (Y = 0.00 .. 0.88 m)
    for (const [tag, sx] of [["l", 1], ["r", -1]] as const) {
        addPart(`boot_${tag}`, 0.12, 0.11, 0.24, sx * 0.105, 0.055, 0.03, trimMat);
        addPart(`calf_${tag}`, 0.115, 0.38, 0.13, sx * 0.105, 0.30, 0, suitMat);
        addPart(`thigh_${tag}`, 0.14, 0.39, 0.155, sx * 0.105, 0.685, 0, suitMat);
    }
    // Pelvis, torso, chest rig & backpack (Y = 0.86 .. 1.46 m)
    addPart("pelvis", 0.32, 0.15, 0.19, 0, 0.94, 0, trimMat);
    addPart("torso", 0.36, 0.42, 0.22, 0, 1.22, 0, suitMat);
    addPart("pack", 0.26, 0.30, 0.09, 0, 1.24, -0.15, trimMat);
    // Arms (Y = 0.88 .. 1.41 m)
    for (const [tag, sx] of [["l", 1], ["r", -1]] as const) {
        addPart(`upperarm_${tag}`, 0.105, 0.28, 0.115, sx * 0.245, 1.27, 0, suitMat);
        addPart(`forearm_${tag}`, 0.095, 0.26, 0.105, sx * 0.245, 1.00, 0.02, trimMat);
    }
    // Neck, industrial helmet & +Z forward visor (crown at Y = 1.75 m)
    addPart("neck", 0.12, 0.07, 0.12, 0, 1.465, 0, trimMat);
    addPart("helmet", 0.23, 0.25, 0.25, 0, 1.625, 0.01, suitMat);
    addPart("visor", 0.19, 0.09, 0.04, 0, 1.635, 0.125, visorMat);

    return {
        group,
        dispose: () => {
            for (const g of geometries) g.dispose();
            suitTex.dispose();
            suitMat.dispose();
            trimMat.dispose();
            visorMat.dispose();
        },
    };
}
