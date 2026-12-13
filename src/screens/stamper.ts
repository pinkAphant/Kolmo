/**
 * `@pinkaphant/kolmo/screens` — Headless BVH + coplanar cluster aperture stamper (`stampScreenApertureSocket`).
 *
 * Locates the planar screen quad on imported `.glb` electronics via `three-mesh-bvh` ray visibility,
 * coplanar normal+offset clustering, and glass/dark/emissive material scoring — zero `scene.traverse` name-guessing.
 */
import * as THREE from "three";
import { MeshBVH } from "three-mesh-bvh";
import { assertSceneIdentityWorldScale, type KhrSocketPose } from "@khr3/core";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { attachScreenSocketNode } from "./compiler.ts";

export interface StampScreenApertureOptions {
    /** Socket name to stamp onto `scene` (`default: "Socket_Screen"`). */
    readonly socketName?: string;
    /** Preferred viewing direction in `scene`-local space (`default: [0, 0.25, 1]` favoring front/upward displays). */
    readonly preferredNormal?: readonly [number, number, number];
    /** Coplanar normal angle tolerance in degrees (`default: 4`). */
    readonly angleToleranceDeg?: number;
    /** Coplanar plane-offset tolerance in SI metres (`default: 0.004`). */
    readonly planeToleranceM?: number;
}

interface ExtractedTri {
    readonly a: THREE.Vector3;
    readonly b: THREE.Vector3;
    readonly c: THREE.Vector3;
    readonly normal: THREE.Vector3;
    readonly planeD: number;
    readonly area: number;
    readonly matKey: string;
    readonly matBonus: number;
}

interface CoplanarCluster {
    readonly matKey: string;
    readonly normalSum: THREE.Vector3;
    planeDSum: number;
    totalArea: number;
    readonly matBonus: number;
    readonly tris: ExtractedTri[];
}

function readMaterialScreenBonus(mat: THREE.Material | undefined): { key: string; bonus: number } {
    if (!mat) return { key: "default", bonus: 1.0 };
    const std = mat as THREE.MeshStandardMaterial;
    let bonus = 1.0;

    if (std.emissive && (std.emissive.r + std.emissive.g + std.emissive.b) * (std.emissiveIntensity ?? 1) > 0.15) {
        bonus *= 2.4;
    }
    if (std.color) {
        const lum = 0.2126 * std.color.r + 0.7152 * std.color.g + 0.0722 * std.color.b;
        if (lum < 0.14) {
            bonus *= 2.1; // Dark CRT / LCD glass
        } else if (lum > 0.72) {
            bonus *= 0.65; // Bright silver/white outer housing
        }
    }
    if (typeof std.roughness === "number" && std.roughness <= 0.28) {
        bonus *= 1.45; // Glossy display glass
    }
    return { key: mat.uuid, bonus };
}

/**
 * Uses `three-mesh-bvh` + material/normal coplanar clustering to locate the recessed or screen-material
 * planar quad aperture on an arbitrary `[1, 1, 1]` SI `.glb` electronics scene, computes its `[widthM, heightM]`
 * OBB and outward `+Z` normal (`+Y` screen-up, `+X` screen-right), and attaches `Socket_Screen`.
 */
