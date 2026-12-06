import * as THREE from "three";
import { GLTFLoader, type GLTFParser } from "three/examples/jsm/loaders/GLTFLoader.js";
import {
    attachStandardGltfDecoders,
    computeShapeInertia,
    ensureHeadlessFileReader,
    exportKhrGlb,
    inspectAndNormalizeSiAsset,
    loadKhrGlb,
    type KhrAssetBundle,
    type KhrExportNodeSpec,
} from "@khr3/core";
import { preserveNearestTextures } from "./textures.js";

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
 * Splits a multi-prop "junk sheet" `.glb` (top-level subtrees OR disconnected triangle islands inside a fused mesh)
 * into individual `[1, 1, 1]` SI-grounded KHR physics `.glb` bundles (`convexHull` collider + mass/inertia).
 */
export async function splitGlbSheetToBundles(
    input: ArrayBuffer | Uint8Array,
    options: SplitGlbSheetOptions = {},
): Promise<SplitGlbItem[]> {
    ensureHeadlessFileReader();
    const ab: ArrayBuffer = input instanceof Uint8Array
        ? (input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength) as ArrayBuffer)
        : input;

    const minSpanM = options.minSpanM ?? 0.12;
    const maxSpanM = options.maxSpanM ?? 6.0;
    const density = Math.max(50, options.densityKgPerM3 ?? 420);

    const gltf = await createSheetGltfLoader().parseAsync(ab, "");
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
            autoScale: true,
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
        const inertiaDiagonal = computeShapeInertia({ type: "box", size: [sx, sy, sz] }, massKg);
        const com: [number, number, number] = [0, Math.round(sy * 0.45 * 1000) / 1000, 0];

        const specs: KhrExportNodeSpec[] = [
            {
                nodeName: bodyGroup.name,
                motion: {
                    mass: massKg,
                    centerOfMass: com,
                    inertiaDiagonal,
                    inertiaOrientation: [0, 0, 0, 1],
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
}
