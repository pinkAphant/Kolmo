import { z } from "zod";
import { WorldRecipeSchema } from "../worldRecipe.ts";
export { WorldRecipeSchema, type WorldRecipe } from "../worldRecipe.ts";
import { PIECE_KINDS } from "@khr3/c12";

export const AUTHORING_SCHEMA_VERSION = 1 as const;
export const ASSET_MANIFEST_SCHEMA_ID = "kolmo.asset-manifest" as const;
export const ASSET_DOCUMENT_SCHEMA_ID = "kolmo.asset-document" as const;
export const SCENE_DOCUMENT_SCHEMA_ID = "kolmo.scene-document" as const;
export const GAME_DOCUMENT_SCHEMA_ID = "kolmo.game-document" as const;
export const PROJECT_DOCUMENT_SCHEMA_ID = "kolmo.project-document" as const;
export const AUTHORING_COMMAND_SCHEMA_ID = "kolmo.authoring-command" as const;

export const ASSET_SEMANTIC_KINDS = [
    "vehicle.land",
    "vehicle.water",
    "vehicle.air",
    "character",
    "building",
    "handheld.melee",
    "handheld.firearm",
    "prop",
    "world",
] as const;

export const ASSET_CAPABILITIES = [
    "drivable",
    "flyable",
    "buoyant",
    "boardable",
    "walkable",
    "equippable",
    "skinned",
    "articulated",
    "destructible",
] as const;

const MAX_SAFE_INTEGER = Number.MAX_SAFE_INTEGER;
const identifierPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const semanticVersionPattern =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

const hasNoSurroundingWhitespace = (value: string): boolean => value.trim() === value && value.length > 0;
const isUnique = (values: readonly string[]): boolean => new Set(values).size === values.length;

export const StableIdSchema = z.string().regex(identifierPattern);
export const RevisionSchema = z.number().int().positive().max(MAX_SAFE_INTEGER);
export const SemanticVersionSchema = z.string().max(128).regex(semanticVersionPattern);
export const NonEmptyStringSchema = z.string().max(2048).refine(hasNoSurroundingWhitespace, {
    message: "Expected a non-empty string without surrounding whitespace",
});
export const Sha256DigestSchema = z.string().regex(/^sha256:[0-9a-f]{64}$/);

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export const JsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
    z.union([
        z.null(),
        z.boolean(),
        z.number().finite(),
        z.string(),
        z.array(JsonValueSchema),
        z.record(z.string(), JsonValueSchema),
    ]),
);
export const JsonObjectSchema: z.ZodType<JsonObject> = z.record(z.string(), JsonValueSchema);

export const Vector3Schema = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);

export const C12LayoutPieceKindSchema = z.enum(PIECE_KINDS);
export const C12LayoutModuleSchema = z.strictObject({
    instanceId: StableIdSchema,
    kind: C12LayoutPieceKindSchema,
    position: Vector3Schema,
    yawStep: z.number().int().min(0).max(11),
});

export const C12LayoutSchema = z.strictObject({
    schema: z.literal("kolmo.c12-layout"),
    schemaVersion: z.literal(AUTHORING_SCHEMA_VERSION),
    modules: z.array(C12LayoutModuleSchema),
}).superRefine(({ modules }, ctx) => {
    const ids = new Set<string>();
    for (const [index, { instanceId }] of modules.entries()) {
        if (ids.has(instanceId)) {
            ctx.addIssue({ code: "custom", path: ["modules", index, "instanceId"], message: `Duplicate module ID: ${instanceId}` });
        }
        ids.add(instanceId);
    }
});

export type C12LayoutModule = z.infer<typeof C12LayoutModuleSchema>;
export type C12Layout = z.infer<typeof C12LayoutSchema>;
export const QuaternionSchema = z
    .tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()])
    .refine(([x, y, zValue, w]) => Math.abs(x * x + y * y + zValue * zValue + w * w - 1) <= 1e-6, {
        message: "Quaternion must be normalized",
    });

export const TrsTransformSchema = z.strictObject({
    position: Vector3Schema,
    rotation: QuaternionSchema,
    scale: z.tuple([z.number().finite().positive(), z.number().finite().positive(), z.number().finite().positive()]),
});

