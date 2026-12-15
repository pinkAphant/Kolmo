import assert from "node:assert/strict";
import { test } from "node:test";
import { createWorld } from "koota";
import { act, createElement as h } from "react";
import { create } from "@react-three/test-renderer";
import { PhysicsWorld } from "@khr3/core/react";
import { useRapier } from "@react-three/rapier";
import { SceneDocumentSchema, StableIdSchema } from "../src/authoring/index.ts";
import {
    compileSeededWorld,
    createWorldEdits,
    planWorldRules,
    WORLD_SECTOR_M,
    WorldRecipeSchema,
} from "../src/world.ts";
import { trackWorldStream, WorldStreamTrait } from "../src/ecs/headless.ts";
import { strikePiece } from "../src/pieceHits.ts";
import { Settlement } from "../src/Settlement.tsx";
import { Terrain } from "../src/Terrain.tsx";
import { PlayContext, type PlayContextValue } from "../src/playContext.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const options = { seed: "shore", islandDiameterM: 1500, zoning: ["village"] } as const;
const plan = compileSeededWorld(options);

test("authoring round trip, exact coast crossings, signed streaming and distinct stable pieces", () => {
    const doc = SceneDocumentSchema.parse({
        schema: "kolmo.scene-document",
        schemaVersion: 1,
        id: "test",
        revision: 1,
        assets: [],
        entities: [],
        world: options,
    });
    assert.deepEqual(doc.world, plan.recipe);
    assert.throws(() => WorldRecipeSchema.parse({ seed: 1, zoning: [] }));
    assert.throws(() => WorldRecipeSchema.parse({ seed: 1, islandDiameterM: 150 }));
    const copy = planWorldRules(JSON.parse(JSON.stringify(doc.world)));
    assert.equal(copy.key, plan.key);
    assert.ok(plan.ring.closed);
    assert.deepEqual(plan.ring.at(0).pos, plan.bridge.at(0).pos);
    const junction = plan.planSector(0).road.at(0).pos;
    assert.ok(plan.bridge.at(plan.deck.length).pos.every((v, i) => Math.abs(v - junction[i]!) < 1e-9));
    assert.equal(plan.islandHeight(plan.diameter / 2, 0), 0);
    assert.equal(plan.mainlandHeight(plan.coast, 0), 0);
    const flipped = planWorldRules({ ...options, islandDiameterM: 4500, coastAxis: "z", zoning: ["city_medium"] });
    assert.equal(flipped.mainlandHeight(0, flipped.coast), 0);
    assert.ok(flipped.mainlandHeight(0, flipped.coast - 30) < 0);
    assert.ok(flipped.planSector(3).settlement!.buildings.every((b) => b.storeys >= 3));
    assert.equal(flipped.sectorAt(-289, flipped.sectorStart(3)), 3);
    const pieces = [...plan.ports, plan.planSector(2).settlement!, plan.planSector(1).settlement!].flatMap(
        (p) => p.pieces,
    );
    assert.equal(new Set(pieces.map((p) => StableIdSchema.parse(p.id))).size, pieces.length);
    assert.deepEqual(plan.planSector(2).settlement?.batches, copy.planSector(2).settlement?.batches);
    const world = createWorld();
    trackWorldStream(world, plan, plan.sectorStart(3), -289);
    assert.equal(world.get(WorldStreamTrait)?.lane, -1);
    assert.equal(world.get(WorldStreamTrait)?.sector, 3);
    trackWorldStream(world, plan, plan.ports[0]!.center[0], plan.ports[0]!.center[2]);
    assert.equal(world.get(WorldStreamTrait)?.port, 0);
    world.destroy();
});

test("terrain brush crosses two sector edges with byte-identical samples, undo, redo and sparse reload", () => {
    const edits = createWorldEdits(plan.key);
    const a = plan.tile(1),
        b = plan.tile(2);
    const x = plan.sectorStart(2), z = 0;
    edits.sculpt({ x, z, value: -3, mode: "add", radius: 14 });
    const ah = edits.heights(a),
        bh = edits.heights(b);
    for (let i = 0; i <= 96; i++) assert.equal(ah[96 * 97 + i], bh[i]);
    assert.equal(bh[48], b.heights[48]! - 3);
    edits.undoTerrain();
    assert.equal(edits.heights(a), a.heights);
    edits.redoTerrain();
    assert.deepEqual(edits.heights(a), ah);
    edits.sculpt({ x: plan.sectorStart(2) + 120, z: WORLD_SECTOR_M / 2, value: 12, mode: "level", radius: 16 });
    const right = edits.heights(plan.tile(2, 1));
    const leveled = edits.heights(b);
    for(let i=0;i<=96;i++) assert.equal(leveled[i*97+96],right[i*97]);
    const district = a.settlement!;
    const wall = district.pieces.find((p) => p.kind === "Wall")!;
    assert.ok(edits.remove(wall.id));
    assert.equal(edits.remove(wall.id), false);
    assert.throws(() => createWorldEdits("other", edits.snapshot()));
    const old = { ...edits.snapshot(), world: "w1-shore-parallel" };
    assert.throws(() => createWorldEdits(plan.key, old), /recipe mismatch/);
    assert.throws(() => createWorldEdits(plan.key, { world: plan.key, removed: [old.world + ".s1.wall"] }),
        /another world/);
    plan.windowAt(42, 2);
    assert.equal(plan.cachedTiles, 9);
    const respawn = plan.tile(1);
    assert.notEqual(respawn, a);
    assert.deepEqual(respawn.heights, a.heights);
    const restored = createWorldEdits(plan.key, JSON.parse(JSON.stringify(edits.snapshot())));
    assert.deepEqual(restored.heights(respawn), ah);
    const after = restored.project(respawn.settlement!);
    assert.equal(after.pieces.length, district.pieces.length - 1);
    assert.ok(!after.batches.some((batch) => batch.pieceIds.includes(wall.id)));
    assert.ok(!after.buildings.some((building) => building.pieces.some((piece) => piece.id === wall.id)));
});

