import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import type { EcctrlHandle } from "@pinkaphant/ecctrl";
import { computeToolgunSnapPose, type ToolgunSnapPose } from "../src/Toolgun.tsx";

function createPose(): ToolgunSnapPose {
    return {
        spawnPosition: [0, 0, 0],
        spawnQuaternion: [0, 0, 0, 1],
        ghostPosition: [0, 0, 0],
        ghostQuaternion: [0, 0, 0, 1],
    };
}

test("computeToolgunSnapPose writes into an optional output without changing its arrays", () => {
    const out = createPose();
    const arrays = [out.spawnPosition, out.spawnQuaternion, out.ghostPosition, out.ghostQuaternion];
    const expected = computeToolgunSnapPose([10, 4, -6], [0, 1, 0], [0, 0, 1], "vehicle");

    const actual = computeToolgunSnapPose([10, 4, -6], [0, 1, 0], [0, 0, 1], "vehicle", out);

    assert.strictEqual(actual, out);
    assert.deepEqual(actual, expected);
    assert.strictEqual(actual.spawnPosition, arrays[0]);
    assert.strictEqual(actual.spawnQuaternion, arrays[1]);
    assert.strictEqual(actual.ghostPosition, arrays[2]);
    assert.strictEqual(actual.ghostQuaternion, arrays[3]);
});

test("sampleToolgunGround reuses preview output, filters through Rapier, and keeps placement results owned", async () => {
    const toolgunModule = await import("../src/Toolgun.tsx");
    const sampleToolgunGround = (
        toolgunModule as unknown as {
            sampleToolgunGround?: (
                actorRef: { current: EcctrlHandle | null },
                camera: THREE.Camera | undefined,
                rapier: typeof RAPIER,
                rapierWorld: RAPIER.World,
                kind: "vehicle" | "prop",
                out?: ToolgunSnapPose,
            ) => ToolgunSnapPose;
        }
    ).sampleToolgunGround;
    assert.equal(typeof sampleToolgunGround, "function", "sampleToolgunGround should expose its real sampling behavior");

    await RAPIER.init();
    const rapierWorld = new RAPIER.World({ x: 0, y: 0, z: 0 });
    const actorBody = rapierWorld.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, 0.72, 0));
    rapierWorld.createCollider(RAPIER.ColliderDesc.cuboid(5, 2, 5), actorBody);
    rapierWorld.createCollider(RAPIER.ColliderDesc.cuboid(10, 0.1, 10).setTranslation(0, -0.1, 4.2));
    rapierWorld.createCollider(
        RAPIER.ColliderDesc.cuboid(1, 0.1, 1).setTranslation(0, 4.5, 4.2).setSensor(true),
    );
    rapierWorld.step();
    const actor = {
        body: actorBody,
        currPos: new THREE.Vector3(0, 0.72, 0),
        currQuat: new THREE.Quaternion(),
    } as unknown as EcctrlHandle;
    const actorRef = { current: actor };

    let rayArgs: Parameters<RAPIER.World["castRayAndGetNormal"]> | undefined;
    const originalCast = rapierWorld.castRayAndGetNormal.bind(rapierWorld);
    rapierWorld.castRayAndGetNormal = (...args) => {
        rayArgs = args;
        return originalCast(...args);
    };

    try {
        const preview = createPose();
        const previewArrays = [preview.spawnPosition, preview.spawnQuaternion, preview.ghostPosition, preview.ghostQuaternion];
        const previewResult = sampleToolgunGround(actorRef, undefined, RAPIER, rapierWorld, "vehicle", preview);

        assert.strictEqual(previewResult, preview);
        assert.strictEqual(previewResult.spawnPosition, previewArrays[0]);
        assert.strictEqual(previewResult.spawnQuaternion, previewArrays[1]);
        assert.strictEqual(previewResult.ghostPosition, previewArrays[2]);
        assert.strictEqual(previewResult.ghostQuaternion, previewArrays[3]);
        assert.ok(
            Math.abs(previewResult.ghostPosition[1] - 0.025) < 1e-6,
            `unexpected sampled pose ${JSON.stringify(previewResult)}`,
        );
        assert.ok(rayArgs, "the ground ray should be cast");
        assert.strictEqual(rayArgs[3], RAPIER.QueryFilterFlags.EXCLUDE_SENSORS);
        assert.strictEqual(rayArgs[6], actorBody);
        assert.strictEqual(rayArgs[7], undefined);

        const placement = sampleToolgunGround(actorRef, undefined, RAPIER, rapierWorld, "vehicle");
        assert.notStrictEqual(placement, preview);
        assert.notStrictEqual(placement.spawnPosition, preview.spawnPosition);
        assert.notStrictEqual(placement.spawnQuaternion, preview.spawnQuaternion);
        assert.notStrictEqual(placement.ghostPosition, preview.ghostPosition);
        assert.notStrictEqual(placement.ghostQuaternion, preview.ghostQuaternion);
        const ownedSpawn = [...placement.spawnPosition];
        preview.spawnPosition[0] = 999;
        preview.spawnPosition[1] = 999;
        preview.spawnPosition[2] = 999;
        assert.deepEqual(placement.spawnPosition, ownedSpawn);
    } finally {
        rapierWorld.free();
    }
});
