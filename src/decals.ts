import * as THREE from "three";
import { INTERSECTED, MeshBVH, NOT_INTERSECTED } from "three-mesh-bvh";
import { refitBarycentricDecals } from "./vehicleDamage.ts";
import { writeDitheredPixel } from "./textures.ts";

export const NOOP_RAYCAST = (): null => null;
export const DEFAULT_DECAL_MAX_SLOTS = 64;
export const DEFAULT_DECAL_MAX_TRIS = 1024;
export const DEFAULT_DECAL_NORMAL_BIAS_M = 0.0018;
/** Strict 75 deg grazing/backface rejection threshold (`cos(75 deg)`). */
export const DECAL_MAX_GRAZE_COS = Math.cos((75 * Math.PI) / 180);

/**
 * Generates a crisp `32x32` `THREE.NearestFilter` ordered-RGB-dithered scorch/bolt impact decal texture.
 */
export function createKolmoImpactDecalTexture(accentHex = "#38bdf8"): THREE.DataTexture {
    const S = 32;
    const data = new Uint8Array(S * S * 4);
    const accent = new THREE.Color(accentHex);
    const ar = Math.round(accent.r * 255);
    const ag = Math.round(accent.g * 255);
    const ab = Math.round(accent.b * 255);
    const half = (S - 1) * 0.5;

    for (let y = 0; y < S; y++) {
        for (let x = 0; x < S; x++) {
            const dx = (x - half) / half;
            const dy = (y - half) / half;
            const r = Math.hypot(dx, dy);
            const idx = (y * S + x) * 4;
            if (r > 0.92) {
                data[idx + 3] = 0;
                continue;
            }
            if (r < 0.28) {
                writeDitheredPixel(data, idx, x, y, ar, ag, ab);
                data[idx + 3] = 245;
            } else if (r < 0.62) {
                writeDitheredPixel(data, idx, x, y, 20, 24, 31);
                data[idx + 3] = 225;
            } else {
                writeDitheredPixel(data, idx, x, y, 42, 48, 58);
                data[idx + 3] = Math.round((1 - (r - 0.62) / 0.30) * 190);
            }
        }
    }

    const tex = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
}

export interface StampDecalOptions {
    readonly sizeM?: number;
    readonly depthM?: number;
    readonly rollRad?: number;
    readonly material?: THREE.Material;
}

export interface DecalRingOptions {
    readonly maxSlots?: number;
    readonly maxTris?: number;
    readonly normalBiasM?: number;
    readonly accentHex?: string;
    readonly material?: THREE.Material;
}

// Pre-allocated scratch math & Sutherland-Hodgman polygon buffers (zero per-hit heap allocations)
const MAX_CLIP_VERTS = 16;
const _invTargetWorld = new THREE.Matrix4();
const _normalMat = new THREE.Matrix3();
const _localPoint = new THREE.Vector3();
const _localNormal = new THREE.Vector3();
const _refUp = new THREE.Vector3();
const _uAxis = new THREE.Vector3();
const _vAxis = new THREE.Vector3();
const _rollQuat = new THREE.Quaternion();
const _obbAabb = new THREE.Box3();
const _e1 = new THREE.Vector3();
const _e2 = new THREE.Vector3();
const _triNrm = new THREE.Vector3();
const _rel = new THREE.Vector3();
const _v0 = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _localHit = new THREE.Vector3();

const _polyA = new Float32Array(MAX_CLIP_VERTS * 3);
const _polyB = new Float32Array(MAX_CLIP_VERTS * 3);

