import { shallow } from "zustand/vanilla/shallow";
import { createStore } from "zustand/vanilla";
import type { KolmoRoomClient } from "../../src/net/roomClient.ts";
import type { C12RoomPiece } from "../../src/net/protocol.ts";
import type { Plan } from "../../src/net/workshop.ts";
import { BRIDGE_START, WILDY_START, nearPump, rowAt, stopFor } from "../../src/net/route.ts";
import { clearPlot, nearestResource } from "./landmarks.ts";
import type { Point } from "./wildy.ts";

const price: Record<Plan, [number, number]> = {
    FoundationSquare: [3, 2], Wall: [2, 0], Doorway: [3, 0], Floor: [2, 0], Crate: [1, 0],
};
export function cost(plan: Plan) {
    const [wood, stone] = price[plan];
    return wood + " wood" + (stone ? " + " + stone + " stone" : "");
}

export function routeAt(z: number, outbound: boolean) {
    if (z < BRIDGE_START) return { zone: "Kolmo Island", next: "Narrows Bridge", meters: Math.ceil(BRIDGE_START - z) };
    if (z < WILDY_START) return {
        zone: "Narrows Bridge", next: outbound ? "Wildy" : "Kolmo Island",
        meters: Math.ceil(outbound ? WILDY_START - z : z - BRIDGE_START),
    };
    let pump = rowAt(z);
    if (pump % 2) pump += outbound ? 1 : -1;
    if ((stopFor(pump).z - z) * (outbound ? 1 : -1) < -8) pump += outbound ? 2 : -2;
    const zone = "Wildy  /  " + ((z - WILDY_START) / 1000).toFixed(2) + " km";
    if (pump < 0) return { zone, next: "Narrows Bridge", meters: Math.ceil(z - WILDY_START) };
    const stop = stopFor(pump);
    return { zone, next: stop.name + " fuel", meters: Math.round(Math.abs(stop.z - z)) };
}

/** The pack belongs to one survivor. Shared structures and tank edits still go through the room. */
export function createExpedition() {
    const pack = { wood: 5, stone: 2, meals: 2, food: 92, water: 86 };
    const audio = createStore(() => ({ muted: false }));
    const display = createStore(() => ({
        ...pack, ...routeAt(0, true), action: "", notice: "", ready: false, inside: false,
    }));
    const depleted = new Map<string, number>();
    const pending = new Map<string, { piece: C12RoomPiece; wood: number; stone: number }>();
    let time = 0, nextSample = 0, until = 0;
    function tell(notice: string) {
        if (notice !== display.getState().notice) display.setState({ notice });
        until = time + 2.65;
        nextSample = 0;
    }
    function gather(at: Point) {
        const resource = nearestResource(...at, rowAt(at[2]));
        if (!resource) return tell("Get closer to a pine, a rock or a cabin");
        const id = resource.at.join("/");
        const wait = (depleted.get(id) ?? 0) - time;
        if (wait > 0) return tell("Picked clean · " + Math.ceil(wait) + "s");
        if (resource.kind === "Pantry") {
            pack.meals += 3;
            pack.water = 100;
            tell("Pantry  +3 rations · Water refilled");
        } else if (resource.kind === "Pine") {
            pack.wood += 5;
            tell("Gathered  +5 wood");
        } else {
            pack.stone += 4;
            tell("Gathered  +4 stone");
        }
        depleted.set(id, time + (resource.kind === "Pantry" ? 90 : 35));
    }
    function eat(health: number) {
        if (!pack.meals) {
            tell("No rations · Search a cabin");
            return health;
        }
        if (pack.food >= 99 && pack.water >= 99 && health >= 99) {
            tell("Already full");
            return health;
        }
        pack.meals--;
        pack.water = Math.min(100, pack.water + 45);
        pack.food = Math.min(100, pack.food + 40);
        tell("Used a ration · Food, water and health restored");
        return Math.min(100, health + 20);
    }
    function canBuild(plan: Plan) {
        const [wood, stone] = price[plan];
        return pack.wood >= wood && pack.stone >= stone;
    }
    function siteIssue(piece: C12RoomPiece) {
        if (piece.position[2] >= BRIDGE_START || piece.position[1] < -3.4) return "Build on dry land on Kolmo Island";
        if (piece.kind === "FoundationSquare" && !clearPlot(piece.position)) return "Find a clear plot off the road";
        return "";
    }
    function place(client: KolmoRoomClient, piece: C12RoomPiece) {
        const plan = piece.kind as Plan;
        const issue = siteIssue(piece);
        if (issue) return tell(issue);
        if (!canBuild(plan)) return tell("Need " + cost(plan) + " · Q near pines or rocks");
        const id = client.placeC12Piece(piece);
        const [wood, stone] = price[plan];
        pack.wood -= wood;
        pack.stone -= stone;
        if (client.mode === "coop") pending.set(id, { piece, wood, stone });
        nextSample = 0;
    }
    function listen(client: KolmoRoomClient) {
        function settle(id: string, accepted: boolean) {
            const claim = pending.get(id);
            if (!claim) return;
            pending.delete(id);
            if (!accepted) {
                pack.wood += claim.wood;
                pack.stone += claim.stone;
                tell("Build rejected · Materials returned");
            }
        }
        return client.subscribe(msg => {
            if (msg.type === "room:snapshot") {
                for (const [id, { piece }] of pending) {
                    settle(id, msg.snapshot.c12Pieces.some(p => p.id === piece.id && p.updatedAtMs === piece.updatedAtMs));
                }
                return;
            }
            if (msg.type !== "room:error" && (msg.type !== "room:applied" || msg.actorId !== client.selfId)) return;
            if (msg.reqId) settle(msg.reqId, msg.type === "room:applied");
        });
    }
    function tick(dt: number, running: boolean) {
        time += dt;
        pack.food = Math.max(0, pack.food - dt * (running ? 0.36 : 0.14));
        pack.water = Math.max(0, pack.water - dt * (running ? 0.49 : 0.21));
        return pack.food && pack.water ? 0 : dt * 2;
    }
    function respawn() {
        pending.clear();
        Object.assign(pack, { food: 75, water: 75, wood: 0, stone: 0, meals: 1 });
        tell("Rescued on Kolmo Island · Materials lost");
    }
    function sample(at: Point, driving: boolean, outbound: boolean, vehicle: string, speed: number) {
        if (time < nextSample) return;
        nextSample = time + 0.16;
        for (const [id, expires] of depleted) if (expires <= time) depleted.delete(id);
        const resource = !driving && nearestResource(...at, rowAt(at[2]));
        const action = driving
            ? nearPump(at) ? speed < 3 ? "Q  Refuel" : "C  Stop to refuel" : ""
            : resource ? resource.kind === "Pantry" ? "Q  Search pantry" : resource.kind === "Pine" ? "Q  Gather wood" : "Q  Gather stone"
              : vehicle ? "F  Drive " + vehicle : "";
        const notice = time < until ? display.getState().notice : "";
        const next = { ...pack, food: Math.ceil(pack.food), water: Math.ceil(pack.water), ...routeAt(at[2], outbound),
            action, notice, ready: true, inside: !!resource && resource.kind === "Pantry" };
        if (!shallow(display.getState(), next)) display.setState(next, true);
    }
    return { audio, display, gather, eat, tick, sample, respawn, tell, place, canBuild, siteIssue, listen };
}
export type Expedition = ReturnType<typeof createExpedition>;
