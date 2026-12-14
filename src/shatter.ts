import * as THREE from "three";
import { GLTFLoader, type GLTFParser } from "three/examples/jsm/loaders/GLTFLoader.js";
import {
    attachStandardGltfDecoders,
    ensureHeadlessFileReader,
    exportKhrGlb,
    loadKhrGlb,
    type KhrAssetBundle,
    type KhrExportNodeSpec,
} from "@khr3/core";
import { inspectAndNormalizeSiAsset } from "./gate.ts";
import { preserveNearestTextures } from "./textures.ts";
import { disposeObjectTree } from "./cad/dispose.ts";

export const MAX_GLASS_CRACKS = 8;
export const GLASS_GASKET_CLING_M = 0.038;
export const GLASS_SHARD_THICKNESS_M = 0.008;

export const ECCTRL_EXCLUDE_RAY_USERDATA = {
    ecctrl: {
        excludeRay: true,
        excludeVehicleRay: true,
    },
} as const;

export interface ShatterShard {
    readonly index: number;
    readonly localOffset: [number, number, number];
    readonly geometry: THREE.BufferGeometry;
    readonly hullVertices: Float32Array;
    readonly volumeApproxM3: number;
}

export interface ShatterOptions {
    /** Optional vertex-cluster cell size in SI metres before octant splitting (`default: 0` = preserve source). */
    readonly decimateCellM?: number;
}

/**
 * Spatial grid vertex-clustering decimator in SI metres for rapid debris simplification.
 */
export function decimateClusterMesh(geometry: THREE.BufferGeometry, cellSizeM: number): THREE.BufferGeometry {
    if (!(cellSizeM > 0)) return geometry.clone();
    const nonIdx = geometry.index ? geometry.toNonIndexed() : geometry;
    const pos = nonIdx.getAttribute("position");
    if (!pos || pos.count < 3) {
        if (nonIdx !== geometry) nonIdx.dispose();
        return geometry.clone();
    }

    const inv = 1 / cellSizeM;
    const cellAvg = new Map<string, { sx: number; sy: number; sz: number; n: number }>();
    const keys: string[] = new Array(pos.count);

    for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const y = pos.getY(i);
        const z = pos.getZ(i);
        const k = `${Math.floor(x * inv)},${Math.floor(y * inv)},${Math.floor(z * inv)}`;
        keys[i] = k;
        const acc = cellAvg.get(k);
        if (acc) {
            acc.sx += x;
            acc.sy += y;
            acc.sz += z;
            acc.n += 1;
        } else {
            cellAvg.set(k, { sx: x, sy: y, sz: z, n: 1 });
        }
    }

    const outVerts: number[] = [];
    const triCount = Math.floor(pos.count / 3);
    for (let t = 0; t < triCount; t++) {
        const k0 = keys[t * 3]!;
        const k1 = keys[t * 3 + 1]!;
        const k2 = keys[t * 3 + 2]!;
        if (k0 === k1 || k1 === k2 || k2 === k0) continue;
        const c0 = cellAvg.get(k0)!;
        const c1 = cellAvg.get(k1)!;
        const c2 = cellAvg.get(k2)!;
        outVerts.push(
            c0.sx / c0.n, c0.sy / c0.n, c0.sz / c0.n,
            c1.sx / c1.n, c1.sy / c1.n, c1.sz / c1.n,
            c2.sx / c2.n, c2.sy / c2.n, c2.sz / c2.n,
        );
    }

    if (nonIdx !== geometry) nonIdx.dispose();
    if (outVerts.length < 9) return geometry.clone();

    const out = new THREE.BufferGeometry();
    out.setAttribute("position", new THREE.Float32BufferAttribute(outVerts, 3));
    out.computeVertexNormals();
    out.computeBoundingBox();
    out.computeBoundingSphere();
    return out;
}

/**
 * Splits a `THREE.BufferGeometry` around its centroid into up to 8 self-centered convex octant shards
 * with closed inner fracture faces toward the split origin so Rapier `ConvexHullCollider` shards never collapse flat.
 */
