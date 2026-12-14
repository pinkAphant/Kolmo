import assert from "node:assert/strict";
import { test } from "node:test";
import {
    ASSET_CAPABILITIES,
    ASSET_DOCUMENT_SCHEMA_ID,
    ASSET_MANIFEST_SCHEMA_ID,
    ASSET_SEMANTIC_KINDS,
    AUTHORING_COMMAND_SCHEMA_ID,
    DELETE_SCENE_ENTITY_COMMAND_TYPE,
    GAME_DOCUMENT_SCHEMA_ID,
    PROJECT_DOCUMENT_SCHEMA_ID,
    REGISTER_SCENE_ASSET_COMMAND_TYPE,
    SCENE_DOCUMENT_SCHEMA_ID,
    SPAWN_SCENE_ENTITY_COMMAND_TYPE,
    UPDATE_SCENE_ENTITY_TRANSFORM_COMMAND_TYPE,
    AssetBoundsSchema,
    AssetCapabilitySchema,
    AssetDocumentSchema,
    AssetManifestSchema,
    AssetValidationSchema,
    AuthoringCommandEnvelopeSchema,
    BlobReferenceSchema,
    GameDocumentSchema,
    GlbArtifactReferenceSchema,
    PhysicsSummarySchema,
    ProjectDocumentSchema,
    SceneDocumentSchema,
    TrsTransformSchema,
    allocateSceneEntityId,
    applyDeleteSceneEntityCommand,
    applyRegisterSceneAssetCommand,
    applySceneAuthoringCommand,
    applySpawnSceneEntityCommand,
    applyUpdateSceneEntityTransformCommand,
    type AssetDocument,
    type AssetManifest,
    type AuthoringCommandEnvelope,
    type GameDocument,
    type ProjectDocument,
    type SceneAuthoringCommandType,
    type SceneDocument,
    type TrsTransform,
} from "../src/authoring/index.ts";

const clone = <T>(value: T): T => structuredClone(value);
const identityTransform = (): TrsTransform => ({
    position: [0, 0, 0],
    rotation: [0, 0, 0, 1],
    scale: [1, 1, 1],
});

