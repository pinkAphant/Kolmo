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

export type ScreenApertureAssetKind = "prop" | "building" | "handheld" | "vehicle" | "character" | "junk";

export interface StampScreenApertureOptions {
    /** Socket name to stamp onto `scene` (`default: "Socket_Screen"`). */
    readonly socketName?: string;
    /**
     * Asset kind hint for direction-aware BVH aperture search:
     * - `"handheld"` searches aft-upward (`[0, 0.55, -0.84]`) for raked weapon/toolgun decks,
     * - `"vehicle"` searches aft (`[0, 0.15, -1]`) for driver-facing interior headunits,
     * - `"prop" | "building"` (default) searches front-upward (`[0, 0.22, 1]`).
     */
    readonly assetKind?: ScreenApertureAssetKind;
    /** Explicit preferred viewing direction in `scene`-local space (overrides `assetKind`). */
    readonly preferredNormal?: readonly [number, number, number];
    /** Coplanar normal angle tolerance in degrees (`default: 4`). */
    readonly angleToleranceDeg?: number;
    /** Coplanar plane-offset tolerance in SI metres (`default: 0.004`). */
    readonly planeToleranceM?: number;
}

export interface StampScreenApertureAtHitOptions {
    /** Socket name to stamp onto `scene` (`default: "Socket_Screen"`). */
    readonly socketName?: string;
    /** Coplanar normal angle tolerance in degrees (`default: 6`). */
    readonly angleToleranceDeg?: number;
    /** Coplanar plane-offset tolerance in SI metres (`default: 0.006`). */
    readonly planeToleranceM?: number;
    /**
     * Optional world-space raycast direction from the camera to the hit point.
     * When provided, guarantees the stamped `+Z` normal faces back toward the clicking camera
     * even on inward-wound or `DoubleSide` imported meshes.
     */
    readonly rayDirection?: readonly [number, number, number];
}

export interface StampScreenApertureAtHitResult {
    readonly pose: KhrSocketPose;
    readonly screenSizeM: readonly [number, number];
    readonly triangleCount: number;
}

