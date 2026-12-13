import * as THREE from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { ensureHeadlessFileReader } from "@khr3/core";
import { BODY_RIG_SOCKET_IDS, type BodyRigSocketId, type WeaponIkAnchorId } from "./types.ts";
import {
    DEFAULT_KOLMO_BODY_RECIPE,
    buildKolmoHomologousTemplate,
    collectSkinnedMeshes,
    parseHomologousGlbScene,
    resolveKolmoBodyRecipe,
    smoothBand,
    type HomologousBasePairBuffers,
    type KolmoBodyRecipe,
    type KolmoHomologousTemplate,
} from "./homologousTemplate.ts";

export {
    DEFAULT_KOLMO_BODY_RECIPE,
    buildKolmoHomologousTemplate,
    resolveKolmoBodyRecipe,
    type HomologousBasePairBuffers,
    type KolmoBodyRecipe,
    type KolmoHomologousTemplate,
};

const FINGER_SOCKET_MAP: ReadonlyArray<{
    readonly anchorId: WeaponIkAnchorId;
    readonly boneName: string;
}> = [
    { anchorId: "IK_Thumb_Primary", boneName: "thumb_03_r" },
    { anchorId: "IK_Index_Primary", boneName: "index_03_r" },
    { anchorId: "IK_Middle_Primary", boneName: "middle_03_r" },
    { anchorId: "IK_Ring_Primary", boneName: "ring_03_r" },
    { anchorId: "IK_Pinky_Primary", boneName: "pinky_03_r" },
    { anchorId: "IK_Thumb_Secondary", boneName: "thumb_03_l" },
    { anchorId: "IK_Index_Secondary", boneName: "index_03_l" },
    { anchorId: "IK_Middle_Secondary", boneName: "middle_03_l" },
    { anchorId: "IK_Ring_Secondary", boneName: "ring_03_l" },
    { anchorId: "IK_Pinky_Secondary", boneName: "pinky_03_l" },
];

/**
 * Evaluates deformed world-space vertex positions and joint world positions for a `KolmoBodyRecipe`
 * (supporting unilateral left/right chest asymmetry) in < 1.2 ms.
 */
