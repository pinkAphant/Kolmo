import type { Entity } from "koota";
import type { RapierRigidBody } from "@react-three/rapier";

export type ImpactKind = "glass" | "door" | "panel";

export interface ImpactVehicle {
    setDoorOpen(name: string, open: boolean): void;
    readonly body: RapierRigidBody | null;
}

export interface ImpactTarget {
    readonly kind: ImpactKind;
    readonly name: string;
    readonly object: { visible: boolean; traverse(cb: (obj: unknown) => void): void; userData: Record<string, unknown> };
    cracks: number;
    getEntity(): Entity | null;
    getVehicle(): ImpactVehicle | null;
    getChassis(): RapierRigidBody | null;
}

const byHandle = new Map<number, ImpactTarget>();

export function registerImpactBody(body: RapierRigidBody, target: ImpactTarget): () => void {
    byHandle.set(body.handle, target);
    return () => {
        if (byHandle.get(body.handle) === target) byHandle.delete(body.handle);
    };
}

export function impactTarget(body: RapierRigidBody | null | undefined): ImpactTarget | undefined {
    if (!body) return undefined;
    return byHandle.get(body.handle);
}