test("mounted wall loses all four colliders on hit and edited ground replaces the Rapier heightfield", async () => {
    const edits = createWorldEdits(plan.key);
    const tile = plan.tile(1);
    const source = tile.settlement!;
    let physics: ReturnType<typeof useRapier> | undefined;
    function Probe() {
        physics = useRapier();
        return null;
    }
    const play = { registerCameraCollider: () => undefined } as unknown as PlayContextValue;
    const tree = (revision: number) =>
        h(PlayContext.Provider, {
            value: play,
            children: h(PhysicsWorld, {
                children: [
                    h(Probe, { key: "probe" }),
                    h(Settlement, {
                        key: "buildings",
                        onPieceHit: edits.remove,
                        batches: edits.project(source).batches.filter((b) => b.kind === "Wall"),
                    }),
                    h(Terrain, {
                        key: revision,
                        heights: edits.heights(tile),
                        size: tile.size,
                        segments: tile.segments,
                        position: tile.position,
                    }),
                ],
            }),
        });
    const renderer = await create(tree(0));
    try {
        const deadline = Date.now() + 10000;
        while (!physics && Date.now() < deadline)
            await act(() => new Promise<void>((resolve) => setTimeout(resolve, 10)));
        assert.ok(physics);
        const { world, rapier } = physics;
        const count = world.colliders.len();
        assert.ok(count > 4);
        let hit = false;
        world.colliders.forEach((c) => {
            if (!hit) hit = strikePiece(c);
        });
        assert.ok(hit);
        edits.sculpt({ x: plan.sectorStart(1)+100, z: 0, value: 2, radius: 14, mode: "add" });
        await act(() => renderer.update(tree(1)));
        assert.equal(world.colliders.len(), count - 4);
        let ground = false;
        world.colliders.forEach((c) => {
            if (c.shapeType() === rapier.ShapeType.HeightField) {
                ground = true;
                assert.deepEqual(c.heightfieldHeights(), edits.heights(tile));
            }
        });
        assert.ok(ground);
    } finally {
        await renderer.unmount();
    }
});

test("two editors converge on removals and additive strokes without echoes, including late join and undo", async () => {
    const { KolmoRoomClient, syncWorldEdits } = await import("../src/net/index.ts");
    const client = new KolmoRoomClient({ roomId: "world-sync" });
    const a = createWorldEdits(plan.key);
    const stopA = syncWorldEdits(client, a);
    const initial = client.getSnapshot();
    assert.equal(initial, client.getSnapshot());
    a.remove(plan.deck.spans[1]!.id);
    assert.notEqual(initial, client.getSnapshot());
    const tile = plan.tile(0);
    a.sculpt({ mode: "add", x: plan.highway, z: 0, radius: 14, value: 2 });
    const b = createWorldEdits(plan.key);
    const stopB = syncWorldEdits(client, b);
    assert.equal(client.getSnapshot().revision, 2);
    assert.deepEqual(b.snapshot(), a.snapshot());
    a.undoTerrain();
    assert.equal(b.heights(tile), tile.heights);
    a.redoTerrain();
    assert.deepEqual(a.heights(tile), b.heights(tile));
    b.remove(plan.island!.trees[0]!.id);
    assert.equal(client.getSnapshot().revision, 5);
    assert.deepEqual(a.snapshot(), b.snapshot());
    stopA();
    stopB();
    client.close();
});

test("road surface follows a trench across the sector boundary", async () => {
    const { terrainDisplacement } = await import("../src/worldEdits.ts");
    const { buildRoadRibbonGeometry } = await import("../src/world.ts");
    const edits = createWorldEdits(plan.key);
    edits.sculpt({ mode: "add", x: plan.sectorStart(1), z: 0, radius: 14, value: -3 });
    for (const tile of [plan.tile(0), plan.tile(1)]) {
        const displacement = terrainDisplacement(tile, edits.heights(tile));
        const ribbon = buildRoadRibbonGeometry(tile.road!, { displacement });
        const positions = ribbon.getAttribute("position");
        const index = tile === plan.tile(0) ? positions.count - 3 : 2;
        assert.equal(positions.getY(index), 6);
        ribbon.dispose();
    }
});