export function shatterGeometryIntoOctants(
    geometry: THREE.BufferGeometry,
    options: ShatterOptions = {},
): ShatterShard[] {
    const working = options.decimateCellM && options.decimateCellM > 0
        ? decimateClusterMesh(geometry, options.decimateCellM)
        : (geometry.index ? geometry.toNonIndexed() : geometry.clone());

    working.computeBoundingBox();
    const box = working.boundingBox;
    const pos = working.getAttribute("position");
    if (!box || box.isEmpty() || !pos || pos.count < 3) {
        working.dispose();
        return [];
    }

    const center = box.getCenter(new THREE.Vector3());
    const buckets: number[][] = Array.from({ length: 8 }, () => []);
    const triCount = Math.floor(pos.count / 3);

    for (let t = 0; t < triCount; t++) {
        const x0 = pos.getX(t * 3), y0 = pos.getY(t * 3), z0 = pos.getZ(t * 3);
        const x1 = pos.getX(t * 3 + 1), y1 = pos.getY(t * 3 + 1), z1 = pos.getZ(t * 3 + 1);
        const x2 = pos.getX(t * 3 + 2), y2 = pos.getY(t * 3 + 2), z2 = pos.getZ(t * 3 + 2);
        const cx = (x0 + x1 + x2) / 3;
        const cy = (y0 + y1 + y2) / 3;
        const cz = (z0 + z1 + z2) / 3;
        const oct = (cx >= center.x ? 1 : 0) | (cy >= center.y ? 2 : 0) | (cz >= center.z ? 4 : 0);
        const b = buckets[oct]!;
        b.push(x0, y0, z0, x1, y1, z1, x2, y2, z2);
        // Add inner fracture fan triangle to the split core so every shard forms a 3D volumetric wedge
        b.push(x0, y0, z0, center.x, center.y, center.z, x1, y1, z1);
        b.push(x1, y1, z1, center.x, center.y, center.z, x2, y2, z2);
    }

    working.dispose();
    const shards: ShatterShard[] = [];

    for (let oct = 0; oct < 8; oct++) {
        const verts = buckets[oct]!;
        if (verts.length < 12) continue;

        const shardGeo = new THREE.BufferGeometry();
        shardGeo.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
        shardGeo.computeBoundingBox();
        const sb = shardGeo.boundingBox!;
        const sc = sb.getCenter(new THREE.Vector3());
        const ss = sb.getSize(new THREE.Vector3());
        const vol = Math.max(1e-4, ss.x * ss.y * ss.z * 0.42);

        shardGeo.translate(-sc.x, -sc.y, -sc.z);
        shardGeo.computeVertexNormals();
        shardGeo.computeBoundingBox();
        shardGeo.computeBoundingSphere();

        const shifted = shardGeo.getAttribute("position");
        const uniqueHull: number[] = [];
        const seen = new Set<string>();
        for (let i = 0; i < shifted.count; i++) {
            const hx = shifted.getX(i);
            const hy = shifted.getY(i);
            const hz = shifted.getZ(i);
            const key = `${Math.round(hx * 2000)},${Math.round(hy * 2000)},${Math.round(hz * 2000)}`;
            if (!seen.has(key)) {
                seen.add(key);
                uniqueHull.push(hx, hy, hz);
            }
        }
        if (uniqueHull.length < 12) {
            shardGeo.dispose();
            continue;
        }

        shards.push({
            index: oct,
            localOffset: [sc.x, sc.y, sc.z],
            geometry: shardGeo,
            hullVertices: new Float32Array(uniqueHull),
            volumeApproxM3: vol,
        });
    }

    return shards;
}

// ---------------------------------------------------------------------------
// Phase 4: 2-Stage Laminated Glass Analytic Crack SDF + Exact Voronoi Fracture
// ---------------------------------------------------------------------------

export interface LaminatedGlassUniforms {
    /** `vec4(u, v, radiusM, seedIntensity)` in meter tangent UV2 (`w == 0` = inactive). */
    readonly uCracks: { value: THREE.Vector4[] };
    readonly uCrackCount: { value: number };
}

/** Creates reusable uniform state for `MAX_GLASS_CRACKS = 8` analytic cobweb cracks (zero per-hit textures). */
export function createLaminatedGlassUniforms(): LaminatedGlassUniforms {
    const cracks: THREE.Vector4[] = [];
    for (let i = 0; i < MAX_GLASS_CRACKS; i++) {
        cracks.push(new THREE.Vector4(0, 0, 0, 0));
    }
    return {
        uCracks: { value: cracks },
        uCrackCount: { value: 0 },
    };
}

/** Stamps a new polar-spoke + logarithmic cobweb crack into the `uCracks[8]` ring buffer (zero allocations). */
export function stampLaminatedGlassCrack(
    uniforms: LaminatedGlassUniforms,
    uv2X: number,
    uv2Y: number,
    radiusM = 0.28,
    seedIntensity = 1.0,
): number {
    const idx = uniforms.uCrackCount.value % MAX_GLASS_CRACKS;
    uniforms.uCracks.value[idx]!.set(uv2X, uv2Y, Math.max(0.04, radiusM), Math.max(0.1, seedIntensity));
    uniforms.uCrackCount.value = uniforms.uCrackCount.value + 1;
    return idx;
}

/**
 * Generates planar meter-scale tangent `uv2` coordinates on `geometry` if not already present,
 * projecting onto the two largest bounding-box axes in SI meters.
 */
