import type RAPIER from "@dimforge/rapier3d-compat";
import { KhrValidationError, type KhrAssetBundle, type KhrBodySpec } from "@khr3/core";
import { planAssembly, type PartPlan } from "@khr3/core/rapier";
import type { EcctrlUserDataType } from "@pinkaphant/ecctrl";

export function vehicleBodyData(data?: Record<string, unknown> & EcctrlUserDataType) {
    return { ...data, ecctrl: { ...data?.ecctrl, excludeVehicleRay: true } };
}

/** ecctrl owns one chassis at the scene origin, even for a compound asset. */
export function planVehicleParts(bundle: KhrAssetBundle): PartPlan[] {
    const parts = bundle.bodies.filter(body => body.joint);
    if (parts.length === 0) return [];
    const roots = bundle.bodies.filter(body => !body.joint);
    const root = roots[0];
    if (!root) throw new KhrValidationError("Vehicle has no chassis for articulated parts");
    const chassis: KhrBodySpec = {
        ...root, object: bundle.scene, localPosition: [0, 0, 0],
        localQuaternion: [0, 0, 0, 1], colliders: [],
    };
    const names = new Set(roots.map(body => body.nodeName));
    const children = parts.map(body => {
        const joint = body.joint!;
        if (!names.has(joint.connectedNodeName) || joint.connectedNodeName === chassis.nodeName) return body;
        return { ...body, joint: { ...joint, connectedNodeName: chassis.nodeName } };
    });
    return planAssembly({ ...bundle, bodies: [chassis, ...children] })[0]!.parts;
}

/** A single density preserves Rapier's volume-weighted center and inertia. */
export function applyColliderBudget(name: string, mass: number | undefined, colliders: readonly RAPIER.Collider[], density?: number) {
    const solids = colliders.filter(c => !c.isSensor());
    const volume = solids.reduce((sum, c) => sum + c.volume(), 0);
    // Reset to Rapier's default density when an explicit override is removed.
    const kgPerM3 = density ?? (mass === undefined ? 1 : mass / volume);
    if (!(volume > 0 && Number.isFinite(volume) && kgPerM3 > 0 && Number.isFinite(kgPerM3))) {
        throw new KhrValidationError(`Invalid vehicle density, mass or solid volume on "${name}"`);
    }
    for (const collider of solids) collider.setDensity(kgPerM3);
    solids[0]!.parent()!.recomputeMassPropertiesFromColliders();
}

export function contactImpulseNs(forceN: number, timestepS: number): number {
    return timestepS > 0 ? forceN * timestepS : 0;
}
