import { exportKhrBundleToGlb } from "../cad/vehicleExport.ts";
export { exportKhrBundleToGlb };
import * as THREE from "three";
import type { KolmoAssetBundle } from "../cad/bundle.ts";
import { compileKolmoCad } from "../cad/compile.ts";
import { readKolmoBundle } from "../cad/vehicleGlb.ts";
import { clearSharedCachedTextures } from "../cad/presentation.ts";
import { disposeKhrBundle } from "@khr3/core/bundle";
import { carDrawing, type CarDrawingOptions } from "./carDocument.ts";
import {
    GENE_WORD,
    applyCarRecipe,
    formatKolmogorovGene,
    formatKolmogorovGene as formatGarageGene,
    packKolmogorovGene as packGarageGene,
    parseKolmogorovGene as parseGarageGene,
    unpackKolmogorovGene as unpackGarageGene,
    type CarRecipe,
} from "./garage/vehicleBlueprint.ts";
import {
    buildProceduralVehicle,
    type BuiltVehicleRig,
} from "./garage/vehicleBuilder.ts";
import {
    DEFAULT_LOADOUT,
    type VehicleArchetypeId,
    type VehicleLoadout,
} from "./garage/vehicleSpecs.ts";

export {
    GENE_WORD,
    applyCarRecipe,
    buildProceduralVehicle,
    formatGarageGene,
    packGarageGene,
    parseGarageGene,
    unpackGarageGene,
    type BuiltVehicleRig,
    type CarRecipe,
    type VehicleArchetypeId,
    type VehicleLoadout,
};

export function buildVehicle(
    archetypeOrLoadout: VehicleArchetypeId | VehicleLoadout,
    loadout?: VehicleLoadout,
): BuiltVehicleRig {
    const resolved: VehicleLoadout =
        typeof archetypeOrLoadout === "string"
            ? { ...DEFAULT_LOADOUT, ...loadout, archetype: archetypeOrLoadout }
            : archetypeOrLoadout;
    return buildProceduralVehicle(resolved);
}

export const DERBY_PANEL_ROLES = [
    "door_fl",
    "door_fr",
    "hood",
    "rear_gate",
    "bumper_front",
    "bumper_rear",
] as const;

export type DerbyPanelRole = (typeof DERBY_PANEL_ROLES)[number];

/** How a car compiles: its breakaway armour, engine overrides and name. */
export type CompileKolmogorovCarOptions = CarDrawingOptions;

/** A drawn car compiled by khr3 CAD, named as Kolmo names its cars. */
function compileCar(loadout: VehicleLoadout, options: CompileKolmogorovCarOptions, defaultSceneName: string, geneTag: string): KolmoAssetBundle {
    const bundle = readKolmoBundle(compileKolmoCad(carDrawing(loadout, options)).toBundle());
    bundle.scene.name = options.label ? `KolmoCar_${options.label.replace(/[^a-zA-Z0-9_-]/g, "_")}` : defaultSceneName;
    bundle.scene.userData = { ...bundle.scene.userData, kolmogorovGene: geneTag, kolmogorovArchetype: loadout.archetype };
    return bundle;
}

/**
 * Compiles any Kolmogorov Car Gene (`0x00000000..0xFFFFFFFF` or 5-byte `GENE_WORD` multi-archetype gene)
 * through khr3 CAD into a `KolmoAssetBundle`: shape-cast wheel triggers, breakaway panels including all
 * six `DERBY_PANEL_ROLES`, the drawing's part masses and optional twin rear boost thrusters (`bit 31`).
 */
export function compileKolmogorovCarBundle(gene: number, options: CompileKolmogorovCarOptions = {}): KolmoAssetBundle {
    const geneTag = gene >= GENE_WORD ? formatGarageGene(gene) : formatKolmogorovGene(gene >>> 0);
    return compileCar(unpackGarageGene(gene), options, `KolmoCar_${geneTag}`, geneTag);
}

/**
 * Compiles a declarative `CarRecipe` (or a gene string) through khr3 CAD into a `KolmoAssetBundle`.
 * The engine holds no named vehicles; consuming applications supply their own recipes.
 */
export function compileKolmogorovRecipeBundle(recipe: CarRecipe | string, options: CompileKolmogorovCarOptions = {}): KolmoAssetBundle {
    const loadout = applyCarRecipe(DEFAULT_LOADOUT, recipe);
    const slugTag = typeof recipe === "string" ? recipe : formatGarageGene(packGarageGene(loadout));
    return compileCar(loadout, options, `KolmoCar_${slugTag.replace(/[^a-zA-Z0-9_-]/g, "_")}`, formatGarageGene(packGarageGene(loadout)));
}

/**
 * Exports any Kolmogorov Car Gene to a spec-valid Khronos glTF 2.0 `.glb` binary
 * carrying `KHR_physics_rigid_bodies`, `KHR_implicit_shapes`, wheel, and thruster metadata.
 */
export async function exportKolmogorovCarGlb(source: number | CarRecipe, options: CompileKolmogorovCarOptions = {}): Promise<Uint8Array> {
    const bundle = typeof source === "number" ? compileKolmogorovCarBundle(source, options) : compileKolmogorovRecipeBundle(source, options);
    try {
        return await exportKhrBundleToGlb(bundle);
    } finally {
        disposeRigBundle(bundle);
    }
}

/** Frees a compiled asset bundle: its cached surface textures, geometries and materials. */
export function disposeRigBundle(bundle: KolmoAssetBundle): void {
    for (const root of [bundle.scene, ...bundle.wheels.map((w) => w.object), ...bundle.propellers.map((p) => p.object)]) {
        root.traverse((obj) => {
            if (!(obj instanceof THREE.Mesh) || !obj.material) return;
            for (const mat of Array.isArray(obj.material) ? obj.material : [obj.material]) clearSharedCachedTextures(mat);
        });
    }
    disposeKhrBundle(bundle);
}

export { loadKhrGlb } from "@khr3/core/bundle";
