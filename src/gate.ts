import { loadGameGlb } from "./cad/gameGlb.ts";
import { readKolmoBundle, assetMetadataOptions, exportVehicleGlb } from "./cad/vehicleGlb.ts";
import { exportVehicleAssembly } from "./cad/vehicleExport.ts";
import { collectCanonicalSockets } from "./cad/export.ts";
import * as THREE from "three";
import { type KhrExportNodeSpec } from "@khr3/core";
import { loadKhrGlb, disposeKhrBundle, type KhrColliderShape, exportSceneToRawGlb } from "@khr3/core/bundle";
import { exportKhrGlb } from "@khr3/core";
import { parseGlbJson } from "@khr3/core/glb";
import { type KolmoAssetBundle } from "./cad/bundle.ts";
import { countMeshTriangles } from "@khr3/cad/fabrication";
import { disposeObjectTree } from "./cad/presentation.ts";
import { autoRigCharacterBundle, exportPersonBundleToKhrGlb } from "./people/index.ts";
import { splitGlbSheetToBundles, type SplitGlbItem } from "./shatter.ts";
import { preserveNearestTextures } from "./textures.ts";
import { attachScreenSocketNode, stampScreenApertureSocket } from "./screens/index.ts";

export interface SiExtentRange {
    readonly min: number;
    readonly max: number;
}

export interface SiGateOptions {
    readonly bake?: boolean;
    readonly groundAndCenter?: boolean;
    readonly flattenHierarchy?: boolean;
}

export interface SiGateResult {
    readonly valid: boolean;
    readonly sizeM: [number, number, number];
    readonly scaleApplied: number;
    readonly issues: string[];
}

function extractRigidMatrix4(worldOld: THREE.Matrix4): THREE.Matrix4 {
    const e = worldOld.elements;
    const c0 = new THREE.Vector3(e[0], e[1], e[2]);
    const c1 = new THREE.Vector3(e[4], e[5], e[6]);
    const c2 = new THREE.Vector3(e[8], e[9], e[10]);
    if (c0.dot(new THREE.Vector3().crossVectors(c1, c2)) < 0) c0.negate();
    const e0 = c0.lengthSq() > 1e-18 ? c0.clone().normalize() : new THREE.Vector3(1, 0, 0);
    const u1 = c1.clone().addScaledVector(e0, -c1.dot(e0));
    const e1 =
        u1.lengthSq() > 1e-18
            ? u1.normalize()
            : (Math.abs(e0.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0))
                  .addScaledVector(e0, -(Math.abs(e0.x) < 0.9 ? e0.x : e0.y))
                  .normalize();
    const e2 = new THREE.Vector3().crossVectors(e0, e1).normalize();
    return new THREE.Matrix4().makeBasis(e0, e1, e2).setPosition(e[12], e[13], e[14]);
}

function bakeMatrixIntoGeometry(
    mesh: THREE.Mesh,
    matrix: THREE.Matrix4,
    clonedMap: Map<THREE.Mesh, THREE.BufferGeometry>,
): void {
    if (!mesh.geometry) return;
    let geo = clonedMap.get(mesh);
    if (!geo) {
        geo = mesh.geometry.clone();
        clonedMap.set(mesh, geo);
    }
    mesh.geometry = geo;
    const pos = geo.getAttribute("position");
    if (pos) {
        const v = new THREE.Vector3();
        for (let i = 0; i < pos.count; i++) {
            v.fromBufferAttribute(pos, i).applyMatrix4(matrix);
            pos.setXYZ(i, v.x, v.y, v.z);
        }
        pos.needsUpdate = true;
    }
    const nrm = geo.getAttribute("normal");
    if (nrm) {
        const nMat = new THREE.Matrix3().getNormalMatrix(matrix);
        const n = new THREE.Vector3();
        for (let i = 0; i < nrm.count; i++) {
            n.fromBufferAttribute(nrm, i).applyMatrix3(nMat);
            if (n.lengthSq() > 1e-12) n.normalize();
            nrm.setXYZ(i, n.x, n.y, n.z);
        }
        nrm.needsUpdate = true;
    }
    if (!(mesh as THREE.SkinnedMesh).isSkinnedMesh) {
        geo.computeBoundingBox();
        geo.computeBoundingSphere();
    }
}

/**
 * Self-contained `[1, 1, 1]` SI scene inspector and transform baker (`+Y` up, `+Z` forward, `minY = 0`).
 * Preserves `SkinnedMesh` bind matrices, bone hierarchies, and child pivots while normalizing every
 * `Object3D.scale` to exact `[1, 1, 1]`.
 */
