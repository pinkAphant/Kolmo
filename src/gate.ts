import * as THREE from "three";
import { GLTFLoader, type GLTFParser } from "three/examples/jsm/loaders/GLTFLoader.js";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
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
import { rigPlayableVehicleGlb } from "./autoRigCar.js";
import { splitGlbSheetToBundles, type SplitGlbItem } from "./shatter.js";
import { preserveNearestTextures } from "./textures.js";

export type GateAssetKind = "character" | "vehicle" | "handheld" | "building" | "prop" | "junk";
export type GateSizeAxis = "span" | "x" | "y" | "z";

export interface GateBakeConfig {
    readonly kind: GateAssetKind;
    /** Euler orientation degrees (`[rx, ry, rz]`) applied so the baked asset stands `+Y` up and faces `+Z` forward. */
    readonly rotDeg?: readonly [number, number, number];
    /** Reference dimension (`"span"` = longest axis, `"x"` = width, `"y"` = height, `"z"` = length). */
    readonly sizeAxis?: GateSizeAxis;
    /** Target dimension along `sizeAxis` in SI metres (`1.0 = 1 m`), baked to `[1, 1, 1]` scale. */
    readonly targetMetres?: number;
    /** Optional mass override in kg for `vehicle`, `handheld`, or `prop`. */
    readonly massKg?: number;
    /** Optional horsepower override for `vehicle` (`default: 240`). */
    readonly engineHorsepower?: number;
}

export const DEFAULT_GATE_TARGETS: Readonly<
    Record<GateAssetKind, { readonly sizeAxis: GateSizeAxis; readonly targetMetres: number }>
> = Object.freeze({
    character: { sizeAxis: "y", targetMetres: 1.75 },
    vehicle: { sizeAxis: "z", targetMetres: 4.4 },
    handheld: { sizeAxis: "z", targetMetres: 0.42 },
    building: { sizeAxis: "span", targetMetres: 8.0 },
    prop: { sizeAxis: "span", targetMetres: 1.0 },
    junk: { sizeAxis: "span", targetMetres: 1.2 },
});

export interface RawGatePreview {
    readonly scene: THREE.Group;
    readonly animations: readonly THREE.AnimationClip[];
    readonly rawSizeM: [number, number, number];
    readonly rawMinY: number;
    readonly meshCount: number;
    readonly triangleCount: number;
    readonly boneCount: number;
}

export interface GateBakeResult {
    readonly kind: GateAssetKind;
    readonly glb: ArrayBuffer;
    readonly bundle: KhrAssetBundle;
    readonly sizeM: [number, number, number];
    readonly scaleApplied: number;
    readonly splitItems?: readonly SplitGlbItem[];
}

function toArrayBuffer(input: ArrayBuffer | Uint8Array): ArrayBuffer {
    return input instanceof Uint8Array
        ? (input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength) as ArrayBuffer)
        : input;
}