const validManifest: AssetManifest = {
    schema: ASSET_MANIFEST_SCHEMA_ID,
    schemaVersion: 1,
    id: "vehicle.skimmer",
    revision: 3,
    name: "Harbor Skimmer",
    kind: "vehicle.water",
    capabilities: ["drivable", "buoyant", "boardable", "articulated"],
    maker: { id: "studio.harbor", version: "1.2.0" },
    compiler: { id: "kolmo.glb-compiler", version: "0.25.8" },
    engine: { name: "@pinkaphant/kolmo", minVersion: "0.25.0", maxVersion: "0.25.11" },
    source: {
        recipe: {
            generator: "harbor-cad",
            parameters: { lengthM: 5.2, compartments: [1, 2], refrigerated: false },
        },
        blobs: [
            {
                uri: "sources/harbor-skimmer.hull",
                digest: `sha256:${"b".repeat(64)}`,
                byteLength: 2048,
                mediaType: "application/octet-stream",
            },
        ],
    },
    artifacts: {
        glb: {
            uri: "artifacts/harbor-skimmer/r3.glb",
            digest: `sha256:${"a".repeat(64)}`,
            byteLength: 128_000,
            mediaType: "model/gltf-binary",
        },
    },
    bounds: { min: [-1.2, 0, -2.6], max: [1.2, 1.8, 2.6] },
    sockets: [
        {
            id: "driver-seat",
            kind: "seat",
            transform: { position: [0, 1, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
        },
    ],
    physics: { motion: "dynamic", massKg: 850, colliderCount: 2 },
    validation: {
        status: "passed",
        issues: [{ severity: "warning", code: "LOD_MISSING", message: "No LOD1 artifact", path: "artifacts" }],
    },
};

const validScene: SceneDocument = {
    schema: SCENE_DOCUMENT_SCHEMA_ID,
    schemaVersion: 1,
    id: "scene.harbor",
    revision: 7,
    name: "Harbor Test",
    assets: [
        {
            schema: ASSET_DOCUMENT_SCHEMA_ID,
            schemaVersion: 1,
            manifest: validManifest,
        },
    ],
    entities: [
        {
            id: "entity.skimmer.1",
            asset: { id: validManifest.id, revision: validManifest.revision },
            transform: { position: [4, 0, -8], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
            behaviors: [
                {
                    type: "vehicle.mooring",
                    enabled: true,
                    config: { anchor: [4, 0, -8], slackM: 1.5, releaseOnBoard: true },
                },
            ],
        },
    ],
};

const validGame: GameDocument = {
    schema: GAME_DOCUMENT_SCHEMA_ID,
    schemaVersion: 1,
    id: "game.harbor-demo",
    revision: 2,
    scene: { id: validScene.id, revision: validScene.revision },
    spawn: { entityId: "entity.skimmer.1", socketId: "driver-seat" },
    behaviors: [{ type: "game.time-of-day", config: { hour: 16.5, paused: false } }],
};

const validProject: ProjectDocument = {
    schema: PROJECT_DOCUMENT_SCHEMA_ID,
    schemaVersion: 1,
    id: "project.harbor",
    revision: 4,
    name: "Harbor Project",
    assets: [{ id: validManifest.id, revision: validManifest.revision }],
    scenes: [{ id: validScene.id, revision: validScene.revision }],
    games: [{ id: validGame.id, revision: validGame.revision }],
    activeScene: { id: validScene.id, revision: validScene.revision },
    activeGame: { id: validGame.id, revision: validGame.revision },
};

let commandSequence = 0;
function sceneCommand(
    type: SceneAuthoringCommandType,
    payload: AuthoringCommandEnvelope["payload"],
    revision = validScene.revision,
): AuthoringCommandEnvelope {
    commandSequence += 1;
    return {
        schema: AUTHORING_COMMAND_SCHEMA_ID,
        schemaVersion: 1,
        id: `command.test.${commandSequence}`,
        type,
        target: { document: "scene", id: validScene.id, revision },
        payload,
    };
}

test("asset manifest and asset document survive strict JSON round trips", () => {
    assert.deepEqual(AssetManifestSchema.parse(clone(validManifest)), validManifest);

    const document: AssetDocument = {
        schema: ASSET_DOCUMENT_SCHEMA_ID,
        schemaVersion: 1,
        manifest: validManifest,
    };
    const serialized = JSON.stringify(document);
    const restored = AssetDocumentSchema.parse(JSON.parse(serialized));
    assert.deepEqual(restored, document);
    assert.equal(JSON.stringify(restored), serialized);
});

test("project documents round trip as strict JSON with optional active references", () => {
    const serialized = JSON.stringify(validProject);
    const restored = ProjectDocumentSchema.parse(JSON.parse(serialized));
    assert.deepEqual(restored, validProject);
    assert.equal(JSON.stringify(restored), serialized);

    const withoutActive = clone(validProject);
    delete withoutActive.activeScene;
    delete withoutActive.activeGame;
    assert.deepEqual(ProjectDocumentSchema.parse(withoutActive), withoutActive);
    assert.equal(ProjectDocumentSchema.safeParse({ ...validProject, schemaVersion: 2 }).success, false);
    assert.equal(ProjectDocumentSchema.safeParse({ ...validProject, storage: () => undefined }).success, false);
});

test("project documents reject duplicate references and active reference mismatches", () => {
    for (const collection of ["assets", "scenes", "games"] as const) {
        const candidate = clone(validProject);
        candidate[collection].push(clone(candidate[collection][0]!));
        const result = ProjectDocumentSchema.safeParse(candidate);
        assert.equal(result.success, false, collection);
        if (!result.success) {
            assert.ok(result.error.issues.some((issue) => issue.message.includes(`Duplicate ${collection} reference`)));
        }
    }

    const staleActiveScene = clone(validProject);
    staleActiveScene.activeScene!.revision = validScene.revision + 1;
    const sceneResult = ProjectDocumentSchema.safeParse(staleActiveScene);
    assert.equal(sceneResult.success, false);
    if (!sceneResult.success) {
        assert.ok(sceneResult.error.issues.some((issue) => issue.path.join(".") === "activeScene"));
    }

    const unknownActiveGame = {
        ...clone(validProject),
        activeGame: { id: "game.unknown", revision: 1 },
    };
    const gameResult = ProjectDocumentSchema.safeParse(unknownActiveGame);
    assert.equal(gameResult.success, false);
    if (!gameResult.success) {
        assert.ok(gameResult.error.issues.some((issue) => issue.path.join(".") === "activeGame"));
    }
});

test("all semantic kinds and capabilities are explicit accepted contract values", () => {
    assert.deepEqual([...ASSET_SEMANTIC_KINDS], [
        "vehicle.land",
        "vehicle.water",
        "vehicle.air",
        "character",
        "building",
        "handheld.melee",
        "handheld.firearm",
        "prop",
        "world",
    ]);
    for (const kind of ASSET_SEMANTIC_KINDS) {
        const candidate = { ...clone(validManifest), kind };
        assert.equal(AssetManifestSchema.parse(candidate).kind, kind);
    }
    for (const capability of ASSET_CAPABILITIES) {
        assert.equal(AssetCapabilitySchema.parse(capability), capability);
    }

    const withoutKind = clone(validManifest) as Partial<AssetManifest>;
    delete withoutKind.kind;
    withoutKind.artifacts!.glb.uri = "cars/looks-like-a-vehicle/model.glb";
    assert.equal(AssetManifestSchema.safeParse(withoutKind).success, false, "kind must never be inferred from a URI");

    const duplicateCapabilities = { ...clone(validManifest), capabilities: ["drivable", "drivable"] };
    assert.equal(AssetManifestSchema.safeParse(duplicateCapabilities).success, false);
});

test("schema IDs, schema versions, and unknown fields are checked strictly", () => {
    assert.equal(AssetManifestSchema.safeParse({ ...validManifest, schemaVersion: 2 }).success, false);
    assert.equal(AssetDocumentSchema.safeParse({ schema: ASSET_DOCUMENT_SCHEMA_ID, schemaVersion: 1 }).success, false);
    assert.equal(SceneDocumentSchema.safeParse({ ...validScene, schemaVersion: 0 }).success, false);
    assert.equal(GameDocumentSchema.safeParse({ ...validGame, schema: ASSET_DOCUMENT_SCHEMA_ID }).success, false);
    assert.equal(AssetManifestSchema.safeParse({ ...validManifest, folderKind: "vehicle.air" }).success, false);
    assert.equal(SceneDocumentSchema.safeParse({ ...validScene, runtimeWorld: {} }).success, false);
});

test("source and GLB references require lowercase SHA-256 content digests", () => {
    const source = validManifest.source.blobs[0]!;
    const artifact = validManifest.artifacts.glb;
    const invalidDigests = [
        "a".repeat(64),
        `sha256:${"a".repeat(63)}`,
        `sha256:${"a".repeat(65)}`,
        `sha256:${"A".repeat(64)}`,
        `sha1:${"a".repeat(40)}`,
        `sha256:${"g".repeat(64)}`,
        "",
    ];

    for (const digest of invalidDigests) {
        assert.equal(BlobReferenceSchema.safeParse({ ...source, digest }).success, false, digest);
        assert.equal(GlbArtifactReferenceSchema.safeParse({ ...artifact, digest }).success, false, digest);
    }
    assert.deepEqual(BlobReferenceSchema.parse(source), source);
    assert.deepEqual(GlbArtifactReferenceSchema.parse(artifact), artifact);
    assert.equal(GlbArtifactReferenceSchema.safeParse({ ...artifact, mediaType: "model/gltf+json" }).success, false);
    assert.equal(GlbArtifactReferenceSchema.safeParse({ ...artifact, byteLength: 0 }).success, false);
    assert.equal(BlobReferenceSchema.safeParse({ ...source, byteLength: -1 }).success, false);
    assert.equal(BlobReferenceSchema.safeParse({ ...source, uri: "  " }).success, false);
    assert.equal(BlobReferenceSchema.safeParse({ ...source, bytes: [1, 2, 3] }).success, false);
});

test("asset, scene, and spawn references reject malformed IDs and revisions", () => {
    for (const revision of [0, -1, 1.5, "3", null]) {
        assert.equal(AssetManifestSchema.safeParse({ ...validManifest, revision }).success, false);
        assert.equal(
            SceneDocumentSchema.safeParse({
                ...validScene,
                entities: [{ ...validScene.entities[0]!, asset: { id: "vehicle.skimmer", revision } }],
            }).success,
            false,
        );
        assert.equal(GameDocumentSchema.safeParse({ ...validGame, scene: { id: "scene.harbor", revision } }).success, false);
    }

    for (const id of ["", " leading", "trailing ", "contains space", "/folder/car"]) {
        assert.equal(AssetManifestSchema.safeParse({ ...validManifest, id }).success, false);
        assert.equal(GameDocumentSchema.safeParse({ ...validGame, spawn: { entityId: id } }).success, false);
    }

    assert.equal(
        SceneDocumentSchema.safeParse({
            ...validScene,
            entities: [{ ...validScene.entities[0]!, asset: { id: "vehicle.skimmer" } }],
        }).success,
        false,
    );
    assert.equal(
        GameDocumentSchema.safeParse({ ...validGame, scene: { id: "scene.harbor", revision: 7, uri: "scene.json" } })
            .success,
        false,
    );
});

test("scene and game documents preserve TRS, revisions, spawn, and behavior JSON", () => {
    const sceneJson = JSON.stringify(validScene);
    assert.deepEqual(SceneDocumentSchema.parse(JSON.parse(sceneJson)), validScene);
    assert.equal(JSON.stringify(SceneDocumentSchema.parse(JSON.parse(sceneJson))), sceneJson);

    const gameJson = JSON.stringify(validGame);
    assert.deepEqual(GameDocumentSchema.parse(JSON.parse(gameJson)), validGame);
    assert.equal(JSON.stringify(GameDocumentSchema.parse(JSON.parse(gameJson))), gameJson);

    const duplicateEntities = {
        ...clone(validScene),
        entities: [clone(validScene.entities[0]!), clone(validScene.entities[0]!)],
    };
    const duplicateResult = SceneDocumentSchema.safeParse(duplicateEntities);
    assert.equal(duplicateResult.success, false);
    if (!duplicateResult.success) {
        assert.ok(duplicateResult.error.issues.some((issue) => issue.path.join(".") === "entities.1.id"));
    }
});

test("TRS transforms reject malformed vectors, non-unit rotations, and invalid scale", () => {
    const valid = identityTransform();
    assert.deepEqual(TrsTransformSchema.parse(valid), valid);

    const invalidTransforms: unknown[] = [
        { ...valid, position: [0, 0] },
        { ...valid, position: [0, 0, 0, 0] },
        { ...valid, position: [0, Number.POSITIVE_INFINITY, 0] },
        { ...valid, rotation: [0, 0, 0, 2] },
        { ...valid, rotation: [0, 0, Number.NaN, 1] },
        { ...valid, rotation: [0, 0, 0] },
        { ...valid, scale: [1, 0, 1] },
        { ...valid, scale: [1, -1, 1] },
        { ...valid, scale: [1, Number.POSITIVE_INFINITY, 1] },
        { ...valid, translation: [0, 0, 0] },
    ];
    for (const candidate of invalidTransforms) {
        assert.equal(TrsTransformSchema.safeParse(candidate).success, false);
    }

    const halfTurn = Math.SQRT1_2;
    assert.equal(
        TrsTransformSchema.safeParse({ ...valid, rotation: [0, halfTurn, 0, halfTurn] }).success,
        true,
    );
});

test("bounds, sockets, physics, and validation metadata enforce their summaries", () => {
    assert.equal(AssetBoundsSchema.safeParse({ min: [2, 0, 0], max: [1, 1, 1] }).success, false);
    assert.equal(PhysicsSummarySchema.safeParse({ motion: "dynamic", colliderCount: 1 }).success, false);
    assert.equal(PhysicsSummarySchema.safeParse({ motion: "static", colliderCount: 1 }).success, true);
    assert.equal(
        AssetValidationSchema.safeParse({
            status: "passed",
            issues: [{ severity: "error", code: "BAD_GLB", message: "Invalid GLB" }],
        }).success,
        false,
    );
    assert.equal(AssetValidationSchema.safeParse({ status: "failed", issues: [] }).success, false);

    const duplicateSockets = {
        ...clone(validManifest),
        sockets: [clone(validManifest.sockets![0]!), clone(validManifest.sockets![0]!)],
    };
    assert.equal(AssetManifestSchema.safeParse(duplicateSockets).success, false);
});

test("authoring commands support generic JSON payloads and deterministic serialization", () => {
    const command: AuthoringCommandEnvelope = {
        schema: AUTHORING_COMMAND_SCHEMA_ID,
        schemaVersion: 1,
        id: "command.01JY4M6E7T6G4D2V8Q6E6C3P8N",
        type: "scene.entity.update-transform",
        target: { document: "scene", id: validScene.id, revision: validScene.revision },
        payload: {
            entityId: "entity.skimmer.1",
            transform: validScene.entities[0]!.transform,
            options: { snap: false, axes: ["x", "z"], epsilon: null },
        },
    };

    const json = JSON.stringify(command);
    const restored = AuthoringCommandEnvelopeSchema.parse(JSON.parse(json));
    assert.deepEqual(restored, command);
    assert.equal(JSON.stringify(restored), json);

    assert.equal(
        AuthoringCommandEnvelopeSchema.safeParse({ ...command, target: { document: "scene", id: "scene.harbor", revision: 0 } })
            .success,
        false,
    );
    assert.equal(AuthoringCommandEnvelopeSchema.safeParse({ ...command, payload: () => true }).success, false);
    assert.equal(AuthoringCommandEnvelopeSchema.safeParse({ ...command, payload: { value: undefined } }).success, false);
    assert.equal(AuthoringCommandEnvelopeSchema.safeParse({ ...command, payload: { value: Number.NaN } }).success, false);
    assert.equal(AuthoringCommandEnvelopeSchema.safeParse({ ...command, execute: "scene.save" }).success, false);
});

test("scene placement commands spawn, update, and delete immutably with one revision increment each", () => {
    const original = clone(validScene);
    const originalJson = JSON.stringify(original);
    const spawned = applySceneAuthoringCommand(
        original,
        sceneCommand(SPAWN_SCENE_ENTITY_COMMAND_TYPE, {
            entityId: "entity.deterministic.42",
            asset: { id: validManifest.id, revision: validManifest.revision },
            transform: { position: [2, 0, -1], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
            behaviors: [{ type: "prop.respawn", config: { delayS: 3 } }],
        }),
    );

    assert.equal(spawned.revision, original.revision + 1);
    assert.equal(spawned.entities.length, original.entities.length + 1);
    assert.equal(spawned.entities[1]!.id, "entity.deterministic.42");
    assert.deepEqual(spawned.entities[1]!.asset, { id: validManifest.id, revision: validManifest.revision });
    assert.equal(JSON.stringify(original), originalJson);
    assert.notEqual(spawned, original);
    assert.notEqual(spawned.entities, original.entities);

    const spawnedJson = JSON.stringify(spawned);
    const updatedTransform = {
        position: [8, 1, 4],
        rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2],
        scale: [1, 1, 1],
    };
    const updated = applyUpdateSceneEntityTransformCommand(
        spawned,
        sceneCommand(
            UPDATE_SCENE_ENTITY_TRANSFORM_COMMAND_TYPE,
            { entityId: "entity.deterministic.42", transform: updatedTransform },
            spawned.revision,
        ),
    );
    assert.equal(updated.revision, spawned.revision + 1);
    assert.deepEqual(updated.entities[1]!.transform, updatedTransform);
    assert.deepEqual(updated.entities[1]!.behaviors, spawned.entities[1]!.behaviors);
    assert.equal(JSON.stringify(spawned), spawnedJson);

    const updatedJson = JSON.stringify(updated);
    const deleted = applyDeleteSceneEntityCommand(
        updated,
        sceneCommand(DELETE_SCENE_ENTITY_COMMAND_TYPE, { entityId: "entity.deterministic.42" }, updated.revision),
    );
    assert.equal(deleted.revision, updated.revision + 1);
    assert.equal(deleted.entities.some((entity) => entity.id === "entity.deterministic.42"), false);
    assert.equal(JSON.stringify(updated), updatedJson);
    assert.deepEqual(SceneDocumentSchema.parse(deleted), deleted);
});

test("scene placement commands reject duplicate and missing entities without modifying input", () => {
    const original = clone(validScene);
    const originalJson = JSON.stringify(original);
    assert.throws(
        () =>
            applySceneAuthoringCommand(
                original,
                sceneCommand(SPAWN_SCENE_ENTITY_COMMAND_TYPE, {
                    entityId: "entity.skimmer.1",
                    asset: { id: "vehicle.skimmer", revision: 3 },
                    transform: identityTransform(),
                }),
            ),
        /Cannot spawn duplicate entity entity\.skimmer\.1/,
    );
    assert.throws(
        () =>
            applyUpdateSceneEntityTransformCommand(
                original,
                sceneCommand(UPDATE_SCENE_ENTITY_TRANSFORM_COMMAND_TYPE, {
                    entityId: "entity.missing",
                    transform: identityTransform(),
                }),
            ),
        /Cannot update missing entity entity\.missing/,
    );
    assert.throws(
        () =>
            applyDeleteSceneEntityCommand(
                original,
                sceneCommand(DELETE_SCENE_ENTITY_COMMAND_TYPE, { entityId: "entity.missing" }),
            ),
        /Cannot delete missing entity entity\.missing/,
    );
    assert.equal(JSON.stringify(original), originalJson);
    assert.equal(original.revision, 7);
});

test("scene placement commands enforce target identity, expected revision, and envelope version", () => {
    assert.throws(
        () =>
            applyDeleteSceneEntityCommand(
                validScene,
                sceneCommand(DELETE_SCENE_ENTITY_COMMAND_TYPE, { entityId: "entity.skimmer.1" }, validScene.revision - 1),
            ),
        /Stale scene command.*target revision 6.*current scene revision is 7/,
    );

    const wrongScene = sceneCommand(DELETE_SCENE_ENTITY_COMMAND_TYPE, { entityId: "entity.skimmer.1" });
    wrongScene.target = { ...wrongScene.target!, id: "scene.other" };
    assert.throws(() => applyDeleteSceneEntityCommand(validScene, wrongScene), /targets scene scene\.other, expected scene\.harbor/);

    const wrongVersion = {
        ...sceneCommand(DELETE_SCENE_ENTITY_COMMAND_TYPE, { entityId: "entity.skimmer.1" }),
        schemaVersion: 2,
    } as unknown as AuthoringCommandEnvelope;
    assert.throws(() => applyDeleteSceneEntityCommand(validScene, wrongVersion));

    const wrongSchema = {
        ...sceneCommand(DELETE_SCENE_ENTITY_COMMAND_TYPE, { entityId: "entity.skimmer.1" }),
        schema: "kolmo.other-command",
    } as unknown as AuthoringCommandEnvelope;
    assert.throws(() => applyDeleteSceneEntityCommand(validScene, wrongSchema));
});

test("scene placement commands reject invalid quaternions and non-positive scale", () => {
    const invalidTransforms = [
        { ...identityTransform(), rotation: [0, 0, 0, 2] },
        { ...identityTransform(), scale: [1, 0, 1] },
        { ...identityTransform(), scale: [1, -1, 1] },
    ];
    for (const transform of invalidTransforms) {
        assert.throws(
            () =>
                applyUpdateSceneEntityTransformCommand(
                    validScene,
                    sceneCommand(UPDATE_SCENE_ENTITY_TRANSFORM_COMMAND_TYPE, {
                        entityId: "entity.skimmer.1",
                        transform,
                    }),
                ),
            /Invalid scene\.entity\.update-transform payload/,
        );
    }
});


test("scene asset registration is atomic, idempotent for identical documents, and rejects conflicts", () => {
    const original = clone(validScene);
    const originalJson = JSON.stringify(original);
    const document = {
        schema: ASSET_DOCUMENT_SCHEMA_ID,
        schemaVersion: 1,
        manifest: validManifest,
    } as const;
    const duplicate = applyRegisterSceneAssetCommand(
        original,
        sceneCommand(REGISTER_SCENE_ASSET_COMMAND_TYPE, { asset: document }),
    );
    assert.deepEqual(duplicate, original);
    assert.equal(duplicate.revision, original.revision);
    assert.equal(JSON.stringify(original), originalJson);

    const nextManifest = { ...clone(validManifest), revision: validManifest.revision + 1 };
    const registered = applyRegisterSceneAssetCommand(
        original,
        sceneCommand(REGISTER_SCENE_ASSET_COMMAND_TYPE, {
            asset: { schema: ASSET_DOCUMENT_SCHEMA_ID, schemaVersion: 1, manifest: nextManifest },
        }),
    );
    assert.equal(registered.revision, original.revision + 1);
    assert.equal(registered.assets.length, original.assets.length + 1);
    assert.equal(JSON.stringify(original), originalJson);

    assert.throws(
        () =>
            applyRegisterSceneAssetCommand(
                original,
                sceneCommand(REGISTER_SCENE_ASSET_COMMAND_TYPE, {
                    asset: {
                        schema: ASSET_DOCUMENT_SCHEMA_ID,
                        schemaVersion: 1,
                        manifest: { ...clone(validManifest), name: "Conflicting replacement" },
                    },
                }),
            ),
        /Cannot replace scene asset vehicle\.skimmer@3 with different content/,
    );
    assert.equal(JSON.stringify(original), originalJson);
});

test("scene validation rejects missing and duplicate serialized asset documents", () => {
    const missing = clone(validScene);
    missing.assets = [];
    const missingResult = SceneDocumentSchema.safeParse(missing);
    assert.equal(missingResult.success, false);
    if (!missingResult.success) {
        assert.ok(missingResult.error.issues.some((issue) => issue.message.includes("Missing scene asset document")));
    }

    const duplicate = clone(validScene);
    duplicate.assets.push(clone(duplicate.assets[0]!));
    const duplicateResult = SceneDocumentSchema.safeParse(duplicate);
    assert.equal(duplicateResult.success, false);
    if (!duplicateResult.success) {
        assert.ok(duplicateResult.error.issues.some((issue) => issue.message.includes("Duplicate scene asset document")));
    }

    const restored = SceneDocumentSchema.parse(JSON.parse(JSON.stringify(validScene)));
    assert.deepEqual(restored.assets, validScene.assets);
});

test("deterministic entity allocation uses current IDs across repeat, delete, restore, and reset", () => {
    let scene: SceneDocument = { ...clone(validScene), revision: 1, entities: [] };
    const spawnAllocated = () => {
        const entityId = allocateSceneEntityId(scene);
        scene = applySpawnSceneEntityCommand(
            scene,
            sceneCommand(
                SPAWN_SCENE_ENTITY_COMMAND_TYPE,
                {
                    entityId,
                    asset: { id: validManifest.id, revision: validManifest.revision },
                    transform: identityTransform(),
                },
                scene.revision,
            ),
        );
        return entityId;
    };
    assert.equal(spawnAllocated(), "entity.1");
    assert.equal(spawnAllocated(), "entity.2");

    scene = applyDeleteSceneEntityCommand(
        scene,
        sceneCommand(DELETE_SCENE_ENTITY_COMMAND_TYPE, { entityId: "entity.1" }, scene.revision),
    );
    assert.equal(spawnAllocated(), "entity.1");

    const restored = SceneDocumentSchema.parse(JSON.parse(JSON.stringify(scene)));
    assert.equal(allocateSceneEntityId(restored), "entity.3");
    assert.equal(allocateSceneEntityId({ ...restored, entities: [] }), "entity.1");
    assert.throws(
        () =>
            applySpawnSceneEntityCommand(
                scene,
                sceneCommand(
                    SPAWN_SCENE_ENTITY_COMMAND_TYPE,
                    {
                        entityId: "entity.1",
                        asset: { id: validManifest.id, revision: validManifest.revision },
                        transform: identityTransform(),
                    },
                    scene.revision,
                ),
            ),
        /Cannot spawn duplicate entity entity\.1/,
    );
});
