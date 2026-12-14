/**
 * `@pinkaphant/kolmo/people` — Headless `[1, 1, 1]` SI humanoid character compiler, static `.glb` auto-rigger,
 * and multi-layer BVH wardrobe fitter.
 *
 * Pure Three.js + `three-mesh-bvh` + `@khr3/core`.
 * Zero React, R3F, DOM, Rapier, or frame-loop imports at module scope.
 */
import * as THREE from "three";
export {
    BODY_MOVE_TUNE,
    BODY_SI,
    BODY_SOCKET_IDS,
    bodyCameraDistance,
    bodyEyeOffsetY,
    bodyRestCenterY,
    bodyStandingHeight,
    type BodyPerspective,
    type BodySiConstants,
    type BodySocketId,
} from "./bodySi.ts";
import {
    assertSceneIdentityWorldScale,
    cloneKhrBundle,
    disposeKhrBundle,
    ensureHeadlessFileReader,
    exportKhrGlb,
    exportSceneToRawGlb,
    patchGlbJsonChunk,
    type KhrAssetBundle,
    type KhrBodySpec,
    type KhrColliderSpec,
    type KhrExportNodeSpec,
} from "@khr3/core";
import { disposeObjectTree } from "../cad/index.ts";
import {
    ECCTRL_LOCOMOTION_CLIP_NAMES,
    discoverHumanoidBones,
    generateHumanoidDrivingClip,
    generateHumanoidLocomotionClips,
} from "../humanoidClips.ts";
import { autoRigStaticCharacterScene } from "./autoRigCharacter.ts";
import { generateRiggedScaffoldPerson } from "./scaffold.ts";
import {
    PERSON_CANONICAL_SOCKET_IDS,
    PERSON_IK_FINGER_SOCKET_IDS,
    buildCanonicalSiHumanoidSkeleton,
    extractPersonSockets,
    stampCanonicalPersonSockets,
    type BuiltHumanoidSkeleton,
    type PersonCanonicalSocketId,
} from "./skeleton.ts";
import {
    DEFAULT_PERSON_RECIPE,
    computePersonAnthropometrics,
    resolvePersonRecipe,
    type GarmentPresetId,
    type GarmentSlot,
    type PersonAnthropometrics,
    type PersonRecipe,
    type WardrobeLayerSpec,
} from "./types.ts";
import {
    alignLowerBodyLegAxes,
    alignSleevesToBindArms,
    applyCloseSurfaceBodyMask,
    applySmoothShellClearance,
    buildAnatomicalGarmentBase,
    buildWeldedGraph,
    discoverAvatarSkinRig,
    extractBindPoseBodyTarget,
    fitSingleWardrobeLayer,
    getGarmentCoverBoxes,
    getOriginalBodyIndex,
    setGarmentCoverBoxes,
    setOriginalBodyIndex,
    transferWeightsViaBVH,
    type BindPoseBodyTarget,
    type BvhSliceTarget,
    type FittedGarmentLayer,
    type GarmentCoverBox,
    type WeldedGraph,
} from "./wardrobeFitter.ts";

export {
    DEFAULT_PERSON_RECIPE,
    ECCTRL_LOCOMOTION_CLIP_NAMES,
    PERSON_CANONICAL_SOCKET_IDS,
    PERSON_IK_FINGER_SOCKET_IDS,
    alignLowerBodyLegAxes,
    alignSleevesToBindArms,
    applyCloseSurfaceBodyMask,
    applySmoothShellClearance,
    autoRigStaticCharacterScene,
    buildAnatomicalGarmentBase,
    buildCanonicalSiHumanoidSkeleton,
    buildWeldedGraph,
    computePersonAnthropometrics,
    discoverAvatarSkinRig,
    extractBindPoseBodyTarget,
    extractPersonSockets,
    fitSingleWardrobeLayer,
    generateRiggedScaffoldPerson,
    getGarmentCoverBoxes,
    getOriginalBodyIndex,
    resolvePersonRecipe,
    setGarmentCoverBoxes,
    setOriginalBodyIndex,
    stampCanonicalPersonSockets,
    transferWeightsViaBVH,
    type BindPoseBodyTarget,
    type BuiltHumanoidSkeleton,
    type BvhSliceTarget,
    type FittedGarmentLayer,
    type GarmentCoverBox,
    type GarmentPresetId,
    type GarmentSlot,
    type PersonAnthropometrics,
    type PersonCanonicalSocketId,
    type PersonRecipe,
    type WardrobeLayerSpec,
    type WeldedGraph,
};

