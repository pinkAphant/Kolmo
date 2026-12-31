import { parseGlbJson } from "@khr3/core/glb";
import { disposeKhrBundle } from "@khr3/core/bundle";
import { admitGameAsset, type GateBakeConfig } from "../src/gate.ts";

export async function gateUpload(bytes: ArrayBuffer | Uint8Array, target?: GateBakeConfig) {
    const gltf = parseGlbJson(bytes instanceof Uint8Array ? bytes.slice().buffer : bytes);
    const sources = [...(gltf.buffers ?? []), ...(gltf.images ?? [])];
    if (sources.some(source => source.uri && !source.uri.startsWith("data:")))
        throw Error("Embed all buffers and images in the GLB");
    const result = await admitGameAsset(bytes, target);
    try {
        const { kind, glb, sizeM, scaleApplied, bundle } = result;
        if (!sizeM.every(n => Number.isFinite(n) && n >= 0) || !Math.max(...sizeM))
            throw Error("No measurable geometry");
        const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",glb)),
            b=>b.toString(16).padStart(2,"0")).join("");
        return { glb, report: { kind, sizeM, scaleApplied, digest, bodies:bundle.bodies.length,
            wheels:bundle.wheels.length, joints:bundle.bodies.filter(b=>b.joint).length,
            sockets:Object.keys(bundle.socketPoses) } };
    } finally {
        disposeKhrBundle(result.bundle);
    }
}