export function inspectAndNormalizeSiAsset(
    root: THREE.Object3D,
    expectedExtentM: SiExtentRange = { min: 0.01, max: 2000 },
    options: SiGateOptions = {},
): SiGateResult {
    const issues: string[] = [];
    root.updateMatrixWorld(true);
    const initBox = new THREE.Box3().setFromObject(root);
    if (initBox.isEmpty() || !Number.isFinite(initBox.min.x)) {
        return { valid: false, sizeM: [0, 0, 0], scaleApplied: 1, issues: ["empty bounding box"] };
    }

    let scaleApplied = 1;
    if (options.bake) {
        const invParent = root.parent ? root.parent.matrixWorld.clone().invert() : new THREE.Matrix4();
        const clonedMap = new Map<THREE.Mesh, THREE.BufferGeometry>();
        const ws = new THREE.Vector3();
        const scales: number[] = [];
        let hasArticulated = false;
        root.traverse((n) => {
            if (
                (n as THREE.SkinnedMesh).isSkinnedMesh ||
                (n as THREE.Bone).isBone ||
                /^(?:socket|ik|seat)_/i.test(n.name)
            ) {
                hasArticulated = true;
            }
        });

        if (options.flattenHierarchy && !hasArticulated) {
            const mats = new Map<THREE.Mesh, THREE.Matrix4>();
            root.traverse((n) => {
                const m = n as THREE.Mesh;
                if (m.isMesh && m.geometry) {
                    m.getWorldScale(ws);
                    scales.push((Math.abs(ws.x) + Math.abs(ws.y) + Math.abs(ws.z)) / 3);
                    mats.set(m, invParent.clone().multiply(m.matrixWorld));
                }
            });
            for (const [m, mat] of mats) bakeMatrixIntoGeometry(m, mat, clonedMap);
            root.traverse((n) => {
                n.position.set(0, 0, 0);
                n.quaternion.set(0, 0, 0, 1);
                n.scale.set(1, 1, 1);
                n.updateMatrix();
            });
            root.updateMatrixWorld(true);
        } else {
            const oldBoneInv = new Map<THREE.Skeleton, THREE.Matrix4[]>();
            const skinnedSnaps: Array<{
                mesh: THREE.SkinnedMesh;
                oldMeshWorld: THREE.Matrix4;
                oldBind: THREE.Matrix4;
                localBake: THREE.Matrix4;
            }> = [];
            const oldRel = new Map<THREE.Object3D, THREE.Matrix4>();
            const newRel = new Map<THREE.Object3D, THREE.Matrix4>();

            root.traverse((n) => {
                const sm = n as THREE.SkinnedMesh;
                if (sm.isSkinnedMesh && sm.skeleton && !oldBoneInv.has(sm.skeleton)) {
                    oldBoneInv.set(sm.skeleton, sm.skeleton.boneInverses.map((m) => m.clone()));
                }
                const wOld = invParent.clone().multiply(n.matrixWorld);
                oldRel.set(n, wOld);
                newRel.set(n, n === root ? new THREE.Matrix4() : extractRigidMatrix4(wOld));
                if (((n as THREE.Mesh).isMesh && (n as THREE.Mesh).geometry) || (n as THREE.Bone).isBone) {
                    n.getWorldScale(ws);
                    scales.push((Math.abs(ws.x) + Math.abs(ws.y) + Math.abs(ws.z)) / 3);
                }
            });

            const walk = (n: THREE.Object3D): void => {
                const oldWorld = n.matrixWorld.clone();
                if (n === root) {
                    n.position.set(0, 0, 0);
                    n.quaternion.set(0, 0, 0, 1);
                    n.scale.set(1, 1, 1);
                    n.updateMatrix();
                } else {
                    const pRigid = newRel.get(n.parent!) ?? new THREE.Matrix4();
                    const localRigid = pRigid.clone().invert().multiply(newRel.get(n)!);
                    localRigid.decompose(n.position, n.quaternion, ws);
                    n.quaternion.normalize();
                    n.scale.set(1, 1, 1);
                    n.updateMatrix();
                }
                const m = n as THREE.Mesh;
                if (m.isMesh && m.geometry) {
                    const localBake = newRel.get(n)!.clone().invert().multiply(oldRel.get(n)!);
                    bakeMatrixIntoGeometry(m, localBake, clonedMap);
                    if ((m as THREE.SkinnedMesh).isSkinnedMesh) {
                        skinnedSnaps.push({
                            mesh: m as THREE.SkinnedMesh,
                            oldMeshWorld: oldWorld,
                            oldBind: (m as THREE.SkinnedMesh).bindMatrix.clone(),
                            localBake,
                        });
                    }
                }
                for (const c of n.children) walk(c);
            };
            walk(root);
            root.updateMatrixWorld(true);
            // Bind poses are stored at the authored size. The root's scale and turn apply to them too.
            const bindToBaked = oldRel.get(root)!;

            const syncSkins = (tWorld: THREE.Matrix4): void => {
                const done = new Set<THREE.Skeleton>();
                const one = new THREE.Vector3(1, 1, 1);
                const p = new THREE.Vector3();
                const q = new THREE.Quaternion();
                const s = new THREE.Vector3();
                for (const snap of skinnedSnaps) {
                    const skel = snap.mesh.skeleton;
                    if (skel && !done.has(skel)) {
                        done.add(skel);
                        const orig = oldBoneInv.get(skel)!;
                        for (let j = 0; j < skel.boneInverses.length; j++) {
                            const rigid = extractRigidMatrix4(orig[j]!.clone().invert().premultiply(bindToBaked).premultiply(tWorld));
                            rigid.decompose(p, q, s);
                            rigid.compose(p, q.normalize(), one);
                            skel.boneInverses[j]!.copy(rigid).invert();
                        }
                    }
                    const sInv = snap.localBake.clone().invert();
                    const tBind =
                        snap.mesh.bindMode === THREE.AttachedBindMode
                            ? tWorld.clone().multiply(snap.oldMeshWorld).multiply(snap.oldBind.clone().invert())
                            : tWorld.clone();
                    snap.mesh.bindMatrix.copy(tBind).multiply(snap.oldBind).multiply(sInv);
                    snap.mesh.bindMatrixInverse.copy(snap.mesh.bindMatrix).invert();
                    // Skinned bounds are cached, so drop the pre-bake ones before anyone measures.
                    snap.mesh.computeBoundingBox();
                    snap.mesh.computeBoundingSphere();
                }
            };
            syncSkins(new THREE.Matrix4());

            if (options.groundAndCenter ?? true) {
                const b = new THREE.Box3().setFromObject(root);
                if (!b.isEmpty() && Number.isFinite(b.min.x)) {
                    const cx = 0.5 * (b.min.x + b.max.x);
                    const cz = 0.5 * (b.min.z + b.max.z);
                    const minY = b.min.y;
                    if ((root as THREE.Mesh).isMesh && root.children.length === 0) {
                        bakeMatrixIntoGeometry(root as THREE.Mesh, new THREE.Matrix4().makeTranslation(-cx, -minY, -cz), clonedMap);
                    } else {
                        for (const c of root.children) {
                            c.position.x -= cx;
                            c.position.y -= minY;
                            c.position.z -= cz;
                            c.updateMatrix();
                        }
                    }
                    root.updateMatrixWorld(true);
                    syncSkins(new THREE.Matrix4().makeTranslation(-cx, -minY, -cz));
                }
            }
        }

        if ( (options.groundAndCenter ?? true) && options.flattenHierarchy && !hasArticulated) {
            const b = new THREE.Box3().setFromObject(root);
            if (!b.isEmpty() && Number.isFinite(b.min.x)) {
                const off = new THREE.Matrix4().makeTranslation(
                    -0.5 * (b.min.x + b.max.x),
                    -b.min.y,
                    -0.5 * (b.min.z + b.max.z),
                );
                const seen = new Set<THREE.BufferGeometry>();
                root.traverse((n) => {
                    const m = n as THREE.Mesh;
                    if (m.isMesh && m.geometry && !seen.has(m.geometry)) {
                        seen.add(m.geometry);
                        m.geometry.applyMatrix4(off);
                        m.geometry.computeBoundingBox();
                        m.geometry.computeBoundingSphere();
                    }
                });
                root.updateMatrixWorld(true);
            }
        }
        scaleApplied = scales.length > 0 ? scales.reduce((a, b) => a + b, 0) / scales.length : 1;
    }

    const finalBox = new THREE.Box3().setFromObject(root);
    const sz = finalBox.isEmpty() ? new THREE.Vector3() : finalBox.getSize(new THREE.Vector3());
    const sizeM: [number, number, number] = [sz.x, sz.y, sz.z];
    const maxExt = Math.max(sizeM[0], sizeM[1], sizeM[2]);
    if (maxExt < expectedExtentM.min || maxExt > expectedExtentM.max) {
        issues.push(`extent ${maxExt.toFixed(4)}m outside [${expectedExtentM.min}, ${expectedExtentM.max}]m`);
    }
    const wsCheck = new THREE.Vector3();
    root.traverse((n) => {
        if (Math.abs(n.scale.x - 1) > 1e-4 || Math.abs(n.scale.y - 1) > 1e-4 || Math.abs(n.scale.z - 1) > 1e-4) {
            issues.push(`non-unit local scale on "${n.name || "unnamed"}"`);
            return;
        }
        n.getWorldScale(wsCheck);
        if (Math.abs(wsCheck.x - 1) > 1e-4 || Math.abs(wsCheck.y - 1) > 1e-4 || Math.abs(wsCheck.z - 1) > 1e-4) {
            issues.push(`non-unit world scale on "${n.name || "unnamed"}"`);
        }
    });
    return { valid: issues.length === 0, sizeM, scaleApplied, issues };
}

