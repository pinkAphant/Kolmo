import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import * as THREE from "three";
import packageJson from "../package.json" with { type: "json" };
import { disposeKhrBundle, ensureHeadlessFileReader, exportKhrGlb } from "@khr3/core";
import { ASSET_DOCUMENT_SCHEMA_ID, ASSET_MANIFEST_SCHEMA_ID, type AssetDocument, type AssetManifest } from "../src/authoring/index.ts";
import { loadAssetDocumentGlbBundle, loadVaultManifestGlbBundle } from "../src/vault/index.ts";
import { compareSemanticVersions } from "../src/vault/manifest.ts";

ensureHeadlessFileReader();
const exportRoot = new THREE.Scene();
const cubeGeometry = new THREE.BoxGeometry(1, 1, 1);
const cubeMaterial = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
const cube = new THREE.Mesh(cubeGeometry, cubeMaterial);
cube.name = "Cube";
exportRoot.add(cube);
const glbBytes = await exportKhrGlb(exportRoot, []);
cubeGeometry.dispose();
cubeMaterial.dispose();

const glbDigest = `sha256:${createHash("sha256").update(new Uint8Array(glbBytes)).digest("hex")}`;
const baseUrl = "https://vault.example";
const manifestKey = "manifests/cube.json";
const manifestUrl = `${baseUrl}/assets/${manifestKey}`;
const artifactUrl = `${baseUrl}/assets/props/cube.glb`;

const currentVersion = packageJson.version;
const currentVersionPattern = currentVersion.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function validManifest(): AssetManifest {
    return {
        schema: ASSET_MANIFEST_SCHEMA_ID,
        schemaVersion: 1,
        id: "prop.test-cube",
        revision: 1,
        kind: "prop",
        capabilities: [],
        maker: { id: "kolmo.tests", version: "1.0.0" },
        compiler: { id: "kolmo.test-compiler", version: "1.0.0" },
        engine: { name: "@pinkaphant/kolmo", minVersion: "0.25.0", maxVersion: packageJson.version },
        source: { recipe: { primitive: "cube", sizeM: 1 }, blobs: [] },
        artifacts: {
            glb: {
                uri: "../props/cube.glb",
                digest: glbDigest,
                byteLength: glbBytes.byteLength,
                mediaType: "model/gltf-binary",
            },
        },
        validation: { status: "passed", issues: [] },
    };
}

function stubFetch(
    manifest: unknown = validManifest(),
    artifact: ArrayBuffer = glbBytes,
    artifactHeaders?: HeadersInit,
) {
    const requested: string[] = [];
    const fetchFn: typeof globalThis.fetch = async (input) => {
        const url = String(input);
        requested.push(url);
        if (url.endsWith(".json")) {
            return new Response(JSON.stringify(manifest), {
                status: 200,
                headers: { "Content-Type": "application/json" },
            });
        }
        if (url.endsWith(".glb")) {
            return new Response(Buffer.from(artifact), { status: 200, headers: artifactHeaders });
        }
        return new Response("Not Found", { status: 404 });
    };
    return { fetchFn, requested };
}

test("strict manifest loading resolves relative GLB URLs and verifies exact bytes", async () => {
    const { fetchFn, requested } = stubFetch(validManifest(), glbBytes, {
        "Content-Type": "application/octet-stream; charset=binary",
    });
    const loaded = await loadVaultManifestGlbBundle(manifestKey, { baseUrl, fetch: fetchFn });
    try {
        assert.equal(loaded.key, manifestKey);
        assert.equal(loaded.url, manifestUrl);
        assert.equal(loaded.artifactUrl, artifactUrl);
        assert.equal(loaded.manifest.id, "prop.test-cube");
        assert.ok(loaded.bundle.scene.getObjectByName("Cube"));
        assert.equal(loaded.bundle.wheels.length, 0);
        assert.deepEqual(requested, [manifestUrl, artifactUrl]);
    } finally {
        disposeKhrBundle(loaded.bundle, { disposeTemplate: true });
    }
});

test("malformed manifests fail strict schema parsing before any GLB request", async () => {
    const malformed = { ...validManifest(), kind: "car", unexpected: true };
    const { fetchFn, requested } = stubFetch(malformed);
    await assert.rejects(
        () => loadVaultManifestGlbBundle(manifestKey, { baseUrl, fetch: fetchFn }),
        /Invalid asset manifest.*kind.*unexpected/s,
    );
    assert.deepEqual(requested, [manifestUrl]);
});

