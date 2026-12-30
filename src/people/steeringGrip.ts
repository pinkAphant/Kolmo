import { Matrix4, Quaternion, Vector3, type Bone, type Object3D } from "three";
import { VRM_DIGIT_MAP } from "./fingerPoser.ts";
import { solveTwoBoneIk } from "./ikSolver.ts";
import type { ActorIkRig } from "../Actor.tsx";

// Calibrate in the bind pose. Imported VRM fingers can point along a different
// local axis on every bone, even between the two hands of the same character.
export function steeringGrip(bones: ActorIkRig["bones"], side: "left" | "right") {
    const hand = bones[`${side}Hand`], upper = bones[`${side}UpperArm`], lower = bones[`${side}LowerArm`];
    const index = bones[`${side}IndexProximal`], middle = bones[`${side}MiddleProximal`], little = bones[`${side}LittleProximal`];
    if (!hand?.parent || !upper || !lower || !index || !middle || !little) return;
    const sign = side === "left" ? 1 : -1;
    const pos = (b: Bone) => b.getWorldPosition(new Vector3());
    const rotation = (b: Bone) => b.getWorldQuaternion(new Quaternion());
    const forward = pos(middle).sub(pos(hand));
    const length = forward.length();
    const outward = pos(index).sub(pos(little)).cross(forward).normalize();
    if (length < 1e-5 || !outward.lengthSq()) return;
    forward.normalize();
    const up = forward.clone().cross(outward);
    // Wheel +Z points down the column, +Y toward the index finger.
    const bindToWheel = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(outward, up, forward)).invert();
    const wrist = bindToWheel.clone().multiply(rotation(hand));
    const joints: { bone: Bone; goal: Quaternion; previous: Quaternion }[] = [];
    const save = (bone: Bone, goal: Quaternion) => joints.push({bone, goal, previous: bone.quaternion.clone()});
    save(hand, wrist);
    for (const [name, keys] of Object.entries(VRM_DIGIT_MAP[side])) {
        const [base, mid, end] = keys.map(key => bones[key]);
        if (!base || !mid || !end) continue;
        const segment = pos(mid).sub(pos(base)).length();
        // Approximate a chord around the 22 mm tube plus the finger pad.
        const bend = 2 * Math.asin(Math.min(.62, segment / .068));
        const knuckle = pos(base).sub(pos(middle)).applyQuaternion(bindToWheel);
        const start = Math.atan2(.009 + knuckle.z, .036 + sign * knuckle.x);
        const angles = name === "Thumb" ? [1.15, .62, -.12] :
            [start + bend / 2, start + 1.5 * bend, start + 2.35 * bend];
        let parent = wrist;
        for (const [i, bone] of [base, mid, end].entries()) {
            const dir = i === 0 ? pos(mid).sub(pos(base)) : pos(end).sub(pos(mid));
            if (!dir.lengthSq()) break;
            const angle = angles[i]!;
            const target = new Vector3(-sign * Math.sin(angle), name === "Thumb" ? .16 : 0, Math.cos(angle)).normalize();
            const world = new Quaternion().setFromUnitVectors(dir.normalize().applyQuaternion(bindToWheel), target)
                .multiply(bindToWheel).multiply(rotation(bone));
            save(bone, parent.clone().invert().multiply(world));
            parent = world;
        }
    }
    const frame = new Quaternion(), local = new Quaternion(), target = new Vector3(), pole = new Vector3();
    const axis = new Vector3(0, 0, 1), offset = new Vector3();
    let posed = false;
    return {
        restore() {
            if (posed) for (const j of joints) j.bone.quaternion.copy(j.previous);
            posed = false;
        },
        apply(socket: Object3D, weight: number) {
            const wheel = socket.parent;
            if (!wheel || weight <= 0) return;
            for (const j of joints) j.previous.copy(j.bone.quaternion);
            posed = true;
            wheel.getWorldQuaternion(frame);
            const p = socket.position;
            const angle = Math.atan2(sign * p.y, sign * p.x);
            frame.multiply(local.setFromAxisAngle(axis, angle));
            socket.getWorldPosition(target);
            pole.set(.036 * sign, 0, .009 - length).applyQuaternion(frame);
            target.add(pole);
            upper.getWorldPosition(pole);
            // Keep the elbow pole in the vehicle frame through both steering locks.
            if (wheel.parent) wheel.parent.getWorldQuaternion(local);
            else local.identity();
            pole.add(offset.set(.22 * sign, -.32, -.38).applyQuaternion(local));
            solveTwoBoneIk(upper, lower, hand, target, pole, weight);
            hand.parent!.getWorldQuaternion(local).invert().multiply(frame).multiply(wrist);
            hand.quaternion.slerp(local, weight);
            for (const j of joints) if (j.bone !== hand) j.bone.quaternion.slerp(j.goal, weight);
            hand.updateMatrixWorld(true);
        },
    };
}
