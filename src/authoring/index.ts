import { z } from "zod";
import { PIECE_KINDS } from "@khr3/c12";

const finite = z.number().finite();
const vec3 = z.tuple([finite, finite, finite]);
const version = z.string().regex(/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/);

export const C12LayoutPieceKindSchema = z.enum(PIECE_KINDS);
export type C12LayoutPieceKind = z.infer<typeof C12LayoutPieceKindSchema>;

export const C12LayoutModuleSchema = z.object({
    instanceId: z.string().min(1).max(128),
    kind: C12LayoutPieceKindSchema,
    position: vec3,
    yawStep: z.number().int().min(0).max(11),
});
export type C12LayoutModule = z.infer<typeof C12LayoutModuleSchema>;

export const C12LayoutSchema = z.object({
    schema: z.literal("kolmo.c12-layout"),
    schemaVersion: z.literal(1),
    modules: z.array(C12LayoutModuleSchema),
});
export type C12Layout = z.infer<typeof C12LayoutSchema>;

const validationIssue = z.object({
    severity: z.enum(["error", "warning", "info"]),
    code: z.string().min(1),
    message: z.string(),
});

export const AssetManifestSchema = z.object({
    id: z.string().min(1),
    revision: z.string().min(1),
    engine: z.object({
        minVersion: version,
        maxVersion: version.optional(),
    }),
    artifacts: z.object({
        glb: z.object({
            uri: z.string().min(1),
            byteLength: z.number().int().nonnegative(),
            digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
        }),
    }),
    validation: z.object({
        status: z.enum(["passed", "failed", "pending"]),
        issues: z.array(validationIssue),
    }).optional(),
});
export type AssetManifest = z.infer<typeof AssetManifestSchema>;

export const AssetDocumentSchema = z.object({
    manifest: AssetManifestSchema,
});
export type AssetDocument = z.infer<typeof AssetDocumentSchema>;

export const WireRuleSchema = z.object({
    id: z.string().min(1).max(128),
    sourceId: z.string().min(1).max(128),
    sourceSocket: z.string().min(1).max(128),
    targetId: z.string().min(1).max(128),
    targetSocket: z.string().min(1).max(128),
});
export type WireRule = z.infer<typeof WireRuleSchema>;

export function serializeWireRule(rule: WireRule): string {
    return JSON.stringify(WireRuleSchema.parse(rule));
}

export function parseWireRule(value: unknown): WireRule {
    return WireRuleSchema.parse(value);
}

const documentRef = z.object({
    schema: z.string().min(1),
    id: z.string().min(1).optional(),
    uri: z.string().min(1).optional(),
});

/** A playable document an arcade cabinet can host. */
export const GameDocumentSchema = z.object({
    schema: z.literal("kolmo.game"),
    id: z.string().min(1),
    title: z.string().min(1).optional(),
});

/** A scene document an arcade cabinet can display. */
export const SceneDocumentSchema = z.object({
    schema: z.literal("kolmo.scene"),
    id: z.string().min(1),
    scene: documentRef.optional(),
});