export function stampScreenApertureSocket(
    scene: THREE.Object3D,
    options?: StampScreenApertureOptions,
): KhrSocketPose {
    assertSceneIdentityWorldScale(scene);
    scene.updateMatrixWorld(true);

    const socketName = options?.socketName ?? "Socket_Screen";
    const prefArr = options?.preferredNormal ?? [0, 0.22, 1];
    const prefNormal = new THREE.Vector3(prefArr[0], prefArr[1], prefArr[2]);
    if (prefNormal.lengthSq() < 1e-8) prefNormal.set(0, 0, 1);
    else prefNormal.normalize();

    const cosTol = Math.cos(THREE.MathUtils.degToRad(options?.angleToleranceDeg ?? 4));
    const planeTol = options?.planeToleranceM ?? 0.004;

    const invRoot = scene.matrixWorld.clone().invert();
    const tris: ExtractedTri[] = [];
    const posParts: THREE.BufferGeometry[] = [];

    const relMat = new THREE.Matrix4();
    scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh || !mesh.geometry) return;
        const posAttr = mesh.geometry.getAttribute("position");
        if (!posAttr || posAttr.count < 3) return;

        relMat.multiplyMatrices(invRoot, mesh.matrixWorld);

        // Bake position-only clone for unified scene MeshBVH ray-occlusion & recess queries
        const baked = new THREE.BufferGeometry();
        const rawIdx = mesh.geometry.getIndex();
        const pCopy = posAttr.clone();
        baked.setAttribute("position", pCopy);
        if (rawIdx) baked.setIndex(rawIdx.clone());
        baked.applyMatrix4(relMat);
        const nonIdx = baked.index ? baked.toNonIndexed() : baked;
        if (nonIdx !== baked) baked.dispose();
        posParts.push(nonIdx);

        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        const groups =
            mesh.geometry.groups.length > 0
                ? mesh.geometry.groups
                : [{ start: 0, count: rawIdx ? rawIdx.count : posAttr.count, materialIndex: 0 }];

        for (const grp of groups) {
            const matInfo = readMaterialScreenBonus(mats[grp.materialIndex ?? 0] ?? mats[0]);
            const end = grp.start + grp.count;
            for (let t = grp.start; t + 2 < end; t += 3) {
                const i0 = rawIdx ? rawIdx.getX(t) : t;
                const i1 = rawIdx ? rawIdx.getX(t + 1) : t + 1;
                const i2 = rawIdx ? rawIdx.getX(t + 2) : t + 2;

                const a = new THREE.Vector3().fromBufferAttribute(posAttr, i0).applyMatrix4(relMat);
                const b = new THREE.Vector3().fromBufferAttribute(posAttr, i1).applyMatrix4(relMat);
                const c = new THREE.Vector3().fromBufferAttribute(posAttr, i2).applyMatrix4(relMat);

                const ab = new THREE.Vector3().subVectors(b, a);
                const ac = new THREE.Vector3().subVectors(c, a);
                const cross = new THREE.Vector3().crossVectors(ab, ac);
                const dblArea = cross.length();
                if (dblArea < 1e-8) continue;

                const normal = cross.multiplyScalar(1 / dblArea);
                const planeD = normal.dot(a);
                tris.push({
                    a,
                    b,
                    c,
                    normal,
                    planeD,
                    area: dblArea * 0.5,
                    matKey: matInfo.key,
                    matBonus: matInfo.bonus,
                });
            }
        }
    });

    if (tris.length === 0 || posParts.length === 0) {
        for (const g of posParts) g.dispose();
        throw new Error("stampScreenApertureSocket: scene contains zero valid triangles");
    }

    const mergedSceneGeo = posParts.length === 1 ? posParts[0]! : mergeGeometries(posParts, false);
    if (posParts.length > 1) {
        for (const g of posParts) g.dispose();
    }
    const sceneBvh = new MeshBVH(mergedSceneGeo);
    mergedSceneGeo.computeBoundingBox();
    const sceneBox = mergedSceneGeo.boundingBox ?? new THREE.Box3(new THREE.Vector3(-0.5, 0, -0.5), new THREE.Vector3(0.5, 1, 0.5));
    const sceneSize = sceneBox.getSize(new THREE.Vector3());
    const maxSpan = Math.max(1e-4, sceneSize.x, sceneSize.y, sceneSize.z);
    const totalBoxFaceArea = Math.max(1e-6, sceneSize.x * sceneSize.y);

    // Group triangles into coplanar material clusters
    const clusters: CoplanarCluster[] = [];
    for (const tri of tris) {
        let matched: CoplanarCluster | null = null;
        for (const cl of clusters) {
            if (cl.matKey !== tri.matKey) continue;
            const avgN = cl.normalSum.clone().normalize();
            if (avgN.dot(tri.normal) < cosTol) continue;
            const avgD = cl.planeDSum / cl.totalArea;
            if (Math.abs(avgD - tri.planeD) > planeTol) continue;
            matched = cl;
            break;
        }
        if (matched) {
            matched.normalSum.addScaledVector(tri.normal, tri.area);
            matched.planeDSum += tri.planeD * tri.area;
            matched.totalArea += tri.area;
            matched.tris.push(tri);
        } else {
            clusters.push({
                matKey: tri.matKey,
                normalSum: tri.normal.clone().multiplyScalar(tri.area),
                planeDSum: tri.planeD * tri.area,
                totalArea: tri.area,
                matBonus: tri.matBonus,
                tris: [tri],
            });
        }
    }

    const worldUp = new THREE.Vector3(0, 1, 0);
    const ray = new THREE.Ray();
    const lateralRay = new THREE.Ray();

    let bestPose: {
        readonly center: [number, number, number];
        readonly quat: [number, number, number, number];
        readonly sizeM: [number, number];
        readonly score: number;
    } | null = null;

    for (const cl of clusters) {
        const n = cl.normalSum.clone().normalize();
        // Exclude downward or purely upward horizontal tabletops/plinths (`|n.y| > 0.85`)
        if (n.y < -0.25 || n.y > 0.85) continue;

        // Build right-handed screen basis: +Z = outward normal, +Y = projected world up, +X = +Y × +Z
        let up = worldUp.clone().addScaledVector(n, -worldUp.dot(n));
        if (up.lengthSq() < 1e-6) {
            up = new THREE.Vector3(0, 0, -1).addScaledVector(n, n.z);
        }
        up.normalize();
        const right = new THREE.Vector3().crossVectors(up, n).normalize();
        up.crossVectors(n, right).normalize();

        let minU = Infinity;
        let maxU = -Infinity;
        let minV = Infinity;
        let maxV = -Infinity;
        let sumW = 0;
        let wSum = 0;

        for (const tri of cl.tris) {
            const verts = [tri.a, tri.b, tri.c];
            for (const v of verts) {
                const u = right.dot(v);
                const vp = up.dot(v);
                const wp = n.dot(v);
                if (u < minU) minU = u;
                if (u > maxU) maxU = u;
                if (vp < minV) minV = vp;
                if (vp > maxV) maxV = vp;
                sumW += wp * tri.area;
                wSum += tri.area;
            }
        }

        const widthM = maxU - minU;
        const heightM = maxV - minV;
        if (widthM < maxSpan * 0.08 || heightM < maxSpan * 0.08) continue;

        const aspect = widthM / heightM;
        if (aspect < 0.32 || aspect > 3.6) continue;

        const obbArea = widthM * heightM;
        const fillRatio = Math.min(1.0, cl.totalArea / Math.max(1e-8, obbArea));
        // A bezel frame with a cutout hole has low fillRatio (< 0.55), whereas a solid display quad has fillRatio >= 0.85!
        if (fillRatio < 0.72) continue;

        const meanU = (minU + maxU) * 0.5;
        const meanV = (minV + maxV) * 0.5;
        const meanW = wSum > 0 ? sumW / wSum : cl.planeDSum / cl.totalArea;
        const centerVec = new THREE.Vector3()
            .addScaledVector(right, meanU)
            .addScaledVector(up, meanV)
            .addScaledVector(n, meanW);

        // 1. BVH unobstructed viewer ray check: screen center must have clear line-of-sight along +n!
        const eps = Math.max(0.0005, maxSpan * 0.002);
        ray.origin.copy(centerVec).addScaledVector(n, eps);
        ray.direction.copy(n);
        const frontHit = sceneBvh.raycastFirst(ray, THREE.DoubleSide);
        if (frontHit && frontHit.distance < maxSpan * 2.0) {
            // Occluded from the front (interior back-wall or hidden face)
            continue;
        }

        // 2. BVH recessed-bezel surround check: cast lateral rays slightly in front of the glass (`+n * recessProbe`)
        // along ±right and ±up to detect a physical bezel lip framing the aperture!
        let bezelHits = 0;
        const probeOffsets = [eps * 1.5, Math.min(0.025, maxSpan * 0.035)];
        const dirs = [
            { dir: right, maxDist: widthM * 0.5 + maxSpan * 0.18 },
            { dir: right.clone().negate(), maxDist: widthM * 0.5 + maxSpan * 0.18 },
            { dir: up, maxDist: heightM * 0.5 + maxSpan * 0.18 },
            { dir: up.clone().negate(), maxDist: heightM * 0.5 + maxSpan * 0.18 },
        ];
        for (const d of dirs) {
            let hitLip = false;
            for (const pOff of probeOffsets) {
                lateralRay.origin.copy(centerVec).addScaledVector(n, pOff);
                lateralRay.direction.copy(d.dir);
                const sideHit = sceneBvh.raycastFirst(lateralRay, THREE.DoubleSide);
                if (sideHit && sideHit.distance <= d.maxDist) {
                    hitLip = true;
                    break;
                }
            }
            if (hitLip) bezelHits += 1;
        }
        const bezelBonus = 1.0 + bezelHits * 0.42; // Up to 2.68x for a 4-sided recessed bezel!

        const dirAlign = Math.max(0.05, 0.5 + 0.5 * n.dot(prefNormal));
        const areaFrac = Math.min(1.0, cl.totalArea / totalBoxFaceArea);
        // Penalize full-cabinet outer side/back walls (`areaFrac > 0.92` with zero bezel hits)
        const outerWallPenalty = bezelHits === 0 && areaFrac > 0.88 ? 0.45 : 1.0;

        const score = areaFrac * fillRatio * fillRatio * dirAlign * dirAlign * cl.matBonus * bezelBonus * outerWallPenalty;
        if (!bestPose || score > bestPose.score) {
            const basisMat = new THREE.Matrix4().set(
                right.x, up.x, n.x, 0,
                right.y, up.y, n.y, 0,
                right.z, up.z, n.z, 0,
                0, 0, 0, 1,
            );
            const q = new THREE.Quaternion().setFromRotationMatrix(basisMat).normalize();
            bestPose = {
                center: [
                    Math.round(centerVec.x * 10000) / 10000,
                    Math.round(centerVec.y * 10000) / 10000,
                    Math.round(centerVec.z * 10000) / 10000,
                ],
                quat: [q.x, q.y, q.z, q.w],
                sizeM: [
                    Math.round(widthM * 10000) / 10000,
                    Math.round(heightM * 10000) / 10000,
                ],
                score,
            };
        }
    }

    mergedSceneGeo.dispose();

    if (!bestPose) {
        throw new Error("stampScreenApertureSocket: no unobstructed planar screen aperture found");
    }

    const stamped = attachScreenSocketNode(scene, bestPose.center, bestPose.quat, bestPose.sizeM, socketName);
    scene.updateMatrixWorld(true);
    return stamped.pose;
}