export const AssetSemanticKindSchema = z.enum(ASSET_SEMANTIC_KINDS);
export const AssetCapabilitySchema = z.enum(ASSET_CAPABILITIES);

export const VersionedIdentitySchema = z.strictObject({
    id: StableIdSchema,
    version: SemanticVersionSchema,
});

const numericIdentifierPattern = /^\d+$/;

function compareSemVer(left: string, right: string): number {
    const parse = (ver: string) => {
        const withoutBuild = ver.split("+")[0]!;
        const dashIdx = withoutBuild.indexOf("-");
        const coreStr = dashIdx === -1 ? withoutBuild : withoutBuild.slice(0, dashIdx);
        const preStr = dashIdx === -1 ? "" : withoutBuild.slice(dashIdx + 1);
        const [maj, min, pat] = coreStr.split(".").map((n) => Number.parseInt(n, 10));
        return { maj: maj ?? 0, min: min ?? 0, pat: pat ?? 0, pre: preStr ? preStr.split(".") : [] };
    };
    const a = parse(left);
    const b = parse(right);
    if (a.maj !== b.maj) return a.maj < b.maj ? -1 : 1;
    if (a.min !== b.min) return a.min < b.min ? -1 : 1;
    if (a.pat !== b.pat) return a.pat < b.pat ? -1 : 1;
    if (a.pre.length === 0 && b.pre.length === 0) return 0;
    if (a.pre.length === 0) return 1;
    if (b.pre.length === 0) return -1;
    const len = Math.min(a.pre.length, b.pre.length);
    for (let i = 0; i < len; i += 1) {
        const ai = a.pre[i]!;
        const bi = b.pre[i]!;
        if (ai === bi) continue;
        const aNum = numericIdentifierPattern.test(ai);
        const bNum = numericIdentifierPattern.test(bi);
        if (aNum && bNum) {
            const an = Number.parseInt(ai, 10);
            const bn = Number.parseInt(bi, 10);
            return an < bn ? -1 : 1;
        }
        if (aNum !== bNum) return aNum ? -1 : 1;
        return ai < bi ? -1 : 1;
    }
    return a.pre.length === b.pre.length ? 0 : a.pre.length < b.pre.length ? -1 : 1;
}

export const EngineCompatibilitySchema = z
    .strictObject({
        name: z.literal("@pinkaphant/kolmo"),
        minVersion: SemanticVersionSchema,
        maxVersion: SemanticVersionSchema.optional(),
    })
    .superRefine((compat, ctx) => {
        if (compat.maxVersion !== undefined && compareSemVer(compat.minVersion, compat.maxVersion) > 0) {
            ctx.addIssue({
                code: "custom",
                path: ["maxVersion"],
                message: `maxVersion (${compat.maxVersion}) must be greater than or equal to minVersion (${compat.minVersion})`,
            });
        }
    });

export const BlobReferenceSchema = z.strictObject({
    uri: NonEmptyStringSchema,
    digest: Sha256DigestSchema,
    byteLength: z.number().int().nonnegative().max(MAX_SAFE_INTEGER),
    mediaType: NonEmptyStringSchema,
});

export const GlbArtifactReferenceSchema = z.strictObject({
    uri: NonEmptyStringSchema,
    digest: Sha256DigestSchema,
    byteLength: z.number().int().positive().max(MAX_SAFE_INTEGER),
    mediaType: z.literal("model/gltf-binary"),
});

export const AssetSourceSchema = z.strictObject({
    recipe: JsonObjectSchema,
    blobs: z.array(BlobReferenceSchema),
});

export const AssetBoundsSchema = z
    .strictObject({
        min: Vector3Schema,
        max: Vector3Schema,
    })
    .superRefine((bounds, ctx) => {
        for (let axis = 0; axis < 3; axis += 1) {
            if (bounds.min[axis]! > bounds.max[axis]!) {
                ctx.addIssue({
                    code: "custom",
                    path: ["max", axis],
                    message: "Each bounds maximum must be greater than or equal to its minimum",
                });
            }
        }
    });