export function validateSiScene(
    root: THREE.Object3D,
    expectedExtentM: SiExtentRange = { min: 0, max: Number.MAX_VALUE },
): SiGateResult {
    return inspectAndNormalizeSiAsset(root, expectedExtentM, { bake: false });
}

export type GateAssetKind = "character" | "vehicle" | "handheld" | "building" | "prop" | "junk";
export type GateSizeAxis = "span" | "x" | "y" | "z";

export interface GateBakeConfig {
    readonly kind: GateAssetKind;
    /** Euler orientation degrees (`[rx, ry, rz]`) applied so the baked asset stands `+Y` up and faces `+Z` forward. */
    readonly rotDeg?: readonly [number, number, number];
    /** Reference dimension (`"span"` = longest axis, `"x"` = width, `"y"` = height, `"z"` = length). */
    readonly sizeAxis?: GateSizeAxis;
    /** Target dimension along `sizeAxis` in SI meters (`1.0 = 1 m`), baked to `[1, 1, 1]` scale. */
    readonly targetMeters?: number;
    /** Optional mass override in kg for `vehicle`, `handheld`, or `prop`. */
    readonly massKg?: number;
    /** Optional horsepower override for `vehicle` (`default: 240`). */
    readonly engineHorsepower?: number;
    /** When true, runs direction-aware BVH `stampScreenApertureSocket(bodyNode, { assetKind: kind })` onto the baked asset. */
    readonly stampScreen?: boolean;
    /** Optional explicit `Socket_Screen` override (e.g. from interactive click-to-stamp). */
    readonly screenSocketOverride?: {
        readonly position: readonly [number, number, number];
        readonly quaternion: readonly [number, number, number, number];
        readonly screenSizeM: readonly [number, number];
    };
}

