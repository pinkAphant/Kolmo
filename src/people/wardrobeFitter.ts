import * as THREE from "three";
import { MeshBVH } from "three-mesh-bvh";
import type {
    GarmentPresetId,
    GarmentSlot,
    WardrobeLayerSpec,
} from "./types.ts";

export interface WeldedGraph {
    readonly vCount: number;
    readonly cCount: number;
    readonly canonOf: Int32Array;
    readonly members: readonly (readonly number[])[];
    readonly adj: readonly Int32Array[];
}

export interface BvhSliceTarget {
    readonly geo: THREE.BufferGeometry;
    readonly bvh: MeshBVH;
}

export interface BindPoseBodyTarget {
    readonly bbox: THREE.Box3;
    readonly size: THREE.Vector3;
    readonly positions: readonly number[];
    readonly chest: { readonly width: number; readonly depth: number; readonly cz: number };
    readonly waist: { readonly width: number; readonly depth: number; readonly cz: number };
    readonly hips: { readonly width: number; readonly depth: number; readonly cz: number };
    readonly shoulderPivot: { readonly x: number; readonly y: number; readonly z: number; readonly armAngleRad: number };
    readonly boneCount: number;
    readonly armBoneSet: ReadonlySet<number>;
    readonly protectedMaskBones: ReadonlySet<number>;
    readonly fingerToHandMap: Int32Array;
    readonly full: BvhSliceTarget;
    readonly noArms: BvhSliceTarget;
    readonly noHands: BvhSliceTarget;
}

export interface GarmentCoverBox {
    readonly slot: GarmentSlot;
    readonly hasSleeves: boolean;
    readonly isShoeOnly: boolean;
    readonly box: THREE.Box3;
    readonly bvh: MeshBVH;
}

export interface FittedGarmentLayer {
    readonly id: string;
    readonly slot: GarmentSlot;
    readonly isOuterLayer: boolean;
    readonly group: THREE.Group;
    readonly meshes: readonly THREE.SkinnedMesh[];
    readonly bvhTargets: readonly BvhSliceTarget[];
    readonly coverBoxes: readonly GarmentCoverBox[];
}

const _garmentCoverBoxes = new WeakMap<THREE.Object3D, readonly GarmentCoverBox[]>();
const _originalBodyIndex = new WeakMap<THREE.Object3D | THREE.BufferGeometry, THREE.BufferAttribute>();

export function getGarmentCoverBoxes(group: THREE.Object3D): readonly GarmentCoverBox[] {
    return _garmentCoverBoxes.get(group) ?? [];
}

export function setGarmentCoverBoxes(group: THREE.Object3D, boxes: readonly GarmentCoverBox[]): void {
    _garmentCoverBoxes.set(group, boxes);
}

export function getOriginalBodyIndex(
    target: THREE.Object3D | THREE.BufferGeometry,
): THREE.BufferAttribute | undefined {
    return _originalBodyIndex.get(target);
}

export function setOriginalBodyIndex(
    target: THREE.Object3D | THREE.BufferGeometry,
    index: THREE.BufferAttribute,
): void {
    _originalBodyIndex.set(target, index);
}

const _v = new THREE.Vector3();
const _p = new THREE.Vector3();
const _hitPt = new THREE.Vector3();
const _triA = new THREE.Vector3();
const _triB = new THREE.Vector3();
const _triC = new THREE.Vector3();
const _e1 = new THREE.Vector3();
const _e2 = new THREE.Vector3();
const _bodyNrm = new THREE.Vector3();
const _diff = new THREE.Vector3();
const _bary = new THREE.Vector3();

/**
 * Welds vertices within `bucketM` (`0.0004 m` = `0.4 mm` in `[1, 1, 1]` SI metres) so double-walled
 * and UV-seamed garments diffuse anti-penetration displacement without splitting seams or hems.
 */
export function buildWeldedGraph(
    posArr: ArrayLike<number>,
    indices: ArrayLike<number> | null,
    bucketM = 0.0004,
): WeldedGraph {
    const vCount = Math.floor(posArr.length / 3);
    const inv = 1 / Math.max(1e-6, bucketM);
    const keyToCanon = new Map<string, number>();
    const canonOf = new Int32Array(vCount);
    const members: number[][] = [];

    for (let i = 0; i < vCount; i++) {
        const kx = Math.round(posArr[i * 3]! * inv);
        const ky = Math.round(posArr[i * 3 + 1]! * inv);
        const kz = Math.round(posArr[i * 3 + 2]! * inv);
        const key = `${kx},${ky},${kz}`;
        let c = keyToCanon.get(key);
        if (c === undefined) {
            c = members.length;
            keyToCanon.set(key, c);
            members.push([i]);
        } else {
            members[c]!.push(i);
        }
        canonOf[i] = c;
    }

    const adjSet = Array.from({ length: members.length }, () => new Set<number>());
    const link = (a: number, b: number): void => {
        const ca = canonOf[a]!;
        const cb = canonOf[b]!;
        if (ca !== cb) {
            adjSet[ca]!.add(cb);
            adjSet[cb]!.add(ca);
        }
    };

    if (indices) {
        for (let i = 0; i + 2 < indices.length; i += 3) {
            link(indices[i]!, indices[i + 1]!);
            link(indices[i + 1]!, indices[i + 2]!);
            link(indices[i + 2]!, indices[i]!);
        }
    } else {
        for (let i = 0; i + 2 < vCount; i += 3) {
            link(i, i + 1);
            link(i + 1, i + 2);
            link(i + 2, i);
        }
    }

    return {
        vCount,
        cCount: members.length,
        canonOf,
        members,
        adj: adjSet.map((s) => Int32Array.from(s)),
    };
}

export function discoverAvatarSkinRig(root: THREE.Object3D): {
    readonly primarySkeleton: THREE.Skeleton;
    readonly bodyMeshes: readonly THREE.SkinnedMesh[];
} | null {
    const bodyMeshes: THREE.SkinnedMesh[] = [];
    let primarySkeleton: THREE.Skeleton | null = null;
    root.traverse((obj) => {
        const sm = obj as THREE.SkinnedMesh;
        if (sm.isSkinnedMesh && sm.geometry && !sm.userData?.isWardrobeGarment) {
            bodyMeshes.push(sm);
            if (!primarySkeleton && sm.skeleton) {
                primarySkeleton = sm.skeleton;
            }
        }
    });
    if (!primarySkeleton || bodyMeshes.length === 0) return null;
    return { primarySkeleton, bodyMeshes };
}

/**
 * Extracts 3-slice bind-pose `MeshBVH` targets (`full`, `noArms` = exclude-all-arms, `noHands` = exclude-hands-and-lower-arms),
 * torso slice dimensions, bind-arm elevation angle, protected mask bones, and `fingerToHandMap`.
 */