function clipPolygonAxis(
    src: Float32Array,
    srcCount: number,
    dst: Float32Array,
    axis: 0 | 1 | 2,
    limit: number,
    isMin: boolean,
): number {
    if (srcCount < 3) return 0;
    let dstCount = 0;

    let prevIdx = (srcCount - 1) * 3;
    let prevVal = src[prevIdx + axis]!;
    let prevInside = isMin ? prevVal >= limit : prevVal <= limit;

    for (let i = 0; i < srcCount; i++) {
        const curIdx = i * 3;
        const curVal = src[curIdx + axis]!;
        const curInside = isMin ? curVal >= limit : curVal <= limit;

        if (curInside !== prevInside) {
            const denom = curVal - prevVal;
            const t = Math.abs(denom) > 1e-12 ? (limit - prevVal) / denom : 0;
            if (dstCount < MAX_CLIP_VERTS) {
                const dOff = dstCount * 3;
                dst[dOff] = src[prevIdx]! + t * (src[curIdx]! - src[prevIdx]!);
                dst[dOff + 1] = src[prevIdx + 1]! + t * (src[curIdx + 1]! - src[prevIdx + 1]!);
                dst[dOff + 2] = src[prevIdx + 2]! + t * (src[curIdx + 2]! - src[prevIdx + 2]!);
                dstCount++;
            }
        }
        if (curInside && dstCount < MAX_CLIP_VERTS) {
            const dOff = dstCount * 3;
            dst[dOff] = src[curIdx]!;
            dst[dOff + 1] = src[curIdx + 1]!;
            dst[dOff + 2] = src[curIdx + 2]!;
            dstCount++;
        }

        prevIdx = curIdx;
        prevVal = curVal;
        prevInside = curInside;
    }

    return dstCount;
}

function ensureMeshBvh(geometry: THREE.BufferGeometry): MeshBVH {
    if (geometry.boundsTree) return geometry.boundsTree;
    const bvh = new MeshBVH(geometry, { indirect: true });
    geometry.boundsTree = bvh;
    return bvh;
}

/**
 * Zero-GC per-part ring-buffered decal mesh (`64` slots / `1024` max tris) using `MeshBVH.shapecast`,
 * 6-plane Sutherland-Hodgman OBB clipping, strict `dot(n_T, n_L) >= cos(75 deg)` backface/grazing rejection,
 * and barycentric `(srcTriIdx, lambda0, lambda1, lambda2)` anchoring for `@khr3/core`'s `refitBarycentricDecals`.
 */
export class DecalRingMesh extends THREE.Mesh {
    readonly maxSlots: number;
    readonly maxTris: number;
    readonly maxVerts: number;
    readonly normalBiasM: number;

    readonly positions: Float32Array;
    readonly normals: Float32Array;
    readonly uvs: Float32Array;
    readonly srcTriIndices: Uint32Array;
    readonly srcBarycentrics: Float32Array;

    private readonly posAttr: THREE.BufferAttribute;
    private readonly nrmAttr: THREE.BufferAttribute;
    private readonly uvAttr: THREE.BufferAttribute;

    private readonly slotVertCounts: Int32Array;
    private head = 0;
    private tail = 0;
    private slotCount = 0;
    private totalVerts = 0;

    private readonly ownedTexture: THREE.DataTexture | null;
    private readonly ownedMaterial: THREE.MeshStandardMaterial | null;

    // Scratch per-stamp staging buffers (sized once to maxVerts)
    private readonly stagePos: Float32Array;
    private readonly stageNrm: Float32Array;
    private readonly stageUv: Float32Array;
    private readonly stageTri: Uint32Array;
    private readonly stageBary: Float32Array;

