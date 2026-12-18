/**
 * `@pinkaphant/kolmo/tsl` — Headless Three.js WebGPU / TSL rendering primitives for crisp 1080p
 * clarity, perspective-correct clip-space vertex snapping (zero affine UV swimming), and branchless
 * 4x4 ordered Bayer RGB555 / RGB333 quantization.
 *
 * Pure `three/tsl` + `three/webgpu`. Zero React, R3F, Rapier, or DOM side effects at module scope.
 */
import * as THREE from "three";
import {
    Fn,
    abs,
    cameraProjectionMatrix,
    clamp,
    float,
    floor,
    mod,
    modelViewMatrix,
    output,
    positionLocal,
    screenCoordinate,
    select,
    vec2,
    vec4,
} from "three/tsl";
import {
    MeshLambertNodeMaterial,
    MeshStandardNodeMaterial,
    WebGPURenderer,
    type Node,
} from "three/webgpu";

export type TslColorBits = 3 | 4 | 5 | 6 | 8;

export interface WebGpuRendererFactoryOptions {
    readonly antialias?: boolean;
    readonly alpha?: boolean;
    readonly forceWebGL?: boolean;
    readonly powerPreference?: "high-performance" | "low-power";
}

/**
 * Returns an async renderer factory compatible with `<Game gl={createWebGpuRendererFactory()} />`
 * and R3F `<Canvas gl={...} />`. Uses `WebGPURenderer` with automatic WebGL2 fallback.
 */
export function createWebGpuRendererFactory(
    options: WebGpuRendererFactoryOptions = {},
): (defaultProps: { canvas?: HTMLCanvasElement | OffscreenCanvas }) => Promise<WebGPURenderer> {
    return async (defaultProps) => {
        const renderer = new WebGPURenderer({
            canvas: defaultProps.canvas as HTMLCanvasElement | undefined,
            antialias: options.antialias ?? false,
            alpha: options.alpha ?? false,
            forceWebGL: options.forceWebGL ?? false,
            powerPreference: options.powerPreference ?? "high-performance",
        });
        await renderer.init();
        return renderer;
    };
}

/**
 * Pure reference evaluator for the canonical 4x4 ordered Bayer matrix in `[-15/32, +15/32]`,
 * matching the branchless TSL `bayer4x4Node` bit-for-bit.
 */
export function evaluateBayer4x4(x: number, y: number): number {
    const ix = ((Math.floor(x) % 4) + 4) % 4;
    const iy = ((Math.floor(y) % 4) + 4) % 4;
    const x0 = ix & 1;
    const y0 = iy & 1;
    const x1 = (ix >>> 1) & 1;
    const y1 = (iy >>> 1) & 1;
    const idx = ((x0 ^ y0) << 3) | (y0 << 2) | ((x1 ^ y1) << 1) | y1;
    return (idx + 0.5) / 16 - 0.5;
}

/**
 * Branchless 4x4 ordered Bayer threshold node in `[-15/32, +15/32]` using pure `floor`/`mod`/`abs`
 * arithmetic (zero texture lookups, identical across WebGPU WGSL and WebGL2 GLSL).
 */
export function bayer4x4Node(coord: Node<"vec2"> = screenCoordinate.xy): Node<"float"> {
    return Fn(() => {
        const fx = floor(coord.x);
        const fy = floor(coord.y);
        const x0 = mod(fx, float(2.0));
        const y0 = mod(fy, float(2.0));
        const x1 = mod(floor(fx.mul(0.5)), float(2.0));
        const y1 = mod(floor(fy.mul(0.5)), float(2.0));
        const bit3 = abs(x0.sub(y0));
        const bit1 = abs(x1.sub(y1));
        const idx = bit3.mul(8.0).add(y0.mul(4.0)).add(bit1.mul(2.0)).add(y1);
        return idx.add(0.5).div(16.0).sub(0.5);
    })();
}

export interface RgbQuantizeOptions {
    /** Bits per RGB channel (`5` = RGB555 / 32 steps, `3` = RGB333 / 8 steps; default `5`). */
    readonly bitsPerChannel?: TslColorBits;
    /** Ordered Bayer dither strength in `[0, 1]` (`default: 1.0`). */
    readonly ditherMix?: number;
    /** Optional pixel-space coordinate node (`default: screenCoordinate.xy`). */
    readonly coord?: Node<"vec2">;
}

