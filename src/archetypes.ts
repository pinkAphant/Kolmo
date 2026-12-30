import { compileProfileProp, profileStocks } from "./cad/roundProp.ts";
import { ISLAND_PROP_IDS, compileIslandProp } from "./cad/islandProps.ts";
import { carInputs } from "./workshopDimensions.ts";
import { Vector3 } from "three";
import { implicitCollider } from "@khr3/cad";
import type { KolmoAssetBundle } from "./cad/bundle.ts";
import { compileKolmogorovRecipeBundle as car, compileKolmogorovSpacecraftBundle } from "./cars/index.ts";
import { ARCHETYPE_SPECS, compileAircraftBundle } from "./aircraft/index.ts";
import { VESSEL_IDS, compileVesselBundle } from "./watercraft/index.ts";
import { WEAPON_ARCHETYPES, compileArmoryWeaponBundle } from "./firearms/index.ts";
import { MELEE_PRESETS, compileMeleeBundle } from "./blades/index.ts";
import { HOUSE_PRESET_RECIPES, compileBuildingBundle } from "./buildings/index.ts";
import { SCREEN_ARCHETYPE_IDS, compileScreenBundle } from "./screens/index.ts";
import { DEFAULT_PERSON_RECIPE, compilePersonBundle } from "./people/index.ts";
import { ARCHETYPE_SPECS as chassis } from "./cars/garage/vehicleSpecs.ts";

const keys = <T extends object>(obj: T) => Object.keys(obj) as (keyof T & string)[];
function family<T extends string>(
    group: string,
    ids: readonly T[],
    build: (id: T, params: Record<string, number>) => KolmoAssetBundle,
) {
    return ids.map((id) => ({
        key: group + "/" + id,
        group,
        id,
        build: (params: Record<string, number> = {}) => {
            const bundle = build(id, params);
            for (const body of bundle.bodies) body.colliders = body.colliders.map(implicitCollider);
            return bundle;
        },
    }));
}

/** Descriptors only. Each call to build owns a fresh scene, bodies and sockets. */
export const KOLMO_ARCHETYPES = [
    ...family("chassis", keys(chassis), (archetype, params) => car(carInputs(archetype, params))),
    ...family("aircraft", keys(ARCHETYPE_SPECS), (id, p) =>
        compileAircraftBundle(id, {
            wingspanScale: p.spanScale ?? 1,
            fuselageScale: p.lengthScale ?? 1,
        }),
    ),
    ...family("space", ["spacecraft"], (_, p) =>
        compileKolmogorovSpacecraftBundle(undefined, p.spanScale, p.lengthScale),
    ),
    ...family("watercraft", VESSEL_IDS, (id, p) => compileVesselBundle(id, undefined, p)),
    ...family("firearms", keys(WEAPON_ARCHETYPES), (id, { gripRakeDeg }) => {
        const bundle = compileArmoryWeaponBundle(id, gripRakeDeg === undefined ? {} : { gripRakeDeg });
        const pivot = bundle.scene.getObjectByName("Grip_RakePivot")!;
        const end = pivot.localToWorld(new Vector3(0, -0.1, 0));
        const tangent = new Vector3(1, 0, 0)
            .cross(end.clone().sub(pivot.getWorldPosition(new Vector3())))
            .multiplyScalar(Math.PI / 180);
        bundle.constructionPoints = { gripRakeDeg: { position: end.toArray(), tangent: tangent.toArray() } };
        return bundle;
    }),
    ...family(
        "blades",
        MELEE_PRESETS.map((p) => p.id),
        (id, { gripLengthM }) => {
            const params = MELEE_PRESETS.find((p) => p.id === id)!.params;
            const gripLength = gripLengthM ?? params.gripLength;
            const bundle = compileMeleeBundle({ ...params, gripLength });
            bundle.constructionPoints = { gripLengthM: { position: [0, gripLength / 2, 0], tangent: [0, 0.5, 0] } };
            return bundle;
        },
    ),
    ...family(
        "buildings",
        HOUSE_PRESET_RECIPES.map((p) => p.id),
        (id, p) => compileBuildingBundle(id, { dimensions: p }),
    ),
    ...family("screens", SCREEN_ARCHETYPE_IDS, (id, p) => compileScreenBundle(id, { dimensions: p })),
    ...family("props", keys(profileStocks), compileProfileProp),
    ...family("props", ISLAND_PROP_IDS, compileIslandProp),
    ...family("people", ["person"], (_, { heightM = DEFAULT_PERSON_RECIPE.heightM }) => {
        const bundle = compilePersonBundle({ heightM });
        bundle.constructionPoints = { heightM: { position: [0, heightM, 0], tangent: [0, 1, 0] } };
        return bundle;
    }),
] as const;

export function getArchetype(key: string) {
    const entry = KOLMO_ARCHETYPES.find((a) => a.key === key);
    if (!entry) throw new RangeError("Unknown Kolmo archetype: " + key);
    return entry;
}
