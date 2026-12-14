import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { createWorld } from "koota";
import {
    PersistentPartTrait,
    findPersistentPartById,
    recordPersistentPartDamage,
    registerPersistentPart,
    restorePersistentParts,
    serializePersistentParts,
    transferPersistentPart,
} from "../src/ecs/headless.ts";
import {
    evaluateWireRules,
    parseWireRule,
    serializeWireRule,
    type WireRule,
} from "../src/authoring/index.ts";
import {
    buildAnatomicalBodyGeometry,
    computePersonAnthropometrics,
    resolvePersonRecipe,
} from "../src/people/index.ts";

test("PersistentPart donor transfer preserves identity, owner, glbKey, and 20-byte damage words across JSON round-trip", () => {
    const world = createWorld();
    const initialWords: [number, number, number, number, number] = [0x1234, 0x5678, 0x5a, 0x000f, 0xaa00];

    registerPersistentPart(world, {
        partId: "part-door-fl-01",
        donorVehicleId: "wreck-truck-01",
        socketName: "Socket_Door_FL",
        ownerId: "maker-brenda",
        glbKey: "cars/parts/door_fl.glb",
        damageWords: initialWords,
    });

    const damaged = recordPersistentPartDamage(world, "part-door-fl-01", [0x9999, 0x5678, 0x5a, 0x00ff, 0xaa00]);
    assert.ok(damaged);
    assert.equal(damaged.damageRevision, 1);
    assert.equal(damaged.damageWords[0], 0x9999);

    const moved = transferPersistentPart(world, "part-door-fl-01", "cart-delivery-02", "Socket_SidePanel_L");
    assert.ok(moved);
    assert.equal(moved.partId, "part-door-fl-01");
    assert.equal(moved.donorVehicleId, "cart-delivery-02");
    assert.equal(moved.socketName, "Socket_SidePanel_L");
    assert.equal(moved.ownerId, "maker-brenda");
    assert.equal(moved.glbKey, "cars/parts/door_fl.glb");
    assert.equal(moved.damageRevision, 2);
    assert.deepEqual([...moved.damageWords], [0x9999, 0x5678, 0x5a, 0x00ff, 0xaa00]);

    const serialized = JSON.stringify(serializePersistentParts(world));
    const freshWorld = createWorld();
    restorePersistentParts(freshWorld, JSON.parse(serialized));

    const restoredEnt = findPersistentPartById(freshWorld, "part-door-fl-01");
    assert.ok(restoredEnt);
    const data = restoredEnt.get(PersistentPartTrait)!;
    assert.equal(data.donorVehicleId, "cart-delivery-02");
    assert.equal(data.socketName, "Socket_SidePanel_L");
    assert.equal(data.ownerId, "maker-brenda");
    assert.equal(data.damageRevision, 2);
    assert.deepEqual(data.damageWords, [0x9999, 0x5678, 0x5a, 0x00ff, 0xaa00]);
});

test("Connect WireRule engine strictly validates and evaluates trigger -> condition -> action graphs", () => {
    const rule: WireRule = parseWireRule({
        id: "rule-delivery-score",
        enabled: true,
        trigger: "assembly_completed",
        sourceId: "shop-doorway",
        conditions: [
            { kind: "has_min_wheels", count: 2 },
            { kind: "tag_equals", key: "zone", value: "exit" },
        ],
        actions: [
            { kind: "award_point", team: "workshop", delta: 1 },
            { kind: "set_power", nodeId: "bell-01", active: true },
        ],
    });

    const roundTripped = parseWireRule(JSON.parse(serializeWireRule(rule)));
    assert.deepEqual(roundTripped, rule);

    const missed = evaluateWireRules([roundTripped], {
        trigger: "assembly_completed",
        sourceId: "shop-doorway",
        wheelCount: 1,
        tags: { zone: "exit" },
    });
    assert.equal(missed.length, 0, "rule requires >= 2 wheels");

    const fired = evaluateWireRules([roundTripped], {
        trigger: "assembly_completed",
        sourceId: "shop-doorway",
        wheelCount: 4,
        tags: { zone: "exit" },
    });
    assert.equal(fired.length, 2);
    assert.deepEqual(fired[0], { kind: "award_point", team: "workshop", delta: 1 });
    assert.deepEqual(fired[1], { kind: "set_power", nodeId: "bell-01", active: true });
});

test("PersonRecipe chestLeft/chestRight/linkChestLR morphs produce symmetric bilateral and asymmetric unilateral anterior chest geometry", () => {
    const sampleChestMaxZ = (recipeInput: Parameters<typeof resolvePersonRecipe>[0]): { leftZ: number; rightZ: number } => {
        const recipe = resolvePersonRecipe(recipeInput);
        const m = computePersonAnthropometrics(recipe);
        const geo = buildAnatomicalBodyGeometry(recipe, m);
        const pos = geo.getAttribute("position") as THREE.BufferAttribute;
        let leftZ = -Infinity;
        let rightZ = -Infinity;
        for (let i = 0; i < pos.count; i++) {
            const x = pos.getX(i);
            const y = pos.getY(i);
            const z = pos.getZ(i);
            if (Math.abs(y - m.chestY) > 0.02) continue;
            if (x > 0.02) leftZ = Math.max(leftZ, z);
            if (x < -0.02) rightZ = Math.max(rightZ, z);
        }
        geo.dispose();
        return { leftZ, rightZ };
    };

    const flat = sampleChestMaxZ({ chestLeft: 0, chestRight: 0, linkChestLR: true });
    const full = sampleChestMaxZ({ chestLeft: 1, chestRight: 1, linkChestLR: true });
    const unilateralLeft = sampleChestMaxZ({ chestLeft: 1, chestRight: 0, linkChestLR: false });
    const unilateralRight = sampleChestMaxZ({ chestLeft: 0, chestRight: 1, linkChestLR: false });

    assert.ok(Math.abs(flat.leftZ - flat.rightZ) < 1e-5, "bilateral flat closure stays symmetric");
    assert.ok(Math.abs(full.leftZ - full.rightZ) < 1e-5, "bilateral full projection stays symmetric");
    assert.ok(full.leftZ - flat.leftZ > 0.05, "full bilateral chest projects forward relative to flat closure");
    assert.ok(unilateralLeft.leftZ - unilateralLeft.rightZ > 0.05, "unilateral left=1/right=0 projects +X lobe forward");
    assert.ok(unilateralRight.rightZ - unilateralRight.leftZ > 0.05, "unilateral left=0/right=1 projects -X lobe forward");
});
