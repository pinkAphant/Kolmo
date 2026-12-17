import assert from "node:assert/strict";
import test from "node:test";
import { handleKolmoSiteRequest } from "../site/worker.ts";
import { housePlan, starter } from "./houseCatalog.ts";
import { syncModels } from "./house-r2.mjs";

test("House R2 sync verifies the Worker response and skips existing models", async () => {
  const { remote } = housePlan();
  assert.ok(starter.size > 0 && Object.keys(remote).length > starter.size);
  for (const name of starter) assert.equal(remote[name], undefined);
  const sample = Object.fromEntries(Object.entries(remote).slice(0, 3));
  const bucket = new Map();
  const env = {
    KOLMO_UPLOAD_TOKEN: "local-test",
    KOLMO_ASSETS: {
      put: async (key, bytes) => bucket.set(key, bytes),
      get: async key => {
        const bytes = bucket.get(key);
        return bytes && { key, size: bytes.length, body: new Response(bytes).body };
      },
    },
  };
  const request = (url, init) => handleKolmoSiteRequest(new Request(url, init), env);
  await assert.rejects(syncModels(sample, { request }), /404/);
  const options = { upload: true, request, token: env.KOLMO_UPLOAD_TOKEN };
  assert.equal(await syncModels(sample, options), 3);
  assert.equal(await syncModels(sample, options), 0);
  assert.equal(await syncModels(sample, { request }), 0);
  bucket.set(bucket.keys().next().value, new Uint8Array(16));
  await assert.rejects(syncModels(sample, options), /Digest mismatch/);
});
