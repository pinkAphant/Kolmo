import * as T from "three";
import { height, type Heightfield } from "@khr3/world";
import { TILE, WILDY_START, highwayX, randomStream } from "../../src/net/route.ts";

const colors = ["#9d573d", "#bd704c", "#a64d32", "#dc9558", "#ba6d3f", "#8d4938", "#d48b58", "#e8a766"]
    .map(c => new T.Color(c));

/** Continuous strata wrap an irregular footprint. The cap, undercut and apron
 * belong to the same indexed surface used by Rapier and the distant view. */
export function sandstone(field: Heightfield, i: number, j: number) {
    const random = randomStream(i + 317, j - 89);
    const positions: number[] = [], triangles: number[] = [], tints: number[] = [];
    const sides = 13;
    for (let n = 0; n < 9; n++) {
        const x = field.originX + 35 + random() * (TILE - 70);
        const z = field.originZ + 35 + random() * (TILE - 70);
        const d = Math.abs(x - highwayX(z));
        if (d < 65 || z < WILDY_START + 54) continue;
        const ridge = 0.5 + 0.25 * Math.sin(0.012 * x + 0.018 * z) + 0.25 * Math.cos(0.022 * x - 0.009 * z);
        if (ridge < 0.29 + random() * 0.36) continue;
        const axis = random() * Math.PI;
        const width = 10 + 20 * random();
        const depth = width * (0.28 + 0.52 * random());
        const rise = (0.24 + 0.76 * random()) * ridge * 64;
        const y = height(field, x, z);
        const crown = 0.2 + 0.48 * random();
        const bench = 0.34 + random() * 0.4;
        const rim = Array.from({ length: sides }, (_, k) => {
            const a = (k + random() * 0.38) * 2 * Math.PI / sides;
            const u = width * Math.cos(a) * (0.68 + random() * 0.44);
            const v = depth * Math.sin(a) * (0.66 + random() * 0.44);
            const dx = Math.cos(axis) * u - Math.sin(axis) * v;
            const dz = Math.sin(axis) * u + Math.cos(axis) * v;
            return { dx, dz, base: height(field, x + dx, z + dz), tilt: u * 0.06 + random() * 0.7 };
        });
        const layers = [
            [-0.18, 1], [0.14, 0.84], [bench - 0.06, crown + 0.2], [bench, crown + 0.19],
            [bench + 0.05, crown + 0.09], [0.91, crown], [0.95, crown + 0.03], [1, crown * 0.91],
        ] as const;
        const offset = positions.length / 3;
        const tint = 0.69 + random() * 0.39;
        for (let l = 0; l < layers.length; l++) {
            const [level, radius] = layers[l]!, color = colors[l]!;
            for (let k = 0; k < sides; k++) {
                const { dx, dz, base, tilt } = rim[k]!;
                positions.push(x + dx * radius, l === 0 ? Math.min(base - 3, y - 5) : y + rise * level + tilt, z + dz * radius);
                tints.push(color.r * tint, color.g * tint, color.b * tint);
                if (!l) continue;
                const a = offset + (l - 1) * sides + k, b = offset + (l - 1) * sides + (k + 1) % sides;
                triangles.push(a, a + sides, b, b, a + sides, b + sides);
            }
        }
        const top = positions.length / 3;
        positions.push(x, y + rise + 0.4, z);
        tints.push(colors[7]!.r * tint, colors[7]!.g * tint, colors[7]!.b * tint);
        for (let k = 0; k < sides; k++) triangles.push(top, top - sides + (k + 1) % sides, top - sides + k);
    }
    if (!triangles.length) return null;
    const geometry = new T.BufferGeometry();
    geometry.setAttribute("position", new T.Float32BufferAttribute(positions, 3));
    geometry.setAttribute("color", new T.Float32BufferAttribute(tints, 3));
    geometry.setIndex(new T.Uint32BufferAttribute(triangles, 1));
    geometry.computeVertexNormals();
    return geometry;
}

/** Gouraud lighting from the actual scene sun and sky. Interpolate lit linear
 * color in hardware, then convert to the render target's color space once. */
export function sandstoneMaterial() {
    return new T.ShaderMaterial({
        lights: true, vertexColors: true, uniforms: T.UniformsUtils.clone(T.UniformsLib.lights),
        vertexShader: `
            #include <common>
            #include <lights_pars_begin>
            #include <logdepthbuf_pars_vertex>
            varying vec3 radiance;
            void main(){
                vec3 n = normalize(normalMatrix * normal);
                vec3 light = ambientLightColor;
                #if NUM_DIR_LIGHTS > 0
                    for (int i=0; i<NUM_DIR_LIGHTS; ++i)
                        light += directionalLights[i].color * max(0., dot(n, directionalLights[i].direction));
                #endif
                #if NUM_HEMI_LIGHTS > 0
                    for (int i=0; i<NUM_HEMI_LIGHTS; ++i)
                        light += getHemisphereLightIrradiance(hemisphereLights[i], n);
                #endif
                radiance = color * light * RECIPROCAL_PI;
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.);
                #include <logdepthbuf_vertex>
            }`,
        fragmentShader: `
            #include <logdepthbuf_pars_fragment>
            varying vec3 radiance;
            void main(){
                #include <logdepthbuf_fragment>
                gl_FragColor = vec4(radiance,1.);
                #include <colorspace_fragment>
            }`,
    });
}
