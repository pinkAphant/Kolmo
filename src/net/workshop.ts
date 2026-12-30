import { z } from "zod";
import { SIDE_METERS, STORY_METERS } from "@khr3/c12";
import type { C12RoomPiece, KolmoRoomSnapshot } from "./protocol.ts";

export { islandSeed } from "./route.ts";
export const cars = ["sedan", "pickup"] as const;
export const sockets = [
    "door_fl",
    "door_fr",
    "door_rl",
    "door_rr",
    "hood",
    "bumper_front",
    "bumper_rear",
    "fender_fl",
    "fender_fr",
    "rear_gate",
    "wheel_fl",
    "wheel_fr",
    "wheel_rl",
    "wheel_rr",
    "engine",
    "tank",
] as const;
export type Car = (typeof cars)[number];
export type Slot = (typeof sockets)[number];
export const plans = ["FoundationSquare", "Wall", "Doorway", "Floor", "Crate"] as const;
export type Plan = (typeof plans)[number];
const car = z.enum(cars);
const axis = z.number().min(-150).max(150);
const horizontal = z.number().min(-1e6).max(1e6);
export const fieldPosition = z.tuple([horizontal, axis, horizontal]);
const xyz = fieldPosition;
const kick = z.tuple([axis, axis, axis]);
type Point = z.infer<typeof xyz>;
const itemId = z
    .string()
    .max(32)
    .refine((id) => {
        const [owner, name, ...rest] = id.split("/");
        if (rest.length) return false;
        if (owner === "north" || owner === "south")
            return ["wheel_fl", "door_fl", "hood", "tank", "engine"].includes(name);
        return cars.some((c) => c === owner) && sockets.some((s) => s === name);
    });
const cellId = z.string().regex(/^plot\/-?\d{1,3}\/-?\d{1,3}\/(base|roof|crate|[0-3])$/);
const orientation = z
    .tuple([z.number(), z.number(), z.number(), z.number()])
    .refine((q) => Math.abs(Math.hypot(...q) - 1) < 0.02);
const location = z.discriminatedUnion("at", [
    z.strictObject({ at: z.literal("mounted"), car }),
    z.strictObject({ at: z.literal("held"), by: z.string().max(128), position: xyz }),
    z.strictObject({ at: z.literal("loose"), position: xyz, kick: kick.optional(), quaternion: orientation.optional() }),
    z.strictObject({ at: z.literal("stored"), container: z.union([cellId, car]) }),
]);
const item = z.strictObject({
    slot: z.enum(sockets),
    version: z.number().int().nonnegative(),
    location,
    fuel: z.number().min(0).max(100),
});
export type Item = z.infer<typeof item>;
const ref = { id: itemId, version: z.number().int().nonnegative() };
export const WorkshopAction = z.discriminatedUnion("op", [
    z.strictObject({ op: z.literal("grab"), ...ref, position: xyz }),
    z.strictObject({ op: z.literal("drop"), ...ref, position: xyz }),
    z.strictObject({ op: z.literal("mount"), ...ref, car }),
    z.strictObject({ op: z.literal("store"), ...ref, container: z.union([cellId, car]) }),
    z.strictObject({ op: z.literal("refuel"), ...ref }),
    z.strictObject({ op: z.literal("burn"), ...ref, amount: z.number().positive().max(5) }),
    z.strictObject({
        op: z.literal("break"),
        ...ref,
        position: xyz,
        kick,
        quaternion: orientation.optional(),
        impulse: z.number().positive().max(1e6),
    }),
    z.strictObject({ op: z.literal("strike"), id: cellId, impulse: z.number().positive().max(1e6) }),
]);
export type Action = z.infer<typeof WorkshopAction>;
export const parkedSchema = z.strictObject({
    position: xyz,
    quaternion: z
        .tuple([z.number(), z.number(), z.number(), z.number()])
        .refine((q) => Math.abs(Math.hypot(...q) - 1) < 0.02),
    driver: z.string().nullable(),
});
export function decode<T>(schema: z.ZodType<T>, value?: string): T | undefined {
    if (!value) return;
    try {
        return schema.parse(JSON.parse(value));
    } catch {
        return;
    }
}

