import React, { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { createWaveSpectrum, createWaveSurface, WaveField } from "./water.js";
import { usePhysicsClock } from "./water-react.js";
import { usePlay, type ActiveWaterState } from "./playContext.js";

const WATER_VERTEX_SHADER = /* glsl */ `
uniform float uTime;
uniform vec2 uOrigin;
uniform float uLevel;
uniform vec4 uDirKW[16];
uniform vec4 uAmp[16];
uniform int uWaveCount;
varying vec3 vWorld;

void main() {
    vec2 rest = position.xz + uOrigin;
    vec3 p = vec3(rest.x, uLevel, rest.y);
    for (int i = 0; i < 16; i++) {
        if (i >= uWaveCount) break;
        vec4 d = uDirKW[i];
        vec4 w = uAmp[i];
        float theta = d.z * (d.x * rest.x + d.y * rest.y) - d.w * uTime + w.z;
        p.x += w.w * d.x * cos(theta);
        p.z += w.w * d.y * cos(theta);
        p.y += w.x * sin(theta);
    }
    vWorld = p;
    gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}
`;

const WATER_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uDeep;
uniform vec3 uShallow;
uniform vec3 uFoam;
uniform vec3 uSun;
uniform float uLevel;
uniform float uCrest;
varying vec3 vWorld;

void main() {
    vec3 n = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
    if (n.y < 0.0) n = -n;
    float lift = clamp((vWorld.y - uLevel) / max(uCrest, 0.05) * 0.5 + 0.5, 0.0, 1.0);
    float diffuse = max(dot(n, uSun), 0.0);
    float heightBand = floor(lift * 5.0) / 4.0;
    float lightBand = floor(diffuse * 4.0) / 3.0;
    vec3 col = mix(uDeep, uShallow, clamp(heightBand * 0.65 + lightBand * 0.25, 0.0, 1.0));
    float foam = step(0.88, lift) * step(0.35, diffuse);
    col = mix(col, uFoam, foam);
    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
}
`;

const WATER_SUN = new THREE.Vector3(40, 60, 24).normalize();

export interface WaterProps {
    readonly level?: number;
    readonly size?: readonly [number, number];
    readonly segments?: number | readonly [number, number];
    readonly seed?: number;
    readonly waveCount?: number;
    readonly wavelength?: number;
    readonly amplitude?: number;
    readonly steepness?: number;
}

export function Water({
    level = 0,
    size = [576, 576],
    segments = 96,
    seed = 1,
    waveCount = 6,
    wavelength = 24,
    amplitude = 0.42,
    steepness = 0.75,
}: WaterProps): React.JSX.Element {
    const play = usePlay();
    const clock = usePhysicsClock();
    const count = Math.max(1, Math.min(16, Math.trunc(waveCount)));
    const segX = typeof segments === "number" ? segments : segments[0];
    const segZ = typeof segments === "number" ? segments : segments[1];

    const { field, surface } = useMemo(() => {
        const waves = createWaveSpectrum({ seed, count, wavelength, amplitude, steepness });
        const wf = new WaveField({ waves, level });
        return { field: wf, surface: createWaveSurface(wf) };
    }, [level, seed, count, wavelength, amplitude, steepness]);

    useLayoutEffect(() => {
        const active: ActiveWaterState = { surface, clock };
        play.waterRef.current = active;
        return () => {
            if (play.waterRef.current === active) play.waterRef.current = null;
        };
    }, [play, surface, clock]);

    const geometry = useMemo(() => {
        const g = new THREE.PlaneGeometry(size[0], size[1], segX, segZ);
        g.rotateX(-Math.PI / 2);
        return g;
    }, [size[0], size[1], segX, segZ]);

    const material = useMemo(() => {
        const dirVecs = Array.from({ length: 16 }, () => new THREE.Vector4());
        const ampVecs = Array.from({ length: 16 }, () => new THREE.Vector4());
        const ds = new Float32Array(16 * 4);
        const as = new Float32Array(16 * 4);
        field.writeUniformBuffers(ds, as);
        for (let i = 0; i < field.count; i++) {
            const o = i * 4;
            dirVecs[i]!.set(ds[o]!, ds[o + 1]!, ds[o + 2]!, ds[o + 3]!);
            ampVecs[i]!.set(as[o]!, as[o + 1]!, as[o + 2]!, as[o + 3]!);
        }
        return new THREE.ShaderMaterial({
            vertexShader: WATER_VERTEX_SHADER,
            fragmentShader: WATER_FRAGMENT_SHADER,
            uniforms: {
                uTime: { value: 0 },
                uOrigin: { value: new THREE.Vector2(0, 0) },
                uLevel: { value: field.level },
                uDirKW: { value: dirVecs },
                uAmp: { value: ampVecs },
                uWaveCount: { value: field.count },
                uCrest: { value: field.maxCrest },
                uDeep: { value: new THREE.Color("#062f4d") },
                uShallow: { value: new THREE.Color("#1597a6") },
                uFoam: { value: new THREE.Color("#f2f8fb") },
                uSun: { value: WATER_SUN },
            },
        });
    }, [field]);

    const mountsRef = useRef(0);
    useEffect(() => {
        mountsRef.current += 1;
        return () => {
            mountsRef.current -= 1;
            queueMicrotask(() => {
                if (mountsRef.current === 0) {
                    geometry.dispose();
                    material.dispose();
                }
            });
        };
    }, [geometry, material]);

    useFrame((state) => {
        const cellX = size[0] / segX;
        const cellZ = size[1] / segZ;
        const cam = state.camera.position;
        (material.uniforms.uOrigin!.value as THREE.Vector2).set(
            Math.round(cam.x / cellX) * cellX,
            Math.round(cam.z / cellZ) * cellZ,
        );
        material.uniforms.uTime!.value = clock.time;
    });

    return <mesh geometry={geometry} material={material} frustumCulled={false} />;
}
