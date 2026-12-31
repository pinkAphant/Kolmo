import * as T from "three";

export type RasterMode = "native" | "ink" | "snap" | "snap-ink" | "auto";

/** A texel covers a whole number of display pixels. Crop the last tile on odd canvases. */
export function rasterSize(width: number, height: number, mode: RasterMode) {
    const step = mode === "auto" ? Math.max(1, Math.round(height / 720))
        : mode === "snap" || mode === "snap-ink" ? 2 : 1;
    return { step, width: Math.ceil(width / step), height: Math.ceil(height / step) };
}

/** Post-projection sampling preserves the original perspective-correct texture interpolation. */
export function createRasterPass() {
    const target = new T.WebGLRenderTarget(1, 1, {
        depthTexture: new T.DepthTexture(1, 1, T.UnsignedIntType),
        minFilter: T.NearestFilter, magFilter: T.NearestFilter, generateMipmaps: false,
        colorSpace: T.SRGBColorSpace,
    });
    const size = new T.Vector2();
    const geometry = new T.BufferGeometry();
    geometry.setAttribute("position", new T.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    const uniforms = {
        image: { value: target.texture }, depth: { value: target.depthTexture },
        grid: { value: 1 }, outline: { value: true }, depthRange: { value: 0 },
    };
    const material = new T.ShaderMaterial({
        uniforms, depthWrite: false, depthTest: false, toneMapped: false,
        vertexShader: "void main() { gl_Position = vec4(position, 1.0); }",
        fragmentShader: `
            uniform sampler2D image;
            uniform sampler2D depth;
            uniform float grid;
            uniform float depthRange;
            uniform bool outline;

            float distanceAt(ivec2 p) {
                p = clamp(p, ivec2(0), textureSize(depth, 0) - 1);
                return exp2(texelFetch(depth, p, 0).x * depthRange) - 1.0;
            }
            // 1/z is affine across a projected plane. Cancel opposite slopes
            // there, then scale by z² to keep the threshold in view meters.
            float jump(float z, float a, float b) {
                float farZ = max(max(a,b), 1e-5);
                float nearZ = max(min(a,b), 1e-5);
                return z * (1.0 - z / farZ - abs(1.0 - z / nearZ));
            }
            void main() {
                ivec2 p = ivec2(floor(gl_FragCoord.xy / grid));
                vec3 col = texelFetch(image, p, 0).rgb;
                if (outline) {
                    float z = distanceAt(p);
                    ivec2 x = ivec2(1,0), y = ivec2(0,1);
                    float edge = max(jump(z, distanceAt(p+x), distanceAt(p-x)),
                                     jump(z, distanceAt(p+y), distanceAt(p-y)));
                    if (edge > max(0.045, z * 0.035)) col = vec3(0.008, 0.011, 0.016);
                }
                gl_FragColor = vec4(col,1.);
                #include <colorspace_fragment>
            }`,
    });
    const screen = new T.Mesh(geometry, material);
    screen.frustumCulled = false;
    const ortho = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    return {
        render(gl: T.WebGLRenderer, scene: T.Scene, camera: T.PerspectiveCamera, mode: RasterMode) {
            if (mode === "native" || !gl.capabilities?.logarithmicDepthBuffer) {
                gl.render(scene, camera);
                return;
            }
            gl.getDrawingBufferSize(size);
            const { width, height, step } = rasterSize(size.x, size.y, mode);
            target.setSize(width, height);
            uniforms.grid.value = step;
            uniforms.outline.value = mode !== "snap";
            uniforms.depthRange.value = Math.log2(1 + camera.far);
            const previous = gl.getRenderTarget();
            gl.setRenderTarget(target);
            try {
                gl.render(scene, camera);
            } finally {
                gl.setRenderTarget(previous);
            }
            // Keep the scene counts when Three renders the final triangle.
            const autoReset = gl.info.autoReset;
            gl.info.autoReset = false;
            try { gl.render(screen, ortho); } finally { gl.info.autoReset = autoReset; }
        },
        dispose() {
            geometry.dispose();
            material.dispose();
            target.dispose();
        },
    };
}
