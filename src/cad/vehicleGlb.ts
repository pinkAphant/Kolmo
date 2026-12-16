import type * as THREE from "three";
import {
    attachStandardGltfDecoders, computeRelativePose, exportKhrGlb, KhrValidationError, readFiniteVec3,
    type KhrAssetBundle, type KhrExportNodeSpec,
} from "@khr3/core";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { z } from "zod";
import { computeAssemblyMassAndCom, type KolmoAssetBundle, type KolmoBodySpec } from "./bundle.ts";
import { collectCanonicalSockets, patchGlbJsonChunk } from "./export.ts";

const WHEEL = "OMI_vehicle_wheel";
const THRUSTER = "OMI_vehicle_thruster";
const flag = z.union([z.boolean(), z.number()]);
const wheelSpec = z.object({
    radius: z.number().positive(),
    width: z.number().positive(),
    steering: flag.optional(),
    propulsion: flag.optional(),
    currentSteeringRatio: z.number().min(-1).max(1).optional(),
    suspensionTravel: z.number().positive().optional(),
    suspensionStiffness: z.number().positive().optional(),
    suspensionDampingCompression: z.number().nonnegative().optional(),
    suspensionDampingRebound: z.number().nonnegative().optional(),
    maxSteeringAngle: z.number().nonnegative().optional(),
    maxForce: z.number().nonnegative().optional(),
});
const thrusterSpec = z.object({
    maxForce: z.number().positive(),
    maxGimbalAngle: z.number().nonnegative().optional(),
});
const propellerExtras = z.object({
    torqueRatio: z.number(), invertThrust: z.boolean(), invertTorque: z.boolean(),
    spinVisual: z.boolean(), boostMultiplier: z.number(), idleSpin: z.number(),
}).partial();
const wheelExtras = z.object({
    rollingResistanceCoef: z.number(), tireGripFactor: z.number(), driveTorqueWeight: z.number(),
    wheelDensity: z.number(), latFrictionEllipseScale: z.number(), relaxLngRate: z.number(), relaxLatRate: z.number(),
}).partial();
const breakaway = z.object({
    breakImpulseNs: z.number().positive(),
    latchImpulseNs: z.number().positive().optional(),
});

export interface VehicleExportNode extends KhrExportNodeSpec {
    wheel?: z.infer<typeof wheelSpec>;
    thruster?: z.infer<typeof thrusterSpec>;
}

/** Core writes the KHR document and references. OMI also requires document-level tables. */
export async function exportVehicleGlb(
    root: THREE.Object3D, specs: readonly VehicleExportNode[], extras?: Record<string, unknown>,
): Promise<ArrayBuffer> {
    const wheels: z.infer<typeof wheelSpec>[] = [];
    const thrusters: z.infer<typeof thrusterSpec>[] = [];
    const nodes = specs.map(({ wheel, thruster, ...node }) => {
        if (!wheel && !thruster) return node;
        const extensions = { ...node.extensions };
        if (wheel) extensions[WHEEL] = { wheel: wheels.push(wheelSpec.parse(wheel)) - 1 };
        if (thruster) extensions[THRUSTER] = { thruster: thrusters.push(thrusterSpec.parse(thruster)) - 1 };
        return { ...node, extensions };
    });
    const bytes = await exportKhrGlb(root, nodes, extras);
    if (!wheels.length && !thrusters.length) return bytes;
    return patchGlbJsonChunk(bytes, gltf => {
        const extensions = gltf.extensions ??= {};
        if (wheels.length) extensions[WHEEL] = { wheels };
        if (thrusters.length) extensions[THRUSTER] = { thrusters };
    });
}

/** Keep the OMI tables through core's cached GLTF template and Three.js clone. */
export function registerVehicleExtensions(loader: GLTFLoader): void {
    loader.register(parser => ({
        name: "kolmo_vehicle",
        afterRoot({ scene, animations }) {
            scene.animations = animations;
            const ext = parser.json.extensions;
            if (ext?.[WHEEL]) scene.userData[WHEEL] = ext[WHEEL].wheels;
            if (ext?.[THRUSTER]) scene.userData[THRUSTER] = ext[THRUSTER].thrusters;
            return null;
        },
    }));
}

