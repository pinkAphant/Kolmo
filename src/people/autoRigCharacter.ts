import * as THREE from "three";
import {
    discoverHumanoidBones,
    generateHumanoidDrivingClip,
    generateHumanoidLocomotionClips,
} from "../humanoidClips.ts";
import { generateRiggedScaffoldPerson } from "./scaffold.ts";
import { stampCanonicalPersonSockets } from "./skeleton.ts";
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

    // Measure scan arm angle (`0` = T-pose, negative = A-pose) to match donor bind skeleton
    let nearX = 0, nearY = 0, nearN = 0;
    let farX = 0, farY = 0, farN = 0;
    for (const m of srcMeshes) {
        const rel = normMat.clone().multiply(rootInv).multiply(m.matrixWorld);
        const pos = m.geometry.getAttribute("position");
        for (let i = 0; i < pos.count; i++) {
            v.fromBufferAttribute(pos, i).applyMatrix4(rel);
            if (v.y > targetH * 0.52 && v.y < targetH * 0.88 && v.x > targetH * 0.09) {
                if (v.x < targetH * 0.17) { nearX += v.x; nearY += v.y; nearN++; }
                else if (v.x > targetH * 0.25) { farX += v.x; farY += v.y; farN++; }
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

    const donorTarget = extractBindPoseBodyTarget(donor.builtSkeleton.skeleton, [donor.mesh]);
    if (!donorTarget) {
        throw new Error("autoRigStaticCharacterScene: failed to build donor BVH target");
    }

    const outRoot = new THREE.Group();
    outRoot.name = sourceScene.name || "AutoRiggedPerson";
    outRoot.scale.set(1, 1, 1);

    // Move donor root skeleton hierarchy (`hips`) onto `outRoot` and recalculate bind inverses
    const hipsBone = donor.builtSkeleton.bones.hips!;
    outRoot.add(hipsBone);
    outRoot.updateMatrixWorld(true);
    const outSkeleton = new THREE.Skeleton([...donor.builtSkeleton.orderedBones]);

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

    stampCanonicalPersonSockets(outRoot, donor.builtSkeleton.bones, metrics);

    const bonesMap = discoverHumanoidBones(outRoot);
    if (bonesMap) {
        outRoot.animations = [
            ...generateHumanoidLocomotionClips(bonesMap),
            generateHumanoidDrivingClip(bonesMap),
        ];
    }

    // Dispose temporary donor skin mesh
    donor.mesh.geometry.dispose();
    (donor.mesh.material as THREE.Material).dispose();
    donorTarget.full.geo.dispose();
    donorTarget.noArms.geo.dispose();
    donorTarget.noHands.geo.dispose();

    outRoot.updateMatrixWorld(true);
    return outRoot;
}
