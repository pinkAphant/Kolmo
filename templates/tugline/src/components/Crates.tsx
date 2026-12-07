import { useBuoyancy } from "@pinkaphant/kolmo/water/react";
import { CuboidCollider, RigidBody } from "@react-three/rapier";
import { CRATE } from "../game/constants.js";
import { NO_CONTACT } from "./Boat.js";
import { useRound } from "./round-context.js";

function Crate({ index }: { index: number }) {
    const { sea, clock, registry, simulation } = useRound();
    const self = registry.crates[index]!;
    useBuoyancy(self, { surface: sea.surface, clock });
    const start = simulation.initialCrates[index]!;
    const y = sea.field.heightAt(start.x, start.z, 0);
    const [hx, hy, hz] = CRATE.halfExtents;
    return (
        <RigidBody ref={self} colliders={false} position={[start.x, y, start.z]} rotation={[0, (index * 1.7) % (2 * Math.PI), 0]} canSleep={false}>
            <CuboidCollider args={[hx, hy, hz]} density={CRATE.density} collisionGroups={NO_CONTACT} />
            <mesh>
                <boxGeometry args={[2 * hx, 2 * hy, 2 * hz]} />
                <meshStandardMaterial color="#c98a3b" roughness={0.8} flatShading />
            </mesh>
            {[-0.28, 0, 0.28].map((z) => (
                <mesh key={z} position={[0, hy + 0.01, z]}>
                    <boxGeometry args={[2 * hx + 0.02, 0.04, 0.2]} />
                    <meshStandardMaterial color="#8e5c22" roughness={0.9} flatShading />
                </mesh>
            ))}
            <mesh position={[0.3, 0.85, 0.3]}>
                <cylinderGeometry args={[0.02, 0.02, 1.2, 6]} />
                <meshStandardMaterial color="#f2f2f2" />
            </mesh>
            <mesh position={[0.45, 1.3, 0.3]}>
                <boxGeometry args={[0.3, 0.2, 0.01]} />
                <meshStandardMaterial color="#ff3d6e" />
            </mesh>
        </RigidBody>
    );
}

/** The crates: floating cuboids at 350 kg/m3, each on its own `useBuoyancy`, carried along by the current. */
export function Crates() {
    return (
        <>
            {Array.from({ length: CRATE.count }, (_, i) => (
                <Crate key={i} index={i} />
            ))}
        </>
    );
}
