import {
    type BvhSliceTarget,
    type BindPoseBodyTarget,
    getOriginalBodyIndex,
    setOriginalBodyIndex,
    buildWeldedGraph,
    alignLowerBodyLegAxes,
    alignSleevesToBindArms,
    applySmoothShellClearance,
    transferWeightsViaBVH,
} from "@khr3/cad/skinning";
import * as THREE from "three";
import { MeshBVH } from "three-mesh-bvh";
import type {
    GarmentPresetId,
    GarmentSlot,
    WardrobeLayerSpec,
} from "./types.ts";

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

export function getGarmentCoverBoxes(group: THREE.Object3D): readonly GarmentCoverBox[] {
    return _garmentCoverBoxes.get(group) ?? [];
}

export function setGarmentCoverBoxes(group: THREE.Object3D, boxes: readonly GarmentCoverBox[]): void {
    _garmentCoverBoxes.set(group, boxes);
}

const _v = new THREE.Vector3();
const _p = new THREE.Vector3();
const _hitPt = new THREE.Vector3();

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