export type GateDirection = "+X" | "-X" | "+Y" | "-Y" | "+Z" | "-Z";

/** Rotate two authored directions onto the Kolmo +Y up, +Z forward frame. */
export function gateRotation(up: GateDirection, front: GateDirection): [number, number, number] {
    const direction = (axis:GateDirection) => new THREE.Vector3().setComponent(
        "XYZ".indexOf(axis[1]), axis[0] === "+" ? 1 : -1);
    const y = direction(up), z = direction(front);
    if (y.dot(z)) throw Error("Front and up must be perpendicular");
    const basis = new THREE.Matrix4().makeBasis(y.clone().cross(z), y, z).transpose();
    const e = new THREE.Euler().setFromRotationMatrix(basis);
    return [Math.round(THREE.MathUtils.radToDeg(e.x)), Math.round(THREE.MathUtils.radToDeg(e.y)), Math.round(THREE.MathUtils.radToDeg(e.z))];
}

/** The preview and bake share the same reference axis and uniform scale. */
export function gateDimensions(size: THREE.Vector3, axis: GateSizeAxis, meters?: number) {
    const span = measureAxisSpan(size, axis);
    if (!(span > 0) || !Number.isFinite(span)) throw Error("No measurable geometry along this axis");
    if (meters !== undefined && (!Number.isFinite(meters) || meters < .02 || meters > 2000))
        throw Error("Enter a size between 0.02 and 2000 m");
    const scale = (meters ?? span) / span;
    const dimensions = size.clone().multiplyScalar(scale);
    if (meters !== undefined && Math.max(...dimensions.toArray()) > 2000.000001) throw Error("Largest dimension exceeds 2000 m");
    return {span, scale, dimensions};
}

function checkVehicleTarget(config: GateBakeConfig) {
    if (config.kind !== "vehicle") return;
    if (!config.rotDeg || config.rotDeg.length !== 3 || !config.rotDeg.every(Number.isFinite))
        throw Error("Set the vehicle rotation so its front points toward +Z");
    if (config.sizeAxis !== undefined && config.sizeAxis !== "z")
        throw Error("Set vehicle length along Z");
    if (config.targetMeters === undefined || !Number.isFinite(config.targetMeters) ||
        config.targetMeters < 0.02 || config.targetMeters > 2000)
        throw Error("Enter a vehicle length between 0.02 and 2000 meters");
}

export function hasAuthoredPhysics(bytes: ArrayBuffer) {
    const json = parseGlbJson(bytes);
    return Boolean(json.extensions?.KHR_physics_rigid_bodies || json.nodes?.some(node => node.extensions?.KHR_physics_rigid_bodies));
}

export const DEFAULT_GATE_TARGETS: Readonly<
    Record<GateAssetKind, { readonly sizeAxis: GateSizeAxis; readonly targetMeters: number }>
> = Object.freeze({
    character: { sizeAxis: "y", targetMeters: 1.75 },
    vehicle: { sizeAxis: "z", targetMeters: 4.4 },
    handheld: { sizeAxis: "z", targetMeters: 0.42 },
    building: { sizeAxis: "span", targetMeters: 8.0 },
    prop: { sizeAxis: "span", targetMeters: 1.0 },
    junk: { sizeAxis: "span", targetMeters: 1.2 },
});

export interface RawGatePreview {
    readonly wheelCount?: number;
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
    readonly bundle: KolmoAssetBundle;
    readonly sizeM: [number, number, number];
    readonly scaleApplied: number;
    readonly splitItems?: readonly SplitGlbItem[];
}

function toArrayBuffer(input: ArrayBuffer | Uint8Array): ArrayBuffer {
    return input instanceof Uint8Array
        ? (input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength) as ArrayBuffer)
        : input;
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

