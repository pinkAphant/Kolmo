import { exportKhrBundle, type BundleExportOptions } from "@khr3/core/bundle";
import { controllerSceneExtras, withControllerExtras, wheelExtras, type VehicleExportNode } from "./vehicleGlb.ts";
import type { KolmoAssetBundle, KolmoBodySpec } from "./bundle.ts";

/** Add gameplay metadata to the KHR3 assembly. KHR3 owns physical nodes and GLB encoding. */
export function vehicleAssemblyOptions(
    bundle: KolmoAssetBundle,
    extraNodes: readonly VehicleExportNode[] = [],
    metadata: Record<string, unknown> = {},
): BundleExportOptions<KolmoBodySpec> {
    const exportNodes: VehicleExportNode[] = [...extraNodes];
    for (const w of bundle.wheels) {
        exportNodes.push({
            nodeName: w.nodeName,
            trigger: { shape: { type: "cylinder", height: w.width, radiusTop: w.radius, radiusBottom: w.radius } },
            extras: { ecctrl: { ...w.object.userData.ecctrl, ...wheelExtras.parse(w), id: w.nodeName, driveWheel: w.drive, brakeWheel: w.brake } },
            wheel: {
                radius: w.radius,
                width: w.width,
                steering: w.steer,
                propulsion: w.drive,
                ...(w.steer && w.steerInvert ? { currentSteeringRatio: -1 } : {}),
                maxSteeringAngle: w.maxSteeringAngle,
                suspensionStiffness: w.springK,
                suspensionDampingCompression: w.dampingC,
                suspensionDampingRebound: w.dampingC,
                suspensionTravel: w.travel,
                maxForce: !w.brake ? 0 : w.maxBrakeTorque === undefined ? undefined : w.maxBrakeTorque / w.radius,
            },
        });
    }

    for (const p of bundle.propellers) {
        const thrusterExtras: Record<string, unknown> = {
            id: p.nodeName,
            ...(p.torqueRatio !== undefined ? { torqueRatio: p.torqueRatio } : {}),
            ...(p.invertThrust !== undefined ? { invertThrust: p.invertThrust } : {}),
            ...(p.invertTorque !== undefined ? { invertTorque: p.invertTorque } : {}),
            ...(p.spinVisual !== undefined ? { spinVisual: p.spinVisual } : {}),
            ...(p.boostMultiplier !== undefined ? { boostMultiplier: p.boostMultiplier } : {}),
            ...(p.idleSpin !== undefined ? { idleSpin: p.idleSpin } : {}),
        };
        exportNodes.push({
            nodeName: p.nodeName,
            thruster: { maxForce: p.maxThrust, ...(p.maxGimbalAngle !== undefined ? { maxGimbalAngle: p.maxGimbalAngle } : {}) },
            extras: { ecctrl: thrusterExtras },
        });
    }


    const seen = new Set([...bundle.bodies.map(b => b.nodeName), ...exportNodes.map(n => n.nodeName)]);
    for (const [key, pose] of Object.entries(bundle.socketPoses)) {
        const node = bundle.scene.getObjectByName(pose.name) ?? bundle.scene.getObjectByName(key);
        if (!node || !node.name || seen.has(node.name)) continue;
        seen.add(node.name);
        exportNodes.push({node, extras: { socketId: pose.name }});
    }

    const sceneExtras: Record<string, unknown> = {
        ...metadata,
        ...(bundle.scene.userData.ecctrl ? {ecctrl: bundle.scene.userData.ecctrl} : {}),
        ...(bundle.scene.userData.kolmoWorkshop ? {kolmoWorkshop: bundle.scene.userData.kolmoWorkshop} : {}),
        ...(bundle.tune ? { tune: bundle.tune } : {}),
        ...(bundle.scene.userData.kolmogorovGene !== undefined
            ? { kolmogorovGene: bundle.scene.userData.kolmogorovGene }
            : {}),
        ...(bundle.scene.userData.kolmogorovArchetype !== undefined
            ? { kolmogorovArchetype: bundle.scene.userData.kolmogorovArchetype }
            : {}),
        ...(Object.keys(bundle.sockets).length > 0 ? { ikSockets: bundle.sockets } : {}),
        ...(Object.keys(bundle.socketPoses).length > 0 ? { ikSocketPoses: bundle.socketPoses } : {}),
        ...(bundle.droneTune ? { droneTune: bundle.droneTune } : {}),
        ...(bundle.heliTune ? { heliTune: bundle.heliTune } : {}),
        ...(bundle.flightTune ? { flightTune: bundle.flightTune } : {}),
    };

    return {
        nodes: exportNodes.map(withControllerExtras),
        sceneExtras: controllerSceneExtras(sceneExtras),
        bodyExtras: body => ({
            ...(typeof metadata.screenArchetype === "string" && { bodyRole: body.role, screenArchetype: metadata.screenArchetype }),
            role: body.role ?? (body.joint ? undefined : "chassis"),
            ...(body.breakaway ? {breakaway: body.breakaway} : {}),
        }),
        colliderOnlyExtras: { kolmoColliderOnly: true },
    };
}

export function exportVehicleAssembly(
    bundle: KolmoAssetBundle,
    extraNodes: readonly VehicleExportNode[] = [],
    metadata: Record<string, unknown> = {},
): Promise<ArrayBuffer> {
    return exportKhrBundle<KolmoBodySpec>(bundle, vehicleAssemblyOptions(bundle, extraNodes, metadata));
}

export async function exportKhrBundleToGlb(bundle: KolmoAssetBundle): Promise<Uint8Array> {
    return new Uint8Array(await exportVehicleAssembly(bundle));
}
