import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import * as THREE from "three";
import { createWorld } from "koota";
import { WorldSessionTrait } from "../src/ecs/index.ts";
import { KolmoDecalPool } from "../src/decals.ts";
import { useKolmoMcpStore } from "../src/mcp/webmcp.ts";
import { KolmoRoomClient } from "../src/net/roomClient.ts";
import { attachWheelToBundle, popWheelFromBundle, updateWheelOnBundle } from "../src/Toolgun.tsx";
import { compileKolmogorovCarBundle } from "../src/cars/index.ts";
import { writeLocalPublicAsset } from "../src/vite.ts";
import { handleKolmoSiteRequest, type KolmoSiteEnv } from "../site/worker.ts";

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
        return { objects: [], delimitedPrefixes: [], truncated: false };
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

function makeMinimalValidGlb(): Buffer {
  const jsonBytes = Buffer.from('{"asset":{"version":"2.0"}}   ', "utf8");
  const totalLen = 12 + 8 + jsonBytes.byteLength;
  const buf = Buffer.alloc(totalLen);
  buf.writeUInt32LE(0x46546c67, 0);
  buf.writeUInt32LE(2, 4);
  buf.writeUInt32LE(totalLen, 8);
  buf.writeUInt32LE(jsonBytes.byteLength, 12);
  buf.writeUInt32LE(0x4e4f534a, 16);
  jsonBytes.copy(buf, 20);
  return buf;
}

test("site/worker.ts returns null body on HEAD 404/400/405 and 405 on POST /icon-192.png", async () => {
  const env = createMockWorkerEnv();

  const headMissing = await handleKolmoSiteRequest(
    new Request("https://kolmo.example/api/assets/cars/missing.glb", { method: "HEAD" }),
    env,
  );
  assert.equal(headMissing.status, 404);
  assert.equal(await headMissing.text(), "");
  assert.ok(Number(headMissing.headers.get("Content-Length")) > 0);

  const headInvalid = await handleKolmoSiteRequest(
    new Request("https://kolmo.example/api/assets/bad-key", { method: "HEAD" }),
    env,
  );
  assert.equal(headInvalid.status, 400);
  assert.equal(await headInvalid.text(), "");

  const postIcon = await handleKolmoSiteRequest(
    new Request("https://kolmo.example/icon-192.png", { method: "POST" }),
    env,
  );
  assert.equal(postIcon.status, 405);

  const getIcon = await handleKolmoSiteRequest(
    new Request("https://kolmo.example/icon-192.png", { method: "GET" }),
    env,
  );
  assert.equal(getIcon.status, 200);
  assert.equal(getIcon.headers.get("Content-Type"), "image/png");
  const pngBytes = new Uint8Array(await getIcon.arrayBuffer());
  assert.equal(pngBytes[0], 137);
  assert.equal(pngBytes[1], 80);
});

test("writeLocalPublicAsset rejects truncated GLB and accepts valid GLB", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kolmo-vite-glb-"));
  try {
    const truncated = Buffer.alloc(12);
    truncated.writeUInt32LE(0x46546c67, 0);
    truncated.writeUInt32LE(2, 4);
    truncated.writeUInt32LE(64, 8);
    await assert.rejects(() => writeLocalPublicAsset(tmpDir, "cars/bad.glb", truncated), /glTF 2\.0/);

    const valid = makeMinimalValidGlb();
    const res = await writeLocalPublicAsset(tmpDir, "cars/ok.glb", valid);
    assert.equal(res.key, "cars/ok.glb");
    assert.equal(res.size, valid.byteLength);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("KolmoDecalPool.stamp skips ineligible meshes without leaking DecalRingMesh", () => {
  const pool = new KolmoDecalPool(8);
  const vmGroup = new THREE.Group();
  vmGroup.name = "KhrBody_ViewModel";
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  vmGroup.add(mesh);

  const res = pool.stamp(mesh, new THREE.Vector3(0, 0, 0.5), new THREE.Vector3(0, 0, 1));
  assert.equal(res, null);
  assert.equal(mesh.userData.__kolmoDecalRing, undefined);
  assert.equal(mesh.children.length, 0);

  mesh.geometry.dispose();
  (mesh.material as THREE.Material).dispose();
  pool.dispose();
});

test("useKolmoMcpStore.spawnVaultAsset rejects duplicate instanceId and relative path traversal", () => {
  const world = createWorld(WorldSessionTrait);
  const store = useKolmoMcpStore.getState();
  store.clearSpawned();

  assert.throws(
    () => store.spawnVaultAsset({ key: "/assets/../secret.glb" }, world),
    /Invalid relative vault asset path/,
  );

  const first = store.spawnVaultAsset({ key: "cars/a.glb", instanceId: "dup_1" }, world);
  assert.equal(first.instanceId, "dup_1");
  assert.throws(
    () => store.spawnVaultAsset({ key: "cars/b.glb", instanceId: "dup_1" }, world),
    /Duplicate vault asset instanceId/,
  );
  store.clearSpawned();
});

test("KolmoRoomClient ignores stale/out-of-order room:applied revisions", () => {
  const client = new KolmoRoomClient({ roomId: "rev-guard", mode: "solo" });
  const handle = (client as unknown as {
    handleServerMessage: (msg: unknown) => void;
  }).handleServerMessage.bind(client);

  handle({
    type: "room:applied",
    revision: 5,
    actorId: "peer_1",
    command: { kind: "meta:set", key: "k", value: "new" },
  });
  assert.equal(client.getSnapshot().revision, 5);
  assert.equal(client.getSnapshot().meta.k, "new");

  handle({
    type: "room:applied",
    revision: 3,
    actorId: "peer_1",
    command: { kind: "meta:set", key: "k", value: "stale" },
  });
  assert.equal(client.getSnapshot().revision, 5);
  assert.equal(client.getSnapshot().meta.k, "new");
  client.close();
});

test("updateWheelOnBundle and popWheelFromBundle dispose replaced/popped wheel geometries", () => {
  const base = compileKolmogorovCarBundle(0xbfa4d5ac);
  const withWheel = attachWheelToBundle(base, [0.85, 0.35, 1.2], [1, 0, 0]);
  const addedWheel = withWheel.wheels.find((w) => w.nodeName.startsWith("wheel_zap_"))!;
  assert.ok(addedWheel);

  let disposedCount = 0;
  addedWheel.object.traverse((obj) => {
    const m = obj as THREE.Mesh;
    if (m.isMesh && m.geometry) {
      const origDispose = m.geometry.dispose.bind(m.geometry);
      m.geometry.dispose = () => {
        disposedCount += 1;
        origDispose();
      };
    }
  });

  const resized = updateWheelOnBundle(withWheel, addedWheel.nodeName, { radius: 0.48 }, { mirrorX: false });
  assert.ok(disposedCount > 0, "updateWheelOnBundle should dispose old wheel geometry");

  const resizedWheel = resized.wheels.find((w) => w.nodeName === addedWheel.nodeName)!;
  let popDisposed = 0;
  resizedWheel.object.traverse((obj) => {
    const m = obj as THREE.Mesh;
    if (m.isMesh && m.geometry) {
      const origDispose = m.geometry.dispose.bind(m.geometry);
      m.geometry.dispose = () => {
        popDisposed += 1;
        origDispose();
      };
    }
  });

  popWheelFromBundle(resized, resizedWheel.nodeName, { mirrorX: false });
  assert.ok(popDisposed > 0, "popWheelFromBundle should dispose popped wheel geometry");
});
