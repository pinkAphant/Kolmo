import type { KhrCadDocument } from "@khr3/cad";

export declare function parseKolmoYaml(yamlText: string): Record<string, unknown>;
export declare function parseKolmoRecipe(input: string | Record<string, unknown>): Record<string, unknown>;
export declare function lowerKolmoRecipe(recipe: Record<string, unknown>): KhrCadDocument;
export declare const CAR_YAML_RECIPE: string;