export function extractBindPoseBodyTarget(
    primarySkeleton: THREE.Skeleton,
    bodyMeshes: readonly THREE.SkinnedMesh[],
): BindPoseBodyTarget | null {
    if (!primarySkeleton || bodyMeshes.length === 0) return null;

    const boneToIdx = new Map<THREE.Bone | string, number>();
    primarySkeleton.bones.forEach((b, idx) => {
        boneToIdx.set(b, idx);
        if (b.name) boneToIdx.set(b.name, idx);
    });

    const armBoneSet = new Set<number>();
    const handOnlyBoneSet = new Set<number>();
    const protectedMaskBones = new Set<number>();
    let leftHandIdx = -1;
    let rightHandIdx = -1;

    primarySkeleton.bones.forEach((b, idx) => {
        const nm = b.name || "";
        if (/left.*hand$/i.test(nm) || /^hand_l$/i.test(nm)) leftHandIdx = idx;
        if (/right.*hand$/i.test(nm) || /^hand_r$/i.test(nm)) rightHandIdx = idx;
        if (/upperarm|lowerarm|forearm|leftarm|rightarm|arm_[lr]|hand|thumb|index|middle|ring|pinky|little|wrist/i.test(nm)) {
            armBoneSet.add(idx);
        }
        if (/lowerarm|forearm|hand|thumb|index|middle|ring|pinky|little|wrist/i.test(nm)) {
            handOnlyBoneSet.add(idx);
        }
        if (/head|neck|jaw|eye|face|hair|hand|thumb|index|middle|ring|pinky|little|wrist|foot|toes/i.test(nm)) {
            protectedMaskBones.add(idx);
        }
    });

    const fingerToHandMap = new Int32Array(primarySkeleton.bones.length);
    for (let i = 0; i < primarySkeleton.bones.length; i++) {
        fingerToHandMap[i] = i;
        const nm = primarySkeleton.bones[i]!.name || "";
        if (/thumb|index|middle|ring|pinky|little/i.test(nm)) {
            if (/left|_l$|\.l$/i.test(nm) && leftHandIdx >= 0) fingerToHandMap[i] = leftHandIdx;
            else if (/right|_r$|\.r$/i.test(nm) && rightHandIdx >= 0) fingerToHandMap[i] = rightHandIdx;
        }
    }

    const positions: number[] = [];
    const skinIndices: number[] = [];
    const skinWeights: number[] = [];
    const allTris: number[] = [];
    const torsoLegTris: number[] = [];
    const upperWithArmsTris: number[] = [];
    const bbox = new THREE.Box3();

    for (const sm of bodyMeshes) {
        const geo = sm.geometry;
        const pos = geo.getAttribute("position");
        if (!pos) continue;
        const si = geo.getAttribute("skinIndex");
        const sw = geo.getAttribute("skinWeight");
        const origIdx = getOriginalBodyIndex(sm) ?? getOriginalBodyIndex(geo) ?? geo.getIndex();
        const bindMat = sm.bindMatrix || new THREE.Matrix4();
        const meshBones = sm.skeleton ? sm.skeleton.bones : primarySkeleton.bones;

        const mapBone = (local: number): number => {
            const b = meshBones[local];
            return b ? (boneToIdx.get(b) ?? boneToIdx.get(b.name) ?? 0) : 0;
        };

        const base = positions.length / 3;
        const domBone = new Int32Array(pos.count);

        for (let i = 0; i < pos.count; i++) {
            _v.fromBufferAttribute(pos, i).applyMatrix4(bindMat);
            positions.push(_v.x, _v.y, _v.z);
            bbox.expandByPoint(_v);

            if (si && sw) {
                const b0 = mapBone(si.getComponent(i, 0));
                const b1 = mapBone(si.getComponent(i, 1));
                const b2 = mapBone(si.getComponent(i, 2));
                const b3 = mapBone(si.getComponent(i, 3));
                const w0 = sw.getComponent(i, 0);
                const w1 = sw.getComponent(i, 1);
                const w2 = sw.getComponent(i, 2);
                const w3 = sw.getComponent(i, 3);
                skinIndices.push(b0, b1, b2, b3);
                skinWeights.push(w0, w1, w2, w3);
                let bestB = b0;
                let bestW = w0;
                if (w1 > bestW) { bestW = w1; bestB = b1; }
                if (w2 > bestW) { bestW = w2; bestB = b2; }
                if (w3 > bestW) { bestW = w3; bestB = b3; }
                domBone[i] = bestB;
            } else {
                skinIndices.push(0, 0, 0, 0);
                skinWeights.push(1, 0, 0, 0);
                domBone[i] = 0;
            }
        }

        const triCount = origIdx ? Math.floor(origIdx.count / 3) : Math.floor(pos.count / 3);
        for (let t = 0; t < triCount; t++) {
            const la = origIdx ? origIdx.getX(t * 3) : t * 3;
            const lb = origIdx ? origIdx.getX(t * 3 + 1) : t * 3 + 1;
            const lc = origIdx ? origIdx.getX(t * 3 + 2) : t * 3 + 2;
            const ga = base + la;
            const gb = base + lb;
            const gc = base + lc;
            allTris.push(ga, gb, gc);
            if (!armBoneSet.has(domBone[la]!) && !armBoneSet.has(domBone[lb]!) && !armBoneSet.has(domBone[lc]!)) {
                torsoLegTris.push(ga, gb, gc);
            }
            if (!handOnlyBoneSet.has(domBone[la]!) && !handOnlyBoneSet.has(domBone[lb]!) && !handOnlyBoneSet.has(domBone[lc]!)) {
                upperWithArmsTris.push(ga, gb, gc);
            }
        }
    }

    if (positions.length < 9) return null;

    const posAttr = new THREE.Float32BufferAttribute(positions, 3);
    const siAttr = new THREE.Uint16BufferAttribute(skinIndices, 4);
    const swAttr = new THREE.Float32BufferAttribute(skinWeights, 4);

    const makeTarget = (tris: number[]): BvhSliceTarget => {
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", posAttr);
        g.setAttribute("skinIndex", siAttr);
        g.setAttribute("skinWeight", swAttr);
        g.setIndex(tris.length >= 12 ? tris : allTris);
        g.computeVertexNormals();
        return { geo: g, bvh: new MeshBVH(g) };
    };

    const size = bbox.getSize(new THREE.Vector3());
    const measureTorsoSlice = (yMinFrac: number, yMaxFrac: number) => {
        const y0 = bbox.min.y + size.y * yMinFrac;
        const y1 = bbox.min.y + size.y * yMaxFrac;
        const xCap = size.y * 0.165;
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, n = 0;
        for (let i = 0; i < positions.length; i += 3) {
            const b0 = skinIndices[(i / 3) * 4]!;
            if (armBoneSet.has(b0)) continue;
            const x = positions[i]!, y = positions[i + 1]!, z = positions[i + 2]!;
            if (y >= y0 && y <= y1 && Math.abs(x) <= xCap) {
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (z < minZ) minZ = z;
                if (z > maxZ) maxZ = z;
                n++;
            }
        }
        return n > 6
            ? { width: maxX - minX, depth: maxZ - minZ, cz: (minZ + maxZ) * 0.5 }
            : { width: size.y * 0.19, depth: size.y * 0.135, cz: 0 };
    };

    let armAngleRad = 0;
    let shoulderX = size.y * 0.105;
    let shoulderY = bbox.min.y + size.y * 0.815;
    let shoulderZ = 0;
    {
        let nearX = 0, nearY = 0, nearZ = 0, nearN = 0;
        let farX = 0, farY = 0, farN = 0;
        for (let i = 0; i < positions.length; i += 3) {
            const b0 = skinIndices[(i / 3) * 4]!;
            const ax = positions[i]!;
            const ay = positions[i + 1]!;
            const az = positions[i + 2]!;
            if (armBoneSet.has(b0) && ax > size.y * 0.08) {
                if (ax < size.y * 0.17) { nearX += ax; nearY += ay; nearZ += az; nearN++; }
                else if (ax > size.y * 0.27) { farX += ax; farY += ay; farN++; }
            }
        }
        if (nearN > 3 && farN > 3) {
            shoulderX = nearX / nearN;
            shoulderY = nearY / nearN;
            shoulderZ = nearZ / nearN;
            armAngleRad = Math.atan2(farY / farN - shoulderY, farX / farN - shoulderX);
        }
    }

    return {
        bbox,
        size,
        positions,
        chest: measureTorsoSlice(0.64, 0.76),
        waist: measureTorsoSlice(0.52, 0.63),
        hips: measureTorsoSlice(0.45, 0.55),
        shoulderPivot: { x: shoulderX, y: shoulderY, z: shoulderZ, armAngleRad },
        boneCount: primarySkeleton.bones.length,
        armBoneSet,
        protectedMaskBones,
        fingerToHandMap,
        full: makeTarget(allTris),
        noArms: makeTarget(torsoLegTris),
        noHands: makeTarget(upperWithArmsTris),
    };
}