    constructor(options: DecalRingOptions = {}) {
        const maxSlots = Math.max(1, Math.floor(options.maxSlots ?? DEFAULT_DECAL_MAX_SLOTS));
        const maxTris = Math.max(1, Math.floor(options.maxTris ?? DEFAULT_DECAL_MAX_TRIS));
        const maxVerts = maxTris * 3;

        const positions = new Float32Array(maxVerts * 3);
        const normals = new Float32Array(maxVerts * 3);
        const uvs = new Float32Array(maxVerts * 2);
        const srcTriIndices = new Uint32Array(maxVerts);
        const srcBarycentrics = new Float32Array(maxVerts * 3);

        const posAttr = new THREE.BufferAttribute(positions, 3);
        const nrmAttr = new THREE.BufferAttribute(normals, 3);
        const uvAttr = new THREE.BufferAttribute(uvs, 2);
        posAttr.setUsage(THREE.DynamicDrawUsage);
        nrmAttr.setUsage(THREE.DynamicDrawUsage);
        uvAttr.setUsage(THREE.DynamicDrawUsage);

        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", posAttr);
        geo.setAttribute("normal", nrmAttr);
        geo.setAttribute("uv", uvAttr);
        geo.setDrawRange(0, 0);

        let ownedTexture: THREE.DataTexture | null = null;
        let ownedMaterial: THREE.MeshStandardMaterial | null = null;
        let mat: THREE.Material;
        if (options.material) {
            mat = options.material;
        } else {
            ownedTexture = createKolmoImpactDecalTexture(options.accentHex ?? "#38bdf8");
            ownedMaterial = new THREE.MeshStandardMaterial({
                map: ownedTexture,
                transparent: true,
                depthTest: true,
                depthWrite: false,
                polygonOffset: true,
                polygonOffsetFactor: -4,
                roughness: 0.65,
                metalness: 0.1,
            });
            mat = ownedMaterial;
        }

        super(geo, mat);
        this.name = "Kolmo_DecalRingMesh";
        this.raycast = NOOP_RAYCAST;
        this.receiveShadow = true;
        this.frustumCulled = false;

        this.maxSlots = maxSlots;
        this.maxTris = maxTris;
        this.maxVerts = maxVerts;
        this.normalBiasM = options.normalBiasM ?? DEFAULT_DECAL_NORMAL_BIAS_M;

        this.positions = positions;
        this.normals = normals;
        this.uvs = uvs;
        this.srcTriIndices = srcTriIndices;
        this.srcBarycentrics = srcBarycentrics;

        this.posAttr = posAttr;
        this.nrmAttr = nrmAttr;
        this.uvAttr = uvAttr;

        this.slotVertCounts = new Int32Array(maxSlots);
        this.ownedTexture = ownedTexture;
        this.ownedMaterial = ownedMaterial;

        this.stagePos = new Float32Array(maxVerts * 3);
        this.stageNrm = new Float32Array(maxVerts * 3);
        this.stageUv = new Float32Array(maxVerts * 2);
        this.stageTri = new Uint32Array(maxVerts);
        this.stageBary = new Float32Array(maxVerts * 3);
    }

    get activeSlotCount(): number {
        return this.slotCount;
    }

    get activeVertexCount(): number {
        return this.totalVerts;
    }

    stamp(
        targetMesh: THREE.Mesh,
        worldPoint: THREE.Vector3,
        worldNormal: THREE.Vector3,
        options: StampDecalOptions = {},
    ): boolean {
        if (!targetMesh.isMesh || !targetMesh.geometry || !targetMesh.geometry.getAttribute("position")) {
            return false;
        }
        targetMesh.updateMatrixWorld(true);
        _invTargetWorld.copy(targetMesh.matrixWorld).invert();
        _localPoint.copy(worldPoint).applyMatrix4(_invTargetWorld);
        _normalMat.setFromMatrix4(targetMesh.matrixWorld).transpose();
        _localNormal.copy(worldNormal).applyMatrix3(_normalMat);
        if (_localNormal.lengthSq() < 1e-10) _localNormal.set(0, 1, 0);
        else _localNormal.normalize();

        return this.stampLocal(targetMesh, _localPoint, _localNormal, options);
    }

