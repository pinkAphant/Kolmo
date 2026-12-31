import { edgePieceHeight, STORY_METERS, toFloat, type PieceKind } from "@khr3/c12";
import { extrudeCoplanarPolygon3D, type Vec3 } from "@khr3/cad/mesh";
import { cadBox, colorizePreFinalizedCadPart, mergeCadParts, orderedC12TriangleXZ } from "@khr3/cad/parts";
import { OPENING_PRESETS } from "./houseSchema.ts";
import type { C12SkinPalette } from "./c12Themes.ts";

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

const metric = {snapToGrid:false};
function plate(vertices: Vec3[], depth: number, color: string, holes: Vec3[][] = []) {
    return colorizePreFinalizedCadPart(extrudeCoplanarPolygon3D(vertices, holes, depth, {offsetMode:"centered"}), color, metric);
}

export function slopedDeck(kind: PieceKind, bay: number, story: number, palette: C12SkinPalette) {
    const half = bay / 2;
    if (kind === "RoofGable") {
        // Vertical end of a pair of opposing slope bays.
        return plate([[-half,0,0], [half,0,0], [half,story,0]], .08, palette.wallExterior);
    }
    const corners = kind === "RoofTriangleSlope" ? orderedC12TriangleXZ(0, bay)
        : [[-half,-half],[half,-half],[half,half],[-half,half]];
    const low = Math.min(...corners.map(p => p[1]));
    const high = Math.max(...corners.map(p => p[1]));
    const point = (x:number,z:number):Vec3 => [x, (z-low)*story/(high-low), z];
    const parts = [plate(corners.map(([x,z])=>point(x,z)),.09,palette.roofPrimary)];
    for (let i=-3; i<=3; i++) {
        const x = i * bay / 8;
        const end = corners.length === 3 ? high - (Math.abs(x)+.015)*Math.sqrt(3) : high;
        parts.push(plate([point(x-.014,low),point(x+.014,low),point(x+.014,end),point(x-.014,end)],.128,palette.roofSeam));
    }
    return mergeCadParts(parts);
}

/** Opening, hinge datum and clearances shared by the floor, leaf and joint. */
export function hatchPlan(bay: number, triangular: boolean) {
    const width = bay * .30, length = bay * .36;
    const z = triangular ? -bay * .046 : 0;
    const clearance = .006;
    return { width, length, z, hingeZ:z-length/2+clearance,
        leafWidth:width-2*clearance, leafLength:length-2*clearance, thickness:.06 };
}

export function floorFrame(bay:number, triangular:boolean, thickness:number, pal:C12SkinPalette) {
    const {width, length, z} = hatchPlan(bay, triangular);
    const half = bay / 2, y = -thickness / 2;
    const corners = triangular ? orderedC12TriangleXZ(0,bay) : [[-half,-half],[half,-half],[half,half],[-half,half]];
    const rect = (w:number,l:number):Vec3[] => [[-w/2,y,z-l/2],[w/2,y,z-l/2],[w/2,y,z+l/2],[-w/2,y,z+l/2]];
    const rim = rect(width+.08,length+.08);
    return mergeCadParts([
        plate(corners.map(([x,z])=>[x,y,z]),thickness,pal.floorPrimary,[rim]),
        plate(rim,thickness,pal.floorJoist,[rect(width,length)]),
    ]);
}

export function hatchPanel(bay:number, triangular:boolean, palette:C12SkinPalette) {
    const {leafWidth:w, leafLength:l, thickness:h, hingeZ} = hatchPlan(bay,triangular);
    const parts = [];
    const plank = w/5;
    for(let i=0;i<5;i++) parts.push(cadBox(plank,h-.012,l,(i-2)*plank,-(h-.012)/2,hingeZ+l/2,
        i%2 ? palette.floorPrimary : palette.floorJoist,undefined,metric));
    for(const side of [-1,1]) {
        const x = side*w*.32;
        parts.push(cadBox(.055,.012,l,x,-h+.006,hingeZ+l/2,palette.hardwareMetal,undefined,metric));
        for(const t of [.12,.88]) parts.push(cadBox(.022,.004,.022,x,.002,hingeZ+l*t,palette.hardwareMetal,undefined,metric));
    }
    return mergeCadParts(parts);
}

/** Rails and treads fold against the underside of the lid, clear of its battens. */
export function foldingLadder(plan: ReturnType<typeof hatchPlan>, palette:C12SkinPalette) {
    const span = plan.leafWidth * .48, length = plan.leafLength - .08, rail = .032;
    const rungs = Math.max(3,Math.ceil(length/.225));
    const parts: {size:Vec3, at:Vec3, color:string}[] = [];
    for (const side of [-1,1]) parts.push({
        size:[rail,.032,length], at:[side*span/2,0,length/2], color:palette.hardwareMetal,
    });
    for (let i=0; i<rungs; i++) parts.push({
        size:[span-rail,.018,.036], at:[0,0,length*(i+.5)/rungs], color:palette.floorPrimary,
    });
    const geometry = mergeCadParts(parts.map(({size,at,color})=>cadBox(...size,...at,color,undefined,metric)));
    return {parts,geometry};
}
