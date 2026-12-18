import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { digest, houseOrigin, housePlan, modelFile, receipt, starter } from "./houseCatalog.ts";

// Use the existing Worker. A file's SHA-256 is part of its key, so changing
// a model does not overwrite the copy used by an earlier deployment.
export async function syncModels(remote, { upload = false, request = fetch, token } = {}) {
  const models = Object.entries(remote);
  let index = 0, uploaded = 0, failed = false;
  async function worker() {
    while (!failed && index < models.length) {
      const [name, hash] = models[index++];
      const url = houseOrigin + "/api/assets/house/" + hash + "/" + encodeURIComponent(name);
      const read = () => request(url, { redirect: "error", cache: "no-store" });
      let response = await read();
      if (failed) return;
      if (response.status === 404 && upload) {
        const bytes = readFileSync(modelFile(name));
        if (digest(bytes) !== hash) throw Error(name + " changed during sync");
        const result = await request(url, {
          method: "PUT", redirect: "error", body: bytes,
          headers: {
            "Content-Type": "model/gltf-binary",
            ...(token && { Authorization: "Bearer " + token }),
          },
        });
        if (!result.ok) throw Error("Upload failed for " + name + " (" + result.status + ")");
        uploaded++;
        response = await read();
      }
      if (!response.ok) throw Error("Read failed for " + name + " (" + response.status + ")");
      if (digest(new Uint8Array(await response.arrayBuffer())) !== hash) throw Error("Digest mismatch for " + name);
    }
  }
  await Promise.all(Array.from({ length: 6 }, () => worker().catch(error => {
    failed = true;
    throw error;
  })));
  return uploaded;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = process.argv[2] ?? "--plan";
  if (!["--plan", "--verify", "--upload"].includes(mode)) throw Error("Use --plan, --verify or --upload");
  const { remote, localBytes, remoteBytes } = housePlan();
  console.log(starter.size, "starter models,", localBytes, "bytes");
  console.log(Object.keys(remote).length, "R2 models,", remoteBytes, "bytes at", houseOrigin);
  if (mode !== "--plan") {
    const uploaded = await syncModels(remote, { upload: mode === "--upload", token: process.env.KOLMO_UPLOAD_TOKEN });
    mkdirSync(dirname(receipt), { recursive: true });
    const temp = receipt + "." + process.pid;
    writeFileSync(temp, JSON.stringify({ origin: houseOrigin, remote }));
    renameSync(temp, receipt);
    console.log("Uploaded", uploaded, "models. All remote files verified. Production builds now use R2.");
  }
}
