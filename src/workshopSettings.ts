import { DEFAULT_LOADOUT as aircraftDefaults } from "./aircraft/vehicleSpecs.ts";
import { screenMassKg, type ScreenArchetypeId } from "./screens/compiler.ts";
import { personStock } from "./people/bodyArchetypes.ts";
import { DEFAULT_LOADOUT, WEAPON_CATALOG } from "./firearms/weaponSpecs.ts";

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

const aircraft = {
    rideHeightM: [-.25, .5, "m", 1],
    suspensionTravelM: [.02, .8, "m", 1],
    rotorBladeCount: [2, 12, "count", 1],
    boostMultiplier: [.1, 5, "ratio", .01],
    thrusterScale: [.25, 3, "ratio", .01],
    tireRadius: [.08, .65, "m", 1],
    tireWidth: [.04, .4, "m", 1],
    wheelSides: [6, 64, "count", 1],
    rimRatio: [.15, .95, "ratio", .01],
} satisfies Record<string, Range>;

const equipment = {
    opticRailSlot: [-32, 32, "count", 1],
    zeroElevationDeg: [-5, 5, "deg", 1 / 60],
    zeroWindageDeg: [-5, 5, "deg", 1 / 60],
} satisfies Record<string, Range>;


export type AdditionalKey = keyof typeof aircraft | "massKg" | keyof typeof person | keyof typeof equipment;

function fields(ranges: Record<string, Range>, defaults: object) {
    return Object.entries(ranges).map(([id, [min, max, unit, step]]) => {
        const stock = Number(Reflect.get(defaults, id));
        const label = id.replace(/Deg$/, "").replace(/[A-Z]/g, letter => " " + letter.toLowerCase());
        return { id, label: label[0].toUpperCase() + label.slice(1), unit, stock, min, max, step };
    });
}

export function additionalSettings(group: string, id: string) {
    if (group === "aircraft") {
        const wheel = aircraftDefaults.wheelPuck;
        return fields(aircraft, { ...aircraftDefaults, tireRadius: wheel.radius, tireWidth: wheel.width,
            wheelSides: wheel.sides, rimRatio: wheel.rimRatio });
    }
    if (group === "screens") {
        const massKg = screenMassKg[id as ScreenArchetypeId];
        return fields({massKg: [.05, massKg * 5, "kg", massKg >= 100 ? 1 : .001]}, {massKg});
    }
    if (group === "people") return fields(person, personStock(id));
    if (group === "firearms") {
        const spec = { ...DEFAULT_LOADOUT, ...WEAPON_CATALOG.find(p => p.id === id)?.loadoutPatch };
        return fields(equipment, { ...spec, zeroElevationDeg: spec.zeroElevationMoa! / 60, zeroWindageDeg: spec.zeroWindageMoa! / 60 });
    }
    return [];
}
