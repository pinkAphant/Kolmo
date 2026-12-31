import React, { useLayoutEffect, useMemo } from "react";
import * as THREE from "three";
import {
    Fn,
    clamp,
    cos,
    cross,
    dFdx,
    dFdy,
    dot,
    float,
    floor,
    max,
    mix,
    normalize,
    positionLocal,
    positionWorld,
    select,
    sin,
    step,
    uniform,
    vec3,
} from "three/tsl";
import { MeshBasicNodeMaterial, type Node } from "three/webgpu";
import { useFrame } from "@react-three/fiber";
import { createWaveSpectrum, createWaveSurface, WaveField, type WaterSurface } from "./water/index.ts";
import { usePhysicsClock, type PhysicsClock } from "./water/react.ts";
import { usePlay, useStrictModeDispose, type ActiveWaterState } from "./playContext.ts";

export const OCEAN_PALETTE = Object.freeze({
    deep: "#062f4d",
    shallow: "#1597a6",
    horizon: "#b9dbea",
    zenith: "#4f93c9",
    foam: "#f2f8fb",
});

export const WATER_SUN = new THREE.Vector3(40, 60, 24).normalize();

const WATER_VERTEX_SHADER = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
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
    #include <logdepthbuf_vertex>
}
`;

const WATER_FRAGMENT_SHADER = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform vec3 uDeep;
uniform vec3 uShallow;
uniform vec3 uFoam;
uniform vec3 uSun;
uniform float uLevel;
uniform float uCrest;
uniform float uFoamAmount;
varying vec3 vWorld;

void main() {
    #include <logdepthbuf_fragment>
    vec3 n = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
    if (n.y < 0.0) n = -n;
    float lift = clamp((vWorld.y - uLevel) / max(uCrest, 0.05) * 0.5 + 0.5, 0.0, 1.0);
    float diffuse = max(dot(n, uSun), 0.0);
    float heightBand = floor(lift * 5.0) / 4.0;
    float lightBand = floor(diffuse * 4.0) / 3.0;
    vec3 col = mix(uDeep, uShallow, clamp(heightBand * 0.65 + lightBand * 0.25, 0.0, 1.0));
    float foam = step(0.88, lift) * step(0.35, diffuse) * uFoamAmount;
    col = mix(col, uFoam, foam);
    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
}
`;

/**
 * Builds an unrotated XZ rest grid (`Y = 0`, `+Y` normal) directly from `Float32Array` attributes
 * without `PlaneGeometry.rotateX(-Math.PI / 2)`.
 */
