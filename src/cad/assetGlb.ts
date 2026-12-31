import { disposeKhrBundle, loadKhrGlb } from "@khr3/core/bundle";
import type { KolmoAssetBundle } from "./bundle.ts";
import { readKolmoBundle } from "./vehicleGlb.ts";

export async function loadAssetGlb(bytes: ArrayBuffer): Promise<KolmoAssetBundle> {
    const asset = await loadKhrGlb(bytes);
    try {
        return readKolmoBundle(asset);
    } catch (error) {
        disposeKhrBundle(asset);
        throw error;
    }
}
