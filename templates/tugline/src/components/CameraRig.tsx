import { useFrame, useThree } from "@react-three/fiber";
import { useCallback, useEffect, useRef } from "react";
import { usePlay } from "@pinkaphant/kolmo";
import * as THREE from "three";
import { useRound } from "./round-context.js";

const CHASE = { distance: 13, height: 6.5, lookAhead: 5, follow: 5, turn: 2.4 } as const;
const ORBIT = { distance: 21, height: 7, speed: 0.1 } as const;

/** Shortest signed angle from `from` to `to`, radians. */
function angleDelta(from: number, to: number): number {
    return Math.atan2(Math.sin(to - from), Math.cos(to - from));
}

/**
 * The camera: behind the boat and turning after its heading while a round is on, circling it on the title and result
 * screens. Runs post-physics via `play.afterCameraRef` so it reads the freshly stepped boat pose before `gl.render`.
 */
export function CameraRig() {
    const { registry, game } = useRound();
    const play = usePlay();
    const { camera } = useThree();
    const s = useRef({ ready: false, heading: 0, orbit: 0, look: new THREE.Vector3() });
    const tmp = useRef({ pos: new THREE.Vector3(), quat: new THREE.Quaternion(), fwd: new THREE.Vector3(), want: new THREE.Vector3(), lookAt: new THREE.Vector3() });
    const dtRef = useRef(1 / 60);

    const stepCamera = useCallback(() => {
        const boat = registry.boatObject;
        if (boat === null) return;
        const dt = dtRef.current;
        const st = s.current;
        const { pos, quat, fwd, want, lookAt } = tmp.current;
        boat.updateWorldMatrix(true, false);
        boat.getWorldPosition(pos);
        boat.getWorldQuaternion(quat);
        fwd.set(0, 0, -1).applyQuaternion(quat);
        const heading = Math.atan2(fwd.x, -fwd.z);

        if (game.phase === "playing") {
            if (!st.ready) st.heading = heading;
            st.heading += angleDelta(st.heading, heading) * (1 - Math.exp(-CHASE.turn * dt));
            const sx = Math.sin(st.heading);
            const sz = -Math.cos(st.heading);
            want.set(pos.x - sx * CHASE.distance, pos.y + CHASE.height, pos.z - sz * CHASE.distance);
            lookAt.set(pos.x + sx * CHASE.lookAhead, pos.y + 0.5, pos.z + sz * CHASE.lookAhead);
            st.orbit = Math.atan2(-sx, sz);
        } else {
            st.orbit += ORBIT.speed * dt;
            want.set(pos.x + Math.sin(st.orbit) * ORBIT.distance, pos.y + ORBIT.height, pos.z + Math.cos(st.orbit) * ORBIT.distance);
            lookAt.set(pos.x, pos.y + 1, pos.z);
            st.heading = heading;
        }

        if (!st.ready) {
            camera.position.copy(want);
            st.look.copy(lookAt);
            st.ready = true;
        } else {
            camera.position.lerp(want, 1 - Math.exp(-CHASE.follow * dt));
            st.look.lerp(lookAt, 1 - Math.exp(-CHASE.follow * dt));
        }
        camera.lookAt(st.look);
    }, [camera, game, registry]);

    useEffect(() => {
        const callbacks = play.afterCameraRef?.current;
        if (!callbacks) return;
        callbacks.add(stepCamera);
        return () => {
            callbacks.delete(stepCamera);
        };
    }, [play.afterCameraRef, stepCamera]);

    useFrame((_, delta) => {
        dtRef.current = Math.min(delta, 0.1);
        if (!play.afterCameraRef?.current) {
            stepCamera();
        }
    });
    return null;
}