export function createOceanGridGeometry(
    sizeX: number,
    sizeZ: number,
    segX: number,
    segZ: number,
    horizon = 0,
): THREE.BufferGeometry {
    const nx = Math.max(1, Math.trunc(segX));
    const nz = Math.max(1, Math.trunc(segZ));
    // Preserve the near wave grid. Expand only the outer rings toward the horizon.
    const rings = horizon > 0 ? 24 : 0;
    const cols = nx + 1 + rings * 2;
    const rows = nz + 1 + rings * 2;
    function coordinate(index: number, extent: number, count: number) {
        const k = index - rings;
        const near = (k / count - 0.5) * extent;
        if (k >= 0 && k <= count) return near;
        const t = Math.max(-k, k - count) / rings;
        return near + Math.sign(near) * t * t * horizon;
    }
    const positions = new Float32Array(cols * rows * 3);
    const normals = new Float32Array(cols * rows * 3);
    const uvs = new Float32Array(cols * rows * 2);

    let v = 0;
    for (let iz = 0; iz <= nz; iz++) {
        const tz = iz / (rows - 1);
        const z = coordinate(iz, sizeZ, nz);
        for (let ix = 0; ix <= nx; ix++) {
            const tx = ix / (cols - 1);
            const x = coordinate(ix, sizeX, nx);
            positions[v * 3] = x;
            positions[v * 3 + 1] = 0;
            positions[v * 3 + 2] = z;
            normals[v * 3 + 1] = 1;
            uvs[v * 2] = tx;
            uvs[v * 2 + 1] = tz;
            v += 1;
        }
    }

    const indices = new Uint32Array((cols - 1) * (rows - 1) * 6);
    let k = 0;
    for (let iz = 0; iz < rows - 1; iz++) {
        for (let ix = 0; ix < cols - 1; ix++) {
            const a = iz * cols + ix;
            const b = a + cols;
            const c = b + 1;
            const d = a + 1;
            indices[k++] = a;
            indices[k++] = b;
            indices[k++] = d;
            indices[k++] = b;
            indices[k++] = c;
            indices[k++] = d;
        }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geo.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
    geo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    geo.computeBoundingSphere();
    return geo;
}

export interface OceanMaterialUniforms {
    uTime: { value: number };
    uOrigin: { value: THREE.Vector2 };
}

export function createOceanMaterial(
    field: WaveField,
    foamAmount = 1.0,
    sunDir: THREE.Vector3 = WATER_SUN,
): MeshBasicNodeMaterial & { uniforms: OceanMaterialUniforms } {
    const ds = new Float32Array(16 * 4);
    const as = new Float32Array(16 * 4);
    field.writeUniformBuffers(ds, as);
    const count = Math.max(0, Math.min(16, field.count));

    const uTime = uniform(0);
    const uOrigin = uniform(new THREE.Vector2(0, 0));

    const mat = new MeshBasicNodeMaterial();
    mat.positionNode = Fn(() => {
        const restX = positionLocal.x.add(uOrigin.x);
        const restZ = positionLocal.z.add(uOrigin.y);
        let px: Node<"float"> = restX;
        let py: Node<"float"> = float(field.level);
        let pz: Node<"float"> = restZ;
        for (let i = 0; i < count; i++) {
            const o = i * 4;
            const dx = ds[o]!, dy = ds[o + 1]!, k = ds[o + 2]!, w = ds[o + 3]!;
            const amp = as[o]!, phase = as[o + 2]!, qAmp = as[o + 3]!;
            const theta = restX.mul(k * dx).add(restZ.mul(k * dy)).sub(uTime.mul(w)).add(phase);
            const c = cos(theta);
            px = px.add(c.mul(qAmp * dx));
            pz = pz.add(c.mul(qAmp * dy));
            py = py.add(sin(theta).mul(amp));
        }
        return vec3(px, py, pz);
    })();

    const deepC = new THREE.Color(OCEAN_PALETTE.deep);
    const shallowC = new THREE.Color(OCEAN_PALETTE.shallow);
    const foamC = new THREE.Color(OCEAN_PALETTE.foam);
    const deepNode = vec3(deepC.r, deepC.g, deepC.b);
    const shallowNode = vec3(shallowC.r, shallowC.g, shallowC.b);
    const foamNode = vec3(foamC.r, foamC.g, foamC.b);
    const sunNode = vec3(sunDir.x, sunDir.y, sunDir.z);
    const invCrest = 0.5 / Math.max(field.maxCrest, 0.05);

    mat.colorNode = Fn(() => {
        const rawN = normalize(cross(dFdx(positionWorld), dFdy(positionWorld)));
        const n = select(rawN.y.lessThan(0.0), rawN.negate(), rawN);
        const lift = clamp(positionWorld.y.sub(field.level).mul(invCrest).add(0.5), float(0.0), float(1.0));
        const diffuse = max(dot(n, sunNode), float(0.0));
        const heightBand = floor(lift.mul(5.0)).div(4.0);
        const lightBand = floor(diffuse.mul(4.0)).div(3.0);
        const base = mix(deepNode, shallowNode, clamp(heightBand.mul(0.65).add(lightBand.mul(0.25)), float(0.0), float(1.0)));
        const foamMask = step(float(0.88), lift).mul(step(float(0.35), diffuse)).mul(foamAmount);
        return mix(base, foamNode, foamMask);
    })();

    return Object.assign(mat, {
        uniforms: {
            uTime: uTime as unknown as { value: number },
            uOrigin: uOrigin as unknown as { value: THREE.Vector2 },
        },
    });
}

export interface WaterProps {
    readonly level?: number;
    readonly size?: readonly [number, number];
    readonly horizon?: number;
    readonly segments?: number | readonly [number, number];
    readonly seed?: number;
    readonly waveCount?: number;
    readonly wavelength?: number;
    readonly amplitude?: number;
    readonly steepness?: number;
    readonly foam?: number;
    readonly field?: WaveField;
    readonly surface?: WaterSurface;
    readonly clock?: PhysicsClock;
    readonly followPosition?: () => { x: number; z: number } | null;
}

export function Water({
    level = 0,
    size = [576, 576],
    segments = 96,
    horizon = 0,
    seed = 1,
    waveCount = 6,
    wavelength = 24,
    amplitude = 0.42,
    steepness = 0.75,
    foam = 1.0,
    field: externalField,
    surface: externalSurface,
    clock: externalClock,
    followPosition,
}: WaterProps): React.JSX.Element {
    const play = usePlay();
    const internalClock = usePhysicsClock();
    const clock = externalClock ?? internalClock;
    const count = Math.max(1, Math.min(16, Math.trunc(waveCount)));
    const segX = typeof segments === "number" ? segments : segments[0];
    const segZ = typeof segments === "number" ? segments : segments[1];

    const { field, surface } = useMemo(() => {
        if (externalField) {
            return { field: externalField, surface: externalSurface ?? createWaveSurface(externalField) };
        }
        const waves = createWaveSpectrum({ seed, count, wavelength, amplitude, steepness });
        const wf = new WaveField({ waves, level });
        return { field: wf, surface: externalSurface ?? createWaveSurface(wf) };
    }, [externalField, externalSurface, level, seed, count, wavelength, amplitude, steepness]);

    useLayoutEffect(() => {
        const active: ActiveWaterState = { surface, clock };
        play.waterRef.current = active;
        return () => {
            if (play.waterRef.current === active) play.waterRef.current = null;
        };
    }, [play, surface, clock]);

    const geometry = useMemo(() => createOceanGridGeometry(size[0], size[1], segX, segZ, horizon), [size[0], size[1], segX, segZ, horizon]);
    const material = useMemo(() => createOceanMaterial(field, foam), [field, foam]);

    useStrictModeDispose(geometry, (g) => g.dispose());
    useStrictModeDispose(material, (m) => m.dispose());

    useFrame((state) => {
        const cellX = size[0] / segX;
        const cellZ = size[1] / segZ;
        const followed = followPosition?.();
        const refX = followed ? followed.x : state.camera.position.x;
        const refZ = followed ? followed.z : state.camera.position.z;
        material.uniforms.uOrigin.value.set(
            Math.round(refX / cellX) * cellX,
            Math.round(refZ / cellZ) * cellZ,
        );
        material.uniforms.uTime.value = clock.time;
    });

    return <mesh geometry={geometry} material={material} frustumCulled={false} />;
}
