import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createWorld } from "koota";
import { WorldProvider, WorldSessionTrait, serializePersistentParts } from "../src/ecs/index.ts";
import { HandheldSlotTrait, ToolgunTrait } from "../src/playContext.ts";
import { TouchControls } from "../src/TouchControls.tsx";
import { KolmoRoomClient } from "../src/net/roomClient.ts";
import { handleKolmoSiteRequest, type KolmoSiteEnv } from "../site/worker.ts";
import { Helm, attachKeyboard } from "../templates/tugline/src/game/input.ts";

function createMockWorkerEnv(): KolmoSiteEnv {
  return {
    ASSETS: {
      async fetch() {
        return new Response("<!doctype html><html></html>", {
          status: 200,
          headers: { "Content-Type": "text/html" },
        });
      },
    },
    KOLMO_ASSETS: {
      async list() {
        return {
          objects: [{ key: "cars/rally.glb", size: 1024, etag: "abc" }],
          delimitedPrefixes: ["cars/"],
          truncated: false,
        };
      },
      async get() {
        return null;
      },
      async head() {
        return null;
      },
      async put() {
        return null;
      },
    },
  };
}

test("KolmoRoomClient removePersistentPart & applySnapshotToWorld purge removed PersistentPartTrait entities from Koota ECS", () => {
  const world = createWorld(WorldSessionTrait);
  const client = new KolmoRoomClient({ roomId: "audit-room", mode: "solo", world });

  client.upsertPersistentPart({
    partId: "hood_01",
    donorVehicleId: "car_a",
    socketName: "hood",
    damageRevision: 1,
    ownerId: "nat",
    glbKey: "cars/coupe.glb",
    damageWords: [0, 0, 0x5a, 0, 0],
  });
  client.upsertPersistentPart({
    partId: "door_fl_01",
    donorVehicleId: "car_a",
    socketName: "door_fl",
    damageRevision: 1,
    ownerId: "nat",
    glbKey: "cars/coupe.glb",
    damageWords: [0, 0, 0x5a, 0, 0],
  });
  assert.equal(serializePersistentParts(world).length, 2);

  client.removePersistentPart("hood_01");
  const remaining = serializePersistentParts(world);
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0]?.partId, "door_fl_01");

  // Target world with stale entity should also be pruned by applySnapshotToWorld
  const secondWorld = createWorld(WorldSessionTrait);
  const bootstrap = new KolmoRoomClient({ roomId: "boot", mode: "solo", world: secondWorld });
  bootstrap.upsertPersistentPart({
    partId: "stale_bumper",
    donorVehicleId: "car_b",
    socketName: "bumper_front",
    damageRevision: 0,
    ownerId: "nat",
    glbKey: "cars/coupe.glb",
    damageWords: [0, 0, 0x5a, 0, 0],
  });
  assert.equal(serializePersistentParts(secondWorld).length, 1);

  client.applySnapshotToWorld(secondWorld);
  const synced = serializePersistentParts(secondWorld);
  assert.equal(synced.length, 1);
  assert.equal(synced[0]?.partId, "door_fl_01");

  bootstrap.close();
  client.close();
  secondWorld.destroy();
  world.destroy();
});

test("TouchControls omits Open Studio button in non-Toolgun worlds and renders it when ToolgunTrait/HandheldSlotTrait is present", () => {
  const bareWorld = createWorld(WorldSessionTrait);
  const bareHtml = renderToStaticMarkup(
    React.createElement(WorldProvider, {
      world: bareWorld,
      children: React.createElement(TouchControls, { mode: true }),
    }),
  );
  assert.equal(
    bareHtml.includes('aria-label="Open Studio"'),
    false,
    "worlds without <Toolgun> (e.g. Core Vault) must omit dead Open Studio touch button",
  );
  bareWorld.destroy();

  const studioWorld = createWorld(WorldSessionTrait, ToolgunTrait, HandheldSlotTrait);
  const studioHtml = renderToStaticMarkup(
    React.createElement(WorldProvider, {
      world: studioWorld,
      children: React.createElement(TouchControls, { mode: true }),
    }),
  );
  assert.equal(
    studioHtml.includes('aria-label="Open Studio"'),
    true,
    "worlds with ToolgunTrait must render Open Studio touch button",
  );
  studioWorld.destroy();
});

test("Wheel Lab passes the clean URL and query through to the static asset handler", async () => {
  const env = createMockWorkerEnv();
  const url = "https://kolmo.local/wheel-lab?seed=47";
  env.ASSETS.fetch = async request => {
    assert.equal(request.url, url);
    return new Response("Wheel Lab");
  };
  const response = await handleKolmoSiteRequest(new Request(url), env);
  assert.equal(await response.text(), "Wheel Lab");
});

test("site/worker.ts handles HEAD with null body + Content-Length and rejects disallowed verbs on /api/assets/tree with 405 JSON", async () => {
  const env = createMockWorkerEnv();

  const headHealth = await handleKolmoSiteRequest(new Request("https://kolmo.local/api/health", { method: "HEAD" }), env);
  assert.equal(headHealth.status, 200);
  assert.equal(headHealth.body, null);
  assert.ok(Number(headHealth.headers.get("Content-Length")) > 10);

  const headManifest = await handleKolmoSiteRequest(new Request("https://kolmo.local/manifest.webmanifest", { method: "HEAD" }), env);
  assert.equal(headManifest.status, 200);
  assert.equal(headManifest.body, null);
  assert.ok(Number(headManifest.headers.get("Content-Length")) > 20);

  const headIcon = await handleKolmoSiteRequest(new Request("https://kolmo.local/icon.svg", { method: "HEAD" }), env);
  assert.equal(headIcon.status, 200);
  assert.equal(headIcon.body, null);
  assert.ok(Number(headIcon.headers.get("Content-Length")) > 20);

  const headTree = await handleKolmoSiteRequest(new Request("https://kolmo.local/api/assets/tree", { method: "HEAD" }), env);
  assert.equal(headTree.status, 200);
  assert.equal(headTree.body, null);

  const postTree = await handleKolmoSiteRequest(new Request("https://kolmo.local/api/assets/tree", { method: "POST" }), env);
  assert.equal(postTree.status, 405, "POST /api/assets/tree must return 405 instead of SPA HTML fallback");
  assert.match(postTree.headers.get("Content-Type") ?? "", /application\/json/);
});

test("Tugline attachKeyboard ignores modifier shortcuts (Cmd+W / Ctrl+A / Alt+ArrowLeft) instead of hijacking preventDefault", () => {
  const helm = new Helm();
  const listeners = new Map<string, (ev: unknown) => void>();
  const fakeWindow = {
    addEventListener(type: string, cb: (ev: unknown) => void) {
      listeners.set(type, cb);
    },
    removeEventListener(type: string) {
      listeners.delete(type);
    },
  } as unknown as Window;

  const detach = attachKeyboard(helm, fakeWindow);
  const keydown = listeners.get("keydown")!;

  let prevented = false;
  keydown({
    code: "KeyW",
    metaKey: true,
    ctrlKey: false,
    altKey: false,
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, false, "Cmd+W must not call preventDefault()");
  assert.equal(helm.read().throttle, 0, "Cmd+W must not latch ahead throttle");

  keydown({
    code: "KeyW",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, true, "bare W must steer ahead");
  assert.equal(helm.read().throttle, 1);
  detach();
});