test("failed asset validation is rejected before compatibility checks or GLB loading", async () => {
    const manifest = validManifest();
    manifest.validation = {
        status: "failed",
        issues: [{ severity: "error", code: "BAD_COLLIDER", message: "Collider is inverted" }],
    };
    manifest.engine.minVersion = "99.0.0";
    delete manifest.engine.maxVersion;
    const { fetchFn, requested } = stubFetch(manifest);
    await assert.rejects(
        () => loadVaultManifestGlbBundle(manifestKey, { baseUrl, fetch: fetchFn }),
        /failed validation.*BAD_COLLIDER: Collider is inverted/,
    );
    assert.deepEqual(requested, [manifestUrl]);
});

test("GLB byte length and SHA-256 digest mismatches identify the exact artifact", async () => {
    const wrongLength = validManifest();
    wrongLength.artifacts.glb.byteLength += 1;
    const lengthStub = stubFetch(wrongLength);
    await assert.rejects(
        () => loadVaultManifestGlbBundle(manifestKey, { baseUrl, fetch: lengthStub.fetchFn }),
        new RegExp(`GLB byte length mismatch at ${artifactUrl}.*declares ${glbBytes.byteLength + 1}.*received ${glbBytes.byteLength}`),
    );

    const wrongDigest = validManifest();
    wrongDigest.artifacts.glb.digest = `sha256:${"b".repeat(64)}`;
    const digestStub = stubFetch(wrongDigest);
    await assert.rejects(
        () => loadVaultManifestGlbBundle(manifestKey, { baseUrl, fetch: digestStub.fetchFn }),
        new RegExp(`GLB SHA-256 digest mismatch at ${artifactUrl}.*received sha256:${glbDigest.slice(7)}`),
    );
});

test("engine min/max compatibility uses the actual Kolmo version and semver prerelease ordering", async () => {
    assert.equal(compareSemanticVersions("0.25.8", "0.25.8-beta.18"), 1);
    assert.equal(compareSemanticVersions("2.0.4-beta.18", "2.0.4-beta.2"), 1);
    assert.equal(compareSemanticVersions("2.0.4-beta.18", "2.0.4"), -1);
    assert.equal(compareSemanticVersions("2.0.4+build.2", "2.0.4+build.1"), 0);
    assert.equal(compareSemanticVersions("2.0.4-alpha.9", "2.0.4-alpha.10"), -1);

    const newerMinimum = validManifest();
    newerMinimum.engine.minVersion = "2.0.4-beta.18";
    newerMinimum.engine.maxVersion = undefined;
    const minimumStub = stubFetch(newerMinimum);
    await assert.rejects(
        () => loadVaultManifestGlbBundle(manifestKey, { baseUrl, fetch: minimumStub.fetchFn }),
        new RegExp(`requires @pinkaphant/kolmo >= 2\\.0\\.4-beta\\.18; actual version is ${currentVersionPattern}`),
    );

    const prereleaseMaximum = validManifest();
    prereleaseMaximum.engine.maxVersion = "0.25.8-beta.18";
    const maximumStub = stubFetch(prereleaseMaximum);
    await assert.rejects(
        () => loadVaultManifestGlbBundle(manifestKey, { baseUrl, fetch: maximumStub.fetchFn }),
        new RegExp(`requires @pinkaphant/kolmo <= 0\\.25\\.8-beta\\.18; actual version is ${currentVersionPattern}`),
    );
});

test("unsafe manifest and artifact schemes and URL user-info are rejected", async () => {
    let called = false;
    const fetchFn: typeof globalThis.fetch = async () => {
        called = true;
        return new Response(null, { status: 500 });
    };
    await assert.rejects(
        () => loadVaultManifestGlbBundle("javascript:alert(1)", { fetch: fetchFn }),
        /Invalid manifest URL scheme.*javascript/,
    );
    assert.equal(called, false);

    for (const [uri, expected] of [
        ["data:model/gltf-binary;base64,AAAA", /only HTTP\(S\) URLs are allowed, received data:/],
        ["https://user:secret@cdn.example/cube.glb", /URL user-info is not allowed/],
    ] as const) {
        const manifest = validManifest();
        manifest.artifacts.glb.uri = uri;
        const stub = stubFetch(manifest);
        await assert.rejects(
            () => loadVaultManifestGlbBundle(manifestKey, { baseUrl, fetch: stub.fetchFn }),
            expected,
        );
        assert.deepEqual(stub.requested, [manifestUrl]);
    }
});