test("mounted landscape removes a span, its rails and pier from the channel", async () => {
    const { WorldProvider } = await import("koota/react");
    const { SeededLandscape } = await import("../src/SeededLandscape.tsx");
    const ecs = createWorld();
    const edits = createWorldEdits(plan.key);
    let physics: ReturnType<typeof useRapier> | undefined;
    function Probe() {
        physics = useRapier();
        return null;
    }
    const play = { registerCameraCollider: () => undefined } as unknown as PlayContextValue;
    const renderer = await create(
        h(WorldProvider, {
            world: ecs,
            children: h(PlayContext.Provider, {
                value: play,
                children: h(PhysicsWorld, {
                    children: [h(Probe, { key: "probe" }), h(SeededLandscape, { key: "scene", plan, edits })],
                }),
            }),
        }),
    );
    try {
        const deadline = Date.now() + 10000;
        while (!physics && Date.now() < deadline)
            await act(() => new Promise<void>((resolve) => setTimeout(resolve, 10)));
        assert.ok(physics);
        const { world, rapier } = physics;
        const span = plan.deck.spans[Math.floor(plan.deck.spans.length / 2)]!;
        const ray = new rapier.Ray({ x: plan.deck.center[0] + span.z, y: 20, z: 0 }, { x: 0, y: -1, z: 0 });
        world.step();
        const before = world.colliders.len();
        const hit = world.castRay(ray, 40, true);
        assert.ok(hit);
        assert.ok(Math.abs(hit.timeOfImpact - 11) < 0.01);
        await act(async () => {
            assert.ok(strikePiece(hit.collider));
        });
        assert.ok(edits.isRemoved(span.id));
        world.step();
        assert.equal(world.colliders.len(), before - 4);
        assert.equal(world.castRay(ray, 40, true), null);
    } finally {
        await renderer.unmount();
        ecs.destroy();
    }
});


test("each inland sector continues the bridge on both axes without a turn, dead end or ocean tiles", () => {
    for (const coastAxis of ["x","z"] as const) {
        const p = compileSeededWorld({...options, coastAxis, channelM:192, coastWidthM:96});
        const end = p.bridge.at(p.bridge.length);
        const expected = p.point(1,0,0);
        assert.deepEqual(end.tangent, expected);
        assert.deepEqual(p.roadAt(0).at(0).pos,end.pos);
        assert.throws(()=>p.tile(-1));
        assert.throws(()=>p.roadAt(-1));
        for(const index of [0,1,2,4000,1,0]) {
            const road = p.tile(index).road!;
            const next = p.tile(index+1).road!;
            assert.deepEqual(road.at(road.length).pos,next.at(0).pos);
            assert.deepEqual(road.at(road.length).tangent,next.at(0).tangent);
            for(const {pos,tangent} of road.samples) {
                assert.deepEqual(tangent,expected);
                assert.equal(pos[coastAxis==="x"?2:0],0);
                assert.equal(p.mainlandHeight(pos[0],pos[2]),pos[1]);
            }
            const mid = road.at(road.length/2).pos;
            assert.equal(p.sectorAt(mid[0],mid[2]),index);
            assert.equal(p.laneAt(mid[0],mid[2]),0);
            assert.ok(p.windowAt(index).every(t=>t.sector!>=0));
            assert.ok(p.cachedTiles<=9);
        }
    }
});

test("highway recipe streams signed desert sectors with connected shoulders and periodic service stations", () => {
    const p = compileSeededWorld({seed:14,layout:"highway",coastAxis:"z"});
    assert.equal(p.island,undefined);
    assert.equal(p.ring, undefined);
    assert.equal(p.bridge, undefined);
    assert.equal(p.deck, undefined);
    assert.equal(p.ports.length,0);
    const world = createWorld();
    for (const index of [-10, -1,0,1,2,4,20,1]){
        const road=p.roadAt(index);
        const pos=road.at(36).pos;
        trackWorldStream(world,p,pos[0],pos[2]);
        const stream=world.get(WorldStreamTrait)!;
        assert.equal(stream.sector,index);
        assert.equal(stream.mainland,true);
        const tiles=p.windowAt(stream.sector,stream.lane);
        assert.equal(tiles.length,9);
        assert.equal(p.cachedTiles,9);
        const a=p.tile(index), b=p.tile(index+1);
        const end=road.at(road.length), start=b.road!.at(0);
        assert.deepEqual(end.pos,start.pos);
        assert.deepEqual(end.left,start.left);
        for(let i=0;i<=96;i++) assert.equal(a.heights[i*97+96],b.heights[i*97]);
        assert.equal(Boolean(a.settlement),index>=0 && index%3===1);
        if(a.settlement) {
            const edits=createWorldEdits(p.key);
            edits.remove(a.settlement.pieces[0]!.id);
            assert.equal(edits.project(a.settlement).pieces.length,a.settlement.pieces.length-1);
        }
    }
    world.destroy();
});
