import { integrateObjectMassProperties } from "@khr3/cad";
import type { Object3D } from "three";

/**
 * Preserve each stock assembly's mass budget as an effective density.
 * CAD integrates closed solids by volume and thin skins by area. If a
 * change in tessellation switches the closure test, compare like surfaces.
 */
export function recipeMassKg(stockKg: number, stock: Object3D, edited: Object3D): number {
    const reference = integrateObjectMassProperties(stock, stock);
    const current = integrateObjectMassProperties(edited, edited);
    if (!reference || !current) return stockKg;
    if (
        reference.closedMeshCount !== current.closedMeshCount ||
        reference.openMeshCount !== current.openMeshCount
    ) {
        return (stockKg * current.areaM2) / reference.areaM2;
    }
    const density = stockKg / reference.massKg;
    return density * current.massKg;
}
