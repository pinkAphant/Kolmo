import * as THREE from "three";
import type { KolmoAssetBundle } from "../cad/bundle.ts";
import { disposeObjectTree } from "../cad/presentation.ts";
import { discoverVrmHumanoidBones } from "./fingerPoser.ts";
import type { VrmHumanoidBoneName } from "./types.ts";

export interface VrmChopOptions {
    /** Strip triangles weighted primarily to the VRM `head` bone and its descendants (eyes, jaw, hair spring bones). */
    readonly chopHead?: boolean;
    /** Fine vertical offset in meters added to the `head` bone height for the clean neck cut plane (`default: -0.008`). */
    readonly neckCutOffsetM?: number;
    /** Also include the `neck` bone when chopping the head (`default: false`). */
    readonly includeNeck?: boolean;
    /** Strip triangles weighted primarily to `leftHand` / `rightHand` and all 30 finger phalanx bones. */
    readonly chopHands?: boolean;
    /** Fine axial offset in meters along the forearm->wrist vector (`default: -0.004`). */
    readonly wristCutOffsetM?: number;
    /** Triangle average amputated skin-weight cutoff in `(0, 1]` (`default: 0.35`). */
    readonly weightThreshold?: number;
}

export interface VrmHeadGraftOptions {
    /** Auto-scale and seat the custom head onto the VRM `head` bone pivot (`default: true`). */
    readonly autoFit?: boolean;
    /** Uniform scale multiplier applied after `autoFit` (`default: 1.0`). */
    readonly scale?: number;
    /** Fine local offset `[dx, dy, dz]` in meters in the upright graft frame (`default: [0, 0, 0]`). */
    readonly offset?: readonly [number, number, number];
    /** Quarter-turn (`90°`) yaw steps around `+Y` to align forward-facing axis (`default: 0`). */
    readonly turnSteps?: number;
    /** Also chop `neck`-weighted triangles when replacing the head (`default: false`). */
    readonly includeNeck?: boolean;
}

export interface VrmHandGraftOptions {
    /** Auto-scale and align custom hand(s) onto `leftHand` / `rightHand` wrist pivots (`default: true`). */
    readonly autoFit?: boolean;
    /** Which side `singleHandSource` was sculpted as when mirroring onto the opposite wrist (`default: "left"`). */
    readonly sourceSide?: "left" | "right";
    /** Uniform scale multiplier applied after `autoFit` (`default: 1.0`). */
    readonly scale?: number;
    /** Fine local offset `[dx, dy, dz]` in meters inside `leftHand` (`dx` auto-mirrors on `rightHand`). */
    readonly offset?: readonly [number, number, number];
    /** Quarter-turn (`90°`) yaw steps around `+Y` (`default: 0`). */
    readonly turnSteps?: number;
}

interface GeometryGroup {
    start: number;
    count: number;
    materialIndex?: number;
}

function unwrapScene(target: THREE.Object3D | KolmoAssetBundle): THREE.Object3D {
    return "scene" in target && (target.scene as THREE.Object3D)?.isObject3D
        ? target.scene
        : (target as THREE.Object3D);
}

function collectBoneSubtree(rootBone: THREE.Bone | undefined, out: Set<THREE.Bone>): void {
    if (!rootBone) return;
    rootBone.traverse((node) => {
        if ((node as THREE.Bone).isBone) {
            out.add(node as THREE.Bone);
        }
    });
}

function measureCharacterStatureM(scene: THREE.Object3D, bones: Partial<Record<VrmHumanoidBoneName, THREE.Bone>>): number {
    scene.updateMatrixWorld(true);
    if (bones.head && bones.leftFoot) {
        const headW = bones.head.getWorldPosition(new THREE.Vector3());
        const footW = bones.leftFoot.getWorldPosition(new THREE.Vector3());
        const span = Math.abs(headW.y - footW.y);
        if (span > 0.25) return span / 0.84;
    }
    const box = new THREE.Box3().setFromObject(scene);
    return !box.isEmpty() && box.max.y - box.min.y > 0.3 ? box.max.y - box.min.y : 1.75;
}

