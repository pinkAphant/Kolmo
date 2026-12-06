import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import { createOceanGridGeometry, createOceanMaterial } from "@pinkaphant/kolmo";
import { useRound } from "./round-context.js";

const OCEAN_SIZE = 320;
const OCEAN_SEGMENTS = 160;

/**
 * The sea. The vertex shader runs the same Gerstner sum as the wave field the hulls float on, and reads the same
 * clock, so a hull sits in the water it is drawn in. The grid follows the boat in whole cells, so its vertices stay on
 * a lattice of rest positions and the waves do not shimmer as it moves.
 */
export function Ocean() {
    const { sea, clock, registry } = useRound();
    const material = useMemo(() => createOceanMaterial(sea.field, sea.state.foam), [sea]);
    const geometry = useMemo(
        () => createOceanGridGeometry(OCEAN_SIZE, OCEAN_SIZE, OCEAN_SEGMENTS, OCEAN_SEGMENTS),
        [],
    );
    const mountsRef = useRef(0);
    useEffect(() => {
        mountsRef.current += 1;
        return () => {
            mountsRef.current -= 1;
            queueMicrotask(() => {
                if (mountsRef.current === 0) {
                    material.dispose();
                    geometry.dispose();
                }
            });
        };
    }, [material, geometry]);
    useFrame(() => {
        const boat = registry.boat.current;
        const cell = OCEAN_SIZE / OCEAN_SEGMENTS;
        if (boat !== null) {
            const p = boat.translation();
            material.uniforms.uOrigin.value.set(Math.round(p.x / cell) * cell, Math.round(p.z / cell) * cell);
        }
        material.uniforms.uTime.value = clock.time;
    });
    return <mesh geometry={geometry} material={material} frustumCulled={false} />;
}
