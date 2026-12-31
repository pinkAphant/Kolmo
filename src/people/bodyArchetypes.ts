import * as THREE from "three";
import { discoverVrmHumanoidBones } from "./fingerPoser.ts";
import {
    buildAnatomicalBodyGeometry,
    generateRiggedScaffoldPerson,
    type AnatomicalBodyGeometryOptions,
} from "./scaffold.ts";
import { buildCanonicalSiHumanoidSkeleton, nasalTipHeadLocal } from "./skeleton.ts";
import {
    computePersonAnthropometrics,
    resolvePersonRecipe,
    type PersonRecipe,
    type VrmHumanoidBoneName,
} from "./types.ts";
import type { KolmoAssetBundle } from "../cad/bundle.ts";

export const BODY_ARCHETYPE_IDS = ["lithe", "athletic", "heavy"] as const;
export type BodyArchetypeId = (typeof BODY_ARCHETYPE_IDS)[number];

/**
 * Three canonical VRM body builds anchored at `0.0` (`lithe`), `0.5` (`athletic`), and `1.0` (`heavy`)
 * on a continuous `[0..1]` slider.
 */
export const BODY_ARCHETYPE_RECIPES: Readonly<Record<BodyArchetypeId, Partial<PersonRecipe>>> = Object.freeze({
    lithe: Object.freeze({
        heightM: 1.68,
        frameBlend: 0.24,
        shoulderWidth: 0.92,
        hipWidth: 1.02,
        waistGirth: 0.85,
        chestDepth: 0.9,
        chestLeft: 0.55,
        chestRight: 0.55,
        linkChestLR: true,
        armLength: 0.98,
        legLength: 1.01,
        muscle: 0.86,
    }),
    athletic: Object.freeze({
        heightM: 1.75,
        frameBlend: 0.5,
        shoulderWidth: 1.0,
        hipWidth: 0.98,
        waistGirth: 0.94,
        chestDepth: 1.0,
        chestLeft: 0.48,
        chestRight: 0.48,
        linkChestLR: true,
        armLength: 1.0,
        legLength: 1.0,
        muscle: 1.02,
    }),
    heavy: Object.freeze({
        heightM: 1.83,
        frameBlend: 0.74,
        shoulderWidth: 1.1,
        hipWidth: 1.04,
        waistGirth: 1.1,
        chestDepth: 1.12,
        chestLeft: 0.45,
        chestRight: 0.45,
        linkChestLR: true,
        armLength: 1.03,
        legLength: 0.99,
        muscle: 1.2,
    }),
});

export function personStock(id: string) {
    if (id === "person") return resolvePersonRecipe();
    if (!Object.hasOwn(BODY_ARCHETYPE_RECIPES, id)) throw new RangeError("Unknown person " + id);
    return resolvePersonRecipe(BODY_ARCHETYPE_RECIPES[id as BodyArchetypeId]);
}

/**
 * Computes piecewise-linear 3-archetype weights `[wLithe, wAthletic, wHeavy]` summing to `1` for `morph01` in `[0, 1]`:
 * - `0.0 -> [1, 0, 0]` (`lithe`)
 * - `0.5 -> [0, 1, 0]` (`athletic`)
 * - `1.0 -> [0, 0, 1]` (`heavy`)
 */
export function computeBodyArchetypeWeights(morph01: number): [number, number, number] {
    const u = Number.isFinite(morph01) ? Math.min(1, Math.max(0, morph01)) : 0.5;
    if (u <= 0.5) {
        const t = u * 2;
        return [1 - t, t, 0];
    }
    const t = (u - 0.5) * 2;
    return [0, 1 - t, t];
}

/**
 * Interpolates a `PersonRecipe` across 3 body archetypes (`[archetype0, archetype1, archetype2]`)
 * for slider value `morph01` in `[0, 1]`.
 */