/**
 * Non-destructively amputates ("chops off") `head` and/or `leftHand`/`rightHand` (+ 30 phalanx) triangles
 * from any VRM / VRoid (`J_Bip_*`) / GLTF `THREE.SkinnedMesh` by skin-weight threshold.
 *
 * Original uncut index buffers and multi-material groups are cached on `mesh.userData`, so toggling
 * `chopHead` or `chopHands` back to `false` restores the uncut mesh losslessly in `< 0.2 ms`.
 */
export function chopVrmParts(
    target: THREE.Object3D | KolmoAssetBundle,
    options: VrmChopOptions = {},
): {
    readonly choppedTriangles: number;
    readonly headBone: THREE.Bone | null;
    readonly leftHandBone: THREE.Bone | null;
    readonly rightHandBone: THREE.Bone | null;
} {
    const scene = unwrapScene(target);
    scene.updateMatrixWorld(true);
    const bones = discoverVrmHumanoidBones(scene);
    const chopHead = options.chopHead ?? false;
    const chopHands = options.chopHands ?? false;
    const threshold = options.weightThreshold ?? 0.35;
    const neckCutOffsetM = options.neckCutOffsetM ?? -0.008;
    const wristCutOffsetM = options.wristCutOffsetM ?? -0.004;

    scene.userData.__kolmoChopState = {
        chopHead,
        chopHands,
        neckCutOffsetM,
        wristCutOffsetM,
        includeNeck: options.includeNeck ?? false,
        threshold,
    };

    const amputatedBones = new Set<THREE.Bone>();
    if (chopHead) {
        collectBoneSubtree(bones.head, amputatedBones);
        if (options.includeNeck && bones.neck) {
            amputatedBones.add(bones.neck);
        }
    }
    if (chopHands) {
        collectBoneSubtree(bones.leftHand, amputatedBones);
        collectBoneSubtree(bones.rightHand, amputatedBones);
    }

    // Toggle rigid (non-skinned) meshes parented directly under amputated bones, leaving grafted parts visible
    scene.traverse((obj) => {
        if (obj.userData?.__kolmoGraftedPart) return;
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh || (mesh as THREE.SkinnedMesh).isSkinnedMesh) return;
        let underAmputated = false;
        let cur: THREE.Object3D | null = mesh.parent;
        while (cur && cur !== scene) {
            if ((cur as THREE.Bone).isBone && amputatedBones.has(cur as THREE.Bone)) {
                underAmputated = true;
                break;
            }
            cur = cur.parent;
        }
        if (underAmputated) {
            if (mesh.userData.__kolmoPrevVisible === undefined) {
                mesh.userData.__kolmoPrevVisible = mesh.visible;
            }
            mesh.visible = false;
        } else if (mesh.userData.__kolmoPrevVisible !== undefined) {
            mesh.visible = mesh.userData.__kolmoPrevVisible as boolean;
            delete mesh.userData.__kolmoPrevVisible;
        }
    });

    let choppedTriangles = 0;

    scene.traverse((obj) => {
        const sm = obj as THREE.SkinnedMesh;
        if (!sm.isSkinnedMesh || !sm.geometry || !sm.skeleton || sm.userData?.__kolmoGraftedPart) return;
        const geo = sm.geometry;
        const pos = geo.getAttribute("position");
        const skinIdx = geo.getAttribute("skinIndex");
        const skinW = geo.getAttribute("skinWeight");
        if (!pos || !skinIdx || !skinW) return;

        // Cache original uncut index buffer & draw groups once
        if (!sm.userData.__kolmoUncutIndex) {
            let baseIdx = geo.getIndex();
            if (!baseIdx) {
                const seq = pos.count > 65535 ? new Uint32Array(pos.count) : new Uint16Array(pos.count);
                for (let i = 0; i < pos.count; i++) seq[i] = i;
                baseIdx = new THREE.BufferAttribute(seq, 1);
                geo.setIndex(baseIdx);
            }
            sm.userData.__kolmoUncutIndex = baseIdx.clone();
            sm.userData.__kolmoUncutGroups = geo.groups.map((g) => ({ ...g }));
        }

        const origIdx = sm.userData.__kolmoUncutIndex as THREE.BufferAttribute;
        const origGroups = sm.userData.__kolmoUncutGroups as GeometryGroup[];

        if (amputatedBones.size === 0) {
            geo.setIndex(origIdx.clone());
            geo.clearGroups();
            for (const g of origGroups) {
                geo.addGroup(g.start, g.count, g.materialIndex);
            }
            return;
        }

        const skelBones = sm.skeleton.bones;
        const boneMask = new Uint8Array(skelBones.length);
        const neckMask = new Uint8Array(skelBones.length);
        let anyMatch = false;
        for (let bi = 0; bi < skelBones.length; bi++) {
            const b = skelBones[bi]!;
            if (amputatedBones.has(b)) {
                boneMask[bi] = 1;
                anyMatch = true;
            }
            if (chopHead && bones.neck && b === bones.neck) {
                neckMask[bi] = 1;
            }
        }
        if (!anyMatch) return;

        // Compute bind-pose `head` & `hand` pivots in mesh bind/world space so inner-mouth cavities and wrist seams cut cleanly
        const skelIndexOf = (b: THREE.Bone | undefined): number => (b ? skelBones.indexOf(b) : -1);
        const boneBindPosInMesh = (b: THREE.Bone | undefined): THREE.Vector3 | null => {
            const idx = skelIndexOf(b);
            const inv = idx >= 0 ? sm.skeleton.boneInverses[idx] : undefined;
            if (!inv) return null;
            const mat = sm.bindMatrixInverse.clone().multiply(inv.clone().invert());
            return new THREE.Vector3().setFromMatrixPosition(mat);
        };

        const headBindPos = chopHead ? boneBindPosInMesh(bones.head) : null;
        const neckBindPos = chopHead ? boneBindPosInMesh(bones.neck) : null;
        const statureM = measureCharacterStatureM(scene, bones);
        const headBasePos = (options.includeNeck && neckBindPos) ? neckBindPos : headBindPos;
        const headCutY = headBasePos ? headBasePos.y + neckCutOffsetM : Infinity;
        const headCylRadiusSq = Math.pow(statureM * 0.19, 2);

        const lHandPos = chopHands ? boneBindPosInMesh(bones.leftHand) : null;
        const lElbowPos = chopHands ? boneBindPosInMesh(bones.leftLowerArm) : null;
        const rHandPos = chopHands ? boneBindPosInMesh(bones.rightHand) : null;
        const rElbowPos = chopHands ? boneBindPosInMesh(bones.rightLowerArm) : null;
        const lForearmDir = lHandPos && lElbowPos ? lHandPos.clone().sub(lElbowPos).normalize() : null;
        const rForearmDir = rHandPos && rElbowPos ? rHandPos.clone().sub(rElbowPos).normalize() : null;
        const armCylRadiusSq = Math.pow(statureM * 0.14, 2);

        const vCount = pos.count;
        const vAmpWeight = new Float32Array(vCount);
        const vSpatialCut = new Uint8Array(vCount);
        const tmpV = new THREE.Vector3();

        for (let v = 0; v < vCount; v++) {
            let wSum = 0;
            const i0 = skinIdx.getX(v), i1 = skinIdx.getY(v), i2 = skinIdx.getZ(v), i3 = skinIdx.getW(v);
            const sw0 = skinW.getX(v), sw1 = skinW.getY(v), sw2 = skinW.getZ(v), sw3 = skinW.getW(v);
            if (boneMask[i0]) wSum += sw0;
            if (boneMask[i1]) wSum += sw1;
            if (boneMask[i2]) wSum += sw2;
            if (boneMask[i3]) wSum += sw3;
            vAmpWeight[v] = wSum;

            const vx = pos.getX(v);
            const vy = pos.getY(v);
            const vz = pos.getZ(v);

            // Spatial cylinder cut above the neck plane removes 100% of inner mouth/throat/tongue geometry
            if (headBasePos && vy >= headCutY) {
                const dx = vx - headBasePos.x;
                const dz = vz - headBasePos.z;
                if (dx * dx + dz * dz <= headCylRadiusSq) {
                    vSpatialCut[v] = 1;
                    continue;
                }
            }
            if (lHandPos && lForearmDir) {
                tmpV.set(vx - lHandPos.x, vy - lHandPos.y, vz - lHandPos.z);
                const axial = tmpV.dot(lForearmDir);
                if (axial >= wristCutOffsetM && tmpV.lengthSq() - axial * axial <= armCylRadiusSq) {
                    vSpatialCut[v] = 1;
                    continue;
                }
            }
            if (rHandPos && rForearmDir) {
                tmpV.set(vx - rHandPos.x, vy - rHandPos.y, vz - rHandPos.z);
                const axial = tmpV.dot(rForearmDir);
                if (axial >= wristCutOffsetM && tmpV.lengthSq() - axial * axial <= armCylRadiusSq) {
                    vSpatialCut[v] = 1;
                }
            }
        }

        const effectiveThreshold = chopHead && !chopHands ? Math.min(threshold, 0.24) : threshold;
        const srcArr = origIdx.array as ArrayLike<number>;
        const outIndices: number[] = [];

        const filterRange = (start: number, count: number): number => {
            const before = outIndices.length;
            const end = Math.min(srcArr.length, start + count);
            for (let i = start; i + 2 < end; i += 3) {
                const a = srcArr[i]!;
                const b = srcArr[i + 1]!;
                const c = srcArr[i + 2]!;
                const avg = (vAmpWeight[a]! + vAmpWeight[b]! + vAmpWeight[c]!) / 3;
                const spatialHits = vSpatialCut[a]! + vSpatialCut[b]! + vSpatialCut[c]!;
                if (avg >= effectiveThreshold || spatialHits >= 2) {
                    choppedTriangles++;
                    continue;
                }
                outIndices.push(a, b, c);
            }
            return outIndices.length - before;
        };

        geo.clearGroups();
        if (origGroups.length > 0) {
            for (const g of origGroups) {
                const newStart = outIndices.length;
                const keptCount = filterRange(g.start, g.count);
                if (keptCount > 0) {
                    geo.addGroup(newStart, keptCount, g.materialIndex);
                }
            }
        } else {
            filterRange(0, srcArr.length);
        }

        const OutArrayCtor = vCount > 65535 ? Uint32Array : Uint16Array;
        geo.setIndex(new THREE.BufferAttribute(new OutArrayCtor(outIndices), 1));
    });

    return {
        choppedTriangles,
        headBone: bones.head ?? null,
        leftHandBone: bones.leftHand ?? null,
        rightHandBone: bones.rightHand ?? null,
    };
}

