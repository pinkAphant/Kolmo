import { parseGlbJson } from "@khr3/core/glb";
import { disposeKhrBundle } from "@khr3/core/bundle";
import { z } from "zod";
import { admitGameAsset, hasAuthoredPhysics, type GateBakeConfig } from "../src/gate.ts";

export const gateTarget = z.strictObject({
    kind: z.enum(["character", "vehicle", "building", "prop", "junk", "handheld"]),
    targetMeters: z.number().min(0.02).max(2000),
    massKg: z.number().positive().optional(),
    sizeAxis: z.enum(["x", "y", "z", "span"]),
    rotDeg: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]),
});

export async function gateUpload(bytes: ArrayBuffer | Uint8Array, target?: GateBakeConfig) {
    const gltf = parseGlbJson(bytes instanceof Uint8Array ? bytes.slice().buffer : bytes);
    const sources = [...(gltf.buffers ?? []), ...(gltf.images ?? [])];
    if (sources.some(source => source.uri && !source.uri.startsWith("data:")))
        throw Error("Embed all buffers and images in the GLB");
    const authored = hasAuthoredPhysics(bytes instanceof Uint8Array ? bytes.slice().buffer : bytes);
    if (!authored && !target) throw Error("Choose the asset type, orientation and size in Gate first");
    const result = await admitGameAsset(bytes, authored ? undefined : gateTarget.parse(target));
    try {
        const { kind, glb, sizeM, scaleApplied, bundle } = result;
        if (!sizeM.every(n => Number.isFinite(n) && n >= 0) || !Math.max(...sizeM))
            throw Error("No measurable geometry");
        const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",glb)),
            b=>b.toString(16).padStart(2,"0")).join("");
        return { glb, report: { kind, sizeM, scaleApplied, digest, bodies:bundle.bodies.length,
            wheels:bundle.wheels.length, joints:bundle.joints?.length ?? bundle.bodies.filter(b=>b.joint).length,
            sockets:Object.keys(bundle.socketPoses) } };
    } finally {
        disposeKhrBundle(result.bundle);
    }
}