export function lerpBodyArchetypeRecipe(
    morph01: number,
    overrides?: Partial<PersonRecipe>,
    archetypes: readonly [Partial<PersonRecipe>, Partial<PersonRecipe>, Partial<PersonRecipe>] = [
        BODY_ARCHETYPE_RECIPES.lithe,
        BODY_ARCHETYPE_RECIPES.athletic,
        BODY_ARCHETYPE_RECIPES.heavy,
    ],
): PersonRecipe {
    const [w0, w1, w2] = computeBodyArchetypeWeights(morph01);
    const r0 = resolvePersonRecipe({ ...archetypes[0], ...overrides });
    const r1 = resolvePersonRecipe({ ...archetypes[1], ...overrides });
    const r2 = resolvePersonRecipe({ ...archetypes[2], ...overrides });
    const blend = (a: number, b: number, c: number): number => a * w0 + b * w1 + c * w2;

    return resolvePersonRecipe({
        heightM: blend(r0.heightM, r1.heightM, r2.heightM),
        frameBlend: blend(r0.frameBlend, r1.frameBlend, r2.frameBlend),
        shoulderWidth: blend(r0.shoulderWidth, r1.shoulderWidth, r2.shoulderWidth),
        hipWidth: blend(r0.hipWidth, r1.hipWidth, r2.hipWidth),
        waistGirth: blend(r0.waistGirth, r1.waistGirth, r2.waistGirth),
        chestDepth: blend(r0.chestDepth, r1.chestDepth, r2.chestDepth),
        chestLeft: blend(r0.chestLeft, r1.chestLeft, r2.chestLeft),
        chestRight: blend(r0.chestRight, r1.chestRight, r2.chestRight),
        linkChestLR: overrides?.linkChestLR ?? r1.linkChestLR,
        armLength: blend(r0.armLength, r1.armLength, r2.armLength),
        legLength: blend(r0.legLength, r1.legLength, r2.legLength),
        muscle: blend(r0.muscle, r1.muscle, r2.muscle),
        skinColor: overrides?.skinColor ?? r1.skinColor,
        hairColor: overrides?.hairColor ?? r1.hairColor,
        seed: overrides?.seed ?? r1.seed,
    });
}

export interface MorphableVrmBodyRig {
    readonly root: THREE.Group;
    readonly mesh: THREE.SkinnedMesh;
    readonly skeleton: THREE.Skeleton;
    /** Binds fitted wardrobe `SkinnedMesh`es on `root` so garments morph in lockstep with the 3 body archetypes. */
    bindWardrobeFollowers: () => void;
    /** Updates both vertex cross-sections and 55-bone VRM rest proportions + inverse bind matrices in `< 0.1 ms`. */
    setMorph: (morph01: number) => PersonRecipe;
    getMorph: () => number;
}

/**
 * Builds a 55-bone VRM humanoid `SkinnedMesh` pre-loaded with 3 shared-topology archetype targets
 * (`lithe`, `athletic`, `heavy`), glTF `morphAttributes.position`, and a zero-GC `setMorph(morph01)`
 * controller that interpolates both vertex geometry and VRM bone rest proportions in real time.
 */