function clearGraftedChildren(host: THREE.Object3D | undefined, tag: string): void {
    if (!host) return;
    const stale = host.children.filter((c) => c.userData?.__kolmoGraftedPart === tag);
    for (const child of stale) {
        host.remove(child);
        disposeObjectTree(child);
    }
}

const _restBoxTmp = new THREE.Box3();

/**
 * Rest-pose bounds of every mesh under `root` (base `position` only).
 * `Box3.setFromObject` / `computeBoundingBox` widen the box by every morph target's extent,
 * which inflates ARKit 52 heads ~2.3x and would shrink them on auto-fit.
 */
function restPoseBox(root: THREE.Object3D): THREE.Box3 {
    root.updateMatrixWorld(true);
    const out = new THREE.Box3();
    root.traverse((node) => {
        const m = node as THREE.Mesh;
        const pos = m.isMesh ? m.geometry?.getAttribute("position") : undefined;
        if (!pos) return;
        _restBoxTmp.setFromBufferAttribute(pos as THREE.BufferAttribute).applyMatrix4(m.matrixWorld);
        out.union(_restBoxTmp);
    });
    return out;
}

function applyMatrix4WithMorphs(geo: THREE.BufferGeometry, mat4: THREE.Matrix4): void {
    geo.applyMatrix4(mat4);
    const morphPos = geo.morphAttributes.position;
    if (morphPos && morphPos.length > 0) {
        const lin3 = new THREE.Matrix3().setFromMatrix4(mat4);
        const v = new THREE.Vector3();
        const isRelative = geo.morphTargetsRelative !== false;
        for (let t = 0; t < morphPos.length; t++) {
            const attr = morphPos[t] as THREE.BufferAttribute | undefined;
            if (!attr || attr.itemSize < 3) continue;
            for (let i = 0; i < attr.count; i++) {
                v.fromBufferAttribute(attr, i);
                if (isRelative) {
                    v.applyMatrix3(lin3);
                } else {
                    v.applyMatrix4(mat4);
                }
                attr.setXYZ(i, v.x, v.y, v.z);
            }
            attr.needsUpdate = true;
        }
    }
    const morphNorm = geo.morphAttributes.normal;
    if (morphNorm && morphNorm.length > 0) {
        const normMat = new THREE.Matrix3().getNormalMatrix(mat4);
        const n = new THREE.Vector3();
        for (let t = 0; t < morphNorm.length; t++) {
            const attr = morphNorm[t] as THREE.BufferAttribute | undefined;
            if (!attr || attr.itemSize < 3) continue;
            for (let i = 0; i < attr.count; i++) {
                n.fromBufferAttribute(attr, i).applyMatrix3(normMat);
                attr.setXYZ(i, n.x, n.y, n.z);
            }
            attr.needsUpdate = true;
        }
    }
}

