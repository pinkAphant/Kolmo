import { trait, type World } from "koota";
import type { SeededWorld } from "../world.ts";

/** Discrete streaming decisions. Continuous pose stays on TransformTrait. */
export const WorldStreamTrait = trait({ sector: 0, lane: 0, mainland: false, port: -1 });

export function trackWorldStream(world: World, plan: SeededWorld, x: number, z: number) {
    const across = plan.axis === "x" ? x : z;
    const mainland = !plan.coastal || across > plan.coast - 540;
    const sector = mainland ? plan.sectorAt(x, z) : 0;
    const lane = mainland ? plan.laneAt(x, z) : 0;
    let port = -1;
    for (let i = 0; i < plan.ports.length; i++) {
        const p = plan.ports[i]!.center;
        if (Math.hypot(x - p[0], z - p[2]) < 240) {
            port = i;
            break;
        }
    }
    const last = world.get(WorldStreamTrait);
    if (!last) world.add(WorldStreamTrait({ sector, lane, mainland, port }));
    else if (last.sector !== sector || last.lane !== lane || last.mainland !== mainland || last.port !== port) {
        world.set(WorldStreamTrait, { sector, lane, mainland, port });
    }
}