export function evaluateHomologousBodyMorph(
    template: KolmoHomologousTemplate,
    rawRecipe: Partial<KolmoBodyRecipe>,
    outBoneWorld?: Float32Array,
    outMeshPositions?: Float32Array[],
): {
    recipe: KolmoBodyRecipe;
    boneWorld: Float32Array;
    meshPositions: Float32Array[];
} {
    const r = resolveKolmoBodyRecipe(rawRecipe);
    const boneCount = template.boneNames.length;
    const boneWorld = outBoneWorld ?? new Float32Array(boneCount * 3);
    const f = r.frameBlend;
    const h = r.heightM;

    const baseBoneWorld = new Float32Array(boneCount * 3);
    for (let b = 0; b < boneCount; b++) {
        const b3 = b * 3;
        baseBoneWorld[b3] = THREE.MathUtils.lerp(template.mascBoneNormWorld[b3]!, template.femBoneNormWorld[b3]!, f) * h;
        baseBoneWorld[b3 + 1] = THREE.MathUtils.lerp(template.mascBoneNormWorld[b3 + 1]!, template.femBoneNormWorld[b3 + 1]!, f) * h;
        baseBoneWorld[b3 + 2] = THREE.MathUtils.lerp(template.mascBoneNormWorld[b3 + 2]!, template.femBoneNormWorld[b3 + 2]!, f) * h;
    }

    const idxOf = (name: string) => template.boneNames.indexOf(name);
    const pelvisIdx = Math.max(0, idxOf("pelvis") >= 0 ? idxOf("pelvis") : idxOf("hips"));
    const basePelvisY = baseBoneWorld[pelvisIdx * 3 + 1]!;

    const newPelvisY = basePelvisY * r.legLength;
    const upperTorsoScaleY = (h - newPelvisY) / Math.max(0.15, h - basePelvisY);
    const mapY = (y: number): number =>
        y <= basePelvisY ? y * r.legLength : newPelvisY + (y - basePelvisY) * upperTorsoScaleY;

    const boneShiftDelta = new Float32Array(boneCount * 3);
    const clavicleL = idxOf("clavicle_l") >= 0 ? idxOf("clavicle_l") : idxOf("leftShoulder");
    const clavicleR = idxOf("clavicle_r") >= 0 ? idxOf("clavicle_r") : idxOf("rightShoulder");
    const upperArmL = idxOf("upperarm_l") >= 0 ? idxOf("upperarm_l") : idxOf("leftUpperArm");
    const upperArmR = idxOf("upperarm_r") >= 0 ? idxOf("upperarm_r") : idxOf("rightUpperArm");

    const baseShoulderXL = upperArmL >= 0 ? baseBoneWorld[upperArmL * 3]! : 0.18 * h;
    const baseShoulderXR = upperArmR >= 0 ? baseBoneWorld[upperArmR * 3]! : -0.18 * h;
    const shoulderShiftL = baseShoulderXL * (r.shoulderWidth - 1);
    const shoulderShiftR = baseShoulderXR * (r.shoulderWidth - 1);

    for (let b = 0; b < boneCount; b++) {
        const name = template.boneNames[b]!;
        const bx = baseBoneWorld[b * 3]!;
        const by = baseBoneWorld[b * 3 + 1]!;
        const bz = baseBoneWorld[b * 3 + 2]!;

        let nx = bx;
        const ny = mapY(by);
        if (b === clavicleL) nx = bx + shoulderShiftL * 0.35;
        else if (b === clavicleR) nx = bx + shoulderShiftR * 0.35;
        else if ((/_l$/i.test(name) || /^left/i.test(name)) && /upperarm|lowerarm|hand|thumb|index|middle|ring|pinky|little/i.test(name)) {
            nx = baseShoulderXL + shoulderShiftL + (bx - baseShoulderXL) * r.armLength;
        } else if ((/_r$/i.test(name) || /^right/i.test(name)) && /upperarm|lowerarm|hand|thumb|index|middle|ring|pinky|little/i.test(name)) {
            nx = baseShoulderXR + shoulderShiftR + (bx - baseShoulderXR) * r.armLength;
        } else if (/thigh|calf|foot|ball|leg|toes/i.test(name)) {
            nx = bx * r.hipWidth;
        }

        boneWorld[b * 3] = nx;
        boneWorld[b * 3 + 1] = ny;
        boneWorld[b * 3 + 2] = bz;
        boneShiftDelta[b * 3] = nx - bx;
        boneShiftDelta[b * 3 + 1] = ny - by;
        boneShiftDelta[b * 3 + 2] = 0;
    }

    const meshPositions = outMeshPositions ?? template.meshes.map((m) => new Float32Array(m.femNormPos.length));

    for (let mi = 0; mi < template.meshes.length; mi++) {
        const tmpl = template.meshes[mi]!;
        const dst = meshPositions[mi]!;
        const vCount = tmpl.femNormPos.length / 3;
        const isEyeMesh = /sphere/i.test(tmpl.name);

        for (let i = 0; i < vCount; i++) {
            const i3 = i * 3;
            const mx = tmpl.mascNormPos[i3]!;
            const my = tmpl.mascNormPos[i3 + 1]!;
            const mz = tmpl.mascNormPos[i3 + 2]!;
            const fx = tmpl.femNormPos[i3]!;
            const fy = tmpl.femNormPos[i3 + 1]!;
            const fz = tmpl.femNormPos[i3 + 2]!;

            let px = THREE.MathUtils.lerp(mx, fx, f);
            let py = THREE.MathUtils.lerp(my, fy, f);
            let pz = THREE.MathUtils.lerp(mz, fz, f);

            const wL = tmpl.leftChestMask[i]!;
            const wR = tmpl.rightChestMask[i]!;
            if (!isEyeMesh && (wL > 1e-4 || wR > 1e-4)) {
                const chestDeltaFactor = wL * (r.chestLeft - f) + wR * (r.chestRight - f);
                px += (fx - mx) * chestDeltaFactor;
                py += (fy - my) * chestDeltaFactor;
                pz += (fz - mz) * chestDeltaFactor;
            }

            let wx = px * h;
            let wy = py * h;
            let wz = pz * h;

            if (!isEyeMesh) {
                const waistEnv = smoothBand(py, 0.49, 0.57) * (1 - smoothBand(py, 0.62, 0.7));
                const hipEnv = smoothBand(py, 0.36, 0.47) * (1 - smoothBand(py, 0.55, 0.63));
                const shoulderTorsoEnv = smoothBand(py, 0.68, 0.79) * (1 - smoothBand(py, 0.84, 0.89));
                const torsoMask = Math.abs(px) < 0.175 ? 1 - smoothBand(Math.abs(px), 0.135, 0.175) : 0;
                if (torsoMask > 0) {
                    wx *=
                        1 +
                        waistEnv * torsoMask * (r.waistGirth - 1) +
                        hipEnv * torsoMask * (r.hipWidth - 1) * 0.65 +
                        shoulderTorsoEnv * torsoMask * (r.shoulderWidth - 1) * 0.55;
                    wz *= 1 + waistEnv * torsoMask * (r.waistGirth - 1) * 0.85 + hipEnv * torsoMask * (r.hipWidth - 1) * 0.45;
                }
            }

            let dx = 0;
            let dy = 0;
            let dz = 0;
            const i4 = i * 4;
            for (let k = 0; k < 4; k++) {
                const bi = tmpl.skinIndices[i4 + k]!;
                const bw = tmpl.skinWeights[i4 + k]!;
                if (bw <= 1e-5) continue;
                dx += boneShiftDelta[bi * 3]! * bw;
                dy += boneShiftDelta[bi * 3 + 1]! * bw;
                dz += boneShiftDelta[bi * 3 + 2]! * bw;
            }
            wx += dx;
            wy += dy;
            wz += dz;

            if (!isEyeMesh && Math.abs(r.muscle - 1) > 1e-3) {
                const dom = tmpl.dominantBone[i]!;
                const bName = template.boneNames[dom] ?? "";
                if (!/head|neck|thumb|index|middle|ring|pinky|little|foot|ball|toes/i.test(bName)) {
                    const bx = boneWorld[dom * 3]!;
                    const by = boneWorld[dom * 3 + 1]!;
                    const bz = boneWorld[dom * 3 + 2]!;
                    const mul = /upperarm|lowerarm|thigh|calf|leg/i.test(bName) ? r.muscle - 1 : (r.muscle - 1) * 0.45;
                    if (/upperarm|lowerarm|hand/i.test(bName)) {
                        wy = by + (wy - by) * (1 + mul);
                        wz = bz + (wz - bz) * (1 + mul);
                    } else {
                        wx = bx + (wx - bx) * (1 + mul);
                        wz = bz + (wz - bz) * (1 + mul);
                    }
                }
            }

            dst[i3] = wx;
            dst[i3 + 1] = wy;
            dst[i3 + 2] = wz;
        }
    }

    return { recipe: r, boneWorld, meshPositions };
}

