import assert from "node:assert/strict";
import { test } from "node:test";
import React, { act, createElement } from "react";
import { create } from "@react-three/test-renderer";
import { PhysicsWorld } from "@khr3/core/react";
import { createWorld } from "koota";
import { Actor } from "../src/Actor.tsx";
import { ActorSessionTrait, ActorTrait, WorldProvider, WorldSessionTrait } from "../src/ecs/index.ts";
import { PlayContext, type PlayContextValue } from "../src/playContext.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test("third-person Actor starts in the authored view and toggles on the first input", async () => {
    const world = createWorld(WorldSessionTrait);
    const keys = { toggleView: false };
    const play = {
        actorRef: React.createRef(),
        footEyeOffsetYRef: { current: 0 },
        getKeys: () => keys,
        postStepCameraRig: true,
    } as PlayContextValue;
    const renderer = await create(
        createElement(WorldProvider, {
            world,
            children: createElement(PlayContext.Provider, {
                value: play,
                children: createElement(PhysicsWorld, {
                    children: createElement(Actor, { view: "tps" }),
                }),
            }),
        }),
    );
    try {
        const deadline = Date.now() + 10000;
        while (!world.queryFirst(ActorTrait) && Date.now() < deadline) {
            await act(() => new Promise<void>((resolve) => setTimeout(resolve, 10)));
        }
        const actor = world.queryFirst(ActorTrait);
        assert.ok(actor, "actor registered after physics initialized");
        assert.equal(actor.get(ActorSessionTrait)?.perspective, "tps");
        assert.equal(world.get(WorldSessionTrait)?.perspective, "tps");
        keys.toggleView = true;
        await act(() => renderer.advanceFrames(1, 1 / 60));
        assert.equal(actor.get(ActorSessionTrait)?.perspective, "fps");
        assert.equal(world.get(WorldSessionTrait)?.perspective, "fps");
    } finally {
        await renderer.unmount();
    }
});
