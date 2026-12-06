import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { PALETTE, SUN, createSkyMaterial } from "./ocean-material.js";

/** A gradient dome that never moves relative to the camera, and the lights of the scene. */
export function Sky() {
    const material = useMemo(() => createSkyMaterial(), []);
    const geometry = useMemo(() => new THREE.SphereGeometry(1, 24, 16), []);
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
    return (
        <>
            <mesh geometry={geometry} material={material} frustumCulled={false} renderOrder={-1} />
            <hemisphereLight args={[PALETTE.zenith, PALETTE.deep, 1.1]} />
            <directionalLight position={[SUN.x * 60, SUN.y * 60, SUN.z * 60]} intensity={2.2} color="#fff1d6" />
        </>
    );
}