export { buildAnatomicalBodyGeometry, type AnatomicalBodyGeometryOptions } from "./scaffold.ts";

export {
    BODY_RIG_SOCKET_IDS,
    VRM_FINGER_BONES,
    VRM_OPTIONAL_CORE_BONES,
    VRM_REQUIRED_BONES,
    type BodyRigSocketId,
    type FingerName,
    type FingerPoseTag,
    type VrmHumanoidBoneName,
    type WeaponIkAnchorId,
} from "./types.ts";

export {
    applyForearmRollConstraint,
    solveTwoBoneIk,
} from "./ikSolver.ts";

export {
    FINGER_POSE_PRESETS,
    createBodyFingerPoser,
    discoverVrmHumanoidBones,
    extractWeaponIkAnchors,
    type BodyFingerPoser,
    type DigitJointPose,
    type HandPoseSpec,
} from "./fingerPoser.ts";

export {
    DEF_TO_HUMANOID_ROLE,
    retargetAnimationLibraryFromGlb,
    retargetAnimationLibraryFromScene,
    retargetEcctrlAnimationLibrary,
    type RetargetAnimationLibraryOptions,
} from "./animationLibraryRetargeter.ts";

function buildPersonBundleFromRoot(root: THREE.Group, heightM: number): KhrAssetBundle {
    assertSceneIdentityWorldScale(root);
    const bonesMap = discoverHumanoidBones(root);
    if (bonesMap && (!root.animations || root.animations.length === 0)) {
        root.animations = [
            ...generateHumanoidLocomotionClips(bonesMap),
            generateHumanoidDrivingClip(bonesMap),
        ];
    }

    const { sockets, socketPoses } = extractPersonSockets(root);
    const radius = 0.3;
    const cylH = Math.max(0.25, heightM - 2 * radius);
    const massKg = Math.round(70 * Math.pow(heightM / 1.75, 2.4) * 100) / 100;
    const com: [number, number, number] = [0, Math.round(heightM * 0.53 * 1000) / 1000, 0];
    const shape = { type: "capsule" as const, height: cylH, radiusTop: radius, radiusBottom: radius };

    const collider: KhrColliderSpec = {
        shape,
        localPosition: [0, heightM * 0.5, 0],
        localQuaternion: [0, 0, 0, 1],
        friction: 0.5,
        restitution: 0.0,
    };

    const bodySpec: KhrBodySpec = {
        nodeName: root.name,
        role: "character",
        object: root,
        isKinematic: false,
        hasExplicitMotion: true,
        hasExplicitCom: false,
        hasExplicitInertia: false,
        hasExplicitInertiaOrientation: false,
        mass: massKg,
        centerOfMass: com,
        inertiaDiagonal: [0, 0, 0],
        inertiaOrientation: [0, 0, 0, 1],
        linearVelocity: [0, 0, 0],
        angularVelocity: [0, 0, 0],
        gravityFactor: 1,
        localPosition: [0, 0, 0],
        localQuaternion: [0, 0, 0, 1],
        colliders: [collider],
        joint: null,
    };

    return {
        scene: root,
        bodies: [bodySpec],
        triggers: [],
        wheels: [],
        propellers: [],
        sockets,
        socketPoses,
        totalDynamicMass: massKg,
        centerOfMass: com,
    };
}