function buildCylindricalTubeGeo(
    segU: number,
    segV: number,
    yBot: number,
    yTop: number,
    sampleRing: (v: number, ang: number) => [number, number, number],
    flipWinding = false,
): THREE.BufferGeometry {
    const stride = segU + 1;
    const positions = new Float32Array(stride * (segV + 1) * 3);
    const uvs = new Float32Array(stride * (segV + 1) * 2);
    for (let j = 0; j <= segV; j++) {
        const v = j / segV;
        for (let i = 0; i <= segU; i++) {
            const u = i / segU;
            const ang = u * Math.PI * 2;
            const [x, yOff, z] = sampleRing(v, ang);
            const idx = j * stride + i;
            positions[idx * 3] = x;
            positions[idx * 3 + 1] = THREE.MathUtils.lerp(yBot, yTop, v) + yOff;
            positions[idx * 3 + 2] = z;
            uvs[idx * 2] = u;
            uvs[idx * 2 + 1] = v;
        }
    }
    const indices: number[] = [];
    for (let j = 0; j < segV; j++) {
        for (let i = 0; i < segU; i++) {
            const a = j * stride + i;
            const b = a + 1;
            const c = a + stride + 1;
            const d = a + stride;
            if (flipWinding) indices.push(a, c, b, a, d, c);
            else indices.push(a, b, c, a, c, d);
        }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
}

function mergeSimpleGeos(geos: readonly THREE.BufferGeometry[]): THREE.BufferGeometry {
    let vTotal = 0;
    let iTotal = 0;
    for (const g of geos) {
        vTotal += g.getAttribute("position").count;
        iTotal += g.getIndex()!.count;
    }
    const pos = new Float32Array(vTotal * 3);
    const uv = new Float32Array(vTotal * 2);
    const idx = new Uint32Array(iTotal);
    let vOff = 0;
    let iOff = 0;
    for (const g of geos) {
        const gp = g.getAttribute("position").array as Float32Array;
        const gu = g.getAttribute("uv").array as Float32Array;
        const gi = g.getIndex()!.array as ArrayLike<number>;
        pos.set(gp, vOff * 3);
        uv.set(gu, vOff * 2);
        for (let k = 0; k < gi.length; k++) idx[iOff + k] = gi[k]! + vOff;
        vOff += gp.length / 3;
        iOff += gi.length;
        g.dispose();
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    out.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    out.setIndex(new THREE.BufferAttribute(idx, 1));
    out.computeVertexNormals();
    out.computeBoundingBox();
    return out;
}

/**
 * Generates a clean `[1, 1, 1]` SI parametric quad garment geometry around `bodyTarget`
 * (`"tank" | "vest" | "crop-jacket" | "cargo-pants" | "denim-shorts"`).
 */
export function buildAnatomicalGarmentBase(
    preset: GarmentPresetId,
    bodyTarget: BindPoseBodyTarget,
    inflateMm = 6,
): THREE.BufferGeometry {
    const aH = bodyTarget.size.y;
    const minY = bodyTarget.bbox.min.y;
    const inf = inflateMm * 0.001;
    const rxTorso = Math.max(bodyTarget.chest.width, bodyTarget.waist.width) * 0.54 + inf;
    const rzTorso = Math.max(bodyTarget.chest.depth, bodyTarget.waist.depth) * 0.56 + inf;
    const rxHip = Math.max(bodyTarget.hips.width, bodyTarget.waist.width) * 0.56 + inf;
    const rzHip = Math.max(bodyTarget.hips.depth, bodyTarget.waist.depth) * 0.58 + inf;
    const czTorso = bodyTarget.chest.cz;
    const czHip = bodyTarget.hips.cz;

    if (preset === "tank") {
        // Scooped-neck ribbed tank top (front scoop dips 0.095 * H so upper-chest scoop skin triangles stay exposed)
        return buildCylindricalTubeGeo(28, 12, minY + 0.58 * aH, minY + 0.815 * aH, (v, ang) => {
            const sinA = Math.sin(ang);
            const cosA = Math.cos(ang);
            const waistPinch = 0.94 + Math.sin(v * Math.PI) * 0.06;
            const frontScoop = v > 0.62 && cosA > 0.25 ? -((v - 0.62) / 0.38) * Math.pow((cosA - 0.25) / 0.75, 1.2) * 0.105 * aH : 0;
            const armScoop = v > 0.68 && Math.abs(sinA) > 0.65 ? -((v - 0.68) / 0.32) * 0.045 * aH : 0;
            return [
                sinA * rxTorso * waistPinch,
                frontScoop + armScoop,
                czTorso + cosA * rzTorso * waistPinch,
            ];
        });
    }

    if (preset === "vest") {
        return buildCylindricalTubeGeo(28, 12, minY + 0.56 * aH, minY + 0.825 * aH, (v, ang) => {
            const flare = 1.02 + Math.sin(v * Math.PI) * 0.05;
            return [
                Math.sin(ang) * (rxTorso + 0.008) * flare,
                0,
                czTorso + Math.cos(ang) * (rzTorso + 0.008) * flare,
            ];
        });
    }

    if (preset === "crop-jacket") {
        const shY = bodyTarget.shoulderPivot.y;
        const torso = buildCylindricalTubeGeo(28, 10, minY + 0.63 * aH, minY + 0.83 * aH, (v, ang) => {
            const flare = 1.03 + v * 0.04;
            return [
                Math.sin(ang) * (rxTorso + 0.01) * flare,
                0,
                czTorso + Math.cos(ang) * (rzTorso + 0.01) * flare,
            ];
        });
        const armAng = bodyTarget.shoulderPivot.armAngleRad;
        const cosA = Math.cos(armAng);
        const sinA = Math.sin(armAng);
        const makeSleeve = (sign: 1 | -1) =>
            buildCylindricalTubeGeo(
                14,
                6,
                0,
                0.0001,
                (v, ang) => {
                    const along = THREE.MathUtils.lerp(bodyTarget.shoulderPivot.x * 0.05, 0.14 * aH, v);
                    const rArm = THREE.MathUtils.lerp(0.056 * aH, 0.048 * aH, v) + inf;
                    const radialUp = Math.cos(ang) * rArm;
                    const radialFwd = Math.sin(ang) * rArm;
                    return [
                        sign * (bodyTarget.shoulderPivot.x + along * cosA - radialUp * sinA),
                        shY + along * sinA + radialUp * cosA,
                        bodyTarget.shoulderPivot.z + radialFwd,
                    ];
                },
                sign === -1,
            );
        return mergeSimpleGeos([torso, makeSleeve(1), makeSleeve(-1)]);
    }

    // `"cargo-pants"` or `"denim-shorts"`
    const isCargo = preset === "cargo-pants";
    const waist = buildCylindricalTubeGeo(26, 5, minY + 0.50 * aH, minY + 0.585 * aH, (v, ang) => {
        const hipFlare = 1.0 + (1 - v) * 0.06;
        return [Math.sin(ang) * rxHip * hipFlare, 0, czHip + Math.cos(ang) * rzHip * hipFlare];
    });
    const legBotY = minY + (isCargo ? 0.08 : 0.39) * aH;
    const legTopY = minY + 0.51 * aH;
    const makeLeg = (sign: 1 | -1) =>
        buildCylindricalTubeGeo(16, isCargo ? 14 : 6, legBotY, legTopY, (v, ang) => {
            const legCx = sign * 0.06 * aH;
            const rBase = THREE.MathUtils.lerp(isCargo ? 0.048 : 0.058, 0.066, v) * aH + inf;
            return [legCx + Math.sin(ang) * rBase, 0, czHip + Math.cos(ang) * (rBase * 1.04)];
        });
    return mergeSimpleGeos([waist, makeLeg(1), makeLeg(-1)]);
}

/**
 * Bilateral 8-band leg/ankle centerline shift so wide-stance or narrow-stance pants/shorts
 * center onto the character's actual leg axes without splitting crotch seams.
 */
export function alignLowerBodyLegAxes(
    workPos: Float32Array,
    bodyTarget: BindPoseBodyTarget,
    gMinY: number,
    gMaxY: number,
): void {
    const aBox = bodyTarget.bbox;
    const aH = bodyTarget.size.y;
    const pelvisY = aBox.min.y + aH * 0.485;
    if (gMinY > aBox.min.y + aH * 0.44 || gMaxY > aBox.min.y + aH * 0.65) return;

    const bPositions = bodyTarget.positions;
    const measureAxis = (arr: ArrayLike<number>, y: number): number => {
        const band = 0.045 * aH;
        let sum = 0, cnt = 0;
        for (let i = 0; i < arr.length; i += 3) {
            const px = Math.abs(arr[i]!);
            const py = arr[i + 1]!;
            if (Math.abs(py - y) <= band && px > 0.015 * aH && px < 0.26 * aH) {
                sum += px;
                cnt++;
            }
        }
        return cnt >= 6 ? sum / cnt : 0;
    };

    const bands = 8;
    const topY = Math.min(gMaxY, pelvisY);
    const ys: number[] = [];
    const gAx: number[] = [];
    const bAx: number[] = [];
    for (let s = 0; s <= bands; s++) {
        const y = THREE.MathUtils.lerp(gMinY + 0.008 * aH, Math.max(gMinY + 0.025 * aH, topY), s / bands);
        ys.push(y);
        gAx.push(measureAxis(workPos, y));
        bAx.push(measureAxis(bPositions, y));
    }

    const vCount = workPos.length / 3;
    for (let i = 0; i < vCount; i++) {
        const gx = workPos[i * 3]!;
        const gy = workPos[i * 3 + 1]!;
        if (gy >= pelvisY + 0.035 * aH || Math.abs(gx) < 0.008 * aH) continue;
        const t = THREE.MathUtils.clamp(((gy - ys[0]!) / Math.max(1e-4, ys[bands]! - ys[0]!)) * bands, 0, bands - 0.001);
        const i0 = Math.floor(t);
        const fr = t - i0;
        const ga = THREE.MathUtils.lerp(gAx[i0]!, gAx[Math.min(bands, i0 + 1)]!, fr);
        const ba = THREE.MathUtils.lerp(bAx[i0]!, bAx[Math.min(bands, i0 + 1)]!, fr);
        if (ga > 0.015 * aH && ba > 0.015 * aH) {
            const sign = gx >= 0 ? 1 : -1;
            const hipFade = 1 - THREE.MathUtils.smoothstep(gy, pelvisY - 0.05 * aH, pelvisY + 0.035 * aH);
            const crotchGuard = THREE.MathUtils.smoothstep(Math.abs(gx), 0.008 * aH, Math.max(0.02 * aH, ga * 0.42));
            workPos[i * 3] = gx + sign * (ba - ga) * hipFade * crotchGuard;
        }
    }
}

/**
 * Underarm-gated A-pose sleeve lifter (`expectedSleeveY - 0.105 * H` .. `expectedSleeveY - 0.035 * H`):
 * rotates angled A-pose jacket sleeves up to horizontal T-pose bind arms while keeping lower torso side-hems vertical.
 */
export function alignSleevesToBindArms(workPos: Float32Array, bodyTarget: BindPoseBodyTarget): void {
    const aBox = bodyTarget.bbox;
    const aH = bodyTarget.size.y;
    const armAngleRad = bodyTarget.shoulderPivot.armAngleRad;
    const pivX = Math.max(bodyTarget.shoulderPivot.x * 1.12, aH * 0.13);
    const pivY = aBox.min.y + aH * 0.795;

    let sumDx = 0, sumDy = 0, cnt = 0;
    for (let i = 0; i < workPos.length; i += 3) {
        const ax = Math.abs(workPos[i]!);
        const ay = workPos[i + 1]!;
        if (ax > aH * 0.2) {
            sumDx += ax - pivX;
            sumDy += ay - pivY;
            cnt++;
        }
    }
    if (cnt < 12) return;
    const sleeveAngle = Math.atan2(sumDy / cnt, sumDx / cnt);
    const deltaAng = armAngleRad - sleeveAngle;
    if (Math.abs(deltaAng) < 0.1) return;

    const slope = Math.tan(sleeveAngle);
    for (let i = 0; i < workPos.length; i += 3) {
        const x = workPos[i]!;
        const y = workPos[i + 1]!;
        const ax = Math.abs(x);
        if (ax <= pivX * 0.96) continue;
        const expectedSleeveY = pivY + (ax - pivX) * slope;
        const underarmMask = THREE.MathUtils.smoothstep(y, expectedSleeveY - aH * 0.105, expectedSleeveY - aH * 0.035);
        const lateralMask = THREE.MathUtils.smoothstep(ax, pivX * 0.96, pivX * 1.36);
        const w = lateralMask * underarmMask;
        if (w <= 1e-4) continue;

        const sign = x >= 0 ? 1 : -1;
        const ang = deltaAng * w;
        const cosA = Math.cos(ang);
        const sinA = Math.sin(ang);
        const dx = ax - pivX;
        const dy = y - pivY;
        workPos[i] = sign * (pivX + dx * cosA - dy * sinA);
        workPos[i + 1] = pivY + dx * sinA + dy * cosA;
    }
}

/**
 * 8-ring `0.0004 m`-welded displacement diffusion (`alpha = 0.55` max-envelope + projection clamp + post-diffusion
 * exact BVH floor check) moving double-walled inner & outer garment shells uniformly outward with zero penetration.
 */
export function applySmoothShellClearance(
    workPos: Float32Array,
    graph: WeldedGraph,
    bvhTarget: BvhSliceTarget,
    clearanceFloorM: number,
    unitScale = 1,
): void {
    const { bvh, geo: bGeo } = bvhTarget;
    const bPos = bGeo.getAttribute("position");
    const bIdx = bGeo.getIndex()!;
    const hitTarget = { point: _hitPt, distance: 0, faceIndex: 0 };
    const { cCount, members, adj } = graph;

    const reqDisp = new Float32Array(cCount * 3);
    const reqMag = new Float32Array(cCount);
    const disp = new Float32Array(cCount * 3);

    const getTriNormal = (faceIndex: number, out: THREE.Vector3): void => {
        const i0 = bIdx.getX(faceIndex * 3);
        const i1 = bIdx.getX(faceIndex * 3 + 1);
        const i2 = bIdx.getX(faceIndex * 3 + 2);
        _triA.fromBufferAttribute(bPos, i0);
        _triB.fromBufferAttribute(bPos, i1);
        _triC.fromBufferAttribute(bPos, i2);
        _e1.subVectors(_triB, _triA);
        _e2.subVectors(_triC, _triA);
        out.crossVectors(_e1, _e2);
        const l = out.length();
        if (l > 1e-9) out.divideScalar(l);
        else out.set(0, 1, 0);
    };

    for (let c = 0; c < cCount; c++) {
        const vi = members[c]![0]!;
        _p.set(workPos[vi * 3]!, workPos[vi * 3 + 1]!, workPos[vi * 3 + 2]!);
        const hit = bvh.closestPointToPoint(_p, hitTarget, 0, 0.22 * unitScale);
        if (!hit) continue;
        getTriNormal(hit.faceIndex, _bodyNrm);
        const sd = _diff.subVectors(_p, _hitPt).dot(_bodyNrm);
        if (sd < clearanceFloorM && sd > -0.14 * unitScale) {
            const push = clearanceFloorM - sd;
            reqDisp[c * 3] = _bodyNrm.x;
            reqDisp[c * 3 + 1] = _bodyNrm.y;
            reqDisp[c * 3 + 2] = _bodyNrm.z;
            reqMag[c] = push;
            disp[c * 3] = _bodyNrm.x * push;
            disp[c * 3 + 1] = _bodyNrm.y * push;
            disp[c * 3 + 2] = _bodyNrm.z * push;
        }
    }

    const alpha = 0.55;
    const nextDisp = new Float32Array(cCount * 3);
    for (let ring = 0; ring < 8; ring++) {
        for (let c = 0; c < cCount; c++) {
            const nb = adj[c]!;
            const c3 = c * 3;
            let ax = disp[c3]!;
            let ay = disp[c3 + 1]!;
            let az = disp[c3 + 2]!;
            if (nb.length > 0) {
                let sx = 0, sy = 0, sz = 0;
                let maxNbMag = 0;
                let mx = 0, my = 0, mz = 0;
                for (let j = 0; j < nb.length; j++) {
                    const n3 = nb[j]! * 3;
                    const nx = disp[n3]!;
                    const ny = disp[n3 + 1]!;
                    const nz = disp[n3 + 2]!;
                    sx += nx;
                    sy += ny;
                    sz += nz;
                    const m = Math.hypot(nx, ny, nz);
                    if (m > maxNbMag) {
                        maxNbMag = m;
                        mx = nx;
                        my = ny;
                        mz = nz;
                    }
                }
                const inv = 1 / nb.length;
                ax = disp[c3]! * (1 - alpha) + (sx * inv * 0.65 + mx * 0.35) * alpha;
                ay = disp[c3 + 1]! * (1 - alpha) + (sy * inv * 0.65 + my * 0.35) * alpha;
                az = disp[c3 + 2]! * (1 - alpha) + (sz * inv * 0.65 + mz * 0.35) * alpha;
            }
            const need = reqMag[c]!;
            if (need > 0) {
                const nx = reqDisp[c3]!;
                const ny = reqDisp[c3 + 1]!;
                const nz = reqDisp[c3 + 2]!;
                const proj = ax * nx + ay * ny + az * nz;
                if (proj < need) {
                    const add = need - proj;
                    ax += nx * add;
                    ay += ny * add;
                    az += nz * add;
                }
            }
            nextDisp[c3] = ax;
            nextDisp[c3 + 1] = ay;
            nextDisp[c3 + 2] = az;
        }
        disp.set(nextDisp);
    }

    for (let c = 0; c < cCount; c++) {
        let dx = disp[c * 3]!;
        let dy = disp[c * 3 + 1]!;
        let dz = disp[c * 3 + 2]!;
        const vi0 = members[c]![0]!;
        _p.set(workPos[vi0 * 3]! + dx, workPos[vi0 * 3 + 1]! + dy, workPos[vi0 * 3 + 2]! + dz);
        const postHit = bvh.closestPointToPoint(_p, hitTarget, 0, 0.22 * unitScale);
        if (postHit) {
            getTriNormal(postHit.faceIndex, _bodyNrm);
            const sd = _diff.subVectors(_p, _hitPt).dot(_bodyNrm);
            if (sd < clearanceFloorM && sd > -0.14 * unitScale) {
                const extra = clearanceFloorM - sd;
                dx += _bodyNrm.x * extra;
                dy += _bodyNrm.y * extra;
                dz += _bodyNrm.z * extra;
            }
        }
        if (Math.abs(dx) + Math.abs(dy) + Math.abs(dz) < 1e-7) continue;
        for (const vi of members[c]!) {
            workPos[vi * 3]! += dx;
            workPos[vi * 3 + 1]! += dy;
            workPos[vi * 3 + 2]! += dz;
        }
    }
}

/**
 * Transfers normalized top-4 `skinIndex` / `skinWeight` influences from `bvhTarget` onto `geo`
 * with optional `boneRemap` (e.g. `fingerToHandMap` collapsing phalanges onto `leftHand`/`rightHand`).
 */
export function transferWeightsViaBVH(
    geo: THREE.BufferGeometry,
    posArr: ArrayLike<number>,
    graph: WeldedGraph,
    bvhTarget: BvhSliceTarget,
    boneCount: number,
    blurPasses = 2,
    boneRemap: Int32Array | null = null,
): void {
    const { bvh, geo: bGeo } = bvhTarget;
    const bPos = bGeo.getAttribute("position");
    const bIdx = bGeo.getIndex()!;
    const bSi = bGeo.getAttribute("skinIndex");
    const bSw = bGeo.getAttribute("skinWeight");
    const hitTarget = { point: _hitPt, distance: 0, faceIndex: 0 };

    let canonW = new Float32Array(graph.cCount * boneCount);
    for (let c = 0; c < graph.cCount; c++) {
        const vi = graph.members[c]![0]!;
        _p.set(posArr[vi * 3]!, posArr[vi * 3 + 1]!, posArr[vi * 3 + 2]!);
        const hit = bvh.closestPointToPoint(_p, hitTarget);
        const row = c * boneCount;
        if (!hit) {
            canonW[row] = 1;
            continue;
        }
        const i0 = bIdx.getX(hit.faceIndex * 3);
        const i1 = bIdx.getX(hit.faceIndex * 3 + 1);
        const i2 = bIdx.getX(hit.faceIndex * 3 + 2);
        _triA.fromBufferAttribute(bPos, i0);
        _triB.fromBufferAttribute(bPos, i1);
        _triC.fromBufferAttribute(bPos, i2);
        THREE.Triangle.getBarycoord(_hitPt, _triA, _triB, _triC, _bary);
        const corners: ReadonlyArray<readonly [number, number]> = [
            [i0, Math.max(0, _bary.x)],
            [i1, Math.max(0, _bary.y)],
            [i2, Math.max(0, _bary.z)],
        ];
        for (let ci = 0; ci < 3; ci++) {
            const [bv, bw] = corners[ci]!;
            if (bw <= 1e-6) continue;
            for (let k = 0; k < 4; k++) {
                const w = bSw.getComponent(bv, k);
                if (w > 1e-6) {
                    const rawBone = bSi.getComponent(bv, k);
                    const mappedBone = boneRemap ? boneRemap[rawBone]! : rawBone;
                    canonW[row + mappedBone]! += bw * w;
                }
            }
        }
    }

    if (blurPasses > 0) {
        let nextW = new Float32Array(graph.cCount * boneCount);
        for (let p = 0; p < blurPasses; p++) {
            for (let c = 0; c < graph.cCount; c++) {
                const nb = graph.adj[c]!;
                const row = c * boneCount;
                if (nb.length === 0) {
                    for (let b = 0; b < boneCount; b++) nextW[row + b] = canonW[row + b]!;
                    continue;
                }
                const inv = 1 / nb.length;
                for (let b = 0; b < boneCount; b++) {
                    let s = 0;
                    for (let j = 0; j < nb.length; j++) s += canonW[nb[j]! * boneCount + b]!;
                    nextW[row + b] = 0.5 * canonW[row + b]! + 0.5 * (s * inv);
                }
            }
            const tmp = canonW;
            canonW = nextW;
            nextW = tmp;
        }
    }

    const vCount = Math.floor(posArr.length / 3);
    const outSi = new Uint16Array(vCount * 4);
    const outSw = new Float32Array(vCount * 4);
    for (let c = 0; c < graph.cCount; c++) {
        const row = c * boneCount;
        let b0 = 0, b1 = 0, b2 = 0, b3 = 0;
        let w0 = 0, w1 = 0, w2 = 0, w3 = 0;
        for (let b = 0; b < boneCount; b++) {
            const w = canonW[row + b]!;
            if (w <= w3) continue;
            if (w > w0) { w3 = w2; b3 = b2; w2 = w1; b2 = b1; w1 = w0; b1 = b0; w0 = w; b0 = b; }
            else if (w > w1) { w3 = w2; b3 = b2; w2 = w1; b2 = b1; w1 = w; b1 = b; }
            else if (w > w2) { w3 = w2; b3 = b2; w2 = w; b2 = b; }
            else { w3 = w; b3 = b; }
        }
        const sum = w0 + w1 + w2 + w3;
        if (sum > 1e-6) { w0 /= sum; w1 /= sum; w2 /= sum; w3 /= sum; }
        else { w0 = 1; }
        for (const vi of graph.members[c]!) {
            const v4 = vi * 4;
            outSi[v4] = b0; outSw[v4] = w0;
            outSi[v4 + 1] = b1; outSw[v4 + 1] = w1;
            outSi[v4 + 2] = b2; outSw[v4 + 2] = w2;
            outSi[v4 + 3] = b3; outSw[v4 + 3] = w3;
        }
    }

    geo.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(outSi, 4));
    geo.setAttribute("skinWeight", new THREE.Float32BufferAttribute(outSw, 4));
}

function inferSlotFromSpec(layer: WardrobeLayerSpec, rawSize: THREE.Vector3): GarmentSlot {
    if (layer.slot) return layer.slot;
    if (layer.preset === "vest") return "vest";
    if (layer.preset === "crop-jacket") return "jacket";
    if (layer.preset === "cargo-pants" || layer.preset === "denim-shorts") return "bottom";
    if (layer.preset === "tank") return "top";
    const nm = (layer.id ?? "").toLowerCase();
    if (/belt/.test(nm) && rawSize.y < 0.25) return "belt";
    if (/vest/.test(nm)) return "vest";
    if (/jacket|coat|hoodie|bomber/.test(nm)) return "jacket";
    if (/pant|jean|cargo|short|trouser/.test(nm)) return "bottom";
    if (/dress/.test(nm)) return "dress";
    if (/skirt/.test(nm)) return "skirt";
    if (/shoe|boot|sneaker/.test(nm)) return "shoes";
    return "top";
}

function isOuterGarmentSlot(slot: GarmentSlot): boolean {
    return slot === "vest" || slot === "jacket" || slot === "belt";
}

const DEFAULT_PRESET_COLORS: Readonly<Record<GarmentPresetId, string>> = {
    tank: "#2f8f9d",
    vest: "#475569",
    "crop-jacket": "#b45309",
    "cargo-pants": "#343b64",
    "denim-shorts": "#3b82f6",
};

export function fitSingleWardrobeLayer(
    layer: WardrobeLayerSpec,
    layerIndex: number,
    avatarRoot: THREE.Object3D,
    primarySkeleton: THREE.Skeleton,
    bodyTarget: BindPoseBodyTarget,
    innerTopTargets: readonly BvhSliceTarget[] = [],
): FittedGarmentLayer | null {
    const id = layer.id ?? layer.preset ?? `garment_${layerIndex}`;
    const offset = layer.offset ?? [0, 0, 0];
    const widthMul = layer.widthMul ?? 1.0;
    const sizeMul = layer.sizeMul ?? 1.0;
    const snugMm = layer.snugMm ?? 4.5;
    const turnSteps = layer.turnSteps ?? 0;

    let srcMeshes: THREE.Mesh[] = [];
    let isParametricPreset = false;
    let tempPresetMesh: THREE.Mesh | null = null;

    if (layer.preset) {
        isParametricPreset = true;
        const baseGeo = buildAnatomicalGarmentBase(layer.preset, bodyTarget, snugMm + (layer.preset === "vest" || layer.preset === "crop-jacket" ? 6 : 2));
        const mat = new THREE.MeshStandardMaterial({
            name: `Mat_Wardrobe_${layer.preset}`,
            color: new THREE.Color(layer.colorHex ?? DEFAULT_PRESET_COLORS[layer.preset]),
            flatShading: true,
            roughness: 0.76,
            metalness: layer.preset === "vest" ? 0.22 : 0.04,
            side: THREE.DoubleSide,
        });
        tempPresetMesh = new THREE.Mesh(baseGeo, mat);
        tempPresetMesh.updateMatrixWorld(true);
        srcMeshes = [tempPresetMesh];
    } else {
        const sourceRoot = layer.scene ?? layer.bundle?.scene ?? null;
        if (!sourceRoot) return null;
        sourceRoot.updateMatrixWorld(true);
        sourceRoot.traverse((o) => {
            if ((o as THREE.Mesh).isMesh && (o as THREE.Mesh).geometry) srcMeshes.push(o as THREE.Mesh);
        });
    }
    if (srcMeshes.length === 0) return null;

    const sourceRoot = tempPresetMesh ?? layer.scene ?? layer.bundle!.scene;
    const rootInv = sourceRoot.matrixWorld.clone().invert();

    const rawBox = new THREE.Box3();
    for (const m of srcMeshes) {
        const rel = rootInv.clone().multiply(m.matrixWorld);
        const pos = m.geometry.getAttribute("position");
        for (let i = 0; i < pos.count; i++) {
            _v.fromBufferAttribute(pos, i).applyMatrix4(rel);
            rawBox.expandByPoint(_v);
        }
    }
    const rawSize = rawBox.getSize(new THREE.Vector3());
    const slot = inferSlotFromSpec(layer, rawSize);
    const isOuterLayer = isOuterGarmentSlot(slot);

    const aBox = bodyTarget.bbox;
    const aH = bodyTarget.size.y;
    const unitScale = aH / 1.75;

    let preMat = new THREE.Matrix4();
    if (isParametricPreset) {
        const rawCenter = rawBox.getCenter(new THREE.Vector3());
        preMat = new THREE.Matrix4()
            .makeTranslation(rawCenter.x + offset[0], rawCenter.y + offset[1], rawCenter.z + offset[2])
            .multiply(new THREE.Matrix4().makeScale(widthMul * sizeMul, sizeMul, widthMul * sizeMul))
            .multiply(new THREE.Matrix4().makeTranslation(-rawCenter.x, -rawCenter.y, -rawCenter.z));
    } else {
        const autoQuarterTurn = rawSize.z >= rawSize.x * 0.98 && slot !== "belt" && slot !== "shoes" ? -1 : 0;
        const rotYMat = new THREE.Matrix4().makeRotationY((autoQuarterTurn + turnSteps) * (Math.PI * 0.5));
        const rotBox = new THREE.Box3();
        for (const m of srcMeshes) {
            const rel = rotYMat.clone().multiply(rootInv).multiply(m.matrixWorld);
            const pos = m.geometry.getAttribute("position");
            for (let i = 0; i < pos.count; i++) {
                _v.fromBufferAttribute(pos, i).applyMatrix4(rel);
                rotBox.expandByPoint(_v);
            }
        }
        const rotSize = rotBox.getSize(new THREE.Vector3());
        const rotCenter = rotBox.getCenter(new THREE.Vector3());
        const maxTorsoW = Math.max(bodyTarget.chest.width, bodyTarget.waist.width);
        const maxTorsoD = Math.max(bodyTarget.chest.depth, bodyTarget.waist.depth);
        const maxHipW = Math.max(bodyTarget.hips.width, bodyTarget.waist.width);
        const maxHipD = Math.max(bodyTarget.hips.depth, bodyTarget.waist.depth);
        const girthX = Math.max(1.0, (maxTorsoW / Math.max(1e-4, 0.19 * aH)) * 1.03);
        const girthZ = Math.max(1.0, (maxTorsoD / Math.max(1e-4, 0.13 * aH)) * 1.04);

        let yBot = aBox.min.y + aH * 0.56;
        let yTop = aBox.min.y + aH * 0.84;
        if (slot === "vest") { yBot = aBox.min.y + aH * 0.555; yTop = aBox.min.y + aH * 0.865; }
        else if (slot === "jacket") { yBot = aBox.min.y + aH * (rotSize.y > 0.65 ? 0.45 : 0.49); yTop = aBox.min.y + aH * 0.868; }
        else if (slot === "bottom") { yBot = aBox.min.y + aH * 0.07; yTop = aBox.min.y + aH * 0.578; }
        else if (slot === "skirt") { yBot = aBox.min.y + aH * 0.16; yTop = aBox.min.y + aH * 0.585; }
        else if (slot === "dress") { yBot = aBox.min.y + aH * 0.16; yTop = aBox.min.y + aH * 0.845; }
        else if (slot === "shoes") { yBot = aBox.min.y; yTop = aBox.min.y + aH * 0.09; }
        else if (slot === "belt") { yBot = aBox.min.y + aH * 0.53; yTop = aBox.min.y + aH * 0.585; }

        const sy = ((yTop - yBot) / Math.max(0.04, rotSize.y)) * sizeMul;
        let sx = sy * girthX * widthMul;
        let sz = sy * girthZ * widthMul;
        if (slot === "bottom") {
            sx = Math.max(sy, ((maxHipW * 1.18) / Math.max(0.04, rotSize.x * 0.82)) * sizeMul) * widthMul;
            sz = Math.max(sy, ((maxHipD * 1.2) / Math.max(0.04, rotSize.z * 0.88)) * sizeMul) * widthMul;
        } else if (slot === "jacket") {
            sx = sy * Math.max(1.0, (girthX - 1) * 0.55 + 1) * widthMul;
            sz = sy * girthZ * widthMul;
        }
        const refCz = slot === "bottom" || slot === "skirt" || slot === "belt" ? bodyTarget.hips.cz : bodyTarget.chest.cz;
        const tx = -rotCenter.x * sx + offset[0];
        const ty = yBot - rotBox.min.y * sy + offset[1];
        const tz = refCz - rotCenter.z * sz + offset[2];
        preMat = new THREE.Matrix4().makeTranslation(tx, ty, tz).multiply(new THREE.Matrix4().makeScale(sx, sy, sz)).multiply(rotYMat);
    }

    const layerBonusMm = isOuterLayer ? 8.5 : slot === "bottom" || slot === "skirt" ? 3.5 : 4.5;
    const clearanceFloorM = Math.max(0.0025, (snugMm + layerBonusMm) * 0.001 * unitScale);

    const group = new THREE.Group();
    group.name = `Wardrobe_${id}`;
    group.scale.set(1, 1, 1);
    group.userData = { isWardrobeGarment: true, garmentId: id, slot };

    const fittedMeshes: THREE.SkinnedMesh[] = [];
    const bvhTargets: BvhSliceTarget[] = [];
    const coverBoxes: GarmentCoverBox[] = [];

    avatarRoot.updateMatrixWorld(true);

    for (let mi = 0; mi < srcMeshes.length; mi++) {
        const srcMesh = srcMeshes[mi]!;
        const geo = srcMesh.geometry.clone();
        const rel = rootInv.clone().multiply(srcMesh.matrixWorld);
        geo.applyMatrix4(rel);
        geo.applyMatrix4(preMat);

        const posAttr = geo.getAttribute("position") as THREE.BufferAttribute;
        const idxAttr = geo.getIndex();
        const workPos = Float32Array.from(posAttr.array as ArrayLike<number>);

        let gMinY = Infinity, gMaxY = -Infinity, gMaxAbsX = 0;
        for (let i = 0; i < workPos.length; i += 3) {
            const ax = Math.abs(workPos[i]!);
            const y = workPos[i + 1]!;
            if (ax > gMaxAbsX) gMaxAbsX = ax;
            if (y < gMinY) gMinY = y;
            if (y > gMaxY) gMaxY = y;
        }

        if (slot === "bottom") {
            alignLowerBodyLegAxes(workPos, bodyTarget, gMinY, gMaxY);
        }
        const hasSleeves = (slot === "jacket" || slot === "top") && gMaxAbsX > aH * 0.23;
        if (slot === "jacket" && !isParametricPreset) {
            alignSleevesToBindArms(workPos, bodyTarget);
        }

        const isShoeOnly = slot === "shoes" || gMaxY < aBox.min.y + aH * 0.14;
        const activeTarget = isShoeOnly ? bodyTarget.full : hasSleeves ? bodyTarget.noHands : bodyTarget.noArms;
        const graph = buildWeldedGraph(workPos, idxAttr ? (idxAttr.array as ArrayLike<number>) : null, 0.0004);

        if (!isShoeOnly) {
            applySmoothShellClearance(workPos, graph, activeTarget, clearanceFloorM, unitScale);
            if (isOuterLayer && innerTopTargets.length > 0) {
                for (const innerTarget of innerTopTargets) {
                    applySmoothShellClearance(workPos, graph, innerTarget, 0.0035 * unitScale, unitScale);
                }
            }
        }

        posAttr.array.set(workPos);
        posAttr.needsUpdate = true;
        geo.computeVertexNormals();
        geo.computeBoundingBox();

        const meshBvh = new MeshBVH(geo);
        bvhTargets.push({ geo, bvh: meshBvh });
        if (geo.boundingBox) {
            coverBoxes.push({ slot, hasSleeves, isShoeOnly, box: geo.boundingBox.clone(), bvh: meshBvh });
        }

        transferWeightsViaBVH(geo, workPos, graph, activeTarget, bodyTarget.boneCount, 2);

        const matClone = Array.isArray(srcMesh.material)
            ? srcMesh.material.map((mt) => {
                  const c = mt.clone();
                  c.side = THREE.DoubleSide;
                  if (layer.colorHex && "color" in c) (c as THREE.MeshStandardMaterial).color.set(layer.colorHex);
                  return c;
              })
            : (() => {
                  const c = srcMesh.material.clone();
                  c.side = THREE.DoubleSide;
                  if (layer.colorHex && "color" in c) (c as THREE.MeshStandardMaterial).color.set(layer.colorHex);
                  return c;
              })();

        const sm = new THREE.SkinnedMesh(geo, matClone);
        sm.name = `Fitted_${id}_${mi}`;
        sm.scale.set(1, 1, 1);
        sm.userData = { isWardrobeGarment: true, garmentId: id, slot };
        sm.castShadow = true;
        sm.receiveShadow = true;
        sm.frustumCulled = false;
        sm.bind(primarySkeleton, avatarRoot.matrixWorld);
        group.add(sm);
        fittedMeshes.push(sm);
    }

    if (tempPresetMesh) {
        tempPresetMesh.geometry.dispose();
        (tempPresetMesh.material as THREE.Material).dispose();
    }

    setGarmentCoverBoxes(group, coverBoxes);
    avatarRoot.add(group);
    avatarRoot.updateMatrixWorld(true);

    return { id, slot, isOuterLayer, group, meshes: fittedMeshes, bvhTargets, coverBoxes };
}

/**
 * Non-destructive index-buffer body occlusion mask (`applyCloseSurfaceBodyMask`):
 * Hides body triangles ONLY where ALL 3 vertices sit within `0.034 m` (`34 mm`) of an equipped
 * closed garment's `MeshBVH` and `0.032 * H` inside neck/hem bounds — preserving scoop necklines,
 * open vest/jacket fronts, head, hands, and ankles, and restoring in O(1) via `__origIndex`.
 */
export function applyCloseSurfaceBodyMask(
    primarySkeleton: THREE.Skeleton,
    bodyMeshes: readonly THREE.SkinnedMesh[],
    bodyTarget: BindPoseBodyTarget,
    fittedLayers: readonly FittedGarmentLayer[],
    maskEnabled = true,
): number {
    const aBox = bodyTarget.bbox;
    const aH = bodyTarget.size.y;
    const unitScale = aH / 1.75;

    const regions: Array<{
        yLo: number;
        yHi: number;
        coversArms: boolean;
        bvh: MeshBVH;
        maxDist: number;
    }> = [];

    if (maskEnabled) {
        for (const layer of fittedLayers) {
            const cbs = layer.coverBoxes.length > 0 ? layer.coverBoxes : getGarmentCoverBoxes(layer.group);
            for (const cb of cbs) {
                if (cb.slot === "vest" || cb.slot === "jacket" || cb.slot === "belt" || cb.isShoeOnly) continue;
                const marginY = aH * 0.032;
                if (cb.box.max.y - cb.box.min.y > marginY * 2.1) {
                    regions.push({
                        yLo: cb.box.min.y + marginY,
                        yHi: cb.box.max.y - marginY,
                        coversArms: cb.hasSleeves,
                        bvh: cb.bvh,
                        maxDist: 0.034 * unitScale,
                    });
                }
            }
        }
    }

    const boneToIdx = new Map<THREE.Bone | string, number>();
    primarySkeleton.bones.forEach((b, idx) => {
        boneToIdx.set(b, idx);
        if (b.name) boneToIdx.set(b.name, idx);
    });

    let hiddenTrisTotal = 0;

    for (const sm of bodyMeshes) {
        const geo = sm.geometry;
        const pos = geo.getAttribute("position");
        if (!pos) continue;

        let origIdx: THREE.BufferAttribute | undefined =
            getOriginalBodyIndex(sm) ?? getOriginalBodyIndex(geo);

        if (!origIdx) {
            const curIdx = geo.getIndex();
            if (curIdx) {
                origIdx = curIdx.clone();
            } else {
                const seq = new Uint32Array(pos.count);
                for (let i = 0; i < pos.count; i++) seq[i] = i;
                origIdx = new THREE.BufferAttribute(seq, 1);
            }
            setOriginalBodyIndex(sm, origIdx);
            setOriginalBodyIndex(geo, origIdx);
        }

        if (regions.length === 0) {
            geo.setIndex(origIdx.clone());
            continue;
        }

        const si = geo.getAttribute("skinIndex");
        const sw = geo.getAttribute("skinWeight");
        const bindMat = sm.bindMatrix || new THREE.Matrix4();
        const meshBones = sm.skeleton ? sm.skeleton.bones : primarySkeleton.bones;

        const vX = new Float32Array(pos.count);
        const vY = new Float32Array(pos.count);
        const vZ = new Float32Array(pos.count);
        const vProtected = new Uint8Array(pos.count);
        const vIsArm = new Uint8Array(pos.count);

        for (let i = 0; i < pos.count; i++) {
            _v.fromBufferAttribute(pos, i).applyMatrix4(bindMat);
            vX[i] = _v.x;
            vY[i] = _v.y;
            vZ[i] = _v.z;
            if (si && sw) {
                let bestB = 0, bestW = -1;
                for (let k = 0; k < 4; k++) {
                    const w = sw.getComponent(i, k);
                    const lb = si.getComponent(i, k);
                    const mb = meshBones[lb];
                    const gb = mb ? (boneToIdx.get(mb) ?? boneToIdx.get(mb.name) ?? 0) : 0;
                    if (w > 0.22 && bodyTarget.protectedMaskBones.has(gb)) vProtected[i] = 1;
                    if (w > bestW) { bestW = w; bestB = gb; }
                }
                if (bodyTarget.armBoneSet.has(bestB)) vIsArm[i] = 1;
            }
            if (_v.y > aBox.min.y + aH * 0.822 || _v.y < aBox.min.y + aH * 0.08) {
                vProtected[i] = 1;
            }
        }

        const kept: number[] = [];
        const triCount = Math.floor(origIdx.count / 3);
        const hitTmp = { point: _hitPt, distance: 0, faceIndex: 0 };

        for (let t = 0; t < triCount; t++) {
            const a = origIdx.getX(t * 3);
            const b = origIdx.getX(t * 3 + 1);
            const c = origIdx.getX(t * 3 + 2);
            if (vProtected[a] || vProtected[b] || vProtected[c]) {
                kept.push(a, b, c);
                continue;
            }
            const triArm = Boolean(vIsArm[a] || vIsArm[b] || vIsArm[c]);
            let occluded = false;

            for (let r = 0; r < regions.length; r++) {
                const reg = regions[r]!;
                if (triArm && !reg.coversArms) continue;
                if (
                    vY[a]! < reg.yLo || vY[a]! > reg.yHi ||
                    vY[b]! < reg.yLo || vY[b]! > reg.yHi ||
                    vY[c]! < reg.yLo || vY[c]! > reg.yHi
                ) {
                    continue;
                }
                _p.set(vX[a]!, vY[a]!, vZ[a]!);
                if (!reg.bvh.closestPointToPoint(_p, hitTmp, 0, reg.maxDist)) continue;
                _p.set(vX[b]!, vY[b]!, vZ[b]!);
                if (!reg.bvh.closestPointToPoint(_p, hitTmp, 0, reg.maxDist)) continue;
                _p.set(vX[c]!, vY[c]!, vZ[c]!);
                if (!reg.bvh.closestPointToPoint(_p, hitTmp, 0, reg.maxDist)) continue;
                occluded = true;
                break;
            }

            if (occluded) hiddenTrisTotal++;
            else kept.push(a, b, c);
        }

        geo.setIndex(kept);
    }

    return hiddenTrisTotal;
}
