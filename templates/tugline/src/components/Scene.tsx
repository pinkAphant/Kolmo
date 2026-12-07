import { Water } from "@pinkaphant/kolmo";
import { usePhysicsClock } from "@pinkaphant/kolmo/water/react";
import { useCallback, useMemo } from "react";
import type { SeaStateId } from "../game/constants.js";
import type { Helm } from "../game/input.js";
import { Registry } from "../game/registry.js";
import { createSea } from "../game/sea.js";
import { Simulation } from "../game/simulation.js";
import type { Game } from "../game/store.js";
import { Boat } from "./Boat.js";
import { CameraRig } from "./CameraRig.js";
import { Crates } from "./Crates.js";
import { Longline } from "./Longline.js";
import { Referee } from "./Referee.js";
import { Sky } from "./Sky.js";
import { RoundContext, type Round } from "./round-context.js";

const OCEAN_SIZE = 320;
const OCEAN_SEGMENTS = 160;

export interface SceneProps {
    sea: SeaStateId;
    /** Counts up with every round; it is the seed of the crates, so a round replays the same way. */
    runId: number;
    game: Game;
    helm: Helm;
}

/**
 * One round's world inside `@pinkaphant/kolmo` `<Game>`: stock `<Water>`, boat, line, crates, and referee.
 * Mount it with a new `key` for a new round.
 */
export function Scene({ sea: seaId, runId, game, helm }: SceneProps) {
    const clock = usePhysicsClock();
    const round = useMemo<Round>(() => {
        const sea = createSea(seaId);
        return { sea, clock, registry: new Registry(), simulation: new Simulation(game, sea.field, 1000 + runId), game, helm };
    }, [seaId, runId, clock, game, helm]);

    const followBoat = useCallback(() => {
        const boat = round.registry.boat.current;
        if (!boat) return null;
        const p = boat.translation();
        return { x: p.x, z: p.z };
    }, [round.registry]);

    return (
        <RoundContext.Provider value={round}>
            <Sky />
            <Water
                size={[OCEAN_SIZE, OCEAN_SIZE]}
                segments={OCEAN_SEGMENTS}
                field={round.sea.field}
                surface={round.sea.surface}
                clock={round.clock}
                foam={round.sea.state.foam}
                followPosition={followBoat}
            />
            <Boat />
            <Longline />
            <Crates />
            <Referee />
            <CameraRig />
        </RoundContext.Provider>
    );
}
