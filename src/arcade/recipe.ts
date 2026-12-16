import { z } from "zod";
import { GameDocumentSchema, SceneDocumentSchema } from "../authoring/index.ts";

export const ARCADE_WINGS = ["northwest", "northeast", "southeast", "southwest"] as const;
export type ArcadeWing = typeof ARCADE_WINGS[number];

const color = z.number().int().min(0).max(0xffffff);
export const ArcadeContentSchema = z.union([
  GameDocumentSchema,
  SceneDocumentSchema,
  z.strictObject({ schema: z.literal("kolmo.local-glb"), file: z.string().min(1), sha256: z.string().regex(/^[a-f0-9]{64}$/) }),
]);
const assignment = z.strictObject({
  tech: z.enum(["rgb-crt", "rgb-lcd"]).optional(),
  target: z.enum(["screen", "marquee"]).optional(),
  content: ArcadeContentSchema.optional(),
});
export type ArcadeAssignment = z.infer<typeof assignment>;

export const ArcadeRecipeSchema = z.strictObject({
  schema: z.literal("kolmo.arcade").default("kolmo.arcade"),
  schemaVersion: z.literal(1).default(1),
  cabinetsPerRow: z.number().int().min(1).max(32).default(5),
  pitchM: z.number().min(0.8).max(2).default(1.12),
  lobbyRadiusM: z.number().min(3.5).max(10).default(4.2),
  wingColors: z.partialRecord(z.enum(ARCADE_WINGS), color).default({}),
  cabinetColor: color.default(0x862ee9),
  carpetColor: color.default(0x221b40),
  stations: z.record(z.string(), assignment).default({}),
}).superRefine(({ cabinetsPerRow, stations }, ctx) => {
  for (const id of Object.keys(stations)) {
    const match = /^([a-z]+)-[ab]([1-9]\d*)$/.exec(id);
    if (!match || !ARCADE_WINGS.some(wing => wing === match[1]) || Number(match[2]) > cabinetsPerRow) {
      ctx.addIssue({ code: "custom", path: ["stations", id], message: "No cabinet at " + id });
    }
  }
});

export type ArcadeOptions = z.input<typeof ArcadeRecipeSchema>;
export type ArcadeRecipe = z.output<typeof ArcadeRecipeSchema>;