function resolvePreferredNormal(options?: StampScreenApertureOptions): [number, number, number] {
    if (options?.preferredNormal) {
        return [options.preferredNormal[0], options.preferredNormal[1], options.preferredNormal[2]];
    }
    if (options?.assetKind === "handheld") {
        return [0, 0.55, -0.84];
    }
    if (options?.assetKind === "vehicle") {
        return [0, 0.15, -1];
    }
    return [0, 0.22, 1];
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
    const prefArr = resolvePreferredNormal(options);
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

/**
 * Interactive raycast click-to-stamp solver:
 * Floods the coplanar connected triangle island on `hitMesh` starting from `faceIndex`,
 * computes its tight SI `[widthM, heightM]` OBB and outward `+Z` frame (`+Y` text-up, `+X` text-right)
 * in `scene`-local coordinates, and stamps `Socket_Screen` onto `scene`.
 */
export function stampScreenApertureAtHit(
    scene: THREE.Object3D,
    hitMesh: THREE.Mesh,
    faceIndex: number,
    options?: StampScreenApertureAtHitOptions,
): StampScreenApertureAtHitResult {
    assertSceneIdentityWorldScale(scene);
    scene.updateMatrixWorld(true);

    const geom = hitMesh.geometry;
    const posAttr = geom?.getAttribute("position");
    if (!posAttr || posAttr.count < 3) {
        throw new Error("stampScreenApertureAtHit: hit mesh has no position attribute");
    }

    const idxAttr = geom.getIndex();
    const triCount = idxAttr ? Math.floor(idxAttr.count / 3) : Math.floor(posAttr.count / 3);
    if (!Number.isInteger(faceIndex) || faceIndex < 0 || faceIndex >= triCount) {
        throw new Error(`stampScreenApertureAtHit: faceIndex ${faceIndex} out of range [0, ${triCount - 1}]`);
    }

    const invRoot = scene.matrixWorld.clone().invert();
    const relMat = new THREE.Matrix4().multiplyMatrices(invRoot, hitMesh.matrixWorld);

    const readTri = (ti: number): { a: THREE.Vector3; b: THREE.Vector3; c: THREE.Vector3; n: THREE.Vector3; d: number; area: number } => {
        const i0 = idxAttr ? idxAttr.getX(ti * 3) : ti * 3;
        const i1 = idxAttr ? idxAttr.getX(ti * 3 + 1) : ti * 3 + 1;
        const i2 = idxAttr ? idxAttr.getX(ti * 3 + 2) : ti * 3 + 2;
        const a = new THREE.Vector3().fromBufferAttribute(posAttr, i0).applyMatrix4(relMat);
        const b = new THREE.Vector3().fromBufferAttribute(posAttr, i1).applyMatrix4(relMat);
        const c = new THREE.Vector3().fromBufferAttribute(posAttr, i2).applyMatrix4(relMat);
        const ab = new THREE.Vector3().subVectors(b, a);
        const ac = new THREE.Vector3().subVectors(c, a);
        const cross = new THREE.Vector3().crossVectors(ab, ac);
        const area = cross.length() * 0.5;
        const n = area > 1e-10 ? cross.normalize() : new THREE.Vector3(0, 0, 1);
        const d = n.dot(a);
        return { a, b, c, n, d, area };
    };

    const seed = readTri(faceIndex);
    if (seed.area <= 1e-10) {
        throw new Error("stampScreenApertureAtHit: clicked triangle is degenerate");
    }

    const cosTol = Math.cos(THREE.MathUtils.degToRad(options?.angleToleranceDeg ?? 6));
    const planeTol = options?.planeToleranceM ?? 0.006;

    // Build spatial vertex-key adjacency so both indexed and non-indexed (flat-shaded) meshes flood cleanly
    const vKey = (v: THREE.Vector3): string =>
        `${Math.round(v.x * 2000)},${Math.round(v.y * 2000)},${Math.round(v.z * 2000)}`;

    const tris = new Array<ReturnType<typeof readTri>>(triCount);
    const vertToTris = new Map<string, number[]>();
    for (let ti = 0; ti < triCount; ti++) {
        const t = readTri(ti);
        tris[ti] = t;
        for (const v of [t.a, t.b, t.c]) {
            const k = vKey(v);
            let list = vertToTris.get(k);
            if (!list) {
                list = [];
                vertToTris.set(k, list);
            }
            list.push(ti);
        }
    }

    const visited = new Uint8Array(triCount);
    const queue: number[] = [faceIndex];
    visited[faceIndex] = 1;
    const island: Array<ReturnType<typeof readTri>> = [];

    while (queue.length > 0) {
        const curIdx = queue.pop()!;
        const cur = tris[curIdx]!;
        island.push(cur);

        for (const v of [cur.a, cur.b, cur.c]) {
            const neighbors = vertToTris.get(vKey(v));
            if (!neighbors) continue;
            for (const ni of neighbors) {
                if (visited[ni]) continue;
                const nb = tris[ni]!;
                if (nb.area <= 1e-10) continue;
                if (nb.n.dot(seed.n) >= cosTol && Math.abs(nb.d - seed.d) <= planeTol) {
                    visited[ni] = 1;
                    queue.push(ni);
                }
            }
        }
    }

    const n = new THREE.Vector3();
    let totalArea = 0;
    for (const t of island) {
        n.addScaledVector(t.n, t.area);
        totalArea += t.area;
    }
    if (n.lengthSq() < 1e-10) n.copy(seed.n);
    else n.normalize();

    if (options?.rayDirection) {
        const rayDirLocal = new THREE.Vector3(
            options.rayDirection[0],
            options.rayDirection[1],
            options.rayDirection[2],
        )
            .transformDirection(invRoot)
            .normalize();
        if (n.dot(rayDirLocal) > 0) {
            n.negate();
        }
    }

    const worldUp = Math.abs(n.y) > 0.92 ? new THREE.Vector3(0, 0, -1) : new THREE.Vector3(0, 1, 0);
    const baseRight = new THREE.Vector3().crossVectors(worldUp, n).normalize();
    const baseUp = new THREE.Vector3().crossVectors(n, baseRight).normalize();

    const pts2D: Array<[number, number]> = [];
    let sumW = 0;
    for (const t of island) {
        for (const v of [t.a, t.b, t.c]) {
            pts2D.push([baseRight.dot(v), baseUp.dot(v)]);
        }
        sumW += n.dot(t.a) * t.area;
    }

    // 2D minimum-area OBB sweep in [0, π/2) so rolled/tilted screens resolve tight [widthM, heightM]
    let bestAngle = 0;
    let bestArea = Infinity;
    for (let deg = 0; deg < 90; deg++) {
        const rad = (deg * Math.PI) / 180;
        const c = Math.cos(rad);
        const s = Math.sin(rad);
        let loU = Infinity;
        let hiU = -Infinity;
        let loV = Infinity;
        let hiV = -Infinity;
        for (let i = 0; i < pts2D.length; i++) {
            const [px, py] = pts2D[i]!;
            const u = px * c + py * s;
            const v = -px * s + py * c;
            if (u < loU) loU = u;
            if (u > hiU) hiU = u;
            if (v < loV) loV = v;
            if (v > hiV) hiV = v;
        }
        const area = (hiU - loU) * (hiV - loV);
        if (area < bestArea - 1e-9) {
            bestArea = area;
            bestAngle = rad;
        }
    }

    // Pick among {bestAngle, bestAngle + π/2, bestAngle + π, bestAngle + 3π/2} the frame whose +Y aligns closest with baseUp (+worldUp)
    let chosenAngle = bestAngle;
    let bestUpDot = -Infinity;
    for (let k = 0; k < 4; k++) {
        const cand = bestAngle + k * (Math.PI * 0.5);
        const upDot = Math.cos(cand); // candidate up = -sin(cand)*baseRight + cos(cand)*baseUp => dot(baseUp) = cos(cand)
        if (upDot > bestUpDot) {
            bestUpDot = upDot;
            chosenAngle = cand;
        }
    }

    const cosA = Math.cos(chosenAngle);
    const sinA = Math.sin(chosenAngle);
    const right = new THREE.Vector3().addScaledVector(baseRight, cosA).addScaledVector(baseUp, sinA).normalize();
    const up = new THREE.Vector3().crossVectors(n, right).normalize();

    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const t of island) {
        for (const v of [t.a, t.b, t.c]) {
            const u = right.dot(v);
            const vp = up.dot(v);
            if (u < minU) minU = u;
            if (u > maxU) maxU = u;
            if (vp < minV) minV = vp;
            if (vp > maxV) maxV = vp;
        }
    }

    const widthM = Math.max(0.008, Math.round((maxU - minU) * 10000) / 10000);
    const heightM = Math.max(0.008, Math.round((maxV - minV) * 10000) / 10000);
    const meanU = (minU + maxU) * 0.5;
    const meanV = (minV + maxV) * 0.5;
    const meanW = totalArea > 0 ? sumW / totalArea : seed.d;

    const centerVec = new THREE.Vector3()
        .addScaledVector(right, meanU)
        .addScaledVector(up, meanV)
        .addScaledVector(n, meanW);

    const basisMat = new THREE.Matrix4().set(
        right.x, up.x, n.x, 0,
        right.y, up.y, n.y, 0,
        right.z, up.z, n.z, 0,
        0, 0, 0, 1,
    );
    const q = new THREE.Quaternion().setFromRotationMatrix(basisMat).normalize();
    const socketName = options?.socketName ?? "Socket_Screen";

    const stamped = attachScreenSocketNode(
        scene,
        [
            Math.round(centerVec.x * 10000) / 10000,
            Math.round(centerVec.y * 10000) / 10000,
            Math.round(centerVec.z * 10000) / 10000,
        ],
        [q.x, q.y, q.z, q.w],
        [widthM, heightM],
        socketName,
    );
    scene.updateMatrixWorld(true);

    return {
        pose: stamped.pose,
        screenSizeM: [widthM, heightM],
        triangleCount: island.length,
    };
}