export function ensureMeterTangentUv2(geometry: THREE.BufferGeometry): THREE.BufferAttribute {
    const existing = geometry.getAttribute("uv2") as THREE.BufferAttribute | undefined;
    if (existing) return existing;

    const pos = geometry.getAttribute("position");
    geometry.computeBoundingBox();
    const box = geometry.boundingBox ?? new THREE.Box3();
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());

    // Pick the two widest axes for meter tangent projection
    let axU: 0 | 1 | 2 = 0;
    let axV: 0 | 1 | 2 = 1;
    if (size.x <= size.y && size.x <= size.z) {
        axU = 2;
        axV = 1;
    } else if (size.y <= size.x && size.y <= size.z) {
        axU = 0;
        axV = 2;
    }

    const count = pos ? pos.count : 0;
    const uv2Arr = new Float32Array(count * 2);
    if (pos) {
        const cArr = [center.x, center.y, center.z];
        for (let i = 0; i < count; i++) {
            const p = [pos.getX(i), pos.getY(i), pos.getZ(i)];
            uv2Arr[i * 2] = p[axU]! - cArr[axU]!;
            uv2Arr[i * 2 + 1] = p[axV]! - cArr[axV]!;
        }
    }
    const attr = new THREE.BufferAttribute(uv2Arr, 2);
    geometry.setAttribute("uv2", attr);
    return attr;
}

/**
 * Stage 1 laminated glass shader helper: patches `material.onBeforeCompile` with an analytic
 * `uCracks[8]` polar-spoke + logarithmic cobweb crack SDF in meter tangent `uv2` (zero per-hit texture allocations).
 */
export function applyLaminatedGlassShader<T extends THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial>(
    material: T,
    uniforms: LaminatedGlassUniforms = createLaminatedGlassUniforms(),
): LaminatedGlassUniforms {
    material.transparent = true;
    material.customProgramCacheKey = () => "kolmo_laminated_glass_v1";
    const prevOnBeforeCompile = material.onBeforeCompile;

    material.onBeforeCompile = (shader, renderer) => {
        if (prevOnBeforeCompile) prevOnBeforeCompile(shader, renderer);
        shader.uniforms.uCracks = uniforms.uCracks;
        shader.uniforms.uCrackCount = uniforms.uCrackCount;

        shader.vertexShader = shader.vertexShader
            .replace(
                "#include <common>",
                `#include <common>
attribute vec2 uv2;
varying vec2 vKolmoGlassUv2;`,
            )
            .replace(
                "#include <begin_vertex>",
                `#include <begin_vertex>
vKolmoGlassUv2 = uv2;`,
            );

        shader.fragmentShader = shader.fragmentShader
            .replace(
                "#include <common>",
                `#include <common>
uniform vec4 uCracks[${MAX_GLASS_CRACKS}];
uniform int uCrackCount;
varying vec2 vKolmoGlassUv2;

float kolmoGlassCrackSdf(vec2 p) {
    float mask = 0.0;
    for (int i = 0; i < ${MAX_GLASS_CRACKS}; i++) {
        vec4 c = uCracks[i];
        if (c.w <= 0.001) continue;
        vec2 d = p - c.xy;
        float r = length(d);
        float maxR = max(0.04, c.z);
        if (r > maxR) continue;
        float atten = smoothstep(maxR, 0.0, r);
        float ang = atan(d.y, d.x);
        float spokes = abs(sin(ang * 11.0 + c.w * 4.7 + sin(r * 24.0) * 0.35));
        float spokeLine = 1.0 - smoothstep(0.0, 0.075 / max(0.03, r * 4.0 + 0.25), spokes);
        float logRing = abs(fract(log(max(r, 0.004)) * 3.8 + c.w * 1.9) - 0.5);
        float ringLine = 1.0 - smoothstep(0.0, 0.065, logRing);
        float coreCrush = smoothstep(0.032, 0.0, r);
        float crack = max(coreCrush, max(spokeLine, ringLine * 0.85)) * atten;
        mask = max(mask, clamp(crack * c.w, 0.0, 1.0));
    }
    return mask;
}`,
            )
            .replace(
                "#include <color_fragment>",
                `#include <color_fragment>
float kolmoCrack = kolmoGlassCrackSdf(vKolmoGlassUv2);
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.88, 0.95, 1.0), kolmoCrack * 0.82);
diffuseColor.a = clamp(diffuseColor.a + kolmoCrack * 0.58, 0.0, 1.0);`,
            )
            .replace(
                "#include <roughnessmap_fragment>",
                `#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.92, kolmoGlassCrackSdf(vKolmoGlassUv2));`,
            );
    };

    material.needsUpdate = true;
    return uniforms;
}

export type Point2D = readonly [number, number];

export interface GlassVoronoiCell {
    readonly index: number;
    readonly seed: Point2D;
    readonly polygon: readonly Point2D[];
    readonly areaM2: number;
    readonly centroid: Point2D;
    readonly isGasketCling: boolean;
}

export interface GlassVoronoiShard extends ShatterShard {
    readonly cellIndex: number;
    readonly areaM2: number;
    readonly isGasketCling: boolean;
    readonly userData: {
        readonly ecctrl: {
            readonly excludeRay: true;
            readonly excludeVehicleRay: true;
        };
    };
}

