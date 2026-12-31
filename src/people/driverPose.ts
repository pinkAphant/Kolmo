import * as THREE from "three";
import type { KolmoAssetBundle } from "../cad/bundle.ts";
import { solveTwoBoneIk } from "./ikSolver.ts";
import type { ActorIkRig } from "../Actor.tsx";
import { discoverHumanoidBones } from "../humanoidClips.ts";

/** Anatomical forward in rest space. A VRM head can have arbitrary local axes. */
export function fitDriverView(scene: THREE.Object3D) {
    const bones = discoverHumanoidBones(scene);
    const head = bones?.head;
    if (!head) return null;
    // Refresh ancestors first, then let SkinnedMesh.updateMatrixWorld recompute
    // bindMatrixInverse. Otherwise the first skin sample can apply spawn twice.
    scene.updateWorldMatrix(true, false);
    scene.updateMatrixWorld(true);
    const up = new THREE.Vector3(0, 1, 0).transformDirection(scene.matrixWorld);
    const left = bones.leftUpperLeg!.getWorldPosition(new THREE.Vector3()).sub(bones.rightUpperLeg!.getWorldPosition(new THREE.Vector3()));
    const forward = left.clone().cross(up).normalize();
    left.normalize();
    const origin = head.getWorldPosition(new THREE.Vector3());
    const face = new THREE.Vector3(), front = new THREE.Vector3();
    const headBones = new Set<THREE.Object3D>();
    head.traverse(n => headBones.add(n));
    let tip = -Infinity, plane = -Infinity;
    scene.traverse(obj => {
        const mesh = obj as THREE.SkinnedMesh;
        if (!mesh.isMesh) return;
        const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
        if (!position) return;
        const rigid = headBones.has(mesh);
        if (!rigid && (!mesh.isSkinnedMesh || !skinIndex || !skinWeight)) return;
        for (let i = 0; i < position.count; i++) {
            if (!rigid) {
                let w = 0;
                for (let j = 0; j < 4; j++) {
                    if (headBones.has(mesh.skeleton.bones[skinIndex.getComponent(i, j)])) w += skinWeight.getComponent(i, j);
                }
                if (w < 0.5) continue;
            }
            mesh.getVertexPosition(i, front).applyMatrix4(mesh.matrixWorld).sub(origin);
            const depth = front.dot(forward);
            plane = Math.max(plane, depth);
            if (Math.abs(front.dot(left)) < 0.035 && front.dot(up) >= -0.04 && front.dot(up) <= 0.13 && depth > tip) {
                tip = depth;
                face.copy(front);
            }
        }
    });
    if (!Number.isFinite(tip)) {
        tip = plane = 0.14;
        face.copy(forward).multiplyScalar(tip).addScaledVector(up, 0.065);
    }
    const pivot = new THREE.Object3D();
    pivot.name = "DriverEye";
    pivot.position.copy(head.worldToLocal(face.add(origin).addScaledVector(forward, plane - tip + 0.02)));
    head.add(pivot);
    return pivot;
}

export function styleAvatar(root: THREE.Object3D) {
    root.traverse(node => {
        const mesh = node as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.frustumCulled = false;
        for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
            if ("flatShading" in m) m.flatShading = true;
            if ("fog" in m) m.fog = false;
            if ("roughness" in m) m.roughness = 1;
            if ("metalness" in m) m.metalness = 0;
            m.needsUpdate = true;
        }
    });
}

const target = new THREE.Vector3(), pole = new THREE.Vector3(), base = new THREE.Vector3();
const frame = new THREE.Quaternion(), footWorld = new THREE.Quaternion(), inv = new THREE.Quaternion();
const ankleStart=new THREE.Vector3(), upright=new THREE.Vector3();
const sides = ["left", "right"] as const;

/** Keep the outside foot planted while the other clears the sill. The reverse
 * trajectory re-establishes ground contact before the capsule is released. */
export function placeFeet(
    rig: ActorIkRig,
    sockets: { left: THREE.Object3D | null; right: THREE.Object3D | null },
    mount: THREE.Object3D,
    progress: number,
    chassis: THREE.Object3D,
    vehicle?: KolmoAssetBundle,
) {
    const crossing = progress < 1;
    let road = Infinity;
    if (crossing && vehicle) {
        for (const wheel of vehicle.wheels) road = Math.min(road, wheel.position[1] - wheel.radius);
    }
    if (!Number.isFinite(road)) road = -0.64;
    chassis.getWorldQuaternion(inv);
    upright.set(0,1,0).applyQuaternion(inv);
    mount.getWorldQuaternion(frame);
    mount.getWorldPosition(base);
    for (const side of sides) {
        const hip = rig.bones[`${side}UpperLeg`], knee = rig.bones[`${side}LowerLeg`], ankle = rig.bones[`${side}Foot`];
        const socket = sockets[side];
        if (!hip || !knee || !ankle || !socket) continue;
        socket.getWorldPosition(target);
        target.addScaledVector(upright, 0.023);
        if (crossing) {
            const stride = side === "right" ? THREE.MathUtils.smoothstep(progress, .07, .72)
                : THREE.MathUtils.smoothstep(progress, .34, .96);
            ankle.getWorldPosition(ankleStart);
            chassis.worldToLocal(ankleStart);
            // Work in the car frame so banking and pitch carry both paths.
            ankleStart.y = road + .087 + .04 * THREE.MathUtils.smoothstep(progress, 0, .13);
            chassis.localToWorld(ankleStart);
            target.lerp(ankleStart, 1 - stride).addScaledVector(upright, .19 * Math.sin(Math.PI * stride));
        }
        pole.set(side === "left" ? 0.33 : -0.33, 0.48, 0.25).applyQuaternion(frame).add(base);
        const rest = rig.ankleRest[side];
        if (rest) ankle.quaternion.copy(rest);
        ankle.getWorldQuaternion(footWorld);
        solveTwoBoneIk(hip, knee, ankle, target, pole);
        ankle.quaternion.copy(knee.getWorldQuaternion(inv).invert().multiply(footWorld));
    }
}