export function applyKolmoMorphToLiveScene(
    sceneRoot: THREE.Object3D,
    template: KolmoHomologousTemplate,
    rawRecipe: Partial<KolmoBodyRecipe>,
): KolmoBodyRecipe {
    const { recipe, boneWorld, meshPositions } = evaluateHomologousBodyMorph(template, rawRecipe);
    const skinned = collectSkinnedMeshes(sceneRoot);
    if (skinned.length !== template.meshes.length) return recipe;

    const skel = skinned[0]!.skeleton;
    const parentQuatInv = new THREE.Quaternion();
    const parentWorld = new THREE.Vector3();
    const localPos = new THREE.Vector3();

    for (let b = 0; b < skel.bones.length; b++) {
        const bone = skel.bones[b]!;
        bone.quaternion.set(
            template.femBoneLocalQuat[b * 4]!,
            template.femBoneLocalQuat[b * 4 + 1]!,
            template.femBoneLocalQuat[b * 4 + 2]!,
            template.femBoneLocalQuat[b * 4 + 3]!,
        );
        bone.scale.set(1, 1, 1);
    }
    sceneRoot.updateMatrixWorld(true);

    for (let b = 0; b < skel.bones.length; b++) {
        const bone = skel.bones[b]!;
        localPos.set(boneWorld[b * 3]!, boneWorld[b * 3 + 1]!, boneWorld[b * 3 + 2]!);
        if (bone.parent) {
            bone.parent.updateWorldMatrix(true, false);
            bone.parent.getWorldPosition(parentWorld);
            bone.parent.getWorldQuaternion(parentQuatInv).invert();
            localPos.sub(parentWorld).applyQuaternion(parentQuatInv);
        }
        bone.position.copy(localPos);
        bone.updateMatrixWorld(true);
    }

    const invMeshWorld = new THREE.Matrix4();
    const v = new THREE.Vector3();

    for (let mi = 0; mi < skinned.length; mi++) {
        const sm = skinned[mi]!;
        sm.updateWorldMatrix(true, false);
        invMeshWorld.copy(sm.matrixWorld).invert();
        const srcArr = meshPositions[mi]!;
        const posAttr = sm.geometry.getAttribute("position") as THREE.BufferAttribute;
        for (let i = 0; i < posAttr.count; i++) {
            v.set(srcArr[i * 3]!, srcArr[i * 3 + 1]!, srcArr[i * 3 + 2]!).applyMatrix4(invMeshWorld);
            posAttr.setXYZ(i, v.x, v.y, v.z);
        }
        posAttr.needsUpdate = true;
        sm.geometry.computeVertexNormals();
        sm.geometry.computeBoundingBox();
        sm.geometry.computeBoundingSphere();
    }

    sceneRoot.updateMatrixWorld(true);
    skel.calculateInverses();
    for (const sm of skinned) sm.bind(skel, sm.matrixWorld);
    return recipe;
}

