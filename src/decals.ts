import * as THREE from "three";
import { INTERSECTED, MeshBVH, NOT_INTERSECTED } from "three-mesh-bvh";
import { writeDitheredPixel } from "./cad/presentation.ts";

export const NOOP_RAYCAST = (): null => null;
export const DEFAULT_DECAL_MAX_SLOTS = 16;
export const DEFAULT_DECAL_MAX_TRIS = 192;
export const DEFAULT_DECAL_NORMAL_BIAS_M = 0.0018;
/** Strict 75 deg grazing/backface rejection threshold (`cos(75 deg)`). */
export const DECAL_MAX_GRAZE_COS = Math.cos((75 * Math.PI) / 180);

export type DecalKind = "bullet" | "dent" | "scratch" | "scorch";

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

function encodeNormalPixel(data: Uint8Array, idx: number, nx: number, ny: number, nz: number): void {
    const inv = 1 / Math.max(1e-6, Math.hypot(nx, ny, nz));
    data[idx] = Math.max(0, Math.min(255, Math.round((nx * inv * 0.5 + 0.5) * 255)));
    data[idx + 1] = Math.max(0, Math.min(255, Math.round((ny * inv * 0.5 + 0.5) * 255)));
    data[idx + 2] = Math.max(0, Math.min(255, Math.round((nz * inv * 0.5 + 0.5) * 255)));
    data[idx + 3] = 255;
}

function hash2d(x: number, y: number): number {
    const n = Math.imul(x * 374761393 + y * 668265263, 1274126177);
    return ((n ^ (n >>> 13)) >>> 0) / 0xffffffff;
}

export interface KolmoDamageAtlasTextures {
    readonly map: THREE.DataTexture;
    readonly normalMap: THREE.DataTexture;
}

/**
 * Generates a `64x64` 2x2 damage decal atlas (`map` + bevel `normalMap`) so bullet holes,
 * dents, directional scrapes, and blast scorch marks share 1 `DecalRingMesh` draw call per part:
 * - `[0, 1]` top-left (`bullet`): puncture core + bright bare-metal rim + crater bevel
 * - `[1, 1]` top-right (`dent`): irregular primer/steel scuff + concave dish normal bevel
 * - `[0, 0]` bottom-left (`scratch`): directional bare-metal / paint-transfer streaks along `+U`
 * - `[1, 0]` bottom-right (`scorch`): radial blast soot + pitted normal
 */
