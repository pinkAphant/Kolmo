import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { OCEAN_PALETTE, WATER_SUN } from "@pinkaphant/kolmo";

function createSkyDomeMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: {
            uHorizon: { value: new THREE.Color(OCEAN_PALETTE.horizon) },
            uZenith: { value: new THREE.Color(OCEAN_PALETTE.zenith) },
            uSun: { value: WATER_SUN.clone() },
        },
        vertexShader: /* glsl */ `
            varying vec3 vDir;
            void main() {
                vDir = normalize(position);
                vec4 clip = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position * 400.0, 1.0);
                gl_Position = clip.xyww;
            }
        `,
        fragmentShader: /* glsl */ `
            uniform vec3 uHorizon;
            uniform vec3 uZenith;
            uniform vec3 uSun;
            varying vec3 vDir;
            void main() {
                vec3 d = normalize(vDir);
                float h = clamp(d.y * 0.85 + 0.15, 0.0, 1.0);
                vec3 sky = mix(uHorizon, uZenith, pow(h, 0.72));
                float sunGlow = pow(max(dot(d, uSun), 0.0), 96.0);
                gl_FragColor = vec4(sky + vec3(1.0, 0.94, 0.82) * sunGlow * 0.75, 1.0);
            }
        `,
    });
}

/** A gradient dome that never moves relative to the camera, and the lights of the scene. */
export function Sky() {
    const material = useMemo(() => createSkyDomeMaterial(), []);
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
            <hemisphereLight args={[OCEAN_PALETTE.zenith, OCEAN_PALETTE.deep, 1.1]} />
            <directionalLight
                position={[WATER_SUN.x * 60, WATER_SUN.y * 60, WATER_SUN.z * 60]}
                intensity={2.2}
                color="#fff1d6"
            />
        </>
    );
}