function attachCanonicalBodyAndMeleeSockets(
    sceneRoot: THREE.Object3D,
    bonesByName: Map<string, THREE.Bone>,
    heightM: number,
): void {
    const ensureSocket = (name: string, host: THREE.Object3D | undefined, offset: [number, number, number]) => {
        const existing = sceneRoot.getObjectByName(name);
        if (existing?.parent) existing.parent.remove(existing);
        const node = new THREE.Object3D();
        node.name = name;
        node.position.set(offset[0], offset[1], offset[2]);
        node.scale.set(1, 1, 1);
        node.userData.socketId = name;
        (host ?? sceneRoot).add(node);
    };

    const h = heightM;
    const handR = bonesByName.get("hand_r") ?? bonesByName.get("rightHand");
    const handL = bonesByName.get("hand_l") ?? bonesByName.get("leftHand");
    const head = bonesByName.get("head");
    const chest = bonesByName.get("spine_03") ?? bonesByName.get("spine_02") ?? bonesByName.get("upperChest") ?? bonesByName.get("chest");
    const pelvis = bonesByName.get("pelvis") ?? bonesByName.get("hips");

    const socketSpecs: Array<[BodyRigSocketId, THREE.Object3D | undefined, [number, number, number]]> = [
        ["Socket_Hand_R", handR, [-0.032 * h, -0.012 * h, 0.016 * h]],
        ["Socket_Hand_L", handL, [0.032 * h, -0.012 * h, 0.016 * h]],
        ["Socket_Head", head, [0, 0.048 * h, 0.045 * h]],
        ["Socket_Back", chest, [0, 0.015 * h, -0.088 * h]],
        ["Socket_Grip_R", handR, [-0.042 * h, -0.014 * h, 0.014 * h]],
        ["Socket_Grip_L", handL, [0.042 * h, -0.014 * h, 0.014 * h]],
        ["Socket_Holster_Hip", pelvis, [-0.095 * h, 0.015 * h, 0.02 * h]],
        ["Socket_Back_Sling", chest, [0, 0.022 * h, -0.102 * h]],
    ];
    for (const [id, host, off] of socketSpecs) ensureSocket(id, host, off);

    ensureSocket("IK_Palm_Primary", handR, [-0.042 * h, -0.014 * h, 0.014 * h]);
    ensureSocket("IK_Palm_Secondary", handL, [0.042 * h, -0.014 * h, 0.014 * h]);
    const vrmFallbackMap: Record<string, string> = {
        thumb_03_r: "rightThumbDistal",
        index_03_r: "rightIndexDistal",
        middle_03_r: "rightMiddleDistal",
        ring_03_r: "rightRingDistal",
        pinky_03_r: "rightLittleDistal",
        thumb_03_l: "leftThumbDistal",
        index_03_l: "leftIndexDistal",
        middle_03_l: "leftMiddleDistal",
        ring_03_l: "leftRingDistal",
        pinky_03_l: "leftLittleDistal",
    };
    for (const { anchorId, boneName } of FINGER_SOCKET_MAP) {
        const phalanx = bonesByName.get(boneName) ?? bonesByName.get(vrmFallbackMap[boneName] ?? "");
        if (phalanx) ensureSocket(anchorId, phalanx, [0, 0, 0]);
    }
}