function applyWardrobeInPlace(
    root: THREE.Group,
    wardrobe: readonly WardrobeLayerSpec[],
    maskOccludedBody = true,
): FittedGarmentLayer[] {
    if (wardrobe.length === 0) return [];
    const rig = discoverAvatarSkinRig(root);
    if (!rig) return [];
    const bodyTarget = extractBindPoseBodyTarget(rig.primarySkeleton, rig.bodyMeshes);
    if (!bodyTarget) return [];

    try {
        // Fit inner base layers first (`top`, `bottom`, `dress`, `skirt`, `shoes`), then outer layers (`vest`, `jacket`, `belt`)
        const indexed = wardrobe.map((layer, idx) => ({ layer, idx }));
        const isOuter = (l: WardrobeLayerSpec): boolean =>
            l.slot === "vest" || l.slot === "jacket" || l.slot === "belt" || l.preset === "vest" || l.preset === "crop-jacket";
        const baseQueue = indexed.filter((e) => !isOuter(e.layer));
        const outerQueue = indexed.filter((e) => isOuter(e.layer));

        const fittedLayers: FittedGarmentLayer[] = [];
        const innerTopTargets: BvhSliceTarget[] = [];

        for (const { layer, idx } of baseQueue) {
            const fitted = fitSingleWardrobeLayer(layer, idx, root, rig.primarySkeleton, bodyTarget, []);
            if (fitted) {
                fittedLayers.push(fitted);
                if (fitted.slot === "top" || fitted.slot === "dress") {
                    innerTopTargets.push(...fitted.bvhTargets);
                }
            }
        }

        for (const { layer, idx } of outerQueue) {
            const fitted = fitSingleWardrobeLayer(layer, idx, root, rig.primarySkeleton, bodyTarget, innerTopTargets);
            if (fitted) {
                fittedLayers.push(fitted);
            }
        }

        applyCloseSurfaceBodyMask(rig.primarySkeleton, rig.bodyMeshes, bodyTarget, fittedLayers, maskOccludedBody);
        return fittedLayers;
    } finally {
        bodyTarget.full.geo.dispose();
        bodyTarget.noArms.geo.dispose();
        bodyTarget.noHands.geo.dispose();
    }
}

/**
 * Synchronously compiles a `[1, 1, 1]` SI playable character `KhrAssetBundle` with 55-bone VRM skeleton,
 * canonical `BODY_SOCKET_IDS` + 10 `IK_*` finger sockets, 7 `Ecctrl` locomotion clips (+ `Driving_Loop`),
 * and optional multi-layer BVH-conformed wardrobe.
 */
export function compilePersonBundle(
    recipe?: Partial<PersonRecipe>,
    wardrobe: readonly WardrobeLayerSpec[] = [],
): KhrAssetBundle {
    const generated = generateRiggedScaffoldPerson(recipe);
    if (wardrobe.length > 0) {
        applyWardrobeInPlace(generated.root, wardrobe, true);
    }
    const bundle = buildPersonBundleFromRoot(generated.root, generated.recipe.heightM);
    assertSceneIdentityWorldScale(bundle.scene);
    return bundle;
}

/**
 * Clones `person` and conforms `wardrobe` layers onto its skeleton using 3-slice arm-filtered `MeshBVH`s,
 * `0.0004 m`-welded 8-ring anti-penetration diffusion, `innerTopTargets` `+3.5 mm` outer-over-inner stacking,
 * and `0.034 m` non-destructive body triangle occlusion masking.
 */