export function createKolmoDamageAtlasTextures(): KolmoDamageAtlasTextures {
    const S = 64;
    const Q = 32;
    const color = new Uint8Array(S * S * 4);
    const normal = new Uint8Array(S * S * 4);
    const qHalf = (Q - 1) * 0.5;

    for (let y = 0; y < S; y++) {
        const qy = y >= Q ? 1 : 0;
        const ly = y - qy * Q;
        const ny = (ly - qHalf) / qHalf;
        for (let x = 0; x < S; x++) {
            const qx = x >= Q ? 1 : 0;
            const lx = x - qx * Q;
            const nx = (lx - qHalf) / qHalf;
            const idx = (y * S + x) * 4;
            encodeNormalPixel(normal, idx, 0, 0, 1);

            // 1-texel border guard so NearestFilter / precision jitter never bleeds across cells
            if (lx === 0 || lx === Q - 1 || ly === 0 || ly === Q - 1) {
                color[idx + 3] = 0;
                continue;
            }

            const jitter = (hash2d(x, y) - 0.5) * 0.14;
            const r = Math.hypot(nx, ny);

            if (qx === 0 && qy === 1) {
                // Q0: Bullet puncture + bare-metal lip
                if (r + jitter * 0.5 > 0.88) {
                    color[idx + 3] = 0;
                    continue;
                }
                if (r < 0.28) {
                    writeDitheredPixel(color, idx, x, y, 12, 14, 18);
                    color[idx + 3] = 250;
                    encodeNormalPixel(normal, idx, nx * 0.85, ny * 0.85, 0.55);
                } else if (r < 0.52) {
                    writeDitheredPixel(color, idx, x, y, 178, 188, 202);
                    color[idx + 3] = 238;
                    const lip = (r - 0.40) * 3.2;
                    encodeNormalPixel(normal, idx, -nx * lip, -ny * lip, 0.75);
                } else {
                    writeDitheredPixel(color, idx, x, y, 34, 39, 48);
                    color[idx + 3] = Math.max(0, Math.round((1 - (r - 0.52) / 0.36) * 185));
                    encodeNormalPixel(normal, idx, -nx * 0.35, -ny * 0.35, 0.92);
                }
            } else if (qx === 1 && qy === 1) {
                // Q1: Dent / Bang (concave dish normal + primer/steel scuff)
                const warp = Math.sin(nx * 4.1) * Math.cos(ny * 3.7) * 0.12 + jitter;
                const dr = r + warp;
                if (dr > 0.90) {
                    color[idx + 3] = 0;
                    continue;
                }
                // Concave inward slope: surface normal tilts toward impact center
                const dishSlope = Math.sin(Math.min(1, r / 0.88) * Math.PI) * 0.95;
                const invR = r > 1e-4 ? 1 / r : 0;
                const crease = Math.cos(r * 9.0 + warp * 5.0) * 0.22;
                encodeNormalPixel(
                    normal,
                    idx,
                    (nx * invR) * (dishSlope + crease),
                    (ny * invR) * (dishSlope + crease),
                    0.62,
                );
                if (dr < 0.42) {
                    writeDitheredPixel(color, idx, x, y, 146, 155, 168);
                    color[idx + 3] = 215;
                } else if (dr < 0.68) {
                    writeDitheredPixel(color, idx, x, y, 64, 70, 80);
                    color[idx + 3] = 185;
                } else {
                    writeDitheredPixel(color, idx, x, y, 38, 42, 50);
                    color[idx + 3] = Math.max(0, Math.round((1 - (dr - 0.68) / 0.22) * 150));
                }
            } else if (qx === 0 && qy === 0) {
                // Q2: Directional Scratch Streaks along +U (x), discrete grooves across V (y)
                const endFade = 1 - Math.pow(Math.abs(nx), 2.4);
                const sideFade = 1 - Math.pow(Math.abs(ny), 1.8);
                if (endFade <= 0.05 || sideFade <= 0.05) {
                    color[idx + 3] = 0;
                    continue;
                }
                const lane = Math.sin(ly * 1.35 + Math.sin(lx * 0.35) * 0.7);
                const grain = hash2d(Math.floor(lx * 0.5), ly);
                const groove = lane * 0.65 + (grain - 0.5) * 0.7;
                if (groove < -0.05) {
                    color[idx + 3] = 0;
                    continue;
                }
                const bright = groove > 0.32;
                if (bright) {
                    writeDitheredPixel(color, idx, x, y, 196, 206, 218);
                } else {
                    writeDitheredPixel(color, idx, x, y, 54, 60, 70);
                }
                const alpha = Math.min(1, endFade * sideFade * (0.55 + groove * 0.75));
                color[idx + 3] = Math.max(0, Math.min(240, Math.round(alpha * 235)));
                encodeNormalPixel(normal, idx, 0, Math.cos(ly * 1.35) * 0.65, 0.76);
            } else {
                // Q3: Blast Scorch
                const sr = r + jitter * 0.8;
                if (sr > 0.92) {
                    color[idx + 3] = 0;
                    continue;
                }
                if (sr < 0.24) {
                    writeDitheredPixel(color, idx, x, y, 16, 16, 20);
                    color[idx + 3] = 245;
                    encodeNormalPixel(normal, idx, nx * 0.7, ny * 0.7, 0.7);
                } else if (sr < 0.58) {
                    writeDitheredPixel(color, idx, x, y, 28, 30, 36);
                    color[idx + 3] = 220;
                    encodeNormalPixel(normal, idx, jitter * 2.2, -jitter * 2.2, 0.88);
                } else {
                    writeDitheredPixel(color, idx, x, y, 48, 50, 56);
                    color[idx + 3] = Math.max(0, Math.round((1 - (sr - 0.58) / 0.34) * 185));
                }
            }
        }
    }

    const map = new THREE.DataTexture(color, S, S, THREE.RGBAFormat);
    map.colorSpace = THREE.SRGBColorSpace;
    map.magFilter = THREE.NearestFilter;
    map.minFilter = THREE.NearestFilter;
    map.generateMipmaps = false;
    map.needsUpdate = true;

    const normalMap = new THREE.DataTexture(normal, S, S, THREE.RGBAFormat);
    normalMap.colorSpace = THREE.NoColorSpace;
    normalMap.magFilter = THREE.LinearFilter;
    normalMap.minFilter = THREE.LinearFilter;
    normalMap.generateMipmaps = false;
    normalMap.needsUpdate = true;

    return { map, normalMap };
}