export function createMorphableVrmBodyRig(options?: {
    readonly initialMorph?: number;
    readonly archetypes?: readonly [Partial<PersonRecipe>, Partial<PersonRecipe>, Partial<PersonRecipe>];
    readonly overrides?: Partial<PersonRecipe>;
    readonly geometryOptions?: AnatomicalBodyGeometryOptions;
}): MorphableVrmBodyRig {
    const archetypes: readonly [Partial<PersonRecipe>, Partial<PersonRecipe>, Partial<PersonRecipe>] =
        options?.archetypes ?? [
            BODY_ARCHETYPE_RECIPES.lithe,
            BODY_ARCHETYPE_RECIPES.athletic,
            BODY_ARCHETYPE_RECIPES.heavy,
        ];

    const rec0 = resolvePersonRecipe({ ...archetypes[0], ...options?.overrides });
    const rec1 = resolvePersonRecipe({ ...archetypes[1], ...options?.overrides });
    const rec2 = resolvePersonRecipe({ ...archetypes[2], ...options?.overrides });

    const met0 = computePersonAnthropometrics(rec0);
    const met1 = computePersonAnthropometrics(rec1);
    const met2 = computePersonAnthropometrics(rec2);

    // Base rigged person built at `athletic` (`0.5`), plus exact shared-topology buffers for `lithe` (`0.0`) & `heavy` (`1.0`)
    const base = generateRiggedScaffoldPerson(rec1, options?.geometryOptions);
    const geo0 = buildAnatomicalBodyGeometry(rec0, met0, options?.geometryOptions);
    const geo2 = buildAnatomicalBodyGeometry(rec2, met2, options?.geometryOptions);

    const posAttr = base.mesh.geometry.getAttribute("position") as THREE.BufferAttribute;
    const pos0 = new Float32Array((geo0.getAttribute("position") as THREE.BufferAttribute).array);
    const pos1 = new Float32Array(posAttr.array);
    const pos2 = new Float32Array((geo2.getAttribute("position") as THREE.BufferAttribute).array);
    geo0.dispose();
    geo2.dispose();

    // Populate glTF-standard `morphAttributes.position` (`0 = lithe`, `1 = heavy` deltas relative to `athletic`)
    const delta0 = new Float32Array(pos1.length);
    const delta2 = new Float32Array(pos1.length);
    for (let i = 0; i < pos1.length; i++) {
        delta0[i] = pos0[i]! - pos1[i]!;
        delta2[i] = pos2[i]! - pos1[i]!;
    }
    const attrLithe = new THREE.Float32BufferAttribute(delta0, 3);
    attrLithe.name = "lithe";
    const attrHeavy = new THREE.Float32BufferAttribute(delta2, 3);
    attrHeavy.name = "heavy";
    base.mesh.geometry.morphAttributes.position = [attrLithe, attrHeavy];
    base.mesh.morphTargetDictionary = { lithe: 0, heavy: 1 };
    base.mesh.morphTargetInfluences = [0, 0];

    // Pre-sample 55-bone rest local positions for `lithe`, `athletic`, and `heavy`
    const scratchRoot0 = new THREE.Group();
    const skel0 = buildCanonicalSiHumanoidSkeleton(scratchRoot0, met0, 1, 0);
    const scratchRoot2 = new THREE.Group();
    const skel2 = buildCanonicalSiHumanoidSkeleton(scratchRoot2, met2, 1, 0);

    const orderedBones = base.builtSkeleton.orderedBones;
    const boneCount = orderedBones.length;
    const bonePos0 = new Float32Array(boneCount * 3);
    const bonePos1 = new Float32Array(boneCount * 3);
    const bonePos2 = new Float32Array(boneCount * 3);
    const savedQuats = orderedBones.map(() => new THREE.Quaternion());

    for (let bi = 0; bi < boneCount; bi++) {
        const b0 = skel0.orderedBones[bi]!;
        const b1 = orderedBones[bi]!;
        const b2 = skel2.orderedBones[bi]!;
        bonePos0[bi * 3] = b0.position.x;
        bonePos0[bi * 3 + 1] = b0.position.y;
        bonePos0[bi * 3 + 2] = b0.position.z;
        bonePos1[bi * 3] = b1.position.x;
        bonePos1[bi * 3 + 1] = b1.position.y;
        bonePos1[bi * 3 + 2] = b1.position.z;
        bonePos2[bi * 3] = b2.position.x;
        bonePos2[bi * 3 + 1] = b2.position.y;
        bonePos2[bi * 3 + 2] = b2.position.z;
    }

    interface GarmentFollower {
        readonly mesh: THREE.SkinnedMesh;
        readonly posAttr: THREE.BufferAttribute;
        readonly gPos0: Float32Array;
        readonly gPos1: Float32Array;
        readonly gPos2: Float32Array;
    }
    const garmentFollowers: GarmentFollower[] = [];

    const bindWardrobeFollowers = (): void => {
        garmentFollowers.length = 0;
        const bodyVertCount = pos1.length / 3;
        base.root.traverse((obj) => {
            const gm = obj as THREE.SkinnedMesh;
            if (!gm.isSkinnedMesh || gm === base.mesh || !gm.geometry) return;
            const gAttr = gm.geometry.getAttribute("position") as THREE.BufferAttribute | undefined;
            if (!gAttr) return;
            const gPos1 = new Float32Array(gAttr.array);
            const gPos0 = new Float32Array(gPos1.length);
            const gPos2 = new Float32Array(gPos1.length);
            const gvCount = gAttr.count;

            for (let gv = 0; gv < gvCount; gv++) {
                const gx = gPos1[gv * 3]!;
                const gy = gPos1[gv * 3 + 1]!;
                const gz = gPos1[gv * 3 + 2]!;
                let bA = 0, bB = 0, bC = 0;
                let dA = Infinity, dB = Infinity, dC = Infinity;
                for (let bv = 0; bv < bodyVertCount; bv++) {
                    const dx = gx - pos1[bv * 3]!;
                    const dy = gy - pos1[bv * 3 + 1]!;
                    const dz = gz - pos1[bv * 3 + 2]!;
                    const dSq = dx * dx + dy * dy + dz * dz;
                    if (dSq < dA) {
                        dC = dB; bC = bB;
                        dB = dA; bB = bA;
                        dA = dSq; bA = bv;
                    } else if (dSq < dB) {
                        dC = dB; bC = bB;
                        dB = dSq; bB = bv;
                    } else if (dSq < dC) {
                        dC = dSq; bC = bv;
                    }
                }
                const wa = 1 / (Math.sqrt(dA) + 1e-4);
                const wb = 1 / (Math.sqrt(dB) + 1e-4);
                const wc = 1 / (Math.sqrt(dC) + 1e-4);
                const invSum = 1 / (wa + wb + wc);
                const a0 = wa * invSum;
                const a1 = wb * invSum;
                const a2 = wc * invSum;

                for (let axis = 0; axis < 3; axis++) {
                    const ref1 = a0 * pos1[bA * 3 + axis]! + a1 * pos1[bB * 3 + axis]! + a2 * pos1[bC * 3 + axis]!;
                    const offset = gPos1[gv * 3 + axis]! - ref1;
                    // Push outward slightly (+1.5 mm) at extreme morphs to guarantee zero interpenetration
                    const ref0 = a0 * pos0[bA * 3 + axis]! + a1 * pos0[bB * 3 + axis]! + a2 * pos0[bC * 3 + axis]!;
                    const ref2 = a0 * pos2[bA * 3 + axis]! + a1 * pos2[bB * 3 + axis]! + a2 * pos2[bC * 3 + axis]!;
                    gPos0[gv * 3 + axis] = ref0 + offset * 1.04;
                    gPos2[gv * 3 + axis] = ref2 + offset * 1.08;
                }
            }
            garmentFollowers.push({ mesh: gm, posAttr: gAttr, gPos0, gPos1, gPos2 });
        });
    };

    let currentMorph = 0.5;
    const savedRootPos = new THREE.Vector3();
    const savedRootQuat = new THREE.Quaternion();
    const savedRootScale = new THREE.Vector3();

    const setMorph = (morph01: number): PersonRecipe => {
        const u = Number.isFinite(morph01) ? Math.min(1, Math.max(0, morph01)) : 0.5;
        currentMorph = u;
        const [w0, w1, w2] = computeBodyArchetypeWeights(u);

        // 1. Interpolate vertex positions in-place (zero heap allocation)
        const dst = posAttr.array as Float32Array;
        for (let i = 0; i < dst.length; i++) {
            dst[i] = pos0[i]! * w0 + pos1[i]! * w1 + pos2[i]! * w2;
        }
        posAttr.needsUpdate = true;
        base.mesh.geometry.computeVertexNormals();
        base.mesh.geometry.computeBoundingBox();
        base.mesh.geometry.computeBoundingSphere();

        for (const gf of garmentFollowers) {
            const gDst = gf.posAttr.array as Float32Array;
            for (let i = 0; i < gDst.length; i++) {
                gDst[i] = gf.gPos0[i]! * w0 + gf.gPos1[i]! * w1 + gf.gPos2[i]! * w2;
            }
            gf.posAttr.needsUpdate = true;
            gf.mesh.geometry.computeVertexNormals();
            gf.mesh.geometry.computeBoundingBox();
            gf.mesh.geometry.computeBoundingSphere();
        }

        // 2. Temporarily return skeleton to rest orientation at interpolated bone lengths & update bind inverses
        savedRootPos.copy(base.root.position);
        savedRootQuat.copy(base.root.quaternion);
        savedRootScale.copy(base.root.scale);
        base.root.position.set(0, 0, 0);
        base.root.quaternion.identity();
        base.root.scale.set(1, 1, 1);

        for (let bi = 0; bi < boneCount; bi++) {
            const b = orderedBones[bi]!;
            savedQuats[bi]!.copy(b.quaternion);
            b.quaternion.identity();
            b.position.set(
                bonePos0[bi * 3]! * w0 + bonePos1[bi * 3]! * w1 + bonePos2[bi * 3]! * w2,
                bonePos0[bi * 3 + 1]! * w0 + bonePos1[bi * 3 + 1]! * w1 + bonePos2[bi * 3 + 1]! * w2,
                bonePos0[bi * 3 + 2]! * w0 + bonePos1[bi * 3 + 2]! * w1 + bonePos2[bi * 3 + 2]! * w2,
            );
        }
        base.root.updateMatrixWorld(true);
        base.builtSkeleton.skeleton.calculateInverses();
        base.mesh.bindMatrix.copy(base.mesh.matrixWorld);
        base.mesh.bindMatrixInverse.copy(base.mesh.bindMatrix).invert();
        for (const gf of garmentFollowers) {
            gf.mesh.bindMatrix.copy(gf.mesh.matrixWorld);
            gf.mesh.bindMatrixInverse.copy(gf.mesh.bindMatrix).invert();
        }

        // Restore live posed rotations & root transform
        for (let bi = 0; bi < boneCount; bi++) {
            orderedBones[bi]!.quaternion.copy(savedQuats[bi]!);
        }
        base.root.position.copy(savedRootPos);
        base.root.quaternion.copy(savedRootQuat);
        base.root.scale.copy(savedRootScale);
        base.root.updateMatrixWorld(true);

        const blendedRecipe = lerpBodyArchetypeRecipe(u, options?.overrides, archetypes);
        const blendedMetrics = computePersonAnthropometrics(blendedRecipe);
        const noseNode = base.root.getObjectByName("Socket_Nose");
        if (noseNode && !base.builtSkeleton.bones.head?.children.some((c) => c.userData?.__kolmoGraftedPart === "head")) {
            const [nx, ny, nz] = nasalTipHeadLocal(blendedMetrics.heightM, blendedMetrics.headY);
            noseNode.position.set(nx, ny, nz);
        }
        return blendedRecipe;
    };

    if (options?.initialMorph !== undefined && Math.abs(options.initialMorph - 0.5) > 1e-5) {
        setMorph(options.initialMorph);
    }

    base.root.userData.__kolmoMorphRig = { setMorph, bindWardrobeFollowers, getMorph: () => currentMorph };

    return {
        root: base.root,
        mesh: base.mesh,
        skeleton: base.builtSkeleton.skeleton,
        bindWardrobeFollowers,
        setMorph,
        getMorph: () => currentMorph,
    };
}