export function fitWardrobeToPersonBundle(
    person: KhrAssetBundle,
    wardrobe: readonly WardrobeLayerSpec[],
    options?: { readonly maskOccludedBody?: boolean },
): KhrAssetBundle {
    const cloned = cloneKhrBundle(person);
    // Isolate cloned body BufferGeometries by deterministic traversal index (preserving WeakMap original indices)
    const origBodyMeshes: THREE.Mesh[] = [];
    person.scene.traverse((o) => {
        if ((o as THREE.Mesh).isMesh && !o.userData?.isWardrobeGarment) {
            origBodyMeshes.push(o as THREE.Mesh);
        }
    });
    let bodyCursor = 0;
    cloned.scene.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh || m.userData?.isWardrobeGarment || !m.geometry) return;
        const srcMesh = origBodyMeshes[bodyCursor++];
        const prevOrigIdx =
            getOriginalBodyIndex(m) ??
            getOriginalBodyIndex(m.geometry) ??
            (srcMesh ? (getOriginalBodyIndex(srcMesh) ?? getOriginalBodyIndex(srcMesh.geometry)) : undefined);
        m.geometry = m.geometry.clone();
        if (prevOrigIdx) {
            const clonedOrig = prevOrigIdx.clone();
            setOriginalBodyIndex(m, clonedOrig);
            setOriginalBodyIndex(m.geometry, clonedOrig);
        }
    });

    // Remove and dispose previously fitted wardrobe groups if re-fitting onto an already dressed clone
    const stale: THREE.Object3D[] = [];
    cloned.scene.traverse((o) => {
        if (o !== cloned.scene && o.parent === cloned.scene && o.userData?.isWardrobeGarment) {
            stale.push(o);
        }
    });
    for (const s of stale) {
        cloned.scene.remove(s);
        disposeObjectTree(s);
    }

    applyWardrobeInPlace(cloned.scene, wardrobe, options?.maskOccludedBody ?? true);
    cloned.scene.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(cloned.scene);
    const heightM = box.isEmpty() ? 1.75 : Math.max(0.5, box.max.y - box.min.y);
    const out = buildPersonBundleFromRoot(cloned.scene, heightM);
    assertSceneIdentityWorldScale(out.scene);
    return out;
}

/**
 * Auto-rigs an unrigged static character `KhrAssetBundle` onto the canonical `[1, 1, 1]` SI 55-bone humanoid
 * skeleton with `fingerToHandMap` phalange consolidation, canonical sockets, and 7 `Ecctrl` locomotion clips.
 */
export function autoRigCharacterBundle(
    rawBundle: KhrAssetBundle,
    options?: { readonly heightM?: number },
): KhrAssetBundle {
    const riggedRoot = autoRigStaticCharacterScene(rawBundle.scene, options?.heightM);
    const box = new THREE.Box3().setFromObject(riggedRoot);
    const heightM = box.isEmpty() ? (options?.heightM ?? 1.75) : Math.max(0.5, box.max.y - box.min.y);
    const bundle = buildPersonBundleFromRoot(riggedRoot, heightM);
    assertSceneIdentityWorldScale(bundle.scene);
    return bundle;
}

/**
 * Exports any compiled or auto-rigged `[1, 1, 1]` SI person `KhrAssetBundle` (including `SkinnedMesh`es,
 * `root.animations` locomotion clips, canonical sockets, and capsule `KHR_physics_rigid_bodies` collider)
 * to a validated binary `.glb`.
 */
