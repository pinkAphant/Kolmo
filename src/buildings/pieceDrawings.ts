import { edgePieceHeight, STORY_METERS, toFloat, type PieceKind } from "@khr3/c12";
import { OPENING_PRESETS } from "./houseSchema.ts";

export const hosts: Partial<Record<PieceKind, PieceKind>> = {
    DoorLeaf: "Doorway", WindowLeaf: "WindowWall", DoubleDoor: "WallFrame", GarageDoor: "WallFrame",
    LadderHatch: "FloorFrame", LadderHatchTriangle: "FloorTriangleFrame",
};
export function stockOpening(kind: PieceKind) {
    const id = kind === "WindowWall" || kind === "WindowLeaf" ? "window-sash" :
        kind === "GarageDoor" || kind === "WallFrame" || kind === "DoubleDoor" ? "garage" : "door";
    const spec = OPENING_PRESETS.find(p => p.id === id)!.spec;
    return kind === "DoubleDoor" ? { ...spec, panelMode: "hinged" as const } : spec;
}
export function wallHeight(kind: PieceKind, story: number) {
    return story * (toFloat(edgePieceHeight(kind)) / STORY_METERS);
}