export interface FractureGlassPaneOptions {
    /** Convex 2D polygon `Omega` in meter tangent space. Defaults to `[-widthM/2..+widthM/2] x [-heightM/2..+heightM/2]`. */
    readonly domainPolygon?: readonly Point2D[];
    readonly widthM?: number;
    readonly heightM?: number;
    /** Optional explicit Voronoi seed points inside `Omega`. */
    readonly seeds?: readonly Point2D[];
    /** Impact point in meter tangent space used when auto-generating radial Voronoi seeds. */
    readonly impactPoint?: Point2D;
    readonly seedCount?: number;
    readonly rngSeed?: number;
    /** Gasket perimeter cling width in SI meters (`default: 0.038 m`). */
    readonly gasketWidthM?: number;
    /** Extruded shard thickness in SI meters (`default: 0.008 m`). */
    readonly thicknessM?: number;
}

export interface FractureGlassPaneResult {
    readonly domainPolygon: readonly Point2D[];
    readonly domainAreaM2: number;
    readonly totalCellAreaM2: number;
    readonly cells: readonly GlassVoronoiCell[];
    readonly gasketTeeth: readonly GlassVoronoiCell[];
    readonly shards: readonly GlassVoronoiShard[];
}

export function polygonArea2D(poly: readonly Point2D[]): number {
    if (poly.length < 3) return 0;
    let sum = 0;
    for (let i = 0; i < poly.length; i++) {
        const a = poly[i]!;
        const b = poly[(i + 1) % poly.length]!;
        sum += a[0] * b[1] - b[0] * a[1];
    }
    return Math.abs(sum) * 0.5;
}

function polygonCentroid2D(poly: readonly Point2D[]): Point2D {
    const n = poly.length;
    if (n === 0) return [0, 0];
    let signedArea = 0;
    let cx = 0;
    let cy = 0;
    for (let i = 0; i < n; i++) {
        const a = poly[i]!;
        const b = poly[(i + 1) % n]!;
        const cross = a[0] * b[1] - b[0] * a[1];
        signedArea += cross;
        cx += (a[0] + b[0]) * cross;
        cy += (a[1] + b[1]) * cross;
    }
    if (Math.abs(signedArea) < 1e-12) {
        let sx = 0;
        let sy = 0;
        for (const p of poly) {
            sx += p[0];
            sy += p[1];
        }
        return [sx / n, sy / n];
    }
    const inv = 1 / (3 * signedArea);
    return [cx * inv, cy * inv];
}

/** Clips convex polygon `poly` against half-plane `(P - point) . normal >= 0`. */
function clipPolygonHalfPlane2D(
    poly: readonly Point2D[],
    px: number,
    py: number,
    nx: number,
    ny: number,
): Point2D[] {
    if (poly.length < 3) return [];
    const out: Point2D[] = [];
    let prev = poly[poly.length - 1]!;
    let prevDist = (prev[0] - px) * nx + (prev[1] - py) * ny;

    for (let i = 0; i < poly.length; i++) {
        const cur = poly[i]!;
        const curDist = (cur[0] - px) * nx + (cur[1] - py) * ny;
        const curIn = curDist >= -1e-11;
        const prevIn = prevDist >= -1e-11;

        if (curIn !== prevIn) {
            const denom = prevDist - curDist;
            const t = Math.abs(denom) > 1e-14 ? prevDist / denom : 0.5;
            out.push([
                prev[0] + t * (cur[0] - prev[0]),
                prev[1] + t * (cur[1] - prev[1]),
            ]);
        }
        if (curIn) {
            out.push(cur);
        }

        prev = cur;
        prevDist = curDist;
    }
    return out;
}

function minDistanceToPolygonBoundary(pt: Point2D, domain: readonly Point2D[]): number {
    let minD = Infinity;
    for (let i = 0; i < domain.length; i++) {
        const a = domain[i]!;
        const b = domain[(i + 1) % domain.length]!;
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const lenSq = dx * dx + dy * dy;
        let t = 0;
        if (lenSq > 1e-14) {
            t = Math.max(0, Math.min(1, ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / lenSq));
        }
        const px = a[0] + t * dx;
        const py = a[1] + t * dy;
        const d = Math.hypot(pt[0] - px, pt[1] - py);
        if (d < minD) minD = d;
    }
    return minD;
}