export async function exportPersonBundleToKhrGlb(bundle: KhrAssetBundle): Promise<ArrayBuffer> {
    ensureHeadlessFileReader();
    const root = bundle.scene;
    const body = bundle.bodies[0];
    const col = body?.colliders[0];

    const colNodeName = `${root.name || "KolmoPerson"}_CapsuleCol`;
    let tempColNode: THREE.Object3D | null = null;
    if (col && !root.getObjectByName(colNodeName)) {
        tempColNode = new THREE.Object3D();
        tempColNode.name = colNodeName;
        tempColNode.position.set(col.localPosition[0], col.localPosition[1], col.localPosition[2]);
        tempColNode.scale.set(1, 1, 1);
        root.add(tempColNode);
    }

    try {
        const specs: KhrExportNodeSpec[] = [];
        const seenSpecNodes = new Set<string>();

        if (body && col && col.shape.type === "capsule") {
            // Omit optional centerOfMass/inertiaDiagonal/inertiaOrientation so Rapier WASM
            // computes exact rigid-body mass properties natively from the capsule collider.
            specs.push({
                nodeName: root.name,
                motion: { isKinematic: false, mass: body.mass },
                extras: { role: body.role ?? "character" },
            });
            seenSpecNodes.add(root.name);
            specs.push({
                nodeName: colNodeName,
                collider: {
                    shape: {
                        type: "capsule",
                        height: col.shape.height,
                        radiusTop: col.shape.radiusTop,
                        radiusBottom: col.shape.radiusBottom,
                    },
                    friction: col.friction ?? 0.5,
                    restitution: col.restitution ?? 0,
                },
            });
            seenSpecNodes.add(colNodeName);
        }

        for (const sockKey of Object.keys(bundle.socketPoses)) {
            const pose = bundle.socketPoses[sockKey]!;
            const sceneObj = root.getObjectByName(pose.name) ?? root.getObjectByName(sockKey);
            if (!sceneObj || seenSpecNodes.has(sceneObj.name)) continue;
            seenSpecNodes.add(sceneObj.name);
            specs.push({
                nodeName: sceneObj.name,
                extras: {
                    ...(sceneObj.userData ?? {}),
                    socketId: pose.name,
                },
            });
        }

        const animations = root.animations && root.animations.length > 0 ? [...root.animations] : [];
        if (animations.length === 0) {
            return await exportKhrGlb(root, specs, { kolmoPersonVersion: 1 });
        }

        // Preserve root.animations clips (exportKhrGlb does not forward GLTFExporter options.animations)
        const rawBuf = await exportSceneToRawGlb(root, { animations });
        return patchGlbJsonChunk(rawBuf, (gltf) => {
            const nodes = gltf.nodes ?? [];
            const idxByName = new Map<string, number>();
            nodes.forEach((n, idx) => {
                if (n.name && !idxByName.has(n.name)) idxByName.set(n.name, idx);
            });

            const used = new Set(gltf.extensionsUsed ?? []);
            gltf.extensions ??= {};

            for (const spec of specs) {
                const nodeIdx = idxByName.get(spec.nodeName);
                if (nodeIdx === undefined) continue;
                const gltfNode = nodes[nodeIdx]!;
                if (spec.extras) {
                    gltfNode.extras = { ...(gltfNode.extras ?? {}), ...spec.extras };
                }
                if (spec.motion) {
                    gltfNode.extensions = {
                        ...(gltfNode.extensions ?? {}),
                        KHR_physics_rigid_bodies: {
                            motion: {
                                isKinematic: Boolean(spec.motion.isKinematic),
                                ...(spec.motion.mass !== undefined ? { mass: spec.motion.mass } : {}),
                            },
                        },
                    };
                    used.add("KHR_physics_rigid_bodies");
                }
                if (spec.collider?.shape && spec.collider.shape.type === "capsule") {
                    gltfNode.extensions = {
                        ...(gltfNode.extensions ?? {}),
                        KHR_physics_rigid_bodies: {
                            collider: {
                                geometry: { shape: 0 },
                                physicsMaterial: 0,
                            },
                        },
                    };
                    used.add("KHR_implicit_shapes");
                    used.add("KHR_physics_rigid_bodies");
                    gltf.extensions.KHR_implicit_shapes = {
                        shapes: [
                            {
                                type: "capsule",
                                capsule: {
                                    height: spec.collider.shape.height,
                                    radiusTop: spec.collider.shape.radiusTop,
                                    radiusBottom: spec.collider.shape.radiusBottom,
                                },
                            },
                        ],
                    };
                    gltf.extensions.KHR_physics_rigid_bodies = {
                        physicsMaterials: [
                            {
                                staticFriction: spec.collider.friction ?? 0.5,
                                dynamicFriction: spec.collider.friction ?? 0.5,
                                restitution: spec.collider.restitution ?? 0,
                            },
                        ],
                    };
                }
            }

            const scene = gltf.scenes?.[gltf.scene ?? 0];
            if (scene) {
                scene.extras = { ...(scene.extras ?? {}), kolmoPersonVersion: 1 };
            }
            if (used.size > 0) {
                gltf.extensionsUsed = [...used];
            }
        });
    } finally {
        if (tempColNode) {
            root.remove(tempColNode);
        }
    }
}

/**
 * Exports a compiled `[1, 1, 1]` SI person + layered wardrobe to a binary `KHR_physics_rigid_bodies` `.glb`.
 */
export async function exportPersonKhrGlb(
    recipe?: Partial<PersonRecipe>,
    wardrobe: readonly WardrobeLayerSpec[] = [],
): Promise<ArrayBuffer> {
    const bundle = compilePersonBundle(recipe, wardrobe);
    try {
        return await exportPersonBundleToKhrGlb(bundle);
    } finally {
        disposeKhrBundle(bundle);
    }
}
