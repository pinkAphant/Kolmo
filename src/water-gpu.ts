/**
 * GPU half of the Gerstner field.
 *
 * Vertices of the geometry are rest positions (x0, 0, z0). The vertex shader adds the
 * same Lagrangian offsets as `WaveField.displace`:
 *
 *     x = x0 + Σ q·Dx·cos θ
 *     y = level + Σ A·sin θ
 *     z = z0 + Σ q·Dz·cos θ
 *     θ = k·(Dx·x0 + Dz·z0) − ω·t + φ
 *
 * The normal is ∂P/∂z0 × ∂P/∂x0, which is the cross product in `WaveField.sample`.
 * A rotated `PlaneGeometry` is the wrong mesh: after the rotation, local Y is not the rest height.
 *
 * This module imports `three/webgpu`. `@pinkaphant/kolmo/water` does not.
 */
import { BufferAttribute, BufferGeometry, Mesh, Vector4 } from "three";
import { MeshStandardNodeMaterial } from "three/webgpu";
import {
    If,
    Loop,
    cos,
    cross,
    float,
    int,
    normalize,
    positionLocal,
    sin,
    transformNormalToView,
    uniform,
    uniformArray,
    vec3,
} from "three/tsl";
import type { default as TslNode } from "three/src/nodes/core/Node.js";
import { WaveField } from "./water/waves.js";

/** Hard cap shared by the uniform arrays and the shader loop. */
export const GERSTNER_GPU_MAX_WAVES = 16;

export interface GerstnerGpuSurface {
    /** Rest grid, y = 0, centred on the origin. */
    geometry: BufferGeometry;
    material: MeshStandardNodeMaterial;
    /**
     * Copies the field into the uniform arrays and sets the wave time.
     * Call from `useFrame` with the seconds `usePhysicsClock` returns.
     * Allocates nothing.
     */
    sync(timeSec: number): void;
}

export interface GerstnerGpuOptions {
    /** Width along X, metres. */
    sizeX: number;
    /** Width along Z, metres. */
    sizeZ: number;
    /** Quad count along X. Vertex count is segmentsX + 1. */
    segmentsX: number;
    /** Quad count along Z. */
    segmentsZ: number;
}

/**
 * Builds the displaced-grid material for `field`.
 * Throws if the field has more than `GERSTNER_GPU_MAX_WAVES` components.
 * `sync` reads that same field object. A new component list needs a new surface.
 */
