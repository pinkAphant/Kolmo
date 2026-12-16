import test from "node:test";
import assert from "node:assert/strict";
import { disposeKhrBundle } from "@khr3/core";
import { CAR_RECIPE_PRESETS, compileKolmogorovRecipeBundle } from "@pinkaphant/kolmo/cars";
import { ARCHETYPE_SPECS, compileAircraftBundle } from "@pinkaphant/kolmo/aircraft";
import { VESSEL_IDS, compileVesselBundle } from "@pinkaphant/kolmo/watercraft";
import { HOUSE_PRESET_RECIPES, compileBuildingBundle } from "@pinkaphant/kolmo/buildings";
import { SCREEN_ARCHETYPE_IDS, compileScreenBundle } from "@pinkaphant/kolmo/screens";
import { compilePersonBundle } from "@pinkaphant/kolmo/people";

const groups = [
  ["cars", Object.keys(CAR_RECIPE_PRESETS), key => compileKolmogorovRecipeBundle(CAR_RECIPE_PRESETS[key].recipe)],
  ["aircraft", Object.keys(ARCHETYPE_SPECS), compileAircraftBundle],
  ["watercraft", VESSEL_IDS, compileVesselBundle],
  ["buildings", HOUSE_PRESET_RECIPES.map(p => p.id), compileBuildingBundle],
  ["screens", SCREEN_ARCHETYPE_IDS, compileScreenBundle],
  ["people", ["default"], () => compilePersonBundle()],
];

for (const [group, presets, compile] of groups) {
  test(`CAD Studio ${group} presets produce scenes`, () => {
    assert.ok(presets.length);
    for (const preset of presets) {
      const bundle = compile(preset);
      try {
        assert.ok(bundle.scene.children.length, `${group}: ${preset}`);
      } finally {
        disposeKhrBundle(bundle, { disposeTemplate: true });
      }
    }
  });
}
