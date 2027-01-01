import { disposeObjectTree } from "../../src/cad/presentation.ts";
import { disposeKhrBundle } from "@khr3/core/bundle";
import { isSharedCadMaterial, type KhrCadDocument } from "@khr3/cad";
import { compileKolmoCad } from "../../src/cad/compile.ts";
import type { Material, Mesh, Object3D } from "three";
import { loadRawGatePreview } from "../../src/gate.ts";
import type { KolmoAssetBundle } from "../../src/cad/bundle.ts";
import type { Thumbnail } from "./ThumbnailCache.ts";

export function generatedPreview(key: string, build: () => KolmoAssetBundle): Thumbnail {
    return { key, build: () => {
        const bundle = build();
        return { scene: bundle.scene, dispose: () => disposeKhrBundle(bundle) };
    } };
}

export function rawPreview(key: string, fetch: (signal: AbortSignal) => Promise<ArrayBuffer>): Thumbnail {
    return { key, load: async signal => {
        const bytes = await fetch(signal);
        signal.throwIfAborted();
        const { scene } = await loadRawGatePreview(bytes);
        return { scene, dispose: () => disposeObjectTree(scene, { disposeTextures: true }) };
    } };
}

/** A CAD asset's picture is the scene its schema compiles to, the same scene <KhrCad> draws. */
/** `document` is read only when the thumbnail is drawn. */
export function cadPreview(key: string, document: () => KhrCadDocument): Thumbnail {
    return { key, build: () => {
        const { scene } = compileKolmoCad(document());
        return { scene, dispose: () => disposeCompiled(scene) };
    } };
}

// The same release <KhrCad> does: geometry and per-part materials, never the materials khr3 shares.
function disposeCompiled(root: Object3D) {
    const materials = new Set<Material>();
    root.traverse(node => {
        const mesh = node as Mesh;
        mesh.geometry?.dispose();
        for (const m of [mesh.material ?? []].flat()) if (!isSharedCadMaterial(m)) materials.add(m);
    });
    for (const m of materials) m.dispose();
}