export async function compileKolmoBodyGlb(
    rawRecipe: Partial<KolmoBodyRecipe>,
    template: KolmoHomologousTemplate,
): Promise<{ buffer: ArrayBuffer; recipe: KolmoBodyRecipe; triangleCount: number; boneCount: number }> {
    ensureHeadlessFileReader();
    const gltf = await parseHomologousGlbScene(template.femaleBuffer);
    const root = gltf.scene;
    root.name = "KolmoBody";

    const recipe = applyKolmoMorphToLiveScene(root, template, rawRecipe);
    const skinned = collectSkinnedMeshes(root);
    const bonesByName = new Map<string, THREE.Bone>();
    let triangleCount = 0;
    for (const b of skinned[0]!.skeleton.bones) bonesByName.set(b.name, b);
    for (const sm of skinned) {
        const idx = sm.geometry.getIndex();
        const pos = sm.geometry.getAttribute("position");
        triangleCount += idx ? Math.round(idx.count / 3) : Math.round(pos.count / 3);
    }

    attachCanonicalBodyAndMeleeSockets(root, bonesByName, recipe.heightM);
    root.userData.kolmoBodyRecipe = recipe;
    root.userData.sockets = [
        ...BODY_RIG_SOCKET_IDS,
        "IK_Palm_Primary",
        "IK_Palm_Secondary",
        ...FINGER_SOCKET_MAP.map((f) => f.anchorId),
    ];
    root.updateMatrixWorld(true);

    if (typeof HTMLElement === "undefined") {
        root.traverse((obj) => {
            const m = obj as THREE.Mesh;
            if (!m.isMesh || !m.material) return;
            for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
                const slots = mat as unknown as Record<string, unknown>;
                for (const [k, v] of Object.entries(slots)) {
                    if ((v as THREE.Texture)?.isTexture) slots[k] = null;
                }
            }
        });
    }

    const exported = await new GLTFExporter().parseAsync(root, {
        binary: true,
        trs: true,
        onlyVisible: true,
    });
    if (!(exported instanceof ArrayBuffer)) {
        throw new Error("compileKolmoBodyGlb: GLTFExporter did not return binary ArrayBuffer");
    }

    return { buffer: exported, recipe, triangleCount, boneCount: skinned[0]!.skeleton.bones.length };
}
