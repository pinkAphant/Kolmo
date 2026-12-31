import type { CurveData } from "@pinkaphant/ecctrl/curves";
import type { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { z } from "zod";
import { computeAssemblyMassAndCom } from "@khr3/cad/mechanics";
import { type EcctrlPropellerTag, type EcctrlWheelTag, type KolmoAssetBundle, type KolmoSocketPose } from "./bundle.ts";
import { collectCanonicalSockets } from "./export.ts";
import { type KhrExportNodeSpec } from "@khr3/core";
import { exportKhrGlb } from "@khr3/core";
import { type KhrAssetBundle, type LoadKhrGlbOptions } from "@khr3/core/bundle";

const vec3 = z.tuple([z.number(), z.number(), z.number()]);
const quat = z.tuple([z.number(), z.number(), z.number(), z.number()]);

/** Serializable wheel tuning stored on the wheel node as `extras.ecctrl`. */
export const wheelExtras = z.object({
    radius: z.number().positive(),
    width: z.number().positive(),
    steer: z.boolean().default(false),
    drive: z.boolean().default(false),
    brake: z.boolean().default(true),
    travel: z.number().positive(),
    staticSag:z.number().positive().optional(),
    position: vec3.optional(),
    quaternion: quat.optional(),
    groundDetection: z.enum(["shapeCast", "rayCast"]).optional(),
    maxSteeringAngle: z.number().optional(),
    springK: z.number().optional(),
    dampingC: z.number().optional(),
    driveTorqueWeight: z.number().optional(),
    lowVelThreshold: z.number().optional(),
    tireGripFactor: z.number().optional(),
    rollingResistanceCoef: z.number().optional(),
    steerInvert: z.boolean().optional(),
    driveInvert: z.boolean().optional(),
    maxBrakeTorque: z.number().optional(),
    wheelDensity: z.number().optional(),
    lngFrictionEllipseScale: z.number().optional(),
    latFrictionEllipseScale: z.number().optional(),
    relaxLngRate: z.number().optional(),
    relaxLatRate: z.number().optional(),
    minLngRelaxCoeff: z.number().optional(),
    minLatRelaxCoeff: z.number().optional(),
    lngSlipRatioCurveData: z.custom<CurveData>().optional(),
    latSlipRatioCurveData: z.custom<CurveData>().optional(),
    followPlatform: z.boolean().optional(),
    massRatioFallOffCurveData: z.custom<CurveData>().optional(),
    applyCounterMass: z.boolean().optional(),
    applyCounterFriction: z.boolean().optional(),
    wheelModelLerpPosRate: z.number().optional(),
    wheelModelReversRotation: z.boolean().optional(),
});

/** Accept the public ShapeCastWheel props as well as Kolmo's serialized shorthand.
 * rayShapeH is a half-height. Preserve explicit false and zero values. */
export function readWheelExtras(raw: Record<string, unknown>) {
    return wheelExtras.safeParse({
        ...raw, radius: raw.radius ?? raw.rayShapeR, travel: raw.travel ?? raw.rayLength,
        width: raw.width ?? (typeof raw.rayShapeH === "number" ? 2 * raw.rayShapeH : undefined),
        drive: raw.drive ?? raw.driveWheel, steer: raw.steer ?? raw.steerWheel, brake: raw.brake ?? raw.brakeWheel,
        wheelDensity: raw.wheelDensity ?? raw.wheelModelDensity,
    });
}

const propellerExtras = z.object({
    maxThrust: z.number().positive(),
    maxGimbalAngle: z.number().optional(),
    torqueRatio: z.number().optional(),
    invertThrust: z.boolean().optional(),
    invertTorque: z.boolean().optional(),
    spinVisual: z.boolean().optional(),
    boostMultiplier: z.number().optional(),
    idleSpin: z.number().optional(),
});

export interface VehicleWheelExport {
    radius: number;
    width: number;
    steering?: boolean;
    propulsion?: boolean;
    currentSteeringRatio?: number;
    maxSteeringAngle?: number;
    suspensionStiffness?: number;
    suspensionDampingCompression?: number;
    suspensionDampingRebound?: number;
    suspensionTravel?: number;
    maxForce?: number;
}

export interface VehicleThrusterExport {
    maxForce: number;
    maxGimbalAngle?: number;
}

/** Authoring node passed to `exportVehicleGlb`. Wheel and thruster fields land in `extras.ecctrl`. */
export type VehicleExportNode = KhrExportNodeSpec & {
    wheel?: VehicleWheelExport;
    thruster?: VehicleThrusterExport;
};

export function assetMetadataOptions(): LoadKhrGlbOptions {
    return {};
}

/** KHR physics and `extras.ecctrl` are the asset contract. No OMI loader plugin. */
export function registerVehicleExtensions(loader: GLTFLoader): void {
    void loader;
}

function asRecord(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
}

function ecctrlOf(object: { userData: Record<string, unknown> }): Record<string, unknown> | null {
    return asRecord(object.userData.ecctrl);
}

/**
 * Reads a parsed KHR bundle plus root and node `extras.ecctrl` into a `KolmoAssetBundle`.
 * Wheel and propeller tables are taken from `userData.ecctrl` on the scene graph.
 */
export function readKolmoBundle(asset: KhrAssetBundle): KolmoAssetBundle {
    const wheels: EcctrlWheelTag[] = [];
    const propellers: EcctrlPropellerTag[] = [];
    const bodyNodes = new Set(asset.bodies.map((b) => b.object));
    const discovered = collectCanonicalSockets(asset.scene, null, bodyNodes);
    const sockets: Record<string, [number, number, number]> = { ...discovered.sockets };
    const socketPoses: Record<string, KolmoSocketPose> = { ...discovered.socketPoses };
    asset.scene.traverse((object) => {
        const ecctrl = ecctrlOf(object);
        if (!ecctrl || !object.name) return;
        const wheel = readWheelExtras(ecctrl);
        if (wheel.success && object !== asset.scene) {
            wheels.push({
                ...wheel.data,
                nodeName: object.name,
                object,
                position: wheel.data.position ?? [object.position.x, object.position.y, object.position.z],
            });
            return;
        }
        const propeller = propellerExtras.safeParse(ecctrl);
        if (propeller.success && object !== asset.scene) {
            propellers.push({
                nodeName: object.name,
                object,
                position: [object.position.x, object.position.y, object.position.z],
                maxThrust: propeller.data.maxThrust,
                maxGimbalAngle: propeller.data.maxGimbalAngle,
                torqueRatio: propeller.data.torqueRatio,
                invertThrust: propeller.data.invertThrust,
                invertTorque: propeller.data.invertTorque,
                spinVisual: propeller.data.spinVisual,
                boostMultiplier: propeller.data.boostMultiplier,
                idleSpin: propeller.data.idleSpin,
            });
        }
    });
    const root = ecctrlOf(asset.scene) ?? {};
    const rootSockets = asRecord(root.sockets);
    if (rootSockets) {
        for (const [name, value] of Object.entries(rootSockets)) {
            const parsed = vec3.safeParse(value);
            if (parsed.success) sockets[name] = parsed.data;
        }
    }
    const rootPoses = asRecord(root.socketPoses);
    if (rootPoses) {
        for (const [name, value] of Object.entries(rootPoses)) {
            const rec = asRecord(value);
            const position = vec3.safeParse(rec?.position);
            const quaternion = quat.safeParse(rec?.quaternion);
            if (position.success && quaternion.success) {
                socketPoses[name] = {
                    name,
                    position: position.data,
                    quaternion: quaternion.data,
                    parentPartName: typeof rec?.parentPartName === "string" ? rec.parentPartName : null,
                };
            }
        }
    }
    const bodies = asset.bodies.map(body => {
        const {cadDensityKgM3, role, breakaway} = body.object.userData;
        const density = z.number().positive().safeParse(cadDensityKgM3);
        const panel = z.object({breakImpulseNs:z.number().positive(), latchImpulseNs:z.number().positive().optional()}).safeParse(breakaway);
        return {...body, ...(typeof role === "string" && {role}), ...(panel.success && {breakaway:panel.data}),
            colliders: density.success ? body.colliders.map(c => ({ density: density.data, ...c })) : body.colliders};
    });
    const mass = computeAssemblyMassAndCom(bodies, wheels);
    return {
        ...asset,
        bodies, wheels,
        propellers,
        sockets,
        socketPoses,
        totalDynamicMass: mass.totalDynamicMass,
        centerOfMass: mass.centerOfMass,
        tune: asRecord(root.tune ?? root.carConfig) as KolmoAssetBundle["tune"],
        droneTune: asRecord(root.droneTune ?? root.droneConfig) as KolmoAssetBundle["droneTune"],
        heliTune: asRecord(root.heliTune ?? root.heliConfig) as KolmoAssetBundle["heliTune"],
        flightTune: asRecord(root.flightTune) as KolmoAssetBundle["flightTune"],
    };
}

export function withControllerExtras(spec: VehicleExportNode): KhrExportNodeSpec {
    const { wheel, thruster, extras, ...rest } = spec;
    const ecctrl: Record<string, unknown> = { ...asRecord(extras?.ecctrl) };
    if (wheel) {
        Object.assign(ecctrl, {
            radius: wheel.radius,
            width: wheel.width,
            steer: Boolean(wheel.steering),
            drive: Boolean(wheel.propulsion),
            brake: typeof ecctrl.brake === "boolean" ? ecctrl.brake : (wheel.maxForce === undefined || wheel.maxForce > 0),
            travel: wheel.suspensionTravel ?? 0.12,
            ...(wheel.maxSteeringAngle !== undefined ? { maxSteeringAngle: wheel.maxSteeringAngle } : {}),
            ...(wheel.suspensionStiffness !== undefined ? { springK: wheel.suspensionStiffness } : {}),
            ...(wheel.suspensionDampingCompression !== undefined ? { dampingC: wheel.suspensionDampingCompression } : {}),
            ...(wheel.currentSteeringRatio !== undefined && wheel.currentSteeringRatio < 0 ? { steerInvert: true } : {}),
            ...(wheel.maxForce !== undefined ? { maxBrakeTorque: wheel.maxForce * wheel.radius } : {}),
        });
    }
    if (thruster) {
        ecctrl.maxThrust = thruster.maxForce;
        if (thruster.maxGimbalAngle !== undefined) ecctrl.maxGimbalAngle = thruster.maxGimbalAngle;
    }
    const nextExtras = { ...extras };
    if (Object.keys(ecctrl).length > 0) nextExtras.ecctrl = { ...asRecord(nextExtras.ecctrl), ...ecctrl };
    return { ...rest, ...(Object.keys(nextExtras).length > 0 ? { extras: nextExtras } : {}) };
}

/** Writes KHR physics plus `extras.ecctrl`. Wheel and thruster fields are not a second physics extension. */
export function exportVehicleGlb(
    root: Parameters<typeof exportKhrGlb>[0],
    specs: readonly VehicleExportNode[],
    sceneExtras?: Record<string, unknown>,
): Promise<ArrayBuffer> {
    return exportKhrGlb(root, specs.map(withControllerExtras), controllerSceneExtras(sceneExtras));
}

export function controllerSceneExtras(sceneExtras?: Record<string, unknown>) {
    const extras = sceneExtras ? { ...sceneExtras } : undefined;
    if (extras && (extras.tune || extras.droneTune || extras.heliTune || extras.flightTune || extras.ikSockets || extras.ikSocketPoses)) {
        extras.ecctrl = {
            ...asRecord(extras.ecctrl),
            ...(extras.tune ? { tune: extras.tune } : {}),
            ...(extras.droneTune ? { droneTune: extras.droneTune } : {}),
            ...(extras.heliTune ? { heliTune: extras.heliTune } : {}),
            ...(extras.flightTune ? { flightTune: extras.flightTune } : {}),
            ...(extras.ikSockets ? { sockets: extras.ikSockets } : {}),
            ...(extras.ikSocketPoses ? { socketPoses: extras.ikSocketPoses } : {}),
        };
    }
    return extras;
}