export const AssetSocketSchema = z.strictObject({
    id: StableIdSchema,
    kind: NonEmptyStringSchema.optional(),
    transform: TrsTransformSchema,
});

export const AssetSocketSetSchema = z.array(AssetSocketSchema).superRefine((sockets, ctx) => {
    const seen = new Set<string>();
    for (let index = 0; index < sockets.length; index += 1) {
        const id = sockets[index]!.id;
        if (seen.has(id)) {
            ctx.addIssue({ code: "custom", path: [index, "id"], message: `Duplicate socket ID: ${id}` });
        }
        seen.add(id);
    }
});

export const PhysicsSummarySchema = z
    .strictObject({
        motion: z.enum(["static", "dynamic", "kinematic"]),
        massKg: z.number().finite().positive().optional(),
        colliderCount: z.number().int().nonnegative().max(MAX_SAFE_INTEGER),
    })
    .superRefine((physics, ctx) => {
        if (physics.motion === "dynamic" && physics.massKg === undefined) {
            ctx.addIssue({
                code: "custom",
                path: ["massKg"],
                message: "Dynamic physics summaries must declare massKg",
            });
        }
    });

export const ValidationIssueSchema = z.strictObject({
    severity: z.enum(["error", "warning"]),
    code: NonEmptyStringSchema,
    message: NonEmptyStringSchema,
    path: z.string().max(2048).optional(),
});

export const AssetValidationSchema = z
    .strictObject({
        status: z.enum(["passed", "failed"]),
        issues: z.array(ValidationIssueSchema),
    })
    .superRefine((validation, ctx) => {
        const errorCount = validation.issues.filter((issue) => issue.severity === "error").length;
        if (validation.status === "passed" && errorCount > 0) {
            ctx.addIssue({ code: "custom", path: ["status"], message: "Passed validation cannot contain errors" });
        }
        if (validation.status === "failed" && errorCount === 0) {
            ctx.addIssue({ code: "custom", path: ["status"], message: "Failed validation requires an error" });
        }
    });

export const AssetManifestSchema = z.strictObject({
    schema: z.literal(ASSET_MANIFEST_SCHEMA_ID),
    schemaVersion: z.literal(AUTHORING_SCHEMA_VERSION),
    id: StableIdSchema,
    revision: RevisionSchema,
    name: NonEmptyStringSchema.optional(),
    kind: AssetSemanticKindSchema,
    capabilities: z.array(AssetCapabilitySchema).refine(isUnique, {
        message: "Capabilities must be unique",
    }),
    maker: VersionedIdentitySchema,
    compiler: VersionedIdentitySchema,
    engine: EngineCompatibilitySchema,
    source: AssetSourceSchema,
    artifacts: z.strictObject({
        glb: GlbArtifactReferenceSchema,
    }),
    bounds: AssetBoundsSchema.optional(),
    sockets: AssetSocketSetSchema.optional(),
    physics: PhysicsSummarySchema.optional(),
    validation: AssetValidationSchema.optional(),
});

export const AssetDocumentSchema = z.strictObject({
    schema: z.literal(ASSET_DOCUMENT_SCHEMA_ID),
    schemaVersion: z.literal(AUTHORING_SCHEMA_VERSION),
    manifest: AssetManifestSchema,
});

const RevisionedReferenceSchema = z.strictObject({
    id: StableIdSchema,
    revision: RevisionSchema,
});

export const AssetReferenceSchema = RevisionedReferenceSchema;
export const SceneReferenceSchema = RevisionedReferenceSchema;
export const GameReferenceSchema = RevisionedReferenceSchema;

export const BehaviorConfigSchema = z.strictObject({
    type: StableIdSchema,
    enabled: z.boolean().optional(),
    config: JsonObjectSchema,
});

export const SceneEntitySchema = z.strictObject({
    id: StableIdSchema,
    asset: AssetReferenceSchema,
    transform: TrsTransformSchema,
    behaviors: z.array(BehaviorConfigSchema).optional(),
});

