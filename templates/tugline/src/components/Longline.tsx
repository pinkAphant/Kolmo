import { useBuoyancy } from "@pinkaphant/kolmo/water/react";
import { useFrame } from "@react-three/fiber";
import { BallCollider, RigidBody, useRopeJoint, type RapierRigidBody } from "@react-three/rapier";
import { useLayoutEffect, useRef, type RefObject } from "react";
import * as THREE from "three";
import { BOAT, LINE } from "../game/constants.js";
import { NO_CONTACT } from "./Boat.js";
import { useRound } from "./round-context.js";

function Float({ index }: { index: number }) {
    const { sea, clock, registry } = useRound();
    const self = registry.floats[index]!;
    const prev = index === 0 ? registry.boat : registry.floats[index - 1]!;
    const object = useRef<THREE.Object3D>(null);
    useBuoyancy(self, { surface: sea.surface, clock });
    // the first rope is made fast to the stern, the others to the float before
    useRopeJoint(prev as RefObject<RapierRigidBody>, self as RefObject<RapierRigidBody>, [
        index === 0 ? [BOAT.tow[0], BOAT.tow[1], BOAT.tow[2]] : [0, 0, 0],
        [0, 0, 0],
        LINE.spacing,
    ]);
    useLayoutEffect(() => {
        registry.floatObjects[index] = object.current;
        return () => {
            registry.floatObjects[index] = null;
        };
    }, [registry, index]);
    const last = index === LINE.floats - 1;
    return (
        <RigidBody ref={self} colliders={false} position={[0, 0, BOAT.tow[2] + (index + 1) * LINE.spacing]} canSleep={false}>
            <BallCollider args={[LINE.floatRadius]} density={LINE.floatDensity} collisionGroups={NO_CONTACT} />
            <object3D ref={object} />
            <mesh>
                <sphereGeometry args={[LINE.floatRadius, 16, 12]} />
                <meshStandardMaterial color="#ff7a1a" roughness={0.5} />
            </mesh>
            {last ? (
                <group>
                    <mesh position={[0, 0.7, 0]}>
                        <cylinderGeometry args={[0.025, 0.025, 1.2, 6]} />
                        <meshStandardMaterial color="#d9d9d9" />
                    </mesh>
                    <mesh position={[0.18, 1.15, 0]}>
                        <boxGeometry args={[0.36, 0.22, 0.02]} />
                        <meshStandardMaterial color="#ffd23d" />
                    </mesh>
                </group>
            ) : null}
        </RigidBody>
    );
}

const UP = new THREE.Vector3(0, 1, 0);

/** The rope itself: one thin cylinder per span, from the stern through every float, laid out each frame. */
function Rope() {
    const { registry } = useRound();
    const mesh = useRef<THREE.InstancedMesh>(null);
    const points = useRef(Array.from({ length: LINE.floats + 1 }, () => new THREE.Vector3()));
    const scratch = useRef({ mid: new THREE.Vector3(), dir: new THREE.Vector3(), quat: new THREE.Quaternion(), scale: new THREE.Vector3(), m: new THREE.Matrix4() });
    useFrame(() => {
        const m = mesh.current;
        const boat = registry.boatObject;
        if (m === null || boat === null) return;
        const pts = points.current;
        const { mid, dir, quat, scale, m: matrix } = scratch.current;
        boat.updateWorldMatrix(true, false);
        pts[0]!.set(BOAT.tow[0], BOAT.tow[1], BOAT.tow[2]).applyMatrix4(boat.matrixWorld);
        for (let i = 0; i < LINE.floats; i++) {
            const o = registry.floatObjects[i];
            if (o === null || o === undefined) return;
            o.updateWorldMatrix(true, false);
            o.getWorldPosition(pts[i + 1]!);
        }
        for (let i = 0; i < LINE.floats; i++) {
            const a = pts[i]!;
            const b = pts[i + 1]!;
            dir.subVectors(b, a);
            const len = dir.length();
            if (len < 1e-6) continue;
            quat.setFromUnitVectors(UP, dir.divideScalar(len));
            mid.addVectors(a, b).multiplyScalar(0.5);
            scale.set(1, len, 1);
            matrix.compose(mid, quat, scale);
            m.setMatrixAt(i, matrix);
        }
        m.instanceMatrix.needsUpdate = true;
    });
    return (
        <instancedMesh ref={mesh} args={[undefined, undefined, LINE.floats]} frustumCulled={false}>
            <cylinderGeometry args={[0.03, 0.03, 1, 6]} />
            <meshStandardMaterial color="#2b2b2b" roughness={0.9} />
        </instancedMesh>
    );
}

/** The longline: floats on rope joints behind the stern, and the rope drawn through them. */
export function Longline() {
    return (
        <>
            {Array.from({ length: LINE.floats }, (_, i) => (
                <Float key={i} index={i} />
            ))}
            <Rope />
        </>
    );
}