/** Mesh vertices have already been baked. Implicit dimensions are encoded separately. */
function scaleShape(shape: KhrColliderShape, k: number): KhrColliderShape {
    switch (shape.type) {
        case "box": return { ...shape, size: [shape.size[0] * k, shape.size[1] * k, shape.size[2] * k] };
        case "sphere": return { ...shape, radius: shape.radius * k };
        case "plane": return { ...shape, sizeX: shape.sizeX * k, sizeZ: shape.sizeZ * k };
        case "capsule":
        case "cylinder":
            return { ...shape, height: shape.height * k, radiusTop: shape.radiusTop * k, radiusBottom: shape.radiusBottom * k };
        default: return shape;
    }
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
    const ab = toArrayBuffer(input);
    const gltf = await loadKhrGlb(ab, assetMetadataOptions());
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
            triangleCount += countMeshTriangles(mesh);
        }
    });

    const r3 = (n: number): number => Math.round(n * 1000) / 1000;
    return {
        scene: gltf.scene,
        animations: gltf.scene.animations ?? [],
        rawSizeM: [r3(size.x), r3(size.y), r3(size.z)],
        rawMinY: box.isEmpty() ? 0 : r3(box.min.y),
        wheelCount: readKolmoBundle(gltf).wheels.length,
        meshCount,
        triangleCount,
        boneCount,
    };
}

/**
 * Universal `[1, 1, 1]` SI Asset Gate:
 * - Orients `+Y` up / `+Z` forward via `rotDeg`,
 * - Scales the chosen `sizeAxis` to `targetMeters` and bakes every node in the hierarchy to exact `[1, 1, 1]` scale
 *   with `minY = 0` and X/Z centered (`SkinnedMesh` bind matrices, sockets, and animations preserved),
 * - Stamps KHR physics/socket metadata matching `kind` (`character | vehicle | handheld | building | prop | junk`),
 * - Returns both the portable `.glb` `ArrayBuffer` (for download or R2 upload) and a live `KolmoAssetBundle`.
 */