export const SceneDocumentSchema = z
    .strictObject({
        schema: z.literal(SCENE_DOCUMENT_SCHEMA_ID),
        world: WorldRecipeSchema.optional(),
        schemaVersion: z.literal(AUTHORING_SCHEMA_VERSION),
        id: StableIdSchema,
        revision: RevisionSchema,
        name: NonEmptyStringSchema.optional(),
        assets: z.array(AssetDocumentSchema),
        entities: z.array(SceneEntitySchema),
    })
    .superRefine((scene, ctx) => {
        const assetKeys = new Set<string>();
        for (let index = 0; index < scene.assets.length; index += 1) {
            const manifest = scene.assets[index]!.manifest;
            const key = `${manifest.id}@${manifest.revision}`;
            if (assetKeys.has(key)) {
                ctx.addIssue({
                    code: "custom",
                    path: ["assets", index],
                    message: `Duplicate scene asset document: ${key}`,
                });
            }
            assetKeys.add(key);
        }
        const seen = new Set<string>();
        for (let index = 0; index < scene.entities.length; index += 1) {
            const entity = scene.entities[index]!;
            const id = entity.id;
            if (seen.has(id)) {
                ctx.addIssue({
                    code: "custom",
                    path: ["entities", index, "id"],
                    message: `Duplicate scene entity ID: ${id}`,
                });
            }
            seen.add(id);
            const assetKey = `${entity.asset.id}@${entity.asset.revision}`;
            if (!assetKeys.has(assetKey)) {
                ctx.addIssue({
                    code: "custom",
                    path: ["entities", index, "asset"],
                    message: `Missing scene asset document: ${assetKey}`,
                });
            }
        }
    });

export const GameSpawnSchema = z.strictObject({
    entityId: StableIdSchema,
    socketId: StableIdSchema.optional(),
    transform: TrsTransformSchema.optional(),
});

export const GameDocumentSchema = z.strictObject({
    schema: z.literal(GAME_DOCUMENT_SCHEMA_ID),
    schemaVersion: z.literal(AUTHORING_SCHEMA_VERSION),
    id: StableIdSchema,
    revision: RevisionSchema,
    name: NonEmptyStringSchema.optional(),
    scene: SceneReferenceSchema,
    spawn: GameSpawnSchema,
    behaviors: z.array(BehaviorConfigSchema).optional(),
});

export const ProjectDocumentSchema = z
    .strictObject({
        schema: z.literal(PROJECT_DOCUMENT_SCHEMA_ID),
        schemaVersion: z.literal(AUTHORING_SCHEMA_VERSION),
        id: StableIdSchema,
        revision: RevisionSchema,
        name: NonEmptyStringSchema.optional(),
        assets: z.array(AssetReferenceSchema),
        scenes: z.array(SceneReferenceSchema),
        games: z.array(GameReferenceSchema),
        activeScene: SceneReferenceSchema.optional(),
        activeGame: GameReferenceSchema.optional(),
    })
    .superRefine((project, ctx) => {
        const collections = [
            ["assets", project.assets],
            ["scenes", project.scenes],
            ["games", project.games],
        ] as const;
        for (const [collection, references] of collections) {
            const seen = new Set<string>();
            for (let index = 0; index < references.length; index += 1) {
                const reference = references[index]!;
                const key = `${reference.id}@${reference.revision}`;
                if (seen.has(key)) {
                    ctx.addIssue({
                        code: "custom",
                        path: [collection, index],
                        message: `Duplicate ${collection} reference: ${key}`,
                    });
                }
                seen.add(key);
            }
        }
        if (
            project.activeScene !== undefined &&
            !project.scenes.some(
                (reference) =>
                    reference.id === project.activeScene!.id && reference.revision === project.activeScene!.revision,
            )
        ) {
            ctx.addIssue({
                code: "custom",
                path: ["activeScene"],
                message: "Active scene reference must exactly match an entry in scenes",
            });
        }
        if (
            project.activeGame !== undefined &&
            !project.games.some(
                (reference) => reference.id === project.activeGame!.id && reference.revision === project.activeGame!.revision,
            )
        ) {
            ctx.addIssue({
                code: "custom",
                path: ["activeGame"],
                message: "Active game reference must exactly match an entry in games",
            });
        }
    });

