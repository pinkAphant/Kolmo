import { useSyncExternalStore } from "react";
import { Terrain, type TerrainProps } from "./Terrain.tsx";
import type { TerrainWorld } from "./terrainWorld.ts";

export interface StreamedTerrainProps extends Pick<TerrainProps, "color" | "friction" | "restitution"> {
    world: TerrainWorld;
}

/** Mount inside Game. The caller controls focus and owns the world lifetime. */
export function StreamedTerrain({ world, ...surface }: StreamedTerrainProps) {
    const tiles = useSyncExternalStore(world.subscribe, world.getSnapshot, world.getSnapshot);
    return <>{tiles.map(tile => <Terrain key={tile.id} {...surface} heights={tile.heights}
        position={tile.position} size={tile.size} segments={tile.segments} />)}</>;
}
