import type { HousePiece, HouseRecipeJSON, PlacedGlbProp } from '../types/houseSchema';
import { deserializeHouseRecipe, serializeHouseRecipe } from './houseRecipes';

export interface HouseRecipeFile {
  readonly fileName: string;
  readonly json: string;
  readonly recipe: HouseRecipeJSON;
}

export function recipeFileName(name: string): string {
  const safe = name.trim().replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  return `${safe || 'c12-house'}.c12.json`;
}

export function recipeToJsonFile(
  name: string,
  pieces: readonly HousePiece[],
  props?: readonly PlacedGlbProp[],
): HouseRecipeFile {
  const recipe = serializeHouseRecipe(name, pieces, props);
  return {
    fileName: recipeFileName(recipe.name),
    json: `${JSON.stringify(recipe, null, 2)}\n`,
    recipe,
  };
}

export function parseHouseRecipeJson(text: string): {
  name: string;
  pieces: HousePiece[];
  props: PlacedGlbProp[];
} {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`Invalid recipe JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  return deserializeHouseRecipe(raw);
}