export const AuthoringCommandTargetSchema = z.strictObject({
    document: z.enum(["asset", "scene", "game"]),
    id: StableIdSchema,
    revision: RevisionSchema,
});

export const AuthoringCommandEnvelopeSchema = z.strictObject({
    schema: z.literal(AUTHORING_COMMAND_SCHEMA_ID),
    schemaVersion: z.literal(AUTHORING_SCHEMA_VERSION),
    id: StableIdSchema,
    type: StableIdSchema,
    target: AuthoringCommandTargetSchema.optional(),
    payload: JsonValueSchema,
});

export const REGISTER_SCENE_ASSET_COMMAND_TYPE = "scene.asset.register" as const;
export const SPAWN_SCENE_ENTITY_COMMAND_TYPE = "scene.entity.spawn" as const;
export const UPDATE_SCENE_ENTITY_TRANSFORM_COMMAND_TYPE = "scene.entity.update-transform" as const;
export const DELETE_SCENE_ENTITY_COMMAND_TYPE = "scene.entity.delete" as const;

export const RegisterSceneAssetCommandPayloadSchema = z.strictObject({
    asset: AssetDocumentSchema,
});

export const SpawnSceneEntityCommandPayloadSchema = z.strictObject({
    entityId: StableIdSchema,
    asset: AssetReferenceSchema,
    transform: TrsTransformSchema,
    behaviors: z.array(BehaviorConfigSchema).optional(),
});

export const UpdateSceneEntityTransformCommandPayloadSchema = z.strictObject({
    entityId: StableIdSchema,
    transform: TrsTransformSchema,
});

export const DeleteSceneEntityCommandPayloadSchema = z.strictObject({
    entityId: StableIdSchema,
});

export type AssetSemanticKind = z.infer<typeof AssetSemanticKindSchema>;
export type AssetCapability = z.infer<typeof AssetCapabilitySchema>;
export type StableId = z.infer<typeof StableIdSchema>;
export type Revision = z.infer<typeof RevisionSchema>;
export type SemanticVersion = z.infer<typeof SemanticVersionSchema>;
export type Vector3 = z.infer<typeof Vector3Schema>;
export type Quaternion = z.infer<typeof QuaternionSchema>;
export type TrsTransform = z.infer<typeof TrsTransformSchema>;
export type VersionedIdentity = z.infer<typeof VersionedIdentitySchema>;
export type EngineCompatibility = z.infer<typeof EngineCompatibilitySchema>;
export type BlobReference = z.infer<typeof BlobReferenceSchema>;
export type GlbArtifactReference = z.infer<typeof GlbArtifactReferenceSchema>;
export type AssetSource = z.infer<typeof AssetSourceSchema>;
export type AssetBounds = z.infer<typeof AssetBoundsSchema>;
export type AssetSocket = z.infer<typeof AssetSocketSchema>;
export type PhysicsSummary = z.infer<typeof PhysicsSummarySchema>;
export type ValidationIssue = z.infer<typeof ValidationIssueSchema>;
export type AssetValidation = z.infer<typeof AssetValidationSchema>;
export type AssetManifest = z.infer<typeof AssetManifestSchema>;
export type AssetDocument = z.infer<typeof AssetDocumentSchema>;
export type AssetReference = z.infer<typeof AssetReferenceSchema>;
export type SceneReference = z.infer<typeof SceneReferenceSchema>;
export type GameReference = z.infer<typeof GameReferenceSchema>;
export type BehaviorConfig = z.infer<typeof BehaviorConfigSchema>;
export type SceneEntity = z.infer<typeof SceneEntitySchema>;
export type SceneDocument = z.infer<typeof SceneDocumentSchema>;
export type GameSpawn = z.infer<typeof GameSpawnSchema>;
export type GameDocument = z.infer<typeof GameDocumentSchema>;
export type ProjectDocument = z.infer<typeof ProjectDocumentSchema>;
export type RegisterSceneAssetCommandPayload = z.infer<typeof RegisterSceneAssetCommandPayloadSchema>;
export type SpawnSceneEntityCommandPayload = z.infer<typeof SpawnSceneEntityCommandPayloadSchema>;
export type UpdateSceneEntityTransformCommandPayload = z.infer<typeof UpdateSceneEntityTransformCommandPayloadSchema>;
export type DeleteSceneEntityCommandPayload = z.infer<typeof DeleteSceneEntityCommandPayloadSchema>;
export type SceneAuthoringCommandType =
    | typeof REGISTER_SCENE_ASSET_COMMAND_TYPE
    | typeof SPAWN_SCENE_ENTITY_COMMAND_TYPE
    | typeof UPDATE_SCENE_ENTITY_TRANSFORM_COMMAND_TYPE
    | typeof DELETE_SCENE_ENTITY_COMMAND_TYPE;
