import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";

/**
 * Small JSON recipe for the Kolmo Body compiler (`kolmo/compile-body`).
 * Follows the Kolmo "one road" contract:
 *   BodyRecipe JSON -> compileKolmoBodyGlb() -> KHR/socket-tagged .GLB -> importBodyAsset / loadKhrGlb
 *
 * Operates on homologous CC0 dual-mesh humanoid base pairs (`kolmo-female-tpose.glb` &
 * `kolmo-male-tpose.glb`) sharing a 53-bone game-engine humanoid rig
 * (including all 30 finger bones: thumb/index/middle/ring/pinky 01..03 L & R).
 */
export interface KolmoBodyRecipe {
    readonly schema: "kolmo.body.recipe/v1";
    readonly heightM: number;
    readonly frameBlend: number;
    readonly chestLeft: number;
    readonly chestRight: number;
    readonly linkChestLR: boolean;
    readonly shoulderWidth: number;
    readonly waistGirth: number;
    readonly hipWidth: number;
    readonly muscle: number;
    readonly armLength: number;
    readonly legLength: number;
}

export const DEFAULT_KOLMO_BODY_RECIPE: KolmoBodyRecipe = Object.freeze({
    schema: "kolmo.body.recipe/v1",
    heightM: 1.75,
    frameBlend: 0.5,
    chestLeft: 0.5,
    chestRight: 0.5,
    linkChestLR: true,
    shoulderWidth: 1.0,
    waistGirth: 1.0,
    hipWidth: 1.0,
    muscle: 1.0,
    armLength: 1.0,
    legLength: 1.0,
});

export function resolveKolmoBodyRecipe(input: Partial<KolmoBodyRecipe> = {}): KolmoBodyRecipe {
    const clampNum = (val: unknown, fallback: number, min: number, max: number): number => {
        const n = typeof val === "number" && Number.isFinite(val) ? val : fallback;
        return Math.min(max, Math.max(min, n));
    };
    const chestLeft = clampNum(input.chestLeft, DEFAULT_KOLMO_BODY_RECIPE.chestLeft, 0, 1.5);
    const linkChestLR = input.linkChestLR ?? DEFAULT_KOLMO_BODY_RECIPE.linkChestLR;
    const chestRight = linkChestLR
        ? chestLeft
        : clampNum(input.chestRight, DEFAULT_KOLMO_BODY_RECIPE.chestRight, 0, 1.5);

    return {
        schema: "kolmo.body.recipe/v1",
        heightM: clampNum(input.heightM, DEFAULT_KOLMO_BODY_RECIPE.heightM, 0.8, 2.35),
        frameBlend: clampNum(input.frameBlend, DEFAULT_KOLMO_BODY_RECIPE.frameBlend, 0, 1),
        chestLeft,
        chestRight,
        linkChestLR,
        shoulderWidth: clampNum(input.shoulderWidth, DEFAULT_KOLMO_BODY_RECIPE.shoulderWidth, 0.75, 1.35),
        waistGirth: clampNum(input.waistGirth, DEFAULT_KOLMO_BODY_RECIPE.waistGirth, 0.75, 1.45),
        hipWidth: clampNum(input.hipWidth, DEFAULT_KOLMO_BODY_RECIPE.hipWidth, 0.75, 1.4),
        muscle: clampNum(input.muscle, DEFAULT_KOLMO_BODY_RECIPE.muscle, 0.75, 1.5),
        armLength: clampNum(input.armLength, DEFAULT_KOLMO_BODY_RECIPE.armLength, 0.85, 1.2),
        legLength: clampNum(input.legLength, DEFAULT_KOLMO_BODY_RECIPE.legLength, 0.88, 1.15),
    };
}

export interface HomologousBasePairBuffers {
    readonly femaleGlb: ArrayBuffer;
    readonly maleGlb: ArrayBuffer;
}

export interface MeshMorphTemplate {
    readonly name: string;
    readonly mascNormPos: Float32Array;
    readonly femNormPos: Float32Array;
    readonly leftChestMask: Float32Array;
    readonly rightChestMask: Float32Array;
    readonly dominantBone: Uint16Array;
    readonly skinIndices: Uint16Array;
    readonly skinWeights: Float32Array;
}

export interface KolmoHomologousTemplate {
    readonly femaleBuffer: ArrayBuffer;
    readonly mascHeightM: number;
    readonly femHeightM: number;
    readonly boneNames: readonly string[];
    readonly boneParentIdx: Int16Array;
    readonly mascBoneNormWorld: Float32Array;
    readonly femBoneNormWorld: Float32Array;
    readonly femBoneLocalQuat: Float32Array;
    readonly meshes: readonly MeshMorphTemplate[];
}