function extrudeConvexPolygonShard(
    poly: readonly Point2D[],
    centroid: Point2D,
    thicknessM: number,
    outGeo?: THREE.BufferGeometry,
): { geometry: THREE.BufferGeometry; hullVertices: Float32Array; volumeApproxM3: number } {
    const halfZ = thicknessM * 0.5;
    const n = poly.length;
    const frontTris = n - 2;
    const totalTris = frontTris * 2 + n * 2;
    const positions = new Float32Array(totalTris * 9);
    let ptr = 0;

    const pushTri = (
        x0: number, y0: number, z0: number,
        x1: number, y1: number, z1: number,
        x2: number, y2: number, z2: number,
    ): void => {
        positions[ptr++] = x0; positions[ptr++] = y0; positions[ptr++] = z0;
        positions[ptr++] = x1; positions[ptr++] = y1; positions[ptr++] = z1;
        positions[ptr++] = x2; positions[ptr++] = y2; positions[ptr++] = z2;
    };

    const cx = centroid[0];
    const cy = centroid[1];

    // Front (+Z) & Back (-Z) caps
    const p0x = poly[0]![0] - cx;
    const p0y = poly[0]![1] - cy;
    for (let i = 1; i < n - 1; i++) {
        const ax = poly[i]![0] - cx;
        const ay = poly[i]![1] - cy;
        const bx = poly[i + 1]![0] - cx;
        const by = poly[i + 1]![1] - cy;
        pushTri(p0x, p0y, halfZ, ax, ay, halfZ, bx, by, halfZ);
        pushTri(p0x, p0y, -halfZ, bx, by, -halfZ, ax, ay, -halfZ);
    }

    // Perimeter side walls
    for (let i = 0; i < n; i++) {
        const a = poly[i]!;
        const b = poly[(i + 1) % n]!;
        const ax = a[0] - cx;
        const ay = a[1] - cy;
        const bx = b[0] - cx;
        const by = b[1] - cy;
        pushTri(ax, ay, -halfZ, bx, by, -halfZ, bx, by, halfZ);
        pushTri(ax, ay, -halfZ, bx, by, halfZ, ax, ay, halfZ);
    }

    const geo = outGeo ?? new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geo.computeVertexNormals();
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    geo.userData = {
        ecctrl: {
            excludeRay: true,
            excludeVehicleRay: true,
        },
    };

    const hullVertices = new Float32Array(n * 2 * 3);
    for (let i = 0; i < n; i++) {
        const px = poly[i]![0] - cx;
        const py = poly[i]![1] - cy;
        hullVertices[i * 3] = px;
        hullVertices[i * 3 + 1] = py;
        hullVertices[i * 3 + 2] = halfZ;
        hullVertices[(n + i) * 3] = px;
        hullVertices[(n + i) * 3 + 1] = py;
        hullVertices[(n + i) * 3 + 2] = -halfZ;
    }

    const area = polygonArea2D(poly);
    return {
        geometry: geo,
        hullVertices,
        volumeApproxM3: Math.max(1e-7, area * thicknessM),
    };
}

/**
 * Stage 2 exact half-plane perpendicular-bisector Voronoi pane fracture (`sum Area(C_i) == Area(Omega)`),
 * retaining `0.038 m` perimeter gasket cling teeth and generating extruded `0.008 m` shard geometries
 * tagged with `userData: { ecctrl: { excludeRay: true, excludeVehicleRay: true } }`.
 */
export function fractureGlassPaneVoronoi(options: FractureGlassPaneOptions = {}): FractureGlassPaneResult {
    const widthM = Math.max(0.1, options.widthM ?? 1.2);
    const heightM = Math.max(0.1, options.heightM ?? 0.65);
    const gasketWidthM = options.gasketWidthM ?? GLASS_GASKET_CLING_M;
    const thicknessM = options.thicknessM ?? GLASS_SHARD_THICKNESS_M;

    const domainPolygon: readonly Point2D[] = options.domainPolygon ?? [
        [-widthM * 0.5, -heightM * 0.5],
        [widthM * 0.5, -heightM * 0.5],
        [widthM * 0.5, heightM * 0.5],
        [-widthM * 0.5, heightM * 0.5],
    ];
    const domainAreaM2 = polygonArea2D(domainPolygon);

    let seeds: Point2D[];
    if (options.seeds && options.seeds.length > 0) {
        seeds = [...options.seeds];
    } else {
        let s = ((options.rngSeed ?? 0x51a77e2) >>> 0) || 1;
        const nextRand = (): number => {
            s ^= s << 13;
            s ^= s >>> 17;
            s ^= s << 5;
            return (s >>> 0) / 4294967296;
        };
        const impact = options.impactPoint ?? [0, 0];
        const count = Math.max(4, options.seedCount ?? 18);
        seeds = [impact];
        const maxR = Math.hypot(widthM, heightM) * 0.48;
        for (let i = 1; i < count; i++) {
            const ringFrac = i / count;
            const r = (0.06 + ringFrac * ringFrac * maxR) * (0.85 + nextRand() * 0.3);
            const theta = (i * 2.399963229728653) + (nextRand() - 0.5) * 0.35;
            const sx = Math.max(-widthM * 0.49, Math.min(widthM * 0.49, impact[0] + Math.cos(theta) * r));
            const sy = Math.max(-heightM * 0.49, Math.min(heightM * 0.49, impact[1] + Math.sin(theta) * r));
            seeds.push([sx, sy]);
        }
    }

    const cells: GlassVoronoiCell[] = [];
    const gasketTeeth: GlassVoronoiCell[] = [];
    const shards: GlassVoronoiShard[] = [];
    let totalCellAreaM2 = 0;

    for (let i = 0; i < seeds.length; i++) {
        const si = seeds[i]!;
        let poly: Point2D[] = [...domainPolygon];

        for (let j = 0; j < seeds.length; j++) {
            if (i === j) continue;
            const sj = seeds[j]!;
            const nx = si[0] - sj[0];
            const ny = si[1] - sj[1];
            if (nx * nx + ny * ny < 1e-12) continue;
            const mx = 0.5 * (si[0] + sj[0]);
            const my = 0.5 * (si[1] + sj[1]);
            poly = clipPolygonHalfPlane2D(poly, mx, my, nx, ny);
            if (poly.length < 3) break;
        }

        const areaM2 = polygonArea2D(poly);
        if (poly.length < 3 || areaM2 <= 1e-10) continue;

        totalCellAreaM2 += areaM2;
        const centroid = polygonCentroid2D(poly);
        const touchesBoundary = poly.some((p) => minDistanceToPolygonBoundary(p, domainPolygon) <= 1e-5);
        const isGasketCling = touchesBoundary || minDistanceToPolygonBoundary(centroid, domainPolygon) <= gasketWidthM;
        const cell: GlassVoronoiCell = {
            index: cells.length,
            seed: si,
            polygon: poly,
            areaM2,
            centroid,
            isGasketCling,
        };
        cells.push(cell);
        if (isGasketCling) {
            gasketTeeth.push(cell);
            continue;
        }

        const extruded = extrudeConvexPolygonShard(poly, centroid, thicknessM);
        shards.push({
            index: shards.length,
            cellIndex: cell.index,
            localOffset: [centroid[0], centroid[1], 0],
            geometry: extruded.geometry,
            hullVertices: extruded.hullVertices,
            volumeApproxM3: extruded.volumeApproxM3,
            areaM2,
            isGasketCling: false,
            userData: {
                ecctrl: {
                    excludeRay: true,
                    excludeVehicleRay: true,
                },
            },
        });
    }

    return {
        domainPolygon,
        domainAreaM2,
        totalCellAreaM2,
        cells,
        gasketTeeth,
        shards,
    };
}