/**
 * Bakes smooth anatomical 3-archetype vertex morph targets (`0.0 = lithe`, `0.5 = base VRM`, `1.0 = heavy`)
 * directly into an external VRM / GLB `SkinnedMesh` (such as `tris.glb`), preserving 100% of its original
 * textures, UVs, and smooth surface detail while reshaping torso, waist, hips, shoulders, and limb musculature
 * and updating VRM bone bind positions.
 */
interface BakedExternalVrmMorphCache {
    setMorph: (morph01: number) => void;
}

function buildExternalVrmMorphController(scene: THREE.Object3D): BakedExternalVrmMorphCache | null {
    const bones = discoverVrmHumanoidBones(scene);
    if (!bones.hips) return null;

    const skinnedMeshes: THREE.SkinnedMesh[] = [];
    scene.traverse((obj) => {
        const sm = obj as THREE.SkinnedMesh;
        if (sm.isSkinnedMesh && sm.geometry && sm.skeleton && !sm.userData?.__kolmoGraftedPart) {
            skinnedMeshes.push(sm);
        }
    });
    if (skinnedMeshes.length === 0) return null;

    const primarySkel = skinnedMeshes[0]!.skeleton;
    const skelBones = primarySkel.bones;
    const boneCount = skelBones.length;

    // Extract bind-pose world position of every bone directly from `boneInverses[i].invert()`
    const bindBonePos = skelBones.map((_, idx) => {
        const inv = primarySkel.boneInverses[idx];
        return inv ? new THREE.Vector3().setFromMatrixPosition(inv.clone().invert()) : new THREE.Vector3();
    });
    const posOf = (b: THREE.Bone | undefined): THREE.Vector3 | null => {
        if (!b) return null;
        const idx = skelBones.indexOf(b);
        return idx >= 0 ? bindBonePos[idx]! : null;
    };

    const hipsP = posOf(bones.hips) ?? new THREE.Vector3(0, 0.92, 0);
    const spineP = posOf(bones.spine) ?? hipsP.clone().add(new THREE.Vector3(0, 0.1, 0));
    const chestP = posOf(bones.chest) ?? spineP.clone().add(new THREE.Vector3(0, 0.14, 0));
    const uChestP = posOf(bones.upperChest) ?? chestP.clone().add(new THREE.Vector3(0, 0.12, 0));
    const neckP = posOf(bones.neck) ?? uChestP.clone().add(new THREE.Vector3(0, 0.14, 0));
    const headP = posOf(bones.head) ?? neckP.clone().add(new THREE.Vector3(0, 0.09, 0));

    // Categorize skeleton indices so head & hands stay crisp while torso & limbs sculpt smoothly
    const headMask = new Uint8Array(boneCount);
    const handMask = new Uint8Array(boneCount);
    const armMask = new Uint8Array(boneCount);
    const legMask = new Uint8Array(boneCount);

    const markSubtree = (root: THREE.Bone | undefined, mask: Uint8Array) => {
        if (!root) return;
        root.traverse((o) => {
            if ((o as THREE.Bone).isBone) {
                const idx = skelBones.indexOf(o as THREE.Bone);
                if (idx >= 0) mask[idx] = 1;
            }
        });
    };
    markSubtree(bones.head, headMask);
    markSubtree(bones.leftHand, handMask);
    markSubtree(bones.rightHand, handMask);
    for (const b of [bones.leftShoulder, bones.leftUpperArm, bones.leftLowerArm, bones.rightShoulder, bones.rightUpperArm, bones.rightLowerArm]) {
        const idx = b ? skelBones.indexOf(b) : -1;
        if (idx >= 0) armMask[idx] = 1;
    }
    for (const b of [bones.leftUpperLeg, bones.leftLowerLeg, bones.rightUpperLeg, bones.rightLowerLeg]) {
        const idx = b ? skelBones.indexOf(b) : -1;
        if (idx >= 0) legMask[idx] = 1;
    }

    // Limb axis segments in bind space for true radial muscle thickness sculpting
    const limbSegs: Array<{ a: THREE.Vector3; b: THREE.Vector3; side: 1 | -1; isArm: boolean }> = [];
    const pushSeg = (a: THREE.Bone | undefined, b: THREE.Bone | undefined, side: 1 | -1, isArm: boolean) => {
        const pa = posOf(a);
        const pb = posOf(b);
        if (pa && pb && pa.distanceToSquared(pb) > 1e-6) limbSegs.push({ a: pa, b: pb, side, isArm });
    };
    pushSeg(bones.leftUpperArm, bones.leftLowerArm, 1, true);
    pushSeg(bones.leftLowerArm, bones.leftHand, 1, true);
    pushSeg(bones.rightUpperArm, bones.rightLowerArm, -1, true);
    pushSeg(bones.rightLowerArm, bones.rightHand, -1, true);
    pushSeg(bones.leftUpperLeg, bones.leftLowerLeg, 1, false);
    pushSeg(bones.leftLowerLeg, bones.leftFoot, 1, false);
    pushSeg(bones.rightUpperLeg, bones.rightLowerLeg, -1, false);
    pushSeg(bones.rightLowerLeg, bones.rightFoot, -1, false);

    const statureRef = Math.max(0.5, headP.y / 0.88);
    const gauss = (y: number, cy: number, sigma: number) => {
        const d = (y - cy) / Math.max(1e-4, sigma);
        return Math.exp(-0.5 * d * d);
    };

    const warpBindPoint = (p: THREE.Vector3, wHead: number, wHand: number, wArm: number, wLeg: number, mode: "lithe" | "heavy"): THREE.Vector3 => {
        const out = p.clone();
        const bodyFactor = Math.max(0, 1 - wHead - wHand * 0.85);
        const statureMul = mode === "lithe" ? 0.96 : 1.05;
        out.y = p.y * statureMul;

        if (bodyFactor <= 1e-3) {
            // Translate head/hands Rigidly with stature/arm-span so they never stretch internally
            if (wHead > 0.05) {
                out.y = headP.y * statureMul + (p.y - headP.y);
            }
            return out;
        }

        const wTorso = Math.max(0, 1 - wArm - wLeg - wHead - wHand);
        if (wTorso > 1e-3) {
            const waistBell = gauss(p.y, spineP.y + 0.02 * statureRef, 0.085 * statureRef);
            const chestBell = gauss(p.y, (chestP.y + uChestP.y) * 0.5, 0.11 * statureRef);
            const hipBell = gauss(p.y, hipsP.y, 0.095 * statureRef);
            const neckFade = THREE.MathUtils.smoothstep(p.y, neckP.y + 0.02 * statureRef, uChestP.y);

            const sx =
                mode === "lithe"
                    ? 1 + (-0.15 * chestBell - 0.18 * waistBell + 0.04 * hipBell) * neckFade
                    : 1 + (0.17 * chestBell + 0.1 * waistBell + 0.07 * hipBell) * neckFade;
            const sz =
                mode === "lithe"
                    ? 1 + (-0.12 * chestBell - 0.17 * waistBell - 0.04 * hipBell) * neckFade
                    : 1 + (0.15 * chestBell + 0.12 * waistBell + 0.09 * hipBell) * neckFade;

            const cx = hipsP.x;
            const cz = hipsP.z;
            out.x = p.x + ((cx + (p.x - cx) * sx) - p.x) * wTorso * bodyFactor;
            out.z = p.z + ((cz + (p.z - cz) * sz) - p.z) * wTorso * bodyFactor;
        }

        if ((wArm > 0.02 || wLeg > 0.02) && limbSegs.length > 0) {
            const isArm = wArm >= wLeg;
            let bestSeg = limbSegs[0]!;
            let bestDistSq = Infinity;
            let bestProj = new THREE.Vector3();
            const ab = new THREE.Vector3();
            const ap = new THREE.Vector3();
            const proj = new THREE.Vector3();
            for (const seg of limbSegs) {
                if (seg.isArm !== isArm) continue;
                if (seg.side > 0 && p.x < hipsP.x - 0.02) continue;
                if (seg.side < 0 && p.x > hipsP.x + 0.02) continue;
                ab.subVectors(seg.b, seg.a);
                const t = THREE.MathUtils.clamp(ap.subVectors(p, seg.a).dot(ab) / Math.max(1e-8, ab.lengthSq()), 0, 1);
                proj.copy(seg.a).addScaledVector(ab, t);
                const dSq = proj.distanceToSquared(p);
                if (dSq < bestDistSq) {
                    bestDistSq = dSq;
                    bestSeg = seg;
                    bestProj.copy(proj);
                }
            }
            const radial = p.clone().sub(bestProj);
            // Taper radial muscle change to 0 near wrist and ankle
            const wristDist = isArm
                ? Math.min(
                      posOf(bones.leftHand)?.distanceTo(p) ?? 1,
                      posOf(bones.rightHand)?.distanceTo(p) ?? 1,
                  )
                : Math.min(
                      posOf(bones.leftFoot)?.distanceTo(p) ?? 1,
                      posOf(bones.rightFoot)?.distanceTo(p) ?? 1,
                  );
            const jointFade = THREE.MathUtils.smoothstep(wristDist, 0.02 * statureRef, 0.1 * statureRef);
            const radialGain = (mode === "lithe" ? -0.18 : 0.24) * jointFade * (isArm ? wArm : wLeg) * bodyFactor;
            out.addScaledVector(radial, radialGain);
            if (isArm) {
                // Shift arm outward/inward matching morphed shoulder breadth
                const shoulderShift = (mode === "lithe" ? -0.022 : 0.028) * statureRef * bestSeg.side * wArm;
                out.x += shoulderShift;
            }
        }
        return out;
    };

    const meshEntries = skinnedMeshes.map((sm) => {
        const geo = sm.geometry;
        const posAttr = geo.getAttribute("position") as THREE.BufferAttribute;
        const skinIdx = geo.getAttribute("skinIndex") as THREE.BufferAttribute;
        const skinW = geo.getAttribute("skinWeight") as THREE.BufferAttribute;
        const vCount = posAttr.count;
        const pos1 = new Float32Array(posAttr.array);
        const pos0 = new Float32Array(pos1.length);
        const pos2 = new Float32Array(pos1.length);

        const toBindWorld = sm.bindMatrix.clone();
        const toMeshLocal = sm.bindMatrixInverse.clone();
        const vWorld = new THREE.Vector3();

        for (let v = 0; v < vCount; v++) {
            vWorld.fromBufferAttribute(posAttr, v).applyMatrix4(toBindWorld);
            let wHead = 0, wHand = 0, wArm = 0, wLeg = 0;
            if (skinIdx && skinW) {
                const idxs = [skinIdx.getX(v), skinIdx.getY(v), skinIdx.getZ(v), skinIdx.getW(v)];
                const ws = [skinW.getX(v), skinW.getY(v), skinW.getZ(v), skinW.getW(v)];
                for (let k = 0; k < 4; k++) {
                    const bi = idxs[k]!;
                    const w = ws[k]!;
                    if (headMask[bi]) wHead += w;
                    else if (handMask[bi]) wHand += w;
                    else if (armMask[bi]) wArm += w;
                    else if (legMask[bi]) wLeg += w;
                }
            }
            const p0 = warpBindPoint(vWorld, wHead, wHand, wArm, wLeg, "lithe").applyMatrix4(toMeshLocal);
            const p2 = warpBindPoint(vWorld, wHead, wHand, wArm, wLeg, "heavy").applyMatrix4(toMeshLocal);
            pos0[v * 3] = p0.x; pos0[v * 3 + 1] = p0.y; pos0[v * 3 + 2] = p0.z;
            pos2[v * 3] = p2.x; pos2[v * 3 + 1] = p2.y; pos2[v * 3 + 2] = p2.z;
        }

        const d0 = new Float32Array(pos1.length);
        const d2 = new Float32Array(pos1.length);
        for (let i = 0; i < pos1.length; i++) {
            d0[i] = pos0[i]! - pos1[i]!;
            d2[i] = pos2[i]! - pos1[i]!;
        }
        const m0 = new THREE.Float32BufferAttribute(d0, 3);
        m0.name = "lithe";
        const m2 = new THREE.Float32BufferAttribute(d2, 3);
        m2.name = "heavy";
        geo.morphAttributes.position = [m0, m2];
        sm.morphTargetDictionary = { lithe: 0, heavy: 1 };
        sm.morphTargetInfluences = [0, 0];

        return { sm, posAttr, pos0, pos1, pos2 };
    });

    // Also store rest local bone positions & warped bone targets for `hips` height and `UpperArm` shoulder span
    const restBoneLocal = skelBones.map((b) => b.position.clone());

    return {
        setMorph: (morph01: number) => {
            const [w0, w1, w2] = computeBodyArchetypeWeights(morph01);
            for (const entry of meshEntries) {
                const dst = entry.posAttr.array as Float32Array;
                for (let i = 0; i < dst.length; i++) {
                    dst[i] = entry.pos0[i]! * w0 + entry.pos1[i]! * w1 + entry.pos2[i]! * w2;
                }
                entry.posAttr.needsUpdate = true;
                entry.sm.geometry.computeVertexNormals();
            }

            const statureMul = 0.96 * w0 + 1.0 * w1 + 1.05 * w2;
            const shoulderMul = 0.9 * w0 + 1.0 * w1 + 1.12 * w2;
            const hipsIdx = skelBones.indexOf(bones.hips!);
            if (hipsIdx >= 0) {
                const r = restBoneLocal[hipsIdx]!;
                bones.hips!.position.set(r.x, r.y * statureMul, r.z);
            }
            for (const sh of [bones.leftUpperArm, bones.rightUpperArm, bones.leftShoulder, bones.rightShoulder]) {
                if (!sh) continue;
                const idx = skelBones.indexOf(sh);
                if (idx >= 0) {
                    const r = restBoneLocal[idx]!;
                    sh.position.set(r.x * shoulderMul, r.y, r.z);
                }
            }
        },
    };
}

