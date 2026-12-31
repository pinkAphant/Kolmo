import { attachStandardGltfDecoders, disposeKhrBundle, loadKhrGlb } from "@khr3/core/bundle";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { KolmoAssetBundle } from "./bundle.ts";
import { readKolmoBundle } from "./vehicleGlb.ts";

// readScene needs the original parser's node associations. Retain them only
// for rigs, so a vehicle mount can use the Gate's geometry and textures too.
const rigs = new WeakMap<KolmoAssetBundle, GLTF>();

export function vehicleSource(bundle: KolmoAssetBundle): GLTF | undefined {
    return rigs.get(bundle);
}

export async function loadGameGlb(bytes: ArrayBuffer): Promise<KolmoAssetBundle> {
    const loader = new GLTFLoader();
    attachStandardGltfDecoders(loader);
    let source: GLTF | undefined;
    loader.register(() => ({
        name: "KolmoVehicleSource",
        afterRoot(gltf) {
            source = gltf;
            return null;
        },
    }));
    const asset = await loadKhrGlb(bytes, { loader });
    try {
        const bundle = readKolmoBundle(asset);
        if (source && (bundle.wheels.length || bundle.propellers.length)) rigs.set(bundle, source);
        return bundle;
    } catch (error) {
        disposeKhrBundle(asset);
        throw error;
    }
}
