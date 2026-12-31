import { hosts, stockOpening } from "./pieceDrawings.ts";
import { PIECE_KINDS, canPlaceWithIndex, createPlacementIndex, latticePose, SIDE_METERS, STORY_METERS, toFloat, yawToFloat } from "@khr3/c12";
import { Object3D, type Vector3Tuple } from "three";
import type { KolmoAssetBundle } from "../cad/bundle.ts";
import { collectCanonicalSockets } from "@khr3/core/bundle";
import { CONSTRUCTION_STOCK } from "./glbCatalog.ts";
import { compileBuildingBundle, synthesizeCatalogPropBundle } from "./houseExporter.ts";
import { paperWorldSockets } from "./houseRecipes.ts";
import type { C12SkinThemeId, HousePiece } from "./houseSchema.ts";
import { defaultBuildingDimensions } from "./c12Geometries.ts";

export const furniture = [...CONSTRUCTION_STOCK.values()].filter(item => !item.skinPieceKind);
export const structuralSkins = PIECE_KINDS.map(kind => {
    const skin = [...CONSTRUCTION_STOCK.values()].find(item => item.skinPieceKind === kind);
    return {kind, slug: skin?.slug ?? kind.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase()};
});
export const structuralKinds = new Map(structuralSkins.map(item => [item.slug, item.kind]));

function attach(bundle: KolmoAssetBundle, name: string, position: Vector3Tuple, yaw = 0) {
    const node = new Object3D();
    node.name = "Socket_" + name;
    node.position.fromArray(position);
    node.rotation.y = yaw;
    bundle.scene.getObjectByName("Structure_Static")!.add(node);
}

export function buildStock(id: string, parameters: Record<string, number>, skinTheme?: C12SkinThemeId) {
    const item = CONSTRUCTION_STOCK.get(id);
    const kind = structuralKinds.get(id);
    let bundle: KolmoAssetBundle;
    if (kind) {
        const pose = latticePose(0, 0, 0);
        const host = hosts[kind];
        const pieces: HousePiece[] = [];
        const { openingWidthM, openingHeightM, sillM, ...size } = parameters;
        const dimensions = { ...defaultBuildingDimensions, ...size };
        const spec = stockOpening(kind);
        const opening = { ...spec, widthM: openingWidthM ?? Math.min(dimensions.bayWidthM-.36,spec.widthM),
            sillM: sillM ?? spec.sillM, heightM: openingHeightM ?? Math.min(spec.heightM, dimensions.storyHeightM-.14-(sillM ?? spec.sillM)) };
        const framed = ["Doorway","WindowWall","WallFrame"].includes(host ?? kind);
        if (framed && (opening.widthM > dimensions.bayWidthM-.36 || opening.heightM+opening.sillM > dimensions.storyHeightM-.14+1e-9)) {
            throw new RangeError("Opening exceeds the available jamb or lintel clearance");
        }
        const cutout = framed ? {opening} : {};
        if (host) {
            pieces.push({id:"frame",kind:host,pose,...cutout});
            const placement = canPlaceWithIndex(createPlacementIndex(pieces),kind,pose);
            if (!placement.ok) throw new RangeError(placement.reason);
        }
        const roof = kind === "Roof" || kind === "RoofTriangle" ? {roofStyle:"gable" as const} : {};
        pieces.push({id,kind,pose,...cutout,...roof});
        bundle = compileBuildingBundle(pieces, { name: id, dimensions, skinTheme, interiorStyle: "none" });
        const { bayWidthM, storyHeightM } = dimensions;
        if (framed) Object.assign(bundle.constructionPoints!, {
            openingWidthM: { position:[opening.widthM/2,opening.sillM+opening.heightM/2,0], tangent:[.5,0,0] },
            openingHeightM: { position:[0,opening.sillM+opening.heightM,0], tangent:[0,1,0] },
            sillM: { position:[0,opening.sillM,0], tangent:[0,1,0] },
        });
        for (const [i, socket] of paperWorldSockets(pieces[0].kind, pose).entries()) {
            const { x, y, z } = socket.mid;
            attach(bundle, socket.kind + "_" + i, [toFloat(x) * bayWidthM / SIDE_METERS,
                toFloat(y) * storyHeightM / STORY_METERS, toFloat(z) * bayWidthM / SIDE_METERS], yawToFloat(socket.yaw));
        }
    } else {
        if (!item) throw new RangeError("Unknown construction stock " + id);
        bundle = synthesizeCatalogPropBundle(item.file, skinTheme, item, parameters);
        const { centerXM: x, minYM: y, centerZM: z } = item;
        attach(bundle, "Base", [x, y, z]);
        if (item.isSurfaceHost) attach(bundle, "Surface", [x, y + (parameters.heightM ?? item.heightM), z]);
    }
    Object.assign(bundle, collectCanonicalSockets(bundle.scene, null, new Set(bundle.bodies.map(b => b.object))));
    bundle.scene.userData.catalog = item ? { file: item.file, category: item.category, slot: item.slot, kind:item.skinPieceKind } : {category:"c12",slot:"c12",kind};
    return bundle;
}