export function smoothBand(v: number, lo: number, hi: number): number {
    const t = THREE.MathUtils.clamp((v - lo) / Math.max(1e-6, hi - lo), 0, 1);
    return t * t * (3 - 2 * t);
}

export async function parseHomologousGlbScene(buffer: ArrayBuffer): Promise<GLTF> {
    await MeshoptDecoder.ready;
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    return loader.parseAsync(buffer.slice(0), "");
}

export function collectSkinnedMeshes(root: THREE.Object3D): THREE.SkinnedMesh[] {
    const out: THREE.SkinnedMesh[] = [];
    root.traverse((obj) => {
        if ((obj as THREE.SkinnedMesh).isSkinnedMesh) out.push(obj as THREE.SkinnedMesh);
    });
    return out;
}

/**
 * Builds and caches the homologous CC0 dual-mesh morph template from a matching
 * female/male base `.glb` pair.
 */
export async function buildKolmoHomologousTemplate(
    pair: HomologousBasePairBuffers,
): Promise<KolmoHomologousTemplate> {
    const [femGltf, mascGltf] = await Promise.all([
        parseHomologousGlbScene(pair.femaleGlb),
        parseHomologousGlbScene(pair.maleGlb),
    ]);

    femGltf.scene.updateMatrixWorld(true);
    mascGltf.scene.updateMatrixWorld(true);

    const femMeshes = collectSkinnedMeshes(femGltf.scene);
    const mascMeshes = collectSkinnedMeshes(mascGltf.scene);
    if (femMeshes.length === 0 || femMeshes.length !== mascMeshes.length) {
        throw new Error("Homologous CC0 body pair requires matching SkinnedMesh primitives");
    }

    const femSkel = femMeshes[0]!.skeleton;
    const mascSkel = mascMeshes[0]!.skeleton;
    if (femSkel.bones.length !== mascSkel.bones.length) {
        throw new Error("Homologous CC0 body pair bone count mismatch");
    }

    const measureBounds = (meshes: THREE.SkinnedMesh[]) => {
        const box = new THREE.Box3();
        const v = new THREE.Vector3();
        for (const sm of meshes) {
            const p = sm.geometry.getAttribute("position");
            for (let i = 0; i < p.count; i++) {
                v.fromBufferAttribute(p, i).applyMatrix4(sm.matrixWorld);
                box.expandByPoint(v);
            }
        }
        return box;
    };

    const femBox = measureBounds(femMeshes);
    const mascBox = measureBounds(mascMeshes);
    const femHeightM = Math.max(0.5, femBox.max.y - femBox.min.y);
    const mascHeightM = Math.max(0.5, mascBox.max.y - mascBox.min.y);

    const boneCount = femSkel.bones.length;
    const boneNames = femSkel.bones.map((b) => b.name);
    const boneIdxByObj = new Map<THREE.Object3D, number>();
    femSkel.bones.forEach((b, idx) => boneIdxByObj.set(b, idx));

    const boneParentIdx = new Int16Array(boneCount);
    const femBoneNormWorld = new Float32Array(boneCount * 3);
    const mascBoneNormWorld = new Float32Array(boneCount * 3);
    const femBoneLocalQuat = new Float32Array(boneCount * 4);
    const tmpV = new THREE.Vector3();

    for (let b = 0; b < boneCount; b++) {
        const fb = femSkel.bones[b]!;
        const mb = mascSkel.bones[b]!;
        boneParentIdx[b] = fb.parent && boneIdxByObj.has(fb.parent) ? boneIdxByObj.get(fb.parent)! : -1;

        fb.getWorldPosition(tmpV);
        femBoneNormWorld[b * 3] = tmpV.x / femHeightM;
        femBoneNormWorld[b * 3 + 1] = (tmpV.y - femBox.min.y) / femHeightM;
        femBoneNormWorld[b * 3 + 2] = tmpV.z / femHeightM;

        mb.getWorldPosition(tmpV);
        mascBoneNormWorld[b * 3] = tmpV.x / mascHeightM;
        mascBoneNormWorld[b * 3 + 1] = (tmpV.y - mascBox.min.y) / mascHeightM;
        mascBoneNormWorld[b * 3 + 2] = tmpV.z / mascHeightM;

        femBoneLocalQuat[b * 4] = fb.quaternion.x;
        femBoneLocalQuat[b * 4 + 1] = fb.quaternion.y;
        femBoneLocalQuat[b * 4 + 2] = fb.quaternion.z;
        femBoneLocalQuat[b * 4 + 3] = fb.quaternion.w;
    }

    const armBoneSet = new Set<number>();
    boneNames.forEach((name, idx) => {
        if (/upperarm|lowerarm|hand|thumb|index|middle|ring|pinky/i.test(name)) armBoneSet.add(idx);
    });

    const meshes: MeshMorphTemplate[] = [];
    const vf = new THREE.Vector3();
    const vm = new THREE.Vector3();

    for (let mi = 0; mi < femMeshes.length; mi++) {
        const fSm = femMeshes[mi]!;
        const mSm = mascMeshes[mi]!;
        const fPos = fSm.geometry.getAttribute("position");
        const mPos = mSm.geometry.getAttribute("position");
        if (fPos.count !== mPos.count) {
            throw new Error(`Vertex count mismatch on primitive ${fSm.name}: ${fPos.count} vs ${mPos.count}`);
        }

        const vCount = fPos.count;
        const femNormPos = new Float32Array(vCount * 3);
        const mascNormPos = new Float32Array(vCount * 3);
        const leftChestMask = new Float32Array(vCount);
        const rightChestMask = new Float32Array(vCount);
        const dominantBone = new Uint16Array(vCount);
        const skinIndices = new Uint16Array(vCount * 4);
        const skinWeights = new Float32Array(vCount * 4);

        const siAttr = fSm.geometry.getAttribute("skinIndex");
        const swAttr = fSm.geometry.getAttribute("skinWeight");

        for (let i = 0; i < vCount; i++) {
            vf.fromBufferAttribute(fPos, i).applyMatrix4(fSm.matrixWorld);
            vm.fromBufferAttribute(mPos, i).applyMatrix4(mSm.matrixWorld);

            const fnx = vf.x / femHeightM;
            const fny = (vf.y - femBox.min.y) / femHeightM;
            const fnz = vf.z / femHeightM;

            femNormPos[i * 3] = fnx;
            femNormPos[i * 3 + 1] = fny;
            femNormPos[i * 3 + 2] = fnz;

            mascNormPos[i * 3] = vm.x / mascHeightM;
            mascNormPos[i * 3 + 1] = (vm.y - mascBox.min.y) / mascHeightM;
            mascNormPos[i * 3 + 2] = vm.z / mascHeightM;

            let bestB = 0;
            let bestW = -1;
            let armWeightSum = 0;
            for (let k = 0; k < 4; k++) {
                const bi = siAttr ? Math.round(siAttr.getComponent(i, k)) : 0;
                const bw = swAttr ? swAttr.getComponent(i, k) : k === 0 ? 1 : 0;
                skinIndices[i * 4 + k] = bi;
                skinWeights[i * 4 + k] = bw;
                if (bw > bestW) {
                    bestW = bw;
                    bestB = bi;
                }
                if (armBoneSet.has(bi)) armWeightSum += bw;
            }
            dominantBone[i] = bestB;

            const torsoOnly = 1 - THREE.MathUtils.clamp(armWeightSum * 2.2, 0, 1);
            if (torsoOnly > 1e-3 && fny > 0.63 && fny < 0.84 && fnz > -0.01 && Math.abs(fnx) < 0.155) {
                const wy = smoothBand(fny, 0.635, 0.69) * (1 - smoothBand(fny, 0.79, 0.835));
                const wz = smoothBand(fnz, -0.005, 0.035);
                const wxOuter = 1 - smoothBand(Math.abs(fnx), 0.115, 0.152);
                const pectoralEnv = torsoOnly * wy * wz * wxOuter;
                leftChestMask[i] = pectoralEnv * smoothBand(fnx, -0.012, 0.014);
                rightChestMask[i] = pectoralEnv * (1 - smoothBand(fnx, -0.014, 0.012));
            }
        }

        meshes.push({
            name: fSm.name,
            mascNormPos,
            femNormPos,
            leftChestMask,
            rightChestMask,
            dominantBone,
            skinIndices,
            skinWeights,
        });
    }

    return {
        femaleBuffer: pair.femaleGlb.slice(0),
        mascHeightM,
        femHeightM,
        boneNames,
        boneParentIdx,
        mascBoneNormWorld,
        femBoneNormWorld,
        femBoneLocalQuat,
        meshes,
    };
}
