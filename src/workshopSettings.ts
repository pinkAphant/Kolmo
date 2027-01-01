import { personStock } from "./people/bodyArchetypes.ts";

type Range = readonly [min: number, max: number, unit: "count" | "m" | "deg" | "ratio" | "kg", step: number];
const person = {
    frameBlend: [0, 1, "ratio", .01],
    shoulderWidth: [.7, 1.4, "ratio", .01],
    hipWidth: [.7, 1.4, "ratio", .01],
    waistGirth: [.7, 1.5, "ratio", .01],
    chestDepth: [.7, 1.5, "ratio", .01],
    chestLeft: [0, 1, "ratio", .01],
    chestRight: [0, 1, "ratio", .01],
    armLength: [.8, 1.2, "ratio", .01],
    legLength: [.85, 1.15, "ratio", .01],
    muscle: [.7, 1.6, "ratio", .01],
    seed: [0, 2147483647, "count", 1],
} satisfies Record<string, Range>;

export type AdditionalKey = "massKg" | keyof typeof person;

function fields(ranges: Record<string, Range>, defaults: object) {
    return Object.entries(ranges).map(([id, [min, max, unit, step]]) => {
        const stock = Number(Reflect.get(defaults, id));
        const label = id.replace(/Deg$/, "").replace(/[A-Z]/g, letter => " " + letter.toLowerCase());
        return { id, label: label[0].toUpperCase() + label.slice(1), unit, stock, min, max, step };
    });
}

export function additionalSettings(group: string, id: string) {
    if (group === "people") return fields(person, personStock(id));
    return [];
}
