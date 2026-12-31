import { meshCollider } from "./meshCollider.ts";
import { readKolmoBundle, assetMetadataOptions } from "./vehicleGlb.ts";
import type { KolmoAssetBundle } from "./bundle.ts";
import * as THREE from "three";
import { type KhrExportNodeSpec } from "@khr3/core";
import { loadKhrGlb } from "@khr3/core/bundle";
import { exportKhrGlb } from "@khr3/core";
import { inspectAndNormalizeSiAsset } from "../gate.ts";
import { preserveNearestTextures } from "./assetTextures.ts";
import { disposeObjectTree } from "./presentation.ts";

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
    readonly bundle: KolmoAssetBundle;
    readonly sizeM: [number, number, number];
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
    const ab = glbBytes instanceof Uint8Array
        ? (glbBytes.buffer.slice(glbBytes.byteOffset, glbBytes.byteOffset + glbBytes.byteLength) as ArrayBuffer)
        : glbBytes;
    const minSpanM = options.minSpanM ?? 0.12;
    const maxSpanM = options.maxSpanM ?? 6.0;
    const density = Math.max(50, options.densityKgPerM3 ?? 420);

    const gltf = await loadKhrGlb(ab, assetMetadataOptions());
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
            const safeName = (cand.name || `Asset_${i}`).replace(/[^a-zA-Z0-9_.-]/g, "_");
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

            const meshes: THREE.Mesh[] = [];
            bodyGroup.traverse(node => {
                if (!(node instanceof THREE.Mesh)) return;
                node.name = `${safeName}_Mesh_${meshes.length}`;
                meshes.push(node);
            });

            const sx = Math.max(0.05, gate.sizeM[0]);
            const sy = Math.max(0.05, gate.sizeM[1]);
            const sz = Math.max(0.05, gate.sizeM[2]);
            const massKg = Math.max(0.5, Math.round(sx * sy * sz * 0.45 * density * 100) / 100);

            const material = { friction: 0.65, restitution: 0.14 };
            const specs: KhrExportNodeSpec[] = [
                {
                    node: bodyGroup,
                    motion: { mass: massKg },
                    ...(!meshes.length && { collider: { shape: { type: "box", size: [sx, sy, sz] }, ...material } }),
                },
            ];
            if (meshes[0]) specs.push(meshCollider(meshes[0], material));

            const glb = await exportKhrGlb(root, specs);
            const bundle = readKolmoBundle(await loadKhrGlb(glb, assetMetadataOptions()));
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
