import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import ReactThreeTestRenderer from "@react-three/test-renderer";
import { createWorld } from "koota";
import { WorldProvider } from "../src/ecs/index.ts";
import { useKolmoMcpStore } from "../src/mcp/index.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test("McpSceneLayer is idle by default and retains excess sampling time when recording is enabled", async () => {
    const gameModule = await import("../src/Game.tsx");
    const McpSceneLayer = (gameModule as unknown as { McpSceneLayer?: React.ComponentType }).McpSceneLayer;
    assert.equal(typeof McpSceneLayer, "function", "McpSceneLayer should expose its real frame behavior");

    const world = createWorld();
    const replay = useKolmoMcpStore.getState().replay;
    const originalCapture = replay.captureWorld;
    const captureTimes: number[] = [];
    replay.captureWorld = (_world, timeSec) => {
        captureTimes.push(timeSec);
    };

    let renderer: Awaited<ReturnType<typeof ReactThreeTestRenderer.create>> | undefined;
    try {
        useKolmoMcpStore.getState().setReplayRecording(false);
        renderer = await ReactThreeTestRenderer.create(
            React.createElement(WorldProvider, { world }, React.createElement(McpSceneLayer)),
        );
        await renderer.advanceFrames(3, 0.04);
        assert.equal(captureTimes.length, 0, "idle McpSceneLayer must not capture replay frames in background");

        useKolmoMcpStore.getState().setReplayRecording(true);
        for (const delta of [0.02, 0.02, 0.02, 0.01]) {
            await renderer.advanceFrames(1, delta);
        }
        assert.equal(captureTimes.length, 2, "the 10 ms remainder should combine with the next 20 ms frame");
        assert.ok(Math.abs(captureTimes[0]! - 0.04) < 1e-9);
        assert.ok(Math.abs(captureTimes[1]! - 0.07) < 1e-9);

        captureTimes.length = 0;
        await renderer.advanceFrames(1, 0.1);
        assert.equal(captureTimes.length, 1, "a long render should still produce only one capture");
    } finally {
        useKolmoMcpStore.getState().setReplayRecording(false);
        await renderer?.unmount();
        replay.captureWorld = originalCapture;
    }
});