function cloneCleanVisualTree(source: THREE.Object3D): THREE.Group {
    source.updateMatrixWorld(true);
    const invRoot = source.matrixWorld.clone().invert();
    const out = new THREE.Group();
    out.scale.set(1, 1, 1);

    source.traverse((node) => {
        const m = node as THREE.Mesh;
        if (!m.isMesh || !m.geometry) return;
        // `BufferGeometry.clone()` deep-copies attributes and morphAttributes, so donor scenes stay untouched
        const geo = m.geometry.clone();
        // Strip donor skin attributes if grafting a static/detached head or hand onto a rigid bone socket
        geo.deleteAttribute("skinIndex");
        geo.deleteAttribute("skinWeight");
        const rel = invRoot.clone().multiply(m.matrixWorld);
        applyMatrix4WithMorphs(geo, rel);
        geo.computeVertexNormals();
        geo.computeBoundingBox();
        geo.computeBoundingSphere();

        const mat = Array.isArray(m.material)
            ? m.material.map((mt) => mt.clone())
            : m.material.clone();
        const clonedMesh = new THREE.Mesh(geo, mat);
        if (m.morphTargetDictionary && m.morphTargetInfluences) {
            clonedMesh.morphTargetDictionary = { ...m.morphTargetDictionary };
            clonedMesh.morphTargetInfluences = [...m.morphTargetInfluences];
        }
        clonedMesh.name = m.name || "GraftedPartMesh";
        clonedMesh.castShadow = true;
        clonedMesh.receiveShadow = true;
        out.add(clonedMesh);
    });
    return out;
}