const ATLAS_TAG_KEY = "__kolmoDamageAtlas";
const UV_PAD = 1.5 / 64;
const ATLAS_UV_RECTS: Readonly<Record<DecalKind, readonly [number, number, number, number]>> = {
    bullet: [UV_PAD, 0.5 - UV_PAD, 0.5 + UV_PAD, 1.0 - UV_PAD],
    dent: [0.5 + UV_PAD, 1.0 - UV_PAD, 0.5 + UV_PAD, 1.0 - UV_PAD],
    scratch: [UV_PAD, 0.5 - UV_PAD, UV_PAD, 0.5 - UV_PAD],
    scorch: [0.5 + UV_PAD, 1.0 - UV_PAD, UV_PAD, 0.5 - UV_PAD],
};
const FULL_UV_RECT: readonly [number, number, number, number] = [0, 1, 0, 1];

let _sharedAtlasTextures: KolmoDamageAtlasTextures | null = null;
let _sharedAtlasMaterial: THREE.MeshStandardMaterial | null = null;

/** Shared singleton 1-draw-call damage decal material (`64x64` 2x2 RGBA + bevel `normalMap`). */
export function getSharedDamageDecalMaterial(): THREE.MeshStandardMaterial {
    if (_sharedAtlasMaterial) return _sharedAtlasMaterial;
    _sharedAtlasTextures = createKolmoDamageAtlasTextures();
    const mat = new THREE.MeshStandardMaterial({
        map: _sharedAtlasTextures.map,
        normalMap: _sharedAtlasTextures.normalMap,
        normalScale: new THREE.Vector2(1.15, 1.15),
        transparent: true,
        depthTest: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        roughness: 0.52,
        metalness: 0.35,
    });
    mat.userData[ATLAS_TAG_KEY] = true;
    _sharedAtlasMaterial = mat;
    return mat;
}

export interface StampDecalOptions {
    readonly sizeM?: number;
    /** Extent along primary axis (`+U`, aligned with `tangentWorld` when supplied). Defaults to `sizeM`. */
    readonly lengthM?: number;
    /** Extent across secondary axis (`+V`). Defaults to `sizeM`. */
    readonly widthM?: number;
    readonly depthM?: number;
    readonly rollRad?: number;
    /** Optional world-space scrape direction; aligns `+U` (`lengthM`) along the projected surface tangent. */
    readonly tangentWorld?: THREE.Vector3;
    /** Damage atlas quadrant (`default: "bullet"`). */
    readonly kind?: DecalKind;
    readonly material?: THREE.Material;
}

export interface DecalRingOptions {
    readonly maxSlots?: number;
    readonly maxTris?: number;
    readonly normalBiasM?: number;
    readonly accentHex?: string;
    readonly material?: THREE.Material;
}

// Pre-allocated scratch math, Sutherland-Hodgman polygon buffers, and shared staging buffers (zero per-hit GC)
const MAX_CLIP_VERTS = 16;
const _invTargetWorld = new THREE.Matrix4();
const _normalMat = new THREE.Matrix3();
const _localPoint = new THREE.Vector3();
const _localNormal = new THREE.Vector3();
const _localTangent = new THREE.Vector3();
const _refUp = new THREE.Vector3();
const _uAxis = new THREE.Vector3();
const _vAxis = new THREE.Vector3();
const _rollQuat = new THREE.Quaternion();
const _obbAabb = new THREE.Box3();
const _e1 = new THREE.Vector3();
const _e2 = new THREE.Vector3();
const _triNrm = new THREE.Vector3();
const _rel = new THREE.Vector3();
const _localHit = new THREE.Vector3();
const _meshBoxWorld = new THREE.Box3();
const _hitSphere = new THREE.Sphere();

const _polyA = new Float32Array(MAX_CLIP_VERTS * 3);
const _polyB = new Float32Array(MAX_CLIP_VERTS * 3);

let _stageCapVerts = DEFAULT_DECAL_MAX_TRIS * 3;
let _stagePos = new Float32Array(_stageCapVerts * 3);
let _stageNrm = new Float32Array(_stageCapVerts * 3);
let _stageUv = new Float32Array(_stageCapVerts * 2);