/**
 * Fixed-capacity pool of pre-allocated `0.008 m` extruded shard meshes tagged with
 * `userData: { ecctrl: { excludeRay: true, excludeVehicleRay: true } }` (zero per-shatter mesh allocations).
 */
export class GlassShardPool {
    readonly maxShards: number;
    readonly meshes: readonly THREE.Mesh[];
    private readonly ownedMaterial: THREE.Material | null;
    private cursor = 0;

    constructor(maxShards = 48, material?: THREE.Material) {
        this.maxShards = Math.max(1, Math.floor(maxShards));
        const sharedMat = material ?? new THREE.MeshPhysicalMaterial({
            color: 0xdbeafe,
            roughness: 0.12,
            metalness: 0.05,
            transmission: 0.55,
            transparent: true,
            opacity: 0.78,
        });
        this.ownedMaterial = material ? null : sharedMat;
        const list: THREE.Mesh[] = [];
        for (let i = 0; i < this.maxShards; i++) {
            const geo = new THREE.BufferGeometry();
            geo.userData = { ecctrl: { excludeRay: true, excludeVehicleRay: true } };
            const mesh = new THREE.Mesh(geo, sharedMat);
            mesh.name = `Kolmo_GlassShard_${i}`;
            mesh.visible = false;
            mesh.raycast = () => null;
            mesh.userData = { ecctrl: { excludeRay: true, excludeVehicleRay: true } };
            list.push(mesh);
        }
        this.meshes = list;
    }

    acquire(shard: GlassVoronoiShard): THREE.Mesh {
        const mesh = this.meshes[this.cursor]!;
        this.cursor = (this.cursor + 1) % this.maxShards;
        mesh.geometry.dispose();
        mesh.geometry = shard.geometry;
        mesh.geometry.userData = { ecctrl: { excludeRay: true, excludeVehicleRay: true } };
        mesh.userData = { ecctrl: { excludeRay: true, excludeVehicleRay: true } };
        mesh.position.set(shard.localOffset[0], shard.localOffset[1], shard.localOffset[2]);
        mesh.visible = true;
        return mesh;
    }

    dispose(): void {
        for (const mesh of this.meshes) {
            mesh.parent?.remove(mesh);
            mesh.geometry.dispose();
        }
        this.ownedMaterial?.dispose();
    }
}

export interface SplitGlbSheetOptions {
    /** Normalize each extracted island/piece so its longest span fits `[minSpanM, maxSpanM]` (`default: [0.15, 6.0]`). */
    readonly minSpanM?: number;
    readonly maxSpanM?: number;
    /** Approximate material density in `kg/m^3` used for dynamic KHR rigid-body inertia (`default: 420`). */
    readonly densityKgPerM3?: number;
}

export interface SplitGlbItem {
    readonly name: string;
    readonly glb: ArrayBuffer;
    readonly bundle: KhrAssetBundle;
    readonly sizeM: [number, number, number];
}