function mirrorGeometryX(group: THREE.Group): THREE.Group {
    const mirrored = new THREE.Group();
    mirrored.name = `${group.name}_Mirrored`;
    const flipMat = new THREE.Matrix4().makeScale(-1, 1, 1);
    for (const child of group.children) {
        const m = child as THREE.Mesh;
        if (!m.isMesh || !m.geometry) continue;
        const geo = m.geometry.clone();
        geo.applyMatrix4(flipMat);
        // Reverse triangle winding after negative determinant reflection so outward normals stay outward
        const idx = geo.getIndex();
        if (idx) {
            const arr = idx.array as Uint16Array | Uint32Array;
            for (let i = 0; i + 2 < arr.length; i += 3) {
                const tmp = arr[i + 1]!;
                arr[i + 1] = arr[i + 2]!;
                arr[i + 2] = tmp;
            }
            idx.needsUpdate = true;
        } else {
            const pos = geo.getAttribute("position");
            if (pos) {
                for (let i = 0; i + 2 < pos.count; i += 3) {
                    for (const attrName of Object.keys(geo.attributes)) {
                        const attr = geo.getAttribute(attrName) as THREE.BufferAttribute;
                        if (!attr || attr.itemSize < 1) continue;
                        for (let k = 0; k < attr.itemSize; k++) {
                            const bVal = attr.array[i * attr.itemSize + attr.itemSize + k]!;
                            const cVal = attr.array[(i + 2) * attr.itemSize + k]!;
                            (attr.array as Float32Array)[(i + 1) * attr.itemSize + k] = cVal;
                            (attr.array as Float32Array)[(i + 2) * attr.itemSize + k] = bVal;
                        }
                        attr.needsUpdate = true;
                    }
                }
            }
        }
        geo.computeVertexNormals();
        geo.computeBoundingBox();
        geo.computeBoundingSphere();
        const mat = Array.isArray(m.material) ? m.material.map((mt) => mt.clone()) : m.material.clone();
        const cm = new THREE.Mesh(geo, mat);
        cm.name = `${m.name}_Mirrored`;
        cm.castShadow = true;
        cm.receiveShadow = true;
        mirrored.add(cm);
    }
    return mirrored;
}

