// Every Kolmo CAD schema compiles here, with Rapier as khr3's mass authority. A body that mixes densities
// (a wooden grip on a steel blade, glass in a steel door) gets its inertia from Rapier, so await
// initRapier() once before compiling such an asset, as <Physics> does in the browser.
import RAPIER from "@pinkaphant/rapier3d-simd-compat";
import { compileCadDocument, type CadOverrides, type KhrCadDocument } from "@khr3/cad";
import { disposeSceneResources } from "@khr3/core/bundle";
import { BufferAttribute, BufferGeometry, type Mesh, type MeshStandardMaterial } from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

let ready: Promise<void> | undefined;
/** Load Rapier's WebAssembly once. */
export function initRapier(): Promise<void> {
    return ready ??= RAPIER.init();
}

export function compileKolmoCad(document: KhrCadDocument, values?: CadOverrides) {
    return compileCadDocument(document, values, { rapier: RAPIER });
}

/**
 * A schema drawn once and baked into one vertex-coloured geometry in the asset's frame, for drawing
 * the same asset many times over as an instanced mesh. Colour comes from each solid's material.
 */
export function bakeKolmoCad(document: KhrCadDocument, values?: CadOverrides): BufferGeometry {
    const { scene } = compileKolmoCad(document, values);
    scene.updateMatrixWorld(true);
    const parts: BufferGeometry[] = [];
    scene.traverse(object => {
        const mesh = object as Mesh;
        if (!mesh.isMesh) return;
        const material = mesh.material as MeshStandardMaterial;
        if (material.colorWrite === false || material.visible === false) return;
        const source = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
        const part = new BufferGeometry();
        part.setAttribute("position", source.getAttribute("position").clone().applyMatrix4(mesh.matrixWorld));
        const count = part.getAttribute("position").count;
        const colors = new Float32Array(count * 3);
        for (let i = 0; i < count; i++) colors.set([material.color.r, material.color.g, material.color.b], i * 3);
        part.setAttribute("color", new BufferAttribute(colors, 3));
        source.dispose();
        parts.push(part);
    });
    disposeSceneResources(scene);
    const merged = mergeGeometries(parts);
    for (const part of parts) part.dispose();
    if (!merged) throw new RangeError(`${document.name} draws nothing to bake`);
    merged.computeVertexNormals();
    return merged;
}