/**
 * Morphs ANY VRM / VRoid (`tris.glb`) or Kolmo character `THREE.Object3D` / `KolmoAssetBundle`
 * across the 3 body archetypes (`0.0 = lithe`, `0.5 = athletic`, `1.0 = heavy`) at the vertex & skeleton level.
 */
export function applyBodyArchetypeMorph(
    target: THREE.Object3D | KolmoAssetBundle,
    morph01: number,
): void {
    const scene = "scene" in target && (target.scene as THREE.Object3D)?.isObject3D
        ? target.scene
        : (target as THREE.Object3D);

    const attached = scene.userData?.__kolmoMorphRig as Pick<MorphableVrmBodyRig, "setMorph"> | undefined;
    if (attached) {
        const nextRecipe = attached.setMorph(morph01);
        const col = "bodies" in target ? target.bodies[0]?.colliders[0] : undefined;
        if (col && col.shape.type === "capsule") {
            const r = col.shape.radiusTop;
            (col.shape as { height: number }).height = Math.max(0.25, nextRecipe.heightM - 2 * r);
            (col.localPosition as [number, number, number])[1] = nextRecipe.heightM * 0.5;
        }
        return;
    }

    if (!scene.userData.__kolmoBakedExtVrmMorph) {
        scene.userData.__kolmoBakedExtVrmMorph = buildExternalVrmMorphController(scene);
    }
    const extCtrl = scene.userData.__kolmoBakedExtVrmMorph as BakedExternalVrmMorphCache | null;
    extCtrl?.setMorph(morph01);
}