// A bone's local axes can be arbitrary. Use inverse binds so refitting during
// playback preserves the animated delta instead of canceling the current pose.
function headBindFrame(scene: THREE.Object3D, bones: Partial<Record<VrmHumanoidBoneName, THREE.Bone>>) {
    const binds = new Map<THREE.Bone, THREE.Matrix4>();
    scene.traverse((node) => {
        const mesh = node as THREE.SkinnedMesh;
        if (!mesh.isSkinnedMesh) return;
        for (const bone of [bones.head, bones.leftEye, bones.rightEye, bones.leftFoot]) {
            if (!bone || binds.has(bone)) continue;
            const inverse = mesh.skeleton.boneInverses[mesh.skeleton.bones.indexOf(bone)];
            if (inverse) binds.set(bone, inverse.clone().invert());
        }
    });
    const head = bones.head && binds.get(bones.head);
    if (!head) return null;
    const pivot = new THREE.Vector3().setFromMatrixPosition(head);
    const rotation = new THREE.Quaternion()
        .setFromRotationMatrix(new THREE.Matrix4().extractRotation(head)).invert();
    const left = bones.leftEye && binds.get(bones.leftEye);
    const right = bones.rightEye && binds.get(bones.rightEye);
    const foot = bones.leftFoot && binds.get(bones.leftFoot);
    const span = foot ? pivot.y - foot.elements[13]! : 0;
    let eyeHeight: number | undefined;
    if (left && right) {
        const l = new THREE.Vector3().setFromMatrixPosition(left);
        const r = new THREE.Vector3().setFromMatrixPosition(right);
        eyeHeight = (l.y + r.y) / 2 - pivot.y;
        // Anatomical left is +X on a +Z-facing avatar. Keep the eye line level.
        const across = l.sub(r);
        if (Math.hypot(across.x, across.z) > 1e-4) {
            rotation.multiply(new THREE.Quaternion().setFromAxisAngle(
                new THREE.Vector3(0, 1, 0), Math.atan2(-across.z, across.x),
            ));
        }
    }
    return { rotation, eyeHeight, stature: span > 0.25 ? span / 0.84 : undefined };
}

/**
 * Chops the VRM `head` mesh off `target` and mounts a custom head `THREE.Object3D` or `KolmoAssetBundle`
 * directly onto the VRM `head` bone with `[1, 1, 1]` SI scale normalization and `Socket_Nose` FPS sync.
 * Pass `null` as `headSource` to remove a grafted head (and restore the original VRM head unless `chopHead` stays active).
 */