    stampLocal(
        targetMesh: THREE.Mesh,
        localPoint: THREE.Vector3,
        localNormal: THREE.Vector3,
        options: StampDecalOptions = {},
    ): boolean {
        if (!isDecalSurfaceEligible(targetMesh)) return false;
        const geo = targetMesh.geometry;
        if (!geo || !geo.getAttribute("position")) return false;
        if (this.parent !== targetMesh) {
            try {
                targetMesh.add(this);
            } catch {
                return false;
            }
        }

        const sizeM = Math.max(0.06, options.sizeM ?? 0.34);
        const depthM = Math.max(0.02, options.depthM ?? sizeM * 0.75);
        const hx = sizeM * 0.5;
        const hy = sizeM * 0.5;
        const hz = depthM * 0.5;
        const invSize = 1 / sizeM;

        const nL = _localNormal.copy(localNormal);
        if (nL.lengthSq() < 1e-10) nL.set(0, 1, 0);
        else nL.normalize();

        if (Math.abs(nL.y) > 0.9) _refUp.set(1, 0, 0);
        else _refUp.set(0, 1, 0);
        _uAxis.crossVectors(_refUp, nL).normalize();
        _vAxis.crossVectors(nL, _uAxis).normalize();
        if (options.rollRad) {
            _rollQuat.setFromAxisAngle(nL, options.rollRad);
            _uAxis.applyQuaternion(_rollQuat);
            _vAxis.applyQuaternion(_rollQuat);
        }

        const extX = hx * Math.abs(_uAxis.x) + hy * Math.abs(_vAxis.x) + hz * Math.abs(nL.x);
        const extY = hx * Math.abs(_uAxis.y) + hy * Math.abs(_vAxis.y) + hz * Math.abs(nL.y);
        const extZ = hx * Math.abs(_uAxis.z) + hy * Math.abs(_vAxis.z) + hz * Math.abs(nL.z);
        _obbAabb.min.set(localPoint.x - extX, localPoint.y - extY, localPoint.z - extZ);
        _obbAabb.max.set(localPoint.x + extX, localPoint.y + extY, localPoint.z + extZ);

        const bvh = ensureMeshBvh(geo);
        let stagedVerts = 0;

        bvh.shapecast({
            intersectsBounds: (box) => (box.intersectsBox(_obbAabb) ? INTERSECTED : NOT_INTERSECTED),
            intersectsTriangle: (tri, triangleIndex) => {
                if (stagedVerts + 3 > this.maxVerts) return true;

                _e1.subVectors(tri.b, tri.a);
                _e2.subVectors(tri.c, tri.a);
                _triNrm.crossVectors(_e1, _e2);
                const lenSq = _triNrm.lengthSq();
                if (lenSq < 1e-16) return false;
                _triNrm.multiplyScalar(1 / Math.sqrt(lenSq));

                // Strict backface & grazing rejection so 20 mm thin doors never bleed onto inner walls
                if (_triNrm.dot(nL) < DECAL_MAX_GRAZE_COS) return false;

                // Project triangle vertices into OBB projector coordinates (zero allocations)
                _rel.subVectors(tri.a, localPoint);
                _polyA[0] = _rel.dot(_uAxis);
                _polyA[1] = _rel.dot(_vAxis);
                _polyA[2] = _rel.dot(nL);
                _rel.subVectors(tri.b, localPoint);
                _polyA[3] = _rel.dot(_uAxis);
                _polyA[4] = _rel.dot(_vAxis);
                _polyA[5] = _rel.dot(nL);
                _rel.subVectors(tri.c, localPoint);
                _polyA[6] = _rel.dot(_uAxis);
                _polyA[7] = _rel.dot(_vAxis);
                _polyA[8] = _rel.dot(nL);

                // 6-plane Sutherland-Hodgman OBB clipping
                let cnt = clipPolygonAxis(_polyA, 3, _polyB, 0, -hx, true);
                cnt = clipPolygonAxis(_polyB, cnt, _polyA, 0, hx, false);
                cnt = clipPolygonAxis(_polyA, cnt, _polyB, 1, -hy, true);
                cnt = clipPolygonAxis(_polyB, cnt, _polyA, 1, hy, false);
                cnt = clipPolygonAxis(_polyA, cnt, _polyB, 2, -hz, true);
                cnt = clipPolygonAxis(_polyB, cnt, _polyA, 2, hz, false);
                if (cnt < 3) return false;

                // Precompute barycentric basis for source triangle
                _v0.subVectors(tri.b, tri.a);
                _v1.subVectors(tri.c, tri.a);
                const d00 = _v0.dot(_v0);
                const d01 = _v0.dot(_v1);
                const d11 = _v1.dot(_v1);
                const denom = d00 * d11 - d01 * d01;
                if (Math.abs(denom) < 1e-16) return false;
                const invDenom = 1 / denom;

                // Fan-triangulate clipped polygon (0, i, i+1) with zero per-triangle allocations
                for (let i = 1; i < cnt - 1; i++) {
                    if (stagedVerts + 3 > this.maxVerts) break;
                    for (let f = 0; f < 3; f++) {
                        const vertSlot = f === 0 ? 0 : i + f - 1;
                        const pOff = vertSlot * 3;
                        const px = _polyA[pOff]!;
                        const py = _polyA[pOff + 1]!;
                        const pz = _polyA[pOff + 2]!;

                        _localHit
                            .copy(localPoint)
                            .addScaledVector(_uAxis, px)
                            .addScaledVector(_vAxis, py)
                            .addScaledVector(nL, pz);

                        _v2.subVectors(_localHit, tri.a);
                        const d20 = _v2.dot(_v0);
                        const d21 = _v2.dot(_v1);
                        const l1 = (d11 * d20 - d01 * d21) * invDenom;
                        const l2 = (d00 * d21 - d01 * d20) * invDenom;
                        const l0 = 1 - l1 - l2;

                        const vIdx = stagedVerts;
                        const v3 = vIdx * 3;
                        const v2 = vIdx * 2;

                        this.stagePos[v3] = _localHit.x + this.normalBiasM * _triNrm.x;
                        this.stagePos[v3 + 1] = _localHit.y + this.normalBiasM * _triNrm.y;
                        this.stagePos[v3 + 2] = _localHit.z + this.normalBiasM * _triNrm.z;

                        this.stageNrm[v3] = _triNrm.x;
                        this.stageNrm[v3 + 1] = _triNrm.y;
                        this.stageNrm[v3 + 2] = _triNrm.z;

                        this.stageUv[v2] = px * invSize + 0.5;
                        this.stageUv[v2 + 1] = py * invSize + 0.5;

                        this.stageTri[vIdx] = triangleIndex;
                        this.stageBary[v3] = l0;
                        this.stageBary[v3 + 1] = l1;
                        this.stageBary[v3 + 2] = l2;

                        stagedVerts++;
                    }
                }
                return false;
            },
        });

        if (stagedVerts < 3) return false;

        // Evict oldest FIFO slots until both slot budget and vertex budget fit
        while (this.slotCount > 0 && (this.slotCount >= this.maxSlots || this.totalVerts + stagedVerts > this.maxVerts)) {
            const evictVerts = this.slotVertCounts[this.head]!;
            if (evictVerts > 0 && evictVerts < this.totalVerts) {
                this.positions.copyWithin(0, evictVerts * 3, this.totalVerts * 3);
                this.normals.copyWithin(0, evictVerts * 3, this.totalVerts * 3);
                this.uvs.copyWithin(0, evictVerts * 2, this.totalVerts * 2);
                this.srcTriIndices.copyWithin(0, evictVerts, this.totalVerts);
                this.srcBarycentrics.copyWithin(0, evictVerts * 3, this.totalVerts * 3);
            }
            this.totalVerts = Math.max(0, this.totalVerts - evictVerts);
            this.head = (this.head + 1) % this.maxSlots;
            this.slotCount--;
        }

        const writeVerts = Math.min(stagedVerts, this.maxVerts - this.totalVerts);
        const alignedVerts = writeVerts - (writeVerts % 3);
        if (alignedVerts < 3) return false;

        const dst3 = this.totalVerts * 3;
        const dst2 = this.totalVerts * 2;
        this.positions.set(this.stagePos.subarray(0, alignedVerts * 3), dst3);
        this.normals.set(this.stageNrm.subarray(0, alignedVerts * 3), dst3);
        this.uvs.set(this.stageUv.subarray(0, alignedVerts * 2), dst2);
        this.srcTriIndices.set(this.stageTri.subarray(0, alignedVerts), this.totalVerts);
        this.srcBarycentrics.set(this.stageBary.subarray(0, alignedVerts * 3), dst3);

        this.slotVertCounts[this.tail] = alignedVerts;
        this.tail = (this.tail + 1) % this.maxSlots;
        this.slotCount++;
        this.totalVerts += alignedVerts;

        this.geometry.setDrawRange(0, this.totalVerts);
        this.posAttr.needsUpdate = true;
        this.nrmAttr.needsUpdate = true;
        this.uvAttr.needsUpdate = true;
        return true;
    }

