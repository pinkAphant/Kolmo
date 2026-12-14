import * as THREE from "three";
import {
    discoverHumanoidBones,
    generateHumanoidDrivingClip,
    generateHumanoidLocomotionClips,
} from "../humanoidClips.ts";
import { generateRiggedScaffoldPerson } from "./scaffold.ts";
import { buildCanonicalSiHumanoidSkeleton, stampCanonicalPersonSockets } from "./skeleton.ts";
import { computePersonAnthropometrics, resolvePersonRecipe } from "./types.ts";
import {
    buildWeldedGraph,
    extractBindPoseBodyTarget,
    transferWeightsViaBVH,
} from "./wardrobeFitter.ts";

/**
 * Auto-rigs any static, unrigged `[1, 1, 1]` SI character `THREE.Object3D` onto the canonical 55-bone
 * VRM humanoid skeleton via BVH surface skin-weight transfer, collapsing all 30 donor phalanges onto
 * `leftHand` / `rightHand` (`fingerToHandMap`) so static sculpted fingers never twist mid-phalange,
 * stamping all canonical `Socket_*` / `IK_*` sockets, and synthesizing all 7 `Ecctrl` locomotion clips
 * (+ `Driving_Loop`).
 */
export function autoRigStaticCharacterScene(
    sourceScene: THREE.Object3D,
    heightM?: number,
): THREE.Group {
    sourceScene.updateMatrixWorld(true);
    const srcMeshes: THREE.Mesh[] = [];
    sourceScene.traverse((o) => {
        if ((o as THREE.Mesh).isMesh && (o as THREE.Mesh).geometry) {
            srcMeshes.push(o as THREE.Mesh);
        }
    });
    if (srcMeshes.length === 0) {
        throw new Error("autoRigStaticCharacterScene: input scene contains zero meshes");
    }

    const rootInv = sourceScene.matrixWorld.clone().invert();
    const rawBox = new THREE.Box3();
    const v = new THREE.Vector3();
    for (const m of srcMeshes) {
        const rel = rootInv.clone().multiply(m.matrixWorld);
        const pos = m.geometry.getAttribute("position");
        for (let i = 0; i < pos.count; i++) {
            v.fromBufferAttribute(pos, i).applyMatrix4(rel);
            rawBox.expandByPoint(v);
        }
    }
    const rawSize = rawBox.getSize(new THREE.Vector3());
    const targetH = Math.max(0.5, Math.min(2.5, heightM ?? (rawSize.y > 0.2 ? rawSize.y : 1.75)));
    const scaleFactor = targetH / Math.max(1e-5, rawSize.y);
    const cx = 0.5 * (rawBox.min.x + rawBox.max.x);
    const cz = 0.5 * (rawBox.min.z + rawBox.max.z);
    const minY = rawBox.min.y;

    const normMat = new THREE.Matrix4()
        .makeScale(scaleFactor, scaleFactor, scaleFactor)
        .multiply(new THREE.Matrix4().makeTranslation(-cx, -minY, -cz));

    // Measure scan arm angle (`0` = T-pose, negative = A-pose) across both `|v.x|` arms
    let nearX = 0, nearY = 0, nearN = 0;
    let farX = 0, farY = 0, farN = 0;
    for (const m of srcMeshes) {
        const rel = normMat.clone().multiply(rootInv).multiply(m.matrixWorld);
        const pos = m.geometry.getAttribute("position");
        for (let i = 0; i < pos.count; i++) {
            v.fromBufferAttribute(pos, i).applyMatrix4(rel);
            const ax = Math.abs(v.x);
            if (v.y > targetH * 0.52 && v.y < targetH * 0.88 && ax > targetH * 0.09) {
                if (ax < targetH * 0.17) { nearX += ax; nearY += v.y; nearN++; }
                else if (ax > targetH * 0.25) { farX += ax; farY += v.y; farN++; }
            }
        }
    }
    let scanArmAngle = 0;
    if (nearN > 4 && farN > 4) {
        scanArmAngle = THREE.MathUtils.clamp(Math.atan2(farY / farN - nearY / nearN, farX / farN - nearX / nearN), -1.1, 0.35);
    }

    // Build [1, 1, 1] SI donor body + skeleton at exact target stature
    const recipe = resolvePersonRecipe({ heightM: targetH });
    const metrics = computePersonAnthropometrics(recipe);
    const donor = generateRiggedScaffoldPerson({ heightM: targetH });
    let donorTarget: ReturnType<typeof extractBindPoseBodyTarget> = null;

    try {
        // If the static character was sculpted in A-pose, pose donor arms to match before extracting BVH target
        if (Math.abs(scanArmAngle) > 0.08) {
            const lUp = donor.builtSkeleton.bones.leftUpperArm;
            const rUp = donor.builtSkeleton.bones.rightUpperArm;
            if (lUp) lUp.rotation.z = scanArmAngle;
            if (rUp) rUp.rotation.z = -scanArmAngle;
            donor.root.updateMatrixWorld(true);
            donor.mesh.skeleton.update();
            // Bake posed donor positions into donor geometry for accurate A-pose BVH weight lookup
            const dPos = donor.mesh.geometry.getAttribute("position") as THREE.BufferAttribute;
            const baked = new THREE.Vector3();
            for (let i = 0; i < dPos.count; i++) {
                donor.mesh.getVertexPosition(i, baked);
                dPos.setXYZ(i, baked.x, baked.y, baked.z);
            }
            dPos.needsUpdate = true;
        }

        donorTarget = extractBindPoseBodyTarget(donor.builtSkeleton.skeleton, [donor.mesh]);
        if (!donorTarget) {
            throw new Error("autoRigStaticCharacterScene: failed to build donor BVH target");
        }

        const outRoot = new THREE.Group();
        outRoot.name = sourceScene.name || "AutoRiggedPerson";
        outRoot.scale.set(1, 1, 1);

        // Build clean identity-quaternion canonical skeleton matching the scan's arm elevation angle
        const armDx = Math.cos(scanArmAngle);
        const armDy = Math.sin(scanArmAngle);
        const outBuilt = buildCanonicalSiHumanoidSkeleton(outRoot, metrics, armDx, armDy);
        outRoot.updateMatrixWorld(true);
        const outSkeleton = outBuilt.skeleton;

        for (let mi = 0; mi < srcMeshes.length; mi++) {
            const srcMesh = srcMeshes[mi]!;
            const geo = srcMesh.geometry.clone();
            const rel = normMat.clone().multiply(rootInv).multiply(srcMesh.matrixWorld);
            geo.applyMatrix4(rel);
            geo.computeVertexNormals();
            geo.computeBoundingBox();

            const posAttr = geo.getAttribute("position");
            const idxAttr = geo.getIndex();
            const graph = buildWeldedGraph(
                posAttr.array as ArrayLike<number>,
                idxAttr ? (idxAttr.array as ArrayLike<number>) : null,
                0.0004,
            );

            transferWeightsViaBVH(
                geo,
                posAttr.array as ArrayLike<number>,
                graph,
                donorTarget.full,
                donorTarget.boneCount,
                2,
                donorTarget.fingerToHandMap,
            );

            const mat = Array.isArray(srcMesh.material)
                ? srcMesh.material.map((mt) => mt.clone())
                : srcMesh.material.clone();
            const sm = new THREE.SkinnedMesh(geo, mat);
            sm.name = srcMesh.name || `AutoRiggedMesh_${mi}`;
            sm.scale.set(1, 1, 1);
            sm.castShadow = true;
            sm.receiveShadow = true;
            sm.frustumCulled = false;
            outRoot.add(sm);
            sm.bind(outSkeleton, outRoot.matrixWorld);
        }

        stampCanonicalPersonSockets(outRoot, outBuilt.bones, metrics);

        const bonesMap = discoverHumanoidBones(outRoot);
        if (bonesMap) {
            const clips = [
                ...generateHumanoidLocomotionClips(bonesMap),
                generateHumanoidDrivingClip(bonesMap),
            ];
            // Compensate continuous rest arm angle against humanoidClips' binary T-pose (0) / arms-down (-π/2)
            // assumption so intermediate A-pose arms (e.g. -32°) never double-drop into the torso.
            const assumedAngle = Math.abs(armDx) > Math.abs(armDy) * 1.15 ? 0 : -Math.PI * 0.5;
            const excessAngle = scanArmAngle - assumedAngle;
            if (Math.abs(excessAngle) > 1e-4) {
                const zAxis = new THREE.Vector3(0, 0, 1);
                const rLeft = new THREE.Quaternion().setFromAxisAngle(zAxis, excessAngle);
                const rLeftInv = rLeft.clone().invert();
                const rRight = new THREE.Quaternion().setFromAxisAngle(zAxis, -excessAngle);
                const rRightInv = rRight.clone().invert();
                const qTmp = new THREE.Quaternion();
                const lUpTrack = `${bonesMap.leftUpperArm?.name ?? "leftUpperArm"}.quaternion`;
                const rUpTrack = `${bonesMap.rightUpperArm?.name ?? "rightUpperArm"}.quaternion`;
                const lLoTrack = `${bonesMap.leftLowerArm?.name ?? "leftLowerArm"}.quaternion`;
                const rLoTrack = `${bonesMap.rightLowerArm?.name ?? "rightLowerArm"}.quaternion`;

                for (const clip of clips) {
                    for (const track of clip.tracks) {
                        const isLUp = track.name === lUpTrack;
                        const isRUp = track.name === rUpTrack;
                        const isLLo = track.name === lLoTrack;
                        const isRLo = track.name === rLoTrack;
                        if (!isLUp && !isRUp && !isLLo && !isRLo) continue;
                        const vals = track.values;
                        for (let i = 0; i < vals.length; i += 4) {
                            qTmp.set(vals[i]!, vals[i + 1]!, vals[i + 2]!, vals[i + 3]!);
                            if (isLUp) qTmp.multiply(rLeftInv);
                            else if (isRUp) qTmp.multiply(rRightInv);
                            else if (isLLo) qTmp.premultiply(rLeft).multiply(rLeftInv);
                            else qTmp.premultiply(rRight).multiply(rRightInv);
                            qTmp.normalize();
                            vals[i] = qTmp.x;
                            vals[i + 1] = qTmp.y;
                            vals[i + 2] = qTmp.z;
                            vals[i + 3] = qTmp.w;
                        }
                    }
                }
            }
            outRoot.animations = clips;
        }

        outRoot.updateMatrixWorld(true);
        return outRoot;
    } finally {
        donor.mesh.geometry.dispose();
        if (Array.isArray(donor.mesh.material)) {
            for (const m of donor.mesh.material) m.dispose();
        } else {
            donor.mesh.material.dispose();
        }
        if (donorTarget) {
            donorTarget.full.geo.dispose();
            donorTarget.noArms.geo.dispose();
            donorTarget.noHands.geo.dispose();
        }
    }
}