/** Retain the document's OMI tables and animation clips on the scene returned by KHR3. */
export function assetMetadataOptions() {
    const loader = new GLTFLoader();
    attachStandardGltfDecoders(loader);
    registerVehicleExtensions(loader);
    return { loader };
}

function lookup(table: unknown, index: unknown, label: string): unknown {
    if (!Array.isArray(table) || typeof index !== "number" || !Number.isInteger(index) || !Object.hasOwn(table, index)) {
        throw new KhrValidationError(`Invalid ${label} index ${String(index)}`);
    }
    return table[index];
}

export function readKolmoBundle(bundle: KhrAssetBundle): KolmoAssetBundle {
    const { scene, bodies } = bundle;
    // React Strict Mode can read the same cloned scene twice. Keep the source tables intact.
    const extras = scene.userData;
    const { sockets, socketPoses } = collectCanonicalSockets(scene, null, new Set(bodies.map(b => b.object)));
    for (const [name, pos] of Object.entries(extras.ikSockets ?? {})) {
        sockets[name] = readFiniteVec3(pos, `ikSockets.${name}`);
    }
    const wheels: KolmoAssetBundle["wheels"] = [];
    const propellers: KolmoAssetBundle["propellers"] = [];
    scene.traverse(object => {
        const data = object.userData;
        const wheel = data.gltfExtensions?.[WHEEL];
        const thruster = data.gltfExtensions?.[THRUSTER];
        if (wheel === undefined && thruster === undefined) return;
        const { localPosition: position, localQuaternion: quaternion } = computeRelativePose(scene, object);
        const rotor = { nodeName: object.name, object, position, quaternion };
        if (wheel !== undefined) {
            const spec = wheelSpec.parse(lookup(extras[WHEEL], wheel?.wheel, WHEEL));
            const { suspensionDampingCompression: compression, suspensionDampingRebound: rebound } = spec;
            wheels.push({
                ...rotor, ...wheelExtras.parse(data),
                radius: spec.radius, width: spec.width, travel: spec.suspensionTravel ?? 0.25,
                steer: Boolean(spec.steering ?? (spec.currentSteeringRatio || spec.maxSteeringAngle)),
                steerInvert: (spec.currentSteeringRatio ?? 0) < 0,
                drive: Boolean(spec.propulsion), brake: spec.maxForce !== 0,
                maxBrakeTorque: spec.maxForce === undefined ? undefined : spec.maxForce * spec.radius,
                maxSteeringAngle: spec.maxSteeringAngle, springK: spec.suspensionStiffness,
                dampingC: compression === undefined || rebound === undefined ? compression ?? rebound : (compression + rebound) / 2,
            });
        }
        if (thruster !== undefined) {
            const spec = thrusterSpec.parse(lookup(extras[THRUSTER], thruster?.thruster, THRUSTER));
            propellers.push({
                ...rotor, spinVisual: false, ...propellerExtras.parse(data),
                maxThrust: spec.maxForce, maxGimbalAngle: spec.maxGimbalAngle,
            });
        }
    });
    const parts = bodies.map((body): KolmoBodySpec => {
        const data = body.object.userData;
        const role = typeof data.role === "string" ? data.role : null;
        return {
            ...body, role,
            joint: body.joint && { ...body.joint, role },
            ...(data.breakaway !== undefined && { breakaway: breakaway.parse(data.breakaway) }),
        };
    });
    return {
        ...bundle, bodies: parts, sockets, socketPoses, wheels, propellers,
        ...computeAssemblyMassAndCom(parts),
        tune: extras.tune, droneTune: extras.droneTune, flightTune: extras.flightTune,
    };
}