export function supportsSlot(car: Car, slot: Slot) {
    return car !== "pickup" || (slot !== "door_rl" && slot !== "door_rr");
}

export function itemsFor(meta: KolmoRoomSnapshot["meta"]) {
    const items = new Map<string, Item>();
    function add(id: string, slot: Slot, location: Item["location"]) {
        const saved = decode(item, meta["shop/" + id]);
        items.set(id, saved?.slot === slot ? saved : { slot, version: 0, location, fuel: 100 });
    }
    for (const c of cars) for (const slot of sockets) if (supportsSlot(c,slot)) add(c + "/" + slot, slot, { at: "mounted", car: c });
    for (const depot of ["north", "south"]) {
        for (const slot of ["wheel_fl", "door_fl", "hood", "tank", "engine"] as const)
            add(depot + "/" + slot, slot, { at: "loose", position: [0, 0, 0] }); // Initial positions follow the seeded terrain.
    }
    return items;
}

export function snapPiece(kind: Plan, x: number, z: number, turn: number, height: number, now: number): C12RoomPiece {
    const ix = Math.round(x / SIDE_METERS),
        iz = Math.round(z / SIDE_METERS);
    const side = ((turn % 4) + 4) % 4;
    const edge = kind === "Wall" || kind === "Doorway";
    const key = edge ? side : kind === "Floor" ? "roof" : kind === "Crate" ? "crate" : "base";
    return {
        id: "plot/" + ix + "/" + iz + "/" + key,
        kind,
        yawStep: side * 3,
        updatedAtMs: now,
        position: [
            (ix + (edge ? [0, 0.5, 0, -0.5][side]! : 0)) * SIDE_METERS,
            height + (kind === "Floor" ? STORY_METERS : 0),
            (iz + (edge ? [0.5, 0, -0.5, 0][side]! : 0)) * SIDE_METERS,
        ],
    };
}
export function foundationOf(id: string) {
    return id.slice(0, id.lastIndexOf("/") + 1) + "base";
}

export function checkBuild(snapshot: KolmoRoomSnapshot, piece: C12RoomPiece | string) {
    const id = typeof piece === "string" ? piece : piece.id;
    if (!id.startsWith("plot/")) return;
    const pieces = snapshot.c12Pieces;
    if (!cellId.safeParse(id).success) throw Error("Invalid plot");
    if (typeof piece === "string") {
        if (pieces.some((p) => p.id !== id && foundationOf(p.id) === id)) throw Error("Remove supported pieces first");
        for (const { location: l } of itemsFor(snapshot.meta).values())
            if (l.at === "stored" && l.container === id) throw Error("Empty the crate first");
        return;
    }
    if (pieces.length >= 512 || pieces.some((p) => p.id === id)) throw Error("Occupied plot");
    const [, i, k] = id.split("/");
    const base = pieces.find((p) => p.id === foundationOf(id));
    if (piece.kind !== "FoundationSquare" && !base) throw Error("Place a foundation first");
    const expected = snapPiece(
        z.enum(plans).parse(piece.kind),
        Number(i) * SIDE_METERS,
        Number(k) * SIDE_METERS,
        piece.yawStep / 3,
        base?.position[1] ?? piece.position[1],
        0,
    );
    if (
        !Number.isInteger(piece.yawStep / 3) ||
        expected.id !== id ||
        expected.yawStep !== piece.yawStep ||
        piece.position.some((n, i) => n !== expected.position[i] || Math.abs(n) > 128)
    )
        throw Error("Invalid snap");
    if (
        pieces.some(
            (p) =>
                p.id.startsWith("plot/") &&
                p.position[0] === piece.position[0] &&
                p.position[2] === piece.position[2] &&
                (piece.kind === "Wall" || piece.kind === "Doorway"),
        )
    )
        throw Error("Shared edge occupied");
}

