import * as THREE from "three";
import type { WaveField } from "@pinkaphant/kolmo/water";

/** Clear, saturated scene colours. The horizon stays crisp instead of dissolving into fog. */
export const PALETTE = {
    deep: "#062f4d",
    shallow: "#1597a6",
    horizon: "#b9dbea",
    zenith: "#4f93c9",
    foam: "#f2f8fb",
} as const;

/** Where the sun is: a unit vector toward it. */
export const SUN = new THREE.Vector3(-0.45, 0.62, -0.64).normalize();

/** Broad, readable triangles: the rendering grid, not the physics grid. */
export const OCEAN = { size: 220, segments: 110 } as const;

const vertex = /* glsl */ `
uniform float uTime;
uniform vec2 uOrigin;
uniform float uLevel;
uniform vec4 uDirKW[WAVE_COUNT];
uniform vec4 uAmp[WAVE_COUNT];
varying vec3 vWorld;

// The exact same Gerstner displacement as WaveField.displace. Only the shading is faceted.
void main() {
    vec2 rest = position.xz + uOrigin;
    vec3 p = vec3(rest.x, uLevel, rest.y);
    for (int i = 0; i < WAVE_COUNT; i++) {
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

const fragment = /* glsl */ `
uniform vec3 uDeep;
uniform vec3 uShallow;
uniform vec3 uFoam;
uniform vec3 uSun;
uniform float uLevel;
uniform float uCrest;
uniform float uFoamAmount;
varying vec3 vWorld;

void main() {
    // One face normal per triangle. No interpolated normals, Fresnel, specular, or atmospheric smoothing.
    vec3 n = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
    if (n.y < 0.0) n = -n;
    float lift = clamp((vWorld.y - uLevel) / max(uCrest, 0.05) * 0.5 + 0.5, 0.0, 1.0);
    float diffuse = max(dot(n, uSun), 0.0);
    float heightBand = floor(lift * 4.0) / 3.0;
    float lightBand = floor(diffuse * 3.0) / 2.0;
    vec3 col = mix(uDeep, uShallow, clamp(heightBand * 0.65 + lightBand * 0.25, 0.0, 1.0));
    float foam = step(0.88, lift) * step(0.35, diffuse) * uFoamAmount;
    col = mix(col, uFoam, foam);
    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
}
`;

export interface OceanUniforms {
    [name: string]: THREE.IUniform;
    uTime: THREE.IUniform<number>;
    uOrigin: THREE.IUniform<THREE.Vector2>;
}

/** The sea's material for one wave field. `uTime` and `uOrigin` are the two things that change every frame. */
export function createOceanMaterial(field: WaveField, foam: number): THREE.ShaderMaterial & { uniforms: OceanUniforms } {
    const u = field.toUniforms();
    const uniforms: OceanUniforms = {
        uTime: { value: 0 },
        uOrigin: { value: new THREE.Vector2() },
        uLevel: { value: u.level },
        uDirKW: { value: u.dirKW },
        uAmp: { value: u.ampSteepPhase },
        uCrest: { value: field.maxCrest },
        uFoamAmount: { value: foam },
        uDeep: { value: new THREE.Color(PALETTE.deep) },
        uShallow: { value: new THREE.Color(PALETTE.shallow) },
        uFoam: { value: new THREE.Color(PALETTE.foam) },
        uSun: { value: SUN },
    };
    return new THREE.ShaderMaterial({
        vertexShader: vertex,
        fragmentShader: fragment,
        uniforms,
        defines: { WAVE_COUNT: u.count },
    }) as THREE.ShaderMaterial & { uniforms: OceanUniforms };
}

/** The sea mesh's geometry: a flat grid of rest positions in the XZ plane, centred on the origin. */
export function createOceanGeometry(): THREE.PlaneGeometry {
    const g = new THREE.PlaneGeometry(OCEAN.size, OCEAN.size, OCEAN.segments, OCEAN.segments);
    g.rotateX(-Math.PI / 2);
    return g;
}

const skyVertex = /* glsl */ `
varying vec3 vDir;
void main() {
    vDir = normalize(position);
    vec4 pos = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.0);
    gl_Position = pos.xyww;
}
`;

const skyFragment = /* glsl */ `
uniform vec3 uHorizon;
uniform vec3 uZenith;
uniform vec3 uSun;
varying vec3 vDir;
void main() {
    vec3 d = normalize(vDir);
    vec3 col = mix(uHorizon, uZenith, pow(max(d.y, 0.0), 0.55));
    float s = max(dot(d, uSun), 0.0);
    col += vec3(1.0, 0.9, 0.7) * (pow(s, 600.0) * 2.0 + pow(s, 14.0) * 0.25);
    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
}
`;

export function createSkyMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        vertexShader: skyVertex,
        fragmentShader: skyFragment,
        uniforms: {
            uHorizon: { value: new THREE.Color(PALETTE.horizon) },
            uZenith: { value: new THREE.Color(PALETTE.zenith) },
            uSun: { value: SUN },
        },
        side: THREE.BackSide,
        depthWrite: false,
    });
}