export async function bakeGateAssetGlb(
    input: ArrayBuffer | Uint8Array,
    config: GateBakeConfig,
): Promise<GateBakeResult> {
    checkVehicleTarget(config);
    const ab = toArrayBuffer(input);
    const defaults = DEFAULT_GATE_TARGETS[config.kind];
    const sizeAxis = config.sizeAxis ?? defaults.sizeAxis;
    const targetMeters = config.targetMeters ?? defaults.targetMeters;
    const rotDeg = config.rotDeg ?? [0, 0, 0];

    const json = config.kind === "vehicle" ? parseGlbJson(ab) : undefined;
    const authored = json?.extensions?.KHR_physics_rigid_bodies !== undefined ||
        json?.nodes?.some(node => node.extensions?.KHR_physics_rigid_bodies !== undefined);
    const gltf = await loadKhrGlb(ab, assetMetadataOptions());
    const existingBundle = authored ? readKolmoBundle(gltf) : null;
    let disposeTempRoot: THREE.Object3D | null = null;
    let preserveSharedTextures = false;
    try {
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

        const preBox = new THREE.Box3().setFromObject(gltf.scene, true);
        if (preBox.isEmpty()) {
            throw new Error("bakeGateAssetGlb: input .glb has no measurable geometry");
        }
        const preSize = preBox.getSize(new THREE.Vector3());
        const {scale:scaleFactor} = gateDimensions(preSize, sizeAxis, targetMeters);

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
        if (!gate.valid) throw Error(gate.issues.join(", "));
        const scaledClips = scaleAnimationTranslationTracks(gltf.scene.animations ?? [], scaleFactor);

        if (config.kind === "character") {
            let boneCount = 0;
            gltf.scene.traverse((obj) => {
                if ((obj as THREE.Bone).isBone) boneCount += 1;
            });
            if (boneCount === 0) {
                const rawDummyBundle: KolmoAssetBundle = {
                    scene: gltf.scene,
                    bodies: [],
                    triggers: [],
                    wheels: [],
                    propellers: [],
                    sockets: {},
                    socketPoses: {},
                    totalDynamicMass: 0,
                    centerOfMass: [0, 0, 0],
                };
                const riggedBundle = autoRigCharacterBundle(rawDummyBundle, { heightM: gate.sizeM[1] });
                const glb = await exportPersonBundleToKhrGlb(riggedBundle);
                // Cloned materials on riggedBundle still reference textures from gltf.scene
                preserveSharedTextures = true;
                return {
                    kind: "character",
                    glb,
                    bundle: riggedBundle,
                    sizeM: gate.sizeM,
                    scaleApplied: scaleFactor,
                };
            }
            const glb = await exportSceneToRawGlb(gltf.scene, { animations: scaledClips });
            const bundle = await loadGameGlb(glb);
            if (scaledClips.length > 0 && (!bundle.scene.animations || bundle.scene.animations.length === 0)) {
                bundle.scene.animations = scaledClips;
            }
            return {
                kind: "character",
                glb,
                bundle,
                sizeM: gate.sizeM,
                scaleApplied: scaleFactor,
            };
        }

        if (config.kind === "junk") {
            const normalizedGlb = await exportSceneToRawGlb(gltf.scene);
            const splitItems = await splitGlbSheetToBundles(normalizedGlb, {
                minSpanM: 0.08,
                maxSpanM: Math.max(6.0, targetMeters * 1.5),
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
                scaleApplied: scaleFactor,
                splitItems,
            };
        }

        const r3 = (n: number): number => Math.round(n * 1000) / 1000;
        const sx = Math.max(0.04, gate.sizeM[0]);
        const sy = Math.max(0.04, gate.sizeM[1]);
        const sz = Math.max(0.04, gate.sizeM[2]);

        const applyOptionalScreenSocket = (hostNode: THREE.Object3D, targetSpecs: KhrExportNodeSpec[]): void => {
            if (config.screenSocketOverride) {
                const ov = config.screenSocketOverride;
                const stamped = attachScreenSocketNode(
                    hostNode,
                    ov.position,
                    ov.quaternion,
                    ov.screenSizeM,
                    "Socket_Screen",
                );
                targetSpecs.push({
                    nodeName: stamped.node.name,
                    extras: { ...(stamped.node.userData ?? {}), socketId: "Socket_Screen" },
                });
                return;
            }
            if (config.stampScreen) {
                stampScreenApertureSocket(hostNode, { assetKind: config.kind });
                const sockNode = hostNode.getObjectByName("Socket_Screen");
                if (sockNode) {
                    targetSpecs.push({
                        nodeName: sockNode.name,
                        extras: { ...(sockNode.userData ?? {}), socketId: "Socket_Screen" },
                    });
                }
            }
        };

        if (config.kind === "vehicle") {
            const hasExistingChassis = Boolean(
                existingBundle && existingBundle.bodies.some((b) => !b.isKinematic && b.joint === null),
            );
            const massKg = Math.max(80, config.massKg ?? existingBundle?.totalDynamicMass ?? 1320);
            const engineHp = Math.max(
                20,
                config.engineHorsepower ?? existingBundle?.tune?.engineHorsepower ?? 240,
            );
            const sceneExtras: Record<string, unknown> = {
                tune: {
                    ...(existingBundle?.tune ?? {}),
                    engineHorsepower: engineHp,
                },
            };

            if (hasExistingChassis && existingBundle) {
                const specs: KhrExportNodeSpec[] = [];
                const rootDynBodies = existingBundle.bodies.filter((b) => !b.isKinematic && b.joint === null);
                const baseTotalMass = rootDynBodies.reduce((acc, b) => acc + (b.mass ?? 0), 0);
                const massRatio = config.massKg !== undefined && baseTotalMass > 0 ? massKg / baseTotalMass : 1;

                for (const b of existingBundle.bodies) {
                    const bodyMassRatio = !b.joint && !b.isKinematic ? massRatio : 1;
                    if (b.mass !== undefined) b.mass *= bodyMassRatio;
                    else if (!b.joint && !b.isKinematic && config.massKg !== undefined && baseTotalMass === 0) {
                        b.mass = massKg / rootDynBodies.length;
                    }
                    // Preserve authored local mass properties through the uniform SI bake.
                    if (b.centerOfMass !== undefined) {
                        b.centerOfMass = new THREE.Vector3(...b.centerOfMass).multiplyScalar(scaleFactor).toArray();
                    }
                    if (b.inertiaDiagonal !== undefined) {
                        b.inertiaDiagonal = new THREE.Vector3(...b.inertiaDiagonal)
                            .multiplyScalar(bodyMassRatio * scaleFactor * scaleFactor).toArray();
                    }
                    for (const col of b.colliders) {
                        col.shape = scaleShape(col.shape, scaleFactor);
                        col.localPosition = new THREE.Vector3(...col.localPosition).multiplyScalar(scaleFactor).toArray();
                    }
                }
                for (const sensor of existingBundle.triggers ?? []) {
                    sensor.shape = scaleShape(sensor.shape, scaleFactor);
                }
                for (const w of existingBundle.wheels) {
                    w.radius *= scaleFactor;
                    w.width *= scaleFactor;
                    w.travel *= scaleFactor;
                }
                existingBundle.tune = { ...existingBundle.tune, engineHorsepower: engineHp };
                // The glTF loader adds a unit -Z target. Its length is independent of asset scale.
                gltf.scene.traverse(node => {
                    if (node instanceof THREE.SpotLight && node.target.parent === node) {
                        node.target.position.set(0, 0, -1);
                    }
                });

                const rotation = new THREE.Quaternion().setFromEuler(new THREE.Euler(
                    ...rotDeg.map(THREE.MathUtils.degToRad),
                ));
                const shift = preBox.getCenter(new THREE.Vector3());
                shift.y = preBox.min.y;
                for (const [name, pos] of Object.entries(existingBundle.sockets)) {
                    existingBundle.sockets[name] = new THREE.Vector3(...pos).applyQuaternion(rotation)
                        .sub(shift).multiplyScalar(scaleFactor).toArray();
                }
                const primaryChassisNode = rootDynBodies[0]!.object;
                const addDriverSocket = (name: string, alias: string, fallback: THREE.Vector3) => {
                    if (gltf.scene.getObjectByName(name)) return;
                    const socket = new THREE.Object3D();
                    socket.name = name;
                    const authored = existingBundle.sockets[name] ?? existingBundle.sockets[alias];
                    const worldPosition = authored ? new THREE.Vector3(...authored) : fallback;
                    socket.position.copy(primaryChassisNode.worldToLocal(worldPosition));
                    primaryChassisNode.add(socket);
                    specs.push({ nodeName: name, extras: { socketId: name } });
                };
                addDriverSocket("Socket_DriverSeat", "driverSeat", new THREE.Vector3(0, sy * 0.42, sz * 0.02));
                addDriverSocket("Socket_DriverExit", "driverExit", new THREE.Vector3(sx * 0.5 + 0.65, Math.min(1, sy * 0.5), 0));
                applyOptionalScreenSocket(primaryChassisNode, specs);

                Object.assign(existingBundle.sockets, collectCanonicalSockets(gltf.scene).sockets);
                const glb = await exportVehicleAssembly(existingBundle, specs);
                const bundle = await loadGameGlb(glb);
                bundle.scene.updateMatrixWorld(true);
                const vBox = new THREE.Box3().setFromObject(bundle.scene);
                const vSize = vBox.getSize(new THREE.Vector3());
                return {
                    kind: "vehicle",
                    glb,
                    bundle,
                    sizeM: [vSize.x, vSize.y, vSize.z],
                    scaleApplied: scaleFactor,
                };
            }

            // Raw non-KHR vehicle `.glb`: wrap under dynamic KHR chassis body with box collider,
            // required driver sockets, optional screen socket, and engine tune metadata.
            const baseName = (gltf.scene.name || "Kolmo_vehicle").replace(/[^a-zA-Z0-9_.-]/g, "_");
            const vRoot = new THREE.Group();
            vRoot.name = `${baseName}_Root`;
            disposeTempRoot = vRoot;
            const chassisNode = new THREE.Group();
            chassisNode.name = `${baseName}_Chassis`;
            while (gltf.scene.children.length > 0) {
                chassisNode.add(gltf.scene.children[0]!);
            }
            if (gltf.scene instanceof THREE.Mesh) {
                chassisNode.add(gltf.scene.clone());
            }
            vRoot.add(chassisNode);

            const colNode = new THREE.Object3D();
            colNode.name = `${baseName}_ChassisCol`;
            colNode.position.set(0, r3(sy * 0.5), 0);
            chassisNode.add(colNode);

            const specs: KhrExportNodeSpec[] = [
                {
                    nodeName: chassisNode.name,
                    motion: {
                        mass: massKg,
                    },
                },
                {
                    nodeName: colNode.name,
                    collider: {
                        shape: { type: "box", size: [r3(sx), r3(sy), r3(sz)] },
                        friction: 0.55,
                        restitution: 0.08,
                    },
                },
            ];

            if (!chassisNode.getObjectByName("Socket_DriverSeat")) {
                const seat = new THREE.Object3D();
                seat.name = "Socket_DriverSeat";
                seat.position.set(0, r3(sy * 0.42), r3(sz * 0.02));
                chassisNode.add(seat);
                specs.push({ nodeName: seat.name, extras: { socketId: "Socket_DriverSeat" } });
            }
            if (!chassisNode.getObjectByName("Socket_DriverExit")) {
                const exit = new THREE.Object3D();
                exit.name = "Socket_DriverExit";
                exit.position.set(r3(sx * 0.5 + 0.65), r3(Math.min(1.0, sy * 0.5)), 0);
                chassisNode.add(exit);
                specs.push({ nodeName: exit.name, extras: { socketId: "Socket_DriverExit" } });
            }
            applyOptionalScreenSocket(chassisNode, specs);

            const glb = await exportVehicleGlb(vRoot, specs, sceneExtras);
            const bundle = await loadGameGlb(glb);
            bundle.scene.updateMatrixWorld(true);
            const vBox = new THREE.Box3().setFromObject(bundle.scene);
            const vSize = vBox.getSize(new THREE.Vector3());
            return {
                kind: "vehicle",
                glb,
                bundle,
                sizeM: [vSize.x, vSize.y, vSize.z],
                scaleApplied: scaleFactor,
            };
        }

        // Wrap scene children inside a clean KHR root body node for `handheld`, `building`, or `prop`
        const baseName = (gltf.scene.name || `Kolmo_${config.kind}`).replace(/[^a-zA-Z0-9_.-]/g, "_");
        const root = new THREE.Group();
        root.name = `${baseName}_Root`;
        disposeTempRoot = root;
        const bodyNode = new THREE.Group();
        bodyNode.name = `${baseName}_Body`;
        while (gltf.scene.children.length > 0) {
            bodyNode.add(gltf.scene.children[0]!);
        }
        if (gltf.scene instanceof THREE.Mesh) {
            bodyNode.add(gltf.scene.clone());
        }
        root.add(bodyNode);

        const meshNames: string[] = [];
        bodyNode.traverse((n) => {
            if (n instanceof THREE.Mesh) {
                n.name = `${baseName}_Mesh_${meshNames.length}`;
                meshNames.push(n.name);
            }
        });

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
            applyOptionalScreenSocket(bodyNode, specs);
            const glb = await exportKhrGlb(root, specs);
            const bundle = await loadGameGlb(glb);
            return { kind: "handheld", glb, bundle, sizeM: gate.sizeM, scaleApplied: scaleFactor };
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
            applyOptionalScreenSocket(bodyNode, specs);
            const glb = await exportKhrGlb(root, specs);
            const bundle = await loadGameGlb(glb);
            return { kind: "building", glb, bundle, sizeM: gate.sizeM, scaleApplied: scaleFactor };
        }

        // `prop`: dynamic convex-hull KHR rigid body
        const massKg = Math.max(0.5, config.massKg ?? Math.round(sx * sy * sz * 220 * 100) / 100);
        const specs: KhrExportNodeSpec[] = [
            {
                nodeName: bodyNode.name,
                motion: {
                    mass: massKg,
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
        applyOptionalScreenSocket(bodyNode, specs);
        const glb = await exportKhrGlb(root, specs);
        const bundle = await loadGameGlb(glb);
        return { kind: "prop", glb, bundle, sizeM: gate.sizeM, scaleApplied: scaleFactor };
    } finally {
        if (disposeTempRoot) {
            disposeObjectTree(disposeTempRoot, { disposeTextures: !preserveSharedTextures });
        }
        disposeObjectTree(gltf.scene, { disposeTextures: !preserveSharedTextures });
    }
}

/** One admission check for compiled drawings and loaded KHR assets. */
export function inspectGameAssembly(bundle: KolmoAssetBundle): Pick<GateBakeResult, "kind" | "sizeM"> {
    const gate = validateSiScene(bundle.scene, {min:0.01,max:2000});
    if (!gate.valid || !gate.sizeM.every(Number.isFinite)) throw Error(gate.issues.join(", ") || "Invalid dimensions");
    const names = new Set(bundle.bodies.map(b=>b.nodeName));
    if (!names.size || names.size !== bundle.bodies.length) throw Error("Missing or duplicate physics bodies");
    for (const body of bundle.bodies) {
        if (body.joint && !names.has(body.joint.connectedNodeName)) throw Error("Disconnected joint on "+body.nodeName);
    }
    const rig = bundle.wheels.length || bundle.propellers.length;
    const seat = bundle.socketPoses.Socket_DriverSeat ?? bundle.socketPoses.Socket_Seat_Driver;
    if (rig && seat && !bundle.socketPoses.Socket_DriverExit) {
        const chassis = bundle.bodies.find(b => !b.isKinematic && !b.joint && b.colliders.length && (b.mass ?? 0) > 0);
        if (chassis) {
            const signX = seat.position[0] >= 0 ? 1 : -1;
            const exitPos: [number, number, number] = [
                signX * (gate.sizeM[0] * 0.5 + 0.65),
                Math.max(0.2, seat.position[1]),
                seat.position[2],
            ];
            const exitNode = new THREE.Object3D();
            exitNode.name = "Socket_DriverExit";
            exitNode.position.copy(chassis.object.worldToLocal(new THREE.Vector3(...exitPos)));
            chassis.object.add(exitNode);
            bundle.sockets.Socket_DriverExit = exitPos;
            bundle.socketPoses.Socket_DriverExit = {
                name: "Socket_DriverExit",
                position: exitPos,
                quaternion: [0, 0, 0, 1],
                parentPartName: chassis.nodeName,
            };
        }
    }
    if (rig && (!seat || !bundle.socketPoses.Socket_DriverExit ||
        !bundle.bodies.some(b => !b.isKinematic && !b.joint && b.colliders.length && (b.mass ?? 0)>0)))
        throw Error("Vehicle needs a dynamic chassis, driver seat and exit");
    let skinned = false;
    bundle.scene.traverse(n => { if ((n as THREE.SkinnedMesh).isSkinnedMesh) skinned = true; });
    const kind = rig ? "vehicle" : skinned ? "character" : bundle.scene.userData.kolmoWorkshop?.domain === "Architecture" ? "building" : "prop";
    for (const link of bundle.joints ?? []) {
        if (!names.has(link.nodeName) || !names.has(link.connectedNodeName))
            throw Error("Disconnected joint on " + link.nodeName);
    }
    return { kind, sizeM: gate.sizeM };
}

/** Keep authored physics and transforms intact. Only unrigged input needs a fresh bake. */
export async function admitGameAsset(input: Uint8Array | ArrayBuffer, target?: GateBakeConfig): Promise<GateBakeResult> {
    const glb = toArrayBuffer(input);
    if (hasAuthoredPhysics(glb)) {
        const bundle = await loadGameGlb(glb);
        try {
            return { ...inspectGameAssembly(bundle), bundle, glb, scaleApplied: 1 };
        } catch (error) {
            disposeKhrBundle(bundle);
            throw error;
        }
    }
    if (target) return bakeGateAssetGlb(glb,target);
    const preview = await loadRawGatePreview(glb);
    const kind = preview.boneCount >= 12 ? "character" : "prop";
    disposeObjectTree(preview.scene,{disposeTextures:true});
    return bakeGateAssetGlb(glb,{kind});
}