function createSheetGltfLoader(): GLTFLoader {
    const loader = new GLTFLoader();
    attachStandardGltfDecoders(loader);
    const headless = typeof document === "undefined" && (typeof createImageBitmap === "undefined" || typeof self === "undefined");
    if (headless) {
        loader.register((parser: GLTFParser) => ({
            name: "kolmo_sheet_headless_tex",
            loadTexture(textureIndex: number): Promise<THREE.Texture> {
                const tex = new THREE.Texture();
                tex.flipY = false;
                parser.associations.set(tex, { textures: textureIndex } as never);
                return Promise.resolve(tex);
            },
        }));
    }
    return loader;
}

function splitDisconnectedMeshIslands(mesh: THREE.Mesh): THREE.Mesh[] {
    const nonIdx = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry;
    const pos = nonIdx.getAttribute("position");
    const nrm = nonIdx.getAttribute("normal");
    const uv = nonIdx.getAttribute("uv");
    const col = nonIdx.getAttribute("color");
    const triCount = pos ? Math.floor(pos.count / 3) : 0;
    if (triCount <= 1) {
        if (nonIdx !== mesh.geometry) nonIdx.dispose();
        return [mesh.clone()];
    }

    const parent = new Int32Array(triCount);
    for (let i = 0; i < triCount; i++) parent[i] = i;
    const find = (x: number): number => {
        let r = x;
        while (parent[r] !== r) r = parent[r]!;
        let c = x;
        while (c !== r) {
            const nxt = parent[c]!;
            parent[c] = r;
            c = nxt;
        }
        return r;
    };
    const union = (a: number, b: number): void => {
        const ra = find(a);
        const rb = find(b);
        if (ra !== rb) parent[rb] = ra;
    };

    const vertOwner = new Map<string, number>();
    for (let t = 0; t < triCount; t++) {
        for (let k = 0; k < 3; k++) {
            const vi = t * 3 + k;
            const key = `${Math.round(pos.getX(vi) * 2000)},${Math.round(pos.getY(vi) * 2000)},${Math.round(pos.getZ(vi) * 2000)}`;
            const prev = vertOwner.get(key);
            if (prev !== undefined) union(t, prev);
            else vertOwner.set(key, t);
        }
    }

    const groups = new Map<number, number[]>();
    for (let t = 0; t < triCount; t++) {
        const root = find(t);
        let arr = groups.get(root);
        if (!arr) {
            arr = [];
            groups.set(root, arr);
        }
        arr.push(t);
    }

    if (groups.size <= 1) {
        if (nonIdx !== mesh.geometry) nonIdx.dispose();
        return [mesh.clone()];
    }

    const baseMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    const islands: THREE.Mesh[] = [];
    let idx = 0;
    for (const tris of groups.values()) {
        const vc = tris.length * 3;
        const pArr = new Float32Array(vc * 3);
        const nArr = nrm ? new Float32Array(vc * 3) : null;
        const uArr = uv ? new Float32Array(vc * 2) : null;
        const cArr = col ? new Float32Array(vc * 3) : null;
        for (let i = 0; i < tris.length; i++) {
            const st = tris[i]!;
            for (let k = 0; k < 3; k++) {
                const sv = st * 3 + k;
                const dv = i * 3 + k;
                pArr[dv * 3] = pos.getX(sv);
                pArr[dv * 3 + 1] = pos.getY(sv);
                pArr[dv * 3 + 2] = pos.getZ(sv);
                if (nArr && nrm) {
                    nArr[dv * 3] = nrm.getX(sv);
                    nArr[dv * 3 + 1] = nrm.getY(sv);
                    nArr[dv * 3 + 2] = nrm.getZ(sv);
                }
                if (uArr && uv) {
                    uArr[dv * 2] = uv.getX(sv);
                    uArr[dv * 2 + 1] = uv.getY(sv);
                }
                if (cArr && col) {
                    cArr[dv * 3] = col.getX(sv);
                    cArr[dv * 3 + 1] = col.getY(sv);
                    cArr[dv * 3 + 2] = col.getZ(sv);
                }
            }
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.BufferAttribute(pArr, 3));
        if (nArr) g.setAttribute("normal", new THREE.BufferAttribute(nArr, 3));
        else g.computeVertexNormals();
        if (uArr) g.setAttribute("uv", new THREE.BufferAttribute(uArr, 2));
        if (cArr) g.setAttribute("color", new THREE.BufferAttribute(cArr, 3));
        const m = new THREE.Mesh(g, baseMat ? baseMat.clone() : new THREE.MeshStandardMaterial({ color: "#94a3b8", flatShading: true }));
        m.name = `${mesh.name || "junk"}_${idx}`;
        m.applyMatrix4(mesh.matrixWorld);
        idx += 1;
        islands.push(m);
    }

    if (nonIdx !== mesh.geometry) nonIdx.dispose();
    return islands;
}

/**
 * Splits a multi-mesh or disconnected-island GLB sheet into independent `[1, 1, 1]` SI KHR dynamic rigid-body bundles.
 */