    /** Re-projects all active decal vertices onto deformed `targetMesh` triangles via `@khr3/core`'s `refitBarycentricDecals`. */
    refit(targetMesh: THREE.Mesh): void {
        if (this.totalVerts === 0) return;
        const geo = targetMesh.geometry;
        const pos = geo?.getAttribute("position");
        if (!pos) return;
        const meshPos = pos.array as Float32Array;
        const meshIndex = (geo.index?.array as ArrayLike<number> | undefined) ?? null;

        refitBarycentricDecals(
            meshPos,
            meshIndex,
            this.positions,
            this.normals,
            this.srcTriIndices,
            this.srcBarycentrics,
            this.totalVerts,
            this.normalBiasM,
        );
        this.posAttr.needsUpdate = true;
        this.nrmAttr.needsUpdate = true;
    }

    override clear(): this {
        this.head = 0;
        this.tail = 0;
        this.slotCount = 0;
        this.totalVerts = 0;
        this.geometry.setDrawRange(0, 0);
        return this;
    }

    dispose(): void {
        this.clear();
        this.geometry.dispose();
        this.ownedMaterial?.dispose();
        this.ownedTexture?.dispose();
    }
}

const DECAL_RING_KEY = "__kolmoDecalRing";

/** Rejects `@react-three/uikit` HUD components, camera-attached viewmodels, and existing decal meshes. */
export function isDecalSurfaceEligible(target: THREE.Object3D | null | undefined): boolean {
    let cur: THREE.Object3D | null | undefined = target;
    while (cur) {
        if (
            (cur as THREE.Camera).isCamera ||
            cur instanceof DecalRingMesh ||
            cur.name === "KhrBody_ViewModel" ||
            cur.name.startsWith("Kolmo_Decal") ||
            "properties" in cur ||
            "panelMaterial" in cur
        ) {
            return false;
        }
        cur = cur.parent;
    }
    return true;
}