export function createGerstnerGpuSurface(field: WaveField, options: GerstnerGpuOptions): GerstnerGpuSurface {
    if (field.count > GERSTNER_GPU_MAX_WAVES) {
        throw new RangeError(`createGerstnerGpuSurface: ${field.count} waves exceeds ${GERSTNER_GPU_MAX_WAVES}`);
    }
    if (!(options.sizeX > 0) || !(options.sizeZ > 0)) {
        throw new RangeError("createGerstnerGpuSurface: sizeX and sizeZ must be > 0");
    }
    if (!Number.isInteger(options.segmentsX) || options.segmentsX < 1 || !Number.isInteger(options.segmentsZ) || options.segmentsZ < 1) {
        throw new RangeError("createGerstnerGpuSurface: segmentsX and segmentsZ must be integers >= 1");
    }

    const dirKW = Array.from({ length: GERSTNER_GPU_MAX_WAVES }, () => new Vector4());
    const ampSteepPhase = Array.from({ length: GERSTNER_GPU_MAX_WAVES }, () => new Vector4());
    const dirNode = uniformArray(dirKW, "vec4");
    const aspNode = uniformArray(ampSteepPhase, "vec4");
    const timeNode = uniform(0);
    const levelNode = uniform(field.level);
    const countNode = uniform(field.count);
    const dirScratch = new Float32Array(GERSTNER_GPU_MAX_WAVES * 4);
    const aspScratch = new Float32Array(GERSTNER_GPU_MAX_WAVES * 4);

    const x0 = positionLocal.x;
    const z0 = positionLocal.z;
    const fx = float(0).toVar();
    const fz = float(0).toVar();
    const h = float(0).toVar();
    const a = float(1).toVar();
    const b = float(1).toVar();
    const c = float(0).toVar();
    const p = float(0).toVar();
    const q = float(0).toVar();

    Loop(GERSTNER_GPU_MAX_WAVES, ({ i }) => {
        If(int(i).lessThan(int(countNode)), () => {
            const dir = dirNode.element(i) as unknown as TslNode<"vec4">;
            const asp = aspNode.element(i) as unknown as TslNode<"vec4">;
            const Dx = dir.x;
            const Dz = dir.y;
            const k = dir.z;
            const omega = dir.w;
            const amplitude = asp.x;
            const steep = asp.y;
            const phase = asp.z;
            const disp = asp.w;
            const theta = k.mul(Dx.mul(x0).add(Dz.mul(z0))).sub(omega.mul(timeNode)).add(phase);
            const s = sin(theta);
            const co = cos(theta);
            fx.addAssign(Dx.mul(disp).mul(co));
            fz.addAssign(Dz.mul(disp).mul(co));
            const ss = steep.mul(s);
            a.subAssign(ss.mul(Dx).mul(Dx));
            b.subAssign(ss.mul(Dz).mul(Dz));
            c.subAssign(ss.mul(Dx).mul(Dz));
            const ak = amplitude.mul(k).mul(co);
            p.addAssign(ak.mul(Dx));
            q.addAssign(ak.mul(Dz));
            h.addAssign(amplitude.mul(s));
        });
    });

    const material = new MeshStandardNodeMaterial();
    material.color.set("#1a4c66");
    material.roughness = 0.35;
    material.metalness = 0;
    material.positionNode = vec3(x0.add(fx), levelNode.add(h), z0.add(fz));
    material.normalNode = transformNormalToView(normalize(cross(vec3(c, q, b), vec3(a, p, c))));

    return {
        geometry: createRestGrid(options.sizeX, options.sizeZ, options.segmentsX, options.segmentsZ),
        material,
        sync(timeSec: number) {
            if (!Number.isFinite(timeSec)) {
                throw new RangeError(`GerstnerGpuSurface.sync: time must be finite, got ${timeSec}`);
            }
            field.writeUniformBuffers(dirScratch, aspScratch);
            const n = field.count;
            for (let i = 0; i < GERSTNER_GPU_MAX_WAVES; i++) {
                const o = i * 4;
                if (i < n) {
                    dirKW[i]!.set(dirScratch[o]!, dirScratch[o + 1]!, dirScratch[o + 2]!, dirScratch[o + 3]!);
                    ampSteepPhase[i]!.set(aspScratch[o]!, aspScratch[o + 1]!, aspScratch[o + 2]!, aspScratch[o + 3]!);
                } else {
                    dirKW[i]!.set(0, 0, 0, 0);
                    ampSteepPhase[i]!.set(0, 0, 0, 0);
                }
            }
            timeNode.value = timeSec;
            levelNode.value = field.level;
            countNode.value = n;
        },
    };
}

function createRestGrid(sizeX: number, sizeZ: number, segmentsX: number, segmentsZ: number): BufferGeometry {
    const vx = segmentsX + 1;
    const vz = segmentsZ + 1;
    const positions = new Float32Array(vx * vz * 3);
    const uvs = new Float32Array(vx * vz * 2);
    for (let iz = 0; iz < vz; iz++) {
        const z = (iz / segmentsZ - 0.5) * sizeZ;
        for (let ix = 0; ix < vx; ix++) {
            const x = (ix / segmentsX - 0.5) * sizeX;
            const v = iz * vx + ix;
            positions[v * 3] = x;
            positions[v * 3 + 1] = 0;
            positions[v * 3 + 2] = z;
            uvs[v * 2] = ix / segmentsX;
            uvs[v * 2 + 1] = iz / segmentsZ;
        }
    }
    const indices = new Uint32Array(segmentsX * segmentsZ * 6);
    let cursor = 0;
    for (let iz = 0; iz < segmentsZ; iz++) {
        for (let ix = 0; ix < segmentsX; ix++) {
            const a = iz * vx + ix;
            const b = a + 1;
            const c = a + vx;
            const d = c + 1;
            indices[cursor++] = a;
            indices[cursor++] = c;
            indices[cursor++] = b;
            indices[cursor++] = b;
            indices[cursor++] = c;
            indices[cursor++] = d;
        }
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(positions, 3));
    geometry.setAttribute("uv", new BufferAttribute(uvs, 2));
    geometry.setIndex(new BufferAttribute(indices, 1));
    return geometry;
}

/** The mesh still needs `sync` once per frame with the physics clock. */
export function createGerstnerMesh(field: WaveField, options: GerstnerGpuOptions): Mesh<BufferGeometry, MeshStandardNodeMaterial> & { sync: (timeSec: number) => void } {
    const surface = createGerstnerGpuSurface(field, options);
    const mesh = new Mesh(surface.geometry, surface.material);
    mesh.frustumCulled = false;
    return Object.assign(mesh, { sync: surface.sync });
}