function createGateGltfLoader(): GLTFLoader {
    const loader = new GLTFLoader();
    attachStandardGltfDecoders(loader);
    const headless = typeof document === "undefined" && (typeof createImageBitmap === "undefined" || typeof self === "undefined");
    if (headless) {
        loader.register((parser: GLTFParser) => ({
            name: "kolmo_gate_headless_tex",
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

async function exportBinaryGlb(root: THREE.Object3D, animations: readonly THREE.AnimationClip[] = []): Promise<ArrayBuffer> {
    ensureHeadlessFileReader();
    const exporter = new GLTFExporter();
    const raw = await exporter.parseAsync(root, {
        binary: true,
        animations: [...animations],
    });
    if (!(raw instanceof ArrayBuffer)) {
        throw new Error("GLTFExporter did not return binary ArrayBuffer");
    }
    return raw;
}

function scaleAnimationTranslationTracks(
    clips: readonly THREE.AnimationClip[],
    scaleFactor: number,
): THREE.AnimationClip[] {
    if (Math.abs(scaleFactor - 1) <= 1e-6) {
        return clips.map((c) => c.clone());
    }
    return clips.map((clip) => {
        const cloned = clip.clone();
        for (const track of cloned.tracks) {
            if (track.name.endsWith(".position")) {
                const vals = track.values;
                for (let i = 0; i < vals.length; i++) {
                    vals[i] = vals[i]! * scaleFactor;
                }
            }
        }
        return cloned;
    });
}

function measureAxisSpan(size: THREE.Vector3, axis: GateSizeAxis): number {
    switch (axis) {
        case "x":
            return size.x;
        case "y":
            return size.y;
        case "z":
            return size.z;
        case "span":
        default:
            return Math.max(size.x, size.y, size.z);
    }
}

/**
 * Parses any `.glb` (Draco + Meshopt supported) for live `[1, 1, 1]` SI Asset Gate inspection before baking.
 */
export async function loadRawGatePreview(input: ArrayBuffer | Uint8Array): Promise<RawGatePreview> {
    ensureHeadlessFileReader();
    const ab = toArrayBuffer(input);
    const gltf = await createGateGltfLoader().parseAsync(ab, "");
    preserveNearestTextures(gltf.scene, false);
    gltf.scene.updateMatrixWorld(true);

    const box = new THREE.Box3().setFromObject(gltf.scene);
    const size = box.isEmpty() ? new THREE.Vector3(1, 1, 1) : box.getSize(new THREE.Vector3());
    let meshCount = 0;
    let triangleCount = 0;
    let boneCount = 0;

    gltf.scene.traverse((obj) => {
        if ((obj as THREE.Bone).isBone) boneCount += 1;
        const mesh = obj as THREE.Mesh;
        if (mesh.isMesh && mesh.geometry) {
            meshCount += 1;
            const idx = mesh.geometry.index;
            const pos = mesh.geometry.getAttribute("position");
            triangleCount += idx ? Math.floor(idx.count / 3) : pos ? Math.floor(pos.count / 3) : 0;
        }
    });

    const r3 = (n: number): number => Math.round(n * 1000) / 1000;
    return {
        scene: gltf.scene,
        animations: gltf.animations ?? [],
        rawSizeM: [r3(size.x), r3(size.y), r3(size.z)],
        rawMinY: box.isEmpty() ? 0 : r3(box.min.y),
        meshCount,
        triangleCount,
        boneCount,
    };
}

/**
 * Universal `[1, 1, 1]` SI Asset Gate:
 * - Orients `+Y` up / `+Z` forward via `rotDeg`,
 * - Scales the chosen `sizeAxis` to `targetMetres` and bakes every node in the hierarchy to exact `[1, 1, 1]` scale
 *   with `minY = 0` and X/Z centered (`SkinnedMesh` bind matrices, sockets, and animations preserved),
 * - Stamps KHR physics/socket metadata matching `kind` (`character | vehicle | handheld | building | prop | junk`),
 * - Returns both the portable `.glb` `ArrayBuffer` (for download or `@khr3/assets` R2 upload) and a live `KhrAssetBundle`.
 */
export async function bakeGateAssetGlb(
    input: ArrayBuffer | Uint8Array,
    config: GateBakeConfig,
): Promise<GateBakeResult> {
    ensureHeadlessFileReader();
    const ab = toArrayBuffer(input);
    const defaults = DEFAULT_GATE_TARGETS[config.kind];
    const sizeAxis = config.sizeAxis ?? defaults.sizeAxis;
    const targetMetres = Math.max(0.02, config.targetMetres ?? defaults.targetMetres);
    const rotDeg = config.rotDeg ?? [0, 0, 0];

    const gltf = await createGateGltfLoader().parseAsync(ab, "");
    preserveNearestTextures(gltf.scene, false);

    // Apply user orientation on root before measuring oriented span and baking to [1, 1, 1]
    if (rotDeg[0] !== 0 || rotDeg[1] !== 0 || rotDeg[2] !== 0) {
        gltf.scene.rotation.set(
            THREE.MathUtils.degToRad(rotDeg[0]),
            THREE.MathUtils.degToRad(rotDeg[1]),
            THREE.MathUtils.degToRad(rotDeg[2]),
        );
    }
    gltf.scene.updateMatrixWorld(true);

    const preBox = new THREE.Box3().setFromObject(gltf.scene);
    if (preBox.isEmpty()) {
        throw new Error("bakeGateAssetGlb: input .glb has no measurable geometry");
    }
    const preSize = preBox.getSize(new THREE.Vector3());
    const currentSpan = Math.max(1e-5, measureAxisSpan(preSize, sizeAxis));
    const scaleFactor = targetMetres / currentSpan;

    gltf.scene.scale.multiplyScalar(scaleFactor);
    const gate = inspectAndNormalizeSiAsset(
        gltf.scene,
        { min: 0.01, max: 2000 },
        {
            bake: true,
            groundAndCenter: true,
            flattenHierarchy: config.kind === "building" || config.kind === "prop" || config.kind === "junk",
        },
    );
    const scaledClips = scaleAnimationTranslationTracks(gltf.animations ?? [], scaleFactor);

    if (config.kind === "character") {
        const glb = await exportBinaryGlb(gltf.scene, scaledClips);
        const bundle = await loadKhrGlb(glb);
        return {
            kind: "character",
            glb,
            bundle,
            sizeM: gate.sizeM,
            scaleApplied: gate.scaleApplied,
        };
    }

    if (config.kind === "vehicle") {
        const orientedGlb = await exportBinaryGlb(gltf.scene);
        const rigged = await rigPlayableVehicleGlb(orientedGlb, {
            targetLengthM: gate.sizeM[2],
            massKg: config.massKg,
            engineHorsepower: config.engineHorsepower,
        });
        rigged.bundle.scene.updateMatrixWorld(true);
        const vBox = new THREE.Box3().setFromObject(rigged.bundle.scene);
        const vSize = vBox.getSize(new THREE.Vector3());
        return {
            kind: "vehicle",
            glb: rigged.glb,
            bundle: rigged.bundle,
            sizeM: [vSize.x, vSize.y, vSize.z],
            scaleApplied: gate.scaleApplied,
        };
    }

    if (config.kind === "junk") {
        const normalizedGlb = await exportBinaryGlb(gltf.scene);
        const splitItems = await splitGlbSheetToBundles(normalizedGlb, {
            minSpanM: 0.08,
            maxSpanM: Math.max(6.0, targetMetres * 1.5),
        });
        if (splitItems.length === 0) {
            throw new Error("bakeGateAssetGlb(junk): sheet produced zero valid islands");
        }
        const first = splitItems[0]!;
        return {
            kind: "junk",
            glb: first.glb,
            bundle: first.bundle,
            sizeM: first.sizeM,
            scaleApplied: gate.scaleApplied,
            splitItems,
        };
    }

    // Wrap scene children inside a clean KHR root body node for `handheld`, `building`, or `prop`
    const baseName = (gltf.scene.name || `Kolmo_${config.kind}`).replace(/[^a-zA-Z0-9_.-]/g, "_");
    const root = new THREE.Group();
    root.name = `${baseName}_Root`;
    const bodyNode = new THREE.Group();
    bodyNode.name = `${baseName}_Body`;
    while (gltf.scene.children.length > 0) {
        bodyNode.add(gltf.scene.children[0]!);
    }
    if ((gltf.scene as unknown as THREE.Mesh).isMesh) {
        bodyNode.add(gltf.scene.clone());
    }
    root.add(bodyNode);

    const meshNames: string[] = [];
    bodyNode.traverse((n) => {
        if ((n as THREE.Mesh).isMesh) {
            n.name = `${baseName}_Mesh_${meshNames.length}`;
            meshNames.push(n.name);
        }
    });

    const sx = Math.max(0.04, gate.sizeM[0]);
    const sy = Math.max(0.04, gate.sizeM[1]);
    const sz = Math.max(0.04, gate.sizeM[2]);
    const r3 = (n: number): number => Math.round(n * 1000) / 1000;

    if (config.kind === "handheld") {
        let hasHandSocket = false;
        let hasMuzzleSocket = false;
        bodyNode.traverse((n) => {
            if (/^(?:socket_hand_r|grip_primary)$/i.test(n.name)) hasHandSocket = true;
            if (/^(?:socket_muzzle|muzzle)$/i.test(n.name)) hasMuzzleSocket = true;
        });
        const specs: KhrExportNodeSpec[] = [];
        if (!hasHandSocket) {
            const hand = new THREE.Object3D();
            hand.name = "Socket_Hand_R";
            hand.position.set(0, r3(sy * 0.35), r3(-sz * 0.12));
            bodyNode.add(hand);
            specs.push({ nodeName: "Socket_Hand_R", extras: { socketId: "grip_primary" } });
        }
        if (!hasMuzzleSocket) {
            const muzzle = new THREE.Object3D();
            muzzle.name = "Socket_Muzzle";
            muzzle.position.set(0, r3(sy * 0.62), r3(sz * 0.5));
            bodyNode.add(muzzle);
            specs.push({ nodeName: "Socket_Muzzle", extras: { socketId: "muzzle" } });
        }
        const massKg = Math.max(0.25, config.massKg ?? 1.8);
        const colNode = new THREE.Object3D();
        colNode.name = `${root.name}_BoxCol`;
        colNode.position.set(0, r3(sy * 0.5), 0);
        bodyNode.add(colNode);
        specs.push(
            {
                nodeName: bodyNode.name,
                motion: {
                    mass: massKg,
                    centerOfMass: [0, r3(sy * 0.45), 0],
                    inertiaDiagonal: computeShapeInertia({ type: "box", size: [sx, sy, sz] }, massKg),
                    inertiaOrientation: [0, 0, 0, 1],
                },
            },
            {
                nodeName: colNode.name,
                collider: {
                    shape: { type: "box", size: [r3(sx), r3(sy), r3(sz)] },
                    friction: 0.6,
                    restitution: 0.12,
                },
            },
        );
        const glb = await exportKhrGlb(root, specs);
        const bundle = await loadKhrGlb(glb);
        return { kind: "handheld", glb, bundle, sizeM: gate.sizeM, scaleApplied: gate.scaleApplied };
    }

    if (config.kind === "building") {
        // Walkthrough static trimesh colliders on every mesh node (zero dynamic motion)
        const specs: KhrExportNodeSpec[] = meshNames.map((meshNodeName) => ({
            nodeName: meshNodeName,
            collider: {
                meshNodeName,
                convexHull: false,
                friction: 0.85,
                restitution: 0.05,
            },
        }));
        const glb = await exportKhrGlb(root, specs);
        const bundle = await loadKhrGlb(glb);
        return { kind: "building", glb, bundle, sizeM: gate.sizeM, scaleApplied: gate.scaleApplied };
    }

    // `prop`: dynamic convex-hull KHR rigid body
    const massKg = Math.max(0.5, config.massKg ?? Math.round(sx * sy * sz * 220 * 100) / 100);
    const specs: KhrExportNodeSpec[] = [
        {
            nodeName: bodyNode.name,
            motion: {
                mass: massKg,
                centerOfMass: [0, r3(sy * 0.45), 0],
                inertiaDiagonal: computeShapeInertia({ type: "box", size: [sx, sy, sz] }, massKg),
                inertiaOrientation: [0, 0, 0, 1],
            },
            ...(meshNames[0] && meshNames.length === 1
                ? {
                      collider: {
                          meshNodeName: meshNames[0],
                          convexHull: true,
                          friction: 0.68,
                          restitution: 0.12,
                      },
                  }
                : {}),
        },
    ];
    if (meshNames.length > 1) {
        for (const mn of meshNames) {
            specs.push({
                nodeName: mn,
                collider: {
                    meshNodeName: mn,
                    convexHull: true,
                    friction: 0.68,
                    restitution: 0.12,
                },
            });
        }
    }
    const glb = await exportKhrGlb(root, specs);
    const bundle = await loadKhrGlb(glb);
    return { kind: "prop", glb, bundle, sizeM: gate.sizeM, scaleApplied: gate.scaleApplied };
}