function ensureStageCapacity(maxVerts: number): void {
    if (maxVerts <= _stageCapVerts) return;
    _stageCapVerts = maxVerts;
    _stagePos = new Float32Array(maxVerts * 3);
    _stageNrm = new Float32Array(maxVerts * 3);
    _stageUv = new Float32Array(maxVerts * 2);
}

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
 * Lean zero-GC per-part ring-buffered decal mesh (`16` slots / `192` max tris = `18.4 KB`)
 * using `MeshBVH.shapecast`, 6-plane Sutherland-Hodgman anisotropic OBB clipping,
 * strict `dot(n_T, n_L) >= cos(75 deg)` backface/grazing rejection, and shared static staging buffers.
 */
export class DecalRingMesh extends THREE.Mesh {
    readonly maxSlots: number;
    readonly maxTris: number;
    readonly maxVerts: number;
    readonly normalBiasM: number;

    readonly positions: Float32Array;
    readonly normals: Float32Array;
    readonly uvs: Float32Array;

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

    constructor(options: DecalRingOptions = {}) {
        const maxSlots = Math.max(1, Math.floor(options.maxSlots ?? DEFAULT_DECAL_MAX_SLOTS));
        const maxTris = Math.max(1, Math.floor(options.maxTris ?? DEFAULT_DECAL_MAX_TRIS));
        const maxVerts = maxTris * 3;
        ensureStageCapacity(maxVerts);

        const positions = new Float32Array(maxVerts * 3);
        const normals = new Float32Array(maxVerts * 3);
        const uvs = new Float32Array(maxVerts * 2);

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
        } else if (options.accentHex !== undefined) {
            ownedTexture = createKolmoImpactDecalTexture(options.accentHex);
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
        } else {
            mat = getSharedDamageDecalMaterial();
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

        this.posAttr = posAttr;
        this.nrmAttr = nrmAttr;
        this.uvAttr = uvAttr;

        this.slotVertCounts = new Int32Array(maxSlots);
        this.ownedTexture = ownedTexture;
        this.ownedMaterial = ownedMaterial;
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

        let hasLocalTangent = false;
        if (options.tangentWorld && options.tangentWorld.lengthSq() > 1e-10) {
            _localTangent.copy(options.tangentWorld).transformDirection(_invTargetWorld);
            hasLocalTangent = _localTangent.lengthSq() > 1e-10;
        }

        return this.stampLocalInternal(
            targetMesh,
            _localPoint,
            _localNormal,
            hasLocalTangent ? _localTangent : null,
            options,
        );
    }

    stampLocal(
        targetMesh: THREE.Mesh,
        localPoint: THREE.Vector3,
        localNormal: THREE.Vector3,
        options: StampDecalOptions = {},
    ): boolean {
        return this.stampLocalInternal(targetMesh, localPoint, localNormal, null, options);
    }

