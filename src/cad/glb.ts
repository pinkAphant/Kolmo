import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import {
    attachStandardGltfDecoders, createHeadlessTexturePlugin, isHeadlessTextureEnv,
    loadKhrGlb, validateGlbHeader,
} from "@khr3/core";

/** Imported meshes and skeletons may still have authoring scale before their SI bake. */
export function readUnnormalizedGlb(bytes: ArrayBuffer) {
    validateGlbHeader(bytes);
    const loader = new GLTFLoader();
    attachStandardGltfDecoders(loader);
    if (isHeadlessTextureEnv()) loader.register(createHeadlessTexturePlugin());
    return loader.parseAsync(bytes, "");
}

/** Core validates the scene and physics. Keep the clips which live on GLTF, outside its scene. */
export async function loadAnimatedKhrGlb(bytes: ArrayBuffer | Uint8Array) {
    const loader = new GLTFLoader();
    attachStandardGltfDecoders(loader);
    loader.register(() => ({
        name: "kolmo_animations",
        afterRoot(gltf) {
            gltf.scene.animations = gltf.animations;
            return null;
        },
    }));
    return loadKhrGlb(bytes, { loader });
}