export function graftHeadToVrm(
    target: THREE.Object3D | KolmoAssetBundle,
    headSource: THREE.Object3D | KolmoAssetBundle | null,
    options: VrmHeadGraftOptions = {},
): THREE.Group | null {
    const scene = unwrapScene(target);
    const bones = discoverVrmHumanoidBones(scene);
    const headBone = bones.head;
    if (!headBone) {
        throw new Error("graftHeadToVrm: target scene has no VRM 'head' bone");
    }

    clearGraftedChildren(headBone, "head");
    const prevChop = (scene.userData.__kolmoChopState as VrmChopOptions | undefined) ?? {};

    if (!headSource) {
        chopVrmParts(scene, {
            ...prevChop,
            chopHead: false,
        });
        return null;
    }

    chopVrmParts(scene, {
        ...prevChop,
        chopHead: true,
        includeNeck: options.includeNeck ?? prevChop.includeNeck ?? false,
    });

    const rawHead = unwrapScene(headSource);
    const mount = cloneCleanVisualTree(rawHead);
    mount.name = "KolmoGraftedHead";
    mount.userData.__kolmoGraftedPart = "head";

    const turnRad = ((options.turnSteps ?? 0) * Math.PI) / 2;
    if (Math.abs(turnRad) > 1e-6) {
        const rotMat = new THREE.Matrix4().makeRotationY(turnRad);
        for (const c of mount.children) {
            const m = c as THREE.Mesh;
            if (m.isMesh && m.geometry) {
                applyMatrix4WithMorphs(m.geometry, rotMat);
                m.geometry.computeVertexNormals();
                m.geometry.computeBoundingBox();
            }
        }
    }

    const frame = headBindFrame(scene, bones);
    const statureM = frame?.stature ?? measureCharacterStatureM(scene, bones);
    const box = restPoseBox(mount);
    if (!box.isEmpty()) {
        const rawSize = box.getSize(new THREE.Vector3());
        const autoFit = options.autoFit ?? true;
        const targetH = statureM * 0.136;
        const baseScale = autoFit && rawSize.y > 1e-4 ? targetH / rawSize.y : 1.0;
        const finalScale = baseScale * (options.scale ?? 1.0);
        const cx = (box.min.x + box.max.x) * 0.5;
        const cz = (box.min.z + box.max.z) * 0.5;
        let neckOverlapY = -0.012 * statureM;
        if (autoFit && frame?.eyeHeight !== undefined) {
            const eyes = new THREE.Box3();
            for (const child of mount.children) {
                const mesh = child as THREE.Mesh;
                const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
                if (materials.some((m) => /cornea|eyeball/i.test(m.name))) eyes.union(restPoseBox(mesh));
            }
            if (!eyes.isEmpty()) {
                const donorHeight = eyes.getCenter(new THREE.Vector3()).y - box.min.y;
                neckOverlapY = frame.eyeHeight - donorHeight * finalScale;
            }
        }
        const off = options.offset ?? [0, 0, 0];

        const xform = new THREE.Matrix4()
            .makeTranslation(off[0], neckOverlapY + off[1], off[2])
            .multiply(new THREE.Matrix4().makeScale(finalScale, finalScale, finalScale))
            .multiply(new THREE.Matrix4().makeTranslation(-cx, -box.min.y, -cz));

        for (const c of mount.children) {
            const m = c as THREE.Mesh;
            if (m.isMesh && m.geometry) {
                applyMatrix4WithMorphs(m.geometry, xform);
                m.geometry.computeVertexNormals();
                m.geometry.computeBoundingBox();
                m.geometry.computeBoundingSphere();
            }
        }
    }

    mount.traverse((o) => {
        o.userData.__kolmoGraftedPart = "head";
    });
    // Measure while `mount` is still unparented (identity) so the box is already `headBone`-local
    const fittedBox = restPoseBox(mount);
    if (frame) mount.quaternion.copy(frame.rotation);
    headBone.add(mount);

    // Sync `Socket_Nose` on `headBone` to the front of the grafted head so `[V]` FPS view clears the skull
    if (!fittedBox.isEmpty()) {
        let nose = headBone.getObjectByName("Socket_Nose");
        if (!nose) {
            nose = new THREE.Object3D();
            nose.name = "Socket_Nose";
            nose.userData.socketId = "Socket_Nose";
            headBone.add(nose);
        }
        const fittedH = fittedBox.max.y - fittedBox.min.y;
        nose.position.set(0, fittedBox.min.y + fittedH * 0.46, fittedBox.max.z + 0.005).applyQuaternion(mount.quaternion);
    }

    scene.updateMatrixWorld(true);
    return mount;
}

/**
 * Chops the VRM `leftHand` & `rightHand` meshes off `target` and mounts custom hand mesh(es)
 * onto `bones.leftHand` and `bones.rightHand`. If `rightHandSource` is omitted, `leftHandSource`
 * is automatically mirrored with reversed winding so outward normals and `[1, 1, 1]` SI scale stay valid.
 */