    private stampLocalInternal(
        targetMesh: THREE.Mesh,
        localPoint: THREE.Vector3,
        localNormal: THREE.Vector3,
        localTangent: THREE.Vector3 | null,
        options: StampDecalOptions,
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

        const baseSizeM = Math.max(0.05, options.sizeM ?? 0.30);
        const lengthM = Math.max(0.05, options.lengthM ?? baseSizeM);
        const widthM = Math.max(0.05, options.widthM ?? baseSizeM);
        const depthM = Math.max(0.02, options.depthM ?? Math.max(lengthM, widthM) * 0.75);
        const hx = lengthM * 0.5;
        const hy = widthM * 0.5;
        const hz = depthM * 0.5;
        const invLen = 1 / lengthM;
        const invWid = 1 / widthM;

        const nL = _localNormal.copy(localNormal);
        if (nL.lengthSq() < 1e-10) nL.set(0, 1, 0);
        else nL.normalize();

        let alignedToTangent = false;
        if (localTangent) {
            _uAxis.copy(localTangent).addScaledVector(nL, -localTangent.dot(nL));
            if (_uAxis.lengthSq() > 1e-8) {
                _uAxis.normalize();
                _vAxis.crossVectors(nL, _uAxis).normalize();
                alignedToTangent = true;
            }
        }
        if (!alignedToTangent) {
            if (Math.abs(nL.y) > 0.9) _refUp.set(1, 0, 0);
            else _refUp.set(0, 1, 0);
            _uAxis.crossVectors(_refUp, nL).normalize();
            _vAxis.crossVectors(nL, _uAxis).normalize();
        }
        if (options.rollRad) {
            _rollQuat.setFromAxisAngle(nL, options.rollRad);
            _uAxis.applyQuaternion(_rollQuat);
            _vAxis.applyQuaternion(_rollQuat);
        }

        const activeMat = (Array.isArray(this.material) ? this.material[0] : this.material) ?? null;
        const useAtlas = Boolean(activeMat?.userData?.[ATLAS_TAG_KEY]);
        const uvRect = useAtlas ? ATLAS_UV_RECTS[options.kind ?? "bullet"] : FULL_UV_RECT;
        const uMin = uvRect[0];
        const uSpan = uvRect[1] - uMin;
        const vMin = uvRect[2];
        const vSpan = uvRect[3] - vMin;

        const extX = hx * Math.abs(_uAxis.x) + hy * Math.abs(_vAxis.x) + hz * Math.abs(nL.x);
        const extY = hx * Math.abs(_uAxis.y) + hy * Math.abs(_vAxis.y) + hz * Math.abs(nL.y);
        const extZ = hx * Math.abs(_uAxis.z) + hy * Math.abs(_vAxis.z) + hz * Math.abs(nL.z);
        _obbAabb.min.set(localPoint.x - extX, localPoint.y - extY, localPoint.z - extZ);
        _obbAabb.max.set(localPoint.x + extX, localPoint.y + extY, localPoint.z + extZ);

        const bvh = ensureMeshBvh(geo);
        let stagedVerts = 0;

        bvh.shapecast({
            intersectsBounds: (box) => (box.intersectsBox(_obbAabb) ? INTERSECTED : NOT_INTERSECTED),
            intersectsTriangle: (tri) => {
                if (stagedVerts + 3 > this.maxVerts) return true;

                _e1.subVectors(tri.b, tri.a);
                _e2.subVectors(tri.c, tri.a);
                _triNrm.crossVectors(_e1, _e2);
                const lenSq = _triNrm.lengthSq();
                if (lenSq < 1e-16) return false;
                _triNrm.multiplyScalar(1 / Math.sqrt(lenSq));

                // Strict backface & grazing rejection so thin panels never bleed onto inner walls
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

                        const vIdx = stagedVerts;
                        const v3 = vIdx * 3;
                        const v2 = vIdx * 2;

                        _stagePos[v3] = _localHit.x + this.normalBiasM * _triNrm.x;
                        _stagePos[v3 + 1] = _localHit.y + this.normalBiasM * _triNrm.y;
                        _stagePos[v3 + 2] = _localHit.z + this.normalBiasM * _triNrm.z;

                        _stageNrm[v3] = _triNrm.x;
                        _stageNrm[v3 + 1] = _triNrm.y;
                        _stageNrm[v3 + 2] = _triNrm.z;

                        const uNorm = Math.max(0, Math.min(1, px * invLen + 0.5));
                        const vNorm = Math.max(0, Math.min(1, py * invWid + 0.5));
                        _stageUv[v2] = uMin + uNorm * uSpan;
                        _stageUv[v2 + 1] = vMin + vNorm * vSpan;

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
        this.positions.set(_stagePos.subarray(0, alignedVerts * 3), dst3);
        this.normals.set(_stageNrm.subarray(0, alignedVerts * 3), dst3);
        this.uvs.set(_stageUv.subarray(0, alignedVerts * 2), dst2);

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

/** Rejects `@react-three/uikit` HUD components, camera-attached viewmodels, instanced/skinned meshes, collider-only hulls, and existing decal meshes. */
export function isDecalSurfaceEligible(target: THREE.Object3D | null | undefined): boolean {
    if (!target) return false;
    if ((target as THREE.InstancedMesh).isInstancedMesh || (target as THREE.SkinnedMesh).isSkinnedMesh) {
        return false;
    }
    const mesh = target as THREE.Mesh;
    if (mesh.isMesh) {
        const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
        if (mat && mat.colorWrite === false) return false;
    }
    let cur: THREE.Object3D | null | undefined = target;
    while (cur) {
        if (
            !cur.visible ||
            (cur as THREE.Camera).isCamera ||
            cur instanceof DecalRingMesh ||
            cur.name === "KhrBody_ViewModel" ||
            cur.name === "Kolmo_Firearm_GripHolder" ||
            cur.name.startsWith("Kolmo_Decal") ||
            cur.userData?.colliderOnly === true ||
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
 * Stamps a decal onto eligible `THREE.Mesh` surfaces inside `root` whose world AABB intersects
 * the stamp radius around `worldPoint`. Returns the number of meshes stamped.
 */
export function stampDecalOnSubtree(
    root: THREE.Object3D,
    worldPoint: THREE.Vector3,
    worldNormal: THREE.Vector3,
    options: StampDecalOptions = {},
    ringOptions?: DecalRingOptions,
): number {
    const reachM = Math.max(options.sizeM ?? 0.30, options.lengthM ?? 0, options.widthM ?? 0, options.depthM ?? 0) * 0.85;
    _hitSphere.center.copy(worldPoint);
    _hitSphere.radius = Math.max(0.08, reachM);

    let stamped = 0;
    const visit = (node: THREE.Object3D): void => {
        if (!node.visible || node instanceof DecalRingMesh) return;
        const mesh = node as THREE.Mesh;
        if (mesh.isMesh && mesh.geometry && isDecalSurfaceEligible(mesh)) {
            if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
            if (mesh.geometry.boundingBox) {
                mesh.updateWorldMatrix(true, false);
                _meshBoxWorld.copy(mesh.geometry.boundingBox).applyMatrix4(mesh.matrixWorld);
                if (_meshBoxWorld.intersectsSphere(_hitSphere)) {
                    const ring = getOrAttachDecalRingMesh(mesh, ringOptions);
                    if (ring.stamp(mesh, worldPoint, worldNormal, options)) {
                        stamped++;
                    }
                }
            }
        }
        for (let i = 0; i < node.children.length; i++) {
            visit(node.children[i]!);
        }
    };
    visit(root);
    return stamped;
}

// WeakMap registry mapping live Rapier RigidBody / Collider instances to their rendered Three.js subtree
const _physicsVisualRoots = new WeakMap<object, THREE.Object3D>();
const _physicsImpactHandlers = new WeakMap<
    object,
    (worldPoint: THREE.Vector3, worldNormal: THREE.Vector3, impulseNs: number) => void
>();

export function registerPhysicsVisual(
    target: object | null | undefined,
    visualRoot: THREE.Object3D | null | undefined,
    onImpact?: (worldPoint: THREE.Vector3, worldNormal: THREE.Vector3, impulseNs: number) => void,
): () => void {
    if (!target || !visualRoot) return () => {};
    _physicsVisualRoots.set(target, visualRoot);
    if (onImpact) _physicsImpactHandlers.set(target, onImpact);
    return () => {
        if (_physicsVisualRoots.get(target) === visualRoot) {
            _physicsVisualRoots.delete(target);
        }
        if (onImpact && _physicsImpactHandlers.get(target) === onImpact) {
            _physicsImpactHandlers.delete(target);
        }
    };
}

export function lookupPhysicsVisual(
    collider: object | null | undefined,
    body?: object | null | undefined,
): THREE.Object3D | null {
    if (collider) {
        const byCol = _physicsVisualRoots.get(collider);
        if (byCol) return byCol;
    }
    if (body) {
        const byBody = _physicsVisualRoots.get(body);
        if (byBody) return byBody;
    }
    return null;
}

export function notifyPhysicsImpact(
    collider: object | null | undefined,
    body: object | null | undefined,
    worldPoint: THREE.Vector3,
    worldNormal: THREE.Vector3,
    impulseNs: number,
): void {
    const colFn = collider ? _physicsImpactHandlers.get(collider) : undefined;
    if (colFn) {
        colFn(worldPoint, worldNormal, impulseNs);
        return;
    }
    const bodyFn = body ? _physicsImpactHandlers.get(body) : undefined;
    if (bodyFn) {
        bodyFn(worldPoint, worldNormal, impulseNs);
    }
}

/**
 * Backward-compatible multi-mesh decal pool backed by per-part `DecalRingMesh` instances
 * (BVH projection, zero per-hit mesh allocations once attached).
 */
export class KolmoDecalPool {
    readonly maxDecals: number;
    private readonly rings = new Set<DecalRingMesh>();
    private readonly defaultTexture: THREE.DataTexture | null;
    private readonly defaultMaterial: THREE.MeshStandardMaterial;

    constructor(maxDecals = DEFAULT_DECAL_MAX_SLOTS, accentHex?: string) {
        this.maxDecals = Math.max(1, Math.floor(maxDecals));
        if (accentHex !== undefined) {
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
        } else {
            this.defaultTexture = null;
            this.defaultMaterial = getSharedDamageDecalMaterial();
        }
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
        if (this.defaultTexture) {
            this.defaultMaterial.dispose();
            this.defaultTexture.dispose();
        }
    }
}