export async function splitGlbSheetToBundles(glbBytes: ArrayBuffer | Uint8Array, options: SplitGlbSheetOptions = {}): Promise<SplitGlbItem[]> {
    ensureHeadlessFileReader();
    const ab = glbBytes instanceof Uint8Array
        ? (glbBytes.buffer.slice(glbBytes.byteOffset, glbBytes.byteOffset + glbBytes.byteLength) as ArrayBuffer)
        : glbBytes;
    const minSpanM = options.minSpanM ?? 0.12;
    const maxSpanM = options.maxSpanM ?? 6.0;
    const density = Math.max(50, options.densityKgPerM3 ?? 420);

    const gltf = await createSheetGltfLoader().parseAsync(ab, "");
    const tempRoots: THREE.Object3D[] = [];
    try {
        preserveNearestTextures(gltf.scene, false);
        gltf.scene.updateMatrixWorld(true);

        const candidates: THREE.Object3D[] = [];
        const topWithGeo = gltf.scene.children.filter((child) => {
            let hasMesh = false;
            child.traverse((n) => {
                if ((n as THREE.Mesh).isMesh) hasMesh = true;
            });
            return hasMesh;
        });

        if (topWithGeo.length > 1) {
            for (const child of topWithGeo) {
                const wrapper = new THREE.Group();
                wrapper.name = child.name || `item_${candidates.length}`;
                const cloned = child.clone(true);
                cloned.applyMatrix4(gltf.scene.matrixWorld);
                wrapper.add(cloned);
                candidates.push(wrapper);
            }
        } else {
            const meshes: THREE.Mesh[] = [];
            gltf.scene.traverse((n) => {
                if ((n as THREE.Mesh).isMesh) meshes.push(n as THREE.Mesh);
            });
            if (meshes.length > 1) {
                for (const m of meshes) {
                    const wrapper = new THREE.Group();
                    wrapper.name = m.name || `item_${candidates.length}`;
                    const cm = m.clone();
                    cm.geometry = m.geometry.clone();
                    cm.position.set(0, 0, 0);
                    cm.quaternion.set(0, 0, 0, 1);
                    cm.scale.set(1, 1, 1);
                    cm.geometry.applyMatrix4(m.matrixWorld);
                    wrapper.add(cm);
                    candidates.push(wrapper);
                }
            } else if (meshes.length === 1) {
                const islands = splitDisconnectedMeshIslands(meshes[0]!);
                for (const isl of islands) {
                    const wrapper = new THREE.Group();
                    wrapper.name = isl.name;
                    wrapper.add(isl);
                    candidates.push(wrapper);
                }
            }
        }

        const results: SplitGlbItem[] = [];
        for (let i = 0; i < candidates.length; i++) {
            const cand = candidates[i]!;
            const root = new THREE.Group();
            tempRoots.push(root);
            const safeName = (cand.name || `Junk_${i}`).replace(/[^a-zA-Z0-9_.-]/g, "_");
            root.name = `${safeName}_Root`;

            const bodyGroup = new THREE.Group();
            bodyGroup.name = `${safeName}_Body`;
            while (cand.children.length > 0) {
                bodyGroup.add(cand.children[0]!);
            }
            root.add(bodyGroup);

            const gate = inspectAndNormalizeSiAsset(root, { min: minSpanM, max: maxSpanM }, {
                bake: true,
                groundAndCenter: true,
                flattenHierarchy: true,
            });
            if (!(Math.max(...gate.sizeM) > 0)) continue;

            let primaryMeshName: string | null = null;
            let idx = 0;
            bodyGroup.traverse((n) => {
                if ((n as THREE.Mesh).isMesh) {
                    n.name = `${safeName}_Mesh_${idx}`;
                    if (!primaryMeshName) primaryMeshName = n.name;
                    idx += 1;
                }
            });

            const sx = Math.max(0.05, gate.sizeM[0]);
            const sy = Math.max(0.05, gate.sizeM[1]);
            const sz = Math.max(0.05, gate.sizeM[2]);
            const massKg = Math.max(0.5, Math.round(sx * sy * sz * 0.45 * density * 100) / 100);

            const specs: KhrExportNodeSpec[] = [
                {
                    nodeName: bodyGroup.name,
                    motion: {
                        mass: massKg,
                    },
                    ...(primaryMeshName
                        ? {
                              collider: {
                                  meshNodeName: primaryMeshName,
                                  convexHull: true,
                                  friction: 0.65,
                                  restitution: 0.14,
                              },
                          }
                        : {
                              collider: {
                                  shape: { type: "box", size: [sx, sy, sz] },
                                  friction: 0.65,
                                  restitution: 0.14,
                              },
                          }),
                },
            ];

            const glb = await exportKhrGlb(root, specs);
            const bundle = await loadKhrGlb(glb);
            results.push({
                name: safeName,
                glb,
                bundle,
                sizeM: gate.sizeM,
            });
        }

        return results;
    } finally {
        for (const root of tempRoots) {
            disposeObjectTree(root, { disposeTextures: true });
        }
        disposeObjectTree(gltf.scene, { disposeTextures: true });
    }
}
