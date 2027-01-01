// Every Kolmo CAD schema compiles here, with Rapier as khr3's mass authority. A body that mixes densities
// (a wooden grip on a steel blade, glass in a steel door) gets its inertia from Rapier, so await
// initRapier() once before compiling such an asset, as <Physics> does in the browser.
import RAPIER from "@pinkaphant/rapier3d-simd-compat";
import { compileCadDocument, type CadOverrides, type KhrCadDocument } from "@khr3/cad";

let ready: Promise<void> | undefined;
/** Load Rapier's WebAssembly once. */
export function initRapier(): Promise<void> {
    return ready ??= RAPIER.init();
}

export function compileKolmoCad(document: KhrCadDocument, values?: CadOverrides) {
    return compileCadDocument(document, values, { rapier: RAPIER });
}