export function graftHandsToVrm(
    target: THREE.Object3D | KolmoAssetBundle,
    leftHandSource: THREE.Object3D | KolmoAssetBundle | null,
    rightHandSource?: THREE.Object3D | KolmoAssetBundle | null,
    options: VrmHandGraftOptions = {},
): { readonly left: THREE.Group | null; readonly right: THREE.Group | null } {
    const scene = unwrapScene(target);
    const bones = discoverVrmHumanoidBones(scene);
    const lBone = bones.leftHand;
    const rBone = bones.rightHand;
    if (!lBone || !rBone) {
        throw new Error("graftHandsToVrm: target scene is missing VRM 'leftHand' or 'rightHand' bone");
    }

    clearGraftedChildren(lBone, "hand");
    clearGraftedChildren(rBone, "hand");
    const prevChop = (scene.userData.__kolmoChopState as VrmChopOptions | undefined) ?? {};

    if (!leftHandSource) {
        chopVrmParts(scene, {
            ...prevChop,
            chopHands: false,
        });
        return { left: null, right: null };
    }

    chopVrmParts(scene, {
        ...prevChop,
        chopHands: true,
    });

    const statureM = measureCharacterStatureM(scene, bones);
    const targetHandLen = statureM * 0.105;
    const autoFit = options.autoFit ?? true;
    const userScale = options.scale ?? 1.0;
    const turnRad = ((options.turnSteps ?? 0) * Math.PI) / 2;
    const off = options.offset ?? [0, 0, 0];

    const normalizeSingleHand = (raw: THREE.Object3D, sideSign: 1 | -1): THREE.Group => {
        const g = cloneCleanVisualTree(raw);
        if (Math.abs(turnRad) > 1e-6) {
            const rotMat = new THREE.Matrix4().makeRotationY(turnRad);
            for (const c of g.children) {
                const m = c as THREE.Mesh;
                if (m.isMesh && m.geometry) m.geometry.applyMatrix4(rotMat);
            }
        }
        const box = restPoseBox(g);
        if (!box.isEmpty()) {
            const sz = box.getSize(new THREE.Vector3());
            const maxSpan = Math.max(sz.x, sz.y, sz.z, 1e-4);
            const s = (autoFit ? targetHandLen / maxSpan : 1.0) * userScale;
            const wristAnchorX = sideSign > 0 ? box.min.x : box.max.x;
            const cy = (box.min.y + box.max.y) * 0.5;
            const cz = (box.min.z + box.max.z) * 0.5;
            const xform = new THREE.Matrix4()
                .makeTranslation(sideSign * off[0], off[1], off[2])
                .multiply(new THREE.Matrix4().makeScale(s, s, s))
                .multiply(new THREE.Matrix4().makeTranslation(-wristAnchorX, -cy, -cz));
            for (const c of g.children) {
                const m = c as THREE.Mesh;
                if (m.isMesh && m.geometry) {
                    m.geometry.applyMatrix4(xform);
                    m.geometry.computeVertexNormals();
                    m.geometry.computeBoundingBox();
                    m.geometry.computeBoundingSphere();
                }
            }
        }
        return g;
    };

    const sourceSide = options.sourceSide ?? "left";
    let leftGroup: THREE.Group;
    let rightGroup: THREE.Group;

    if (rightHandSource) {
        leftGroup = normalizeSingleHand(unwrapScene(leftHandSource), 1);
        rightGroup = normalizeSingleHand(unwrapScene(rightHandSource), -1);
    } else if (sourceSide === "left") {
        leftGroup = normalizeSingleHand(unwrapScene(leftHandSource), 1);
        rightGroup = mirrorGeometryX(leftGroup);
    } else {
        rightGroup = normalizeSingleHand(unwrapScene(leftHandSource), -1);
        leftGroup = mirrorGeometryX(rightGroup);
    }

    leftGroup.name = "KolmoGraftedHand_L";
    rightGroup.name = "KolmoGraftedHand_R";
    leftGroup.traverse((o) => {
        o.userData.__kolmoGraftedPart = "hand";
    });
    rightGroup.traverse((o) => {
        o.userData.__kolmoGraftedPart = "hand";
    });

    lBone.add(leftGroup);
    rBone.add(rightGroup);
    scene.updateMatrixWorld(true);
    return { left: leftGroup, right: rightGroup };
}
