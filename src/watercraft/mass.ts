import type { MassItem, MassProperties } from "./vessels/types.ts";
import type { Vec3 } from "../cad/index.ts";

export function compositeMassProperties(items: readonly MassItem[]): MassProperties {
    if (
        items.length === 0 ||
        items.some((item) => !Number.isFinite(item.massKg) || !(item.massKg > 0) || !item.position.every(Number.isFinite))
    ) {
        throw new Error("Composite mass requires finite positive masses and positions");
    }
    if (items.some((item) => !item.size.every((dimension) => Number.isFinite(dimension) && dimension >= 0))) {
        throw new Error("Composite mass requires finite nonnegative dimensions");
    }
    const massKg = items.reduce((sum, item) => sum + item.massKg, 0);
    const centerOfMass = [0, 1, 2].map(
        (axis) => items.reduce((sum, item) => sum + item.position[axis]! * item.massKg, 0) / massKg,
    ) as unknown as Vec3;
    const principalAngularInertia = [0, 1, 2].map((axis) => {
        const other = [0, 1, 2].filter((candidate) => candidate !== axis);
        return items.reduce((sum, item) => {
            const local = (item.massKg * other.reduce((squares, index) => squares + item.size[index]! ** 2, 0)) / 12;
            const parallel =
                item.massKg *
                other.reduce((squares, index) => squares + (item.position[index]! - centerOfMass[index]!) ** 2, 0);
            return sum + local + parallel;
        }, 0);
    }) as unknown as Vec3;
    return { massKg, centerOfMass, principalAngularInertia };
}