/**
 * Quantizes an RGB `vec3` node to `bitsPerChannel` (e.g. RGB555 = 31 intervals, RGB333 = 7 intervals)
 * with 4x4 ordered Bayer dithering.
 */
export function quantizeRgbBayerNode(rgbNode: Node<"vec3">, options: RgbQuantizeOptions = {}): Node<"vec3"> {
    const bits = options.bitsPerChannel ?? 5;
    const levels = (1 << bits) - 1;
    const ditherMix = Math.max(0, Math.min(1, options.ditherMix ?? 1.0));
    const coord = options.coord ?? screenCoordinate.xy;

    return Fn(() => {
        const threshold = bayer4x4Node(coord).mul(ditherMix / levels);
        const dithered = clamp(rgbNode.add(threshold), float(0.0), float(1.0));
        return floor(dithered.mul(levels).add(0.5)).div(levels);
    })();
}

/**
 * Wraps a `PostProcessing` `pass(scene, camera)` RGBA node into an RGB555/RGB333 ordered-Bayer
 * output node while preserving alpha untouched.
 */
export function applyRgbBayerPostNode(sceneColorNode: Node<"vec4">, options: RgbQuantizeOptions = {}): Node<"vec4"> {
    return Fn(() => {
        const quantized = quantizeRgbBayerNode(sceneColorNode.rgb, options);
        return vec4(quantized, sceneColorNode.a);
    })();
}

/**
 * Perspective-correct clip-space vertex snapping node (`floor(clip.xy / clip.w * grid) / grid * clip.w`).
 * Snaps vertex positions to a virtual sub-pixel grid while preserving `clip.w` so UVs interpolate
 * cleanly with zero affine swimming.
 */
export function createClipSpaceSnapNode(gridX = 320, gridY = 240): Node<"vec4"> {
    const gx = Math.max(16, gridX);
    const gy = Math.max(16, gridY);
    return Fn(() => {
        const clip = cameraProjectionMatrix.mul(modelViewMatrix.mul(vec4(positionLocal, 1.0)));
        const safeW = select(abs(clip.w).lessThan(1e-5), float(1e-5), clip.w);
        const ndc = clip.xy.div(safeW);
        const halfGrid = vec2(gx * 0.5, gy * 0.5);
        const snappedNdc = floor(ndc.mul(halfGrid).add(0.5)).div(halfGrid);
        return vec4(snappedNdc.mul(safeW), clip.z, safeW);
    })();
}

export interface CrispRetroMaterialOptions {
    readonly color?: THREE.ColorRepresentation;
    readonly flatShading?: boolean;
    /** Lighting model: `"lambert"` (crisp Gouraud/flat clarity) or `"standard"`. Default `"lambert"`. */
    readonly model?: "lambert" | "standard";
    readonly roughness?: number;
    readonly metalness?: number;
    /** Optional virtual clip-space vertex snap grid `[gridX, gridY]` (e.g. `[320, 240]`); omit for unsnapped 1080p vertices. */
    readonly snapGrid?: readonly [number, number] | null;
    /** Optional per-material RGB quantization bits (`5` = RGB555, `3` = RGB333); omit to quantize in post-pass instead. */
    readonly bitsPerChannel?: TslColorBits | null;
    readonly ditherMix?: number;
}

/**
 * Builds a WebGPU/WebGL2-ready Three.js `NodeMaterial` with crisp flat/Gouraud lighting,
 * optional perspective-correct clip-space vertex snap, and optional per-material RGB555/RGB333 Bayer dithering.
 */
export function createCrispRetroNodeMaterial(
    options: CrispRetroMaterialOptions = {},
): MeshLambertNodeMaterial | MeshStandardNodeMaterial {
    const flatShading = options.flatShading ?? true;
    const baseColor = new THREE.Color(options.color ?? 0xd8dee9);

    const material =
        options.model === "standard"
            ? new MeshStandardNodeMaterial({
                  color: baseColor,
                  flatShading,
                  roughness: options.roughness ?? 0.65,
                  metalness: options.metalness ?? 0.1,
              })
            : new MeshLambertNodeMaterial({
                  color: baseColor,
                  flatShading,
              });

    if (options.snapGrid) {
        material.vertexNode = createClipSpaceSnapNode(options.snapGrid[0], options.snapGrid[1]);
    }

    if (options.bitsPerChannel != null) {
        material.outputNode = applyRgbBayerPostNode(output, {
            bitsPerChannel: options.bitsPerChannel,
            ditherMix: options.ditherMix ?? 1.0,
        });
    }

    return material;
}