export type AuthoringCommandTarget = z.infer<typeof AuthoringCommandTargetSchema>;
export type AuthoringCommandEnvelope = z.infer<typeof AuthoringCommandEnvelopeSchema>;

function parseCommandPayload<T>(schema: z.ZodType<T>, payload: JsonValue, commandType: string): T {
    const parsed = schema.safeParse(payload);
    if (!parsed.success) {
        const issues = parsed.error.issues
            .map((issue) => `${issue.path.join(".") || "payload"}: ${issue.message}`)
            .join("; ");
        throw new Error(`Invalid ${commandType} payload: ${issues}`, { cause: parsed.error });
    }
    return parsed.data;
}

function canonicalJson(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
    if (value !== null && typeof value === "object") {
        const entries = Object.entries(value as Record<string, unknown>)
            .filter(([, entry]) => entry !== undefined)
            .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
            .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`);
        return `{${entries.join(",")}}`;
    }
    return JSON.stringify(value) ?? "null";
}

function assertSceneCommandTarget(scene: SceneDocument, command: AuthoringCommandEnvelope): void {
    const target = command.target;
    if (!target) {
        throw new Error(`Scene command ${command.id} requires an explicit scene target`);
    }
    if (target.document !== "scene") {
        throw new Error(`Scene command ${command.id} targets ${target.document}, expected scene`);
    }
    if (target.id !== scene.id) {
        throw new Error(`Scene command ${command.id} targets scene ${target.id}, expected ${scene.id}`);
    }
    if (target.revision !== scene.revision) {
        throw new Error(
            `Stale scene command ${command.id}: target revision ${target.revision}, current scene revision is ${scene.revision}`,
        );
    }
}

function applySceneCommand(
    scene: SceneDocument,
    command: AuthoringCommandEnvelope,
    expectedType?: SceneAuthoringCommandType,
): SceneDocument {
    const current = SceneDocumentSchema.parse(scene);
    const parsedCommand = AuthoringCommandEnvelopeSchema.parse(command);
    assertSceneCommandTarget(current, parsedCommand);
    if (expectedType !== undefined && parsedCommand.type !== expectedType) {
        throw new Error(`Scene command ${parsedCommand.id} has type ${parsedCommand.type}, expected ${expectedType}`);
    }
    if (parsedCommand.type === REGISTER_SCENE_ASSET_COMMAND_TYPE) {
        const payload = parseCommandPayload(
            RegisterSceneAssetCommandPayloadSchema,
            parsedCommand.payload,
            parsedCommand.type,
        );
        const manifest = payload.asset.manifest;
        const key = `${manifest.id}@${manifest.revision}`;
        const existing = current.assets.find((asset) => asset.manifest.id === manifest.id && asset.manifest.revision === manifest.revision);
        if (existing) {
            if (canonicalJson(existing) !== canonicalJson(payload.asset)) {
                throw new Error(`Cannot replace scene asset ${key} with different content`);
            }
            return current;
        }
        if (current.revision === MAX_SAFE_INTEGER) {
            throw new Error(`Scene ${current.id} revision cannot be incremented beyond ${MAX_SAFE_INTEGER}`);
        }
        return SceneDocumentSchema.parse({
            ...current,
            revision: current.revision + 1,
            assets: [...current.assets, payload.asset],
        });
    }
    if (current.revision === MAX_SAFE_INTEGER) {
        throw new Error(`Scene ${current.id} revision cannot be incremented beyond ${MAX_SAFE_INTEGER}`);
    }

    let entities: SceneEntity[];
    switch (parsedCommand.type) {
        case SPAWN_SCENE_ENTITY_COMMAND_TYPE: {
            const payload = parseCommandPayload(
                SpawnSceneEntityCommandPayloadSchema,
                parsedCommand.payload,
                parsedCommand.type,
            );
            if (current.entities.some((entity) => entity.id === payload.entityId)) {
                throw new Error(`Cannot spawn duplicate entity ${payload.entityId} in scene ${current.id}`);
            }
            entities = [
                ...current.entities,
                {
                    id: payload.entityId,
                    asset: payload.asset,
                    transform: payload.transform,
                    ...(payload.behaviors === undefined ? {} : { behaviors: payload.behaviors }),
                },
            ];
            break;
        }
        case UPDATE_SCENE_ENTITY_TRANSFORM_COMMAND_TYPE: {
            const payload = parseCommandPayload(
                UpdateSceneEntityTransformCommandPayloadSchema,
                parsedCommand.payload,
                parsedCommand.type,
            );
            if (!current.entities.some((entity) => entity.id === payload.entityId)) {
                throw new Error(`Cannot update missing entity ${payload.entityId} in scene ${current.id}`);
            }
            entities = current.entities.map((entity) =>
                entity.id === payload.entityId ? { ...entity, transform: payload.transform } : entity,
            );
            break;
        }
        case DELETE_SCENE_ENTITY_COMMAND_TYPE: {
            const payload = parseCommandPayload(
                DeleteSceneEntityCommandPayloadSchema,
                parsedCommand.payload,
                parsedCommand.type,
            );
            if (!current.entities.some((entity) => entity.id === payload.entityId)) {
                throw new Error(`Cannot delete missing entity ${payload.entityId} in scene ${current.id}`);
            }
            entities = current.entities.filter((entity) => entity.id !== payload.entityId);
            break;
        }
        default:
            throw new Error(`Unsupported scene authoring command type: ${parsedCommand.type}`);
    }

    return SceneDocumentSchema.parse({ ...current, revision: current.revision + 1, entities });
}

export function allocateSceneEntityId(scene: SceneDocument): string {
    const current = SceneDocumentSchema.parse(scene);
    const ids = new Set(current.entities.map((entity) => entity.id));
    for (let sequence = 1; sequence <= MAX_SAFE_INTEGER; sequence += 1) {
        const candidate = `entity.${sequence}`;
        if (!ids.has(candidate)) return candidate;
    }
    throw new Error(`Scene ${current.id} has no available deterministic entity IDs`);
}

export function applyRegisterSceneAssetCommand(
    scene: SceneDocument,
    command: AuthoringCommandEnvelope,
): SceneDocument {
    return applySceneCommand(scene, command, REGISTER_SCENE_ASSET_COMMAND_TYPE);
}

export function applySceneAuthoringCommand(
    scene: SceneDocument,
    command: AuthoringCommandEnvelope,
): SceneDocument {
    return applySceneCommand(scene, command);
}

export function applySpawnSceneEntityCommand(
    scene: SceneDocument,
    command: AuthoringCommandEnvelope,
): SceneDocument {
    return applySceneCommand(scene, command, SPAWN_SCENE_ENTITY_COMMAND_TYPE);
}

export function applyUpdateSceneEntityTransformCommand(
    scene: SceneDocument,
    command: AuthoringCommandEnvelope,
): SceneDocument {
    return applySceneCommand(scene, command, UPDATE_SCENE_ENTITY_TRANSFORM_COMMAND_TYPE);
}

export function applyDeleteSceneEntityCommand(
    scene: SceneDocument,
    command: AuthoringCommandEnvelope,
): SceneDocument {
    return applySceneCommand(scene, command, DELETE_SCENE_ENTITY_COMMAND_TYPE);
}

// --- Connect Verb: Typed Event -> Condition -> Action Rule Engine ---

export const WIRE_TRIGGER_KINDS = [
    "assembly_completed",
    "entered_zone",
    "part_attached",
    "part_detached",
    "switch_toggled",
    "vehicle_boarded",
] as const;

export const WireTriggerKindSchema = z.enum(WIRE_TRIGGER_KINDS);
export type WireTriggerKind = z.infer<typeof WireTriggerKindSchema>;

export const WireConditionSchema = z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("always") }),
    z.strictObject({ kind: z.literal("has_min_wheels"), count: z.number().int().min(1).max(64) }),
    z.strictObject({ kind: z.literal("part_count_gte"), count: z.number().int().min(1).max(1024) }),
    z.strictObject({ kind: z.literal("tag_equals"), key: NonEmptyStringSchema, value: NonEmptyStringSchema }),
    z.strictObject({ kind: z.literal("owner_equals"), ownerId: StableIdSchema }),
]);
export type WireCondition = z.infer<typeof WireConditionSchema>;

export const WireActionSchema = z.discriminatedUnion("kind", [
    z.strictObject({
        kind: z.literal("award_point"),
        team: StableIdSchema,
        delta: z.number().int().min(-1000).max(1000),
    }),
    z.strictObject({
        kind: z.literal("spawn_asset"),
        assetId: StableIdSchema,
        position: Vector3Schema,
    }),
    z.strictObject({
        kind: z.literal("toggle_joint"),
        entityId: StableIdSchema,
        jointName: NonEmptyStringSchema,
    }),
    z.strictObject({
        kind: z.literal("set_power"),
        nodeId: StableIdSchema,
        active: z.boolean(),
    }),
    z.strictObject({
        kind: z.literal("emit_event"),
        name: StableIdSchema,
        payload: JsonObjectSchema.optional(),
    }),
]);
export type WireAction = z.infer<typeof WireActionSchema>;

export const WireRuleSchema = z.strictObject({
    id: StableIdSchema,
    enabled: z.boolean().default(true),
    trigger: WireTriggerKindSchema,
    sourceId: StableIdSchema.optional(),
    conditions: z.array(WireConditionSchema).default([]),
    actions: z.array(WireActionSchema).min(1),
});
export type WireRule = z.infer<typeof WireRuleSchema>;

export interface WireEventContext {
    readonly trigger: WireTriggerKind;
    readonly sourceId?: string;
    readonly wheelCount?: number;
    readonly partCount?: number;
    readonly ownerId?: string;
    readonly tags?: Readonly<Record<string, string>>;
}

export function parseWireRule(input: unknown): WireRule {
    return WireRuleSchema.parse(input);
}

export function serializeWireRule(rule: WireRule): string {
    return JSON.stringify(WireRuleSchema.parse(rule));
}

function matchesWireCondition(condition: WireCondition, ctx: WireEventContext): boolean {
    switch (condition.kind) {
        case "always":
            return true;
        case "has_min_wheels":
            return (ctx.wheelCount ?? 0) >= condition.count;
        case "part_count_gte":
            return (ctx.partCount ?? 0) >= condition.count;
        case "tag_equals":
            return ctx.tags?.[condition.key] === condition.value;
        case "owner_equals":
            return ctx.ownerId === condition.ownerId;
    }
}

/**
 * Pure deterministic evaluator for `Connect` rules (`Trigger -> Condition -> Action`).
 * Returns every action from matching enabled rules in declaration order.
 */
export function evaluateWireRules(
    rules: readonly WireRule[],
    event: WireEventContext,
): WireAction[] {
    const fired: WireAction[] = [];
    for (let i = 0; i < rules.length; i++) {
        const rule = rules[i]!;
        if (!rule.enabled || rule.trigger !== event.trigger) continue;
        if (rule.sourceId && rule.sourceId !== event.sourceId) continue;
        let allPass = true;
        for (let c = 0; c < rule.conditions.length; c++) {
            if (!matchesWireCondition(rule.conditions[c]!, event)) {
                allPass = false;
                break;
            }
        }
        if (allPass) {
            for (let a = 0; a < rule.actions.length; a++) {
                fired.push(rule.actions[a]!);
            }
        }
    }
    return fired;
}