test("manifest and GLB HTTP errors remain actionable and never trigger fallback", async () => {
    const manifestNotFound: typeof globalThis.fetch = async () => new Response("Not Found", { status: 404 });
    await assert.rejects(
        () => loadVaultManifestGlbBundle(manifestKey, { baseUrl, fetch: manifestNotFound }),
        new RegExp(`HTTP 404 fetching asset manifest ${manifestUrl}`),
    );

    const artifactNotFound: typeof globalThis.fetch = async (input) => {
        const url = String(input);
        return url.endsWith(".json")
            ? new Response(JSON.stringify(validManifest()), { status: 200 })
            : new Response("Missing GLB", { status: 503 });
    };
    await assert.rejects(
        () => loadVaultManifestGlbBundle(manifestKey, { baseUrl, fetch: artifactNotFound }),
        new RegExp(`HTTP 503 fetching GLB artifact ${artifactUrl}`),
    );
});

test("caller fetch receives an abort signal when the manifest request times out", async () => {
    let signalAborted = false;
    const stallingFetch: typeof globalThis.fetch = (_input, init) =>
        new Promise((_resolve, reject) => {
            init?.signal?.addEventListener(
                "abort",
                () => {
                    signalAborted = true;
                    reject(init.signal?.reason ?? new Error("Aborted"));
                },
                { once: true },
            );
        });
    await assert.rejects(
        () => loadVaultManifestGlbBundle(manifestKey, { baseUrl, fetch: stallingFetch, timeoutMs: 25 }),
        /Timeout after 25ms fetching asset manifest/,
    );
    assert.equal(signalAborted, true);
});

test("a provided non-binary GLB Content-Type is rejected", async () => {
    const { fetchFn } = stubFetch(validManifest(), glbBytes, { "Content-Type": "text/plain" });
    await assert.rejects(
        () => loadVaultManifestGlbBundle(manifestKey, { baseUrl, fetch: fetchFn }),
        /Unexpected GLB media type "text\/plain"/,
    );
});

test("vehicle-looking vault paths do not infer vehicle semantics or auto-rig a prop", async () => {
    const directManifestUrl = `${baseUrl}/assets/cars/manifests/cube.json`;
    const { fetchFn, requested } = stubFetch();
    const loaded = await loadVaultManifestGlbBundle(directManifestUrl, { fetch: fetchFn });
    try {
        assert.equal(loaded.manifest.kind, "prop");
        assert.deepEqual(loaded.manifest.capabilities, []);
        assert.equal(loaded.bundle.wheels.length, 0);
        assert.equal(loaded.bundle.propellers.length, 0);
        assert.ok(loaded.bundle.scene.getObjectByName("Cube"));
        assert.equal(loaded.key, directManifestUrl);
        assert.equal(loaded.url, directManifestUrl);
        assert.deepEqual(requested, [directManifestUrl, `${baseUrl}/assets/cars/props/cube.glb`]);
    } finally {
        disposeKhrBundle(loaded.bundle, { disposeTemplate: true });
    }
});


test("serialized asset documents resolve and respawn in a fresh runtime without a manifest request", async () => {
    const manifest = validManifest();
    manifest.artifacts.glb.uri = artifactUrl;
    const serialized = JSON.stringify({
        schema: ASSET_DOCUMENT_SCHEMA_ID,
        schemaVersion: 1,
        manifest,
    });
    const restored = JSON.parse(serialized) as AssetDocument;
    const { fetchFn, requested } = stubFetch();
    const loaded = await loadAssetDocumentGlbBundle(restored, { fetch: fetchFn });
    try {
        assert.equal(loaded.artifactUrl, artifactUrl);
        assert.equal(loaded.manifest.id, "prop.test-cube");
        assert.ok(loaded.bundle.scene.getObjectByName("Cube"));
        assert.deepEqual(requested, [artifactUrl]);
    } finally {
        disposeKhrBundle(loaded.bundle, { disposeTemplate: true });
    }
});

test("serialized relative GLB URIs require an explicit original manifest URL", async () => {
    const document: AssetDocument = {
        schema: ASSET_DOCUMENT_SCHEMA_ID,
        schemaVersion: 1,
        manifest: validManifest(),
    };
    let called = false;
    const fetchFn: typeof globalThis.fetch = async () => {
        called = true;
        return new Response(null, { status: 500 });
    };
    await assert.rejects(() => loadAssetDocumentGlbBundle(document, { fetch: fetchFn }), /relative GLB URI.*manifestUrl/);
    assert.equal(called, false);

    const stub = stubFetch();
    const loaded = await loadAssetDocumentGlbBundle(document, { manifestUrl, fetch: stub.fetchFn });
    try {
        assert.equal(loaded.artifactUrl, artifactUrl);
        assert.deepEqual(stub.requested, [artifactUrl]);
    } finally {
        disposeKhrBundle(loaded.bundle, { disposeTemplate: true });
    }
});
