import { useBuoyancy } from "@pinkaphant/kolmo/water/react";
import { CuboidCollider, RigidBody, interactionGroups } from "@react-three/rapier";
import { useLayoutEffect, useRef } from "react";
import type { Object3D } from "three";
import { BOAT } from "../game/constants.js";
import { useRound } from "./round-context.js";

/** Nothing in this game collides with anything: the rules look at distances, and the water does the pushing. */
export const NO_CONTACT = interactionGroups(0, []);

const HULL = "#f4efe4";
const BOOT_TOP = "#b8322a";
const CABIN = "#e9b44c";
const GLASS = "#27414f";

function BoatMesh() {
    const [hx, hy, hz] = BOAT.halfExtents;
    // the bow is a triangular prism as wide as the hull: its circumradius is width / sqrt(3)
    const r = (2 * hx) / Math.sqrt(3);
    return (
        <group>
            <mesh>
                <boxGeometry args={[2 * hx, 2 * hy, 2 * hz]} />
                <meshStandardMaterial color={HULL} roughness={0.6} flatShading />
            </mesh>
            <mesh position={[0, -0.14, 0]}>
                <boxGeometry args={[2 * hx + 0.02, 0.22, 2 * hz + 0.02]} />
                <meshStandardMaterial color={BOOT_TOP} roughness={0.7} flatShading />
            </mesh>
            <mesh position={[0, 0, -hz - r / 2]} rotation={[0, Math.PI, 0]}>
                <cylinderGeometry args={[r, r, 2 * hy, 3]} />
                <meshStandardMaterial color={HULL} roughness={0.6} flatShading />
            </mesh>
            <mesh position={[0, -0.14, -hz - r / 2]} rotation={[0, Math.PI, 0]}>
                <cylinderGeometry args={[r + 0.02, r + 0.02, 0.22, 3]} />
                <meshStandardMaterial color={BOOT_TOP} roughness={0.7} flatShading />
            </mesh>
            <mesh position={[0, hy + 0.325, 0.5]}>
                <boxGeometry args={[1.0, 0.65, 1.3]} />
                <meshStandardMaterial color={CABIN} roughness={0.6} flatShading />
            </mesh>
            <mesh position={[0, hy + 0.37, 0.5]}>
                <boxGeometry args={[1.02, 0.2, 0.9]} />
                <meshStandardMaterial color={GLASS} roughness={0.2} />
            </mesh>
            <mesh position={[0, hy + 0.68, 0.5]}>
                <boxGeometry args={[1.12, 0.06, 1.42]} />
                <meshStandardMaterial color={HULL} roughness={0.6} flatShading />
            </mesh>
            <mesh position={[0, hy + 1.1, 0.85]}>
                <cylinderGeometry args={[0.03, 0.03, 0.9, 6]} />
                <meshStandardMaterial color="#d9d9d9" />
            </mesh>
            <mesh position={[0.17, hy + 1.45, 0.85]}>
                <boxGeometry args={[0.34, 0.18, 0.02]} />
                <meshStandardMaterial color="#ff3d6e" />
            </mesh>
            <mesh position={[BOAT.tow[0], BOAT.tow[1], BOAT.tow[2]]}>
                <boxGeometry args={[0.16, 0.12, 0.16]} />
                <meshStandardMaterial color="#2b2b2b" />
            </mesh>
        </group>
    );
}

/**
 * The boat: one rigid body, a cuboid at half the density of water so it draws half its height, floated by Kolmo's
 * `useBuoyancy` with four slices so the hull sees the wave under its bow and the one under its stern separately.
 * The helm (thrust, rudder, keel) is applied by the referee each step.
 */
export function Boat() {
    const { sea, clock, registry } = useRound();
    const anchor = useRef<Object3D>(null);
    const controller = useBuoyancy(registry.boat, {
        surface: sea.surface,
        clock,
        cells: { slices: BOAT.slices },
        drag: BOAT.drag,
    });
    useLayoutEffect(() => {
        registry.boatController = controller;
        registry.boatObject = anchor.current;
        return () => {
            registry.boatController = null;
            registry.boatObject = null;
        };
    }, [registry, controller]);
    const [hx, hy, hz] = BOAT.halfExtents;
    return (
        <RigidBody ref={registry.boat} colliders={false} position={[0, 0, 0]} canSleep={false}>
            <CuboidCollider args={[hx, hy, hz]} density={BOAT.density} collisionGroups={NO_CONTACT} />
            <object3D ref={anchor} />
            <BoatMesh />
        </RigidBody>
    );
}