/** Thresholds match the compiled street sedan and pickup KHR panels. */
export function panelThreshold(vehicle: Car, slot: Slot) {
    switch (slot) {
        case "door_fl":
        case "door_fr":
        case "door_rl":
        case "door_rr":
            return 2400;
        case "fender_fl":
        case "fender_fr":
            return 1850;
        case "bumper_front":
            return vehicle === "sedan" ? 2128 : 2105;
        case "bumper_rear":
            return vehicle === "sedan" ? 2006 : 1985;
        case "hood":
            return 2800;
        case "rear_gate":
            return 2200;
        default:
            return Infinity;
    }
}
export function impactBreaks(kind: string, impulse: number) {
    return impulse >= (kind === "Doorway" ? 1800 : kind === "Wall" ? 80 : Infinity);
}

/** Server and offline simulation share one compare-and-swap. Clients never write arbitrary state. */
export function resolveAction(snapshot: KolmoRoomSnapshot, a: Action, actor: string) {
    if (a.op === "strike") {
        const p = snapshot.c12Pieces.find((p) => p.id === a.id);
        if (p && snapshot.meta["shop/damage/" + a.id] === String(p.updatedAtMs)) throw Error("Already broken");
        if (!p || !impactBreaks(p.kind, a.impulse)) throw Error("Impact below threshold");
        return { kind: "meta:set" as const, key: "shop/damage/" + a.id, value: String(p.updatedAtMs) };
    }
    const items = itemsFor(snapshot.meta),
        current = items.get(a.id);
    if (!current || current.version !== a.version) throw Error("Part changed");
    const l = current.location;
    const next = { ...current, version: a.version + 1 };
    const vehicle = l.at === "mounted" ? l.car : a.op === "mount" ? a.car : undefined;
    const driver = vehicle && decode(parkedSchema, snapshot.meta["shop/park/" + vehicle])?.driver;
    if (driver && driver !== actor && a.op !== "break") throw Error("Driver seat occupied");
    if (a.op === "grab") {
        if (l.at === "held" || [...items.values()].some((i) => i.location.at === "held" && i.location.by === actor))
            throw Error("Hands full");
        next.location = { at: "held", by: actor, position: a.position };
    } else if (a.op === "break") {
        if (l.at !== "mounted" || a.impulse < panelThreshold(l.car, current.slot)) throw Error("Invalid break");
        next.location = { at: "loose", position: a.position, kick: a.kick, quaternion: a.quaternion };
    } else if (a.op === "burn" || a.op === "refuel") {
        if ((actor !== "local" && driver !== actor) || l.at !== "mounted" || current.slot !== "tank")
            throw Error("No tank");
        next.fuel = a.op === "refuel" ? 100 : Math.max(0, current.fuel - a.amount);
    } else {
        if (l.at !== "held" || l.by !== actor) throw Error("Part is not in your hand");
        if (a.op === "drop") next.location = { at: "loose", position: a.position };
        if (a.op === "mount") {
            if (!supportsSlot(a.car,current.slot)) throw Error("No matching socket");
            for (const i of items.values())
                if (i.slot === current.slot && i.location.at === "mounted" && i.location.car === a.car)
                    throw Error("Socket occupied");
            next.location = { at: "mounted", car: a.car };
        }
        if (a.op === "store") {
            if (
                !car.safeParse(a.container).success &&
                !snapshot.c12Pieces.some((p) => p.kind === "Crate" && p.id === a.container)
            )
                throw Error("No container");
            if (
                [...items.values()].filter((i) => i.location.at === "stored" && i.location.container === a.container)
                    .length >= 4
            )
                throw Error("Container full");
            next.location = { at: "stored", container: a.container };
        }
    }
    return { kind: "meta:set" as const, key: "shop/" + a.id, value: JSON.stringify(next) };
}
