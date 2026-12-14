import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createWorld } from "koota";
import {
    PersistentPartTrait,
    findPersistentPartById,
    serializePersistentParts,
} from "../src/ecs/headless.ts";
import {
    KolmoRoomClient,
    SqlRoomStore,
    createNodeSqliteTag,
} from "../src/net/index.ts";
import { resolveConfiguredVaultUrl, resolveVaultBaseUrl } from "../src/vault/client.ts";
import {
    listLocalPublicAssets,
    sanitizeLocalAssetKey,
    writeLocalPublicAsset,
} from "../src/vite.ts";

test("SqlRoomStore persists C12 pieces, PersistentParts, WireRules, and room_meta in real SQLite across restarts", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kolmo-room-sql-"));
    const dbPath = path.join(tmpDir, "room.sqlite");
    try {
        const db1 = new DatabaseSync(dbPath);
        const store1 = new SqlRoomStore(createNodeSqliteTag(db1));

        const r1 = store1.applyCommand({
            kind: "c12:place",
            piece: {
                id: "wall-north-1",
                kind: "wall-solid",
                position: [12, 0, -6],
                yawStep: 3,
                ownerId: "peer-a",
                updatedAtMs: 1700000000000,
            },
        });
        assert.equal(r1.revision, 1);

        const r2 = store1.applyCommand({
            kind: "part:upsert",
            part: {
                partId: "hood-groupb-01",
                donorVehicleId: "speedway-car",
                socketName: "hood",
                damageRevision: 2,
                ownerId: "peer-a",
                glbKey: "cars/group_b.glb",
                damageWords: [0x00420011, 0x00000003, 0x5a, 0, 0xff00],
            },
        });
        assert.equal(r2.revision, 2);

        const r3 = store1.applyCommand({
            kind: "wire:upsert",
            rule: {
                id: "gate-trigger-1",
                enabled: true,
                trigger: "entered_zone",
                sourceId: "pad-sensor-1",
                conditions: [{ kind: "has_min_wheels", count: 2 }],
                actions: [{ kind: "set_power", nodeId: "garage-door-1", active: true }],
            },
        });
        assert.equal(r3.revision, 3);

        const r4 = store1.applyCommand({
            kind: "meta:set",
            key: "mapSeed",
            value: "42",
        });
        assert.equal(r4.revision, 4);

        assert.throws(
            () => store1.applyCommand({ kind: "meta:set", key: "__revision", value: "999" }),
            /Reserved room_meta key/,
        );
        db1.close();

        // Cold restart on the exact same SQLite file (simulating DO hibernation wakeup)
        const db2 = new DatabaseSync(dbPath);
        const store2 = new SqlRoomStore(createNodeSqliteTag(db2));
        const snap = store2.readSnapshot("paddock-alpha");
        assert.equal(snap.roomId, "paddock-alpha");
        assert.equal(snap.revision, 4);
        assert.equal(snap.c12Pieces.length, 1);
        assert.deepEqual(snap.c12Pieces[0]?.position, [12, 0, -6]);
        assert.equal(snap.persistentParts.length, 1);
        assert.equal(snap.persistentParts[0]?.partId, "hood-groupb-01");
        assert.deepEqual(snap.persistentParts[0]?.damageWords, [0x00420011, 0x00000003, 0x5a, 0, 0xff00]);
        assert.equal(snap.wireRules.length, 1);
        assert.equal(snap.wireRules[0]?.id, "gate-trigger-1");
        assert.equal(snap.meta.mapSeed, "42");
        db2.close();
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("KolmoRoomClient runs identical command bus in solo mode, syncs Koota PersistentParts, and fails loud when coop lacks host", () => {
    const world = createWorld(PersistentPartTrait);
    const client = new KolmoRoomClient({ roomId: "local-sandbox", mode: "solo", world });
    let events = 0;
    const unsub = client.subscribe(() => {
        events++;
    });

    client.upsertPersistentPart({
        partId: "door-fl-donor",
        donorVehicleId: "pickup-01",
        socketName: "door_fl",
        damageRevision: 1,
        ownerId: "local",
        glbKey: "cars/pickup.glb",
        damageWords: [7, 0, 0x5a, 0, 0xff00],
    });

    assert.equal(events, 1);
    assert.equal(client.getSnapshot().revision, 1);
    assert.ok(findPersistentPartById(world, "door-fl-donor"), "expected Koota world to receive restored PersistentPart");
    assert.equal(serializePersistentParts(world).length, 1);

    unsub();
    client.close();
    world.destroy();

    // Fail-fast invariant: coop mode without host in headless Node must throw explicitly (zero silent fallback)
    assert.throws(
        () => new KolmoRoomClient({ roomId: "coop-room", mode: "coop" }),
        /Missing required PartyServer host/,
    );
});

test("local dev public/assets persistence writes valid .glb files, rejects non-GLB payloads & path traversal, and resolveConfiguredVaultUrl has zero hardcoded fallback", async () => {
    assert.equal(resolveConfiguredVaultUrl(), undefined);
    assert.equal(resolveConfiguredVaultUrl("https://my-game.workers.dev/"), "https://my-game.workers.dev");
    assert.throws(
        () => resolveVaultBaseUrl(),
        /Missing required asset vault baseUrl/,
    );

    assert.equal(sanitizeLocalAssetKey("../evil.glb"), null);
    assert.equal(sanitizeLocalAssetKey("cars/not-a-glb.txt"), null);
    assert.equal(sanitizeLocalAssetKey("cars/rally_coupe.glb"), "cars/rally_coupe.glb");

    const tmpAssets = fs.mkdtempSync(path.join(os.tmpdir(), "kolmo-pub-assets-"));
    try {
        const validGlb = Buffer.alloc(12);
        validGlb.writeUInt32LE(0x46546c67, 0);
        validGlb.writeUInt32LE(2, 4);
        validGlb.writeUInt32LE(12, 8);

        const saved = await writeLocalPublicAsset(tmpAssets, "cars/rally_coupe.glb", validGlb);
        assert.equal(saved.url, "/assets/cars/rally_coupe.glb");
        assert.equal(saved.size, 12);

        const rootTree = await listLocalPublicAssets(tmpAssets, "");
        assert.deepEqual(rootTree.folders, ["cars/"]);
        const carsTree = await listLocalPublicAssets(tmpAssets, "cars/");
        assert.equal(carsTree.items.length, 1);
        assert.equal(carsTree.items[0]?.key, "cars/rally_coupe.glb");

        await assert.rejects(
            () => writeLocalPublicAsset(tmpAssets, "cars/bad.glb", Buffer.from("not-a-valid-glb-file")),
            /Payload must be complete binary glTF 2\.0/,
        );

        const truncatedGlb = Buffer.alloc(12);
        truncatedGlb.write("glTF", 0, "ascii");
        truncatedGlb.writeUInt32LE(2, 4);
        truncatedGlb.writeUInt32LE(1024, 8);
        await assert.rejects(
            () => writeLocalPublicAsset(tmpAssets, "cars/trunc.glb", truncatedGlb),
            /Payload must be complete binary glTF 2\.0/,
        );
    } finally {
        fs.rmSync(tmpAssets, { recursive: true, force: true });
    }
});
