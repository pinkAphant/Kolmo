import type { PhysicsClock } from "@pinkaphant/kolmo/water/react";
import { createContext, useContext } from "react";
import type { Helm } from "../game/input.js";
import type { Registry } from "../game/registry.js";
import type { Sea } from "../game/sea.js";
import type { Simulation } from "../game/simulation.js";
import type { Game } from "../game/store.js";

/** What every part of one round's scene shares. */
export interface Round {
    sea: Sea;
    /** The water's time: the sum of the physics steps taken. The hulls and the shader read this same clock. */
    clock: PhysicsClock;
    registry: Registry;
    simulation: Simulation;
    game: Game;
    helm: Helm;
}

export const RoundContext = createContext<Round | null>(null);

export function useRound(): Round {
    const round = useContext(RoundContext);
    if (round === null) throw new Error("useRound: no round here; this component belongs inside <Scene>");
    return round;
}