/**
 * Returns the existing `DecalRingMesh` attached to `targetMesh` or creates & attaches a new one
 * (zero per-hit mesh allocations once attached). Never throws on non-decalable UIKit/camera meshes.
 */
export function getOrAttachDecalRingMesh(targetMesh: THREE.Mesh, options: DecalRingOptions = {}): DecalRingMesh {
    const existing = targetMesh.userData[DECAL_RING_KEY] as DecalRingMesh | undefined;
    if (existing && (existing.parent === targetMesh || !isDecalSurfaceEligible(targetMesh))) {
        return existing;
    }
    const ring = new DecalRingMesh(options);
    if (isDecalSurfaceEligible(targetMesh)) {
        try {
            targetMesh.add(ring);
        } catch {
            // Skip attaching to containers that restrict Three.js children (e.g. uikit).
        }
    }
    targetMesh.userData[DECAL_RING_KEY] = ring;
    return ring;
}

/**
 * Backwards-compatible multi-mesh decal pool backed by per-part `DecalRingMesh` instances
 * (BVH barycentric projection, zero per-hit mesh allocations once attached).
 */
export class KolmoDecalPool {
    readonly maxDecals: number;
    private readonly rings = new Set<DecalRingMesh>();
    private readonly defaultTexture: THREE.DataTexture;
    private readonly defaultMaterial: THREE.MeshStandardMaterial;

    constructor(maxDecals = DEFAULT_DECAL_MAX_SLOTS, accentHex = "#38bdf8") {
        this.maxDecals = Math.max(1, Math.floor(maxDecals));
        this.defaultTexture = createKolmoImpactDecalTexture(accentHex);
        this.defaultMaterial = new THREE.MeshStandardMaterial({
            map: this.defaultTexture,
            transparent: true,
            depthTest: true,
            depthWrite: false,
            polygonOffset: true,
            polygonOffsetFactor: -4,
            roughness: 0.65,
            metalness: 0.1,
        });
    }

    get count(): number {
        let total = 0;
        for (const ring of this.rings) {
            total += ring.activeSlotCount;
        }
        return total;
    }

    stamp(
        targetMesh: THREE.Mesh,
        worldPoint: THREE.Vector3,
        worldNormal: THREE.Vector3,
        options: StampDecalOptions = {},
    ): DecalRingMesh | null {
        if (!isDecalSurfaceEligible(targetMesh)) return null;
        const ring = getOrAttachDecalRingMesh(targetMesh, {
            maxSlots: this.maxDecals,
            material: options.material ?? this.defaultMaterial,
        });
        this.rings.add(ring);
        const ok = ring.stamp(targetMesh, worldPoint, worldNormal, options);
        return ok ? ring : null;
    }

    clear(): void {
        for (const ring of this.rings) {
            ring.clear();
        }
    }

    dispose(): void {
        for (const ring of this.rings) {
            if (ring.parent && ring.parent.userData[DECAL_RING_KEY] === ring) {
                delete ring.parent.userData[DECAL_RING_KEY];
            }
            ring.parent?.remove(ring);
            ring.dispose();
        }
        this.rings.clear();
        this.defaultMaterial.dispose();
        this.defaultTexture.dispose();
    }
}
